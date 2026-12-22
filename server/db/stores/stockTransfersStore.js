import { getPool, withTransaction } from '../postgres.js';
import {
  withJsonTransaction,
  readJsonDatabase,
  nextJsonSequence,
} from '../jsonLedger.js';
import { generateServerId } from '../../utils/crypto.js';
import { AppError, nowIso, todayIso, round3 } from '../../utils/errors.js';
import {
  buildScopedIdemKey,
  findPgIdempotency,
  savePgIdempotency,
  findJsonIdempotency,
  saveJsonIdempotency,
} from '../../utils/idempotency.js';
import { isPgMode, isoDateOnly, isoTimestamp } from './mode.js';
import { recordAuditLog } from './authStore.js';
import { resolveActorIdentityPgTx, resolveActorIdentityJsonTx } from '../identityManager.js';
import {
  evaluateBackInStockTransitionsPgTx,
  evaluateBackInStockTransitionsJsonTx,
  emitBackInStockEvents,
} from './stockAvailabilityStore.js';

function safeActorName(actor) {
  const raw = String(actor?.fullName || actor?.username || actor?.id || 'النظام').trim();
  return raw ? raw.slice(0, 60) : 'النظام';
}

function resolveSafeDateOnly(val) {
  if (val === undefined || val === null || String(val).trim() === '') return todayIso();
  const s = String(val).trim();
  const match = /^(\d{4}-\d{2}-\d{2})(?:[T\s].*)?$/.exec(s);
  if (!match) {
    throw new AppError(400, 'تنسيق التاريخ غير صالح، يجب أن يكون بصيغة YYYY-MM-DD', 'INVALID_DATE');
  }
  const d = new Date(`${match[1]}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== match[1]) {
    throw new AppError(400, 'التاريخ المدخل غير صحيح', 'INVALID_DATE');
  }
  return match[1];
}

function safeStockMap(raw) {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { ...parsed } : {};
    } catch {
      return {};
    }
  }
  return typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
}

async function resyncStockTransferSequencePg() {
  const pool = getPool();
  if (!pool) return;
  try {
    await pool.query('CREATE SEQUENCE IF NOT EXISTS seq_stock_transfer_no');
    const numRows = await pool.query(
      'SELECT transfer_number AS num FROM stock_transfer_requests WHERE transfer_number IS NOT NULL'
    );
    let maxVal = 0;
    for (const nr of numRows.rows || []) {
      const m = String(nr.num || '').match(/(\d+)$/);
      if (m) {
        const parsed = Number.parseInt(m[1], 10);
        if (Number.isFinite(parsed) && parsed > maxVal) maxVal = parsed;
      }
    }
    if (maxVal > 0) {
      await pool.query('SELECT setval($1, $2, true)', ['seq_stock_transfer_no', maxVal]);
    }
  } catch {
    // Non-fatal on engines with differing sequence introspection (e.g., pg-mem)
  }
}

function isStockTransferSeqError(err) {
  const code = String(err?.code || '');
  const constraint = String(err?.constraint || '').toLowerCase();
  const msg = String(err?.message || '').toLowerCase();
  if (code === '23505' && (constraint.includes('transfer_number') || msg.includes('transfer_number'))) {
    return true;
  }
  if (code === '42P01' && msg.includes('seq_stock_transfer_no')) {
    return true;
  }
  return false;
}

function mapPgTransferRequest(row, itemRows = []) {
  return {
    id: row.id,
    transferNumber: row.transfer_number,
    date: isoDateOnly(row.date),
    sourceWarehouseId: row.source_warehouse_id,
    sourceWarehouseName: row.source_warehouse_name,
    targetWarehouseId: row.target_warehouse_id,
    targetWarehouseName: row.target_warehouse_name,
    transferType: row.transfer_type || 'warehouse_transfer',
    status: row.status,
    reason: row.reason || '',
    notes: row.notes || '',
    rejectionReason: row.rejection_reason || undefined,
    createdByUserId: row.created_by_user_id || undefined,
    createdBy: row.created_by,
    submittedAt: row.submitted_at ? isoTimestamp(row.submitted_at) : undefined,
    approvedByUserId: row.approved_by_user_id || undefined,
    approvedBy: row.approved_by || undefined,
    approvedAt: row.approved_at ? isoTimestamp(row.approved_at) : undefined,
    executedByUserId: row.executed_by_user_id || undefined,
    executedBy: row.executed_by || undefined,
    executedAt: row.executed_at ? isoTimestamp(row.executed_at) : undefined,
    createdAt: isoTimestamp(row.created_at),
    updatedAt: isoTimestamp(row.updated_at),
    items: itemRows.map((it) => ({
      id: it.id,
      productId: it.product_id,
      productCode: it.product_code || '',
      productBarcode: it.product_barcode || '',
      productName: it.product_name,
      unit: it.unit,
      unitFactor: Number(it.unit_factor || 1),
      requestedQty: Number(it.requested_qty || 0),
      availableQtySnapshot: Number(it.available_qty_snapshot || 0),
      executedQty: it.executed_qty !== null && it.executed_qty !== undefined ? Number(it.executed_qty) : undefined,
      notes: it.notes || '',
    })),
  };
}

export async function listStockTransferRequests() {
  if (await isPgMode()) {
    const pool = getPool();
    const [tRes, itRes] = await Promise.all([
      pool.query('SELECT * FROM stock_transfer_requests ORDER BY created_at DESC LIMIT 500'),
      pool.query('SELECT * FROM stock_transfer_request_items'),
    ]);
    const itemsMap = new Map();
    for (const it of itRes.rows) {
      const list = itemsMap.get(it.transfer_id) || [];
      list.push(it);
      itemsMap.set(it.transfer_id, list);
    }
    return tRes.rows.map((r) => mapPgTransferRequest(r, itemsMap.get(r.id) || []));
  }
  const db = readJsonDatabase();
  return [...(db.stockTransferRequests || [])].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export async function createStockTransferRequest(payload, actor, idempotencyKey = '') {
  const actorName = safeActorName(actor);
  let initialSourceWhId = String(payload.sourceWarehouseId || '').trim();
  let initialTargetWhId = String(payload.targetWarehouseId || '').trim();

  const rawItems = Array.isArray(payload.items) ? payload.items : [];

  if (!initialSourceWhId && !payload.sourceRepId) {
    throw new AppError(400, 'يجب اختيار مستودع المصدر للتحويل', 'INVALID_WAREHOUSES');
  }
  if (!initialTargetWhId && !payload.targetRepId) {
    throw new AppError(400, 'يجب اختيار مستودع الوجهة للتحويل', 'INVALID_WAREHOUSES');
  }
  if (initialSourceWhId && initialTargetWhId && initialSourceWhId === initialTargetWhId) {
    throw new AppError(400, 'يجب اختيار مصدر ووجهة مختلفين للتحويل', 'INVALID_WAREHOUSES');
  }
  if (!rawItems.length) {
    throw new AppError(400, 'يجب إضافة صنف واحد على الأقل لطلب التحويل', 'EMPTY_ITEMS');
  }

  const rawIdem = typeof idempotencyKey === 'string' && idempotencyKey.trim()
    ? idempotencyKey
    : (typeof payload?.idempotencyKey === 'string' ? payload.idempotencyKey : '');
  const cleanIdem = rawIdem.trim();
  const endpoint = 'POST /api/stock-transfers';
  const scopedIdem = cleanIdem ? buildScopedIdemKey(endpoint, actor, cleanIdem) : '';
  const dateStr = resolveSafeDateOnly(payload.date);
  const reason = String(payload.reason || '').trim();
  const notes = String(payload.notes || '').trim();
  const transferType = String(
    payload.transferType || (payload.sourceRepId || payload.targetRepId ? 'rep_van_transfer' : 'warehouse_transfer')
  ).trim().slice(0, 32) || 'warehouse_transfer';
  const id = generateServerId('STR');
  const now = nowIso();

  if (await isPgMode()) {
    const { ensureRepVanWarehousePgTx } = await import('./inventoryAdminStore.js');
    let created;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        created = await withTransaction(async (client) => {
          if (scopedIdem) {
            const dup = await findPgIdempotency(client, scopedIdem);
            if (dup?.transfer) return { transfer: dup.transfer, deduplicated: true };
          }

          let sourceWarehouseId = initialSourceWhId;
          let targetWarehouseId = initialTargetWhId;

          if (sourceWarehouseId.startsWith('VAN-')) {
            const exists = (await client.query('SELECT id FROM warehouses WHERE id = $1 LIMIT 1', [sourceWarehouseId])).rows[0];
            if (!exists) sourceWarehouseId = '';
          }
          if (targetWarehouseId.startsWith('VAN-')) {
            const exists = (await client.query('SELECT id FROM warehouses WHERE id = $1 LIMIT 1', [targetWarehouseId])).rows[0];
            if (!exists) targetWarehouseId = '';
          }

          if (!sourceWarehouseId && payload.sourceRepId) {
            const r = await client.query('SELECT name, warehouse_id FROM representatives WHERE id = $1 LIMIT 1', [payload.sourceRepId]);
            if (!r.rows[0]) throw new AppError(404, 'المندوب المصدر غير موجود', 'REP_NOT_FOUND');
            if (r.rows[0].warehouse_id) sourceWarehouseId = r.rows[0].warehouse_id;
            const repName = r.rows[0].name || payload.sourceRepName || '';
            if (!sourceWarehouseId && repName) {
              const wh = await ensureRepVanWarehousePgTx(client, repName, actor, payload.sourceRepId);
              sourceWarehouseId = wh.warehouse.id;
            }
          }

          if (!targetWarehouseId && payload.targetRepId) {
            const r = await client.query('SELECT name, warehouse_id FROM representatives WHERE id = $1 LIMIT 1', [payload.targetRepId]);
            if (!r.rows[0]) throw new AppError(404, 'المندوب الوجهة غير موجود', 'REP_NOT_FOUND');
            if (r.rows[0].warehouse_id) targetWarehouseId = r.rows[0].warehouse_id;
            const repName = r.rows[0].name || payload.targetRepName || '';
            if (!targetWarehouseId && repName) {
              const wh = await ensureRepVanWarehousePgTx(client, repName, actor, payload.targetRepId);
              targetWarehouseId = wh.warehouse.id;
            }
          }

          if (!sourceWarehouseId || !targetWarehouseId || sourceWarehouseId === targetWarehouseId) {
            throw new AppError(400, 'يجب اختيار مصدر ووجهة مختلفين للتحويل', 'INVALID_WAREHOUSES');
          }

          const srcWh = (await client.query('SELECT * FROM warehouses WHERE id = $1 LIMIT 1', [sourceWarehouseId])).rows[0];
          const dstWh = (await client.query('SELECT * FROM warehouses WHERE id = $1 LIMIT 1', [targetWarehouseId])).rows[0];
          if (!srcWh || !dstWh) throw new AppError(404, 'المستودع المصدر أو الوجهة غير موجود', 'WAREHOUSE_NOT_FOUND');

          const seqRes = await client.query(`SELECT nextval('seq_stock_transfer_no') AS n`);
          const transferNumber = `STR-${String(seqRes.rows[0].n).padStart(5, '0')}`;

          await client.query(
            `INSERT INTO stock_transfer_requests (id, transfer_number, date, source_warehouse_id, source_warehouse_name, target_warehouse_id, target_warehouse_name, transfer_type, status, reason, notes, idempotency_key, created_by_user_id, created_by, created_at, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'draft',$9,$10,$11,$12,$13,$14,$14)`,
            [id, transferNumber, dateStr, srcWh.id, srcWh.name, dstWh.id, dstWh.name, transferType, reason, notes, scopedIdem || null, actor.id, actorName, now]
          );

          for (const item of rawItems) {
            const prodId = typeof item?.productId === 'string' ? item.productId.trim() : '';
            if (!item || typeof item !== 'object' || !prodId || prodId.length > 64) {
              throw new AppError(400, 'يجب تحديد الصنف لكل بند في طلب التحويل', 'PRODUCT_REQUIRED');
            }
            const prod = (await client.query('SELECT * FROM products WHERE id = $1 LIMIT 1', [prodId])).rows[0];
            if (!prod) throw new AppError(404, `الصنف غير موجود (${prodId})`, 'PRODUCT_NOT_FOUND');
            const rawQty = Number(item.requestedQty);
            if (!Number.isFinite(rawQty) || rawQty <= 0) {
              throw new AppError(400, `الكمية المطلوبة غير صالحة للصنف ${prod.name}`, 'INVALID_QTY');
            }
            const requestedQty = round3(rawQty);
            if (requestedQty <= 0) throw new AppError(400, `الكمية المطلوبة غير صالحة للصنف ${prod.name}`, 'INVALID_QTY');
            const uRes = await client.query('SELECT name, conversion_factor FROM product_units WHERE product_id = $1', [prod.id]);
            const unitName = String(item.unit || prod.base_unit || 'قطعة').slice(0, 32);
            const unitObj = uRes.rows.find((u) => u.name === unitName);
            const rawFactor = unitObj ? Number(unitObj.conversion_factor || 1) : Number(item.unitFactor ?? 1);
            if (!Number.isFinite(rawFactor) || rawFactor <= 0) {
              throw new AppError(400, `معامل الوحدة غير صالح للصنف ${prod.name}`, 'INVALID_UNIT_FACTOR');
            }
            const unitFactor = round3(rawFactor);
            const srcStockMap = safeStockMap(prod.stock_per_warehouse);
            const availableSnapshot = round3(Number(srcStockMap[srcWh.id] || 0));

            await client.query(
              `INSERT INTO stock_transfer_request_items (id, transfer_id, product_id, product_code, product_barcode, product_name, unit, unit_factor, requested_qty, available_qty_snapshot, notes)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
              [
                generateServerId('STI'), id, prod.id, String(prod.code || '').slice(0, 64), String(prod.barcode || '').slice(0, 64),
                prod.name, unitName, unitFactor,
                requestedQty, availableSnapshot, String(item.notes || '').trim(),
              ]
            );
          }

          const row = (await client.query('SELECT * FROM stock_transfer_requests WHERE id = $1', [id])).rows[0];
          const itRows = (await client.query('SELECT * FROM stock_transfer_request_items WHERE transfer_id = $1', [id])).rows;
          const transfer = mapPgTransferRequest(row, itRows);
          if (scopedIdem) {
            await savePgIdempotency(client, scopedIdem, actor, endpoint, { transfer });
          }
          return { transfer, deduplicated: false };
        });
        break;
      } catch (err) {
        if (attempt < 3 && isStockTransferSeqError(err)) {
          await resyncStockTransferSequencePg();
          continue;
        }
        throw err;
      }
    }

    if (!created.deduplicated) {
      await recordAuditLog({
        userId: actor.id,
        userName: actorName,
        action: `إنشاء مسودة طلب تحويل مخزني (${created.transfer.transferNumber})`,
        module: 'تحويل الأصناف',
        recordId: created.transfer.id,
      });
    }
    return created;
  }

  const { ensureRepVanWarehouseJsonTx } = await import('./inventoryAdminStore.js');
  const created = await withJsonTransaction((db) => {
    if (scopedIdem) {
      const dup = findJsonIdempotency(scopedIdem);
      if (dup?.transfer) return { transfer: dup.transfer, deduplicated: true };
    }

    let sourceWarehouseId = initialSourceWhId;
    let targetWarehouseId = initialTargetWhId;

    if (sourceWarehouseId.startsWith('VAN-') && !(db.warehouses || []).some((w) => w.id === sourceWarehouseId)) {
      sourceWarehouseId = '';
    }
    if (targetWarehouseId.startsWith('VAN-') && !(db.warehouses || []).some((w) => w.id === targetWarehouseId)) {
      targetWarehouseId = '';
    }

    if (!sourceWarehouseId && payload.sourceRepId) {
      const rep = (db.representatives || []).find((x) => x.id === payload.sourceRepId);
      if (!rep) throw new AppError(404, 'المندوب المصدر غير موجود', 'REP_NOT_FOUND');
      if (rep.warehouseId) sourceWarehouseId = rep.warehouseId;
      const repName = rep.name || payload.sourceRepName || '';
      if (!sourceWarehouseId && repName) {
        const wh = ensureRepVanWarehouseJsonTx(db, repName, actor, payload.sourceRepId);
        sourceWarehouseId = wh.warehouse.id;
      }
    }

    if (!targetWarehouseId && payload.targetRepId) {
      const rep = (db.representatives || []).find((x) => x.id === payload.targetRepId);
      if (!rep) throw new AppError(404, 'المندوب الوجهة غير موجود', 'REP_NOT_FOUND');
      if (rep.warehouseId) targetWarehouseId = rep.warehouseId;
      const repName = rep.name || payload.targetRepName || '';
      if (!targetWarehouseId && repName) {
        const wh = ensureRepVanWarehouseJsonTx(db, repName, actor, payload.targetRepId);
        targetWarehouseId = wh.warehouse.id;
      }
    }

    if (!sourceWarehouseId || !targetWarehouseId || sourceWarehouseId === targetWarehouseId) {
      throw new AppError(400, 'يجب اختيار مصدر ووجهة مختلفين للتحويل', 'INVALID_WAREHOUSES');
    }

    const srcWh = db.warehouses.find((w) => w.id === sourceWarehouseId);
    const dstWh = db.warehouses.find((w) => w.id === targetWarehouseId);
    if (!srcWh || !dstWh) throw new AppError(404, 'المستودع المصدر أو الوجهة غير موجود', 'WAREHOUSE_NOT_FOUND');

    const seq = nextJsonSequence(db, 'stockTransferNo', db.stockTransferRequests, 'transferNumber', /^STR-(\d+)$/i);
    const transferNumber = `STR-${String(seq).padStart(5, '0')}`;

    const items = rawItems.map((item) => {
      const prodId = typeof item?.productId === 'string' ? item.productId.trim() : '';
      if (!item || typeof item !== 'object' || !prodId || prodId.length > 64) {
        throw new AppError(400, 'يجب تحديد الصنف لكل بند في طلب التحويل', 'PRODUCT_REQUIRED');
      }
      const prod = db.products.find((p) => p.id === prodId);
      if (!prod) throw new AppError(404, `الصنف غير موجود (${prodId})`, 'PRODUCT_NOT_FOUND');
      const rawQty = Number(item.requestedQty);
      if (!Number.isFinite(rawQty) || rawQty <= 0) {
        throw new AppError(400, `الكمية المطلوبة غير صالحة للصنف ${prod.name}`, 'INVALID_QTY');
      }
      const requestedQty = round3(rawQty);
      if (requestedQty <= 0) throw new AppError(400, `الكمية المطلوبة غير صالحة للصنف ${prod.name}`, 'INVALID_QTY');
      const unitName = String(item.unit || prod.baseUnit || 'قطعة').slice(0, 32);
      const unitObj = (prod.units || []).find((u) => u.name === unitName);
      const rawFactor = unitObj ? Number(unitObj.conversionFactor || 1) : Number(item.unitFactor ?? 1);
      if (!Number.isFinite(rawFactor) || rawFactor <= 0) {
        throw new AppError(400, `معامل الوحدة غير صالح للصنف ${prod.name}`, 'INVALID_UNIT_FACTOR');
      }
      const srcStockMap = safeStockMap(prod.stockPerWarehouse);
      return {
        id: generateServerId('STI'),
        productId: prod.id,
        productCode: String(prod.code || '').slice(0, 64),
        productBarcode: String(prod.barcode || '').slice(0, 64),
        productName: prod.name,
        unit: unitName,
        unitFactor: round3(rawFactor),
        requestedQty,
        availableQtySnapshot: round3(Number(srcStockMap[srcWh.id] || 0)),
        notes: String(item.notes || '').trim(),
      };
    });

    const record = {
      id,
      transferNumber,
      date: dateStr,
      sourceWarehouseId: srcWh.id,
      sourceWarehouseName: srcWh.name,
      targetWarehouseId: dstWh.id,
      targetWarehouseName: dstWh.name,
      transferType,
      status: 'draft',
      reason,
      notes,
      idempotencyKey: scopedIdem || undefined,
      createdByUserId: actor.id,
      createdBy: actorName,
      items,
      createdAt: now,
      updatedAt: now,
    };
    db.stockTransferRequests.unshift(record);
    if (scopedIdem) {
      saveJsonIdempotency(scopedIdem, { transfer: record });
    }
    return { transfer: record, deduplicated: false };
  });

  if (!created.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: actorName,
      action: `إنشاء مسودة طلب تحويل مخزني (${created.transfer.transferNumber})`,
      module: 'تحويل الأصناف',
      recordId: created.transfer.id,
    });
  }
  return created;
}

export async function submitStockTransferRequest(id, actor, idempotencyKey = '') {
  const actorName = safeActorName(actor);
  const cleanIdem = String(idempotencyKey || '').trim();
  const endpoint = `POST /api/stock-transfers/${id}/submit`;
  const scopedIdem = cleanIdem ? buildScopedIdemKey(endpoint, actor, cleanIdem) : '';
  const now = nowIso();
  if (await isPgMode()) {
    const out = await withTransaction(async (client) => {
      if (scopedIdem) {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup?.transfer) return { transfer: dup.transfer, deduplicated: true };
      }
      const row = (await client.query('SELECT * FROM stock_transfer_requests WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!row) throw new AppError(404, 'طلب التحويل غير موجود', 'NOT_FOUND');
      if (row.status !== 'draft') throw new AppError(409, 'الطلب مُرسل أو تم البت فيه مسبقاً', 'INVALID_STATE');
      await client.query(`UPDATE stock_transfer_requests SET status = 'submitted', submitted_at = $1, updated_at = $1 WHERE id = $2`, [now, id]);
      const next = (await client.query('SELECT * FROM stock_transfer_requests WHERE id = $1', [id])).rows[0];
      const itRows = (await client.query('SELECT * FROM stock_transfer_request_items WHERE transfer_id = $1', [id])).rows;
      const transfer = mapPgTransferRequest(next, itRows);
      if (scopedIdem) await savePgIdempotency(client, scopedIdem, actor, endpoint, { transfer });
      return { transfer, deduplicated: false };
    });
    if (!out.deduplicated) {
      await recordAuditLog({ userId: actor.id, userName: actorName, action: `إرسال طلب تحويل للاعتماد (${out.transfer.transferNumber})`, module: 'تحويل الأصناف', recordId: id });
    }
    return out;
  }

  const out = await withJsonTransaction((db) => {
    if (scopedIdem) {
      const dup = findJsonIdempotency(scopedIdem);
      if (dup?.transfer) return { transfer: dup.transfer, deduplicated: true };
    }
    const cur = db.stockTransferRequests.find((t) => t.id === id);
    if (!cur) throw new AppError(404, 'طلب التحويل غير موجود', 'NOT_FOUND');
    if (cur.status !== 'draft') throw new AppError(409, 'الطلب مُرسل أو تم البت فيه مسبقاً', 'INVALID_STATE');
    cur.status = 'submitted';
    cur.submittedAt = now;
    cur.updatedAt = now;
    if (scopedIdem) saveJsonIdempotency(scopedIdem, { transfer: cur });
    return { transfer: cur, deduplicated: false };
  });
  if (!out.deduplicated) {
    await recordAuditLog({ userId: actor.id, userName: actorName, action: `إرسال طلب تحويل للاعتماد (${out.transfer.transferNumber})`, module: 'تحويل الأصناف', recordId: id });
  }
  return out;
}

export async function approveStockTransferRequest(id, { notes = '' } = {}, actor, idempotencyKey = '') {
  if (!actor || !actor.id || !actor.role || actor.role === 'representative' || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للمندوبين أو العملاء باعتماد طلبات التحويل المخزني', 'FORBIDDEN_TRANSFER_APPROVE');
  }
  const actorName = safeActorName(actor);
  const cleanIdem = String(idempotencyKey || '').trim();
  const endpoint = `POST /api/stock-transfers/${id}/approve`;
  const scopedIdem = cleanIdem ? buildScopedIdemKey(endpoint, actor, cleanIdem) : '';
  const now = nowIso();
  if (await isPgMode()) {
    const out = await withTransaction(async (client) => {
      if (scopedIdem) {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup?.transfer) return { transfer: dup.transfer, deduplicated: true };
      }
      const row = (await client.query('SELECT * FROM stock_transfer_requests WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!row) throw new AppError(404, 'طلب التحويل غير موجود', 'NOT_FOUND');
      if (row.status !== 'draft' && row.status !== 'submitted') {
        throw new AppError(409, 'تم اعتماد أو تنفيذ أو رفض طلب التحويل مسبقاً', 'ALREADY_DECIDED');
      }
      const nextNotes = notes ? `${row.notes ? `${row.notes} | ` : ''}${notes}` : row.notes;
      await client.query(
        `UPDATE stock_transfer_requests SET status = 'approved', notes = $1, approved_by_user_id = $2, approved_by = $3, approved_at = $4, updated_at = $4 WHERE id = $5`,
        [nextNotes, actor.id, actorName, now, id]
      );
      const next = (await client.query('SELECT * FROM stock_transfer_requests WHERE id = $1', [id])).rows[0];
      const itRows = (await client.query('SELECT * FROM stock_transfer_request_items WHERE transfer_id = $1', [id])).rows;
      const transfer = mapPgTransferRequest(next, itRows);
      if (scopedIdem) await savePgIdempotency(client, scopedIdem, actor, endpoint, { transfer });
      return { transfer, deduplicated: false };
    });
    if (!out.deduplicated) {
      await recordAuditLog({ userId: actor.id, userName: actorName, action: `اعتماد طلب التحويل (${out.transfer.transferNumber})`, module: 'تحويل الأصناف', recordId: id });
    }
    return out;
  }

  const out = await withJsonTransaction((db) => {
    if (scopedIdem) {
      const dup = findJsonIdempotency(scopedIdem);
      if (dup?.transfer) return { transfer: dup.transfer, deduplicated: true };
    }
    const cur = db.stockTransferRequests.find((t) => t.id === id);
    if (!cur) throw new AppError(404, 'طلب التحويل غير موجود', 'NOT_FOUND');
    if (cur.status !== 'draft' && cur.status !== 'submitted') {
      throw new AppError(409, 'تم اعتماد أو تنفيذ أو رفض طلب التحويل مسبقاً', 'ALREADY_DECIDED');
    }
    if (notes) cur.notes = `${cur.notes ? `${cur.notes} | ` : ''}${notes}`;
    cur.status = 'approved';
    cur.approvedByUserId = actor.id;
    cur.approvedBy = actorName;
    cur.approvedAt = now;
    cur.updatedAt = now;
    if (scopedIdem) saveJsonIdempotency(scopedIdem, { transfer: cur });
    return { transfer: cur, deduplicated: false };
  });
  if (!out.deduplicated) {
    await recordAuditLog({ userId: actor.id, userName: actorName, action: `اعتماد طلب التحويل (${out.transfer.transferNumber})`, module: 'تحويل الأصناف', recordId: id });
  }
  return out;
}

export async function rejectStockTransferRequest(id, { reason } = {}, actor, idempotencyKey = '') {
  if (!actor || !actor.id || !actor.role || actor.role === 'representative' || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للمندوبين أو العملاء برفض طلبات التحويل المخزني', 'FORBIDDEN_TRANSFER_REJECT');
  }
  const actorName = safeActorName(actor);
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) throw new AppError(400, 'يرجى كتابة سبب رفض التحويل', 'REASON_REQUIRED');
  const cleanIdem = String(idempotencyKey || '').trim();
  const endpoint = `POST /api/stock-transfers/${id}/reject`;
  const scopedIdem = cleanIdem ? buildScopedIdemKey(endpoint, actor, cleanIdem) : '';
  const now = nowIso();

  if (await isPgMode()) {
    const out = await withTransaction(async (client) => {
      if (scopedIdem) {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup?.transfer) return { transfer: dup.transfer, deduplicated: true };
      }
      const row = (await client.query('SELECT * FROM stock_transfer_requests WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!row) throw new AppError(404, 'طلب التحويل غير موجود', 'NOT_FOUND');
      if (row.status === 'executed' || row.status === 'rejected') {
        throw new AppError(409, 'لا يمكن رفض طلب تم تنفيذه أو رفضه مسبقاً', 'ALREADY_DECIDED');
      }
      await client.query(
        `UPDATE stock_transfer_requests SET status = 'rejected', rejection_reason = $1, approved_by_user_id = $2, approved_by = $3, approved_at = $4, updated_at = $4 WHERE id = $5`,
        [cleanReason, actor.id, actorName, now, id]
      );
      const next = (await client.query('SELECT * FROM stock_transfer_requests WHERE id = $1', [id])).rows[0];
      const itRows = (await client.query('SELECT * FROM stock_transfer_request_items WHERE transfer_id = $1', [id])).rows;
      const transfer = mapPgTransferRequest(next, itRows);
      if (scopedIdem) await savePgIdempotency(client, scopedIdem, actor, endpoint, { transfer });
      return { transfer, deduplicated: false };
    });
    if (!out.deduplicated) {
      await recordAuditLog({ userId: actor.id, userName: actorName, action: `رفض طلب التحويل (${out.transfer.transferNumber})`, module: 'تحويل الأصناف', recordId: id, notes: cleanReason });
    }
    return out;
  }

  const out = await withJsonTransaction((db) => {
    if (scopedIdem) {
      const dup = findJsonIdempotency(scopedIdem);
      if (dup?.transfer) return { transfer: dup.transfer, deduplicated: true };
    }
    const cur = db.stockTransferRequests.find((t) => t.id === id);
    if (!cur) throw new AppError(404, 'طلب التحويل غير موجود', 'NOT_FOUND');
    if (cur.status === 'executed' || cur.status === 'rejected') {
      throw new AppError(409, 'لا يمكن رفض طلب تم تنفيذه أو رفضه مسبقاً', 'ALREADY_DECIDED');
    }
    cur.status = 'rejected';
    cur.rejectionReason = cleanReason;
    cur.approvedByUserId = actor.id;
    cur.approvedBy = actorName;
    cur.approvedAt = now;
    cur.updatedAt = now;
    if (scopedIdem) saveJsonIdempotency(scopedIdem, { transfer: cur });
    return { transfer: cur, deduplicated: false };
  });
  if (!out.deduplicated) {
    await recordAuditLog({ userId: actor.id, userName: actorName, action: `رفض طلب التحويل (${out.transfer.transferNumber})`, module: 'تحويل الأصناف', recordId: id, notes: cleanReason });
  }
  return out;
}

export async function executeStockTransferRequest(id, actor, idempotencyKey = '') {
  if (!actor || !actor.id || !actor.role || actor.role === 'representative' || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للمندوبين أو العملاء بتنفيذ التحويلات المخزنية', 'FORBIDDEN_TRANSFER_EXECUTE');
  }
  const actorName = safeActorName(actor);
  const cleanIdem = String(idempotencyKey || '').trim();
  const endpoint = `POST /api/stock-transfers/${id}/execute`;
  const scopedIdem = cleanIdem ? buildScopedIdemKey(endpoint, actor, cleanIdem) : '';
  const now = nowIso();
  const dateStr = todayIso();

  if (await isPgMode()) {
    const executed = await withTransaction(async (client) => {
      if (scopedIdem) {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup?.transfer) return { transfer: dup.transfer, deduplicated: true };
      }
      const row = (await client.query('SELECT * FROM stock_transfer_requests WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!row) throw new AppError(404, 'طلب التحويل غير موجود', 'NOT_FOUND');
      if (row.status === 'executed') {
        throw new AppError(409, 'تم تنفيذ هذا التحويل مسبقاً ولا يمكن تكرار التنفيذ', 'ALREADY_EXECUTED');
      }
      if (row.status !== 'approved') {
        throw new AppError(409, 'يجب اعتماد طلب التحويل أولاً قبل التنفيذ المخزني', 'NOT_APPROVED');
      }
      if (row.source_warehouse_id === row.target_warehouse_id) {
        throw new AppError(400, 'لا يمكن التحويل إلى نفس المستودع', 'INVALID_WAREHOUSES');
      }

      const srcWh = (await client.query('SELECT id, name FROM warehouses WHERE id = $1 LIMIT 1', [row.source_warehouse_id])).rows[0];
      const dstWh = (await client.query('SELECT id, name FROM warehouses WHERE id = $1 LIMIT 1', [row.target_warehouse_id])).rows[0];
      if (!srcWh || !dstWh) throw new AppError(404, 'المستودع المصدر أو الوجهة غير موجود', 'WAREHOUSE_NOT_FOUND');

      const items = (await client.query('SELECT * FROM stock_transfer_request_items WHERE transfer_id = $1 ORDER BY product_id ASC FOR UPDATE', [id])).rows;
      if (!items.length) {
        throw new AppError(400, 'لا توجد أصناف مسجلة داخل طلب التحويل', 'EMPTY_ITEMS');
      }

      const stRes = await client.query('SELECT allow_negative_stock FROM system_settings LIMIT 1');
      const allowNeg = Boolean(stRes.rows[0]?.allow_negative_stock);

      const lockedProds = new Map();
      const totalRequestedByProduct = new Map();
      for (const it of items) {
        if (!lockedProds.has(it.product_id)) {
          const prod = (await client.query('SELECT * FROM products WHERE id = $1 FOR UPDATE', [it.product_id])).rows[0];
          if (!prod) throw new AppError(404, `الصنف غير موجود (${it.product_name})`, 'PRODUCT_NOT_FOUND');
          lockedProds.set(it.product_id, prod);
        }
        const reqQty = Number(it.requested_qty || 0);
        const unitFactor = Math.max(0.001, Number(it.unit_factor || 1));
        if (!Number.isFinite(reqQty) || reqQty <= 0) {
          throw new AppError(400, `الكمية المطلوبة غير صالحة للصنف (${it.product_name})`, 'INVALID_QTY');
        }
        const baseQty = round3(reqQty * unitFactor);
        totalRequestedByProduct.set(it.product_id, round3((totalRequestedByProduct.get(it.product_id) || 0) + baseQty));
      }

      if (!allowNeg) {
        for (const [productId, totalBaseQty] of totalRequestedByProduct.entries()) {
          const prod = lockedProds.get(productId);
          const stockMapCheck = safeStockMap(prod?.stock_per_warehouse);
          const liveSourceQty = round3(Number(stockMapCheck[row.source_warehouse_id] || 0));
          if (liveSourceQty < totalBaseQty) {
            throw new AppError(
              409,
              `الرصيد المتاح حالياً في ${row.source_warehouse_name} للصنف (${prod.name}) هو ${liveSourceQty} ولا يكفي لتحويل ${totalBaseQty}`,
              'INSUFFICIENT_STOCK'
            );
          }
        }
      }

      const actorCtx = await resolveActorIdentityPgTx(client, actor);
      for (const it of items) {
        const prod = lockedProds.get(it.product_id);
        const stockMap = safeStockMap(prod.stock_per_warehouse);
        const baseQty = round3(Number(it.requested_qty || 0) * Math.max(0.001, Number(it.unit_factor || 1)));
        const liveSourceQty = round3(Number(stockMap[row.source_warehouse_id] || 0));
        const liveTargetQty = round3(Number(stockMap[row.target_warehouse_id] || 0));
        if (!allowNeg && liveSourceQty < baseQty) {
          throw new AppError(
            409,
            `الرصيد المتاح حالياً في ${row.source_warehouse_name} للصنف (${prod.name}) هو ${liveSourceQty} ولا يكفي لتحويل ${baseQty}`,
            'INSUFFICIENT_STOCK'
          );
        }
        const nextSourceQty = round3(liveSourceQty - baseQty);
        const nextTargetQty = round3(liveTargetQty + baseQty);
        stockMap[row.source_warehouse_id] = nextSourceQty;
        stockMap[row.target_warehouse_id] = nextTargetQty;
        prod.stock_per_warehouse = stockMap;

        await client.query(`UPDATE products SET stock_per_warehouse = $1, updated_at = $2 WHERE id = $3`, [JSON.stringify(stockMap), now, prod.id]);
        await client.query(`UPDATE stock_transfer_request_items SET executed_qty = $1 WHERE id = $2`, [Number(it.requested_qty), it.id]);

        const mvOutId = generateServerId('SM');
        const mvInId = generateServerId('SM');
        await client.query(
          `INSERT INTO stock_movements (id, movement_number, date, movement_type, product_id, product_name, warehouse_id, warehouse_name, target_warehouse_id, target_warehouse_name, quantity, unit, unit_factor, unit_cost, balance_before, balance_after, related_doc_type, related_doc_id, related_doc_number, notes, created_by_user_id, created_by, actor_identity_id, actor_employee_id, acting_role, created_at)
           VALUES ($1,$2,$3,'transfer_out',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'stock_transfer',$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
          [
            mvOutId, mvOutId, dateStr, prod.id, prod.name,
            row.source_warehouse_id, row.source_warehouse_name,
            row.target_warehouse_id, row.target_warehouse_name,
            baseQty, String(it.unit || prod.base_unit || 'قطعة').slice(0, 32), Number(it.unit_factor || 1),
            Number(prod.purchase_price || 0), liveSourceQty, nextSourceQty, row.id, row.transfer_number,
            `صرف تحويل مخزني (${row.transfer_number}) إلى ${row.target_warehouse_name}`,
            actor.id, actorName,
            actorCtx.actorIdentityId || null,
            actorCtx.actorEmployeeId || null,
            String(actorCtx.actingRole || actor.role || '').slice(0, 32) || null,
            now,
          ]
        );
        await client.query(
          `INSERT INTO stock_movements (id, movement_number, date, movement_type, product_id, product_name, warehouse_id, warehouse_name, target_warehouse_id, target_warehouse_name, quantity, unit, unit_factor, unit_cost, balance_before, balance_after, related_doc_type, related_doc_id, related_doc_number, notes, created_by_user_id, created_by, actor_identity_id, actor_employee_id, acting_role, created_at)
           VALUES ($1,$2,$3,'transfer_in',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'stock_transfer',$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
          [
            mvInId, mvInId, dateStr, prod.id, prod.name,
            row.target_warehouse_id, row.target_warehouse_name,
            row.source_warehouse_id, row.source_warehouse_name,
            baseQty, String(it.unit || prod.base_unit || 'قطعة').slice(0, 32), Number(it.unit_factor || 1),
            Number(prod.purchase_price || 0), liveTargetQty, nextTargetQty, row.id, row.transfer_number,
            `استلام تحويل مخزني (${row.transfer_number}) من ${row.source_warehouse_name}`,
            actor.id, actorName,
            actorCtx.actorIdentityId || null,
            actorCtx.actorEmployeeId || null,
            String(actorCtx.actingRole || actor.role || '').slice(0, 32) || null,
            now,
          ]
        );
      }

      await client.query(
        `UPDATE stock_transfer_requests SET status = 'executed', executed_by_user_id = $1, executed_by = $2, executed_at = $3, updated_at = $3 WHERE id = $4`,
        [actor.id, actorName, now, id]
      );
      const backInStockTransition = await evaluateBackInStockTransitionsPgTx(client, {
        productIds: items.map((it) => it.product_id),
        triggerSource: 'stock_transfer_request',
        triggerDocId: row.id,
        triggerDocNumber: row.transfer_number,
        actor,
      });
      const next = (await client.query('SELECT * FROM stock_transfer_requests WHERE id = $1', [id])).rows[0];
      const itRows = (await client.query('SELECT * FROM stock_transfer_request_items WHERE transfer_id = $1', [id])).rows;
      const transfer = mapPgTransferRequest(next, itRows);
      if (scopedIdem) await savePgIdempotency(client, scopedIdem, actor, endpoint, { transfer });
      return { transfer, deduplicated: false, backInStockTransition };
    });

    if (!executed.deduplicated) {
      emitBackInStockEvents(executed.backInStockTransition, actor);
      await recordAuditLog({
        userId: actor.id,
        userName: actorName,
        action: `تنفيذ تحويل الأصناف (${executed.transfer.transferNumber}) من ${executed.transfer.sourceWarehouseName} إلى ${executed.transfer.targetWarehouseName}`,
        module: 'تحويل الأصناف',
        recordId: id,
      });
    }
    const { backInStockTransition: _omitTrf, ...cleanTrf } = executed;
    return cleanTrf;
  }

  // JSON Ledger mode
  const executed = await withJsonTransaction((db) => {
    if (scopedIdem) {
      const dup = findJsonIdempotency(scopedIdem);
      if (dup?.transfer) return { transfer: dup.transfer, deduplicated: true };
    }
    const cur = db.stockTransferRequests.find((t) => t.id === id);
    if (!cur) throw new AppError(404, 'طلب التحويل غير موجود', 'NOT_FOUND');
    if (cur.status === 'executed') {
      throw new AppError(409, 'تم تنفيذ هذا التحويل مسبقاً ولا يمكن تكرار التنفيذ', 'ALREADY_EXECUTED');
    }
    if (cur.status !== 'approved') {
      throw new AppError(409, 'يجب اعتماد طلب التحويل أولاً قبل التنفيذ المخزني', 'NOT_APPROVED');
    }
    if (cur.sourceWarehouseId === cur.targetWarehouseId) {
      throw new AppError(400, 'لا يمكن التحويل إلى نفس المستودع', 'INVALID_WAREHOUSES');
    }
    const srcWh = (db.warehouses || []).find((w) => w.id === cur.sourceWarehouseId);
    const dstWh = (db.warehouses || []).find((w) => w.id === cur.targetWarehouseId);
    if (!srcWh || !dstWh) throw new AppError(404, 'المستودع المصدر أو الوجهة غير موجود', 'WAREHOUSE_NOT_FOUND');
    if (!Array.isArray(cur.items) || !cur.items.length) {
      throw new AppError(400, 'لا توجد أصناف مسجلة داخل طلب التحويل', 'EMPTY_ITEMS');
    }

    const allowNeg = Boolean(db.settings?.allowNegativeStock);
    const totalRequestedByProduct = new Map();
    const planned = cur.items.map((it) => {
      const prod = db.products.find((p) => p.id === it.productId);
      if (!prod) throw new AppError(404, `الصنف غير موجود (${it.productName})`, 'PRODUCT_NOT_FOUND');
      const reqQty = Number(it.requestedQty || 0);
      const unitFactor = Math.max(0.001, Number(it.unitFactor || 1));
      if (!Number.isFinite(reqQty) || reqQty <= 0) {
        throw new AppError(400, `الكمية المطلوبة غير صالحة للصنف (${prod.name})`, 'INVALID_QTY');
      }
      const baseQty = round3(reqQty * unitFactor);
      const nextSum = round3((totalRequestedByProduct.get(prod.id) || 0) + baseQty);
      totalRequestedByProduct.set(prod.id, nextSum);
      const liveSourceQty = round3(Number(safeStockMap(prod.stockPerWarehouse)[cur.sourceWarehouseId] || 0));
      if (!allowNeg && liveSourceQty < nextSum) {
        throw new AppError(
          409,
          `الرصيد المتاح حالياً في ${cur.sourceWarehouseName} للصنف (${prod.name}) هو ${liveSourceQty} ولا يكفي لتحويل ${nextSum}`,
          'INSUFFICIENT_STOCK'
        );
      }
      return { it, prod, baseQty, unitFactor };
    });

    const actorCtxJson = resolveActorIdentityJsonTx(db, actor);
    for (const { it, prod, baseQty, unitFactor } of planned) {
      const currentMap = safeStockMap(prod.stockPerWarehouse);
      const srcBal = round3(Number(currentMap[cur.sourceWarehouseId] || 0));
      const dstBal = round3(Number(currentMap[cur.targetWarehouseId] || 0));
      const nextSrcBal = round3(srcBal - baseQty);
      const nextDstBal = round3(dstBal + baseQty);
      prod.stockPerWarehouse = {
        ...currentMap,
        [cur.sourceWarehouseId]: nextSrcBal,
        [cur.targetWarehouseId]: nextDstBal,
      };
      it.executedQty = Number(it.requestedQty);
      const mvOutId = generateServerId('SM');
      const mvInId = generateServerId('SM');
      db.stockMovements.unshift(
        {
          id: mvOutId,
          movementNumber: mvOutId,
          date: dateStr,
          type: 'transfer_out',
          productId: prod.id,
          productName: prod.name,
          warehouseId: cur.sourceWarehouseId,
          warehouseName: cur.sourceWarehouseName,
          targetWarehouseId: cur.targetWarehouseId,
          targetWarehouseName: cur.targetWarehouseName,
          quantity: baseQty,
          unit: it.unit || prod.baseUnit || 'قطعة',
          unitFactor,
          balanceBefore: srcBal,
          balanceAfter: nextSrcBal,
          unitCost: Number(prod.purchasePrice || 0),
          relatedDocType: 'stock_transfer',
          referenceId: cur.id,
          referenceNumber: cur.transferNumber,
          notes: `صرف تحويل مخزني (${cur.transferNumber}) إلى ${cur.targetWarehouseName}`,
          createdByUserId: actor.id,
          createdBy: actorName,
          actorIdentityId: actorCtxJson.actorIdentityId,
          actorEmployeeId: actorCtxJson.actorEmployeeId,
          actingRole: actorCtxJson.actingRole,
          createdAt: now,
        },
        {
          id: mvInId,
          movementNumber: mvInId,
          date: dateStr,
          type: 'transfer_in',
          productId: prod.id,
          productName: prod.name,
          warehouseId: cur.targetWarehouseId,
          warehouseName: cur.targetWarehouseName,
          targetWarehouseId: cur.sourceWarehouseId,
          targetWarehouseName: cur.sourceWarehouseName,
          quantity: baseQty,
          unit: it.unit || prod.baseUnit || 'قطعة',
          unitFactor,
          balanceBefore: dstBal,
          balanceAfter: nextDstBal,
          unitCost: Number(prod.purchasePrice || 0),
          relatedDocType: 'stock_transfer',
          referenceId: cur.id,
          referenceNumber: cur.transferNumber,
          notes: `استلام تحويل مخزني (${cur.transferNumber}) من ${cur.sourceWarehouseName}`,
          createdByUserId: actor.id,
          createdBy: actorName,
          actorIdentityId: actorCtxJson.actorIdentityId,
          actorEmployeeId: actorCtxJson.actorEmployeeId,
          actingRole: actorCtxJson.actingRole,
          createdAt: now,
        }
      );
    }

    cur.status = 'executed';
    cur.executedByUserId = actor.id;
    cur.executedBy = actorName;
    cur.executedAt = now;
    cur.updatedAt = now;
    const backInStockTransition = evaluateBackInStockTransitionsJsonTx(db, {
      productIds: planned.map((p) => p.prod.id),
      triggerSource: 'stock_transfer_request',
      triggerDocId: cur.id,
      triggerDocNumber: cur.transferNumber,
      actor,
    });
    if (scopedIdem) saveJsonIdempotency(scopedIdem, { transfer: cur });
    return { transfer: cur, deduplicated: false, backInStockTransition };
  });

  if (!executed.deduplicated) {
    emitBackInStockEvents(executed.backInStockTransition, actor);
    await recordAuditLog({
      userId: actor.id,
      userName: actorName,
      action: `تنفيذ تحويل الأصناف (${executed.transfer.transferNumber}) من ${executed.transfer.sourceWarehouseName} إلى ${executed.transfer.targetWarehouseName}`,
      module: 'تحويل الأصناف',
      recordId: id,
    });
  }
  const { backInStockTransition: _omitTrfJson, ...cleanTrfJson } = executed;
  return cleanTrfJson;
}
