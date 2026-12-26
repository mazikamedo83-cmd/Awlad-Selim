import { Router } from 'express';
import {
  DEFAULT_PAGE_SIZE,
  parsePaginationQuery,
  paginateArrayDeterministically,
} from '../utils/pagination.js';
import {
  createWarehouse,
  updateWarehouse,
  deleteWarehouse,
  transferStock,
  adjustStock,
  recordDamagedStock,
  createRepTransfer,
  confirmRepTransfer,
  rejectRepTransfer,
  ensureRepVanWarehouse,
  createRepItemTransfer,
  updateRepItemTransferStatus,
  renameCategoryGlobal,
  recordRepCustodyDelivery,
  recordRepCustodyReturn,
  recordRepCustodyAdjustment,
  getRepCustodyStatement,
  getItemMovementReport,
  listRepCustodyReturnRequests,
  createRepCustodyReturnRequest,
  approveRepCustodyReturnRequest,
  rejectRepCustodyReturnRequest,
} from '../db/stores/inventoryAdminStore.js';
import {
  getTransferOrderLedger,
  getUnifiedRepAccountStatement,
} from '../db/stores/transferLedgerStore.js';
import {
  getPendingRepOperationsSummary,
  sendAllPendingRepOperations,
  listRepSettlementBatches,
  getRepSettlementBatchDetails,
  markSettlementBatchReviewed,
  receiveAndSettleBatch,
  getTransferOrdersIntegratedReport,
} from '../db/stores/transferSettlementStore.js';
import { getSupplierProductPriceHistory } from '../db/stores/catalogStore.js';
import {
  requireAuth,
  requireStaff,
  requirePermission,
  requireAnyPermission,
  asyncHandler,
} from '../middleware/auth.js';
import { hasGranularPerm } from '../db/stores/mode.js';

const router = Router();

router.use(requireAuth, requireStaff);

// Representative stock/custody mutations must remain local until the explicit
// Send & Receive batch. Incoming transfer confirmations and request creation
// are intentionally left available; they do not dispatch representative work.
router.use((req, _res, next) => {
  if (req.auth?.user?.role !== 'representative') return next();
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

  const path = String(req.path || '');
  const isManualDispatch = req.method === 'POST' && path === '/rep-settlements/send-all';
  const pathParts = path.split('/').filter(Boolean);
  const isIncomingCashReceipt =
    req.method === 'POST' &&
    pathParts.length === 3 &&
    pathParts[0] === 'rep-transfers' &&
    pathParts[2] === 'confirm';
  const isIncomingItemReceipt =
    req.method === 'POST' &&
    pathParts.length === 3 &&
    pathParts[0] === 'rep-item-transfers' &&
    pathParts[2] === 'status' &&
    String(req.body?.status || '').toLowerCase() === 'received';
  const isLocalRequest =
    req.method === 'POST' &&
    (path === '/rep-item-transfers' || path === '/rep-custody/return-requests');
  const isTechnicalVanSetup = req.method === 'POST' && path === '/rep-van-warehouse';

  if (isManualDispatch || isIncomingCashReceipt || isIncomingItemReceipt || isLocalRequest || isTechnicalVanSetup) {
    return next();
  }

  const isDirectStockOrCustodyMutation =
    (req.method === 'POST' && (
      path === '/transfer' ||
      path === '/adjust' ||
      path === '/damaged' ||
      path === '/rep-transfers' ||
      path === '/rep-custody/deliver' ||
      path === '/rep-custody/return' ||
      path === '/rep-custody/adjust'
    ));

  if (!isDirectStockOrCustodyMutation) return next();

  return res.status(409).json({
    ok: false,
    code: 'MANUAL_DISPATCH_REQUIRED',
    error: 'لا يمكن تسجيل حركة مخزون أو عهدة مباشرة. احفظ العملية محليًا ثم أرسل كل العمليات من شاشة الإرسال والاستلام اليدوي.',
  });
});

router.post(
  '/warehouses',
  asyncHandler(async (req, res) => {
    if (!hasGranularPerm(req.auth.user, 'canAddWarehouse')) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_ADD_WAREHOUSE', error: 'ليس لديك صلاحية إضافة مستودعات' });
    }
    const warehouse = await createWarehouse(req.body || {}, req.auth.user);
    res.status(201).json({ ok: true, warehouse });
  })
);

router.put(
  '/warehouses/:id',
  asyncHandler(async (req, res) => {
    if (!hasGranularPerm(req.auth.user, 'canEditWarehouse')) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_EDIT_WAREHOUSE', error: 'ليس لديك صلاحية تعديل المستودعات' });
    }
    const warehouse = await updateWarehouse(req.params.id, req.body || {}, req.auth.user);
    res.json({ ok: true, warehouse });
  })
);

router.delete(
  '/warehouses/:id',
  asyncHandler(async (req, res) => {
    if (!hasGranularPerm(req.auth.user, 'canDeleteWarehouse')) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_DELETE_WAREHOUSE', error: 'ليس لديك صلاحية حذف المستودعات' });
    }
    await deleteWarehouse(req.params.id, req.auth.user);
    res.json({ ok: true });
  })
);

router.post(
  '/transfer',
  asyncHandler(async (req, res) => {
    if (!hasGranularPerm(req.auth.user, 'canDirectStockTransfer')) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_DIRECT_TRANSFER', error: 'ليس لديك صلاحية تنفيذ تحويل مباشر بين المستودعات' });
    }
    const idemKey = String(req.get('Idempotency-Key') || req.body?.idempotencyKey || '').trim();
    const result = await transferStock(req.body || {}, req.auth.user, idemKey);
    res.json({ ok: true, ...(result || {}) });
  })
);

router.post(
  '/adjust',
  asyncHandler(async (req, res) => {
    if (!hasGranularPerm(req.auth.user, 'canAdjustStock')) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_ADJUST_STOCK', error: 'ليس لديك صلاحية تسوية المخزون' });
    }
    await adjustStock(req.body || {}, req.auth.user);
    res.json({ ok: true });
  })
);

router.post(
  '/damaged',
  asyncHandler(async (req, res) => {
    if (!hasGranularPerm(req.auth.user, 'canRecordDamagedStock')) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_DAMAGED_STOCK', error: 'ليس لديك صلاحية تسجيل أصناف تالفة' });
    }
    await recordDamagedStock(req.body || {}, req.auth.user);
    res.json({ ok: true });
  })
);

router.post(
  '/rep-van-warehouse',
  asyncHandler(async (req, res) => {
    if (req.auth.user.role !== 'representative' && req.auth.user.role !== 'admin' && !req.auth.user.permissions?.canManageReps) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'غير مصرح بهذه العملية' });
    }
    const repName = req.body?.repName || req.auth.user.fullName;
    const warehouse = await ensureRepVanWarehouse(repName, req.auth.user);
    res.json({ ok: true, warehouse });
  })
);

router.post(
  '/rep-transfers',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (u.role !== 'representative' && u.role !== 'admin' && !u.permissions?.canManageTransfers && !u.permissions?.canManageReps) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية إنشاء تحويل مندوب' });
    }
    const idemKey = String(req.get('idempotency-key') || req.body?.idempotencyKey || '').trim();
    const transfer = await createRepTransfer(req.body || {}, u, idemKey);
    res.status(transfer?.deduplicated ? 200 : 201).json({ ok: true, transfer });
  })
);

router.post(
  '/rep-transfers/:id/confirm',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (u.role !== 'representative' && u.role !== 'admin' && !u.permissions?.canManageTransfers && !u.permissions?.canManageCashboxes) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية اعتماد التحويل' });
    }
    const idemKey = String(req.get('idempotency-key') || req.body?.idempotencyKey || '').trim();
    const result = await confirmRepTransfer(req.params.id, req.body || {}, u, idemKey);
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/rep-transfers/:id/reject',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (u.role !== 'representative' && u.role !== 'admin' && !u.permissions?.canManageTransfers) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية رفض التحويل' });
    }
    const idemKey = String(req.get('idempotency-key') || req.body?.idempotencyKey || '').trim();
    const result = await rejectRepTransfer(req.params.id, req.body || {}, u, idemKey);
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/rep-item-transfers',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (u.role !== 'representative' && u.role !== 'admin' && !u.permissions?.canManageTransfers && !u.permissions?.canManageReps) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'غير مصرح بإنشاء طلب تحويل أصناف' });
    }
    const headerIdem = req.get('idempotency-key');
    const rawBodyIdem = req.body?.idempotencyKey;
    const idemKey = (typeof headerIdem === 'string' && headerIdem.trim())
      ? headerIdem.trim()
      : (typeof rawBodyIdem === 'string' ? rawBodyIdem.trim() : '');
    const request = await createRepItemTransfer(req.body || {}, u, idemKey);
    res.status(request?.deduplicated ? 200 : 201).json({ ok: true, request });
  })
);

router.post(
  '/rep-item-transfers/:id/status',
  asyncHandler(async (req, res) => {
    const headerIdem = req.get('idempotency-key');
    const rawBodyIdem = req.body?.idempotencyKey;
    const idemKey = (typeof headerIdem === 'string' && headerIdem.trim())
      ? headerIdem.trim()
      : (typeof rawBodyIdem === 'string' ? rawBodyIdem.trim() : '');
    const result = await updateRepItemTransferStatus(req.params.id, req.body || {}, req.auth.user, idemKey);
    res.json({ ok: true, ...result });
  })
);

router.get(
  '/rep-item-transfers/report',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (
      u.role !== 'representative' &&
      u.role !== 'admin' &&
      u.role !== 'manager' &&
      !u.permissions?.canManageReps &&
      !u.permissions?.canManageTransfers &&
      !u.permissions?.canManageInventory &&
      !u.permissions?.canManageSales &&
      !u.permissions?.canManageAccounts &&
      !u.permissions?.canViewReports
    ) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية عرض تقرير أوامر التحويل' });
    }
    const report = await getTransferOrdersIntegratedReport(
      {
        representativeId: typeof req.query.representativeId === 'string' ? req.query.representativeId : undefined,
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        lifecycleStatus: typeof req.query.lifecycleStatus === 'string' ? req.query.lifecycleStatus : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
      },
      u
    );
    res.json({ ok: true, ...report });
  })
);

router.get(
  '/rep-item-transfers/:id/ledger',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (
      u.role !== 'representative' &&
      u.role !== 'admin' &&
      !u.permissions?.canManageReps &&
      !u.permissions?.canManageTransfers &&
      !u.permissions?.canManageInventory &&
      !u.permissions?.canManageSales &&
      !u.permissions?.canManageAccounts &&
      !u.permissions?.canViewReports
    ) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية عرض دفتر أمر التحويل' });
    }
    const ledger = await getTransferOrderLedger(req.params.id, u);
    res.json({ ok: true, ledger });
  })
);

router.get(
  '/rep-item-transfers/:id/ledger/page',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (
      u.role !== 'representative' &&
      u.role !== 'admin' &&
      !u.permissions?.canManageReps &&
      !u.permissions?.canManageTransfers &&
      !u.permissions?.canManageInventory &&
      !u.permissions?.canManageSales &&
      !u.permissions?.canManageAccounts &&
      !u.permissions?.canViewReports
    ) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية عرض دفتر أمر التحويل' });
    }
    const q = req.query || {};
    const section = String(q.section || 'timeline').trim();
    const allowedSections = new Set([
      'items',
      'invoices',
      'payments',
      'expenses',
      'returns',
      'custody',
      'transactions',
      'timeline',
    ]);
    if (!allowedSections.has(section)) {
      return res.status(400).json({ ok: false, code: 'INVALID_SECTION', error: 'قسم الدفتر غير صالح' });
    }

    const parsed = parsePaginationQuery(q, { defaultLimit: DEFAULT_PAGE_SIZE });
    const ledger = await getTransferOrderLedger(req.params.id, u);

    let rows = [];
    if (section === 'items') {
      rows = Array.isArray(ledger.transfer?.items) ? ledger.transfer.items : [];
    } else if (section === 'invoices') {
      rows = Array.isArray(ledger.invoices) ? ledger.invoices : [];
    } else if (section === 'payments') {
      rows = [
        ...(ledger.invoicePayments || []).map((p) => ({ ...p, _kind: 'pay' })),
        ...(ledger.orderAdvancePayments || []).map((p) => ({ ...p, _kind: 'adv' })),
        ...(ledger.repTransfers || []).map((p) => ({ ...p, _kind: 'rt' })),
        ...(ledger.treasuryTransfers || []).map((p) => ({ ...p, _kind: 'tt' })),
        ...(ledger.custodyLedger || []).map((p) => ({ ...p, _kind: 'cl' })),
      ];
    } else if (section === 'expenses') {
      rows = [
        ...(ledger.expenses || []).map((e) => ({ ...e, _kind: 'ex' })),
        ...(ledger.custodyExpenses || []).map((e) => ({ ...e, _kind: 'ce' })),
      ];
    } else if (section === 'returns') {
      rows = [
        ...(ledger.returns || []).map((r) => ({ ...r, _kind: 'ret' })),
        ...(ledger.salesReturnRequests || []).map((r) => ({ ...r, _kind: 'srr' })),
        ...(ledger.purchaseReturnRequests || []).map((r) => ({ ...r, _kind: 'prr' })),
        ...(ledger.custodyReturnRequests || []).map((r) => ({ ...r, _kind: 'crr' })),
      ];
    } else if (section === 'custody') {
      rows = [
        ...(ledger.custodyOperations || []).map((c) => ({ ...c, _kind: 'cop' })),
        ...(ledger.custodySettlements || []).map((c) => ({ ...c, _kind: 'cst' })),
      ];
    } else if (section === 'transactions') {
      rows = Array.isArray(ledger.financialTransactions) ? ledger.financialTransactions : [];
    } else {
      rows = Array.isArray(ledger.timeline) ? ledger.timeline : [];
    }

    if (parsed.dateFrom) {
      rows = rows.filter((r) => String(r?.date || r?.entryDate || r?.expenseDate || r?.createdAt || '').slice(0, 10) >= parsed.dateFrom);
    }
    if (parsed.dateTo) {
      rows = rows.filter((r) => String(r?.date || r?.entryDate || r?.expenseDate || r?.createdAt || '').slice(0, 10) <= parsed.dateTo);
    }
    if (parsed.search) {
      const needle = parsed.search.toLowerCase();
      rows = rows.filter((r) => {
        try {
          return JSON.stringify(r).toLowerCase().includes(needle);
        } catch {
          return false;
        }
      });
    }

    const pageResult = paginateArrayDeterministically({
      entity: `transfer_ledger_${section}`,
      rows,
      limit: parsed.limit,
      page: parsed.page,
      cursor: parsed.cursor,
      sortDir: parsed.sortDir,
      getSortValue: (r) =>
        r?.createdAt || r?.date || r?.entryDate || r?.expenseDate || r?.productName || r?.id || '',
      getId: (r) => String(r?.id ?? r?.productId ?? r?.docId ?? r?.entryNumber ?? ''),
    });

    res.json({
      ...pageResult,
      section,
      summary: ledger.summary || {},
    });
  })
);

router.get(
  '/rep-settlements/pending-summary',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    const summary = await getPendingRepOperationsSummary(
      {
        representativeId: typeof req.query.representativeId === 'string' ? req.query.representativeId : undefined,
        transferOrderId: typeof req.query.transferOrderId === 'string' ? req.query.transferOrderId : undefined,
      },
      u
    );
    res.json({ ok: true, summary });
  })
);

router.post(
  '/rep-settlements/send-all',
  asyncHandler(async (req, res) => {
    const idemKey = String(req.get('idempotency-key') || req.body?.idempotencyKey || '').trim();
    const result = await sendAllPendingRepOperations(req.body || {}, req.auth.user, idemKey);
    res.status(result.deduplicated ? 200 : 201).json({ ok: true, ...result });
  })
);

router.get(
  '/rep-settlements',
  asyncHandler(async (req, res) => {
    const batches = await listRepSettlementBatches(
      {
        representativeId: typeof req.query.representativeId === 'string' ? req.query.representativeId : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
      },
      req.auth.user
    );
    res.json({ ok: true, batches });
  })
);

router.get(
  '/rep-settlements/:id',
  asyncHandler(async (req, res) => {
    const batch = await getRepSettlementBatchDetails(req.params.id, req.auth.user);
    res.json({ ok: true, batch });
  })
);

router.post(
  '/rep-settlements/:id/review',
  asyncHandler(async (req, res) => {
    const result = await markSettlementBatchReviewed(req.params.id, req.body || {}, req.auth.user);
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/rep-settlements/:id/settle',
  asyncHandler(async (req, res) => {
    const idemKey = String(req.get('idempotency-key') || req.body?.idempotencyKey || '').trim();
    const result = await receiveAndSettleBatch(req.params.id, req.body || {}, req.auth.user, idemKey);
    res.json({ ok: true, ...result });
  })
);

router.get(
  '/rep-account-statement',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (
      u.role !== 'representative' &&
      u.role !== 'admin' &&
      !u.permissions?.canManageReps &&
      !u.permissions?.canManageTransfers &&
      !u.permissions?.canManageInventory &&
      !u.permissions?.canManageAccounts &&
      !u.permissions?.canViewReports
    ) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية عرض كشف حساب المندوب الموحد' });
    }
    const repIdParam =
      typeof req.query.repId === 'string' && req.query.repId.trim()
        ? req.query.repId.trim()
        : typeof req.query.representativeId === 'string' && req.query.representativeId.trim()
        ? req.query.representativeId.trim()
        : undefined;
    const statement = await getUnifiedRepAccountStatement(
      repIdParam,
      {
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        transferNumber: typeof req.query.transferNumber === 'string' ? req.query.transferNumber : undefined,
      },
      u
    );
    res.json({ ok: true, statement });
  })
);

router.get(
  '/rep-account-statement/page',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (
      u.role !== 'representative' &&
      u.role !== 'admin' &&
      !u.permissions?.canManageReps &&
      !u.permissions?.canManageTransfers &&
      !u.permissions?.canManageInventory &&
      !u.permissions?.canManageAccounts &&
      !u.permissions?.canViewReports
    ) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية عرض كشف حساب المندوب الموحد' });
    }
    const q = req.query || {};
    const section = String(q.section || 'goods_ledger').trim();
    if (section !== 'goods_ledger' && section !== 'financial_entries') {
      return res.status(400).json({ ok: false, code: 'INVALID_SECTION', error: 'قسم كشف الحساب غير صالح' });
    }

    const repIdParam =
      typeof q.repId === 'string' && q.repId.trim()
        ? q.repId.trim()
        : typeof q.representativeId === 'string' && q.representativeId.trim()
        ? q.representativeId.trim()
        : undefined;

    const parsed = parsePaginationQuery(q, { defaultLimit: DEFAULT_PAGE_SIZE });
    const statement = await getUnifiedRepAccountStatement(
      repIdParam,
      {
        dateFrom: parsed.dateFrom || (typeof q.dateFrom === 'string' ? q.dateFrom : undefined),
        dateTo: parsed.dateTo || (typeof q.dateTo === 'string' ? q.dateTo : undefined),
        search: parsed.search || (typeof q.search === 'string' ? q.search : undefined),
        transferNumber: typeof q.transferNumber === 'string' ? q.transferNumber : undefined,
      },
      u
    );

    const rows =
      section === 'goods_ledger'
        ? (Array.isArray(statement.goodsCustody?.ledger) ? statement.goodsCustody.ledger : [])
        : (Array.isArray(statement.financialCustody?.entries) ? statement.financialCustody.entries : []);

    const pageResult = paginateArrayDeterministically({
      entity: `rep_statement_${section}`,
      rows,
      limit: parsed.limit,
      page: parsed.page,
      cursor: parsed.cursor,
      sortDir: parsed.sortDir,
      getSortValue: (r) => r?.createdAt || r?.entryDate || r?.date || r?.docDate || r?.id || '',
      getId: (r) => String(r?.id ?? r?.entryNumber ?? r?.docNumber ?? ''),
    });

    res.json({
      ...pageResult,
      section,
      summary:
        section === 'goods_ledger'
          ? (statement.goodsCustody?.totals || {})
          : (statement.financialCustody?.summary || {}),
      reconciliation: statement.reconciliation || null,
    });
  })
);

router.post(
  '/categories/:id/rename',
  requirePermission('canManageInventory'),
  asyncHandler(async (req, res) => {
    const category = await renameCategoryGlobal(req.params.id, req.body?.name, req.auth.user);
    res.json({ ok: true, category });
  })
);

router.post(
  '/rep-custody/deliver',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (
      u.role !== 'representative' &&
      u.role !== 'admin' &&
      !u.permissions?.canManageTransfers &&
      !u.permissions?.canManageReps &&
      !u.permissions?.canManageInventory
    ) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية تسجيل التسليم من العهدة' });
    }
    const idempotencyKey = req.get('Idempotency-Key') || req.body?.idempotencyKey || '';
    const result = await recordRepCustodyDelivery(req.body || {}, u, idempotencyKey);
    res.status(result.deduplicated ? 200 : 201).json({ ok: true, ...result });
  })
);

router.post(
  '/rep-custody/return',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (
      u.role !== 'representative' &&
      u.role !== 'admin' &&
      !u.permissions?.canManageTransfers &&
      !u.permissions?.canManageReps &&
      !u.permissions?.canManageInventory
    ) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية إرجاع عهدة المندوب للمخزن' });
    }
    const idempotencyKey = req.get('Idempotency-Key') || req.body?.idempotencyKey || '';
    const result = await recordRepCustodyReturn(req.body || {}, u, idempotencyKey);
    res.status(result.deduplicated ? 200 : 201).json({ ok: true, ...result });
  })
);

router.post(
  '/rep-custody/adjust',
  asyncHandler(async (req, res) => {
    const idempotencyKey = req.get('Idempotency-Key') || req.body?.idempotencyKey || '';
    const result = await recordRepCustodyAdjustment(req.body || {}, req.auth.user, idempotencyKey);
    res.status(result.deduplicated ? 200 : 201).json({
      ok: true,
      operation: result.operation,
      deduplicated: Boolean(result.deduplicated),
    });
  })
);

router.get(
  '/rep-custody/statement',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (
      u.role !== 'representative' &&
      u.role !== 'admin' &&
      !u.permissions?.canManageReps &&
      !u.permissions?.canManageTransfers &&
      !u.permissions?.canManageInventory &&
      !u.permissions?.canViewReports
    ) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية عرض كشف عهدة المندوب' });
    }
    const statement = await getRepCustodyStatement(
      typeof req.query.repId === 'string' ? req.query.repId : undefined,
      {
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
      },
      u
    );
    res.json({ ok: true, statement });
  })
);

router.get(
  '/rep-custody/return-requests',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (
      u.role !== 'representative' &&
      u.role !== 'admin' &&
      !u.permissions?.canManageReps &&
      !u.permissions?.canManageTransfers &&
      !u.permissions?.canManageInventory &&
      !u.permissions?.canViewReports
    ) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية عرض طلبات إرجاع البضاعة' });
    }
    const requests = await listRepCustodyReturnRequests(u, {
      representativeId: typeof req.query.representativeId === 'string' ? req.query.representativeId : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
      dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
    });
    res.json({ ok: true, requests });
  })
);

router.post(
  '/rep-custody/return-requests',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (
      u.role !== 'representative' &&
      u.role !== 'admin' &&
      !u.permissions?.canManageReps &&
      !u.permissions?.canManageTransfers &&
      !u.permissions?.canManageInventory
    ) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية إنشاء طلب إرجاع بضاعة' });
    }
    const idempotencyKey = req.get('Idempotency-Key') || req.body?.idempotencyKey || '';
    const result = await createRepCustodyReturnRequest(req.body || {}, u, idempotencyKey);
    res.status(result.deduplicated ? 200 : 201).json({ ok: true, ...result });
  })
);

router.post(
  '/rep-custody/return-requests/:id/approve',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (u.role === 'representative' || u.role === 'customer') {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'اعتماد طلبات إرجاع العهدة متاح للإدارة فقط' });
    }
    if (
      u.role !== 'admin' &&
      !u.permissions?.canApprove &&
      !u.permissions?.canManageReps &&
      !u.permissions?.canManageTransfers &&
      !u.permissions?.canManageInventory
    ) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية اعتماد طلب إرجاع البضاعة' });
    }
    const idempotencyKey = req.get('Idempotency-Key') || req.body?.idempotencyKey || '';
    const result = await approveRepCustodyReturnRequest(req.params.id, req.body || {}, u, idempotencyKey);
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/rep-custody/return-requests/:id/reject',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (u.role === 'representative' || u.role === 'customer') {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'رفض طلبات إرجاع العهدة متاح للإدارة فقط' });
    }
    if (u.role !== 'admin' && !u.permissions?.canManageReps && !u.permissions?.canManageTransfers && !u.permissions?.canManageInventory) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية رفض طلب إرجاع البضاعة' });
    }
    const result = await rejectRepCustodyReturnRequest(req.params.id, req.body || {}, u);
    res.json({ ok: true, ...result });
  })
);

router.get(
  '/suppliers/:id/price-history',
  requireAnyPermission('canManageAccounts', 'canManagePurchases', 'canCreatePurchase', 'canViewReports'),
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (u.role === 'representative' && !u.permissions?.canCreatePurchase && !u.permissions?.canManagePurchases) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_REP_SUPPLIER_PRICES', error: 'غير مصرح بعرض أسعار الموردين' });
    }
    const productId = typeof req.query.productId === 'string' ? req.query.productId : '';
    const history = await getSupplierProductPriceHistory(req.params.id, productId);
    res.json({ ok: true, history, priceHistory: history });
  })
);

router.get(
  '/item-movement-report',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (u.role !== 'admin' && !u.permissions?.canViewReports && !u.permissions?.canManageInventory) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية عرض تقرير حركة الصنف' });
    }
    const report = await getItemMovementReport(
      {
        productId: typeof req.query.productId === 'string' ? req.query.productId : undefined,
        warehouseId: typeof req.query.warehouseId === 'string' ? req.query.warehouseId : undefined,
        movementType: typeof req.query.movementType === 'string' ? req.query.movementType : undefined,
        representativeId: typeof req.query.representativeId === 'string' ? req.query.representativeId : undefined,
        class1: typeof req.query.class1 === 'string' ? req.query.class1 : undefined,
        class2: typeof req.query.class2 === 'string' ? req.query.class2 : undefined,
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
      },
      u
    );
    res.json({ ok: true, report });
  })
);

export default router;
