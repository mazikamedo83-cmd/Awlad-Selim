import { getPool, withTransaction } from '../postgres.js';
import { readJsonDatabase, withJsonTransaction } from '../jsonLedger.js';
import { generateServerId } from '../../utils/crypto.js';
import { AppError, nowIso, round2, buildPgInPredicate } from '../../utils/errors.js';
import { isPgMode, isoTimestamp } from './mode.js';
import { recordAuditLog } from './authStore.js';

const GLOBAL_SETTINGS_ROW_ID = 'default';
const MAX_MIN_ORDER_AMOUNT = 100000000;

export function assertMinOrderManager(user) {
  if (!user) {
    throw new AppError(401, 'يجب تسجيل الدخول أولًا', 'UNAUTHORIZED');
  }
  const role = String(user.role || '').toLowerCase();
  if (role === 'customer' || role === 'representative') {
    throw new AppError(403, 'تعديل إعدادات الحد الأدنى للطلبات مخصص للأدمن أو أصحاب صلاحية إعدادات النظام فقط', 'FORBIDDEN');
  }
  if (role === 'admin') return;
  if (user.permissions && user.permissions.canManageSettings === true) return;
  throw new AppError(403, 'تعديل إعدادات الحد الأدنى للطلبات مخصص للأدمن أو أصحاب صلاحية إعدادات النظام فقط', 'FORBIDDEN');
}

export function normalizeMinOrderAmount(raw, fieldLabel = 'قيمة الحد الأدنى') {
  if (raw === undefined || raw === null || raw === '') {
    throw new AppError(400, `${fieldLabel} مطلوبة`, 'INVALID_MIN_ORDER_AMOUNT');
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > MAX_MIN_ORDER_AMOUNT) {
    throw new AppError(
      400,
      `${fieldLabel} يجب أن تكون رقمًا صحيحًا غير سالب (0 أو أكثر)`,
      'INVALID_MIN_ORDER_AMOUNT'
    );
  }
  return round2(num);
}

export function evaluateMinOrderCheck(orderTotal, minInfo) {
  const currentTotal = round2(Math.max(0, Number(orderTotal || 0)));
  const minAmount = round2(Math.max(0, Number(minInfo?.effectiveMinAmount ?? 0)));
  const allowed = currentTotal + 1e-9 >= minAmount;
  const remainingAmount = allowed ? 0 : round2(Math.max(0, minAmount - currentTotal));
  return {
    allowed,
    minOrderAmount: minAmount,
    defaultMinOrderAmount: round2(Math.max(0, Number(minInfo?.defaultMinAmount ?? minAmount))),
    customMinOrderAmount:
      minInfo?.customMinAmount !== null && minInfo?.customMinAmount !== undefined
        ? round2(Math.max(0, Number(minInfo.customMinAmount)))
        : null,
    source: minInfo?.source === 'customer_override' ? 'customer_override' : 'global_default',
    currentOrderTotal: currentTotal,
    remainingAmount,
    currency: 'ج.م',
    messageAr: allowed
      ? ''
      : `الحد الأدنى للطلب هو ${minAmount} جنيه، وقيمة طلبك الحالية ${currentTotal} جنيه، والمتبقي لإتمام الطلب ${remainingAmount} جنيه.`,
  };
}

function ensureJsonMinOrderState(db) {
  if (!db.storeOrderSettings || typeof db.storeOrderSettings !== 'object') {
    db.storeOrderSettings = {
      id: GLOBAL_SETTINGS_ROW_ID,
      defaultMinOrderAmount: 1500,
      updatedByUserId: null,
      updatedByName: 'system',
      updatedAt: nowIso(),
    };
  }
  if (!Array.isArray(db.customerMinOrderOverrides)) {
    db.customerMinOrderOverrides = [];
  }
  if (!Array.isArray(db.minOrderAuditLogs)) {
    db.minOrderAuditLogs = [];
  }
}

export async function resolveEffectiveMinOrderPgTx(client, customerId, { lock = false } = {}) {
  const lockSql = lock ? ' FOR SHARE' : '';
  const globalRes = await client.query(
    `SELECT default_min_order_amount FROM store_order_settings WHERE id = $1 LIMIT 1${lockSql}`,
    [GLOBAL_SETTINGS_ROW_ID]
  );
  if (!globalRes.rows[0]) {
    throw new AppError(
      500,
      'إعدادات الحد الأدنى للطلبات غير مهيأة في قاعدة البيانات. يرجى تشغيل الترحيلات أولًا.',
      'MIN_ORDER_SETTINGS_MISSING'
    );
  }
  const defaultMinAmount = round2(Number(globalRes.rows[0].default_min_order_amount));

  let customMinAmount = null;
  if (customerId) {
    const ovRes = await client.query(
      `SELECT min_order_amount FROM customer_min_order_overrides WHERE customer_id = $1 LIMIT 1${lockSql}`,
      [String(customerId)]
    );
    if (ovRes.rows[0]) {
      customMinAmount = round2(Number(ovRes.rows[0].min_order_amount));
    }
  }

  const hasOverride = customMinAmount !== null;
  return {
    effectiveMinAmount: hasOverride ? customMinAmount : defaultMinAmount,
    defaultMinAmount,
    customMinAmount,
    source: hasOverride ? 'customer_override' : 'global_default',
  };
}

export function resolveEffectiveMinOrderJsonTx(db, customerId) {
  ensureJsonMinOrderState(db);
  const defaultMinAmount = round2(Number(db.storeOrderSettings.defaultMinOrderAmount));
  const ov = customerId
    ? db.customerMinOrderOverrides.find((item) => item.customerId === String(customerId))
    : null;
  const customMinAmount = ov ? round2(Number(ov.minOrderAmount)) : null;
  const hasOverride = customMinAmount !== null;
  return {
    effectiveMinAmount: hasOverride ? customMinAmount : defaultMinAmount,
    defaultMinAmount,
    customMinAmount,
    source: hasOverride ? 'customer_override' : 'global_default',
  };
}

export async function assertCustomerOrderMeetsMinimumPgTx(client, customerId, orderTotal, { requesterType = 'customer' } = {}) {
  if (requesterType !== 'customer') return null;
  const minInfo = await resolveEffectiveMinOrderPgTx(client, customerId, { lock: true });
  const check = evaluateMinOrderCheck(orderTotal, minInfo);
  if (!check.allowed) {
    throw new AppError(400, check.messageAr, 'MIN_ORDER_NOT_MET', check);
  }
  return check;
}

export function assertCustomerOrderMeetsMinimumJsonTx(db, customerId, orderTotal, { requesterType = 'customer' } = {}) {
  if (requesterType !== 'customer') return null;
  const minInfo = resolveEffectiveMinOrderJsonTx(db, customerId);
  const check = evaluateMinOrderCheck(orderTotal, minInfo);
  if (!check.allowed) {
    throw new AppError(400, check.messageAr, 'MIN_ORDER_NOT_MET', check);
  }
  return check;
}

export async function getEffectiveMinOrderForCustomer(customerId) {
  if (await isPgMode()) {
    const pool = getPool();
    const info = await resolveEffectiveMinOrderPgTx(pool, customerId, { lock: false });
    return { ...info, currency: 'ج.م' };
  }
  const db = await readJsonDatabase();
  const info = resolveEffectiveMinOrderJsonTx(db, customerId);
  return { ...info, currency: 'ج.م' };
}

export async function getMinOrderAdminSettings() {
  if (await isPgMode()) {
    const pool = getPool();
    const [globalRes, ovRes, custRes, auditRes] = await Promise.all([
      pool.query(`SELECT * FROM store_order_settings WHERE id = $1 LIMIT 1`, [GLOBAL_SETTINGS_ROW_ID]),
      pool.query(
        `SELECT o.*, c.name AS customer_name, c.code AS customer_code, c.phone AS customer_phone, c.customer_group
         FROM customer_min_order_overrides o
         LEFT JOIN customers c ON c.id = o.customer_id
         ORDER BY o.updated_at DESC`
      ),
      pool.query(
        `SELECT id, code, name, phone, shop_name, customer_group, status
         FROM customers
         ORDER BY name ASC`
      ),
      pool.query(
        `SELECT * FROM min_order_audit_logs
         ORDER BY changed_at DESC
         LIMIT 100`
      ),
    ]);

    const globalRow = globalRes.rows[0];
    if (!globalRow) {
      throw new AppError(
        500,
        'إعدادات الحد الأدنى للطلبات غير مهيأة في قاعدة البيانات.',
        'MIN_ORDER_SETTINGS_MISSING'
      );
    }
    const defaultMinOrderAmount = round2(Number(globalRow.default_min_order_amount));
    const overrideByCustomerId = new Map();
    const overrides = ovRes.rows.map((r) => {
      const mapped = {
        id: r.id,
        customerId: r.customer_id,
        customerName: r.customer_name || '',
        customerCode: r.customer_code || '',
        customerPhone: r.customer_phone || '',
        customerGroup: r.customer_group || '',
        minOrderAmount: round2(Number(r.min_order_amount)),
        notes: r.notes || '',
        updatedByUserId: r.updated_by_user_id || null,
        updatedByName: r.updated_by_name || '',
        createdAt: isoTimestamp(r.created_at),
        updatedAt: isoTimestamp(r.updated_at),
      };
      overrideByCustomerId.set(r.customer_id, mapped);
      return mapped;
    });

    const customers = custRes.rows.map((c) => {
      const ov = overrideByCustomerId.get(c.id) || null;
      return {
        id: c.id,
        code: c.code || '',
        name: c.name || '',
        phone: c.phone || '',
        shopName: c.shop_name || '',
        customerGroup: c.customer_group || '',
        status: c.status || 'active',
        customMinOrderAmount: ov ? ov.minOrderAmount : null,
        overrideNotes: ov ? ov.notes : '',
        effectiveMinOrderAmount: ov ? ov.minOrderAmount : defaultMinOrderAmount,
        source: ov ? 'customer_override' : 'global_default',
        updatedAt: ov ? ov.updatedAt : null,
      };
    });

    const auditLogs = auditRes.rows.map((a) => ({
      id: a.id,
      scope: a.scope,
      customerId: a.customer_id || null,
      customerName: a.customer_name || '',
      action: a.action,
      oldAmount: a.old_amount !== null && a.old_amount !== undefined ? round2(Number(a.old_amount)) : null,
      newAmount: a.new_amount !== null && a.new_amount !== undefined ? round2(Number(a.new_amount)) : null,
      changedByUserId: a.changed_by_user_id || null,
      changedByName: a.changed_by_name || '',
      changedAt: isoTimestamp(a.changed_at),
    }));

    return {
      defaultMinOrderAmount,
      updatedByName: globalRow.updated_by_name || '',
      updatedAt: isoTimestamp(globalRow.updated_at),
      currency: 'ج.م',
      overrides,
      customers,
      auditLogs,
    };
  }

  const db = await readJsonDatabase();
  ensureJsonMinOrderState(db);
  const defaultMinOrderAmount = round2(Number(db.storeOrderSettings.defaultMinOrderAmount));
  const overrideByCustomerId = new Map(
    db.customerMinOrderOverrides.map((o) => [o.customerId, o])
  );
  const custById = new Map((db.customers || []).map((c) => [c.id, c]));
  const overrides = db.customerMinOrderOverrides
    .map((o) => {
      const c = custById.get(o.customerId);
      return {
        ...o,
        customerName: c?.name || '',
        customerCode: c?.code || '',
        customerPhone: c?.phone || '',
        customerGroup: c?.customerGroup || '',
      };
    })
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const customers = (db.customers || [])
    .map((c) => {
      const ov = overrideByCustomerId.get(c.id) || null;
      return {
        id: c.id,
        code: c.code || '',
        name: c.name || '',
        phone: c.phone || '',
        shopName: c.shopName || '',
        customerGroup: c.customerGroup || '',
        status: c.status || 'active',
        customMinOrderAmount: ov ? round2(Number(ov.minOrderAmount)) : null,
        overrideNotes: ov ? ov.notes || '' : '',
        effectiveMinOrderAmount: ov ? round2(Number(ov.minOrderAmount)) : defaultMinOrderAmount,
        source: ov ? 'customer_override' : 'global_default',
        updatedAt: ov ? ov.updatedAt : null,
      };
    })
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  const auditLogs = [...db.minOrderAuditLogs]
    .sort((a, b) => String(b.changedAt || '').localeCompare(String(a.changedAt || '')))
    .slice(0, 100);

  return {
    defaultMinOrderAmount,
    updatedByName: db.storeOrderSettings.updatedByName || '',
    updatedAt: db.storeOrderSettings.updatedAt || null,
    currency: 'ج.م',
    overrides,
    customers,
    auditLogs,
  };
}

export async function updateGlobalMinOrderAmount(rawAmount, actor) {
  assertMinOrderManager(actor);
  const amount = normalizeMinOrderAmount(rawAmount, 'الحد الأدنى العام للطلب');
  const now = nowIso();

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const prevRes = await client.query(
        `SELECT default_min_order_amount FROM store_order_settings WHERE id = $1 FOR UPDATE`,
        [GLOBAL_SETTINGS_ROW_ID]
      );
      const oldAmount = prevRes.rows[0] ? round2(Number(prevRes.rows[0].default_min_order_amount)) : null;

      await client.query(
        `INSERT INTO store_order_settings (id, default_min_order_amount, updated_by_user_id, updated_by_name, updated_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO UPDATE SET
           default_min_order_amount = EXCLUDED.default_min_order_amount,
           updated_by_user_id = EXCLUDED.updated_by_user_id,
           updated_by_name = EXCLUDED.updated_by_name,
           updated_at = EXCLUDED.updated_at`,
        [GLOBAL_SETTINGS_ROW_ID, amount, actor.id || null, actor.fullName || actor.username || '', now]
      );

      await client.query(
        `INSERT INTO min_order_audit_logs (
          id, scope, customer_id, customer_name, action, old_amount, new_amount,
          changed_by_user_id, changed_by_name, changed_at
        ) VALUES ($1,'global',NULL,'','set_global',$2,$3,$4,$5,$6)`,
        [
          generateServerId('MOA'),
          oldAmount,
          amount,
          actor.id || null,
          actor.fullName || actor.username || '',
          now,
        ]
      );
    });
  } else {
    await withJsonTransaction(async (db) => {
      ensureJsonMinOrderState(db);
      const oldAmount = round2(Number(db.storeOrderSettings.defaultMinOrderAmount));
      db.storeOrderSettings = {
        id: GLOBAL_SETTINGS_ROW_ID,
        defaultMinOrderAmount: amount,
        updatedByUserId: actor.id || null,
        updatedByName: actor.fullName || actor.username || '',
        updatedAt: now,
      };
      db.minOrderAuditLogs.push({
        id: generateServerId('MOA'),
        scope: 'global',
        customerId: null,
        customerName: '',
        action: 'set_global',
        oldAmount,
        newAmount: amount,
        changedByUserId: actor.id || null,
        changedByName: actor.fullName || actor.username || '',
        changedAt: now,
      });
    });
  }

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName || actor.username || '',
    action: `تحديث الحد الأدنى العام لطلبات العملاء إلى ${amount} ج.م`,
    module: 'إعدادات المتجر',
    recordId: GLOBAL_SETTINGS_ROW_ID,
  });

  return getMinOrderAdminSettings();
}

export async function setCustomerMinOrderOverride(customerId, rawAmount, notes = '', actor) {
  assertMinOrderManager(actor);
  const cleanId = String(customerId || '').trim();
  if (!cleanId) throw new AppError(400, 'معرف العميل مطلوب', 'INVALID_CUSTOMER_ID');
  const amount = normalizeMinOrderAmount(rawAmount, 'الحد الأدنى المخصص للعميل');
  const cleanNotes = String(notes || '').trim().slice(0, 300);
  const now = nowIso();

  let customerName = '';
  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const custRes = await client.query(`SELECT id, name FROM customers WHERE id = $1 LIMIT 1`, [cleanId]);
      if (!custRes.rows[0]) throw new AppError(404, 'ملف العميل غير موجود', 'CUSTOMER_NOT_FOUND');
      customerName = custRes.rows[0].name || '';

      const prevRes = await client.query(
        `SELECT min_order_amount FROM customer_min_order_overrides WHERE customer_id = $1 FOR UPDATE`,
        [cleanId]
      );
      const oldAmount = prevRes.rows[0] ? round2(Number(prevRes.rows[0].min_order_amount)) : null;

      await client.query(
        `INSERT INTO customer_min_order_overrides (
          id, customer_id, min_order_amount, notes, updated_by_user_id, updated_by_name, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$7)
        ON CONFLICT (customer_id) DO UPDATE SET
          min_order_amount = EXCLUDED.min_order_amount,
          notes = EXCLUDED.notes,
          updated_by_user_id = EXCLUDED.updated_by_user_id,
          updated_by_name = EXCLUDED.updated_by_name,
          updated_at = EXCLUDED.updated_at`,
        [generateServerId('CMO'), cleanId, amount, cleanNotes, actor.id || null, actor.fullName || actor.username || '', now]
      );

      await client.query(
        `INSERT INTO min_order_audit_logs (
          id, scope, customer_id, customer_name, action, old_amount, new_amount,
          changed_by_user_id, changed_by_name, changed_at
        ) VALUES ($1,'customer_override',$2,$3,'set_override',$4,$5,$6,$7,$8)`,
        [
          generateServerId('MOA'),
          cleanId,
          customerName,
          oldAmount,
          amount,
          actor.id || null,
          actor.fullName || actor.username || '',
          now,
        ]
      );
    });
  } else {
    await withJsonTransaction(async (db) => {
      ensureJsonMinOrderState(db);
      const cust = (db.customers || []).find((c) => c.id === cleanId);
      if (!cust) throw new AppError(404, 'ملف العميل غير موجود', 'CUSTOMER_NOT_FOUND');
      customerName = cust.name || '';
      const existing = db.customerMinOrderOverrides.find((o) => o.customerId === cleanId);
      const oldAmount = existing ? round2(Number(existing.minOrderAmount)) : null;
      if (existing) {
        existing.minOrderAmount = amount;
        existing.notes = cleanNotes;
        existing.updatedByUserId = actor.id || null;
        existing.updatedByName = actor.fullName || actor.username || '';
        existing.updatedAt = now;
      } else {
        db.customerMinOrderOverrides.push({
          id: generateServerId('CMO'),
          customerId: cleanId,
          minOrderAmount: amount,
          notes: cleanNotes,
          updatedByUserId: actor.id || null,
          updatedByName: actor.fullName || actor.username || '',
          createdAt: now,
          updatedAt: now,
        });
      }
      db.minOrderAuditLogs.push({
        id: generateServerId('MOA'),
        scope: 'customer_override',
        customerId: cleanId,
        customerName,
        action: 'set_override',
        oldAmount,
        newAmount: amount,
        changedByUserId: actor.id || null,
        changedByName: actor.fullName || actor.username || '',
        changedAt: now,
      });
    });
  }

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName || actor.username || '',
    action: `تحديد حد أدنى مخصص للعميل (${customerName}): ${amount} ج.م`,
    module: 'إعدادات المتجر',
    recordId: cleanId,
  });

  return getMinOrderAdminSettings();
}

export async function bulkSetCustomerMinOrderOverrides(customerIds, rawAmount, notes = '', actor) {
  assertMinOrderManager(actor);
  const uniqueIds = Array.from(
    new Set((Array.isArray(customerIds) ? customerIds : []).map((id) => String(id || '').trim()).filter(Boolean))
  );
  if (uniqueIds.length === 0) {
    throw new AppError(400, 'يرجى تحديد عميل واحد على الأقل لتطبيق الحد المخصص', 'EMPTY_CUSTOMER_LIST');
  }
  if (uniqueIds.length > 500) {
    throw new AppError(400, 'لا يمكن تعديل أكثر من 500 عميل في عملية واحدة', 'BULK_LIMIT_EXCEEDED');
  }
  const amount = normalizeMinOrderAmount(rawAmount, 'الحد الأدنى المخصص للعملاء');
  const cleanNotes = String(notes || '').trim().slice(0, 300);
  const now = nowIso();

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const cParams = [];
      const cPred = buildPgInPredicate('id', uniqueIds, cParams);
      const custRes = await client.query(`SELECT id, name FROM customers WHERE ${cPred}`, cParams);
      const nameById = new Map(custRes.rows.map((r) => [r.id, r.name || '']));
      const missingIds = uniqueIds.filter((id) => !nameById.has(id));
      if (missingIds.length > 0) {
        throw new AppError(404, `بعض العملاء المحددين غير موجودين (${missingIds.slice(0, 3).join(', ')})`, 'CUSTOMER_NOT_FOUND');
      }

      const oParams = [];
      const oPred = buildPgInPredicate('customer_id', uniqueIds, oParams);
      const prevRes = await client.query(
        `SELECT customer_id, min_order_amount FROM customer_min_order_overrides WHERE ${oPred} FOR UPDATE`,
        oParams
      );
      const prevById = new Map(prevRes.rows.map((r) => [r.customer_id, round2(Number(r.min_order_amount))]));

      for (const cid of uniqueIds) {
        const oldAmount = prevById.has(cid) ? prevById.get(cid) : null;
        await client.query(
          `INSERT INTO customer_min_order_overrides (
            id, customer_id, min_order_amount, notes, updated_by_user_id, updated_by_name, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$7)
          ON CONFLICT (customer_id) DO UPDATE SET
            min_order_amount = EXCLUDED.min_order_amount,
            notes = EXCLUDED.notes,
            updated_by_user_id = EXCLUDED.updated_by_user_id,
            updated_by_name = EXCLUDED.updated_by_name,
            updated_at = EXCLUDED.updated_at`,
          [generateServerId('CMO'), cid, amount, cleanNotes, actor.id || null, actor.fullName || actor.username || '', now]
        );
        await client.query(
          `INSERT INTO min_order_audit_logs (
            id, scope, customer_id, customer_name, action, old_amount, new_amount,
            changed_by_user_id, changed_by_name, changed_at
          ) VALUES ($1,'bulk_override',$2,$3,'set_override',$4,$5,$6,$7,$8)`,
          [
            generateServerId('MOA'),
            cid,
            nameById.get(cid) || '',
            oldAmount,
            amount,
            actor.id || null,
            actor.fullName || actor.username || '',
            now,
          ]
        );
      }
    });
  } else {
    await withJsonTransaction(async (db) => {
      ensureJsonMinOrderState(db);
      const custById = new Map((db.customers || []).map((c) => [c.id, c]));
      const missingIds = uniqueIds.filter((id) => !custById.has(id));
      if (missingIds.length > 0) {
        throw new AppError(404, `بعض العملاء المحددين غير موجودين (${missingIds.slice(0, 3).join(', ')})`, 'CUSTOMER_NOT_FOUND');
      }
      for (const cid of uniqueIds) {
        const cust = custById.get(cid);
        const existing = db.customerMinOrderOverrides.find((o) => o.customerId === cid);
        const oldAmount = existing ? round2(Number(existing.minOrderAmount)) : null;
        if (existing) {
          existing.minOrderAmount = amount;
          existing.notes = cleanNotes;
          existing.updatedByUserId = actor.id || null;
          existing.updatedByName = actor.fullName || actor.username || '';
          existing.updatedAt = now;
        } else {
          db.customerMinOrderOverrides.push({
            id: generateServerId('CMO'),
            customerId: cid,
            minOrderAmount: amount,
            notes: cleanNotes,
            updatedByUserId: actor.id || null,
            updatedByName: actor.fullName || actor.username || '',
            createdAt: now,
            updatedAt: now,
          });
        }
        db.minOrderAuditLogs.push({
          id: generateServerId('MOA'),
          scope: 'bulk_override',
          customerId: cid,
          customerName: cust?.name || '',
          action: 'set_override',
          oldAmount,
          newAmount: amount,
          changedByUserId: actor.id || null,
          changedByName: actor.fullName || actor.username || '',
          changedAt: now,
        });
      }
    });
  }

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName || actor.username || '',
    action: `تطبيق حد أدنى مخصص (${amount} ج.م) على ${uniqueIds.length} عملاء`,
    module: 'إعدادات المتجر',
    recordId: uniqueIds.slice(0, 5).join(','),
  });

  return { updatedCount: uniqueIds.length, ...(await getMinOrderAdminSettings()) };
}

export async function clearCustomerMinOrderOverride(customerId, actor) {
  assertMinOrderManager(actor);
  const cleanId = String(customerId || '').trim();
  if (!cleanId) throw new AppError(400, 'معرف العميل مطلوب', 'INVALID_CUSTOMER_ID');
  const now = nowIso();
  let customerName = '';
  let removedAmount = null;

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const custRes = await client.query(`SELECT id, name FROM customers WHERE id = $1 LIMIT 1`, [cleanId]);
      customerName = custRes.rows[0]?.name || '';

      const prevRes = await client.query(
        `SELECT min_order_amount FROM customer_min_order_overrides WHERE customer_id = $1 FOR UPDATE`,
        [cleanId]
      );
      if (!prevRes.rows[0]) return;
      removedAmount = round2(Number(prevRes.rows[0].min_order_amount));

      await client.query(`DELETE FROM customer_min_order_overrides WHERE customer_id = $1`, [cleanId]);
      await client.query(
        `INSERT INTO min_order_audit_logs (
          id, scope, customer_id, customer_name, action, old_amount, new_amount,
          changed_by_user_id, changed_by_name, changed_at
        ) VALUES ($1,'customer_override',$2,$3,'clear_override',$4,NULL,$5,$6,$7)`,
        [
          generateServerId('MOA'),
          cleanId,
          customerName,
          removedAmount,
          actor.id || null,
          actor.fullName || actor.username || '',
          now,
        ]
      );
    });
  } else {
    await withJsonTransaction(async (db) => {
      ensureJsonMinOrderState(db);
      const cust = (db.customers || []).find((c) => c.id === cleanId);
      customerName = cust?.name || '';
      const idx = db.customerMinOrderOverrides.findIndex((o) => o.customerId === cleanId);
      if (idx < 0) return;
      removedAmount = round2(Number(db.customerMinOrderOverrides[idx].minOrderAmount));
      db.customerMinOrderOverrides.splice(idx, 1);
      db.minOrderAuditLogs.push({
        id: generateServerId('MOA'),
        scope: 'customer_override',
        customerId: cleanId,
        customerName,
        action: 'clear_override',
        oldAmount: removedAmount,
        newAmount: null,
        changedByUserId: actor.id || null,
        changedByName: actor.fullName || actor.username || '',
        changedAt: now,
      });
    });
  }

  if (removedAmount !== null) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName || actor.username || '',
      action: `إلغاء الحد المخصص للعميل (${customerName || cleanId}) وإعادته للحد العام`,
      module: 'إعدادات المتجر',
      recordId: cleanId,
    });
  }

  return getMinOrderAdminSettings();
}
