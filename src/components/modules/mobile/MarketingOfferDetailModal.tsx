import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  FolderTree,
  Package,
  ShoppingCart,
  Tag,
  X,
  FileText,
  Sparkles,
} from 'lucide-react';
import { MarketingOffer, Product, StockAvailabilityRequest, Warehouse } from '../../../types';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleDateTime, formatLocaleNumber } from '../../../i18n/translator';
import { getProductAvailableQtyClient, isProductAvailableForStorefront, ResolvedProductPromo } from '../../../utils/storefront';
import { resolveMarketingAssetUrl, resolveProductMediaUrl } from '../../../services/mediaCache';
import { resolveProductOriginFromElement } from '../../../utils/flyingCartAnimation';

interface MarketingOfferDetailModalProps {
  offer: MarketingOffer;
  products: Product[];
  warehouses?: Warehouse[];
  availabilityRequests?: StockAvailabilityRequest[];
  currency: string;
  allowPriceView: boolean;
  cachedMarketingMedia?: Record<string, string>;
  cachedProductMedia?: Record<string, string>;
  resolvePromo: (product: Product, unitName?: string) => ResolvedProductPromo;
  onAddToCart: (product: Product, unitName?: string, qty?: number, rect?: DOMRect | null, imageUrl?: string) => void;
  onRequestAvailability?: (product: Product) => void;
  onOpenCollection?: (collectionId: string) => void;
  onClose: () => void;
  isAdminPreview?: boolean;
  isDraftOffer?: boolean;
  onPublishNow?: () => void;
}

export const MarketingOfferDetailModal: React.FC<MarketingOfferDetailModalProps> = ({
  offer,
  products,
  warehouses,
  availabilityRequests = [],
  currency,
  allowPriceView,
  cachedMarketingMedia,
  cachedProductMedia,
  resolvePromo,
  onAddToCart,
  onRequestAvailability,
  onOpenCollection,
  onClose,
  isAdminPreview = false,
  isDraftOffer = false,
  onPublishNow,
}) => {
  const { t, isRtl } = usePreferences();
  const [activeImageIdx, setActiveImageIdx] = useState(0);
  const [selectedUnits, setSelectedUnits] = useState<Record<string, string>>({});
  const [bundleSets, setBundleSets] = useState(1);
  const bundleSpecs = offer.offerType === 'bundle' && Array.isArray(offer.bundleItems) ? offer.bundleItems : [];
  const bundleMaxSets = offer.allowRepeat === true
    ? Math.max(1, Math.min(100, Math.floor(Number(offer.maxRepeatsPerInvoice || 1))))
    : 1;
  const bundleProductsAvailable = bundleSpecs.length > 0 && bundleSpecs.every((spec) => {
    const product = products.find((p) => p.id === spec.productId && p.status === 'active');
    if (!product || !isProductAvailableForStorefront(product, warehouses)) return false;
    const unitFactor = spec.unit && spec.unit !== product.baseUnit
      ? Number(product.units?.find((u) => u.name === spec.unit)?.conversionFactor || 1)
      : 1;
    const requiredBaseQty = Number(spec.quantity || 0) * unitFactor * Math.max(1, Math.min(bundleSets, bundleMaxSets));
    return requiredBaseQty > 0 && getProductAvailableQtyClient(product, warehouses) >= requiredBaseQty;
  });
  useEffect(() => {
    setBundleSets(1);
    setSelectedUnits({});
  }, [offer.id]);

  const images = useMemo(() => {
    const raw = Array.isArray(offer.images) ? [...offer.images] : [];
    raw.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || (a.sortOrder || 0) - (b.sortOrder || 0));
    return raw;
  }, [offer.images]);

  const linkedProducts = useMemo(() => {
    const idSet = new Set(
      offer.offerType === 'bundle'
        ? (offer.bundleItems || []).map((item) => item.productId)
        : [...(offer.resolvedProductIds || []), ...(offer.targetProductIds || [])]
    );
    return products.filter((p) => p.status === 'active' && idSet.has(p.id));
  }, [offer.offerType, offer.bundleItems, offer.resolvedProductIds, offer.targetProductIds, products]);

  const activeImg = images[activeImageIdx] || images[0];
  const PrevIcon = isRtl ? ChevronRight : ChevronLeft;
  const NextIcon = isRtl ? ChevronLeft : ChevronRight;

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-3">
      <div className="bg-white dark:bg-[#0E1C36] w-full sm:max-w-lg rounded-t-xl sm:rounded-lg border border-slate-200 dark:border-[#21375C] max-h-[92dvh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="shrink-0 px-3.5 py-2.5 border-b border-slate-100 dark:border-[#21375C] flex items-center justify-between gap-2 bg-[#011E58] text-white">
          <div className="flex items-center gap-2 min-w-0">
            <Tag className="w-4 h-4 shrink-0 text-amber-300" />
            <h3 className="text-xs sm:text-sm font-black truncate">{offer.title}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-md bg-white/15 hover:bg-white/25 flex items-center justify-center shrink-0 cursor-pointer"
            aria-label={t('إغلاق', 'Close')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Admin Pre-Publish Banner */}
        {isAdminPreview && (
          <div className="shrink-0 px-3.5 py-2 bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-black text-amber-900 dark:text-amber-200">
              {isDraftOffer
                ? t('معاينة العرض قبل النشر (مسودة — غير ظاهر للعملاء بعد)', 'Pre-Publish Preview (Draft — Not Visible Yet)')
                : t('معاينة العرض كما يظهر للعملاء على الموبايل', 'Customer Mobile Preview')}
            </span>
            {isDraftOffer && onPublishNow && (
              <button
                type="button"
                onClick={onPublishNow}
                className="h-7 px-3 rounded-md bg-[#003589] hover:bg-[#011E58] text-white text-[11px] font-black cursor-pointer"
              >
                {t('نشر ومزامنة العرض الآن', 'Publish & Sync Now')}
              </button>
            )}
          </div>
        )}

        {/* Body */}
        <div className="p-3 space-y-3 overflow-y-auto flex-1 min-h-0">
          {/* Multi-Image Gallery */}
          {images.length > 0 && (
            <div className="space-y-1.5">
              <div className="relative w-full aspect-[16/9] rounded-lg bg-[#06183A] border border-slate-200 dark:border-[#21375C] overflow-hidden flex items-center justify-center">
                <img
                  src={resolveMarketingAssetUrl(activeImg?.imageUrl, cachedMarketingMedia)}
                  alt={activeImg?.altText || offer.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-contain"
                />
                {offer.badgeText && (
                  <div className="absolute top-2 start-2 bg-[#C81E1E] text-white text-[11px] font-black px-2 py-0.5 rounded shadow-xs">
                    {offer.badgeText}
                  </div>
                )}
                {images.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        setActiveImageIdx((prev) => (prev - 1 + images.length) % images.length)
                      }
                      className="absolute start-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-md bg-black/55 text-white flex items-center justify-center cursor-pointer"
                      aria-label={t('الصورة السابقة', 'Previous image')}
                    >
                      <PrevIcon className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveImageIdx((prev) => (prev + 1) % images.length)}
                      className="absolute end-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-md bg-black/55 text-white flex items-center justify-center cursor-pointer"
                      aria-label={t('الصورة التالية', 'Next image')}
                    >
                      <NextIcon className="w-4 h-4" />
                    </button>
                    <span className="absolute bottom-2 end-2 bg-black/65 text-white text-[10px] font-black px-2 py-0.5 rounded awlad-tabular">
                      {formatLocaleNumber(activeImageIdx + 1)} / {formatLocaleNumber(images.length)}
                    </span>
                  </>
                )}
              </div>

              {images.length > 1 && (
                <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                  {images.map((img, i) => (
                    <button
                      key={img.id || i}
                      type="button"
                      onClick={() => setActiveImageIdx(i)}
                      className={`w-14 h-11 rounded border overflow-hidden shrink-0 cursor-pointer bg-[#06183A] ${
                        i === activeImageIdx
                          ? 'border-[#003589] ring-2 ring-[#003589]/35'
                          : 'border-slate-200 dark:border-[#21375C] opacity-75'
                      }`}
                    >
                      <img
                        src={resolveMarketingAssetUrl(img.imageUrl, cachedMarketingMedia)}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-contain"
                      />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Description, Conditions/Rules, Terms & Schedule */}
          {(offer.description ||
            offer.terms ||
            offer.startsAt ||
            offer.endsAt ||
            (offer.minQuantity && offer.minQuantity > 1) ||
            offer.discountType === 'buy_x_get_y') && (
            <div className="bg-slate-50 dark:bg-[#10203D] rounded-lg border border-slate-200 dark:border-[#21375C] p-2.5 space-y-2">
              {offer.description && (
                <p className="text-xs text-slate-800 dark:text-[#DCE6F5] leading-relaxed font-bold">
                  {offer.description}
                </p>
              )}

              {(offer.discountType === 'buy_x_get_y' || (offer.minQuantity && offer.minQuantity > 1)) && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {offer.discountType === 'buy_x_get_y' && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-[11px] font-black awlad-tabular">
                      <Sparkles className="w-3 h-3" />
                      {t(
                        `اشترِ ${formatLocaleNumber(Number(offer.buyQty || offer.minQuantity || 1))} واحصل على ${formatLocaleNumber(Number(offer.getQty || 1))} مجاناً`,
                        `Buy ${formatLocaleNumber(Number(offer.buyQty || offer.minQuantity || 1))} Get ${formatLocaleNumber(Number(offer.getQty || 1))} Free`
                      )}
                    </span>
                  )}
                  {offer.minQuantity && offer.minQuantity > 1 && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E] text-[#011E58] dark:text-[#85B8FF] text-[11px] font-black awlad-tabular">
                      {t(
                        `الحد الأدنى للاستفادة: ${formatLocaleNumber(offer.minQuantity)} وحدة`,
                        `Minimum quantity: ${formatLocaleNumber(offer.minQuantity)} units`
                      )}
                    </span>
                  )}
                </div>
              )}

              {offer.terms && (
                <div className="rounded-md bg-white dark:bg-[#0E1C36] border border-slate-200/80 dark:border-[#21375C] p-2 space-y-0.5">
                  <p className="text-[11px] font-black text-[#003589] dark:text-[#85B8FF] flex items-center gap-1">
                    <FileText className="w-3.5 h-3.5" />
                    <span>{t('شروط الاستفادة من العرض', 'Offer Terms & Conditions')}</span>
                  </p>
                  <p className="text-[11px] text-slate-600 dark:text-[#A9BCD9] leading-relaxed whitespace-pre-line">
                    {offer.terms}
                  </p>
                </div>
              )}

              {(offer.startsAt || offer.endsAt) && (
                <p className="text-[11px] text-slate-500 dark:text-[#97AECE] flex items-center gap-1.5 awlad-tabular">
                  <Clock className="w-3.5 h-3.5 text-[#003589] dark:text-[#85B8FF]" />
                  <span>
                    {offer.endsAt
                      ? `${t('ينتهي العرض في:', 'Expires at:')} ${formatLocaleDateTime(offer.endsAt)}`
                      : `${t('بدأ في:', 'Started:')} ${formatLocaleDateTime(offer.startsAt || '')}`}
                  </span>
                </p>
              )}
            </div>
          )}

          {/* Browse Linked Collection CTA if present */}
          {(offer.collectionId || (offer.targetCollectionIds && offer.targetCollectionIds.length > 0)) && onOpenCollection && (
            <button
              type="button"
              onClick={() => {
                const colId = offer.collectionId || offer.targetCollectionIds[0];
                if (colId) {
                  onClose();
                  onOpenCollection(colId);
                }
              }}
              className="w-full h-9 rounded-lg bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E] text-[#011E58] dark:text-[#85B8FF] text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <FolderTree className="w-4 h-4" />
              <span>{t('استعراض القسم الكامل للعرض', 'Browse Full Offer Collection')}</span>
            </button>
          )}

          {/* Offer Products List */}
          {linkedProducts.length > 0 && (
            <div className="space-y-1.5">
              <h4 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
                {t('الأصناف المشمولة في العرض', 'Included Products')} ({formatLocaleNumber(linkedProducts.length)})
              </h4>
              <div className="space-y-1.5">
                {linkedProducts.map((prod) => {
                  const bundleSpec = offer.offerType === 'bundle'
                    ? bundleSpecs.find((spec) => spec.productId === prod.id)
                    : undefined;
                  const unitName = bundleSpec?.unit || selectedUnits[prod.id] || offer.unit || prod.baseUnit;
                  const units = [
                    prod.baseUnit,
                    ...(prod.units || []).map((u) => u.name).filter((n) => n && n !== prod.baseUnit),
                  ];
                  const promo = resolvePromo(prod, unitName);
                  const prodImg = resolveProductMediaUrl(prod, cachedProductMedia);
                  const bundleUnitFactor = bundleSpec && bundleSpec.unit && bundleSpec.unit !== prod.baseUnit
                    ? Number(prod.units?.find((u) => u.name === bundleSpec.unit)?.conversionFactor || 1)
                    : 1;
                  const bundleRequiredBaseQty = bundleSpec
                    ? Number(bundleSpec.quantity || 0) * bundleUnitFactor * Math.max(1, Math.min(bundleSets, bundleMaxSets))
                    : 0;
                  const available = isProductAvailableForStorefront(prod, warehouses) &&
                    (!bundleSpec || (bundleRequiredBaseQty > 0 && getProductAvailableQtyClient(prod, warehouses) >= bundleRequiredBaseQty));
                  const existingReq = availabilityRequests.find(
                    (r) =>
                      r.productId === prod.id &&
                      ['new', 'waiting_restock', 'back_in_stock', 'reviewed'].includes(r.status)
                  );

                  return (
                    <div
                      key={prod.id}
                      data-offer-product-row="true"
                      className={`rounded-lg border border-slate-200 dark:border-[#21375C] p-2 flex items-center justify-between gap-2 bg-white dark:bg-[#0E1C36] ${
                        !available ? 'opacity-90' : ''
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <div className="w-11 h-11 rounded bg-white dark:bg-[#132544] border border-slate-100 dark:border-[#21375C] overflow-hidden flex items-center justify-center shrink-0 p-0.5">
                          {prodImg ? (
                            <img
                              src={prodImg}
                              alt={prod.name}
                              data-product-image="true"
                              referrerPolicy="no-referrer"
                              className={`w-full h-full object-contain ${!available ? 'grayscale opacity-75' : ''}`}
                            />
                          ) : (
                            <Package className="w-5 h-5 text-slate-300" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] truncate">
                            {prod.name}
                          </p>
                          <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                            {!available && (
                              <span className="text-[10px] font-black text-red-600 dark:text-red-400">
                                {t('غير متوفر حالياً', 'Unavailable')}
                              </span>
                            )}
                            {offer.offerType !== 'bundle' && units.length > 1 ? (
                              <select
                                value={unitName}
                                onChange={(e) =>
                                  setSelectedUnits((prev) => ({ ...prev, [prod.id]: e.target.value }))
                                }
                                className="text-[10px] font-bold px-1.5 py-0.5 rounded border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D]"
                              >
                                {units.map((u) => (
                                  <option key={u} value={u}>
                                    {t(u)}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <span className="text-[10px] font-bold text-slate-500">{t(unitName)}</span>
                            )}
                            {offer.offerType === 'bundle' ? (
                              <span className="text-[10px] font-black text-indigo-700 dark:text-indigo-300">
                                {t('كمية الباقة:', 'Bundle qty:')} {formatLocaleNumber(bundleSpec?.quantity || 0)}
                                {allowPriceView && !offer.hideComponentPrices && bundleSpec?.offerUnitPrice !== undefined && bundleSpec?.offerUnitPrice !== null
                                  ? ` · ${formatLocaleNumber(Number(bundleSpec.offerUnitPrice))} ${t(currency)}`
                                  : ''}
                              </span>
                            ) : allowPriceView ? (
                              <span className="text-xs font-black text-[#003589] dark:text-[#85B8FF] awlad-tabular">
                                {formatLocaleNumber(promo.effectivePrice)} {t(currency)}
                              </span>
                            ) : null}
                            {allowPriceView && !(offer.offerType === 'bundle' && offer.hideComponentPrices) && promo.hasPromo && (
                              <>
                                <span className="text-[10px] text-slate-400 line-through awlad-tabular">
                                  {formatLocaleNumber(promo.regularPrice)}
                                </span>
                                {promo.discountPercent && promo.discountPercent > 0 && (
                                  <span className="text-[10px] font-black px-1 py-0.5 rounded bg-red-100 dark:bg-red-950/60 text-[#C81E1E] awlad-tabular">
                                    -{Math.round(promo.discountPercent)}%
                                  </span>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      {!available && !isAdminPreview && onRequestAvailability ? (
                        <button
                          type="button"
                          disabled={Boolean(existingReq)}
                          onClick={() => onRequestAvailability(prod)}
                          className="h-9 px-2.5 rounded-md bg-amber-600 hover:bg-amber-700 disabled:bg-slate-200 dark:disabled:bg-[#132544] disabled:text-slate-500 dark:disabled:text-[#97AECE] text-white text-[11px] font-black shrink-0 cursor-pointer"
                        >
                          {existingReq
                            ? existingReq.isLocalPending ||
                              existingReq.syncStatus === 'pending' ||
                              existingReq.syncStatus === 'failed'
                              ? t('محفوظ محليًا', 'Saved locally')
                              : t('تم إرسال طلبك', 'Requested')
                            : t('اطلب نوفرهالك', 'Request Item')}
                        </button>
                      ) : offer.offerType === 'bundle' ? (
                        <span className="text-[10px] font-black text-indigo-700 dark:text-indigo-300 shrink-0">
                          {t('ضمن الباقة', 'In bundle')}
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={!available || isAdminPreview}
                          onClick={(e) => {
                            if (isAdminPreview) return;
                            const origin = resolveProductOriginFromElement(e.currentTarget, prodImg);
                            const qtyToAdd = Math.max(1, Number(offer.minQuantity || 1));
                            onAddToCart(prod, unitName, qtyToAdd, origin.rect, origin.imageUrl);
                          }}
                          className="h-9 px-2.5 rounded-md bg-[#003589] hover:bg-[#011E58] active:scale-[0.96] disabled:bg-slate-200 disabled:text-slate-400 text-white text-[11px] font-black flex items-center gap-1 shrink-0 cursor-pointer transition-all"
                        >
                          <ShoppingCart className="w-3.5 h-3.5" />
                          <span>
                            {isAdminPreview
                              ? t('زر الطلب للعميل', 'Customer CTA')
                              : available
                              ? offer.minQuantity && offer.minQuantity > 1
                                ? t(`أضف ${formatLocaleNumber(offer.minQuantity)} للسلة`, `Add ${formatLocaleNumber(offer.minQuantity)}`)
                                : t('أضف للسلة', 'Add')
                              : t('غير متوفر حالياً', 'Unavailable')}
                          </span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              {offer.offerType === 'bundle' && (
                <div className="rounded-lg border border-indigo-200 dark:border-indigo-900 bg-indigo-50/70 dark:bg-indigo-950/20 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-black text-indigo-950 dark:text-indigo-100">
                        {t('باقة كاملة بكميات ثابتة', 'Complete bundle with fixed quantities')}
                      </p>
                      <p className="text-[10px] text-indigo-800/80 dark:text-indigo-200/80">
                        {t('سيتم إضافة كل أصناف الباقة بكمياتها المحددة معًا.', 'All bundle products are added together at their defined quantities.')}
                      </p>
                    </div>
                    {allowPriceView && Number(offer.offerPrice || 0) > 0 && (
                      <span className="text-sm font-black text-indigo-950 dark:text-indigo-100 whitespace-nowrap awlad-tabular">
                        {formatLocaleNumber(Number(offer.offerPrice) * Math.max(1, Math.min(bundleSets, bundleMaxSets)))} {t(currency)}
                      </span>
                    )}
                  </div>
                  {offer.allowRepeat === true && bundleMaxSets > 1 && (
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs font-bold text-indigo-950 dark:text-indigo-100">
                        {t('عدد مرات الباقة', 'Bundle sets')}
                      </span>
                      <div className="flex items-center gap-2">
                        <button type="button" disabled={bundleSets <= 1} onClick={() => setBundleSets((v) => Math.max(1, v - 1))}
                          className="w-8 h-8 rounded border border-indigo-300 dark:border-indigo-700 disabled:opacity-40 font-black">−</button>
                        <span className="min-w-6 text-center font-black tabular-nums">{Math.max(1, Math.min(bundleSets, bundleMaxSets))}</span>
                        <button type="button" disabled={bundleSets >= bundleMaxSets} onClick={() => setBundleSets((v) => Math.min(bundleMaxSets, v + 1))}
                          className="w-8 h-8 rounded border border-indigo-300 dark:border-indigo-700 disabled:opacity-40 font-black">+</button>
                      </div>
                    </div>
                  )}
                  <button type="button" disabled={!bundleProductsAvailable || isAdminPreview}
                    onClick={(e) => {
                      if (isAdminPreview || !bundleProductsAvailable) return;
                      const sets = Math.max(1, Math.min(bundleSets, bundleMaxSets));
                      const origin = resolveProductOriginFromElement(e.currentTarget);
                      for (const spec of bundleSpecs) {
                        const product = products.find((p) => p.id === spec.productId);
                        if (!product) continue;
                        const unitName = spec.unit || product.baseUnit;
                        const imageUrl = resolveProductMediaUrl(product, cachedProductMedia);
                        onAddToCart(product, unitName, Number(spec.quantity || 1) * sets, origin.rect, imageUrl);
                      }
                    }}
                    className="w-full h-10 rounded-lg bg-[#003589] hover:bg-[#011E58] disabled:bg-slate-300 disabled:text-slate-500 text-white text-xs font-black flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed">
                    <ShoppingCart className="w-4 h-4" />
                    {t('أضف الباقة كاملة للسلة', 'Add complete bundle to cart')}
                  </button>
                  {!bundleProductsAvailable && (
                    <p className="text-[10px] font-bold text-red-600 dark:text-red-400">
                      {t('لا يمكن إضافة الباقة كاملة لأن صنفًا واحدًا على الأقل غير متوفر.', 'The complete bundle cannot be added because at least one item is unavailable.')}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="shrink-0 px-3.5 py-2.5 border-t border-slate-200 dark:border-[#21375C] bg-slate-50 dark:bg-[#0B172E] flex justify-end pb-[max(0.625rem,env(safe-area-inset-bottom))]">
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-4 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] text-slate-700 dark:text-[#DCE6F5] text-xs font-bold cursor-pointer"
          >
            {t('إغلاق', 'Close')}
          </button>
        </div>
      </div>
    </div>
  );
};
