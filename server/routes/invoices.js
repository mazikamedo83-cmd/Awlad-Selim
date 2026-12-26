import { Router } from 'express';
import {
  listInvoices,
  getInvoiceById,
  recordInvoicePrint,
  createSalesInvoice,
  createPurchaseInvoice,
  sendPurchaseInvoice,
  receivePurchaseInvoice,
  rejectPurchaseInvoice,
  createSalesQuote,
  convertQuoteToInvoice,
  confirmDraftInvoice,
  markInvoiceReviewed,
  editSalesInvoice,
  editPurchaseInvoice,
  deleteDraftPurchaseInvoice,
  editInvoice,
  cancelInvoice,
  addInvoicePayment,
  createInvoiceReturn,
  listPurchaseReturnRequests,
  createPurchaseReturnRequest,
  approvePurchaseReturnRequest,
  rejectPurchaseReturnRequest,
  listSalesReturnRequests,
  createSalesReturnRequest,
  approveSalesReturnRequest,
  rejectSalesReturnRequest,
} from '../db/stores/invoicesStore.js';
import { getCustomerById, getCustomerStatementData, getRepresentativeByUserId, getSystemSettingsSafe } from '../db/stores/catalogStore.js';
import { assertRepCanAccessCustomer } from '../db/stores/routesStore.js';
import { listPurchaseReceivers } from '../db/stores/inventoryAdminStore.js';
import { hasGranularPerm, hasGranularPermission } from '../db/stores/mode.js';
import {
  requireAuth,
  requireStaff,
  requirePermission,
  requireAnyPermission,
  asyncHandler,
} from '../middleware/auth.js';
import { AppError, redactInvoiceForCustomer } from '../utils/errors.js';

const router = Router();

async function ensureRepCanAccessCustomerId(req, rawCustomerId) {
  if (req.auth?.user?.role !== 'representative') return;
  const customerId = String(rawCustomerId || '').trim();
  if (!customerId) return;
  const customer = await getCustomerById(customerId);
  if (!customer) return; // Let store handle missing-customer errors consistently
  const rep = req.auth.representativeProfile || (await getRepresentativeByUserId(req.auth.user.id));
  await assertRepCanAccessCustomer(customer, req.auth.user, rep);
}

router.use(requireAuth);

 // Representatives stage business transactions locally and dispatch them only
 // through the explicit Send & Receive batch. Keep incoming purchase receipt
 // decisions available as the manual receive step.
 router.use((req, _res, next) => {
   if (req.auth?.user?.role !== 'representative') return next();
   if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const invoicePathParts = String(req.path || '').split('/').filter(Boolean);
  const isIncomingPurchaseReceipt =
    req.method === 'POST' &&
    invoicePathParts.length === 3 &&
    invoicePathParts[0] === 'purchase' &&
    ['receive', 'reject'].includes(invoicePathParts[2]);
 
   if (isIncomingPurchaseReceipt) return next();
   throw new AppError(
     409,
     'لا يمكن تسجيل العملية مباشرة. احفظها محليًا ثم أرسل كل العمليات من شاشة الإرسال والاستلام اليدوي.',
     'MANUAL_DISPATCH_REQUIRED'
   );
 });

// Customer self-only invoices & returns endpoint
router.get(
  '/my',
  asyncHandler(async (req, res) => {
    if (req.auth.user.role !== 'customer') {
      throw new AppError(403, 'هذه النقطة مخصصة لحسابات العملاء فقط', 'CUSTOMER_ONLY');
    }
    const settings = await getSystemSettingsSafe();
    if (settings.mobileConfig?.enableCustomerApp === false) {
      throw new AppError(403, 'تطبيق العملاء متوقف حاليًا من إعدادات الإدارة', 'CUSTOMER_APP_DISABLED');
    }
    const cust = req.auth.customerProfile;
    if (!cust) {
      return res.json({ ok: true, invoices: [], returns: [], mobileConfig: settings.mobileConfig });
    }
    const statement = await getCustomerStatementData(cust.id, {
      allowPriceView: settings.mobileConfig?.allowCustomerPriceView !== false,
      actor: req.auth.user,
    });
    res.json({
      ok: true,
      invoices: statement.invoices,
      returns: statement.returns,
      summary: statement.summary,
      mobileConfig: settings.mobileConfig,
    });
  })
);

router.get(
  '/',
  requireStaff,
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (
      u.role !== 'admin' &&
      !hasGranularPerm(u, 'canViewInvoices') &&
      !hasGranularPerm(u, 'canViewPurchaseInvoices') &&
      !hasGranularPerm(u, 'canViewQuotes') &&
      !u.permissions?.canView
    ) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_PERMISSION', error: 'ليس لديك صلاحية عرض الفواتير أو عروض الأسعار' });
    }
    const invoices = await listInvoices(u);
    res.json({ ok: true, invoices });
  })
);

router.get(
  '/purchase-receivers',
  requireStaff,
  requireAnyPermission('canCreatePurchase', 'canManagePurchases', 'canSend', 'canApprove'),
  asyncHandler(async (_req, res) => {
    const receivers = await listPurchaseReceivers();
    res.json({ ok: true, receivers });
  })
);

router.get(
  '/purchase-return-requests',
  requireStaff,
  requireAnyPermission('canCreatePurchase', 'canManagePurchases', 'canApprove'),
  asyncHandler(async (req, res) => {
    const requests = await listPurchaseReturnRequests(req.auth.user);
    res.json({ ok: true, requests });
  })
);

router.post(
  '/purchase-return-requests',
  requireStaff,
  requireAnyPermission('canCreatePurchase', 'canManagePurchases'),
  asyncHandler(async (req, res) => {
    const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || '';
    const request = await createPurchaseReturnRequest(req.body || {}, req.auth.user, idempotencyKey);
    res.status(201).json({ ok: true, request });
  })
);

router.post(
  '/purchase-return-requests/:id/approve',
  requireStaff,
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (u.role === 'representative') {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_APPROVE_RETURN_REQUEST',
        error: 'اعتماد طلبات مرتجع المشتريات مخصص للإدارة ومسؤولي المشتريات فقط',
      });
    }
    if (!hasGranularPerm(u, 'canApproveReturnRequests')) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_PERMISSION', error: 'ليس لديك صلاحية اعتماد طلبات المرتجع' });
    }
    const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || '';
    const result = await approvePurchaseReturnRequest(req.params.id, req.body || {}, u, idempotencyKey);
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/purchase-return-requests/:id/reject',
  requireStaff,
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (u.role === 'representative') {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_REJECT_RETURN_REQUEST',
        error: 'رفض طلبات مرتجع المشتريات مخصص للإدارة ومسؤولي المشتريات فقط',
      });
    }
    if (!hasGranularPerm(u, 'canApproveReturnRequests')) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_PERMISSION', error: 'ليس لديك صلاحية رفض طلبات المرتجع' });
    }
    const result = await rejectPurchaseReturnRequest(req.params.id, req.body || {}, u);
    res.json({ ok: true, ...result });
  })
);

router.get(
  '/sales-return-requests',
  requireStaff,
  requireAnyPermission('canManageSales', 'canApprove', 'canManageCashboxes', 'canManageAccounts'),
  asyncHandler(async (req, res) => {
    const requests = await listSalesReturnRequests(req.auth.user);
    res.json({ ok: true, requests });
  })
);

router.post(
  '/sales-return-requests',
  requireStaff,
  requireAnyPermission('canManageSales'),
  asyncHandler(async (req, res) => {
    if (!req.body?.isRepPurchase) {
      await ensureRepCanAccessCustomerId(req, req.body?.customerId || req.body?.partyId);
    }
    const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || '';
    const request = await createSalesReturnRequest(req.body || {}, req.auth.user, idempotencyKey);
    res.status(201).json({ ok: true, request });
  })
);

router.post(
  '/sales-return-requests/:id/approve',
  requireStaff,
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (u.role === 'representative') {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_APPROVE_RETURN_REQUEST',
        error: 'اعتماد طلبات مرتجع المبيعات مخصص للإدارة ومسؤولي المبيعات والخزينة فقط',
      });
    }
    if (!hasGranularPerm(u, 'canApproveReturnRequests')) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_PERMISSION', error: 'ليس لديك صلاحية اعتماد طلبات المرتجع' });
    }
    const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || '';
    const result = await approveSalesReturnRequest(req.params.id, req.body || {}, u, idempotencyKey);
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/sales-return-requests/:id/reject',
  requireStaff,
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (u.role === 'representative') {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_REJECT_RETURN_REQUEST',
        error: 'رفض طلبات مرتجع المبيعات مخصص للإدارة ومسؤولي المبيعات والخزينة فقط',
      });
    }
    if (!hasGranularPerm(u, 'canApproveReturnRequests')) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_PERMISSION', error: 'ليس لديك صلاحية رفض طلبات المرتجع' });
    }
    const result = await rejectSalesReturnRequest(req.params.id, req.body || {}, u);
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/sales',
  requireStaff,
  asyncHandler(async (req, res) => {
    if (!hasGranularPermission(req.auth.user, 'canCreateInvoice', 'canManageSales')) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_CREATE_INVOICE',
        error: 'ليس لديك صلاحية إنشاء فاتورة مبيعات',
      });
    }
    if (!req.body?.isRepPurchase) {
      await ensureRepCanAccessCustomerId(req, req.body?.customerId);
    }
    const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || '';
    const invoice = await createSalesInvoice(req.body || {}, req.auth.user, idempotencyKey);
    res.status(201).json({ ok: true, invoice });
  })
);

router.post(
  '/purchase',
  requireStaff,
  requireAnyPermission('canManagePurchases', 'canCreatePurchase'),
  asyncHandler(async (req, res) => {
    const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || '';
    const invoice = await createPurchaseInvoice(req.body || {}, req.auth.user, idempotencyKey);
    res.status(201).json({ ok: true, invoice });
  })
);

router.post(
  '/purchase/:id/send',
  requireStaff,
  requireAnyPermission('canCreatePurchase', 'canManagePurchases', 'canSend'),
  asyncHandler(async (req, res) => {
    const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || '';
    const invoice = await sendPurchaseInvoice(req.params.id, req.body || {}, req.auth.user, idempotencyKey);
    res.json({ ok: true, invoice });
  })
);

router.post(
  '/purchase/:id/receive',
  requireStaff,
  requireAnyPermission('canManagePurchases', 'canApprove', 'canReceive'),
  asyncHandler(async (req, res) => {
    const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || '';
    const invoice = await receivePurchaseInvoice(req.params.id, req.body || {}, req.auth.user, idempotencyKey);
    res.json({ ok: true, invoice });
  })
);

router.post(
  '/purchase/:id/reject',
  requireStaff,
  requireAnyPermission('canManagePurchases', 'canApprove', 'canReceive'),
  asyncHandler(async (req, res) => {
    const invoice = await rejectPurchaseInvoice(req.params.id, req.body || {}, req.auth.user);
    res.json({ ok: true, invoice });
  })
);

router.post(
  '/quotes',
  requireStaff,
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (!hasGranularPerm(u, 'canCreateQuote')) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_CREATE_QUOTE',
        error: 'ليس لديك صلاحية إنشاء عروض أسعار',
      });
    }
    if (!req.body?.isRepPurchase) {
      await ensureRepCanAccessCustomerId(req, req.body?.customerId);
    }
    const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || '';
    const invoice = await createSalesQuote(req.body || {}, u, idempotencyKey);
    res.status(201).json({ ok: true, invoice });
  })
);

router.post(
  '/quotes/:id/convert',
  requireStaff,
  asyncHandler(async (req, res) => {
    const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || '';
    const invoice = await convertQuoteToInvoice(req.params.id, req.body || {}, req.auth.user, idempotencyKey);
    res.status(201).json({ ok: true, invoice });
  })
);

router.post(
  '/:id/confirm',
  requireStaff,
  asyncHandler(async (req, res) => {
    const invoice = await confirmDraftInvoice(req.params.id, req.auth.user, req.body || {});
    res.json({ ok: true, invoice });
  })
);

router.post(
  '/:id/mark-reviewed',
  requireStaff,
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (u.role !== 'admin' && !u.permissions?.canManageSales && !u.permissions?.canReviewRepInvoices && !u.permissions?.canApprove) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_REVIEW', error: 'ليس لديك صلاحية تأكيد مراجعة فواتير المناديب' });
    }
    const invoice = await markInvoiceReviewed(req.params.id, req.body || {}, u);
    res.json({ ok: true, invoice });
  })
);

router.put(
  '/purchase/:id',
  requireStaff,
  asyncHandler(async (req, res) => {
    const invoice = await editPurchaseInvoice(req.params.id, req.body || {}, req.auth.user);
    res.json({ ok: true, invoice });
  })
);

router.delete(
  '/purchase/:id',
  requireStaff,
  asyncHandler(async (req, res) => {
    const result = await deleteDraftPurchaseInvoice(req.params.id, req.auth.user);
    res.json(result);
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const isCustomer = req.auth.user.role === 'customer';
    const allowPriceView = isCustomer
      ? (await getSystemSettingsSafe()).mobileConfig?.allowCustomerPriceView !== false
      : true;
    const invoice = await getInvoiceById(req.params.id, req.auth.user, {
      customerProfile: req.auth.customerProfile || null,
      allowPriceView,
    });
    if (!isCustomer && req.query.copy === 'customer' && invoice.type === 'sales') {
      return res.json({ ok: true, invoice: redactInvoiceForCustomer(invoice, { allowPriceView: true }) });
    }
    res.json({ ok: true, invoice });
  })
);

router.post(
  '/:id/print',
  asyncHandler(async (req, res) => {
    const result = await recordInvoicePrint(req.params.id, req.auth.user, {
      customerProfile: req.auth.customerProfile || null,
    });
    res.json({ ok: true, ...result });
  })
);

router.put(
  '/:id',
  requireStaff,
  asyncHandler(async (req, res) => {
    const invoice = await editInvoice(req.params.id, req.body || {}, req.auth.user);
    res.json({ ok: true, invoice });
  })
);

router.post(
  '/:id/cancel',
  requireStaff,
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    const existing = await getInvoiceById(req.params.id, u, {
      customerProfile: req.auth.customerProfile || null,
    });
    const canCancel =
      existing.type === 'purchase'
        ? hasGranularPerm(u, 'canCancelPurchaseInvoice')
        : hasGranularPerm(u, 'canCancelSalesInvoice') || hasGranularPermission(u, 'canCancelInvoice');
    if (!canCancel) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_CANCEL_INVOICE',
        error:
          existing.type === 'purchase'
            ? 'ليس لديك صلاحية إلغاء فواتير المشتريات'
            : 'ليس لديك صلاحية إلغاء فواتير المبيعات أو عروض الأسعار',
      });
    }
    const invoice = await cancelInvoice(req.params.id, req.body?.reason, u);
    res.json({ ok: true, invoice });
  })
);

router.post(
  '/:id/payments',
  requireStaff,
  asyncHandler(async (req, res) => {
    if (!hasGranularPerm(req.auth.user, 'canRecordInvoicePayment')) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_PAYMENT', error: 'ليس لديك صلاحية تسجيل دفعات على الفواتير' });
    }
    const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || '';
    const invoice = await addInvoicePayment(req.params.id, req.body || {}, req.auth.user, idempotencyKey);
    res.json({ ok: true, invoice });
  })
);

router.post(
  '/returns',
  requireStaff,
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    const isPurchaseReturn = req.body?.type === 'purchase_return';
    const isCashRefund = req.body?.refundType === 'cash';
    const reqCashboxId = String(req.body?.cashboxId || '').trim();
    if (u.role === 'representative' && reqCashboxId) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_REP_CASHBOX_SELECTION',
        error: 'غير مصرح للمندوب باختيار خزينة الشركة أو تنفيذ عمليات نقدية مباشرة عليها',
      });
    }
    if (u.role === 'representative' && isPurchaseReturn) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_REP_DIRECT_PURCHASE_RETURN',
        error: 'لا يمكن للمندوب تنفيذ مرتجع مشتريات مباشر؛ يرجى رفع طلب مرتجع مشتريات لاعتماد الإدارة',
      });
    }
    if (u.role === 'representative' && !isPurchaseReturn && isCashRefund) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_REP_CASH_RETURN',
        error: 'لا يمكن للمندوب تنفيذ مرتجع مبيعات نقدي مباشرة من الخزينة؛ يرجى رفع طلب مرتجع مبيعات نقدي لاعتماد الخزينة/الإدارة',
      });
    }
    if (
      reqCashboxId &&
      u.role !== 'admin' &&
      !u.permissions?.canManageCashboxes &&
      !u.permissions?.canManageAccounts
    ) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_TREASURY_PERMISSION',
        error: 'ليس لديك صلاحية تحديد الخزينة أو تنفيذ صرف/إيداع نقدي على المرتجعات',
      });
    }
    const allowed =
      u.role === 'admin' ||
      (isPurchaseReturn
        ? hasGranularPerm(u, 'canCreatePurchaseReturn')
        : hasGranularPerm(u, 'canCreateSalesReturn'));
    if (!allowed) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_PERMISSION', error: 'ليس لديك صلاحية تنفيذ هذا المرتجع' });
    }
    if (!isPurchaseReturn) {
      await ensureRepCanAccessCustomerId(req, req.body?.partyId || req.body?.customerId);
    }
    const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || '';
    const ret = await createInvoiceReturn(req.body || {}, u, idempotencyKey);
    res.status(201).json({ ok: true, invoiceReturn: ret });
  })
);

export default router;
