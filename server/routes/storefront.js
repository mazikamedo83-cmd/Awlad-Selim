import { Router } from 'express';
import {
  getPublishedStorefront,
  getAdminStorefront,
  saveStorefrontDraft,
  publishStorefront,
  getCustomerFavorites,
  setCustomerFavorites,
  toggleCustomerFavorite,
  getCustomerCart,
  saveCustomerCart,
  clearCustomerCart,
} from '../db/stores/storefrontStore.js';
import {
  createAvailabilityRequest,
  listAvailabilityRequests,
  updateAvailabilityRequestStatus,
} from '../db/stores/stockAvailabilityStore.js';
import { broadcastRealtimeEvent } from '../realtime/hub.js';
import { requireAuth, requireStaff, requirePermission, requireAnyPermission, asyncHandler } from '../middleware/auth.js';
import { AppError } from '../utils/errors.js';
import {
  getEffectiveMinOrderForCustomer,
  getMinOrderAdminSettings,
  updateGlobalMinOrderAmount,
  setCustomerMinOrderOverride,
  setCustomerMinOrderFlags,
  bulkSetCustomerMinOrderOverrides,
  bulkSetCustomerMinOrderFlags,
  clearCustomerMinOrderOverride,
} from '../db/stores/minOrderStore.js';

const router = Router();

router.use(requireAuth);

router.get(
  '/published',
  asyncHandler(async (_req, res) => {
    const storefront = await getPublishedStorefront();
    res.json({ ok: true, storefront });
  })
);

router.get(
  '/admin',
  requireStaff,
  requireAnyPermission('canManageMarketing', 'canManageSettings'),
  asyncHandler(async (_req, res) => {
    const data = await getAdminStorefront();
    res.json({ ok: true, ...data });
  })
);

router.put(
  '/draft',
  requireStaff,
  requireAnyPermission('canManageMarketing', 'canManageSettings'),
  asyncHandler(async (req, res) => {
    const result = await saveStorefrontDraft(req.body || {}, req.auth.user);
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/publish',
  requireStaff,
  requireAnyPermission('canManageMarketing', 'canManageSettings'),
  asyncHandler(async (req, res) => {
    const result = await publishStorefront(req.body || {}, req.auth.user);
    res.json({ ok: true, ...result });
  })
);

router.get(
  '/favorites',
  asyncHandler(async (req, res) => {
    if (req.auth.user.role !== 'customer' || !req.auth.customerProfile) {
      return res.json({ ok: true, favoriteProductIds: [] });
    }
    const favoriteProductIds = await getCustomerFavorites(req.auth.customerProfile.id);
    res.json({ ok: true, favoriteProductIds });
  })
);

router.put(
  '/favorites',
  asyncHandler(async (req, res) => {
    if (req.auth.user.role !== 'customer') {
      throw new AppError(403, 'قائمة المفضلة مخصصة لحسابات العملاء فقط', 'CUSTOMER_ONLY');
    }
    if (!req.auth.customerProfile) {
      throw new AppError(404, 'حسابك غير مربوط بملف عميل', 'CUSTOMER_PROFILE_REQUIRED');
    }
    const favoriteProductIds = await setCustomerFavorites(
      req.auth.customerProfile.id,
      req.body?.favoriteProductIds || req.body?.productIds || []
    );
    res.json({ ok: true, favoriteProductIds });
  })
);

router.post(
  '/favorites/toggle',
  asyncHandler(async (req, res) => {
    if (req.auth.user.role !== 'customer') {
      throw new AppError(403, 'قائمة المفضلة مخصصة لحسابات العملاء فقط', 'CUSTOMER_ONLY');
    }
    if (!req.auth.customerProfile) {
      throw new AppError(404, 'حسابك غير مربوط بملف عميل', 'CUSTOMER_PROFILE_REQUIRED');
    }
    const result = await toggleCustomerFavorite(req.auth.customerProfile.id, req.body?.productId);
    res.json({ ok: true, ...result });
  })
);

// --- Persistent Customer Cart (Server-Side Revisioning & Tombstone DELETE) ---
function assertCustomerCartOwnership(req) {
  if (req.auth.user?.role !== 'customer') {
    throw new AppError(403, 'سلة الشراء مخصصة لحسابات العملاء فقط', 'CUSTOMER_ONLY');
  }
  const profileId = String(req.auth.customerProfile?.id || '').trim();
  if (!profileId) {
    throw new AppError(404, 'حسابك غير مربوط بملف عميل', 'CUSTOMER_PROFILE_REQUIRED');
  }
  const requestedId = String(req.body?.customerId || req.query?.customerId || '').trim();
  if (requestedId && requestedId !== profileId) {
    throw new AppError(403, 'غير مصرح لك بالوصول إلى سلة عميل آخر', 'CUSTOMER_SCOPE_VIOLATION');
  }
  return profileId;
}

router.get(
  '/cart',
  asyncHandler(async (req, res) => {
    const customerId = assertCustomerCartOwnership(req);
    const cart = await getCustomerCart(customerId);
    res.json({ ok: true, cart });
  })
);

router.put(
  '/cart',
  asyncHandler(async (req, res) => {
    const customerId = assertCustomerCartOwnership(req);
    const mutationId = String(req.get('idempotency-key') || req.get('x-idempotency-key') || req.body?.mutationId || '').trim();
    const result = await saveCustomerCart(customerId, {
      ...(req.body || {}),
      mutationId,
    });
    res.json({ ok: true, ...result });
  })
);

router.delete(
  '/cart',
  asyncHandler(async (req, res) => {
    const customerId = assertCustomerCartOwnership(req);
    const mutationId = String(req.get('idempotency-key') || req.get('x-idempotency-key') || req.body?.mutationId || req.query?.mutationId || '').trim();
    const result = await clearCustomerCart(customerId, { mutationId });
    res.json({ ok: true, ...result });
  })
);

// --- Stock Availability Requests ("اطلب نوفرهالك") ---
router.get(
  '/availability-requests',
  asyncHandler(async (req, res) => {
    const data = await listAvailabilityRequests(req.auth, {
      status: req.query?.status,
      productId: req.query?.productId,
      search: req.query?.search,
    });
    res.json({ ok: true, ...data });
  })
);

router.post(
  '/availability-requests',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (
      u.role !== 'customer' &&
      u.role !== 'admin' &&
      !u.permissions?.canManageSales &&
      !u.permissions?.canManageInventory &&
      !u.permissions?.canAdd
    ) {
      throw new AppError(403, 'ليس لديك صلاحية تسجيل طلبات توفير الأصناف', 'FORBIDDEN');
    }
    const idempotencyKey = String(req.get('x-idempotency-key') || req.body?.idempotencyKey || '').trim();
    const out = await createAvailabilityRequest(
      {
        ...(req.body || {}),
        idempotencyKey,
        originDeviceId: req.get('x-device-id') || req.auth.deviceId || '',
      },
      req.auth
    );
    try {
      broadcastRealtimeEvent({
        type: 'data_changed',
        entity: 'availability_requests',
        method: 'POST',
        path: '/api/storefront/availability-requests',
        originDeviceId: String(req.get('x-device-id') || req.auth.deviceId || ''),
        actorUserId: String(req.auth.user?.id || ''),
        targetCustomerId: out.request?.customerId || undefined,
      });
    } catch {
      // non-fatal realtime broadcast
    }
    res.status(out.deduplicated ? 200 : 201).json({ ok: true, ...out });
  })
);

router.get(
  '/admin/availability-requests',
  requireStaff,
  requireAnyPermission(
    'canManageInventory',
    'canManageSales',
    'canManagePurchases',
    'canManageMarketing',
    'canViewReports',
    'canApprove'
  ),
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'representative') {
      throw new AppError(403, 'هذا المسار مخصص للإدارة فقط', 'FORBIDDEN');
    }
    const data = await listAvailabilityRequests(req.auth, {
      status: req.query?.status,
      productId: req.query?.productId,
      search: req.query?.search,
    });
    res.json({ ok: true, ...data });
  })
);

router.patch(
  '/admin/availability-requests/:id/status',
  requireStaff,
  requireAnyPermission(
    'canManageInventory',
    'canManageSales',
    'canManagePurchases',
    'canManageMarketing',
    'canViewReports',
    'canApprove'
  ),
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'representative') {
      throw new AppError(403, 'هذا المسار مخصص للإدارة فقط', 'FORBIDDEN');
    }
    const request = await updateAvailabilityRequestStatus(req.params.id, req.body || {}, req.auth.user);
    try {
      broadcastRealtimeEvent({
        type: 'data_changed',
        entity: 'availability_requests',
        method: 'PATCH',
        path: `/api/storefront/admin/availability-requests/${req.params.id}/status`,
        originDeviceId: String(req.get('x-device-id') || req.auth.deviceId || ''),
        actorUserId: String(req.auth.user?.id || ''),
        targetCustomerId: request?.customerId || undefined,
      });
    } catch {
      // non-fatal realtime broadcast
    }
    res.json({ ok: true, request });
  })
);

// --- Minimum Order Value Policy (Global Default + Per-Customer & Bulk Overrides) ---
router.get(
  '/min-order/me',
  asyncHandler(async (req, res) => {
    const isCustomer = req.auth.user?.role === 'customer';
    const customerId = isCustomer
      ? req.auth.customerProfile?.id || null
      : (typeof req.query?.customerId === 'string' ? req.query.customerId.trim() : null);
    const policy = await getEffectiveMinOrderForCustomer(customerId);
    res.json({ ok: true, policy });
  })
);

router.get(
  '/admin/min-order',
  requireStaff,
  requirePermission('canManageSettings'),
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'representative') {
      throw new AppError(403, 'هذا المسار مخصص للإدارة فقط', 'FORBIDDEN');
    }
    const settings = await getMinOrderAdminSettings();
    res.json({ ok: true, ...settings });
  })
);

router.put(
  '/admin/min-order/global',
  requireStaff,
  requirePermission('canManageSettings'),
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'representative') {
      throw new AppError(403, 'هذا المسار مخصص للإدارة فقط', 'FORBIDDEN');
    }
    const settings = await updateGlobalMinOrderAmount(
      {
        ...(req.body?.defaultMinOrderAmount !== undefined || req.body?.amount !== undefined
          ? { defaultMinOrderAmount: req.body?.defaultMinOrderAmount ?? req.body?.amount }
          : {}),
        ...(req.body?.isEnabled !== undefined ? { isEnabled: req.body.isEnabled } : {}),
        ...(req.body?.scopeMode !== undefined ? { scopeMode: req.body.scopeMode } : {}),
      },
      req.auth.user
    );
    try {
      broadcastRealtimeEvent({
        type: 'data_changed',
        entity: 'min_order_settings',
        method: 'PUT',
        path: '/api/storefront/admin/min-order/global',
        actorUserId: String(req.auth.user?.id || ''),
      });
    } catch {
      // non-fatal realtime broadcast
    }
    res.json({ ok: true, ...settings });
  })
);

router.put(
  '/admin/min-order/customers/:customerId',
  requireStaff,
  requirePermission('canManageSettings'),
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'representative') {
      throw new AppError(403, 'هذا المسار مخصص للإدارة فقط', 'FORBIDDEN');
    }
    const settings = await setCustomerMinOrderOverride(
      req.params.customerId,
      req.body?.minOrderAmount ?? req.body?.amount,
      req.body?.notes || '',
      req.auth.user
    );
    try {
      broadcastRealtimeEvent({
        type: 'data_changed',
        entity: 'min_order_settings',
        method: 'PUT',
        path: `/api/storefront/admin/min-order/customers/${req.params.customerId}`,
        actorUserId: String(req.auth.user?.id || ''),
        targetCustomerId: req.params.customerId,
      });
    } catch {
      // non-fatal realtime broadcast
    }
    res.json({ ok: true, ...settings });
  })
);

router.put(
  '/admin/min-order/customers/:customerId/flags',
  requireStaff,
  requirePermission('canManageSettings'),
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'representative') {
      throw new AppError(403, 'هذا المسار مخصص للإدارة فقط', 'FORBIDDEN');
    }
    const settings = await setCustomerMinOrderFlags(
      req.params.customerId,
      {
        isExempt: req.body?.isExempt,
        isTargeted: req.body?.isTargeted,
        notes: req.body?.notes,
      },
      req.auth.user
    );
    try {
      broadcastRealtimeEvent({
        type: 'data_changed',
        entity: 'min_order_settings',
        method: 'PUT',
        path: `/api/storefront/admin/min-order/customers/${req.params.customerId}/flags`,
        actorUserId: String(req.auth.user?.id || ''),
        targetCustomerId: req.params.customerId,
      });
    } catch {
      // non-fatal realtime broadcast
    }
    res.json({ ok: true, ...settings });
  })
);

router.post(
  '/admin/min-order/customers/bulk',
  requireStaff,
  requirePermission('canManageSettings'),
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'representative') {
      throw new AppError(403, 'هذا المسار مخصص للإدارة فقط', 'FORBIDDEN');
    }
    const result = await bulkSetCustomerMinOrderOverrides(
      req.body?.customerIds,
      req.body?.minOrderAmount ?? req.body?.amount,
      req.body?.notes || '',
      req.auth.user
    );
    try {
      broadcastRealtimeEvent({
        type: 'data_changed',
        entity: 'min_order_settings',
        method: 'POST',
        path: '/api/storefront/admin/min-order/customers/bulk',
        actorUserId: String(req.auth.user?.id || ''),
      });
    } catch {
      // non-fatal realtime broadcast
    }
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/admin/min-order/customers/bulk-flags',
  requireStaff,
  requirePermission('canManageSettings'),
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'representative') {
      throw new AppError(403, 'هذا المسار مخصص للإدارة فقط', 'FORBIDDEN');
    }
    const result = await bulkSetCustomerMinOrderFlags(
      req.body?.customerIds,
      {
        isExempt: req.body?.isExempt,
        isTargeted: req.body?.isTargeted,
        clearOverride: Boolean(req.body?.clearOverride),
        notes: req.body?.notes,
      },
      req.auth.user
    );
    try {
      broadcastRealtimeEvent({
        type: 'data_changed',
        entity: 'min_order_settings',
        method: 'POST',
        path: '/api/storefront/admin/min-order/customers/bulk-flags',
        actorUserId: String(req.auth.user?.id || ''),
      });
    } catch {
      // non-fatal realtime broadcast
    }
    res.json({ ok: true, ...result });
  })
);

router.delete(
  '/admin/min-order/customers/:customerId',
  requireStaff,
  requirePermission('canManageSettings'),
  asyncHandler(async (req, res) => {
    if (req.auth.user?.role === 'representative') {
      throw new AppError(403, 'هذا المسار مخصص للإدارة فقط', 'FORBIDDEN');
    }
    const settings = await clearCustomerMinOrderOverride(req.params.customerId, req.auth.user);
    try {
      broadcastRealtimeEvent({
        type: 'data_changed',
        entity: 'min_order_settings',
        method: 'DELETE',
        path: `/api/storefront/admin/min-order/customers/${req.params.customerId}`,
        actorUserId: String(req.auth.user?.id || ''),
        targetCustomerId: req.params.customerId,
      });
    } catch {
      // non-fatal realtime broadcast
    }
    res.json({ ok: true, ...settings });
  })
);

export default router;
