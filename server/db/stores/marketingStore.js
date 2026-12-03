import { getPool, withTransaction } from '../postgres.js';
import { readJsonDatabase, withJsonTransaction } from '../jsonLedger.js';
import { generateServerId } from '../../utils/crypto.js';
import { AppError, nowIso, round2, getUnitSellingPrice } from '../../utils/errors.js';
import {
  resolveMarketingImageInput,
  deleteStoredMarketingMediaUrlIfUnused,
} from '../../utils/marketingMedia.js';
import { isPgMode, isoTimestamp } from './mode.js';
import { recordAuditLog } from './authStore.js';
import { resolveActiveStorefrontPromo } from './storefrontStore.js';

export const VALID_OFFER_TYPES = new Set([
  'single_product',
  'group',
  'section',
  'category',
  'selected_products',
  'time_limited',
  'new_arrivals',
  'flash_deal',
  'image_banner',
  'multi_product',
  'quantity_deal',
  'buy_x_get_y',
]);

export const VALID_DISCOUNT_TYPES = new Set([
  'none',
  'percent',
  'fixed_amount',
  'fixed_price',
  'buy_x_get_y',
]);

export const VALID_OFFER_STATUSES = new Set([
  'draft',
  'scheduled',
  'published',
  'paused',
  'ended',
]);

export const VALID_BANNER_TARGET_TYPES = new Set([
  'none',
  'offer',
  'collection',
  'section',
  'brand',
  'product',
  'offers',
  'internal_page',
]);

function normalizeBrandKey(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ـ/g, '')
    .replace(/\s+/g, ' ');
}

function deriveOfferStatusFromFlags({ status, isActive = true, isPublished = true, startsAt = null, endsAt = null }, nowMs = Date.now()) {
  const cleanStatus = status ? String(status).trim() : '';
  if (cleanStatus && VALID_OFFER_STATUSES.has(cleanStatus)) {
    if (cleanStatus === 'published' && endsAt) {
      const endMs = Date.parse(endsAt);
      if (Number.isFinite(endMs) && nowMs > endMs) return 'ended';
    }
    if (cleanStatus === 'published' && startsAt) {
      const startMs = Date.parse(startsAt);
      if (Number.isFinite(startMs) && nowMs < startMs) return 'scheduled';
    }
    if (cleanStatus === 'scheduled' && startsAt) {
      const startMs = Date.parse(startsAt);
      if (Number.isFinite(startMs) && nowMs >= startMs) {
        const endMs = endsAt ? Date.parse(endsAt) : NaN;
        if (!Number.isFinite(endMs) || nowMs <= endMs) return 'published';
        return 'ended';
      }
    }
    return cleanStatus;
  }
  if (isActive === false && isPublished === false) return 'ended';
  if (isActive === false) return 'paused';
  if (isPublished === false) return 'draft';
  if (endsAt) {
    const endMs = Date.parse(endsAt);
    if (Number.isFinite(endMs) && nowMs > endMs) return 'ended';
  }
  if (startsAt) {
    const startMs = Date.parse(startsAt);
    if (Number.isFinite(startMs) && nowMs < startMs) return 'scheduled';
  }
  return 'published';
}

function sanitizeOptionalIsoDate(raw, fieldLabel = 'التاريخ') {
  if (raw === undefined || raw === null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const ts = Date.parse(trimmed);
  if (!Number.isFinite(ts)) {
    throw new AppError(400, `${fieldLabel} غير صالح: ${trimmed}`, 'INVALID_MARKETING_DATE');
  }
  return new Date(ts).toISOString();
}

function normalizeIdArray(raw) {
  if (!Array.isArray(raw)) return [];
  return Array.from(new Set(raw.map((id) => String(id || '').trim()).filter(Boolean)));
}

function slugifyArabicOrAscii(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\u0600-\u06FFa-z0-9_-]/gi, '')
    .slice(0, 80);
}

function isWindowActive(item, nowMs = Date.now()) {
  if (!item || item.isActive === false) return false;
  if (item.status === 'draft' || item.status === 'paused' || item.status === 'ended') return false;
  if (item.startsAt) {
    const startMs = Date.parse(item.startsAt);
    if (Number.isFinite(startMs) && nowMs < startMs) return false;
  }
  if (item.endsAt) {
    const endMs = Date.parse(item.endsAt);
    if (Number.isFinite(endMs) && nowMs > endMs) return false;
  }
  return true;
}

function doesOfferMatchCustomer(offer, customerId = null, customer = null) {
  const targetCusts = normalizeIdArray(offer?.targetCustomerIds);
  const targetGroups = normalizeIdArray(offer?.targetCustomerGroups);
  if (targetCusts.length === 0 && targetGroups.length === 0) return true;
  if (targetCusts.length > 0 && customerId && targetCusts.includes(customerId)) return true;
  if (targetGroups.length > 0 && customer) {
    const custGroupKeys = [
      customer.customerGroup,
      customer.governorate,
      customer.area,
      customer.city,
    ]
      .map((v) => String(v || '').trim().toLowerCase())
      .filter(Boolean);
    if (targetGroups.some((g) => custGroupKeys.includes(String(g).trim().toLowerCase()))) {
      return true;
    }
  }
  return false;
}

function assertNoCollectionCycle(allCollections, nodeId, newParentId) {
  if (!newParentId) return;
  if (newParentId === nodeId) {
    throw new AppError(400, 'لا يمكن جعل القسم أبًا لنفسه', 'INVALID_COLLECTION_PARENT');
  }
  const byId = new Map((allCollections || []).map((c) => [c.id, c]));
  const parent = byId.get(newParentId);
  if (!parent) {
    throw new AppError(404, 'المجموعة الأب المحددة غير موجودة', 'PARENT_COLLECTION_NOT_FOUND');
  }
  let cursor = parent;
  const visited = new Set([nodeId]);
  while (cursor) {
    if (visited.has(cursor.id)) {
      throw new AppError(
        400,
        'لا يمكن نقل قسم داخل أحد أقسامه الفرعية (دورة هرمية غير صالحة)',
        'COLLECTION_CYCLE_DETECTED'
      );
    }
    visited.add(cursor.id);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : null;
  }
}

function mapPgCollectionRow(row) {
  return {
    id: row.id,
    parentId: row.parent_id || null,
    name: row.name,
    slug: row.slug || '',
    description: row.description || '',
    imageUrl: row.image_url || '',
    sortOrder: Number(row.sort_order || 0),
    isActive: row.is_active !== false,
    createdBy: row.created_by || undefined,
    updatedBy: row.updated_by || undefined,
    createdAt: isoTimestamp(row.created_at),
    updatedAt: isoTimestamp(row.updated_at),
  };
}

function mapPgOfferRow(row, images = []) {
  const startsAt = row.starts_at ? isoTimestamp(row.starts_at) : null;
  const endsAt = row.ends_at ? isoTimestamp(row.ends_at) : null;
  const isActive = row.is_active !== false;
  const isPublished = row.is_published !== false;
  const status = deriveOfferStatusFromFlags({
    status: row.status,
    isActive,
    isPublished,
    startsAt,
    endsAt,
  });
  return {
    id: row.id,
    internalName: row.internal_name || '',
    title: row.title,
    description: row.description || '',
    offerType: row.offer_type || 'single_product',
    badgeText: row.badge_text || 'عرض خاص',
    collectionId: row.collection_id || null,
    discountType: row.discount_type || 'none',
    discountValue: round2(Number(row.discount_value || 0)),
    offerPrice:
      row.offer_price !== null && row.offer_price !== undefined
        ? round2(Number(row.offer_price))
        : null,
    applyToPricing: Boolean(row.apply_to_pricing),
    unit: row.unit || '',
    minQuantity: Math.max(1, Number(row.min_quantity || 1)),
    buyQty: Math.max(0, Number(row.buy_qty || 0)),
    getQty: Math.max(0, Number(row.get_qty || 0)),
    terms: row.terms || '',
    allowStacking: Boolean(row.allow_stacking),
    status,
    targetProductIds: normalizeIdArray(row.target_product_ids),
    targetCollectionIds: normalizeIdArray(row.target_collection_ids),
    targetBrandIds: normalizeIdArray(row.target_brand_ids),
    targetCustomerIds: normalizeIdArray(row.target_customer_ids),
    targetCustomerGroups: normalizeIdArray(row.target_customer_groups),
    startsAt,
    endsAt,
    isActive,
    isPublished,
    sortOrder: Number(row.sort_order || 0),
    images: [...images].sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)),
    createdBy: row.created_by || undefined,
    updatedBy: row.updated_by || undefined,
    createdAt: isoTimestamp(row.created_at),
    updatedAt: isoTimestamp(row.updated_at),
  };
}

function mapPgOfferImageRow(row) {
  return {
    id: row.id,
    offerId: row.offer_id,
    imageUrl: row.image_url,
    altText: row.alt_text || '',
    sortOrder: Number(row.sort_order || 0),
    isPrimary: Boolean(row.is_primary),
    createdAt: isoTimestamp(row.created_at),
  };
}

function mapPgBannerRow(row) {
  return {
    id: row.id,
    offerId: row.offer_id || null,
    title: row.title || '',
    subtitle: row.subtitle || '',
    imageUrl: row.image_url || '',
    targetType: row.target_type || 'none',
    targetId: row.target_id || '',
    targetLabel: row.target_label || '',
    isActive: row.is_active !== false,
    isStatic: Boolean(row.is_static),
    durationMs: Math.max(1000, Number(row.duration_ms || 4500)),
    sortOrder: Number(row.sort_order || 0),
    startsAt: row.starts_at ? isoTimestamp(row.starts_at) : null,
    endsAt: row.ends_at ? isoTimestamp(row.ends_at) : null,
    createdBy: row.created_by || undefined,
    updatedBy: row.updated_by || undefined,
    createdAt: isoTimestamp(row.created_at),
    updatedAt: isoTimestamp(row.updated_at),
  };
}

function mapPgBrandRow(row) {
  return {
    id: row.id,
    name: row.name,
    normalizedName: row.normalized_name || normalizeBrandKey(row.name),
    slug: row.slug || '',
    description: row.description || '',
    logoUrl: row.logo_url || '',
    sortOrder: Number(row.sort_order || 0),
    isActive: row.is_active !== false,
    createdBy: row.created_by || undefined,
    updatedBy: row.updated_by || undefined,
    createdAt: isoTimestamp(row.created_at),
    updatedAt: isoTimestamp(row.updated_at),
  };
}

function mapPgSectionBrandRow(row) {
  return {
    id: row.id,
    collectionId: row.collection_id,
    brandId: row.brand_id,
    sortOrder: Number(row.sort_order || 0),
    isActive: row.is_active !== false,
    createdAt: isoTimestamp(row.created_at),
  };
}

async function readRawMarketingState() {
  if (await isPgMode()) {
    const pool = getPool();
    const [colRes, colProdRes, offerRes, imgRes, bannerRes, brandRes, secBrandRes] = await Promise.all([
      pool.query('SELECT * FROM marketing_collections ORDER BY sort_order ASC, created_at ASC'),
      pool.query('SELECT * FROM marketing_collection_products ORDER BY sort_order ASC, created_at ASC'),
      pool.query('SELECT * FROM marketing_offers ORDER BY sort_order ASC, created_at DESC'),
      pool.query('SELECT * FROM marketing_offer_images ORDER BY sort_order ASC, created_at ASC'),
      pool.query('SELECT * FROM marketing_banners ORDER BY sort_order ASC, created_at ASC'),
      pool.query('SELECT * FROM marketing_brands ORDER BY sort_order ASC, created_at ASC'),
      pool.query('SELECT * FROM marketing_section_brands ORDER BY sort_order ASC, created_at ASC'),
    ]);

    const imgsByOffer = new Map();
    for (const r of imgRes.rows) {
      const mapped = mapPgOfferImageRow(r);
      const list = imgsByOffer.get(mapped.offerId) || [];
      list.push(mapped);
      imgsByOffer.set(mapped.offerId, list);
    }

    return {
      collections: colRes.rows.map(mapPgCollectionRow),
      collectionProducts: colProdRes.rows.map((r) => ({
        id: r.id,
        collectionId: r.collection_id,
        productId: r.product_id,
        sortOrder: Number(r.sort_order || 0),
        createdAt: isoTimestamp(r.created_at),
      })),
      offers: offerRes.rows.map((r) => mapPgOfferRow(r, imgsByOffer.get(r.id) || [])),
      banners: bannerRes.rows.map(mapPgBannerRow),
      brands: brandRes.rows.map(mapPgBrandRow),
      sectionBrands: secBrandRes.rows.map(mapPgSectionBrandRow),
    };
  }

  const db = readJsonDatabase();
  const imgsByOffer = new Map();
  for (const img of db.marketingOfferImages || []) {
    const list = imgsByOffer.get(img.offerId) || [];
    list.push({ ...img });
    imgsByOffer.set(img.offerId, list);
  }
  return {
    collections: [...(db.marketingCollections || [])].sort(
      (a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)
    ),
    collectionProducts: [...(db.marketingCollectionProducts || [])].sort(
      (a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)
    ),
    offers: [...(db.marketingOffers || [])]
      .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0))
      .map((off) => ({
        ...off,
        internalName: off.internalName || '',
        minQuantity: Math.max(1, Number(off.minQuantity || 1)),
        buyQty: Math.max(0, Number(off.buyQty || 0)),
        getQty: Math.max(0, Number(off.getQty || 0)),
        terms: off.terms || '',
        allowStacking: Boolean(off.allowStacking),
        targetBrandIds: normalizeIdArray(off.targetBrandIds),
        targetCustomerGroups: normalizeIdArray(off.targetCustomerGroups),
        status: deriveOfferStatusFromFlags(off),
        images: [...(imgsByOffer.get(off.id) || off.images || [])].sort(
          (a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)
        ),
      })),
    banners: [...(db.marketingBanners || [])].sort(
      (a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)
    ),
    brands: [...(db.marketingBrands || [])].sort(
      (a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)
    ),
    sectionBrands: [...(db.marketingSectionBrands || [])].sort(
      (a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)
    ),
  };
}

function collectAllUsedMediaUrls(rawState) {
  const urls = [];
  for (const c of rawState.collections || []) {
    if (c.imageUrl) urls.push(c.imageUrl);
  }
  for (const br of rawState.brands || []) {
    if (br.logoUrl) urls.push(br.logoUrl);
  }
  for (const b of rawState.banners || []) {
    if (b.imageUrl) urls.push(b.imageUrl);
  }
  for (const o of rawState.offers || []) {
    for (const img of o.images || []) {
      if (img.imageUrl) urls.push(img.imageUrl);
    }
  }
  return urls;
}

function buildCollectionsHierarchy(collections = [], collectionProducts = [], brands = [], sectionBrands = []) {
  const prodIdsByCol = new Map();
  for (const link of collectionProducts) {
    const arr = prodIdsByCol.get(link.collectionId) || [];
    arr.push(link.productId);
    prodIdsByCol.set(link.collectionId, arr);
  }

  const brandById = new Map((brands || []).map((b) => [b.id, b]));
  const brandIdsByCol = new Map();
  const colIdsByBrand = new Map();
  for (const sb of sectionBrands || []) {
    if (sb.isActive === false) continue;
    const bArr = brandIdsByCol.get(sb.collectionId) || [];
    if (!bArr.includes(sb.brandId)) bArr.push(sb.brandId);
    brandIdsByCol.set(sb.collectionId, bArr);

    const cArr = colIdsByBrand.get(sb.brandId) || [];
    if (!cArr.includes(sb.collectionId)) cArr.push(sb.collectionId);
    colIdsByBrand.set(sb.brandId, cArr);
  }

  const enriched = collections.map((c) => {
    const bIds = brandIdsByCol.get(c.id) || [];
    return {
      ...c,
      productIds: prodIdsByCol.get(c.id) || [],
      brandIds: bIds,
      brands: bIds.map((bid) => brandById.get(bid)).filter(Boolean),
      children: [],
    };
  });
  const byId = new Map(enriched.map((c) => [c.id, c]));
  const roots = [];
  for (const node of enriched) {
    if (node.parentId && byId.has(node.parentId)) {
      byId.get(node.parentId).children.push(node);
    } else {
      roots.push(node);
    }
  }
  const sortTree = (nodes) => {
    nodes.sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
    for (const n of nodes) {
      if (n.children.length > 0) sortTree(n.children);
    }
  };
  sortTree(roots);

  const enrichedBrands = (brands || []).map((b) => ({
    ...b,
    collectionIds: colIdsByBrand.get(b.id) || [],
  }));

  return { flat: enriched, tree: roots, brands: enrichedBrands };
}

export async function getAdminMarketingSnapshot() {
  const raw = await readRawMarketingState();
  const { flat, tree, brands } = buildCollectionsHierarchy(
    raw.collections,
    raw.collectionProducts,
    raw.brands,
    raw.sectionBrands
  );
  return {
    collections: flat,
    collectionTree: tree,
    collectionProducts: raw.collectionProducts,
    brands,
    sectionBrands: raw.sectionBrands,
    offers: raw.offers,
    banners: raw.banners,
    updatedAt: nowIso(),
  };
}

// ============================================================================
// COLLECTIONS CRUD & PRODUCT LINKING (ZERO PRODUCT DUPLICATION)
// ============================================================================

export async function createMarketingCollection(payload = {}, actor = null) {
  const name = String(payload.name || '').trim();
  if (!name) {
    throw new AppError(400, 'اسم المجموعة أو القسم مطلوب', 'INVALID_COLLECTION_NAME');
  }
  const id = String(payload.id || generateServerId('MKC')).trim();
  const parentId = payload.parentId ? String(payload.parentId).trim() : null;
  const slug = String(payload.slug || slugifyArabicOrAscii(name)).trim();
  const description = String(payload.description || '').trim();
  const imageUrl =
    payload.imageUrl !== undefined
      ? resolveMarketingImageInput(payload.imageUrl, { scope: 'col', entityKey: id }) || ''
      : '';
  const isActive = payload.isActive !== false;
  const requestedProductIds = payload.productIds !== undefined ? normalizeIdArray(payload.productIds) : null;
  const now = nowIso();

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      if (parentId) {
        const pRes = await client.query('SELECT id FROM marketing_collections WHERE id = $1 LIMIT 1', [parentId]);
        if (!pRes.rows[0]) {
          throw new AppError(404, 'المجموعة الأب المحددة غير موجودة', 'PARENT_COLLECTION_NOT_FOUND');
        }
      }
      const sortOrder =
        payload.sortOrder !== undefined && Number.isFinite(Number(payload.sortOrder))
          ? Number(payload.sortOrder)
          : Number(
              (
                await client.query(
                  'SELECT COALESCE(MAX(sort_order), 0) AS max_so FROM marketing_collections WHERE COALESCE(parent_id, \'\') = $1',
                  [parentId || '']
                )
              ).rows[0]?.max_so || 0
            ) + 1;

      await client.query(
        `INSERT INTO marketing_collections (id, parent_id, name, slug, description, image_url, sort_order, is_active, created_by, updated_by, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$10)`,
        [id, parentId, name, slug, description, imageUrl, sortOrder, isActive, actor?.id || null, now]
      );

      if (requestedProductIds && requestedProductIds.length > 0) {
        await replaceCollectionProductsPgTx(client, id, requestedProductIds, now);
      }
    });
  } else {
    await withJsonTransaction(async (db) => {
      if (parentId && !(db.marketingCollections || []).some((c) => c.id === parentId)) {
        throw new AppError(404, 'المجموعة الأب المحددة غير موجودة', 'PARENT_COLLECTION_NOT_FOUND');
      }
      const siblings = (db.marketingCollections || []).filter((c) => (c.parentId || null) === parentId);
      const sortOrder =
        payload.sortOrder !== undefined && Number.isFinite(Number(payload.sortOrder))
          ? Number(payload.sortOrder)
          : siblings.reduce((m, s) => Math.max(m, Number(s.sortOrder || 0)), 0) + 1;

      db.marketingCollections.push({
        id,
        parentId,
        name,
        slug,
        description,
        imageUrl,
        sortOrder,
        isActive,
        createdBy: actor?.id || undefined,
        updatedBy: actor?.id || undefined,
        createdAt: now,
        updatedAt: now,
      });

      if (requestedProductIds && requestedProductIds.length > 0) {
        replaceCollectionProductsJsonTx(db, id, requestedProductIds, now);
      }
    });
  }

  if (actor) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `إضافة قسم تسويقي (${name})`,
      module: 'العروض والتسويق',
      recordId: id,
    });
  }

  const snap = await getAdminMarketingSnapshot();
  return {
    collection: snap.collections.find((c) => c.id === id) || null,
    snapshot: snap,
  };
}

export async function updateMarketingCollection(id, payload = {}, actor = null) {
  const cleanId = String(id || '').trim();
  if (!cleanId) throw new AppError(400, 'معرف القسم مطلوب', 'INVALID_COLLECTION_ID');
  const now = nowIso();
  let previousImageUrl = '';

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const curRes = await client.query('SELECT * FROM marketing_collections ORDER BY sort_order ASC');
      const allCols = curRes.rows.map(mapPgCollectionRow);
      const existing = allCols.find((c) => c.id === cleanId);
      if (!existing) {
        throw new AppError(404, 'القسم التسويقي غير موجود', 'COLLECTION_NOT_FOUND');
      }
      previousImageUrl = existing.imageUrl || '';

      const name = payload.name !== undefined ? String(payload.name || '').trim() : existing.name;
      if (!name) throw new AppError(400, 'اسم المجموعة أو القسم مطلوب', 'INVALID_COLLECTION_NAME');
      const nextParentId =
        payload.parentId !== undefined
          ? payload.parentId
            ? String(payload.parentId).trim()
            : null
          : existing.parentId;
      assertNoCollectionCycle(allCols, cleanId, nextParentId);

      const nextSlug =
        payload.slug !== undefined ? String(payload.slug || '').trim() : existing.slug || slugifyArabicOrAscii(name);
      const nextDesc = payload.description !== undefined ? String(payload.description || '').trim() : existing.description;
      const nextImage =
        payload.imageUrl !== undefined
          ? resolveMarketingImageInput(payload.imageUrl, { scope: 'col', entityKey: cleanId }) || ''
          : existing.imageUrl;
      const nextSortOrder =
        payload.sortOrder !== undefined && Number.isFinite(Number(payload.sortOrder))
          ? Number(payload.sortOrder)
          : existing.sortOrder;
      const nextIsActive = payload.isActive !== undefined ? Boolean(payload.isActive) : existing.isActive;

      await client.query(
        `UPDATE marketing_collections
         SET parent_id = $1, name = $2, slug = $3, description = $4, image_url = $5, sort_order = $6, is_active = $7, updated_by = $8, updated_at = $9
         WHERE id = $10`,
        [nextParentId, name, nextSlug, nextDesc, nextImage, nextSortOrder, nextIsActive, actor?.id || null, now, cleanId]
      );

      if (payload.productIds !== undefined) {
        await replaceCollectionProductsPgTx(client, cleanId, normalizeIdArray(payload.productIds), now);
      }
    });
  } else {
    await withJsonTransaction(async (db) => {
      const idx = (db.marketingCollections || []).findIndex((c) => c.id === cleanId);
      if (idx === -1) {
        throw new AppError(404, 'القسم التسويقي غير موجود', 'COLLECTION_NOT_FOUND');
      }
      const existing = db.marketingCollections[idx];
      previousImageUrl = existing.imageUrl || '';

      const name = payload.name !== undefined ? String(payload.name || '').trim() : existing.name;
      if (!name) throw new AppError(400, 'اسم المجموعة أو القسم مطلوب', 'INVALID_COLLECTION_NAME');
      const nextParentId =
        payload.parentId !== undefined
          ? payload.parentId
            ? String(payload.parentId).trim()
            : null
          : existing.parentId || null;
      assertNoCollectionCycle(db.marketingCollections, cleanId, nextParentId);

      const nextImage =
        payload.imageUrl !== undefined
          ? resolveMarketingImageInput(payload.imageUrl, { scope: 'col', entityKey: cleanId }) || ''
          : existing.imageUrl || '';

      db.marketingCollections[idx] = {
        ...existing,
        parentId: nextParentId,
        name,
        slug:
          payload.slug !== undefined
            ? String(payload.slug || '').trim()
            : existing.slug || slugifyArabicOrAscii(name),
        description:
          payload.description !== undefined ? String(payload.description || '').trim() : existing.description || '',
        imageUrl: nextImage,
        sortOrder:
          payload.sortOrder !== undefined && Number.isFinite(Number(payload.sortOrder))
            ? Number(payload.sortOrder)
            : Number(existing.sortOrder || 0),
        isActive: payload.isActive !== undefined ? Boolean(payload.isActive) : existing.isActive !== false,
        updatedBy: actor?.id || existing.updatedBy,
        updatedAt: now,
      };

      if (payload.productIds !== undefined) {
        replaceCollectionProductsJsonTx(db, cleanId, normalizeIdArray(payload.productIds), now);
      }
    });
  }

  if (previousImageUrl && payload.imageUrl !== undefined) {
    const raw = await readRawMarketingState();
    deleteStoredMarketingMediaUrlIfUnused(previousImageUrl, collectAllUsedMediaUrls(raw));
  }

  if (actor) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `تعديل قسم تسويقي (${payload.name || cleanId})`,
      module: 'العروض والتسويق',
      recordId: cleanId,
    });
  }

  const snap = await getAdminMarketingSnapshot();
  return {
    collection: snap.collections.find((c) => c.id === cleanId) || null,
    snapshot: snap,
  };
}

export async function reorderMarketingCollections(items = [], actor = null) {
  if (!Array.isArray(items) || items.length === 0) {
    return { snapshot: await getAdminMarketingSnapshot() };
  }
  const now = nowIso();

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const curRes = await client.query('SELECT * FROM marketing_collections');
      const allCols = curRes.rows.map(mapPgCollectionRow);
      const colMap = new Map(allCols.map((c) => [c.id, { ...c }]));
      for (const item of items) {
        const col = colMap.get(String(item.id || '').trim());
        if (!col) continue;
        if (item.parentId !== undefined) {
          col.parentId = item.parentId ? String(item.parentId).trim() : null;
        }
        if (item.sortOrder !== undefined && Number.isFinite(Number(item.sortOrder))) {
          col.sortOrder = Number(item.sortOrder);
        }
      }
      const nextAll = Array.from(colMap.values());
      for (const item of items) {
        const cleanId = String(item.id || '').trim();
        const col = colMap.get(cleanId);
        if (!col) continue;
        assertNoCollectionCycle(nextAll, cleanId, col.parentId);
        await client.query(
          'UPDATE marketing_collections SET parent_id = $1, sort_order = $2, updated_by = $3, updated_at = $4 WHERE id = $5',
          [col.parentId, col.sortOrder, actor?.id || null, now, cleanId]
        );
      }
    });
  } else {
    await withJsonTransaction(async (db) => {
      const colMap = new Map((db.marketingCollections || []).map((c) => [c.id, { ...c }]));
      for (const item of items) {
        const cleanId = String(item.id || '').trim();
        const col = colMap.get(cleanId);
        if (!col) continue;
        if (item.parentId !== undefined) {
          col.parentId = item.parentId ? String(item.parentId).trim() : null;
        }
        if (item.sortOrder !== undefined && Number.isFinite(Number(item.sortOrder))) {
          col.sortOrder = Number(item.sortOrder);
        }
      }
      const nextAll = Array.from(colMap.values());
      for (const item of items) {
        const cleanId = String(item.id || '').trim();
        const col = colMap.get(cleanId);
        if (!col) continue;
        assertNoCollectionCycle(nextAll, cleanId, col.parentId);
      }
      db.marketingCollections = (db.marketingCollections || []).map((c) => {
        const updated = colMap.get(c.id);
        return updated ? { ...updated, updatedBy: actor?.id || c.updatedBy, updatedAt: now } : c;
      });
    });
  }

  return { snapshot: await getAdminMarketingSnapshot() };
}

export async function deleteMarketingCollection(id, { force = false } = {}, actor = null) {
  const cleanId = String(id || '').trim();
  if (!cleanId) throw new AppError(400, 'معرف القسم مطلوب', 'INVALID_COLLECTION_ID');
  let removedUrls = [];

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const allColsRes = await client.query('SELECT * FROM marketing_collections');
      const allCols = allColsRes.rows.map(mapPgCollectionRow);
      const target = allCols.find((c) => c.id === cleanId);
      if (!target) throw new AppError(404, 'القسم التسويقي غير موجود', 'COLLECTION_NOT_FOUND');

      const childIds = collectDescendantCollectionIds(allCols, cleanId);
      const offersRes = await client.query('SELECT id, title, collection_id, target_collection_ids FROM marketing_offers');
      const linkedOffers = offersRes.rows.filter(
        (o) =>
          o.collection_id === cleanId ||
          normalizeIdArray(o.target_collection_ids).includes(cleanId)
      );
      const linkedProdsRes = await client.query(
        'SELECT COUNT(*)::int AS cnt FROM marketing_collection_products WHERE collection_id = $1',
        [cleanId]
      );
      const linkedProductCount = Number(linkedProdsRes.rows?.[0]?.cnt || 0);

      if (!force && (childIds.length > 0 || linkedOffers.length > 0 || linkedProductCount > 0)) {
        const reasons = [];
        if (childIds.length > 0) reasons.push(`يحتوي على ${childIds.length} قسم فرعي`);
        if (linkedProductCount > 0) reasons.push(`مرتبط بعدد ${linkedProductCount} صنف`);
        if (linkedOffers.length > 0) reasons.push(`مرتبط بعدد ${linkedOffers.length} عرض`);
        throw new AppError(
          409,
          `لا يمكن حذف القسم (${target.name}) لأنه ${reasons.join(' و ')}. يمكنك حذفه مع فك الارتباطات دون التأثير على الأصناف الأساسية.`,
          'COLLECTION_HAS_DEPENDENCIES',
          { childCount: childIds.length, offerCount: linkedOffers.length, productCount: linkedProductCount }
        );
      }

      const idsToDelete = [cleanId, ...childIds];
      for (const cid of idsToDelete) {
        const col = allCols.find((c) => c.id === cid);
        if (col?.imageUrl) removedUrls.push(col.imageUrl);
      }
      for (const o of offersRes.rows) {
        const nextTargetCols = normalizeIdArray(o.target_collection_ids).filter((cid) => !idsToDelete.includes(cid));
        const nextPrimaryCol = idsToDelete.includes(o.collection_id) ? null : o.collection_id;
        if (
          nextPrimaryCol !== o.collection_id ||
          nextTargetCols.length !== normalizeIdArray(o.target_collection_ids).length
        ) {
          await client.query(
            'UPDATE marketing_offers SET collection_id = $1, target_collection_ids = $2 WHERE id = $3',
            [nextPrimaryCol, JSON.stringify(nextTargetCols), o.id]
          );
        }
      }
      for (const cid of idsToDelete) {
        await client.query('DELETE FROM marketing_collections WHERE id = $1', [cid]);
      }
      await client.query(
        "DELETE FROM marketing_banners WHERE target_type IN ('collection', 'section') AND target_id = ANY($1::text[])",
        [idsToDelete]
      ).catch(async () => {
        // Fallback for pg-mem when ANY($1::text[]) syntax isn't supported
        for (const cid of idsToDelete) {
          await client.query(
            "DELETE FROM marketing_banners WHERE target_type IN ('collection', 'section') AND target_id = $1",
            [cid]
          );
        }
      });
    });
  } else {
    await withJsonTransaction(async (db) => {
      const allCols = db.marketingCollections || [];
      const target = allCols.find((c) => c.id === cleanId);
      if (!target) throw new AppError(404, 'القسم التسويقي غير موجود', 'COLLECTION_NOT_FOUND');

      const childIds = collectDescendantCollectionIds(allCols, cleanId);
      const linkedOffers = (db.marketingOffers || []).filter(
        (o) => o.collectionId === cleanId || normalizeIdArray(o.targetCollectionIds).includes(cleanId)
      );
      const linkedProductCount = (db.marketingCollectionProducts || []).filter(
        (cp) => cp.collectionId === cleanId
      ).length;

      if (!force && (childIds.length > 0 || linkedOffers.length > 0 || linkedProductCount > 0)) {
        const reasons = [];
        if (childIds.length > 0) reasons.push(`يحتوي على ${childIds.length} قسم فرعي`);
        if (linkedProductCount > 0) reasons.push(`مرتبط بعدد ${linkedProductCount} صنف`);
        if (linkedOffers.length > 0) reasons.push(`مرتبط بعدد ${linkedOffers.length} عرض`);
        throw new AppError(
          409,
          `لا يمكن حذف القسم (${target.name}) لأنه ${reasons.join(' و ')}.`,
          'COLLECTION_HAS_DEPENDENCIES',
          { childCount: childIds.length, offerCount: linkedOffers.length, productCount: linkedProductCount }
        );
      }

      const idsToDelete = new Set([cleanId, ...childIds]);
      for (const cid of idsToDelete) {
        const col = allCols.find((c) => c.id === cid);
        if (col?.imageUrl) removedUrls.push(col.imageUrl);
      }
      db.marketingCollections = allCols.filter((c) => !idsToDelete.has(c.id));
      db.marketingCollectionProducts = (db.marketingCollectionProducts || []).filter(
        (cp) => !idsToDelete.has(cp.collectionId)
      );
      db.marketingOffers = (db.marketingOffers || []).map((o) => ({
        ...o,
        collectionId: idsToDelete.has(o.collectionId) ? null : o.collectionId,
        targetCollectionIds: normalizeIdArray(o.targetCollectionIds).filter((cid) => !idsToDelete.has(cid)),
      }));
      db.marketingBanners = (db.marketingBanners || []).filter(
        (b) => !(['collection', 'section'].includes(b.targetType) && idsToDelete.has(b.targetId))
      );
    });
  }

  if (removedUrls.length > 0) {
    const raw = await readRawMarketingState();
    const stillUsed = collectAllUsedMediaUrls(raw);
    for (const u of removedUrls) {
      deleteStoredMarketingMediaUrlIfUnused(u, stillUsed);
    }
  }

  if (actor) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `حذف قسم تسويقي (${cleanId})`,
      module: 'العروض والتسويق',
      recordId: cleanId,
    });
  }

  return { ok: true, snapshot: await getAdminMarketingSnapshot() };
}

function collectDescendantCollectionIds(allCols = [], rootId) {
  const byParent = new Map();
  for (const c of allCols) {
    if (!c.parentId) continue;
    const list = byParent.get(c.parentId) || [];
    list.push(c.id);
    byParent.set(c.parentId, list);
  }
  const descendants = [];
  const queue = [...(byParent.get(rootId) || [])];
  const seen = new Set([rootId]);
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur || seen.has(cur)) continue;
    seen.add(cur);
    descendants.push(cur);
    for (const ch of byParent.get(cur) || []) {
      if (!seen.has(ch)) queue.push(ch);
    }
  }
  return descendants;
}

async function replaceCollectionProductsPgTx(client, collectionId, productIds, now) {
  const uniqueIds = normalizeIdArray(productIds);
  if (uniqueIds.length > 0) {
    const prodRes = await client.query('SELECT id FROM products');
    const validSet = new Set(prodRes.rows.map((r) => r.id));
    for (const pid of uniqueIds) {
      if (!validSet.has(pid)) {
        throw new AppError(404, `الصنف (${pid}) غير موجود بقاعدة البيانات`, 'PRODUCT_NOT_FOUND');
      }
    }
  }
  await client.query('DELETE FROM marketing_collection_products WHERE collection_id = $1', [collectionId]);
  for (let i = 0; i < uniqueIds.length; i += 1) {
    await client.query(
      `INSERT INTO marketing_collection_products (id, collection_id, product_id, sort_order, created_at)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (collection_id, product_id) DO NOTHING`,
      [generateServerId('MCP'), collectionId, uniqueIds[i], i + 1, now]
    );
  }
}

function replaceCollectionProductsJsonTx(db, collectionId, productIds, now) {
  const uniqueIds = normalizeIdArray(productIds);
  const validSet = new Set((db.products || []).map((p) => p.id));
  for (const pid of uniqueIds) {
    if (!validSet.has(pid)) {
      throw new AppError(404, `الصنف (${pid}) غير موجود بقاعدة البيانات`, 'PRODUCT_NOT_FOUND');
    }
  }
  db.marketingCollectionProducts = (db.marketingCollectionProducts || []).filter(
    (link) => link.collectionId !== collectionId
  );
  uniqueIds.forEach((pid, idx) => {
    db.marketingCollectionProducts.push({
      id: generateServerId('MCP'),
      collectionId,
      productId: pid,
      sortOrder: idx + 1,
      createdAt: now,
    });
  });
}

export async function setMarketingCollectionProducts(collectionId, productIds = [], actor = null) {
  const cleanId = String(collectionId || '').trim();
  if (!cleanId) throw new AppError(400, 'معرف القسم مطلوب', 'INVALID_COLLECTION_ID');
  const uniqueIds = normalizeIdArray(productIds);
  const now = nowIso();

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const colRes = await client.query('SELECT id, name FROM marketing_collections WHERE id = $1 LIMIT 1', [cleanId]);
      if (!colRes.rows[0]) throw new AppError(404, 'القسم التسويقي غير موجود', 'COLLECTION_NOT_FOUND');
      await replaceCollectionProductsPgTx(client, cleanId, uniqueIds, now);
    });
  } else {
    await withJsonTransaction(async (db) => {
      const col = (db.marketingCollections || []).find((c) => c.id === cleanId);
      if (!col) throw new AppError(404, 'القسم التسويقي غير موجود', 'COLLECTION_NOT_FOUND');
      replaceCollectionProductsJsonTx(db, cleanId, uniqueIds, now);
    });
  }

  if (actor) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `تحديث منتجات القسم التسويقي (${uniqueIds.length} صنف)`,
      module: 'العروض والتسويق',
      recordId: cleanId,
    });
  }

  return { ok: true, collectionId: cleanId, productIds: uniqueIds, snapshot: await getAdminMarketingSnapshot() };
}

export async function assignProductsToCollections({ collectionIds = [], productIds = [] } = {}, actor = null) {
  const cleanCols = normalizeIdArray(collectionIds);
  const cleanProds = normalizeIdArray(productIds);
  if (cleanCols.length === 0 || cleanProds.length === 0) {
    throw new AppError(400, 'يجب اختيار قسم واحد ومنتج واحد على الأقل للربط', 'INVALID_COLLECTION_LINK_INPUT');
  }
  const now = nowIso();

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const colsRes = await client.query('SELECT id FROM marketing_collections');
      const colSet = new Set(colsRes.rows.map((r) => r.id));
      for (const cid of cleanCols) {
        if (!colSet.has(cid)) throw new AppError(404, `القسم (${cid}) غير موجود`, 'COLLECTION_NOT_FOUND');
      }
      const prodsRes = await client.query('SELECT id FROM products');
      const prodSet = new Set(prodsRes.rows.map((r) => r.id));
      for (const pid of cleanProds) {
        if (!prodSet.has(pid)) throw new AppError(404, `الصنف (${pid}) غير موجود`, 'PRODUCT_NOT_FOUND');
      }

      for (const cid of cleanCols) {
        const curLinks = await client.query(
          'SELECT product_id, sort_order FROM marketing_collection_products WHERE collection_id = $1',
          [cid]
        );
        const existingSet = new Set(curLinks.rows.map((r) => r.product_id));
        let maxSo = curLinks.rows.reduce((m, r) => Math.max(m, Number(r.sort_order || 0)), 0);
        for (const pid of cleanProds) {
          if (existingSet.has(pid)) continue;
          maxSo += 1;
          await client.query(
            `INSERT INTO marketing_collection_products (id, collection_id, product_id, sort_order, created_at)
             VALUES ($1,$2,$3,$4,$5)
             ON CONFLICT (collection_id, product_id) DO NOTHING`,
            [generateServerId('MCP'), cid, pid, maxSo, now]
          );
        }
      }
    });
  } else {
    await withJsonTransaction(async (db) => {
      const colSet = new Set((db.marketingCollections || []).map((c) => c.id));
      for (const cid of cleanCols) {
        if (!colSet.has(cid)) throw new AppError(404, `القسم (${cid}) غير موجود`, 'COLLECTION_NOT_FOUND');
      }
      const prodSet = new Set((db.products || []).map((p) => p.id));
      for (const pid of cleanProds) {
        if (!prodSet.has(pid)) throw new AppError(404, `الصنف (${pid}) غير موجود`, 'PRODUCT_NOT_FOUND');
      }
      for (const cid of cleanCols) {
        const cur = (db.marketingCollectionProducts || []).filter((l) => l.collectionId === cid);
        const existingSet = new Set(cur.map((l) => l.productId));
        let maxSo = cur.reduce((m, l) => Math.max(m, Number(l.sortOrder || 0)), 0);
        for (const pid of cleanProds) {
          if (existingSet.has(pid)) continue;
          maxSo += 1;
          db.marketingCollectionProducts.push({
            id: generateServerId('MCP'),
            collectionId: cid,
            productId: pid,
            sortOrder: maxSo,
            createdAt: now,
          });
        }
      }
    });
  }

  if (actor) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `ربط ${cleanProds.length} صنف مع ${cleanCols.length} قسم تسويقي`,
      module: 'العروض والتسويق',
      recordId: cleanCols[0],
    });
  }

  return { ok: true, snapshot: await getAdminMarketingSnapshot() };
}

// ============================================================================
// OFFERS CRUD + MULTI-IMAGES
// ============================================================================

function normalizeOfferPayload(payload = {}, existing = null, offerId) {
  const title = payload.title !== undefined ? String(payload.title || '').trim() : existing?.title || '';
  if (!title) {
    throw new AppError(400, 'عنوان العرض التسويقي مطلوب', 'INVALID_OFFER_TITLE');
  }

  const offerType =
    payload.offerType !== undefined ? String(payload.offerType || '').trim() : existing?.offerType || 'single_product';
  if (!VALID_OFFER_TYPES.has(offerType)) {
    throw new AppError(400, `نوع العرض غير مدعوم: ${offerType}`, 'INVALID_OFFER_TYPE');
  }

  const discountType =
    payload.discountType !== undefined ? String(payload.discountType || 'none').trim() : existing?.discountType || 'none';
  if (!VALID_DISCOUNT_TYPES.has(discountType)) {
    throw new AppError(400, `نوع الخصم غير مدعوم: ${discountType}`, 'INVALID_DISCOUNT_TYPE');
  }

  const discountValue =
    payload.discountValue !== undefined
      ? round2(Math.max(0, Number(payload.discountValue || 0)))
      : round2(existing?.discountValue || 0);
  if (discountType === 'percent' && (discountValue <= 0 || discountValue >= 100)) {
    throw new AppError(400, 'نسبة الخصم يجب أن تكون أكبر من 0 وأقل من 100%', 'INVALID_DISCOUNT_VALUE');
  }
  if (discountType === 'fixed_amount' && discountValue <= 0) {
    throw new AppError(400, 'قيمة الخصم الثابت يجب أن تكون أكبر من صفر', 'INVALID_DISCOUNT_VALUE');
  }

  const offerPrice =
    payload.offerPrice !== undefined
      ? payload.offerPrice === null || payload.offerPrice === ''
        ? null
        : round2(Number(payload.offerPrice))
      : existing?.offerPrice ?? null;
  if (discountType === 'fixed_price' && (!offerPrice || offerPrice <= 0)) {
    throw new AppError(400, 'سعر العرض المحدد يجب أن يكون أكبر من صفر', 'INVALID_OFFER_PRICE');
  }

  const startsAt =
    payload.startsAt !== undefined
      ? sanitizeOptionalIsoDate(payload.startsAt, 'تاريخ بداية العرض')
      : existing?.startsAt || null;
  const endsAt =
    payload.endsAt !== undefined
      ? sanitizeOptionalIsoDate(payload.endsAt, 'تاريخ نهاية العرض')
      : existing?.endsAt || null;
  if (startsAt && endsAt && Date.parse(endsAt) < Date.parse(startsAt)) {
    throw new AppError(400, 'تاريخ نهاية العرض يجب أن يكون بعد تاريخ البداية', 'INVALID_OFFER_DATES');
  }

  const targetProductIds =
    payload.targetProductIds !== undefined
      ? normalizeIdArray(payload.targetProductIds)
      : existing?.targetProductIds || [];
  const targetCollectionIds =
    payload.targetCollectionIds !== undefined
      ? normalizeIdArray(payload.targetCollectionIds)
      : existing?.targetCollectionIds || [];
  const targetBrandIds =
    payload.targetBrandIds !== undefined
      ? normalizeIdArray(payload.targetBrandIds)
      : existing?.targetBrandIds || [];
  const collectionId =
    payload.collectionId !== undefined
      ? payload.collectionId
        ? String(payload.collectionId).trim()
        : null
      : existing?.collectionId || (targetCollectionIds[0] || null);
  const targetCustomerIds =
    payload.targetCustomerIds !== undefined
      ? normalizeIdArray(payload.targetCustomerIds)
      : existing?.targetCustomerIds || [];
  const targetCustomerGroups =
    payload.targetCustomerGroups !== undefined
      ? normalizeIdArray(payload.targetCustomerGroups)
      : existing?.targetCustomerGroups || [];

  const minQuantity =
    payload.minQuantity !== undefined
      ? Math.max(1, Number(payload.minQuantity || 1))
      : Math.max(1, Number(existing?.minQuantity || 1));
  const buyQty =
    payload.buyQty !== undefined
      ? Math.max(0, Math.floor(Number(payload.buyQty || 0)))
      : Math.max(0, Number(existing?.buyQty || 0));
  const getQty =
    payload.getQty !== undefined
      ? Math.max(0, Math.floor(Number(payload.getQty || 0)))
      : Math.max(0, Number(existing?.getQty || 0));
  if (discountType === 'buy_x_get_y' && (buyQty <= 0 || getQty <= 0)) {
    throw new AppError(400, 'يجب تحديد كمية الشراء والكمية المجانية لعرض (اشترِ واحصل على)', 'INVALID_BUY_X_GET_Y');
  }

  let isActive =
    payload.isActive !== undefined ? Boolean(payload.isActive) : existing ? existing.isActive !== false : true;
  let isPublished =
    payload.isPublished !== undefined
      ? Boolean(payload.isPublished)
      : existing
      ? existing.isPublished !== false
      : true;
  let status;
  if (payload.status !== undefined && String(payload.status || '').trim()) {
    const reqStatus = String(payload.status).trim();
    if (!VALID_OFFER_STATUSES.has(reqStatus)) {
      throw new AppError(400, `حالة العرض غير صالحة: ${reqStatus}`, 'INVALID_OFFER_STATUS');
    }
    status = reqStatus;
    if (reqStatus === 'draft') {
      isActive = true;
      isPublished = false;
    } else if (reqStatus === 'scheduled' || reqStatus === 'published') {
      isActive = true;
      isPublished = true;
    } else if (reqStatus === 'paused') {
      isActive = false;
      isPublished = true;
    } else if (reqStatus === 'ended') {
      isActive = false;
      isPublished = false;
    }
  } else {
    status = deriveOfferStatusFromFlags({ isActive, isPublished, startsAt, endsAt });
  }

  const applyToPricing =
    payload.applyToPricing !== undefined
      ? Boolean(payload.applyToPricing)
      : existing
      ? Boolean(existing.applyToPricing)
      : discountType !== 'none';

  let normalizedImages;
  if (payload.images !== undefined) {
    if (!Array.isArray(payload.images)) {
      throw new AppError(400, 'قائمة صور العرض يجب أن تكون مصفوفة', 'INVALID_OFFER_IMAGES');
    }
    normalizedImages = payload.images
      .filter((img) => img && (typeof img === 'string' || typeof img === 'object'))
      .map((img, idx) => {
        const rawUrl = typeof img === 'string' ? img : img.imageUrl || img.url || '';
        const resolvedUrl = resolveMarketingImageInput(rawUrl, { scope: 'offer', entityKey: offerId });
        if (!resolvedUrl) return null;
        return {
          id: String((typeof img === 'object' && img.id) || generateServerId('MOI')).trim(),
          offerId,
          imageUrl: resolvedUrl,
          altText: typeof img === 'object' ? String(img.altText || '').trim() : '',
          sortOrder:
            typeof img === 'object' && Number.isFinite(Number(img.sortOrder)) ? Number(img.sortOrder) : idx + 1,
          isPrimary: typeof img === 'object' ? Boolean(img.isPrimary) : idx === 0,
        };
      })
      .filter(Boolean);
    if (normalizedImages.length > 0 && !normalizedImages.some((i) => i.isPrimary)) {
      normalizedImages[0].isPrimary = true;
    }
  } else {
    normalizedImages = existing?.images || [];
  }

  return {
    id: offerId,
    internalName:
      payload.internalName !== undefined
        ? String(payload.internalName || '').trim()
        : existing?.internalName || '',
    title,
    description:
      payload.description !== undefined ? String(payload.description || '').trim() : existing?.description || '',
    offerType,
    badgeText:
      payload.badgeText !== undefined ? String(payload.badgeText || '').trim() : existing?.badgeText || 'عرض خاص',
    collectionId,
    discountType,
    discountValue,
    offerPrice,
    applyToPricing,
    unit: payload.unit !== undefined ? String(payload.unit || '').trim() : existing?.unit || '',
    minQuantity,
    buyQty,
    getQty,
    terms: payload.terms !== undefined ? String(payload.terms || '').trim() : existing?.terms || '',
    allowStacking:
      payload.allowStacking !== undefined ? Boolean(payload.allowStacking) : Boolean(existing?.allowStacking),
    status,
    targetProductIds,
    targetCollectionIds,
    targetBrandIds,
    targetCustomerIds,
    targetCustomerGroups,
    startsAt,
    endsAt,
    isActive,
    isPublished,
    sortOrder:
      payload.sortOrder !== undefined && Number.isFinite(Number(payload.sortOrder))
        ? Number(payload.sortOrder)
        : existing?.sortOrder ?? 0,
    images: normalizedImages,
  };
}

export async function createMarketingOffer(payload = {}, actor = null) {
  const id = String(payload.id || generateServerId('MKF')).trim();
  const normalized = normalizeOfferPayload(payload, null, id);
  const now = nowIso();

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const sortOrder =
        payload.sortOrder !== undefined && Number.isFinite(Number(payload.sortOrder))
          ? Number(payload.sortOrder)
          : Number((await client.query('SELECT COALESCE(MAX(sort_order), 0) AS m FROM marketing_offers')).rows[0]?.m || 0) +
            1;
      await client.query(
        `INSERT INTO marketing_offers (
          id, internal_name, title, description, offer_type, badge_text, collection_id,
          discount_type, discount_value, offer_price, apply_to_pricing, unit,
          min_quantity, buy_qty, get_qty, terms, allow_stacking, status,
          target_product_ids, target_collection_ids, target_brand_ids, target_customer_ids, target_customer_groups,
          starts_at, ends_at, is_active, is_published, sort_order,
          created_by, updated_by, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$29,$30,$30)`,
        [
          id,
          normalized.internalName,
          normalized.title,
          normalized.description,
          normalized.offerType,
          normalized.badgeText,
          normalized.collectionId,
          normalized.discountType,
          normalized.discountValue,
          normalized.offerPrice,
          normalized.applyToPricing,
          normalized.unit,
          normalized.minQuantity,
          normalized.buyQty,
          normalized.getQty,
          normalized.terms,
          normalized.allowStacking,
          normalized.status,
          JSON.stringify(normalized.targetProductIds),
          JSON.stringify(normalized.targetCollectionIds),
          JSON.stringify(normalized.targetBrandIds || []),
          JSON.stringify(normalized.targetCustomerIds),
          JSON.stringify(normalized.targetCustomerGroups),
          normalized.startsAt,
          normalized.endsAt,
          normalized.isActive,
          normalized.isPublished,
          sortOrder,
          actor?.id || null,
          now,
        ]
      );
      for (const img of normalized.images) {
        await client.query(
          `INSERT INTO marketing_offer_images (id, offer_id, image_url, alt_text, sort_order, is_primary, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [img.id, id, img.imageUrl, img.altText, img.sortOrder, img.isPrimary, now]
        );
      }
    });
  } else {
    await withJsonTransaction(async (db) => {
      const sortOrder =
        payload.sortOrder !== undefined && Number.isFinite(Number(payload.sortOrder))
          ? Number(payload.sortOrder)
          : (db.marketingOffers || []).reduce((m, o) => Math.max(m, Number(o.sortOrder || 0)), 0) + 1;
      const { images, ...offerFields } = normalized;
      db.marketingOffers.unshift({
        ...offerFields,
        sortOrder,
        createdBy: actor?.id || undefined,
        updatedBy: actor?.id || undefined,
        createdAt: now,
        updatedAt: now,
      });
      for (const img of images) {
        db.marketingOfferImages.push({ ...img, createdAt: now });
      }
    });
  }

  if (actor) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `إضافة عرض تسويقي (${normalized.title})`,
      module: 'العروض والتسويق',
      recordId: id,
    });
  }

  const snap = await getAdminMarketingSnapshot();
  return {
    offer: snap.offers.find((o) => o.id === id) || null,
    snapshot: snap,
  };
}

export async function updateMarketingOffer(id, payload = {}, actor = null) {
  const cleanId = String(id || '').trim();
  if (!cleanId) throw new AppError(400, 'معرف العرض مطلوب', 'INVALID_OFFER_ID');
  const now = nowIso();
  let removedUrls = [];

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const offRes = await client.query('SELECT * FROM marketing_offers WHERE id = $1 LIMIT 1', [cleanId]);
      if (!offRes.rows[0]) throw new AppError(404, 'العرض التسويقي غير موجود', 'OFFER_NOT_FOUND');
      const imgRes = await client.query(
        'SELECT * FROM marketing_offer_images WHERE offer_id = $1 ORDER BY sort_order ASC',
        [cleanId]
      );
      const existingImages = imgRes.rows.map(mapPgOfferImageRow);
      const existing = mapPgOfferRow(offRes.rows[0], existingImages);
      const normalized = normalizeOfferPayload(payload, existing, cleanId);

      await client.query(
        `UPDATE marketing_offers SET
          internal_name = $1, title = $2, description = $3, offer_type = $4, badge_text = $5, collection_id = $6,
          discount_type = $7, discount_value = $8, offer_price = $9, apply_to_pricing = $10, unit = $11,
          min_quantity = $12, buy_qty = $13, get_qty = $14, terms = $15, allow_stacking = $16, status = $17,
          target_product_ids = $18, target_collection_ids = $19, target_brand_ids = $20, target_customer_ids = $21, target_customer_groups = $22,
          starts_at = $23, ends_at = $24, is_active = $25, is_published = $26, sort_order = $27,
          updated_by = $28, updated_at = $29
         WHERE id = $30`,
        [
          normalized.internalName,
          normalized.title,
          normalized.description,
          normalized.offerType,
          normalized.badgeText,
          normalized.collectionId,
          normalized.discountType,
          normalized.discountValue,
          normalized.offerPrice,
          normalized.applyToPricing,
          normalized.unit,
          normalized.minQuantity,
          normalized.buyQty,
          normalized.getQty,
          normalized.terms,
          normalized.allowStacking,
          normalized.status,
          JSON.stringify(normalized.targetProductIds),
          JSON.stringify(normalized.targetCollectionIds),
          JSON.stringify(normalized.targetBrandIds || []),
          JSON.stringify(normalized.targetCustomerIds),
          JSON.stringify(normalized.targetCustomerGroups),
          normalized.startsAt,
          normalized.endsAt,
          normalized.isActive,
          normalized.isPublished,
          normalized.sortOrder,
          actor?.id || null,
          now,
          cleanId,
        ]
      );

      if (payload.images !== undefined) {
        const nextUrlSet = new Set(normalized.images.map((i) => i.imageUrl));
        removedUrls = existingImages.map((i) => i.imageUrl).filter((u) => !nextUrlSet.has(u));
        await client.query('DELETE FROM marketing_offer_images WHERE offer_id = $1', [cleanId]);
        for (const img of normalized.images) {
          await client.query(
            `INSERT INTO marketing_offer_images (id, offer_id, image_url, alt_text, sort_order, is_primary, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [img.id, cleanId, img.imageUrl, img.altText, img.sortOrder, img.isPrimary, now]
          );
        }
      }
    });
  } else {
    await withJsonTransaction(async (db) => {
      const idx = (db.marketingOffers || []).findIndex((o) => o.id === cleanId);
      if (idx === -1) throw new AppError(404, 'العرض التسويقي غير موجود', 'OFFER_NOT_FOUND');
      const existingImages = (db.marketingOfferImages || []).filter((i) => i.offerId === cleanId);
      const existing = { ...db.marketingOffers[idx], images: existingImages };
      const normalized = normalizeOfferPayload(payload, existing, cleanId);
      const { images, ...offerFields } = normalized;

      db.marketingOffers[idx] = {
        ...db.marketingOffers[idx],
        ...offerFields,
        updatedBy: actor?.id || db.marketingOffers[idx].updatedBy,
        updatedAt: now,
      };

      if (payload.images !== undefined) {
        const nextUrlSet = new Set(images.map((i) => i.imageUrl));
        removedUrls = existingImages.map((i) => i.imageUrl).filter((u) => !nextUrlSet.has(u));
        db.marketingOfferImages = (db.marketingOfferImages || []).filter((i) => i.offerId !== cleanId);
        for (const img of images) {
          db.marketingOfferImages.push({ ...img, createdAt: now });
        }
      }
    });
  }

  if (removedUrls.length > 0) {
    const raw = await readRawMarketingState();
    const stillUsed = collectAllUsedMediaUrls(raw);
    for (const u of removedUrls) {
      deleteStoredMarketingMediaUrlIfUnused(u, stillUsed);
    }
  }

  if (actor) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `تعديل العرض التسويقي (${payload.title || cleanId})`,
      module: 'العروض والتسويق',
      recordId: cleanId,
    });
  }

  const snap = await getAdminMarketingSnapshot();
  return {
    offer: snap.offers.find((o) => o.id === cleanId) || null,
    snapshot: snap,
  };
}

export async function deleteMarketingOffer(id, actor = null) {
  const cleanId = String(id || '').trim();
  if (!cleanId) throw new AppError(400, 'معرف العرض مطلوب', 'INVALID_OFFER_ID');
  let removedUrls = [];

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const offRes = await client.query('SELECT id, title FROM marketing_offers WHERE id = $1 LIMIT 1', [cleanId]);
      if (!offRes.rows[0]) throw new AppError(404, 'العرض التسويقي غير موجود', 'OFFER_NOT_FOUND');
      const imgRes = await client.query('SELECT image_url FROM marketing_offer_images WHERE offer_id = $1', [cleanId]);
      removedUrls = imgRes.rows.map((r) => r.image_url);
      await client.query('DELETE FROM marketing_offers WHERE id = $1', [cleanId]);
      await client.query('UPDATE marketing_banners SET offer_id = NULL WHERE offer_id = $1', [cleanId]);
    });
  } else {
    await withJsonTransaction(async (db) => {
      const exists = (db.marketingOffers || []).some((o) => o.id === cleanId);
      if (!exists) throw new AppError(404, 'العرض التسويقي غير موجود', 'OFFER_NOT_FOUND');
      removedUrls = (db.marketingOfferImages || []).filter((i) => i.offerId === cleanId).map((i) => i.imageUrl);
      db.marketingOffers = (db.marketingOffers || []).filter((o) => o.id !== cleanId);
      db.marketingOfferImages = (db.marketingOfferImages || []).filter((i) => i.offerId !== cleanId);
      db.marketingBanners = (db.marketingBanners || []).map((b) =>
        b.offerId === cleanId ? { ...b, offerId: null } : b
      );
    });
  }

  if (removedUrls.length > 0) {
    const raw = await readRawMarketingState();
    const stillUsed = collectAllUsedMediaUrls(raw);
    for (const u of removedUrls) {
      deleteStoredMarketingMediaUrlIfUnused(u, stillUsed);
    }
  }

  if (actor) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `حذف العرض التسويقي (${cleanId})`,
      module: 'العروض والتسويق',
      recordId: cleanId,
    });
  }

  return { ok: true, snapshot: await getAdminMarketingSnapshot() };
}

export async function reorderMarketingOffers(items = [], actor = null) {
  if (!Array.isArray(items) || items.length === 0) {
    return { snapshot: await getAdminMarketingSnapshot() };
  }
  const now = nowIso();
  if (await isPgMode()) {
    await withTransaction(async (client) => {
      for (const item of items) {
        const cleanId = String(item.id || '').trim();
        if (!cleanId || !Number.isFinite(Number(item.sortOrder))) continue;
        await client.query(
          'UPDATE marketing_offers SET sort_order = $1, updated_by = $2, updated_at = $3 WHERE id = $4',
          [Number(item.sortOrder), actor?.id || null, now, cleanId]
        );
      }
    });
  } else {
    await withJsonTransaction(async (db) => {
      const map = new Map(items.map((i) => [String(i.id || '').trim(), Number(i.sortOrder)]));
      db.marketingOffers = (db.marketingOffers || []).map((o) =>
        map.has(o.id) && Number.isFinite(map.get(o.id))
          ? { ...o, sortOrder: map.get(o.id), updatedBy: actor?.id || o.updatedBy, updatedAt: now }
          : o
      );
    });
  }
  return { snapshot: await getAdminMarketingSnapshot() };
}

// ============================================================================
// BANNERS CRUD + REORDER
// ============================================================================

function normalizeBannerPayload(payload = {}, existing = null, bannerId) {
  const title = payload.title !== undefined ? String(payload.title || '').trim() : existing?.title || '';
  const subtitle =
    payload.subtitle !== undefined ? String(payload.subtitle || '').trim() : existing?.subtitle || '';
  const imageUrl =
    payload.imageUrl !== undefined
      ? resolveMarketingImageInput(payload.imageUrl, { scope: 'banner', entityKey: bannerId }) || ''
      : existing?.imageUrl || '';

  if (!imageUrl && !title) {
    throw new AppError(400, 'يجب إضافة صورة أو عنوان للبانر الإعلاني', 'INVALID_BANNER_CONTENT');
  }

  const targetType =
    payload.targetType !== undefined
      ? String(payload.targetType || 'none').trim()
      : existing?.targetType || 'none';
  if (!VALID_BANNER_TARGET_TYPES.has(targetType)) {
    throw new AppError(400, `نوع توجيه البانر غير مدعوم: ${targetType}`, 'INVALID_BANNER_TARGET');
  }

  const startsAt =
    payload.startsAt !== undefined
      ? sanitizeOptionalIsoDate(payload.startsAt, 'تاريخ بداية البانر')
      : existing?.startsAt || null;
  const endsAt =
    payload.endsAt !== undefined
      ? sanitizeOptionalIsoDate(payload.endsAt, 'تاريخ نهاية البانر')
      : existing?.endsAt || null;
  if (startsAt && endsAt && Date.parse(endsAt) < Date.parse(startsAt)) {
    throw new AppError(400, 'تاريخ نهاية البانر يجب أن يكون بعد تاريخ البداية', 'INVALID_BANNER_DATES');
  }

  const durationMs =
    payload.durationMs !== undefined
      ? Math.max(1000, Math.min(60000, Math.round(Number(payload.durationMs || 4500))))
      : Math.max(1000, Number(existing?.durationMs || 4500));

  const targetId =
    payload.targetId !== undefined ? String(payload.targetId || '').trim() : existing?.targetId || '';
  const offerId =
    payload.offerId !== undefined
      ? payload.offerId
        ? String(payload.offerId).trim()
        : null
      : targetType === 'offer' && targetId
      ? targetId
      : existing?.offerId || null;

  return {
    id: bannerId,
    offerId,
    title,
    subtitle,
    imageUrl,
    targetType,
    targetId,
    targetLabel:
      payload.targetLabel !== undefined ? String(payload.targetLabel || '').trim() : existing?.targetLabel || '',
    isActive: payload.isActive !== undefined ? Boolean(payload.isActive) : existing ? existing.isActive !== false : true,
    isStatic: payload.isStatic !== undefined ? Boolean(payload.isStatic) : Boolean(existing?.isStatic),
    durationMs,
    sortOrder:
      payload.sortOrder !== undefined && Number.isFinite(Number(payload.sortOrder))
        ? Number(payload.sortOrder)
        : existing?.sortOrder ?? 0,
    startsAt,
    endsAt,
  };
}

export async function createMarketingBanner(payload = {}, actor = null) {
  const id = String(payload.id || generateServerId('MKB')).trim();
  const normalized = normalizeBannerPayload(payload, null, id);
  const now = nowIso();

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const sortOrder =
        payload.sortOrder !== undefined && Number.isFinite(Number(payload.sortOrder))
          ? Number(payload.sortOrder)
          : Number((await client.query('SELECT COALESCE(MAX(sort_order), 0) AS m FROM marketing_banners')).rows[0]?.m || 0) +
            1;
      await client.query(
        `INSERT INTO marketing_banners (
          id, offer_id, title, subtitle, image_url, target_type, target_id, target_label,
          is_active, is_static, duration_ms, sort_order, starts_at, ends_at,
          created_by, updated_by, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15,$16,$16)`,
        [
          id,
          normalized.offerId,
          normalized.title,
          normalized.subtitle,
          normalized.imageUrl,
          normalized.targetType,
          normalized.targetId,
          normalized.targetLabel,
          normalized.isActive,
          normalized.isStatic,
          normalized.durationMs,
          sortOrder,
          normalized.startsAt,
          normalized.endsAt,
          actor?.id || null,
          now,
        ]
      );
    });
  } else {
    await withJsonTransaction(async (db) => {
      const sortOrder =
        payload.sortOrder !== undefined && Number.isFinite(Number(payload.sortOrder))
          ? Number(payload.sortOrder)
          : (db.marketingBanners || []).reduce((m, b) => Math.max(m, Number(b.sortOrder || 0)), 0) + 1;
      db.marketingBanners.push({
        ...normalized,
        sortOrder,
        createdBy: actor?.id || undefined,
        updatedBy: actor?.id || undefined,
        createdAt: now,
        updatedAt: now,
      });
    });
  }

  if (actor) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `إضافة بانر إعلاني (${normalized.title || id})`,
      module: 'العروض والتسويق',
      recordId: id,
    });
  }

  const snap = await getAdminMarketingSnapshot();
  return {
    banner: snap.banners.find((b) => b.id === id) || null,
    snapshot: snap,
  };
}

export async function updateMarketingBanner(id, payload = {}, actor = null) {
  const cleanId = String(id || '').trim();
  if (!cleanId) throw new AppError(400, 'معرف البانر مطلوب', 'INVALID_BANNER_ID');
  const now = nowIso();
  let previousImageUrl = '';

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const res = await client.query('SELECT * FROM marketing_banners WHERE id = $1 LIMIT 1', [cleanId]);
      if (!res.rows[0]) throw new AppError(404, 'البانر غير موجود', 'BANNER_NOT_FOUND');
      const existing = mapPgBannerRow(res.rows[0]);
      previousImageUrl = existing.imageUrl || '';
      const normalized = normalizeBannerPayload(payload, existing, cleanId);

      await client.query(
        `UPDATE marketing_banners SET
          offer_id = $1, title = $2, subtitle = $3, image_url = $4,
          target_type = $5, target_id = $6, target_label = $7,
          is_active = $8, is_static = $9, duration_ms = $10, sort_order = $11,
          starts_at = $12, ends_at = $13, updated_by = $14, updated_at = $15
         WHERE id = $16`,
        [
          normalized.offerId,
          normalized.title,
          normalized.subtitle,
          normalized.imageUrl,
          normalized.targetType,
          normalized.targetId,
          normalized.targetLabel,
          normalized.isActive,
          normalized.isStatic,
          normalized.durationMs,
          normalized.sortOrder,
          normalized.startsAt,
          normalized.endsAt,
          actor?.id || null,
          now,
          cleanId,
        ]
      );
    });
  } else {
    await withJsonTransaction(async (db) => {
      const idx = (db.marketingBanners || []).findIndex((b) => b.id === cleanId);
      if (idx === -1) throw new AppError(404, 'البانر غير موجود', 'BANNER_NOT_FOUND');
      const existing = db.marketingBanners[idx];
      previousImageUrl = existing.imageUrl || '';
      const normalized = normalizeBannerPayload(payload, existing, cleanId);
      db.marketingBanners[idx] = {
        ...existing,
        ...normalized,
        updatedBy: actor?.id || existing.updatedBy,
        updatedAt: now,
      };
    });
  }

  if (previousImageUrl && payload.imageUrl !== undefined) {
    const raw = await readRawMarketingState();
    deleteStoredMarketingMediaUrlIfUnused(previousImageUrl, collectAllUsedMediaUrls(raw));
  }

  if (actor) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `تعديل بانر إعلاني (${payload.title || cleanId})`,
      module: 'العروض والتسويق',
      recordId: cleanId,
    });
  }

  const snap = await getAdminMarketingSnapshot();
  return {
    banner: snap.banners.find((b) => b.id === cleanId) || null,
    snapshot: snap,
  };
}

export async function reorderMarketingBanners(items = [], actor = null) {
  if (!Array.isArray(items) || items.length === 0) {
    return { snapshot: await getAdminMarketingSnapshot() };
  }
  const now = nowIso();
  if (await isPgMode()) {
    await withTransaction(async (client) => {
      for (const item of items) {
        const cleanId = String(item.id || '').trim();
        if (!cleanId || !Number.isFinite(Number(item.sortOrder))) continue;
        await client.query(
          'UPDATE marketing_banners SET sort_order = $1, updated_by = $2, updated_at = $3 WHERE id = $4',
          [Number(item.sortOrder), actor?.id || null, now, cleanId]
        );
      }
    });
  } else {
    await withJsonTransaction(async (db) => {
      const map = new Map(items.map((i) => [String(i.id || '').trim(), Number(i.sortOrder)]));
      db.marketingBanners = (db.marketingBanners || []).map((b) =>
        map.has(b.id) && Number.isFinite(map.get(b.id))
          ? { ...b, sortOrder: map.get(b.id), updatedBy: actor?.id || b.updatedBy, updatedAt: now }
          : b
      );
    });
  }
  return { snapshot: await getAdminMarketingSnapshot() };
}

export async function deleteMarketingBanner(id, actor = null) {
  const cleanId = String(id || '').trim();
  if (!cleanId) throw new AppError(400, 'معرف البانر مطلوب', 'INVALID_BANNER_ID');
  let removedUrl = '';

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const res = await client.query('SELECT id, image_url FROM marketing_banners WHERE id = $1 LIMIT 1', [cleanId]);
      if (!res.rows[0]) throw new AppError(404, 'البانر غير موجود', 'BANNER_NOT_FOUND');
      removedUrl = res.rows[0].image_url || '';
      await client.query('DELETE FROM marketing_banners WHERE id = $1', [cleanId]);
    });
  } else {
    await withJsonTransaction(async (db) => {
      const found = (db.marketingBanners || []).find((b) => b.id === cleanId);
      if (!found) throw new AppError(404, 'البانر غير موجود', 'BANNER_NOT_FOUND');
      removedUrl = found.imageUrl || '';
      db.marketingBanners = (db.marketingBanners || []).filter((b) => b.id !== cleanId);
    });
  }

  if (removedUrl) {
    const raw = await readRawMarketingState();
    deleteStoredMarketingMediaUrlIfUnused(removedUrl, collectAllUsedMediaUrls(raw));
  }

  if (actor) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `حذف بانر إعلاني (${cleanId})`,
      module: 'العروض والتسويق',
      recordId: cleanId,
    });
  }

  return { ok: true, snapshot: await getAdminMarketingSnapshot() };
}

// ============================================================================
// MARKETING BRANDS / COMPANIES & SECTION-BRAND HIERARCHY
// ============================================================================

export async function createMarketingBrand(payload = {}, actor = null) {
  const name = String(payload.name || '').trim();
  if (!name) {
    throw new AppError(400, 'اسم الشركة أو العلامة التجارية مطلوب', 'INVALID_BRAND_NAME');
  }
  const normalizedName = normalizeBrandKey(name);
  const id = String(payload.id || generateServerId('MKBd')).trim();
  const slug = String(payload.slug || slugifyArabicOrAscii(name)).trim();
  const description = String(payload.description || '').trim();
  const rawLogo = payload.logoUrl ?? payload.logo;
  const logoUrl =
    rawLogo !== undefined
      ? resolveMarketingImageInput(rawLogo, { scope: 'brand', entityKey: id })
      : '';
  const isActive = payload.isActive !== undefined ? Boolean(payload.isActive) : true;
  const collectionIds = Array.isArray(payload.collectionIds) ? normalizeIdArray(payload.collectionIds) : [];
  const now = nowIso();

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const dup = await client.query('SELECT id FROM marketing_brands WHERE normalized_name = $1 LIMIT 1', [
        normalizedName,
      ]);
      if (dup.rows[0]) {
        throw new AppError(409, 'توجد شركة / علامة تجارية بنفس الاسم مسبقًا', 'DUPLICATE_BRAND_NAME');
      }
      const sortOrder =
        payload.sortOrder !== undefined && Number.isFinite(Number(payload.sortOrder))
          ? Number(payload.sortOrder)
          : Number((await client.query('SELECT COALESCE(MAX(sort_order), 0) AS m FROM marketing_brands')).rows[0]?.m || 0) +
            1;
      await client.query(
        `INSERT INTO marketing_brands (
          id, name, normalized_name, slug, description, logo_url, sort_order, is_active, created_by, updated_by, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$10)`,
        [id, name, normalizedName, slug, description, logoUrl, sortOrder, isActive, actor?.id || null, now]
      );
      for (let i = 0; i < collectionIds.length; i++) {
        await client.query(
          `INSERT INTO marketing_section_brands (id, collection_id, brand_id, sort_order, is_active, created_at)
           VALUES ($1,$2,$3,$4,TRUE,$5) ON CONFLICT (collection_id, brand_id) DO NOTHING`,
          [generateServerId('MSB'), collectionIds[i], id, i + 1, now]
        );
      }
    });
  } else {
    await withJsonTransaction(async (db) => {
      if (!Array.isArray(db.marketingBrands)) db.marketingBrands = [];
      if (!Array.isArray(db.marketingSectionBrands)) db.marketingSectionBrands = [];
      if (db.marketingBrands.some((b) => (b.normalizedName || normalizeBrandKey(b.name)) === normalizedName)) {
        throw new AppError(409, 'توجد شركة / علامة تجارية بنفس الاسم مسبقًا', 'DUPLICATE_BRAND_NAME');
      }
      const sortOrder =
        payload.sortOrder !== undefined && Number.isFinite(Number(payload.sortOrder))
          ? Number(payload.sortOrder)
          : db.marketingBrands.reduce((m, b) => Math.max(m, Number(b.sortOrder || 0)), 0) + 1;
      db.marketingBrands.push({
        id,
        name,
        normalizedName,
        slug,
        description,
        logoUrl,
        sortOrder,
        isActive,
        createdBy: actor?.id || undefined,
        updatedBy: actor?.id || undefined,
        createdAt: now,
        updatedAt: now,
      });
      for (let i = 0; i < collectionIds.length; i++) {
        const cid = collectionIds[i];
        if (!db.marketingSectionBrands.some((sb) => sb.collectionId === cid && sb.brandId === id)) {
          db.marketingSectionBrands.push({
            id: generateServerId('MSB'),
            collectionId: cid,
            brandId: id,
            sortOrder: i + 1,
            isActive: true,
            createdAt: now,
          });
        }
      }
    });
  }

  if (actor) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `إضافة شركة / علامة تجارية (${name})`,
      module: 'العروض والتسويق',
      recordId: id,
    });
  }
  const snap = await getAdminMarketingSnapshot();
  return {
    brand: snap.brands.find((b) => b.id === id) || null,
    snapshot: snap,
  };
}

export async function updateMarketingBrand(id, payload = {}, actor = null) {
  const cleanId = String(id || '').trim();
  if (!cleanId) throw new AppError(400, 'معرف الشركة مطلوب', 'INVALID_BRAND_ID');
  const now = nowIso();
  let previousLogoUrl = '';

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const res = await client.query('SELECT * FROM marketing_brands WHERE id = $1 LIMIT 1', [cleanId]);
      const existing = res.rows[0];
      if (!existing) throw new AppError(404, 'الشركة / العلامة التجارية غير موجودة', 'BRAND_NOT_FOUND');
      previousLogoUrl = existing.logo_url || '';

      const nextName = payload.name !== undefined ? String(payload.name || '').trim() : existing.name;
      if (!nextName) throw new AppError(400, 'اسم الشركة / العلامة التجارية مطلوب', 'INVALID_BRAND_NAME');
      const nextNormalized = normalizeBrandKey(nextName);
      if (nextNormalized !== existing.normalized_name) {
        const dup = await client.query(
          'SELECT id FROM marketing_brands WHERE normalized_name = $1 AND id <> $2 LIMIT 1',
          [nextNormalized, cleanId]
        );
        if (dup.rows[0]) {
          throw new AppError(409, 'توجد شركة / علامة تجارية بنفس الاسم مسبقًا', 'DUPLICATE_BRAND_NAME');
        }
      }
      const nextSlug =
        payload.slug !== undefined ? String(payload.slug || '').trim() : existing.slug || slugifyArabicOrAscii(nextName);
      const nextDesc = payload.description !== undefined ? String(payload.description || '').trim() : existing.description || '';
      const rawLogo = payload.logoUrl !== undefined ? payload.logoUrl : payload.logo;
      const nextLogoUrl = payload.clearLogo
        ? ''
        : rawLogo !== undefined
        ? resolveMarketingImageInput(rawLogo, { scope: 'brand', entityKey: cleanId })
        : existing.logo_url || '';
      const nextSortOrder =
        payload.sortOrder !== undefined && Number.isFinite(Number(payload.sortOrder))
          ? Number(payload.sortOrder)
          : Number(existing.sort_order || 0);
      const nextIsActive = payload.isActive !== undefined ? Boolean(payload.isActive) : existing.is_active !== false;

      await client.query(
        `UPDATE marketing_brands
         SET name = $1, normalized_name = $2, slug = $3, description = $4, logo_url = $5,
             sort_order = $6, is_active = $7, updated_by = $8, updated_at = $9
         WHERE id = $10`,
        [nextName, nextNormalized, nextSlug, nextDesc, nextLogoUrl, nextSortOrder, nextIsActive, actor?.id || null, now, cleanId]
      );
      if (nextName !== existing.name) {
        await client.query('UPDATE products SET brand = $1 WHERE brand_id = $2', [nextName, cleanId]);
      }

      if (Array.isArray(payload.collectionIds)) {
        const colIds = normalizeIdArray(payload.collectionIds);
        await client.query('DELETE FROM marketing_section_brands WHERE brand_id = $1', [cleanId]);
        for (let i = 0; i < colIds.length; i++) {
          await client.query(
            `INSERT INTO marketing_section_brands (id, collection_id, brand_id, sort_order, is_active, created_at)
             VALUES ($1,$2,$3,$4,TRUE,$5) ON CONFLICT (collection_id, brand_id) DO NOTHING`,
            [generateServerId('MSB'), colIds[i], cleanId, i + 1, now]
          );
        }
      }
    });
  } else {
    await withJsonTransaction(async (db) => {
      if (!Array.isArray(db.marketingBrands)) db.marketingBrands = [];
      if (!Array.isArray(db.marketingSectionBrands)) db.marketingSectionBrands = [];
      const idx = db.marketingBrands.findIndex((b) => b.id === cleanId);
      if (idx === -1) throw new AppError(404, 'الشركة / العلامة التجارية غير موجودة', 'BRAND_NOT_FOUND');
      const existing = db.marketingBrands[idx];
      previousLogoUrl = existing.logoUrl || '';

      const nextName = payload.name !== undefined ? String(payload.name || '').trim() : existing.name;
      if (!nextName) throw new AppError(400, 'اسم الشركة / العلامة التجارية مطلوب', 'INVALID_BRAND_NAME');
      const nextNormalized = normalizeBrandKey(nextName);
      if (
        db.marketingBrands.some(
          (b) => b.id !== cleanId && (b.normalizedName || normalizeBrandKey(b.name)) === nextNormalized
        )
      ) {
        throw new AppError(409, 'توجد شركة / علامة تجارية بنفس الاسم مسبقًا', 'DUPLICATE_BRAND_NAME');
      }
      const rawLogo = payload.logoUrl !== undefined ? payload.logoUrl : payload.logo;
      const nextLogoUrl = payload.clearLogo
        ? ''
        : rawLogo !== undefined
        ? resolveMarketingImageInput(rawLogo, { scope: 'brand', entityKey: cleanId })
        : existing.logoUrl || '';

      db.marketingBrands[idx] = {
        ...existing,
        name: nextName,
        normalizedName: nextNormalized,
        slug: payload.slug !== undefined ? String(payload.slug || '').trim() : existing.slug || slugifyArabicOrAscii(nextName),
        description: payload.description !== undefined ? String(payload.description || '').trim() : existing.description || '',
        logoUrl: nextLogoUrl,
        sortOrder:
          payload.sortOrder !== undefined && Number.isFinite(Number(payload.sortOrder))
            ? Number(payload.sortOrder)
            : Number(existing.sortOrder || 0),
        isActive: payload.isActive !== undefined ? Boolean(payload.isActive) : existing.isActive !== false,
        updatedBy: actor?.id || existing.updatedBy,
        updatedAt: now,
      };
      if (nextName !== existing.name) {
        for (const p of db.products || []) {
          if (p.brandId === cleanId) p.brand = nextName;
        }
      }
      if (Array.isArray(payload.collectionIds)) {
        const colIds = normalizeIdArray(payload.collectionIds);
        db.marketingSectionBrands = db.marketingSectionBrands.filter((sb) => sb.brandId !== cleanId);
        for (let i = 0; i < colIds.length; i++) {
          db.marketingSectionBrands.push({
            id: generateServerId('MSB'),
            collectionId: colIds[i],
            brandId: cleanId,
            sortOrder: i + 1,
            isActive: true,
            createdAt: now,
          });
        }
      }
    });
  }

  if (previousLogoUrl && (payload.logoUrl !== undefined || payload.logo !== undefined || payload.clearLogo)) {
    const raw = await readRawMarketingState();
    deleteStoredMarketingMediaUrlIfUnused(previousLogoUrl, collectAllUsedMediaUrls(raw));
  }

  if (actor) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `تعديل شركة / علامة تجارية (${payload.name || cleanId})`,
      module: 'العروض والتسويق',
      recordId: cleanId,
    });
  }

  const snap = await getAdminMarketingSnapshot();
  return {
    brand: snap.brands.find((b) => b.id === cleanId) || null,
    snapshot: snap,
  };
}

export async function reorderMarketingBrands(items = [], actor = null) {
  if (!Array.isArray(items) || items.length === 0) {
    return { snapshot: await getAdminMarketingSnapshot() };
  }
  const now = nowIso();
  if (await isPgMode()) {
    await withTransaction(async (client) => {
      for (const item of items) {
        const cleanId = String(item.id || '').trim();
        if (!cleanId || !Number.isFinite(Number(item.sortOrder))) continue;
        await client.query(
          'UPDATE marketing_brands SET sort_order = $1, updated_by = $2, updated_at = $3 WHERE id = $4',
          [Number(item.sortOrder), actor?.id || null, now, cleanId]
        );
      }
    });
  } else {
    await withJsonTransaction(async (db) => {
      const map = new Map(items.map((i) => [String(i.id || '').trim(), Number(i.sortOrder)]));
      db.marketingBrands = (db.marketingBrands || []).map((b) =>
        map.has(b.id) && Number.isFinite(map.get(b.id))
          ? { ...b, sortOrder: map.get(b.id), updatedBy: actor?.id || b.updatedBy, updatedAt: now }
          : b
      );
    });
  }
  return { snapshot: await getAdminMarketingSnapshot() };
}

export async function deleteMarketingBrand(id, { force = false } = {}, actor = null) {
  const cleanId = String(id || '').trim();
  if (!cleanId) throw new AppError(400, 'معرف الشركة مطلوب', 'INVALID_BRAND_ID');
  let removedLogoUrl = '';

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const res = await client.query('SELECT * FROM marketing_brands WHERE id = $1 LIMIT 1', [cleanId]);
      if (!res.rows[0]) throw new AppError(404, 'الشركة / العلامة التجارية غير موجودة', 'BRAND_NOT_FOUND');
      removedLogoUrl = res.rows[0].logo_url || '';
      if (!force) {
        const prodCount = await client.query('SELECT COUNT(*)::int AS cnt FROM products WHERE brand_id = $1', [cleanId]);
        if (Number(prodCount.rows[0]?.cnt || 0) > 0) {
          throw new AppError(
            409,
            'لا يمكن حذف الشركة لأنها مرتبطة بأصناف حاليًا. يمكنك تعطيلها بدلاً من الحذف أو تأكيد الحذف الإجباري.',
            'BRAND_HAS_PRODUCTS'
          );
        }
      } else {
        await client.query('UPDATE products SET brand_id = NULL WHERE brand_id = $1', [cleanId]);
      }
      await client.query('DELETE FROM marketing_section_brands WHERE brand_id = $1', [cleanId]);
      await client.query('DELETE FROM marketing_brands WHERE id = $1', [cleanId]);
    });
  } else {
    await withJsonTransaction(async (db) => {
      const found = (db.marketingBrands || []).find((b) => b.id === cleanId);
      if (!found) throw new AppError(404, 'الشركة / العلامة التجارية غير موجودة', 'BRAND_NOT_FOUND');
      removedLogoUrl = found.logoUrl || '';
      const hasLinkedProds = (db.products || []).some((p) => p.brandId === cleanId);
      if (!force && hasLinkedProds) {
        throw new AppError(
          409,
          'لا يمكن حذف الشركة لأنها مرتبطة بأصناف حاليًا. يمكنك تعطيلها بدلاً من الحذف أو تأكيد الحذف الإجباري.',
          'BRAND_HAS_PRODUCTS'
        );
      }
      if (force) {
        for (const p of db.products || []) {
          if (p.brandId === cleanId) delete p.brandId;
        }
      }
      db.marketingSectionBrands = (db.marketingSectionBrands || []).filter((sb) => sb.brandId !== cleanId);
      db.marketingBrands = (db.marketingBrands || []).filter((b) => b.id !== cleanId);
    });
  }

  if (removedLogoUrl) {
    const raw = await readRawMarketingState();
    deleteStoredMarketingMediaUrlIfUnused(removedLogoUrl, collectAllUsedMediaUrls(raw));
  }

  if (actor) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `حذف شركة / علامة تجارية (${cleanId})`,
      module: 'العروض والتسويق',
      recordId: cleanId,
    });
  }
  return { ok: true, snapshot: await getAdminMarketingSnapshot() };
}

export async function setMarketingCollectionBrands(collectionId, brandIds = [], actor = null) {
  const cleanColId = String(collectionId || '').trim();
  if (!cleanColId) throw new AppError(400, 'معرف القسم مطلوب', 'INVALID_COLLECTION_ID');
  const cleanBrandIds = normalizeIdArray(brandIds);
  const now = nowIso();

  if (await isPgMode()) {
    await withTransaction(async (client) => {
      const col = await client.query('SELECT id FROM marketing_collections WHERE id = $1 LIMIT 1', [cleanColId]);
      if (!col.rows[0]) throw new AppError(404, 'القسم غير موجود', 'COLLECTION_NOT_FOUND');
      await client.query('DELETE FROM marketing_section_brands WHERE collection_id = $1', [cleanColId]);
      for (let i = 0; i < cleanBrandIds.length; i++) {
        await client.query(
          `INSERT INTO marketing_section_brands (id, collection_id, brand_id, sort_order, is_active, created_at)
           VALUES ($1,$2,$3,$4,TRUE,$5) ON CONFLICT (collection_id, brand_id) DO NOTHING`,
          [generateServerId('MSB'), cleanColId, cleanBrandIds[i], i + 1, now]
        );
      }
    });
  } else {
    await withJsonTransaction(async (db) => {
      const col = (db.marketingCollections || []).find((c) => c.id === cleanColId);
      if (!col) throw new AppError(404, 'القسم غير موجود', 'COLLECTION_NOT_FOUND');
      if (!Array.isArray(db.marketingSectionBrands)) db.marketingSectionBrands = [];
      db.marketingSectionBrands = db.marketingSectionBrands.filter((sb) => sb.collectionId !== cleanColId);
      for (let i = 0; i < cleanBrandIds.length; i++) {
        db.marketingSectionBrands.push({
          id: generateServerId('MSB'),
          collectionId: cleanColId,
          brandId: cleanBrandIds[i],
          sortOrder: i + 1,
          isActive: true,
          createdAt: now,
        });
      }
    });
  }

  if (actor) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `ربط شركات بقسم (${cleanColId})`,
      module: 'العروض والتسويق',
      recordId: cleanColId,
    });
  }
  return { ok: true, snapshot: await getAdminMarketingSnapshot() };
}

// ============================================================================
// PROMO PRICING & CUSTOMER-SCOPED PUBLISHED CATALOG
// ============================================================================

function computeDiscountedPrice(regularPrice, offer, quantity = 1) {
  const base = round2(Number(regularPrice || 0));
  if (!offer || base <= 0) return { hasDiscount: false, effectivePrice: base };
  const shouldApply = offer.applyToPricing === true || offer.offerType === 'single_product';
  if (!shouldApply) return { hasDiscount: false, effectivePrice: base };

  const qtyNum = Math.max(1, Number(quantity || 1));
  const minQty = Math.max(1, Number(offer.minQuantity || 1));
  if (qtyNum < minQty) return { hasDiscount: false, effectivePrice: base };

  if (offer.discountType === 'fixed_price' && Number(offer.offerPrice || 0) > 0) {
    const p = round2(Number(offer.offerPrice));
    if (p > 0 && p < base) return { hasDiscount: true, effectivePrice: p };
  } else if (offer.discountType === 'percent' && Number(offer.discountValue || 0) > 0) {
    const pct = Number(offer.discountValue);
    if (pct > 0 && pct < 100) {
      const p = round2(base * (1 - pct / 100));
      if (p > 0 && p < base) return { hasDiscount: true, effectivePrice: p };
    }
  } else if (offer.discountType === 'fixed_amount' && Number(offer.discountValue || 0) > 0) {
    const amt = Number(offer.discountValue);
    const p = round2(base - amt);
    if (p > 0 && p < base) return { hasDiscount: true, effectivePrice: p };
  } else if (offer.discountType === 'buy_x_get_y') {
    const buyQty = Math.max(0, Number(offer.buyQty || 0));
    const getQty = Math.max(0, Number(offer.getQty || 0));
    const cycle = buyQty + getQty;
    if (buyQty > 0 && getQty > 0 && qtyNum >= cycle) {
      const freeUnits = Math.floor(qtyNum / cycle) * getQty;
      const paidUnits = Math.max(0, qtyNum - freeUnits);
      const effective = round2((paidUnits * base) / qtyNum);
      if (effective > 0 && effective < base) {
        return { hasDiscount: true, effectivePrice: effective };
      }
    }
  }
  return { hasDiscount: false, effectivePrice: base };
}

export function buildMarketingLookup(rawState = {}) {
  const collections = rawState.collections || [];
  const collectionProducts = rawState.collectionProducts || [];
  const offers = rawState.offers || [];

  const descendantsByColId = new Map();
  for (const col of collections) {
    descendantsByColId.set(col.id, [col.id, ...collectDescendantCollectionIds(collections, col.id)]);
  }

  const productSetByColId = new Map();
  for (const link of collectionProducts) {
    const set = productSetByColId.get(link.collectionId) || new Set();
    set.add(link.productId);
    productSetByColId.set(link.collectionId, set);
  }

  const recursiveProductsByColId = new Map();
  for (const col of collections) {
    const recSet = new Set();
    for (const cid of descendantsByColId.get(col.id) || [col.id]) {
      for (const pid of productSetByColId.get(cid) || []) {
        recSet.add(pid);
      }
    }
    recursiveProductsByColId.set(col.id, recSet);
  }

  return {
    collections,
    collectionProducts,
    offers,
    descendantsByColId,
    productSetByColId,
    recursiveProductsByColId,
  };
}

export function resolveCustomerAllowedBasePrice(product, unitName, customer = null) {
  const cleanUnit = String(unitName || product?.baseUnit || '').trim();
  const catalogPrice = round2(getUnitSellingPrice(product, cleanUnit));
  const hist = customer?.priceHistory?.[product?.id];
  if (Array.isArray(hist) && hist.length > 0) {
    const latest = hist[hist.length - 1];
    const val = typeof latest === 'number' ? latest : latest?.price;
    const entryUnit = typeof latest === 'number' ? undefined : latest?.unit;
    if (typeof val === 'number' && val > 0 && val < catalogPrice && (!entryUnit || entryUnit === cleanUnit)) {
      return round2(val);
    }
  }
  return catalogPrice;
}

export function resolveActiveMarketingPromoForProduct(
  product,
  unitName,
  marketingLookupOrRaw,
  { customerId = null, customer = null, nowMs = Date.now(), publishedStorefront = null, quantity = 1 } = {}
) {
  const regularPrice = resolveCustomerAllowedBasePrice(product, unitName, customer);
  const legacyPromo = publishedStorefront
    ? resolveActiveStorefrontPromo(product, unitName, publishedStorefront, nowMs)
    : { hasPromo: false, regularPrice, effectivePrice: regularPrice };

  const lookup =
    marketingLookupOrRaw && marketingLookupOrRaw.recursiveProductsByColId instanceof Map
      ? marketingLookupOrRaw
      : buildMarketingLookup(marketingLookupOrRaw || {});

  const cleanUnit = String(unitName || product?.baseUnit || '').trim();
  const candidates = [];

  if (legacyPromo.hasPromo && legacyPromo.effectivePrice > 0 && legacyPromo.effectivePrice < regularPrice) {
    candidates.push({
      hasPromo: true,
      source: 'storefront',
      offerId: legacyPromo.offerId,
      badgeText: legacyPromo.badgeText || 'عرض خاص',
      regularPrice,
      effectivePrice: round2(legacyPromo.effectivePrice),
      discountAmount: round2(regularPrice - legacyPromo.effectivePrice),
      allowStacking: false,
      sortOrder: 9999,
    });
  }

  for (const offer of lookup.offers || []) {
    if (!offer || offer.isActive === false || offer.isPublished === false) continue;
    if (!isWindowActive(offer, nowMs)) continue;
    if (offer.unit && offer.unit !== cleanUnit) continue;
    if (!doesOfferMatchCustomer(offer, customerId, customer)) continue;

    const directlyTargeted = normalizeIdArray(offer.targetProductIds).includes(product.id);
    const colIds = normalizeIdArray([offer.collectionId, ...(offer.targetCollectionIds || [])]);
    const targetedViaCollection = colIds.some((cid) => lookup.recursiveProductsByColId.get(cid)?.has(product.id));
    const targetedViaBrand =
      product.brandId && normalizeIdArray(offer.targetBrandIds).includes(product.brandId);
    if (!directlyTargeted && !targetedViaCollection && !targetedViaBrand) continue;

    const discounted = computeDiscountedPrice(regularPrice, offer, quantity);
    if (!discounted.hasDiscount) continue;

    candidates.push({
      hasPromo: true,
      source: 'marketing',
      offerId: offer.id,
      badgeText: offer.badgeText || offer.title || 'عرض خاص',
      regularPrice,
      effectivePrice: discounted.effectivePrice,
      discountAmount: round2(regularPrice - discounted.effectivePrice),
      allowStacking: Boolean(offer.allowStacking),
      sortOrder: Number(offer.sortOrder || 0),
    });
  }

  if (candidates.length === 0) {
    return { hasPromo: false, regularPrice, effectivePrice: regularPrice };
  }

  // Enforce strict no double-discounting rule: choose single best offer (lowest effectivePrice, tie-break sortOrder)
  candidates.sort((a, b) => {
    if (a.effectivePrice !== b.effectivePrice) return a.effectivePrice - b.effectivePrice;
    return (a.sortOrder || 0) - (b.sortOrder || 0);
  });

  const best = candidates[0];
  return {
    hasPromo: true,
    source: best.source,
    offerId: best.offerId,
    badgeText: best.badgeText,
    regularPrice: best.regularPrice,
    effectivePrice: best.effectivePrice,
    discountAmount: best.discountAmount,
    appliedOfferIds: [best.offerId],
    competingOffersCount: candidates.length,
  };
}

export async function getRawPublishedMarketingData() {
  const raw = await readRawMarketingState();
  return buildMarketingLookup(raw);
}

function computeDynamicCatalogVersion({ rawState, mostRequestedProductIds = [], activeProductsCount = 0 }) {
  const timestamps = [];
  for (const c of rawState.collections || []) {
    if (c.updatedAt) timestamps.push(Date.parse(c.updatedAt) || 0);
  }
  for (const br of rawState.brands || []) {
    if (br.updatedAt) timestamps.push(Date.parse(br.updatedAt) || 0);
  }
  for (const sb of rawState.sectionBrands || []) {
    if (sb.createdAt) timestamps.push(Date.parse(sb.createdAt) || 0);
  }
  for (const o of rawState.offers || []) {
    if (o.updatedAt) timestamps.push(Date.parse(o.updatedAt) || 0);
  }
  for (const b of rawState.banners || []) {
    if (b.updatedAt) timestamps.push(Date.parse(b.updatedAt) || 0);
  }
  for (const cp of rawState.collectionProducts || []) {
    if (cp.createdAt) timestamps.push(Date.parse(cp.createdAt) || 0);
  }
  const maxTsMs = timestamps.length > 0 ? Math.max(...timestamps) : 1;
  const activeSignature = (rawState.offers || [])
    .map((o) => `${o.id}:${o.status || ''}:${o.isActive !== false ? 1 : 0}:${o.isPublished !== false ? 1 : 0}`)
    .join(',');
  const sig = `${maxTsMs}:${(rawState.collections || []).length}:${(rawState.collectionProducts || []).length}:${(rawState.brands || []).length}:${(rawState.sectionBrands || []).length}:${(rawState.offers || []).length}:${(rawState.banners || []).length}:${activeProductsCount}:${mostRequestedProductIds.length}:${activeSignature}`;
  let hash = 0;
  for (let i = 0; i < sig.length; i += 1) {
    hash = (hash * 31 + sig.charCodeAt(i)) | 0;
  }
  return Math.max(1, Math.abs(hash));
}

export async function getPublishedMarketingCatalogForActor(
  authContext = null,
  { nowMs = Date.now(), publishedStorefront = null, sinceVersion = null } = {}
) {
  const user = authContext?.user || null;
  const isCustomer = user?.role === 'customer';
  const customer = authContext?.customerProfile || null;
  const customerId = customer?.id || null;

  const [rawState, prodAndSettings] = await Promise.all([
    readRawMarketingState(),
    (async () => {
      if (await isPgMode()) {
        const pool = getPool();
        const [pRes, uRes, sRes] = await Promise.all([
          pool.query("SELECT id, name, code, brand_id, brand, base_unit, selling_price, status, created_at FROM products WHERE status = 'active'"),
          pool.query('SELECT * FROM product_units'),
          pool.query("SELECT extra_settings FROM system_settings WHERE id = 'default' LIMIT 1"),
        ]);
        const unitsByProd = new Map();
        for (const u of uRes.rows) {
          const list = unitsByProd.get(u.product_id) || [];
          list.push({
            name: u.name,
            conversionFactor: Number(u.conversion_factor || 1),
            sellingPrice: Number(u.selling_price || 0),
          });
          unitsByProd.set(u.product_id, list);
        }
        const prods = pRes.rows.map((p) => ({
          id: p.id,
          name: p.name,
          code: p.code,
          brandId: p.brand_id || undefined,
          brand: p.brand || undefined,
          baseUnit: p.base_unit,
          sellingPrice: Number(p.selling_price || 0),
          status: p.status,
          createdAt: isoTimestamp(p.created_at),
          units: unitsByProd.get(p.id) || [],
        }));
        const mobileCfg = sRes.rows[0]?.extra_settings?.mobileConfig || {};

        const demandByProductId = new Map();
        try {
          const invItemsRes = await pool.query(
            "SELECT ii.product_id, ii.quantity FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id WHERE i.type = 'sales' AND i.status = 'confirmed'"
          );
          for (const row of invItemsRes.rows || []) {
            if (!row.product_id) continue;
            demandByProductId.set(
              row.product_id,
              (demandByProductId.get(row.product_id) || 0) + Number(row.quantity || 0)
            );
          }
        } catch {
          // ignore if table absent in minimal test schemas
        }
        try {
          const ordItemsRes = await pool.query(
            "SELECT oi.product_id, oi.quantity FROM customer_item_order_items oi JOIN customer_item_orders o ON o.id = oi.order_id WHERE o.status NOT IN ('rejected', 'cancelled')"
          );
          for (const row of ordItemsRes.rows || []) {
            if (!row.product_id) continue;
            demandByProductId.set(
              row.product_id,
              (demandByProductId.get(row.product_id) || 0) + Number(row.quantity || 0)
            );
          }
        } catch {
          // ignore if table absent
        }

        return {
          products: prods,
          allowCustomerPriceView: Boolean(mobileCfg.allowCustomerPriceView),
          demandByProductId,
        };
      }
      const db = readJsonDatabase();
      const prods = (db.products || []).filter((p) => p.status === 'active');
      const mobileCfg = db.settings?.extraSettings?.mobileConfig || {};
      const demandByProductId = new Map();
      for (const inv of db.invoices || []) {
        if (inv.type !== 'sales' || inv.status !== 'confirmed') continue;
        for (const it of inv.items || []) {
          if (!it.productId) continue;
          demandByProductId.set(it.productId, (demandByProductId.get(it.productId) || 0) + Number(it.quantity || 0));
        }
      }
      for (const ord of db.customerItemOrders || []) {
        if (ord.status === 'rejected' || ord.status === 'cancelled') continue;
        for (const it of ord.items || []) {
          if (!it.productId) continue;
          demandByProductId.set(it.productId, (demandByProductId.get(it.productId) || 0) + Number(it.quantity || 0));
        }
      }
      return { products: prods, allowCustomerPriceView: Boolean(mobileCfg.allowCustomerPriceView), demandByProductId };
    })(),
  ]);

  const hiddenSet = new Set(normalizeIdArray(publishedStorefront?.hiddenProductIds));
  const activeProducts = prodAndSettings.products.filter((p) => p.status === 'active' && !hiddenSet.has(p.id));
  const activeProductMap = new Map(activeProducts.map((p) => [p.id, p]));
  const allowPriceView = !isCustomer || prodAndSettings.allowCustomerPriceView;

  const mostRequestedProductIds = Array.from((prodAndSettings.demandByProductId || new Map()).entries())
    .filter(([pid, qty]) => activeProductMap.has(pid) && Number(qty) > 0)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .slice(0, 12)
    .map(([pid]) => pid);

  const computedVersion = computeDynamicCatalogVersion({
    rawState,
    mostRequestedProductIds,
    activeProductsCount: activeProducts.length,
  });

  if (sinceVersion !== null && sinceVersion !== undefined && Number(sinceVersion) === computedVersion) {
    return {
      version: computedVersion,
      notModified: true,
      generatedAt: nowIso(),
      allowPriceView,
    };
  }

  // Determine collections whose entire ancestor chain is active
  const colById = new Map(rawState.collections.map((c) => [c.id, c]));
  const isNodeAndAncestorsActive = (col) => {
    const visited = new Set();
    let cur = col;
    while (cur) {
      if (!cur.isActive || visited.has(cur.id)) return false;
      visited.add(cur.id);
      cur = cur.parentId ? colById.get(cur.parentId) : null;
    }
    return true;
  };
  const activeCollectionsRaw = rawState.collections.filter(isNodeAndAncestorsActive);
  const activeCollectionIds = new Set(activeCollectionsRaw.map((c) => c.id));
  const activeColProducts = rawState.collectionProducts.filter(
    (cp) => activeCollectionIds.has(cp.collectionId) && activeProductMap.has(cp.productId)
  );

  const activeBrandsRaw = (rawState.brands || []).filter((b) => b.isActive !== false);
  const activeBrandIdSet = new Set(activeBrandsRaw.map((b) => b.id));
  const activeSectionBrands = (rawState.sectionBrands || []).filter(
    (sb) => sb.isActive !== false && activeCollectionIds.has(sb.collectionId) && activeBrandIdSet.has(sb.brandId)
  );

  const brandIdsByColId = new Map();
  const colIdsByBrandId = new Map();
  for (const sb of activeSectionBrands) {
    const bArr = brandIdsByColId.get(sb.collectionId) || [];
    if (!bArr.includes(sb.brandId)) bArr.push(sb.brandId);
    brandIdsByColId.set(sb.collectionId, bArr);

    const cArr = colIdsByBrandId.get(sb.brandId) || [];
    if (!cArr.includes(sb.collectionId)) cArr.push(sb.collectionId);
    colIdsByBrandId.set(sb.brandId, cArr);
  }
  const activeBrandById = new Map(activeBrandsRaw.map((b) => [b.id, b]));
  const brands = activeBrandsRaw.map((b) => ({
    id: b.id,
    name: b.name,
    normalizedName: b.normalizedName || normalizeBrandKey(b.name),
    slug: b.slug || '',
    description: b.description || '',
    logoUrl: b.logoUrl || '',
    sortOrder: Number(b.sortOrder || 0),
    isActive: true,
    collectionIds: colIdsByBrandId.get(b.id) || [],
  }));

  const lookup = buildMarketingLookup({
    collections: activeCollectionsRaw,
    collectionProducts: activeColProducts,
    offers: rawState.offers,
  });

  const collections = activeCollectionsRaw.map((c) => {
    const bIds = brandIdsByColId.get(c.id) || [];
    return {
      id: c.id,
      parentId: c.parentId || null,
      name: c.name,
      slug: c.slug,
      description: c.description,
      imageUrl: c.imageUrl,
      sortOrder: c.sortOrder,
      isActive: true,
      directProductIds: Array.from(lookup.productSetByColId.get(c.id) || []),
      recursiveProductIds: Array.from(lookup.recursiveProductsByColId.get(c.id) || []),
      brandIds: bIds,
      brands: bIds.map((bid) => activeBrandById.get(bid)).filter(Boolean),
      childCount: activeCollectionsRaw.filter((ch) => ch.parentId === c.id).length,
    };
  });

  const offers = rawState.offers
    .filter((off) => {
      if (!off.isActive || !off.isPublished) return false;
      if (!isWindowActive(off, nowMs)) return false;
      if (isCustomer && !doesOfferMatchCustomer(off, customerId, customer)) {
        return false;
      }
      return true;
    })
    .map((off) => {
      const validColIds = normalizeIdArray(off.targetCollectionIds).filter((cid) => activeCollectionIds.has(cid));
      const validPrimaryColId = off.collectionId && activeCollectionIds.has(off.collectionId) ? off.collectionId : null;
      const validBrandIds = normalizeIdArray(off.targetBrandIds).filter((bid) => activeBrandIdSet.has(bid));
      const directProdIds = normalizeIdArray(off.targetProductIds).filter((pid) => activeProductMap.has(pid));
      const combinedProdIds = new Set(directProdIds);
      for (const cid of [validPrimaryColId, ...validColIds].filter(Boolean)) {
        for (const pid of lookup.recursiveProductsByColId.get(cid) || []) {
          if (activeProductMap.has(pid)) combinedProdIds.add(pid);
        }
      }
      if (validBrandIds.length > 0) {
        const brandSet = new Set(validBrandIds);
        for (const prod of activeProducts) {
          if (prod.brandId && brandSet.has(prod.brandId)) {
            combinedProdIds.add(prod.id);
          }
        }
      }
      if (off.offerType === 'new_arrivals' && combinedProdIds.size === 0) {
        const sortedNew = [...activeProducts].sort((a, b) =>
          String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
        );
        for (const p of sortedNew.slice(0, 12)) {
          combinedProdIds.add(p.id);
        }
      }
      return {
        id: off.id,
        internalName: off.internalName || '',
        title: off.title,
        description: off.description,
        offerType: off.offerType,
        badgeText: off.badgeText,
        collectionId: validPrimaryColId,
        discountType: off.discountType,
        discountValue: off.discountValue,
        offerPrice: off.offerPrice,
        applyToPricing: off.applyToPricing,
        unit: off.unit,
        minQuantity: Math.max(1, Number(off.minQuantity || 1)),
        buyQty: Math.max(0, Number(off.buyQty || 0)),
        getQty: Math.max(0, Number(off.getQty || 0)),
        terms: off.terms || '',
        allowStacking: Boolean(off.allowStacking),
        status: deriveOfferStatusFromFlags(off, nowMs),
        targetProductIds: directProdIds,
        targetCollectionIds: validColIds,
        targetBrandIds: validBrandIds,
        targetCustomerIds: normalizeIdArray(off.targetCustomerIds),
        targetCustomerGroups: normalizeIdArray(off.targetCustomerGroups),
        resolvedProductIds: Array.from(combinedProdIds),
        startsAt: off.startsAt,
        endsAt: off.endsAt,
        sortOrder: off.sortOrder,
        images: (off.images || []).map((img) => ({
          id: img.id,
          offerId: img.offerId,
          imageUrl: img.imageUrl,
          altText: img.altText,
          sortOrder: img.sortOrder,
          isPrimary: img.isPrimary,
        })),
      };
    });

  const activeOfferIdSet = new Set(offers.map((o) => o.id));
  const banners = rawState.banners
    .filter((b) => {
      if (!isWindowActive(b, nowMs)) return false;
      if (b.offerId && !activeOfferIdSet.has(b.offerId)) {
        const referencedOffer = rawState.offers.find((o) => o.id === b.offerId);
        if (referencedOffer) return false;
      }
      if (b.targetType === 'collection' || b.targetType === 'section') {
        if (b.targetId && !activeCollectionIds.has(b.targetId)) return false;
      }
      if (b.targetType === 'brand') {
        if (b.targetId && !activeBrandIdSet.has(b.targetId)) return false;
      }
      if (b.targetType === 'product' && b.targetId && !activeProductMap.has(b.targetId)) {
        return false;
      }
      return true;
    })
    .map((b) => ({
      id: b.id,
      offerId: b.offerId || null,
      title: b.title,
      subtitle: b.subtitle,
      imageUrl: b.imageUrl,
      targetType: b.targetType,
      targetId: b.targetId,
      targetLabel: b.targetLabel,
      isStatic: Boolean(b.isStatic),
      durationMs: Math.max(1000, Number(b.durationMs || 4500)),
      sortOrder: b.sortOrder,
      startsAt: b.startsAt,
      endsAt: b.endsAt,
    }));

  // Compute server-verified customer pricing per product/unit (zero price leak if allowPriceView === false)
  const productPricingById = {};
  if (allowPriceView) {
    for (const prod of activeProducts) {
      const unitNames = Array.from(
        new Set([prod.baseUnit, ...(prod.units || []).map((u) => u.name)].filter(Boolean))
      );
      const unitPrices = {};
      for (const uName of unitNames) {
        const promo = resolveActiveMarketingPromoForProduct(prod, uName, lookup, {
          customerId,
          customer,
          nowMs,
          publishedStorefront,
        });
        unitPrices[uName] = promo;
      }
      const basePromo = unitPrices[prod.baseUnit] || resolveActiveMarketingPromoForProduct(prod, prod.baseUnit, lookup, {
        customerId,
        customer,
        nowMs,
        publishedStorefront,
      });
      productPricingById[prod.id] = {
        ...basePromo,
        units: unitPrices,
      };
    }
  }

  return {
    version: computedVersion,
    generatedAt: nowIso(),
    allowPriceView,
    collections,
    brands,
    sectionBrands: activeSectionBrands,
    offers,
    banners,
    mostRequestedProductIds,
    productPricingById,
  };
}
