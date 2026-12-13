import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Heart,
  Package,
  Plus,
  Minus,
  ShoppingCart,
  Sparkles,
  Tag,
  Wallet,
  ClipboardList,
  LayoutGrid,
  Check,
  X,
  Search,
  Barcode,
  Flame,
} from 'lucide-react';
import {
  Product,
  ProductCategory,
  StorefrontConfig,
  StorefrontShortcut,
  MarketingCatalogSnapshot,
  MarketingOffer,
  StockAvailabilityRequest,
  Warehouse,
} from '../../../types';
import {
  isProductAvailableForStorefront,
  isStorefrontWindowActive,
  resolveActiveStorefrontOffer,
  ResolvedProductPromo,
} from '../../../utils/storefront';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleNumber } from '../../../i18n/translator';
import {
  getCachedMarketingMediaMap,
  getCachedProductImageMap,
  resolveMarketingAssetUrl,
  resolveProductMediaUrl,
  warmMarketingMediaCache,
  warmProductMediaCache,
} from '../../../services/mediaCache';
import { MarketingOfferDetailModal } from './MarketingOfferDetailModal';
import { FontSizeControls } from '../../common/FontSizeControls';
import {
  OFFICIAL_LOGO_PATH,
  COMPANY_NAME_AR,
  COMPANY_NAME_EN,
  COMPANY_FULL_NAME_AR,
  COMPANY_FULL_NAME_EN,
  COMPANY_SLOGAN_AR,
  COMPANY_SLOGAN_EN,
  MARKETING_HIGHLIGHTS_AR,
  MARKETING_HIGHLIGHTS_EN,
} from '../../../utils/branding';

export interface CustomerCartItem {
  product: Product;
  quantity: number;
  unitName: string;
  unitFactor: number;
  unitPrice: number | null;
}

interface CustomerStorefrontHomeProps {
  storefront: StorefrontConfig;
  marketingCatalog?: MarketingCatalogSnapshot;
  products: Product[];
  categories: ProductCategory[];
  warehouses?: Warehouse[];
  availabilityRequests?: StockAvailabilityRequest[];
  currency: string;
  allowPriceView: boolean;
  favoriteIds: string[];
  cartItems: CustomerCartItem[];
  selectedUnitsByProd: Record<string, string>;
  searchQuery?: string;
  onSearchChange?: (query: string) => void;
  onOpenBarcodeScanner?: () => void;
  onSelectUnit: (productId: string, unitName: string) => void;
  onAddToCart: (product: Product, unitName?: string, qty?: number, originRect?: DOMRect | null) => void;
  onUpdateCartItemQty: (productId: string, unitName: string, delta: number) => void;
  onToggleFavorite: (productId: string) => void;
  onRequestAvailability?: (product: Product) => void;
  onNavigateTab: (tab: 'home' | 'categories' | 'offers' | 'favorites' | 'more' | 'cart' | 'orders' | 'account') => void;
  onOpenCategory: (categoryName: string, displayCategoryProductIds?: string[]) => void;
  onOpenMarketingCollection?: (collectionId: string) => void;
  onOpenMarketingBrand?: (brandId: string, collectionId?: string) => void;
  onOpenMarketingOffer?: (offer: MarketingOffer) => void;
  resolveOfferForProduct?: (product: Product, unitName?: string) => ResolvedProductPromo;
}

const getShortcutIcon = (iconKey: string) => {
  switch (iconKey) {
    case 'tag':
      return Tag;
    case 'heart':
      return Heart;
    case 'package':
      return Package;
    case 'wallet':
      return Wallet;
    case 'orders':
      return ClipboardList;
    case 'grid':
      return LayoutGrid;
    default:
      return Sparkles;
  }
};

export const CustomerStorefrontHome: React.FC<CustomerStorefrontHomeProps> = ({
  storefront,
  marketingCatalog,
  products,
  categories,
  warehouses,
  availabilityRequests = [],
  currency,
  allowPriceView,
  favoriteIds,
  cartItems,
  selectedUnitsByProd,
  searchQuery,
  onSearchChange,
  onOpenBarcodeScanner,
  onSelectUnit,
  onAddToCart,
  onUpdateCartItemQty,
  onToggleFavorite,
  onRequestAvailability,
  onNavigateTab,
  onOpenCategory,
  onOpenMarketingCollection,
  onOpenMarketingBrand,
  onOpenMarketingOffer,
  resolveOfferForProduct,
}) => {
  const { t, isRtl } = usePreferences();
  const NavChevron = isRtl ? ChevronLeft : ChevronRight;
  const [activeBannerIdx, setActiveBannerIdx] = useState(0);
  const [localSearchQuery, setLocalSearchQuery] = useState('');
  const [quickProduct, setQuickProduct] = useState<Product | null>(null);
  const [quickQty, setQuickQty] = useState(1);
  const [localPreviewOffer, setLocalPreviewOffer] = useState<MarketingOffer | null>(null);
  const touchStartXRef = useRef<number | null>(null);
  const [bannerTick, setBannerTick] = useState(0);
  const [cachedProductMedia, setCachedProductMedia] = useState<Record<string, string>>({});
  const [cachedMarketingMedia, setCachedMarketingMedia] = useState<Record<string, string>>({});
  const [failedImageIds, setFailedImageIds] = useState<Record<string, boolean>>({});
  const [failedBannerIds, setFailedBannerIds] = useState<Record<string, boolean>>({});

  const effectiveSearchQuery = searchQuery !== undefined ? searchQuery : localSearchQuery;
  const setEffectiveSearchQuery = (q: string) => {
    if (onSearchChange) onSearchChange(q);
    else setLocalSearchQuery(q);
  };

  const resolvePromo = (prod: Product, unitName?: string): ResolvedProductPromo => {
    if (resolveOfferForProduct) return resolveOfferForProduct(prod, unitName);
    return resolveActiveStorefrontOffer(prod, unitName, storefront);
  };

  useEffect(() => {
    let active = true;
    getCachedProductImageMap(products).then((map) => {
      if (active && Object.keys(map).length > 0) {
        setCachedProductMedia((prev) => ({ ...prev, ...map }));
      }
    });
    warmProductMediaCache(products, (productId, dataUrl) => {
      if (active) {
        setCachedProductMedia((prev) => ({ ...prev, [productId]: dataUrl }));
      }
    });
    return () => {
      active = false;
    };
  }, [products]);

  const marketingAssetUrls = useMemo(() => {
    const urls: string[] = [];
    for (const b of marketingCatalog?.banners || []) {
      if (b.imageUrl) urls.push(b.imageUrl);
    }
    for (const c of marketingCatalog?.collections || []) {
      if (c.imageUrl) urls.push(c.imageUrl);
    }
    for (const o of marketingCatalog?.offers || []) {
      for (const img of o.images || []) {
        if (img.imageUrl) urls.push(img.imageUrl);
      }
    }
    return urls;
  }, [marketingCatalog]);

  useEffect(() => {
    let active = true;
    if (marketingAssetUrls.length === 0) return;
    getCachedMarketingMediaMap(marketingAssetUrls).then((map) => {
      if (active && Object.keys(map).length > 0) {
        setCachedMarketingMedia((prev) => ({ ...prev, ...map }));
      }
    });
    warmMarketingMediaCache(marketingAssetUrls, (rawUrl, dataUrl) => {
      if (active) {
        setCachedMarketingMedia((prev) => ({ ...prev, [rawUrl]: dataUrl }));
      }
    });
    return () => {
      active = false;
    };
  }, [marketingAssetUrls]);

  const hiddenSet = useMemo(
    () => new Set((storefront.hiddenProductIds || []).map(String)),
    [storefront.hiddenProductIds]
  );

  const visibleProducts = useMemo(
    () => products.filter((p) => p.status === 'active' && !hiddenSet.has(p.id)),
    [products, hiddenSet]
  );

  const activeBanners = useMemo(() => {
    const mktBanners = (marketingCatalog?.banners || [])
      .filter((b) => isStorefrontWindowActive(b) && (b.imageUrl || b.title))
      .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0))
      .map((b) => ({
        id: b.id,
        title: b.title,
        subtitle: b.subtitle,
        imageUrl: b.imageUrl,
        targetType: b.targetType,
        targetId: b.targetId || b.offerId || '',
        offerId: b.offerId || undefined,
        isStatic: Boolean(b.isStatic),
        durationMs: Math.max(1500, Number(b.durationMs || 4500)),
      }));

    if (mktBanners.length > 0) return mktBanners;

    return (storefront.banners || [])
      .filter((b) => isStorefrontWindowActive(b) && (b.imageUrl || b.title))
      .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0))
      .map((b) => ({
        id: b.id,
        title: b.title,
        subtitle: b.subtitle,
        imageUrl: b.imageUrl,
        targetType: b.targetType,
        targetId: b.targetId || '',
        offerId: undefined,
        isStatic: false,
        durationMs: 4500,
      }));
  }, [marketingCatalog?.banners, storefront.banners]);

  useEffect(() => {
    if (activeBannerIdx >= activeBanners.length && activeBanners.length > 0) {
      setActiveBannerIdx(0);
    }
  }, [activeBanners.length, activeBannerIdx]);

  useEffect(() => {
    if (activeBanners.length <= 1) return;
    const currentBanner = activeBanners[activeBannerIdx];
    if (!currentBanner || currentBanner.isStatic) return;
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) return;

    const timer = window.setTimeout(() => {
      setActiveBannerIdx((prev) => (prev + 1) % activeBanners.length);
    }, currentBanner.durationMs || 4500);
    return () => window.clearTimeout(timer);
  }, [activeBanners, activeBannerIdx, bannerTick]);

  const activeShortcuts = useMemo(
    () =>
      (storefront.shortcuts || [])
        .filter((s) => {
          if (s.isActive === false || !s.label) return false;
          if (!allowPriceView && (s.targetId === 'statement' || s.iconKey === 'wallet')) return false;
          return true;
        })
        .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)),
    [storefront.shortcuts, allowPriceView]
  );

  const activeMarketingOffers = useMemo(
    () =>
      (marketingCatalog?.offers || [])
        .filter((o) => o.isActive !== false && o.isPublished !== false && o.status !== 'paused' && o.status !== 'ended')
        .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)),
    [marketingCatalog?.offers]
  );

  const customerTargetedOffers = useMemo(
    () =>
      activeMarketingOffers.filter(
        (o) =>
          (o.targetCustomerIds && o.targetCustomerIds.length > 0) ||
          (o.targetCustomerGroups && o.targetCustomerGroups.length > 0)
      ),
    [activeMarketingOffers]
  );

  const rootMarketingCollections = useMemo(
    () =>
      (marketingCatalog?.collections || [])
        .filter((c) => c.isActive !== false && !c.parentId)
        .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)),
    [marketingCatalog?.collections]
  );

  const offerProductPairs = useMemo(() => {
    const out: Array<{ product: Product; unitName: string; promo: ResolvedProductPromo }> = [];
    for (const prod of visibleProducts) {
      const preferredUnit = selectedUnitsByProd[prod.id] || prod.baseUnit;
      let promo = resolvePromo(prod, preferredUnit);
      let matchedUnit = preferredUnit;
      if (!promo.hasPromo && Array.isArray(prod.units)) {
        for (const u of prod.units) {
          const check = resolvePromo(prod, u.name);
          if (check.hasPromo) {
            promo = check;
            matchedUnit = u.name;
            break;
          }
        }
      }
      if (promo.hasPromo) {
        out.push({ product: prod, unitName: matchedUnit, promo });
      }
    }
    return out;
  }, [visibleProducts, selectedUnitsByProd, storefront, marketingCatalog]);

  const newArrivalsProducts = useMemo(() => {
    const withDate = [...visibleProducts].sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
    return withDate.slice(0, 8);
  }, [visibleProducts]);

  const mostRequestedProducts = useMemo(() => {
    const rankedIds = marketingCatalog?.mostRequestedProductIds || [];
    if (rankedIds.length > 0) {
      const prodMap = new Map(visibleProducts.map((p) => [p.id, p]));
      const ranked = rankedIds.map((id) => prodMap.get(id)).filter(Boolean) as Product[];
      if (ranked.length > 0) return ranked.slice(0, 10);
    }
    return [];
  }, [marketingCatalog?.mostRequestedProductIds, visibleProducts]);

  const featuredProducts = useMemo(() => {
    const idOrder = storefront.featuredProductIds || [];
    if (idOrder.length > 0) {
      const map = new Map(visibleProducts.map((p) => [p.id, p]));
      const ordered = idOrder.map((id) => map.get(id)).filter(Boolean) as Product[];
      if (ordered.length > 0) return ordered;
    }
    return visibleProducts.slice(0, 12);
  }, [visibleProducts, storefront.featuredProductIds]);

  const homeSearchResults = useMemo(() => {
    const q = effectiveSearchQuery.trim().toLowerCase();
    if (!q) return [];
    return visibleProducts.filter((p) => {
      const unitBarcodes = (p.units || []).map((u) => u.barcode || '').join(' ').toLowerCase();
      const unitNames = (p.units || []).map((u) => u.name || '').join(' ').toLowerCase();
      return (
        p.name.toLowerCase().includes(q) ||
        p.code.toLowerCase().includes(q) ||
        (p.barcode && p.barcode.toLowerCase().includes(q)) ||
        (p.baseUnit && p.baseUnit.toLowerCase().includes(q)) ||
        unitNames.includes(q) ||
        (p.brand && p.brand.toLowerCase().includes(q)) ||
        (p.shortDescription && p.shortDescription.toLowerCase().includes(q)) ||
        (p.category && p.category.toLowerCase().includes(q)) ||
        (p.groupName && p.groupName.toLowerCase().includes(q)) ||
        unitBarcodes.includes(q)
      );
    });
  }, [effectiveSearchQuery, visibleProducts]);

  const imageCategoryTiles = useMemo(() => {
    const overrideMap = new Map(
      (storefront.imageCategorySettings || []).map((c) => [c.categoryId, c])
    );
    const activeCats = (categories || []).filter((c) => c.status !== 'suspended');
    const erpTiles = activeCats
      .map((cat, idx) => {
        const ov = overrideMap.get(cat.id);
        if (ov && ov.isVisible === false) return null;
        return {
          id: cat.id,
          name: ov?.displayName?.trim() || cat.name,
          rawCategoryName: cat.name,
          imageUrl: ov?.imageUrl || '',
          sortOrder: ov?.sortOrder ?? idx + 1,
          productIds: undefined as string[] | undefined,
        };
      })
      .filter(Boolean) as Array<{
      id: string;
      name: string;
      rawCategoryName: string;
      imageUrl: string;
      sortOrder: number;
      productIds?: string[];
    }>;

    // Also include active app-only Display Categories
    const displayTiles = (storefront.displayCategories || [])
      .filter((dc) => dc.isActive !== false && dc.name)
      .map((dc, idx) => ({
        id: `disp-${dc.id}`,
        name: dc.name,
        rawCategoryName: dc.name,
        imageUrl: dc.imageUrl || '',
        sortOrder: dc.sortOrder ?? 100 + idx,
        productIds: dc.productIds || [],
      }));

    return [...erpTiles, ...displayTiles].sort((a, b) => a.sortOrder - b.sortOrder);
  }, [categories, storefront.imageCategorySettings, storefront.displayCategories]);

  const isProductInStock = (prod: Product) => isProductAvailableForStorefront(prod, warehouses);

  const getProductUnits = (prod: Product) => {
    const list = [{ name: prod.baseUnit, factor: 1, sellingPrice: prod.sellingPrice }];
    for (const u of prod.units || []) {
      if (u.name && u.name !== prod.baseUnit) {
        list.push({
          name: u.name,
          factor: Number(u.conversionFactor) || 1,
          sellingPrice: Number(u.sellingPrice) || prod.sellingPrice * (Number(u.conversionFactor) || 1),
        });
      }
    }
    return list;
  };

  const handleOpenOffer = (offer: MarketingOffer) => {
    if (onOpenMarketingOffer) {
      onOpenMarketingOffer(offer);
    } else {
      setLocalPreviewOffer(offer);
    }
  };

  const handleNavigationTarget = (targetType?: string, targetId?: string, offerId?: string) => {
    if (!targetType || targetType === 'none') return;
    if (targetType === 'offer') {
      const lookupId = targetId || offerId;
      const found = activeMarketingOffers.find((o) => o.id === lookupId);
      if (found) {
        handleOpenOffer(found);
      } else {
        onNavigateTab('offers');
      }
      return;
    }
    if ((targetType === 'collection' || targetType === 'section') && targetId) {
      if (onOpenMarketingCollection) {
        onOpenMarketingCollection(targetId);
      } else {
        onNavigateTab('categories');
      }
      return;
    }
    if (targetType === 'brand' && targetId) {
      if (onOpenMarketingBrand) {
        onOpenMarketingBrand(targetId);
      } else {
        onNavigateTab('categories');
      }
      return;
    }
    if (targetType === 'offers') {
      onNavigateTab('offers');
      return;
    }
    if (targetType === 'category' && targetId) {
      const matchedCat = categories.find((c) => c.id === targetId || c.name === targetId);
      const matchedDisplay = (storefront.displayCategories || []).find((d) => d.id === targetId || d.name === targetId);
      if (matchedDisplay) {
        onOpenCategory(matchedDisplay.name, matchedDisplay.productIds);
      } else {
        onOpenCategory(matchedCat?.name || targetId);
      }
      return;
    }
    if (targetType === 'product' && targetId) {
      const found = visibleProducts.find((p) => p.id === targetId);
      if (found) {
        setQuickQty(1);
        setQuickProduct(found);
      }
      return;
    }
    if (targetType === 'internal_page') {
      if (targetId === 'favorites') onNavigateTab('favorites');
      else if (targetId === 'categories') onNavigateTab('categories');
      else if (targetId === 'offers') onNavigateTab('offers');
      else if (targetId === 'cart') onNavigateTab('cart');
      else if (targetId === 'orders' || targetId === 'account' || targetId === 'statement') onNavigateTab('more');
      else onNavigateTab('more');
    }
  };

  const renderProductCard = (prod: Product, forcedUnit?: string) => {
    const units = getProductUnits(prod);
    const activeUnit = forcedUnit || selectedUnitsByProd[prod.id] || prod.baseUnit;
    const promo = resolvePromo(prod, activeUnit);
    const available = isProductInStock(prod);
    const isFav = favoriteIds.includes(prod.id);
    const cartEntry = cartItems.find((c) => c.product.id === prod.id && c.unitName === activeUnit);
    const openAvailReq = !available
      ? availabilityRequests.find(
          (r) =>
            r.productId === prod.id &&
            ['new', 'waiting_restock', 'back_in_stock', 'reviewed'].includes(r.status)
        )
      : undefined;

    return (
      <div
        key={`${prod.id}-${activeUnit}`}
        className={`relative bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-1.5 flex flex-col justify-between gap-1 transition-colors ${
          !available ? 'opacity-90' : ''
        }`}
      >
        {/* Promo rectangular corner ribbon + discount percentage */}
        {promo.hasPromo && (
          <div className="absolute top-1.5 start-1.5 z-10 bg-[#C81E1E] text-white text-[10px] font-black px-1.5 py-0.5 rounded shadow-xs awlad-tabular">
            {promo.discountPercent && promo.discountPercent > 0
              ? `-${Math.round(promo.discountPercent)}%`
              : promo.badgeText
              ? t(promo.badgeText)
              : t('عرض', 'Offer')}
          </div>
        )}

        {/* Favorite toggle */}
        <button
          type="button"
          onClick={() => onToggleFavorite(prod.id)}
          aria-label={isFav ? t('إزالة من المفضلة', 'Remove from favorites') : t('إضافة للمفضلة', 'Add to favorites')}
          className={`absolute top-1.5 end-1.5 z-10 w-7 h-7 rounded-md flex items-center justify-center border cursor-pointer transition-colors ${
            isFav
              ? 'bg-red-50 dark:bg-red-950/60 border-red-200 dark:border-red-800 text-[#C81E1E]'
              : 'bg-white/90 dark:bg-[#132544]/95 border-slate-200 dark:border-[#2A436E] text-slate-400 hover:text-red-500'
          }`}
        >
          <Heart className={`w-3.5 h-3.5 ${isFav ? 'fill-current' : ''}`} />
        </button>

        {/* Product Image (fixed aspect, uncropped object-contain, grayscale when unavailable) */}
        <button
          type="button"
          onClick={() => {
            setQuickQty(1);
            setQuickProduct(prod);
          }}
          className="relative w-full aspect-square rounded-lg bg-white dark:bg-[#132544] border border-slate-100 dark:border-[#21375C] flex items-center justify-center overflow-hidden p-1 cursor-pointer"
        >
          {(() => {
            const imgSrc = !failedImageIds[prod.id] ? resolveProductMediaUrl(prod, cachedProductMedia) : '';
            return imgSrc ? (
              <img
                src={imgSrc}
                alt={prod.name}
                className={`w-full h-full object-contain ${!available ? 'grayscale opacity-75' : ''}`}
                loading="lazy"
                onError={() => setFailedImageIds((prev) => ({ ...prev, [prod.id]: true }))}
              />
            ) : (
              <Package className={`w-7 h-7 text-slate-300 dark:text-[#6E89B2] ${!available ? 'opacity-60' : ''}`} />
            );
          })()}
        </button>

        {/* Product Meta */}
        <div className="space-y-1 flex-1 flex flex-col justify-between">
          <div>
            {(prod.brand || prod.category) && (
              <p className="text-[10px] font-bold text-slate-400 dark:text-[#849BBF] truncate">
                {[prod.brand, prod.category].filter(Boolean).join(' · ')}
              </p>
            )}
            <button
              type="button"
              onClick={() => {
                setQuickQty(1);
                setQuickProduct(prod);
              }}
              className="text-start w-full cursor-pointer"
            >
              <h3 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] line-clamp-2 leading-snug min-h-[2rem]">
                {prod.name}
              </h3>
            </button>

            <div className="flex items-center justify-between gap-1 mt-0.5">
              {units.length > 1 ? (
                <select
                  value={activeUnit}
                  onChange={(e) => onSelectUnit(prod.id, e.target.value)}
                  className="text-[10px] font-bold px-1.5 py-0.5 rounded border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] text-slate-700 dark:text-[#DCE6F5] outline-none"
                >
                  {units.map((u) => (
                    <option key={u.name} value={u.name}>
                      {t(u.name)}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="inline-block text-[10px] font-bold px-1.5 py-0.5 rounded border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#132544] text-slate-600 dark:text-[#A9BCD9]">
                  {t(activeUnit)}
                </span>
              )}
              {!available && (
                <span className="text-[10px] font-black text-red-600 dark:text-red-400">
                  {t('غير متوفر حالياً', 'Unavailable')}
                </span>
              )}
            </div>
          </div>

          {allowPriceView ? (
            <div className="pt-0.5 space-y-0.5 awlad-tabular">
              <div className="flex items-baseline flex-wrap gap-1">
                <strong className="text-xs sm:text-sm font-black text-[var(--awlad-royal-700)] dark:text-[#85B8FF]">
                  {formatLocaleNumber(promo.effectivePrice)} {t(currency)}
                </strong>
                {promo.hasPromo && (
                  <span className="text-[10px] font-bold text-slate-400 line-through">
                    {formatLocaleNumber(promo.regularPrice)}
                  </span>
                )}
              </div>
              {promo.hasPromo && promo.badgeText && (
                <p className="text-[10px] font-bold text-[#C81E1E] dark:text-red-300 truncate">
                  {t(promo.badgeText)}
                </p>
              )}
            </div>
          ) : (
            <p className="text-[10px] text-slate-400 pt-0.5">{t('السعر عند الاعتماد', 'Price upon approval')}</p>
          )}

          {!available ? (
            onRequestAvailability ? (
              <button
                type="button"
                disabled={Boolean(openAvailReq)}
                onClick={() => onRequestAvailability(prod)}
                className="w-full h-8 rounded-md bg-amber-600 hover:bg-amber-700 disabled:bg-slate-200 dark:disabled:bg-[#132544] disabled:text-slate-500 dark:disabled:text-[#97AECE] text-white text-[10.5px] font-black flex items-center justify-center gap-1 px-1.5 cursor-pointer transition-colors"
              >
                <span className="truncate">
                  {openAvailReq
                    ? t('تم إرسال طلبك – بانتظار التوفير', 'Requested – Waiting Restock')
                    : t('اطلب نوفرهالك', 'Request Availability')}
                </span>
              </button>
            ) : (
              <button
                type="button"
                disabled
                className="w-full h-8 rounded-md bg-slate-200 dark:bg-[#132544] text-slate-500 dark:text-[#849BBF] text-[11px] font-black flex items-center justify-center"
              >
                {t('غير متوفر حالياً', 'Unavailable')}
              </button>
            )
          ) : cartEntry ? (
            <div className="flex items-center justify-between gap-1 bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E] rounded-lg p-0.5">
              <button
                type="button"
                onClick={() => onUpdateCartItemQty(prod.id, activeUnit, 1)}
                className="w-7 h-7 rounded-md bg-[var(--awlad-royal-700)] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] text-white flex items-center justify-center cursor-pointer"
                aria-label={t('زيادة الكمية', 'Increase quantity')}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <span className="text-xs font-black text-[var(--awlad-navy-950)] dark:text-[#85B8FF] awlad-tabular">
                {formatLocaleNumber(cartEntry.quantity)}
              </span>
              <button
                type="button"
                onClick={() => onUpdateCartItemQty(prod.id, activeUnit, -1)}
                className="w-7 h-7 rounded-md bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#2A436E] text-slate-700 dark:text-[#DCE6F5] flex items-center justify-center cursor-pointer"
                aria-label={t('تقليل الكمية', 'Decrease quantity')}
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={(e) => {
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                onAddToCart(prod, activeUnit, 1, rect);
              }}
              className="w-full h-8 rounded-md bg-[var(--awlad-royal-700)] hover:bg-[var(--awlad-royal-600)] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] text-white text-[11px] font-black flex items-center justify-center gap-1 cursor-pointer transition-colors"
            >
              <ShoppingCart className="w-3.5 h-3.5" />
              <span>{t('إضافة للسلة', 'Add to cart')}</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  const orderedSections = useMemo(() => {
    const defaults = [
      { key: 'banners', title: t('البانرات الإعلانية', 'Promotional Banners'), isVisible: true, sortOrder: 1 },
      { key: 'shortcuts', title: t('اختصاراتك', 'Your Shortcuts'), isVisible: true, sortOrder: 2 },
      { key: 'customer_offers', title: t('عروض مخصصة للعميل', 'Offers For You'), isVisible: true, sortOrder: 3 },
      { key: 'categories', title: t('الأقسام الرئيسية', 'Main Categories'), isVisible: true, sortOrder: 4 },
      { key: 'new_arrivals', title: t('المنتجات الجديدة', 'New Arrivals'), isVisible: true, sortOrder: 5 },
      { key: 'most_requested', title: t('المنتجات الأكثر طلبًا', 'Most Requested'), isVisible: true, sortOrder: 6 },
      { key: 'offers', title: t('العروض والخصومات', 'Offers & Discounts'), isVisible: true, sortOrder: 7 },
      { key: 'featured', title: t('أقسام المنتجات الأخرى', 'Other Products'), isVisible: true, sortOrder: 8 },
    ];
    const base =
      Array.isArray(storefront.sections) && storefront.sections.length > 0
        ? [...storefront.sections]
        : [...defaults];

    const ensureSection = (key: string, title: string, fallbackOrder: number) => {
      if (!base.some((s) => s.key === key)) {
        base.push({ key, title, isVisible: true, sortOrder: fallbackOrder });
      }
    };
    ensureSection('customer_offers', t('عروض مخصصة للعميل', 'Offers For You'), 2.5);
    ensureSection('new_arrivals', storefront.newArrivalsSectionTitle || t('المنتجات الجديدة', 'New Arrivals'), 4.4);
    ensureSection('most_requested', t('المنتجات الأكثر طلبًا', 'Most Requested'), 4.6);

    return base.filter((s) => s.isVisible !== false).sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
  }, [storefront.sections, storefront.newArrivalsSectionTitle, t]);

  const bannerSection = orderedSections.find((s) => s.key === 'banners');
  const postSearchSections = orderedSections.filter((s) => s.key !== 'banners');
  const showSearchBar = Boolean(onSearchChange || searchQuery !== undefined);

  const renderSearchBar = () => (
    <div className="flex items-center gap-1.5 bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] rounded-lg p-1 shadow-2xs">
      <div className="relative flex-1">
        <Search className="w-3.5 h-3.5 text-slate-400 dark:text-[#849BBF] absolute start-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={effectiveSearchQuery}
          onChange={(e) => setEffectiveSearchQuery(e.target.value)}
          placeholder={t('ابحث عن صنف، علامة تجارية أو باركود...', 'Search product, brand, or barcode...')}
          className="w-full h-8 ps-8 pe-7 rounded-md bg-slate-50 dark:bg-[#10203D] border border-transparent dark:border-[#2A436E] text-xs font-bold text-slate-900 dark:text-[#EEF4FC] outline-none focus:ring-2 focus:ring-[#003589]/30 dark:focus:ring-[#3B82F6]/30"
        />
        {effectiveSearchQuery && (
          <button
            type="button"
            onClick={() => setEffectiveSearchQuery('')}
            className="absolute end-1.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-[#DCE6F5] cursor-pointer"
            aria-label={t('مسح البحث', 'Clear search')}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
      {onOpenBarcodeScanner && (
        <button
          type="button"
          onClick={onOpenBarcodeScanner}
          className="h-8 min-w-[34px] px-2 rounded-md bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E] text-[#003589] dark:text-[#85B8FF] flex items-center justify-center cursor-pointer shrink-0"
          title={t('بحث بالباركود', 'Search by barcode')}
          aria-label={t('بحث بالباركود', 'Search by barcode')}
        >
          <Barcode className="w-4 h-4" />
        </button>
      )}
    </div>
  );

  return (
    <div className="space-y-2.5">
      {/* Compact Storefront Brand Identity Header */}
      <div className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] border-b-2 border-b-[#FFB800] shadow-2xs">
        <div className="no-dark-surface h-10 w-10 rounded-md bg-white border border-slate-200 p-0.5 flex items-center justify-center shrink-0">
          <img
            src={OFFICIAL_LOGO_PATH}
            alt={t(COMPANY_NAME_AR, COMPANY_NAME_EN)}
            className="h-full w-full object-contain"
          />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
            <h1 className="text-xs sm:text-sm font-black text-[#011E58] dark:text-[#F3F7FC] truncate">
              {t(COMPANY_FULL_NAME_AR, COMPANY_FULL_NAME_EN)}
            </h1>
            <span className="text-[10.5px] font-bold text-[#003589] dark:text-[#85B8FF] truncate">
              {t(COMPANY_SLOGAN_AR, COMPANY_SLOGAN_EN)}
            </span>
          </div>
          <p className="text-[10px] text-slate-600 dark:text-[#97AECE] font-semibold truncate mt-0.5">
            {t(MARKETING_HIGHLIGHTS_AR.join(' · '), MARKETING_HIGHLIGHTS_EN.join(' · '))}
          </p>
        </div>
      </div>

      {/* 1. Main Animated Banner */}
      {bannerSection && activeBanners.length > 0 && (
        <section key="banners" aria-label={bannerSection.title} className="space-y-1.5">
          <div
            dir="ltr"
            onTouchStart={(e) => {
              touchStartXRef.current = e.touches[0]?.clientX ?? null;
            }}
            onTouchEnd={(e) => {
              if (touchStartXRef.current === null || activeBanners.length <= 1) return;
              const endX = e.changedTouches[0]?.clientX ?? touchStartXRef.current;
              const diff = endX - touchStartXRef.current;
              touchStartXRef.current = null;
              if (Math.abs(diff) > 35) {
                setBannerTick((n) => n + 1);
                setActiveBannerIdx((prev) =>
                  diff < 0
                    ? (prev + 1) % activeBanners.length
                    : (prev - 1 + activeBanners.length) % activeBanners.length
                );
              }
            }}
            className="relative w-full aspect-[16/9] sm:aspect-[16/6] rounded-lg overflow-hidden border border-slate-200 dark:border-[#21375C] bg-[#06183A]"
          >
            <div
              className="flex w-full h-full transition-transform duration-500 ease-out"
              style={{ transform: `translateX(-${activeBannerIdx * 100}%)` }}
            >
              {activeBanners.map((bnr) => {
                const bnrImg =
                  bnr.imageUrl && !failedBannerIds[bnr.id]
                    ? resolveMarketingAssetUrl(bnr.imageUrl, cachedMarketingMedia)
                    : '';
                return (
                  <div
                    key={bnr.id}
                    dir={isRtl ? 'rtl' : 'ltr'}
                    onClick={() =>
                      handleNavigationTarget(bnr.targetType, bnr.targetId, bnr.offerId)
                    }
                    className="relative w-full h-full shrink-0 cursor-pointer flex items-center justify-center bg-[#06183A]"
                  >
                    {bnrImg ? (
                      <img
                        src={bnrImg}
                        alt={bnr.title}
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setFailedBannerIds((prev) => ({ ...prev, [bnr.id]: true }))
                        }
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <div className="w-full h-full flex flex-col justify-center px-4 awlad-brand-gradient text-white">
                        <h2 className="text-base sm:text-lg font-black">{bnr.title}</h2>
                        {bnr.subtitle && (
                          <p className="text-[11px] text-blue-100 mt-0.5">{bnr.subtitle}</p>
                        )}
                      </div>
                    )}

                    {bnrImg && (bnr.title || bnr.subtitle) && (
                      <div className="absolute inset-x-0 bottom-0 p-2 bg-gradient-to-t from-black/75 via-black/35 to-transparent text-white">
                        {bnr.title && <p className="text-xs sm:text-sm font-black line-clamp-1">{bnr.title}</p>}
                        {bnr.subtitle && (
                          <p className="text-[10px] text-white/90 line-clamp-1">{bnr.subtitle}</p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {activeBanners.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setBannerTick((n) => n + 1);
                    setActiveBannerIdx((prev) => (prev - 1 + activeBanners.length) % activeBanners.length);
                  }}
                  aria-label={t('البانر السابق', 'Previous banner')}
                  className="absolute left-1.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded bg-black/45 hover:bg-black/65 text-white flex items-center justify-center cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setBannerTick((n) => n + 1);
                    setActiveBannerIdx((prev) => (prev + 1) % activeBanners.length);
                  }}
                  aria-label={t('البانر التالي', 'Next banner')}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded bg-black/45 hover:bg-black/65 text-white flex items-center justify-center cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </>
            )}
          </div>

          {activeBanners.length > 1 && (
            <div className="flex items-center justify-center gap-1.5">
              {activeBanners.map((b, idx) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => {
                    setBannerTick((n) => n + 1);
                    setActiveBannerIdx(idx);
                  }}
                  aria-label={`${t('بانر', 'Banner')} ${idx + 1}`}
                  className={`h-1.5 rounded transition-all cursor-pointer ${
                    idx === activeBannerIdx
                      ? 'w-5 bg-[var(--awlad-royal-700)] dark:bg-[#60A5FA]'
                      : 'w-2 bg-slate-300 dark:bg-[#2A436E]'
                  }`}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {/* 2. Search Bar (directly beneath Main Banner) */}
      {showSearchBar && renderSearchBar()}

      {/* Search Results when query active */}
      {effectiveSearchQuery.trim().length > 0 ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between px-0.5 text-xs">
            <h2 className="font-black text-slate-900 dark:text-[#F3F7FC]">
              {t('نتائج البحث', 'Search Results')} ({formatLocaleNumber(homeSearchResults.length)})
            </h2>
            <button
              type="button"
              onClick={() => setEffectiveSearchQuery('')}
              className="font-bold text-[#003589] dark:text-[#85B8FF] cursor-pointer"
            >
              {t('إلغاء البحث', 'Clear Search')}
            </button>
          </div>
          {homeSearchResults.length === 0 ? (
            <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-3 text-center text-xs text-slate-500 dark:text-[#97AECE]">
              {t(`لا توجد أصناف مطابقة لبحثك "${effectiveSearchQuery}".`, `No products match "${effectiveSearchQuery}".`)}
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-1.5">
              {homeSearchResults.map((p) => renderProductCard(p))}
            </div>
          )}
        </div>
      ) : (
        postSearchSections.map((sec) => {
          if (sec.key === 'shortcuts') {
            if (activeShortcuts.length === 0) {
              return <FontSizeControls key="shortcuts-font-ctl" />;
            }
            return (
              <section key="shortcuts" aria-label={t('اختصاراتك', 'Your Shortcuts')} className="space-y-1.5">
                <h2 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] px-0.5">
                  {sec.title ? t(sec.title) : t('اختصاراتك', 'Your Shortcuts')}
                </h2>
                <div className="flex items-stretch gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                  {activeShortcuts.map((sc: StorefrontShortcut) => {
                    const Icon = getShortcutIcon(sc.iconKey);
                    return (
                      <button
                        key={sc.id}
                        type="button"
                        onClick={() => handleNavigationTarget(sc.targetType, sc.targetId)}
                        className="min-w-[72px] flex-1 bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] hover:border-[var(--awlad-royal-700)] dark:hover:border-[#3B82F6] rounded-lg p-1.5 flex flex-col items-center justify-center gap-1 text-center cursor-pointer transition-colors"
                      >
                        <div className="w-7 h-7 rounded-md bg-[#EEF3FA] dark:bg-[#172E56] text-[var(--awlad-royal-700)] dark:text-[#85B8FF] flex items-center justify-center">
                          <Icon className="w-4 h-4" />
                        </div>
                        <span className="text-[10px] font-black text-slate-800 dark:text-[#DCE6F5] whitespace-nowrap">
                          {t(sc.label)}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <FontSizeControls />
              </section>
            );
          }

          if (sec.key === 'customer_offers') {
            if (customerTargetedOffers.length === 0) return null;
            return (
              <section key="customer_offers" aria-label={t('عروض مخصصة للعميل', 'Customer Offers')} className="space-y-1.5">
                <div className="flex items-center justify-between px-0.5">
                  <h2 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] flex items-center gap-1">
                    <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                    <span>{t('عروض مخصصة لك', 'Offers Tailored For You')}</span>
                  </h2>
                  <button
                    type="button"
                    onClick={() => onNavigateTab('offers')}
                    className="text-[11px] font-black text-[var(--awlad-royal-700)] dark:text-[#85B8FF] flex items-center gap-0.5 cursor-pointer"
                  >
                    <span>{t('عرض الكل', 'View all')}</span>
                    <NavChevron className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="flex items-stretch gap-2 overflow-x-auto no-scrollbar pb-1">
                  {customerTargetedOffers.map((offer) => {
                    const cover = offer.images?.find((i) => i.isPrimary) || offer.images?.[0];
                    const coverSrc = cover?.imageUrl
                      ? resolveMarketingAssetUrl(cover.imageUrl, cachedMarketingMedia)
                      : '';
                    return (
                      <button
                        key={`cust-offer-${offer.id}`}
                        type="button"
                        onClick={() => handleOpenOffer(offer)}
                        className="min-w-[215px] max-w-[240px] shrink-0 bg-gradient-to-br from-[#EEF3FA] to-white dark:from-[#132544] dark:to-[#0E1C36] rounded-lg border border-[#003589]/30 dark:border-[#3B82F6]/40 overflow-hidden text-start flex flex-col cursor-pointer"
                      >
                        <div className="relative w-full aspect-[16/9] bg-[#06183A] overflow-hidden flex items-center justify-center">
                          {coverSrc ? (
                            <img
                              src={coverSrc}
                              alt={offer.title}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-contain"
                            />
                          ) : (
                            <Tag className="w-6 h-6 text-amber-300" />
                          )}
                          <span className="absolute top-1.5 start-1.5 bg-amber-500 text-slate-950 text-[10px] font-black px-1.5 py-0.5 rounded shadow-xs">
                            {offer.badgeText || t('حصري لك', 'Exclusive')}
                          </span>
                        </div>
                        <div className="p-2 space-y-0.5 flex-1">
                          <h3 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] line-clamp-1">
                            {offer.title}
                          </h3>
                          {offer.description && (
                            <p className="text-[10px] text-slate-600 dark:text-[#A9BCD9] line-clamp-1">
                              {offer.description}
                            </p>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          }

          if (sec.key === 'categories') {
            if (rootMarketingCollections.length === 0 && imageCategoryTiles.length === 0) return null;
            return (
              <section key="categories" aria-label={t('الأقسام الرئيسية', 'Main Categories')} className="space-y-2">
                <div className="flex items-center justify-between px-0.5">
                  <h2 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
                    {t('الأقسام الرئيسية', 'Main Categories')}
                  </h2>
                  <button
                    type="button"
                    onClick={() => onNavigateTab('categories')}
                    className="text-[11px] font-black text-[var(--awlad-royal-700)] dark:text-[#85B8FF] flex items-center gap-0.5 cursor-pointer"
                  >
                    <span>{t('عرض الكل', 'View all')}</span>
                    <NavChevron className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* 3-Column Circular Categories Grid */}
                <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-6">
                  {rootMarketingCollections.map((col) => {
                    const colImg = col.imageUrl
                      ? resolveMarketingAssetUrl(col.imageUrl, cachedMarketingMedia)
                      : '';
                    return (
                      <button
                        key={`col-${col.id}`}
                        type="button"
                        onClick={() => {
                          if (onOpenMarketingCollection) {
                            onOpenMarketingCollection(col.id);
                          } else {
                            onNavigateTab('categories');
                          }
                        }}
                        className="group flex flex-col items-center gap-1.5 text-center cursor-pointer p-1"
                      >
                        <div className="relative w-full aspect-square rounded-full bg-white dark:bg-[#132544] border-2 border-slate-100 dark:border-[#21375C] group-hover:border-[#003589] shadow-xs overflow-hidden flex items-center justify-center transition-colors">
                          {colImg ? (
                            <img
                              src={colImg}
                              alt={col.name}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                              loading="lazy"
                            />
                          ) : (
                            <LayoutGrid className="w-7 h-7 text-[var(--awlad-royal-700)]/65 dark:text-[#85B8FF]" />
                          )}
                        </div>
                        <span className="text-[11px] font-black text-slate-800 dark:text-[#DCE6F5] line-clamp-2 leading-tight min-h-[1.75rem]">
                          {col.name}
                        </span>
                      </button>
                    );
                  })}

                  {imageCategoryTiles
                    .slice(0, Math.max(0, 9 - rootMarketingCollections.length))
                    .map((tile) => (
                      <button
                        key={tile.id}
                        type="button"
                        onClick={() => onOpenCategory(tile.rawCategoryName, tile.productIds)}
                        className="group flex flex-col items-center gap-1.5 text-center cursor-pointer p-1"
                      >
                        <div className="w-full aspect-square rounded-full bg-white dark:bg-[#132544] border-2 border-slate-100 dark:border-[#21375C] group-hover:border-[#003589] shadow-xs overflow-hidden flex items-center justify-center transition-colors">
                          {tile.imageUrl ? (
                            <img
                              src={tile.imageUrl}
                              alt={tile.name}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                              loading="lazy"
                            />
                          ) : (
                            <LayoutGrid className="w-7 h-7 text-[var(--awlad-royal-700)]/65 dark:text-[#85B8FF]" />
                          )}
                        </div>
                        <span className="text-[11px] font-black text-slate-800 dark:text-[#DCE6F5] line-clamp-2 leading-tight min-h-[1.75rem]">
                          {tile.name}
                        </span>
                      </button>
                    ))}
                </div>
              </section>
            );
          }

          if (sec.key === 'new_arrivals') {
            if (newArrivalsProducts.length === 0) return null;
            return (
              <section key="new_arrivals" aria-label={t('المنتجات الجديدة', 'New Arrivals')} className="space-y-1.5">
                <div className="flex items-center justify-between px-0.5">
                  <h2 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] flex items-center gap-1">
                    <Sparkles className="w-3.5 h-3.5 text-[#003589] dark:text-[#85B8FF]" />
                    <span>
                      {storefront.newArrivalsSectionTitle
                        ? t(storefront.newArrivalsSectionTitle)
                        : sec.title
                        ? t(sec.title)
                        : t('المنتجات الجديدة', 'New Arrivals')}
                    </span>
                  </h2>
                  <button
                    type="button"
                    onClick={() => onNavigateTab('categories')}
                    className="text-[11px] font-black text-[var(--awlad-royal-700)] dark:text-[#85B8FF] flex items-center gap-0.5 cursor-pointer"
                  >
                    <span>{t('عرض الكل', 'View all')}</span>
                    <NavChevron className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-1.5">
                  {newArrivalsProducts.map((p) => renderProductCard(p))}
                </div>
              </section>
            );
          }

          if (sec.key === 'most_requested') {
            if (mostRequestedProducts.length === 0) return null;
            return (
              <section key="most_requested" aria-label={t('المنتجات الأكثر طلبًا', 'Most Requested')} className="space-y-1.5">
                <div className="flex items-center justify-between px-0.5">
                  <h2 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] flex items-center gap-1">
                    <Flame className="w-3.5 h-3.5 text-orange-500" />
                    <span>{sec.title ? t(sec.title) : t('المنتجات الأكثر طلبًا', 'Most Requested')}</span>
                  </h2>
                  <button
                    type="button"
                    onClick={() => onNavigateTab('categories')}
                    className="text-[11px] font-black text-[var(--awlad-royal-700)] dark:text-[#85B8FF] flex items-center gap-0.5 cursor-pointer"
                  >
                    <span>{t('عرض الكل', 'View all')}</span>
                    <NavChevron className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-1.5">
                  {mostRequestedProducts.map((p) => renderProductCard(p))}
                </div>
              </section>
            );
          }

          if (sec.key === 'offers') {
            if (activeMarketingOffers.length === 0 && offerProductPairs.length === 0) return null;
            return (
              <section key="offers" aria-label={t('العروض والخصومات', 'Offers & Discounts')} className="space-y-1.5">
                <div className="flex items-center justify-between px-0.5">
                  <h2 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
                    {storefront.offersSectionTitle ? t(storefront.offersSectionTitle) : sec.title ? t(sec.title) : t('العروض والخصومات', 'Offers & Discounts')}
                  </h2>
                  <button
                    type="button"
                    onClick={() => onNavigateTab('offers')}
                    className="text-[11px] font-black text-[var(--awlad-royal-700)] dark:text-[#85B8FF] flex items-center gap-0.5 cursor-pointer"
                  >
                    <span>{t('عرض الكل', 'View all')}</span>
                    <NavChevron className="w-3.5 h-3.5" />
                  </button>
                </div>

                {activeMarketingOffers.length > 0 && (
                  <div className="flex items-stretch gap-2 overflow-x-auto no-scrollbar pb-1">
                    {activeMarketingOffers.slice(0, 8).map((offer) => {
                      const cover = offer.images?.find((i) => i.isPrimary) || offer.images?.[0];
                      const coverSrc = cover?.imageUrl
                        ? resolveMarketingAssetUrl(cover.imageUrl, cachedMarketingMedia)
                        : '';
                      return (
                        <button
                          key={offer.id}
                          type="button"
                          onClick={() => handleOpenOffer(offer)}
                          className="min-w-[205px] max-w-[225px] shrink-0 bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] overflow-hidden text-start flex flex-col cursor-pointer hover:border-[#003589] transition-colors"
                        >
                          <div className="relative w-full aspect-[16/9] bg-[#06183A] overflow-hidden flex items-center justify-center">
                            {coverSrc ? (
                              <img
                                src={coverSrc}
                                alt={offer.title}
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-contain"
                              />
                            ) : (
                              <Tag className="w-6 h-6 text-[#85B8FF]" />
                            )}
                            {offer.badgeText && (
                              <span className="absolute top-1.5 start-1.5 bg-[#C81E1E] text-white text-[10px] font-black px-1.5 py-0.5 rounded shadow-xs">
                                {offer.badgeText}
                              </span>
                            )}
                            {offer.images && offer.images.length > 1 && (
                              <span className="absolute bottom-1.5 end-1.5 bg-black/65 text-white text-[10px] font-black px-1.5 py-0.5 rounded awlad-tabular">
                                {formatLocaleNumber(offer.images.length)} {t('صور', 'imgs')}
                              </span>
                            )}
                          </div>
                          <div className="p-2 space-y-0.5 flex-1">
                            <h3 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] line-clamp-1">
                              {offer.title}
                            </h3>
                            {offer.description && (
                              <p className="text-[10px] text-slate-500 dark:text-[#97AECE] line-clamp-1">
                                {offer.description}
                              </p>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {offerProductPairs.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-1.5">
                    {offerProductPairs.slice(0, 6).map(({ product, unitName }) => renderProductCard(product, unitName))}
                  </div>
                )}
              </section>
            );
          }

          if (sec.key === 'featured') {
            if (featuredProducts.length === 0) return null;
            return (
              <section key="featured" aria-label={t('أقسام المنتجات الأخرى', 'Other Product Sections')} className="space-y-1.5">
                <div className="flex items-center justify-between px-0.5">
                  <h2 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
                    {storefront.featuredSectionTitle ? t(storefront.featuredSectionTitle) : sec.title ? t(sec.title) : t('أقسام المنتجات الأخرى', 'Other Products')}
                  </h2>
                  <button
                    type="button"
                    onClick={() => onNavigateTab('categories')}
                    className="text-[11px] font-black text-[var(--awlad-royal-700)] dark:text-[#85B8FF] flex items-center gap-0.5 cursor-pointer"
                  >
                    <span>{t('تصفح الكل', 'Browse all')}</span>
                    <NavChevron className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-1.5">
                  {featuredProducts.map((p) => renderProductCard(p))}
                </div>
              </section>
            );
          }

          return null;
        })
      )}

      {/* Quick Product Detail Sheet */}
      {quickProduct && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-3">
          <div className="bg-white dark:bg-[#0E1C36] w-full sm:max-w-md rounded-t-xl sm:rounded-lg border border-slate-200 dark:border-[#21375C] p-2.5 space-y-2 shadow-xl pb-safe">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-xs sm:text-sm font-black text-slate-900 dark:text-[#F3F7FC]">{quickProduct.name}</h3>
                <p className="text-[11px] text-slate-500 dark:text-[#97AECE]">
                  {[quickProduct.brand, quickProduct.groupName, quickProduct.category, quickProduct.code].filter(Boolean).join(' · ')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setQuickProduct(null)}
                className="p-1 rounded-md bg-slate-100 dark:bg-[#132544] text-slate-600 dark:text-[#DCE6F5] cursor-pointer"
                aria-label={t('إغلاق', 'Close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {quickProduct.shortDescription && (
              <p className="text-[11px] text-slate-600 dark:text-[#A9BCD9] leading-relaxed">
                {quickProduct.shortDescription}
              </p>
            )}

            {(() => {
              const quickAvail = isProductInStock(quickProduct);
              return (
                <div className="w-full h-44 rounded-lg bg-white dark:bg-[#132544] border border-slate-100 dark:border-[#21375C] flex items-center justify-center overflow-hidden p-1">
                  {(() => {
                    const imgSrc = !failedImageIds[quickProduct.id] ? resolveProductMediaUrl(quickProduct, cachedProductMedia) : '';
                    return imgSrc ? (
                      <img
                        src={imgSrc}
                        alt={quickProduct.name}
                        className={`w-full h-full object-contain ${!quickAvail ? 'grayscale opacity-75' : ''}`}
                        onError={() => setFailedImageIds((prev) => ({ ...prev, [quickProduct.id]: true }))}
                      />
                    ) : (
                      <Package className="w-10 h-10 text-slate-300 dark:text-[#6E89B2]" />
                    );
                  })()}
                </div>
              );
            })()}

            {(() => {
              const units = getProductUnits(quickProduct);
              const unitName = selectedUnitsByProd[quickProduct.id] || quickProduct.baseUnit;
              const promo = resolvePromo(quickProduct, unitName);
              const available = isProductInStock(quickProduct);
              const openQuickReq = !available
                ? availabilityRequests.find(
                    (r) =>
                      r.productId === quickProduct.id &&
                      ['new', 'waiting_restock', 'back_in_stock', 'reviewed'].includes(r.status)
                  )
                : undefined;
              return (
                <div className="space-y-2">
                  {!available && (
                    <div className="px-2.5 py-1 rounded bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-red-700 dark:text-red-300 text-xs font-black text-center">
                      {t('غير متوفر حالياً بالمخزون', 'Currently unavailable in stock')}
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2">
                    <select
                      value={unitName}
                      onChange={(e) => onSelectUnit(quickProduct.id, e.target.value)}
                      className="h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] text-xs font-bold text-slate-900 dark:text-[#DCE6F5]"
                    >
                      {units.map((u) => (
                        <option key={u.name} value={u.name}>
                          {t(u.name)}
                        </option>
                      ))}
                    </select>
                    {allowPriceView && (
                      <div className="text-end awlad-tabular">
                        <strong className="text-sm font-black text-[var(--awlad-royal-700)] dark:text-[#85B8FF]">
                          {formatLocaleNumber(promo.effectivePrice)} {t(currency)}
                        </strong>
                        {promo.hasPromo && (
                          <span className="block text-[11px] text-slate-400 line-through">
                            {formatLocaleNumber(promo.regularPrice)} {t(currency)}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {allowPriceView && quickProduct.wholesaleTiers && quickProduct.wholesaleTiers.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                      {quickProduct.wholesaleTiers.map((tier, idx) => (
                        <span
                          key={`${tier.name}-${idx}`}
                          className="text-[10px] font-bold px-2 py-0.5 rounded bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E] text-[#011E58] dark:text-[#85B8FF] awlad-tabular"
                        >
                          {tier.name}: {formatLocaleNumber(tier.price)} {t(currency)}
                        </span>
                      ))}
                    </div>
                  )}

                  {available ? (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-600 dark:text-[#A9BCD9]">{t('الكمية:', 'Quantity:')}</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setQuickQty((q) => q + 1)}
                            className="w-8 h-8 rounded-md bg-slate-100 dark:bg-[#132544] border border-transparent dark:border-[#21375C] text-slate-800 dark:text-[#DCE6F5] font-black flex items-center justify-center cursor-pointer"
                          >
                            <Plus className="w-4 h-4" />
                          </button>
                          <span className="w-9 text-center text-sm font-black text-slate-900 dark:text-[#F3F7FC] awlad-tabular">{formatLocaleNumber(quickQty)}</span>
                          <button
                            type="button"
                            onClick={() => setQuickQty((q) => Math.max(1, q - 1))}
                            className="w-8 h-8 rounded-md bg-slate-100 dark:bg-[#132544] border border-transparent dark:border-[#21375C] text-slate-800 dark:text-[#DCE6F5] font-black flex items-center justify-center cursor-pointer"
                          >
                            <Minus className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                          onAddToCart(quickProduct, unitName, quickQty, rect);
                          setQuickProduct(null);
                        }}
                        className="w-full h-9 rounded-lg bg-[var(--awlad-royal-700)] hover:bg-[var(--awlad-royal-600)] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] text-white text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Check className="w-4 h-4" />
                        <span>{t('إضافة الكمية للسلة', 'Add quantity to cart')}</span>
                      </button>
                    </>
                  ) : onRequestAvailability ? (
                    <button
                      type="button"
                      disabled={Boolean(openQuickReq)}
                      onClick={() => {
                        const targetProd = quickProduct;
                        setQuickProduct(null);
                        onRequestAvailability(targetProd);
                      }}
                      className="w-full h-9 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:bg-slate-200 dark:disabled:bg-[#132544] disabled:text-slate-500 dark:disabled:text-[#97AECE] text-white text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <span>
                        {openQuickReq
                          ? t('تم إرسال طلبك – بانتظار التوفير', 'Requested – Waiting Restock')
                          : t('اطلب نوفرهالك', 'Request Availability')}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled
                      className="w-full h-9 rounded-lg bg-slate-300 dark:bg-[#132544] dark:text-[#849BBF] text-slate-600 text-xs font-black flex items-center justify-center"
                    >
                      <span>{t('غير متوفر حالياً', 'Currently unavailable')}</span>
                    </button>
                  )}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {localPreviewOffer && (
        <MarketingOfferDetailModal
          offer={localPreviewOffer}
          products={products}
          warehouses={warehouses}
          availabilityRequests={availabilityRequests}
          currency={currency}
          allowPriceView={allowPriceView}
          cachedMarketingMedia={cachedMarketingMedia}
          cachedProductMedia={cachedProductMedia}
          resolvePromo={resolvePromo}
          onAddToCart={onAddToCart}
          onRequestAvailability={onRequestAvailability}
          onOpenCollection={onOpenMarketingCollection}
          onClose={() => setLocalPreviewOffer(null)}
        />
      )}
    </div>
  );
};
