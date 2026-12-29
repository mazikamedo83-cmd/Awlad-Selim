import { Router } from 'express';
import {
  listSalesRoutes,
  getSalesRouteById,
  createSalesRoute,
  updateSalesRoute,
  deleteSalesRoute,
  assignCustomerToRoute,
  listCustomerRouteHistory,
  listGeoGovernorates,
  listGeoCities,
  listGeoNeighborhoods,
  createCustomNeighborhood,
  updateCustomNeighborhoodCoordinates,
  resolveRouteByGeoIds,
  listUnmappedCustomerAreas,
  moveNeighborhoodBetweenRoutes,
  rebindExistingCustomersByGeo,
} from '../db/stores/routesStore.js';
import { EGYPT_GOVERNORATES, findNearestNeighborhoodByCoordinates } from '../utils/egyptLocations.js';
import {
  requireAuth,
  requireStaff,
  asyncHandler,
} from '../middleware/auth.js';
import { hasGranularPermission } from '../utils/permissions.js';
import { AppError } from '../utils/errors.js';

const router = Router();

// Public endpoint: Egypt governorates & districts/cities (legacy compatibility)
router.get(
  '/egypt-locations',
  asyncHandler(async (_req, res) => {
    res.json({ ok: true, governorates: EGYPT_GOVERNORATES });
  })
);

// Public cascading geo endpoints (strictly NO list of routes exposed!)
router.get(
  '/geo/governorates',
  asyncHandler(async (_req, res) => {
    const governorates = await listGeoGovernorates();
    res.json({ ok: true, governorates });
  })
);

router.get(
  '/geo/cities',
  asyncHandler(async (req, res) => {
    const govId = typeof req.query.governorateId === 'string'
      ? req.query.governorateId
      : (typeof req.query.governorate === 'string' ? req.query.governorate : '');
    const cities = await listGeoCities(govId);
    res.json({ ok: true, cities });
  })
);

router.get(
  '/geo/neighborhoods',
  asyncHandler(async (req, res) => {
    const cityId = typeof req.query.cityId === 'string'
      ? req.query.cityId
      : (typeof req.query.city === 'string' ? req.query.city : '');
    const govId = typeof req.query.governorateId === 'string'
      ? req.query.governorateId
      : (typeof req.query.governorate === 'string' ? req.query.governorate : '');
    // Public never leaks bound route IDs/names across all neighborhoods
    const neighborhoods = await listGeoNeighborhoods(cityId, govId, { includeRouteInfo: false });
    res.json({ ok: true, neighborhoods });
  })
);

// Public nearest-area suggestion. It returns a neighborhood only, never route or representative details.
router.get(
  '/geo/nearest-neighborhood',
  asyncHandler(async (req, res) => {
    const latitude = Number(req.query.latitude);
    const longitude = Number(req.query.longitude);
    const governorateId = typeof req.query.governorateId === 'string' ? req.query.governorateId : '';
    const cityId = typeof req.query.cityId === 'string' ? req.query.cityId : '';
    const neighborhoods = cityId ? await listGeoNeighborhoods(cityId, governorateId, { includeRouteInfo: false }) : [];
    const result = findNearestNeighborhoodByCoordinates({ latitude, longitude, governorateId, cityId, neighborhoods });
    res.json({ ok: true, ...result });
  })
);

// Public automatic resolver: returns ONLY the single route bound to the chosen neighborhood ID
router.get(
  '/resolve',
  asyncHandler(async (req, res) => {
    const governorateId = typeof req.query.governorateId === 'string' ? req.query.governorateId : '';
    const cityId = typeof req.query.cityId === 'string' ? req.query.cityId : '';
    const neighborhoodId = typeof req.query.neighborhoodId === 'string' ? req.query.neighborhoodId : '';
    const result = await resolveRouteByGeoIds({ governorateId, cityId, neighborhoodId });
    // Public registration may confirm coverage, but must never disclose route or representative identity.
    res.json({
      ok: true,
      assigned: Boolean(result.assigned),
      message: result.assigned
        ? 'تم تحديد التغطية الجغرافية بنجاح'
        : 'سيتم مراجعة التغطية الجغرافية من الإدارة',
    });
  })
);

// Legacy public endpoint retained for backward compatibility with older clients/tests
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

// Admin geo neighborhoods view (shows which route binds each neighborhood)
router.get(
  '/admin/geo/neighborhoods',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (user.role !== 'admin' && !hasGranularPermission(user, 'canViewRoutes') && !hasGranularPermission(user, 'canEditRoute') && !hasGranularPermission(user, 'canCreateRoute')) {
      throw new AppError(403, 'ليس لديك صلاحية مشاهدة ربط الأحياء', 'FORBIDDEN_PERMISSION');
    }
    const cityId = typeof req.query.cityId === 'string' ? req.query.cityId : '';
    const govId = typeof req.query.governorateId === 'string' ? req.query.governorateId : '';
    const neighborhoods = await listGeoNeighborhoods(cityId, govId, { includeRouteInfo: true });
    res.json({ ok: true, neighborhoods });
  })
);

router.post(
  '/geo/neighborhoods',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (user.role !== 'admin' && !hasGranularPermission(user, 'canCreateRoute') && !hasGranularPermission(user, 'canEditRoute')) {
      throw new AppError(403, 'ليس لديك صلاحية إضافة أحياء جديدة', 'FORBIDDEN_PERMISSION');
    }
    const neighborhood = await createCustomNeighborhood(req.body || {}, user);
    res.status(neighborhood.alreadyExists ? 200 : 201).json({ ok: true, neighborhood });
  })
);


router.put(
  '/geo/neighborhoods/:id/coordinates',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (user.role !== 'admin' && !hasGranularPermission(user, 'canCreateRoute') && !hasGranularPermission(user, 'canEditRoute')) {
      throw new AppError(403, 'ليس لديك صلاحية تعديل موقع الحي', 'FORBIDDEN_PERMISSION');
    }
    const neighborhood = await updateCustomNeighborhoodCoordinates(req.params.id, req.body || {}, user);
    res.json({ ok: true, neighborhood });
  })
);

router.get(
  '/unmapped-areas',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (user.role !== 'admin' && !hasGranularPermission(user, 'canViewRoutes') && !hasGranularPermission(user, 'canEditRoute')) {
      throw new AppError(403, 'ليس لديك صلاحية عرض المناطق غير المرتبطة', 'FORBIDDEN_PERMISSION');
    }
    const areas = await listUnmappedCustomerAreas();
    res.json({ ok: true, areas });
  })
);

router.post(
  '/rebind-existing-customers',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (user.role !== 'admin' && !hasGranularPermission(user, 'canEditRoute')) {
      throw new AppError(403, 'ليس لديك صلاحية تحديث ربط العملاء الحاليين', 'FORBIDDEN_PERMISSION');
    }
    const result = await rebindExistingCustomersByGeo(user);
    res.json({ ok: true, ...result });
  })
);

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

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (user.role !== 'admin' && !hasGranularPermission(user, 'canEditRoute')) {
      throw new AppError(403, 'ليس لديك صلاحية حذف خطوط السير', 'FORBIDDEN_PERMISSION');
    }
    const result = await deleteSalesRoute(req.params.id, user);
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/:id/move-neighborhood',
  asyncHandler(async (req, res) => {
    const user = req.auth.user;
    if (user.role !== 'admin' && !hasGranularPermission(user, 'canEditRoute')) {
      throw new AppError(403, 'ليس لديك صلاحية نقل الأحياء بين خطوط السير', 'FORBIDDEN_PERMISSION');
    }
    const result = await moveNeighborhoodBetweenRoutes(req.params.id, req.body || {}, user);
    res.json({ ok: true, ...result });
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
    const targetRouteId = req.body?.routeId ?? req.body?.salesRouteId ?? null;
    const result = await assignCustomerToRoute(
      req.params.customerId,
      targetRouteId || null,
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
