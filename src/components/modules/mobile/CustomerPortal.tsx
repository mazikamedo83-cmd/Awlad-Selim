import React, { useMemo, useRef, useState, useEffect } from 'react';
import { InfiniteScrollSection } from '../../common/InfiniteScrollSection';
import {
  Building2,
  Package,
  PackageSearch,
  ShoppingCart,
  Search,
  Plus,
  Minus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  MapPin,
  RefreshCw,
  History,
  FileDown,
  Share2,
  ShieldAlert,
  ChevronDown,
  ChevronUp,
  CloudOff,
  CloudCheck,
  Truck,
  Wallet,
  Heart,
  Tag,
  Barcode,
  LayoutGrid,
  ArrowRight,
  ArrowLeft,
  X,
  FolderTree,
  Clock,
  Gift,
  Sparkles,
  User as UserIcon,
  Receipt,
  Phone,
  MessageCircle,
  Calendar,
} from 'lucide-react';
import { CustomerPaymentPlanScreen } from './CustomerPaymentPlanScreen';
import { useAuth } from '../../../context/AuthContext';
import { useData } from '../../../context/DataContext';
import {
  computeCartTotalPieces,
  launchFlyingProductToCart,
  resolveProductOriginFromElement,
  triggerCartIconBounce,
} from '../../../utils/flyingCartAnimation';
import { getCustomerSimplifiedOrderStatus } from '../../../utils/orderCustomerStatus';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleDate, formatLocaleDateTime, formatLocaleNumber } from '../../../i18n/translator';
import {
  clearCustomerCartApi,
  fetchCustomerCartApi,
  fetchMyMinOrderApi,
  previewMarketingCartApi,
  requestCustomerSupportContactApi,
  saveCustomerCartApi,
  type ServerCustomerCart,
  type ServerCustomerCartItem,
} from '../../../services/api';
import {
  clearPendingCartOp,
  enqueuePendingCartClear,
  enqueuePendingCartSave,
  executePendingCartOp,
  generateCartMutationId,
  getPendingCartOp,
  migrateLegacyPendingCartClear,
  shouldHydrateFromServerCart,
} from '../../../utils/customerCartSync';
import {
  CartPricingPreviewResult,
  CustomerPriceHistoryEntry,
  Invoice,
  MarketingBrand,
  MarketingCollection,
  MarketingOffer,
  MinOrderCheckResult,
  MinOrderPolicy,
  Product,
} from '../../../types';
import {
  getCurrentLocationSafe,
  GpsCaptureResult,
  isNativeCapacitor,
  openAppLocationSettings,
  openDeviceLocationSettings,
} from '../../../services/native';
import {
  getProductAvailableQtyClient,
  isProductAvailableForStorefront,
  isZeroZeroLocation,
  normalizeBrandNameClient,
} from '../../../utils/storefront';
import { exportHtmlToPdf } from '../../common/PdfExporter';
import { exportToExcel } from '../../common/ExcelExporter';
import { QuantityInput } from '../../common/QuantityInput';
import { QrScannerModal } from '../../common/QrScannerModal';
import { CustomerLocationPickerModal } from '../../common/CustomerLocationPickerModal';
import { computeLineTotal, round3 } from '../../../utils/quantity';
import { CustomerStorefrontHome, CustomerCartItem } from './CustomerStorefrontHome';
import { CustomerMoreScreen } from './CustomerMoreScreen';
import { filterProductsByGroupCategory } from '../../common/LinkedGroupCategoryFilter';
import {
  clearTaxonomyMediaFailures,
  getCachedMarketingMediaMap,
  getCachedProductImageMap,
  getCachedTaxonomyImageMap,
  resolveProductMediaUrl,
  TaxonomyMediaItem,
  warmMarketingMediaCache,
  warmProductMediaCache,
  warmTaxonomyMediaCache,
} from '../../../services/mediaCache';
import { ResilientImage } from '../../common/ResilientImage';
import { MarketingOfferDetailModal } from './MarketingOfferDetailModal';

export type CustomerTabKey =
  | 'home'
  | 'categories'
  | 'offers'
  | 'favorites'
  | 'more'
  | 'cart'
  | 'orders'
  | 'account';

interface CustomerPortalProps {
  activeTab: CustomerTabKey;
  onTabChange: (tab: CustomerTabKey) => void;
  focusReferenceId?: string | null;
  externalSearchQuery?: string;
  onExternalSearchChange?: (query: string) => void;
  hideHeaderSearch?: boolean;
  barcodeScanSignal?: number;
  onCartCountChange?: (count: number) => void;
  onOpenNotifications?: () => void;
  onOpenServerModal?: () => void;
  onLogout?: () => void;
}

const THREE_STAGE_CUSTOMER_TIMELINE: Array<{ stepIndex: 0 | 1 | 2; label: string; labelEn: string }> = [
  { stepIndex: 0, label: 'طلبك قيد المراجعة', labelEn: 'Under Review' },
  { stepIndex: 1, label: 'تمت المراجعة', labelEn: 'Reviewed' },
  { stepIndex: 2, label: 'تم اعتماد الفاتورة', labelEn: 'Invoice Approved' },
];

const createClientIdempotencyKey = () =>
  `ord-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export const CustomerPortal: React.FC<CustomerPortalProps> = ({
  activeTab,
  focusReferenceId,
  externalSearchQuery,
  onExternalSearchChange,
  hideHeaderSearch = false,
  barcodeScanSignal = 0,
  onTabChange,
  onCartCountChange,
  onOpenNotifications,
  onOpenServerModal,
  onLogout,
}) => {
  const { currentUser, customerProfile, mobileConfig, logout, hasPermission } = useAuth();
  const canPrintDoc = currentUser?.role === 'admin' || hasPermission('canPrint');
  const data = useData();
  const { t, dir, isRtl } = usePreferences();
  const BackArrow = isRtl ? ArrowRight : ArrowLeft;
  const customer = data.customers[0] || customerProfile || null;
  const marketingCatalog = data.publishedMarketing;
  const allowPriceView =
    mobileConfig.allowCustomerPriceView !== false &&
    marketingCatalog?.allowPriceView !== false &&
    data.customerStatement?.allowPriceView !== false;
  const isNative = isNativeCapacitor();
  const storefront = data.publishedStorefront;

  // Search & group/category filter + marketing hierarchy drill-down (Section -> Brand -> Products)
  const [internalSearchQuery, setInternalSearchQuery] = useState('');
  const searchQuery = externalSearchQuery !== undefined ? externalSearchQuery : internalSearchQuery;
  const setSearchQuery = (next: string) => {
    if (onExternalSearchChange) onExternalSearchChange(next);
    else setInternalSearchQuery(next);
  };
  const [selectedGroupId, setSelectedGroupId] = useState<string>('all');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('');
  const [selectedDisplayProductIds, setSelectedDisplayProductIds] = useState<string[] | null>(null);
  const [selectedMarketingCollectionId, setSelectedMarketingCollectionId] = useState<string | null>(null);
  const [selectedBrandId, setSelectedBrandId] = useState<string | null>(null);
  const [showAllSectionProducts, setShowAllSectionProducts] = useState<boolean>(false);
  const [detailProduct, setDetailProduct] = useState<Product | null>(null);
  const [selectedMarketingOffer, setSelectedMarketingOffer] = useState<MarketingOffer | null>(null);
  const [selectedUnitsByProd, setSelectedUnitsByProd] = useState<Record<string, string>>({});
  const [isBarcodeScannerOpen, setIsBarcodeScannerOpen] = useState(false);

  useEffect(() => {
    if (barcodeScanSignal > 0) {
      setIsBarcodeScannerOpen(true);
    }
  }, [barcodeScanSignal]);

  // Unavailable item ("اطلب نوفرهالك") request modal state
  const [availModalProduct, setAvailModalProduct] = useState<Product | null>(null);
  const [availModalQty, setAvailModalQty] = useState<number>(1);
  const [availModalNotes, setAvailModalNotes] = useState<string>('');
  const [availModalSubmitting, setAvailModalSubmitting] = useState<boolean>(false);

  // Orders vs Availability Requests sub-tab
  const [ordersSubTab, setOrdersSubTab] = useState<'orders' | 'availability'>('orders');
  useEffect(() => {
    if (focusReferenceId === 'availability') {
      setOrdersSubTab('availability');
    }
  }, [focusReferenceId]);

  // Cart & live server offer pricing state
  const [cartItems, setCartItems] = useState<CustomerCartItem[]>([]);
  const [cartPreview, setCartPreview] = useState<CartPricingPreviewResult | null>(null);
  const [minOrderPolicy, setMinOrderPolicy] = useState<MinOrderPolicy | null>(null);
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const addGuardRef = useRef<Map<string, number>>(new Map());
  const feedbackTimerRef = useRef<number | null>(null);

  // Persistent cart sync state & refs (strictly isolated per customerId)
  const [cartSyncState, setCartSyncState] = useState<'idle' | 'hydrating' | 'saving' | 'synced' | 'pending_clear' | 'error'>('idle');
  const [cartSyncError, setCartSyncError] = useState<string | null>(null);
  const hydratedCartCustomerIdRef = useRef<string | null>(null);
  const cartRevisionRef = useRef<number>(0);
  const cartSaveSeqRef = useRef<number>(0);
  const cartDirtyRef = useRef<boolean>(false);
  const cartItemsRef = useRef<CustomerCartItem[]>([]);
  const orderNotesRef = useRef<string>('');
  const cartSaveTimerRef = useRef<number | null>(null);
  const activeCustomerIdRef = useRef<string>('');

  // Checkout snapshot fields
  const [checkoutPhone, setCheckoutPhone] = useState('');
  const [checkoutShopName, setCheckoutShopName] = useState('');
  const [checkoutAddress, setCheckoutAddress] = useState('');
  const [checkoutGeo, setCheckoutGeo] = useState('');
  const [checkoutLat, setCheckoutLat] = useState<number | undefined>(undefined);
  const [checkoutLng, setCheckoutLng] = useState<number | undefined>(undefined);
  const [orderNotes, setOrderNotes] = useState('');
  const [isLocating, setIsLocating] = useState(false);
  const [checkoutGpsResult, setCheckoutGpsResult] = useState<GpsCaptureResult | null>(null);
  const [isLocationPickerOpen, setIsLocationPickerOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'warning' | 'error'; text: string } | null>(null);
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);

  // Unified Account hub vs Invoices vs Statement view
  const [accountView, setAccountView] = useState<'hub' | 'invoices' | 'statement' | 'payment_plan'>('hub');
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [cachedProductMedia, setCachedProductMedia] = useState<Record<string, string>>({});
  const [cachedMarketingMedia, setCachedMarketingMedia] = useState<Record<string, string>>({});
  const [cachedTaxonomyMedia, setCachedTaxonomyMedia] = useState<Record<string, string>>({});
  const [failedImageIds, setFailedImageIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setFailedImageIds({});
    let active = true;
    getCachedProductImageMap(data.products).then((map) => {
      if (active && Object.keys(map).length > 0) {
        setCachedProductMedia((prev) => ({ ...prev, ...map }));
      }
    });
    warmProductMediaCache(data.products, (productId, dataUrl) => {
      if (active) {
        setCachedProductMedia((prev) => ({ ...prev, [productId]: dataUrl }));
      }
    });
    return () => {
      active = false;
    };
  }, [data.products]);

  useEffect(() => {
    clearTaxonomyMediaFailures();
  }, [activeTab, data.categories, data.productGroups, marketingCatalog?.version]);

  // Helper to serialize local cart items into compact server payload
  const serializeCartItems = (items: CustomerCartItem[]): ServerCustomerCartItem[] =>
    items.map((it) => ({
      productId: it.product.id,
      unitName: it.unitName,
      unitFactor: it.unitFactor,
      quantity: it.quantity,
      unitPrice: it.unitPrice ?? null,
      productName: it.product.name,
      productCode: it.product.code,
    }));

  const applyServerCartToState = (serverCart: ServerCustomerCart) => {
    cartRevisionRef.current = Math.max(0, Number(serverCart.revision) || 0);
    if (serverCart.isDeleted || !Array.isArray(serverCart.items) || serverCart.items.length === 0) {
      cartDirtyRef.current = false;
      setCartItems([]);
      setOrderNotes('');
      return;
    }
    const hydrated: CustomerCartItem[] = [];
    for (const raw of serverCart.items) {
      const liveProd = data.products.find((p) => p.id === raw.productId);
      if (!liveProd) continue;
      hydrated.push({
        product: liveProd,
        quantity: Math.max(0.001, Number(raw.quantity) || 1),
        unitName: raw.unitName || liveProd.baseUnit,
        unitFactor: Math.max(0.001, Number(raw.unitFactor) || 1),
        unitPrice: raw.unitPrice ?? liveProd.sellingPrice,
      });
    }
    cartDirtyRef.current = false;
    setCartItems(hydrated);
    setOrderNotes(serverCart.notes || '');
  };

  const executePendingCartSyncForCustomer = async (cid: string, reason: 'hydrate' | 'online' | 'retry') => {
    if (!cid || activeCustomerIdRef.current !== cid) return;
    const seqAtStart = ++cartSaveSeqRef.current;
    const pendingBefore = getPendingCartOp(cid) || migrateLegacyPendingCartClear(cid);
    if (!pendingBefore) return;
    setCartSyncState('saving');
    setCartSyncError(null);
    const outcome = await executePendingCartOp(cid, {
      saveCart: (payload) => saveCustomerCartApi(payload),
      clearCart: (payload) => clearCustomerCartApi(payload),
      fetchCart: () => fetchCustomerCartApi(),
    });
    if (activeCustomerIdRef.current !== cid || seqAtStart < cartSaveSeqRef.current) return;
    if (outcome.status === 'cleared') {
      cartRevisionRef.current = outcome.cart.revision;
      cartDirtyRef.current = false;
      setCartItems([]);
      setOrderNotes('');
      setCartSyncState('synced');
      setCartSyncError(null);
      if (reason === 'retry' || reason === 'online') {
        setFeedback({
          type: 'success',
          text: t('تم تفريغ السلة على الخادم ومزامنتها بنجاح.', 'Cart cleared on server and synced successfully.'),
        });
      }
    } else if (outcome.status === 'saved') {
      cartRevisionRef.current = outcome.cart.revision;
      cartDirtyRef.current = false;
      setCartSyncState('synced');
      setCartSyncError(null);
      if (reason === 'retry') {
        setFeedback({
          type: 'success',
          text: t('تم حفظ السلة على الخادم بنجاح.', 'Cart saved to server successfully.'),
        });
      }
    } else if (outcome.status === 'conflict_synced') {
      applyServerCartToState(outcome.cart);
      setCartSyncState('synced');
      setCartSyncError(outcome.error);
      setFeedback({ type: 'warning', text: outcome.error });
    } else if (outcome.status === 'failed') {
      setCartSyncState(outcome.op.kind === 'clear' ? 'pending_clear' : 'error');
      setCartSyncError(outcome.error);
      if (reason === 'retry') {
        setFeedback({ type: 'error', text: outcome.error });
      }
    }
  };

  const handleRetryCartSync = async () => {
    const cid = activeCustomerIdRef.current;
    if (!cid) return;
    const pending = getPendingCartOp(cid) || migrateLegacyPendingCartClear(cid);
    if (pending) {
      await executePendingCartSyncForCustomer(cid, 'retry');
      return;
    }
    // If no pending op is queued locally, save dirty local changes or refresh from server
    if (cartDirtyRef.current && hydratedCartCustomerIdRef.current === cid) {
      const mutationId = generateCartMutationId('save');
      const items = serializeCartItems(cartItemsRef.current);
      enqueuePendingCartSave(cid, {
        items,
        notes: orderNotesRef.current.trim(),
        baseRevision: cartRevisionRef.current,
        mutationId,
      });
      await executePendingCartSyncForCustomer(cid, 'retry');
      return;
    }
    setCartSyncState('hydrating');
    setCartSyncError(null);
    try {
      const res = await fetchCustomerCartApi();
      if (activeCustomerIdRef.current !== cid) return;
      applyServerCartToState(res.cart);
      hydratedCartCustomerIdRef.current = cid;
      setCartSyncState('synced');
    } catch (err: any) {
      if (activeCustomerIdRef.current !== cid) return;
      const msg = err?.message || t('تعذر مزامنة السلة حالياً.', 'Unable to sync cart right now.');
      setCartSyncState('error');
      setCartSyncError(msg);
      setFeedback({ type: 'error', text: msg });
    }
  };

  const flushPendingCartSave = (trigger: 'pageleave' | 'unmount' | 'manual' = 'pageleave') => {
    const cid = activeCustomerIdRef.current;
    if (!cid) return;
    if (cartSaveTimerRef.current !== null) {
      window.clearTimeout(cartSaveTimerRef.current);
      cartSaveTimerRef.current = null;
    }
    const existingPending = getPendingCartOp(cid) || migrateLegacyPendingCartClear(cid);
    if (existingPending?.kind === 'clear') {
      // Keep pending clear persisted and attempt best-effort keepalive DELETE
      clearCustomerCartApi({ mutationId: existingPending.mutationId }, { keepalive: true })
        .then((res) => {
          if (activeCustomerIdRef.current === cid) {
            clearPendingCartOp(cid, existingPending.mutationId);
            cartRevisionRef.current = res.cart.revision;
            setCartSyncState('synced');
            setCartSyncError(null);
          }
        })
        .catch(() => {
          // Intentionally retained in localStorage for retry on reconnect / next load
        });
      return;
    }

    if (!cartDirtyRef.current || hydratedCartCustomerIdRef.current !== cid) {
      return;
    }

    const items = serializeCartItems(cartItemsRef.current);
    const notes = orderNotesRef.current.trim();
    const baseRevision = cartRevisionRef.current;
    const mutationId = generateCartMutationId('save');

    // Persist locally FIRST so even if keepalive is cancelled or token is expired (401), nothing is lost
    enqueuePendingCartSave(cid, {
      items,
      notes,
      baseRevision,
      mutationId,
    });

    const approxBytes = JSON.stringify({ items, notes, baseRevision, mutationId }).length;
    const useKeepalive = trigger === 'pageleave' && approxBytes < 55_000;
    const seqAtStart = ++cartSaveSeqRef.current;

    saveCustomerCartApi(
      { items, notes, baseRevision, mutationId },
      { keepalive: useKeepalive }
    )
      .then((res) => {
        clearPendingCartOp(cid, mutationId);
        if (activeCustomerIdRef.current === cid && seqAtStart >= cartSaveSeqRef.current) {
          cartRevisionRef.current = res.cart.revision;
          cartDirtyRef.current = false;
          setCartSyncState('synced');
          setCartSyncError(null);
        }
      })
      .catch((err: any) => {
        if (err?.status === 409 && err?.code === 'STALE_CART_VERSION' && err?.details?.currentCart) {
          clearPendingCartOp(cid, mutationId);
          if (activeCustomerIdRef.current === cid) {
            applyServerCartToState(err.details.currentCart);
            setCartSyncState('synced');
            setCartSyncError(err?.message || t('تم تحديث السلة من نسخة أحدث على الخادم.', 'Cart updated from newer server version.'));
          }
          return;
        }
        // Retained in localStorage for retry on reconnect / next load (including expired token on pagehide)
        if (activeCustomerIdRef.current === cid && trigger !== 'unmount') {
          setCartSyncState('error');
          setCartSyncError(err?.message || t('تعذر حفظ السلة — سيتم إعادة المحاولة تلقائياً عند عودة الاتصال.', 'Failed to save cart — will retry automatically when online.'));
        }
      });
  };

  // Keep latest refs synchronized for pagehide/visibilitychange flush closures
  useEffect(() => {
    cartItemsRef.current = cartItems;
  }, [cartItems]);
  useEffect(() => {
    orderNotesRef.current = orderNotes;
  }, [orderNotes]);

  // Strict per-customer cart hydration & isolation on login / customer switch
  const currentCustomerId = customer?.id || '';
  useEffect(() => {
    activeCustomerIdRef.current = currentCustomerId;
    if (cartSaveTimerRef.current !== null) {
      window.clearTimeout(cartSaveTimerRef.current);
      cartSaveTimerRef.current = null;
    }
    hydratedCartCustomerIdRef.current = null;
    cartRevisionRef.current = 0;
    cartDirtyRef.current = false;
    cartSaveSeqRef.current += 1;
    setCartItems([]);
    setOrderNotes('');
    setCartSyncError(null);

    if (!currentCustomerId) {
      setCartSyncState('idle');
      return;
    }

    let cancelled = false;
    const pendingOp = getPendingCartOp(currentCustomerId) || migrateLegacyPendingCartClear(currentCustomerId);

    if (pendingOp?.kind === 'clear') {
      // Do NOT resurrect server cart before pending clear is acknowledged by server
      hydratedCartCustomerIdRef.current = currentCustomerId;
      setCartSyncState('pending_clear');
      void executePendingCartSyncForCustomer(currentCustomerId, 'hydrate');
      return () => {
        cancelled = true;
      };
    }

    setCartSyncState('hydrating');
    fetchCustomerCartApi()
      .then((res) => {
        if (cancelled || activeCustomerIdRef.current !== currentCustomerId) return;
        const decision = shouldHydrateFromServerCart({
          pendingOp,
          serverCart: res.cart,
        });
        hydratedCartCustomerIdRef.current = currentCustomerId;
        if (decision === 'execute_pending_save' && pendingOp?.kind === 'save') {
          cartRevisionRef.current = res.cart.revision;
          void executePendingCartSyncForCustomer(currentCustomerId, 'hydrate');
          return;
        }
        if (pendingOp?.kind === 'save') {
          clearPendingCartOp(currentCustomerId, pendingOp.mutationId);
        }
        applyServerCartToState(res.cart);
        setCartSyncState('synced');
      })
      .catch((err: any) => {
        if (cancelled || activeCustomerIdRef.current !== currentCustomerId) return;
        const msg = err?.message || t('تعذر تحميل السلة من الخادم حالياً.', 'Unable to load cart from server right now.');
        setCartSyncState('error');
        setCartSyncError(msg);
      });

    return () => {
      cancelled = true;
    };
  }, [currentCustomerId]);

  // Debounced background save to PostgreSQL whenever the hydrated customer modifies their cart
  useEffect(() => {
    const cid = currentCustomerId;
    if (!cid || hydratedCartCustomerIdRef.current !== cid) return;
    if (!cartDirtyRef.current) return;
    const existingPending = getPendingCartOp(cid);
    if (existingPending?.kind === 'clear') return;

    if (cartSaveTimerRef.current !== null) {
      window.clearTimeout(cartSaveTimerRef.current);
    }
    cartSaveTimerRef.current = window.setTimeout(() => {
      cartSaveTimerRef.current = null;
      flushPendingCartSave('manual');
    }, 450);

    return () => {
      if (cartSaveTimerRef.current !== null) {
        window.clearTimeout(cartSaveTimerRef.current);
        cartSaveTimerRef.current = null;
      }
    };
  }, [cartItems, orderNotes, currentCustomerId]);

  // Flush unsaved cart on page leave / tab hide & replay pending clear/save on reconnect
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => {
      setFailedImageIds({});
      clearTaxonomyMediaFailures();
      const cid = activeCustomerIdRef.current;
      if (cid) {
        void executePendingCartSyncForCustomer(cid, 'online');
      }
    };
    const handlePageHide = () => {
      flushPendingCartSave('pageleave');
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushPendingCartSave('pageleave');
      }
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  const taxonomyMediaItems = useMemo<TaxonomyMediaItem[]>(() => {
    const items: TaxonomyMediaItem[] = [];
    for (const g of data.productGroups || []) {
      if (g?.id && g.image) {
        items.push({ kind: 'group', id: g.id, rawUrl: g.image });
      }
    }
    const overrideMap = new Map(
      (storefront?.imageCategorySettings || []).map((s) => [s.categoryId, s])
    );
    for (const cat of data.categories || []) {
      if (!cat?.id) continue;
      const ov = overrideMap.get(cat.id);
      const url = ov?.imageUrl || cat.image || '';
      if (url) {
        items.push({ kind: 'category', id: cat.id, rawUrl: url });
      }
    }
    for (const dc of storefront?.displayCategories || []) {
      if (dc?.id && dc.imageUrl) {
        items.push({ kind: 'display', id: dc.id, rawUrl: dc.imageUrl });
      }
    }
    return items;
  }, [data.productGroups, data.categories, storefront?.imageCategorySettings, storefront?.displayCategories]);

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
    for (const br of marketingCatalog?.brands || []) {
      if (br.logoUrl) urls.push(br.logoUrl);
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

  const idempotencyKeyRef = useRef<string>(createClientIdempotencyKey());
  const rotateIdempotencyKey = () => {
    idempotencyKeyRef.current = createClientIdempotencyKey();
  };

  useEffect(() => {
    if (customer) {
      setCheckoutPhone((prev) => prev || customer.phone || currentUser?.phone || '');
      setCheckoutShopName((prev) => prev || customer.shopName || customer.name || '');
      setCheckoutAddress((prev) => prev || customer.address || '');
      if (customer.latitude && customer.longitude && !isZeroZeroLocation(customer.latitude, customer.longitude)) {
        setCheckoutLat((prev) => prev ?? customer.latitude);
        setCheckoutLng((prev) => prev ?? customer.longitude);
        setCheckoutGeo((prev) => prev || `${customer.latitude!.toFixed(6)}, ${customer.longitude!.toFixed(6)}`);
      } else if (customer.geoCoordinates) {
        setCheckoutGeo((prev) => prev || customer.geoCoordinates || '');
      }
    }
  }, [customer, currentUser?.phone]);

  const totalCartPieces = useMemo(() => computeCartTotalPieces(cartItems), [cartItems]);

  useEffect(() => {
    onCartCountChange?.(totalCartPieces);
  }, [totalCartPieces, onCartCountChange]);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  // Fetch authoritative minimum order policy from server with offline cache fallback
  useEffect(() => {
    const cacheKey = `tejarty_min_order_policy_${customer?.id || 'me'}`;
    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached) {
        const parsed = JSON.parse(cached) as MinOrderPolicy;
        if (parsed && typeof parsed === 'object') {
          setMinOrderPolicy((prev) => prev || parsed);
        }
      }
    } catch {
      // ignore invalid cache
    }

    let active = true;
    fetchMyMinOrderApi(customer?.id)
      .then((res) => {
        if (active && res?.ok && res.policy) {
          setMinOrderPolicy(res.policy);
          try {
            localStorage.setItem(cacheKey, JSON.stringify(res.policy));
          } catch {
            // ignore storage quota errors
          }
        }
      })
      .catch(() => {
        // Offline or unreachable — cached policy stays active; backend enforces on submit
      });
    return () => {
      active = false;
    };
  }, [customer?.id, activeTab, data.lastSuccessfulSyncAt]);

  // Live sync cart pricing, bundles, free gifts, and cart-total discounts from server engine
  useEffect(() => {
    if (cartItems.length === 0) {
      setCartPreview(null);
      setIsPreviewLoading(false);
      return;
    }
    let cancelled = false;
    setIsPreviewLoading(true);
    const timer = window.setTimeout(() => {
      previewMarketingCartApi({
        items: cartItems.map((it) => ({
          productId: it.product.id,
          unit: it.unitName,
          quantity: it.quantity,
        })),
        customerId: customer?.id,
        saleChannel: customer?.defaultSaleChannel || marketingCatalog?.defaultSaleChannel || 'wholesale',
      })
        .then((res) => {
          if (!cancelled && res?.ok && res.preview) {
            setCartPreview(res.preview);
          }
        })
        .catch(() => {
          if (!cancelled) setCartPreview(null);
        })
        .finally(() => {
          if (!cancelled) setIsPreviewLoading(false);
        });
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cartItems, customer?.id, customer?.defaultSaleChannel, marketingCatalog?.defaultSaleChannel]);

  const hiddenSet = useMemo(
    () => new Set((storefront?.hiddenProductIds || []).map(String)),
    [storefront?.hiddenProductIds]
  );

  const activeProducts = useMemo(
    () => data.products.filter((p) => p.status === 'active' && !hiddenSet.has(p.id)),
    [data.products, hiddenSet]
  );

  const activeGroups = useMemo(
    () =>
      (data.productGroups || [])
        .filter((g) => g.status !== 'suspended')
        .slice()
        .sort((a, b) => (a.sortOrder ?? 999999) - (b.sortOrder ?? 999999) || a.name.localeCompare(b.name, 'ar')),
    [data.productGroups]
  );

  const selectedGroupObj = useMemo(
    () => (selectedGroupId !== 'all' ? activeGroups.find((g) => g.id === selectedGroupId) || null : null),
    [activeGroups, selectedGroupId]
  );

  const activeDepartmentCategories = useMemo(() => {
    const overrideMap = new Map(
      (storefront?.imageCategorySettings || []).map((c) => [c.categoryId, c])
    );
    const list = (data.categories || [])
      .filter((c) => c.status !== 'suspended' && (selectedGroupId === 'all' ? !c.groupId : (c.groupId || '') === selectedGroupId))
      .slice()
      .sort((a, b) => (a.sortOrder ?? 999999) - (b.sortOrder ?? 999999) || a.name.localeCompare(b.name, 'ar'));
    return list
      .map((cat, idx) => {
        const ov = overrideMap.get(cat.id);
        if (ov && ov.isVisible === false) return null;
        return {
          id: cat.id,
          name: ov?.displayName?.trim() || cat.name,
          rawCategoryName: cat.name,
          groupId: cat.groupId || '',
          // Strictly independent category/group image (never fallback to a product image)
          imageUrl: ov?.imageUrl || cat.image || '',
          sortOrder: ov?.sortOrder ?? cat.sortOrder ?? idx + 1,
          productIds: undefined as string[] | undefined,
        };
      })
      .filter(Boolean) as Array<{
      id: string;
      name: string;
      rawCategoryName: string;
      groupId: string;
      imageUrl: string;
      sortOrder: number;
      productIds?: string[];
    }>;
  }, [data.categories, storefront, selectedGroupId]);

  const imageCategoryTiles = useMemo(() => {
    const overrideMap = new Map(
      (storefront?.imageCategorySettings || []).map((c) => [c.categoryId, c])
    );
    const erpCats = (data.categories || [])
      .filter((c) => c.status !== 'suspended' && (selectedGroupId === 'all' || (c.groupId || '') === selectedGroupId))
      .slice()
      .sort((a, b) => (a.sortOrder ?? 999999) - (b.sortOrder ?? 999999) || a.name.localeCompare(b.name, 'ar'));
    const erpTiles = erpCats
      .map((cat, idx) => {
        const ov = overrideMap.get(cat.id);
        if (ov && ov.isVisible === false) return null;
        return {
          id: cat.id,
          name: ov?.displayName?.trim() || cat.name,
          rawCategoryName: cat.name,
          // Strictly independent image (never fallback to a product image)
          imageUrl: ov?.imageUrl || cat.image || '',
          sortOrder: ov?.sortOrder ?? cat.sortOrder ?? idx + 1,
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

    // Preserve displayCategories if configured by admin
    const displayTiles =
      selectedGroupId === 'all'
        ? (storefront?.displayCategories || [])
            .filter((dc) => dc.isActive !== false && dc.name)
            .map((dc, idx) => ({
              id: `disp-${dc.id}`,
              name: dc.name,
              rawCategoryName: dc.name,
              imageUrl: dc.imageUrl || '',
              sortOrder: dc.sortOrder ?? 100 + idx,
              productIds: dc.productIds || [],
            }))
        : [];

    return [...erpTiles, ...displayTiles].sort((a, b) => a.sortOrder - b.sortOrder);
  }, [data.categories, storefront, selectedGroupId]);

  const getProductUnits = (prod: Product) => {
    const list: Array<{ name: string; factor: number; sellingPrice: number }> = [
      { name: prod.baseUnit, factor: 1, sellingPrice: prod.sellingPrice },
    ];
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

  const getEffectiveCustomerPrice = (prod: Product, unitName: string, factor: number): number | null => {
    if (!allowPriceView) return null;
    const promo = data.resolveActiveOfferForProduct(prod, unitName);
    if (promo.hasPromo) {
      return promo.effectivePrice;
    }
    const hist = customer?.priceHistory?.[prod.id];
    if (Array.isArray(hist) && hist.length > 0) {
      const latest = hist[hist.length - 1] as number | CustomerPriceHistoryEntry;
      const val = typeof latest === 'number' ? latest : latest.price;
      const entryUnit = typeof latest === 'number' ? undefined : latest.unit;
      if (typeof val === 'number' && val > 0 && (!entryUnit || entryUnit === unitName)) {
        return val;
      }
    }
    const unitEntry = getProductUnits(prod).find((u) => u.name === unitName);
    const price = unitEntry?.sellingPrice ?? prod.sellingPrice * factor;
    return price > 0 ? price : null;
  };

  const isProductAvailable = (prod: Product): boolean =>
    isProductAvailableForStorefront(prod, data.warehouses);

  const openAvailabilityModal = (prod: Product) => {
    setAvailModalProduct(prod);
    setAvailModalQty(1);
    setAvailModalNotes('');
  };

  const handleSubmitAvailabilityRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!availModalProduct || availModalSubmitting) return;
    setAvailModalSubmitting(true);
    try {
      const res = await data.createAvailabilityRequest({
        productId: availModalProduct.id,
        customerId: customer?.id,
        requestedQty: Math.max(1, Number(availModalQty || 1)),
        notes: availModalNotes.trim() || undefined,
      });
      if (res.success) {
        setAvailModalProduct(null);
        setAvailModalNotes('');
        setFeedback({
          type: res.queuedOffline ? 'warning' : 'success',
          text: res.queuedOffline
            ? t(
                'الإنترنت غير متصل حاليًا — تم حفظ طلب التوفير محليًا وسيتم إرساله تلقائيًا فور عودة الاتصال.',
                'Offline mode — availability request saved locally and will be sent automatically once back online.'
              )
            : res.deduplicated
            ? t(
                'لديك طلب مفتوح بالفعل لهذا الصنف – بانتظار التوفير.',
                'You already have an open availability request for this product.'
              )
            : t(
                'تم إرسال طلب توفير الصنف بنجاح – سيتم متابعته وإبلاغك فور توفره.',
                'Availability request submitted — we will follow up once back in stock.'
              ),
        });
        window.setTimeout(() => setFeedback(null), 3500);
      } else {
        setFeedback({
          type: 'error',
          text: res.error || t('تعذر إرسال طلب التوفير', 'Unable to submit availability request'),
        });
      }
    } finally {
      setAvailModalSubmitting(false);
    }
  };

  const showTimedFeedback = (
    type: 'success' | 'warning' | 'error',
    text: string,
    durationMs = 2200
  ) => {
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    }
    setFeedback({ type, text });
    feedbackTimerRef.current = window.setTimeout(() => {
      feedbackTimerRef.current = null;
      setFeedback(null);
    }, durationMs);
  };

  const handleAddToCart = (
    prod: Product,
    forcedUnitName?: string,
    addQty = 1,
    originRect?: DOMRect | null,
    imageUrl?: string
  ): boolean => {
    if (!isProductAvailable(prod)) {
      showTimedFeedback(
        'error',
        t(`الصنف (${prod.name}) غير متوفر حالياً بالمخزون.`, `Product (${prod.name}) is currently unavailable.`),
        3200
      );
      return false;
    }
    const unitName = forcedUnitName || selectedUnitsByProd[prod.id] || prod.baseUnit;
    const guardKey = `${prod.id}::${unitName}`;
    const nowMs = Date.now();
    const lastClickMs = addGuardRef.current.get(guardKey) || 0;
    if (nowMs - lastClickMs < 180) {
      // Prevent accidental double-tap duplicate additions
      return false;
    }
    addGuardRef.current.set(guardKey, nowMs);

    const safeQty = Math.max(0.001, Number(addQty) || 1);
    const unitMeta = getProductUnits(prod).find((u) => u.name === unitName) || {
      name: prod.baseUnit,
      factor: 1,
      sellingPrice: prod.sellingPrice,
    };
    const maxAvailBase = getProductAvailableQtyClient(prod, data.warehouses);
    const existingBase = cartItems
      .filter((it) => it.product.id === prod.id)
      .reduce((sum, it) => sum + it.quantity * (it.unitFactor || 1), 0);
    if (maxAvailBase > 0 && round3(existingBase + safeQty * unitMeta.factor) > maxAvailBase) {
      showTimedFeedback(
        'error',
        t(
          `الكمية المتاحة من (${prod.name}) هي ${maxAvailBase} ${prod.baseUnit} فقط.`,
          `Only ${maxAvailBase} ${prod.baseUnit} available for (${prod.name}).`
        ),
        3400
      );
      return false;
    }
    const effectivePrice = getEffectiveCustomerPrice(prod, unitMeta.name, unitMeta.factor);

    rotateIdempotencyKey();
    if (currentCustomerId) {
      const pending = getPendingCartOp(currentCustomerId);
      if (pending?.kind === 'clear') {
        clearPendingCartOp(currentCustomerId, pending.mutationId);
      }
      cartDirtyRef.current = true;
    }
    setCartItems((prev) => {
      const idx = prev.findIndex(
        (it) => it.product.id === prod.id && it.unitName === unitMeta.name
      );
      if (idx >= 0) {
        return prev.map((it, i) =>
          i === idx
            ? { ...it, quantity: round3(it.quantity + safeQty), unitPrice: effectivePrice }
            : it
        );
      }
      return [
        ...prev,
        {
          product: prod,
          quantity: safeQty,
          unitName: unitMeta.name,
          unitFactor: unitMeta.factor,
          unitPrice: effectivePrice,
        },
      ];
    });

    const resolvedImg =
      imageUrl !== undefined
        ? imageUrl
        : !failedImageIds[prod.id]
        ? resolveProductMediaUrl(prod, cachedProductMedia)
        : '';

    launchFlyingProductToCart({
      originRect,
      imageUrl: resolvedImg,
      isRtl: dir === 'rtl',
    });

    showTimedFeedback(
      'success',
      t('تمت إضافة المنتج إلى السلة بنجاح', 'Product added to cart successfully'),
      2100
    );
    return true;
  };

  const handleUpdateCartByKey = (productId: string, unitName: string, delta: number) => {
    const idx = cartItems.findIndex((it) => it.product.id === productId && it.unitName === unitName);
    if (idx >= 0) {
      updateCartQuantity(idx, delta);
    }
  };

  const setCartQuantity = (idx: number, nextQty: number) => {
    const target = cartItems[idx];
    if (!target) return;
    const clamped = round3(nextQty);
    if (clamped > 0) {
      const liveProd = activeProducts.find((p) => p.id === target.product.id) || target.product;
      if (!isProductAvailable(liveProd)) {
        setFeedback({
          type: 'error',
          text: t(`الصنف (${liveProd.name}) لم يعد متوفراً حالياً.`, `Product (${liveProd.name}) is no longer available.`),
        });
        return;
      }
      const maxAvailBase = getProductAvailableQtyClient(liveProd, data.warehouses);
      const otherBase = cartItems
        .filter((it, i) => i !== idx && it.product.id === target.product.id)
        .reduce((sum, it) => sum + it.quantity * (it.unitFactor || 1), 0);
      if (maxAvailBase > 0 && round3(otherBase + clamped * (target.unitFactor || 1)) > maxAvailBase) {
        setFeedback({
          type: 'error',
          text: t(
            `الكمية المتاحة من (${liveProd.name}) هي ${maxAvailBase} ${liveProd.baseUnit} فقط.`,
            `Only ${maxAvailBase} ${liveProd.baseUnit} available for (${liveProd.name}).`
          ),
        });
        return;
      }
    }
    rotateIdempotencyKey();
    if (currentCustomerId) cartDirtyRef.current = true;
    setCartItems((prev) =>
      prev
        .map((it, i) => (i === idx ? { ...it, quantity: clamped } : it))
        .filter((it) => it.quantity > 0)
    );
  };

  const updateCartQuantity = (idx: number, delta: number) => {
    const target = cartItems[idx];
    if (!target) return;
    setCartQuantity(idx, round3(target.quantity + delta));
    if (delta > 0) {
      triggerCartIconBounce();
    }
  };

  const updateCartUnit = (idx: number, unitName: string) => {
    rotateIdempotencyKey();
    if (currentCustomerId) cartDirtyRef.current = true;
    setCartItems((prev) =>
      prev.map((it, i) => {
        if (i !== idx) return it;
        const unitMeta = getProductUnits(it.product).find((u) => u.name === unitName);
        const factor = unitMeta?.factor || 1;
        return {
          ...it,
          unitName,
          unitFactor: factor,
          unitPrice: getEffectiveCustomerPrice(it.product, unitName, factor),
        };
      })
    );
  };

  const marketingBrands = useMemo(
    () =>
      (marketingCatalog?.brands || [])
        .filter((b) => b.isActive !== false)
        .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)),
    [marketingCatalog?.brands]
  );

  const marketingBrandById = useMemo(
    () => new Map(marketingBrands.map((b) => [b.id, b])),
    [marketingBrands]
  );

  const selectedBrandObj: MarketingBrand | null = useMemo(
    () => (selectedBrandId ? marketingBrandById.get(selectedBrandId) || null : null),
    [selectedBrandId, marketingBrandById]
  );

  const marketingCollections = useMemo(
    () =>
      (marketingCatalog?.collections || [])
        .filter((c) => c.isActive !== false)
        .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)),
    [marketingCatalog?.collections]
  );

  const marketingCollectionById = useMemo(
    () => new Map(marketingCollections.map((c) => [c.id, c])),
    [marketingCollections]
  );

  const selectedMarketingCollection = useMemo(
    () => (selectedMarketingCollectionId ? marketingCollectionById.get(selectedMarketingCollectionId) || null : null),
    [selectedMarketingCollectionId, marketingCollectionById]
  );

  const selectedSectionDescendantIds = useMemo(() => {
    if (!selectedMarketingCollection) return new Set<string>();
    const ids = new Set<string>([selectedMarketingCollection.id]);
    let added = true;
    while (added) {
      added = false;
      for (const col of marketingCollections) {
        if (col.parentId && ids.has(col.parentId) && !ids.has(col.id)) {
          ids.add(col.id);
          added = true;
        }
      }
    }
    return ids;
  }, [selectedMarketingCollection, marketingCollections]);

  const selectedSectionProductIdSet = useMemo(() => {
    if (!selectedMarketingCollection) return null;
    return new Set(
      selectedMarketingCollection.recursiveProductIds ||
        selectedMarketingCollection.directProductIds ||
        selectedMarketingCollection.productIds ||
        []
    );
  }, [selectedMarketingCollection]);

  const productMatchesBrand = (prod: Product, brand: MarketingBrand): boolean => {
    if (prod.brandId && prod.brandId === brand.id) return true;
    const normProd = normalizeBrandNameClient(prod.brand);
    const normBrand = brand.normalizedName || normalizeBrandNameClient(brand.name);
    return Boolean(normProd && normBrand && normProd === normBrand);
  };

  // Active Brands belonging to the selected Section (strictly scoped to Section's linked brands or Section products' brands)
  const currentSectionBrands = useMemo(() => {
    if (!selectedMarketingCollection) return [];
    const linkedBrandIds = new Set<string>();
    for (const sb of marketingCatalog?.sectionBrands || []) {
      if (sb.isActive !== false && selectedSectionDescendantIds.has(sb.collectionId)) {
        linkedBrandIds.add(sb.brandId);
      }
    }
    for (const cid of selectedSectionDescendantIds) {
      const col = marketingCollectionById.get(cid);
      for (const bid of col?.brandIds || []) {
        linkedBrandIds.add(bid);
      }
    }
    const sectionProducts = selectedSectionProductIdSet
      ? activeProducts.filter((p) => selectedSectionProductIdSet.has(p.id))
      : [];

    let candidates: MarketingBrand[];
    if (linkedBrandIds.size > 0) {
      candidates = marketingBrands.filter((b) => linkedBrandIds.has(b.id));
    } else {
      candidates = marketingBrands.filter((b) => sectionProducts.some((p) => productMatchesBrand(p, b)));
    }
    return candidates.map((b) => ({
      brand: b,
      sectionProductCount: sectionProducts.filter((p) => productMatchesBrand(p, b)).length,
    }));
  }, [
    selectedMarketingCollection,
    marketingCatalog?.sectionBrands,
    selectedSectionDescendantIds,
    marketingCollectionById,
    selectedSectionProductIdSet,
    activeProducts,
    marketingBrands,
  ]);

  const marketingBreadcrumb = useMemo(() => {
    const trail: MarketingCollection[] = [];
    let curr = selectedMarketingCollection;
    const seen = new Set<string>();
    while (curr && !seen.has(curr.id)) {
      seen.add(curr.id);
      trail.unshift(curr);
      curr = curr.parentId ? marketingCollectionById.get(curr.parentId) || null : null;
    }
    return trail;
  }, [selectedMarketingCollection, marketingCollectionById]);

  const currentSubCollections = useMemo(() => {
    const pid = selectedMarketingCollection?.id || null;
    return marketingCollections.filter((c) => (c.parentId || null) === pid);
  }, [marketingCollections, selectedMarketingCollection]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    let pool = activeProducts;

    if (selectedMarketingCollection && selectedSectionProductIdSet) {
      // Strict Section filter
      pool = pool.filter((p) => selectedSectionProductIdSet.has(p.id));
    } else if (selectedDisplayProductIds) {
      pool = pool.filter((p) => selectedDisplayProductIds.includes(p.id));
    } else if (!selectedBrandObj) {
      if (selectedCategoryId && !selectedCategoryId.startsWith('disp-')) {
        // Strict DB ID filter: ONLY products whose categoryId === selectedCategoryId
        pool = activeProducts.filter((p) => p.categoryId === selectedCategoryId);
      } else {
        pool = filterProductsByGroupCategory(
          activeProducts,
          data.productGroups || [],
          data.categories || [],
          selectedGroupId,
          selectedCategory === 'all' ? 'all' : selectedCategory
        );
      }
    }

    // Strict Brand intersection: ONLY products belonging to BOTH selected Section (if active) AND selected Brand
    if (selectedBrandObj) {
      pool = pool.filter((p) => productMatchesBrand(p, selectedBrandObj));
    }

    return pool.filter((p) => {
      const unitBarcodes = (p.units || []).map((u) => u.barcode || '').join(' ').toLowerCase();
      const unitNames = (p.units || []).map((u) => u.name || '').join(' ').toLowerCase();
      return (
        !q ||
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
  }, [
    activeProducts,
    data.productGroups,
    data.categories,
    searchQuery,
    selectedGroupId,
    selectedCategory,
    selectedCategoryId,
    selectedDisplayProductIds,
    selectedMarketingCollection,
    selectedSectionProductIdSet,
    selectedBrandObj,
  ]);

  const offerItems = useMemo(() => {
    const list: Array<{ product: Product; unitName: string }> = [];
    for (const p of activeProducts) {
      const preferred = selectedUnitsByProd[p.id] || p.baseUnit;
      if (data.resolveActiveOfferForProduct(p, preferred).hasPromo) {
        list.push({ product: p, unitName: preferred });
        continue;
      }
      const matchedUnit = (p.units || []).find((u) => data.resolveActiveOfferForProduct(p, u.name).hasPromo);
      if (matchedUnit) {
        list.push({ product: p, unitName: matchedUnit.name });
      }
    }
    return list;
  }, [activeProducts, selectedUnitsByProd, storefront, marketingCatalog]);

  const activeMarketingOffers = useMemo(
    () =>
      (marketingCatalog?.offers || [])
        .filter((o) => o.isActive !== false && o.isPublished !== false && o.status !== 'paused' && o.status !== 'ended')
        .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)),
    [marketingCatalog?.offers]
  );

  const favoriteProducts = useMemo(() => {
    const favSet = new Set(data.customerFavorites || []);
    return activeProducts.filter((p) => favSet.has(p.id));
  }, [activeProducts, data.customerFavorites]);

  const handleCaptureLocation = async () => {
    setIsLocating(true);
    setCheckoutGpsResult(null);
    setFeedback(null);
    const res = await getCurrentLocationSafe();
    setCheckoutGpsResult(res);
    setIsLocating(false);
    if (res.ok && res.coords) {
      setCheckoutGeo(res.coords);
      if (res.latitude !== undefined && res.longitude !== undefined) {
        setCheckoutLat(res.latitude);
        setCheckoutLng(res.longitude);
      }
      setFeedback({
        type: res.approximateOnly ? 'warning' : 'success',
        text: res.approximateOnly
          ? t('تم تحديد موقع تقريبي — يمكنك مراجعة العلامة من زر "الخريطة".', 'Approximate GPS location captured — you can fine-tune on Map.')
          : t('تم تحديد الموقع الجغرافي (GPS) بنجاح', 'GPS location captured successfully'),
      });
    } else {
      setFeedback({ type: 'error', text: res.error || t('تعذر تحديد الموقع الجغرافي', 'Failed to capture GPS location') });
    }
  };

  const [isSendingContactReq, setIsSendingContactReq] = useState(false);
  const [contactReqSentCount, setContactReqSentCount] = useState<number | null>(null);

  const customerAccountStatus = String(customerProfile?.accountStatus || customer?.accountStatus || 'active');
  const customerRejectionReason = String(customerProfile?.rejectionReason || customer?.rejectionReason || '').trim();
  const isAccountActivated = customerAccountStatus === 'active';
  const supportPhone = String(
    data.settings.customerServicePhone ||
      data.settings.extraSettings?.servicesConfig?.whatsappNumber ||
      data.settings.phone1 ||
      ''
  ).trim();
  const supportWhatsapp = String(
    data.settings.customerServiceWhatsapp ||
      data.settings.extraSettings?.servicesConfig?.whatsappNumber ||
      data.settings.phone1 ||
      ''
  ).replace(/[^\d]/g, '');

  const handleRequestAdminContact = async () => {
    if (isSendingContactReq) return;
    setIsSendingContactReq(true);
    setFeedback(null);
    try {
      const res = await requestCustomerSupportContactApi({
        channel: 'in_app',
        message:
          customerAccountStatus === 'rejected'
            ? 'طلب مراجعة سبب رفض التفعيل والتواصل مع خدمة العملاء'
            : 'طلب تواصل مع خدمة العملاء لتفعيل الحساب',
      });
      setContactReqSentCount(res.contactRequestCount);
      setFeedback({
        type: 'success',
        text: res.message || t('تم إرسال طلب التواصل إلى خدمة العملاء بنجاح.', 'Contact request sent successfully.'),
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || t('تعذر إرسال طلب التواصل حالياً. يرجى المحاولة لاحقاً.', 'Failed to send contact request right now.'),
      });
    } finally {
      setIsSendingContactReq(false);
    }
  };

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cartItems.length || isSubmitting) return;
    if (!isAccountActivated) {
      setFeedback({
        type: 'error',
        text:
          customerAccountStatus === 'rejected'
            ? t('تم رفض تفعيل حسابك. يرجى التواصل مع خدمة العملاء قبل إرسال أي طلبات شراء.', 'Your account activation was rejected. Please contact customer service before placing orders.')
            : t('حسابك يحتاج إلى تفعيل الإدارة قبل إرسال طلبات الشراء. يمكنك التواصل مع خدمة العملاء من أعلى الشاشة.', 'Your account requires admin activation before placing orders.'),
      });
      return;
    }

    const requestedBaseByProd = new Map<string, number>();
    for (const it of cartItems) {
      const liveProd = activeProducts.find((p) => p.id === it.product.id);
      if (!liveProd || !isProductAvailable(liveProd)) {
        setFeedback({
          type: 'error',
          text: t(
            `المنتج (${it.product.name}) غير متوفر حالياً بالمخزون ولا يمكن إتمام الطلب، يرجى حذفه من السلة.`,
            `Product (${it.product.name}) is currently unavailable and cannot be ordered. Please remove it from cart.`
          ),
        });
        return;
      }
      const nextBase = round3((requestedBaseByProd.get(liveProd.id) || 0) + it.quantity * (it.unitFactor || 1));
      requestedBaseByProd.set(liveProd.id, nextBase);
      const maxAvail = getProductAvailableQtyClient(liveProd, data.warehouses);
      if (maxAvail > 0 && nextBase > maxAvail) {
        setFeedback({
          type: 'error',
          text: t(
            `الكمية المطلوبة من (${liveProd.name}) تتجاوز الرصيد المتاح حالياً (${maxAvail} ${liveProd.baseUnit}).`,
            `Requested quantity for (${liveProd.name}) exceeds currently available stock (${maxAvail} ${liveProd.baseUnit}).`
          ),
        });
        return;
      }
    }

    if (activeMinOrderCheck && !activeMinOrderCheck.allowed) {
      setFeedback({
        type: 'error',
        text: activeMinOrderCheck.messageAr,
      });
      return;
    }

    setIsSubmitting(true);
    setFeedback(null);
    const res = await data.createCustomerItemOrder({
      customerId: customer?.id || '',
      customerName: customer?.name || currentUser?.fullName || t('عميل', 'Customer'),
      customerPhone: checkoutPhone.trim() || customer?.phone,
      shopName: checkoutShopName.trim() || customer?.shopName || customer?.name,
      deliveryAddress: checkoutAddress.trim() || customer?.address,
      geoCoordinates: checkoutGeo.trim() || customer?.geoCoordinates,
      items: cartItems.map((it) => ({
        productId: it.product.id,
        productCode: it.product.code,
        productName: it.product.name,
        unit: it.unitName,
        unitFactor: it.unitFactor,
        unitPrice: it.unitPrice ?? undefined,
        quantity: it.quantity,
      })),
      notes: orderNotes.trim() || t('طلب أصناف من تطبيق الموبايل', 'Item order from mobile app'),
      idempotencyKey: idempotencyKeyRef.current,
    });
    setIsSubmitting(false);

    if (res.queuedOffline) {
      const cid = activeCustomerIdRef.current;
      cartSaveSeqRef.current += 1;
      cartDirtyRef.current = false;
      if (cartSaveTimerRef.current !== null) {
        window.clearTimeout(cartSaveTimerRef.current);
        cartSaveTimerRef.current = null;
      }
      if (cid) {
        const clearMutationId = generateCartMutationId('clear');
        enqueuePendingCartClear(cid, cartRevisionRef.current, clearMutationId);
        setCartSyncState('pending_clear');
        setCartSyncError(
          t(
            'بانتظار تفريغ السلة على الخادم تلقائياً فور عودة الاتصال.',
            'Waiting to clear cart on server once back online.'
          )
        );
      }
      setCartItems([]);
      setOrderNotes('');
      rotateIdempotencyKey();
      setFeedback({
        type: 'warning',
        text: t(
          `تم حفظ الطلب محلياً في طابور المزامنة (${res.order?.requestNumber || ''}) وسيتم إرساله وتفريغ السلة تلقائياً فور عودة الاتصال.`,
          `Order saved locally in sync queue (${res.order?.requestNumber || ''}) and will be sent and cart cleared automatically once online.`
        ),
      });
      onTabChange('orders');
    } else if (res.success) {
      const cid = activeCustomerIdRef.current;
      cartSaveSeqRef.current += 1;
      cartDirtyRef.current = false;
      if (cartSaveTimerRef.current !== null) {
        window.clearTimeout(cartSaveTimerRef.current);
        cartSaveTimerRef.current = null;
      }
      setCartItems([]);
      setOrderNotes('');
      rotateIdempotencyKey();
      if (cid) {
        const clearMutationId = generateCartMutationId('clear');
        enqueuePendingCartClear(cid, cartRevisionRef.current, clearMutationId);
        void executePendingCartSyncForCustomer(cid, 'hydrate');
      }
      setFeedback({
        type: 'success',
        text: t(
          `تم إرسال الطلب رقم ${res.order?.requestNumber || ''} بنجاح وسيتم مراجعته من الإدارة.`,
          `Order #${res.order?.requestNumber || ''} sent successfully and will be reviewed by management.`
        ),
      });
      onTabChange('orders');
    } else {
      setFeedback({ type: 'error', text: res.error || t('تعذر إرسال الطلب حالياً', 'Unable to submit order right now') });
    }
  };

  const handleReorder = (order: typeof data.customerItemOrders extends Array<infer U> ? U : any) => {
    const unavailableNames: string[] = [];
    const mapped: CustomerCartItem[] = [];

    for (const oi of order.items || []) {
      const prod = activeProducts.find((p) => p.id === oi.productId);
      if (!prod || !isProductAvailable(prod)) {
        unavailableNames.push(oi.productName || prod?.name || oi.productId);
        continue;
      }
      const unitMeta = getProductUnits(prod).find((u) => u.name === oi.unit) || {
        name: prod.baseUnit,
        factor: 1,
        sellingPrice: prod.sellingPrice,
      };
      const maxAvail = getProductAvailableQtyClient(prod, data.warehouses);
      let reqQty = Math.max(0.001, Number(oi.quantity) || 1);
      if (maxAvail > 0 && reqQty * unitMeta.factor > maxAvail) {
        const clampedQty = Math.floor((maxAvail / Math.max(0.001, unitMeta.factor)) * 1000) / 1000;
        if (clampedQty <= 0) {
          unavailableNames.push(prod.name);
          continue;
        }
        reqQty = clampedQty;
      }
      mapped.push({
        product: prod,
        quantity: reqQty,
        unitName: unitMeta.name,
        unitFactor: unitMeta.factor,
        unitPrice: getEffectiveCustomerPrice(prod, unitMeta.name, unitMeta.factor),
      });
    }

    if (!mapped.length) {
      setFeedback({
        type: 'error',
        text: t(
          'المنتجات في هذا الطلب غير متوفرة حالياً بالمخزون أو وصلت للحد الأدنى — يمكنك طلب توفيرها من المتجر.',
          'Products in this order are currently unavailable or at minimum stock level.'
        ),
      });
      return;
    }
    rotateIdempotencyKey();
    if (currentCustomerId) {
      const pending = getPendingCartOp(currentCustomerId);
      if (pending?.kind === 'clear') {
        clearPendingCartOp(currentCustomerId, pending.mutationId);
      }
      cartDirtyRef.current = true;
    }
    setCartItems(mapped);
    if (unavailableNames.length > 0) {
      setFeedback({
        type: 'warning',
        text: t(
          `تمت إضافة المنتجات المتوفرة فقط إلى السلة، واستبعاد غير المتوفرة حالياً: ${unavailableNames.join('، ')}`,
          `Only available products were added to cart; unavailable items skipped: ${unavailableNames.join(', ')}`
        ),
      });
    } else {
      setFeedback({
        type: 'success',
        text: t('تم نسخ أصناف الطلب إلى السلة — يمكنك تعديل الكميات والإرسال.', 'Order items copied to cart — you can adjust quantities and submit.'),
      });
    }
    onTabChange('cart');
  };

  const myInvoices = useMemo(() => {
    return (data.invoices || [])
      .filter((i) => i.type === 'sales')
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [data.invoices]);

  const myOrders = useMemo(() => {
    return [...(data.customerItemOrders || [])].sort((a, b) =>
      (b.createdAt || '').localeCompare(a.createdAt || '')
    );
  }, [data.customerItemOrders]);

  const cartTotalQty = round3(cartItems.reduce((sum, it) => sum + it.quantity, 0));
  const cartEstimatedTotal = cartItems.reduce(
    (sum, it) => sum + (it.unitPrice ? computeLineTotal(it.quantity, it.unitPrice) : 0),
    0
  );

  const activeMinOrderCheck = useMemo<MinOrderCheckResult | null>(() => {
    if (cartItems.length === 0) return null;
    if (cartPreview?.minOrderCheck) {
      return cartPreview.minOrderCheck;
    }
    if (!minOrderPolicy) return null;
    const currentTotal = Math.round(Math.max(0, cartPreview ? cartPreview.grandTotal : cartEstimatedTotal) * 100) / 100;
    const isEnabled = minOrderPolicy.isEnabled !== false;
    const applies = minOrderPolicy.applies !== false && isEnabled;
    if (!applies) {
      return {
        allowed: true,
        applies: false,
        isEnabled,
        scopeMode: minOrderPolicy.scopeMode,
        isExempt: Boolean(minOrderPolicy.isExempt),
        isTargeted: Boolean(minOrderPolicy.isTargeted),
        reason: minOrderPolicy.reason || (isEnabled ? 'customer_exempt' : 'system_disabled'),
        minOrderAmount: 0,
        defaultMinOrderAmount: minOrderPolicy.defaultMinAmount,
        customMinOrderAmount: minOrderPolicy.customMinAmount,
        source: minOrderPolicy.source,
        currentOrderTotal: currentTotal,
        remainingAmount: 0,
        currency: minOrderPolicy.currency || 'ج.م',
        messageAr: '',
      };
    }
    const minAmount = Math.round(Math.max(0, Number(minOrderPolicy.effectiveMinAmount || 0)) * 100) / 100;
    const allowed = currentTotal + 1e-9 >= minAmount;
    const remainingAmount = allowed ? 0 : Math.round(Math.max(0, minAmount - currentTotal) * 100) / 100;
    return {
      allowed,
      applies: true,
      isEnabled: true,
      scopeMode: minOrderPolicy.scopeMode,
      isExempt: false,
      isTargeted: Boolean(minOrderPolicy.isTargeted),
      reason: minOrderPolicy.reason,
      minOrderAmount: minAmount,
      defaultMinOrderAmount: minOrderPolicy.defaultMinAmount,
      customMinOrderAmount: minOrderPolicy.customMinAmount,
      source: minOrderPolicy.source,
      currentOrderTotal: currentTotal,
      remainingAmount,
      currency: minOrderPolicy.currency || 'ج.م',
      messageAr: allowed
        ? ''
        : `الحد الأدنى للطلب هو ${minAmount} جنيه، وقيمة طلبك الحالية ${currentTotal} جنيه، والمتبقي لإتمام الطلب ${remainingAmount} جنيه.`,
    };
  }, [cartItems.length, cartPreview, minOrderPolicy, cartEstimatedTotal]);

  const exportInvoiceDocument = (inv: Invoice) => {
    const activeBranches = data.settings.extraSettings?.branches || [];
    const matchedBranch = activeBranches.find((b) => b.isDefault) || activeBranches[0];
    const resolvedBranchNumber = matchedBranch?.branchNumber || data.settings.branchNumber || '';
    const repObj = inv.representativeId
      ? data.representatives.find((r) => r.id === inv.representativeId)
      : inv.representativeName
      ? data.representatives.find((r) => r.name === inv.representativeName)
      : undefined;

    exportHtmlToPdf({
      title: inv.status !== 'confirmed' ? t('مسودة فاتورة مبيعات', 'Draft Sales Invoice') : t('فاتورة مبيعات', 'Sales Invoice'),
      docTypeCategory: 'sales',
      printRole: 'customer',
      isDraft: inv.status !== 'confirmed',
      companyName: data.settings.companyName,
      companySubtitle: data.settings.companySubtitle,
      address: data.settings.address,
      phone1: data.settings.phone1,
      phone2: data.settings.phone2,
      branchName: matchedBranch?.name,
      branchNumber: resolvedBranchNumber,
      representativeName: inv.representativeName || repObj?.name,
      representativePhone: repObj?.phone,
      docNumber: inv.invoiceNumber,
      dateRangeText: inv.date,
      meta: [
        { label: t('العميل', 'Customer'), value: customer?.name || inv.customerName || '-' },
        {
          label: t('طريقة السداد', 'Payment Method'),
          value:
            inv.paymentType === 'cash'
              ? t('نقدي', 'Cash')
              : inv.paymentType === 'credit'
              ? t('آجل', 'Credit')
              : t('سداد جزئي', 'Partial Payment'),
        },
      ],
      tableHeaders: allowPriceView
        ? [t('المجموعة', 'Group'), t('إجمالي الكمية', 'Total Qty'), t('الوحدة', 'Unit'), t('إجمالي القيمة', 'Total Value')]
        : [t('المجموعة', 'Group'), t('إجمالي الكمية', 'Total Qty'), t('الوحدة', 'Unit')],
      tableRows: ((inv as unknown as { consolidatedGroups?: Array<{ groupName: string; hasMixedUnits?: boolean; totalQuantity?: number; unit?: string; unitQuantities?: Array<{ unit: string; quantity: number }>; totalValue?: number }> }).consolidatedGroups || []).map((g) => {
        const qtyText = !g.hasMixedUnits && g.totalQuantity !== undefined
          ? String(g.totalQuantity)
          : (g.unitQuantities || []).map((u) => String(u.quantity)).join(' / ');
        const unitText = !g.hasMixedUnits && g.unit
          ? g.unit
          : (g.unitQuantities || []).map((u) => u.unit).join(' / ');
        return allowPriceView
          ? [g.groupName, qtyText, unitText, Number(g.totalValue || 0).toFixed(2)]
          : [g.groupName, qtyText, unitText];
      }),
      summaryPairs: allowPriceView
        ? [
            { label: t('الصافي الإجمالي', 'Net Total'), value: `${inv.grandTotal.toFixed(2)} ${data.settings.currency}`, highlight: true },
            { label: t('المدفوع', 'Paid'), value: `${inv.paidAmount.toFixed(2)} ${data.settings.currency}` },
            { label: t('المتبقي', 'Remaining'), value: `${inv.remainingAmount.toFixed(2)} ${data.settings.currency}` },
          ]
        : [],
      notes: inv.notes,
    });
  };

  const exportStatementExcel = () => {
    const entries = data.customerStatement?.entries || [];
    exportToExcel(
      `${t('كشف_حساب', 'Account_Statement')}_${customer?.name || t('العميل', 'Customer')}`,
      allowPriceView
        ? [t('التاريخ', 'Date'), t('رقم المستند', 'Doc #'), t('البيان', 'Description'), t('مدين', 'Debit'), t('دائن', 'Credit'), t('الرصيد', 'Balance')]
        : [t('التاريخ', 'Date'), t('رقم المستند', 'Doc #'), t('البيان', 'Description')],
      entries.map((row) =>
        allowPriceView
          ? [row.date, row.docNumber, row.description, row.debit ?? 0, row.credit ?? 0, row.runningBalance ?? 0]
          : [row.date, row.docNumber, row.description]
      )
    );
  };

  const exportStatementPdf = () => {
    const stmt = data.customerStatement;
    const entries = stmt?.entries || [];
    const activeBranches = data.settings.extraSettings?.branches || [];
    const matchedBranch = activeBranches.find((b) => b.isDefault) || activeBranches[0];
    const resolvedBranchNumber = matchedBranch?.branchNumber || data.settings.branchNumber || '';
    exportHtmlToPdf({
      title: t('كشف حساب عميل', 'Customer Account Statement'),
      docTypeCategory: 'statement',
      printRole: 'customer',
      companyName: data.settings.companyName,
      companySubtitle: data.settings.companySubtitle,
      address: data.settings.address,
      phone1: data.settings.phone1,
      phone2: data.settings.phone2,
      branchName: matchedBranch?.name,
      branchNumber: resolvedBranchNumber,
      docNumber: customer?.code || customer?.id || '-',
      dateRangeText: formatLocaleDate(new Date().toISOString().split('T')[0]),
      meta: [
        { label: t('العميل', 'Customer'), value: customer?.shopName || customer?.name || currentUser?.fullName || '-' },
        ...(customer?.phone ? [{ label: t('الهاتف', 'Phone'), value: customer.phone }] : []),
      ],
      tableHeaders: allowPriceView
        ? [t('التاريخ', 'Date'), t('رقم المستند', 'Doc #'), t('البيان', 'Description'), t('مدين', 'Debit'), t('دائن', 'Credit'), t('الرصيد', 'Balance')]
        : [t('التاريخ', 'Date'), t('رقم المستند', 'Doc #'), t('البيان', 'Description')],
      tableRows: entries.map((row) =>
        allowPriceView
          ? [
              row.date,
              row.docNumber,
              `${t(row.label)}${row.description ? ` - ${t(row.description)}` : ''}`,
              Number(row.debit || 0).toFixed(2),
              Number(row.credit || 0).toFixed(2),
              Number(row.runningBalance || 0).toFixed(2),
            ]
          : [
              row.date,
              row.docNumber,
              `${t(row.label)}${row.description ? ` - ${t(row.description)}` : ''}`,
            ]
      ),
      summaryPairs:
        allowPriceView && stmt?.summary
          ? [
              { label: t('إجمالي مدين', 'Total Debit'), value: `${Number(stmt.summary.totalDebit || 0).toFixed(2)} ${data.settings.currency}` },
              { label: t('إجمالي دائن', 'Total Credit'), value: `${Number(stmt.summary.totalCredit || 0).toFixed(2)} ${data.settings.currency}` },
              { label: t('الرصيد الحالي', 'Current Balance'), value: `${Number(stmt.summary.currentBalance || 0).toFixed(2)} ${data.settings.currency}`, highlight: true },
            ]
          : [],
    });
  };

  if (mobileConfig.enableCustomerApp === false) {
    return (
      <div dir={dir} className="bg-white dark:bg-[#0E1C36] rounded-lg border border-amber-200 dark:border-amber-800/60 p-3.5 text-center space-y-2">
        <ShieldAlert className="w-10 h-10 text-amber-600 dark:text-amber-400 mx-auto" />
        <h3 className="text-sm font-black text-slate-900 dark:text-[#F3F7FC]">{t('بوابة العملاء متوقفة مؤقتاً', 'Customer Portal Temporarily Paused')}</h3>
        <p className="text-xs text-slate-600 dark:text-[#A9BCD9] leading-relaxed">
          {t(
            'تم إيقاف استقبال طلبات العملاء عبر تطبيق الموبايل مؤقتاً من إعدادات الإدارة. يرجى التواصل مع شركة تجارتي ستور لتجارة الجملة والتوزيع.',
            'Customer mobile app orders are temporarily paused by management settings. Please contact TEJARTY STORE.'
          )}
        </p>
        <button
          type="button"
          onClick={() => data.refreshData()}
          className="h-8 px-3.5 rounded-md bg-[#002888] hover:bg-[#001868] dark:bg-[#0E4BB8] dark:hover:bg-[#195FD6] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>{t('إعادة التحقق', 'Recheck')}</span>
        </button>
      </div>
    );
  }

  const renderStoreProductCard = (prod: Product, forcedUnit?: string) => {
    const units = getProductUnits(prod);
    const activeUnit = forcedUnit || selectedUnitsByProd[prod.id] || prod.baseUnit;
    const promo = data.resolveActiveOfferForProduct(prod, activeUnit);
    const effectivePrice = getEffectiveCustomerPrice(prod, activeUnit, units.find((u) => u.name === activeUnit)?.factor || 1);
    const available = isProductAvailable(prod);
    const isFav = (data.customerFavorites || []).includes(prod.id);
    const cartEntry = cartItems.find((c) => c.product.id === prod.id && c.unitName === activeUnit);
    const openAvailReq = !available
      ? (data.stockAvailabilityRequests || []).find(
          (r) =>
            r.productId === prod.id &&
            ['new', 'waiting_restock', 'back_in_stock', 'reviewed'].includes(r.status)
        )
      : undefined;

    return (
      <div
        key={`${prod.id}-${activeUnit}`}
        data-product-card="true"
        className={`relative bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200/80 dark:border-[#21375C] p-2.5 flex flex-col justify-between gap-2 shadow-2xs hover:shadow-md hover:border-[#0B3C91]/40 transition-all ${
          !available ? 'opacity-90' : ''
        }`}
      >
        {promo.hasPromo && (
          <div className="absolute top-2 start-2 z-10 bg-[#E02424] text-white text-[10px] font-black px-2 py-0.5 rounded-full shadow-xs awlad-tabular">
            {promo.discountPercent && promo.discountPercent > 0
              ? `-${Math.round(promo.discountPercent)}%`
              : promo.badgeText || t('عرض', 'Offer')}
          </div>
        )}

        <button
          type="button"
          onClick={() => data.toggleCustomerFavorite(prod.id)}
          aria-label={isFav ? t('إزالة من المفضلة', 'Remove from favorites') : t('إضافة للمفضلة', 'Add to favorites')}
          className={`absolute top-2 end-2 z-10 w-7 h-7 rounded-full flex items-center justify-center border cursor-pointer transition-colors ${
            isFav
              ? 'bg-red-50 dark:bg-red-950/60 border-red-200 dark:border-red-800 text-[#E02424]'
              : 'bg-white/95 dark:bg-[#132544]/95 border-slate-200 dark:border-[#2A436E] text-slate-400 hover:text-[#E02424]'
          }`}
        >
          <Heart className={`w-3.5 h-3.5 ${isFav ? 'fill-current' : ''}`} />
        </button>

        <button
          type="button"
          onClick={() => setDetailProduct(prod)}
          className="w-full aspect-square rounded-xl bg-[#F8FAFF] dark:bg-[#132544] border border-slate-100 dark:border-[#21375C] flex items-center justify-center overflow-hidden p-2 cursor-pointer"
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

        <div className="space-y-1.5 flex-1 flex flex-col justify-between">
          <div>
            {(prod.brand || prod.category) && (
              <p className="text-[10px] font-bold text-slate-400 dark:text-[#849BBF] truncate">
                {[prod.brand, prod.category].filter(Boolean).join(' · ')}
              </p>
            )}
            <button
              type="button"
              onClick={() => setDetailProduct(prod)}
              className="text-start w-full text-xs font-black text-[#0B2A6B] dark:text-[#F3F7FC] line-clamp-2 leading-snug min-h-[2.1rem] hover:underline cursor-pointer"
            >
              {prod.name}
            </button>
            <div className="flex items-center justify-between gap-1 mt-1">
              {units.length > 1 ? (
                <select
                  value={activeUnit}
                  onChange={(e) =>
                    setSelectedUnitsByProd((prev) => ({ ...prev, [prod.id]: e.target.value }))
                  }
                  className="text-[10px] font-bold px-2 py-0.5 rounded-full border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] text-slate-700 dark:text-[#DCE6F5] outline-none"
                >
                  {units.map((u) => (
                    <option key={u.name} value={u.name}>
                      {u.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="inline-block text-[10px] font-bold px-2 py-0.5 rounded-full border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#132544] text-slate-600 dark:text-[#A9BCD9]">
                  {activeUnit}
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
                    promo.hasPromo ? 'text-[#D61F26] dark:text-[#FF8A8A]' : 'text-[#0B3C91] dark:text-[#85B8FF]'
                  }`}
                >
                  {effectivePrice !== null ? `${formatLocaleNumber(effectivePrice)} ${data.settings.currency}` : t('حسب التسعير', 'Per pricing')}
                </strong>
                {promo.hasPromo && (
                  <span className="text-[10px] font-bold text-slate-400 line-through">
                    {formatLocaleNumber(promo.regularPrice)}
                  </span>
                )}
              </div>
              {promo.hasPromo && promo.badgeText && (
                <p className="text-[10px] font-bold text-[#C81E1E] dark:text-red-300 truncate">
                  {promo.badgeText}
                </p>
              )}
            </div>
          ) : (
            <p className="text-[10px] text-slate-400 pt-0.5">{t('السعر عند الاعتماد', 'Price upon approval')}</p>
          )}

          {!available ? (
            <button
              type="button"
              disabled={Boolean(openAvailReq)}
              onClick={() => openAvailabilityModal(prod)}
              className="w-full h-9 rounded-full bg-amber-600 hover:bg-amber-700 disabled:bg-slate-200 dark:disabled:bg-[#132544] disabled:text-slate-500 dark:disabled:text-[#97AECE] text-white text-[11px] font-black flex items-center justify-center gap-1 px-2 cursor-pointer transition-colors"
            >
              <span className="truncate">
                {openAvailReq
                  ? openAvailReq.isLocalPending ||
                    openAvailReq.syncStatus === 'pending' ||
                    openAvailReq.syncStatus === 'failed'
                    ? t('محفوظ محليًا – سيُرسل عند عودة الإنترنت', 'Saved locally – sends when online')
                    : t('تم إرسال طلبك – بانتظار التوفير', 'Requested – Waiting Restock')
                  : t('اطلب نوفرهالك', 'Request Availability')}
              </span>
            </button>
          ) : cartEntry ? (
            <div className="flex items-center justify-between gap-1 bg-[#EEF3FA] dark:bg-[#132544] border border-[#0B3C91]/25 dark:border-[#2A436E] rounded-full p-1">
              <button
                type="button"
                onClick={() => handleUpdateCartByKey(prod.id, activeUnit, 1)}
                className="w-7 h-7 rounded-full bg-[#0B3C91] hover:bg-[#082B6B] dark:bg-[#1659C8] text-white flex items-center justify-center cursor-pointer"
                aria-label={t('زيادة الكمية', 'Increase quantity')}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <span className="text-xs font-black text-[#0B2A6B] dark:text-[#85B8FF] awlad-tabular">
                {formatLocaleNumber(cartEntry.quantity)}
              </span>
              <button
                type="button"
                onClick={() => handleUpdateCartByKey(prod.id, activeUnit, -1)}
                className="w-7 h-7 rounded-full bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#2A436E] text-slate-700 dark:text-[#DCE6F5] flex items-center justify-center cursor-pointer"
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
                handleAddToCart(prod, activeUnit, 1, origin.rect, origin.imageUrl);
              }}
              className="w-full h-9 rounded-full bg-[#0B3C91] hover:bg-[#082B6B] active:scale-[0.96] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] text-white text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer transition-all shadow-2xs"
            >
              <ShoppingCart className="w-3.5 h-3.5" />
              <span>{t('أضف للسلة', 'Add to cart')}</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  const showStoreSearchBar = !hideHeaderSearch && ['categories', 'offers', 'favorites'].includes(activeTab);

  return (
    <div dir={dir} className="space-y-3">

      {/* Long Search Bar + Barcode Scan (when header search is not unified in parent shell) */}
      {showStoreSearchBar && (
        <div className="flex items-center gap-1.5 bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] rounded-full p-1 shadow-xs">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate-400 dark:text-[#849BBF] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('ابحث عن صنف أو شركة أو منتج...', 'Search for item, brand, or product...')}
              className="w-full h-8 ps-9 pe-7 rounded-full bg-slate-50 dark:bg-[#10203D] text-xs font-bold text-slate-900 dark:text-[#EEF4FC] outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute end-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-[#DCE6F5] cursor-pointer"
                aria-label={t('مسح البحث', 'Clear search')}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setIsBarcodeScannerOpen(true)}
            className="h-8 min-w-[36px] px-2.5 rounded-full bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E] text-[#0B3C91] dark:text-[#85B8FF] flex items-center justify-center cursor-pointer shrink-0"
            title={t('بحث بالباركود', 'Search by barcode')}
            aria-label={t('بحث بالباركود', 'Search by barcode')}
          >
            <Barcode className="w-4 h-4" />
          </button>
        </div>
      )}

      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          className="fixed bottom-[76px] md:bottom-6 inset-x-0 z-[110] flex justify-center px-3 pointer-events-none"
        >
          <div
            className={`max-w-sm w-full sm:w-auto px-3.5 py-2.5 rounded-2xl border text-xs font-black flex items-center gap-2 shadow-lg pointer-events-auto backdrop-blur-xs transition-all ${
              feedback.type === 'success'
                ? 'bg-[#0B224C]/95 border-[#E8B838]/70 text-white'
                : feedback.type === 'warning'
                ? 'bg-amber-50 dark:bg-amber-950/95 border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-100'
                : 'bg-red-600/95 border-red-400 text-white'
            }`}
          >
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-[#E8B838] shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span className="leading-snug">{feedback.text}</span>
          </div>
        </div>
      )}

      {/* Persistent Account Activation Status & Customer Service Card for Unactivated Customers */}
      {!isAccountActivated && (
        <div
          role="status"
          className={`p-3 rounded-2xl border space-y-2 text-xs ${
            customerAccountStatus === 'rejected'
              ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800 text-red-900 dark:text-red-200'
              : 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-700/70 text-amber-900 dark:text-amber-100'
          }`}
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-0.5 flex-1">
              <p className="font-black">
                {customerAccountStatus === 'rejected'
                  ? t('تم رفض طلب تفعيل الحساب', 'Account Activation Rejected')
                  : t('بانتظار تفعيل الإدارة', 'Pending Admin Activation')}
              </p>
              <p className="text-[11px] font-semibold leading-snug">
                {customerAccountStatus === 'rejected'
                  ? customerRejectionReason
                    ? `${t('السبب:', 'Reason:')} ${customerRejectionReason}`
                    : t('يرجى التواصل مع خدمة العملاء لمراجعة بيانات حسابك.', 'Please contact customer service to review your account.')
                  : t(
                      'يمكنك تصفح المنتجات والعروض الآن، ولإرسال طلبات الشراء يرجى انتظار تفعيل الحساب أو التواصل مع خدمة العملاء.',
                      'You can browse products now. To place purchase orders, please wait for admin activation or contact customer service.'
                    )}
              </p>
            </div>
          </div>

          <div className="pt-1 border-t border-current/15 space-y-1.5">
            <p className="text-[11px] font-black">{t('خدمة العملاء', 'Customer Service')}</p>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={isSendingContactReq}
                onClick={() => void handleRequestAdminContact()}
                className="h-8 px-3 rounded-full bg-[#0B3C91] hover:bg-[#082F7A] text-white text-[11px] font-black flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                <span>
                  {isSendingContactReq
                    ? t('جاري الإرسال...', 'Sending...')
                    : t('التواصل مع خدمة العملاء', 'Contact Customer Service')}
                </span>
              </button>
              {supportPhone && (
                <a
                  href={`tel:${supportPhone}`}
                  className="h-8 px-2.5 rounded-full bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#21375C] text-slate-800 dark:text-[#F3F7FC] text-[11px] font-bold flex items-center gap-1"
                  dir="ltr"
                >
                  <Phone className="w-3.5 h-3.5 text-emerald-600" />
                  <span>{supportPhone}</span>
                </a>
              )}
              {supportWhatsapp && (
                <a
                  href={`https://wa.me/${supportWhatsapp}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-8 px-2.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center gap-1"
                >
                  <span>{t('واتساب', 'WhatsApp')}</span>
                </a>
              )}
              {(contactReqSentCount ?? customer?.contactRequestCount ?? 0) > 0 && (
                <span className="text-[10px] font-bold opacity-85">
                  {t('تم إرسال طلب تواصل', 'Request sent')} ({formatLocaleNumber(contactReqSentCount ?? Number(customer?.contactRequestCount || 0))})
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 1: STOREFRONT HOME */}
      {activeTab === 'home' && (
        <CustomerStorefrontHome
          storefront={storefront}
          marketingCatalog={marketingCatalog}
          products={activeProducts}
          productGroups={data.productGroups || []}
          categories={data.categories || []}
          warehouses={data.warehouses}
          availabilityRequests={data.stockAvailabilityRequests || []}
          currency={data.settings.currency}
          allowPriceView={allowPriceView}
          favoriteIds={data.customerFavorites || []}
          cartItems={cartItems}
          selectedUnitsByProd={selectedUnitsByProd}
          searchQuery={searchQuery}
          hideHeaderBrandIdentity={Boolean(hideHeaderSearch)}
          hideInlineSearch={Boolean(hideHeaderSearch)}
          onSearchChange={setSearchQuery}
          onOpenBarcodeScanner={() => setIsBarcodeScannerOpen(true)}
          onSelectUnit={(pid, unit) =>
            setSelectedUnitsByProd((prev) => ({ ...prev, [pid]: unit }))
          }
          onAddToCart={(prod, unit, qty, rect, imageUrl) => handleAddToCart(prod, unit, qty, rect, imageUrl)}
          onUpdateCartItemQty={handleUpdateCartByKey}
          onToggleFavorite={(pid) => data.toggleCustomerFavorite(pid)}
          onRequestAvailability={openAvailabilityModal}
          onNavigateTab={(tab) => onTabChange(tab)}
          onOpenCategory={(catName, displayProductIds) => {
            setSelectedMarketingCollectionId(null);
            setSelectedBrandId(null);
            setShowAllSectionProducts(false);
            setSelectedGroupId('all');
            setSelectedCategory(catName);
            setSelectedDisplayProductIds(displayProductIds || null);
            onTabChange('categories');
          }}
          onOpenMarketingCollection={(colId) => {
            setSelectedMarketingCollectionId(colId);
            setSelectedBrandId(null);
            setShowAllSectionProducts(false);
            setSelectedGroupId('all');
            setSelectedCategory('all');
            setSelectedDisplayProductIds(null);
            onTabChange('categories');
          }}
          onOpenMarketingBrand={(brandId, colId) => {
            setSelectedMarketingCollectionId(colId || null);
            setSelectedBrandId(brandId);
            setShowAllSectionProducts(false);
            setSelectedGroupId('all');
            setSelectedCategory('all');
            setSelectedDisplayProductIds(null);
            onTabChange('categories');
          }}
          onOpenMarketingOffer={(offer) => setSelectedMarketingOffer(offer)}
          resolveOfferForProduct={data.resolveActiveOfferForProduct}
        />
      )}

      {/* TAB 2: CATEGORIES (القسم الرئيسي -> الشركة / العلامة التجارية -> المنتجات) */}
      {activeTab === 'categories' && (
        <div className="space-y-2">
          {/* Marketing Hierarchical Drill-Down */}
          {(marketingCollections.length > 0 || selectedBrandObj) && (
            <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-2 space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1 flex-wrap text-xs font-black">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedMarketingCollectionId(null);
                      setSelectedBrandId(null);
                      setShowAllSectionProducts(false);
                      setSelectedCategory('all');
                      setSelectedDisplayProductIds(null);
                    }}
                    className={`px-2 py-1 rounded-md cursor-pointer ${
                      !selectedMarketingCollection && !selectedBrandObj
                        ? 'bg-[#003589] text-white'
                        : 'bg-slate-100 dark:bg-[#132544] text-[#011E58] dark:text-[#85B8FF]'
                    }`}
                  >
                    {t('الرئيسية', 'Home')}
                  </button>
                  {marketingBreadcrumb.map((node, i) => {
                    const isLast = i === marketingBreadcrumb.length - 1 && !selectedBrandObj;
                    return (
                      <React.Fragment key={node.id}>
                        <span className="text-slate-400">{isRtl ? '←' : '→'}</span>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedMarketingCollectionId(node.id);
                            setSelectedBrandId(null);
                            setShowAllSectionProducts(false);
                          }}
                          className={`px-2 py-1 rounded-md cursor-pointer ${
                            isLast
                              ? 'bg-[#003589] text-white'
                              : 'bg-slate-100 dark:bg-[#132544] text-[#011E58] dark:text-[#85B8FF]'
                          }`}
                        >
                          {node.name}
                        </button>
                      </React.Fragment>
                    );
                  })}
                  {selectedBrandObj && (
                    <>
                      <span className="text-slate-400">{isRtl ? '←' : '→'}</span>
                      <span className="px-2 py-1 rounded-md bg-[#003589] text-white inline-flex items-center gap-1">
                        <Building2 className="w-3 h-3" />
                        <span>{selectedBrandObj.name}</span>
                      </span>
                    </>
                  )}
                </div>

                {(selectedMarketingCollection || selectedBrandObj) && (
                  <button
                    type="button"
                    onClick={() => {
                      if (selectedBrandObj) {
                        setSelectedBrandId(null);
                        setShowAllSectionProducts(false);
                      } else if (selectedMarketingCollection) {
                        setSelectedMarketingCollectionId(selectedMarketingCollection.parentId || null);
                        setSelectedBrandId(null);
                        setShowAllSectionProducts(false);
                      }
                    }}
                    className="text-[11px] font-black text-[#003589] dark:text-[#85B8FF] flex items-center gap-1 cursor-pointer"
                  >
                    <BackArrow className="w-3.5 h-3.5" />
                    <span>{t('رجوع', 'Back')}</span>
                  </button>
                )}
              </div>

              {selectedMarketingCollection && (
                <div className="flex items-center gap-2.5 p-2 rounded-lg bg-[#EEF3FA]/70 dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E]">
                  <div className="w-14 h-14 rounded-lg bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] overflow-hidden flex items-center justify-center shrink-0">
                    <ResilientImage
                      rawUrl={selectedMarketingCollection.imageUrl}
                      cacheKind="marketing"
                      cachedMap={cachedMarketingMedia}
                      alt={selectedMarketingCollection.name}
                      className="w-full h-full object-cover"
                      fallback={<FolderTree className="w-6 h-6 text-[#003589] dark:text-[#85B8FF]" />}
                    />
                  </div>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <h2 className="text-xs sm:text-sm font-black text-slate-900 dark:text-[#F3F7FC] truncate">
                      {selectedMarketingCollection.name}
                      {selectedBrandObj ? ` · ${selectedBrandObj.name}` : ''}
                    </h2>
                    {selectedMarketingCollection.description && (
                      <p className="text-[11px] text-slate-600 dark:text-[#A9BCD9] line-clamp-2">
                        {selectedMarketingCollection.description}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2 text-[10px] font-bold text-[#011E58] dark:text-[#85B8FF] awlad-tabular">
                      <span>{formatLocaleNumber(filteredProducts.length)} {t('منتج', 'products')}</span>
                      {currentSectionBrands.length > 0 && (
                        <span>· {formatLocaleNumber(currentSectionBrands.length)} {t('شركات', 'brands')}</span>
                      )}
                      {currentSubCollections.length > 0 && (
                        <span>· {formatLocaleNumber(currentSubCollections.length)} {t('أقسام فرعية', 'sub-sections')}</span>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Subsections inside current Section (or Root Sections at top level) */}
              {currentSubCollections.length > 0 && !selectedBrandObj && (
                <div className="space-y-1 pt-1">
                  {selectedMarketingCollection && (
                    <p className="text-[11px] font-black text-slate-700 dark:text-[#A9BCD9] px-0.5">
                      {t('الأقسام الفرعية', 'Subsections')}
                    </p>
                  )}
                  <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2.5">
                    {currentSubCollections.map((sub) => (
                        <button
                          key={sub.id}
                          type="button"
                          onClick={() => {
                            setSelectedMarketingCollectionId(sub.id);
                            setSelectedBrandId(null);
                            setShowAllSectionProducts(false);
                            setSelectedGroupId('all');
                            setSelectedCategory('all');
                            setSelectedDisplayProductIds(null);
                          }}
                          className="group flex flex-col items-center gap-1.5 text-center cursor-pointer p-1"
                        >
                          <div className="w-full aspect-square rounded-full bg-white dark:bg-[#132544] border-2 border-slate-100 dark:border-[#21375C] group-hover:border-[#003589] shadow-xs overflow-hidden flex items-center justify-center transition-colors">
                            <ResilientImage
                              rawUrl={sub.imageUrl}
                              cacheKind="marketing"
                              cachedMap={cachedMarketingMedia}
                              alt={sub.name}
                              className="w-full h-full object-cover"
                              fallback={<FolderTree className="w-7 h-7 text-[#003589]/70 dark:text-[#85B8FF]" />}
                            />
                          </div>
                          <span className="text-[11px] font-black text-slate-900 dark:text-[#F3F7FC] line-clamp-2 leading-tight min-h-[1.75rem]">
                            {sub.name}
                          </span>
                        </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Strict Level 2: Linked Brands / Companies inside Selected Section */}
              {selectedMarketingCollection && currentSectionBrands.length > 0 && !selectedBrandObj && (
                <div className="space-y-1.5 pt-1 border-t border-slate-100 dark:border-[#1B2F52]">
                  <div className="flex items-center justify-between px-0.5">
                    <h3 className="text-xs font-black text-[#011E58] dark:text-[#85B8FF] flex items-center gap-1.5">
                      <Building2 className="w-3.5 h-3.5" />
                      <span>{t('اختر الشركة / العلامة التجارية داخل القسم', 'Select Company / Brand in Section')}</span>
                    </h3>
                    {filteredProducts.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowAllSectionProducts((v) => !v)}
                        className="text-[11px] font-bold text-[#003589] dark:text-[#85B8FF] cursor-pointer"
                      >
                        {showAllSectionProducts
                          ? t('إخفاء قائمة الأصناف', 'Hide All Products')
                          : t('عرض كل أصناف القسم', 'Show All Section Items')}
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                    {currentSectionBrands.map(({ brand, sectionProductCount }) => (
                        <button
                          key={brand.id}
                          type="button"
                          onClick={() => {
                            setSelectedBrandId(brand.id);
                            setShowAllSectionProducts(true);
                          }}
                          className="p-2 rounded-lg border border-slate-200 dark:border-[#21375C] hover:border-[#003589] bg-slate-50/70 dark:bg-[#10203D] flex items-center gap-2 text-start cursor-pointer transition-colors"
                        >
                          <div className="w-10 h-10 rounded-md bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] overflow-hidden flex items-center justify-center shrink-0 p-0.5">
                            <ResilientImage
                              rawUrl={brand.logoUrl}
                              cacheKind="marketing"
                              cachedMap={cachedMarketingMedia}
                              alt={brand.name}
                              className="w-full h-full object-contain"
                              fallback={<Building2 className="w-5 h-5 text-[#003589]/70 dark:text-[#85B8FF]" />}
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <span className="block text-xs font-black text-slate-900 dark:text-[#F3F7FC] truncate">
                              {brand.name}
                            </span>
                            <span className="block text-[10px] font-bold text-slate-500 dark:text-[#97AECE] awlad-tabular">
                              {formatLocaleNumber(sectionProductCount)} {t('صنف', 'items')}
                            </span>
                          </div>
                        </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 3-Level Dynamic Hierarchy (1. Main Departments -> 2. Groups -> 3. Products) */}
          {!selectedMarketingCollection && (
            <div className="space-y-3">
              {/* Breadcrumb & Back Navigation */}
              <div className="bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200 dark:border-[#21375C] px-3 py-2 flex items-center justify-between gap-2 flex-wrap shadow-2xs">
                <div className="flex items-center gap-1.5 flex-wrap text-xs font-black">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedGroupId('all');
                      setSelectedCategory('all');
                      setSelectedCategoryId('');
                      setSelectedDisplayProductIds(null);
                    }}
                    className={`px-2.5 py-1 rounded-lg cursor-pointer transition-colors ${
                      selectedGroupId === 'all' && selectedCategory === 'all' && !selectedDisplayProductIds
                        ? 'bg-[#003589] text-white'
                        : 'bg-slate-100 dark:bg-[#132544] text-[#011E58] dark:text-[#85B8FF] hover:bg-slate-200'
                    }`}
                  >
                    {t('الأقسام الرئيسية', 'Main Departments')}
                  </button>
                  {selectedGroupObj && (
                    <>
                      <span className="text-slate-400">{isRtl ? '←' : '→'}</span>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedCategory('all');
                          setSelectedCategoryId('');
                          setSelectedDisplayProductIds(null);
                        }}
                        className={`px-2.5 py-1 rounded-lg cursor-pointer transition-colors ${
                          selectedCategory === 'all' && !selectedDisplayProductIds
                            ? 'bg-[#003589] text-white'
                            : 'bg-slate-100 dark:bg-[#132544] text-[#011E58] dark:text-[#85B8FF] hover:bg-slate-200'
                        }`}
                      >
                        {selectedGroupObj.name}
                      </button>
                    </>
                  )}
                  {(selectedCategory !== 'all' || selectedDisplayProductIds) && (
                    <>
                      <span className="text-slate-400">{isRtl ? '←' : '→'}</span>
                      <span className="px-2.5 py-1 rounded-lg bg-[#003589] text-white">
                        {selectedCategory}
                      </span>
                    </>
                  )}
                </div>

                {(selectedGroupId !== 'all' || selectedCategory !== 'all' || selectedDisplayProductIds) && (
                  <button
                    type="button"
                    onClick={() => {
                      if (selectedCategory !== 'all' || selectedDisplayProductIds) {
                        setSelectedCategory('all');
                        setSelectedCategoryId('');
                        setSelectedDisplayProductIds(null);
                      } else if (selectedGroupId !== 'all') {
                        setSelectedGroupId('all');
                      }
                    }}
                    className="text-xs font-black text-[#003589] dark:text-[#85B8FF] flex items-center gap-1 cursor-pointer"
                  >
                    <BackArrow className="w-3.5 h-3.5" />
                    <span>{t('رجوع', 'Back')}</span>
                  </button>
                )}
              </div>

              {/* LEVEL 1: Main Departments 3-Column Rounded White Cards */}
              {selectedGroupId === 'all' && selectedCategory === 'all' && !selectedDisplayProductIds && activeGroups.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between px-0.5">
                    <h2 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
                      {t('تصفح الأقسام الرئيسية', 'Browse Main Departments')}
                    </h2>
                    <span className="text-[11px] font-bold text-slate-500 dark:text-[#97AECE] awlad-tabular">
                      {formatLocaleNumber(activeGroups.length)} {t('قسم', 'departments')}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2.5 sm:gap-3">
                    {activeGroups.map((g) => (
                        <button
                          key={g.id}
                          type="button"
                          onClick={() => {
                            setSelectedGroupId(g.id);
                            setSelectedCategory('all');
                            setSelectedCategoryId('');
                            setSelectedDisplayProductIds(null);
                          }}
                          className="group bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200/90 dark:border-[#21375C] hover:border-[#003589] dark:hover:border-[#3B82F6] shadow-xs hover:shadow-md p-2.5 sm:p-3 flex flex-col items-center gap-2 text-center cursor-pointer transition-all"
                        >
                          <div className="w-full aspect-square rounded-xl bg-slate-50 dark:bg-[#132544] border border-slate-100 dark:border-[#21375C] overflow-hidden flex items-center justify-center p-2">
                            <ResilientImage
                              rawUrl={g.image}
                              cacheKind="group"
                              cacheId={g.id}
                              cachedMap={cachedTaxonomyMedia}
                              alt={g.name}
                              className="w-full h-full object-contain group-hover:scale-105 transition-transform"
                              fallback={<LayoutGrid className="w-8 h-8 text-[#003589]/45 dark:text-[#85B8FF]/60" />}
                            />
                          </div>
                          <span className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] line-clamp-2 leading-tight min-h-[2rem] flex items-center justify-center">
                            {g.name}
                          </span>
                        </button>
                    ))}
                  </div>
                </div>
              )}

              {/* LEVEL 2: Groups inside selected Main Department (or ungrouped categories if no groups exist) */}
              {selectedCategory === 'all' &&
                !selectedDisplayProductIds &&
                ((selectedGroupId !== 'all' && activeDepartmentCategories.length > 0) ||
                  (selectedGroupId === 'all' && (activeGroups.length === 0 || activeDepartmentCategories.length > 0))) && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between px-0.5">
                      <h2 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
                        {selectedGroupObj
                          ? `${t('مجموعات', 'Groups in')} ${selectedGroupObj.name}`
                          : activeGroups.length > 0
                          ? t('مجموعات أخرى', 'Other Groups')
                          : t('المجموعات', 'Groups')}
                      </h2>
                      <span className="text-[11px] font-bold text-slate-500 dark:text-[#97AECE] awlad-tabular">
                        {formatLocaleNumber(
                          selectedGroupId !== 'all'
                            ? activeDepartmentCategories.length
                            : activeGroups.length > 0
                            ? activeDepartmentCategories.length
                            : imageCategoryTiles.length
                        )}{' '}
                        {t('مجموعة', 'groups')}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2.5 sm:gap-3">
                      {(selectedGroupId !== 'all' || activeGroups.length > 0
                        ? activeDepartmentCategories
                        : imageCategoryTiles
                      ).map((tile) => {
                        const isDisplay = Boolean(tile.productIds);
                        const taxId = isDisplay ? String(tile.id).replace(/^disp-/, '') : tile.id;
                        return (
                          <button
                            key={tile.id}
                            type="button"
                            onClick={() => {
                              if (tile.productIds) {
                                setSelectedCategory(tile.name);
                                setSelectedCategoryId(tile.id);
                                setSelectedDisplayProductIds(tile.productIds);
                              } else {
                                setSelectedDisplayProductIds(null);
                                setSelectedCategoryId(tile.id);
                                setSelectedCategory(tile.rawCategoryName);
                              }
                            }}
                            className="group bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200/90 dark:border-[#21375C] hover:border-[#003589] dark:hover:border-[#3B82F6] shadow-xs hover:shadow-md p-2.5 sm:p-3 flex flex-col items-center gap-2 text-center cursor-pointer transition-all"
                          >
                            <div className="w-full aspect-square rounded-xl bg-slate-50 dark:bg-[#132544] border border-slate-100 dark:border-[#21375C] overflow-hidden flex items-center justify-center p-2">
                              <ResilientImage
                                rawUrl={tile.imageUrl}
                                cacheKind={isDisplay ? 'display' : 'category'}
                                cacheId={taxId}
                                cachedMap={cachedTaxonomyMedia}
                                alt={tile.name}
                                className="w-full h-full object-contain group-hover:scale-105 transition-transform"
                                fallback={<FolderTree className="w-8 h-8 text-[#003589]/45 dark:text-[#85B8FF]/60" />}
                              />
                            </div>
                            <span className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] line-clamp-2 leading-tight min-h-[2rem] flex items-center justify-center">
                              {tile.name}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

              {/* Display Categories (if configured by storefront admin and at top level) */}
              {selectedGroupId === 'all' &&
                selectedCategory === 'all' &&
                !selectedDisplayProductIds &&
                (storefront?.displayCategories || []).filter((dc) => dc.isActive !== false && dc.name).length > 0 &&
                activeGroups.length > 0 && (
                  <div className="space-y-2">
                    <h2 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] px-0.5">
                      {t('تصنيفات مختارة', 'Featured Categories')}
                    </h2>
                    <div className="grid grid-cols-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2.5 sm:gap-3">
                      {(storefront?.displayCategories || [])
                        .filter((dc) => dc.isActive !== false && dc.name)
                        .map((dc) => (
                            <button
                              key={dc.id}
                              type="button"
                              onClick={() => {
                                setSelectedCategory(dc.name);
                                setSelectedCategoryId(dc.id);
                                setSelectedDisplayProductIds(dc.productIds || []);
                              }}
                              className="group bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200/90 dark:border-[#21375C] hover:border-[#003589] shadow-xs hover:shadow-md p-2.5 sm:p-3 flex flex-col items-center gap-2 text-center cursor-pointer transition-all"
                            >
                              <div className="w-full aspect-square rounded-xl bg-slate-50 dark:bg-[#132544] border border-slate-100 dark:border-[#21375C] overflow-hidden flex items-center justify-center p-2">
                                <ResilientImage
                                  rawUrl={dc.imageUrl}
                                  cacheKind="display"
                                  cacheId={dc.id}
                                  cachedMap={cachedTaxonomyMedia}
                                  alt={dc.name}
                                  className="w-full h-full object-contain group-hover:scale-105 transition-transform"
                                  fallback={<LayoutGrid className="w-8 h-8 text-[#003589]/45 dark:text-[#85B8FF]/60" />}
                                />
                              </div>
                              <span className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] line-clamp-2 leading-tight min-h-[2rem] flex items-center justify-center">
                                {dc.name}
                              </span>
                            </button>
                        ))}
                    </div>
                  </div>
                )}
            </div>
          )}

          {/* LEVEL 3: Products Grid (always visible when inside a group/category, searching, or when no subcategories exist) */}
          {(selectedMarketingCollection
            ? Boolean(
                selectedBrandObj ||
                  currentSectionBrands.length === 0 ||
                  showAllSectionProducts ||
                  searchQuery.trim().length > 0
              )
            : Boolean(
                selectedCategory !== 'all' ||
                  selectedDisplayProductIds ||
                  searchQuery.trim().length > 0 ||
                  selectedGroupId !== 'all' ||
                  (selectedGroupId === 'all' && activeGroups.length === 0 && activeDepartmentCategories.length === 0)
              )) && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between px-0.5">
                <h3 className="text-xs font-black text-slate-600 dark:text-[#A9BCD9]">
                  {selectedMarketingCollection && selectedBrandObj
                    ? `${selectedMarketingCollection.name} · ${selectedBrandObj.name}`
                    : selectedBrandObj
                    ? selectedBrandObj.name
                    : selectedMarketingCollection
                    ? selectedMarketingCollection.name
                    : selectedCategory !== 'all'
                    ? selectedCategory
                    : selectedGroupObj
                    ? selectedGroupObj.name
                    : t('نتائج البحث', 'Search Results')}{' '}
                  ({formatLocaleNumber(filteredProducts.length)})
                </h3>
                {selectedCategoryId && null}
              </div>
              {filteredProducts.length === 0 ? (
                <div className="bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200 dark:border-[#21375C] p-4 text-center text-xs text-slate-500 dark:text-[#97AECE]">
                  {t('لا توجد أصناف مطابقة في هذا القسم.', 'No matching products in this category.')}
                </div>
              ) : (
                <InfiniteScrollSection
                  items={filteredProducts}
                  getKey={(p) => String(p.id)}
                  resetKey={`${selectedCategoryId || ''}::${selectedBrandId || ''}::${selectedMarketingCollectionId || ''}::${searchQuery}`}
                  serverEntity="products"
                  serverEnabled={!selectedBrandId && !selectedMarketingCollectionId}
                  serverSearch={searchQuery}
                  serverFilters={
                    selectedCategoryId
                      ? { categoryId: selectedCategoryId }
                      : undefined
                  }
                >
                  {(visibleProducts) => (
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2.5">
                      {visibleProducts.map((p) => renderStoreProductCard(p))}
                    </div>
                  )}
                </InfiniteScrollSection>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: OFFERS */}
      {activeTab === 'offers' && (
        <div className="space-y-2.5">
          <div className="flex items-center gap-1.5 px-0.5">
            <Tag className="w-4 h-4 text-[#C81E1E]" />
            <h2 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
              {storefront?.offersSectionTitle || t('العروض والخصومات الحالية', 'Active Offers')}
            </h2>
          </div>

          {activeMarketingOffers.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {activeMarketingOffers
                .filter((o) => {
                  const q = searchQuery.trim().toLowerCase();
                  return (
                    !q ||
                    o.title.toLowerCase().includes(q) ||
                    (o.description || '').toLowerCase().includes(q)
                  );
                })
                .map((offer) => {
                  const cover = offer.images?.find((i) => i.isPrimary) || offer.images?.[0];
                  return (
                    <button
                      key={offer.id}
                      type="button"
                      onClick={() => setSelectedMarketingOffer(offer)}
                      className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] hover:border-[#003589] overflow-hidden text-start flex flex-col cursor-pointer transition-colors"
                    >
                      <div className="relative w-full aspect-[16/9] bg-[#06183A] overflow-hidden flex items-center justify-center">
                        <ResilientImage
                          rawUrl={cover?.imageUrl}
                          cacheKind="marketing"
                          cachedMap={cachedMarketingMedia}
                          alt={offer.title}
                          className="w-full h-full object-contain"
                          fallback={<Tag className="w-7 h-7 text-[#85B8FF]" />}
                        />
                        {offer.badgeText && (
                          <span className="absolute top-2 start-2 bg-[#C81E1E] text-white text-[10px] font-black px-2 py-0.5 rounded shadow-xs">
                            {offer.badgeText}
                          </span>
                        )}
                        {offer.images && offer.images.length > 1 && (
                          <span className="absolute bottom-2 end-2 bg-black/65 text-white text-[10px] font-black px-2 py-0.5 rounded awlad-tabular">
                            {formatLocaleNumber(offer.images.length)} {t('صور', 'imgs')}
                          </span>
                        )}
                      </div>
                      <div className="p-2.5 space-y-1">
                        <h3 className="text-xs sm:text-sm font-black text-slate-900 dark:text-[#F3F7FC]">
                          {offer.title}
                        </h3>
                        {offer.description && (
                          <p className="text-[11px] text-slate-500 dark:text-[#97AECE] line-clamp-2">
                            {offer.description}
                          </p>
                        )}
                        {offer.endsAt && (
                          <p className="text-[10px] font-bold text-[#003589] dark:text-[#85B8FF] flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            <span>
                              {t('ينتهي:', 'Ends:')} {formatLocaleDateTime(offer.endsAt)}
                            </span>
                          </p>
                        )}
                      </div>
                    </button>
                  );
                })}
            </div>
          )}

          {offerItems.filter(({ product }) => {
            const q = searchQuery.trim().toLowerCase();
            return !q || product.name.toLowerCase().includes(q) || product.code.toLowerCase().includes(q);
          }).length === 0 && activeMarketingOffers.length === 0 ? (
            <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-3 text-center space-y-2 text-xs text-slate-500 dark:text-[#97AECE]">
              <Tag className="w-7 h-7 text-slate-300 dark:text-[#6E89B2] mx-auto" />
              <p className="font-bold">{t('لا توجد عروض نشطة حالياً — يمكنك تصفح الأقسام والمنتجات.', 'No active offers right now — browse categories and products.')}</p>
              <button
                type="button"
                onClick={() => onTabChange('categories')}
                className="h-8 px-3 rounded-md bg-[#003589] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] text-white font-bold cursor-pointer"
              >
                {t('تصفح الأقسام', 'Browse Categories')}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2.5">
              {offerItems
                .filter(({ product }) => {
                  const q = searchQuery.trim().toLowerCase();
                  return !q || product.name.toLowerCase().includes(q) || product.code.toLowerCase().includes(q);
                })
                .map(({ product, unitName }) => renderStoreProductCard(product, unitName))}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: FAVORITES */}
      {activeTab === 'favorites' && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between px-0.5">
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-5 rounded-full bg-[#FACC15]" aria-hidden="true" />
              <Heart className="w-4 h-4 text-[#E02424] fill-current" />
              <h2 className="text-sm font-black text-[#0B2A6B] dark:text-[#F3F7FC]">
                {t('المنتجات المفضلة', 'My Favorites')} ({formatLocaleNumber(favoriteProducts.length)})
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onTabChange('account')}
              className="text-xs font-black text-[#0B3C91] dark:text-[#85B8FF] flex items-center gap-1 cursor-pointer"
            >
              <BackArrow className="w-3.5 h-3.5" />
              <span>{t('حسابي', 'Account')}</span>
            </button>
          </div>

          {favoriteProducts.length === 0 ? (
            <div className="bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200 dark:border-[#21375C] p-5 text-center space-y-2.5 text-xs text-slate-500 dark:text-[#97AECE]">
              <Heart className="w-8 h-8 text-slate-300 dark:text-[#6E89B2] mx-auto" />
              <p className="font-bold">{t('لم تضف أي أصناف إلى المفضلة بعد.', 'You have not added any products to favorites yet.')}</p>
              <button
                type="button"
                onClick={() => onTabChange('home')}
                className="h-9 px-4 rounded-full bg-[#0B3C91] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] text-white font-black cursor-pointer"
              >
                {t('استكشاف المنتجات', 'Explore Products')}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2.5">
              {favoriteProducts
                .filter((p) => {
                  const q = searchQuery.trim().toLowerCase();
                  return !q || p.name.toLowerCase().includes(q) || p.code.toLowerCase().includes(q);
                })
                .map((p) => renderStoreProductCard(p))}
            </div>
          )}
        </div>
      )}

      {/* TAB 5: LEGACY MORE ROUTE (forwards smoothly to Account Hub) */}
      {activeTab === 'more' && (
        <CustomerMoreScreen
          allowPriceView={allowPriceView}
          ordersCount={myOrders.length}
          availabilityCount={(data.stockAvailabilityRequests || []).length}
          backInStockCount={
            (data.stockAvailabilityRequests || []).filter((r) => r.status === 'back_in_stock').length
          }
          invoicesCount={myInvoices.length}
          favoritesCount={favoriteProducts.length}
          onOpenSection={(section) => {
            if (section === 'orders') {
              setOrdersSubTab('orders');
              onTabChange('orders');
            } else if (section === 'availability') {
              setOrdersSubTab('availability');
              onTabChange('orders');
            } else if (section === 'favorites') onTabChange('favorites');
            else if (section === 'invoices') {
              setAccountView('invoices');
              onTabChange('account');
            } else if (section === 'statement') {
              setAccountView('statement');
              data.refreshCustomerStatement();
              onTabChange('account');
            }
          }}
          onOpenNotifications={() => {
            data.markNotificationsRead();
            onOpenNotifications?.();
          }}
          onOpenServerModal={() => onOpenServerModal?.()}
          onLogout={() => {
            if (onLogout) onLogout();
            else logout();
          }}
        />
      )}

      {/* CART & CHECKOUT VIEW (Modern Cards + Live Server Offers & Free Gifts) */}
      {activeTab === 'cart' && (
        <form onSubmit={handleSubmitOrder} className="space-y-3">
          <div className="flex items-center justify-between bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200 dark:border-[#21375C] px-3.5 py-2 shadow-2xs">
            <button
              type="button"
              onClick={() => onTabChange('home')}
              className="text-xs font-black text-[#0B3C91] dark:text-[#85B8FF] flex items-center gap-1.5 cursor-pointer"
            >
              <BackArrow className="w-4 h-4" />
              <span>{t('متابعة التسوق', 'Continue Shopping')}</span>
            </button>
            <div className="flex items-center gap-2 text-xs font-black text-slate-700 dark:text-[#DCE6F5] awlad-tabular">
              <span>{formatLocaleNumber(cartItems.length)} {t('صنف', 'item')}</span>
              <span aria-hidden="true">·</span>
              <span>{formatLocaleNumber(cartTotalQty)} {t('وحدة', 'unit')}</span>
            </div>
          </div>

          {(cartSyncState === 'pending_clear' || cartSyncState === 'error' || cartSyncState === 'saving') && (
            <div
              className={`rounded-2xl border px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs font-bold ${
                cartSyncState === 'error'
                  ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-900 text-rose-800 dark:text-rose-200'
                  : cartSyncState === 'pending_clear'
                  ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-200'
                  : 'bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-900 text-[#0B3C91] dark:text-[#85B8FF]'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {cartSyncState === 'saving' ? (
                  <RefreshCw className="w-4 h-4 shrink-0 animate-spin" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0" />
                )}
                <span className="truncate">
                  {cartSyncState === 'saving'
                    ? t('جاري مزامنة السلة مع الخادم...', 'Syncing cart with server...')
                    : cartSyncError ||
                      (cartSyncState === 'pending_clear'
                        ? t('بانتظار تفريغ السلة على الخادم عند عودة الاتصال.', 'Waiting to clear cart on server once online.')
                        : t('تعذر حفظ السلة على الخادم. اضغط إعادة المحاولة.', 'Failed to save cart on server. Tap Retry.'))}
                </span>
              </div>
              {cartSyncState !== 'saving' && (
                <button
                  type="button"
                  onClick={() => void handleRetryCartSync()}
                  className="shrink-0 h-8 px-3 rounded-full bg-white dark:bg-[#132544] border border-current text-[11px] font-black cursor-pointer hover:opacity-90"
                >
                  {t('إعادة المحاولة', 'Retry')}
                </button>
              )}
            </div>
          )}

          {cartItems.length === 0 ? (
            <div className="bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200 dark:border-[#21375C] py-10 px-4 text-center space-y-3 text-xs text-slate-500 dark:text-[#97AECE]">
              <div className="w-16 h-16 rounded-full bg-[#EEF3FA] dark:bg-[#132544] text-[#0B3C91] dark:text-[#85B8FF] flex items-center justify-center mx-auto">
                <ShoppingCart className="w-8 h-8" />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-black text-[#0B2A6B] dark:text-[#F3F7FC]">
                  {t('سلة التسوق فارغة حالياً', 'Your cart is currently empty')}
                </h3>
                <p>{t('أضف منتجاتك المفضلة من المتجر للاستفادة من العروض والأسعار الفورية.', 'Add products from the store to enjoy instant offers and pricing.')}</p>
              </div>
              <button
                type="button"
                onClick={() => onTabChange('home')}
                className="h-10 px-6 rounded-full bg-[#0B3C91] hover:bg-[#082F7A] dark:bg-[#1659C8] text-white font-black cursor-pointer shadow-sm"
              >
                {t('تصفح المتجر والعروض', 'Browse Store & Offers')}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
              {/* Left Column: Cart Product Cards + Free Gifts + Applied Offers */}
              <div className="lg:col-span-7 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                  <div className="flex items-center gap-2">
                    <span className="w-1.5 h-5 rounded-full bg-[#FACC15]" aria-hidden="true" />
                    <h3 className="text-sm font-black text-[#0B2A6B] dark:text-[#F3F7FC]">
                      {t('الأصناف في السلة', 'Cart Items')} ({formatLocaleNumber(cartItems.length)})
                    </h3>
                    <span
                      data-testid="cart-total-pieces"
                      className="px-2 py-0.5 rounded-full bg-[#0B224C] text-[#F2C94C] text-[10.5px] font-black awlad-tabular"
                    >
                      {t('إجمالي القطع:', 'Total Pieces:')} {formatLocaleNumber(totalCartPieces)}
                    </span>
                  </div>
                  {isPreviewLoading && (
                    <span className="text-[11px] font-bold text-[#0B3C91] dark:text-[#85B8FF] inline-flex items-center gap-1">
                      <RefreshCw className="w-3 h-3 animate-spin" />
                      <span>{t('جاري احتساب العروض...', 'Calculating offers...')}</span>
                    </span>
                  )}
                </div>

                {/* Product Cards */}
                <div className="space-y-2">
                  {cartItems.map((it, idx) => {
                    const previewLine = cartPreview?.items?.find(
                      (pi) => pi.productId === it.product.id && pi.unit === it.unitName
                    );
                    const imgSrc = !failedImageIds[it.product.id]
                      ? resolveProductMediaUrl(it.product, cachedProductMedia)
                      : '';
                    const lineUnitPrice = previewLine ? previewLine.unitPrice : it.unitPrice || 0;
                    const regularLineTotal = previewLine
                      ? computeLineTotal(previewLine.quantity, previewLine.regularUnitPrice)
                      : it.unitPrice
                      ? computeLineTotal(it.quantity, it.unitPrice)
                      : 0;
                    const netLineTotal = previewLine
                      ? previewLine.lineTotal
                      : regularLineTotal;
                    const hasLineDiscount = Boolean(
                      previewLine &&
                        (previewLine.offerDiscount > 0 ||
                          previewLine.regularUnitPrice > previewLine.unitPrice)
                    );

                    return (
                      <div
                        key={`${it.product.id}-${it.unitName}-${idx}`}
                        className="bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200/90 dark:border-[#21375C] p-2.5 sm:p-3 flex items-start gap-2.5 shadow-2xs"
                      >
                        <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-xl bg-[#F8FAFF] dark:bg-[#132544] border border-slate-100 dark:border-[#21375C] flex items-center justify-center overflow-hidden p-1.5 shrink-0">
                          {imgSrc ? (
                            <img
                              src={imgSrc}
                              alt={it.product.name}
                              className="w-full h-full object-contain"
                              onError={() =>
                                setFailedImageIds((prev) => ({ ...prev, [it.product.id]: true }))
                              }
                            />
                          ) : (
                            <Package className="w-7 h-7 text-slate-300 dark:text-[#6E89B2]" />
                          )}
                        </div>

                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <h4 className="text-xs sm:text-sm font-black text-[#0B2A6B] dark:text-[#F3F7FC] line-clamp-2 leading-snug">
                                {it.product.name}
                              </h4>
                              <div className="flex flex-wrap items-center gap-1.5 mt-1">
                                <select
                                  value={it.unitName}
                                  onChange={(e) => updateCartUnit(idx, e.target.value)}
                                  className="h-7 rounded-full border border-slate-200 dark:border-[#2A436E] px-2.5 text-[11px] font-bold bg-slate-50 dark:bg-[#10203D] text-slate-800 dark:text-[#DCE6F5] outline-none"
                                >
                                  {getProductUnits(it.product).map((u) => (
                                    <option key={u.name} value={u.name}>
                                      {u.name}
                                    </option>
                                  ))}
                                </select>
                                {allowPriceView && lineUnitPrice > 0 && (
                                  <span className="text-[11px] font-bold text-slate-500 dark:text-[#97AECE] awlad-tabular">
                                    {formatLocaleNumber(lineUnitPrice)} {data.settings.currency} / {it.unitName}
                                  </span>
                                )}
                                {hasLineDiscount && allowPriceView && (
                                  <span className="px-2 py-0.5 rounded-full bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-[#E02424] dark:text-red-300 text-[10px] font-black">
                                    {t('عرض مطبق', 'Promo Applied')}
                                  </span>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => updateCartQuantity(idx, -it.quantity)}
                              className="w-8 h-8 rounded-full text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 flex items-center justify-center shrink-0 cursor-pointer"
                              title={t('إزالة من السلة', 'Remove from cart')}
                              aria-label={t('إزالة من السلة', 'Remove from cart')}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-[#1B2F52]">
                            <QuantityInput
                              showSteppers
                              allowDecimals
                              min={0.001}
                              value={it.quantity}
                              onChange={(q) => setCartQuantity(idx, q)}
                              onRemoveWhenZero={() => updateCartQuantity(idx, -it.quantity)}
                              ariaLabel={`${t('كمية', 'Quantity')} ${it.product.name}`}
                            />

                            {allowPriceView && (
                              <div className="text-end awlad-tabular">
                                {hasLineDiscount && regularLineTotal > netLineTotal && (
                                  <span className="block text-[10.5px] font-bold text-slate-400 line-through">
                                    {formatLocaleNumber(regularLineTotal)} {data.settings.currency}
                                  </span>
                                )}
                                <strong className="text-sm font-black text-[#0B3C91] dark:text-[#85B8FF]">
                                  {netLineTotal > 0
                                    ? `${formatLocaleNumber(netLineTotal)} ${data.settings.currency}`
                                    : '-'}
                                </strong>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Live Free Gift Items from Bundled / Promo Engine */}
                {cartPreview && cartPreview.freeGiftItems && cartPreview.freeGiftItems.length > 0 && (
                  <div className="space-y-2 pt-1">
                    <div className="flex items-center gap-1.5 px-1">
                      <Gift className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                      <h4 className="text-xs sm:text-sm font-black text-emerald-800 dark:text-emerald-300">
                        {t('هدايا مجانية مضافة لطلبك', 'Free Gifts Included in Your Order')}
                      </h4>
                    </div>
                    {cartPreview.freeGiftItems.map((gift, gIdx) => {
                      const giftProd = activeProducts.find((p) => p.id === gift.productId);
                      const giftImg = giftProd
                        ? resolveProductMediaUrl(giftProd, cachedProductMedia)
                        : '';
                      const giftOffer = activeMarketingOffers.find((o) => o.id === gift.giftSourceOfferId);
                      return (
                        <div
                          key={`gift-${gift.productId}-${gift.unit}-${gIdx}`}
                          className="rounded-2xl bg-emerald-50/90 dark:bg-emerald-950/30 border border-emerald-300/80 dark:border-emerald-700/60 p-2.5 sm:p-3 flex items-center gap-2.5"
                        >
                          <div className="w-12 h-12 rounded-xl bg-white dark:bg-[#0E1C36] border border-emerald-200 dark:border-emerald-700/60 flex items-center justify-center overflow-hidden p-1 shrink-0">
                            {giftImg ? (
                              <img src={giftImg} alt={gift.productName} className="w-full h-full object-contain" />
                            ) : (
                              <Gift className="w-6 h-6 text-emerald-600 dark:text-emerald-400" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-black">
                                {t('هدية مجانية — 0 ج.م', 'Free Gift — 0 EGP')}
                              </span>
                              {giftOffer && (
                                <span className="text-[10px] font-bold text-emerald-800 dark:text-emerald-300 truncate">
                                  {giftOffer.title}
                                </span>
                              )}
                            </div>
                            <p className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] truncate mt-1">
                              {gift.productName}
                            </p>
                            <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 awlad-tabular">
                              {t('الكمية:', 'Qty:')} {formatLocaleNumber(gift.quantity)} {gift.unit}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Applied Bundle & Cart Total Offers Breakdown */}
                {cartPreview && cartPreview.appliedOffersSnapshot && cartPreview.appliedOffersSnapshot.length > 0 && (
                  <div className="rounded-2xl bg-[#EEF3FA]/80 dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E] p-3 space-y-1.5 text-xs">
                    <div className="flex items-center gap-1.5 font-black text-[#0B2A6B] dark:text-[#85B8FF]">
                      <Sparkles className="w-4 h-4 text-[#E02424]" />
                      <span>{t('العروض والباقات المطبقة على السلة', 'Applied Offers & Bundles')}</span>
                    </div>
                    <div className="divide-y divide-[#DCE6F5] dark:divide-[#21375C]">
                      {cartPreview.appliedOffersSnapshot.map((ao, i) => (
                        <div key={`${ao.offerId}-${i}`} className="py-1.5 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-bold text-slate-900 dark:text-[#F3F7FC] block truncate">
                              {ao.title}
                            </span>
                            {ao.badgeText && (
                              <span className="text-[10px] font-bold text-[#0B3C91] dark:text-[#85B8FF]">
                                {ao.badgeText}
                              </span>
                            )}
                          </div>
                          {allowPriceView && (
                            <span className="font-black text-emerald-700 dark:text-emerald-400 shrink-0 awlad-tabular">
                              {ao.discountAmount > 0
                                ? `-${formatLocaleNumber(ao.discountAmount)} ${data.settings.currency}`
                                : ao.freeGiftQty
                                ? t(`+${formatLocaleNumber(ao.freeGiftQty)} هدية`, `+${formatLocaleNumber(ao.freeGiftQty)} gift`)
                                : t('مطبق', 'Applied')}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {cartPreview?.skippedOffersDueToLimit && cartPreview.skippedOffersDueToLimit.length > 0 && (
                  <div className="rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/60 px-3 py-2 text-[11px] font-bold text-amber-900 dark:text-amber-200">
                    {t(
                      `ملاحظة: بعض العروض لم تُطبق لبلوغ الحد الأقصى للاستخدام: ${cartPreview.skippedOffersDueToLimit
                        .map((s) => s.title || s.offerId)
                        .join('، ')}`,
                      `Note: Some offers reached usage limit: ${cartPreview.skippedOffersDueToLimit
                        .map((s) => s.title || s.offerId)
                        .join(', ')}`
                    )}
                  </div>
                )}
              </div>

              {/* Right Column: Live Order Pricing Summary + Delivery Form */}
              <div className="lg:col-span-5 space-y-2.5">
                {allowPriceView && (
                  <div className="bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200 dark:border-[#21375C] p-3.5 space-y-2 text-xs shadow-2xs awlad-tabular">
                    <div className="flex items-center justify-between">
                      <h4 className="font-black text-sm text-[#0B2A6B] dark:text-[#F3F7FC]">
                        {t('ملخص الطلب والتسعير', 'Order Summary')}
                      </h4>
                      <span className="text-[10.5px] font-bold text-slate-500 dark:text-[#97AECE]">
                        {(cartPreview?.saleChannel || customer?.defaultSaleChannel || 'wholesale') === 'wholesale'
                          ? t('أسعار الجملة', 'Wholesale Pricing')
                          : t('أسعار التجزئة', 'Retail Pricing')}
                      </span>
                    </div>

                    <div className="space-y-1.5 pt-1 border-t border-slate-100 dark:border-[#1B2F52]">
                      <div className="flex items-center justify-between text-slate-700 dark:text-[#DCE6F5]">
                        <span>{t('إجمالي عدد القطع:', 'Total Pieces:')}</span>
                        <span className="font-black text-[#0B224C] dark:text-[#F2C94C]">
                          {formatLocaleNumber(totalCartPieces)}
                        </span>
                      </div>

                      <div className="flex items-center justify-between text-slate-600 dark:text-[#A9BCD9]">
                        <span>{t('الإجمالي قبل الخصم:', 'Subtotal before offers:')}</span>
                        <span className="font-bold">
                          {formatLocaleNumber(
                            cartPreview ? cartPreview.subtotalBeforeDiscount : cartEstimatedTotal
                          )}{' '}
                          {data.settings.currency}
                        </span>
                      </div>

                      {cartPreview && cartPreview.itemAndBundleDiscountTotal > 0 && (
                        <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400 font-bold">
                          <span>{t('خصم الأصناف والباقات:', 'Item & bundle discounts:')}</span>
                          <span>
                            -{formatLocaleNumber(cartPreview.itemAndBundleDiscountTotal)} {data.settings.currency}
                          </span>
                        </div>
                      )}

                      {cartPreview && cartPreview.cartOfferDiscount > 0 && (
                        <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400 font-bold">
                          <span>{t('خصم إجمالي السلة:', 'Cart total discount:')}</span>
                          <span>
                            -{formatLocaleNumber(cartPreview.cartOfferDiscount)} {data.settings.currency}
                          </span>
                        </div>
                      )}

                      {cartPreview && cartPreview.offerDiscountTotal > 0 && (
                        <div className="px-2.5 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex items-center justify-between font-black text-emerald-800 dark:text-emerald-300">
                          <span>{t('إجمالي توفيرك من العروض:', 'Total Offer Savings:')}</span>
                          <span>
                            {formatLocaleNumber(cartPreview.offerDiscountTotal)} {data.settings.currency}
                          </span>
                        </div>
                      )}

                      <div className="pt-2 border-t border-slate-200 dark:border-[#21375C] flex items-center justify-between">
                        <span className="text-sm font-black text-[#0B2A6B] dark:text-[#F3F7FC]">
                          {t('الصافي النهائي المتوقع:', 'Net Grand Total:')}
                        </span>
                        <strong className="text-lg font-black text-[#0B224C] dark:text-[#F2C94C]">
                          {formatLocaleNumber(
                            cartPreview ? cartPreview.grandTotal : cartEstimatedTotal
                          )}{' '}
                          {data.settings.currency}
                        </strong>
                      </div>
                    </div>

                    {!cartPreview && !isPreviewLoading && (
                      <p className="text-[10.5px] text-amber-700 dark:text-amber-300 font-bold">
                        {t(
                          'يتم عرض التقدير المحلي — سيتم تطبيق العروض والهدايا المتاحة نهائياً على السيرفر.',
                          'Showing local estimate — final active offers and gifts are confirmed on the server.'
                        )}
                      </p>
                    )}
                  </div>
                )}

                <div className="bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200 dark:border-[#21375C] p-3.5 space-y-2 text-xs shadow-2xs">
                  <h4 className="font-black text-sm text-[#0B2A6B] dark:text-[#F3F7FC]">
                    {t('بيانات الاستلام والتوصيل', 'Delivery & Contact Details')}
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-1">
                        {t('اسم المحل / المستلم', 'Shop / Recipient Name')}
                      </label>
                      <input
                        type="text"
                        value={checkoutShopName}
                        onChange={(e) => setCheckoutShopName(e.target.value)}
                        className="w-full h-9 rounded-xl border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-slate-900 dark:text-[#EEF4FC] px-2.5"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-1">
                        {t('رقم الهاتف للتواصل', 'Contact Phone')}
                      </label>
                      <input
                        type="tel"
                        dir="ltr"
                        value={checkoutPhone}
                        onChange={(e) => setCheckoutPhone(e.target.value)}
                        className="w-full h-9 rounded-xl border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-slate-900 dark:text-[#EEF4FC] px-2.5 font-mono text-start"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-1">
                        {t('عنوان التوصيل', 'Delivery Address')}
                      </label>
                      <input
                        type="text"
                        value={checkoutAddress}
                        onChange={(e) => setCheckoutAddress(e.target.value)}
                        className="w-full h-9 rounded-xl border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-slate-900 dark:text-[#EEF4FC] px-2.5"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-1">
                        {t('ملاحظات للطلب', 'Order Notes')}
                      </label>
                      <input
                        type="text"
                        value={orderNotes}
                        onChange={(e) => {
                          if (currentCustomerId && hydratedCartCustomerIdRef.current === currentCustomerId) {
                            cartDirtyRef.current = true;
                          }
                          setOrderNotes(e.target.value);
                        }}
                        className="w-full h-9 rounded-xl border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-slate-900 dark:text-[#EEF4FC] px-2.5"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-1">
                      {t('إحداثيات الموقع (اختياري)', 'Location Coordinates (Optional)')}
                    </label>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <input
                        type="text"
                        dir="ltr"
                        value={checkoutGeo}
                        onChange={(e) => setCheckoutGeo(e.target.value)}
                        className="flex-1 min-w-[140px] h-9 rounded-xl border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-slate-900 dark:text-[#EEF4FC] px-2.5 font-mono text-start"
                      />
                      <button
                        type="button"
                        onClick={() => setIsLocationPickerOpen(true)}
                        className="h-9 px-3 rounded-xl bg-[#EEF3FA] dark:bg-[#132544] text-[#0B3C91] dark:text-[#85B8FF] border border-[#DCE6F5] dark:border-[#2A436E] font-bold flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        <MapPin className="w-3.5 h-3.5" />
                        <span>{t('الخريطة', 'Map')}</span>
                      </button>
                      <button
                        type="button"
                        disabled={isLocating}
                        onClick={handleCaptureLocation}
                        className="h-9 px-3 rounded-xl bg-slate-100 dark:bg-[#132544] text-slate-800 dark:text-[#DCE6F5] border border-slate-200 dark:border-[#21375C] font-bold flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        <MapPin className="w-3.5 h-3.5" />
                        <span>{isLocating ? t('تحديد...', 'Locating...') : 'GPS'}</span>
                      </button>
                    </div>
                    {checkoutGpsResult && !checkoutGpsResult.ok && (
                      <div className="mt-1.5 p-2 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-400/30 space-y-1">
                        <p className="text-[11px] font-bold text-amber-900 dark:text-amber-200">{checkoutGpsResult.error}</p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {checkoutGpsResult.canOpenLocationSettings && (
                            <button
                              type="button"
                              onClick={() => { void openDeviceLocationSettings(); }}
                              className="h-6 px-2 rounded bg-[#003589] text-white text-[10px] font-bold cursor-pointer"
                            >
                              {t('فتح إعدادات GPS', 'Location Settings')}
                            </button>
                          )}
                          {checkoutGpsResult.canOpenAppSettings && (
                            <button
                              type="button"
                              onClick={() => { void openAppLocationSettings(); }}
                              className="h-6 px-2 rounded bg-[#003589] text-white text-[10px] font-bold cursor-pointer"
                            >
                              {t('إعدادات التطبيق', 'App Settings')}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setIsLocationPickerOpen(true)}
                            className="h-6 px-2 rounded bg-white dark:bg-[#132544] border border-amber-300 dark:border-[#2A436E] text-slate-800 dark:text-[#DCE6F5] text-[10px] font-bold cursor-pointer"
                          >
                            {t('التحديد على الخريطة', 'Pick on Map')}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {activeMinOrderCheck && !activeMinOrderCheck.allowed && (
                    <div
                      role="alert"
                      className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700/70 space-y-1.5 text-xs"
                    >
                      <div className="flex items-start gap-2 font-black text-amber-900 dark:text-amber-200">
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                        <span>{t('لم يصل الطلب إلى الحد الأدنى المطلوب', 'Order is below the minimum required value')}</span>
                      </div>
                      <div className="grid grid-cols-3 gap-1.5 pt-1 text-[11px] awlad-tabular">
                        <div className="bg-white/80 dark:bg-[#0E1C36] rounded-lg px-2 py-1 border border-amber-200/80 dark:border-amber-800/50">
                          <div className="text-slate-500 dark:text-[#97AECE] font-bold">{t('الحد الأدنى', 'Minimum')}</div>
                          <div className="font-black text-slate-900 dark:text-[#F3F7FC]">
                            {formatLocaleNumber(activeMinOrderCheck.minOrderAmount)} {data.settings.currency}
                          </div>
                        </div>
                        <div className="bg-white/80 dark:bg-[#0E1C36] rounded-lg px-2 py-1 border border-amber-200/80 dark:border-amber-800/50">
                          <div className="text-slate-500 dark:text-[#97AECE] font-bold">{t('قيمة الطلب', 'Current')}</div>
                          <div className="font-black text-slate-900 dark:text-[#F3F7FC]">
                            {formatLocaleNumber(activeMinOrderCheck.currentOrderTotal)} {data.settings.currency}
                          </div>
                        </div>
                        <div className="bg-white/80 dark:bg-[#0E1C36] rounded-lg px-2 py-1 border border-red-200 dark:border-red-800/60">
                          <div className="text-red-700 dark:text-red-300 font-bold">{t('المتبقي', 'Remaining')}</div>
                          <div className="font-black text-red-700 dark:text-red-300">
                            {formatLocaleNumber(activeMinOrderCheck.remainingAmount)} {data.settings.currency}
                          </div>
                        </div>
                      </div>
                      <p className="text-[11px] font-bold text-amber-900/90 dark:text-amber-200/90">
                        {activeMinOrderCheck.messageAr}
                      </p>
                    </div>
                  )}

                  {!isAccountActivated && (
                    <div
                      role="alert"
                      className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700/70 text-[11px] font-bold text-amber-900 dark:text-amber-200 flex items-start gap-2"
                    >
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                      <span>
                        {t(
                          'حسابك يحتاج إلى تفعيل الإدارة قبل إرسال طلبات الشراء. استخدم زر "التواصل مع خدمة العملاء" أعلاه لطلب التفعيل.',
                          'Your account requires admin activation before sending purchase orders.'
                        )}
                      </span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={!isAccountActivated || isSubmitting || Boolean(activeMinOrderCheck && !activeMinOrderCheck.allowed)}
                    className="w-full h-11 rounded-full bg-[#E8B838] hover:bg-[#D9A426] text-[#0B224C] text-sm font-black disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer shadow-md border border-[#C9961A]/30 transition-colors"
                  >
                    {!isAccountActivated
                      ? t('بانتظار تفعيل الحساب لإرسال الطلب', 'Account Activation Required')
                      : isSubmitting
                      ? t('جاري إرسال الطلب...', 'Submitting order...')
                      : activeMinOrderCheck && !activeMinOrderCheck.allowed
                      ? t('أكمل الحد الأدنى لإرسال الطلب', 'Reach Minimum Order Value')
                      : t('تأكيد وإرسال الطلب', 'Confirm & Send Order')}
                  </button>
                </div>
              </div>
            </div>
          )}
        </form>
      )}

      {/* ORDERS & AVAILABILITY REQUESTS VIEW */}
      {activeTab === 'orders' && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200 dark:border-[#21375C] px-3.5 py-2">
            <button
              type="button"
              onClick={() => {
                setAccountView('hub');
                onTabChange('account');
              }}
              className="text-xs font-black text-[#0B3C91] dark:text-[#85B8FF] flex items-center gap-1 cursor-pointer"
            >
              <BackArrow className="w-3.5 h-3.5" />
              <span>{t('رجوع إلى حسابي', 'Back to Account')}</span>
            </button>
            <span className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
              {ordersSubTab === 'availability'
                ? `${t('طلباتي لتوفير الأصناف', 'Availability Requests')} (${formatLocaleNumber((data.stockAvailabilityRequests || []).length)})`
                : `${t('طلباتي', 'My Orders')} (${formatLocaleNumber(myOrders.length)})`}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-1.5 bg-white dark:bg-[#0E1C36] p-1 rounded-lg border border-slate-200 dark:border-[#21375C]">
            <button
              type="button"
              onClick={() => setOrdersSubTab('orders')}
              className={`h-8 rounded-md text-xs font-black cursor-pointer ${
                ordersSubTab === 'orders'
                  ? 'bg-[#003589] dark:bg-[#1659C8] text-white'
                  : 'text-slate-600 dark:text-[#A9BCD9]'
              }`}
            >
              {t('طلبات الشراء', 'Purchase Orders')} ({formatLocaleNumber(myOrders.length)})
            </button>
            <button
              type="button"
              onClick={() => setOrdersSubTab('availability')}
              className={`h-8 rounded-md text-xs font-black cursor-pointer flex items-center justify-center gap-1 ${
                ordersSubTab === 'availability'
                  ? 'bg-[#003589] dark:bg-[#1659C8] text-white'
                  : 'text-slate-600 dark:text-[#A9BCD9]'
              }`}
            >
              <span>{t('طلباتي لتوفير الأصناف', 'Restock Requests')}</span>
              <span className="font-mono">
                ({formatLocaleNumber((data.stockAvailabilityRequests || []).length)})
              </span>
            </button>
          </div>

          {ordersSubTab === 'availability' ? (
            <div className="space-y-1.5">
              {(data.stockAvailabilityRequests || []).some(
                (r) => r.isLocalPending || r.syncStatus === 'pending' || r.syncStatus === 'failed'
              ) && (
                <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-lg px-2.5 py-2 text-[11px] font-bold text-amber-900 dark:text-amber-200">
                  {t(
                    'الطلبات المحفوظة محليًا غير مؤكدة بعد من الخادم، وسيتم إرسالها وتأكيدها تلقائيًا فور استقرار الاتصال بالإنترنت.',
                    'Locally saved requests are not yet confirmed by the server and will be sent automatically once online.'
                  )}
                </div>
              )}
              {(data.stockAvailabilityRequests || []).length === 0 ? (
                <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-4 text-center space-y-1.5 text-xs text-slate-500 dark:text-[#97AECE]">
                  <PackageSearch className="w-7 h-7 text-slate-300 dark:text-[#6E89B2] mx-auto" />
                  <p className="font-bold">{t('لا توجد طلبات توفير أصناف مسجلة حتى الآن.', 'No availability requests submitted yet.')}</p>
                </div>
              ) : (
                (data.stockAvailabilityRequests || []).map((req) => {
                  const matchedProd = activeProducts.find((p) => p.id === req.productId);
                  const nowAvailable = matchedProd
                    ? isProductAvailable(matchedProd)
                    : Boolean(req.isCurrentlyAvailable);
                  const isLocalFailed = req.syncStatus === 'failed';
                  const isLocalQueued =
                    !isLocalFailed && (Boolean(req.isLocalPending) || req.syncStatus === 'pending');
                  const isBackInStock = !isLocalQueued && !isLocalFailed && req.status === 'back_in_stock';
                  return (
                    <div
                      key={req.id}
                      className={`bg-white dark:bg-[#0E1C36] rounded-lg border p-2.5 space-y-1.5 text-xs ${
                        isBackInStock
                          ? 'border-emerald-400 dark:border-emerald-600 bg-emerald-50/40 dark:bg-emerald-950/20'
                          : isLocalQueued || isLocalFailed
                          ? 'border-amber-300 dark:border-amber-700 bg-amber-50/30 dark:bg-amber-950/15'
                          : 'border-slate-200 dark:border-[#21375C]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-mono text-[10.5px] font-black text-[#011E58] dark:text-[#85B8FF] block">
                            {req.requestNumber} · {formatLocaleDate(req.createdAt)}
                          </span>
                          <h4 className="font-black text-slate-900 dark:text-[#F3F7FC] truncate">
                            {req.productName}
                          </h4>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded border text-[10.5px] font-black shrink-0 ${
                            isLocalFailed
                              ? 'bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800'
                              : isLocalQueued
                              ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 border-amber-300 dark:border-amber-700'
                              : isBackInStock
                              ? 'bg-[#002888] text-white border-[#002888]'
                              : req.status === 'customer_notified'
                              ? 'bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-200 border-teal-200'
                              : req.status === 'closed'
                              ? 'bg-slate-100 dark:bg-[#132544] text-slate-700 dark:text-[#A9BCD9] border-slate-200'
                              : req.status === 'cancelled'
                              ? 'bg-red-50 dark:bg-red-950/50 text-red-700 border-red-200'
                              : 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200 border-amber-200'
                          }`}
                        >
                          {isLocalFailed
                            ? t('تعذر الإرسال – إعادة المحاولة تلقائيًا', 'Send failed – retrying automatically')
                            : isLocalQueued
                            ? t('محفوظ محليًا – سيُرسل عند عودة الإنترنت', 'Saved locally – pending internet')
                            : isBackInStock
                            ? t('أصبح المنتج متوفرًا', 'Product Back in Stock')
                            : req.status === 'new' || req.status === 'waiting_restock'
                            ? t('بانتظار التوفير', 'Waiting Restock')
                            : req.status === 'reviewed'
                            ? t('تمت المراجعة', 'Reviewed')
                            : req.status === 'customer_notified'
                            ? t('تم إبلاغك بالتوفر', 'Notified')
                            : req.status === 'closed'
                            ? t('مغلق', 'Closed')
                            : t('ملغى', 'Cancelled')}
                        </span>
                      </div>

                      {req.lastSyncError && (isLocalQueued || isLocalFailed) && (
                        <p className="text-[10.5px] font-bold text-amber-800 dark:text-amber-300">
                          {req.lastSyncError}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-[#A9BCD9]">
                        <span className="font-mono awlad-tabular">
                          {t('الكمية المطلوبة:', 'Requested Qty:')} {formatLocaleNumber(req.requestedQty)} {req.productUnit || ''}
                        </span>
                        {matchedProd && nowAvailable && (
                          <button
                            type="button"
                            onClick={(e) => {
                              const fallbackImg = !failedImageIds[matchedProd.id]
                                ? resolveProductMediaUrl(matchedProd, cachedProductMedia)
                                : '';
                              const origin = resolveProductOriginFromElement(e.currentTarget, fallbackImg);
                              handleAddToCart(matchedProd, matchedProd.baseUnit, Math.max(1, req.requestedQty || 1), origin.rect, origin.imageUrl);
                            }}
                            className="h-7 px-2.5 rounded bg-[#003589] hover:bg-[#011E58] active:scale-[0.96] text-white text-[11px] font-black flex items-center gap-1 cursor-pointer transition-all"
                          >
                            <ShoppingCart className="w-3 h-3" />
                            <span>{t('اطلبه الآن للسلة', 'Add to Cart Now')}</span>
                          </button>
                        )}
                      </div>
                      {req.notes && (
                        <p className="text-[11px] text-slate-500 dark:text-[#97AECE]">
                          {t('ملاحظات:', 'Notes:')} {req.notes}
                        </p>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          ) : myOrders.length === 0 ? (
            <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-3 text-center text-xs text-slate-500 dark:text-[#97AECE]">
              {t('لا توجد طلبات مسجلة حتى الآن.', 'No orders recorded yet.')}
            </div>
          ) : (
            <InfiniteScrollSection
              items={myOrders}
              getKey={(ord) => String(ord.id)}
              serverEntity="customer_orders"
              className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] overflow-x-auto max-h-[70vh] overflow-y-auto"
            >
              {(visibleOrders) => (
              <table className="w-full text-start text-xs border-collapse">
                <thead className="bg-slate-50 dark:bg-[#172E56] text-[11px] font-black text-slate-600 dark:text-[#DCE6F5] border-b border-slate-200 dark:border-[#2A436E]">
                  <tr>
                    <th className="px-2 py-1.5">{t('رقم الطلب', 'Order #')}</th>
                    <th className="px-2 py-1.5">{t('التاريخ', 'Date')}</th>
                    <th className="px-2 py-1.5 text-center">{t('الأصناف', 'Items')}</th>
                    {allowPriceView && <th className="px-2 py-1.5 text-center">{t('الإجمالي', 'Total')}</th>}
                    <th className="px-2 py-1.5 text-center">{t('الحالة', 'Status')}</th>
                    <th className="px-2 py-1.5 text-center">{t('التوصيل والحالة', 'Delivery & Status')}</th>
                    <th className="px-2 py-1.5 text-center">{t('إجراءات', 'Actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#1B2F52]">
                  {visibleOrders.map((ord) => {
                    const isExpanded = expandedHistoryId === ord.id;
                    const orderTotal = Number(ord.invoiceTotal ?? ord.totalAmount ?? 0);
                    return (
                      <React.Fragment key={ord.id}>
                        <tr className="hover:bg-slate-50/70 dark:hover:bg-[#1A3461]">
                          <td className="px-2 py-1 font-mono font-black text-[#011E58] dark:text-[#85B8FF] whitespace-nowrap">
                            {ord.requestNumber}
                          </td>
                          <td className="px-2 py-1 font-mono text-[11px] text-slate-500 dark:text-[#97AECE] whitespace-nowrap">
                            {formatLocaleDate(ord.createdAt)}
                          </td>
                          <td className="px-2 py-1 text-center font-mono awlad-tabular whitespace-nowrap">
                            {formatLocaleNumber(ord.items?.length || 0)}
                          </td>
                          {allowPriceView && (
                            <td className="px-2 py-1 text-center font-mono font-bold text-slate-900 dark:text-[#F3F7FC] awlad-tabular whitespace-nowrap">
                              {orderTotal > 0 ? `${formatLocaleNumber(orderTotal)} ${data.settings.currency}` : '—'}
                            </td>
                          )}
                          <td className="px-2 py-1 text-center whitespace-nowrap">
                            {(() => {
                              const simplified = getCustomerSimplifiedOrderStatus(ord.status);
                              const cls =
                                simplified.code === 'invoice_approved'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : simplified.code === 'rejected' || simplified.code === 'cancelled' || simplified.code === 'delivery_failed'
                                  ? 'text-red-700 dark:text-red-400'
                                  : simplified.code === 'reviewed'
                                  ? 'text-blue-700 dark:text-blue-400'
                                  : 'text-amber-700 dark:text-amber-400';
                              return (
                                <span className={`font-bold text-[11px] ${cls}`}>
                                  {ord.customerDisplayLabel ? t(ord.customerDisplayLabel, simplified.labelEn) : t(simplified.labelAr, simplified.labelEn)}
                                </span>
                              );
                            })()}
                          </td>
                          <td className="px-2 py-1 text-center whitespace-nowrap">
                            <div className="inline-flex flex-col items-center gap-0.5">
                              {ord.deliveryRepName && (
                                <span className="text-[10px] font-bold text-[#003589] dark:text-[#85B8FF] flex items-center gap-0.5">
                                  <Truck className="w-3 h-3" />
                                  {ord.deliveryRepName}
                                </span>
                              )}
                              {ord.syncStatus && ord.syncStatus !== 'synced' ? (
                                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/50">
                                  <CloudOff className="w-2.5 h-2.5" />
                                  <span>{t('محلي', 'Local')}</span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/50">
                                  <CloudCheck className="w-2.5 h-2.5" />
                                  <span>{t('معتمد', 'Synced')}</span>
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-2 py-1 text-center whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => setExpandedHistoryId(isExpanded ? null : ord.id)}
                                className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#132544] border border-transparent dark:border-[#21375C] text-slate-700 dark:text-[#DCE6F5] font-bold inline-flex items-center gap-1 cursor-pointer text-[11px]"
                              >
                                <History className="w-3 h-3" />
                                <span>{isExpanded ? t('إخفاء', 'Hide') : t('التفاصيل', 'Details')}</span>
                                {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleReorder(ord)}
                                className="px-2 py-0.5 rounded-md bg-[#003589] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] text-white font-bold cursor-pointer text-[11px]"
                              >
                                {t('إعادة الطلب', 'Reorder')}
                              </button>
                            </div>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-slate-50/80 dark:bg-[#12223E]">
                            <td colSpan={allowPriceView ? 7 : 6} className="p-2.5 space-y-2">
                              {ord.rejectionReason && (
                                <div className="p-2 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/50 text-red-700 dark:text-red-300 font-bold text-[11px]">
                                  {t('سبب الرفض:', 'Rejection reason:')} {ord.rejectionReason}
                                </div>
                              )}

                              {ord.status !== 'rejected' && ord.status !== 'cancelled' && (() => {
                                const simplifiedMeta = getCustomerSimplifiedOrderStatus(
                                  ord.invoiceId ? 'invoiced' : ord.status
                                );
                                return (
                                  <div className="bg-white dark:bg-[#0E1C36] rounded-lg p-2.5 border border-slate-200 dark:border-[#21375C]">
                                    <p className="text-[10px] font-bold text-slate-500 dark:text-[#97AECE] mb-2">
                                      {t('حالة الطلب:', 'Order Status:')}
                                    </p>
                                    <div className="grid grid-cols-3 gap-2 text-center">
                                      {THREE_STAGE_CUSTOMER_TIMELINE.map((st) => {
                                        const reached = simplifiedMeta.stepIndex >= st.stepIndex;
                                        return (
                                          <div key={st.stepIndex} className="flex flex-col items-center gap-1">
                                            <div className={`w-full h-2 rounded-full ${reached ? 'bg-[#003589] dark:bg-[#1659C8]' : 'bg-slate-200 dark:bg-[#2A436E]'}`} />
                                            <span className={`text-[10.5px] leading-tight ${reached ? 'font-black text-[#011E58] dark:text-[#85B8FF]' : 'text-slate-400 dark:text-[#849BBF]'}`}>
                                              {t(st.label, st.labelEn)}
                                            </span>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                );
                              })()}

                              <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] overflow-hidden">
                                <table className="w-full text-start text-[11px]">
                                  <thead className="bg-slate-50 dark:bg-[#172E56] text-slate-500 dark:text-[#DCE6F5] font-bold border-b border-slate-200 dark:border-[#2A436E]">
                                    <tr>
                                      <th className="px-2 py-1">{t('الصنف', 'Product')}</th>
                                      <th className="px-2 py-1 text-center">{t('الكمية', 'Qty')}</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-[#1B2F52]">
                                    {(ord.items || []).map((it, i) => (
                                      <tr key={i}>
                                        <td className="px-2 py-1">
                                          <div className="flex items-center gap-1.5">
                                            <span className="font-bold text-slate-800 dark:text-[#DCE6F5]">{it.productName}</span>
                                          </div>
                                        </td>
                                        <td className="px-2 py-1 text-center font-mono text-slate-600 dark:text-[#A9BCD9] whitespace-nowrap">
                                          {formatLocaleNumber(it.quantity)} {it.unit}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>

                              {allowPriceView && Number(ord.advancePaidAmount || 0) > 0 && (
                                <div className="flex items-center justify-between text-[11px] text-emerald-700 dark:text-emerald-400 font-bold px-1">
                                  <span className="inline-flex items-center gap-1"><Wallet className="w-3 h-3" /> {t('دفعة مقدمة مسددة:', 'Advance payment paid:')}</span>
                                  <span className="font-mono awlad-tabular">
                                    {formatLocaleNumber(Number(ord.advancePaidAmount))} {data.settings.currency}
                                  </span>
                                </div>
                              )}

                              {ord.statusHistory && ord.statusHistory.length > 0 && (() => {
                                const simplifiedEvents: Array<{ id: string; labelAr: string; labelEn: string; changedAt: string; reason?: string }> = [];
                                for (const h of ord.statusHistory) {
                                  const meta = getCustomerSimplifiedOrderStatus(h.toStatus);
                                  const last = simplifiedEvents[simplifiedEvents.length - 1];
                                  if (last && last.labelAr === meta.labelAr && !h.reason) continue;
                                  simplifiedEvents.push({
                                    id: h.id,
                                    labelAr: meta.labelAr,
                                    labelEn: meta.labelEn,
                                    changedAt: h.changedAt,
                                    reason: meta.code === 'rejected' || meta.code === 'cancelled' ? h.reason : undefined,
                                  });
                                }
                                return (
                                  <div className="border-t border-slate-200 dark:border-[#21375C] pt-1.5 space-y-1 text-[10px] text-slate-600 dark:text-[#A9BCD9]">
                                    {simplifiedEvents.map((ev) => (
                                      <div key={ev.id} className="flex items-center justify-between">
                                        <span>
                                          {t(ev.labelAr, ev.labelEn)}
                                          {ev.reason ? ` — ${ev.reason}` : ''}
                                        </span>
                                        <span className="font-mono text-slate-400 dark:text-[#849BBF]">
                                          {formatLocaleDateTime(ev.changedAt)}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                );
                              })()}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
              )}
            </InfiniteScrollSection>
          )}
        </div>
      )}

      {/* UNIFIED ACCOUNT HUB, INVOICES & STATEMENT VIEW */}
      {activeTab === 'account' && (
        <div className="space-y-2.5">
          {/* Navy & Gold Sub-View Navigation */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 bg-[#0B224C] p-1.5 rounded-2xl shadow-sm">
            <button
              type="button"
              onClick={() => setAccountView('hub')}
              className={`h-9 rounded-xl text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                accountView === 'hub'
                  ? 'bg-[#E8B838] text-[#0B224C] shadow-xs'
                  : 'text-white/85 hover:bg-white/10'
              }`}
            >
              <UserIcon className="w-3.5 h-3.5" />
              <span>{t('حسابي', 'Profile')}</span>
            </button>
            <button
              type="button"
              onClick={() => setAccountView('invoices')}
              className={`h-9 rounded-xl text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                accountView === 'invoices'
                  ? 'bg-[#E8B838] text-[#0B224C] shadow-xs'
                  : 'text-white/85 hover:bg-white/10'
              }`}
            >
              <Receipt className="w-3.5 h-3.5" />
              <span>
                {t('فواتيري', 'Invoices')} ({formatLocaleNumber(myInvoices.length)})
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setAccountView('statement');
                data.refreshCustomerStatement();
              }}
              className={`h-9 rounded-xl text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                accountView === 'statement'
                  ? 'bg-[#E8B838] text-[#0B224C] shadow-xs'
                  : 'text-white/85 hover:bg-white/10'
              }`}
            >
              <Wallet className="w-3.5 h-3.5" />
              <span>{t('كشف الحساب', 'Statement')}</span>
            </button>
            <button
              type="button"
              onClick={() => setAccountView('payment_plan')}
              className={`h-9 rounded-xl text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                accountView === 'payment_plan'
                  ? 'bg-[#E8B838] text-[#0B224C] shadow-xs'
                  : 'text-white/85 hover:bg-white/10'
              }`}
            >
              <Calendar className="w-3.5 h-3.5" />
              <span>{t('جدول السداد', 'Schedule')}</span>
            </button>
          </div>

          {accountView === 'hub' && (
            <CustomerMoreScreen
              allowPriceView={allowPriceView}
              ordersCount={myOrders.length}
              availabilityCount={(data.stockAvailabilityRequests || []).length}
              backInStockCount={
                (data.stockAvailabilityRequests || []).filter((r) => r.status === 'back_in_stock').length
              }
              invoicesCount={myInvoices.length}
              favoritesCount={favoriteProducts.length}
              onOpenSection={(section) => {
                if (section === 'orders') {
                  setOrdersSubTab('orders');
                  onTabChange('orders');
                } else if (section === 'availability') {
                  setOrdersSubTab('availability');
                  onTabChange('orders');
                } else if (section === 'favorites') {
                  onTabChange('favorites');
                } else if (section === 'invoices') {
                  setAccountView('invoices');
                } else if (section === 'statement') {
                  setAccountView('statement');
                  data.refreshCustomerStatement();
                } else if (section === 'payment_plan') {
                  setAccountView('payment_plan');
                }
              }}
              onOpenNotifications={() => {
                data.markNotificationsRead();
                onOpenNotifications?.();
              }}
              onOpenServerModal={() => onOpenServerModal?.()}
              onLogout={() => {
                if (onLogout) onLogout();
                else logout();
              }}
            />
          )}

          {accountView === 'payment_plan' && (
            <CustomerPaymentPlanScreen
              currency={data.settings.currency}
              allowPriceView={allowPriceView}
            />
          )}

          {accountView !== 'hub' && !allowPriceView && (
            <div className="p-2.5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/50 text-xs font-bold text-amber-900 dark:text-amber-300">
              {t(
                'عرض المبالغ والأسعار مخفي وفق إعدادات الإدارة — يتم عرض أرقام المستندات والكميات فقط.',
                'Amounts and prices are hidden per management settings — only document numbers and quantities are shown.'
              )}
            </div>
          )}

          {accountView === 'invoices' && (
            <div>
              {myInvoices.length === 0 ? (
                <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-3 text-center text-xs text-slate-500 dark:text-[#97AECE]">
                  {t('لا توجد فواتير مبيعات معتمدة حتى الآن.', 'No approved sales invoices yet.')}
                </div>
              ) : (
                <InfiniteScrollSection
                  items={myInvoices}
                  getKey={(inv) => String(inv.id)}
                  serverEntity="sales_invoices"
                  className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] overflow-x-auto max-h-[70vh] overflow-y-auto"
                >
                  {(visibleInvoices) => (
                  <table className="w-full text-start text-xs border-collapse">
                    <thead className="bg-slate-50 dark:bg-[#172E56] text-[11px] font-black text-slate-600 dark:text-[#DCE6F5] border-b border-slate-200 dark:border-[#2A436E]">
                      <tr>
                        <th className="px-2 py-1.5">{t('رقم الفاتورة', 'Invoice #')}</th>
                        <th className="px-2 py-1.5">{t('التاريخ', 'Date')}</th>
                        <th className="px-2 py-1.5 text-center">{t('الحالة', 'Status')}</th>
                        {allowPriceView && (
                          <>
                            <th className="px-2 py-1.5 text-center">{t('الإجمالي', 'Total')}</th>
                            <th className="px-2 py-1.5 text-center">{t('المدفوع', 'Paid')}</th>
                            <th className="px-2 py-1.5 text-center">{t('المتبقي من الفاتورة', 'Inv. Remaining')}</th>
                          </>
                        )}
                        <th className="px-2 py-1.5 text-center">{t('الإجراءات', 'Actions')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#1B2F52]">
                      {visibleInvoices.map((inv) => {
                        const invStatusLabel =
                          inv.status === 'cancelled'
                            ? t('ملغاة', 'Cancelled')
                            : Number(inv.remainingAmount || 0) <= 0.005
                            ? t('مدفوعة بالكامل', 'Paid')
                            : Number(inv.paidAmount || 0) > 0
                            ? t('مدفوعة جزئياً', 'Partial')
                            : t('آجلة', 'Credit');
                        const invStatusCls =
                          inv.status === 'cancelled'
                            ? 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300'
                            : Number(inv.remainingAmount || 0) <= 0.005
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300'
                            : Number(inv.paidAmount || 0) > 0
                            ? 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300'
                            : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300';
                        return (
                        <tr key={inv.id} className="hover:bg-slate-50/70 dark:hover:bg-[#1A3461]">
                          <td className="px-2 py-1 font-mono font-black text-[#011E58] dark:text-[#85B8FF] whitespace-nowrap">
                            {inv.invoiceNumber}
                          </td>
                          <td className="px-2 py-1 font-mono text-[11px] text-slate-500 dark:text-[#97AECE] whitespace-nowrap">
                            {inv.date}
                          </td>
                          <td className="px-2 py-1 text-center whitespace-nowrap">
                            <span className={`inline-block px-2 py-0.5 rounded-md border text-[10px] font-bold ${invStatusCls}`}>
                              {invStatusLabel}
                            </span>
                          </td>
                          {allowPriceView && (
                            <>
                              <td className="px-2 py-1 text-center font-mono font-bold text-slate-900 dark:text-[#F3F7FC] awlad-tabular whitespace-nowrap">
                                {formatLocaleNumber(inv.grandTotal)} {data.settings.currency}
                              </td>
                              <td className="px-2 py-1 text-center font-mono text-slate-600 dark:text-[#A9BCD9] awlad-tabular whitespace-nowrap">
                                {formatLocaleNumber(inv.paidAmount)}
                              </td>
                              <td className={`px-2 py-1 text-center font-mono font-bold awlad-tabular whitespace-nowrap ${inv.remainingAmount > 0 ? 'text-red-700 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                                {formatLocaleNumber(inv.remainingAmount)}
                              </td>
                            </>
                          )}
                          <td className="px-2 py-1 text-center whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => setSelectedInvoice(inv)}
                                className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#132544] hover:bg-slate-200 dark:hover:bg-[#1A3461] text-slate-800 dark:text-[#DCE6F5] font-bold cursor-pointer text-[11px]"
                              >
                                {t('الأصناف', 'Items')}
                              </button>
                              <button
                                type="button"
                                disabled={!canPrintDoc}
                                title={!canPrintDoc ? t('ليس لديك صلاحية الطباعة', 'You do not have print permission') : undefined}
                                onClick={() => canPrintDoc && exportInvoiceDocument(inv)}
                                className="px-2 py-0.5 rounded-md bg-[#003589] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] text-white font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed text-[11px]"
                              >
                                {isNative ? <Share2 className="w-3 h-3" /> : <FileDown className="w-3 h-3" />}
                                <span>{isNative ? t('مشاركة', 'Share') : 'PDF'}</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  )}
                </InfiniteScrollSection>
              )}
            </div>
          )}

          {accountView === 'statement' && (
            <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-2.5 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="font-black text-slate-900 dark:text-[#F3F7FC]">{t('حركة الحساب', 'Account Statement')}</h4>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!canPrintDoc}
                    title={!canPrintDoc ? t('ليس لديك صلاحية الطباعة', 'You do not have print permission') : undefined}
                    onClick={() => canPrintDoc && exportStatementPdf()}
                    className="h-8 px-2.5 rounded-md bg-slate-100 hover:bg-slate-200 dark:bg-[#132544] dark:hover:bg-[#1A3461] text-slate-900 dark:text-[#F3F7FC] border border-slate-200 dark:border-[#2A436E] font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed text-[11px]"
                  >
                    {isNative ? <Share2 className="w-3.5 h-3.5" /> : <FileDown className="w-3.5 h-3.5" />}
                    <span>{t('طباعة / PDF', 'Print / PDF')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={exportStatementExcel}
                    className="h-8 px-2.5 rounded-md bg-[#003589] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] text-white font-bold flex items-center gap-1.5 cursor-pointer text-[11px]"
                  >
                    <FileDown className="w-3.5 h-3.5" />
                    <span>{isNative ? t('مشاركة CSV', 'Share CSV') : t('تصدير Excel', 'Export Excel')}</span>
                  </button>
                </div>
              </div>

              {allowPriceView && data.customerStatement?.summary && (() => {
                const st = data.customerStatement!.summary;
                const totalInvoicesRem = Number(
                  st.totalInvoicesRemaining ??
                    myInvoices
                      .filter((i) => i.status === 'confirmed')
                      .reduce((acc, i) => acc + Math.max(0, Number(i.remainingAmount || 0)), 0)
                );
                const curDebt = Number(st.currentBalance || 0);
                return (
                  <div className="space-y-2">
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-center">
                      <div className="rounded-xl border border-slate-200 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-2.5 py-2 shadow-2xs">
                        <span className="text-[10px] font-bold text-slate-500 dark:text-[#97AECE] block">{t('الرصيد السابق', 'Previous Balance')}</span>
                        <strong className="font-mono text-sm font-black text-[#0B224C] dark:text-[#F3F7FC] awlad-tabular">
                          {formatLocaleNumber(st.openingBalance || 0)} {data.settings.currency}
                        </strong>
                      </div>
                      <div className="rounded-xl border border-slate-200 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-2.5 py-2 shadow-2xs">
                        <span className="text-[10px] font-bold text-slate-500 dark:text-[#97AECE] block">{t('إجمالي المبيعات والفواتير', 'Total Sales & Invoices')}</span>
                        <strong className="font-mono text-sm font-black text-red-700 dark:text-red-400 awlad-tabular">
                          {formatLocaleNumber(st.totalSales ?? st.totalDebit ?? 0)} {data.settings.currency}
                        </strong>
                      </div>
                      <div className="rounded-xl border border-slate-200 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-2.5 py-2 shadow-2xs">
                        <span className="text-[10px] font-bold text-slate-500 dark:text-[#97AECE] block">{t('إجمالي التحصيلات والمدفوعات', 'Total Payments')}</span>
                        <strong className="font-mono text-sm font-black text-emerald-700 dark:text-emerald-400 awlad-tabular">
                          {formatLocaleNumber(st.totalPaid ?? st.totalCredit ?? 0)} {data.settings.currency}
                        </strong>
                      </div>
                      <div className="rounded-xl border border-slate-200 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-2.5 py-2 shadow-2xs">
                        <span className="text-[10px] font-bold text-slate-500 dark:text-[#97AECE] block">{t('المرتجعات والتسويات', 'Returns & Adjustments')}</span>
                        <strong className="font-mono text-sm font-black text-amber-700 dark:text-amber-400 awlad-tabular">
                          {formatLocaleNumber(st.totalReturns || 0)} {data.settings.currency}
                        </strong>
                      </div>
                      <div className="rounded-xl border border-slate-200 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-2.5 py-2 shadow-2xs">
                        <span className="text-[10px] font-bold text-slate-500 dark:text-[#97AECE] block">{t('آخر دفعة وتاريخها', 'Last Payment & Date')}</span>
                        <strong className="font-mono text-[11px] font-black text-[#0B224C] dark:text-[#F3F7FC] awlad-tabular block">
                          {st.lastPaymentDate
                            ? `${st.lastPaymentAmount != null ? `${formatLocaleNumber(st.lastPaymentAmount)} ${data.settings.currency} · ` : ''}${st.lastPaymentDate}`
                            : '—'}
                        </strong>
                      </div>
                      <div className="rounded-xl border border-[#E8B838]/60 bg-[#0B224C] text-white px-2.5 py-2 shadow-xs">
                        <span className="text-[10px] font-bold text-[#F2C94C] block">{t('الرصيد الحالي', 'Current Balance')}</span>
                        <strong className={`font-mono text-sm font-black awlad-tabular ${curDebt > 0 ? 'text-[#F2C94C]' : 'text-emerald-300'}`}>
                          {formatLocaleNumber(curDebt)} {data.settings.currency}
                        </strong>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                      <div className="rounded-md border border-amber-200 dark:border-amber-800/50 bg-amber-50/70 dark:bg-amber-950/30 px-2.5 py-1.5 flex items-center justify-between gap-2">
                        <span className="font-bold text-amber-900 dark:text-amber-300">
                          {t('المتبقي من الفواتير الفردية:', 'Remaining on Individual Invoices:')}
                        </span>
                        <strong className="font-mono font-black text-amber-950 dark:text-amber-200 awlad-tabular">
                          {formatLocaleNumber(totalInvoicesRem)} {data.settings.currency}
                        </strong>
                      </div>
                      <div className="rounded-md border border-blue-200 dark:border-[#2A436E] bg-blue-50/70 dark:bg-[#132544] px-2.5 py-1.5 flex items-center justify-between gap-2">
                        <span className="font-bold text-[#011E58] dark:text-[#85B8FF]">
                          {t('إجمالي مديونية الحساب (شامل الرصيد السابق والدفعات):', 'Total Account Debt (incl. prior bal & payments):')}
                        </span>
                        <strong className="font-mono font-black text-[#011E58] dark:text-white awlad-tabular">
                          {formatLocaleNumber(curDebt)} {data.settings.currency}
                        </strong>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {myInvoices.length > 0 && (
                <div className="space-y-1 pt-1">
                  <h5 className="font-black text-[11px] text-slate-800 dark:text-[#DCE6F5]">
                    {t(`الفواتير السابقة والحالية (${myInvoices.length})`, `Past & Current Invoices (${myInvoices.length})`)}
                  </h5>
                  <InfiniteScrollSection
                    items={myInvoices}
                    getKey={(inv) => `st-inv-${inv.id}`}
                    serverEntity="sales_invoices"
                    className="overflow-x-auto max-h-[50vh] overflow-y-auto border border-slate-200 dark:border-[#21375C] rounded-md"
                  >
                    {(visibleStInvoices) => (
                    <table className="w-full text-start text-[11px] border-collapse">
                      <thead className="bg-slate-50 dark:bg-[#172E56] font-black text-slate-600 dark:text-[#DCE6F5] border-b border-slate-200 dark:border-[#2A436E]">
                        <tr>
                          <th className="px-2 py-1">{t('الفاتورة', 'Invoice')}</th>
                          <th className="px-2 py-1">{t('التاريخ', 'Date')}</th>
                          <th className="px-2 py-1 text-center">{t('الحالة', 'Status')}</th>
                          {allowPriceView && (
                            <>
                              <th className="px-2 py-1 text-center">{t('القيمة', 'Total')}</th>
                              <th className="px-2 py-1 text-center">{t('المدفوع', 'Paid')}</th>
                              <th className="px-2 py-1 text-center">{t('متبقي الفاتورة', 'Inv. Due')}</th>
                            </>
                          )}
                          <th className="px-2 py-1 text-center">{t('التفاصيل', 'Details')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-[#1B2F52]">
                        {visibleStInvoices.map((inv) => (
                          <tr key={`st-inv-${inv.id}`} className="hover:bg-slate-50/70 dark:hover:bg-[#1A3461]">
                            <td className="px-2 py-1 font-mono font-black text-[#011E58] dark:text-[#85B8FF] whitespace-nowrap">{inv.invoiceNumber}</td>
                            <td className="px-2 py-1 font-mono text-slate-500 dark:text-[#97AECE] whitespace-nowrap">{inv.date}</td>
                            <td className="px-2 py-1 text-center whitespace-nowrap">
                              <span className="font-bold text-[10px]">
                                {inv.status === 'cancelled'
                                  ? t('ملغاة', 'Cancelled')
                                  : Number(inv.remainingAmount || 0) <= 0.005
                                  ? t('مدفوعة', 'Paid')
                                  : Number(inv.paidAmount || 0) > 0
                                  ? t('جزئي', 'Partial')
                                  : t('آجلة', 'Credit')}
                              </span>
                            </td>
                            {allowPriceView && (
                              <>
                                <td className="px-2 py-1 text-center font-mono font-bold awlad-tabular whitespace-nowrap">{formatLocaleNumber(inv.grandTotal)}</td>
                                <td className="px-2 py-1 text-center font-mono text-emerald-700 dark:text-emerald-400 awlad-tabular whitespace-nowrap">{formatLocaleNumber(inv.paidAmount)}</td>
                                <td className={`px-2 py-1 text-center font-mono font-bold awlad-tabular whitespace-nowrap ${inv.remainingAmount > 0 ? 'text-red-700 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}`}>{formatLocaleNumber(inv.remainingAmount)}</td>
                              </>
                            )}
                            <td className="px-2 py-1 text-center whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => setSelectedInvoice(inv)}
                                className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 dark:bg-[#132544] text-slate-800 dark:text-[#DCE6F5] font-bold cursor-pointer text-[10px]"
                              >
                                {t('الأصناف', 'Items')}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    )}
                  </InfiniteScrollSection>
                </div>
              )}

              {(data.customerStatement?.entries || []).length === 0 ? (
                <p className="text-center text-slate-400 dark:text-[#849BBF] py-4">{t('لا توجد حركات مسجلة في كشف الحساب.', 'No transactions recorded in account statement.')}</p>
              ) : (
                <InfiniteScrollSection
                  items={data.customerStatement!.entries}
                  getKey={(entry) => String(entry.id)}
                  className="overflow-x-auto max-h-[60vh] overflow-y-auto border border-slate-200 dark:border-[#21375C] rounded-md"
                >
                  {(visibleStatementEntries) => (
                  <table className="w-full text-start text-xs border-collapse">
                    <thead className="bg-slate-50 dark:bg-[#172E56] text-[11px] font-black text-slate-600 dark:text-[#DCE6F5] border-b border-slate-200 dark:border-[#2A436E]">
                      <tr>
                        <th className="px-2 py-1.5">{t('التاريخ / المستند', 'Date / Doc')}</th>
                        <th className="px-2 py-1.5">{t('البيان', 'Description')}</th>
                        {allowPriceView && (
                          <>
                            <th className="px-2 py-1.5 text-center">{t('مدين', 'Debit')}</th>
                            <th className="px-2 py-1.5 text-center">{t('دائن', 'Credit')}</th>
                            <th className="px-2 py-1.5 text-center">{t('الرصيد', 'Balance')}</th>
                          </>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#1B2F52]">
                      {visibleStatementEntries.map((entry) => (
                        <tr key={entry.id} className="hover:bg-slate-50/70 dark:hover:bg-[#1A3461]">
                          <td className="px-2 py-1 whitespace-nowrap">
                            <span className="font-bold text-slate-900 dark:text-[#F3F7FC] block">{t(entry.label)}</span>
                            <span className="font-mono text-[10px] text-slate-500 dark:text-[#97AECE]">{entry.docNumber} · {entry.date}</span>
                          </td>
                          <td className="px-2 py-1 text-[11px] text-slate-600 dark:text-[#A9BCD9]">
                            {entry.description ? t(entry.description) : ''}
                          </td>
                          {allowPriceView && (
                            <>
                              <td className="px-2 py-1 text-center font-mono text-red-700 dark:text-red-400 awlad-tabular whitespace-nowrap">
                                {entry.debit ? formatLocaleNumber(entry.debit) : '—'}
                              </td>
                              <td className="px-2 py-1 text-center font-mono text-emerald-700 dark:text-emerald-400 awlad-tabular whitespace-nowrap">
                                {entry.credit ? formatLocaleNumber(entry.credit) : '—'}
                              </td>
                              <td className="px-2 py-1 text-center font-mono font-black text-[#011E58] dark:text-[#85B8FF] awlad-tabular whitespace-nowrap">
                                {formatLocaleNumber(entry.runningBalance ?? 0)}
                              </td>
                            </>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  )}
                </InfiniteScrollSection>
              )}
            </div>
          )}
        </div>
      )}

      {/* Invoice Details Sheet */}
      {selectedInvoice && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/60 backdrop-blur-xs p-0 sm:p-3"
          onClick={() => setSelectedInvoice(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg bg-white dark:bg-[#0E1C36] rounded-t-xl sm:rounded-lg shadow-xl border border-slate-200 dark:border-[#21375C] max-h-[92dvh] flex flex-col overflow-hidden text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-[#1B2F52] px-3 py-2 shrink-0 bg-white dark:bg-[#0E1C36]">
              <div className="min-w-0">
                <h4 className="font-black text-xs sm:text-sm text-slate-900 dark:text-[#F3F7FC] truncate">
                  {t('تفاصيل الفاتورة', 'Invoice Details')} {selectedInvoice.invoiceNumber}
                </h4>
                <p className="text-[11px] text-slate-500 dark:text-[#97AECE] font-mono">{selectedInvoice.date}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedInvoice(null)}
                className="h-8 px-2.5 rounded-md bg-slate-100 dark:bg-[#132544] font-bold text-slate-700 dark:text-[#DCE6F5] cursor-pointer shrink-0"
              >
                {t('إغلاق', 'Close')}
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto p-2.5">
              <div className="border border-slate-200 dark:border-[#21375C] rounded-md overflow-x-auto">
                <table className="w-full text-start text-xs border-collapse">
                  <thead className="bg-slate-50 dark:bg-[#172E56] text-[11px] font-black text-slate-600 dark:text-[#DCE6F5] border-b border-slate-200 dark:border-[#2A436E]">
                    <tr>
                      <th className="px-2 py-1.5">{t('الصنف', 'Product')}</th>
                      <th className="px-2 py-1.5 text-center">{t('الكمية', 'Qty')}</th>
                      {allowPriceView && (
                        <>
                          <th className="px-2 py-1.5 text-center">{t('السعر', 'Price')}</th>
                          <th className="px-2 py-1.5 text-center">{t('الإجمالي', 'Total')}</th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#1B2F52]">
                    {(selectedInvoice.items || []).map((it, idx) => (
                      <tr key={idx}>
                        <td className="px-2 py-1 font-bold text-slate-900 dark:text-[#F3F7FC]">{it.productName}</td>
                        <td className="px-2 py-1 text-center font-mono text-slate-600 dark:text-[#A9BCD9] whitespace-nowrap">
                          {formatLocaleNumber(it.quantity)} {it.unit}
                        </td>
                        {allowPriceView && (
                          <>
                            <td className="px-2 py-1 text-center font-mono text-slate-600 dark:text-[#A9BCD9] awlad-tabular whitespace-nowrap">
                              {formatLocaleNumber(it.unitPrice)}
                            </td>
                            <td className="px-2 py-1 text-center font-mono font-black text-[#011E58] dark:text-[#85B8FF] awlad-tabular whitespace-nowrap">
                              {formatLocaleNumber(it.total)} {data.settings.currency}
                            </td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="shrink-0 border-t border-slate-200 dark:border-[#21375C] bg-slate-50/90 dark:bg-[#0E1C36] px-3 py-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <button
                type="button"
                disabled={!canPrintDoc}
                title={!canPrintDoc ? t('ليس لديك صلاحية الطباعة', 'You do not have print permission') : undefined}
                onClick={() => canPrintDoc && exportInvoiceDocument(selectedInvoice)}
                className="w-full h-9 rounded-lg bg-[#003589] hover:bg-[#011E58] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] text-white font-black flex items-center justify-center gap-2 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                {isNative ? <Share2 className="w-4 h-4" /> : <FileDown className="w-4 h-4" />}
                <span>{isNative ? t('مشاركة / حفظ الفاتورة', 'Share / Save Invoice') : t('طباعة / PDF', 'Print / PDF')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <QrScannerModal
        isOpen={isBarcodeScannerOpen}
        mode="barcode"
        onClose={() => setIsBarcodeScannerOpen(false)}
        onDetected={(rawText) => {
          setIsBarcodeScannerOpen(false);
          setSearchQuery(rawText.trim());
        }}
      />

      <CustomerLocationPickerModal
        isOpen={isLocationPickerOpen}
        onClose={() => setIsLocationPickerOpen(false)}
        onConfirm={(loc) => {
          setCheckoutLat(loc.latitude);
          setCheckoutLng(loc.longitude);
          setCheckoutGeo(loc.geoCoordinates);
          if (loc.address) setCheckoutAddress(loc.address);
          setFeedback({ type: 'success', text: t('تم تحديد موقع التوصيل على الخريطة.', 'Delivery location selected on map.') });
        }}
        initialLat={checkoutLat}
        initialLng={checkoutLng}
        initialGeoCoordinates={checkoutGeo}
        initialAddress={checkoutAddress}
        title={t('تحديد موقع التوصيل على الخريطة', 'Select Delivery Location on Map')}
      />

      {selectedMarketingOffer && (
        <MarketingOfferDetailModal
          offer={selectedMarketingOffer}
          products={activeProducts}
          warehouses={data.warehouses}
          availabilityRequests={data.stockAvailabilityRequests || []}
          currency={data.settings.currency}
          allowPriceView={allowPriceView}
          cachedMarketingMedia={cachedMarketingMedia}
          cachedProductMedia={cachedProductMedia}
          resolvePromo={data.resolveActiveOfferForProduct}
          onAddToCart={(prod, unit, qty, rect, imageUrl) => handleAddToCart(prod, unit, qty, rect, imageUrl)}
          onRequestAvailability={openAvailabilityModal}
          onOpenCollection={(colId) => {
            setSelectedMarketingCollectionId(colId);
            setSelectedBrandId(null);
            setShowAllSectionProducts(false);
            setSelectedGroupId('all');
            setSelectedCategory('all');
            setSelectedDisplayProductIds(null);
            onTabChange('categories');
          }}
          onClose={() => setSelectedMarketingOffer(null)}
        />
      )}

      {/* Confirm "اطلب نوفرهالك" Modal */}
      {availModalProduct && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-3"
          onClick={() => !availModalSubmitting && setAvailModalProduct(null)}
        >
          <form
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSubmitAvailabilityRequest}
            className="w-full sm:max-w-md bg-white dark:bg-[#0E1C36] rounded-t-xl sm:rounded-lg border border-slate-200 dark:border-[#21375C] max-h-[92dvh] flex flex-col overflow-hidden shadow-2xl text-xs"
          >
            <div className="flex items-start justify-between gap-2 border-b border-slate-100 dark:border-[#1B2F52] px-3 py-2.5 shrink-0 bg-white dark:bg-[#0E1C36]">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
                  <PackageSearch className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-xs sm:text-sm font-black text-slate-900 dark:text-[#F3F7FC]">
                    {t('اطلب نوفرهالك', 'Request Product Availability')}
                  </h3>
                  <p className="text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] truncate">
                    {availModalProduct.name}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={availModalSubmitting}
                onClick={() => setAvailModalProduct(null)}
                className="p-1 rounded-md bg-slate-100 dark:bg-[#132544] text-slate-600 dark:text-[#DCE6F5] cursor-pointer shrink-0"
                aria-label={t('إغلاق', 'Close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2.5">
              <p className="text-[11px] text-slate-600 dark:text-[#A9BCD9] leading-relaxed">
                {t(
                  'هذا الصنف غير متوفر بالمخزون حالياً. سيتم إرسال طلب توفير للإدارة ومتابعتك فور توفره دون إضافة أي مبلغ لحسابك.',
                  'This item is currently unavailable in warehouse stock. Your restock request will be sent to management with no balance impact.'
                )}
              </p>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-1">
                  {t('الكمية المطلوبة (اختياري):', 'Desired Quantity (Optional):')}
                </label>
                <input
                  type="number"
                  min={1}
                  step="any"
                  value={availModalQty}
                  onChange={(e) => setAvailModalQty(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full h-8 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-slate-900 dark:text-[#EEF4FC] px-2.5 font-mono"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-1">
                  {t('ملاحظات إضافية (اختياري):', 'Additional Notes (Optional):')}
                </label>
                <input
                  type="text"
                  value={availModalNotes}
                  onChange={(e) => setAvailModalNotes(e.target.value)}
                  placeholder={t('مثال: مطلوب خلال هذا الأسبوع...', 'e.g. Needed this week...')}
                  className="w-full h-8 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-slate-900 dark:text-[#EEF4FC] px-2.5"
                />
              </div>
            </div>

            <div className="shrink-0 border-t border-slate-200 dark:border-[#21375C] bg-slate-50/90 dark:bg-[#0E1C36] px-3 py-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex items-center gap-2">
              <button
                type="submit"
                disabled={availModalSubmitting}
                className="flex-1 h-9 rounded-lg bg-[#003589] hover:bg-[#011E58] text-white font-black disabled:opacity-50 cursor-pointer"
              >
                {availModalSubmitting
                  ? t('جاري إرسال الطلب...', 'Sending...')
                  : t('تأكيد طلب التوفير', 'Confirm Availability Request')}
              </button>
              <button
                type="button"
                disabled={availModalSubmitting}
                onClick={() => setAvailModalProduct(null)}
                className="h-9 px-3 rounded-lg bg-slate-100 dark:bg-[#132544] text-slate-700 dark:text-[#DCE6F5] font-bold cursor-pointer"
              >
                {t('إلغاء', 'Cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Product Detail Modal */}
      {detailProduct && (() => {
        const units = getProductUnits(detailProduct);
        const activeUnit = selectedUnitsByProd[detailProduct.id] || detailProduct.baseUnit;
        const unitFactor = units.find((u) => u.name === activeUnit)?.factor || 1;
        const promo = data.resolveActiveOfferForProduct(detailProduct, activeUnit);
        const effectivePrice = getEffectiveCustomerPrice(detailProduct, activeUnit, unitFactor);
        const available = isProductAvailable(detailProduct);
        const imgSrc = !failedImageIds[detailProduct.id]
          ? resolveProductMediaUrl(detailProduct, cachedProductMedia)
          : '';
        return (
          <div className="fixed inset-0 z-[95] bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center p-3">
            <div
              data-product-modal="true"
              className="w-full max-w-sm bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200 dark:border-[#21375C] shadow-2xl overflow-hidden flex flex-col max-h-[90dvh]"
            >
              <div className="flex items-center justify-between px-3 py-2.5 border-b border-slate-200 dark:border-[#21375C]">
                <span className="text-xs font-black text-[#011E58] dark:text-[#F3F7FC] truncate">
                  {t('تفاصيل الصنف', 'Product Details')}
                </span>
                <button
                  type="button"
                  onClick={() => setDetailProduct(null)}
                  className="w-7 h-7 rounded-full bg-slate-100 dark:bg-[#132544] flex items-center justify-center text-slate-600 dark:text-[#DCE6F5] cursor-pointer"
                  aria-label={t('إغلاق', 'Close')}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto p-3.5 space-y-3">
                <div className="w-full aspect-square max-h-56 rounded-xl bg-slate-50 dark:bg-[#132544] border border-slate-100 dark:border-[#21375C] flex items-center justify-center p-3 overflow-hidden">
                  {imgSrc ? (
                    <img
                      src={imgSrc}
                      alt={detailProduct.name}
                      data-product-image="true"
                      className="w-full h-full object-contain"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <Package className="w-12 h-12 text-slate-300 dark:text-[#6E89B2]" />
                  )}
                </div>
                <div className="space-y-1">
                  <p className="text-[11px] font-bold text-slate-400 dark:text-[#849BBF]">
                    {[detailProduct.groupName, detailProduct.category].filter(Boolean).join(' ← ')}
                  </p>
                  <h3 className="text-sm font-black text-[#0B2A6B] dark:text-[#F3F7FC] leading-snug">
                    {detailProduct.name}
                  </h3>
                  {detailProduct.shortDescription && (
                    <p className="text-xs text-slate-600 dark:text-[#A9BCD9] leading-relaxed">
                      {detailProduct.shortDescription}
                    </p>
                  )}
                </div>
                {units.length > 1 && (
                  <div className="space-y-1">
                    <span className="text-[11px] font-bold text-slate-500 dark:text-[#97AECE]">
                      {t('الوحدة:', 'Unit:')}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {units.map((u) => (
                        <button
                          key={u.name}
                          type="button"
                          onClick={() =>
                            setSelectedUnitsByProd((prev) => ({ ...prev, [detailProduct.id]: u.name }))
                          }
                          className={`px-2.5 py-1 rounded-lg border text-xs font-bold cursor-pointer ${
                            activeUnit === u.name
                              ? 'bg-[#003589] text-white border-[#003589]'
                              : 'bg-slate-50 dark:bg-[#132544] text-slate-700 dark:text-[#DCE6F5] border-slate-200 dark:border-[#2A436E]'
                          }`}
                        >
                          {u.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {allowPriceView ? (
                  <div className="p-2.5 rounded-xl bg-blue-50/70 dark:bg-[#132544] border border-blue-100 dark:border-[#2A436E] flex items-center justify-between awlad-tabular">
                    <span className="text-xs font-bold text-slate-600 dark:text-[#A9BCD9]">
                      {t('السعر', 'Price')} ({activeUnit})
                    </span>
                    <div className="flex items-baseline gap-1.5">
                      {promo.hasPromo && (
                        <span className="text-xs text-slate-400 line-through">
                          {formatLocaleNumber(promo.regularPrice)}
                        </span>
                      )}
                      <strong className="text-base font-black text-[#0B3C91] dark:text-[#85B8FF]">
                        {effectivePrice !== null
                          ? `${formatLocaleNumber(effectivePrice)} ${data.settings.currency}`
                          : t('حسب التسعير', 'Per pricing')}
                      </strong>
                    </div>
                  </div>
                ) : (
                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#2A436E] text-center text-xs font-bold text-slate-500">
                    {t('السعر يظهر عند الاعتماد', 'Price shown upon approval')}
                  </div>
                )}
              </div>
              <div className="p-3 border-t border-slate-200 dark:border-[#21375C] flex items-center gap-2">
                {available ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      const origin = resolveProductOriginFromElement(e.currentTarget, imgSrc);
                      const added = handleAddToCart(detailProduct, activeUnit, 1, origin.rect, origin.imageUrl);
                      if (added) {
                        setDetailProduct(null);
                      }
                    }}
                    className="flex-1 h-10 rounded-full bg-[#0B3C91] hover:bg-[#082B6B] active:scale-[0.97] text-white text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer transition-all"
                  >
                    <ShoppingCart className="w-4 h-4" />
                    <span>{t('أضف للسلة', 'Add to Cart')}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      const target = detailProduct;
                      setDetailProduct(null);
                      openAvailabilityModal(target);
                    }}
                    className="flex-1 h-10 rounded-full bg-amber-600 hover:bg-amber-700 text-white text-xs font-black cursor-pointer"
                  >
                    {t('اطلب نوفرهالك', 'Request Availability')}
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
