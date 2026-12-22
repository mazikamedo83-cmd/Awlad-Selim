import { Router } from 'express';
import {
  listSalesRoutes,
  getSalesRouteById,
  createSalesRoute,
  updateSalesRoute,
  assignCustomerToRoute,
  listCustomerRouteHistory,
} from '../db/stores/routesStore.js';
import { EGYPT_GOVERNORATES } from '../utils/egyptLocations.js';
import {
  requireAuth,
  requireStaff,
  asyncHandler,
} from '../middleware/auth.js';
import { hasGranularPermission } from '../utils/permissions.js';
import { AppError } from '../utils/errors.js';

const router = Router();

// Public endpoint: Egypt governorates & districts/cities (strictly independent of sales routes)
router.get(
  '/egypt-locations',
  asyncHandler(async (_req, res) => {
    res.json({ ok: true, governorates: EGYPT_GOVERNORATES });
  })
);

// Public endpoint: Active & registration-visible sales routes ONLY (for new customer registration form)
router.get(
  '/public',
  asyncHandler(async (_req, res) => {
    const routes = await listSalesRoutes({ publicOnly: true });
    res.json({
      ok: true,
      routes: routes.map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description || '',
      })),
    });
  })
);

router.use(requireAuth);
router.use(requireStaff);

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (user.role !== 'admin' && user.role !== 'representative' && !hasGranularPermission(user, 'canViewRoutes')) {
      throw new AppError(403, 'ليس لديك صلاحية مشاهدة خطوط السير', 'FORBIDDEN_PERMISSION');
    }
    const routes = await listSalesRoutes({ includeInactive: user.role === 'admin' || hasGranularPermission(user, 'canEditRoute') });
    if (user.role === 'representative') {
      const repId = req.auth.representativeProfile?.id;
      const scoped = repId ? routes.filter((r) => r.representativeId === repId && r.status === 'active') : [];
      return res.json({ ok: true, routes: scoped });
    }
    res.json({ ok: true, routes });
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (user.role !== 'admin' && !hasGranularPermission(user, 'canViewRoutes')) {
      throw new AppError(403, 'ليس لديك صلاحية مشاهدة خط السير', 'FORBIDDEN_PERMISSION');
    }
    const route = await getSalesRouteById(req.params.id);
    if (!route) throw new AppError(404, 'خط السير غير موجود', 'ROUTE_NOT_FOUND');
    res.json({ ok: true, route });
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (user.role !== 'admin' && !hasGranularPermission(user, 'canCreateRoute')) {
      throw new AppError(403, 'ليس لديك صلاحية إنشاء خطوط سير جديدة', 'FORBIDDEN_PERMISSION');
    }
    const route = await createSalesRoute(req.body || {}, user);
    res.status(201).json({ ok: true, route });
  })
);

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (user.role !== 'admin' && !hasGranularPermission(user, 'canEditRoute')) {
      throw new AppError(403, 'ليس لديك صلاحية تعديل خطوط السير', 'FORBIDDEN_PERMISSION');
    }
    const route = await updateSalesRoute(req.params.id, req.body || {}, user);
    res.json({ ok: true, route });
  })
);

router.post(
  '/:id/assign-rep',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (user.role !== 'admin' && !hasGranularPermission(user, 'canAssignRouteRep') && !hasGranularPermission(user, 'canChangeRouteRep')) {
      throw new AppError(403, 'ليس لديك صلاحية تعيين مندوب على خط السير', 'FORBIDDEN_PERMISSION');
    }
    const route = await updateSalesRoute(
      req.params.id,
      { representativeId: req.body?.representativeId || null },
      user
    );
    res.json({ ok: true, route });
  })
);

router.post(
  '/customers/:customerId/assign',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (user.role !== 'admin' && !hasGranularPermission(user, 'canTransferCustomerRoute') && !hasGranularPermission(user, 'canChangeCustomerRoute')) {
      throw new AppError(403, 'ليس لديك صلاحية نقل أو اعتماد خط سير العميل', 'FORBIDDEN_PERMISSION');
    }
    const result = await assignCustomerToRoute(
      req.params.customerId,
      req.body?.routeId || null,
      user,
      req.body?.reason || ''
    );
    res.json({ ok: true, ...result });
  })
);

router.get(
  '/customers/:customerId/history',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (user.role !== 'admin' && !hasGranularPermission(user, 'canViewRoutes') && !hasGranularPermission(user, 'canViewCustomers')) {
      throw new AppError(403, 'ليس لديك صلاحية مشاهدة سجل خطوط سير العميل', 'FORBIDDEN_PERMISSION');
    }
    const history = await listCustomerRouteHistory(req.params.customerId);
    res.json({ ok: true, history });
  })
);

export default router;
