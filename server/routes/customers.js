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
import { getPool } from '../db/postgres.js';
import { readJsonDatabase, withJsonTransaction } from '../db/jsonLedger.js';
import { isPgMode, mapPgCustomerRow } from '../db/stores/mode.js';
import { generateServerId } from '../utils/crypto.js';
import { revokeAllUserSessions } from '../db/stores/authStore.js';
import { broadcastRealtimeEvent, disconnectRealtimeClients } from '../realtime/hub.js';
import { emitCentralNotification, recordCustomerActivationLog } from '../utils/notificationService.js';
import {
  getEffectiveMinOrderForCustomer,
  setCustomerMinOrderOverride,
} from '../db/stores/minOrderStore.js';
import { getMyPaymentPlans } from '../db/stores/paymentPlansStore.js';

function sanitizeCustomerSelfProfile(customer) {
  if (!customer || typeof customer !== 'object') return customer || null;
  const {
    salesRouteId: _salesRouteId,
    salesRouteName: _salesRouteName,
    assignedRepId: _assignedRepId,
    assignedRep: _assignedRep,
    proposedRouteId: _proposedRouteId,
    routeAssignmentStatus: _routeAssignmentStatus,
    ...safeCustomer
  } = customer;
  return safeCustomer;
}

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
    const safeCust = sanitizeCustomerSelfProfile(cust);
    const sanitizedCust = safeCust
      ? {
          ...safeCust,
          priceHistory: settings.mobileConfig?.allowCustomerPriceView !== false ? safeCust.priceHistory : {},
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
        ...sanitizeCustomerSelfProfile(updated),
        priceHistory: settings.mobileConfig?.allowCustomerPriceView !== false ? updated.priceHistory : {},
      },
    });
  })
);

// Strictly isolated payment plan (جدول السداد) for the authenticated customer
router.get(
  '/me/installments',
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
    const data = await getMyPaymentPlans(req.auth.user, cust.id);
    res.json({ ok: true, ...data });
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
      allowPriceView: settings.mobileConfig?.allowCustomerPriceView !== false,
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

// Customer Service contact request (allowed for pending_activation, pending_review, rejected, and active customers)
router.post(
  '/me/contact-request',
  asyncHandler(async (req, res) => {
    if (req.auth.user.role !== 'customer') {
      throw new AppError(403, 'هذه النقطة مخصصة لحسابات العملاء فقط', 'CUSTOMER_ONLY');
    }
    const cust = req.auth.customerProfile;
    if (!cust) {
      throw new AppError(404, req.auth.linkWarning || 'حسابك غير مربوط بملف عميل', 'CUSTOMER_PROFILE_REQUIRED');
    }
    const message = String(req.body?.message || req.body?.notes || 'طلب تواصل مع خدمة العملاء لتفعيل الحساب').trim().slice(0, 500);
    const channel = String(req.body?.channel || 'in_app').trim().slice(0, 32);
    const now = new Date().toISOString();
    const requestId = generateServerId('CCR');
    let nextCount = 1;

    if (await isPgMode()) {
      const pool = getPool();
      await pool.query(
        `INSERT INTO customer_contact_requests (id, customer_id, user_id, customer_name, customer_phone, channel, message, status, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8)`,
        [requestId, cust.id, req.auth.user.id, cust.name || '', cust.phone || '', channel, message, now]
      );
      const updRes = await pool.query(
        `UPDATE customers
         SET contact_request_count = COALESCE(contact_request_count, 0) + 1,
             last_contact_requested_at = $1,
             updated_at = $1
         WHERE id = $2
         RETURNING contact_request_count`,
        [now, cust.id]
      );
      nextCount = Number(updRes.rows[0]?.contact_request_count || 1);
    } else {
      await withJsonTransaction((db) => {
        if (!Array.isArray(db.customerContactRequests)) db.customerContactRequests = [];
        db.customerContactRequests.unshift({
          id: requestId,
          customerId: cust.id,
          userId: req.auth.user.id,
          customerName: cust.name || '',
          customerPhone: cust.phone || '',
          channel,
          message,
          status: 'pending',
          createdAt: now,
          updatedAt: now,
        });
        const target = (db.customers || []).find((c) => c.id === cust.id);
        if (target) {
          target.contactRequestCount = Number(target.contactRequestCount || 0) + 1;
          target.lastContactRequestedAt = now;
          target.updatedAt = now;
          nextCount = target.contactRequestCount;
        }
      });
    }

    await recordCustomerActivationLog({
      customerId: cust.id,
      userId: req.auth.user.id,
      action: 'contact_requested',
      previousStatus: cust.accountStatus || 'pending_activation',
      newStatus: cust.accountStatus || 'pending_activation',
      reason: message,
      actorUserId: req.auth.user.id,
      actorName: req.auth.user.fullName || cust.name,
      metadata: { requestId, channel, contactRequestCount: nextCount },
    }).catch(() => {});

    await emitCentralNotification({
      recipientRole: 'admin',
      type: 'customer_contact_request',
      severity: 'warning',
      title: `طلب تواصل من عميل لتفعيل الحساب (${cust.name})`,
      body: `الهاتف: ${cust.phone || '-'} · عدد الطلبات: ${nextCount}${message ? ` · ${message}` : ''}`,
      entityType: 'customer',
      entityId: cust.id,
      actionRoute: 'customers',
      dedupKey: `cust-contact-${requestId}`,
      metadata: {
        customerId: cust.id,
        customerName: cust.name,
        phone: cust.phone,
        contactRequestCount: nextCount,
        requestId,
        channel,
      },
      alsoAdminNotification: true,
    }).catch(() => {});

    res.status(201).json({
      ok: true,
      requestId,
      contactRequestCount: nextCount,
      lastContactRequestedAt: now,
      message: 'تم إرسال طلب التواصل إلى خدمة العملاء والإدارة بنجاح.',
    });
  })
);

// Admin activation requests list (MUST be defined before /:id routes)
router.get(
  '/activation-requests',
  requireStaff,
  asyncHandler(async (req, res) => {
    const authUser = req.auth.user;
    const canViewActivations =
      authUser.role === 'admin' ||
      authUser.role === 'manager' ||
      hasGranularPermission(authUser, 'canActivateCustomerAccount') ||
      hasGranularPermission(authUser, 'canSuspendCustomerAccount') ||
      Boolean(authUser.permissions?.canManageUsers) ||
      hasGranularPerm(authUser, 'canViewCustomers');
    if (!canViewActivations || authUser.role === 'representative') {
      throw new AppError(403, 'ليس لديك صلاحية عرض طلبات تفعيل العملاء', 'FORBIDDEN_PERMISSION');
    }

    const filterStatus = String(req.query.status || 'all').trim().toLowerCase();
    const search = String(req.query.search || '').trim().toLowerCase();
    let customersList = [];
    let logsByCustomer = new Map();

    let minOrderByCustomer = new Map();
    if (await isPgMode()) {
      const pool = getPool();
      const [cRes, rRes, lRes, moRes] = await Promise.all([
        pool.query(`SELECT * FROM customers ORDER BY created_at DESC LIMIT 500`),
        pool.query(`SELECT id, name FROM sales_routes`),
        pool.query(`SELECT * FROM customer_activation_logs ORDER BY created_at DESC LIMIT 500`),
        pool.query(`SELECT customer_id, min_order_amount FROM customer_min_order_overrides`),
      ]);
      const routeNameById = new Map((rRes.rows || []).map((r) => [r.id, r.name]));
      for (const mo of moRes.rows || []) {
        if (mo.customer_id && mo.min_order_amount !== null && mo.min_order_amount !== undefined) {
          minOrderByCustomer.set(mo.customer_id, Number(mo.min_order_amount));
        }
      }
      customersList = cRes.rows.map((row) => {
        const mapped = mapPgCustomerRow(row);
        if (mapped?.salesRouteId) {
          mapped.salesRouteName = routeNameById.get(mapped.salesRouteId) || undefined;
        }
        return mapped;
      });
      for (const l of lRes.rows || []) {
        const cid = l.customer_id;
        if (!logsByCustomer.has(cid)) logsByCustomer.set(cid, []);
        if (logsByCustomer.get(cid).length < 5) {
          logsByCustomer.get(cid).push({
            id: l.id,
            action: l.action,
            previousStatus: l.previous_status,
            newStatus: l.new_status,
            reason: l.reason || '',
            actorName: l.actor_name || '',
            createdAt: l.created_at ? new Date(l.created_at).toISOString() : null,
          });
        }
      }
    } else {
      const db = readJsonDatabase();
      const routeNameById = new Map((db.salesRoutes || []).map((r) => [r.id, r.name]));
      for (const mo of db.customerMinOrderOverrides || []) {
        if (mo?.customerId && mo.minOrderAmount !== null && mo.minOrderAmount !== undefined) {
          minOrderByCustomer.set(mo.customerId, Number(mo.minOrderAmount));
        }
      }
      customersList = [...(db.customers || [])]
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
        .map((c) => ({
          ...c,
          ...(c?.salesRouteId ? { salesRouteName: routeNameById.get(c.salesRouteId) || c.salesRouteName || undefined } : {}),
        }));
      for (const l of db.customerActivationLogs || []) {
        const cid = l.customerId;
        if (!logsByCustomer.has(cid)) logsByCustomer.set(cid, []);
        if (logsByCustomer.get(cid).length < 5) {
          logsByCustomer.get(cid).push(l);
        }
      }
    }

    const normalized = customersList.map((c) => {
      const acc = String(c.accountStatus || 'active');
      return {
        ...c,
        accountStatus: acc,
        minOrderAmount: minOrderByCustomer.has(c.id) ? minOrderByCustomer.get(c.id) : null,
        contactRequestCount: Number(c.contactRequestCount || 0),
        lastContactRequestedAt: c.lastContactRequestedAt || null,
        rejectionReason: c.rejectionReason || '',
        activationLogs: logsByCustomer.get(c.id) || [],
      };
    });

    const counts = {
      all: normalized.length,
      pending: normalized.filter((c) => c.accountStatus === 'pending_activation' || c.accountStatus === 'pending_review').length,
      active: normalized.filter((c) => c.accountStatus === 'active').length,
      rejected: normalized.filter((c) => c.accountStatus === 'rejected').length,
      suspended: normalized.filter((c) => c.accountStatus === 'suspended').length,
    };

    const filtered = normalized.filter((c) => {
      if (filterStatus === 'pending') {
        if (c.accountStatus !== 'pending_activation' && c.accountStatus !== 'pending_review') return false;
      } else if (filterStatus !== 'all' && filterStatus) {
        if (c.accountStatus !== filterStatus) return false;
      }
      if (search) {
        const hay = `${c.name || ''} ${c.phone || ''} ${c.shopName || ''} ${c.code || ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    res.json({ ok: true, requests: filtered, counts });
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
    const excludeInvoiceId = typeof req.query.excludeInvoiceId === 'string' ? req.query.excludeInvoiceId : null;
    const rawHistory = await getCustomerProductPriceHistory(customer.id, productId, excludeInvoiceId);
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

    const existing = await getCustomerById(req.params.id);
    if (!existing) throw new AppError(404, 'العميل غير موجود', 'CUSTOMER_NOT_FOUND');
    const previousStatus = String(existing.accountStatus || 'active');
    const reason = String(req.body?.reason || req.body?.rejectionReason || req.body?.notes || req.body?.activationNotes || '').trim();
    if (targetStatus === 'rejected' && !reason) {
      throw new AppError(400, 'يرجى إدخال سبب رفض التفعيل لإبلاغ العميل به', 'REJECTION_REASON_REQUIRED');
    }

    // Mandatory Minimum Invoice Value upon customer activation (final policy decision)
    let resolvedActivationMinOrder = null;
    if (isActivating) {
      const rawMinOrder =
        req.body?.minOrderAmount !== undefined
          ? req.body.minOrderAmount
          : req.body?.minimumInvoiceAmount;
      const hasRawMin = rawMinOrder !== undefined && rawMinOrder !== null && String(rawMinOrder).trim() !== '';
      if (hasRawMin) {
        const parsedMin = Number(rawMinOrder);
        if (!Number.isFinite(parsedMin) || parsedMin <= 0 || parsedMin > 100000000) {
          throw new AppError(
            400,
            'يجب تحديد الحد الأدنى الإلزامي لقيمة فاتورة العميل بقيمة صحيحة أكبر من صفر جنيه مصري.',
            'MIN_ORDER_REQUIRED_FOR_ACTIVATION'
          );
        }
        resolvedActivationMinOrder = Math.round(parsedMin * 100) / 100;
      } else {
        // Reactivation may keep an already-saved explicit override; brand-new activation MUST provide one
        const currentPolicy = await getEffectiveMinOrderForCustomer(existing.id).catch(() => null);
        const existingCustom =
          currentPolicy?.customMinAmount !== null &&
          currentPolicy?.customMinAmount !== undefined &&
          Number(currentPolicy.customMinAmount) > 0
            ? Number(currentPolicy.customMinAmount)
            : null;
        if (existingCustom !== null) {
          resolvedActivationMinOrder = Math.round(existingCustom * 100) / 100;
        } else {
          throw new AppError(
            400,
            'لا يمكن تفعيل حساب العميل بدون تحديد الحد الأدنى الإلزامي لقيمة الفاتورة (بالجنيه المصري).',
            'MIN_ORDER_REQUIRED_FOR_ACTIVATION'
          );
        }
      }
    }

    const now = new Date().toISOString();

    const customer = await updateCustomer(
      req.params.id,
      {
        accountStatus: targetStatus,
        activationNotes: reason || existing.activationNotes || '',
        salesRouteId: req.body?.salesRouteId,
        activatedByUserId: isActivating ? authUser.id : existing.activatedByUserId,
        activatedAt: isActivating ? now : existing.activatedAt,
        rejectionReason: targetStatus === 'rejected' ? reason : (isActivating ? '' : existing.rejectionReason || ''),
        rejectedByUserId: targetStatus === 'rejected' ? authUser.id : (isActivating ? null : existing.rejectedByUserId),
        rejectedAt: targetStatus === 'rejected' ? now : (isActivating ? null : existing.rejectedAt),
      },
      authUser
    );

    // Enable linked user login ONLY when accountStatus is 'active'.
    // When moving to pending/rejected/suspended, disable login + revoke sessions + disconnect SSE.
    // Never silently swallow a linked-user sync failure (causes active customer with disabled login).
    let userActive = null;
    if (customer?.userId) {
      const shouldAllowLogin = targetStatus === 'active';
      try {
        const toggleRes = await toggleCustomerLinkedUserStatus(customer.id, shouldAllowLogin, authUser);
        userActive = Boolean(toggleRes?.isActive);
      } catch (toggleErr) {
        // Best-effort rollback so customers.account_status and users.is_active never diverge
        await updateCustomer(
          req.params.id,
          {
            accountStatus: previousStatus,
            activationNotes: existing.activationNotes || '',
            activatedByUserId: existing.activatedByUserId || null,
            activatedAt: existing.activatedAt || null,
            rejectionReason: existing.rejectionReason || '',
            rejectedByUserId: existing.rejectedByUserId || null,
            rejectedAt: existing.rejectedAt || null,
          },
          authUser
        ).catch(() => {});
        throw toggleErr;
      }
      if (!shouldAllowLogin) {
        await revokeAllUserSessions(customer.userId).catch(() => {});
        disconnectRealtimeClients({ userId: customer.userId });
      }
    }

    await recordCustomerActivationLog({
      customerId: customer.id,
      userId: customer.userId || null,
      action:
        targetStatus === 'active'
          ? previousStatus === 'suspended' || previousStatus === 'rejected'
            ? 'reactivated'
            : 'activated'
          : targetStatus === 'rejected'
          ? 'rejected'
          : targetStatus === 'suspended'
          ? 'suspended'
          : 'registered',
      previousStatus,
      newStatus: targetStatus,
      reason,
      actorUserId: authUser.id,
      actorName: authUser.fullName || authUser.username,
    }).catch(() => {});

    // Notify the customer persistently + SSE + Push
    const notifMeta =
      targetStatus === 'active'
        ? {
            type: 'account_activated',
            severity: 'success',
            title: 'تم تفعيل حسابك بنجاح',
            body: 'يمكنك الآن إرسال طلبات الشراء والاستفادة من جميع خدمات تجارتي ستور.',
          }
        : targetStatus === 'rejected'
        ? {
            type: 'account_rejected',
            severity: 'error',
            title: 'تم رفض طلب تفعيل حسابك',
            body: reason ? `السبب: ${reason} — يمكنك التواصل مع خدمة العملاء للمساعدة.` : 'يرجى التواصل مع خدمة العملاء للمساعدة.',
          }
        : targetStatus === 'suspended'
        ? {
            type: 'account_suspended',
            severity: 'error',
            title: 'تم إيقاف حسابك مؤقتًا',
            body: reason ? `السبب: ${reason}` : 'يرجى التواصل مع الإدارة للمزيد من التفاصيل.',
          }
        : null;

    if (notifMeta && (customer.userId || customer.id)) {
      await emitCentralNotification({
        recipientRole: 'customer',
        recipientUserId: customer.userId || null,
        recipientCustomerId: customer.id,
        type: notifMeta.type,
        severity: notifMeta.severity,
        title: notifMeta.title,
        body: notifMeta.body,
        entityType: 'customer',
        entityId: customer.id,
        actionRoute: 'account',
        dedupKey: `cust-status-${customer.id}-${previousStatus}-${targetStatus}-${now}`.slice(0, 180),
        metadata: {
          accountStatus: targetStatus,
          previousStatus,
          reason,
        },
      }).catch(() => {});
    }

    // Scoped SSE account_status push strictly to this customer
    broadcastRealtimeEvent({
      type: 'account_status_changed',
      entity: 'account_status',
      method: 'POST',
      path: '/api/customers/me',
      targetUserId: customer.userId || '',
      targetCustomerId: customer.id,
    });

    let minOrderPolicy = null;
    if (isActivating && resolvedActivationMinOrder !== null) {
      await setCustomerMinOrderOverride(
        customer.id,
        resolvedActivationMinOrder,
        reason || `الحد الأدنى الإلزامي المعتمد عند تفعيل الحساب (${resolvedActivationMinOrder} ج.م)`,
        authUser,
        {
          isExempt: false,
          isTargeted: true,
          skipManagerCheck: true,
        }
      );
      minOrderPolicy = await getEffectiveMinOrderForCustomer(customer.id).catch(() => null);
      broadcastRealtimeEvent({
        type: 'data_changed',
        entity: 'min_order_settings',
        method: 'PUT',
        path: `/api/storefront/admin/min-order/customers/${customer.id}`,
        targetCustomerId: customer.id,
        targetUserId: customer.userId || '',
      });
    }

    res.json({
      ok: true,
      customer: {
        ...customer,
        ...(isActivating && resolvedActivationMinOrder !== null
          ? { minOrderAmount: resolvedActivationMinOrder }
          : {}),
      },
      userActive,
      minOrderPolicy,
    });
  })
);

export default router;
