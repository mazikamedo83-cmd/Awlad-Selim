import { Router } from 'express';
import { getPool, isPgConnectionError, withTransaction } from '../db/postgres.js';
import { readJsonDatabase, withJsonTransaction } from '../db/jsonLedger.js';
import {
  isPgMode,
  isStrictPostgresMode,
  markPgUnavailable,
  createDatabaseUnavailableError,
  isoTimestamp,
  ADMIN_ONLY_PERMISSION_KEYS,
  hasGranularPerm,
} from '../db/stores/mode.js';
import { generateServerId } from '../utils/crypto.js';
import {
  AppError,
  nowIso,
  sanitizeUser,
  canManageSyncConflictsGlobally,
  sanitizeSyncPayload,
  isRepOwnerOfInvoice,
} from '../utils/errors.js';
import { requireAuth, asyncHandler } from '../middleware/auth.js';
import { recordAuditLog } from '../db/stores/authStore.js';
import { assertRepCanAccessCustomer } from '../db/stores/routesStore.js';
import {
  createCustomer,
  updateCustomer,
  updateOwnCustomerProfile,
  getCustomerById,
  recordCustomerPayment,
  getRepresentativeByUserId,
  listProductGroups,
  createProductGroup,
  updateProductGroup,
  listCategories,
  createCategory,
  updateCategory,
  listProductUnits,
  createProductUnit,
  updateProductUnit,
  listProducts,
  createProduct,
  updateProduct,
  deleteProduct,
  getCustomerStatementData,
  getSystemSettingsSafe,
} from '../db/stores/catalogStore.js';
import {
  getPublishedStorefront,
  getCustomerFavorites,
  setCustomerFavorites,
  toggleCustomerFavorite,
} from '../db/stores/storefrontStore.js';
import { getPublishedMarketingCatalogForActor } from '../db/stores/marketingStore.js';
import { getEffectiveMinOrderForCustomer } from '../db/stores/minOrderStore.js';
import {
  createAvailabilityRequest,
  listAvailabilityRequests,
} from '../db/stores/stockAvailabilityStore.js';
import {
  createSalesInvoice,
  createPurchaseInvoice,
  sendPurchaseInvoice,
  createSalesQuote,
  convertQuoteToInvoice,
  confirmDraftInvoice,
  cancelInvoice,
  editSalesInvoice,
  editPurchaseInvoice,
  deleteDraftPurchaseInvoice,
  addInvoicePayment,
  createInvoiceReturn,
  createPurchaseReturnRequest,
  createSalesReturnRequest,
  receivePurchaseInvoice,
  listInvoices,
} from '../db/stores/invoicesStore.js';
import {
  listOrders,
  createCustomerOrder,
  updateOrderDeliveryStatus,
  recordOrderAdvancePayment,
  advanceOrderStage,
} from '../db/stores/ordersStore.js';
import {
  createStockTransferRequest,
  submitStockTransferRequest,
  approveStockTransferRequest,
  executeStockTransferRequest,
} from '../db/stores/stockTransfersStore.js';
import {
  getStaffBootstrapData,
  executeCashOperation,
  createCashbox,
  updateCashbox,
  createWarehouse,
  updateWarehouse,
  adjustStock,
  createRepTransfer,
  confirmRepTransfer,
  rejectRepTransfer,
  createRepItemTransfer,
  updateRepItemTransferStatus,
  recordRepCustodyDelivery,
  recordRepCustodyReturn,
  recordDamagedStock,
  transferStock,
  createSupplier,
  updateSupplier,
  recordSupplierPayment,
  settleSupplierAdvance,
  getSendReceiveActivityLog,
  getSyncSourceDocument,
} from '../db/stores/inventoryAdminStore.js';
import {
  listDispatchRecipients,
  listDispatchBatches,
  getDispatchBatchDetails,
  createAndSendDispatchBatch,
  markDispatchBatchReceiving,
  confirmDispatchBatchReceipt,
  failDispatchBatchReceipt,
  canUserConfirmDispatchBatch,
  resolveChainedLocalIdsInOp,
  registerCreatedLocalIdMapping,
  classifyAndLogSyncError,
} from '../db/stores/syncDispatchStore.js';
import {
  createTreasuryTransfer,
  createCustodyExpense,
  createCustodySettlement,
} from '../db/stores/treasuryStore.js';
import { executeBulkExcelImport } from '../db/stores/excelImportStore.js';
import { assertEntityImportPermission } from './import.js';

const router = Router();
router.use(requireAuth);

function mapPgConflictRow(r, viewer = null) {
  const redactCosts = viewer?.role === 'representative';
  return {
    id: r.id,
    operationId: r.operation_id,
    operationType: r.operation_type,
    entityType: r.entity_type,
    entityId: r.entity_id || undefined,
    deviceId: r.device_id || undefined,
    userId: r.user_id || undefined,
    userName: r.user_name || '',
    conflictReason: r.conflict_reason,
    localPayload: sanitizeSyncPayload(r.local_payload || {}, { redactCosts }),
    serverSnapshot: sanitizeSyncPayload(r.server_snapshot || {}, { redactCosts }),
    status: r.status,
    resolutionNotes: r.resolution_notes || '',
    resolvedBy: r.resolved_by || undefined,
    resolvedAt: r.resolved_at ? isoTimestamp(r.resolved_at) : undefined,
    createdAt: isoTimestamp(r.created_at),
  };
}

async function listUserScopedConflicts(user) {
  const global = canManageSyncConflictsGlobally(user);
  const redactCosts = user?.role === 'representative';
  if (await isPgMode()) {
    const pool = getPool();
    const res = global
      ? await pool.query(`SELECT * FROM sync_conflicts ORDER BY created_at DESC LIMIT 300`)
      : await pool.query(
          `SELECT * FROM sync_conflicts WHERE user_id = $1 ORDER BY created_at DESC LIMIT 150`,
          [user.id]
        );
    return res.rows.map((r) => mapPgConflictRow(r, user));
  }
  const db = readJsonDatabase();
  const list = db.syncConflicts || [];
  const scoped = global ? list : list.filter((c) => c.userId === user.id);
  return scoped.map((c) => ({
    ...c,
    localPayload: sanitizeSyncPayload(c.localPayload || {}, { redactCosts }),
    serverSnapshot: sanitizeSyncPayload(c.serverSnapshot || {}, { redactCosts }),
  }));
}

async function findSyncOpDeduplication(userId, operationId) {
  if (!userId || !operationId) return null;
  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(
      `SELECT * FROM sync_operation_logs WHERE user_id = $1 AND operation_id = $2 LIMIT 1`,
      [userId, operationId]
    );
    return res.rows[0] || null;
  }
  const db = readJsonDatabase();
  return (db.syncOperationLogs || []).find(
    (entry) => entry.userId === userId && entry.operationId === operationId
  ) || null;
}

// A durable processing claim prevents two server processes from applying the
// same offline operation concurrently. A claim is only released as failed when
// the operation is known not to have committed; connection-loss ambiguity keeps
// it processing so a retry cannot duplicate stock or financial effects.
async function claimSyncOperation(op, user, deviceId = null) {
  if (await isPgMode()) {
    const pool = getPool();
    const id = generateServerId('SYNL');
    const inserted = await pool.query(
      `INSERT INTO sync_operation_logs
       (id, operation_id, user_id, device_id, operation_type, entity_type, entity_id, status, response_json, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'processing','{}'::jsonb,NOW())
       ON CONFLICT (user_id, operation_id) DO NOTHING
       RETURNING *`,
      [id, op.operationId, user.id, deviceId || null, op.operationType, op.entityType || 'unknown', op.entityId || null]
    );
    // pg-mem may return the conflicting row for INSERT ... ON CONFLICT DO NOTHING.
    // A claim is ours only when the returned primary key equals the ID we generated.
    const insertedRow = inserted.rows[0];
    if (insertedRow && String(insertedRow.id) === String(id)) return { state: 'claimed', record: insertedRow };
    const existing = await findSyncOpDeduplication(user.id, op.operationId);
    if (existing && (existing.status === 'synced' || existing.status === 'deduplicated')) {
      return { state: 'deduplicated', record: existing };
    }
    const retry = await pool.query(
      `UPDATE sync_operation_logs SET status = 'processing', response_json = '{}'::jsonb, created_at = NOW(),
       device_id = COALESCE($3, device_id)
       WHERE user_id = $1 AND operation_id = $2 AND status = 'failed'
       RETURNING *`,
      [user.id, op.operationId, deviceId || null]
    );
    if (retry.rows[0]) return { state: 'claimed', record: retry.rows[0] };
    return { state: 'in_progress', record: existing };
  }

  let outcome = { state: 'in_progress', record: null };
  await withJsonTransaction((db) => {
    db.syncOperationLogs ||= [];
    const existing = db.syncOperationLogs.find((entry) => entry.userId === user.id && entry.operationId === op.operationId);
    if (!existing) {
      const record = {
        id: generateServerId('SYNL'), operationId: op.operationId, userId: user.id,
        deviceId: deviceId || null, operationType: op.operationType, entityType: op.entityType || 'unknown',
        entityId: op.entityId || null, status: 'processing', responseJson: {}, createdAt: nowIso(),
      };
      db.syncOperationLogs.unshift(record);
      outcome = { state: 'claimed', record };
    } else if (existing.status === 'failed') {
      Object.assign(existing, { status: 'processing', responseJson: {}, createdAt: nowIso(), deviceId: deviceId || existing.deviceId });
      outcome = { state: 'claimed', record: existing };
    } else if (existing.status === 'synced' || existing.status === 'deduplicated') {
      outcome = { state: 'deduplicated', record: existing };
    } else {
      outcome = { state: 'in_progress', record: existing };
    }
    if (db.syncOperationLogs.length > 5000) {
      // Never evict active claims: doing so would allow an in-flight operation ID to execute twice.
      const excess = db.syncOperationLogs.length - 5000;
      for (let index = db.syncOperationLogs.length - 1; index >= 0 && excess > 0; index -= 1) {
        const status = db.syncOperationLogs[index]?.status;
        if (status === 'synced' || status === 'deduplicated' || status === 'failed') {
          db.syncOperationLogs.splice(index, 1);
          excess -= 1;
        }
      }
    }
  });
  return outcome;
}

async function markSyncOperationFailed(userId, operationId, errorMessage) {
  // This helper is reserved for outcomes that cannot be proven rolled back
  // (for example, a lost COMMIT acknowledgement). Never turn an uncertain
  // financial/stock result into an automatically retryable failed claim.
  const responseJson = {
    error: String(errorMessage || 'Operation failed').slice(0, 500),
    requiresReview: true,
    outcome: 'unknown',
  };
  if (await isPgMode()) {
    const pool = getPool();
    const updated = await pool.query(
      `UPDATE sync_operation_logs SET status = 'needs_review', response_json = $3
       WHERE user_id = $1 AND operation_id = $2 AND status = 'processing'`,
      [userId, operationId, JSON.stringify(responseJson)]
    );
    if (updated.rowCount === 0) {
      await pool.query(
        `INSERT INTO sync_operation_logs
         (id, operation_id, user_id, operation_type, entity_type, status, response_json, created_at)
         VALUES ($1,$2,$3,'unknown','unknown','needs_review',$4,NOW())
         ON CONFLICT (user_id, operation_id) DO UPDATE
         SET status = 'needs_review', response_json = EXCLUDED.response_json, created_at = NOW()
         WHERE sync_operation_logs.status IN ('failed','needs_review','processing')`,
        [generateServerId('SYNL'), operationId, userId, JSON.stringify(responseJson)]
      );
    }
    return;
  }
  await withJsonTransaction((db) => {
    const row = (db.syncOperationLogs || []).find((entry) => entry.userId === userId && entry.operationId === operationId && entry.status === 'processing');
    if (row) { row.status = 'needs_review'; row.responseJson = responseJson; }
  });
}

async function recordSyncOpLog(entry) {
  const now = nowIso();
  if (await isPgMode()) {
    const updated = await getPool().query(
      `UPDATE sync_operation_logs
       SET device_id = COALESCE($3, device_id), operation_type = $4, entity_type = $5,
           entity_id = COALESCE($6, entity_id), status = $7, response_json = $8, created_at = $9
       WHERE user_id = $1 AND operation_id = $2 AND status = 'processing'
       RETURNING id`,
      [entry.userId, entry.operationId, entry.deviceId || null, entry.operationType, entry.entityType,
       entry.entityId || null, entry.status, JSON.stringify(entry.responseJson || {}), now]
    );
    const updatedCount = Array.isArray(updated.rows) ? updated.rows.length : Number(updated.rowCount || 0);
    if (updatedCount !== 1 && entry.status === 'needs_review') {
      const inserted = await getPool().query(
        `INSERT INTO sync_operation_logs
         (id, operation_id, user_id, device_id, operation_type, entity_type, entity_id, status, response_json, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'needs_review',$8,$9)
         ON CONFLICT (user_id, operation_id) DO UPDATE
         SET status = 'needs_review', response_json = EXCLUDED.response_json,
             device_id = COALESCE(EXCLUDED.device_id, sync_operation_logs.device_id),
             entity_id = COALESCE(EXCLUDED.entity_id, sync_operation_logs.entity_id),
             created_at = EXCLUDED.created_at
         WHERE sync_operation_logs.status IN ('failed','needs_review','processing')
         RETURNING id`,
        [generateServerId('SYNL'), entry.operationId, entry.userId, entry.deviceId || null,
         entry.operationType, entry.entityType || 'unknown', entry.entityId || null,
         JSON.stringify(entry.responseJson || {}), now]
      );
      if (inserted.rowCount === 1) return;
    }
    if (updatedCount !== 1) {
      throw new AppError(409, 'تعذر تأكيد نتيجة المزامنة لأن حجز العملية لم يعد نشطًا؛ يلزم فحص العملية قبل إعادة المحاولة', 'SYNC_OPERATION_CLAIM_LOST');
    }
    return;
  }
  await withJsonTransaction((db) => {
    const row = (db.syncOperationLogs || []).find((l) => l.userId === entry.userId && l.operationId === entry.operationId);
    if (!row || row.status !== 'processing') {
      throw new AppError(409, 'تعذر تأكيد نتيجة المزامنة لأن حجز العملية لم يعد نشطًا؛ يلزم فحص العملية قبل إعادة المحاولة', 'SYNC_OPERATION_CLAIM_LOST');
    }
    Object.assign(row, { ...entry, createdAt: now });
  });
}

async function executeClaimedSyncOperation({ op, user, authContext, deviceId, responseJson, onEffectApplied }) {
  const execute = async () => {
    const claim = await claimSyncOperation(op, user, deviceId);
    if (claim.state !== 'claimed') return { claim, result: null };
    const result = await applySingleOperation(op, authContext);
    if (typeof onEffectApplied === 'function') onEffectApplied();
    await recordSyncOpLog({
      operationId: op.operationId,
      userId: user.id,
      deviceId,
      operationType: op.operationType,
      entityType: op.entityType || 'unknown',
      entityId: op.entityId || result?.id || result?.order?.id || result?.invoice?.id ||
        result?.transfer?.id || result?.request?.id || result?.operation?.id,
      status: 'synced',
      responseJson: typeof responseJson === 'function' ? responseJson(result) : (responseJson || result || {}),
    });
    return { claim, result };
  };

  // PostgreSQL claim, all nested store writes, and completion ledger share one
  // connection/transaction. JSON mode retains its existing serialized ledger path.
  return (await isPgMode()) ? withTransaction(execute) : execute();
}

async function persistSyncConflict({ op, user, conflictReason, serverSnapshot, deviceId }) {
  const persist = async () => {
    const conflict = await createConflictRecord({ op, user, conflictReason, serverSnapshot });
    await recordSyncOpLog({
      operationId: op.operationId,
      userId: user.id,
      deviceId,
      operationType: op.operationType,
      entityType: op.entityType || 'unknown',
      entityId: op.entityId || null,
      status: 'needs_review',
      responseJson: { conflictId: conflict.id },
    });
    return conflict;
  };
  return (await isPgMode()) ? withTransaction(persist) : persist();
}

async function createConflictRecord({ op, user, conflictReason, serverSnapshot }) {
  const redactCosts = user?.role === 'representative';
  const safeLocalPayload = sanitizeSyncPayload(op.payload || {}, { redactCosts });
  const safeServerSnapshot = sanitizeSyncPayload(serverSnapshot || {}, { redactCosts });
  const conflict = {
    id: generateServerId('CONF'),
    operationId: op.operationId,
    operationType: op.operationType,
    entityType: op.entityType || 'unknown',
    entityId: op.entityId || undefined,
    deviceId: op.deviceId || undefined,
    userId: user.id,
    userName: user.fullName || user.username,
    conflictReason,
    localPayload: safeLocalPayload,
    serverSnapshot: safeServerSnapshot,
    status: 'needs_review',
    resolutionNotes: '',
    createdAt: nowIso(),
  };

  if (await isPgMode()) {
    const pool = getPool();
    await pool.query(
      `INSERT INTO sync_conflicts (id, operation_id, operation_type, entity_type, entity_id, device_id, user_id, user_name, conflict_reason, local_payload, server_snapshot, status, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        conflict.id,
        conflict.operationId,
        conflict.operationType,
        conflict.entityType,
        conflict.entityId || null,
        conflict.deviceId || null,
        conflict.userId,
        conflict.userName,
        conflict.conflictReason,
        JSON.stringify(conflict.localPayload),
        JSON.stringify(conflict.serverSnapshot),
        conflict.status,
        conflict.createdAt,
      ]
    );
    return conflict;
  }

  await withJsonTransaction((db) => {
    db.syncConflicts.unshift(conflict);
  });
  return conflict;
}

function assertStaffPermission(user, permKey) {
  if (user.role === 'customer') {
    throw new AppError(403, 'هذه العملية مخصصة لموظفي وإدارة الشركة فقط', 'FORBIDDEN_STAFF_ONLY');
  }
  if (user.role === 'representative' && permKey && ADMIN_ONLY_PERMISSION_KEYS.has(permKey)) {
    throw new AppError(
      403,
      `هذه الصلاحية (${permKey}) غير متاحة لحسابات المناديب`,
      'FORBIDDEN_ROLE_PERMISSION'
    );
  }
  if (user.role !== 'admin' && permKey && user.permissions?.[permKey] !== true) {
    throw new AppError(403, `ليس لديك الصلاحية المطلوبة (${permKey})`, 'FORBIDDEN_PERMISSION');
  }
}

async function applySingleOperation(op, authContext, { ignoreVersionCheck = false } = {}) {
  const user = authContext.user;
  const rawPayload = op.payload && typeof op.payload === 'object' ? { ...op.payload } : {};
  delete rawPayload.createdBy;
  delete rawPayload.createdByUserId;
  delete rawPayload.sentBy;
  delete rawPayload.sentByUserId;
  const payload = rawPayload;
  const opId = op.operationId;
  const opType = op.operationType;

  if (opType === 'create_order') {
    const isCustomer = user.role === 'customer';
    const isRep = user.role === 'representative';
    if (
      !isCustomer &&
      !isRep &&
      user.role !== 'admin' &&
      !user.permissions?.canManageSales &&
      !user.permissions?.canAdd
    ) {
      throw new AppError(403, 'ليس لديك صلاحية إنشاء طلبات عملاء أو مندوبين', 'FORBIDDEN');
    }
    if (isRep && payload?.customerId) {
      const cust = await getCustomerById(payload.customerId);
      if (cust) {
        const rep = authContext.representativeProfile || (await getRepresentativeByUserId(user.id));
        await assertRepCanAccessCustomer(cust, user, rep);
      }
    }
    return createCustomerOrder(
      {
        ...payload,
        idempotencyKey: opId,
        originDeviceId: op.deviceId || authContext.deviceId,
      },
      authContext
    );
  }

  if (opType === 'create_availability_request') {
    if (
      user.role !== 'customer' &&
      user.role !== 'admin' &&
      !user.permissions?.canManageSales &&
      !user.permissions?.canManageInventory &&
      !user.permissions?.canAdd
    ) {
      throw new AppError(403, 'ليس لديك صلاحية تسجيل طلبات توفير الأصناف', 'FORBIDDEN');
    }
    return createAvailabilityRequest(
      {
        ...payload,
        idempotencyKey: opId,
        originDeviceId: op.deviceId || authContext.deviceId,
      },
      authContext
    );
  }

  if (opType === 'create_sales_invoice') {
    assertStaffPermission(user, 'canManageSales');
    if (user.role === 'representative' && payload?.customerId) {
      const cust = await getCustomerById(payload.customerId);
      if (cust) {
        const rep = authContext.representativeProfile || (await getRepresentativeByUserId(user.id));
        await assertRepCanAccessCustomer(cust, user, rep);
      }
    }
    return createSalesInvoice(
      { ...payload, originDeviceId: op.deviceId || authContext.deviceId },
      user,
      opId
    );
  }

  if (opType === 'create_purchase_invoice') {
    if (user.role !== 'admin' && !user.permissions?.canManagePurchases && !user.permissions?.canCreatePurchase) {
      throw new AppError(403, 'ليس لديك صلاحية إنشاء فواتير الشراء (canManagePurchases / canCreatePurchase)', 'FORBIDDEN_PERMISSION');
    }
    return createPurchaseInvoice(
      { ...payload, originDeviceId: op.deviceId || authContext.deviceId },
      user,
      opId
    );
  }

  if (opType === 'send_purchase_invoice') {
    if (
      user.role !== 'admin' &&
      !user.permissions?.canCreatePurchase &&
      !user.permissions?.canManagePurchases &&
      !user.permissions?.canSend
    ) {
      throw new AppError(403, 'ليس لديك صلاحية إرسال فواتير الشراء', 'FORBIDDEN_PERMISSION');
    }
    const invoiceId = payload.invoiceId || op.entityId;
    return sendPurchaseInvoice(invoiceId, payload, user, opId);
  }

  if (opType === 'edit_sales_invoice') {
    assertStaffPermission(user, 'canManageSales');
    assertStaffPermission(user, 'canEdit');
    const invoiceId = payload.invoiceId || op.entityId;
    const invoices = await listInvoices(user);
    const serverInv = invoices.find((i) => i.id === invoiceId);
    if (!serverInv) {
      throw new AppError(404, 'الفاتورة غير موجودة على السيرفر', 'INVOICE_NOT_FOUND');
    }
    if (serverInv.status === 'cancelled') {
      throw new AppError(409, 'تم إلغاء الفاتورة على السيرفر قبل المزامنة', 'INVOICE_CANCELLED', {
        serverSnapshot: serverInv,
      });
    }
    if (
      !ignoreVersionCheck &&
      payload.baseVersion !== undefined &&
      Number(serverInv.version || 1) > Number(payload.baseVersion)
    ) {
      throw new AppError(
        409,
        `تم تعديل الفاتورة (${serverInv.invoiceNumber}) على السيرفر لإصدار أحدث (${serverInv.version}) قبل مزامنة هذا الجهاز.`,
        'VERSION_CONFLICT',
        { serverSnapshot: serverInv }
      );
    }
    return editSalesInvoice(invoiceId, { ...payload, ignoreVersionCheck }, user);
  }

  if (opType === 'edit_purchase_invoice') {
    if (
      user.role !== 'admin' &&
      !user.permissions?.canManagePurchases &&
      !user.permissions?.canCreatePurchase
    ) {
      throw new AppError(403, 'ليس لديك صلاحية تعديل فواتير المشتريات', 'FORBIDDEN_PERMISSION');
    }
    assertStaffPermission(user, 'canEdit');
    const invoiceId = payload.invoiceId || op.entityId;
    const invoices = await listInvoices(user);
    const serverInv = invoices.find((i) => i.id === invoiceId);
    if (!serverInv) {
      throw new AppError(404, 'فاتورة المشتريات غير موجودة على السيرفر', 'INVOICE_NOT_FOUND');
    }
    if (serverInv.type !== 'purchase') {
      throw new AppError(400, 'المستند المحدد ليس فاتورة مشتريات', 'NOT_PURCHASE_INVOICE');
    }
    if (serverInv.status === 'cancelled') {
      throw new AppError(409, 'تم إلغاء فاتورة المشتريات على السيرفر قبل المزامنة', 'INVOICE_CANCELLED', {
        serverSnapshot: serverInv,
      });
    }
    if (
      !ignoreVersionCheck &&
      payload.baseVersion !== undefined &&
      Number(serverInv.version || 1) > Number(payload.baseVersion)
    ) {
      throw new AppError(
        409,
        `تم تعديل فاتورة المشتريات (${serverInv.invoiceNumber}) على السيرفر لإصدار أحدث (${serverInv.version}) قبل مزامنة هذا الجهاز.`,
        'VERSION_CONFLICT',
        { serverSnapshot: serverInv }
      );
    }
    return editPurchaseInvoice(invoiceId, { ...payload, ignoreVersionCheck }, user);
  }

  if (opType === 'delete_purchase_draft') {
    if (
      user.role !== 'admin' &&
      !user.permissions?.canManagePurchases &&
      !user.permissions?.canCreatePurchase
    ) {
      throw new AppError(403, 'ليس لديك صلاحية حذف مسودة فاتورة الشراء', 'FORBIDDEN_PERMISSION');
    }
    const invoiceId = payload.invoiceId || op.entityId;
    return deleteDraftPurchaseInvoice(invoiceId, user);
  }

  if (opType === 'create_invoice_return') {
    const isPurchaseReturn = payload?.type === 'purchase_return';
    const isCashRefund = payload?.refundType === 'cash';
    if (user.role === 'representative' && String(payload?.cashboxId || '').trim()) {
      throw new AppError(
        403,
        'غير مصرح للمندوب باختيار خزينة الشركة أو تنفيذ عمليات نقدية مباشرة عليها',
        'FORBIDDEN_REP_CASHBOX_SELECTION'
      );
    }
    if (isPurchaseReturn) {
      if (user.role === 'representative') {
        throw new AppError(
          403,
          'لا يمكن للمندوب تنفيذ مرتجع مشتريات مباشر؛ يرجى رفع طلب مرتجع مشتريات لاعتماد الإدارة',
          'FORBIDDEN_REP_DIRECT_PURCHASE_RETURN'
        );
      }
      assertStaffPermission(user, 'canManagePurchases');
    } else {
      if (user.role === 'representative' && isCashRefund) {
        throw new AppError(
          403,
          'لا يمكن للمندوب تنفيذ مرتجع مبيعات نقدي مباشرة من الخزينة؛ يرجى رفع طلب مرتجع مبيعات نقدي لاعتماد الخزينة/الإدارة',
          'FORBIDDEN_REP_CASH_RETURN'
        );
      }
      assertStaffPermission(user, 'canManageSales');
    }
    return createInvoiceReturn(payload, user, opId);
  }

  if (opType === 'create_purchase_return_request') {
    if (user.role === 'customer') {
      throw new AppError(403, 'غير مصرح للعملاء بإنشاء طلبات مرتجع مشتريات', 'FORBIDDEN');
    }
    if (user.role !== 'admin' && !user.permissions?.canCreatePurchase && !user.permissions?.canManagePurchases) {
      throw new AppError(403, 'ليس لديك صلاحية إنشاء طلب مرتجع مشتريات', 'FORBIDDEN_PERMISSION');
    }
    return createPurchaseReturnRequest(payload, user, opId);
  }

  if (opType === 'create_sales_return_request') {
    if (user.role === 'customer') {
      throw new AppError(403, 'غير مصرح للعملاء بإنشاء طلبات مرتجع مبيعات', 'FORBIDDEN');
    }
    assertStaffPermission(user, 'canManageSales');
    return createSalesReturnRequest(payload, user, opId);
  }

  if (opType === 'add_invoice_payment') {
    const canAttemptPayment =
      user.role === 'admin' ||
      Boolean(user.permissions?.canManageAccounts) ||
      Boolean(user.permissions?.canManageSales) ||
      Boolean(user.permissions?.canManagePurchases) ||
      Boolean(user.permissions?.canCreatePurchase);
    if (!canAttemptPayment) {
      throw new AppError(403, 'ليس لديك صلاحية تسجيل دفعات على الفواتير', 'FORBIDDEN_PERMISSION');
    }
    return addInvoicePayment(payload.invoiceId || op.entityId, payload, user, opId);
  }

  if (opType === 'record_customer_payment') {
    const canCollectPayment =
      user.role === 'admin' ||
      Boolean(user.permissions?.canManageAccounts) ||
      (user.role === 'representative' && Boolean(user.permissions?.canManageSales));
    if (!canCollectPayment) {
      throw new AppError(403, 'ليس لديك صلاحية تسجيل تحصيل دفعات العملاء', 'FORBIDDEN_PERMISSION');
    }
    const customerId = payload.customerId || op.entityId;
    const cust = await getCustomerById(customerId);
    if (!cust) {
      throw new AppError(404, 'العميل غير موجود على السيرفر', 'CUSTOMER_NOT_FOUND');
    }
    if (user.role === 'representative') {
      const rep = authContext.representativeProfile || (await getRepresentativeByUserId(user.id));
      if (!rep) {
        throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
      }
      await assertRepCanAccessCustomer(cust, user, rep);
    }
    return recordCustomerPayment({ ...payload, customerId }, user, opId);
  }

  if (opType === 'record_order_advance') {
    if (
      user.role !== 'admin' &&
      user.role !== 'representative' &&
      !user.permissions?.canManageAccounts &&
      !user.permissions?.canManageSales
    ) {
      throw new AppError(403, 'ليس لديك صلاحية تسجيل دفعات مقدمة', 'FORBIDDEN');
    }
    return recordOrderAdvancePayment(payload.orderId || op.entityId, payload, user, opId);
  }

  if (opType === 'update_order_delivery') {
    if (user.role !== 'admin' && user.role !== 'representative' && !user.permissions?.canManageSales) {
      throw new AppError(403, 'ليس لديك صلاحية تحديث حالة التوصيل', 'FORBIDDEN');
    }
    return updateOrderDeliveryStatus(
      payload.orderId || op.entityId,
      { ...payload, idempotencyKey: opId },
      authContext
    );
  }

  if (opType === 'execute_cash_operation') {
    if (user.role === 'representative' || user.role === 'customer') {
      throw new AppError(403, 'العمليات الإدارية للخزائن والمصروفات والموردين غير متاحة للمندوبين', 'FORBIDDEN_REP_CASHBOX_OP');
    }
    if (payload?.type === 'cashbox_transfer') {
      assertStaffPermission(user, 'canManageCashboxes');
    } else if (!hasGranularPerm(user, 'canAddCashOperation')) {
      throw new AppError(403, 'ليس لديك صلاحية تنفيذ العمليات النقدية', 'FORBIDDEN');
    }
    return executeCashOperation(payload, user, opId);
  }

  if (opType === 'create_customer') {
    assertStaffPermission(user, 'canAdd');
    return createCustomer(payload, user);
  }

  if (opType === 'create_supplier') {
    if (user.role !== 'admin' && !user.permissions?.canManagePurchases && !user.permissions?.canCreatePurchase) {
      throw new AppError(403, 'ليس لديك صلاحية إضافة موردين', 'FORBIDDEN_PERMISSION');
    }
    return createSupplier(payload, user);
  }

  if (opType === 'update_supplier') {
    if (user.role !== 'admin' && !user.permissions?.canManagePurchases && !user.permissions?.canCreatePurchase) {
      throw new AppError(403, 'ليس لديك صلاحية تعديل الموردين', 'FORBIDDEN_PERMISSION');
    }
    const supplierId = payload.supplierId || op.entityId;
    if (!supplierId) throw new AppError(400, 'معرّف المورد مطلوب', 'SUPPLIER_ID_REQUIRED');
    const supPatch = payload.updates && typeof payload.updates === 'object' ? payload.updates : payload;
    if (!ignoreVersionCheck && supPatch.baseVersion !== undefined) {
      const staffSnap = await getStaffBootstrapData(user);
      const serverSupp = (staffSnap.suppliers || []).find((s) => s.id === supplierId);
      if (serverSupp && serverSupp.version !== undefined && Number(serverSupp.version) > Number(supPatch.baseVersion)) {
        throw new AppError(
          409,
          `تم تعديل بيانات المورد (${serverSupp.name}) على السيرفر لإصدار أحدث (${serverSupp.version}) قبل مزامنة هذا الجهاز.`,
          'VERSION_CONFLICT',
          { serverSnapshot: serverSupp }
        );
      }
    }
    return updateSupplier(supplierId, supPatch, user);
  }

  if (opType === 'record_supplier_payment') {
    if (user.role === 'representative' || user.role === 'customer') {
      throw new AppError(403, 'العمليات الإدارية للخزائن والموردين غير متاحة للمندوبين', 'FORBIDDEN_REP_CASHBOX_OP');
    }
    if (user.role !== 'admin' && !user.permissions?.canManagePurchases && !user.permissions?.canManageAccounts && !user.permissions?.canManageCashboxes) {
      throw new AppError(403, 'ليس لديك صلاحية تسجيل سداد للموردين', 'FORBIDDEN_PERMISSION');
    }
    return recordSupplierPayment(
      {
        supplierId: payload.supplierId || op.entityId,
        amount: payload.amount,
        cashboxId: payload.cashboxId,
        notes: payload.notes || '',
        date: payload.date,
      },
      user,
      opId
    );
  }

  if (opType === 'settle_supplier_advance') {
    if (user.role === 'representative' || user.role === 'customer') {
      throw new AppError(403, 'العمليات الإدارية للخزائن والموردين غير متاحة للمندوبين', 'FORBIDDEN_REP_CASHBOX_OP');
    }
    if (user.role !== 'admin' && !user.permissions?.canManagePurchases && !user.permissions?.canManageAccounts && !user.permissions?.canManageCashboxes) {
      throw new AppError(403, 'ليس لديك صلاحية تسوية دفعات الموردين المقدمة', 'FORBIDDEN_PERMISSION');
    }
    return settleSupplierAdvance(
      {
        supplierId: payload.supplierId || op.entityId,
        invoiceId: payload.invoiceId,
        amount: payload.amount,
        notes: payload.notes || '',
        date: payload.date,
      },
      user,
      opId
    );
  }

  if (opType === 'create_product_group') {
    assertStaffPermission(user, 'canManageInventory');
    if (user.role !== 'admin' && user.permissions?.canAdd === false) {
      throw new AppError(403, 'ليس لديك صلاحية إضافة مجموعات الأصناف', 'FORBIDDEN_PERMISSION');
    }
    const gid = op.entityId || op.localId || payload.id;
    const allGroups = await listProductGroups();
    const existingById = gid ? allGroups.find((g) => g.id === gid) : null;
    if (existingById) return existingById;
    const existingByName = allGroups.find(
      (g) => String(g.name || '').trim().toLowerCase() === String(payload.name || '').trim().toLowerCase()
    );
    if (existingByName) return existingByName;
    return createProductGroup({ ...payload, ...(gid ? { id: gid } : {}) }, user);
  }

  if (opType === 'update_product_group') {
    assertStaffPermission(user, 'canManageInventory');
    const groupId = payload.groupId || op.entityId;
    if (!groupId) throw new AppError(400, 'معرّف المجموعة مطلوب', 'GROUP_ID_REQUIRED');
    const grpPatch = payload.updates && typeof payload.updates === 'object' ? payload.updates : payload;
    return updateProductGroup(groupId, grpPatch, user);
  }

  if (opType === 'create_category') {
    assertStaffPermission(user, 'canManageInventory');
    if (user.role !== 'admin' && user.permissions?.canAdd === false) {
      throw new AppError(403, 'ليس لديك صلاحية إضافة تصنيفات الأصناف', 'FORBIDDEN_PERMISSION');
    }
    const cid = op.entityId || op.localId || payload.id;
    const allCats = await listCategories();
    const existingById = cid ? allCats.find((c) => c.id === cid) : null;
    if (existingById) return existingById;
    const targetGroupId = String(payload.groupId || '').trim();
    const existingByName = allCats.find(
      (c) =>
        String(c.groupId || '').trim() === targetGroupId &&
        String(c.name || '').trim().toLowerCase() === String(payload.name || '').trim().toLowerCase()
    );
    if (existingByName) return existingByName;
    return createCategory({ ...payload, ...(cid ? { id: cid } : {}) }, user);
  }

  if (opType === 'update_category') {
    assertStaffPermission(user, 'canManageInventory');
    const categoryId = payload.categoryId || op.entityId;
    if (!categoryId) throw new AppError(400, 'معرّف التصنيف مطلوب', 'CATEGORY_ID_REQUIRED');
    const catPatch = payload.updates && typeof payload.updates === 'object' ? payload.updates : payload;
    return updateCategory(categoryId, catPatch, user);
  }

  if (opType === 'create_product_unit') {
    assertStaffPermission(user, 'canManageInventory');
    if (user.role !== 'admin' && user.permissions?.canAdd === false) {
      throw new AppError(403, 'ليس لديك صلاحية إضافة وحدات الأصناف', 'FORBIDDEN_PERMISSION');
    }
    const uid = op.entityId || op.localId || payload.id;
    const allUnits = await listProductUnits();
    const existingById = uid ? allUnits.find((u) => u.id === uid) : null;
    if (existingById) return existingById;
    const existingByName = allUnits.find(
      (u) => String(u.name || '').trim().toLowerCase() === String(payload.name || '').trim().toLowerCase()
    );
    if (existingByName) return existingByName;
    return createProductUnit({ ...payload, ...(uid ? { id: uid } : {}) }, user);
  }

  if (opType === 'update_product_unit') {
    assertStaffPermission(user, 'canManageInventory');
    const unitId = payload.unitId || op.entityId;
    if (!unitId) throw new AppError(400, 'معرّف الوحدة مطلوب', 'UNIT_ID_REQUIRED');
    const unitPatch = payload.updates && typeof payload.updates === 'object' ? payload.updates : payload;
    return updateProductUnit(unitId, unitPatch, user);
  }

  if (opType === 'create_product') {
    assertStaffPermission(user, 'canManageInventory');
    if (user.role !== 'admin' && user.permissions?.canAdd === false) {
      throw new AppError(403, 'ليس لديك صلاحية إضافة أصناف جديدة', 'FORBIDDEN_PERMISSION');
    }
    const pid = op.entityId || op.localId || payload.id;
    return createProduct(
      {
        ...payload,
        ...(pid ? { id: pid } : {}),
        codeAutoGenerated: payload.codeAutoGenerated !== undefined ? Boolean(payload.codeAutoGenerated) : true,
        syncIdempotent: true,
      },
      user
    );
  }

  if (opType === 'update_product') {
    assertStaffPermission(user, 'canManageInventory');
    const productId = payload.productId || op.entityId;
    if (!productId) throw new AppError(400, 'معرّف الصنف مطلوب', 'PRODUCT_ID_REQUIRED');
    const prodPatch = payload.updates && typeof payload.updates === 'object' ? payload.updates : payload;
    const allProds = await listProducts({ forCustomer: false, forRepresentative: false });
    const serverProd = allProds.find((p) => p.id === productId);
    if (!serverProd) {
      throw new AppError(404, 'الصنف غير موجود على السيرفر', 'PRODUCT_NOT_FOUND');
    }
    if (
      !ignoreVersionCheck &&
      prodPatch.baseVersion !== undefined &&
      Number(serverProd.version || 1) > Number(prodPatch.baseVersion)
    ) {
      throw new AppError(
        409,
        `تم تعديل الصنف (${serverProd.name}) على السيرفر لإصدار أحدث (${serverProd.version}) قبل مزامنة هذا الجهاز.`,
        'VERSION_CONFLICT',
        { serverSnapshot: serverProd }
      );
    }
    return updateProduct(productId, prodPatch, user);
  }

  if (opType === 'delete_product') {
    assertStaffPermission(user, 'canManageInventory');
    const productId = payload.productId || op.entityId;
    if (!productId) throw new AppError(400, 'معرّف الصنف مطلوب', 'PRODUCT_ID_REQUIRED');
    return deleteProduct(productId, user);
  }

  if (opType === 'create_warehouse') {
    if (user.role === 'representative' || user.role === 'customer') {
      throw new AppError(403, 'إدارة المستودعات غير متاحة للمندوبين أو العملاء', 'FORBIDDEN');
    }
    assertStaffPermission(user, 'canManageInventory');
    const wid = op.entityId || op.localId || payload.id;
    return createWarehouse({ ...payload, ...(wid ? { id: wid } : {}) }, user);
  }

  if (opType === 'update_warehouse') {
    if (user.role === 'representative' || user.role === 'customer') {
      throw new AppError(403, 'إدارة المستودعات غير متاحة للمندوبين أو العملاء', 'FORBIDDEN');
    }
    assertStaffPermission(user, 'canManageInventory');
    const warehouseId = payload.warehouseId || op.entityId;
    if (!warehouseId) throw new AppError(400, 'معرّف المستودع مطلوب', 'WAREHOUSE_ID_REQUIRED');
    const whPatch = payload.updates && typeof payload.updates === 'object' ? payload.updates : payload;
    return updateWarehouse(warehouseId, whPatch, user);
  }

  if (opType === 'adjust_stock') {
    assertStaffPermission(user, 'canManageInventory');
    return adjustStock(payload, user);
  }

  if (opType === 'create_cashbox') {
    if (user.role === 'representative' || user.role === 'customer') {
      throw new AppError(403, 'إدارة الخزائن غير متاحة للمندوبين أو العملاء', 'FORBIDDEN_REP_CASHBOX_OP');
    }
    assertStaffPermission(user, 'canManageCashboxes');
    return createCashbox(payload, user);
  }

  if (opType === 'update_cashbox') {
    if (user.role === 'representative' || user.role === 'customer') {
      throw new AppError(403, 'إدارة الخزائن غير متاحة للمندوبين أو العملاء', 'FORBIDDEN_REP_CASHBOX_OP');
    }
    assertStaffPermission(user, 'canManageCashboxes');
    const cashboxId = payload.cashboxId || op.entityId;
    if (!cashboxId) throw new AppError(400, 'معرّف الخزينة مطلوب', 'CASHBOX_ID_REQUIRED');
    const cbPatch = payload.updates && typeof payload.updates === 'object' ? payload.updates : payload;
    return updateCashbox(cashboxId, cbPatch, user);
  }

  if (opType === 'record_damaged_stock') {
    assertStaffPermission(user, 'canManageInventory');
    return recordDamagedStock(payload, user);
  }

  if (opType === 'transfer_stock') {
    assertStaffPermission(user, 'canManageInventory');
    return transferStock(payload, user, opId);
  }

  if (opType === 'convert_quote_to_invoice') {
    assertStaffPermission(user, 'canManageSales');
    const quoteId = payload.quoteId || op.entityId;
    if (!quoteId) throw new AppError(400, 'معرّف عرض السعر مطلوب', 'QUOTE_ID_REQUIRED');
    return convertQuoteToInvoice(quoteId, payload, user, opId);
  }

  if (opType === 'confirm_draft_invoice') {
    if (user.role === 'customer') {
      throw new AppError(403, 'غير مصرح للعملاء باعتماد الفواتير', 'FORBIDDEN_STAFF_ONLY');
    }
    const invoiceId = payload.invoiceId || op.entityId;
    if (!invoiceId) throw new AppError(400, 'معرّف الفاتورة مطلوب', 'INVOICE_ID_REQUIRED');
    return confirmDraftInvoice(invoiceId, user, payload);
  }

  if (opType === 'cancel_invoice') {
    assertStaffPermission(user, 'canDelete');
    const invoiceId = payload.invoiceId || op.entityId;
    if (!invoiceId) throw new AppError(400, 'معرّف الفاتورة مطلوب', 'INVOICE_ID_REQUIRED');
    return cancelInvoice(invoiceId, payload.reason || '', user);
  }

  if (opType === 'create_sales_quote') {
    assertStaffPermission(user, 'canManageSales');
    if (user.role === 'representative' && payload?.customerId) {
      const cust = await getCustomerById(payload.customerId);
      if (cust) {
        const rep = authContext.representativeProfile || (await getRepresentativeByUserId(user.id));
        await assertRepCanAccessCustomer(cust, user, rep);
      }
    }
    return createSalesQuote(
      { ...payload, originDeviceId: op.deviceId || authContext.deviceId },
      user,
      opId
    );
  }

  if (opType === 'create_purchase_return') {
    if (user.role === 'representative') {
      throw new AppError(
        403,
        'لا يمكن للمندوب تنفيذ مرتجع مشتريات مباشر؛ يرجى رفع طلب مرتجع مشتريات لاعتماد الإدارة',
        'FORBIDDEN_REP_DIRECT_PURCHASE_RETURN'
      );
    }
    assertStaffPermission(user, 'canManagePurchases');
    return createInvoiceReturn({ ...payload, type: 'purchase_return' }, user, opId);
  }

  if (opType === 'create_rep_transfer') {
    if (user.role !== 'representative' && user.role !== 'admin' && !user.permissions?.canManageTransfers && !user.permissions?.canManageReps) {
      throw new AppError(403, 'ليس لديك صلاحية إنشاء تحويل مندوب', 'FORBIDDEN_PERMISSION');
    }
    return createRepTransfer(payload, user, opId);
  }

  if (opType === 'confirm_rep_transfer') {
    if (user.role !== 'representative' && user.role !== 'admin' && !user.permissions?.canManageTransfers && !user.permissions?.canManageCashboxes && !user.permissions?.canManageAccounts) {
      throw new AppError(403, 'ليس لديك صلاحية اعتماد التحويل', 'FORBIDDEN_PERMISSION');
    }
    return confirmRepTransfer(payload.transferId || op.entityId, payload, user, opId);
  }

  if (opType === 'reject_rep_transfer') {
    if (user.role !== 'representative' && user.role !== 'admin' && !user.permissions?.canManageTransfers) {
      throw new AppError(403, 'ليس لديك صلاحية رفض التحويل', 'FORBIDDEN_PERMISSION');
    }
    return rejectRepTransfer(payload.transferId || op.entityId, payload, user, opId);
  }

  if (opType === 'create_rep_item_transfer') {
    if (user.role !== 'representative' && user.role !== 'admin' && !user.permissions?.canManageTransfers && !user.permissions?.canManageReps) {
      throw new AppError(403, 'غير مصرح بإنشاء طلب تحويل أصناف', 'FORBIDDEN_PERMISSION');
    }
    return createRepItemTransfer(payload, user, opId);
  }

  if (opType === 'confirm_custody_receipt') {
    if (user.role !== 'representative' && user.role !== 'admin' && !user.permissions?.canManageTransfers) {
      throw new AppError(403, 'ليس لديك صلاحية تأكيد استلام العهدة', 'FORBIDDEN');
    }
    return updateRepItemTransferStatus(
      payload.requestId || op.entityId,
      { status: 'received', notes: payload.notes || '', receivedItems: Array.isArray(payload.receivedItems) ? payload.receivedItems : [] },
      user,
      opId
    );
  }

  if (opType === 'record_custody_delivery') {
    if (user.role !== 'representative' && user.role !== 'admin' && !user.permissions?.canManageTransfers) {
      throw new AppError(403, 'ليس لديك صلاحية تسجيل التسليم من العهدة', 'FORBIDDEN');
    }
    return recordRepCustodyDelivery(payload, user, opId);
  }

  if (opType === 'record_custody_return') {
    if (
      user.role !== 'representative' &&
      user.role !== 'admin' &&
      !user.permissions?.canManageTransfers &&
      !user.permissions?.canManageReps &&
      !user.permissions?.canManageInventory
    ) {
      throw new AppError(403, 'ليس لديك صلاحية إرجاع عهدة المندوب للمخزن', 'FORBIDDEN');
    }
    return recordRepCustodyReturn(payload, user, opId);
  }

  if (opType === 'advance_order_stage') {
    if (
      user.role !== 'representative' &&
      user.role !== 'admin' &&
      !user.permissions?.canManageSales &&
      !user.permissions?.canManageAccounts &&
      !user.permissions?.canApprove
    ) {
      throw new AppError(403, 'ليس لديك صلاحية تحديث مرحلة الطلب', 'FORBIDDEN');
    }
    const targetOrderId = payload.orderId || op.entityId;
    if (!targetOrderId) throw new AppError(400, 'معرف الطلب مطلوب', 'INVALID_ORDER_ID');
    return advanceOrderStage(
      targetOrderId,
      {
        ...payload,
        idempotencyKey: payload.idempotencyKey || opId,
        originDeviceId: op.deviceId || authContext.deviceId,
      },
      authContext
    );
  }

  if (opType === 'stock_transfer_create') {
    assertStaffPermission(user, 'canCreateStockTransfer');
    const out = await createStockTransferRequest(payload, user, opId);
    if (payload.autoSubmit && out?.transfer?.id && out.transfer.status === 'draft') {
      return submitStockTransferRequest(out.transfer.id, user, `${opId}-sub`);
    }
    return out;
  }

  if (opType === 'stock_transfer_submit') {
    assertStaffPermission(user, 'canCreateStockTransfer');
    const targetTransferId = payload.transferId || payload.id || op.entityId;
    if (!targetTransferId) throw new AppError(400, 'معرف طلب التحويل مطلوب', 'NOT_FOUND');
    return submitStockTransferRequest(targetTransferId, user, opId);
  }

  if (opType === 'stock_transfer_approve') {
    assertStaffPermission(user, 'canApproveStockTransfer');
    const targetTransferId = payload.transferId || payload.id || op.entityId;
    if (!targetTransferId) throw new AppError(400, 'معرف طلب التحويل مطلوب', 'NOT_FOUND');
    return approveStockTransferRequest(targetTransferId, { notes: payload.notes || '' }, user, opId);
  }

  if (opType === 'stock_transfer_execute') {
    assertStaffPermission(user, 'canExecuteStockTransfer');
    const targetTransferId = payload.transferId || payload.id || op.entityId;
    if (!targetTransferId) throw new AppError(400, 'معرف طلب التحويل مطلوب', 'NOT_FOUND');
    return executeStockTransferRequest(targetTransferId, user, opId);
  }

  if (opType === 'update_customer') {
    assertStaffPermission(user, 'canEdit');
    const customerId = payload.customerId || op.entityId;
    const serverCust = await getCustomerById(customerId);
    if (!serverCust) {
      throw new AppError(404, 'العميل غير موجود على السيرفر', 'CUSTOMER_NOT_FOUND');
    }
    if (user.role === 'representative') {
      const rep = authContext.representativeProfile || (await getRepresentativeByUserId(user.id));
      if (!rep) {
        throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
      }
      await assertRepCanAccessCustomer(serverCust, user, rep);
    }
    if (
      !ignoreVersionCheck &&
      payload.baseVersion !== undefined &&
      Number(serverCust.version || 1) > Number(payload.baseVersion)
    ) {
      throw new AppError(
        409,
        `تم تعديل بيانات العميل (${serverCust.name}) على السيرفر (إصدار ${serverCust.version}) قبل مزامنة هذا التعديل.`,
        'VERSION_CONFLICT',
        { serverSnapshot: serverCust }
      );
    }
    return updateCustomer(customerId, payload, user);
  }

  if (opType === 'update_own_profile') {
    if (user.role !== 'customer') {
      throw new AppError(403, 'تعديل الملف الشخصي عبر هذه العملية متاح للعملاء فقط', 'CUSTOMER_ONLY');
    }
    const cust = authContext.customerProfile;
    if (!cust) {
      throw new AppError(404, authContext.linkWarning || 'حسابك غير مربوط بملف عميل', 'CUSTOMER_PROFILE_REQUIRED');
    }
    return updateOwnCustomerProfile(user.id, cust.id, payload, user);
  }

  if (opType === 'update_customer_favorites') {
    if (user.role !== 'customer') {
      throw new AppError(403, 'تحديث المفضلة متاح للعملاء فقط', 'CUSTOMER_ONLY');
    }
    const cust = authContext.customerProfile;
    if (!cust) {
      throw new AppError(404, authContext.linkWarning || 'حسابك غير مربوط بملف عميل', 'CUSTOMER_PROFILE_REQUIRED');
    }
    if (payload.productId && payload.action === 'toggle') {
      return toggleCustomerFavorite(cust.id, payload.productId);
    }
    const favoriteProductIds = await setCustomerFavorites(
      cust.id,
      payload.favoriteProductIds || payload.productIds || []
    );
    return { favoriteProductIds };
  }

  if (opType === 'bulk_excel_import') {
    const entityType = String(payload.entityType || '').trim();
    const duplicateMode = String(payload.duplicateMode || 'skip').trim();
    const rows = Array.isArray(payload.rows) ? payload.rows : [];
    const needsUpdate = duplicateMode === 'update' || rows.some((r) => r?._action === 'update');
    assertEntityImportPermission(user, entityType, needsUpdate);
    return executeBulkExcelImport(payload, user, opId);
  }

  if (opType === 'rep_custody_expense' || opType === 'custody_expense') {
    const idem = payload.idempotencyKey || payload.clientUuid || opId;
    return createCustodyExpense(
      { ...payload, clientUuid: payload.clientUuid || opId },
      user,
      { idempotencyKey: idem }
    );
  }

  if (opType === 'rep_custody_settlement' || opType === 'custody_settlement') {
    const idem = payload.idempotencyKey || payload.clientUuid || opId;
    return createCustodySettlement(
      { ...payload, clientUuid: payload.clientUuid || opId },
      user,
      { idempotencyKey: idem }
    );
  }

  if (opType === 'treasury_transfer' || opType === 'create_treasury_transfer') {
    const idem = payload.idempotencyKey || payload.clientUuid || opId;
    return createTreasuryTransfer(
      { ...payload, clientUuid: payload.clientUuid || opId },
      user,
      { idempotencyKey: idem }
    );
  }

  throw new AppError(400, `نوع عملية المزامنة غير مدعوم (${opType})`, 'UNSUPPORTED_SYNC_OPERATION');
}

function isConflictError(err) {
  const code = String(err?.code || '');
  return (
    err?.status === 409 ||
    code === 'VERSION_CONFLICT' ||
    code === 'INSUFFICIENT_STOCK' ||
    code === 'INVOICE_CANCELLED' ||
    code === 'ORDER_ALREADY_INVOICED'
  );
}

function parseDeltaSinceParam(rawSince) {
  const s = String(rawSince || '').trim();
  if (!s) return null;
  const ms = Date.parse(s);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return { ms, iso: new Date(ms).toISOString() };
}

function filterCollectionSince(records, sinceMs) {
  if (!Array.isArray(records) || !sinceMs) return Array.isArray(records) ? records : [];
  return records.filter((rec) => {
    if (!rec || typeof rec !== 'object') return false;
    const candidates = [
      rec.updatedAt,
      rec.reviewedAt,
      rec.confirmedAt,
      rec.receivedAt,
      rec.sentAt,
      rec.resolvedAt,
      rec.createdAt,
      rec.timestamp,
      rec.date,
    ];
    let latestMs = 0;
    for (const c of candidates) {
      if (!c) continue;
      const ms = Date.parse(String(c));
      if (Number.isFinite(ms) && ms > latestMs) latestMs = ms;
    }
    return latestMs >= sinceMs;
  });
}

router.get(
  '/pull',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    const settings = await getSystemSettingsSafe();
    const serverTime = nowIso();
    const deltaSince = parseDeltaSinceParam(req.query?.since);

    if (user.role === 'customer') {
      if (settings.mobileConfig?.enableCustomerApp === false) {
        throw new AppError(403, 'تطبيق العملاء متوقف حاليًا من إعدادات الإدارة', 'CUSTOMER_APP_DISABLED');
      }
      const allowPriceView = settings.mobileConfig?.allowCustomerPriceView !== false;
      const cust = req.auth.customerProfile || null;
      const sanitizedCustomer = cust
        ? {
            ...cust,
            priceHistory: allowPriceView ? cust.priceHistory : {},
          }
        : null;

      const rawMarketingVer = req.query?.marketingVersion;
      const sinceMarketingVersion =
        rawMarketingVer !== undefined && rawMarketingVer !== '' && Number.isFinite(Number(rawMarketingVer))
          ? Number(rawMarketingVer)
          : null;

      const [products, productGroups, categories, productUnits, customerItemOrders, availabilityData, statement, syncConflicts, publishedStorefront, customerFavorites] = await Promise.all([
        listProducts({ forCustomer: true, allowCustomerPriceView: allowPriceView }),
        listProductGroups(),
        listCategories(),
        listProductUnits(),
        listOrders(req.auth),
        cust ? listAvailabilityRequests(req.auth) : Promise.resolve({ requests: [] }),
        cust ? getCustomerStatementData(cust.id, { allowPriceView }) : Promise.resolve(null),
        listUserScopedConflicts(user),
        getPublishedStorefront(),
        cust ? getCustomerFavorites(cust.id) : Promise.resolve([]),
      ]);
      const [publishedMarketing, minOrderPolicy] = await Promise.all([
        getPublishedMarketingCatalogForActor(req.auth, {
          publishedStorefront,
          sinceVersion: sinceMarketingVersion,
        }),
        getEffectiveMinOrderForCustomer(cust?.id || null).catch(() => null),
      ]);

      const outProducts = deltaSince ? filterCollectionSince(products, deltaSince.ms) : products;
      const outOrders = deltaSince ? filterCollectionSince(customerItemOrders, deltaSince.ms) : customerItemOrders;
      const outAvailability = deltaSince
        ? filterCollectionSince(availabilityData?.requests || [], deltaSince.ms)
        : (availabilityData?.requests || []);
      const outAdvances = deltaSince
        ? filterCollectionSince(statement?.advancePayments || [], deltaSince.ms)
        : (statement?.advancePayments || []);
      const outInvoices = deltaSince
        ? filterCollectionSince(statement?.invoices || [], deltaSince.ms)
        : (statement?.invoices || []);
      const outReturns = deltaSince
        ? filterCollectionSince(statement?.returns || [], deltaSince.ms)
        : (statement?.returns || []);
      const outConflicts = deltaSince ? filterCollectionSince(syncConflicts, deltaSince.ms) : syncConflicts;

      return res.json({
        ok: true,
        scope: 'customer',
        delta: Boolean(deltaSince),
        since: deltaSince ? deltaSince.iso : null,
        serverTime,
        user: sanitizeUser(user),
        customerProfile: sanitizedCustomer,
        mobileConfig: settings.mobileConfig,
        publishedStorefront,
        publishedMarketing,
        minOrderPolicy,
        customerFavorites,
        products: outProducts,
        productGroups,
        categories,
        productUnits,
        customerItemOrders: outOrders,
        stockAvailabilityRequests: outAvailability,
        orderAdvancePayments: outAdvances,
        invoices: outInvoices,
        invoiceReturns: outReturns,
        statement,
        syncConflicts: outConflicts,
        settings: {
          companyName: settings.companyName,
          companySubtitle: settings.companySubtitle,
          phone1: settings.phone1,
          phone2: settings.phone2,
          address: settings.address,
          currency: settings.currency,
          defaultPrintMode: settings.defaultPrintMode,
          invoiceNotes: settings.invoiceNotes,
        },
      });
    }

    const [staffData, rawRepProfile, syncState] = await Promise.all([
      getStaffBootstrapData(user),
      user.role === 'representative'
        ? Promise.resolve(req.auth.representativeProfile || getRepresentativeByUserId(user.id))
        : Promise.resolve(null),
      getUserSyncState(user.id),
    ]);
    const safeRepProfile = rawRepProfile
      ? {
          id: rawRepProfile.id,
          userId: rawRepProfile.userId || undefined,
          name: rawRepProfile.name,
          phone: rawRepProfile.phone || '',
          vehicleNumber: rawRepProfile.vehicleNumber || '',
          warehouseId: rawRepProfile.warehouseId || undefined,
          currentBalance: Number(rawRepProfile.currentBalance || 0),
          status: rawRepProfile.status || 'active',
        }
      : null;

    const outStaffData = deltaSince
      ? {
          ...staffData,
          products: filterCollectionSince(staffData.products, deltaSince.ms),
          customers: filterCollectionSince(staffData.customers, deltaSince.ms),
          suppliers: filterCollectionSince(staffData.suppliers, deltaSince.ms),
          invoices: filterCollectionSince(staffData.invoices, deltaSince.ms),
          invoiceReturns: filterCollectionSince(staffData.invoiceReturns, deltaSince.ms),
          customerItemOrders: filterCollectionSince(staffData.customerItemOrders, deltaSince.ms),
          orderAdvancePayments: filterCollectionSince(staffData.orderAdvancePayments, deltaSince.ms),
          financialTransactions: filterCollectionSince(staffData.financialTransactions, deltaSince.ms),
          expenseIncomes: filterCollectionSince(staffData.expenseIncomes, deltaSince.ms),
          stockMovements: filterCollectionSince(staffData.stockMovements, deltaSince.ms),
          stockTransferRequests: filterCollectionSince(staffData.stockTransferRequests, deltaSince.ms),
          repTransfers: filterCollectionSince(staffData.repTransfers, deltaSince.ms),
          repItemTransfers: filterCollectionSince(staffData.repItemTransfers, deltaSince.ms),
          repCustodyOperations: filterCollectionSince(staffData.repCustodyOperations, deltaSince.ms),
          repCustodyReturnRequests: filterCollectionSince(staffData.repCustodyReturnRequests, deltaSince.ms),
          purchaseReturnRequests: filterCollectionSince(staffData.purchaseReturnRequests, deltaSince.ms),
          salesReturnRequests: filterCollectionSince(staffData.salesReturnRequests, deltaSince.ms),
          syncConflicts: filterCollectionSince(staffData.syncConflicts, deltaSince.ms),
          stockAvailabilityRequests: filterCollectionSince(staffData.stockAvailabilityRequests, deltaSince.ms),
        }
      : staffData;

    res.json({
      ok: true,
      scope: user.role === 'representative' ? 'representative' : 'staff',
      delta: Boolean(deltaSince),
      since: deltaSince ? deltaSince.iso : null,
      serverTime,
      user: sanitizeUser(user),
      representativeProfile: safeRepProfile,
      mobileConfig: settings.mobileConfig,
      syncState,
      ...outStaffData,
    });
  })
);

// Operations belonging exclusively to the manual Branch <-> Representative transfer/custody cycle.
// Blocked on automatic POST /api/sync/push regardless of client-supplied holdForDispatchBatch flags.
const MANUAL_DISPATCH_HANDOFF_OPS = new Set([
  'create_rep_transfer',
  'confirm_rep_transfer',
  'reject_rep_transfer',
  'create_rep_item_transfer',
  'confirm_custody_receipt',
  'record_custody_delivery',
  'record_custody_return',
]);

// Financial, invoice, collection, treasury, custody, and stock-mutation operations.
// Server-side authoritative block list for POST /api/sync/push (Technical Delta Sync & Retry Technical Sync).
// Client booleans, headers, or spoofed mode/syncChannel values can NEVER bypass this list.
const AUTO_DELTA_BLOCKED_FINANCIAL_AND_STOCK_OPS = new Set([
  // Invoices & returns
  'create_sales_invoice',
  'create_purchase_invoice',
  'send_purchase_invoice',
  'edit_sales_invoice',
  'edit_purchase_invoice',
  'delete_purchase_draft',
  'create_invoice_return',
  'create_purchase_return',
  'create_purchase_return_request',
  'create_sales_return_request',
  'convert_quote_to_invoice',
  'confirm_draft_invoice',
  'cancel_invoice',
  'create_sales_quote',
  // Collections & payments
  'add_invoice_payment',
  'record_customer_payment',
  'record_order_advance',
  'record_supplier_payment',
  'settle_supplier_advance',
  // Treasury & cashboxes
  'execute_cash_operation',
  'create_cashbox',
  'update_cashbox',
  'treasury_transfer',
  'create_treasury_transfer',
  // Custody & settlements
  'rep_custody_expense',
  'custody_expense',
  'rep_custody_settlement',
  'custody_settlement',
  'custody_damaged',
  'custody_shortage',
  'custody_adjustment',
  // Stock mutations & approvals
  'adjust_stock',
  'record_damaged_stock',
  'transfer_stock',
  'stock_transfer_create',
  'stock_transfer_submit',
  'stock_transfer_approve',
  'stock_transfer_execute',
  // Bulk imports
  'bulk_excel_import',
]);

function resolveTechnicalSyncChannel(req) {
  // POST /api/sync/push is strictly limited to technical channels regardless of client claims.
  // Any client claim like mode:'manual', isManual:true, bypassGuard:true, or syncChannel:'manual_send' is ignored.
  const raw = String(req?.body?.syncChannel || '').trim();
  return raw === 'retry_technical' ? 'retry_technical' : 'technical_delta';
}

function assertNotTechnicalChannelClaim(req, routeLabel) {
  const rawChannel = String(req?.body?.syncChannel || '').trim();
  if (rawChannel === 'technical_delta' || rawChannel === 'retry_technical') {
    throw new AppError(
      403,
      `لا يجوز تمرير مسار مزامنة تقني (${rawChannel}) إلى نقطة النهاية اليدوية (${routeLabel})`,
      'CHANNEL_MISMATCH'
    );
  }
}

async function loadBoundDispatchOperationIds() {
  const bound = new Set();
  try {
    if (await isPgMode()) {
      const pool = getPool();
      // Read every server-bound operation ID. A row limit can leave older manual batches
      // outside the guard and allow their operations to be replayed through technical sync.
      const res = await pool.query(
        'SELECT operation_ids FROM sync_dispatch_batches WHERE operation_ids IS NOT NULL'
      );
      for (const row of res.rows || []) {
        if (!Array.isArray(row.operation_ids)) {
          throw new Error('Invalid dispatch operation_ids data');
        }
        for (const id of row.operation_ids) {
          if (id) bound.add(String(id));
        }
      }
    } else {
      const db = readJsonDatabase();
      for (const batch of db.syncDispatchBatches || []) {
        if (!Array.isArray(batch?.operationIds)) {
          throw new Error('Invalid dispatch operationIds data');
        }
        for (const id of batch.operationIds) {
          if (id) bound.add(String(id));
        }
      }
    }
  } catch {
    // Never fail open: without the authoritative batch index, technical sync must stop.
    throw new AppError(
      503,
      'تعذر التحقق من دفعات الإرسال اليدوي؛ تم إيقاف المزامنة التقنية لحماية المعاملات.',
      'SYNC_DISPATCH_GUARD_UNAVAILABLE'
    );
  }
  return bound;
}

function checkAutoPushGuard(op, authContext, boundBatchOpIds) {
  const user = authContext?.user;
  const opType = String(op?.operationType || '');
  const opId = String(op?.operationId || '');
  const payload = op?.payload && typeof op.payload === 'object' ? op.payload : {};

  // 1. Explicit local hold / dispatch batch metadata
  if (
    op?.holdForDispatchBatch === true ||
    Boolean(op?.dispatchBatchId) ||
    Boolean(payload.dispatchBatchId) ||
    Boolean(payload.clientBatchUuid) ||
    op?.dispatchStage === 'محفوظة محليًا' ||
    op?.dispatchStage === 'جاهزة للإرسال'
  ) {
    return {
      code: 'MANUAL_DISPATCH_REQUIRED',
      message: 'هذه العملية محجوزة لدورة الإرسال والاستلام اليدوية ولا يجوز إرسالها تلقائياً',
    };
  }

  // 2. Server-side dispatch batch binding (cannot be bypassed by spoofing holdForDispatchBatch: false)
  if (opId && boundBatchOpIds && boundBatchOpIds.has(opId)) {
    return {
      code: 'MANUAL_DISPATCH_BATCH_BOUND',
      message: 'هذه العملية مرتبطة بدفعة إرسال يدوية على الخادم ولا يجوز إرسالها عبر المزامنة التلقائية',
    };
  }

  // 3. Role + operation + context check (cannot be bypassed by client flag tampering)
  if (MANUAL_DISPATCH_HANDOFF_OPS.has(opType)) {
    return {
      code: 'MANUAL_DISPATCH_REQUIRED',
      message: 'عمليات التحويل والعُهد بين الفرع والمندوب يدوية حصرياً ويجب إرسالها من شاشة الإرسال والاستلام',
    };
  }

  if (
    (opType === 'stock_transfer_create' ||
      opType === 'stock_transfer_submit' ||
      opType === 'stock_transfer_approve' ||
      opType === 'stock_transfer_execute') &&
    (Boolean(payload.sourceRepId) || Boolean(payload.targetRepId))
  ) {
    return {
      code: 'MANUAL_DISPATCH_REQUIRED',
      message: 'تحويلات المخزون المرتبطة بالمندوبين تُنفّذ يدوياً فقط من شاشة الإرسال والاستلام',
    };
  }

  if (
    opType === 'send_purchase_invoice' &&
    (user?.role === 'representative' || payload.dispatchStatus === 'sent')
  ) {
    return {
      code: 'MANUAL_DISPATCH_REQUIRED',
      message: 'إرسال فواتير المشتريات إلى الفرع يتم يدوياً فقط من شاشة الإرسال والاستلام',
    };
  }

  // 4. Authoritative server-side block for financial, invoice, collection, treasury, custody,
  //    and stock-mutation operations on POST /api/sync/push (Technical Delta Sync & Retry Technical Sync).
  //    Cannot be bypassed by client booleans (isManual/manual/allowFinancial/bypassGuard), mode, or headers.
  if (AUTO_DELTA_BLOCKED_FINANCIAL_AND_STOCK_OPS.has(opType)) {
    return {
      code: 'AUTO_TECHNICAL_SYNC_BLOCKED',
      message: 'العمليات المالية والمخزنية والاعتمادات محظورة عبر المزامنة التقنية وإعادة المحاولة — يجب إرسالها يدوياً من شاشة الإرسال والاستلام',
    };
  }

  return null;
}

function checkSyncPushRbacPrecheck(op, authContext) {
  const user = authContext?.user;
  if (!user) {
    return { code: 'UNAUTHORIZED', message: 'المصادقة مطلوبة' };
  }
  const opType = String(op?.operationType || '');
  const payload = op?.payload && typeof op.payload === 'object' ? op.payload : {};

  // Admin-only cashbox, treasury, expense, and supplier-payment operations:
  // representatives and customers must ALWAYS receive FORBIDDEN_REP_CASHBOX_OP
  // regardless of sync channel policy.
  if (
    opType === 'execute_cash_operation' ||
    opType === 'record_supplier_payment' ||
    opType === 'settle_supplier_advance' ||
    opType === 'create_cashbox' ||
    opType === 'update_cashbox' ||
    opType === 'treasury_transfer' ||
    opType === 'create_treasury_transfer'
  ) {
    if (user.role === 'representative' || user.role === 'customer') {
      return {
        code: 'FORBIDDEN_REP_CASHBOX_OP',
        message: 'العمليات الإدارية للخزائن والمصروفات والموردين غير متاحة للمندوبين',
      };
    }
    if (user.role !== 'admin') {
      if (opType === 'execute_cash_operation') {
        if (payload?.type === 'cashbox_transfer') {
          if (!user.permissions?.canManageCashboxes) {
            return {
              code: 'FORBIDDEN_PERMISSION',
              message: 'ليس لديك الصلاحية المطلوبة (canManageCashboxes)',
            };
          }
        } else if (!hasGranularPerm(user, 'canAddCashOperation')) {
          return {
            code: 'FORBIDDEN',
            message: 'ليس لديك صلاحية تنفيذ العمليات النقدية',
          };
        }
      } else if (
        opType === 'create_cashbox' ||
        opType === 'update_cashbox' ||
        opType === 'treasury_transfer' ||
        opType === 'create_treasury_transfer'
      ) {
        if (!user.permissions?.canManageCashboxes) {
          return {
            code: 'FORBIDDEN_PERMISSION',
            message: 'ليس لديك الصلاحية المطلوبة (canManageCashboxes)',
          };
        }
      } else if (
        !user.permissions?.canManagePurchases &&
        !user.permissions?.canManageAccounts &&
        !user.permissions?.canManageCashboxes
      ) {
        return {
          code: 'FORBIDDEN_PERMISSION',
          message: 'ليس لديك صلاحية تسجيل سداد للموردين',
        };
      }
    }
  }

  // Representative return restrictions
  if (opType === 'create_invoice_return' && user.role === 'representative') {
    if (String(payload?.cashboxId || '').trim()) {
      return {
        code: 'FORBIDDEN_REP_CASHBOX_SELECTION',
        message: 'لا يمكن للمندوب تحديد خزينة إدارية في المرتجعات',
      };
    }
    if (payload?.type === 'purchase_return') {
      return {
        code: 'FORBIDDEN_REP_DIRECT_PURCHASE_RETURN',
        message: 'لا يمكن للمندوب تنفيذ مرتجع مشتريات مباشرة',
      };
    }
    const isCashRefund =
      String(payload?.refundType || '').toLowerCase() === 'cash' ||
      Number(payload?.cashRefundAmount || 0) > 0;
    if (isCashRefund) {
      return {
        code: 'FORBIDDEN_REP_CASH_RETURN',
        message: 'لا يمكن للمندوب تنفيذ مرتجع نقدي مباشرة',
      };
    }
  }
  if (opType === 'create_purchase_return' && user.role === 'representative') {
    return {
      code: 'FORBIDDEN_REP_DIRECT_PURCHASE_RETURN',
      message: 'لا يمكن للمندوب تنفيذ مرتجع مشتريات مباشرة',
    };
  }

  // Customers cannot invoke any financial, treasury, custody, or stock-mutation sync ops
  if (user.role === 'customer' && AUTO_DELTA_BLOCKED_FINANCIAL_AND_STOCK_OPS.has(opType)) {
    return {
      code: 'FORBIDDEN_STAFF_ONLY',
      message: 'هذه العملية مخصصة لموظفي وإدارة الشركة فقط',
    };
  }

  return null;
}

router.post(
  '/push',
  asyncHandler(async (req, res) => {
    if (req.body?.operations !== undefined && !Array.isArray(req.body.operations)) {
      throw new AppError(400, 'تنسيق عمليات المزامنة غير صالح', 'INVALID_SYNC_OPERATIONS');
    }
    const serverChannel = resolveTechnicalSyncChannel(req);
    const operations = Array.isArray(req.body?.operations) ? req.body.operations : [];
    if (operations.length > 200) {
      throw new AppError(400, 'طلب المزامنة يتجاوز الحد الأقصى البالغ 200 عملية؛ لم يتم تنفيذ أي عملية. قسّم الطلب إلى دفعات كاملة منفصلة', 'SYNC_BATCH_TOO_LARGE');
    }
    const user = req.auth.user;
    const results = [];
    const localIdMap = new Map();
    const boundBatchOpIds = operations.length > 0 ? await loadBoundDispatchOperationIds() : new Set();

    for (const rawOp of operations) {
      if (!rawOp || typeof rawOp !== 'object' || Array.isArray(rawOp) || !rawOp.operationId || !rawOp.operationType) {
        results.push({
          operationId: rawOp?.operationId || 'unknown',
          status: 'failed',
          error: 'بيانات عملية المزامنة غير مكتملة',
        });
        continue;
      }
      if (rawOp.payload !== undefined && (rawOp.payload === null || typeof rawOp.payload !== 'object' || Array.isArray(rawOp.payload))) {
        results.push({
          operationId: String(rawOp.operationId),
          status: 'failed',
          code: 'INVALID_SYNC_PAYLOAD',
          error: 'بيانات العملية (payload) غير صالحة',
        });
        continue;
      }

      const op = resolveChainedLocalIdsInOp(rawOp, localIdMap);

      // Always verify role/permission boundaries BEFORE sync-channel classification
      // so unauthorized callers receive their true RBAC error code rather than AUTO_TECHNICAL_SYNC_BLOCKED.
      const rbacFailure = checkSyncPushRbacPrecheck(op, req.auth);
      if (rbacFailure) {
        results.push({
          operationId: String(op.operationId),
          status: 'failed',
          code: rbacFailure.code,
          error: rbacFailure.message,
          blockedByRbac: true,
          syncChannel: serverChannel,
        });
        continue;
      }

      const guardFailure = checkAutoPushGuard(op, req.auth, boundBatchOpIds);
      if (guardFailure) {
        results.push({
          operationId: String(op.operationId),
          status: 'failed',
          code: guardFailure.code,
          error: guardFailure.message,
          blockedByServerPolicy: true,
          syncChannel: serverChannel,
        });
        continue;
      }

      let businessEffectApplied = false;
      try {
        const outcome = await executeClaimedSyncOperation({
          op, user, authContext: req.auth, deviceId: op.deviceId || req.auth.deviceId,
          responseJson: (result) => result || {},
          onEffectApplied: () => { businessEffectApplied = true; },
        });
        const { claim, result } = outcome;
        if (claim.state === 'deduplicated') {
          const existingResult = claim.record?.response_json || claim.record?.responseJson || {};
          registerCreatedLocalIdMapping(op, existingResult, localIdMap);
          results.push({ operationId: op.operationId, status: 'synced', deduplicated: true, result: existingResult });
          continue;
        }
        if (claim.state !== 'claimed') {
          results.push({ operationId: op.operationId, status: 'failed', code: 'SYNC_OPERATION_IN_PROGRESS', error: 'العملية قيد المعالجة أو تحتاج مراجعة إدارية قبل إعادة المحاولة لمنع تكرار أثرها' });
          continue;
        }
        businessEffectApplied = true;
        registerCreatedLocalIdMapping(op, result, localIdMap);
        results.push({ operationId: op.operationId, status: 'synced', ...(result?.deduplicated ? { deduplicated: true } : {}), result });
      } catch (err) {
        if (err?.pgTransactionRolledBack) businessEffectApplied = false;
        if (err?.pgTransactionOutcomeUnknown) { try { await markSyncOperationFailed(user.id, op.operationId, err?.message); } catch { /* retry remains idempotent if the database is unavailable */ } }
        if (isStrictPostgresMode() && (isPgConnectionError(err) || err?.code === 'DATABASE_UNAVAILABLE')) {
          markPgUnavailable('sync_push_connection_error');
          throw createDatabaseUnavailableError('sync_push_connection_error');
        }
        if (!err?.pgTransactionRolledBack && !businessEffectApplied && !isPgConnectionError(err) && err?.code !== 'DATABASE_UNAVAILABLE' && !isConflictError(err)) {
          await markSyncOperationFailed(user.id, op.operationId, err?.message);
        }
        if (isConflictError(err)) {
          const conflict = await persistSyncConflict({
            op, user, conflictReason: err.message,
            serverSnapshot: err.details?.serverSnapshot || {},
            deviceId: op.deviceId || req.auth.deviceId,
          });
          results.push({
            operationId: op.operationId,
            status: 'needs_review',
            conflictId: conflict.id,
            conflict,
            error: err.message,
          });
        } else {
          if (businessEffectApplied) {
            results.push({
              operationId: op.operationId,
              status: 'needs_review',
              code: 'SYNC_RESULT_UNCONFIRMED',
              error: 'تم تنفيذ أثر العملية، لكن تعذر تأكيد سجل المزامنة؛ لا تعاود إرسالها قبل مراجعة حالة العملية على السيرفر',
            });
            continue;
          }
          const classified = classifyAndLogSyncError({
            err,
            route: 'POST /api/sync/push',
            stage: 'apply_sync_operation',
            user,
            recordId: op.entityId || op.localId || null,
            operationId: op.operationId || null,
            operationType: op.operationType || null,
            fallbackMessage: 'تعذر تنفيذ العملية على السيرفر',
            fallbackCode: 'SYNC_OP_FAILED',
          });
          results.push({
            operationId: op.operationId,
            status: 'failed',
            code: classified.code,
            error: classified.error,
            ...(classified.errorRef ? { errorRef: classified.errorRef } : {}),
          });
        }
      }
    }

    res.json({ ok: true, syncChannel: serverChannel, results });
  })
);

router.get(
  '/dispatches/recipients',
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'customer') {
      throw new AppError(403, 'غير مصرح للعملاء بالوصول لقائمة مستلمي المزامنة', 'FORBIDDEN_STAFF_ONLY');
    }
    const recipients = await listDispatchRecipients(req.auth.user);
    res.json({ ok: true, recipients });
  })
);

router.get(
  '/dispatches',
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'customer') {
      throw new AppError(403, 'غير مصرح للعملاء بالوصول لدفعات الإرسال والاستلام', 'FORBIDDEN_STAFF_ONLY');
    }
    const batches = await listDispatchBatches(req.auth.user, {
      receiptStatus: req.query?.receiptStatus ? String(req.query.receiptStatus) : undefined,
      sendStatus: req.query?.sendStatus ? String(req.query.sendStatus) : undefined,
      senderUserId: req.query?.senderUserId ? String(req.query.senderUserId) : undefined,
      recipientUserId: req.query?.recipientUserId ? String(req.query.recipientUserId) : undefined,
      search: req.query?.search ? String(req.query.search) : undefined,
    });
    res.json({ ok: true, batches });
  })
);

router.get(
  '/dispatches/:batchId',
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'customer') {
      throw new AppError(403, 'غير مصرح للعملاء بالوصول لتفاصيل دفعات الإرسال والاستلام', 'FORBIDDEN_STAFF_ONLY');
    }
    const data = await getDispatchBatchDetails(req.params.batchId, req.auth.user);
    res.json({ ok: true, ...data });
  })
);

router.post(
  '/dispatches',
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'customer') {
      throw new AppError(403, 'غير مصرح للعملاء بإنشاء أو إرسال دفعات المزامنة', 'FORBIDDEN_STAFF_ONLY');
    }
    const result = await createAndSendDispatchBatch(req.body || {}, req.auth, {
      applySingleOperation,
      findSyncOpDeduplication,
      claimSyncOperation,
      markSyncOperationFailed,
      recordSyncOpLog,
      createConflictRecord,
      isConflictError,
    });
    res.status(result.deduplicated ? 200 : 201).json({ ok: true, ...result });
  })
);

router.post(
  '/dispatches/:batchId/mark-receiving',
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'customer') {
      throw new AppError(403, 'غير مصرح للعملاء بالوصول لدفعات الاستلام', 'FORBIDDEN_STAFF_ONLY');
    }
    const result = await markDispatchBatchReceiving(req.params.batchId, req.auth.user);
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/dispatches/:batchId/confirm-receipt',
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'customer') {
      throw new AppError(403, 'غير مصرح للعملاء بتأكيد استلام دفعات المزامنة', 'FORBIDDEN_STAFF_ONLY');
    }
    const result = await confirmDispatchBatchReceipt(req.params.batchId, req.body || {}, req.auth);
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/dispatches/:batchId/fail-receipt',
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'customer') {
      throw new AppError(403, 'غير مصرح للعملاء بتعديل حالة استلام دفعات المزامنة', 'FORBIDDEN_STAFF_ONLY');
    }
    const result = await failDispatchBatchReceipt(req.params.batchId, req.body || {}, req.auth);
    res.json({ ok: true, ...result });
  })
);

router.get(
  '/conflicts',
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'customer') {
      throw new AppError(403, 'غير مصرح للعملاء بالوصول لتعارضات المزامنة', 'FORBIDDEN_STAFF_ONLY');
    }
    const conflicts = await listUserScopedConflicts(req.auth.user);
    res.json({ ok: true, conflicts });
  })
);

router.post(
  '/conflicts/:conflictId/resolve',
  asyncHandler(async (req, res) => {
    const { conflictId } = req.params;
    const action = String(req.body?.action || '').trim();
    const resolutionNotes = String(req.body?.resolutionNotes || '').trim();
    const user = req.auth.user;
    if (user?.role === 'customer') {
      throw new AppError(403, 'غير مصرح للعملاء بمعالجة تعارضات المزامنة', 'FORBIDDEN_STAFF_ONLY');
    }

    if (!['keep_server', 'apply_local', 'dismiss'].includes(action)) {
      throw new AppError(400, 'إجراء معالجة التعارض غير صالح', 'INVALID_CONFLICT_ACTION');
    }

    let conflict = null;
    if (await isPgMode()) {
      const pool = getPool();
      const cRes = await pool.query(`SELECT * FROM sync_conflicts WHERE id = $1 LIMIT 1`, [conflictId]);
      if (cRes.rows[0]) conflict = mapPgConflictRow(cRes.rows[0], user);
    } else {
      const db = readJsonDatabase();
      const rawConf = (db.syncConflicts || []).find((c) => c.id === conflictId) || null;
      if (rawConf) {
        const redactCosts = user?.role === 'representative';
        conflict = {
          ...rawConf,
          localPayload: sanitizeSyncPayload(rawConf.localPayload || {}, { redactCosts }),
          serverSnapshot: sanitizeSyncPayload(rawConf.serverSnapshot || {}, { redactCosts }),
        };
      }
    }

    if (!conflict) {
      throw new AppError(404, 'سجل التعارض غير موجود', 'CONFLICT_NOT_FOUND');
    }

    if (!canManageSyncConflictsGlobally(user) && conflict.userId !== user.id) {
      throw new AppError(403, 'غير مصرح لك بمعالجة تعارض مستخدم آخر', 'FORBIDDEN_CONFLICT_ACCESS');
    }

    if (action === 'apply_local') {
      const safeLocalPayload = sanitizeSyncPayload(conflict.localPayload || {}, { redactCosts: false });
      await applySingleOperation(
        {
          operationId: conflict.operationId,
          operationType: conflict.operationType,
          entityType: conflict.entityType,
          entityId: conflict.entityId,
          deviceId: conflict.deviceId,
          payload: safeLocalPayload,
        },
        req.auth,
        { ignoreVersionCheck: true }
      );
    }

    const nextStatus =
      action === 'apply_local'
        ? 'resolved_apply_local'
        : action === 'keep_server'
        ? 'resolved_keep_server'
        : 'dismissed';
    const resolvedAt = nowIso();

    if (await isPgMode()) {
      const pool = getPool();
      await pool.query(
        `UPDATE sync_conflicts SET status = $1, resolution_notes = $2, resolved_by = $3, resolved_at = $4 WHERE id = $5`,
        [nextStatus, resolutionNotes, user.fullName || user.username, resolvedAt, conflictId]
      );
    } else {
      await withJsonTransaction((db) => {
        const idx = (db.syncConflicts || []).findIndex((c) => c.id === conflictId);
        if (idx >= 0) {
          db.syncConflicts[idx] = {
            ...db.syncConflicts[idx],
            status: nextStatus,
            resolutionNotes,
            resolvedBy: user.fullName || user.username,
            resolvedAt,
          };
        }
      });
    }

    await recordAuditLog({
      userId: user.id,
      userName: user.fullName,
      action: `معالجة تعارض مزامنة (${action}) للعملية ${conflict.operationId}`,
      module: 'المزامنة',
      recordId: conflictId,
      notes: resolutionNotes,
    });

    res.json({ ok: true, status: nextStatus });
  })
);

// ============================================================================
// UNIFIED SEND & RECEIVE SYSTEM (الإرسال والاستلام الموحد لكل مستخدم)
// ============================================================================

const DEFAULT_USER_SYNC_STATE = {
  lastSendAt: null,
  lastSendStatus: 'never',
  lastSendCount: 0,
  lastSendSummary: {},
  lastReceiveAt: null,
  lastReceiveStatus: 'never',
  lastReceiveCount: 0,
  lastReceiveSummary: {},
};

const ensuredUserSyncPools = new WeakSet();
async function ensurePgUserSyncTable(pool) {
  if (!pool || ensuredUserSyncPools.has(pool)) return;
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS user_sync_states (
        user_id VARCHAR(64) PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        last_send_at TIMESTAMPTZ,
        last_send_status VARCHAR(32) DEFAULT 'never',
        last_send_count INT NOT NULL DEFAULT 0,
        last_send_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
        last_receive_at TIMESTAMPTZ,
        last_receive_status VARCHAR(32) DEFAULT 'never',
        last_receive_count INT NOT NULL DEFAULT 0,
        last_receive_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    ensuredUserSyncPools.add(pool);
  } catch {
    // Table may already exist via schema.sql or user permissions
  }
}

export async function getUserSyncState(userId) {
  if (!userId) return { ...DEFAULT_USER_SYNC_STATE };
  if (await isPgMode()) {
    const pool = getPool();
    await ensurePgUserSyncTable(pool);
    const res = await pool.query('SELECT * FROM user_sync_states WHERE user_id = $1 LIMIT 1', [userId]);
    const row = res.rows[0];
    if (!row) return { ...DEFAULT_USER_SYNC_STATE };
    return {
      lastSendAt: row.last_send_at ? isoTimestamp(row.last_send_at) : null,
      lastSendStatus: row.last_send_status || 'never',
      lastSendCount: Number(row.last_send_count || 0),
      lastSendSummary: row.last_send_summary || {},
      lastReceiveAt: row.last_receive_at ? isoTimestamp(row.last_receive_at) : null,
      lastReceiveStatus: row.last_receive_status || 'never',
      lastReceiveCount: Number(row.last_receive_count || 0),
      lastReceiveSummary: row.last_receive_summary || {},
    };
  }
  const db = readJsonDatabase();
  const s = (db.userSyncStates || {})[userId];
  if (!s) return { ...DEFAULT_USER_SYNC_STATE };
  return { ...DEFAULT_USER_SYNC_STATE, ...s };
}

async function updateUserSyncState(userId, patch) {
  if (!userId) return { ...DEFAULT_USER_SYNC_STATE };
  const now = nowIso();
  if (await isPgMode()) {
    const pool = getPool();
    await ensurePgUserSyncTable(pool);
    return withTransaction(async (client) => {
      await client.query(
        `INSERT INTO user_sync_states (user_id, updated_at)
         VALUES ($1, $2)
         ON CONFLICT (user_id) DO NOTHING`,
        [userId, now]
      );
      const res = await client.query('SELECT * FROM user_sync_states WHERE user_id = $1 FOR UPDATE', [userId]);
      const row = res.rows[0] || {};
      const prev = {
        lastSendAt: row.last_send_at ? isoTimestamp(row.last_send_at) : null,
        lastSendStatus: row.last_send_status || 'never',
        lastSendCount: Number(row.last_send_count || 0),
        lastSendSummary: row.last_send_summary || {},
        lastReceiveAt: row.last_receive_at ? isoTimestamp(row.last_receive_at) : null,
        lastReceiveStatus: row.last_receive_status || 'never',
        lastReceiveCount: Number(row.last_receive_count || 0),
        lastReceiveSummary: row.last_receive_summary || {},
      };
      const next = { ...prev, ...patch };
      await client.query(
        `UPDATE user_sync_states SET
           last_send_at = $1,
           last_send_status = $2,
           last_send_count = $3,
           last_send_summary = $4,
           last_receive_at = $5,
           last_receive_status = $6,
           last_receive_count = $7,
           last_receive_summary = $8,
           updated_at = $9
         WHERE user_id = $10`,
        [
          next.lastSendAt || null,
          next.lastSendStatus || 'never',
          Number(next.lastSendCount || 0),
          JSON.stringify(next.lastSendSummary || {}),
          next.lastReceiveAt || null,
          next.lastReceiveStatus || 'never',
          Number(next.lastReceiveCount || 0),
          JSON.stringify(next.lastReceiveSummary || {}),
          now,
          userId,
        ]
      );
      return next;
    }, pool);
  }
  return withJsonTransaction((db) => {
    db.userSyncStates = db.userSyncStates || {};
    const prev = { ...DEFAULT_USER_SYNC_STATE, ...(db.userSyncStates[userId] || {}) };
    const next = { ...prev, ...patch, updatedAt: now };
    db.userSyncStates[userId] = next;
    return next;
  });
}

function summarizeSendOperations(operations, results) {
  const byCategory = {
    salesInvoices: 0,
    purchaseInvoices: 0,
    returns: 0,
    collections: 0,
    customers: 0,
    orders: 0,
    transfers: 0,
    other: 0,
  };
  for (let i = 0; i < operations.length; i++) {
    const op = operations[i];
    const r = results[i];
    if (!r || r.status !== 'synced') continue;
    const t = String(op?.operationType || '');
    if (t.includes('sales_invoice') || t === 'create_sales_quote') byCategory.salesInvoices++;
    else if (t.includes('purchase_invoice')) byCategory.purchaseInvoices++;
    else if (t.includes('return')) byCategory.returns++;
    else if (t.includes('payment') || t.includes('advance') || t === 'execute_cash_operation') byCategory.collections++;
    else if (t.includes('customer') && !t.includes('order')) byCategory.customers++;
    else if (t.includes('order')) byCategory.orders++;
    else if (t.includes('transfer') || t.includes('custody')) byCategory.transfers++;
    else byCategory.other++;
  }
  return byCategory;
}

router.get(
  '/state',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (user?.role === 'customer') {
      throw new AppError(403, 'غير مصرح للعملاء بالوصول لحالة المزامنة الإدارية', 'FORBIDDEN_STAFF_ONLY');
    }
    const syncState = await getUserSyncState(user.id);
    res.json({ ok: true, state: syncState, serverTime: nowIso() });
  })
);

router.post(
  '/send',
  asyncHandler(async (req, res) => {
    if (req.body?.operations !== undefined && !Array.isArray(req.body.operations)) {
      throw new AppError(400, 'تنسيق عمليات الإرسال غير صالح', 'INVALID_SYNC_OPERATIONS');
    }
    const operations = Array.isArray(req.body?.operations) ? req.body.operations : [];
    if (operations.length > 200) {
      throw new AppError(400, 'طلب المزامنة يتجاوز الحد الأقصى البالغ 200 عملية؛ لم يتم تنفيذ أي عملية. قسّم الطلب إلى دفعات كاملة منفصلة', 'SYNC_BATCH_TOO_LARGE');
    }
    const user = req.auth.user;
    if (user.role === 'customer') {
      throw new AppError(403, 'شاشة الإرسال والاستلام مخصصة للمناديب والإدارة والموظفين فقط', 'FORBIDDEN_STAFF_ONLY');
    }
    assertNotTechnicalChannelClaim(req, 'POST /api/sync/send');

    const sentAt = nowIso();
    const results = [];
    const localIdMap = new Map();

    for (const rawOp of operations) {
      if (!rawOp || typeof rawOp !== 'object' || Array.isArray(rawOp) || !rawOp.operationId || !rawOp.operationType) {
        results.push({
          operationId: rawOp?.operationId || 'unknown',
          status: 'failed',
          error: 'بيانات العملية غير مكتملة',
        });
        continue;
      }
      if (rawOp.payload !== undefined && (rawOp.payload === null || typeof rawOp.payload !== 'object' || Array.isArray(rawOp.payload))) {
        results.push({
          operationId: String(rawOp.operationId),
          status: 'failed',
          code: 'INVALID_SYNC_PAYLOAD',
          error: 'بيانات العملية (payload) غير صالحة',
        });
        continue;
      }

      const op = resolveChainedLocalIdsInOp(rawOp, localIdMap);
      let businessEffectApplied = false;
      try {
        const outcome = await executeClaimedSyncOperation({
          op, user, authContext: req.auth, deviceId: op.deviceId || req.auth.deviceId,
          responseJson: (result) => ({ ...(result || {}), sentAt }),
          onEffectApplied: () => { businessEffectApplied = true; },
        });
        const { claim, result } = outcome;
        if (claim.state === 'deduplicated') {
          const existingResult = claim.record?.response_json || claim.record?.responseJson || {};
          registerCreatedLocalIdMapping(op, existingResult, localIdMap);
          results.push({ operationId: op.operationId, status: 'synced', deduplicated: true });
          continue;
        }
        if (claim.state !== 'claimed') {
          results.push({ operationId: op.operationId, status: 'failed', code: 'SYNC_OPERATION_IN_PROGRESS', error: 'العملية قيد المعالجة أو تحتاج مراجعة إدارية قبل إعادة المحاولة لمنع تكرار أثرها' });
          continue;
        }
        businessEffectApplied = true;
        registerCreatedLocalIdMapping(op, result, localIdMap);
        results.push({ operationId: op.operationId, status: 'synced', ...(result?.deduplicated ? { deduplicated: true } : {}), result });
      } catch (err) {
        
        if (err?.pgTransactionOutcomeUnknown) { try { await markSyncOperationFailed(user.id, op.operationId, err?.message); } catch { /* retry remains idempotent if the database is unavailable */ } }
        if (isStrictPostgresMode() && (isPgConnectionError(err) || err?.code === 'DATABASE_UNAVAILABLE')) {
          markPgUnavailable('sync_send_connection_error');
          throw createDatabaseUnavailableError('sync_send_connection_error');
        }
        if (!err?.pgTransactionRolledBack && !businessEffectApplied && !isPgConnectionError(err) && err?.code !== 'DATABASE_UNAVAILABLE' && !isConflictError(err)) {
          await markSyncOperationFailed(user.id, op.operationId, err?.message);
        }
        if (isConflictError(err)) {
          const conflict = await persistSyncConflict({
            op, user, conflictReason: err.message,
            serverSnapshot: err.details?.serverSnapshot || {},
            deviceId: op.deviceId || req.auth.deviceId,
          });
          results.push({
            operationId: op.operationId,
            status: 'needs_review',
            conflictId: conflict.id,
            conflict,
            error: err.message,
          });
        } else {
          if (businessEffectApplied) {
            results.push({
              operationId: op.operationId,
              status: 'needs_review',
              code: 'SYNC_RESULT_UNCONFIRMED',
              error: 'تم تنفيذ أثر العملية، لكن تعذر تأكيد سجل المزامنة؛ لا تعاود إرسالها قبل مراجعة حالة العملية على السيرفر',
            });
            continue;
          }
          const classified = classifyAndLogSyncError({
            err,
            route: 'POST /api/sync/send',
            stage: 'apply_sync_send_operation',
            user,
            recordId: op.entityId || op.localId || null,
            operationId: op.operationId || null,
            operationType: op.operationType || null,
            fallbackMessage: 'تعذر تنفيذ العملية على السيرفر',
            fallbackCode: 'SYNC_OP_FAILED',
          });
          results.push({
            operationId: op.operationId,
            status: 'failed',
            code: classified.code,
            error: classified.error,
            ...(classified.errorRef ? { errorRef: classified.errorRef } : {}),
          });
        }
      }
    }

    const syncedResults = results.filter((r) => r.status === 'synced');
    const failedCount = results.filter((r) => r.status === 'failed').length;
    const conflictCount = results.filter((r) => r.status === 'needs_review').length;
    const deduplicatedCount = syncedResults.filter((r) => r.deduplicated).length;
    const sentCount = syncedResults.length;
    const allSucceeded = failedCount === 0 && conflictCount === 0;
    const summary = summarizeSendOperations(operations, results);

    let syncState = await getUserSyncState(user.id);
    if (operations.length > 0 && allSucceeded && sentCount > 0) {
      syncState = await updateUserSyncState(user.id, {
        lastSendAt: sentAt,
        lastSendStatus: 'success',
        lastSendCount: sentCount,
        lastSendSummary: summary,
      });
      await recordAuditLog({
        userId: user.id,
        userName: user.fullName || user.username,
        action: `إرسال يدوي ناجح (${sentCount} عملية، مكرر: ${deduplicatedCount}) عبر شاشة الإرسال والاستلام`,
        module: 'الإرسال والاستلام',
        notes: JSON.stringify(summary),
      });
    }

    res.json({
      ok: true,
      allSucceeded,
      sentAt: allSucceeded && sentCount > 0 ? sentAt : null,
      sentCount,
      deduplicatedCount,
      failedCount,
      conflictCount,
      summary,
      results,
      syncState,
      serverTime: nowIso(),
    });
  })
);

function canUserReceiveFromReps(user) {
  if (!user || user.role === 'customer' || user.role === 'representative') return false;
  if (user.role === 'admin' || user.role === 'manager') return true;
  const p = user.permissions || {};
  return Boolean(
    p.canReceive ||
      p.canApprove ||
      p.canManageReps ||
      p.canManageTransfers ||
      p.canManagePurchases ||
      p.canManageAccounts
  );
}

function canUserReceivePurchaseInvoices(user) {
  if (!user || user.role === 'customer' || user.role === 'representative') return false;
  if (user.role === 'admin' || user.role === 'manager') return true;
  const p = user.permissions || {};
  return Boolean(p.canReceive || p.canApprove || p.canManagePurchases);
}

function isBatchEligibleForManualReceive(batch, user, allowRetryFailed = false) {
  if (!batch) return false;
  if (!canUserConfirmDispatchBatch(batch, user)) return false;
  if (
    batch.receiptStatus === 'في انتظار الاستلام' ||
    batch.receiptStatus === 'جاري الاستلام' ||
    batch.receiptStatus === 'قيد الاستلام'
  ) {
    return true;
  }
  if (allowRetryFailed && batch.receiptStatus === 'تعذر الاستلام') {
    return true;
  }
  return false;
}

function summarizeInvoicesAcrossBatchesAndPurchases(confirmedBatches, confirmedPurchases) {
  let salesCount = 0;
  let collectionsCount = 0;
  let returnsCount = 0;
  const batchPurchaseEntityIds = new Set();
  const batchPurchaseDocNumbers = new Set();
  let batchPurchasesCountFallback = 0;

  for (const b of confirmedBatches || []) {
    salesCount += Number(b.salesCount || 0);
    collectionsCount += Number(b.collectionsCount || 0);
    returnsCount += Number(b.returnsCount || 0);
    const docs = Array.isArray(b.docSummary) ? b.docSummary : [];
    const purchaseDocs = docs.filter((d) =>
      d?.operationType === 'create_purchase_invoice' ||
      d?.operationType === 'send_purchase_invoice' ||
      d?.operationType === 'edit_purchase_invoice'
    );
    if (purchaseDocs.length > 0) {
      for (const d of purchaseDocs) {
        if (d.entityId) batchPurchaseEntityIds.add(String(d.entityId));
        if (d.docNumber) batchPurchaseDocNumbers.add(String(d.docNumber));
      }
      batchPurchasesCountFallback += purchaseDocs.length;
    } else {
      batchPurchasesCountFallback += Number(b.purchasesCount || 0);
    }
  }

  let standalonePurchasesCount = 0;
  for (const inv of confirmedPurchases || []) {
    const idMatch = inv.id && batchPurchaseEntityIds.has(String(inv.id));
    const numMatch = inv.invoiceNumber && batchPurchaseDocNumbers.has(String(inv.invoiceNumber));
    if (!idMatch && !numMatch) {
      standalonePurchasesCount += 1;
    }
  }

  const purchasesCount = batchPurchasesCountFallback + standalonePurchasesCount;
  const totalInvoicesCount = salesCount + purchasesCount;
  return {
    salesCount,
    purchasesCount,
    totalInvoicesCount,
    collectionsCount,
    returnsCount,
  };
}

async function computeReceivePreviewData(auth, options = {}) {
  const user = auth.user;
  const isRep = user.role === 'representative';
  const repProfile = isRep ? (auth.representativeProfile || (await getRepresentativeByUserId(user.id))) : null;
  const syncState = await getUserSyncState(user.id);
  const lastReceiveAt = syncState.lastReceiveAt || null;
  const allowRetryFailedBatches = Boolean(options?.allowRetryFailedBatches);

  const staffData = await getStaffBootstrapData(user);
  const repUserIds = new Set(
    (staffData.representatives || [])
      .map((r) => (r?.userId ? String(r.userId) : ''))
      .filter(Boolean)
  );

  const incomingCustodyDispatches = [];
  const incomingCashTransfers = [];
  const incomingBatches = [];
  const incomingPurchaseInvoices = [];
  const updatedDocuments = [];

  if (isRep && repProfile) {
    for (const rit of staffData.repItemTransfers || []) {
      if (rit.representativeId === repProfile.id && rit.status === 'executed') {
        incomingCustodyDispatches.push({
          id: rit.id,
          requestNumber: rit.requestNumber,
          date: rit.date,
          sourceWarehouseName: rit.sourceWarehouseName,
          targetWarehouseName: rit.targetWarehouseName,
          itemsCount: (rit.items || []).length,
          totalQty: (rit.items || []).reduce((s, it) => s + Number(it.executedQty ?? it.approvedQty ?? it.requestedQty ?? 0), 0),
          notes: rit.notes || '',
          createdAt: rit.createdAt,
        });
      }
    }
    for (const rt of staffData.repTransfers || []) {
      if (
        rt.status === 'awaiting_receipt' &&
        ((rt.direction === 'owner_to_rep' && (rt.receiverId === repProfile.id || rt.representativeId === repProfile.id)) ||
          (rt.direction === 'rep_to_rep' && rt.receiverId === repProfile.id))
      ) {
        incomingCashTransfers.push({
          id: rt.id,
          transferNumber: rt.transferNumber,
          date: rt.date,
          direction: rt.direction,
          senderName: rt.senderName,
          amount: Number(rt.amount || 0),
          notes: rt.notes || '',
          sentAt: rt.sentAt,
        });
      }
    }
  } else {
    for (const rt of staffData.repTransfers || []) {
      if (rt.status === 'awaiting_receipt' && rt.direction === 'rep_to_owner') {
        incomingCashTransfers.push({
          id: rt.id,
          transferNumber: rt.transferNumber,
          date: rt.date,
          direction: rt.direction,
          senderName: rt.senderName,
          amount: Number(rt.amount || 0),
          notes: rt.notes || '',
          sentAt: rt.sentAt,
        });
      }
    }

    if (canUserReceivePurchaseInvoices(user)) {
      for (const inv of staffData.invoices || []) {
        if (inv.type !== 'purchase') continue;
        if (inv.status !== 'draft' || inv.dispatchStatus !== 'sent') continue;
        if (inv.sentByUserId && inv.sentByUserId === user.id) continue;
        if (!inv.sentByUserId && inv.createdByUserId === user.id) continue;
        const isFromRep = Boolean(
          inv.isRepPurchase ||
            inv.representativeId ||
            (inv.sentByUserId && repUserIds.has(String(inv.sentByUserId))) ||
            (inv.createdByUserId && repUserIds.has(String(inv.createdByUserId)))
        );
        if (!isFromRep) continue;
        incomingPurchaseInvoices.push({
          id: inv.id,
          invoiceNumber: inv.invoiceNumber,
          date: inv.date,
          supplierName: inv.supplierName || '',
          representativeName: inv.representativeName || inv.sentBy || inv.createdBy || '',
          warehouseName: inv.warehouseName || '',
          grandTotal: Number(inv.grandTotal || 0),
          paidAmount: Number(inv.paidAmount || 0),
          itemsCount: Array.isArray(inv.items) ? inv.items.length : 0,
          sentAt: inv.sentAt || inv.createdAt,
          dispatchStatus: inv.dispatchStatus,
        });
      }
    }
  }

  const allBatches = await listDispatchBatches(user, {});
  const eligibleBatchMap = new Map();
  for (const b of allBatches || []) {
    if (isBatchEligibleForManualReceive(b, user, allowRetryFailedBatches)) {
      eligibleBatchMap.set(b.id, b);
      const isFromRep = Boolean(b.representativeId || (b.senderUserId && repUserIds.has(String(b.senderUserId))));
      incomingBatches.push({
        id: b.id,
        batchNumber: b.batchNumber,
        senderName: b.senderName,
        representativeName: b.representativeName || (isFromRep ? b.senderName : ''),
        isFromRepresentative: isFromRep,
        salesCount: Number(b.salesCount || 0),
        purchasesCount: Number(b.purchasesCount || 0),
        collectionsCount: Number(b.collectionsCount || 0),
        returnsCount: Number(b.returnsCount || 0),
        totalAmount: Number(b.totalSalesAmount || 0) + Number(b.totalCashAmount || 0),
        sentAt: b.sentAt,
        receiptStatus: b.receiptStatus,
      });
    }
  }

  // Informational updated/approved records & catalog/customer updates after lastReceiveAt
  const updatedCatalogItems = [];
  const updatedCustomerItems = [];
  let updatedCatalogCount = 0;
  let updatedCustomersCount = 0;
  let updatedInvoicesCount = 0;

  const cutoff = lastReceiveAt ? new Date(lastReceiveAt).getTime() : 0;
  const hasCutoff = Boolean(lastReceiveAt && Number.isFinite(cutoff));

  if (hasCutoff) {
    for (const sr of staffData.salesReturnRequests || []) {
      const ts = new Date(sr.reviewedAt || sr.createdAt || 0).getTime();
      if (ts > cutoff && sr.status !== 'pending') {
        updatedDocuments.push({ kind: 'sales_return_request', id: sr.id, number: sr.requestNumber, status: sr.status, date: sr.date });
      }
    }
    for (const pr of staffData.purchaseReturnRequests || []) {
      const ts = new Date(pr.reviewedAt || pr.createdAt || 0).getTime();
      if (ts > cutoff && pr.status !== 'pending') {
        updatedDocuments.push({ kind: 'purchase_return_request', id: pr.id, number: pr.requestNumber, status: pr.status, date: pr.date });
      }
    }
    for (const inv of staffData.invoices || []) {
      const ts = Math.max(
        0,
        ...[
          inv.receivedAt,
          inv.confirmedAt,
          inv.rejectedAt,
          inv.reviewedAt,
          inv.updatedAt,
          inv.createdAt,
        ].map((d) => {
          const parsed = d ? new Date(d).getTime() : 0;
          return Number.isFinite(parsed) ? parsed : 0;
        })
      );
      const isOwnInv = inv.createdByUserId
        ? inv.createdByUserId === user.id
        : inv.createdBy === user.id || (!isRep && inv.createdBy === user.fullName);
      const isLinkedPurchase =
        inv.type === 'purchase' &&
        (isRep
          ? isRepOwnerOfInvoice(inv, user, repProfile)
          : inv.createdByUserId === user.id ||
            inv.sentByUserId === user.id ||
            (!inv.createdByUserId &&
              !inv.sentByUserId &&
              !inv.representativeId &&
              (inv.createdBy === user.id || inv.createdBy === user.fullName)));
      if (
        isLinkedPurchase &&
        (inv.status !== 'draft' || inv.dispatchStatus === 'rejected' || inv.dispatchStatus === 'received')
      ) {
        if (ts > cutoff) {
          updatedDocuments.push({
            kind: inv.dispatchStatus === 'rejected' ? 'purchase_rejection' : 'purchase_approval',
            id: inv.id,
            number: inv.invoiceNumber,
            status: inv.dispatchStatus === 'rejected' ? 'rejected' : inv.status,
            date: inv.date,
          });
        }
      } else if (ts > cutoff && !isOwnInv && !isLinkedPurchase) {
        updatedInvoicesCount += 1;
      }
    }
  }

  for (const prod of staffData.products || []) {
    const ts = new Date(prod.updatedAt || prod.createdAt || 0).getTime();
    if (!hasCutoff || ts > cutoff) {
      updatedCatalogCount += 1;
      if (updatedCatalogItems.length < 15) {
        updatedCatalogItems.push({
          id: prod.id,
          name: prod.name,
          code: prod.code || '',
          sellingPrice: Number(prod.sellingPrice || 0),
        });
      }
    }
  }

  for (const cust of staffData.customers || []) {
    const ts = new Date(cust.updatedAt || cust.createdAt || 0).getTime();
    if (!hasCutoff || ts > cutoff) {
      updatedCustomersCount += 1;
      if (updatedCustomerItems.length < 15) {
        updatedCustomerItems.push({
          id: cust.id,
          name: cust.name,
          code: cust.code || '',
        });
      }
    }
  }

  const actionableCount =
    incomingCustodyDispatches.length +
    incomingCashTransfers.length +
    incomingBatches.length +
    incomingPurchaseInvoices.length;
  const informationalUpdatesCount =
    updatedDocuments.length + updatedCatalogCount + updatedCustomersCount + updatedInvoicesCount;
  const totalItemsCount = actionableCount + informationalUpdatesCount;

  return {
    syncState,
    hasUpdates: totalItemsCount > 0,
    hasActionableItems: actionableCount > 0,
    totalItemsCount,
    actionableCount,
    summary: {
      custodyDispatchesCount: incomingCustodyDispatches.length,
      cashTransfersCount: incomingCashTransfers.length,
      dispatchBatchesCount: incomingBatches.length,
      purchaseInvoicesCount: incomingPurchaseInvoices.length,
      updatedDocumentsCount: updatedDocuments.length,
      updatedCatalogCount,
      updatedCustomersCount,
      updatedInvoicesCount,
    },
    items: {
      custodyDispatches: incomingCustodyDispatches,
      cashTransfers: incomingCashTransfers,
      dispatchBatches: incomingBatches,
      purchaseInvoices: incomingPurchaseInvoices,
      updatedDocuments,
      updatedCatalogItems,
      updatedCustomerItems,
    },
    _eligibleBatchMap: eligibleBatchMap,
  };
}

function buildPublicReceivePreview(preview) {
  const { _eligibleBatchMap: _ignored, ...rest } = preview || {};
  return rest;
}

function buildReceiveFromRepsPreview(preview) {
  const repBatches = (preview.items?.dispatchBatches || []).filter((b) => b.isFromRepresentative !== false);
  const purchaseInvoices = preview.items?.purchaseInvoices || [];
  const cashTransfers = (preview.items?.cashTransfers || []).filter((t) => t.direction === 'rep_to_owner');
  const fullBatches = repBatches
    .map((b) => preview._eligibleBatchMap?.get(b.id))
    .filter(Boolean);
  const breakdown = summarizeInvoicesAcrossBatchesAndPurchases(fullBatches, purchaseInvoices);
  const actionableCount = repBatches.length + purchaseInvoices.length + cashTransfers.length;

  return {
    ok: true,
    hasPendingItems: actionableCount > 0,
    actionableCount,
    noPendingMessage: actionableCount === 0 ? 'لا توجد عمليات جديدة للاستلام' : '',
    summary: {
      dispatchBatchesCount: repBatches.length,
      purchaseInvoicesCount: purchaseInvoices.length,
      cashTransfersCount: cashTransfers.length,
      salesCount: breakdown.salesCount,
      purchasesCount: breakdown.purchasesCount,
      totalInvoicesCount: breakdown.totalInvoicesCount,
      collectionsCount: breakdown.collectionsCount,
      returnsCount: breakdown.returnsCount,
    },
    items: {
      dispatchBatches: repBatches,
      purchaseInvoices,
      cashTransfers,
    },
    syncState: preview.syncState,
  };
}

router.get(
  ['/receive-preview', '/pending-receive-summary'],
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (user.role === 'customer') {
      throw new AppError(403, 'شاشة الإرسال والاستلام مخصصة للمناديب والإدارة والموظفين فقط', 'FORBIDDEN_STAFF_ONLY');
    }
    const preview = await computeReceivePreviewData(req.auth);
    res.json({
      ok: true,
      ...buildPublicReceivePreview(preview),
      serverTime: nowIso(),
    });
  })
);

router.get(
  '/receive-from-reps/preview',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (!canUserReceiveFromReps(user)) {
      throw new AppError(403, 'استلام عمليات المندوبين مخصص لمسؤولي الفرع المخولين على Windows فقط', 'FORBIDDEN_BRANCH_RECEIVE_ONLY');
    }
    const preview = await computeReceivePreviewData(req.auth);
    res.json({
      ...buildReceiveFromRepsPreview(preview),
      serverTime: nowIso(),
    });
  })
);

async function executeUnifiedManualReceive(req, options = {}) {
  const user = req.auth.user;
  const branchRepsOnly = Boolean(options.branchRepsOnly);
  const baseIdemKey = String(req.body?.idempotencyKey || req.headers['x-idempotency-key'] || generateServerId('RCV')).trim();
  const confirmPurchaseOnReceive = Boolean(req.body?.confirmPurchaseOnReceive);
  const allowRetryFailedBatches = Boolean(req.body?.allowRetryFailed || req.body?.retryFailedOnly);
  const previewBefore = await computeReceivePreviewData(req.auth, { allowRetryFailedBatches });

  const repBatchesOnly = (previewBefore.items.dispatchBatches || []).filter((b) =>
    branchRepsOnly ? b.isFromRepresentative !== false : true
  );
  const repCashOnly = (previewBefore.items.cashTransfers || []).filter((t) =>
    branchRepsOnly ? t.direction === 'rep_to_owner' : true
  );
  const repPurchases = branchRepsOnly || user.role !== 'representative'
    ? (previewBefore.items.purchaseInvoices || [])
    : [];

  const requestedCustodyIds = branchRepsOnly
    ? []
    : Array.isArray(req.body?.confirmCustodyIds)
    ? req.body.confirmCustodyIds.map(String)
    : previewBefore.items.custodyDispatches.map((c) => c.id);
  const requestedCashTransferIds = Array.isArray(req.body?.confirmCashTransferIds)
    ? req.body.confirmCashTransferIds.map(String)
    : repCashOnly.map((c) => c.id);
  const requestedBatchIds = Array.isArray(req.body?.confirmBatchIds)
    ? req.body.confirmBatchIds.map(String)
    : repBatchesOnly.map((b) => b.id);
  const requestedPurchaseIds = Array.isArray(req.body?.confirmPurchaseInvoiceIds)
    ? req.body.confirmPurchaseInvoiceIds.map(String)
    : repPurchases.map((p) => p.id);

  const receivedAt = nowIso();
  let confirmedCustodyCount = 0;
  let confirmedCashTransfersCount = 0;
  let confirmedBatchesCount = 0;
  let confirmedPurchasesCount = 0;
  const succeededBatches = [];
  const succeededPurchases = [];
  const succeededItems = [];
  const failedItems = [];
  const errors = [];

  for (const custodyId of requestedCustodyIds) {
    const meta = previewBefore.items.custodyDispatches.find((c) => c.id === custodyId);
    if (!meta) continue;
    try {
      await updateRepItemTransferStatus(
        custodyId,
        { status: 'received', notes: 'تم تأكيد استلام العهدة عبر شاشة الإرسال والاستلام' },
        user,
        `${baseIdemKey}:custody:${custodyId}`
      );
      confirmedCustodyCount++;
      succeededItems.push({ type: 'custody', id: custodyId, label: meta.requestNumber || custodyId });
    } catch (err) {
      if (err?.code === 'ALREADY_RECEIVED') {
        succeededItems.push({ type: 'custody', id: custodyId, label: meta.requestNumber || custodyId, deduplicated: true });
      } else {
        const classified = classifyAndLogSyncError({
          err,
          route: branchRepsOnly ? 'POST /api/sync/receive-from-reps/confirm' : 'POST /api/sync/receive-confirm',
          stage: 'confirm_custody_receipt',
          user,
          recordId: custodyId,
          operationId: `${baseIdemKey}:custody:${custodyId}`,
          operationType: 'rep_item_transfer.receive',
          fallbackMessage: 'فشل تأكيد استلام العهدة',
          fallbackCode: 'CUSTODY_RECEIVE_FAILED',
        });
        errors.push({
          type: 'custody',
          id: custodyId,
          code: classified.code,
          error: classified.error,
          ...(classified.errorRef ? { errorRef: classified.errorRef } : {}),
        });
        failedItems.push({
          type: 'custody',
          id: custodyId,
          label: meta.requestNumber || custodyId,
          code: classified.code,
          error: classified.error,
          ...(classified.errorRef ? { errorRef: classified.errorRef } : {}),
        });
      }
    }
  }

  for (const transferId of requestedCashTransferIds) {
    const meta = repCashOnly.find((c) => c.id === transferId);
    if (!meta) continue;
    try {
      await confirmRepTransfer(
        transferId,
        { note: branchRepsOnly ? 'تم الاستلام ضمن استلام عمليات المندوبين' : 'تم تأكيد استلام التحويل النقدي عبر شاشة الإرسال والاستلام' },
        user,
        `${baseIdemKey}:cash:${transferId}`
      );
      confirmedCashTransfersCount++;
      succeededItems.push({ type: 'cash_transfer', id: transferId, label: meta.transferNumber || transferId });
    } catch (err) {
      if (err?.code === 'ALREADY_RECEIVED') {
        succeededItems.push({ type: 'cash_transfer', id: transferId, label: meta.transferNumber || transferId, deduplicated: true });
      } else {
        const classified = classifyAndLogSyncError({
          err,
          route: branchRepsOnly ? 'POST /api/sync/receive-from-reps/confirm' : 'POST /api/sync/receive-confirm',
          stage: 'confirm_cash_transfer_receipt',
          user,
          recordId: transferId,
          operationId: `${baseIdemKey}:cash:${transferId}`,
          operationType: 'rep_transfer.confirm',
          fallbackMessage: 'فشل تأكيد استلام التحويل',
          fallbackCode: 'CASH_TRANSFER_CONFIRM_FAILED',
        });
        errors.push({
          type: 'cash_transfer',
          id: transferId,
          code: classified.code,
          error: classified.error,
          ...(classified.errorRef ? { errorRef: classified.errorRef } : {}),
        });
        failedItems.push({
          type: 'cash_transfer',
          id: transferId,
          label: meta.transferNumber || transferId,
          code: classified.code,
          error: classified.error,
          ...(classified.errorRef ? { errorRef: classified.errorRef } : {}),
        });
      }
    }
  }

  for (const batchId of requestedBatchIds) {
    const meta = repBatchesOnly.find((b) => b.id === batchId);
    if (!meta) continue;
    try {
      const resBatch = await confirmDispatchBatchReceipt(
        batchId,
        {
          notes: branchRepsOnly ? 'تم الاستلام من شاشة الفرع (استلام من المندوبين)' : 'تم تأكيد الاستلام عبر شاشة الإرسال والاستلام',
          idempotencyKey: `${baseIdemKey}:batch:${batchId}`,
        },
        req.auth
      );
      if (!resBatch?.deduplicated) {
        confirmedBatchesCount++;
      }
      if (resBatch?.batch) succeededBatches.push(resBatch.batch);
      succeededItems.push({
        type: 'dispatch_batch',
        id: batchId,
        label: meta.batchNumber || batchId,
        deduplicated: Boolean(resBatch?.deduplicated),
      });
    } catch (err) {
      const classified = classifyAndLogSyncError({
        err,
        route: branchRepsOnly ? 'POST /api/sync/receive-from-reps/confirm' : 'POST /api/sync/receive-confirm',
        stage: 'confirm_dispatch_batch_receipt',
        user,
        recordId: batchId,
        operationId: `${baseIdemKey}:batch:${batchId}`,
        operationType: 'dispatch_batch.confirm',
        fallbackMessage: 'فشل تأكيد استلام الدفعة',
        fallbackCode: 'DISPATCH_BATCH_CONFIRM_FAILED',
      });
      errors.push({
        type: 'dispatch_batch',
        id: batchId,
        code: classified.code,
        error: classified.error,
        ...(classified.errorRef ? { errorRef: classified.errorRef } : {}),
      });
      failedItems.push({
        type: 'dispatch_batch',
        id: batchId,
        label: meta.batchNumber || batchId,
        code: classified.code,
        error: classified.error,
        ...(classified.errorRef ? { errorRef: classified.errorRef } : {}),
      });
    }
  }

  for (const invoiceId of requestedPurchaseIds) {
    const meta = repPurchases.find((p) => p.id === invoiceId);
    if (!meta) continue;
    try {
      const invRes = await receivePurchaseInvoice(
        invoiceId,
        {
          notes: branchRepsOnly ? 'تم الاستلام عبر زر استلام من المندوبين' : 'تم الاستلام عبر شاشة الإرسال والاستلام',
          confirmNow: confirmPurchaseOnReceive,
        },
        user,
        `${baseIdemKey}:purchase:${invoiceId}`
      );
      confirmedPurchasesCount++;
      succeededPurchases.push(invRes || meta);
      succeededItems.push({ type: 'purchase_invoice', id: invoiceId, label: meta.invoiceNumber || invoiceId });
    } catch (err) {
      if (err?.code === 'ALREADY_RECEIVED' || err?.code === 'ALREADY_CONFIRMED') {
        succeededPurchases.push(meta);
        succeededItems.push({ type: 'purchase_invoice', id: invoiceId, label: meta.invoiceNumber || invoiceId, deduplicated: true });
      } else {
        const classified = classifyAndLogSyncError({
          err,
          route: branchRepsOnly ? 'POST /api/sync/receive-from-reps/confirm' : 'POST /api/sync/receive-confirm',
          stage: 'confirm_purchase_invoice_receipt',
          user,
          recordId: invoiceId,
          operationId: `${baseIdemKey}:purchase:${invoiceId}`,
          operationType: 'purchase_invoice.receive',
          fallbackMessage: 'فشل استلام فاتورة الشراء',
          fallbackCode: 'PURCHASE_RECEIVE_FAILED',
        });
        errors.push({
          type: 'purchase_invoice',
          id: invoiceId,
          code: classified.code,
          error: classified.error,
          ...(classified.errorRef ? { errorRef: classified.errorRef } : {}),
        });
        failedItems.push({
          type: 'purchase_invoice',
          id: invoiceId,
          label: meta.invoiceNumber || invoiceId,
          code: classified.code,
          error: classified.error,
          ...(classified.errorRef ? { errorRef: classified.errorRef } : {}),
        });
      }
    }
  }

  const invoiceBreakdown = summarizeInvoicesAcrossBatchesAndPurchases(succeededBatches, succeededPurchases);
  const informationalDocsCount = branchRepsOnly ? 0 : previewBefore.items.updatedDocuments.length;
  const totalConfirmed =
    confirmedCustodyCount +
    confirmedCashTransfersCount +
    confirmedBatchesCount +
    confirmedPurchasesCount +
    informationalDocsCount;

  const nothingAvailable =
    branchRepsOnly &&
    requestedCashTransferIds.length === 0 &&
    requestedBatchIds.length === 0 &&
    requestedPurchaseIds.length === 0;

  const allSucceeded = errors.length === 0;
  const summary = {
    custodyDispatchesCount: confirmedCustodyCount,
    cashTransfersCount: confirmedCashTransfersCount,
    dispatchBatchesCount: confirmedBatchesCount,
    purchaseInvoicesCount: confirmedPurchasesCount,
    salesCount: invoiceBreakdown.salesCount,
    purchasesCount: invoiceBreakdown.purchasesCount,
    totalInvoicesCount: invoiceBreakdown.totalInvoicesCount,
    collectionsCount: invoiceBreakdown.collectionsCount,
    returnsCount: invoiceBreakdown.returnsCount,
    updatedDocumentsCount: informationalDocsCount,
    updatedCatalogCount: Number(previewBefore.summary.updatedCatalogCount || 0),
    updatedCustomersCount: Number(previewBefore.summary.updatedCustomersCount || 0),
    updatedInvoicesCount: Number(previewBefore.summary.updatedInvoicesCount || 0),
  };

  let syncState = await getUserSyncState(user.id);
  if (allSucceeded && !nothingAvailable && totalConfirmed > 0) {
    syncState = await updateUserSyncState(user.id, {
      lastReceiveAt: receivedAt,
      lastReceiveStatus: 'success',
      lastReceiveCount: totalConfirmed,
      lastReceiveSummary: summary,
    });
    await recordAuditLog({
      userId: user.id,
      userName: user.fullName || user.username,
      action: branchRepsOnly
        ? `استلام من المندوبين (${totalConfirmed} عملية · ${invoiceBreakdown.salesCount} مبيعات · ${invoiceBreakdown.purchasesCount} مشتريات)`
        : `استلام يدوي مؤكد (${totalConfirmed} عنصر) عبر شاشة الإرسال والاستلام`,
      module: 'الإرسال والاستلام',
      notes: JSON.stringify({ ...summary, idempotencyKey: baseIdemKey }),
    });
  } else if (allSucceeded && !branchRepsOnly) {
    syncState = await updateUserSyncState(user.id, {
      lastReceiveAt: receivedAt,
      lastReceiveStatus: 'success',
      lastReceiveCount: totalConfirmed,
      lastReceiveSummary: summary,
    });
  }

  let bootstrapPayload = null;
  let bootstrapWarning = undefined;
  try {
    const freshBootstrap = await getStaffBootstrapData(user);
    const rawRepProfile =
      user.role === 'representative'
        ? (req.auth.representativeProfile || (await getRepresentativeByUserId(user.id)))
        : null;
    const safeRepProfile = rawRepProfile
      ? {
          id: rawRepProfile.id,
          userId: rawRepProfile.userId || undefined,
          name: rawRepProfile.name,
          phone: rawRepProfile.phone || '',
          vehicleNumber: rawRepProfile.vehicleNumber || '',
          warehouseId: rawRepProfile.warehouseId || undefined,
          currentBalance: Number(rawRepProfile.currentBalance || 0),
          status: rawRepProfile.status || 'active',
        }
      : null;
    bootstrapPayload = {
      scope: user.role === 'representative' ? 'representative' : 'staff',
      serverTime: nowIso(),
      user: sanitizeUser(user),
      representativeProfile: safeRepProfile,
      syncState,
      ...freshBootstrap,
    };
  } catch (bootstrapErr) {
    const classified = classifyAndLogSyncError({
      err: bootstrapErr,
      route: branchRepsOnly ? 'POST /api/sync/receive-from-reps/confirm' : 'POST /api/sync/receive-confirm',
      stage: 'post_confirm_bootstrap_refresh',
      user,
      operationId: baseIdemKey,
      operationType: 'sync.receive_bootstrap_refresh',
      fallbackMessage: 'تم حفظ نتائج الاستلام ولكن تعذر تحديث البيانات المعروضة تلقائيًا — يرجى التحديث يدويًا',
      fallbackCode: 'BOOTSTRAP_REFRESH_FAILED',
    });
    bootstrapWarning = classified.error;
  }

  let statusMessageAr = '';
  if (nothingAvailable) {
    statusMessageAr = 'لا توجد عمليات جديدة للاستلام';
  } else if (allSucceeded) {
    statusMessageAr = 'تم الاستلام بنجاح';
  } else if (succeededItems.length > 0) {
    statusMessageAr = 'تم استلام بعض العمليات وتعذر استلام عمليات أخرى — يمكنك إعادة محاولة العمليات الفاشلة فقط';
  } else {
    statusMessageAr = 'تعذر إتمام الاستلام — يرجى مراجعة الأخطاء وإعادة المحاولة';
  }

  return {
    ok: allSucceeded,
    allSucceeded,
    nothingAvailable,
    statusMessageAr,
    receivedAt: allSucceeded ? receivedAt : null,
    receivedCount: totalConfirmed,
    summary,
    succeededItems,
    failedItems,
    errors,
    syncState,
    bootstrap: bootstrapPayload,
    ...(bootstrapWarning ? { bootstrapWarning } : {}),
  };
}

router.post(
  '/receive-confirm',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (user.role === 'customer') {
      throw new AppError(403, 'شاشة الإرسال والاستلام مخصصة للمناديب والإدارة والموظفين فقط', 'FORBIDDEN_STAFF_ONLY');
    }
    assertNotTechnicalChannelClaim(req, 'POST /api/sync/receive-confirm');
    const result = await executeUnifiedManualReceive(req, { branchRepsOnly: false });
    res.json(result);
  })
);

router.post(
  '/receive-from-reps/confirm',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (!canUserReceiveFromReps(user)) {
      throw new AppError(403, 'استلام عمليات المندوبين مخصص لمسؤولي الفرع المخولين على Windows فقط', 'FORBIDDEN_BRANCH_RECEIVE_ONLY');
    }
    assertNotTechnicalChannelClaim(req, 'POST /api/sync/receive-from-reps/confirm');
    const result = await executeUnifiedManualReceive(req, { branchRepsOnly: true });
    res.json(result);
  })
);

router.get(
  '/send-receive-log',
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'customer') {
      throw new AppError(403, 'غير مصرح للعملاء بالوصول لسجل الإرسال والاستلام', 'FORBIDDEN_STAFF_ONLY');
    }
    const q = req.query || {};
    const log = await getSendReceiveActivityLog(
      {
        dateFrom: typeof q.dateFrom === 'string' ? q.dateFrom : undefined,
        dateTo: typeof q.dateTo === 'string' ? q.dateTo : undefined,
        representativeId: typeof q.representativeId === 'string' ? q.representativeId : undefined,
        operationType: typeof q.operationType === 'string' ? q.operationType : undefined,
        status: typeof q.status === 'string' ? q.status : undefined,
        search: typeof q.search === 'string' ? q.search : undefined,
      },
      req.auth.user
    );
    res.json({ ok: true, log });
  })
);

// Administrators can inspect ambiguous claims and explicitly release one for retry
// only after verifying that its business effect was not committed.
router.get(
  '/operations/in-progress',
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role !== 'admin') {
      throw new AppError(403, 'عرض العمليات المعلقة مخصص لمدير النظام', 'FORBIDDEN');
    }
    if (await isPgMode()) {
      const result = await getPool().query(
        `SELECT user_id, operation_id, device_id, operation_type, entity_type, entity_id, created_at
         FROM sync_operation_logs WHERE status = 'processing'
         ORDER BY created_at ASC LIMIT 500`
      );
      return res.json({ ok: true, operations: result.rows.map((row) => ({
        userId: row.user_id, operationId: row.operation_id, deviceId: row.device_id || null,
        operationType: row.operation_type, entityType: row.entity_type, entityId: row.entity_id || null,
        claimedAt: isoTimestamp(row.created_at),
      })) });
    }
    const db = readJsonDatabase();
    const operations = (db.syncOperationLogs || [])
      .filter((row) => row.status === 'processing')
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      .slice(0, 500)
      .map((row) => ({
        userId: row.userId, operationId: row.operationId, deviceId: row.deviceId || null,
        operationType: row.operationType, entityType: row.entityType, entityId: row.entityId || null,
        claimedAt: row.createdAt,
      }));
    res.json({ ok: true, operations });
  })
);

router.get(
  '/source-document',
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'customer') {
      throw new AppError(403, 'غير مصرح للعملاء بعرض مستندات المزامنة الأصلية', 'FORBIDDEN_STAFF_ONLY');
    }
    const docType = typeof req.query?.docType === 'string' ? req.query.docType : '';
    const docId = typeof req.query?.docId === 'string' ? req.query.docId : '';
    if (!docId) {
      return res.status(400).json({ ok: false, code: 'MISSING_DOC_ID', error: 'معرف المستند مطلوب' });
    }
    const result = await getSyncSourceDocument(docType, docId, req.auth.user);
    if (!result) {
      return res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'تعذر العثور على المستند الأصلي' });
    }
    res.json({ ok: true, ...result });
  })
);

export default router;

