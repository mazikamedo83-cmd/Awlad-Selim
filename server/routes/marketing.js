import { Router } from 'express';
import {
  getAdminMarketingSnapshot,
  getPublishedMarketingCatalogForActor,
  createMarketingCollection,
  updateMarketingCollection,
  reorderMarketingCollections,
  deleteMarketingCollection,
  setMarketingCollectionProducts,
  assignProductsToCollections,
  createMarketingBrand,
  updateMarketingBrand,
  reorderMarketingBrands,
  deleteMarketingBrand,
  setMarketingCollectionBrands,
  createMarketingOffer,
  updateMarketingOffer,
  reorderMarketingOffers,
  deleteMarketingOffer,
  createMarketingBanner,
  updateMarketingBanner,
  reorderMarketingBanners,
  deleteMarketingBanner,
  evaluateCartPricingPreview,
} from '../db/stores/marketingStore.js';
import { getPublishedStorefront } from '../db/stores/storefrontStore.js';
import { getOffersReport } from '../db/stores/storeAnalyticsStore.js';
import {
  resolveMarketingImageInput,
  findStoredMarketingMediaFile,
} from '../utils/marketingMedia.js';
import { broadcastRealtimeEvent } from '../realtime/hub.js';
import {
  requireAuth,
  requireAuthWithQueryToken,
  requireStaff,
  requireAnyPermission,
  asyncHandler,
} from '../middleware/auth.js';
import { AppError } from '../utils/errors.js';

const router = Router();

// Media retrieval supports <img> tag query tokens securely via requireAuthWithQueryToken
router.get(
  '/media/:fileName',
  requireAuthWithQueryToken,
  asyncHandler(async (req, res) => {
    const found = findStoredMarketingMediaFile(req.params.fileName);
    if (!found) {
      return res.status(404).json({ ok: false, code: 'MEDIA_NOT_FOUND', error: 'ملف الصورة غير موجود' });
    }
    res.setHeader('Content-Type', found.mimeType);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.sendFile(found.filePath);
  })
);

router.use(requireAuth);

const requireMarketingManager = [
  requireStaff,
  requireAnyPermission('canManageMarketing'),
];

function emitMarketingSyncBroadcast(req, pathSuffix) {
  try {
    broadcastRealtimeEvent({
      type: 'data_changed',
      entity: 'marketing',
      method: req.method || 'POST',
      path: `/api/marketing${pathSuffix}`,
      originDeviceId: String(req.get('x-device-id') || req.auth?.deviceId || ''),
      actorUserId: String(req.auth?.user?.id || ''),
    });
  } catch {
    // non-fatal realtime broadcast
  }
}

router.get(
  '/published',
  asyncHandler(async (req, res) => {
    const publishedStorefront = await getPublishedStorefront();
    const rawSince = req.query?.sinceVersion;
    const sinceVersion = rawSince !== undefined && rawSince !== '' && Number.isFinite(Number(rawSince))
      ? Number(rawSince)
      : null;
    const marketing = await getPublishedMarketingCatalogForActor(req.auth, {
      publishedStorefront,
      sinceVersion,
    });
    res.json({
      ok: true,
      notModified: Boolean(marketing.notModified),
      version: marketing.version,
      marketing,
    });
  })
);

router.post(
  '/preview-cart',
  asyncHandler(async (req, res) => {
    const preview = await evaluateCartPricingPreview(req.body || {}, req.auth);
    res.json({ ok: true, preview });
  })
);

router.get(
  '/admin',
  ...requireMarketingManager,
  asyncHandler(async (_req, res) => {
    const snapshot = await getAdminMarketingSnapshot();
    res.json({ ok: true, ...snapshot });
  })
);

router.post(
  '/media/upload',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const raw = req.body?.dataUrl ?? req.body?.imageUrl ?? req.body?.image;
    if (!raw || typeof raw !== 'string') {
      throw new AppError(400, 'بيانات الصورة مطلوبة للرفع', 'MISSING_MEDIA_PAYLOAD');
    }
    const imageUrl = resolveMarketingImageInput(raw, {
      scope: req.body?.scope || 'upload',
      entityKey: req.body?.entityId || '',
    });
    res.json({ ok: true, imageUrl });
  })
);

router.post(
  '/publish',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    emitMarketingSyncBroadcast(req, '/publish');
    const snapshot = await getAdminMarketingSnapshot();
    res.json({ ok: true, publishedAt: new Date().toISOString(), ...snapshot });
  })
);

const marketingIdempotencyCache = new Map();

function checkMarketingIdempotency(req, scope) {
  const rawKey = String(req.get('x-idempotency-key') || req.body?.idempotencyKey || '').trim();
  if (!rawKey) return null;
  const fullKey = `${scope}:${rawKey}`;
  const hit = marketingIdempotencyCache.get(fullKey);
  if (hit && Date.now() - hit.ts < 5 * 60 * 1000) {
    return hit.payload;
  }
  return { storeKey: fullKey };
}

function saveMarketingIdempotency(storeKey, payload) {
  if (!storeKey) return;
  if (marketingIdempotencyCache.size > 200) {
    const first = marketingIdempotencyCache.keys().next().value;
    if (first) marketingIdempotencyCache.delete(first);
  }
  marketingIdempotencyCache.set(storeKey, { payload, ts: Date.now() });
}

// --- COLLECTIONS TREE ---
router.post(
  '/collections',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const idem = checkMarketingIdempotency(req, 'col');
    if (idem && !idem.storeKey) {
      return res.status(200).json({ ok: true, ...idem, deduplicated: true });
    }
    const result = await createMarketingCollection(req.body || {}, req.auth.user);
    if (idem?.storeKey) saveMarketingIdempotency(idem.storeKey, result);
    emitMarketingSyncBroadcast(req, '/collections');
    res.status(201).json({ ok: true, ...result });
  })
);

router.put(
  '/collections/reorder',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const result = await reorderMarketingCollections(items, req.auth.user);
    emitMarketingSyncBroadcast(req, '/collections/reorder');
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/collections/assign-products',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const result = await assignProductsToCollections(req.body || {}, req.auth.user);
    emitMarketingSyncBroadcast(req, '/collections/assign-products');
    res.json({ ok: true, ...result });
  })
);

router.put(
  '/collections/:id',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const result = await updateMarketingCollection(req.params.id, req.body || {}, req.auth.user);
    emitMarketingSyncBroadcast(req, `/collections/${req.params.id}`);
    res.json({ ok: true, ...result });
  })
);

router.put(
  '/collections/:id/products',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const productIds = Array.isArray(req.body?.productIds) ? req.body.productIds : [];
    const result = await setMarketingCollectionProducts(req.params.id, productIds, req.auth.user);
    emitMarketingSyncBroadcast(req, `/collections/${req.params.id}/products`);
    res.json(result);
  })
);

router.put(
  '/collections/:id/brands',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const brandIds = Array.isArray(req.body?.brandIds) ? req.body.brandIds : [];
    const result = await setMarketingCollectionBrands(req.params.id, brandIds, req.auth.user);
    emitMarketingSyncBroadcast(req, `/collections/${req.params.id}/brands`);
    res.json(result);
  })
);

router.delete(
  '/collections/:id',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const force = req.query?.force === 'true' || req.body?.force === true;
    const result = await deleteMarketingCollection(req.params.id, { force }, req.auth.user);
    emitMarketingSyncBroadcast(req, `/collections/${req.params.id}`);
    res.json(result);
  })
);

// --- BRANDS / COMPANIES ---
router.post(
  '/brands',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const idem = checkMarketingIdempotency(req, 'brand');
    if (idem && !idem.storeKey) {
      return res.status(200).json({ ok: true, ...idem, deduplicated: true });
    }
    const result = await createMarketingBrand(req.body || {}, req.auth.user);
    if (idem?.storeKey) saveMarketingIdempotency(idem.storeKey, result);
    emitMarketingSyncBroadcast(req, '/brands');
    res.status(201).json({ ok: true, ...result });
  })
);

router.put(
  '/brands/reorder',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const result = await reorderMarketingBrands(items, req.auth.user);
    emitMarketingSyncBroadcast(req, '/brands/reorder');
    res.json({ ok: true, ...result });
  })
);

router.put(
  '/brands/:id',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const result = await updateMarketingBrand(req.params.id, req.body || {}, req.auth.user);
    emitMarketingSyncBroadcast(req, `/brands/${req.params.id}`);
    res.json({ ok: true, ...result });
  })
);

router.delete(
  '/brands/:id',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const force = req.query?.force === 'true' || req.body?.force === true;
    const result = await deleteMarketingBrand(req.params.id, { force }, req.auth.user);
    emitMarketingSyncBroadcast(req, `/brands/${req.params.id}`);
    res.json(result);
  })
);

// --- OFFERS ---
router.post(
  '/offers',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const idem = checkMarketingIdempotency(req, 'offer');
    if (idem && !idem.storeKey) {
      return res.status(200).json({ ok: true, ...idem, deduplicated: true });
    }
    const result = await createMarketingOffer(req.body || {}, req.auth.user);
    if (idem?.storeKey) saveMarketingIdempotency(idem.storeKey, result);
    emitMarketingSyncBroadcast(req, '/offers');
    res.status(201).json({ ok: true, ...result });
  })
);

router.get(
  '/offers-report',
  requireStaff,
  requireAnyPermission('canViewReports', 'canManageMarketing'),
  asyncHandler(async (req, res) => {
    const report = await getOffersReport(req.query || {}, req.auth.user);
    res.json({ ok: true, report });
  })
);

router.put(
  '/offers/reorder',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const result = await reorderMarketingOffers(items, req.auth.user);
    emitMarketingSyncBroadcast(req, '/offers/reorder');
    res.json({ ok: true, ...result });
  })
);

router.put(
  '/offers/:id',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const result = await updateMarketingOffer(req.params.id, req.body || {}, req.auth.user);
    emitMarketingSyncBroadcast(req, `/offers/${req.params.id}`);
    res.json({ ok: true, ...result });
  })
);

router.delete(
  '/offers/:id',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const result = await deleteMarketingOffer(req.params.id, req.auth.user);
    emitMarketingSyncBroadcast(req, `/offers/${req.params.id}`);
    res.json(result);
  })
);

// --- BANNERS ---
router.post(
  '/banners',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const idem = checkMarketingIdempotency(req, 'banner');
    if (idem && !idem.storeKey) {
      return res.status(200).json({ ok: true, ...idem, deduplicated: true });
    }
    const result = await createMarketingBanner(req.body || {}, req.auth.user);
    if (idem?.storeKey) saveMarketingIdempotency(idem.storeKey, result);
    emitMarketingSyncBroadcast(req, '/banners');
    res.status(201).json({ ok: true, ...result });
  })
);

router.put(
  '/banners/reorder',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const result = await reorderMarketingBanners(items, req.auth.user);
    emitMarketingSyncBroadcast(req, '/banners/reorder');
    res.json({ ok: true, ...result });
  })
);

router.put(
  '/banners/:id',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const result = await updateMarketingBanner(req.params.id, req.body || {}, req.auth.user);
    emitMarketingSyncBroadcast(req, `/banners/${req.params.id}`);
    res.json({ ok: true, ...result });
  })
);

router.delete(
  '/banners/:id',
  ...requireMarketingManager,
  asyncHandler(async (req, res) => {
    const result = await deleteMarketingBanner(req.params.id, req.auth.user);
    emitMarketingSyncBroadcast(req, `/banners/${req.params.id}`);
    res.json(result);
  })
);

export default router;
