import { getPool, withTransaction } from '../postgres.js';
import { readJsonDatabase, withJsonTransaction } from '../jsonLedger.js';
import { generateServerId } from '../../utils/crypto.js';
import {
  AppError,
  nowIso,
  round2,
  round3,
  getUnitSellingPrice,
  getUnitFactor,
  buildPgInPredicate,
  computeProductSellableQty,
} from '../../utils/errors.js';
import {
  aggregateRequestedBaseQtyByProduct,
  computeReservedQtyByProductPgTx,
  computeReservedQtyByProductJsonTx,
} from '../../utils/stockAvailabilityGuard.js';
import {
  resolveMarketingImageInput,
  deleteStoredMarketingMediaUrlIfUnused,
} from '../../utils/marketingMedia.js';
import { isPgMode, isoTimestamp } from './mode.js';
import { recordAuditLog } from './authStore.js';
import { resolveActiveStorefrontPromo } from './storefrontStore.js';
import { getPublicStorefrontRankingsSnapshot } from './storeAnalyticsStore.js';
import {
  resolveEffectiveMinOrderPgTx,
  resolveEffectiveMinOrderJsonTx,
  evaluateMinOrderCheck,
} from './minOrderStore.js';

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
  'bundle',
  'cart_total',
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

export const VALID_SALE_CHANNELS = new Set(['wholesale', 'retail', 'both']);

export const VALID_CONFLICT_POLICIES = new Set([
  'highest_discount',
  'highest_priority',
  'allow_stacking',
]);

export const VALID_BANNER_PLACEMENTS = new Set([
  'hero',
  'mid',
  'secondary',
  'home_hero',
  'home_mid',
  'deals_top',
  'category_top',
  'featured_sidebar',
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

function normalizeBundleItems(raw) {
  if (!Array.isArray(raw)) return [];
  const itemsByProductUnit = new Map();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const productId = String(entry.productId || '').trim();
    if (!productId) continue;
    const unit = String(entry.unit || '').trim();
    const quantity = round3(Math.max(0.001, Number(entry.quantity || 1)));
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new AppError(400, 'كمية أحد أصناف الباقة غير صالحة', 'INVALID_BUNDLE_ITEM_QUANTITY');
    }
    const offerUnitPriceProvided =
      entry.offerUnitPrice !== undefined &&
      entry.offerUnitPrice !== null &&
      entry.offerUnitPrice !== '';
    const hasOfferUnitPrice =
      offerUnitPriceProvided &&
      Number.isFinite(Number(entry.offerUnitPrice)) &&
      Number(entry.offerUnitPrice) >= 0;
    if (offerUnitPriceProvided && !hasOfferUnitPrice) {
      throw new AppError(
        400,
        'سعر عرض أحد أصناف الباقة غير صالح؛ يجب أن يكون رقمًا يساوي صفرًا أو أكبر',
        'INVALID_BUNDLE_ITEM_OFFER_PRICE'
      );
    }
    const offerUnitPrice = hasOfferUnitPrice ? round2(Number(entry.offerUnitPrice)) : undefined;
    // A blank unit matches every unit in the pricing engine. It therefore
    // overlaps any explicit unit for the same product and could allocate the
    // same cart quantity twice. Reject that ambiguous bundle definition.
    for (const configured of itemsByProductUnit.values()) {
      if (configured.productId !== productId) continue;
      if (configured.unit !== unit && (!configured.unit || !unit)) {
        throw new AppError(
          400,
          'لا يمكن تكرار الصنف نفسه بوحدة عامة ووحدة محددة داخل الباقة',
          'OVERLAPPING_BUNDLE_ITEM_UNITS'
        );
      }
    }
    const key = `${productId}::${unit}`;
    const existing = itemsByProductUnit.get(key);
    if (existing) {
      if (existing.offerUnitPrice !== offerUnitPrice) {
        throw new AppError(
          400,
          'لا يمكن تحديد أكثر من سعر عرض لنفس الصنف والوحدة داخل الباقة',
          'CONFLICTING_BUNDLE_ITEM_PRICES'
        );
      }
      existing.quantity = round3(existing.quantity + quantity);
      continue;
    }
    itemsByProductUnit.set(key, {
      productId,
      ...(unit ? { unit } : {}),
      quantity,
      ...(offerUnitPrice !== undefined ? { offerUnitPrice } : {}),
    });
  }
  return Array.from(itemsByProductUnit.values());
}

/**
 * Pure feasibility calculator for a bundle / multi-item offer before publishing.
 * Uses actual stock cost (purchasePrice * unit conversion factor) and regular selling price
 * from the product catalog WITHOUT mutating any product price.
 */
export function computeOfferFeasibility(offer, products = []) {
  const prodMap = new Map((Array.isArray(products) ? products : []).map((p) => [p.id, p]));
  const items = Array.isArray(offer?.bundleItems) ? offer.bundleItems : [];
  const rows = [];
  let totalCost = 0;
  let totalRegularPrice = 0;
  let totalPerItemOfferPrice = 0;
  let allHaveOfferUnitPrice = items.length > 0;

  for (const spec of items) {
    const prod = prodMap.get(spec.productId);
    const qty = Math.max(0.001, Number(spec.quantity || 1));
    const unitName = spec.unit || prod?.baseUnit || '';
    const unitObj = prod && Array.isArray(prod.units) ? prod.units.find((u) => u.name === unitName) : null;
    const factor = unitObj ? Math.max(0.001, Number(unitObj.conversionFactor || 1)) : 1;
    const unitCost = prod
      ? unitObj && Number(unitObj.purchasePrice || 0) > 0
        ? Number(unitObj.purchasePrice)
        : round2(Number(prod.purchasePrice || 0) * factor)
      : 0;
    const unitRegular = prod
      ? unitObj && Number(unitObj.sellingPrice || 0) > 0
        ? Number(unitObj.sellingPrice)
        : round2(Number(prod.sellingPrice || 0) * factor)
      : 0;
    const hasCustomPrice = spec.offerUnitPrice !== undefined && spec.offerUnitPrice !== null && Number.isFinite(Number(spec.offerUnitPrice));
    if (!hasCustomPrice) allHaveOfferUnitPrice = false;
    const unitOffer = hasCustomPrice ? round2(Number(spec.offerUnitPrice)) : unitRegular;

    const lineCost = round2(unitCost * qty);
    const lineRegular = round2(unitRegular * qty);
    const lineOffer = round2(unitOffer * qty);

    totalCost = round2(totalCost + lineCost);
    totalRegularPrice = round2(totalRegularPrice + lineRegular);
    totalPerItemOfferPrice = round2(totalPerItemOfferPrice + lineOffer);

    rows.push({
      productId: spec.productId,
      productName: prod?.name || spec.productId,
      unit: unitName,
      quantity: qty,
      unitCost,
      lineCost,
      unitRegularPrice: unitRegular,
      lineRegularPrice: lineRegular,
      offerUnitPrice: unitOffer,
      lineOfferPrice: lineOffer,
    });
  }

  let totalOfferPrice = totalPerItemOfferPrice;
  if (offer?.discountType === 'fixed_price' && Number(offer?.offerPrice || 0) > 0) {
    totalOfferPrice = round2(Number(offer.offerPrice));
  } else if (offer?.discountType === 'percent' && Number(offer?.discountValue || 0) > 0 && !allHaveOfferUnitPrice) {
    totalOfferPrice = round2(totalRegularPrice * (1 - Number(offer.discountValue) / 100));
  } else if (offer?.discountType === 'fixed_amount' && Number(offer?.discountValue || 0) > 0 && !allHaveOfferUnitPrice) {
    totalOfferPrice = round2(Math.max(0, totalRegularPrice - Number(offer.discountValue)));
  }

  const customerSavings = round2(totalRegularPrice - totalOfferPrice);
  const expectedProfit = round2(totalOfferPrice - totalCost);
  const marginPct = totalOfferPrice > 0 ? round2((expectedProfit / totalOfferPrice) * 100) : 0;

  return {
    items: rows,
    totalCost,
    totalRegularPrice,
    totalOfferPrice,
    customerSavings,
    expectedProfit,
    profitMargin: expectedProfit,
    marginPct,
    isLossMaking: expectedProfit < 0,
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
  const saleChannel = VALID_SALE_CHANNELS.has(row.sale_channel) ? row.sale_channel : 'both';
  const rawConflict = row.conflict_policy;
  const allowStacking = Boolean(row.allow_stacking) || rawConflict === 'allow_stacking';
  const conflictPolicy = VALID_CONFLICT_POLICIES.has(rawConflict)
    ? rawConflict
    : allowStacking
    ? 'allow_stacking'
    : 'highest_discount';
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
    allowStacking,
    saleChannel,
    conflictPolicy,
    minCartTotal: round2(Math.max(0, Number(row.min_cart_total || 0))),
    bundleItems: normalizeBundleItems(row.bundle_items),
    allowRepeat: Boolean(row.allow_repeat),
    maxRepeatCount: Math.max(1, Math.floor(Number(row.max_repeat_count || 1))),
    showBundleItemPrices: Boolean(row.show_bundle_item_prices),
    maxTotalUses:
      row.max_total_uses !== null && row.max_total_uses !== undefined
        ? Math.max(1, Math.floor(Number(row.max_total_uses)))
        : null,
    maxUsesPerCustomer:
      row.max_uses_per_customer !== null && row.max_uses_per_customer !== undefined
        ? Math.max(1, Math.floor(Number(row.max_uses_per_customer)))
        : null,
    usageCount: Math.max(0, Math.floor(Number(row.usage_count || 0))),
    priority: Number.isFinite(Number(row.priority)) ? Math.floor(Number(row.priority)) : 0,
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
    placement: VALID_BANNER_PLACEMENTS.has(row.placement) ? row.placement : 'hero',
    badgeText: row.badge_text || '',
    ctaText: row.cta_text || '',
    accentTheme: row.accent_theme || '',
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
      .map((off) => {
        const allowStacking = Boolean(off.allowStacking) || off.conflictPolicy === 'allow_stacking';
        const conflictPolicy = VALID_CONFLICT_POLICIES.has(off.conflictPolicy)
          ? off.conflictPolicy
          : allowStacking
          ? 'allow_stacking'
          : 'highest_discount';
        return {
          ...off,
          internalName: off.internalName || '',
          minQuantity: Math.max(1, Number(off.minQuantity || 1)),
          buyQty: Math.max(0, Number(off.buyQty || 0)),
          getQty: Math.max(0, Number(off.getQty || 0)),
          terms: off.terms || '',
          allowStacking,
          saleChannel: VALID_SALE_CHANNELS.has(off.saleChannel) ? off.saleChannel : 'both',
          conflictPolicy,
          minCartTotal: round2(Math.max(0, Number(off.minCartTotal || 0))),
          bundleItems: normalizeBundleItems(off.bundleItems),
          maxTotalUses:
            off.maxTotalUses !== null && off.maxTotalUses !== undefined
              ? Math.max(1, Math.floor(Number(off.maxTotalUses)))
              : null,
          maxUsesPerCustomer:
            off.maxUsesPerCustomer !== null && off.maxUsesPerCustomer !== undefined
              ? Math.max(1, Math.floor(Number(off.maxUsesPerCustomer)))
              : null,
          usageCount: Math.max(0, Math.floor(Number(off.usageCount || 0))),
          priority: Number.isFinite(Number(off.priority)) ? Math.floor(Number(off.priority)) : 0,
          targetBrandIds: normalizeIdArray(off.targetBrandIds),
          targetCustomerGroups: normalizeIdArray(off.targetCustomerGroups),
          status: deriveOfferStatusFromFlags(off),
          images: [...(imgsByOffer.get(off.id) || off.images || [])].sort(
            (a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)
          ),
        };
      }),
    banners: [...(db.marketingBanners || [])]
      .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0))
      .map((b) => ({
        ...b,
        placement: VALID_BANNER_PLACEMENTS.has(b.placement) ? b.placement : 'hero',
        badgeText: b.badgeText || '',
        ctaText: b.ctaText || '',
        accentTheme: b.accentTheme || '',
      })),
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
      if (idsToDelete.length > 0) {
        const delParams = [];
        const targetIdPred = buildPgInPredicate('target_id', idsToDelete, delParams);
        await client.query(
          `DELETE FROM marketing_banners WHERE target_type IN ('collection', 'section') AND ${targetIdPred}`,
          delParams
        );
      }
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

  const saleChannelRaw =
    payload.saleChannel !== undefined ? String(payload.saleChannel || 'both').trim() : existing?.saleChannel || 'both';
  if (!VALID_SALE_CHANNELS.has(saleChannelRaw)) {
    throw new AppError(400, `قناة البيع غير صالحة للعرض: ${saleChannelRaw}`, 'INVALID_SALE_CHANNEL');
  }

  const rawAllowStacking =
    payload.allowStacking !== undefined ? Boolean(payload.allowStacking) : undefined;
  let conflictPolicy =
    payload.conflictPolicy !== undefined
      ? String(payload.conflictPolicy || 'highest_discount').trim()
      : existing?.conflictPolicy || 'highest_discount';
  if (!VALID_CONFLICT_POLICIES.has(conflictPolicy)) {
    throw new AppError(400, `سياسة تعارض العروض غير صالحة: ${conflictPolicy}`, 'INVALID_CONFLICT_POLICY');
  }
  if (payload.conflictPolicy === undefined && rawAllowStacking !== undefined) {
    conflictPolicy = rawAllowStacking ? 'allow_stacking' : (existing?.conflictPolicy === 'highest_priority' ? 'highest_priority' : 'highest_discount');
  }
  const allowStacking = conflictPolicy === 'allow_stacking' || Boolean(rawAllowStacking ?? (payload.conflictPolicy ? false : existing?.allowStacking));

  const minCartTotal =
    payload.minCartTotal !== undefined
      ? round2(Math.max(0, Number(payload.minCartTotal || 0)))
      : round2(Math.max(0, Number(existing?.minCartTotal || 0)));

  const bundleItems =
    payload.bundleItems !== undefined
      ? normalizeBundleItems(payload.bundleItems)
      : normalizeBundleItems(existing?.bundleItems);
  if (offerType === 'bundle' && bundleItems.length === 0) {
    throw new AppError(400, 'يجب تحديد أصناف الباقة وكمياتها لعرض الباقة', 'INVALID_BUNDLE_ITEMS');
  }
  if (offerType === 'cart_total') {
    if (!['percent', 'fixed_amount'].includes(discountType)) {
      throw new AppError(400, 'عرض إجمالي السلة يتطلب تحديد خصم بنسبة مئوية أو مبلغ ثابت', 'INVALID_CART_OFFER_DISCOUNT');
    }
  }

  const allowRepeat = payload.allowRepeat !== undefined ? Boolean(payload.allowRepeat) : Boolean(existing?.allowRepeat);
  const maxRepeatCount = allowRepeat
    ? Math.floor(Number(payload.maxRepeatCount !== undefined ? payload.maxRepeatCount : existing?.maxRepeatCount || 1))
    : 1;
  if (allowRepeat && (!Number.isFinite(maxRepeatCount) || maxRepeatCount < 1 || maxRepeatCount > 100)) {
    throw new AppError(400, 'الحد الأقصى لتكرار الباقة يجب أن يكون بين 1 و100', 'INVALID_BUNDLE_REPEAT_LIMIT');
  }
  const showBundleItemPrices = payload.showBundleItemPrices !== undefined
    ? Boolean(payload.showBundleItemPrices)
    : Boolean(existing?.showBundleItemPrices);

  const maxTotalUses =
    payload.maxTotalUses !== undefined
      ? payload.maxTotalUses === null || payload.maxTotalUses === ''
        ? null
        : Math.floor(Number(payload.maxTotalUses))
      : existing?.maxTotalUses ?? null;
  if (maxTotalUses !== null && (!Number.isFinite(maxTotalUses) || maxTotalUses < 1)) {
    throw new AppError(400, 'الحد الأقصى لاستخدام العرض يجب أن يكون رقمًا صحيحًا أكبر من صفر', 'INVALID_MAX_TOTAL_USES');
  }

  const maxUsesPerCustomer =
    payload.maxUsesPerCustomer !== undefined
      ? payload.maxUsesPerCustomer === null || payload.maxUsesPerCustomer === ''
        ? null
        : Math.floor(Number(payload.maxUsesPerCustomer))
      : existing?.maxUsesPerCustomer ?? null;
  if (maxUsesPerCustomer !== null && (!Number.isFinite(maxUsesPerCustomer) || maxUsesPerCustomer < 1)) {
    throw new AppError(400, 'الحد الأقصى لاستخدام العرض لكل عميل يجب أن يكون رقمًا صحيحًا أكبر من صفر', 'INVALID_MAX_USES_PER_CUSTOMER');
  }

  const priority =
    payload.priority !== undefined && Number.isFinite(Number(payload.priority))
      ? Math.floor(Number(payload.priority))
      : Number.isFinite(Number(existing?.priority))
      ? Math.floor(Number(existing.priority))
      : 0;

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
      : discountType !== 'none' || offerType === 'bundle' || offerType === 'cart_total';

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
    allowStacking,
    saleChannel: saleChannelRaw,
    conflictPolicy,
    minCartTotal,
    bundleItems,
    allowRepeat,
    maxRepeatCount,
    showBundleItemPrices,
    maxTotalUses,
    maxUsesPerCustomer,
    usageCount: Math.max(0, Math.floor(Number(existing?.usageCount || 0))),
    priority,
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
          min_quantity, buy_qty, get_qty, terms, allow_stacking,
          sale_channel, conflict_policy, min_cart_total, bundle_items,
          max_total_uses, max_uses_per_customer, usage_count, priority,
          status, target_product_ids, target_collection_ids, target_brand_ids, target_customer_ids, target_customer_groups,
          starts_at, ends_at, is_active, is_published, sort_order,
          created_by, updated_by, created_at, updated_at,
          allow_repeat, max_repeat_count, show_bundle_item_prices
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$37,$38,$38,$39,$40,$41)`,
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
          normalized.saleChannel,
          normalized.conflictPolicy,
          normalized.minCartTotal,
          JSON.stringify(normalized.bundleItems || []),
          normalized.maxTotalUses,
          normalized.maxUsesPerCustomer,
          0,
          normalized.priority,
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
          normalized.allowRepeat,
          normalized.maxRepeatCount,
          normalized.showBundleItemPrices,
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
          min_quantity = $12, buy_qty = $13, get_qty = $14, terms = $15, allow_stacking = $16,
          sale_channel = $17, conflict_policy = $18, min_cart_total = $19, bundle_items = $20,
          max_total_uses = $21, max_uses_per_customer = $22, priority = $23, status = $24,
          target_product_ids = $25, target_collection_ids = $26, target_brand_ids = $27, target_customer_ids = $28, target_customer_groups = $29,
          starts_at = $30, ends_at = $31, is_active = $32, is_published = $33, sort_order = $34,
          updated_by = $35, updated_at = $36,
          allow_repeat = $37, max_repeat_count = $38, show_bundle_item_prices = $39
         WHERE id = $40`,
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
          normalized.saleChannel,
          normalized.conflictPolicy,
          normalized.minCartTotal,
          JSON.stringify(normalized.bundleItems || []),
          normalized.maxTotalUses,
          normalized.maxUsesPerCustomer,
          normalized.priority,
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
          normalized.allowRepeat,
          normalized.maxRepeatCount,
          normalized.showBundleItemPrices,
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

  const placement =
    payload.placement !== undefined
      ? String(payload.placement || 'hero').trim()
      : existing?.placement || 'hero';
  if (!VALID_BANNER_PLACEMENTS.has(placement)) {
    throw new AppError(400, `موضع البانر غير مدعوم: ${placement}`, 'INVALID_BANNER_PLACEMENT');
  }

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
    placement,
    badgeText:
      payload.badgeText !== undefined ? String(payload.badgeText || '').trim() : existing?.badgeText || '',
    ctaText:
      payload.ctaText !== undefined ? String(payload.ctaText || '').trim() : existing?.ctaText || '',
    accentTheme:
      payload.accentTheme !== undefined ? String(payload.accentTheme || '').trim() : existing?.accentTheme || '',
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
          placement, badge_text, cta_text, accent_theme,
          is_active, is_static, duration_ms, sort_order, starts_at, ends_at,
          created_by, updated_by, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$19,$20,$20)`,
        [
          id,
          normalized.offerId,
          normalized.title,
          normalized.subtitle,
          normalized.imageUrl,
          normalized.targetType,
          normalized.targetId,
          normalized.targetLabel,
          normalized.placement,
          normalized.badgeText,
          normalized.ctaText,
          normalized.accentTheme,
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
          placement = $8, badge_text = $9, cta_text = $10, accent_theme = $11,
          is_active = $12, is_static = $13, duration_ms = $14, sort_order = $15,
          starts_at = $16, ends_at = $17, updated_by = $18, updated_at = $19
         WHERE id = $20`,
        [
          normalized.offerId,
          normalized.title,
          normalized.subtitle,
          normalized.imageUrl,
          normalized.targetType,
          normalized.targetId,
          normalized.targetLabel,
          normalized.placement,
          normalized.badgeText,
          normalized.ctaText,
          normalized.accentTheme,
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
// PROMO PRICING, BUNDLES, FREE GIFTS, USAGE CAPS & CUSTOMER-SCOPED CATALOG
// ============================================================================

export function isOfferChannelMatch(offer, saleChannel = 'wholesale') {
  const offerChannel = VALID_SALE_CHANNELS.has(offer?.saleChannel) ? offer.saleChannel : 'both';
  if (offerChannel === 'both') return true;
  const targetChannel = saleChannel === 'retail' ? 'retail' : 'wholesale';
  return offerChannel === targetChannel;
}

export function isOfferUsageLimitReached(offer, usageStats = null, customerId = null) {
  if (!offer || !usageStats) return false;
  const totalUses = Number(usageStats.totalByOfferId?.get(offer.id) || 0);
  if (offer.maxTotalUses !== null && offer.maxTotalUses !== undefined && totalUses >= Number(offer.maxTotalUses)) {
    return { reason: 'MAX_TOTAL_USES_REACHED', totalUses, maxTotalUses: Number(offer.maxTotalUses) };
  }
  if (customerId && offer.maxUsesPerCustomer !== null && offer.maxUsesPerCustomer !== undefined) {
    const custUses = Number(usageStats.customerByOfferId?.get(`${offer.id}::${customerId}`) || 0);
    if (custUses >= Number(offer.maxUsesPerCustomer)) {
      return { reason: 'MAX_CUSTOMER_USES_REACHED', customerUses: custUses, maxUsesPerCustomer: Number(offer.maxUsesPerCustomer) };
    }
  }
  return false;
}

export async function loadOfferUsageStatsPgTx(
  clientOrPool,
  offerIds = [],
  customerId = null,
  { excludeOrderId = null, excludeInvoiceId = null } = {}
) {
  const totalByOfferId = new Map();
  const customerByOfferId = new Map();
  const cleanOfferIds = normalizeIdArray(offerIds);
  if (cleanOfferIds.length === 0) return { totalByOfferId, customerByOfferId };

  const params = [];
  const offPred = buildPgInPredicate('offer_id', cleanOfferIds, params);
  let sql = `SELECT offer_id, customer_id, order_id, invoice_id, status FROM offer_redemptions WHERE ${offPred} AND status IN ('reserved', 'applied')`;
  if (excludeOrderId) {
    params.push(String(excludeOrderId));
    sql += ` AND (order_id IS NULL OR order_id <> $${params.length})`;
  }
  if (excludeInvoiceId) {
    params.push(String(excludeInvoiceId));
    sql += ` AND (invoice_id IS NULL OR invoice_id <> $${params.length})`;
  }

  let rows = [];
  try {
    rows = (await clientOrPool.query(sql, params)).rows || [];
  } catch {
    rows = [];
  }

  for (const r of rows) {
    const oid = r.offer_id;
    if (!oid) continue;
    totalByOfferId.set(oid, (totalByOfferId.get(oid) || 0) + 1);
    if (r.customer_id && (!customerId || r.customer_id === customerId)) {
      const k = `${oid}::${r.customer_id}`;
      customerByOfferId.set(k, (customerByOfferId.get(k) || 0) + 1);
    }
  }
  return { totalByOfferId, customerByOfferId };
}

export function loadOfferUsageStatsJson(
  db,
  offerIds = [],
  customerId = null,
  { excludeOrderId = null, excludeInvoiceId = null } = {}
) {
  const totalByOfferId = new Map();
  const customerByOfferId = new Map();
  const idSet = new Set(normalizeIdArray(offerIds));
  if (idSet.size === 0) return { totalByOfferId, customerByOfferId };

  for (const r of db.offerRedemptions || []) {
    if (!r || !idSet.has(r.offerId)) continue;
    if (r.status !== 'reserved' && r.status !== 'applied') continue;
    if (excludeOrderId && r.orderId === excludeOrderId) continue;
    if (excludeInvoiceId && r.invoiceId === excludeInvoiceId) continue;
    totalByOfferId.set(r.offerId, (totalByOfferId.get(r.offerId) || 0) + 1);
    if (r.customerId && (!customerId || r.customerId === customerId)) {
      const k = `${r.offerId}::${r.customerId}`;
      customerByOfferId.set(k, (customerByOfferId.get(k) || 0) + 1);
    }
  }
  return { totalByOfferId, customerByOfferId };
}

async function refreshOfferUsageCountsPgTx(client, offerIds = []) {
  const cleanIds = normalizeIdArray(offerIds);
  if (cleanIds.length === 0) return;
  for (const oid of cleanIds) {
    const cRes = await client.query(
      `SELECT COUNT(*) AS cnt FROM offer_redemptions WHERE offer_id = $1 AND status IN ('reserved', 'applied')`,
      [oid]
    );
    const cnt = Math.max(0, Math.floor(Number(cRes.rows[0]?.cnt || 0)));
    await client.query(`UPDATE marketing_offers SET usage_count = $1 WHERE id = $2`, [cnt, oid]);
  }
}

function refreshOfferUsageCountsJsonTx(db, offerIds = []) {
  const cleanSet = new Set(normalizeIdArray(offerIds));
  if (cleanSet.size === 0) return;
  const counts = new Map();
  for (const r of db.offerRedemptions || []) {
    if (!r || !cleanSet.has(r.offerId)) continue;
    if (r.status !== 'reserved' && r.status !== 'applied') continue;
    counts.set(r.offerId, (counts.get(r.offerId) || 0) + 1);
  }
  for (const o of db.marketingOffers || []) {
    if (cleanSet.has(o.id)) {
      o.usageCount = counts.get(o.id) || 0;
    }
  }
}

export async function syncOrderOfferRedemptionsPgTx(
  client,
  { orderId, customerId, appliedOffersSnapshot = [], invoiceId = null, status = 'reserved', now = nowIso() }
) {
  const prevRes = await client.query(`SELECT offer_id FROM offer_redemptions WHERE order_id = $1`, [orderId]);
  const touchedOfferIds = new Set(prevRes.rows.map((r) => r.offer_id).filter(Boolean));
  await client.query(`DELETE FROM offer_redemptions WHERE order_id = $1 AND status = 'reserved'`, [orderId]);

  const uniqueOffers = new Map();
  for (const entry of Array.isArray(appliedOffersSnapshot) ? appliedOffersSnapshot : []) {
    const oid = String(entry?.offerId || '').trim();
    if (!oid) continue;
    const prev = uniqueOffers.get(oid);
    const discountAmt = round2((prev?.discountAmount || 0) + Number(entry.discountAmount || 0));
    uniqueOffers.set(oid, { offerId: oid, discountAmount: discountAmt });
  }

  for (const { offerId, discountAmount } of uniqueOffers.values()) {
    const existsOffer = (await client.query(`SELECT id FROM marketing_offers WHERE id = $1 LIMIT 1`, [offerId])).rows[0];
    if (!existsOffer) continue;
    touchedOfferIds.add(offerId);
    await client.query(
      `INSERT INTO offer_redemptions (id, offer_id, customer_id, order_id, invoice_id, status, discount_amount, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)`,
      [generateServerId('OFR'), offerId, customerId || null, orderId, invoiceId || null, status, discountAmount, now]
    );
  }

  await refreshOfferUsageCountsPgTx(client, Array.from(touchedOfferIds));
}

export function syncOrderOfferRedemptionsJsonTx(
  db,
  { orderId, customerId, appliedOffersSnapshot = [], invoiceId = null, status = 'reserved', now = nowIso() }
) {
  if (!Array.isArray(db.offerRedemptions)) db.offerRedemptions = [];
  const touchedOfferIds = new Set();
  db.offerRedemptions = db.offerRedemptions.filter((r) => {
    if (r.orderId === orderId && r.status === 'reserved') {
      touchedOfferIds.add(r.offerId);
      return false;
    }
    return true;
  });

  const uniqueOffers = new Map();
  for (const entry of Array.isArray(appliedOffersSnapshot) ? appliedOffersSnapshot : []) {
    const oid = String(entry?.offerId || '').trim();
    if (!oid) continue;
    const prev = uniqueOffers.get(oid);
    uniqueOffers.set(oid, {
      offerId: oid,
      discountAmount: round2((prev?.discountAmount || 0) + Number(entry.discountAmount || 0)),
    });
  }

  const validOfferIds = new Set((db.marketingOffers || []).map((o) => o.id));
  for (const { offerId, discountAmount } of uniqueOffers.values()) {
    if (!validOfferIds.has(offerId)) continue;
    touchedOfferIds.add(offerId);
    db.offerRedemptions.push({
      id: generateServerId('OFR'),
      offerId,
      customerId: customerId || undefined,
      orderId,
      invoiceId: invoiceId || undefined,
      status,
      discountAmount,
      createdAt: now,
      updatedAt: now,
    });
  }

  refreshOfferUsageCountsJsonTx(db, Array.from(touchedOfferIds));
}

export async function updateOfferRedemptionsForOrderStatusPgTx(
  client,
  orderId,
  nextStatus,
  { invoiceId = undefined, now = nowIso() } = {}
) {
  if (!orderId) return;
  const rows = (await client.query(`SELECT id, offer_id, status FROM offer_redemptions WHERE order_id = $1`, [orderId])).rows;
  if (rows.length === 0) return;
  const offerIds = rows.map((r) => r.offer_id).filter(Boolean);
  if (nextStatus === 'cancelled') {
    await client.query(
      `UPDATE offer_redemptions SET status = 'cancelled', updated_at = $1 WHERE order_id = $2 AND status IN ('reserved', 'applied')`,
      [now, orderId]
    );
  } else if (nextStatus === 'applied') {
    await client.query(
      `UPDATE offer_redemptions SET status = 'applied', invoice_id = COALESCE($1, invoice_id), updated_at = $2 WHERE order_id = $3 AND status = 'reserved'`,
      [invoiceId || null, now, orderId]
    );
  } else if (invoiceId !== undefined) {
    await client.query(
      `UPDATE offer_redemptions SET invoice_id = $1, updated_at = $2 WHERE order_id = $3 AND status IN ('reserved', 'applied')`,
      [invoiceId || null, now, orderId]
    );
  }
  await refreshOfferUsageCountsPgTx(client, offerIds);
}

export function updateOfferRedemptionsForOrderStatusJsonTx(
  db,
  orderId,
  nextStatus,
  { invoiceId = undefined, now = nowIso() } = {}
) {
  if (!orderId || !Array.isArray(db.offerRedemptions)) return;
  const touched = [];
  for (const r of db.offerRedemptions) {
    if (r.orderId !== orderId) continue;
    if (nextStatus === 'cancelled' && (r.status === 'reserved' || r.status === 'applied')) {
      r.status = 'cancelled';
      r.updatedAt = now;
      touched.push(r.offerId);
    } else if (nextStatus === 'applied' && r.status === 'reserved') {
      r.status = 'applied';
      if (invoiceId) r.invoiceId = invoiceId;
      r.updatedAt = now;
      touched.push(r.offerId);
    } else if (invoiceId !== undefined && (r.status === 'reserved' || r.status === 'applied')) {
      r.invoiceId = invoiceId || undefined;
      r.updatedAt = now;
      touched.push(r.offerId);
    }
  }
  refreshOfferUsageCountsJsonTx(db, touched);
}

export async function updateOfferRedemptionsForInvoiceStatusPgTx(
  client,
  invoiceId,
  nextStatus,
  { linkedOrderId = null, now = nowIso() } = {}
) {
  if (!invoiceId && !linkedOrderId) return;
  const clauses = [];
  const params = [];
  if (invoiceId) {
    params.push(String(invoiceId));
    clauses.push(`invoice_id = $${params.length}`);
  }
  if (linkedOrderId) {
    params.push(String(linkedOrderId));
    clauses.push(`order_id = $${params.length}`);
  }
  const rows = (
    await client.query(`SELECT id, offer_id FROM offer_redemptions WHERE ${clauses.join(' OR ')}`, params)
  ).rows;
  if (rows.length === 0) return;
  const offerIds = rows.map((r) => r.offer_id).filter(Boolean);

  if (nextStatus === 'cancelled') {
    await client.query(
      `UPDATE offer_redemptions SET status = 'cancelled', updated_at = $${params.length + 1}
       WHERE (${clauses.join(' OR ')}) AND status IN ('reserved', 'applied')`,
      [...params, now]
    );
  } else if (nextStatus === 'applied') {
    await client.query(
      `UPDATE offer_redemptions SET status = 'applied', updated_at = $${params.length + 1}
       WHERE (${clauses.join(' OR ')}) AND status = 'reserved'`,
      [...params, now]
    );
  }
  await refreshOfferUsageCountsPgTx(client, offerIds);
}

export function updateOfferRedemptionsForInvoiceStatusJsonTx(
  db,
  invoiceId,
  nextStatus,
  { linkedOrderId = null, now = nowIso() } = {}
) {
  if ((!invoiceId && !linkedOrderId) || !Array.isArray(db.offerRedemptions)) return;
  const touched = [];
  for (const r of db.offerRedemptions) {
    const match = (invoiceId && r.invoiceId === invoiceId) || (linkedOrderId && r.orderId === linkedOrderId);
    if (!match) continue;
    if (nextStatus === 'cancelled' && (r.status === 'reserved' || r.status === 'applied')) {
      r.status = 'cancelled';
      r.updatedAt = now;
      touched.push(r.offerId);
    } else if (nextStatus === 'applied' && r.status === 'reserved') {
      r.status = 'applied';
      r.updatedAt = now;
      touched.push(r.offerId);
    }
  }
  refreshOfferUsageCountsJsonTx(db, touched);
}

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

function selectWinningItemOffers(regularPrice, candidates = []) {
  const base = round2(Number(regularPrice || 0));
  if (candidates.length === 0 || base <= 0) {
    return { effectivePrice: base, winners: [], discountAmount: 0 };
  }

  const hasPriorityPolicy = candidates.some((c) => c.conflictPolicy === 'highest_priority');
  if (hasPriorityPolicy) {
    const sorted = [...candidates].sort((a, b) => {
      if ((b.priority || 0) !== (a.priority || 0)) return (b.priority || 0) - (a.priority || 0);
      if (a.effectivePrice !== b.effectivePrice) return a.effectivePrice - b.effectivePrice;
      return (a.sortOrder || 0) - (b.sortOrder || 0);
    });
    const best = sorted[0];
    return {
      effectivePrice: best.effectivePrice,
      winners: [best],
      discountAmount: round2(base - best.effectivePrice),
    };
  }

  const stackable = candidates
    .filter((c) => c.conflictPolicy === 'allow_stacking' || c.allowStacking === true)
    .sort((a, b) => {
      if ((b.priority || 0) !== (a.priority || 0)) return (b.priority || 0) - (a.priority || 0);
      return (a.sortOrder || 0) - (b.sortOrder || 0);
    });

  let stackedPrice = base;
  const stackedWinners = [];
  if (stackable.length >= 2) {
    for (const c of stackable) {
      if (c.offer) {
        const res = computeDiscountedPrice(stackedPrice, c.offer, c.quantity || 1);
        if (res.hasDiscount && res.effectivePrice < stackedPrice) {
          stackedPrice = res.effectivePrice;
          stackedWinners.push(c);
        }
      }
    }
  }

  const sortedByDiscount = [...candidates].sort((a, b) => {
    if (a.effectivePrice !== b.effectivePrice) return a.effectivePrice - b.effectivePrice;
    if ((b.priority || 0) !== (a.priority || 0)) return (b.priority || 0) - (a.priority || 0);
    return (a.sortOrder || 0) - (b.sortOrder || 0);
  });
  const bestSingle = sortedByDiscount[0];

  if (stackedWinners.length >= 2 && stackedPrice <= bestSingle.effectivePrice) {
    return {
      effectivePrice: round2(Math.max(0, stackedPrice)),
      winners: stackedWinners,
      discountAmount: round2(base - stackedPrice),
    };
  }

  return {
    effectivePrice: bestSingle.effectivePrice,
    winners: [bestSingle],
    discountAmount: round2(base - bestSingle.effectivePrice),
  };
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

export function resolveCustomerAllowedBasePrice(product, unitName, customer = null, options = {}) {
  const saleChannel = options?.saleChannel === 'retail' ? 'retail' : 'wholesale';
  const quantity = Math.max(1, Number(options?.quantity || 1));
  const cleanUnit = String(unitName || product?.baseUnit || '').trim();
  const catalogPrice = round2(getUnitSellingPrice(product, cleanUnit, saleChannel));

  if (saleChannel === 'retail') {
    return catalogPrice;
  }

  let effectiveBase = catalogPrice;
  if (Array.isArray(product?.wholesaleTiers) && product.wholesaleTiers.length > 0) {
    for (const tier of product.wholesaleTiers) {
      if (!tier) continue;
      if (tier.unitName && String(tier.unitName).trim() !== cleanUnit) continue;
      const minQty = Math.max(1, Number(tier.minQty || 1));
      const tierPrice = round2(Number(tier.price || 0));
      if (quantity >= minQty && tierPrice > 0 && (effectiveBase <= 0 || tierPrice < effectiveBase)) {
        effectiveBase = tierPrice;
      }
    }
  }

  const hist = customer?.priceHistory?.[product?.id];
  if (Array.isArray(hist) && hist.length > 0) {
    const latest = hist[hist.length - 1];
    const val = typeof latest === 'number' ? latest : latest?.price;
    const entryUnit = typeof latest === 'number' ? undefined : latest?.unit;
    if (typeof val === 'number' && val > 0 && val < effectiveBase && (!entryUnit || entryUnit === cleanUnit)) {
      return round2(val);
    }
  }
  return effectiveBase;
}

function doesOfferTargetProduct(offer, product, lookup) {
  if (!offer || !product) return false;
  const directlyTargeted = normalizeIdArray(offer.targetProductIds).includes(product.id);
  const colIds = normalizeIdArray([offer.collectionId, ...(offer.targetCollectionIds || [])]);
  const targetedViaCollection = colIds.some((cid) => lookup.recursiveProductsByColId.get(cid)?.has(product.id));
  const targetedViaBrand =
    product.brandId && normalizeIdArray(offer.targetBrandIds).includes(product.brandId);
  return Boolean(directlyTargeted || targetedViaCollection || targetedViaBrand);
}

export function resolveActiveMarketingPromoForProduct(
  product,
  unitName,
  marketingLookupOrRaw,
  {
    customerId = null,
    customer = null,
    saleChannel = 'wholesale',
    nowMs = Date.now(),
    publishedStorefront = null,
    quantity = 1,
    usageStats = null,
  } = {}
) {
  const channel = saleChannel === 'retail' ? 'retail' : 'wholesale';
  const regularPrice = resolveCustomerAllowedBasePrice(product, unitName, customer, {
    saleChannel: channel,
    quantity,
  });
  const legacyPromo =
    publishedStorefront && channel === 'wholesale'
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
      conflictPolicy: 'highest_discount',
      priority: 0,
      sortOrder: 9999,
      offer: null,
      quantity,
    });
  }

  for (const offer of lookup.offers || []) {
    if (!offer || offer.isActive === false || offer.isPublished === false) continue;
    if (offer.offerType === 'bundle' || offer.offerType === 'cart_total') continue;
    if (!isWindowActive(offer, nowMs)) continue;
    if (!isOfferChannelMatch(offer, channel)) continue;
    if (offer.unit && offer.unit !== cleanUnit) continue;
    if (!doesOfferMatchCustomer(offer, customerId, customer)) continue;
    if (usageStats && isOfferUsageLimitReached(offer, usageStats, customerId)) continue;
    if (!doesOfferTargetProduct(offer, product, lookup)) continue;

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
      conflictPolicy: offer.conflictPolicy || (offer.allowStacking ? 'allow_stacking' : 'highest_discount'),
      priority: Number(offer.priority || 0),
      sortOrder: Number(offer.sortOrder || 0),
      offer,
      quantity,
    });
  }

  if (candidates.length === 0) {
    return { hasPromo: false, regularPrice, effectivePrice: regularPrice, saleChannel: channel };
  }

  const selection = selectWinningItemOffers(regularPrice, candidates);
  const best = selection.winners[0];
  return {
    hasPromo: true,
    source: best.source,
    offerId: best.offerId,
    badgeText: best.badgeText,
    regularPrice,
    effectivePrice: selection.effectivePrice,
    discountAmount: selection.discountAmount,
    appliedOfferIds: selection.winners.map((w) => w.offerId),
    competingOffersCount: candidates.length,
    saleChannel: channel,
  };
}

export function evaluateCartPricingAndOffers({
  items = [],
  customerId = null,
  customer = null,
  saleChannel = null,
  productsById = new Map(),
  marketingLookup = null,
  publishedStorefront = null,
  usageStats = null,
  nowMs = Date.now(),
} = {}) {
  const effectiveChannel =
    saleChannel === 'retail' || saleChannel === 'wholesale'
      ? saleChannel
      : customer?.defaultSaleChannel === 'retail'
      ? 'retail'
      : 'wholesale';

  const lookup =
    marketingLookup && marketingLookup.recursiveProductsByColId instanceof Map
      ? marketingLookup
      : buildMarketingLookup(marketingLookup || {});

  const lines = [];
  for (let idx = 0; idx < (Array.isArray(items) ? items : []).length; idx++) {
    const raw = items[idx];
    const prod = productsById.get(raw?.productId);
    if (!prod || prod.status !== 'active') {
      throw new AppError(
        404,
        `الصنف غير متاح أو غير نشط (${raw?.productName || raw?.productId || ''})`,
        'PRODUCT_UNAVAILABLE'
      );
    }
    const qty = round3(raw?.quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new AppError(
        400,
        'بيانات الأصناف أو الكميات غير صالحة (الكمية يجب أن تكون أكبر من صفر)',
        'INVALID_ORDER_ITEM'
      );
    }
    const unitName = String(raw.unit || prod.baseUnit);
    const unitFactor = getUnitFactor(prod, unitName);
    const unitObj = Array.isArray(prod.units) ? prod.units.find((u) => u.name === unitName) : null;
    const baseRegular = resolveCustomerAllowedBasePrice(prod, unitName, customer, {
      saleChannel: effectiveChannel,
      quantity: qty,
    });
    const unitCost =
      unitObj && Number(unitObj.purchasePrice || 0) > 0
        ? round2(Number(unitObj.purchasePrice))
        : round2(Number(prod.purchasePrice || 0) * unitFactor);

    lines.push({
      lineIndex: idx,
      product: prod,
      productId: prod.id,
      productCode: prod.code || '',
      productName: prod.name || '',
      unit: unitName,
      unitFactor,
      quantity: qty,
      regularUnitPrice: round2(baseRegular),
      unitPrice: round2(baseRegular),
      purchasePriceAtTime: unitCost,
      remainingUnbundledQty: qty,
      bundledDiscountTotal: 0,
      bundledOfferIds: [],
      itemDiscountTotal: 0,
      appliedOfferId: undefined,
      appliedOfferIds: [],
      offerDiscount: 0,
      hasFreeGiftApplied: false,
      allowStackingGiftAndDiscount: false,
    });
  }

  const skippedOffersDueToLimit = [];
  const eligibleOffers = [];
  for (const offer of lookup.offers || []) {
    if (!offer || offer.isActive === false || offer.isPublished === false) continue;
    if (!isWindowActive(offer, nowMs)) continue;
    if (!isOfferChannelMatch(offer, effectiveChannel)) continue;
    if (!doesOfferMatchCustomer(offer, customerId, customer)) continue;
    const limitHit = isOfferUsageLimitReached(offer, usageStats, customerId);
    if (limitHit) {
      skippedOffersDueToLimit.push({
        offerId: offer.id,
        title: offer.title,
        reason: limitHit.reason,
      });
      continue;
    }
    eligibleOffers.push(offer);
  }

  const appliedOfferDetails = new Map();
  const recordAppliedOffer = (offer, { discountDelta = 0, giftValueDelta = 0, freeGiftQtyDelta = 0 } = {}) => {
    const prev = appliedOfferDetails.get(offer.id) || {
      offerId: offer.id,
      title: offer.title || '',
      offerType: offer.offerType || '',
      badgeText: offer.badgeText || '',
      discountType: offer.discountType || 'none',
      saleChannel: offer.saleChannel || 'both',
      conflictPolicy: offer.conflictPolicy || 'highest_discount',
      discountAmount: 0,
      giftValue: 0,
      freeGiftQty: 0,
    };
    prev.discountAmount = round2(prev.discountAmount + discountDelta);
    prev.giftValue = round2(prev.giftValue + giftValueDelta);
    prev.freeGiftQty = round3(prev.freeGiftQty + freeGiftQtyDelta);
    appliedOfferDetails.set(offer.id, prev);
  };

  // --- Phase 1: Bundle offers (sorted by priority desc, sortOrder asc) ---
  const bundleOffers = eligibleOffers
    .filter((o) => o.offerType === 'bundle' && Array.isArray(o.bundleItems) && o.bundleItems.length > 0)
    .sort((a, b) => {
      if ((b.priority || 0) !== (a.priority || 0)) return (b.priority || 0) - (a.priority || 0);
      return (a.sortOrder || 0) - (b.sortOrder || 0);
    });

  for (const bundle of bundleOffers) {
    // Check maximum complete sets available across unbundled line quantities
    let maxSets = Infinity;
    for (const spec of bundle.bundleItems) {
      const matchingLines = lines.filter(
        (l) => l.productId === spec.productId && (!spec.unit || l.unit === spec.unit) && l.remainingUnbundledQty > 0
      );
      const totalAvail = matchingLines.reduce((s, l) => s + l.remainingUnbundledQty, 0);
      const setsForSpec = Math.floor((totalAvail + 1e-9) / Number(spec.quantity || 1));
      if (setsForSpec < maxSets) maxSets = setsForSpec;
    }
    if (!Number.isFinite(maxSets) || maxSets <= 0) continue;
    // Bundle repetition is an explicit campaign policy, not maxUsesPerCustomer.
    // Default to one complete set; only allow more when the offer opts in.
    const repeatLimit = bundle.allowRepeat === true
      ? Math.max(1, Math.min(100, Math.floor(Number(bundle.maxRepeatCount || 1))))
      : 1;
    maxSets = Math.min(maxSets, repeatLimit);

    // Collect slices for maxSets
    const allocations = [];
    for (const spec of bundle.bundleItems) {
      let need = round3(maxSets * Number(spec.quantity || 1));
      const matchingLines = lines.filter(
        (l) => l.productId === spec.productId && (!spec.unit || l.unit === spec.unit) && l.remainingUnbundledQty > 0
      );
      for (const line of matchingLines) {
        if (need <= 0) break;
        const take = round3(Math.min(need, line.remainingUnbundledQty));
        if (take > 0) {
          allocations.push({ line, take, regularValue: round2(take * line.regularUnitPrice) });
          need = round3(need - take);
        }
      }
    }

    const bundleRegularTotal = round2(allocations.reduce((s, a) => s + a.regularValue, 0));
    if (bundleRegularTotal <= 0) continue;

    let bundleTargetTotal = bundleRegularTotal;
    const hasPerItemOfferPrices = bundle.bundleItems.some(
      (spec) => spec.offerUnitPrice !== undefined && spec.offerUnitPrice !== null && Number.isFinite(Number(spec.offerUnitPrice))
    );
    if (bundle.discountType === 'fixed_price' && Number(bundle.offerPrice || 0) > 0) {
      bundleTargetTotal = round2(Number(bundle.offerPrice) * maxSets);
    } else if (hasPerItemOfferPrices) {
      bundleTargetTotal = round2(
        allocations.reduce((sum, alloc) => {
          const spec = bundle.bundleItems.find(
            (s) => s.productId === alloc.line.productId && (!s.unit || s.unit === alloc.line.unit)
          );
          const customUnit =
            spec && spec.offerUnitPrice !== undefined && spec.offerUnitPrice !== null
              ? Number(spec.offerUnitPrice)
              : alloc.line.regularUnitPrice;
          return sum + alloc.take * customUnit;
        }, 0)
      );
    } else if (bundle.discountType === 'percent' && Number(bundle.discountValue || 0) > 0) {
      // A malformed percentage above 100 must never create a negative bundle
      // target (which would silently turn the bundle into a fully free bundle).
      const safeBundlePercent = Math.min(100, Math.max(0, Number(bundle.discountValue) || 0));
      bundleTargetTotal = round2(bundleRegularTotal * (1 - safeBundlePercent / 100));
    } else if (bundle.discountType === 'fixed_amount' && Number(bundle.discountValue || 0) > 0) {
      bundleTargetTotal = round2(Math.max(0, bundleRegularTotal - Number(bundle.discountValue) * maxSets));
    }

    // A bundle still owns its component quantities when its configured price
    // equals the regular total. Otherwise later item promotions could be stacked
    // onto those same units and the customer would receive two competing offers.
    // A bundle priced above the regular total is not a saving, so leave its units
    // available for other eligible promotions.
    if (bundleTargetTotal > bundleRegularTotal + 0.001) continue;
    const bundleDiscountTotal = round2(Math.max(0, bundleRegularTotal - bundleTargetTotal));

    // Commit allocations and distribute any discount proportionally without rounding drift.
    // Commit even when the discount is zero: the bundle must still reserve its units.
    let distributed = 0;
    for (let i = 0; i < allocations.length; i++) {
      const alloc = allocations[i];
      alloc.line.remainingUnbundledQty = round3(Math.max(0, alloc.line.remainingUnbundledQty - alloc.take));
      const share =
        bundleDiscountTotal <= 0
          ? 0
          : i === allocations.length - 1
          ? round2(Math.max(0, bundleDiscountTotal - distributed))
          : round2((bundleDiscountTotal * alloc.regularValue) / bundleRegularTotal);
      distributed = round2(distributed + share);
      alloc.line.bundledDiscountTotal = round2(alloc.line.bundledDiscountTotal + share);
      if (!alloc.line.bundledOfferIds.includes(bundle.id)) {
        alloc.line.bundledOfferIds.push(bundle.id);
      }
    }
    recordAppliedOffer(bundle, { discountDelta: bundleDiscountTotal });
  }

  // --- Phase 2: Buy X Get Y (Free Gifts as separate rows) + Item Discounts ---
  const freeGiftItems = [];
  for (const line of lines) {
    const qtyForPromo = round3(line.remainingUnbundledQty);

    // 2A. Buy X Get Y free gifts (checked before monetary line discount to prevent hidden double discount)
    if (qtyForPromo > 0) {
      const giftCandidates = eligibleOffers
        .filter((offer) => {
          if (offer.discountType !== 'buy_x_get_y' && offer.offerType !== 'buy_x_get_y') return false;
          if (offer.unit && offer.unit !== line.unit) return false;
          if (!doesOfferTargetProduct(offer, line.product, lookup)) return false;
          const buyQty = Math.max(0, Number(offer.buyQty || 0));
          const getQty = Math.max(0, Number(offer.getQty || 0));
          return buyQty > 0 && getQty > 0 && qtyForPromo >= buyQty;
        })
        .map((offer) => {
          const buyQty = Number(offer.buyQty);
          const getQty = Number(offer.getQty);
          const freeQty = Math.floor((qtyForPromo + 1e-9) / buyQty) * getQty;
          return {
            offer,
            freeQty,
            giftValue: round2(freeQty * line.regularUnitPrice),
            priority: Number(offer.priority || 0),
            sortOrder: Number(offer.sortOrder || 0),
            conflictPolicy: offer.conflictPolicy || 'highest_discount',
          };
        })
        .filter((g) => g.freeQty > 0);

      if (giftCandidates.length > 0) {
        const hasPriority = giftCandidates.some((c) => c.conflictPolicy === 'highest_priority');
        giftCandidates.sort((a, b) => {
          if (hasPriority && b.priority !== a.priority) return b.priority - a.priority;
          if (b.freeQty !== a.freeQty) return b.freeQty - a.freeQty;
          if (b.priority !== a.priority) return b.priority - a.priority;
          return a.sortOrder - b.sortOrder;
        });
        const bestGift = giftCandidates[0];
        line.hasFreeGiftApplied = true;
        line.allowStackingGiftAndDiscount = Boolean(bestGift.offer.allowStacking || bestGift.offer.conflictPolicy === 'allow_stacking');
        freeGiftItems.push({
          productId: line.productId,
          productCode: line.productCode,
          productName: line.productName,
          unit: line.unit,
          unitFactor: line.unitFactor,
          quantity: bestGift.freeQty,
          regularUnitPrice: line.regularUnitPrice,
          unitPrice: 0,
          offerDiscount: bestGift.giftValue,
          appliedOfferId: bestGift.offer.id,
          isFreeGift: true,
          giftSourceOfferId: bestGift.offer.id,
          purchasePriceAtTime: line.purchasePriceAtTime,
        });
        recordAppliedOffer(bestGift.offer, {
          giftValueDelta: bestGift.giftValue,
          freeGiftQtyDelta: bestGift.freeQty,
        });
      }
    }

    // 2B. Monetary item promos on remainingUnbundledQty (only if not blocked by free gift non-stacking)
    let remainingPromoDiscount = 0;
    const lineOfferIds = [...line.bundledOfferIds];
    if (qtyForPromo > 0 && (!line.hasFreeGiftApplied || line.allowStackingGiftAndDiscount)) {
      const itemCandidates = [];

      if (publishedStorefront && effectiveChannel === 'wholesale') {
        const legacyPromo = resolveActiveStorefrontPromo(line.product, line.unit, publishedStorefront, nowMs);
        if (legacyPromo.hasPromo && legacyPromo.effectivePrice > 0 && legacyPromo.effectivePrice < line.regularUnitPrice) {
          itemCandidates.push({
            hasPromo: true,
            source: 'storefront',
            offerId: legacyPromo.offerId,
            title: legacyPromo.badgeText || 'عرض خاص',
            badgeText: legacyPromo.badgeText || 'عرض خاص',
            regularPrice: line.regularUnitPrice,
            effectivePrice: round2(legacyPromo.effectivePrice),
            allowStacking: false,
            conflictPolicy: 'highest_discount',
            priority: 0,
            sortOrder: 9999,
            offer: null,
            quantity: qtyForPromo,
          });
        }
      }

      for (const offer of eligibleOffers) {
        if (offer.offerType === 'bundle' || offer.offerType === 'cart_total') continue;
        if (offer.discountType === 'buy_x_get_y' || offer.offerType === 'buy_x_get_y') continue;
        if (offer.unit && offer.unit !== line.unit) continue;
        if (!doesOfferTargetProduct(offer, line.product, lookup)) continue;

        const discounted = computeDiscountedPrice(line.regularUnitPrice, offer, qtyForPromo);
        if (!discounted.hasDiscount) continue;

        itemCandidates.push({
          hasPromo: true,
          source: 'marketing',
          offerId: offer.id,
          title: offer.title || offer.badgeText || 'عرض خاص',
          badgeText: offer.badgeText || offer.title || 'عرض خاص',
          regularPrice: line.regularUnitPrice,
          effectivePrice: discounted.effectivePrice,
          allowStacking: Boolean(offer.allowStacking),
          conflictPolicy: offer.conflictPolicy || (offer.allowStacking ? 'allow_stacking' : 'highest_discount'),
          priority: Number(offer.priority || 0),
          sortOrder: Number(offer.sortOrder || 0),
          offer,
          quantity: qtyForPromo,
        });
      }

      if (itemCandidates.length > 0) {
        const sel = selectWinningItemOffers(line.regularUnitPrice, itemCandidates);
        remainingPromoDiscount = round2(Math.max(0, (line.regularUnitPrice - sel.effectivePrice) * qtyForPromo));
        for (const w of sel.winners) {
          if (!lineOfferIds.includes(w.offerId)) lineOfferIds.push(w.offerId);
          if (w.offer) {
            recordAppliedOffer(w.offer, {
              discountDelta:
                sel.winners.length === 1
                  ? remainingPromoDiscount
                  : round2(remainingPromoDiscount / sel.winners.length),
            });
          } else {
            recordAppliedOffer(
              { id: w.offerId, title: w.title, offerType: 'storefront', badgeText: w.badgeText, discountType: 'fixed_price', saleChannel: 'wholesale' },
              { discountDelta: remainingPromoDiscount }
            );
          }
        }
      }
    }

    const totalLineDiscount = round2(line.bundledDiscountTotal + remainingPromoDiscount);
    const regularLineTotal = round2(line.regularUnitPrice * line.quantity);
    const netLineTotal = round2(Math.max(0, regularLineTotal - totalLineDiscount));
    let effectiveUnitPrice = line.regularUnitPrice;
    if (line.quantity > 0) {
      const roundedUnit = round2(netLineTotal / line.quantity);
      if (Math.abs(round2(roundedUnit * line.quantity) - netLineTotal) <= 0.001) {
        effectiveUnitPrice = roundedUnit;
      } else {
        effectiveUnitPrice = round2(Math.ceil((netLineTotal / line.quantity) * 100 - 1e-6) / 100);
      }
    }
    const lineRoundingDiscount = round2(Math.max(0, round2(effectiveUnitPrice * line.quantity) - netLineTotal));

    line.offerDiscount = totalLineDiscount;
    line.unitPrice = effectiveUnitPrice;
    line.discount = lineRoundingDiscount;
    line.netTotal = netLineTotal;
    line.appliedOfferId = lineOfferIds[0] || undefined;
    line.appliedOfferIds = lineOfferIds;
  }

  const paidItems = lines.map((l) => ({
    productId: l.productId,
    productCode: l.productCode,
    productName: l.productName,
    unit: l.unit,
    unitFactor: l.unitFactor,
    quantity: l.quantity,
    regularUnitPrice: l.regularUnitPrice,
    unitPrice: l.unitPrice,
    discount: l.discount || 0,
    netTotal: l.netTotal,
    offerDiscount: l.offerDiscount,
    appliedOfferId: l.appliedOfferId,
    isFreeGift: false,
    giftSourceOfferId: undefined,
    purchasePriceAtTime: l.purchasePriceAtTime,
  }));

  const subtotalBeforeDiscount = round2(
    paidItems.reduce((s, it) => s + round2(it.regularUnitPrice * it.quantity), 0)
  );
  const subtotalAfterLineOffers = round2(
    paidItems.reduce((s, it) => s + Number(it.netTotal ?? round2(it.unitPrice * it.quantity - (it.discount || 0))), 0)
  );
  const lineOfferDiscountTotal = round2(Math.max(0, subtotalBeforeDiscount - subtotalAfterLineOffers));
  const freeGiftValue = round2(
    freeGiftItems.reduce((s, it) => s + round2(it.regularUnitPrice * it.quantity), 0)
  );

  // --- Phase 3: Cart-total threshold offers ---
  let cartOfferId = undefined;
  let cartOfferTitle = undefined;
  let cartOfferDiscount = 0;

  if (subtotalAfterLineOffers > 0) {
    const cartCandidates = [];
    for (const offer of eligibleOffers) {
      if (offer.offerType !== 'cart_total') continue;
      if (subtotalAfterLineOffers < Number(offer.minCartTotal || 0)) continue;
      let disc = 0;
      if (offer.discountType === 'percent' && Number(offer.discountValue || 0) > 0) {
        disc = round2(subtotalAfterLineOffers * (Number(offer.discountValue) / 100));
      } else if (offer.discountType === 'fixed_amount' && Number(offer.discountValue || 0) > 0) {
        disc = round2(Number(offer.discountValue));
      }
      disc = round2(Math.min(subtotalAfterLineOffers, Math.max(0, disc)));
      if (disc <= 0) continue;
      cartCandidates.push({
        offer,
        discountAmount: disc,
        effectivePrice: round2(subtotalAfterLineOffers - disc),
        allowStacking: Boolean(offer.allowStacking),
        conflictPolicy: offer.conflictPolicy || (offer.allowStacking ? 'allow_stacking' : 'highest_discount'),
        priority: Number(offer.priority || 0),
        sortOrder: Number(offer.sortOrder || 0),
      });
    }

    if (cartCandidates.length > 0) {
      const hasPriority = cartCandidates.some((c) => c.conflictPolicy === 'highest_priority');
      if (hasPriority) {
        cartCandidates.sort((a, b) => {
          if (b.priority !== a.priority) return b.priority - a.priority;
          if (b.discountAmount !== a.discountAmount) return b.discountAmount - a.discountAmount;
          return a.sortOrder - b.sortOrder;
        });
        const best = cartCandidates[0];
        cartOfferId = best.offer.id;
        cartOfferTitle = best.offer.title;
        cartOfferDiscount = best.discountAmount;
        recordAppliedOffer(best.offer, { discountDelta: cartOfferDiscount });
      } else {
        const stackable = cartCandidates
          .filter((c) => c.conflictPolicy === 'allow_stacking' || c.allowStacking)
          .sort((a, b) => b.priority - a.priority || a.sortOrder - b.sortOrder);

        let stackedTotal = subtotalAfterLineOffers;
        const stackedUsed = [];
        if (stackable.length >= 2) {
          for (const c of stackable) {
            let d = 0;
            if (c.offer.discountType === 'percent') {
              d = round2(stackedTotal * (Number(c.offer.discountValue || 0) / 100));
            } else {
              d = round2(Number(c.offer.discountValue || 0));
            }
            d = round2(Math.min(stackedTotal, Math.max(0, d)));
            if (d > 0) {
              stackedTotal = round2(stackedTotal - d);
              stackedUsed.push({ offer: c.offer, disc: d });
            }
          }
        }
        const stackedDisc = round2(subtotalAfterLineOffers - stackedTotal);
        cartCandidates.sort((a, b) => {
          if (b.discountAmount !== a.discountAmount) return b.discountAmount - a.discountAmount;
          if (b.priority !== a.priority) return b.priority - a.priority;
          return a.sortOrder - b.sortOrder;
        });
        const bestSingle = cartCandidates[0];

        if (stackedUsed.length >= 2 && stackedDisc >= bestSingle.discountAmount) {
          cartOfferId = stackedUsed[0].offer.id;
          cartOfferTitle = stackedUsed.map((x) => x.offer.title).join(' + ');
          cartOfferDiscount = stackedDisc;
          for (const x of stackedUsed) {
            recordAppliedOffer(x.offer, { discountDelta: x.disc });
          }
        } else {
          cartOfferId = bestSingle.offer.id;
          cartOfferTitle = bestSingle.offer.title;
          cartOfferDiscount = bestSingle.discountAmount;
          recordAppliedOffer(bestSingle.offer, { discountDelta: cartOfferDiscount });
        }
      }
    }
  }

  const offerDiscountTotal = round2(lineOfferDiscountTotal + cartOfferDiscount);
  const grandTotal = round2(Math.max(0, subtotalAfterLineOffers - cartOfferDiscount));
  const appliedOffersSnapshot = Array.from(appliedOfferDetails.values());
  const appliedOfferIds = appliedOffersSnapshot.map((o) => o.offerId);

  return {
    saleChannel: effectiveChannel,
    paidItems,
    freeGiftItems,
    allItems: [...paidItems, ...freeGiftItems],
    subtotalBeforeDiscount,
    subtotalAfterLineOffers,
    lineOfferDiscountTotal,
    cartOfferId,
    cartOfferTitle,
    cartOfferDiscount,
    freeGiftValue,
    offerDiscountTotal,
    grandTotal,
    appliedOfferIds,
    appliedOffersSnapshot,
    skippedOffersDueToLimit,
  };
}

export async function evaluateCartPricingPreview(payload = {}, authContext = null) {
  const actor = authContext?.user || null;
  const isCustomer = actor?.role === 'customer';
  const isRep = actor?.role === 'representative';
  const targetCustomerId = isCustomer
    ? authContext.customerProfile?.id || null
    : payload.customerId
    ? String(payload.customerId).trim()
    : null;

  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  if (rawItems.length === 0) {
    throw new AppError(400, 'يجب إضافة صنف واحد على الأقل لمعاينة السلة', 'EMPTY_ORDER_ITEMS');
  }

  const rawState = await readRawMarketingState();
  const lookup = buildMarketingLookup(rawState);
  const requestedIds = Array.from(new Set(rawItems.map((it) => String(it?.productId || '').trim()).filter(Boolean)));
  const candidateOfferProductIds = [];
  for (const off of rawState.offers || []) {
    for (const bi of off.bundleItems || []) {
      if (bi.productId) candidateOfferProductIds.push(bi.productId);
    }
    for (const pid of off.targetProductIds || []) {
      if (pid) candidateOfferProductIds.push(pid);
    }
  }
  const allNeededProdIds = Array.from(new Set([...requestedIds, ...candidateOfferProductIds]));

  let customer = authContext?.customerProfile || null;
  const productsById = new Map();
  let warehouses = [];
  let allowPriceView = !isCustomer;
  let usageStats = null;
  let reservedByProd = new Map();

  if (await isPgMode()) {
    const pool = getPool();
    const sRes = await pool.query("SELECT extra_settings FROM system_settings WHERE id = 'default' LIMIT 1");
    const mobileCfg = sRes.rows[0]?.extra_settings?.mobileConfig || {};
    allowPriceView = !isCustomer || mobileCfg.allowCustomerPriceView !== false;

    if (targetCustomerId && (!customer || customer.id !== targetCustomerId)) {
      const cRes = await pool.query(`SELECT * FROM customers WHERE id = $1 LIMIT 1`, [targetCustomerId]);
      if (cRes.rows[0]) {
        const cRow = cRes.rows[0];
        customer = {
          id: cRow.id,
          customerGroup: cRow.customer_group || '',
          governorate: cRow.governorate || '',
          area: cRow.area || '',
          defaultSaleChannel: cRow.default_sale_channel === 'retail' ? 'retail' : 'wholesale',
          priceHistory: cRow.price_history && typeof cRow.price_history === 'object' ? cRow.price_history : {},
        };
      }
    }

    if (allNeededProdIds.length > 0) {
      const pParams = [];
      const pPred = buildPgInPredicate('id', allNeededProdIds, pParams);
      const uParams = [];
      const uPred = buildPgInPredicate('product_id', allNeededProdIds, uParams);
      const [pRes, uRes, whRes] = await Promise.all([
        pool.query(`SELECT * FROM products WHERE ${pPred}`, pParams),
        pool.query(`SELECT * FROM product_units WHERE ${uPred}`, uParams),
        pool.query(`SELECT id, code, name, location, status FROM warehouses`),
      ]);
      warehouses = whRes.rows.map((w) => ({
        id: w.id,
        code: w.code || '',
        name: w.name || '',
        location: w.location || '',
        status: w.status || 'active',
      }));
      const unitsByProd = new Map();
      for (const u of uRes.rows) {
        const list = unitsByProd.get(u.product_id) || [];
        list.push({
          id: u.id,
          name: u.name,
          conversionFactor: Number(u.conversion_factor || 1),
          purchasePrice: Number(u.purchase_price || 0),
          sellingPrice: Number(u.selling_price || 0),
          ...(u.wholesale_selling_price !== null && u.wholesale_selling_price !== undefined
            ? { wholesaleSellingPrice: Number(u.wholesale_selling_price) }
            : {}),
          ...(u.retail_selling_price !== null && u.retail_selling_price !== undefined
            ? { retailSellingPrice: Number(u.retail_selling_price) }
            : {}),
        });
        unitsByProd.set(u.product_id, list);
      }
      for (const p of pRes.rows) {
        productsById.set(p.id, {
          id: p.id,
          code: p.code,
          name: p.name,
          brandId: p.brand_id || undefined,
          baseUnit: p.base_unit,
          purchasePrice: Number(p.purchase_price || 0),
          sellingPrice: Number(p.selling_price || 0),
          ...(p.wholesale_selling_price !== null && p.wholesale_selling_price !== undefined
            ? { wholesaleSellingPrice: Number(p.wholesale_selling_price) }
            : {}),
          ...(p.retail_selling_price !== null && p.retail_selling_price !== undefined
            ? { retailSellingPrice: Number(p.retail_selling_price) }
            : {}),
          wholesaleTiers: Array.isArray(p.wholesale_tiers) ? p.wholesale_tiers : [],
          minStockLevel: Number(p.min_stock_level || 0),
          stockPerWarehouse: p.stock_per_warehouse && typeof p.stock_per_warehouse === 'object' ? p.stock_per_warehouse : {},
          status: p.status || 'active',
          units: unitsByProd.get(p.id) || [],
        });
      }
    }

    usageStats = await loadOfferUsageStatsPgTx(
      pool,
      (rawState.offers || []).map((o) => o.id),
      targetCustomerId
    );
  } else {
    const db = readJsonDatabase();
    const mobileCfg = db.settings?.extraSettings?.mobileConfig || db.settings?.mobileConfig || {};
    allowPriceView = !isCustomer || mobileCfg.allowCustomerPriceView !== false;
    if (targetCustomerId && !customer) {
      customer = (db.customers || []).find((c) => c.id === targetCustomerId) || null;
    }
    for (const p of db.products || []) {
      if (allNeededProdIds.includes(p.id)) {
        productsById.set(p.id, p);
      }
    }
    warehouses = db.warehouses || [];
    usageStats = loadOfferUsageStatsJson(
      db,
      (rawState.offers || []).map((o) => o.id),
      targetCustomerId
    );
  }

  const evalResult = evaluateCartPricingAndOffers({
    items: rawItems,
    customerId: targetCustomerId,
    customer,
    saleChannel: payload.saleChannel || null,
    productsById,
    marketingLookup: lookup,
    publishedStorefront: null,
    usageStats,
  });

  // Non-mutating stock availability check across both paid and free gift lines
  const reqBaseByProd = aggregateRequestedBaseQtyByProduct(evalResult.allItems);
  const checkProdIds = Array.from(reqBaseByProd.keys());
  if (checkProdIds.length > 0) {
    if (await isPgMode()) {
      reservedByProd = await computeReservedQtyByProductPgTx(getPool(), checkProdIds);
    } else {
      reservedByProd = computeReservedQtyByProductJsonTx(readJsonDatabase(), checkProdIds);
    }
  }

  const stockWarnings = [];
  for (const [pid, reqBase] of reqBaseByProd.entries()) {
    const prod = productsById.get(pid);
    if (!prod) continue;
    const sellableQty = computeProductSellableQty(prod, warehouses);
    const minStockLevel = Number(prod.minStockLevel || 0);
    const reservedOther = round3(reservedByProd.get(pid) || 0);
    const availableQty = round3(Math.max(0, sellableQty - reservedOther));
    if (sellableQty <= 0 || sellableQty <= minStockLevel) {
      stockWarnings.push({
        productId: pid,
        productName: prod.name,
        code: 'PRODUCT_UNAVAILABLE',
        requestedQty: reqBase,
        availableQty: 0,
        message: `الصنف (${prod.name}) غير متوفر حاليًا`,
      });
    } else if (reqBase > availableQty) {
      stockWarnings.push({
        productId: pid,
        productName: prod.name,
        code: 'INSUFFICIENT_AVAILABLE_STOCK',
        requestedQty: reqBase,
        availableQty,
        message: `الكمية المطلوبة من (${prod.name}) (${reqBase}) تتجاوز الكمية المتاحة (${availableQty})`,
      });
    }
  }

  const stripItemForActor = (it) => {
    const base = { ...it };
    if (isCustomer || isRep) {
      delete base.purchasePriceAtTime;
    }
    if (!allowPriceView) {
      base.regularUnitPrice = 0;
      base.unitPrice = 0;
      base.offerDiscount = 0;
    }
    return base;
  };

  let minOrderCheck = null;
  if (targetCustomerId || isCustomer) {
    try {
      const minInfo = (await isPgMode())
        ? await resolveEffectiveMinOrderPgTx(getPool(), targetCustomerId, { lock: false })
        : resolveEffectiveMinOrderJsonTx(await readJsonDatabase(), targetCustomerId);
      minOrderCheck = evaluateMinOrderCheck(evalResult.grandTotal, minInfo);
    } catch {
      minOrderCheck = null;
    }
  }

  return {
    saleChannel: evalResult.saleChannel,
    allowPriceView,
    hidePrices: !allowPriceView,
    inStock: stockWarnings.length === 0,
    stockWarnings,
    paidItems: evalResult.paidItems.map(stripItemForActor),
    freeGiftItems: evalResult.freeGiftItems.map(stripItemForActor),
    items: evalResult.allItems.map(stripItemForActor),
    subtotalBeforeDiscount: allowPriceView ? evalResult.subtotalBeforeDiscount : 0,
    subtotalAfterLineOffers: allowPriceView ? evalResult.subtotalAfterLineOffers : 0,
    lineOfferDiscountTotal: allowPriceView ? evalResult.lineOfferDiscountTotal : 0,
    cartOfferId: evalResult.cartOfferId,
    cartOfferTitle: evalResult.cartOfferTitle,
    cartOfferDiscount: allowPriceView ? evalResult.cartOfferDiscount : 0,
    freeGiftValue: allowPriceView ? evalResult.freeGiftValue : 0,
    offerDiscountTotal: allowPriceView ? evalResult.offerDiscountTotal : 0,
    grandTotal: allowPriceView ? evalResult.grandTotal : 0,
    appliedOfferIds: evalResult.appliedOfferIds,
    appliedOffersSnapshot: evalResult.appliedOffersSnapshot.map((s) =>
      allowPriceView ? s : { ...s, discountAmount: 0, giftValue: 0 }
    ),
    skippedOffersDueToLimit: evalResult.skippedOffersDueToLimit,
    minOrderCheck,
  };
}

export async function getRawPublishedMarketingData() {
  const raw = await readRawMarketingState();
  return buildMarketingLookup(raw);
}

function computeDynamicCatalogVersion({
  rawState,
  mostRequestedProductIds = [],
  bestSellerProductIds = [],
  fastestGrowingProductIds = [],
  activeProductsCount = 0,
}) {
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
    .map(
      (o) =>
        `${o.id}:${o.status || ''}:${o.isActive !== false ? 1 : 0}:${o.isPublished !== false ? 1 : 0}:${o.usageCount || 0}:${o.saleChannel || 'both'}`
    )
    .join(',');
  const rankingSig = `${bestSellerProductIds.join(',')}|${mostRequestedProductIds.join(',')}|${fastestGrowingProductIds.join(',')}`;
  const sig = `${maxTsMs}:${(rawState.collections || []).length}:${(rawState.collectionProducts || []).length}:${(rawState.brands || []).length}:${(rawState.sectionBrands || []).length}:${(rawState.offers || []).length}:${(rawState.banners || []).length}:${activeProductsCount}:${rankingSig}:${activeSignature}`;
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
  const preferredChannel = customer?.defaultSaleChannel === 'retail' ? 'retail' : 'wholesale';

  const rawState = await readRawMarketingState();
  const offerIds = (rawState.offers || []).map((o) => o.id);

  const prodAndSettings = await (async () => {
    if (await isPgMode()) {
      const pool = getPool();
      const [pRes, uRes, sRes] = await Promise.all([
        pool.query(
          "SELECT id, name, code, brand_id, brand, base_unit, selling_price, wholesale_selling_price, retail_selling_price, is_featured, wholesale_tiers, status, created_at FROM products WHERE status = 'active'"
        ),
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
          ...(u.wholesale_selling_price !== null && u.wholesale_selling_price !== undefined
            ? { wholesaleSellingPrice: Number(u.wholesale_selling_price) }
            : {}),
          ...(u.retail_selling_price !== null && u.retail_selling_price !== undefined
            ? { retailSellingPrice: Number(u.retail_selling_price) }
            : {}),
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
        ...(p.wholesale_selling_price !== null && p.wholesale_selling_price !== undefined
          ? { wholesaleSellingPrice: Number(p.wholesale_selling_price) }
          : {}),
        ...(p.retail_selling_price !== null && p.retail_selling_price !== undefined
          ? { retailSellingPrice: Number(p.retail_selling_price) }
          : {}),
        isFeatured: Boolean(p.is_featured),
        wholesaleTiers: Array.isArray(p.wholesale_tiers) ? p.wholesale_tiers : [],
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

      const usageStats = await loadOfferUsageStatsPgTx(pool, offerIds, customerId);

      return {
        products: prods,
        allowCustomerPriceView: mobileCfg.allowCustomerPriceView !== false,
        demandByProductId,
        usageStats,
      };
    }
    const db = readJsonDatabase();
    const prods = (db.products || []).filter((p) => p.status === 'active');
    const mobileCfg = db.settings?.extraSettings?.mobileConfig || db.settings?.mobileConfig || {};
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
    const usageStats = loadOfferUsageStatsJson(db, offerIds, customerId);
    return {
      products: prods,
      allowCustomerPriceView: mobileCfg.allowCustomerPriceView !== false,
      demandByProductId,
      usageStats,
    };
  })();

  const hiddenSet = new Set(normalizeIdArray(publishedStorefront?.hiddenProductIds));
  const activeProducts = prodAndSettings.products.filter((p) => p.status === 'active' && !hiddenSet.has(p.id));
  const activeProductMap = new Map(activeProducts.map((p) => [p.id, p]));
  const allowPriceView = !isCustomer || prodAndSettings.allowCustomerPriceView;

  let realRankings = {
    bestSellerProductIds: [],
    mostRequestedProductIds: [],
    fastestGrowingProductIds: [],
  };
  try {
    realRankings = await getPublicStorefrontRankingsSnapshot({
      hiddenProductIds: Array.from(hiddenSet),
    });
  } catch {
    realRankings = {
      bestSellerProductIds: [],
      mostRequestedProductIds: [],
      fastestGrowingProductIds: [],
    };
  }

  const bestSellerProductIds = (realRankings.bestSellerProductIds || []).filter((pid) => activeProductMap.has(pid));
  const demandFallbackIds = Array.from(prodAndSettings.demandByProductId?.entries?.() || [])
    .filter(([pid, qty]) => qty > 0 && activeProductMap.has(pid))
    .sort((a, b) => b[1] - a[1])
    .map(([pid]) => pid);
  const mostRequestedProductIds = Array.from(
    new Set([
      ...(realRankings.mostRequestedProductIds || []).filter((pid) => activeProductMap.has(pid)),
      ...demandFallbackIds,
    ])
  ).slice(0, 12);
  const fastestGrowingProductIds = (realRankings.fastestGrowingProductIds || []).filter((pid) => activeProductMap.has(pid));

  const computedVersion = computeDynamicCatalogVersion({
    rawState,
    mostRequestedProductIds,
    bestSellerProductIds,
    fastestGrowingProductIds,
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

  const usageStats = prodAndSettings.usageStats;
  const offers = rawState.offers
    .filter((off) => {
      if (!off.isActive || !off.isPublished) return false;
      if (!isWindowActive(off, nowMs)) return false;
      if ((isCustomer || !user) && !doesOfferMatchCustomer(off, customerId, customer)) {
        return false;
      }
      if (usageStats && isOfferUsageLimitReached(off, usageStats, customerId)) {
        return false;
      }
      return true;
    })
    .map((off) => {
      const validColIds = normalizeIdArray(off.targetCollectionIds).filter((cid) => activeCollectionIds.has(cid));
      const validPrimaryColId = off.collectionId && activeCollectionIds.has(off.collectionId) ? off.collectionId : null;
      const validBrandIds = normalizeIdArray(off.targetBrandIds).filter((bid) => activeBrandIdSet.has(bid));
      const directProdIds = normalizeIdArray(off.targetProductIds).filter((pid) => activeProductMap.has(pid));
      const bundleProductIds = normalizeBundleItems(off.bundleItems)
        .map((b) => b.productId)
        .filter((pid) => activeProductMap.has(pid));
      const combinedProdIds = new Set([...directProdIds, ...bundleProductIds]);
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
      const totalUsed = Number(usageStats?.totalByOfferId?.get(off.id) ?? off.usageCount ?? 0);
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
        saleChannel: off.saleChannel || 'both',
        conflictPolicy: off.conflictPolicy || (off.allowStacking ? 'allow_stacking' : 'highest_discount'),
        minCartTotal: round2(Number(off.minCartTotal || 0)),
        bundleItems: normalizeBundleItems(off.bundleItems),
        // Publish bundle cart policy to the storefront; the server remains authoritative.
        allowRepeat: off.allowRepeat === true,
        maxRepeatCount: off.allowRepeat === true
          ? Math.max(1, Math.min(100, Math.floor(Number(off.maxRepeatCount || 1))))
          : 1,
        showBundleItemPrices: off.showBundleItemPrices === true,
        maxTotalUses: off.maxTotalUses ?? null,
        maxUsesPerCustomer: off.maxUsesPerCustomer ?? null,
        usageCount: totalUsed,
        priority: Number(off.priority || 0),
        status: deriveOfferStatusFromFlags(off, nowMs),
        targetProductIds: directProdIds,
        targetCollectionIds: validColIds,
        targetBrandIds: validBrandIds,
        targetCustomerIds: isCustomer || !user ? [] : normalizeIdArray(off.targetCustomerIds),
        targetCustomerGroups: isCustomer || !user ? [] : normalizeIdArray(off.targetCustomerGroups),
        isTargetedForCustomer:
          normalizeIdArray(off.targetCustomerIds).length > 0 ||
          normalizeIdArray(off.targetCustomerGroups).length > 0,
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
      placement: VALID_BANNER_PLACEMENTS.has(b.placement) ? b.placement : 'hero',
      badgeText: b.badgeText || '',
      ctaText: b.ctaText || '',
      accentTheme: b.accentTheme || '',
      isStatic: Boolean(b.isStatic),
      durationMs: Math.max(1000, Number(b.durationMs || 4500)),
      sortOrder: b.sortOrder,
      startsAt: b.startsAt,
      endsAt: b.endsAt,
    }));

  // Compute server-verified customer pricing per product/unit & channel (zero price leak if allowPriceView === false)
  const productPricingById = {};
  if (allowPriceView) {
    for (const prod of activeProducts) {
      const unitNames = Array.from(
        new Set([prod.baseUnit, ...(prod.units || []).map((u) => u.name)].filter(Boolean))
      );
      const unitPrices = {};
      const wholesaleUnits = {};
      const retailUnits = {};
      for (const uName of unitNames) {
        const defaultPromo = resolveActiveMarketingPromoForProduct(prod, uName, lookup, {
          customerId,
          customer,
          saleChannel: preferredChannel,
          nowMs,
          publishedStorefront,
          usageStats,
        });
        const wsPromo =
          preferredChannel === 'wholesale'
            ? defaultPromo
            : resolveActiveMarketingPromoForProduct(prod, uName, lookup, {
                customerId,
                customer,
                saleChannel: 'wholesale',
                nowMs,
                publishedStorefront,
                usageStats,
              });
        const rtPromo =
          preferredChannel === 'retail'
            ? defaultPromo
            : resolveActiveMarketingPromoForProduct(prod, uName, lookup, {
                customerId,
                customer,
                saleChannel: 'retail',
                nowMs,
                publishedStorefront,
                usageStats,
              });
        unitPrices[uName] = defaultPromo;
        wholesaleUnits[uName] = wsPromo;
        retailUnits[uName] = rtPromo;
      }
      const basePromo = unitPrices[prod.baseUnit] || resolveActiveMarketingPromoForProduct(prod, prod.baseUnit, lookup, {
        customerId,
        customer,
        saleChannel: preferredChannel,
        nowMs,
        publishedStorefront,
        usageStats,
      });
      const wsBase = wholesaleUnits[prod.baseUnit] || resolveActiveMarketingPromoForProduct(prod, prod.baseUnit, lookup, {
        customerId,
        customer,
        saleChannel: 'wholesale',
        nowMs,
        publishedStorefront,
        usageStats,
      });
      const rtBase = retailUnits[prod.baseUnit] || resolveActiveMarketingPromoForProduct(prod, prod.baseUnit, lookup, {
        customerId,
        customer,
        saleChannel: 'retail',
        nowMs,
        publishedStorefront,
        usageStats,
      });
      productPricingById[prod.id] = {
        ...basePromo,
        units: unitPrices,
        wholesale: { ...wsBase, units: wholesaleUnits },
        retail: { ...rtBase, units: retailUnits },
      };
    }
  }

  return {
    version: computedVersion,
    generatedAt: nowIso(),
    allowPriceView,
    defaultSaleChannel: preferredChannel,
    collections,
    brands,
    sectionBrands: activeSectionBrands,
    offers,
    banners,
    bestSellerProductIds,
    mostRequestedProductIds,
    fastestGrowingProductIds,
    productPricingById,
  };
}
