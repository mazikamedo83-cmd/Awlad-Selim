import { Router } from 'express';
import {
  listOrders,
  getOrderById,
  createCustomerOrder,
  updateOwnPendingOrder,
  cancelOwnPendingOrder,
  reviewCustomerOrder,
  approveCustomerOrder,
  rejectCustomerOrder,
  assignOrderDeliveryRep,
  updateOrderDeliveryStatus,
  advanceOrderStage,
  recordOrderAdvancePayment,
  convertOrderToInvoice,
  attachCustomerDisplayOrderMeta,
} from '../db/stores/ordersStore.js';
import {
  requireAuth,
  requireStaff,
  requirePermission,
  asyncHandler,
} from '../middleware/auth.js';
import { getCustomerById, getRepresentativeByUserId } from '../db/stores/catalogStore.js';
import { assertRepCanAccessCustomer } from '../db/stores/routesStore.js';
import { linkCustomerOrderToTransferOrder } from '../db/stores/transferLedgerStore.js';

const router = Router();

router.use(requireAuth);

function setOrderRealtimeTarget(res, order) {
  if (!res?.locals || !order || typeof order !== 'object') return;
  if (order.customerId) {
    res.locals.realtimeTargetCustomerId = String(order.customerId);
  }
  const targetUid =
    order.userId ||
    order.customerUserId ||
    (order.requesterType === 'customer' ? order.createdByUserId || '' : '');
  if (targetUid) {
    res.locals.realtimeTargetUserId = String(targetUid);
  }
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const orders = await listOrders(req.auth, {
      customerId: typeof req.query.customerId === 'string' ? req.query.customerId : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      requesterType: typeof req.query.requesterType === 'string' ? req.query.requesterType : undefined,
      dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
      dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
    });
    res.json({ ok: true, orders });
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const order = await getOrderById(req.params.id, req.auth);
    res.json({ ok: true, order });
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const role = req.auth.user.role;
    const isCustomer = role === 'customer';
    const isRep = role === 'representative';
    if (!isCustomer && !isRep && role !== 'admin' && !req.auth.user.permissions?.canManageSales && !req.auth.user.permissions?.canAdd) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية إنشاء طلبات عملاء أو مندوبين' });
    }
    if (isRep && req.body?.customerId) {
      const cust = await getCustomerById(req.body.customerId);
      if (cust) {
        const rep = req.auth.representativeProfile || (await getRepresentativeByUserId(req.auth.user.id));
        await assertRepCanAccessCustomer(cust, req.auth.user, rep);
      }
    }
    const idempotencyKey = req.get('Idempotency-Key') || req.body?.idempotencyKey;
    const { order, deduplicated } = await createCustomerOrder(
      { ...(req.body || {}), idempotencyKey },
      req.auth
    );
    setOrderRealtimeTarget(res, order);
    res.status(deduplicated ? 200 : 201).json({ ok: true, order: attachCustomerDisplayOrderMeta(order), deduplicated });
  })
);

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const order = await updateOwnPendingOrder(req.params.id, req.body || {}, req.auth);
    setOrderRealtimeTarget(res, order);
    res.json({ ok: true, order: attachCustomerDisplayOrderMeta(order) });
  })
);

router.post(
  '/:id/cancel',
  asyncHandler(async (req, res) => {
    const order = await cancelOwnPendingOrder(req.params.id, req.body || {}, req.auth);
    setOrderRealtimeTarget(res, order);
    res.json({ ok: true, order });
  })
);

router.post(
  '/:id/review',
  requireStaff,
  requirePermission('canManageSales'),
  asyncHandler(async (req, res) => {
    const order = await reviewCustomerOrder(req.params.id, req.body || {}, req.auth.user);
    setOrderRealtimeTarget(res, order);
    res.json({ ok: true, order });
  })
);

router.post(
  '/:id/approve',
  requireStaff,
  requirePermission('canManageSales'),
  asyncHandler(async (req, res) => {
    // Customer-app orders become sales invoices automatically. Internal staff orders
    // remain in the regular approval/manual-invoice workflow.
    const currentOrder = await getOrderById(req.params.id, req.auth);
    let order = currentOrder;
    const isCustomerAppOrder = String(currentOrder.requesterType || '').toLowerCase() === 'customer';
    if (currentOrder.status === 'invoiced' && currentOrder.invoiceId) {
      setOrderRealtimeTarget(res, currentOrder);
      return res.json({ ok: true, order: currentOrder, invoiceCreated: true, alreadyInvoiced: true });
    }
    if (currentOrder.status === 'approved') {
      if (currentOrder.invoiceId) {
        setOrderRealtimeTarget(res, currentOrder);
        return res.json({ ok: true, order: currentOrder, invoiceCreated: true, alreadyInvoiced: true });
      }
      if (!isCustomerAppOrder) {
        return res.status(409).json({ ok: false, code: 'INVALID_ORDER_TRANSITION', error: 'تم اعتماد الطلب بالفعل، ويمكن تحويله إلى فاتورة من مسار الفواتير المعتاد' });
      }
    } else if (currentOrder.status === 'pending' || currentOrder.status === 'under_review') {
      order = await approveCustomerOrder(req.params.id, req.body || {}, req.auth.user);
    } else {
      return res.status(409).json({ ok: false, code: 'INVALID_ORDER_TRANSITION', error: 'لا يمكن اعتماد الطلب في حالته الحالية' });
    }
    if (String(order.requesterType || '').toLowerCase() !== 'customer') {
      setOrderRealtimeTarget(res, order);
      return res.json({ ok: true, order, invoice: null, invoiceCreated: false });
    }
    const conversion = await convertOrderToInvoice(
      req.params.id,
      { paymentType: 'credit', paidAtInvoice: 0, notes: `فاتورة تلقائية بعد اعتماد طلب العميل ${order.requestNumber}` },
      req.auth.user,
      `auto-approval-${req.params.id}`
    );
    setOrderRealtimeTarget(res, conversion.order || order);
    res.json({ ok: true, order: conversion.order || order, invoice: conversion.invoice || null, invoiceCreated: Boolean(conversion.invoice), deduplicated: Boolean(conversion.deduplicated) });
  })
);

router.post(
  '/:id/reject',
  requireStaff,
  requirePermission('canManageSales'),
  asyncHandler(async (req, res) => {
    const order = await rejectCustomerOrder(req.params.id, req.body || {}, req.auth.user);
    setOrderRealtimeTarget(res, order);
    res.json({ ok: true, order });
  })
);

router.post(
  '/:id/assign-rep',
  requireStaff,
  requirePermission('canManageSales'),
  asyncHandler(async (req, res) => {
    const order = await assignOrderDeliveryRep(req.params.id, req.body || {}, req.auth.user);
    setOrderRealtimeTarget(res, order);
    res.json({ ok: true, order });
  })
);

router.post(
  '/:id/delivery-status',
  requireStaff,
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (user.role !== 'admin' && user.role !== 'representative' && !user.permissions?.canManageSales) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية تحديث حالة التوصيل' });
    }
    const idempotencyKey = req.get('Idempotency-Key') || req.body?.idempotencyKey || '';
    const result = await updateOrderDeliveryStatus(
      req.params.id,
      { ...(req.body || {}), idempotencyKey },
      req.auth
    );
    setOrderRealtimeTarget(res, result?.order);
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/:id/advance-payment',
  requireStaff,
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (
      user.role !== 'admin' &&
      user.role !== 'representative' &&
      !user.permissions?.canManageAccounts &&
      !user.permissions?.canManageSales
    ) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية تسجيل دفعات مقدمة' });
    }
    const idempotencyKey = req.get('Idempotency-Key') || req.body?.idempotencyKey || '';
    const result = await recordOrderAdvancePayment(
      req.params.id,
      req.body || {},
      req.auth.user,
      idempotencyKey
    );
    setOrderRealtimeTarget(res, result?.order);
    res.status(result.deduplicated ? 200 : 201).json({ ok: true, ...result });
  })
);

router.post(
  '/:id/convert-to-invoice',
  requireStaff,
  requirePermission('canManageSales'),
  asyncHandler(async (req, res) => {
    const idempotencyKey = req.get('Idempotency-Key') || req.body?.idempotencyKey || '';
    const result = await convertOrderToInvoice(req.params.id, req.body || {}, req.auth.user, idempotencyKey);
    setOrderRealtimeTarget(res, result?.order);
    res.status(result.deduplicated ? 200 : 201).json({ ok: true, ...result });
  })
);

router.post(
  '/:id/link-transfer',
  requireStaff,
  requirePermission('canManageSales'),
  asyncHandler(async (req, res) => {
    const transferId = String(req.body?.transferId || req.body?.transferOrderId || '').trim();
    const notes = typeof req.body?.notes === 'string' ? req.body.notes : '';
    const result = await linkCustomerOrderToTransferOrder(
      req.params.id,
      transferId,
      req.auth.user,
      { notes }
    );
    setOrderRealtimeTarget(res, result?.order);
    res.json({ ok: true, ...result });
  })
);

const handleAdvanceOrderStage = asyncHandler(async (req, res) => {
  const user = req.auth.user;
  if (
    user.role !== 'admin' &&
    user.role !== 'representative' &&
    !user.permissions?.canManageSales &&
    !user.permissions?.canManageAccounts &&
    !user.permissions?.canApprove
  ) {
    return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'ليس لديك صلاحية تحديث مرحلة الطلب' });
  }
  const orderId = String(req.params.id || '').trim();
  if (!orderId || orderId.length > 64) {
    return res.status(400).json({ ok: false, code: 'INVALID_ORDER_ID', error: 'معرف الطلب غير صالح' });
  }
  if (
    req.body !== undefined &&
    req.body !== null &&
    (typeof req.body !== 'object' || Array.isArray(req.body))
  ) {
    return res.status(400).json({ ok: false, code: 'INVALID_REQUEST_BODY', error: 'تنسيق بيانات الطلب غير صالح' });
  }
  const bodyObj = req.body && typeof req.body === 'object' ? req.body : {};
  const headerIdem = req.get('Idempotency-Key');
  const rawBodyIdem = bodyObj.idempotencyKey;
  if (rawBodyIdem !== undefined && rawBodyIdem !== null && typeof rawBodyIdem !== 'string') {
    return res.status(400).json({ ok: false, code: 'INVALID_IDEMPOTENCY_KEY', error: 'مفتاح منع التكرار غير صالح' });
  }
  const suppliedIdempotencyKey = typeof headerIdem === 'string' && headerIdem.trim()
    ? headerIdem.trim()
    : (typeof rawBodyIdem === 'string' ? rawBodyIdem.trim() : '');
  // Delivery confirmation is a one-time lifecycle transition. Derive a stable key
  // when older clients omit one so a network retry cannot post the same receipt twice.
  const idempotencyKey = suppliedIdempotencyKey || (
    String(bodyObj.stage ?? bodyObj.status ?? '').trim().toLowerCase() === 'collected'
      ? `delivery-confirm-${orderId}`
      : ''
  );
  const result = await advanceOrderStage(
    orderId,
    { ...bodyObj, idempotencyKey },
    req.auth
  );
  setOrderRealtimeTarget(res, result?.order);
  res.json({ ok: true, ...result, order: attachCustomerDisplayOrderMeta(result?.order) });
});

router.post('/:id/stage', requireStaff, handleAdvanceOrderStage);
router.patch('/:id/stage', requireStaff, handleAdvanceOrderStage);

export default router;

