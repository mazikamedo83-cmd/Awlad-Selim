import { Router } from 'express';
import { requireAuth, asyncHandler } from '../middleware/auth.js';
import { hasGranularPermission } from '../utils/permissions.js';
import { AppError } from '../utils/errors.js';
import {
  listTreasuryAccounts,
  createTreasuryAccount,
  updateTreasuryAccount,
  setTreasuryAccountStatus,
  setPrimaryTreasuryAccount,
  archiveTreasuryAccount,
  deleteTreasuryAccount,
  listTreasuryTransfers,
  createTreasuryTransfer,
  sendTreasuryTransfer,
  approveTreasuryTransfer,
  confirmTreasuryTransferReceipt,
  rejectTreasuryTransfer,
  cancelTreasuryTransfer,
  recordCustodyHandover,
  recordCustodyDeposit,
  recordCustodyCustomerCollection,
  listCustodyExpenses,
  createCustodyExpense,
  approveCustodyExpense,
  rejectCustodyExpense,
  listCustodySettlements,
  createCustodySettlement,
  approveCustodySettlement,
  rejectCustodySettlement,
  getRepFinancialCustodyStatement,
  listMoneyMovements,
  listReconciliations,
  createReconciliation,
  reviewReconciliation,
  getTreasuryReports,
  getLegacyInTransitReview,
  settleLegacyInTransitBalance,
  syncTreasuryBatchOperations,
} from '../db/stores/treasuryStore.js';
import { getUnifiedRepAccountStatement } from '../db/stores/transferLedgerStore.js';

const router = Router();

router.use(requireAuth);

function requireStaffOrRep(req, _res, next) {
  if (!req.auth?.user || req.auth.user.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بالوصول إلى نظام الخزائن والعهد', 'FORBIDDEN');
  }
  return next();
}

router.use(requireStaffOrRep);

// Representative financial mutations must be part of the explicit Send & Receive batch.
// The only direct treasury mutation retained for representatives is confirming receipt
// of an incoming admin-created transfer; outgoing balances/collections/expenses are
// staged locally and reach the server through the manual batch endpoint.
router.use((req, _res, next) => {
  if (req.auth?.user?.role !== 'representative') return next();
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

  const isManualBatchDispatch = req.method === 'POST' && req.path === '/sync/batch';
  const transferPathParts = String(req.path || '').split('/').filter(Boolean);
  const isIncomingTransferReceipt =
    req.method === 'POST' &&
    transferPathParts.length === 3 &&
    transferPathParts[0] === 'transfers' &&
    transferPathParts[2] === 'confirm-receipt';

  if (isManualBatchDispatch || isIncomingTransferReceipt) return next();

  throw new AppError(
    409,
    'لا يمكن إرسال أو تسجيل حركة مالية مباشرة. احفظ الحركة محليًا ثم أرسل كل العمليات من شاشة الإرسال والاستلام اليدوي.',
    'MANUAL_DISPATCH_REQUIRED'
  );
});

function getIdemKey(req) {
  const raw = req.get('Idempotency-Key') || req.get('X-Idempotency-Key') || req.body?.idempotencyKey || '';
  return String(raw || '').trim() || null;
}

// ---------- Accounts & Cashboxes ----------
router.get(
  '/accounts',
  asyncHandler(async (req, res) => {
    const actor = req.auth.user;
    if (
      actor.role !== 'admin' &&
      actor.role !== 'representative' &&
      !hasGranularPermission(actor, 'canViewCashboxes') &&
      !hasGranularPermission(actor, 'canViewAllCashboxes') &&
      !hasGranularPermission(actor, 'canViewTreasuryReports')
    ) {
      throw new AppError(403, 'غير مصرح لك بمشاهدة الخزائن والحسابات البنكية', 'FORBIDDEN');
    }
    const accounts = await listTreasuryAccounts(actor, {
      includeSystem: req.query.includeSystem === 'true',
      includeLegacyInTransit: req.query.includeLegacyInTransit === 'true',
      includeSuspended: req.query.includeSuspended !== 'false',
      includeArchived: req.query.includeArchived !== 'false',
      subtype: typeof req.query.subtype === 'string' ? req.query.subtype : '',
    });
    res.json({ ok: true, accounts });
  })
);

router.get(
  '/legacy-in-transit',
  asyncHandler(async (req, res) => {
    const review = await getLegacyInTransitReview(req.auth.user);
    res.json({ ok: true, review });
  })
);

router.post(
  '/legacy-in-transit/settle',
  asyncHandler(async (req, res) => {
    const result = await settleLegacyInTransitBalance(req.body || {}, req.auth.user, {
      idempotencyKey: getIdemKey(req),
    });
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/accounts',
  asyncHandler(async (req, res) => {
    const account = await createTreasuryAccount(req.body || {}, req.auth.user);
    res.status(201).json({ ok: true, account });
  })
);

router.put(
  '/accounts/:id',
  asyncHandler(async (req, res) => {
    const account = await updateTreasuryAccount(req.params.id, req.body || {}, req.auth.user);
    res.json({ ok: true, account });
  })
);

router.patch(
  '/accounts/:id/status',
  asyncHandler(async (req, res) => {
    const account = await setTreasuryAccountStatus(req.params.id, req.body?.status, req.auth.user);
    res.json({ ok: true, account });
  })
);

router.post(
  '/accounts/:id/set-primary',
  asyncHandler(async (req, res) => {
    const account = await setPrimaryTreasuryAccount(req.params.id, req.auth.user);
    res.json({ ok: true, account });
  })
);

router.post(
  '/accounts/:id/archive',
  asyncHandler(async (req, res) => {
    const result = await archiveTreasuryAccount(req.params.id, req.auth.user, req.body?.reason || '');
    res.json({ ok: true, ...result });
  })
);

router.delete(
  '/accounts/:id',
  asyncHandler(async (req, res) => {
    const result = await deleteTreasuryAccount(req.params.id, req.auth.user);
    res.json({ ok: true, ...result });
  })
);

// ---------- Financial Transfers ----------
router.get(
  '/transfers',
  asyncHandler(async (req, res) => {
    const transfers = await listTreasuryTransfers(req.auth.user, {
      status: typeof req.query.status === 'string' ? req.query.status : '',
      transferType: typeof req.query.transferType === 'string' ? req.query.transferType : '',
      dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : '',
      dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : '',
      cashboxId: typeof req.query.cashboxId === 'string' ? req.query.cashboxId : '',
      representativeId: typeof req.query.representativeId === 'string' ? req.query.representativeId : '',
      search: typeof req.query.search === 'string' ? req.query.search : '',
    });
    res.json({ ok: true, transfers });
  })
);

router.post(
  '/transfers',
  asyncHandler(async (req, res) => {
    const transfer = await createTreasuryTransfer(req.body || {}, req.auth.user, { idempotencyKey: getIdemKey(req) });
    res.status(201).json({ ok: true, transfer });
  })
);

router.post(
  '/transfers/:id/send',
  asyncHandler(async (req, res) => {
    const transfer = await sendTreasuryTransfer(req.params.id, req.auth.user, req.body?.note || '');
    res.json({ ok: true, transfer });
  })
);

router.post(
  '/transfers/:id/approve',
  asyncHandler(async (req, res) => {
    const transfer = await approveTreasuryTransfer(req.params.id, req.auth.user, req.body?.note || '');
    res.json({ ok: true, transfer });
  })
);

router.post(
  '/transfers/:id/confirm-receipt',
  asyncHandler(async (req, res) => {
    const transfer = await confirmTreasuryTransferReceipt(req.params.id, req.auth.user, req.body?.note || '');
    res.json({ ok: true, transfer });
  })
);

router.post(
  '/transfers/:id/reject',
  asyncHandler(async (req, res) => {
    const transfer = await rejectTreasuryTransfer(req.params.id, req.auth.user, req.body?.reason || '');
    res.json({ ok: true, transfer });
  })
);

router.post(
  '/transfers/:id/cancel',
  asyncHandler(async (req, res) => {
    const transfer = await cancelTreasuryTransfer(req.params.id, req.auth.user, req.body?.reason || '');
    res.json({ ok: true, transfer });
  })
);

// ---------- Rep Financial Custody ----------
router.post(
  '/custody/handovers',
  asyncHandler(async (req, res) => {
    const transfer = await recordCustodyHandover(req.body || {}, req.auth.user, { idempotencyKey: getIdemKey(req) });
    res.status(201).json({ ok: true, transfer });
  })
);

router.post(
  '/custody/deposits',
  asyncHandler(async (req, res) => {
    const transfer = await recordCustodyDeposit(req.body || {}, req.auth.user, { idempotencyKey: getIdemKey(req) });
    res.status(201).json({ ok: true, transfer });
  })
);

router.post(
  '/custody/collections',
  asyncHandler(async (req, res) => {
    const result = await recordCustodyCustomerCollection(req.body || {}, req.auth.user, { idempotencyKey: getIdemKey(req) });
    res.status(201).json({ ok: true, ...result });
  })
);

router.get(
  '/custody/expenses',
  asyncHandler(async (req, res) => {
    const expenses = await listCustodyExpenses(req.auth.user, {
      representativeId: typeof req.query.representativeId === 'string' ? req.query.representativeId : '',
      status: typeof req.query.status === 'string' ? req.query.status : '',
    });
    res.json({ ok: true, expenses });
  })
);

router.post(
  '/custody/expenses',
  asyncHandler(async (req, res) => {
    const expense = await createCustodyExpense(req.body || {}, req.auth.user, { idempotencyKey: getIdemKey(req) });
    res.status(201).json({ ok: true, expense });
  })
);

router.post(
  '/custody/expenses/:id/approve',
  asyncHandler(async (req, res) => {
    const expense = await approveCustodyExpense(req.params.id, req.auth.user);
    res.json({ ok: true, expense });
  })
);

router.post(
  '/custody/expenses/:id/reject',
  asyncHandler(async (req, res) => {
    const expense = await rejectCustodyExpense(req.params.id, req.auth.user, req.body?.reason || '');
    res.json({ ok: true, expense });
  })
);

router.get(
  '/custody/settlements',
  asyncHandler(async (req, res) => {
    const settlements = await listCustodySettlements(req.auth.user, {
      representativeId: typeof req.query.representativeId === 'string' ? req.query.representativeId : '',
      status: typeof req.query.status === 'string' ? req.query.status : '',
    });
    res.json({ ok: true, settlements });
  })
);

router.post(
  '/custody/settlements',
  asyncHandler(async (req, res) => {
    const settlement = await createCustodySettlement(req.body || {}, req.auth.user, { idempotencyKey: getIdemKey(req) });
    res.status(201).json({ ok: true, settlement });
  })
);

router.post(
  '/custody/settlements/:id/approve',
  asyncHandler(async (req, res) => {
    const settlement = await approveCustodySettlement(req.params.id, req.auth.user);
    res.json({ ok: true, settlement });
  })
);

router.post(
  '/custody/settlements/:id/reject',
  asyncHandler(async (req, res) => {
    const settlement = await rejectCustodySettlement(req.params.id, req.auth.user, req.body?.reason || '');
    res.json({ ok: true, settlement });
  })
);

router.get(
  '/custody/statement',
  asyncHandler(async (req, res) => {
    const statement = await getRepFinancialCustodyStatement(req.auth.user, {
      representativeId: typeof req.query.representativeId === 'string' ? req.query.representativeId : '',
      dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : '',
      dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : '',
      entryType: typeof req.query.entryType === 'string' ? req.query.entryType : '',
      status: typeof req.query.status === 'string' ? req.query.status : '',
      invoiceNumber: typeof req.query.invoiceNumber === 'string' ? req.query.invoiceNumber : '',
      transferNumber: typeof req.query.transferNumber === 'string' ? req.query.transferNumber : '',
    });
    res.json({ ok: true, statement });
  })
);

router.get(
  '/custody/unified-statement',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (
      u.role !== 'representative' &&
      u.role !== 'admin' &&
      !u.permissions?.canManageReps &&
      !u.permissions?.canManageTransfers &&
      !u.permissions?.canManageInventory &&
      !u.permissions?.canManageAccounts &&
      !u.permissions?.canViewReports &&
      !hasGranularPermission(u, 'canViewTreasuryReports')
    ) {
      throw new AppError(403, 'ليس لديك صلاحية عرض كشف حساب المندوب الموحد', 'FORBIDDEN');
    }
    const repIdParam =
      typeof req.query.representativeId === 'string' && req.query.representativeId.trim()
        ? req.query.representativeId.trim()
        : typeof req.query.repId === 'string' && req.query.repId.trim()
        ? req.query.repId.trim()
        : undefined;
    const statement = await getUnifiedRepAccountStatement(
      repIdParam,
      {
        dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : '',
        dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : '',
        search: typeof req.query.search === 'string' ? req.query.search : '',
        transferNumber: typeof req.query.transferNumber === 'string' ? req.query.transferNumber : '',
      },
      u
    );
    res.json({ ok: true, statement });
  })
);

// ---------- Money Movements, Reconciliations, Reports, Sync ----------
router.get(
  '/movements',
  asyncHandler(async (req, res) => {
    const movements = await listMoneyMovements(req.auth.user, {
      dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : '',
      dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : '',
      cashboxId: typeof req.query.cashboxId === 'string' ? req.query.cashboxId : '',
      representativeId: typeof req.query.representativeId === 'string' ? req.query.representativeId : '',
      entryType: typeof req.query.entryType === 'string' ? req.query.entryType : '',
      linkedRepTransferId: typeof req.query.linkedRepTransferId === 'string' ? req.query.linkedRepTransferId : '',
      linkedRepTransferNumber: typeof req.query.linkedRepTransferNumber === 'string' ? req.query.linkedRepTransferNumber : '',
      search: typeof req.query.search === 'string' ? req.query.search : '',
    });
    res.json({ ok: true, movements });
  })
);

router.get(
  '/reconciliations',
  asyncHandler(async (req, res) => {
    const reconciliations = await listReconciliations(req.auth.user, {
      cashboxId: typeof req.query.cashboxId === 'string' ? req.query.cashboxId : '',
    });
    res.json({ ok: true, reconciliations });
  })
);

router.post(
  '/reconciliations',
  asyncHandler(async (req, res) => {
    const reconciliation = await createReconciliation(req.body || {}, req.auth.user);
    res.status(201).json({ ok: true, reconciliation });
  })
);

router.patch(
  '/reconciliations/:id/review',
  asyncHandler(async (req, res) => {
    const reconciliation = await reviewReconciliation(req.params.id, req.auth.user, req.body?.status || 'reviewed');
    res.json({ ok: true, reconciliation });
  })
);

router.get(
  '/reports',
  asyncHandler(async (req, res) => {
    const reports = await getTreasuryReports(req.auth.user, {
      dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : '',
      dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : '',
    });
    res.json({ ok: true, reports });
  })
);

router.post(
  '/sync/batch',
  asyncHandler(async (req, res) => {
    const result = await syncTreasuryBatchOperations(req.body?.operations || [], req.auth.user);
    res.json({ ok: true, ...result });
  })
);

export default router;
