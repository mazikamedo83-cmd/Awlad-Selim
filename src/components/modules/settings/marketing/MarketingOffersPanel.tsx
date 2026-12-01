import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Pencil,
  Plus,
  Save,
  Search,
  Sparkles,
  Star,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  Customer,
  MarketingAdminSnapshot,
  MarketingDiscountType,
  MarketingOffer,
  MarketingOfferImage,
  MarketingOfferType,
  Product,
} from '../../../../types';
import { usePreferences } from '../../../../context/PreferencesContext';
import { formatLocaleDateTime, formatLocaleNumber } from '../../../../i18n/translator';
import { resolveMarketingAssetUrl } from '../../../../services/mediaCache';
import {
  createMarketingOfferApi,
  deleteMarketingOfferApi,
  reorderMarketingOffersApi,
  updateMarketingOfferApi,
} from '../../../../services/api';
import {
  DISCOUNT_TYPE_META,
  OFFER_TYPE_META,
  toDatetimeLocalValue,
  uploadCompressedMarketingFile,
} from './marketingUiUtils';
import { MarketingOfferDetailModal } from '../../mobile/MarketingOfferDetailModal';
import { ResolvedProductPromo, resolveUnitRegularPrice } from '../../../../utils/storefront';

interface MarketingOffersPanelProps {
  snapshot: MarketingAdminSnapshot;
  products: Product[];
  customers: Customer[];
  currency: string;
  onSnapshotChange: (next: MarketingAdminSnapshot) => void;
  onFeedback: (msg: { type: 'success' | 'error'; text: string }) => void;
}

export const MarketingOffersPanel: React.FC<MarketingOffersPanelProps> = ({
  snapshot,
  products,
  customers,
  currency,
  onSnapshotChange,
  onFeedback,
}) => {
  const { t, language } = usePreferences();

  const offers = useMemo(
    () => [...(snapshot.offers || [])].sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)),
    [snapshot.offers]
  );
  const collections = snapshot.collections || [];
  const activeProducts = useMemo(
    () => products.filter((p) => p.status === 'active'),
    [products]
  );
  const activeCustomers = useMemo(
    () => customers.filter((c) => c.status !== 'blocked'),
    [customers]
  );

  const [searchTerm, setSearchTerm] = useState('');
  const [busy, setBusy] = useState(false);
  const [previewOffer, setPreviewOffer] = useState<MarketingOffer | null>(null);

  // Form state (supports both Create & Edit)
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [offerType, setOfferType] = useState<MarketingOfferType>('single_product');
  const [badgeText, setBadgeText] = useState('');
  const [discountType, setDiscountType] = useState<MarketingDiscountType>('fixed_price');
  const [discountValue, setDiscountValue] = useState('');
  const [offerPrice, setOfferPrice] = useState('');
  const [applyToPricing, setApplyToPricing] = useState(true);
  const [unit, setUnit] = useState('');
  const [targetProductIds, setTargetProductIds] = useState<string[]>([]);
  const [targetCollectionIds, setTargetCollectionIds] = useState<string[]>([]);
  const [targetCustomerIds, setTargetCustomerIds] = useState<string[]>([]);
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [isPublished, setIsPublished] = useState(true);
  const [images, setImages] = useState<MarketingOfferImage[]>([]);

  const [prodPickerSearch, setProdPickerSearch] = useState('');
  const [custPickerSearch, setCustPickerSearch] = useState('');

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setDescription('');
    setOfferType('single_product');
    setBadgeText('عرض مميز');
    setDiscountType('fixed_price');
    setDiscountValue('');
    setOfferPrice('');
    setApplyToPricing(true);
    setUnit('');
    setTargetProductIds([]);
    setTargetCollectionIds([]);
    setTargetCustomerIds([]);
    setStartsAt('');
    setEndsAt('');
    setIsActive(true);
    setIsPublished(true);
    setImages([]);
    setProdPickerSearch('');
    setCustPickerSearch('');
  };

  const openCreateForm = () => {
    resetForm();
    setFormOpen(true);
  };

  const openEditForm = (offer: MarketingOffer) => {
    setEditingId(offer.id);
    setTitle(offer.title || '');
    setDescription(offer.description || '');
    setOfferType(offer.offerType || 'selected_products');
    setBadgeText(offer.badgeText || '');
    setDiscountType(offer.discountType || 'none');
    setDiscountValue(
      offer.discountValue !== undefined && offer.discountValue !== null && offer.discountValue > 0
        ? String(offer.discountValue)
        : ''
    );
    setOfferPrice(
      offer.offerPrice !== undefined && offer.offerPrice !== null && offer.offerPrice > 0
        ? String(offer.offerPrice)
        : ''
    );
    setApplyToPricing(offer.applyToPricing !== false);
    setUnit(offer.unit || '');
    setTargetProductIds([...(offer.targetProductIds || [])]);
    setTargetCollectionIds(
      offer.targetCollectionIds?.length
        ? [...offer.targetCollectionIds]
        : offer.collectionId
        ? [offer.collectionId]
        : []
    );
    setTargetCustomerIds([...(offer.targetCustomerIds || [])]);
    setStartsAt(toDatetimeLocalValue(offer.startsAt));
    setEndsAt(toDatetimeLocalValue(offer.endsAt));
    setIsActive(offer.isActive !== false);
    setIsPublished(offer.isPublished !== false);
    setImages(
      (offer.images || []).map((img, i) => ({
        ...img,
        sortOrder: img.sortOrder ?? i + 1,
      }))
    );
    setFormOpen(true);
  };

  const singleSelectedProduct = useMemo(() => {
    if (offerType !== 'single_product' || targetProductIds.length === 0) return null;
    return activeProducts.find((p) => p.id === targetProductIds[0]) || null;
  }, [offerType, targetProductIds, activeProducts]);

  const singleProductUnits = useMemo(() => {
    if (!singleSelectedProduct) return [];
    const list = [singleSelectedProduct.baseUnit];
    for (const u of singleSelectedProduct.units || []) {
      if (u.name && !list.includes(u.name)) list.push(u.name);
    }
    return list;
  }, [singleSelectedProduct]);

  const handleMultiImageUpload = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setBusy(true);
    try {
      const uploaded: MarketingOfferImage[] = [];
      for (let i = 0; i < fileList.length; i += 1) {
        const file = fileList[i];
        const url = await uploadCompressedMarketingFile(file, 'offer', editingId || 'new', 1280);
        uploaded.push({
          id: `tmp-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
          imageUrl: url,
          altText: title || file.name,
          sortOrder: images.length + uploaded.length + 1,
          isPrimary: images.length === 0 && uploaded.length === 0,
        });
      }
      setImages((prev) => [...prev, ...uploaded]);
    } catch (err: any) {
      onFeedback({
        type: 'error',
        text: err?.message || t('تعذر رفع صور العرض', 'Failed to upload offer images'),
      });
    } finally {
      setBusy(false);
    }
  };

  const moveImage = (index: number, delta: -1 | 1) => {
    setImages((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const temp = copy[index];
      copy[index] = copy[target];
      copy[target] = temp;
      return copy.map((img, i) => ({ ...img, sortOrder: i + 1 }));
    });
  };

  const markPrimaryImage = (index: number) => {
    setImages((prev) => prev.map((img, i) => ({ ...img, isPrimary: i === index })));
  };

  const handleSubmitOffer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      onFeedback({ type: 'error', text: t('يرجى إدخال عنوان العرض.', 'Please enter offer title.') });
      return;
    }

    const effectiveDiscountType: MarketingDiscountType =
      offerType === 'image_banner' ? 'none' : discountType;

    if (
      offerType === 'single_product' &&
      targetProductIds.length === 0
    ) {
      onFeedback({
        type: 'error',
        text: t('اختر الصنف المستهدف لعرض المنتج الواحد.', 'Select the target product for single product offer.'),
      });
      return;
    }

    if (
      (offerType === 'group' || offerType === 'section') &&
      targetCollectionIds.length === 0
    ) {
      onFeedback({
        type: 'error',
        text: t('اختر المجموعة أو القسم المستهدف للعرض.', 'Select at least one target collection or section.'),
      });
      return;
    }

    const parsedOfferPrice =
      effectiveDiscountType === 'fixed_price' && offerPrice.trim()
        ? Number(offerPrice)
        : null;
    const parsedDiscountVal =
      (effectiveDiscountType === 'percent' || effectiveDiscountType === 'fixed_amount') &&
      discountValue.trim()
        ? Number(discountValue)
        : 0;

    if (
      effectiveDiscountType === 'fixed_price' &&
      applyToPricing &&
      (!parsedOfferPrice || parsedOfferPrice <= 0)
    ) {
      onFeedback({
        type: 'error',
        text: t('يرجى إدخال سعر عرض نهائي أكبر من صفر.', 'Please enter a valid offer price greater than 0.'),
      });
      return;
    }

    const payload: Partial<MarketingOffer> & { title: string } = {
      title: title.trim(),
      description: description.trim() || undefined,
      offerType,
      badgeText: badgeText.trim() || undefined,
      collectionId: targetCollectionIds[0] || null,
      discountType: effectiveDiscountType,
      discountValue: Number.isFinite(parsedDiscountVal) ? parsedDiscountVal : 0,
      offerPrice: parsedOfferPrice,
      applyToPricing: effectiveDiscountType !== 'none' && applyToPricing,
      unit: offerType === 'single_product' ? unit || singleSelectedProduct?.baseUnit : undefined,
      targetProductIds,
      targetCollectionIds,
      targetCustomerIds,
      startsAt: startsAt ? new Date(startsAt).toISOString() : null,
      endsAt: endsAt ? new Date(endsAt).toISOString() : null,
      isActive,
      isPublished,
      sortOrder: editingId ? undefined : offers.length + 1,
      images: images.map((img, i) => ({
        ...img,
        sortOrder: i + 1,
      })),
    };

    setBusy(true);
    try {
      const res = editingId
        ? await updateMarketingOfferApi(editingId, payload)
        : await createMarketingOfferApi(payload);
      onSnapshotChange(res.snapshot);
      setFormOpen(false);
      resetForm();
      onFeedback({
        type: 'success',
        text: editingId
          ? t('تم تحديث العرض ومزامنته مع تطبيق العملاء فوراً.', 'Offer updated and synced to customer app.')
          : t('تم إنشاء العرض وحفظه في قاعدة البيانات ومزامنته للعملاء.', 'Offer created and synced to customer app.'),
      });
    } catch (err: any) {
      onFeedback({
        type: 'error',
        text: err?.message || t('تعذر حفظ العرض', 'Failed to save offer'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleOfferActive = async (offer: MarketingOffer) => {
    setBusy(true);
    try {
      const res = await updateMarketingOfferApi(offer.id, {
        isActive: offer.isActive === false,
      });
      onSnapshotChange(res.snapshot);
    } catch (err: any) {
      onFeedback({ type: 'error', text: err?.message || t('تعذر تحديث حالة العرض', 'Failed to toggle offer') });
    } finally {
      setBusy(false);
    }
  };

  const handleReorderOffer = async (index: number, delta: -1 | 1) => {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= offers.length) return;
    const copy = [...offers];
    const tmp = copy[index];
    copy[index] = copy[targetIdx];
    copy[targetIdx] = tmp;
    setBusy(true);
    try {
      const res = await reorderMarketingOffersApi(
        copy.map((o, i) => ({ id: o.id, sortOrder: i + 1 }))
      );
      onSnapshotChange(res.snapshot);
    } catch (err: any) {
      onFeedback({ type: 'error', text: err?.message || t('تعذر إعادة الترتيب', 'Failed to reorder') });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteOffer = async (offer: MarketingOffer) => {
    setBusy(true);
    try {
      const res = await deleteMarketingOfferApi(offer.id);
      onSnapshotChange(res.snapshot);
      onFeedback({
        type: 'success',
        text: t('تم حذف العرض دون التأثير على أسعار الأصناف أو الفواتير.', 'Offer deleted safely.'),
      });
    } catch (err: any) {
      onFeedback({ type: 'error', text: err?.message || t('تعذر حذف العرض', 'Failed to delete offer') });
    } finally {
      setBusy(false);
    }
  };

  const resolveOfferProductIds = (colIds: string[], prodIds: string[], type: MarketingOfferType): string[] => {
    const out = new Set<string>(prodIds);
    const colMap = new Map(collections.map((c) => [c.id, c]));
    for (const cid of colIds) {
      const col = colMap.get(cid);
      if (!col) continue;
      for (const pid of col.recursiveProductIds || col.directProductIds || col.productIds || []) {
        out.add(pid);
      }
    }
    if (type === 'new_arrivals' && out.size === 0) {
      [...activeProducts]
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
        .slice(0, 12)
        .forEach((p) => out.add(p.id));
    }
    return Array.from(out);
  };

  const openDraftFormPreview = () => {
    const effDiscount: MarketingDiscountType = offerType === 'image_banner' ? 'none' : discountType;
    const parsedPrice = effDiscount === 'fixed_price' && offerPrice.trim() ? Number(offerPrice) : null;
    const parsedVal =
      (effDiscount === 'percent' || effDiscount === 'fixed_amount') && discountValue.trim()
        ? Number(discountValue)
        : 0;
    setPreviewOffer({
      id: editingId || 'preview-draft-offer',
      title: title.trim() || t('معاينة مسودة العرض', 'Offer Draft Preview'),
      description: description.trim() || undefined,
      offerType,
      badgeText: badgeText.trim() || undefined,
      collectionId: targetCollectionIds[0] || null,
      discountType: effDiscount,
      discountValue: Number.isFinite(parsedVal) ? parsedVal : 0,
      offerPrice: parsedPrice,
      applyToPricing: effDiscount !== 'none' && applyToPricing,
      unit: offerType === 'single_product' ? unit || singleSelectedProduct?.baseUnit : undefined,
      targetProductIds,
      targetCollectionIds,
      targetCustomerIds,
      resolvedProductIds: resolveOfferProductIds(targetCollectionIds, targetProductIds, offerType),
      startsAt: startsAt ? new Date(startsAt).toISOString() : null,
      endsAt: endsAt ? new Date(endsAt).toISOString() : null,
      isActive,
      isPublished: false,
      sortOrder: 1,
      images: images.map((img, i) => ({ ...img, sortOrder: i + 1 })),
    });
  };

  const resolvePreviewPromo = (prod: Product, unitName?: string): ResolvedProductPromo => {
    const regularPrice = resolveUnitRegularPrice(prod, unitName);
    if (!previewOffer || previewOffer.discountType === 'none' || previewOffer.applyToPricing === false) {
      return { hasPromo: false, regularPrice, effectivePrice: regularPrice, discountPercent: 0 };
    }
    const cleanUnit = String(unitName || prod.baseUnit || '').trim();
    if (previewOffer.offerType === 'single_product' && previewOffer.unit && previewOffer.unit !== cleanUnit) {
      return { hasPromo: false, regularPrice, effectivePrice: regularPrice, discountPercent: 0 };
    }
    let effective = regularPrice;
    if (previewOffer.discountType === 'fixed_price' && previewOffer.offerPrice && previewOffer.offerPrice > 0) {
      effective = previewOffer.offerPrice;
    } else if (previewOffer.discountType === 'percent' && previewOffer.discountValue > 0) {
      effective = Math.max(0.01, Math.round(regularPrice * (1 - previewOffer.discountValue / 100) * 100) / 100);
    } else if (previewOffer.discountType === 'fixed_amount' && previewOffer.discountValue > 0) {
      effective = Math.max(0.01, Math.round((regularPrice - previewOffer.discountValue) * 100) / 100);
    }
    if (effective >= regularPrice) {
      return { hasPromo: false, regularPrice, effectivePrice: regularPrice, discountPercent: 0 };
    }
    return {
      hasPromo: true,
      offerId: previewOffer.id,
      badgeText: previewOffer.badgeText || t('عرض مميز', 'Special Offer'),
      regularPrice,
      effectivePrice: effective,
      discountPercent: Math.max(1, Math.round(((regularPrice - effective) / regularPrice) * 100)),
    };
  };

  const handlePublishPreviewOffer = async (offer: MarketingOffer) => {
    if (!offer.id || offer.id === 'preview-draft-offer') {
      setIsActive(true);
      setIsPublished(true);
      setPreviewOffer(null);
      return;
    }
    setBusy(true);
    try {
      const res = await updateMarketingOfferApi(offer.id, { isActive: true, isPublished: true });
      onSnapshotChange(res.snapshot);
      setPreviewOffer(null);
      onFeedback({
        type: 'success',
        text: t('تم نشر العرض ومزامنته مباشرة مع تطبيق العملاء.', 'Offer published and synced live to customer app.'),
      });
    } catch (err: any) {
      onFeedback({ type: 'error', text: err?.message || t('تعذر نشر العرض', 'Failed to publish offer') });
    } finally {
      setBusy(false);
    }
  };

  const filteredOffers = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return offers;
    return offers.filter(
      (o) =>
        o.title.toLowerCase().includes(q) ||
        (o.description || '').toLowerCase().includes(q) ||
        (o.badgeText || '').toLowerCase().includes(q) ||
        o.offerType.toLowerCase().includes(q)
    );
  }, [offers, searchTerm]);

  const pickerProducts = useMemo(() => {
    const q = prodPickerSearch.trim().toLowerCase();
    const list = !q
      ? activeProducts
      : activeProducts.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            (p.code || '').toLowerCase().includes(q) ||
            (p.barcode || '').toLowerCase().includes(q)
        );
    return list.slice(0, 80);
  }, [activeProducts, prodPickerSearch]);

  const pickerCustomers = useMemo(() => {
    const q = custPickerSearch.trim().toLowerCase();
    const list = !q
      ? activeCustomers
      : activeCustomers.filter(
          (c) =>
            c.name.toLowerCase().includes(q) ||
            (c.shopName || '').toLowerCase().includes(q) ||
            (c.phone || '').toLowerCase().includes(q)
        );
    return list.slice(0, 60);
  }, [activeCustomers, custPickerSearch]);

  return (
    <div className="space-y-3">
      {/* Header */}
      <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div>
          <h2 className="text-sm font-black text-slate-900 dark:text-[#F3F7FC] flex items-center gap-1.5">
            <Tag className="w-4 h-4 text-[#C81E1E]" />
            <span>{t('إدارة العروض التسويقية المتكاملة (9 أنواع)', 'Full Marketing Offers Manager (9 Types)')}</span>
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-[#97AECE] mt-0.5">
            {t(
              'أنشئ عروضاً على منتج، مجموعة، قسم، منتجات محددة، فلاش، وصول حديث، أو عروض مصورة متعددة الصور مع تحديد العملاء والمدة الزمنية دون المساس بأسعار المخزون أو الفواتير.',
              'Create single, group, section, flash, new-arrival, and multi-image offers with optional customer targeting without altering base ERP prices.'
            )}
          </p>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={openCreateForm}
          className="h-9 px-3 rounded-md bg-[#003589] hover:bg-[#011E58] text-white text-xs font-black flex items-center gap-1.5 shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>{t('إنشاء عرض جديد', 'Create Offer')}</span>
        </button>
      </div>

      {/* Create / Edit Form */}
      {formOpen && (
        <form
          onSubmit={handleSubmitOffer}
          className="bg-white dark:bg-[#0E1C36] rounded-lg border-2 border-[#003589]/40 dark:border-[#3B82F6]/50 p-3.5 space-y-3 shadow-sm"
        >
          <div className="flex items-center justify-between border-b border-slate-100 dark:border-[#21375C] pb-2">
            <h3 className="text-sm font-black text-[#011E58] dark:text-[#85B8FF]">
              {editingId ? t('تعديل العرض الحالي', 'Edit Offer') : t('إنشاء عرض تسويقي جديد', 'Create New Marketing Offer')}
            </h3>
            <button
              type="button"
              onClick={() => {
                setFormOpen(false);
                resetForm();
              }}
              className="p-1 rounded text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Row 1: Type, Title, Badge */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                {t('نوع العرض', 'Offer Type')} *
              </label>
              <select
                value={offerType}
                onChange={(e) => setOfferType(e.target.value as MarketingOfferType)}
                className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs font-bold text-slate-900 dark:text-[#F3F7FC]"
              >
                {OFFER_TYPE_META.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {language === 'en' ? opt.labelEn : opt.labelAr}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                {t('عنوان العرض', 'Offer Title')} *
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t('مثال: مهرجان سناكس نهاية الأسبوع', 'e.g. Weekend Snacks Offer')}
                className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs font-bold text-slate-900 dark:text-[#F3F7FC]"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                {t('الشارة المختصرة على الكارت', 'Card Badge Label')}
              </label>
              <input
                type="text"
                value={badgeText}
                onChange={(e) => setBadgeText(e.target.value)}
                placeholder={t('مثال: خصم 15% أو عرض فلاش', 'e.g. 15% OFF')}
                className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs font-bold text-slate-900 dark:text-[#F3F7FC]"
              />
            </div>
          </div>

          {/* Description */}
          <div>
            <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
              {t('الوصف التفصيلي للعرض (يظهر في تفاصيل العرض للعميل)', 'Offer Description')}
            </label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('تفاصيل العرض وشروطه للعملاء...', 'Offer terms and highlights for customers...')}
              className="w-full p-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs text-slate-900 dark:text-[#F3F7FC]"
            />
          </div>

          {/* Discount & Scheduling */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                {t('آلية التسعير / الخصم', 'Discount Mode')}
              </label>
              <select
                value={offerType === 'image_banner' ? 'none' : discountType}
                disabled={offerType === 'image_banner'}
                onChange={(e) => setDiscountType(e.target.value as MarketingDiscountType)}
                className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs font-bold text-slate-900 dark:text-[#F3F7FC]"
              >
                {DISCOUNT_TYPE_META.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {language === 'en' ? opt.labelEn : opt.labelAr}
                  </option>
                ))}
              </select>
            </div>

            {offerType !== 'image_banner' && discountType === 'fixed_price' && (
              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                  {t('سعر العرض النهائي', 'Final Promo Price')} ({t(currency)})
                </label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={offerPrice}
                  onChange={(e) => setOfferPrice(e.target.value)}
                  className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs font-black awlad-tabular"
                />
              </div>
            )}

            {offerType !== 'image_banner' && (discountType === 'percent' || discountType === 'fixed_amount') && (
              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                  {discountType === 'percent'
                    ? t('نسبة الخصم (%)', 'Discount %')
                    : `${t('قيمة الخصم الثابت', 'Fixed Discount')} (${t(currency)})`}
                </label>
                <input
                  type="number"
                  min="0"
                  max={discountType === 'percent' ? 99 : undefined}
                  step="any"
                  value={discountValue}
                  onChange={(e) => setDiscountValue(e.target.value)}
                  className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs font-black awlad-tabular"
                />
              </div>
            )}

            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                {t('تاريخ البداية (اختياري)', 'Starts At (Optional)')}
              </label>
              <input
                type="datetime-local"
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
                className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                {t('تاريخ الانتهاء (اختياري)', 'Ends At (Optional)')}
              </label>
              <input
                type="datetime-local"
                value={endsAt}
                onChange={(e) => setEndsAt(e.target.value)}
                className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs"
              />
            </div>
          </div>

          {offerType === 'single_product' && singleSelectedProduct && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-slate-50 dark:bg-[#10203D] p-2.5 rounded-lg border border-slate-200 dark:border-[#21375C]">
              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                  {t('الوحدة المشمولة بالعرض', 'Offer Unit')}
                </label>
                <select
                  value={unit || singleSelectedProduct.baseUnit}
                  onChange={(e) => setUnit(e.target.value)}
                  className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] text-xs font-bold"
                >
                  {singleProductUnits.map((u) => (
                    <option key={u} value={u}>
                      {t(u)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center text-[11px] text-slate-600 dark:text-[#A9BCD9] font-bold">
                {t(
                  `السعر الأساسي الحالي للكرت/الصنف يبقى ثابتاً في المخزون (${formatLocaleNumber(singleSelectedProduct.sellingPrice)} ${t(currency)}).`,
                  `Base inventory selling price (${singleSelectedProduct.sellingPrice}) stays untouched.`
                )}
              </div>
            </div>
          )}

          {/* Multi-Image Uploader */}
          <div className="bg-slate-50 dark:bg-[#10203D] p-2.5 rounded-lg border border-slate-200 dark:border-[#21375C] space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <p className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
                  {t('صور العرض الترويجي (يدعم رفع صور متعددة من الكمبيوتر)', 'Offer Gallery Images (Multiple Uploads)')}
                </p>
                <p className="text-[10px] text-slate-500 dark:text-[#97AECE]">
                  {t('اختر أكثر من صورة مع إمكانية الترتيب وتحديد الصورة الرئيسية للعرض.', 'Select one or multiple images, reorder, or set a primary cover.')}
                </p>
              </div>
              <label className="h-8 px-3 rounded-md bg-[#011E58] hover:bg-[#003589] text-white text-xs font-black flex items-center gap-1.5 cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>{t('اختيار صور من الجهاز', 'Upload Images')}</span>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    void handleMultiImageUpload(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>

            {images.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
                {images.map((img, idx) => (
                  <div
                    key={img.id}
                    className={`rounded-lg border p-1.5 bg-white dark:bg-[#0E1C36] space-y-1 ${
                      img.isPrimary ? 'border-[#003589] ring-1 ring-[#003589]/40' : 'border-slate-200 dark:border-[#21375C]'
                    }`}
                  >
                    <div className="w-full aspect-[4/3] rounded bg-slate-100 dark:bg-[#132544] overflow-hidden">
                      <img
                        src={resolveMarketingAssetUrl(img.imageUrl)}
                        alt={img.altText || ''}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-1">
                      <button
                        type="button"
                        onClick={() => markPrimaryImage(idx)}
                        title={t('تعيين كصورة رئيسية', 'Set Primary')}
                        className={`p-1 rounded cursor-pointer ${
                          img.isPrimary ? 'text-amber-500' : 'text-slate-400 hover:text-amber-500'
                        }`}
                      >
                        <Star className={`w-3.5 h-3.5 ${img.isPrimary ? 'fill-current' : ''}`} />
                      </button>
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveImage(idx, -1)}
                        className="p-1 rounded text-slate-500 disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === images.length - 1}
                        onClick={() => moveImage(idx, 1)}
                        className="p-1 rounded text-slate-500 disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setImages((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-1 rounded text-red-500 hover:bg-red-50 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Targets: Collections & Products */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {/* Target Collections */}
            <div className="border border-slate-200 dark:border-[#21375C] rounded-lg p-2.5 space-y-1.5">
              <p className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
                {t('المجموعات والأقسام المشمولة بالعرض', 'Target Collections / Sections')} ({formatLocaleNumber(targetCollectionIds.length)})
              </p>
              <div className="max-h-40 overflow-y-auto space-y-1">
                {collections.map((c) => {
                  const checked = targetCollectionIds.includes(c.id);
                  return (
                    <label
                      key={c.id}
                      className="flex items-center gap-2 text-xs px-1.5 py-1 rounded hover:bg-slate-50 dark:hover:bg-[#10203D] cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setTargetCollectionIds((prev) =>
                            e.target.checked ? [...prev, c.id] : prev.filter((id) => id !== c.id)
                          )
                        }
                      />
                      <span className="font-bold text-slate-800 dark:text-[#DCE6F5]">{c.name}</span>
                    </label>
                  );
                })}
                {collections.length === 0 && (
                  <p className="text-[11px] text-slate-400">{t('لا توجد مجموعات مسجلة بعد.', 'No collections yet.')}</p>
                )}
              </div>
            </div>

            {/* Target Products */}
            <div className="border border-slate-200 dark:border-[#21375C] rounded-lg p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
                  {t('الأصناف المختارة في العرض', 'Selected Products')} ({formatLocaleNumber(targetProductIds.length)})
                </p>
              </div>
              <input
                type="text"
                value={prodPickerSearch}
                onChange={(e) => setProdPickerSearch(e.target.value)}
                placeholder={t('بحث باسم الصنف أو الكود...', 'Search products...')}
                className="w-full h-7 px-2 rounded border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] text-[11px]"
              />
              <div className="max-h-32 overflow-y-auto space-y-1">
                {pickerProducts.map((p) => {
                  const checked = targetProductIds.includes(p.id);
                  return (
                    <label
                      key={p.id}
                      className="flex items-center justify-between gap-2 text-xs px-1.5 py-1 rounded hover:bg-slate-50 dark:hover:bg-[#10203D] cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <input
                          type={offerType === 'single_product' ? 'radio' : 'checkbox'}
                          name="offerSingleProd"
                          checked={checked}
                          onChange={(e) => {
                            if (offerType === 'single_product') {
                              setTargetProductIds([p.id]);
                              setUnit(p.baseUnit);
                            } else {
                              setTargetProductIds((prev) =>
                                e.target.checked ? [...prev, p.id] : prev.filter((id) => id !== p.id)
                              );
                            }
                          }}
                        />
                        <span className="truncate font-bold text-slate-800 dark:text-[#DCE6F5]">{p.name}</span>
                      </div>
                      <span className="text-[10px] font-bold text-slate-500 awlad-tabular shrink-0">
                        {formatLocaleNumber(p.sellingPrice)} {t(currency)}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Optional Customer Targeting */}
          <div className="border border-slate-200 dark:border-[#21375C] rounded-lg p-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
                {t('تخصيص العملاء (اتركه فارغاً ليظهر العرض لجميع العملاء)', 'Target Customers (Leave empty for All Customers)')}
                {targetCustomerIds.length > 0 ? ` (${formatLocaleNumber(targetCustomerIds.length)})` : ''}
              </p>
              {targetCustomerIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setTargetCustomerIds([])}
                  className="text-[11px] font-bold text-[#003589] cursor-pointer"
                >
                  {t('تعميم لجميع العملاء', 'Reset to All Customers')}
                </button>
              )}
            </div>
            <input
              type="text"
              value={custPickerSearch}
              onChange={(e) => setCustPickerSearch(e.target.value)}
              placeholder={t('بحث باسم العميل أو المحل أو الهاتف...', 'Filter customers...')}
              className="w-full h-7 px-2 rounded border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] text-[11px]"
            />
            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto pt-1">
              {pickerCustomers.map((c) => {
                const picked = targetCustomerIds.includes(c.id);
                return (
                  <label
                    key={c.id}
                    className={`px-2 py-0.5 rounded border text-[11px] font-bold flex items-center gap-1 cursor-pointer ${
                      picked
                        ? 'bg-[#EEF3FA] dark:bg-[#16366B] border-[#003589] text-[#011E58] dark:text-[#85B8FF]'
                        : 'bg-slate-50 dark:bg-[#10203D] border-slate-200 dark:border-[#21375C] text-slate-700 dark:text-[#DCE6F5]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={picked}
                      onChange={(e) =>
                        setTargetCustomerIds((prev) =>
                          e.target.checked ? [...prev, c.id] : prev.filter((id) => id !== c.id)
                        )
                      }
                    />
                    <span>{c.shopName || c.name}</span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Status Toggles + Submit */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-4 text-xs font-bold text-slate-700 dark:text-[#DCE6F5]">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                />
                <span>{t('العرض مفعل', 'Active')}</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isPublished}
                  onChange={(e) => setIsPublished(e.target.checked)}
                />
                <span>{t('منشور مباشرة في التطبيق', 'Published Immediately')}</span>
              </label>
              {offerType !== 'image_banner' && discountType !== 'none' && (
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={applyToPricing}
                    onChange={(e) => setApplyToPricing(e.target.checked)}
                  />
                  <span>{t('تطبيق الخصم تلقائياً على الطلبات', 'Apply Promo Discount to Orders')}</span>
                </label>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={openDraftFormPreview}
                className="h-8 px-3 rounded-md bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 text-xs font-black flex items-center gap-1.5 cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>{t('معاينة العرض قبل النشر', 'Preview Offer')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setFormOpen(false);
                  resetForm();
                }}
                className="h-8 px-3 rounded-md border border-slate-300 dark:border-[#2A436E] text-xs font-bold text-slate-600 dark:text-[#A9BCD9] cursor-pointer"
              >
                {t('إلغاء', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={busy}
                className="h-8 px-4 rounded-md bg-[#003589] hover:bg-[#011E58] text-white text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{editingId ? t('حفظ التعديلات', 'Update Offer') : isPublished ? t('حفظ ونشر العرض', 'Save & Publish Offer') : t('حفظ كمسودة', 'Save Draft')}</span>
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Search Bar & Offers List */}
      <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute start-2.5 top-2.5" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder={t('ابحث في العروض الحالية...', 'Search current offers...')}
              className="w-full h-8 ps-8 pe-2.5 rounded-md border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] text-xs"
            />
          </div>
          <span className="text-xs font-bold text-slate-500 dark:text-[#97AECE] awlad-tabular">
            {t('إجمالي العروض:', 'Total Offers:')} {formatLocaleNumber(offers.length)}
          </span>
        </div>

        {filteredOffers.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400 space-y-2">
            <Sparkles className="w-7 h-7 mx-auto text-slate-300 dark:text-[#4F6B96]" />
            <p className="font-bold">{t('لا توجد عروض مسجلة بعد.', 'No offers created yet.')}</p>
          </div>
        ) : (
          <div className="space-y-2">
            {filteredOffers.map((offer, idx) => {
              const typeMeta = OFFER_TYPE_META.find((m) => m.value === offer.offerType);
              const cover = offer.images?.find((i) => i.isPrimary) || offer.images?.[0];
              const isEnabled = offer.isActive !== false && offer.isPublished !== false;

              return (
                <div
                  key={offer.id}
                  className="rounded-lg border border-slate-200 dark:border-[#21375C] p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-slate-50/40 dark:bg-[#10203D]/50"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div className="w-16 h-12 rounded-md bg-slate-100 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C] overflow-hidden flex items-center justify-center shrink-0">
                      {cover?.imageUrl ? (
                        <img
                          src={resolveMarketingAssetUrl(cover.imageUrl)}
                          alt={offer.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <ImageIcon className="w-5 h-5 text-slate-400" />
                      )}
                    </div>

                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <h4 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
                          {offer.title}
                        </h4>
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#EEF3FA] dark:bg-[#16366B] text-[#011E58] dark:text-[#85B8FF]">
                          {language === 'en' ? typeMeta?.labelEn || offer.offerType : typeMeta?.labelAr || offer.offerType}
                        </span>
                        {offer.badgeText && (
                          <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-[#C81E1E] text-white">
                            {offer.badgeText}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-[#97AECE] awlad-tabular">
                        {offer.discountType === 'fixed_price' && offer.offerPrice
                          ? `${t('سعر العرض:', 'Promo Price:')} ${formatLocaleNumber(offer.offerPrice)} ${t(currency)}`
                          : offer.discountType === 'percent' && offer.discountValue > 0
                          ? `${t('خصم:', 'Discount:')} ${formatLocaleNumber(offer.discountValue)}%`
                          : offer.discountType === 'fixed_amount' && offer.discountValue > 0
                          ? `${t('خصم:', 'Discount:')} ${formatLocaleNumber(offer.discountValue)} ${t(currency)}`
                          : t('عرض بصري / ترويجي', 'Showcase Offer')}
                        {` · ${formatLocaleNumber(offer.images?.length || 0)} ${t('صورة', 'images')}`}
                        {offer.startsAt || offer.endsAt
                          ? ` · ${offer.startsAt ? formatLocaleDateTime(offer.startsAt) : ''} → ${offer.endsAt ? formatLocaleDateTime(offer.endsAt) : ''}`
                          : ''}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={busy || idx === 0}
                      onClick={() => handleReorderOffer(idx, -1)}
                      className="w-7 h-7 rounded bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#2A436E] text-slate-600 dark:text-[#A9BCD9] disabled:opacity-30 flex items-center justify-center cursor-pointer"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busy || idx === filteredOffers.length - 1}
                      onClick={() => handleReorderOffer(idx, 1)}
                      className="w-7 h-7 rounded bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#2A436E] text-slate-600 dark:text-[#A9BCD9] disabled:opacity-30 flex items-center justify-center cursor-pointer"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleToggleOfferActive(offer)}
                      title={isEnabled ? t('إيقاف العرض', 'Pause') : t('تفعيل العرض', 'Activate')}
                      className={`h-7 px-2 rounded border text-[11px] font-bold flex items-center gap-1 cursor-pointer ${
                        isEnabled
                          ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                          : 'bg-slate-100 dark:bg-[#132544] border-slate-200 dark:border-[#2A436E] text-slate-500'
                      }`}
                    >
                      {isEnabled ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                      <span>{isEnabled ? t('مفعل', 'Active') : t('موقوف', 'Paused')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        setPreviewOffer({
                          ...offer,
                          resolvedProductIds:
                            offer.resolvedProductIds ||
                            resolveOfferProductIds(
                              offer.targetCollectionIds || (offer.collectionId ? [offer.collectionId] : []),
                              offer.targetProductIds || [],
                              offer.offerType
                            ),
                        })
                      }
                      title={t('معاينة العرض كما يظهر للعملاء', 'Preview offer')}
                      className="h-7 px-2 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-[11px] font-black flex items-center gap-1 cursor-pointer"
                    >
                      <Eye className="w-3 h-3" />
                      <span>{t('معاينة', 'Preview')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => openEditForm(offer)}
                      className="h-7 px-2 rounded bg-[#EEF3FA] dark:bg-[#132544] text-[#011E58] dark:text-[#85B8FF] text-[11px] font-black flex items-center gap-1 cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                      <span>{t('تعديل', 'Edit')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDeleteOffer(offer)}
                      className="w-7 h-7 rounded bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 flex items-center justify-center cursor-pointer"
                      aria-label={t('حذف العرض', 'Delete Offer')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {previewOffer && (
        <MarketingOfferDetailModal
          offer={previewOffer}
          products={activeProducts}
          currency={currency}
          allowPriceView={true}
          resolvePromo={resolvePreviewPromo}
          onAddToCart={() => {}}
          isAdminPreview={true}
          isDraftOffer={previewOffer.isPublished === false || previewOffer.isActive === false}
          onPublishNow={() => void handlePublishPreviewOffer(previewOffer)}
          onClose={() => setPreviewOffer(null)}
        />
      )}
    </div>
  );
};
