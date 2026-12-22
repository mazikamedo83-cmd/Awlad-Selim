import fs from 'node:fs';
import { Router } from 'express';
import {
  listProducts,
  listProductGroups,
  createProductGroup,
  updateProductGroup,
  reorderProductGroups,
  deleteProductGroup,
  listCategories,
  listProductUnits,
  createProduct,
  updateProduct,
  deleteProduct,
  createCategory,
  updateCategory,
  reorderProductCategories,
  deleteCategory,
  createProductUnit,
  updateProductUnit,
  deleteProductUnit,
  getSystemSettingsSafe,
  deleteImportedProductsBatch,
  checkProductDuplicate,
  previewNextProductCode,
} from '../db/stores/catalogStore.js';
import {
  requireAuth,
  requireAuthWithQueryToken,
  requireStaff,
  requirePermission,
  asyncHandler,
} from '../middleware/auth.js';
import { hasGranularPermission, hasGranularPerm } from '../db/stores/mode.js';
import { sanitizeProductForRepresentative } from '../utils/errors.js';
import { findStoredProductImageFile } from '../utils/productMedia.js';
import { findStoredTaxonomyImageFile } from '../utils/taxonomyMedia.js';

const router = Router();

router.get(
  '/:id/image',
  requireAuthWithQueryToken,
  asyncHandler(async (req, res) => {
    const rawId = String(req.params.id || '');
    if (!rawId || rawId.includes('\0') || rawId.includes('/') || rawId.includes('\\') || rawId.includes('..')) {
      return res.status(400).json({ ok: false, code: 'INVALID_PRODUCT_IMAGE_ID', error: 'معرف صورة الصنف غير صالح' });
    }
    const found = findStoredProductImageFile(rawId);
    if (!found) {
      return res.status(404).json({ ok: false, code: 'PRODUCT_IMAGE_NOT_FOUND', error: 'صورة الصنف غير موجودة' });
    }
    try {
      const stat = fs.statSync(found.filePath);
      const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
      res.setHeader('ETag', etag);
      if (req.get('if-none-match') === etag) {
        return res.status(304).end();
      }
    } catch {
      // Fallback if stat fails
    }
    res.setHeader('Content-Type', found.mimeType);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.sendFile(found.filePath);
  })
);

function createTaxonomyImageGetHandler(kind) {
  return asyncHandler(async (req, res) => {
    const rawId = String(req.params.id || '');
    if (!rawId || rawId.includes('\0') || rawId.includes('/') || rawId.includes('\\') || rawId.includes('..')) {
      return res.status(400).json({ ok: false, code: 'INVALID_TAXONOMY_IMAGE_ID', error: 'معرف الصورة غير صالح' });
    }
    const found = findStoredTaxonomyImageFile(kind, rawId);
    if (!found) {
      return res.status(404).json({ ok: false, code: 'TAXONOMY_IMAGE_NOT_FOUND', error: 'الصورة غير موجودة' });
    }
    try {
      const stat = fs.statSync(found.filePath);
      const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
      res.setHeader('ETag', etag);
      if (req.get('if-none-match') === etag) {
        return res.status(304).end();
      }
    } catch {
      // Fallback if stat fails
    }
    res.setHeader('Content-Type', found.mimeType);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.sendFile(found.filePath);
  });
}

router.get('/groups/:id/image', requireAuthWithQueryToken, createTaxonomyImageGetHandler('groups'));
router.get('/categories/:id/image', requireAuthWithQueryToken, createTaxonomyImageGetHandler('categories'));

router.use(requireAuth);

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const isCustomer = req.auth.user.role === 'customer';
    const isRep = req.auth.user.role === 'representative';
    const settings = await getSystemSettingsSafe();
    const allowCustomerPriceView = Boolean(settings.mobileConfig?.allowCustomerPriceView);
    if (isCustomer && settings.mobileConfig?.enableCustomerApp === false) {
      return res.status(403).json({
        ok: false,
        code: 'CUSTOMER_APP_DISABLED',
        error: 'تطبيق العملاء متوقف حاليًا من إعدادات الإدارة.',
      });
    }
    const customerChannel = isCustomer
      ? (req.auth.customerProfile?.defaultSaleChannel === 'retail' ? 'retail' : 'wholesale')
      : null;
    const requestedChannel = String(req.query?.channel || req.query?.saleChannel || '').trim().toLowerCase();
    const saleChannel = isCustomer
      ? (requestedChannel === 'retail' || requestedChannel === 'wholesale' ? requestedChannel : customerChannel)
      : null;
    const products = await listProducts({
      forCustomer: isCustomer,
      forRepresentative: isRep,
      allowCustomerPriceView,
      saleChannel,
    });
    res.json({ ok: true, products, mobileConfig: settings.mobileConfig });
  })
);

router.get(
  '/next-code',
  requireStaff,
  asyncHandler(async (_req, res) => {
    const code = await previewNextProductCode();
    res.json({ ok: true, code });
  })
);

const requireManageCategories = (req, res, next) => {
  if (!hasGranularPermission(req.auth?.user, 'canManageCategories', 'canManageInventory')) {
    return res.status(403).json({
      ok: false,
      code: 'FORBIDDEN_PERMISSION',
      error: 'ليس لديك صلاحية إدارة الأقسام الرئيسية والمجموعات',
    });
  }
  return next();
};

router.get(
  '/groups',
  asyncHandler(async (_req, res) => {
    const productGroups = await listProductGroups();
    res.json({ ok: true, productGroups });
  })
);

router.post(
  '/groups/reorder',
  requireStaff,
  requireManageCategories,
  asyncHandler(async (req, res) => {
    const productGroups = await reorderProductGroups(req.body?.orderedIds || [], req.auth.user);
    res.json({ ok: true, productGroups });
  })
);

router.post(
  '/groups',
  requireStaff,
  requireManageCategories,
  asyncHandler(async (req, res) => {
    const productGroup = await createProductGroup(req.body || {}, req.auth.user);
    res.status(201).json({ ok: true, productGroup });
  })
);

router.put(
  '/groups/:id',
  requireStaff,
  requireManageCategories,
  asyncHandler(async (req, res) => {
    const productGroup = await updateProductGroup(req.params.id, req.body || {}, req.auth.user);
    res.json({ ok: true, productGroup });
  })
);

router.delete(
  '/groups/:id',
  requireStaff,
  requireManageCategories,
  asyncHandler(async (req, res) => {
    await deleteProductGroup(req.params.id, req.auth.user);
    res.json({ ok: true });
  })
);

router.get(
  '/categories',
  asyncHandler(async (_req, res) => {
    const categories = await listCategories();
    res.json({ ok: true, categories });
  })
);

router.post(
  '/categories/reorder',
  requireStaff,
  requireManageCategories,
  asyncHandler(async (req, res) => {
    const categories = await reorderProductCategories(req.body?.orderedIds || [], req.auth.user);
    res.json({ ok: true, categories });
  })
);

router.post(
  '/categories',
  requireStaff,
  requireManageCategories,
  asyncHandler(async (req, res) => {
    const category = await createCategory(req.body || {}, req.auth.user);
    res.status(201).json({ ok: true, category });
  })
);

router.put(
  '/categories/:id',
  requireStaff,
  requireManageCategories,
  asyncHandler(async (req, res) => {
    const category = await updateCategory(req.params.id, req.body || {}, req.auth.user);
    res.json({ ok: true, category });
  })
);

router.delete(
  '/categories/:id',
  requireStaff,
  requireManageCategories,
  asyncHandler(async (req, res) => {
    await deleteCategory(req.params.id, req.auth.user);
    res.json({ ok: true });
  })
);

router.get(
  '/units',
  asyncHandler(async (req, res) => {
    const rawSearch = String(req.query?.search || '').trim();
    const allUnits = await listProductUnits();
    if (!rawSearch) {
      return res.json({ ok: true, productUnits: allUnits });
    }
    const norm = (s) =>
      String(s || '')
        .trim()
        .toLowerCase()
        .replace(/[\u064B-\u065F\u0670]/g, '')
        .replace(/[أإآ]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/ة/g, 'ه')
        .replace(/ـ/g, '')
        .replace(/\s+/g, ' ');
    const q = norm(rawSearch);
    const productUnits = allUnits.filter((u) => norm(`${u.name} ${u.shortCode || ''} ${u.notes || ''}`).includes(q));
    res.json({ ok: true, productUnits });
  })
);

router.post(
  '/units',
  requireStaff,
  requirePermission('canManageInventory'),
  asyncHandler(async (req, res) => {
    const productUnit = await createProductUnit(req.body || {}, req.auth.user);
    res.status(201).json({ ok: true, productUnit });
  })
);

router.put(
  '/units/:id',
  requireStaff,
  requirePermission('canManageInventory'),
  asyncHandler(async (req, res) => {
    const productUnit = await updateProductUnit(req.params.id, req.body || {}, req.auth.user);
    res.json({ ok: true, productUnit });
  })
);

router.delete(
  '/units/:id',
  requireStaff,
  requirePermission('canManageInventory'),
  asyncHandler(async (req, res) => {
    await deleteProductUnit(req.params.id, req.auth.user);
    res.json({ ok: true });
  })
);

router.get(
  '/check-duplicate',
  requireStaff,
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (u.role !== 'admin' && !u.permissions?.canManageInventory && !u.permissions?.canManagePurchases) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_PERMISSION',
        error: 'ليس لديك صلاحية فحص تكرار الأصناف',
      });
    }
    const result = await checkProductDuplicate({
      code: req.query?.code,
      barcode: req.query?.barcode,
      name: req.query?.name,
      category: req.query?.category,
      baseUnit: req.query?.baseUnit,
      excludeId: req.query?.excludeId,
    });
    if (u.role === 'representative') {
      return res.json({
        ok: true,
        ...result,
        exactMatch: sanitizeProductForRepresentative(result.exactMatch),
        similarMatches: Array.isArray(result.similarMatches)
          ? result.similarMatches.map(sanitizeProductForRepresentative)
          : [],
      });
    }
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/check-duplicate',
  requireStaff,
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (u.role !== 'admin' && !u.permissions?.canManageInventory && !u.permissions?.canManagePurchases) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_PERMISSION',
        error: 'ليس لديك صلاحية فحص تكرار الأصناف',
      });
    }
    const result = await checkProductDuplicate(req.body || {});
    if (u.role === 'representative') {
      return res.json({
        ok: true,
        ...result,
        exactMatch: sanitizeProductForRepresentative(result.exactMatch),
        similarMatches: Array.isArray(result.similarMatches)
          ? result.similarMatches.map(sanitizeProductForRepresentative)
          : [],
      });
    }
    res.json({ ok: true, ...result });
  })
);

router.post(
  '/delete-imported',
  requireStaff,
  requirePermission('canManageInventory'),
  asyncHandler(async (req, res) => {
    const result = await deleteImportedProductsBatch(
      {
        batchId: req.body?.batchId,
        deleteAllImported: req.body?.deleteAllImported !== false,
      },
      req.auth.user
    );
    res.json({ ok: true, ...result });
  })
);

const productCreateIdempotencyCache = new Map();

router.post(
  '/',
  requireStaff,
  requirePermission('canManageInventory'),
  asyncHandler(async (req, res) => {
    if (!hasGranularPerm(req.auth.user, 'canAddProduct')) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_ADD_PRODUCT',
        error: 'ليس لديك صلاحية إضافة أصناف جديدة',
      });
    }
    const idemKey = String(req.get('x-idempotency-key') || req.body?.idempotencyKey || '').trim();
    if (idemKey) {
      const cached = productCreateIdempotencyCache.get(idemKey);
      if (cached && Date.now() - cached.ts < 5 * 60 * 1000) {
        return res.status(200).json({ ok: true, product: cached.product, deduplicated: true });
      }
    }
    const product = await createProduct(req.body || {}, req.auth.user);
    if (idemKey && product) {
      if (productCreateIdempotencyCache.size > 200) {
        const firstKey = productCreateIdempotencyCache.keys().next().value;
        if (firstKey) productCreateIdempotencyCache.delete(firstKey);
      }
      productCreateIdempotencyCache.set(idemKey, { product, ts: Date.now() });
    }
    res.status(201).json({ ok: true, product });
  })
);

router.put(
  '/:id',
  requireStaff,
  requirePermission('canManageInventory'),
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    const body = req.body || {};
    if (u.role !== 'admin') {
      if (!hasGranularPerm(u, 'canEditProduct')) {
        return res.status(403).json({
          ok: false,
          code: 'FORBIDDEN_EDIT_PRODUCT',
          error: 'ليس لديك صلاحية تعديل بيانات الأصناف',
        });
      }
      const touchesAnyPrice =
        body.sellingPrice !== undefined ||
        body.purchasePrice !== undefined ||
        body.wholesaleSellingPrice !== undefined ||
        body.retailSellingPrice !== undefined;
      if (touchesAnyPrice && !hasGranularPerm(u, 'canEditProductPrice')) {
        return res.status(403).json({
          ok: false,
          code: 'FORBIDDEN_EDIT_PRODUCT_PRICE',
          error: 'ليس لديك صلاحية تعديل أسعار الأصناف',
        });
      }
      const touchesImage = body.image !== undefined || body.imageUrl !== undefined || body.clearImage === true;
      if (touchesImage && !hasGranularPermission(u, 'canChangeTaxonomyImages', 'canManageInventory')) {
        return res.status(403).json({
          ok: false,
          code: 'FORBIDDEN_PRODUCT_IMAGE',
          error: 'ليس لديك صلاحية تغيير أو حذف صورة الصنف',
        });
      }
      if (body.purchasePrice !== undefined && u.permissions?.canEditPurchasePrice === false) {
        return res.status(403).json({
          ok: false,
          code: 'FORBIDDEN_PURCHASE_PRICE_EDIT',
          error: 'ليس لديك صلاحية تعديل سعر الشراء',
        });
      }
      if (body.wholesaleSellingPrice !== undefined && u.permissions?.canEditWholesalePrice === false) {
        return res.status(403).json({
          ok: false,
          code: 'FORBIDDEN_WHOLESALE_PRICE_EDIT',
          error: 'ليس لديك صلاحية تعديل سعر بيع الجملة',
        });
      }
      if (body.retailSellingPrice !== undefined && u.permissions?.canEditRetailPrice === false) {
        return res.status(403).json({
          ok: false,
          code: 'FORBIDDEN_RETAIL_PRICE_EDIT',
          error: 'ليس لديك صلاحية تعديل سعر بيع القطاعي',
        });
      }
    }
    const product = await updateProduct(req.params.id, body, u);
    res.json({ ok: true, product });
  })
);

router.delete(
  '/:id',
  requireStaff,
  requirePermission('canManageInventory'),
  asyncHandler(async (req, res) => {
    if (!hasGranularPerm(req.auth.user, 'canDeleteProduct')) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN_DELETE_PRODUCT',
        error: 'ليس لديك صلاحية حذف الأصناف',
      });
    }
    await deleteProduct(req.params.id, req.auth.user);
    res.json({ ok: true });
  })
);

export default router;
