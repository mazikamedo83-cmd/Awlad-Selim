import { Product, StorefrontConfig, StorefrontOffer, Warehouse } from '../types';

export const DEFAULT_STOREFRONT_CONFIG: StorefrontConfig = {
  version: 1,
  status: 'published',
  offersSectionTitle: 'عروض مخصصة عشانك',
  categoriesSectionTitle: 'الأقسام المصورة',
  newArrivalsSectionTitle: 'المنتجات الجديدة',
  featuredSectionTitle: 'أصناف مقترحة لك',
  banners: [],
  shortcuts: [
    {
      id: 'sc-offers',
      label: 'عروض اليوم',
      iconKey: 'tag',
      targetType: 'offers',
      targetId: '',
      sortOrder: 1,
      isActive: true,
    },
    {
      id: 'sc-favorites',
      label: 'المفضلة',
      iconKey: 'heart',
      targetType: 'internal_page',
      targetId: 'favorites',
      sortOrder: 2,
      isActive: true,
    },
    {
      id: 'sc-orders',
      label: 'طلباتي',
      iconKey: 'package',
      targetType: 'internal_page',
      targetId: 'orders',
      sortOrder: 3,
      isActive: true,
    },
    {
      id: 'sc-statement',
      label: 'كشف الحساب',
      iconKey: 'wallet',
      targetType: 'internal_page',
      targetId: 'statement',
      sortOrder: 4,
      isActive: true,
    },
  ],
  offers: [],
  imageCategorySettings: [],
  displayCategories: [],
  featuredProductIds: [],
  hiddenProductIds: [],
  sections: [
    { key: 'banners', title: 'البانرات الإعلانية', isVisible: true, sortOrder: 1 },
    { key: 'shortcuts', title: 'اختصاراتك', isVisible: true, sortOrder: 2 },
    { key: 'customer_offers', title: 'عروض مخصصة لك', isVisible: true, sortOrder: 3 },
    { key: 'categories', title: 'الأقسام الرئيسية', isVisible: true, sortOrder: 4 },
    { key: 'new_arrivals', title: 'المنتجات الجديدة', isVisible: true, sortOrder: 5 },
    { key: 'most_requested', title: 'الأكثر طلبًا', isVisible: true, sortOrder: 6 },
    { key: 'offers', title: 'العروض والخصومات', isVisible: true, sortOrder: 7 },
    { key: 'featured', title: 'أقسام المنتجات الأخرى', isVisible: true, sortOrder: 8 },
  ],
};

export function isStorefrontWindowActive(
  item: { isActive?: boolean; startsAt?: string | null; endsAt?: string | null } | null | undefined,
  nowMs = Date.now()
): boolean {
  if (!item || item.isActive === false) return false;
  if (item.startsAt) {
    const s = Date.parse(item.startsAt);
    if (Number.isFinite(s) && nowMs < s) return false;
  }
  if (item.endsAt) {
    const e = Date.parse(item.endsAt);
    if (Number.isFinite(e) && nowMs > e) return false;
  }
  return true;
}

export function resolveUnitRegularPrice(product: Product, unitName?: string): number {
  const cleanUnit = String(unitName || product.baseUnit || '').trim();
  if (!cleanUnit || cleanUnit === product.baseUnit) {
    return Math.round(Number(product.sellingPrice || 0) * 100) / 100;
  }
  const matched = Array.isArray(product.units) ? product.units.find((u) => u.name === cleanUnit) : undefined;
  if (matched) {
    const up = Number(matched.sellingPrice || 0);
    if (up > 0) return Math.round(up * 100) / 100;
    return Math.round(Number(product.sellingPrice || 0) * Number(matched.conversionFactor || 1) * 100) / 100;
  }
  return Math.round(Number(product.sellingPrice || 0) * 100) / 100;
}

export interface ResolvedProductPromo {
  hasPromo: boolean;
  offer?: StorefrontOffer;
  offerId?: string;
  badgeText?: string;
  regularPrice: number;
  effectivePrice: number;
  discountPercent: number;
  discountAmount?: number;
}

export function resolveActiveStorefrontOffer(
  product: Product,
  unitName: string | undefined,
  storefront: StorefrontConfig | null | undefined,
  nowMs = Date.now()
): ResolvedProductPromo {
  const regularPrice = resolveUnitRegularPrice(product, unitName);
  if (!storefront || !Array.isArray(storefront.offers)) {
    return { hasPromo: false, regularPrice, effectivePrice: regularPrice, discountPercent: 0 };
  }
  const cleanUnit = String(unitName || product.baseUnit || '').trim();
  const matching = storefront.offers.filter((o) => {
    if (!o || o.productId !== product.id) return false;
    if (!isStorefrontWindowActive(o, nowMs)) return false;
    const offerUnit = String(o.unit || product.baseUnit || '').trim();
    return offerUnit === cleanUnit;
  });

  let best: StorefrontOffer | undefined;
  for (const offer of matching) {
    const promo = Math.round(Number(offer.promoPrice || 0) * 100) / 100;
    if (promo > 0 && promo < regularPrice) {
      if (!best || promo < Number(best.promoPrice)) {
        best = offer;
      }
    }
  }

  if (!best) {
    return { hasPromo: false, regularPrice, effectivePrice: regularPrice, discountPercent: 0 };
  }
  const effectivePrice = Math.round(Number(best.promoPrice) * 100) / 100;
  const discountPercent =
    regularPrice > 0 ? Math.max(1, Math.round(((regularPrice - effectivePrice) / regularPrice) * 100)) : 0;

  return {
    hasPromo: true,
    offer: best,
    badgeText: best.badgeText || 'عرض عشانك',
    regularPrice,
    effectivePrice,
    discountPercent,
  };
}

export function isZeroZeroLocation(lat?: number | null, lng?: number | null): boolean {
  if (lat === undefined || lat === null || lng === undefined || lng === null) return false;
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001;
}

export function isRepVanWarehouseClient(wh?: Warehouse | null): boolean {
  if (!wh || typeof wh !== 'object') return false;
  const code = String(wh.code || '').trim().toUpperCase();
  const name = String(wh.name || '').trim();
  const location = String(wh.location || '').trim();
  const id = String(wh.id || '').trim().toUpperCase();
  if (code.startsWith('VAN-') || id.startsWith('WH-VAN')) return true;
  if (location.includes('سيارة مندوب') || name.startsWith('سيارة المندوب')) return true;
  return false;
}

export function computeProductSellableQtyClient(product: Product, warehouses?: Warehouse[]): number {
  const stockMap = (product && typeof product.stockPerWarehouse === 'object' && product.stockPerWarehouse) || {};
  if (Array.isArray(warehouses) && warehouses.length > 0) {
    const whMap = new Map(warehouses.map((w) => [w.id, w]));
    let sum = 0;
    for (const [whId, rawQty] of Object.entries(stockMap)) {
      const wh = whMap.get(whId);
      if (!wh) continue;
      if (String(wh.status || 'active') !== 'active') continue;
      if (isRepVanWarehouseClient(wh)) continue;
      sum += Number(rawQty || 0);
    }
    return Math.round(sum * 1000) / 1000;
  }
  let fallbackSum = 0;
  for (const [whId, rawQty] of Object.entries(stockMap)) {
    const upperId = String(whId || '').toUpperCase();
    if (upperId.startsWith('VAN-') || upperId.startsWith('WH-VAN')) continue;
    fallbackSum += Number(rawQty || 0);
  }
  return Math.round(fallbackSum * 1000) / 1000;
}

export function getProductAvailableQtyClient(product: Product, warehouses?: Warehouse[]): number {
  if (typeof product.availableQty === 'number') {
    return Math.round(Number(product.availableQty) * 1000) / 1000;
  }
  return computeProductSellableQtyClient(product, warehouses);
}

export function isProductAvailableForStorefront(product: Product, warehouses?: Warehouse[]): boolean {
  if (!product || (product.status && product.status !== 'active')) return false;
  if (typeof product.isAvailableForOrder === 'boolean') return product.isAvailableForOrder;
  if (typeof product.inStock === 'boolean') return product.inStock;
  const sellableQty = getProductAvailableQtyClient(product, warehouses);
  const minStock = Number(product.minStockLevel || 0);
  return sellableQty > 0 && sellableQty > minStock;
}

export function normalizeBrandNameClient(name?: string | null): string {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

