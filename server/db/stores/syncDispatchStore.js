import crypto from 'node:crypto';
import { getPool, withTransaction, isPgConnectionError, sanitizePgErrorMessage, isUsingInjectedPool } from '../postgres.js';
import { readJsonDatabase, readJsonAuditLogs, withJsonTransaction, nextJsonSequence } from '../jsonLedger.js';
import { isPgMode, isStrictPostgresMode, markPgUnavailable, createDatabaseUnavailableError, isoTimestamp, mapPgUserRow } from './mode.js';
import { generateServerId } from '../../utils/crypto.js';
import { AppError, nowIso, round2, sanitizeSyncPayload } from '../../utils/errors.js';
import { recordAuditLog } from './authStore.js';
import { getRepresentativeByUserId } from './catalogStore.js';

const dispatchKeyLocks = new Map();

async function withDispatchKeyLock(keys, fn) {
  const uniqueKeys = [...new Set((keys || []).map((k) => String(k || '').trim()).filter(Boolean))].sort();
  if (uniqueKeys.length === 0) return fn();
  const prevPromises = uniqueKeys.map((k) => dispatchKeyLocks.get(k) || Promise.resolve());
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const chained = Promise.all(prevPromises).then(() => gate);
  for (const k of uniqueKeys) dispatchKeyLocks.set(k, chained);
  await Promise.all(prevPromises);

  let pgLockClient = null;
  try {
    // The in-process mutex is not enough when Windows/server workers run in
    // separate processes. Hold deterministic PostgreSQL session locks for the
    // exact raw key values until the complete dispatch batch is persisted.
    if (await isPgMode() && !isUsingInjectedPool()) {
      pgLockClient = await getPool().connect();
      for (const key of uniqueKeys) {
        await pgLockClient.query(
          'SELECT pg_advisory_lock(hashtext($1), hashtext($2))',
          ['tejarty-dispatch-key', key]
        );
      }
    }
    return await fn();
  } finally {
    try {
      if (pgLockClient) {
        let releaseError = null;
        try {
          await pgLockClient.query('SELECT pg_advisory_unlock_all()');
        } catch (cleanupError) {
          // Destroy the session rather than returning a possibly locked client
          // to the shared pool.
          releaseError = cleanupError;
        } finally {
          pgLockClient.release(releaseError || undefined);
        }
      }
    } finally {
      release();
      for (const k of uniqueKeys) {
        if (dispatchKeyLocks.get(k) === chained) {
          dispatchKeyLocks.delete(k);
        }
      }
    }
  }
}

export function classifyAndLogSyncError({
  err,
  route = '',
  stage = '',
  user = null,
  recordId = null,
  operationId = null,
  operationType = null,
  fallbackMessage = 'تعذر تنفيذ العملية على السيرفر — يرجى المحاولة لاحقًا',
  fallbackCode = 'SYNC_OP_FAILED',
}) {
  if (err instanceof AppError) {
    return {
      code: err.code || fallbackCode,
      error: err.message || fallbackMessage,
      errorRef: err.details?.errorRef || undefined,
    };
  }
  const pgCode = err?.code && /^[0-9A-Z]{5}$/.test(String(err.code)) ? String(err.code) : '';
  const schemaPgCodes = new Set(['42703', '42P01', '42883', '42P18', '42804']);
  const errorCategory = schemaPgCodes.has(pgCode)
    ? 'SCHEMA_MISMATCH'
    : pgCode === '25P02'
    ? 'TX_ABORTED'
    : 'INTERNAL_ERROR';
  const safePgIdent = (v) =>
    typeof v === 'string' && v.trim() && !/^\d+$/.test(v.trim()) ? v.trim().slice(0, 128) : undefined;
  const errorRef = `ERR-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const safeMsg = sanitizePgErrorMessage(err?.message) || 'Unknown error';
  console.error('[Sync Operation Error]:', {
    errorRef,
    errorCategory,
    route,
    stage,
    userId: user?.id || null,
    role: user?.role || null,
    recordId: recordId || null,
    operationId: operationId || null,
    operationType: operationType || null,
    code: pgCode || err?.code || err?.name || fallbackCode,
    schema: safePgIdent(err?.schema),
    table: safePgIdent(err?.table),
    column: safePgIdent(err?.column),
    constraint: safePgIdent(err?.constraint),
    routine: safePgIdent(err?.routine),
    hint: err?.hint ? sanitizePgErrorMessage(String(err.hint)).slice(0, 240) : undefined,
    message: safeMsg,
    stack: err?.stack,
  });

  if (schemaPgCodes.has(pgCode)) {
    return {
      code: 'SCHEMA_MISMATCH',
      error: `مخطط قاعدة البيانات غير متوافق مع هذا الإصدار — يرجى تحديث المخطط وإعادة المحاولة (المرجع: ${errorRef})`,
      errorRef,
    };
  }
  if (pgCode === '25P02') {
    return {
      code: 'TX_ABORTED',
      error: `تم إلغاء معاملة قاعدة البيانات بسبب خطأ سابق — يرجى إعادة المحاولة (المرجع: ${errorRef})`,
      errorRef,
    };
  }
  if (pgCode === '23505') {
    return {
      code: 'CONFLICT_DUPLICATE',
      error: 'العملية أو القيمة مسجلة مسبقًا ولا يمكن تكرارها',
      errorRef,
    };
  }
  if (pgCode === '23503') {
    return {
      code: 'REFERENCE_CONFLICT',
      error: 'السجل المرجعي المرتبط بهذه العملية غير موجود أو غير صالح',
      errorRef,
    };
  }
  if (pgCode === '23502' || pgCode === '23514') {
    return {
      code: 'CONSTRAINT_VALIDATION_ERROR',
      error: 'بيانات العملية غير مكتملة أو تخالف قيود التحقق المعتمدة',
      errorRef,
    };
  }
  if (pgCode === '22P02' || pgCode === '22001' || pgCode === '22003' || pgCode === '22007' || pgCode === '22008') {
    return {
      code: 'INVALID_INPUT',
      error: 'بعض بيانات العملية غير صالحة أو تتجاوز الطول أو النطاق المسموح',
      errorRef,
    };
  }
  if (pgCode === '40001' || pgCode === '40P01' || pgCode === '55P03') {
    return {
      code: 'CONCURRENT_CONFLICT',
      error: 'يوجد تعارض تزامن على نفس السجل — يرجى إعادة المحاولة',
      errorRef,
    };
  }
  return {
    code: fallbackCode,
    error: `${fallbackMessage} (المرجع: ${errorRef})`,
    errorRef,
  };
}

export const DISPATCH_BATCH_STATUSES = [
  'محفوظة محليًا',
  'جاهزة للإرسال',
  'جاري الإرسال',
  'تم الإرسال',
  'في انتظار الاستلام',
  'جاري الاستلام',
  'تم الاستلام',
  'فشل الإرسال',
  'تعذر الاستلام',
];

function formatDispatchNumber(seq) {
  const year = new Date().getFullYear();
  return `DSP-${year}-${String(seq).padStart(4, '0')}`;
}

async function allocateDispatchBatchNumber() {
  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(`SELECT nextval('seq_sync_dispatch_no') AS seq`);
    const seq = Number(res.rows[0]?.seq || 1);
    return formatDispatchNumber(seq);
  }
  return withJsonTransaction((db) => {
    const seq = nextJsonSequence(
      db,
      'syncDispatchNo',
      db.syncDispatchBatches || [],
      'batchNumber',
      /^DSP-\d{4}-(\d+)$/
    );
    return formatDispatchNumber(seq);
  });
}

function mapPgBatchRow(r, viewer = null) {
  if (!r) return null;
  const redactCosts = viewer?.role === 'representative';
  const snapshot = Array.isArray(r.operations_snapshot) ? r.operations_snapshot : [];
  const docSummary = Array.isArray(r.doc_summary) ? r.doc_summary : [];
  return {
    id: r.id,
    batchNumber: r.batch_number,
    clientBatchUuid: r.client_batch_uuid,
    idempotencyKey: r.idempotency_key,
    deviceId: r.device_id || undefined,
    senderUserId: r.sender_user_id,
    senderName: r.sender_name,
    representativeId: r.representative_id || undefined,
    representativeName: r.representative_name || '',
    recipientUserId: r.recipient_user_id,
    recipientName: r.recipient_name,
    recipientRole: r.recipient_role || '',
    sendStatus: r.send_status,
    receiptStatus: r.receipt_status,
    salesCount: Number(r.sales_count || 0),
    purchasesCount: Number(r.purchases_count || 0),
    returnsCount: Number(r.returns_count || 0),
    collectionsCount: Number(r.collections_count || 0),
    ordersCount: Number(r.orders_count || 0),
    customersCount: Number(r.customers_count || 0),
    custodyOpsCount: Number(r.custody_ops_count || 0),
    totalSalesAmount: round2(r.total_sales_amount || 0),
    totalCashAmount: round2(r.total_cash_amount || 0),
    operationIds: Array.isArray(r.operation_ids) ? r.operation_ids : [],
    operationsSnapshot: snapshot.map((op) => ({
      ...op,
      payload: sanitizeSyncPayload(op?.payload || {}, { redactCosts }),
    })),
    docSummary: docSummary.map((d) => ({
      ...d,
      ...(redactCosts && d.operationType?.includes('purchase') ? { amount: 0, paidAmount: 0 } : {}),
    })),
    notes: r.notes || '',
    receiptNotes: r.receipt_notes || '',
    errorMessage: r.error_message || '',
    sentAt: r.sent_at ? isoTimestamp(r.sent_at) : undefined,
    receivedByUserId: r.received_by_user_id || undefined,
    receivedByName: r.received_by_name || '',
    receivedAt: r.received_at ? isoTimestamp(r.received_at) : undefined,
    receivedDeviceId: r.received_device_id || undefined,
    discrepancyDetails: r.discrepancy_details && typeof r.discrepancy_details === 'object' ? r.discrepancy_details : undefined,
    rejectionReason: r.rejection_reason || '',
    createdAt: isoTimestamp(r.created_at),
    updatedAt: isoTimestamp(r.updated_at),
  };
}

function sanitizeJsonBatchForViewer(batch, viewer = null) {
  if (!batch) return null;
  const redactCosts = viewer?.role === 'representative';
  return {
    ...batch,
    operationsSnapshot: (batch.operationsSnapshot || []).map((op) => ({
      ...op,
      payload: sanitizeSyncPayload(op?.payload || {}, { redactCosts }),
    })),
    docSummary: (batch.docSummary || []).map((d) => ({
      ...d,
      ...(redactCosts && d.operationType?.includes('purchase') ? { amount: 0, paidAmount: 0 } : {}),
    })),
  };
}

export function canUserViewDispatchBatch(batch, user, repProfile = null) {
  if (!batch || !user) return false;
  if (user.role === 'customer') return false;
  if (user.role === 'representative') {
    if (batch.senderUserId === user.id || batch.recipientUserId === user.id) return true;
    if (repProfile && batch.representativeId === repProfile.id) return true;
    return false;
  }
  const p = user.permissions || {};
  if (
    user.role === 'admin' ||
    user.role === 'manager' ||
    p.canApprove ||
    p.canReceive ||
    p.canManageReps ||
    p.canManageTransfers ||
    p.canManageSales ||
    p.canManageAccounts
  ) {
    return true;
  }
  return batch.recipientUserId === user.id || batch.senderUserId === user.id;
}

export function canUserConfirmDispatchBatch(batch, user) {
  if (!batch || !user) return false;
  if (user.role === 'customer') return false;
  if (batch.senderUserId === user.id) return false; // لا يجوز لنفس المرسل استلام دفعته
  if (user.role === 'representative') {
    return batch.recipientUserId === user.id;
  }
  if (user.role === 'admin' || user.role === 'manager') return true;
  if (batch.recipientUserId === user.id) return true;
  const p = user.permissions || {};
  return Boolean(p.canApprove || p.canReceive || p.canManageReps || p.canManageTransfers);
}

export async function listDispatchRecipients(actor) {
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بالوصول لقائمة مستلمي المزامنة', 'FORBIDDEN');
  }
  if (await isPgMode()) {
    const pool = getPool();
    const recipientRoleFilter = actor.role === 'representative'
      ? "role IN ('admin', 'manager')"
      : "role <> 'customer'";
    const res = await pool.query(
      `SELECT id, full_name, role, job_title, is_active, permissions
       FROM users
       WHERE is_active = TRUE AND ${recipientRoleFilter} AND id <> $1
       ORDER BY full_name ASC`,
      [actor.id]
    );
    return res.rows.map(mapPgUserRow).map((u) => ({
      id: u.id,
      fullName: u.fullName,
      role: u.role,
      jobTitle: u.jobTitle || '',
    }));
  }
  const db = readJsonDatabase();
  return (db.users || [])
    .filter((u) =>
      u &&
      u.isActive !== false &&
      (actor.role === 'representative' ? (u.role === 'admin' || u.role === 'manager') : u.role !== 'customer') &&
      u.id !== actor.id
    )
    .sort((a, b) => String(a.fullName || '').localeCompare(String(b.fullName || ''), 'ar'))
    .map((u) => ({
      id: u.id,
      fullName: u.fullName,
      role: u.role,
      jobTitle: u.jobTitle || '',
    }));
}

async function resolveDispatchRecipientUser(recipientUserId) {
  const cleanId = String(recipientUserId || '').trim();
  if (!cleanId) return null;
  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(
      `SELECT id, full_name, role, job_title, is_active, permissions FROM users WHERE id = $1 LIMIT 1`,
      [cleanId]
    );
    return res.rows[0] ? mapPgUserRow(res.rows[0]) : null;
  }
  const db = readJsonDatabase();
  return (db.users || []).find((u) => u.id === cleanId) || null;
}

export function resolveChainedLocalIdsInOp(op, localIdMap) {
  if (!op || !op.payload || typeof op.payload !== 'object' || !(localIdMap instanceof Map) || localIdMap.size === 0) {
    return op;
  }
  const p = { ...op.payload };
  const mapVal = (val, maxHops = 10) => {
    let current = String(val || '').trim();
    if (!current || !localIdMap.has(current)) return val;
    const visited = new Set();
    let hops = 0;
    while (localIdMap.has(current)) {
      if (visited.has(current)) {
        throw new AppError(409, 'توجد حلقة غير صالحة في ربط المعرفات المحلية؛ أوقفنا الدفعة لمنع ربط مستند بسجل خاطئ', 'LOCAL_ID_MAPPING_CYCLE');
      }
      if (hops >= maxHops) {
        throw new AppError(409, 'تجاوز ربط المعرفات المحلية الحد الآمن للتتابع؛ راجع ترتيب عمليات الدفعة قبل إعادة إرسالها', 'LOCAL_ID_MAPPING_TOO_DEEP');
      }
      visited.add(current);
      const next = String(localIdMap.get(current) || '').trim();
      if (!next || next === current) {
        throw new AppError(409, 'تعذر حل أحد المعرفات المحلية إلى معرف خادم صالح؛ أوقفنا الدفعة لحماية ارتباط المستندات', 'LOCAL_ID_MAPPING_INVALID');
      }
      current = next;
      hops += 1;
    }
    return current;
  };
  if (p.customerId) p.customerId = mapVal(p.customerId);
  if (p.partyId) p.partyId = mapVal(p.partyId);
  if (p.supplierId) p.supplierId = mapVal(p.supplierId);
  if (p.invoiceId) p.invoiceId = mapVal(p.invoiceId);
  if (p.quoteId) p.quoteId = op.operationType === 'convert_quote_to_invoice' ? mapVal(p.quoteId, 1) : mapVal(p.quoteId);
  if (p.originalInvoiceId) p.originalInvoiceId = mapVal(p.originalInvoiceId);
  if (p.orderId) p.orderId = mapVal(p.orderId);
  if (p.linkedCustomerOrderId) p.linkedCustomerOrderId = mapVal(p.linkedCustomerOrderId);
  if (p.transferId) p.transferId = mapVal(p.transferId);
  if (p.requestId) p.requestId = mapVal(p.requestId);
  if (p.senderRepresentativeId) p.senderRepresentativeId = mapVal(p.senderRepresentativeId);
  if (p.representativeId) p.representativeId = mapVal(p.representativeId);
  if (p.productId) p.productId = mapVal(p.productId);
  if (p.groupId) p.groupId = mapVal(p.groupId);
  if (p.categoryId) p.categoryId = mapVal(p.categoryId);
  if (p.unitId) p.unitId = mapVal(p.unitId);
  if (p.warehouseId) p.warehouseId = mapVal(p.warehouseId);
  if (p.sourceWarehouseId) p.sourceWarehouseId = mapVal(p.sourceWarehouseId);
  if (p.targetWarehouseId) p.targetWarehouseId = mapVal(p.targetWarehouseId);
  if (p.cashboxId) p.cashboxId = mapVal(p.cashboxId);
  if (p.sourceCashboxId) p.sourceCashboxId = mapVal(p.sourceCashboxId);
  if (p.targetCashboxId) p.targetCashboxId = mapVal(p.targetCashboxId);
  if (Array.isArray(p.items)) {
    p.items = p.items.map((item) =>
      item && typeof item === 'object' && item.productId
        ? { ...item, productId: mapVal(item.productId) }
        : item
    );
  }
  if (p.id && op.operationType !== 'stock_transfer_create') p.id = mapVal(p.id);
  const resolvedEntityId = op.entityId ? mapVal(op.entityId) : op.entityId;
  return {
    ...op,
    entityId: resolvedEntityId,
    payload: p,
  };
}

export function registerCreatedLocalIdMapping(op, result, localIdMap) {
  if (!(localIdMap instanceof Map) || !op || !result) return;
  const createdId =
    result?.id ||
    result?.product?.id ||
    result?.productGroup?.id ||
    result?.category?.id ||
    result?.productUnit?.id ||
    result?.warehouse?.id ||
    result?.cashbox?.id ||
    result?.customer?.id ||
    result?.supplier?.id ||
    result?.invoice?.id ||
    result?.quote?.id ||
    result?.order?.id ||
    result?.returnDoc?.id ||
    result?.transfer?.id ||
    result?.request?.id ||
    result?.operation?.id;
  if (!createdId) return;
  const candidates = [
    op.localId,
    op.entityId,
    op.payload?.localId,
    op.payload?.id,
  ];
  for (const rawKey of candidates) {
    const k = String(rawKey || '').trim();
    if (k && k !== createdId) {
      localIdMap.set(k, createdId);
    }
  }
}

export async function listDispatchBatches(actor, filters = {}) {
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بالوصول لدفعات الاستلام والإرسال', 'FORBIDDEN');
  }
  const repProfile = actor.role === 'representative' ? await getRepresentativeByUserId(actor.id) : null;
  let rows = [];
  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(`SELECT * FROM sync_dispatch_batches ORDER BY created_at DESC LIMIT 400`);
    rows = res.rows.map((r) => mapPgBatchRow(r, actor));
  } else {
    const db = readJsonDatabase();
    rows = [...(db.syncDispatchBatches || [])]
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .map((b) => sanitizeJsonBatchForViewer(b, actor));
  }

  return rows.filter((b) => {
    if (!canUserViewDispatchBatch(b, actor, repProfile)) return false;
    if (filters.receiptStatus && b.receiptStatus !== filters.receiptStatus) return false;
    if (filters.sendStatus && b.sendStatus !== filters.sendStatus) return false;
    if (filters.senderUserId && b.senderUserId !== filters.senderUserId) return false;
    if (filters.recipientUserId && b.recipientUserId !== filters.recipientUserId) return false;
    if (filters.search) {
      const q = String(filters.search).trim().toLowerCase();
      const hit =
        String(b.batchNumber || '').toLowerCase().includes(q) ||
        String(b.senderName || '').toLowerCase().includes(q) ||
        String(b.recipientName || '').toLowerCase().includes(q) ||
        String(b.representativeName || '').toLowerCase().includes(q);
      if (!hit) return false;
    }
    return true;
  });
}

async function getRawDispatchBatchById(batchId, actor = null) {
  if (!batchId) return null;
  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(`SELECT * FROM sync_dispatch_batches WHERE id = $1 LIMIT 1`, [batchId]);
    return res.rows[0] ? mapPgBatchRow(res.rows[0], actor) : null;
  }
  const db = readJsonDatabase();
  const found = (db.syncDispatchBatches || []).find((b) => b.id === batchId) || null;
  return found ? sanitizeJsonBatchForViewer(found, actor) : null;
}

async function findBatchByIdempotency(clientBatchUuid, idempotencyKey, actor = null) {
  // Idempotency keys are scoped to the sender: another account must never receive
  // an existing sender's batch as a deduplicated response.
  if (!actor?.id) return null;
  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(
      `SELECT * FROM sync_dispatch_batches
       WHERE sender_user_id = $3
         AND (client_batch_uuid = $1 OR idempotency_key = $2)
       ORDER BY created_at DESC LIMIT 1`,
      [clientBatchUuid || '__none__', idempotencyKey || '__none__', actor.id]
    );
    return res.rows[0] ? mapPgBatchRow(res.rows[0], actor) : null;
  }
  const db = readJsonDatabase();
  const found = (db.syncDispatchBatches || []).find(
    (b) =>
      (b.senderUserId || b.sender_user_id) === actor.id &&
      ((clientBatchUuid && b.clientBatchUuid === clientBatchUuid) ||
       (idempotencyKey && b.idempotencyKey === idempotencyKey))
  );
  return found ? sanitizeJsonBatchForViewer(found, actor) : null;
}

async function assertDispatchKeysBelongToSender(clientBatchUuid, idempotencyKey, actor) {
  if (!actor?.id) throw new AppError(401, 'تعذر تحديد صاحب دفعة الإرسال', 'AUTH_REQUIRED');
  let collision = false;
  if (await isPgMode()) {
    const res = await getPool().query(
      `SELECT 1
       FROM sync_dispatch_batches
       WHERE sender_user_id <> $3
         AND (client_batch_uuid = $1 OR idempotency_key = $2)
       LIMIT 1`,
      [clientBatchUuid || '__none__', idempotencyKey || '__none__', actor.id]
    );
    collision = Boolean(res.rows[0]);
  } else {
    const db = readJsonDatabase();
    collision = (db.syncDispatchBatches || []).some(
      (batch) =>
        (batch.senderUserId || batch.sender_user_id) !== actor.id &&
        ((clientBatchUuid && batch.clientBatchUuid === clientBatchUuid) ||
         (idempotencyKey && batch.idempotencyKey === idempotencyKey))
    );
  }
  if (collision) {
    throw new AppError(
      409,
      'معرّف دفعة الإرسال مستخدم بالفعل ولا يمكن إعادة استخدامه لحساب آخر',
      'CLIENT_UUID_CONFLICT'
    );
  }
}

export async function getDispatchBatchDetails(batchId, actor) {
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بالوصول لدفعات الاستلام والإرسال', 'FORBIDDEN');
  }
  const batch = await getRawDispatchBatchById(batchId, actor);
  if (!batch) {
    throw new AppError(404, 'دفعة الإرسال غير موجودة', 'DISPATCH_BATCH_NOT_FOUND');
  }
  const repProfile = actor.role === 'representative' ? await getRepresentativeByUserId(actor.id) : null;
  if (!canUserViewDispatchBatch(batch, actor, repProfile)) {
    throw new AppError(403, 'ليس لديك صلاحية الاطلاع على دفعة الإرسال المحددة', 'FORBIDDEN_DISPATCH_ACCESS');
  }

  let auditTrail = [];
  if (await isPgMode()) {
    const pool = getPool();
    const aRes = await pool.query(
      `SELECT id, timestamp, user_id, user_name, action, module, record_id, notes
       FROM audit_logs WHERE record_id = $1 ORDER BY timestamp ASC LIMIT 50`,
      [batch.id]
    );
    auditTrail = aRes.rows.map((r) => ({
      id: r.id,
      timestamp: isoTimestamp(r.timestamp),
      userId: r.user_id || undefined,
      userName: r.user_name || '',
      action: r.action,
      module: r.module,
      recordId: r.record_id || undefined,
      details: r.notes || '',
    }));
  } else {
    const logs = readJsonAuditLogs();
    auditTrail = logs
      .filter((l) => l && l.recordId === batch.id)
      .map((l) => ({
        id: l.id,
        timestamp: l.timestamp,
        userId: l.userId || undefined,
        userName: l.userName || '',
        action: l.action,
        module: l.module,
        recordId: l.recordId || undefined,
        details: l.details || l.notes || '',
      }))
      .sort((a, b) => String(a.timestamp || '').localeCompare(String(b.timestamp || '')))
      .slice(-50);
  }

  return { batch, auditTrail };
}

function summarizeOperationOutcome(op, result, deduplicated = false) {
  const p = op.payload || {};
  let docNumber =
    result?.invoiceNumber ||
    result?.returnNumber ||
    result?.transactionNumber ||
    result?.transferNumber ||
    result?.requestNumber ||
    result?.operationNumber ||
    result?.order?.requestNumber ||
    result?.invoice?.invoiceNumber ||
    p.invoiceNumber ||
    p.returnNumber ||
    p.transferNumber ||
    p.requestNumber ||
    p.localId ||
    op.localId ||
    undefined;

  let customerName =
    result?.customerName ||
    result?.partyName ||
    result?.receiverName ||
    result?.representativeName ||
    result?.name ||
    result?.customer?.name ||
    p.customerName ||
    p.partyName ||
    p.supplierName ||
    p.receiverName ||
    p.representativeName ||
    p.productName ||
    p.name ||
    undefined;

  let amount = 0;
  let paidAmount = 0;
  if (op.operationType === 'create_sales_invoice' || op.operationType === 'create_purchase_invoice') {
    amount = round2(result?.grandTotal ?? p.grandTotal ?? 0);
    paidAmount = round2(result?.paidAmount ?? p.paidAmount ?? 0);
  } else if (
    op.operationType === 'record_customer_payment' ||
    op.operationType === 'add_invoice_payment' ||
    op.operationType === 'record_order_advance' ||
    op.operationType === 'create_rep_transfer' ||
    op.operationType === 'confirm_rep_transfer' ||
    op.operationType === 'execute_cash_operation'
  ) {
    amount = round2(result?.amount ?? p.amount ?? 0);
    paidAmount = amount;
  } else if (op.operationType?.includes('return')) {
    amount = round2(result?.grandTotal ?? p.grandTotal ?? 0);
  }

  return {
    operationId: op.operationId,
    operationType: op.operationType,
    entityType: op.entityType || 'unknown',
    entityId: op.entityId || result?.id || result?.transferId || result?.requestId || result?.invoice?.id || result?.order?.id || undefined,
    docNumber,
    customerName,
    amount,
    paidAmount,
    summaryAr: op.summaryAr || op.operationType,
    deduplicated: Boolean(deduplicated),
    status: 'synced',
    createdAt: op.createdAt || nowIso(),
  };
}

export async function createAndSendDispatchBatch(body, authContext, deps) {
  const user = authContext.user;
  if (!user || user.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بإنشاء دفعات إرسال المزامنة', 'FORBIDDEN');
  }
  const clientBatchUuid = String(body?.clientBatchUuid || body?.batchUuid || generateServerId('CBU')).trim();
  const idempotencyKey = String(body?.idempotencyKey || clientBatchUuid).trim();
  const recipientUserId = String(body?.recipientUserId || '').trim();
  const notes = String(body?.notes || '').trim();
  const deviceId = String(body?.deviceId || authContext.deviceId || '').trim().slice(0, 64);
  const rawOps = Array.isArray(body?.operations) ? body.operations : [];

  if (rawOps.length > 300) {
    throw new AppError(400, 'دفعة المزامنة تتجاوز الحد الأقصى البالغ 300 عملية؛ لم يتم تنفيذ أي جزء منها. قسّم الدفعة من الجهاز وأعد إرسالها كدفعات كاملة منفصلة', 'DISPATCH_BATCH_TOO_LARGE');
  }
  if (clientBatchUuid.length > 128) {
    throw new AppError(400, 'معرف دفعة الإرسال يتجاوز الطول المسموح', 'INVALID_BATCH_UUID');
  }
  if (idempotencyKey.length > 128) {
    throw new AppError(400, 'مفتاح منع التكرار يتجاوز الطول المسموح', 'INVALID_IDEMPOTENCY_KEY');
  }
  if (!recipientUserId) {
    throw new AppError(400, 'يجب تحديد الموظف المستلم في الإدارة قبل إرسال الدفعة', 'DISPATCH_RECIPIENT_REQUIRED');
  }
  if (rawOps.length === 0) {
    throw new AppError(400, 'لا توجد عمليات محددة داخل دفعة الإرسال', 'EMPTY_DISPATCH_BATCH');
  }

  return withDispatchKeyLock(
    [`dispatch:${clientBatchUuid}`, `dispatch:${idempotencyKey}`],
    async () => {
      const existing = await findBatchByIdempotency(clientBatchUuid, idempotencyKey, user);
      if (existing) {
        return {
          deduplicated: true,
          batch: existing,
          opResults: existing.operationIds.map((opId) => ({
            operationId: opId,
            status: 'synced',
            deduplicated: true,
          })),
        };
      }

      // The database keeps these keys globally unique for legacy compatibility.
      // Reject cross-sender reuse before executing any business operation.
      await assertDispatchKeysBelongToSender(clientBatchUuid, idempotencyKey, user);

  const recipientUser = await resolveDispatchRecipientUser(recipientUserId);
  if (!recipientUser || recipientUser.isActive === false) {
    throw new AppError(404, 'حساب الموظف المستلم المحدد غير موجود أو معطل', 'DISPATCH_RECIPIENT_NOT_FOUND');
  }
  if (recipientUser.role === 'customer') {
    throw new AppError(400, 'لا يجوز توجيه دفعة مزامنة إلى حساب عميل', 'INVALID_DISPATCH_RECIPIENT');
  }
  if (user.role === 'representative' && recipientUser.role !== 'admin' && recipientUser.role !== 'manager') {
    throw new AppError(403, 'يجب توجيه دفعة المندوب إلى حساب إداري مخول بالاستلام والاعتماد', 'DISPATCH_ADMIN_RECIPIENT_REQUIRED');
  }
  if (recipientUser.id === user.id) {
    throw new AppError(403, 'لا يجوز إرسال دفعة المزامنة واستلامها لنفس المستخدم', 'SELF_DISPATCH_FORBIDDEN');
  }

  const repProfile = authContext.representativeProfile || (user.role === 'representative' ? await getRepresentativeByUserId(user.id) : null);

  // Execute underlying operations idempotently with FIFO local-to-server ID mapping
  const localIdMap = new Map();
  const opResults = [];
  const succeededOps = [];
  const docSummary = [];

  for (const rawOp of rawOps) {
    if (!rawOp || typeof rawOp !== 'object' || !rawOp.operationId || !rawOp.operationType) {
      opResults.push({
        operationId: rawOp?.operationId || 'unknown',
        status: 'failed',
        error: 'بيانات العملية غير مكتملة داخل الدفعة',
      });
      continue;
    }
    const op = resolveChainedLocalIdsInOp(rawOp, localIdMap);
    let businessEffectApplied = false;
    try {
      const executeOperation = async () => {
        const claim = await deps.claimSyncOperation(op, user, op.deviceId || deviceId || authContext.deviceId);
        if (claim.state !== 'claimed') return { claim, result: null };
        const result = await deps.applySingleOperation(op, authContext);
        businessEffectApplied = true;
        await deps.recordSyncOpLog({
          operationId: op.operationId,
          userId: user.id,
          deviceId: op.deviceId || deviceId || null,
          operationType: op.operationType,
          entityType: op.entityType || 'unknown',
          entityId: op.entityId || result?.id || result?.order?.id || result?.invoice?.id,
          status: 'synced',
          responseJson: result || {},
        });
        return { claim, result };
      };
      // A dispatch operation's claim, all nested store transactions, and its
      // sync ledger result commit or roll back together on PostgreSQL.
      const outcome = await ((await isPgMode()) ? withTransaction(executeOperation) : executeOperation());
      const { claim, result } = outcome;
      if (claim.state === 'deduplicated') {
        const prevRes = claim.record?.response_json || claim.record?.responseJson || {};
        registerCreatedLocalIdMapping(op, prevRes, localIdMap);
        succeededOps.push(op);
        docSummary.push(summarizeOperationOutcome(op, prevRes, true));
        opResults.push({ operationId: op.operationId, status: 'synced', deduplicated: true, result: prevRes });
        continue;
      }
      if (claim.state !== 'claimed') {
        opResults.push({
          operationId: op.operationId,
          status: 'failed',
          code: 'SYNC_OPERATION_IN_PROGRESS',
          error: 'العملية قيد المعالجة أو تحتاج مراجعة إدارية قبل إعادة المحاولة لمنع تكرار أثرها',
        });
        continue;
      }
      registerCreatedLocalIdMapping(op, result, localIdMap);
      succeededOps.push(op);
      docSummary.push(summarizeOperationOutcome(op, result, false));
      opResults.push({
        operationId: op.operationId,
        status: 'synced',
        deduplicated: false,
        result,
      });
    } catch (err) {
      if (err?.pgTransactionRolledBack) businessEffectApplied = false;
      if (err?.pgTransactionOutcomeUnknown) { try { await deps.markSyncOperationFailed(user.id, op.operationId, err?.message); } catch { /* retry remains idempotent if the database is unavailable */ } }
      if (isStrictPostgresMode() && (isPgConnectionError(err) || err?.code === 'DATABASE_UNAVAILABLE')) {
        markPgUnavailable('dispatch_batch_op_connection_error');
        throw createDatabaseUnavailableError('dispatch_batch_op_connection_error');
      }
      if (!err?.pgTransactionRolledBack && !businessEffectApplied && !isPgConnectionError(err) && err?.code !== 'DATABASE_UNAVAILABLE' && !deps.isConflictError(err)) {
        await deps.markSyncOperationFailed(user.id, op.operationId, err?.message);
      }
      if (deps.isConflictError(err)) {
        const persistConflict = async () => {
          const conflict = await deps.createConflictRecord({
            op, user, conflictReason: err.message,
            serverSnapshot: err.details?.serverSnapshot || {},
          });
          await deps.recordSyncOpLog({
            operationId: op.operationId,
            userId: user.id,
            deviceId: op.deviceId || deviceId || null,
            operationType: op.operationType,
            entityType: op.entityType || 'unknown',
            entityId: op.entityId || null,
            status: 'needs_review',
            responseJson: { conflictId: conflict.id },
          });
          return conflict;
        };
        const conflict = await ((await isPgMode()) ? withTransaction(persistConflict) : persistConflict());
        opResults.push({
          operationId: op.operationId,
          status: 'needs_review',
          conflictId: conflict.id,
          conflict,
          error: err.message,
        });
      } else {
        if (businessEffectApplied) {
          opResults.push({
            operationId: op.operationId,
            status: 'needs_review',
            code: 'SYNC_RESULT_UNCONFIRMED',
            error: 'تم تنفيذ أثر العملية، لكن تعذر تأكيد سجل المزامنة؛ لا تعاود إرسالها قبل مراجعة حالة العملية على السيرفر',
          });
          continue;
        }
        const classified = classifyAndLogSyncError({
          err,
          route: 'POST /api/sync/dispatches',
          stage: 'apply_dispatch_operation',
          user,
          recordId: clientBatchUuid,
          operationId: op.operationId,
          operationType: op.operationType,
          fallbackMessage: 'تعذر تنفيذ العملية على السيرفر — بقيت محفوظة ويمكن إعادة المحاولة',
          fallbackCode: 'DISPATCH_OP_FAILED',
        });
        opResults.push({
          operationId: op.operationId,
          status: 'failed',
          code: classified.code,
          error: classified.error,
          ...(classified.errorRef ? { errorRef: classified.errorRef } : {}),
        });
      }
    }
  }

  if (succeededOps.length === 0) {
    const firstErr = opResults.find((r) => r.error)?.error || 'تعذر تسجيل أي عملية من الدفعة المحددة على السيرفر';
    throw new AppError(400, firstErr, 'DISPATCH_BATCH_ALL_FAILED', { opResults });
  }

  let salesCount = 0;
  let purchasesCount = 0;
  let returnsCount = 0;
  let collectionsCount = 0;
  let ordersCount = 0;
  let customersCount = 0;
  let custodyOpsCount = 0;
  let totalSalesAmount = 0;
  let totalCashAmount = 0;

  for (const item of docSummary) {
    const t = item.operationType;
    if (t === 'create_sales_invoice' || t === 'edit_sales_invoice') {
      salesCount++;
      totalSalesAmount = round2(totalSalesAmount + Number(item.amount || 0));
      totalCashAmount = round2(totalCashAmount + Number(item.paidAmount || 0));
    } else if (t === 'create_purchase_invoice' || t === 'send_purchase_invoice' || t === 'edit_purchase_invoice') {
      purchasesCount++;
    } else if (
      t === 'record_customer_payment' ||
      t === 'add_invoice_payment' ||
      t === 'record_order_advance' ||
      t === 'create_rep_transfer' ||
      t === 'confirm_rep_transfer' ||
      t === 'execute_cash_operation'
    ) {
      collectionsCount++;
      totalCashAmount = round2(totalCashAmount + Number(item.amount || 0));
    } else if (t === 'create_invoice_return' || t === 'create_sales_return_request' || t === 'create_purchase_return_request' || t === 'create_purchase_return') {
      returnsCount++;
    } else if (t === 'create_order') {
      ordersCount++;
    } else if (t === 'create_customer' || t === 'update_customer' || t === 'create_supplier' || t === 'update_supplier') {
      customersCount++;
    } else if (
      t === 'record_custody_delivery' ||
      t === 'record_custody_return' ||
      t === 'confirm_custody_receipt' ||
      t === 'create_rep_item_transfer' ||
      t === 'transfer_stock' ||
      t === 'record_damaged_stock'
    ) {
      custodyOpsCount++;
    }
  }

  const batchId = generateServerId('DSP');
  const batchNumber = await allocateDispatchBatchNumber();
  const now = nowIso();
  const operationIds = succeededOps.map((o) => o.operationId);
  const storedSnapshot = succeededOps.map((o) => ({
    ...o,
    status: 'synced',
    dispatchBatchId: batchId,
    dispatchStage: 'تم الإرسال',
  }));

  const batchRecord = {
    id: batchId,
    batchNumber,
    clientBatchUuid,
    idempotencyKey,
    deviceId: deviceId || undefined,
    senderUserId: user.id,
    senderName: user.fullName || user.username,
    representativeId: repProfile?.id || undefined,
    representativeName: repProfile?.name || '',
    recipientUserId: recipientUser.id,
    recipientName: recipientUser.fullName,
    recipientRole: recipientUser.role,
    sendStatus: 'تم الإرسال',
    receiptStatus: 'في انتظار الاستلام',
    salesCount,
    purchasesCount,
    returnsCount,
    collectionsCount,
    ordersCount,
    customersCount,
    custodyOpsCount,
    totalSalesAmount,
    totalCashAmount,
    operationIds,
    operationsSnapshot: storedSnapshot,
    docSummary,
    notes,
    receiptNotes: '',
    errorMessage: '',
    sentAt: now,
    receivedByUserId: undefined,
    receivedByName: '',
    receivedAt: undefined,
    receivedDeviceId: undefined,
    discrepancyDetails: undefined,
    rejectionReason: '',
    createdAt: now,
    updatedAt: now,
  };

  if (await isPgMode()) {
    let inserted = false;
    let attempt = 0;
    while (!inserted && attempt < 3) {
      attempt += 1;
      try {
        await withTransaction(async (client) => {
          await client.query(
            `INSERT INTO sync_dispatch_batches (
              id, batch_number, client_batch_uuid, idempotency_key, device_id,
              sender_user_id, sender_name, representative_id, representative_name,
              recipient_user_id, recipient_name, recipient_role,
              send_status, receipt_status,
              sales_count, purchases_count, returns_count, collections_count, orders_count, customers_count, custody_ops_count,
              total_sales_amount, total_cash_amount,
              operation_ids, operations_snapshot, doc_summary,
              notes, receipt_notes, error_message, sent_at, created_at, updated_at
            ) VALUES (
              $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32
            )`,
            [
              batchRecord.id,
              batchRecord.batchNumber,
              batchRecord.clientBatchUuid,
              batchRecord.idempotencyKey,
              batchRecord.deviceId || null,
              batchRecord.senderUserId,
              batchRecord.senderName,
              batchRecord.representativeId || null,
              batchRecord.representativeName,
              batchRecord.recipientUserId,
              batchRecord.recipientName,
              batchRecord.recipientRole,
              batchRecord.sendStatus,
              batchRecord.receiptStatus,
              salesCount,
              purchasesCount,
              returnsCount,
              collectionsCount,
              ordersCount,
              customersCount,
              custodyOpsCount,
              totalSalesAmount,
              totalCashAmount,
              JSON.stringify(operationIds),
              JSON.stringify(storedSnapshot),
              JSON.stringify(docSummary),
              notes,
              '',
              '',
              now,
              now,
              now,
            ]
          );
        });
        inserted = true;
      } catch (insertErr) {
        const pgCode = String(insertErr?.code || '');
        const constraint = String(insertErr?.constraint || '');
        const msg = String(insertErr?.message || '');
        if (pgCode === '23505') {
          if (
            constraint.includes('client_batch_uuid') ||
            constraint.includes('idempotency_key') ||
            msg.includes('client_batch_uuid') ||
            msg.includes('idempotency_key')
          ) {
            const raceExisting = await findBatchByIdempotency(clientBatchUuid, idempotencyKey, user);
            if (raceExisting) {
              return {
                deduplicated: true,
                batch: raceExisting,
                opResults: raceExisting.operationIds.map((opId) => ({
                  operationId: opId,
                  status: 'synced',
                  deduplicated: true,
                })),
              };
            }
            // A different server worker may have claimed the globally unique key
            // after preflight. Never expose its batch or return a generic 500.
            await assertDispatchKeysBelongToSender(clientBatchUuid, idempotencyKey, user);
          }
          if (attempt < 3 && (constraint.includes('batch_number') || msg.includes('batch_number'))) {
            batchRecord.batchNumber = await allocateDispatchBatchNumber();
            continue;
          }
        }
        const errorRef = `ERR-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        console.error('[DispatchBatch Error]:', {
          errorRef,
          stage: 'persist_dispatch_batch',
          route: 'POST /api/sync/dispatches',
          userId: user.id,
          recipientUserId: recipientUser.id,
          batchId,
          clientBatchUuid,
          committedCount: succeededOps.length,
          operationIds,
          code: pgCode || insertErr?.name || 'DISPATCH_BATCH_SAVE_FAILED',
          constraint: insertErr?.constraint || undefined,
          message: sanitizePgErrorMessage(insertErr?.message) || 'Dispatch batch insert failed',
          stack: insertErr?.stack,
        });
        if (pgCode === '23502' || pgCode === '23514' || pgCode === '22P02' || pgCode === '22001') {
          throw insertErr;
        }
        if (isStrictPostgresMode() && isPgConnectionError(insertErr)) {
          markPgUnavailable('dispatch_batch_insert_connection_error');
          throw createDatabaseUnavailableError('dispatch_batch_insert_connection_error');
        }
        throw new AppError(
          500,
          `تعذر حفظ سجل دفعة الإرسال بعد تنفيذ العمليات — أعد إرسال نفس الدفعة لإكمال التوثيق دون تكرار (المرجع: ${errorRef})`,
          'DISPATCH_BATCH_SAVE_FAILED',
          { errorRef, committedCount: succeededOps.length }
        );
      }
    }
  } else {
    await withJsonTransaction((db) => {
      if (!Array.isArray(db.syncDispatchBatches)) db.syncDispatchBatches = [];
      db.syncDispatchBatches.unshift(batchRecord);
    });
  }

  await recordAuditLog({
    userId: user.id,
    userName: user.fullName || user.username,
    action: `إرسال دفعة مزامنة المندوب رقم ${batchRecord.batchNumber} إلى ${recipientUser.fullName} (${succeededOps.length} عملية)`,
    module: 'إرسال واستلام المندوبين',
    recordId: batchId,
    notes: notes || `فواتير: ${salesCount} · تحصيلات: ${collectionsCount} · مرتجعات: ${returnsCount}`,
  });

  const safeBatch = (await getRawDispatchBatchById(batchId, user)) || batchRecord;
  return {
    deduplicated: false,
    batch: safeBatch,
    opResults,
  };
    }
  );
}

export async function markDispatchBatchReceiving(batchId, actor) {
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح', 'FORBIDDEN');
  }
  const batch = await getRawDispatchBatchById(batchId, actor);
  if (!batch) throw new AppError(404, 'دفعة الإرسال غير موجودة', 'DISPATCH_BATCH_NOT_FOUND');
  if (!canUserConfirmDispatchBatch(batch, actor)) {
    throw new AppError(403, 'غير مصرح لك باستلام أو معاينة استلام هذه الدفعة', 'FORBIDDEN_DISPATCH_RECEIVE');
  }
  if (batch.receiptStatus === 'تم الاستلام') {
    return { batch, alreadyConfirmed: true };
  }
  const now = nowIso();
  if (await isPgMode()) {
    const pool = getPool();
    await pool.query(
      `UPDATE sync_dispatch_batches SET receipt_status = 'جاري الاستلام', updated_at = $1 WHERE id = $2 AND receipt_status <> 'تم الاستلام'`,
      [now, batchId]
    );
  } else {
    await withJsonTransaction((db) => {
      const target = (db.syncDispatchBatches || []).find((b) => b.id === batchId);
      if (target && target.receiptStatus !== 'تم الاستلام') {
        target.receiptStatus = 'جاري الاستلام';
        target.updatedAt = now;
      }
    });
  }
  return { batch: await getRawDispatchBatchById(batchId, actor), alreadyConfirmed: false };
}

export async function confirmDispatchBatchReceipt(batchId, body, actorOrAuth) {
  const actor = actorOrAuth?.user || actorOrAuth;
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'تأكيد استلام الدفعات متاح لموظفي الإدارة والمستلم المخول فقط', 'FORBIDDEN_DISPATCH_CONFIRM');
  }

  const receivedDeviceId = String(body?.deviceId || body?.receivedDeviceId || actorOrAuth?.deviceId || '').trim().slice(0, 64) || undefined;
  const rawDiscrepancy = body?.discrepancyDetails && typeof body.discrepancyDetails === 'object' ? body.discrepancyDetails : {};
  const hasDiscrepancy = Boolean(body?.hasDiscrepancy || rawDiscrepancy?.hasDiscrepancy);
  const discrepancyNote = String(body?.discrepancyNote || rawDiscrepancy?.note || '').trim();
  const discrepancyItems = Array.isArray(body?.discrepancyItems || rawDiscrepancy?.items)
    ? (body.discrepancyItems || rawDiscrepancy.items).slice(0, 50)
    : [];
  const discrepancyDetails = hasDiscrepancy || discrepancyNote || discrepancyItems.length > 0
    ? {
        hasDiscrepancy: true,
        note: discrepancyNote,
        items: discrepancyItems,
        reportedAt: nowIso(),
        reportedByUserId: actor.id,
      }
    : undefined;

  const receiptNotes = String(body?.receiptNotes || body?.notes || discrepancyNote || '').trim();
  const now = nowIso();

  // IMPORTANT: Confirmation updates ONLY the dispatch batch receipt status & audit log.
  // Accounting, customer balances, cashbox balances, custody, and stock were already
  // committed idempotently when the operations were accepted by the server!
  return withDispatchKeyLock([`batch:${batchId}`], async () => {
    let result;
    if (await isPgMode()) {
      result = await withTransaction(async (client) => {
        const selRes = await client.query(`SELECT * FROM sync_dispatch_batches WHERE id = $1 FOR UPDATE`, [batchId]);
        const lockedBatch = selRes.rows[0] ? mapPgBatchRow(selRes.rows[0], actor) : null;
        if (!lockedBatch) {
          throw new AppError(404, 'دفعة الإرسال غير موجودة', 'DISPATCH_BATCH_NOT_FOUND');
        }
        if (!canUserConfirmDispatchBatch(lockedBatch, actor)) {
          throw new AppError(403, 'ليس لديك صلاحية تأكيد استلام هذه الدفعة', 'FORBIDDEN_DISPATCH_CONFIRM');
        }
        if (lockedBatch.receiptStatus === 'تم الاستلام') {
          return { deduplicated: true, batch: lockedBatch };
        }
        const updRes = await client.query(
          `UPDATE sync_dispatch_batches
           SET receipt_status = 'تم الاستلام',
               received_by_user_id = $1,
               received_by_name = $2,
               received_at = $3::timestamptz,
               received_device_id = COALESCE($4::varchar(64), received_device_id),
               discrepancy_details = COALESCE($5::jsonb, discrepancy_details),
               receipt_notes = CASE WHEN $6 <> '' THEN $6 ELSE receipt_notes END,
               error_message = '',
               rejection_reason = '',
               updated_at = $7::timestamptz
           WHERE id = $8 AND receipt_status <> 'تم الاستلام'`,
          [
            actor.id,
            actor.fullName || actor.username,
            now,
            receivedDeviceId || null,
            discrepancyDetails ? JSON.stringify(discrepancyDetails) : null,
            receiptNotes,
            now,
            batchId,
          ]
        );
        const refreshed = await client.query(`SELECT * FROM sync_dispatch_batches WHERE id = $1 LIMIT 1`, [batchId]);
        if (updRes.rowCount === 0) {
          return {
            deduplicated: true,
            batch: refreshed.rows[0] ? mapPgBatchRow(refreshed.rows[0], actor) : lockedBatch,
          };
        }
        return {
          deduplicated: false,
          batch: refreshed.rows[0] ? mapPgBatchRow(refreshed.rows[0], actor) : lockedBatch,
        };
      });
    } else {
      result = await withJsonTransaction((db) => {
        const target = (db.syncDispatchBatches || []).find((b) => b.id === batchId);
        if (!target) {
          throw new AppError(404, 'دفعة الإرسال غير موجودة', 'DISPATCH_BATCH_NOT_FOUND');
        }
        if (!canUserConfirmDispatchBatch(target, actor)) {
          throw new AppError(403, 'ليس لديك صلاحية تأكيد استلام هذه الدفعة', 'FORBIDDEN_DISPATCH_CONFIRM');
        }
        if (target.receiptStatus === 'تم الاستلام') {
          return { deduplicated: true, batch: sanitizeJsonBatchForViewer(target, actor) };
        }
        target.receiptStatus = 'تم الاستلام';
        target.receivedByUserId = actor.id;
        target.receivedByName = actor.fullName || actor.username;
        target.receivedAt = now;
        if (receivedDeviceId) target.receivedDeviceId = receivedDeviceId;
        if (discrepancyDetails) target.discrepancyDetails = discrepancyDetails;
        if (receiptNotes) target.receiptNotes = receiptNotes;
        target.errorMessage = '';
        target.rejectionReason = '';
        target.updatedAt = now;
        return { deduplicated: false, batch: sanitizeJsonBatchForViewer(target, actor) };
      });
    }

    if (result.deduplicated) {
      return result;
    }

    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName || actor.username,
      action: discrepancyDetails
        ? `استلام دفعة المندوب رقم ${result.batch.batchNumber} (${result.batch.senderName}) مع تسجيل ملاحظة/اعتراض دون إعادة ترحيل`
        : `استلام وتأكيد دفعة المندوب رقم ${result.batch.batchNumber} (${result.batch.senderName}) دون إعادة ترحيل`,
      module: 'إرسال واستلام المندوبين',
      recordId: batchId,
      notes: receiptNotes || `المستلم الفعلي: ${actor.fullName}`,
    });

    return result;
  });
}

export async function failDispatchBatchReceipt(batchId, body, actorOrAuth) {
  const actor = actorOrAuth?.user || actorOrAuth;
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'هذا الإجراء متاح للمستلم المخول فقط', 'FORBIDDEN_DISPATCH_FAIL');
  }

  const receivedDeviceId = String(body?.deviceId || body?.receivedDeviceId || actorOrAuth?.deviceId || '').trim().slice(0, 64) || undefined;
  const reason = String(body?.reason || body?.errorMessage || 'تعذر التحقق من الاستلام — يرجى المراجعة').trim();
  const now = nowIso();

  return withDispatchKeyLock([`batch:${batchId}`], async () => {
    let updatedBatch;
    if (await isPgMode()) {
      updatedBatch = await withTransaction(async (client) => {
        const selRes = await client.query(`SELECT * FROM sync_dispatch_batches WHERE id = $1 FOR UPDATE`, [batchId]);
        const lockedBatch = selRes.rows[0] ? mapPgBatchRow(selRes.rows[0], actor) : null;
        if (!lockedBatch) {
          throw new AppError(404, 'دفعة الإرسال غير موجودة', 'DISPATCH_BATCH_NOT_FOUND');
        }
        if (!canUserConfirmDispatchBatch(lockedBatch, actor)) {
          throw new AppError(403, 'ليس لديك صلاحية تحديث حالة هذه الدفعة', 'FORBIDDEN_DISPATCH_FAIL');
        }
        if (lockedBatch.receiptStatus === 'تم الاستلام') {
          throw new AppError(409, 'تم تأكيد استلام الدفعة بالفعل ولا يمكن تحويلها إلى تعذر الاستلام', 'ALREADY_CONFIRMED');
        }
        const updRes = await client.query(
          `UPDATE sync_dispatch_batches
           SET receipt_status = 'تعذر الاستلام',
               error_message = $1,
               rejection_reason = $1,
               received_device_id = COALESCE($2::varchar(64), received_device_id),
               updated_at = $3::timestamptz
           WHERE id = $4 AND receipt_status <> 'تم الاستلام'`,
          [reason, receivedDeviceId || null, now, batchId]
        );
        if (updRes.rowCount === 0) {
          throw new AppError(409, 'تم تأكيد استلام الدفعة بالفعل ولا يمكن تحويلها إلى تعذر الاستلام', 'ALREADY_CONFIRMED');
        }
        const refreshed = await client.query(`SELECT * FROM sync_dispatch_batches WHERE id = $1 LIMIT 1`, [batchId]);
        return refreshed.rows[0] ? mapPgBatchRow(refreshed.rows[0], actor) : lockedBatch;
      });
  } else {
    updatedBatch = await withJsonTransaction((db) => {
      const target = (db.syncDispatchBatches || []).find((b) => b.id === batchId);
      if (!target) {
        throw new AppError(404, 'دفعة الإرسال غير موجودة', 'DISPATCH_BATCH_NOT_FOUND');
      }
      if (!canUserConfirmDispatchBatch(target, actor)) {
        throw new AppError(403, 'ليس لديك صلاحية تحديث حالة هذه الدفعة', 'FORBIDDEN_DISPATCH_FAIL');
      }
      if (target.receiptStatus === 'تم الاستلام') {
        throw new AppError(409, 'تم تأكيد استلام الدفعة بالفعل ولا يمكن تحويلها إلى تعذر الاستلام', 'ALREADY_CONFIRMED');
      }
      target.receiptStatus = 'تعذر الاستلام';
      target.errorMessage = reason;
      target.rejectionReason = reason;
      if (receivedDeviceId) target.receivedDeviceId = receivedDeviceId;
      target.updatedAt = now;
      return sanitizeJsonBatchForViewer(target, actor);
    });
  }

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName || actor.username,
    action: `تسجيل تعذر الاستلام للدفعة رقم ${updatedBatch.batchNumber}`,
    module: 'إرسال واستلام المندوبين',
    recordId: batchId,
    notes: reason,
  });

    return { batch: updatedBatch };
  });
}
