import { Router } from 'express';
import {
  listCustomers,
  getCustomerById,
  createCustomer,
  updateCustomer,
  updateOwnCustomerProfile,
  deleteCustomer,
  linkCustomerToUser,
  recordCustomerPayment,
  detectCustomerUserConflicts,
  repairUnlinkedCustomerUsers,
  getRepresentativeByUserId,
  getCustomerProductPriceHistory,
  getCustomerStatementData,
  getSystemSettingsSafe,
  toggleCustomerLinkedUserStatus,
} from '../db/stores/catalogStore.js';
import {
  requireAuth,
  requireStaff,
  requirePermission,
  requireAnyPermission,
  asyncHandler,
} from '../middleware/auth.js';
import {
  getCustomerFavorites,
  setCustomerFavorites,
  toggleCustomerFavorite,
} from '../db/stores/storefrontStore.js';
import { hasGranularPermission as hasStoreGranularPermission, hasGranularPerm } from '../db/stores/mode.js';
import { AppError } from '../utils/errors.js';
import { EGYPT_GOVERNORATES } from '../utils/egyptLocations.js';
import {
  getRepRouteScope,
  canRepAccessCustomerByRoute,
  assertRepCanAccessCustomer,
} from '../db/stores/routesStore.js';
import { hasGranularPermission } from '../utils/permissions.js';

const router = Router();

router.use(requireAuth);

// Self profile for logged-in customer (NEVER allows reading other customers)
router.get(
  '/me',
  asyncHandler(async (req, res) => {
    const settings = await getSystemSettingsSafe();
    if (req.auth.user.role !== 'customer') {
      return res.json({ ok: true, customer: null, linkWarning: null, mobileConfig: settings.mobileConfig });
    }
    const cust = req.auth.customerProfile || null;
    const sanitizedCust = cust
      ? {
          ...cust,
          priceHistory: settings.mobileConfig?.allowCustomerPriceView ? cust.priceHistory : {},
        }
      : null;
    res.json({
      ok: true,
      customer: sanitizedCust,
      linkWarning: req.auth.linkWarning || null,
      mobileConfig: settings.mobileConfig,
    });
  })
);

router.put(
  '/me',
  asyncHandler(async (req, res) => {
    if (req.auth.user.role !== 'customer') {
      throw new AppError(403, 'هذه النقطة مخصصة لحسابات العملاء فقط', 'CUSTOMER_ONLY');
    }
    const cust = req.auth.customerProfile;
    if (!cust) {
      throw new AppError(404, req.auth.linkWarning || 'حسابك غير مربوط بملف عميل', 'CUSTOMER_PROFILE_REQUIRED');
    }
    const updated = await updateOwnCustomerProfile(req.auth.user.id, cust.id, req.body || {}, req.auth.user);
    const settings = await getSystemSettingsSafe();
    res.json({
      ok: true,
      customer: {
        ...updated,
        priceHistory: settings.mobileConfig?.allowCustomerPriceView ? updated.priceHistory : {},
      },
    });
  })
);

// Strictly isolated financial statement for the authenticated customer
router.get(
  '/me/statement',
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
      throw new AppError(404, req.auth.linkWarning || 'حسابك غير مربوط بملف عميل', 'CUSTOMER_PROFILE_REQUIRED');
    }
    const statement = await getCustomerStatementData(cust.id, {
      allowPriceView: Boolean(settings.mobileConfig?.allowCustomerPriceView),
      actor: req.auth.user,
    });
    res.json({ ok: true, ...statement, mobileConfig: settings.mobileConfig });
  })
);

router.get(
  '/me/favorites',
  asyncHandler(async (req, res) => {
    if (req.auth.user.role !== 'customer' || !req.auth.customerProfile) {
      return res.json({ ok: true, favoriteProductIds: [] });
    }
    const favoriteProductIds = await getCustomerFavorites(req.auth.customerProfile.id);
    res.json({ ok: true, favoriteProductIds });
  })
);

router.put(
  '/me/favorites',
  asyncHandler(async (req, res) => {
    if (req.auth.user.role !== 'customer') {
      throw new AppError(403, 'هذه النقطة مخصصة لحسابات العملاء فقط', 'CUSTOMER_ONLY');
    }
    if (!req.auth.customerProfile) {
      throw new AppError(404, req.auth.linkWarning || 'حسابك غير مربوط بملف عميل', 'CUSTOMER_PROFILE_REQUIRED');
    }
    const favoriteProductIds = await setCustomerFavorites(
      req.auth.customerProfile.id,
      req.body?.favoriteProductIds || req.body?.productIds || []
    );
    res.json({ ok: true, favoriteProductIds });
  })
);

router.post(
  '/me/favorites/toggle',
  asyncHandler(async (req, res) => {
    if (req.auth.user.role !== 'customer') {
      throw new AppError(403, 'هذه النقطة مخصصة لحسابات العملاء فقط', 'CUSTOMER_ONLY');
    }
    if (!req.auth.customerProfile) {
      throw new AppError(404, req.auth.linkWarning || 'حسابك غير مربوط بملف عميل', 'CUSTOMER_PROFILE_REQUIRED');
    }
    const result = await toggleCustomerFavorite(req.auth.customerProfile.id, req.body?.productId);
    res.json({ ok: true, ...result });
  })
);

router.get(
  '/conflicts/check',
  requireStaff,
  requirePermission('canManageUsers'),
  asyncHandler(async (_req, res) => {
    const conflicts = await detectCustomerUserConflicts();
    res.json({ ok: true, ...conflicts });
  })
);

router.post(
  '/conflicts/fix-unlinked',
  requireStaff,
  requirePermission('canManageUsers'),
  asyncHandler(async (req, res) => {
    const result = await repairUnlinkedCustomerUsers(req.auth.user);
    res.json({ ok: true, ...result });
  })
);

router.get(
  '/locations/egypt',
  requireStaff,
  asyncHandler(async (_req, res) => {
    res.json({ ok: true, governorates: EGYPT_GOVERNORATES });
  })
);

router.get(
  '/',
  requireStaff,
  requirePermission('canView'),
  asyncHandler(async (req, res) => {
    if (!hasGranularPerm(req.auth.user, 'canViewCustomers')) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_VIEW_CUSTOMERS', error: 'ليس لديك صلاحية عرض قائمة العملاء' });
    }
    const customers = await listCustomers();
    if (req.auth.user.role === 'representative') {
      const rep = req.auth.representativeProfile || (await getRepresentativeByUserId(req.auth.user.id));
      const scope = await getRepRouteScope(rep);
      const scoped = customers.filter((c) => canRepAccessCustomerByRoute(c, scope));
      return res.json({ ok: true, customers: scoped });
    }
    res.json({ ok: true, customers });
  })
);

router.get(
  '/:id/price-history',
  requireStaff,
  requireAnyPermission('canView', 'canManageSales', 'canAdd'),
  asyncHandler(async (req, res) => {
    if (
      req.auth.user.role !== 'admin' &&
      req.auth.user.permissions?.canViewCustomerPriceHistory === false
    ) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_PRICE_HISTORY',
        error: 'ليس لديك صلاحية عرض سجل أسعار البيع السابقة للعميل',
      });
    }
    if (!hasStoreGranularPermission(req.auth.user, 'canViewCustomerPriceHistory', 'canView')) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_PRICE_HISTORY',
        error: 'ليس لديك صلاحية عرض سجل أسعار البيع السابقة للعميل',
      });
    }
    const customer = await getCustomerById(req.params.id);
    if (!customer) throw new AppError(404, 'العميل غير موجود', 'CUSTOMER_NOT_FOUND');
    if (req.auth.user.role === 'representative') {
      const rep = req.auth.representativeProfile || (await getRepresentativeByUserId(req.auth.user.id));
      await assertRepCanAccessCustomer(customer, req.auth.user, rep);
    }
    const productId = typeof req.query.productId === 'string' ? req.query.productId : null;
    const rawHistory = await getCustomerProductPriceHistory(customer.id, productId);
    const sortAsc = (entries) =>
      [...(Array.isArray(entries) ? entries : [])].sort(
        (a, b) => Number(a?.price || 0) - Number(b?.price || 0) || String(b?.date || '').localeCompare(String(a?.date || ''))
      );
    const priceHistorySortedAsc = {};
    for (const [pid, list] of Object.entries(rawHistory || {})) {
      priceHistorySortedAsc[pid] = sortAsc(list);
    }
    const wantsPriceAsc = String(req.query.sort || '').trim().toLowerCase() === 'price_asc';
    res.json({
      ok: true,
      customerId: customer.id,
      priceHistory: wantsPriceAsc ? priceHistorySortedAsc : rawHistory,
      priceHistorySortedAsc,
    });
  })
);

router.get(
  '/:id/statement',
  requireStaff,
  requirePermission('canView'),
  asyncHandler(async (req, res) => {
    if (!hasGranularPerm(req.auth.user, 'canViewCustomerStatement')) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_CUSTOMER_STATEMENT', error: 'ليس لديك صلاحية عرض كشف حساب العميل' });
    }
    const customer = await getCustomerById(req.params.id);
    if (!customer) throw new AppError(404, 'العميل غير موجود', 'CUSTOMER_NOT_FOUND');
    if (req.auth.user.role === 'representative') {
      const rep = req.auth.representativeProfile || (await getRepresentativeByUserId(req.auth.user.id));
      await assertRepCanAccessCustomer(customer, req.auth.user, rep);
    }
    const statement = await getCustomerStatementData(customer.id, {
      allowPriceView: true,
      actor: req.auth.user,
    });
    res.json({ ok: true, statement });
  })
);

router.get(
  '/:id',
  requireStaff,
  requirePermission('canView'),
  asyncHandler(async (req, res) => {
    if (!hasGranularPerm(req.auth.user, 'canViewCustomers')) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_VIEW_CUSTOMERS', error: 'ليس لديك صلاحية عرض بيانات العميل' });
    }
    const customer = await getCustomerById(req.params.id);
    if (!customer) throw new AppError(404, 'العميل غير موجود', 'CUSTOMER_NOT_FOUND');
    if (req.auth.user.role === 'representative') {
      const rep = req.auth.representativeProfile || (await getRepresentativeByUserId(req.auth.user.id));
      await assertRepCanAccessCustomer(customer, req.auth.user, rep);
    }
    res.json({ ok: true, customer });
  })
);

router.post(
  '/',
  requireStaff,
  requirePermission('canAdd'),
  asyncHandler(async (req, res) => {
    if (!hasGranularPerm(req.auth.user, 'canAddCustomer')) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_ADD_CUSTOMER', error: 'ليس لديك صلاحية إضافة عملاء' });
    }
    const customer = await createCustomer(req.body || {}, req.auth.user);
    res.status(201).json({ ok: true, customer });
  })
);

router.put(
  '/:id',
  requireStaff,
  requirePermission('canEdit'),
  asyncHandler(async (req, res) => {
    if (!hasGranularPerm(req.auth.user, 'canEditCustomer')) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_EDIT_CUSTOMER', error: 'ليس لديك صلاحية تعديل بيانات العملاء' });
    }
    const customer = await updateCustomer(req.params.id, req.body || {}, req.auth.user);
    res.json({ ok: true, customer });
  })
);

router.delete(
  '/:id',
  requireStaff,
  requirePermission('canDelete'),
  asyncHandler(async (req, res) => {
    if (!hasGranularPerm(req.auth.user, 'canDeleteCustomer')) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_DELETE_CUSTOMER', error: 'ليس لديك صلاحية حذف العملاء' });
    }
    await deleteCustomer(req.params.id, req.auth.user);
    res.json({ ok: true });
  })
);

router.post(
  '/:id/link-user',
  requireStaff,
  requirePermission('canManageUsers'),
  asyncHandler(async (req, res) => {
    const result = await linkCustomerToUser(
      {
        customerId: req.params.id,
        existingUserId: req.body?.existingUserId,
        createUser: req.body?.createUser,
      },
      req.auth.user
    );
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/:id/payment',
  requireStaff,
  asyncHandler(async (req, res) => {
    const authUser = req.auth.user;
    if (authUser.role !== 'admin' && authUser.permissions?.canCollectCustomerPayment === false) {
      throw new AppError(403, 'ليس لديك صلاحية تسجيل تحصيل دفعات العملاء', 'FORBIDDEN_PERMISSION');
    }
    const canCollectPayment =
      authUser.role === 'admin' ||
      Boolean(authUser.permissions?.canManageAccounts) ||
      (authUser.role === 'representative' && Boolean(authUser.permissions?.canManageSales));
    if (!canCollectPayment) {
      throw new AppError(403, 'ليس لديك صلاحية تسجيل تحصيل دفعات العملاء', 'FORBIDDEN_PERMISSION');
    }
    if (authUser.role === 'representative') {
      const customer = await getCustomerById(req.params.id);
      if (!customer) throw new AppError(404, 'العميل غير موجود', 'CUSTOMER_NOT_FOUND');
      const rep = req.auth.representativeProfile || (await getRepresentativeByUserId(authUser.id));
      if (!rep) {
        throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
      }
      await assertRepCanAccessCustomer(customer, authUser, rep);
    }
    const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || '';
    const result = await recordCustomerPayment(
      {
        customerId: req.params.id,
        invoiceId: req.body?.invoiceId,
        amount: req.body?.amount,
        cashboxId: req.body?.cashboxId,
        paymentMethod: req.body?.paymentMethod,
        notes: req.body?.notes,
        date: req.body?.date,
      },
      req.auth.user,
      idempotencyKey
    );
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/:id/toggle-user-status',
  requireStaff,
  requirePermission('canManageUsers'),
  asyncHandler(async (req, res) => {
    const result = await toggleCustomerLinkedUserStatus(
      req.params.id,
      Boolean(req.body?.isActive),
      req.auth.user
    );
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/:id/account-status',
  requireStaff,
  asyncHandler(async (req, res) => {
    const authUser = req.auth.user;
    const targetStatus = String(req.body?.accountStatus || '').trim();
    const allowedStatuses = new Set(['pending_review', 'pending_activation', 'active', 'suspended', 'rejected']);
    if (!allowedStatuses.has(targetStatus)) {
      throw new AppError(400, 'حالة حساب العميل غير صالحة', 'INVALID_ACCOUNT_STATUS');
    }
    const isActivating = targetStatus === 'active';
    if (
      authUser.role !== 'admin' &&
      !(isActivating ? hasGranularPermission(authUser, 'canActivateCustomerAccount') : hasGranularPermission(authUser, 'canSuspendCustomerAccount'))
    ) {
      throw new AppError(403, 'ليس لديك صلاحية تغيير حالة تفعيل حساب العميل', 'FORBIDDEN_PERMISSION');
    }
    const customer = await updateCustomer(
      req.params.id,
      {
        accountStatus: targetStatus,
        activationNotes: req.body?.notes || req.body?.activationNotes || '',
        salesRouteId: req.body?.salesRouteId,
        activatedByUserId: isActivating ? authUser.id : undefined,
        activatedAt: isActivating ? new Date().toISOString() : undefined,
      },
      authUser
    );
    // Sync linked user active flag safely
    if (customer?.userId) {
      await toggleCustomerLinkedUserStatus(customer.id, targetStatus === 'active', authUser).catch(() => {});
    }
    res.json({ ok: true, customer });
  })
);

export default router;
