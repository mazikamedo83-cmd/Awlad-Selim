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
  Megaphone,
  Gift,
  TrendingUp,
  Store,
} from 'lucide-react';
import {
  Product,
  ProductCategory,
  ProductGroup,
  StorefrontConfig,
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
  clearTaxonomyMediaFailures,
  getCachedMarketingMediaMap,
  getCachedProductImageMap,
  getCachedTaxonomyImageMap,
  resolveMarketingAssetUrl,
  resolveProductMediaUrl,
  TaxonomyMediaItem,
  warmMarketingMediaCache,
  warmProductMediaCache,
  warmTaxonomyMediaCache,
} from '../../../services/mediaCache';
import { ResilientImage } from '../../common/ResilientImage';
import { MarketingOfferDetailModal } from './MarketingOfferDetailModal';
import { FontSizeControls } from '../../common/FontSizeControls';
import { resolveProductOriginFromElement } from '../../../utils/flyingCartAnimation';
import {
  OFFICIAL_LOGO_PATH,
  COMPANY_NAME_AR,
  COMPANY_NAME_EN,
  COMPANY_FULL_NAME_AR,
  COMPANY_FULL_NAME_EN,
  COMPANY_SLOGAN_AR,
  COMPANY_SLOGAN_EN,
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
  productGroups?: ProductGroup[];
  categories: ProductCategory[];
  warehouses?: Warehouse[];
  availabilityRequests?: StockAvailabilityRequest[];
  currency: string;
  allowPriceView: boolean;
  favoriteIds: string[];
  cartItems: CustomerCartItem[];
  selectedUnitsByProd: Record<string, string>;
  searchQuery?: string;
  hideHeaderBrandIdentity?: boolean;
  hideInlineSearch?: boolean;
  onSearchChange?: (query: string) => void;
  onOpenBarcodeScanner?: () => void;
  onSelectUnit: (productId: string, unitName: string) => void;
  onAddToCart: (product: Product, unitName?: string, qty?: number, originRect?: DOMRect | null, imageUrl?: string) => void;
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

export const CustomerStorefrontHome: React.FC<CustomerStorefrontHomeProps> = ({
  storefront,
  marketingCatalog,
  products,
  productGroups = [],
  categories,
  warehouses,
  availabilityRequests = [],
  currency,
  allowPriceView,
  favoriteIds,
  cartItems,
  selectedUnitsByProd,
  searchQuery,
  hideHeaderBrandIdentity = false,
  hideInlineSearch = false,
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
  const [cachedTaxonomyMedia, setCachedTaxonomyMedia] = useState<Record<string, string>>({});
  const [failedImageIds, setFailedImageIds] = useState<Record<string, boolean>>({});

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
    setFailedImageIds({});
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

  useEffect(() => {
    clearTaxonomyMediaFailures();
  }, [categories, productGroups, marketingCatalog?.version, storefront?.version]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => {
      setFailedImageIds({});
      clearTaxonomyMediaFailures();
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, []);

  const taxonomyMediaItems = useMemo<TaxonomyMediaItem[]>(() => {
    const items: TaxonomyMediaItem[] = [];
    for (const g of productGroups || []) {
      if (g?.id && g.image) {
        items.push({ kind: 'group', id: g.id, rawUrl: g.image });
      }
    }
    const overrideMap = new Map(
      (storefront.imageCategorySettings || []).map((s) => [s.categoryId, s])
    );
    for (const cat of categories || []) {
      if (!cat?.id) continue;
      const ov = overrideMap.get(cat.id);
      const url = ov?.imageUrl || cat.image || '';
      if (url) {
        items.push({ kind: 'category', id: cat.id, rawUrl: url });
      }
    }
    for (const dc of storefront.displayCategories || []) {
      if (dc?.id && dc.imageUrl) {
        items.push({ kind: 'display', id: dc.id, rawUrl: dc.imageUrl });
      }
    }
    return items;
  }, [productGroups, categories, storefront.imageCategorySettings, storefront.displayCategories]);

  useEffect(() => {
    if (taxonomyMediaItems.length === 0) return;
    const controller = new AbortController();
    let active = true;
    getCachedTaxonomyImageMap(taxonomyMediaItems).then((map) => {
      if (active && Object.keys(map).length > 0) {
        setCachedTaxonomyMedia((prev) => ({ ...prev, ...map }));
      }
    });
    void warmTaxonomyMediaCache(
      taxonomyMediaItems,
      (mapKey, dataUrl) => {
        if (active) {
          setCachedTaxonomyMedia((prev) => (prev[mapKey] === dataUrl ? prev : { ...prev, [mapKey]: dataUrl }));
        }
      },
      { signal: controller.signal }
    );
    return () => {
      active = false;
      controller.abort();
    };
  }, [taxonomyMediaItems]);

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
    if (marketingAssetUrls.length === 0) return;
    const controller = new AbortController();
    let active = true;
    getCachedMarketingMediaMap(marketingAssetUrls).then((map) => {
      if (active && Object.keys(map).length > 0) {
        setCachedMarketingMedia((prev) => ({ ...prev, ...map }));
      }
    });
    void warmMarketingMediaCache(
      marketingAssetUrls,
      (rawUrl, dataUrl) => {
        if (active) {
          setCachedMarketingMedia((prev) => (prev[rawUrl] === dataUrl ? prev : { ...prev, [rawUrl]: dataUrl }));
        }
      },
      { signal: controller.signal }
    );
    return () => {
      active = false;
      controller.abort();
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

  const { heroBanners, midBanner } = useMemo(() => {
    const allMkt = (marketingCatalog?.banners || [])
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
        placement: b.placement || 'hero',
        badgeText: b.badgeText || '',
        ctaText: b.ctaText || '',
        isStatic: Boolean(b.isStatic),
        durationMs: Math.max(1500, Number(b.durationMs || 4500)),
      }));

    const mktHeroes = allMkt.filter(
      (b) => b.placement !== 'home_mid' && b.placement !== 'mid' && b.placement !== 'secondary' && b.placement !== 'deals_top'
    );
    const mktMid =
      allMkt.find((b) => b.placement === 'home_mid' || b.placement === 'mid' || b.placement === 'secondary') || null;

    if (mktHeroes.length > 0 || mktMid) {
      return { heroBanners: mktHeroes, midBanner: mktMid };
    }

    const fallbackHeroes = (storefront.banners || [])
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
        placement: 'hero',
        badgeText: '',
        ctaText: '',
        isStatic: false,
        durationMs: 4500,
      }));
    return { heroBanners: fallbackHeroes, midBanner: null };
  }, [marketingCatalog?.banners, storefront.banners]);

  useEffect(() => {
    if (activeBannerIdx >= heroBanners.length && heroBanners.length > 0) {
      setActiveBannerIdx(0);
    }
  }, [heroBanners.length, activeBannerIdx]);

  useEffect(() => {
    if (heroBanners.length <= 1) return;
    const currentBanner = heroBanners[activeBannerIdx];
    if (!currentBanner || currentBanner.isStatic) return;
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) return;

    const timer = window.setTimeout(() => {
      setActiveBannerIdx((prev) => (prev + 1) % heroBanners.length);
    }, currentBanner.durationMs || 4500);
    return () => window.clearTimeout(timer);
  }, [heroBanners, activeBannerIdx, bannerTick]);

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
          Boolean(o.isTargetedForCustomer) ||
          (o.targetCustomerIds && o.targetCustomerIds.length > 0) ||
          (o.targetCustomerGroups && o.targetCustomerGroups.length > 0)
      ),
    [activeMarketingOffers]
  );

  const featuredBundleOrCartOffer = useMemo(
    () =>
      activeMarketingOffers.find((o) => o.offerType === 'bundle' || o.offerType === 'cart_total') ||
      activeMarketingOffers[0] ||
      null,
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
    return withDate.slice(0, 10);
  }, [visibleProducts]);

  // Real Stage 4 Best Sellers strictly from confirmed sales invoices minus returns
  const bestSellerProducts = useMemo(() => {
    const rankedIds = marketingCatalog?.bestSellerProductIds || [];
    if (rankedIds.length > 0) {
      const prodMap = new Map(visibleProducts.map((p) => [p.id, p]));
      return rankedIds.map((id) => prodMap.get(id)).filter(Boolean).slice(0, 10) as Product[];
    }
    return [];
  }, [marketingCatalog?.bestSellerProductIds, visibleProducts]);

  const mostRequestedProducts = useMemo(() => {
    const rankedIds = marketingCatalog?.mostRequestedProductIds || [];
    if (rankedIds.length > 0) {
      const prodMap = new Map(visibleProducts.map((p) => [p.id, p]));
      const ranked = rankedIds.map((id) => prodMap.get(id)).filter(Boolean) as Product[];
      if (ranked.length > 0) return ranked.slice(0, 10);
    }
    return [];
  }, [marketingCatalog?.mostRequestedProductIds, visibleProducts]);

  const fastestGrowingProducts = useMemo(() => {
    const rankedIds = marketingCatalog?.fastestGrowingProductIds || [];
    if (rankedIds.length > 0) {
      const prodMap = new Map(visibleProducts.map((p) => [p.id, p]));
      return rankedIds.map((id) => prodMap.get(id)).filter(Boolean).slice(0, 8) as Product[];
    }
    return [];
  }, [marketingCatalog?.fastestGrowingProductIds, visibleProducts]);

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
          imageUrl: ov?.imageUrl || cat.image || '',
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
      else if (targetId === 'orders' || targetId === 'account' || targetId === 'statement') onNavigateTab('account');
      else onNavigateTab('account');
    }
  };

  const renderSectionHeader = ({
    title,
    icon,
    ctaLabel,
    onCta,
  }: {
    title: string;
    icon?: React.ReactNode;
    ctaLabel?: string;
    onCta?: () => void;
  }) => (
    <div className="flex items-center justify-between gap-2 px-0.5">
      <div className="flex items-center gap-2 min-w-0">
        <span className="w-1.5 h-5 rounded-full bg-[#E8B838] shrink-0" aria-hidden="true" />
        <h2 className="text-sm sm:text-base font-black text-[#0B224C] dark:text-[#F3F7FC] flex items-center gap-1.5 truncate">
          {icon}
          <span className="truncate">{title}</span>
        </h2>
      </div>
      {ctaLabel && onCta && (
        <button
          type="button"
          onClick={onCta}
          className="h-7 px-3 rounded-full bg-[#0B224C]/8 hover:bg-[#0B224C]/15 dark:bg-[#132544] dark:hover:bg-[#1A3461] text-[#0B224C] dark:text-[#E8B838] text-[11px] font-black inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
        >
          <span>{ctaLabel}</span>
          <NavChevron className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );

  const renderProductCard = (
    prod: Product,
    options?: { forcedUnit?: string; topTagText?: string; compact?: boolean }
  ) => {
    const forcedUnit = options?.forcedUnit;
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

    const topBadgeLabel = promo.hasPromo
      ? promo.discountPercent && promo.discountPercent > 0
        ? `-${Math.round(promo.discountPercent)}%`
        : promo.badgeText
        ? t(promo.badgeText)
        : t('عرض', 'Offer')
      : options?.topTagText || '';

    return (
      <div
        key={`${prod.id}-${activeUnit}-${options?.topTagText || 'std'}`}
        data-product-card="true"
        className={`relative bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200/80 dark:border-[#21375C] p-2.5 flex flex-col justify-between gap-2 shadow-2xs hover:shadow-md hover:border-[#0B3C91]/40 transition-all ${
          !available ? 'opacity-90' : ''
        }`}
      >
        {/* Top Tag Pill (Best Seller / Discount Ribbon) */}
        {topBadgeLabel && (
          <div className="absolute top-2 start-2 z-10 bg-[#E02424] text-white text-[10px] font-black px-2 py-0.5 rounded-full shadow-xs awlad-tabular">
            {topBadgeLabel}
          </div>
        )}

        {/* Favorite Heart Toggle */}
        <button
          type="button"
          onClick={() => onToggleFavorite(prod.id)}
          aria-label={isFav ? t('إزالة من المفضلة', 'Remove from favorites') : t('إضافة للمفضلة', 'Add to favorites')}
          className={`absolute top-2 end-2 z-10 w-7 h-7 rounded-full flex items-center justify-center border cursor-pointer transition-colors ${
            isFav
              ? 'bg-red-50 dark:bg-red-950/60 border-red-200 dark:border-red-800 text-[#E02424]'
              : 'bg-white/95 dark:bg-[#132544]/95 border-slate-200 dark:border-[#2A436E] text-slate-400 hover:text-[#E02424]'
          }`}
        >
          <Heart className={`w-3.5 h-3.5 ${isFav ? 'fill-current' : ''}`} />
        </button>

        {/* Clean Uncropped Product Image */}
        <button
          type="button"
          onClick={() => {
            setQuickQty(1);
            setQuickProduct(prod);
          }}
          className="relative w-full aspect-square rounded-xl bg-[#F8FAFF] dark:bg-[#132544] border border-slate-100 dark:border-[#21375C] flex items-center justify-center overflow-hidden p-2 cursor-pointer"
        >
          {(() => {
            const imgSrc = !failedImageIds[prod.id] ? resolveProductMediaUrl(prod, cachedProductMedia) : '';
            return imgSrc ? (
              <img
                src={imgSrc}
                alt={prod.name}
                data-product-image="true"
                className={`w-full h-full object-contain ${!available ? 'grayscale opacity-75' : ''}`}
                loading="lazy"
                onError={() => setFailedImageIds((prev) => ({ ...prev, [prod.id]: true }))}
              />
            ) : (
              <Package className={`w-8 h-8 text-slate-300 dark:text-[#6E89B2] ${!available ? 'opacity-60' : ''}`} />
            );
          })()}
        </button>

        {/* Product Details & Price */}
        <div className="space-y-1.5 flex-1 flex flex-col justify-between">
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
              <h3 className="text-xs font-black text-[#0B2A6B] dark:text-[#F3F7FC] line-clamp-2 leading-snug min-h-[2.1rem]">
                {prod.name}
              </h3>
            </button>

            <div className="flex items-center justify-between gap-1 mt-1">
              {units.length > 1 ? (
                <select
                  value={activeUnit}
                  onChange={(e) => onSelectUnit(prod.id, e.target.value)}
                  className="text-[10px] font-bold px-2 py-0.5 rounded-full border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] text-slate-700 dark:text-[#DCE6F5] outline-none"
                >
                  {units.map((u) => (
                    <option key={u.name} value={u.name}>
                      {t(u.name)}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="inline-block text-[10px] font-bold px-2 py-0.5 rounded-full border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#132544] text-slate-600 dark:text-[#A9BCD9]">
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
              <div className="flex items-baseline flex-wrap gap-1.5">
                <strong
                  className={`text-sm font-black ${
                    promo.hasPromo || options?.topTagText
                      ? 'text-[#D61F26] dark:text-[#FF8A8A]'
                      : 'text-[#0B3C91] dark:text-[#85B8FF]'
                  }`}
                >
                  {promo.effectivePrice.toFixed(2)} {t(currency)}
                </strong>
                {promo.hasPromo && (
                  <span className="text-[10px] font-bold text-slate-400 line-through">
                    {promo.regularPrice.toFixed(2)}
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

          {/* Action Pill CTA */}
          {!available ? (
            onRequestAvailability ? (
              <button
                type="button"
                disabled={Boolean(openAvailReq)}
                onClick={() => onRequestAvailability(prod)}
                className="w-full h-9 rounded-full bg-amber-600 hover:bg-amber-700 disabled:bg-slate-200 dark:disabled:bg-[#132544] disabled:text-slate-500 dark:disabled:text-[#97AECE] text-white text-[11px] font-black flex items-center justify-center gap-1 px-2 cursor-pointer transition-colors"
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
                className="w-full h-9 rounded-full bg-slate-200 dark:bg-[#132544] text-slate-500 dark:text-[#849BBF] text-[11px] font-black flex items-center justify-center"
              >
                {t('غير متوفر حالياً', 'Unavailable')}
              </button>
            )
          ) : cartEntry ? (
            <div className="flex items-center justify-between gap-1 bg-[#F3F5F8] dark:bg-[#132544] border border-[#0B224C]/20 dark:border-[#2A436E] rounded-full p-1">
              <button
                type="button"
                onClick={() => onUpdateCartItemQty(prod.id, activeUnit, 1)}
                className="w-7 h-7 rounded-full bg-[#0B224C] hover:bg-[#102A5C] text-[#E8B838] flex items-center justify-center cursor-pointer"
                aria-label={t('زيادة الكمية', 'Increase quantity')}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <span className="text-xs font-black text-[#0B224C] dark:text-[#E8B838] awlad-tabular">
                {formatLocaleNumber(cartEntry.quantity)}
              </span>
              <button
                type="button"
                onClick={() => onUpdateCartItemQty(prod.id, activeUnit, -1)}
                className="w-7 h-7 rounded-full bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#2A436E] text-[#0B224C] dark:text-[#DCE6F5] flex items-center justify-center cursor-pointer"
                aria-label={t('تقليل الكمية', 'Decrease quantity')}
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={(e) => {
                const fallbackImg = !failedImageIds[prod.id]
                  ? resolveProductMediaUrl(prod, cachedProductMedia)
                  : '';
                const origin = resolveProductOriginFromElement(e.currentTarget, fallbackImg);
                onAddToCart(prod, activeUnit, 1, origin.rect, origin.imageUrl);
              }}
              className="w-full h-9 rounded-full bg-[#E8B838] hover:bg-[#D9A426] active:scale-[0.96] text-[#0B224C] text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer transition-all shadow-2xs"
            >
              <ShoppingCart className="w-3.5 h-3.5" />
              <span>{t('أضف للسلة', 'Add to cart')}</span>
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
      { key: 'categories', title: t('تسوق حسب القسم', 'Shop by Category'), isVisible: true, sortOrder: 3 },
      { key: 'most_requested', title: t('الأكثر مبيعاً', 'Best Sellers'), isVisible: true, sortOrder: 4 },
      { key: 'new_arrivals', title: t('وصل حديثاً', 'New Arrivals'), isVisible: true, sortOrder: 5 },
      { key: 'customer_offers', title: t('عروض مخصصة لك', 'Offers For You'), isVisible: true, sortOrder: 6 },
      { key: 'offers', title: t('العروض المميزة', 'Featured Offers'), isVisible: true, sortOrder: 7 },
      { key: 'featured', title: t('تصفح المزيد من الأصناف', 'Browse More Products'), isVisible: true, sortOrder: 8 },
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
    ensureSection('categories', t('تسوق حسب القسم', 'Shop by Category'), 3);
    ensureSection('most_requested', t('الأكثر مبيعاً', 'Best Sellers'), 4);
    ensureSection('new_arrivals', storefront.newArrivalsSectionTitle || t('وصل حديثاً', 'New Arrivals'), 5);
    ensureSection('customer_offers', t('عروض مخصصة لك', 'Offers For You'), 6);
    ensureSection('offers', t('العروض المميزة', 'Featured Offers'), 7);

    return base.filter((s) => s.isVisible !== false).sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
  }, [storefront.sections, storefront.newArrivalsSectionTitle, t]);

  const bannerSection = orderedSections.find((s) => s.key === 'banners');
  const postSearchSections = orderedSections.filter((s) => s.key !== 'banners');
  const showInlineSearchBar = !hideInlineSearch && Boolean(onSearchChange || searchQuery !== undefined);

  const renderSearchBar = () => (
    <div className="flex items-center gap-1.5 bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] rounded-full p-1.5 shadow-sm">
      <div className="relative flex-1">
        <Search className="w-4 h-4 text-slate-400 dark:text-[#849BBF] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={effectiveSearchQuery}
          onChange={(e) => setEffectiveSearchQuery(e.target.value)}
          placeholder={t('ابحث عن صنف أو شركة أو منتج...', 'Search for item, brand, or product...')}
          className="w-full h-9 ps-9 pe-8 rounded-full bg-slate-50/70 dark:bg-[#10203D] text-xs font-bold text-slate-900 dark:text-[#EEF4FC] outline-none"
        />
        {effectiveSearchQuery && (
          <button
            type="button"
            onClick={() => setEffectiveSearchQuery('')}
            className="absolute end-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-[#DCE6F5] cursor-pointer"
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
          className="h-9 min-w-[38px] px-2.5 rounded-full bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E] text-[#0B3C91] dark:text-[#85B8FF] flex items-center justify-center cursor-pointer shrink-0"
          title={t('بحث بالباركود', 'Search by barcode')}
          aria-label={t('بحث بالباركود', 'Search by barcode')}
        >
          <Barcode className="w-4 h-4" />
        </button>
      )}
    </div>
  );

  // Mid-banner resolver (strictly real home_mid banner OR real featured active offer)
  const renderMidBannerSlot = () => {
    if (midBanner) {
      const mImg = String(midBanner.imageUrl || '').trim();
      return (
        <div
          key="mid-banner-slot"
          onClick={() => handleNavigationTarget(midBanner.targetType, midBanner.targetId, midBanner.offerId)}
          className="relative w-full rounded-2xl overflow-hidden shadow-md cursor-pointer bg-gradient-to-l from-[#FFD600] via-[#FFEA59] to-[#F59E0B] border border-amber-300 dark:border-amber-600/40"
        >
          {mImg ? (
            <div className="relative aspect-[21/7] sm:aspect-[24/6] bg-[#06183A]">
              <ResilientImage
                rawUrl={midBanner.imageUrl}
                cacheKind="marketing"
                cachedMap={cachedMarketingMedia}
                alt={midBanner.title}
                className="w-full h-full object-cover"
                fallback={<div className="w-full h-full bg-gradient-to-l from-[#0B3C91] via-[#124EB8] to-[#082B6B]" />}
              />
              {(midBanner.title || midBanner.ctaText) && (
                <div className="absolute inset-0 bg-gradient-to-l from-black/70 via-black/30 to-transparent flex items-center justify-between p-4 text-white">
                  <div className="space-y-1 max-w-[70%]">
                    {midBanner.badgeText && (
                      <span className="inline-block px-2.5 py-0.5 rounded-full bg-[#E02424] text-white text-[10px] font-black">
                        {midBanner.badgeText}
                      </span>
                    )}
                    <h3 className="text-sm sm:text-lg font-black">{midBanner.title}</h3>
                    {midBanner.subtitle && <p className="text-[11px] sm:text-xs text-white/90 line-clamp-1">{midBanner.subtitle}</p>}
                  </div>
                  <span className="h-8 px-3.5 rounded-full bg-[#0B2A6B] text-white text-xs font-black inline-flex items-center gap-1 shrink-0">
                    <span>{midBanner.ctaText || t('اطلب الآن', 'Order Now')}</span>
                    <NavChevron className="w-3.5 h-3.5" />
                  </span>
                </div>
              )}
            </div>
          ) : (
            <div className="p-4 sm:px-6 flex flex-wrap items-center justify-between gap-3 text-[#0B2A6B]">
              <div className="space-y-1">
                {midBanner.badgeText && (
                  <span className="inline-block px-2.5 py-0.5 rounded-full bg-[#E02424] text-white text-[10px] font-black">
                    {midBanner.badgeText}
                  </span>
                )}
                <h3 className="text-base sm:text-lg font-black">{midBanner.title}</h3>
                {midBanner.subtitle && <p className="text-xs font-bold text-[#0B2A6B]/80">{midBanner.subtitle}</p>}
              </div>
              <span className="h-9 px-4 rounded-full bg-[#0B2A6B] text-white text-xs font-black inline-flex items-center gap-1 shadow-sm">
                <span>{midBanner.ctaText || t('اطلب الآن', 'Order Now')}</span>
                <NavChevron className="w-3.5 h-3.5" />
              </span>
            </div>
          )}
        </div>
      );
    }

    if (featuredBundleOrCartOffer) {
      const off = featuredBundleOrCartOffer;
      const offerCover = off.images?.find((i) => i.isPrimary) || off.images?.[0];
      const offerCoverUrl = offerCover?.imageUrl
        ? resolveMarketingAssetUrl(offerCover.imageUrl, cachedMarketingMedia)
        : '';
      return (
        <button
          key={`mid-offer-${off.id}`}
          type="button"
          onClick={() => handleOpenOffer(off)}
          className="w-full rounded-2xl overflow-hidden shadow-sm border border-amber-300/80 dark:border-amber-500/35 bg-gradient-to-l from-[#FFE34D] via-[#FFD228] to-[#FBBF24] dark:from-[#0E2859] dark:via-[#143778] dark:to-[#1B4696] text-start p-3.5 sm:px-6 flex items-center justify-between gap-3 cursor-pointer hover:brightness-[0.99] transition-all"
        >
          <div className="space-y-1 min-w-0 flex-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#E02424] text-white text-[10px] font-black shadow-2xs">
                <Gift className="w-3 h-3" />
                <span>
                  {off.badgeText ||
                    (off.discountType === 'percent' && off.discountValue > 0
                      ? t(`خصم ${formatLocaleNumber(off.discountValue)}%`, `${formatLocaleNumber(off.discountValue)}% OFF`)
                      : t('عرض مميز', 'Special Offer'))}
                </span>
              </span>
              {off.saleChannel && off.saleChannel !== 'both' && (
                <span className="px-2 py-0.5 rounded-full bg-[#0B2A6B]/10 dark:bg-white/15 text-[#0B2A6B] dark:text-white text-[10px] font-black">
                  {off.saleChannel === 'wholesale' ? t('جملة', 'Wholesale') : t('تجزئة', 'Retail')}
                </span>
              )}
            </div>
            <h3 className="text-sm sm:text-base font-black text-[#0B2A6B] dark:text-white line-clamp-1">
              {off.title}
            </h3>
            {off.description && (
              <p className="text-[11px] font-bold text-[#0B2A6B]/85 dark:text-blue-100 line-clamp-1">
                {off.description}
              </p>
            )}
            <span className="mt-1 inline-flex items-center gap-1 h-7 px-3 rounded-full bg-[#0B2A6B] dark:bg-[#FACC15] text-white dark:text-[#0B2A6B] text-[11px] font-black">
              <span>{t('اطلب الآن', 'Order Now')}</span>
              <NavChevron className="w-3.5 h-3.5" />
            </span>
          </div>
          {offerCoverUrl && (
            <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-xl bg-white/95 p-1.5 shadow-sm shrink-0 overflow-hidden flex items-center justify-center">
              <img
                src={offerCoverUrl}
                alt={off.title}
                referrerPolicy="no-referrer"
                className="w-full h-full object-contain"
              />
            </div>
          )}
        </button>
      );
    }

    return null;
  };

  return (
    <div className="space-y-4 pb-3">
      {/* Compact Brand Identity Strip (kept visible for Admin StorefrontManagerView phone preview when header isn't hidden) */}
      {!hideHeaderBrandIdentity && (
        <div className="flex items-center gap-2.5 px-3 py-2.5 rounded-2xl bg-gradient-to-l from-[#0B224C] via-[#102A5C] to-[#0B224C] text-white shadow-sm border-b-2 border-[#E8B838]">
          <div className="no-dark-surface h-10 w-10 rounded-xl bg-white border border-[#E8B838]/50 p-1 flex items-center justify-center shrink-0">
            <img
              src={OFFICIAL_LOGO_PATH}
              alt={t(COMPANY_NAME_AR, COMPANY_NAME_EN)}
              className="h-full w-full object-contain"
            />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <h1 className="text-xs sm:text-sm font-black truncate text-[#E8B838]">
                {t(COMPANY_FULL_NAME_AR, COMPANY_FULL_NAME_EN)}
              </h1>
              <span className="text-[10.5px] font-bold text-slate-200 truncate">
                {t(COMPANY_SLOGAN_AR, COMPANY_SLOGAN_EN)}
              </span>
            </div>
          </div>
        </div>
      )}

      {showInlineSearchBar && renderSearchBar()}

      {/* Search Results when query active */}
      {effectiveSearchQuery.trim().length > 0 ? (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between px-0.5 text-xs">
            <h2 className="font-black text-[#0B2A6B] dark:text-[#F3F7FC]">
              {t('نتائج البحث', 'Search Results')} ({formatLocaleNumber(homeSearchResults.length)})
            </h2>
            <button
              type="button"
              onClick={() => setEffectiveSearchQuery('')}
              className="font-bold text-[#0B3C91] dark:text-[#85B8FF] cursor-pointer"
            >
              {t('إلغاء البحث', 'Clear Search')}
            </button>
          </div>
          {homeSearchResults.length === 0 ? (
            <div className="bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200 dark:border-[#21375C] p-5 text-center text-xs text-slate-500 dark:text-[#97AECE]">
              {t(`لا توجد أصناف مطابقة لبحثك "${effectiveSearchQuery}".`, `No products match "${effectiveSearchQuery}".`)}
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2.5">
              {homeSearchResults.map((p) => renderProductCard(p))}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* 1. Main Hero Banner Carousel (or Honest Storefront Welcome Banner if 0 hero banners uploaded) */}
          {bannerSection && (
            <section aria-label={bannerSection.title} className="space-y-1.5">
              {heroBanners.length > 0 ? (
                <>
                  <div
                    dir="ltr"
                    onTouchStart={(e) => {
                      touchStartXRef.current = e.touches[0]?.clientX ?? null;
                    }}
                    onTouchEnd={(e) => {
                      if (touchStartXRef.current === null || heroBanners.length <= 1) return;
                      const endX = e.changedTouches[0]?.clientX ?? touchStartXRef.current;
                      const diff = endX - touchStartXRef.current;
                      touchStartXRef.current = null;
                      if (Math.abs(diff) > 35) {
                        setBannerTick((n) => n + 1);
                        setActiveBannerIdx((prev) =>
                          diff < 0
                            ? (prev + 1) % heroBanners.length
                            : (prev - 1 + heroBanners.length) % heroBanners.length
                        );
                      }
                    }}
                    className="relative w-full aspect-[16/8.2] sm:aspect-[16/6.2] lg:aspect-[21/6.5] rounded-2xl overflow-hidden border border-slate-200/80 dark:border-[#21375C] bg-[#0B3C91] shadow-md"
                  >
                    <div
                      className="flex w-full h-full transition-transform duration-500 ease-out"
                      style={{ transform: `translateX(-${activeBannerIdx * 100}%)` }}
                    >
                      {heroBanners.map((bnr) => {
                        const bnrImg = String(bnr.imageUrl || '').trim();
                        return (
                          <div
                            key={bnr.id}
                            dir={isRtl ? 'rtl' : 'ltr'}
                            onClick={() =>
                              handleNavigationTarget(bnr.targetType, bnr.targetId, bnr.offerId)
                            }
                            className="relative w-full h-full shrink-0 cursor-pointer flex items-center justify-center bg-gradient-to-l from-[#0B3C91] via-[#124EB8] to-[#082B6B]"
                          >
                            {bnrImg ? (
                              <ResilientImage
                                rawUrl={bnr.imageUrl}
                                cacheKind="marketing"
                                cachedMap={cachedMarketingMedia}
                                alt={bnr.title}
                                className="w-full h-full object-cover"
                                fallback={
                                  <div className="w-full h-full flex flex-col justify-center px-6 sm:px-10 text-white space-y-2">
                                    {bnr.badgeText && (
                                      <span className="self-start px-3 py-0.5 rounded-full bg-[#E02424] text-white text-[11px] font-black shadow-sm">
                                        {bnr.badgeText}
                                      </span>
                                    )}
                                    <h3 className="text-lg sm:text-2xl font-black leading-tight">{bnr.title}</h3>
                                  </div>
                                }
                              />
                            ) : (
                              <div className="w-full h-full flex flex-col justify-center px-6 sm:px-10 text-white space-y-2">
                                {bnr.badgeText && (
                                  <span className="self-start px-3 py-0.5 rounded-full bg-[#E02424] text-white text-[11px] font-black shadow-sm">
                                    {bnr.badgeText}
                                  </span>
                                )}
                                <h2 className="text-lg sm:text-2xl font-black leading-tight">{bnr.title}</h2>
                                {bnr.subtitle && (
                                  <p className="text-xs sm:text-sm text-blue-100 max-w-xl line-clamp-2">{bnr.subtitle}</p>
                                )}
                                {bnr.ctaText && (
                                  <span className="self-start h-8 px-4 rounded-full bg-[#FACC15] text-[#0B2A6B] text-xs font-black inline-flex items-center gap-1 shadow-sm">
                                    <span>{bnr.ctaText}</span>
                                    <NavChevron className="w-3.5 h-3.5" />
                                  </span>
                                )}
                              </div>
                            )}

                            {bnrImg && (bnr.title || bnr.subtitle || bnr.badgeText) && (
                              <div className="absolute inset-x-0 bottom-0 p-3 sm:p-5 bg-gradient-to-t from-black/75 via-black/35 to-transparent text-white flex items-end justify-between gap-2">
                                <div className="min-w-0">
                                  {bnr.badgeText && (
                                    <span className="inline-block mb-1 px-2 py-0.5 rounded-full bg-[#E02424] text-white text-[10px] font-black">
                                      {bnr.badgeText}
                                    </span>
                                  )}
                                  {bnr.title && <p className="text-xs sm:text-base font-black line-clamp-1">{bnr.title}</p>}
                                  {bnr.subtitle && (
                                    <p className="text-[10.5px] sm:text-xs text-white/90 line-clamp-1">{bnr.subtitle}</p>
                                  )}
                                </div>
                                {bnr.ctaText && (
                                  <span className="h-7 px-3 rounded-full bg-[#FACC15] text-[#0B2A6B] text-[11px] font-black inline-flex items-center gap-1 shrink-0">
                                    <span>{bnr.ctaText}</span>
                                    <NavChevron className="w-3 h-3" />
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {heroBanners.length > 1 && (
                      <>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setBannerTick((n) => n + 1);
                            setActiveBannerIdx((prev) => (prev - 1 + heroBanners.length) % heroBanners.length);
                          }}
                          aria-label={t('البانر السابق', 'Previous banner')}
                          className="absolute left-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-black/45 hover:bg-black/65 text-white flex items-center justify-center cursor-pointer"
                        >
                          <ChevronLeft className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setBannerTick((n) => n + 1);
                            setActiveBannerIdx((prev) => (prev + 1) % heroBanners.length);
                          }}
                          aria-label={t('البانر التالي', 'Next banner')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-black/45 hover:bg-black/65 text-white flex items-center justify-center cursor-pointer"
                        >
                          <ChevronRight className="w-4 h-4" />
                        </button>
                        <div className="absolute bottom-2 inset-x-0 flex items-center justify-center gap-1.5 pointer-events-auto">
                          {heroBanners.map((b, idx) => (
                            <button
                              key={b.id}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setBannerTick((n) => n + 1);
                                setActiveBannerIdx(idx);
                              }}
                              aria-label={`${t('بانر', 'Banner')} ${idx + 1}`}
                              className={`h-2 rounded-full transition-all cursor-pointer ${
                                idx === activeBannerIdx
                                  ? 'w-5 bg-[#FACC15] shadow-xs'
                                  : 'w-2 bg-white/60 hover:bg-white'
                              }`}
                            />
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                </>
              ) : (
                <div className="rounded-2xl overflow-hidden bg-gradient-to-l from-[#0B224C] via-[#102A5C] to-[#0B224C] text-white p-4 sm:p-6 shadow-md border-b-2 border-[#E8B838] flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1 max-w-xl">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-black text-[#E8B838]">
                      <Store className="w-3.5 h-3.5" />
                      <span>{t(COMPANY_NAME_AR, COMPANY_NAME_EN)}</span>
                    </span>
                    <h2 className="text-base sm:text-xl font-black leading-snug">
                      {t('كل احتياجات تجارتك من مكان واحد وبأسعار السيرفر المحدثة', 'Everything your business needs in one place')}
                    </h2>
                    <p className="text-xs text-slate-200">
                      {t(
                        'تصفح الأقسام والشركات والمنتجات المتوفرة حالياً وأضف طلبك للسلة مباشرة.',
                        'Browse available categories, brands, and products and add directly to your cart.'
                      )}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onNavigateTab('categories')}
                      className="h-9 px-4 rounded-full bg-[#E8B838] hover:bg-[#D9A426] text-[#0B224C] text-xs font-black inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
                    >
                      <span>{t('تصفح الأقسام', 'Browse Categories')}</span>
                      <NavChevron className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {postSearchSections.map((sec, sIdx) => {
            if (sec.key === 'shortcuts') {
              return <FontSizeControls key="shortcuts-font-ctl" />;
            }

            if (sec.key === 'categories') {
              const activeHomeGroups = (productGroups || []).filter((g) => g && g.status !== 'suspended');
              if (activeHomeGroups.length === 0 && rootMarketingCollections.length === 0 && imageCategoryTiles.length === 0) return null;
              return (
                <section key="categories" aria-label={t('الأقسام الرئيسية والمجموعات', 'Main Departments & Groups')} className="space-y-4">
                  {activeHomeGroups.length > 0 && (
                    <div className="space-y-2.5">
                      {renderSectionHeader({
                        title: t('الأقسام الرئيسية', 'Main Departments'),
                        ctaLabel: t('عرض الكل', 'View all'),
                        onCta: () => onNavigateTab('categories'),
                      })}
                      <div className="flex items-stretch gap-2.5 overflow-x-auto no-scrollbar pb-1 md:grid md:grid-cols-4 lg:grid-cols-6 md:overflow-x-visible">
                        {activeHomeGroups.slice(0, 12).map((grp) => (
                          <button
                            key={`grp-${grp.id}`}
                            type="button"
                            onClick={() => onNavigateTab('categories')}
                            className="group w-[92px] shrink-0 md:w-full bg-white dark:bg-[#0E1C36] rounded-2xl border border-[#E2E8F0] dark:border-[#21375C] hover:border-[#D9A426] shadow-xs p-2 flex flex-col items-center gap-1.5 text-center cursor-pointer transition-all"
                          >
                            <div className="w-full aspect-square rounded-xl bg-[#F3F5F8] dark:bg-[#132544] overflow-hidden flex items-center justify-center p-1.5">
                              <ResilientImage
                                rawUrl={grp.image}
                                cacheKind="group"
                                cacheId={grp.id}
                                cachedMap={cachedTaxonomyMedia}
                                alt={grp.name}
                                className="w-full h-full object-contain rounded-lg group-hover:scale-105 transition-transform"
                                fallback={<LayoutGrid className="w-7 h-7 text-[#0B224C]/55 dark:text-[#E8B838]" />}
                              />
                            </div>
                            <span className="text-[11px] font-black text-[#0B224C] dark:text-[#F3F7FC] line-clamp-2 leading-tight">
                              {grp.name}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {rootMarketingCollections.length > 0 && (
                    <div className="space-y-2.5">
                      {renderSectionHeader({
                        title: sec.title && sec.title !== 'الأقسام الرئيسية' ? t(sec.title) : t('مجموعات مميزة', 'Featured Collections'),
                        ctaLabel: t('عرض الكل', 'View all'),
                        onCta: () => onNavigateTab('categories'),
                      })}
                      <div className="flex items-stretch gap-2.5 overflow-x-auto no-scrollbar pb-1 md:grid md:grid-cols-6 lg:grid-cols-8 md:overflow-x-visible">
                        {rootMarketingCollections.map((col) => (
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
                            className="group w-[92px] shrink-0 md:w-full bg-white dark:bg-[#0E1C36] rounded-2xl border border-[#E2E8F0] dark:border-[#21375C] hover:border-[#D9A426] shadow-xs p-2 flex flex-col items-center gap-1.5 text-center cursor-pointer transition-all"
                          >
                            <div className="w-full aspect-square rounded-xl bg-[#F3F5F8] dark:bg-[#132544] overflow-hidden flex items-center justify-center p-1.5">
                              <ResilientImage
                                rawUrl={col.imageUrl}
                                cacheKind="marketing"
                                cachedMap={cachedMarketingMedia}
                                alt={col.name}
                                className="w-full h-full object-contain rounded-lg"
                                fallback={<LayoutGrid className="w-7 h-7 text-[#0B224C]/55 dark:text-[#E8B838]" />}
                              />
                            </div>
                            <span className="text-[11px] font-black text-[#0B224C] dark:text-[#F3F7FC] line-clamp-2 leading-tight">
                              {col.name}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {imageCategoryTiles.length > 0 && (
                    <div className="space-y-2.5">
                      {renderSectionHeader({
                        title: t('المجموعات الأكثر طلباً', 'Top Requested Groups'),
                        ctaLabel: t('عرض الكل', 'View all'),
                        onCta: () => onNavigateTab('categories'),
                      })}
                      <div className="flex items-stretch gap-2.5 overflow-x-auto no-scrollbar pb-1 md:grid md:grid-cols-6 lg:grid-cols-8 md:overflow-x-visible">
                        {imageCategoryTiles.slice(0, 24).map((tile) => {
                          const isDisplay = tile.id.startsWith('disp-');
                          const taxId = isDisplay ? tile.id.replace(/^disp-/, '') : tile.id;
                          return (
                            <button
                              key={tile.id}
                              type="button"
                              onClick={() => onOpenCategory(tile.rawCategoryName, tile.productIds)}
                              className="group w-[92px] shrink-0 md:w-full bg-white dark:bg-[#0E1C36] rounded-2xl border border-[#E2E8F0] dark:border-[#21375C] hover:border-[#D9A426] shadow-xs p-2 flex flex-col items-center gap-1.5 text-center cursor-pointer transition-all"
                            >
                              <div className="w-full aspect-square rounded-xl bg-[#F3F5F8] dark:bg-[#132544] overflow-hidden flex items-center justify-center p-1.5">
                                <ResilientImage
                                  rawUrl={tile.imageUrl}
                                  cacheKind={isDisplay ? 'display' : 'category'}
                                  cacheId={taxId}
                                  cachedMap={cachedTaxonomyMedia}
                                  alt={tile.name}
                                  className="w-full h-full object-contain rounded-lg group-hover:scale-105 transition-transform"
                                  fallback={<LayoutGrid className="w-7 h-7 text-[#0B224C]/55 dark:text-[#E8B838]" />}
                                />
                              </div>
                              <span className="text-[11px] font-black text-[#0B224C] dark:text-[#F3F7FC] line-clamp-2 leading-tight">
                                {tile.name}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </section>
              );
            }

            if (sec.key === 'most_requested') {
              const displayBestSellers = bestSellerProducts.length > 0 ? bestSellerProducts : mostRequestedProducts;
              const isTrueBestSellers = bestSellerProducts.length > 0;
              const midBannerAfterBestSellers = renderMidBannerSlot();

              return (
                <React.Fragment key="best-sellers-and-mid">
                  <section aria-label={t('الأكثر مبيعاً', 'Best Sellers')} className="space-y-2.5">
                    {renderSectionHeader({
                      title: isTrueBestSellers ? t('الأكثر مبيعاً', 'Best Sellers') : t('الأكثر مبيعاً وطلباً', 'Best Sellers & Most Requested'),
                      icon: <Flame className="w-4 h-4 text-[#F97316] shrink-0" />,
                      ctaLabel: t('عرض الكل', 'View all'),
                      onCta: () => onNavigateTab('categories'),
                    })}

                    {displayBestSellers.length === 0 ? (
                      <div className="bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200/80 dark:border-[#21375C] p-4 flex flex-wrap items-center justify-between gap-3">
                        <div className="space-y-0.5">
                          <p className="text-xs font-black text-[#0B2A6B] dark:text-[#F3F7FC]">
                            {t('لا توجد مبيعات مؤكدة مسجلة بعد', 'No confirmed sales data recorded yet')}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-[#97AECE]">
                            {t(
                              'سيتم ترتيب الأصناف الأكثر مبيعاً هنا تلقائياً بناءً على صافي المبيعات الفعلية فور اعتماد الفواتير.',
                              'Best-selling items will appear here automatically based on net confirmed invoices.'
                            )}
                          </p>
                        </div>
                        {activeMarketingOffers.length > 0 && (
                          <button
                            type="button"
                            onClick={() => onNavigateTab('offers')}
                            className="h-8 px-4 rounded-full bg-[#E02424] hover:bg-[#b91c1c] text-white text-xs font-black inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Tag className="w-3.5 h-3.5" />
                            <span>{t('عروض مميزة', 'Special Offers')} ({formatLocaleNumber(activeMarketingOffers.length)})</span>
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2.5">
                        {/* Signature Red Offers Card matching reference layout */}
                        <button
                          type="button"
                          onClick={() => onNavigateTab('offers')}
                          className="relative rounded-2xl overflow-hidden bg-gradient-to-b from-[#F51D1D] via-[#DC1212] to-[#990909] text-white p-3.5 flex flex-col items-center justify-between text-center shadow-md cursor-pointer group min-h-[215px]"
                        >
                          <div className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center shadow-inner group-hover:scale-105 transition-transform">
                            <Megaphone className="w-7 h-7 text-[#FACC15]" />
                          </div>
                          <div className="space-y-1">
                            <h3 className="text-base sm:text-lg font-black leading-tight">
                              {t('عروض مميزة', 'Special Offers')}
                            </h3>
                            <p className="text-[11px] font-bold text-red-100 leading-snug">
                              {activeMarketingOffers.length > 0
                                ? t(
                                    `${formatLocaleNumber(activeMarketingOffers.length)} عرض نشط متاح الآن`,
                                    `${formatLocaleNumber(activeMarketingOffers.length)} active offer(s) now`
                                  )
                                : t('تصفح أحدث عروض المتجر الحصرية', 'Browse latest store offers')}
                            </p>
                          </div>
                          <span className="h-8 px-4 rounded-full bg-[#FACC15] group-hover:bg-[#fde047] text-[#0B2A6B] text-xs font-black inline-flex items-center justify-center shadow-sm">
                            {t('تسوق الآن', 'Shop Now')}
                          </span>
                        </button>

                        {displayBestSellers.slice(0, 7).map((p) =>
                          renderProductCard(p, {
                            topTagText: isTrueBestSellers ? t('الأكثر مبيعاً', 'Best Seller') : t('الأكثر طلباً', 'Most Requested'),
                          })
                        )}
                      </div>
                    )}
                  </section>

                  {midBannerAfterBestSellers}
                </React.Fragment>
              );
            }

            if (sec.key === 'new_arrivals') {
              if (newArrivalsProducts.length === 0) return null;
              return (
                <section key="new_arrivals" aria-label={t('وصل حديثاً', 'New Arrivals')} className="space-y-2.5">
                  {renderSectionHeader({
                    title: storefront.newArrivalsSectionTitle
                      ? t(storefront.newArrivalsSectionTitle)
                      : t('وصل حديثاً', 'New Arrivals'),
                    icon: <Sparkles className="w-4 h-4 text-[#FACC15] shrink-0" />,
                    ctaLabel: t('عرض الكل', 'View all'),
                    onCta: () => onNavigateTab('categories'),
                  })}
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2.5">
                    {newArrivalsProducts.slice(0, 5).map((p) => renderProductCard(p))}
                  </div>
                </section>
              );
            }

            if (sec.key === 'customer_offers') {
              if (customerTargetedOffers.length === 0) return null;
              return (
                <section key="customer_offers" aria-label={t('عروض مخصصة لك', 'Offers Tailored For You')} className="space-y-2.5">
                  {renderSectionHeader({
                    title: t('عروض مخصصة لك', 'Offers Tailored For You'),
                    icon: <Sparkles className="w-4 h-4 text-amber-500 shrink-0" />,
                    ctaLabel: t('عرض الكل', 'View all'),
                    onCta: () => onNavigateTab('offers'),
                  })}
                  <div className="flex items-stretch gap-2.5 overflow-x-auto no-scrollbar pb-1">
                    {customerTargetedOffers.map((offer) => {
                      const cover = offer.images?.find((i) => i.isPrimary) || offer.images?.[0];
                      return (
                        <button
                          key={`cust-offer-${offer.id}`}
                          type="button"
                          onClick={() => handleOpenOffer(offer)}
                          className="min-w-[225px] max-w-[260px] shrink-0 bg-gradient-to-br from-[#EEF3FA] to-white dark:from-[#132544] dark:to-[#0E1C36] rounded-2xl border border-[#0B3C91]/25 dark:border-[#3B82F6]/40 overflow-hidden text-start flex flex-col cursor-pointer shadow-xs"
                        >
                          <div className="relative w-full aspect-[16/9] bg-[#0B3C91] overflow-hidden flex items-center justify-center">
                            <ResilientImage
                              rawUrl={cover?.imageUrl}
                              cacheKind="marketing"
                              cachedMap={cachedMarketingMedia}
                              alt={offer.title}
                              className="w-full h-full object-contain"
                              fallback={<Tag className="w-7 h-7 text-[#FACC15]" />}
                            />
                            <span className="absolute top-2 start-2 bg-[#FACC15] text-[#0B2A6B] text-[10px] font-black px-2 py-0.5 rounded-full shadow-xs">
                              {offer.badgeText || t('حصري لك', 'Exclusive')}
                            </span>
                          </div>
                          <div className="p-2.5 space-y-0.5 flex-1">
                            <h3 className="text-xs font-black text-[#0B2A6B] dark:text-[#F3F7FC] line-clamp-1">
                              {offer.title}
                            </h3>
                            {offer.description && (
                              <p className="text-[10.5px] text-slate-600 dark:text-[#A9BCD9] line-clamp-1">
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

            if (sec.key === 'offers') {
              if (activeMarketingOffers.length === 0 && offerProductPairs.length === 0) return null;
              return (
                <section key="offers" aria-label={t('العروض المميزة', 'Featured Offers')} className="space-y-2.5">
                  {renderSectionHeader({
                    title: storefront.offersSectionTitle ? t(storefront.offersSectionTitle) : t('العروض المميزة', 'Featured Offers'),
                    icon: <Tag className="w-4 h-4 text-[#E02424] shrink-0" />,
                    ctaLabel: t('عرض الكل', 'View all'),
                    onCta: () => onNavigateTab('offers'),
                  })}

                  {activeMarketingOffers.length > 0 && (
                    <div className="flex items-stretch gap-2.5 overflow-x-auto no-scrollbar pb-1">
                      {activeMarketingOffers.slice(0, 8).map((offer) => {
                        const cover = offer.images?.find((i) => i.isPrimary) || offer.images?.[0];
                        return (
                          <button
                            key={offer.id}
                            type="button"
                            onClick={() => handleOpenOffer(offer)}
                            className="min-w-[215px] max-w-[245px] shrink-0 bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200 dark:border-[#21375C] overflow-hidden text-start flex flex-col cursor-pointer hover:border-[#0B3C91] shadow-2xs transition-colors"
                          >
                            <div className="relative w-full aspect-[16/9] bg-[#0B3C91] overflow-hidden flex items-center justify-center">
                              <ResilientImage
                                rawUrl={cover?.imageUrl}
                                cacheKind="marketing"
                                cachedMap={cachedMarketingMedia}
                                alt={offer.title}
                                className="w-full h-full object-contain"
                                fallback={<Tag className="w-7 h-7 text-[#FACC15]" />}
                              />
                              {offer.badgeText && (
                                <span className="absolute top-2 start-2 bg-[#E02424] text-white text-[10px] font-black px-2 py-0.5 rounded-full shadow-xs">
                                  {offer.badgeText}
                                </span>
                              )}
                            </div>
                            <div className="p-2.5 space-y-0.5 flex-1">
                              <h3 className="text-xs font-black text-[#0B2A6B] dark:text-[#F3F7FC] line-clamp-1">
                                {offer.title}
                              </h3>
                              {offer.description && (
                                <p className="text-[10.5px] text-slate-500 dark:text-[#97AECE] line-clamp-1">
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
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2.5">
                      {offerProductPairs.slice(0, 5).map(({ product, unitName }) =>
                        renderProductCard(product, { forcedUnit: unitName })
                      )}
                    </div>
                  )}
                </section>
              );
            }

            if (sec.key === 'featured') {
              if (featuredProducts.length === 0) return null;
              return (
                <React.Fragment key={`featured-block-${sIdx}`}>
                  {fastestGrowingProducts.length > 0 && (
                    <section aria-label={t('الأسرع نمواً الآن', 'Fastest Growing')} className="space-y-2.5 mb-4">
                      {renderSectionHeader({
                        title: t('الأسرع نمواً', 'Fastest Growing'),
                        icon: <TrendingUp className="w-4 h-4 text-emerald-600 shrink-0" />,
                        ctaLabel: t('عرض الكل', 'View all'),
                        onCta: () => onNavigateTab('categories'),
                      })}
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2.5">
                        {fastestGrowingProducts.slice(0, 5).map((p) => renderProductCard(p))}
                      </div>
                    </section>
                  )}

                  <section aria-label={t('تصفح الأصناف', 'Browse Products')} className="space-y-2.5">
                    {renderSectionHeader({
                      title: storefront.featuredSectionTitle
                        ? t(storefront.featuredSectionTitle)
                        : t('أصناف المتجر', 'Store Catalog'),
                      ctaLabel: t('تصفح الكل', 'Browse all'),
                      onCta: () => onNavigateTab('categories'),
                    })}
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2.5">
                      {featuredProducts.map((p) => renderProductCard(p))}
                    </div>
                  </section>
                </React.Fragment>
              );
            }

            return null;
          })}
        </>
      )}

      {/* Quick Product Detail Sheet */}
      {quickProduct && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-3">
          <div
            data-product-modal="true"
            className="bg-white dark:bg-[#0E1C36] w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl border border-slate-200 dark:border-[#21375C] p-3.5 space-y-2.5 shadow-xl pb-safe"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-black text-[#0B2A6B] dark:text-[#F3F7FC]">{quickProduct.name}</h3>
                <p className="text-[11px] text-slate-500 dark:text-[#97AECE]">
                  {[quickProduct.brand, quickProduct.groupName, quickProduct.category, quickProduct.code].filter(Boolean).join(' · ')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setQuickProduct(null)}
                className="p-1.5 rounded-full bg-slate-100 dark:bg-[#132544] text-slate-600 dark:text-[#DCE6F5] cursor-pointer"
                aria-label={t('إغلاق', 'Close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {quickProduct.shortDescription && (
              <p className="text-xs text-slate-600 dark:text-[#A9BCD9] leading-relaxed">
                {quickProduct.shortDescription}
              </p>
            )}

            {(() => {
              const quickAvail = isProductInStock(quickProduct);
              return (
                <div className="w-full h-44 rounded-xl bg-[#F8FAFF] dark:bg-[#132544] border border-slate-100 dark:border-[#21375C] flex items-center justify-center overflow-hidden p-2">
                  {(() => {
                    const imgSrc = !failedImageIds[quickProduct.id] ? resolveProductMediaUrl(quickProduct, cachedProductMedia) : '';
                    return imgSrc ? (
                      <img
                        src={imgSrc}
                        alt={quickProduct.name}
                        data-product-image="true"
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
                <div className="space-y-2.5">
                  {!available && (
                    <div className="px-3 py-1.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-red-700 dark:text-red-300 text-xs font-black text-center">
                      {t('غير متوفر حالياً بالمخزون', 'Currently unavailable in stock')}
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2">
                    <select
                      value={unitName}
                      onChange={(e) => onSelectUnit(quickProduct.id, e.target.value)}
                      className="h-9 px-3 rounded-full border border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] text-xs font-bold text-slate-900 dark:text-[#DCE6F5]"
                    >
                      {units.map((u) => (
                        <option key={u.name} value={u.name}>
                          {t(u.name)}
                        </option>
                      ))}
                    </select>
                    {allowPriceView && (
                      <div className="text-end awlad-tabular">
                        <strong className="text-base font-black text-[#0B3C91] dark:text-[#85B8FF]">
                          {promo.effectivePrice.toFixed(2)} {t(currency)}
                        </strong>
                        {promo.hasPromo && (
                          <span className="block text-[11px] text-slate-400 line-through">
                            {promo.regularPrice.toFixed(2)} {t(currency)}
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
                          className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E] text-[#011E58] dark:text-[#85B8FF] awlad-tabular"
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
                            className="w-8 h-8 rounded-full bg-[#EEF3FA] dark:bg-[#132544] text-[#0B3C91] dark:text-[#DCE6F5] font-black flex items-center justify-center cursor-pointer"
                          >
                            <Plus className="w-4 h-4" />
                          </button>
                          <span className="w-9 text-center text-sm font-black text-slate-900 dark:text-[#F3F7FC] awlad-tabular">{formatLocaleNumber(quickQty)}</span>
                          <button
                            type="button"
                            onClick={() => setQuickQty((q) => Math.max(1, q - 1))}
                            className="w-8 h-8 rounded-full bg-slate-100 dark:bg-[#132544] text-slate-800 dark:text-[#DCE6F5] font-black flex items-center justify-center cursor-pointer"
                          >
                            <Minus className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          const fallbackImg = !failedImageIds[quickProduct.id]
                            ? resolveProductMediaUrl(quickProduct, cachedProductMedia)
                            : '';
                          const origin = resolveProductOriginFromElement(e.currentTarget, fallbackImg);
                          onAddToCart(quickProduct, unitName, quickQty, origin.rect, origin.imageUrl);
                          setQuickProduct(null);
                        }}
                        className="w-full h-10 rounded-full bg-[#0B3C91] hover:bg-[#082B6B] active:scale-[0.97] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] text-white text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer transition-all"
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
                      className="w-full h-10 rounded-full bg-amber-600 hover:bg-amber-700 disabled:bg-slate-200 dark:disabled:bg-[#132544] disabled:text-slate-500 dark:disabled:text-[#97AECE] text-white text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer"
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
                      className="w-full h-10 rounded-full bg-slate-300 dark:bg-[#132544] dark:text-[#849BBF] text-slate-600 text-xs font-black flex items-center justify-center"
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
