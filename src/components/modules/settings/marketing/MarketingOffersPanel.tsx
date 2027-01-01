import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Crop,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Layers,
  Pencil,
  Plus,
  Save,
  Search,
  Sparkles,
  Star,
  Tag,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import {
  Customer,
  MarketingAdminSnapshot,
  MarketingBundleItem,
  MarketingDiscountType,
  MarketingOffer,
  MarketingOfferImage,
  MarketingOfferStatus,
  MarketingOfferType,
  Product,
} from '../../../../types';
import { usePreferences } from '../../../../context/PreferencesContext';
import { useRegisterUnsavedChanges } from '../../../../context/UnsavedChangesContext';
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
  OFFER_STATUS_META,
  OFFER_TYPE_META,
  toDatetimeLocalValue,
  uploadCompressedMarketingFile,
  uploadMarketingDataUrl,
} from './marketingUiUtils';
import { MarketingOfferDetailModal } from '../../mobile/MarketingOfferDetailModal';
import { ResolvedProductPromo, resolveUnitRegularPrice } from '../../../../utils/storefront';
import { ImageUploadCropModal } from '../../../common/ImageUploadCropModal';
import { isSupportedImageFile, readFileAsDataUrl } from '../../../../utils/image';

interface MarketingOffersPanelProps {
  snapshot: MarketingAdminSnapshot;
  products: Product[];
  customers: Customer[];
  currency: string;
  onSnapshotChange: (next: MarketingAdminSnapshot) => void;
  onFeedback: (msg: { type: 'success' | 'error'; text: string }) => void;
}

function resolveOfferStatus(offer: MarketingOffer): MarketingOfferStatus {
  if (offer.status && OFFER_STATUS_META.some((s) => s.value === offer.status)) {
    return offer.status;
  }
  if (offer.endsAt && Number.isFinite(Date.parse(offer.endsAt)) && Date.now() > Date.parse(offer.endsAt)) {
    return 'ended';
  }
  if (offer.isActive === false) return 'paused';
  if (offer.isPublished === false) return 'draft';
  if (offer.startsAt && Number.isFinite(Date.parse(offer.startsAt)) && Date.now() < Date.parse(offer.startsAt)) {
    return 'scheduled';
  }
  return 'published';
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
  const brands = snapshot.brands || [];
  const activeProducts = useMemo(
    () => products.filter((p) => p.status === 'active'),
    [products]
  );
  const activeCustomers = useMemo(
    () => customers.filter((c) => c.status !== 'blocked'),
    [customers]
  );

  // Distinct customer groups from customerGroup, governorate, and area
  const availableCustomerGroups = useMemo(() => {
    const set = new Set<string>();
    for (const c of activeCustomers) {
      if (c.customerGroup && c.customerGroup.trim()) set.add(c.customerGroup.trim());
      if (c.governorate && c.governorate.trim()) set.add(c.governorate.trim());
      if (c.area && c.area.trim()) set.add(c.area.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [activeCustomers]);

  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | MarketingOfferStatus>('all');
  const [busy, setBusy] = useState(false);
  const [previewOffer, setPreviewOffer] = useState<MarketingOffer | null>(null);

  // Form state (supports both Create & Edit with all 16 fields)
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [internalName, setInternalName] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [terms, setTerms] = useState('');
  const [offerType, setOfferType] = useState<MarketingOfferType>('single_product');
  const [badgeText, setBadgeText] = useState('');
  const [discountType, setDiscountType] = useState<MarketingDiscountType>('fixed_price');
  const [discountValue, setDiscountValue] = useState('');
  const [offerPrice, setOfferPrice] = useState('');
  const [minQuantity, setMinQuantity] = useState('1');
  const [buyQty, setBuyQty] = useState('10');
  const [getQty, setGetQty] = useState('1');
  const [allowStacking, setAllowStacking] = useState(false);
  const [applyToPricing, setApplyToPricing] = useState(true);
  const [unit, setUnit] = useState('');
  const [status, setStatus] = useState<MarketingOfferStatus>('published');
  const [sortOrder, setSortOrder] = useState('1');
  const [targetProductIds, setTargetProductIds] = useState<string[]>([]);
  const [targetCollectionIds, setTargetCollectionIds] = useState<string[]>([]);
  const [targetBrandIds, setTargetBrandIds] = useState<string[]>([]);
  const [targetCustomerIds, setTargetCustomerIds] = useState<string[]>([]);
  const [targetCustomerGroups, setTargetCustomerGroups] = useState<string[]>([]);
  const [customGroupInput, setCustomGroupInput] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [images, setImages] = useState<MarketingOfferImage[]>([]);
  const [isImgDragOver, setIsImgDragOver] = useState(false);

  // Crop modal state for single/gallery image
  const [cropModal, setCropModal] = useState<{
    open: boolean;
    editIndex: number | null;
    sourceUrl: string;
  }>({ open: false, editIndex: null, sourceUrl: '' });

  const [prodPickerSearch, setProdPickerSearch] = useState('');
  const [custPickerSearch, setCustPickerSearch] = useState('');
  const [bundleItems, setBundleItems] = useState<MarketingBundleItem[]>([]);
  const [bundleSearch, setBundleSearch] = useState('');
  const [allowRepeat, setAllowRepeat] = useState(false);
  const [maxRepeatsPerInvoice, setMaxRepeatsPerInvoice] = useState('1');
  const [hideComponentPrices, setHideComponentPrices] = useState(false);

  useRegisterUnsavedChanges('mkt-offers', formOpen, t('إدارة العروض التسويقية'));

  const resetForm = () => {
    setEditingId(null);
    setInternalName('');
    setTitle('');
    setDescription('');
    setTerms('');
    setOfferType('single_product');
    setBadgeText('عرض مميز');
    setDiscountType('fixed_price');
    setDiscountValue('');
    setOfferPrice('');
    setMinQuantity('1');
    setBuyQty('10');
    setGetQty('1');
    setAllowStacking(false);
    setApplyToPricing(true);
    setUnit('');
    setStatus('published');
    setSortOrder(String(offers.length + 1));
    setTargetProductIds([]);
    setTargetCollectionIds([]);
    setTargetBrandIds([]);
    setTargetCustomerIds([]);
    setTargetCustomerGroups([]);
    setCustomGroupInput('');
    setStartsAt('');
    setEndsAt('');
    setImages([]);
    setProdPickerSearch('');
    setCustPickerSearch('');
    setBundleItems([]);
    setBundleSearch('');
    setAllowRepeat(false);
    setMaxRepeatsPerInvoice('1');
    setHideComponentPrices(false);
  };

  const openCreateForm = () => {
    resetForm();
    setFormOpen(true);
  };

  const openEditForm = (offer: MarketingOffer) => {
    setEditingId(offer.id);
    setInternalName(offer.internalName || offer.title || '');
    setTitle(offer.title || '');
    setDescription(offer.description || '');
    setTerms(offer.terms || '');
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
    setMinQuantity(String(Math.max(1, Number(offer.minQuantity || 1))));
    setBuyQty(String(Math.max(1, Number(offer.buyQty || 1))));
    setGetQty(String(Math.max(1, Number(offer.getQty || 1))));
    setAllowStacking(Boolean(offer.allowStacking));
    setApplyToPricing(offer.applyToPricing !== false);
    setUnit(offer.unit || '');
    setStatus(resolveOfferStatus(offer));
    setSortOrder(String(offer.sortOrder || 1));
    setTargetProductIds([...(offer.targetProductIds || [])]);
    setTargetCollectionIds(
      offer.targetCollectionIds?.length
        ? [...offer.targetCollectionIds]
        : offer.collectionId
        ? [offer.collectionId]
        : []
    );
    setTargetBrandIds([...(offer.targetBrandIds || [])]);
    setTargetCustomerIds([...(offer.targetCustomerIds || [])]);
    setTargetCustomerGroups([...(offer.targetCustomerGroups || [])]);
    setCustomGroupInput('');
    setStartsAt(toDatetimeLocalValue(offer.startsAt));
    setEndsAt(toDatetimeLocalValue(offer.endsAt));
    setImages(
      (offer.images || []).map((img, i) => ({
        ...img,
        sortOrder: img.sortOrder ?? i + 1,
      }))
    );
    setBundleItems(
      Array.isArray(offer.bundleItems)
        ? offer.bundleItems.map((bi) => ({
            productId: bi.productId,
            unit: bi.unit,
            quantity: Number(bi.quantity || 1),
            ...(bi.offerUnitPrice !== undefined ? { offerUnitPrice: Number(bi.offerUnitPrice) } : {}),
          }))
        : []
    );
    setAllowRepeat(offer.allowRepeat === true);
    setHideComponentPrices(offer.hideComponentPrices === true);
    setMaxRepeatsPerInvoice(String(Math.max(1, Number(offer.maxRepeatsPerInvoice || 1))));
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

  const bundleSearchMatches = useMemo(() => {
    const q = bundleSearch.trim().toLowerCase();
    const list = q
      ? activeProducts.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            (p.code || '').toLowerCase().includes(q) ||
            (p.barcode || '').toLowerCase().includes(q) ||
            (p.category || '').toLowerCase().includes(q) ||
            (p.groupName || '').toLowerCase().includes(q)
        )
      : activeProducts;
    return list.slice(0, 30);
  }, [activeProducts, bundleSearch]);

  const feasibility = useMemo(() => {
    const prodMap = new Map(activeProducts.map((p) => [p.id, p]));
    const sourceItems: MarketingBundleItem[] =
      offerType === 'bundle'
        ? bundleItems
        : targetProductIds.map((pid) => ({
            productId: pid,
            unit: offerType === 'single_product' ? unit || prodMap.get(pid)?.baseUnit : prodMap.get(pid)?.baseUnit,
            quantity: Math.max(1, Number(minQuantity) || 1),
          }));
    let totalCost = 0;
    let totalRegular = 0;
    let totalOfferByLines = 0;
    let hasPerLineOffer = false;
    const rows = sourceItems
      .map((bi) => {
        const p = prodMap.get(bi.productId);
        if (!p) return null;
        const unitName = bi.unit || p.baseUnit;
        const unitObj = (p.units || []).find((u) => u.name === unitName);
        const factor = unitObj ? Math.max(0.001, Number(unitObj.conversionFactor || 1)) : 1;
        const unitCost =
          unitObj && Number(unitObj.purchasePrice || 0) > 0
            ? Number(unitObj.purchasePrice)
            : Number(p.purchasePrice || 0) * factor;
        const unitReg =
          unitObj && Number(unitObj.sellingPrice || 0) > 0
            ? Number(unitObj.sellingPrice)
            : Number(p.sellingPrice || 0) * factor;
        const qty = Math.max(0.001, Number(bi.quantity || 1));
        const hasCustom = bi.offerUnitPrice !== undefined && Number.isFinite(Number(bi.offerUnitPrice));
        if (hasCustom) hasPerLineOffer = true;
        const unitOffer = hasCustom ? Math.max(0, Number(bi.offerUnitPrice)) : unitReg;
        totalCost += unitCost * qty;
        totalRegular += unitReg * qty;
        totalOfferByLines += unitOffer * qty;
        return {
          productId: p.id,
          name: p.name,
          unit: unitName,
          qty,
          unitCost,
          lineCost: unitCost * qty,
          unitReg,
          lineReg: unitReg * qty,
          unitOffer,
          lineOffer: unitOffer * qty,
        };
      })
      .filter(Boolean) as Array<{
      productId: string;
      name: string;
      unit: string;
      qty: number;
      unitCost: number;
      lineCost: number;
      unitReg: number;
      lineReg: number;
      unitOffer: number;
      lineOffer: number;
    }>;

    let totalOffer = totalOfferByLines;
    if (hasPerLineOffer) {
      totalOffer = totalOfferByLines;
    } else if (discountType === 'fixed_price' && Number(offerPrice) > 0) {
      totalOffer = Number(offerPrice);
    } else if (discountType === 'percent' && Number(discountValue) > 0) {
      totalOffer = totalRegular * (1 - Number(discountValue) / 100);
    } else if (!hasPerLineOffer && discountType === 'fixed_amount' && Number(discountValue) > 0) {
      totalOffer = Math.max(0, totalRegular - Number(discountValue));
    }
    const savings = totalRegular - totalOffer;
    const expectedProfit = totalOffer - totalCost;
    const marginPct = totalOffer > 0 ? (expectedProfit / totalOffer) * 100 : 0;
    return {
      rows,
      totalCost,
      totalRegular,
      totalOffer,
      savings,
      expectedProfit,
      marginPct,
      isLoss: expectedProfit < 0,
    };
  }, [activeProducts, offerType, bundleItems, targetProductIds, unit, minQuantity, discountType, offerPrice, discountValue]);

  const handleMultiImageUpload = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    // If single file, offer immediate interactive crop!
    if (fileList.length === 1) {
      const single = fileList[0];
      if (!isSupportedImageFile(single)) {
        onFeedback({ type: 'error', text: t('صيغة الصورة غير مدعومة (JPG / PNG / WebP فقط)') });
        return;
      }
      try {
        const rawUrl = await readFileAsDataUrl(single);
        setCropModal({ open: true, editIndex: null, sourceUrl: rawUrl });
      } catch (err: any) {
        onFeedback({ type: 'error', text: err?.message || t('تعذر قراءة الصورة') });
      }
      return;
    }

    setBusy(true);
    try {
      const uploaded: MarketingOfferImage[] = [];
      for (let i = 0; i < fileList.length; i += 1) {
        const file = fileList[i];
        if (!isSupportedImageFile(file)) continue;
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

  const handleCropConfirmed = async (croppedDataUrl: string) => {
    setBusy(true);
    try {
      const uploadedUrl = await uploadMarketingDataUrl(croppedDataUrl, 'offer', editingId || 'new');
      if (cropModal.editIndex !== null) {
        setImages((prev) =>
          prev.map((img, i) => (i === cropModal.editIndex ? { ...img, imageUrl: uploadedUrl } : img))
        );
      } else {
        setImages((prev) => [
          ...prev,
          {
            id: `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            imageUrl: uploadedUrl,
            altText: title || 'offer',
            sortOrder: prev.length + 1,
            isPrimary: prev.length === 0,
          },
        ]);
      }
    } catch (err: any) {
      onFeedback({
        type: 'error',
        text: err?.message || t('تعذر حفظ صورة العرض', 'Failed to save cropped offer image'),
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

  const handleAddCustomerGroupTag = () => {
    const clean = customGroupInput.trim();
    if (!clean) return;
    if (!targetCustomerGroups.includes(clean)) {
      setTargetCustomerGroups((prev) => [...prev, clean]);
    }
    setCustomGroupInput('');
  };

  const handleSubmitOffer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      onFeedback({ type: 'error', text: t('يرجى إدخال عنوان العرض.', 'Please enter offer title.') });
      return;
    }

    const effectiveDiscountType: MarketingDiscountType =
      offerType === 'image_banner'
        ? 'none'
        : offerType === 'buy_x_get_y' && discountType === 'none'
        ? 'buy_x_get_y'
        : discountType;

    if (offerType === 'single_product' && targetProductIds.length === 0) {
      onFeedback({
        type: 'error',
        text: t('اختر الصنف المستهدف لعرض المنتج الواحد.', 'Select the target product for single product offer.'),
      });
      return;
    }

    if ((offerType === 'group' || offerType === 'section' || offerType === 'category') && targetCollectionIds.length === 0) {
      onFeedback({
        type: 'error',
        text: t('اختر المجموعة أو القسم المستهدف للعرض.', 'Select at least one target collection or section.'),
      });
      return;
    }

    if (startsAt && endsAt && Date.parse(endsAt) < Date.parse(startsAt)) {
      onFeedback({
        type: 'error',
        text: t('تاريخ نهاية العرض يجب أن يكون بعد تاريخ البداية.', 'Offer end date must be after start date.'),
      });
      return;
    }

    const parsedOfferPrice =
      effectiveDiscountType === 'fixed_price' && offerPrice.trim() ? Number(offerPrice) : null;
    const parsedDiscountVal =
      (effectiveDiscountType === 'percent' || effectiveDiscountType === 'fixed_amount') &&
      discountValue.trim()
        ? Number(discountValue)
        : 0;
    const parsedMinQty = Math.max(1, Number(minQuantity) || 1);
    const parsedBuyQty = Math.max(1, Number(buyQty) || 1);
    const parsedGetQty = Math.max(1, Number(getQty) || 1);
    const parsedSortOrder = Math.max(1, Number(sortOrder) || offers.length + 1);

    const allBundleItemsHaveCustomPrices =
      offerType === 'bundle' &&
      bundleItems.length > 0 &&
      bundleItems.every((item) => item.offerUnitPrice !== undefined && item.offerUnitPrice !== null && Number.isFinite(Number(item.offerUnitPrice)));
    if (
      effectiveDiscountType === 'fixed_price' &&
      applyToPricing &&
      (!parsedOfferPrice || parsedOfferPrice <= 0) &&
      !allBundleItemsHaveCustomPrices
    ) {
      onFeedback({
        type: 'error',
        text: t('يرجى إدخال سعر عرض نهائي أكبر من صفر.', 'Please enter a valid offer price greater than 0.'),
      });
      return;
    }

    if (effectiveDiscountType === 'percent' && parsedDiscountVal <= 0) {
      onFeedback({
        type: 'error',
        text: t('يرجى إدخال نسبة خصم مئوية صحيحة.', 'Please enter a valid percentage discount.'),
      });
      return;
    }

    if (effectiveDiscountType === 'fixed_amount' && parsedDiscountVal <= 0) {
      onFeedback({
        type: 'error',
        text: t('يرجى إدخال مبلغ خصم ثابت أكبر من صفر.', 'Please enter a valid fixed discount amount.'),
      });
      return;
    }

    const nextIsActive = status !== 'paused' && status !== 'ended';
    const nextIsPublished = status === 'published' || status === 'scheduled';

    if (offerType === 'bundle' && bundleItems.length === 0) {
      onFeedback({
        type: 'error',
        text: t('أضف صنفاً واحداً على الأقل للباقة مع تحديد الكمية.', 'Add at least one item with quantity to the bundle.'),
      });
      return;
    }

    const effectiveTargetProductIds =
      offerType === 'bundle'
        ? Array.from(new Set([...targetProductIds, ...bundleItems.map((bi) => bi.productId)]))
        : targetProductIds;

    const payload: Partial<MarketingOffer> & { title: string } = {
      internalName: internalName.trim() || title.trim(),
      title: title.trim(),
      description: description.trim() || undefined,
      terms: terms.trim() || undefined,
      offerType,
      badgeText: badgeText.trim() || undefined,
      collectionId: targetCollectionIds[0] || null,
      discountType: effectiveDiscountType,
      discountValue: Number.isFinite(parsedDiscountVal) ? parsedDiscountVal : 0,
      offerPrice: parsedOfferPrice,
      minQuantity: offerType === 'quantity_deal' ? Math.max(2, parsedMinQty) : parsedMinQty,
      buyQty: effectiveDiscountType === 'buy_x_get_y' ? parsedBuyQty : undefined,
      getQty: effectiveDiscountType === 'buy_x_get_y' ? parsedGetQty : undefined,
      allowStacking,
      applyToPricing: effectiveDiscountType !== 'none' && applyToPricing,
      unit: offerType === 'single_product' ? unit || singleSelectedProduct?.baseUnit : undefined,
      bundleItems: offerType === 'bundle' ? bundleItems : undefined,
      allowRepeat: offerType === 'bundle' ? allowRepeat : false,
      hideComponentPrices: offerType === 'bundle' && hideComponentPrices,
      maxRepeatsPerInvoice: offerType === 'bundle' && allowRepeat ? Math.max(1, Math.floor(Number(maxRepeatsPerInvoice) || 1)) : 1,
      targetProductIds: effectiveTargetProductIds,
      targetCollectionIds,
      targetBrandIds,
      targetCustomerIds,
      targetCustomerGroups,
      startsAt: startsAt ? new Date(startsAt).toISOString() : null,
      endsAt: endsAt ? new Date(endsAt).toISOString() : null,
      status,
      isActive: nextIsActive,
      isPublished: nextIsPublished,
      sortOrder: parsedSortOrder,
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
    const curStatus = resolveOfferStatus(offer);
    const nextStatus: MarketingOfferStatus = curStatus === 'paused' || curStatus === 'draft' ? 'published' : 'paused';
    setBusy(true);
    try {
      const res = await updateMarketingOfferApi(offer.id, {
        status: nextStatus,
        isActive: nextStatus === 'published',
        isPublished: nextStatus === 'published',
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
      internalName: internalName.trim() || title.trim(),
      title: title.trim() || t('معاينة مسودة العرض', 'Offer Draft Preview'),
      description: description.trim() || undefined,
      terms: terms.trim() || undefined,
      offerType,
      badgeText: badgeText.trim() || undefined,
      collectionId: targetCollectionIds[0] || null,
      discountType: effDiscount,
      discountValue: Number.isFinite(parsedVal) ? parsedVal : 0,
      offerPrice: parsedPrice,
      minQuantity: Math.max(1, Number(minQuantity) || 1),
      buyQty: effDiscount === 'buy_x_get_y' ? Math.max(1, Number(buyQty) || 1) : undefined,
      getQty: effDiscount === 'buy_x_get_y' ? Math.max(1, Number(getQty) || 1) : undefined,
      allowStacking,
      applyToPricing: effDiscount !== 'none' && applyToPricing,
      unit: offerType === 'single_product' ? unit || singleSelectedProduct?.baseUnit : undefined,
      targetProductIds,
      targetCollectionIds,
      targetBrandIds,
      targetCustomerIds,
      targetCustomerGroups,
      resolvedProductIds: resolveOfferProductIds(targetCollectionIds, targetProductIds, offerType),
      startsAt: startsAt ? new Date(startsAt).toISOString() : null,
      endsAt: endsAt ? new Date(endsAt).toISOString() : null,
      status,
      isActive: status !== 'paused' && status !== 'ended',
      isPublished: status === 'published' || status === 'scheduled',
      sortOrder: Math.max(1, Number(sortOrder) || 1),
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
    } else if (
      previewOffer.discountType === 'buy_x_get_y' &&
      (previewOffer.buyQty || 0) > 0 &&
      (previewOffer.getQty || 0) > 0
    ) {
      const b = Number(previewOffer.buyQty || 1);
      const g = Number(previewOffer.getQty || 1);
      effective = Math.max(0.01, Math.round((regularPrice * (b / (b + g))) * 100) / 100);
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
      setStatus('published');
      setPreviewOffer(null);
      return;
    }
    setBusy(true);
    try {
      const res = await updateMarketingOfferApi(offer.id, { status: 'published', isActive: true, isPublished: true });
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
    return offers.filter((o) => {
      const st = resolveOfferStatus(o);
      if (statusFilter !== 'all' && st !== statusFilter) return false;
      if (!q) return true;
      return (
        o.title.toLowerCase().includes(q) ||
        (o.internalName || '').toLowerCase().includes(q) ||
        (o.description || '').toLowerCase().includes(q) ||
        (o.badgeText || '').toLowerCase().includes(q) ||
        o.offerType.toLowerCase().includes(q)
      );
    });
  }, [offers, searchTerm, statusFilter]);

  const pickerProducts = useMemo(() => {
    const q = prodPickerSearch.trim().toLowerCase();
    const list = !q
      ? activeProducts
      : activeProducts.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            (p.code || '').toLowerCase().includes(q) ||
            (p.barcode || '').toLowerCase().includes(q) ||
            (p.brand || '').toLowerCase().includes(q)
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
            (c.phone || '').toLowerCase().includes(q) ||
            (c.customerGroup || '').toLowerCase().includes(q)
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
            <span>{t('نظام إدارة الحملات والعروض التسويقية المتكامل', 'Full Marketing Offers & Campaigns System')}</span>
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-[#97AECE] mt-0.5">
            {t(
              'أنشئ عروضاً على منتج، مجموعة، تصنيف، كمية، اشترِ X واحصل على Y، أو حملات موجهة لعملاء/مجموعات محددة مع منع ازدواجية الخصم وحماية قواعد الفواتير.',
              'Build single-item, collection, category, quantity, Buy-X-Get-Y, or visual campaigns targeted by customer or group with strict double-discount protection.'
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
              {editingId ? t('تعديل العرض / الحملة', 'Edit Campaign / Offer') : t('إنشاء عرض تسويقي جديد', 'Create New Marketing Offer')}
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

          {/* Row 1: Internal Name, Customer Title, Type, Badge */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                {t('اسم العرض (داخلي للإدارة)', 'Internal Offer Name')}
              </label>
              <input
                type="text"
                value={internalName}
                onChange={(e) => setInternalName(e.target.value)}
                placeholder={t('مثال: حملة السناكس شهر أبريل', 'e.g. April Snacks Campaign')}
                className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs font-bold text-slate-900 dark:text-[#F3F7FC]"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                {t('عنوان العرض للعميل', 'Customer-Facing Title')} *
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
                {t('نوع العرض', 'Offer Type')} *
              </label>
              <select
                value={offerType}
                onChange={(e) => {
                  const next = e.target.value as MarketingOfferType;
                  setOfferType(next);
                  if (next === 'buy_x_get_y') setDiscountType('buy_x_get_y');
                  if (next === 'image_banner') setDiscountType('none');
                }}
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
                {t('الشارة على البطاقة', 'Card Badge Label')}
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

          {/* Description & Terms */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                {t('وصف العرض للعميل', 'Offer Description')}
              </label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t('وصف مميزات العرض التي يراها العميل...', 'Highlights customers see on offer page...')}
                className="w-full p-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs text-slate-900 dark:text-[#F3F7FC]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                {t('شروط العرض وضوابط الاستفادة', 'Offer Terms & Conditions')}
              </label>
              <textarea
                rows={2}
                value={terms}
                onChange={(e) => setTerms(e.target.value)}
                placeholder={t('مثال: يسري العرض للطلبات فوق 5 كراتين أو حتى نفاد الكمية...', 'e.g. Minimum order rules, validity terms...')}
                className="w-full p-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs text-slate-900 dark:text-[#F3F7FC]"
              />
            </div>
          </div>

          {/* Discount Calculation, Min Quantity, Buy X Get Y */}
          <div className="bg-slate-50 dark:bg-[#10203D] p-2.5 rounded-lg border border-slate-200 dark:border-[#21375C] space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                  {t('طريقة حساب الخصم', 'Discount Calculation')}
                </label>
                <select
                  value={offerType === 'image_banner' ? 'none' : discountType}
                  disabled={offerType === 'image_banner'}
                  onChange={(e) => setDiscountType(e.target.value as MarketingDiscountType)}
                  className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] text-xs font-bold text-slate-900 dark:text-[#F3F7FC]"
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
                    {offerType === 'bundle'
                      ? t('سعر إجمالي بديل للباقة (اختياري عند تسعير كل صنف)', 'Fallback bundle total (optional when every item is priced)')
                      : t('سعر العرض النهائي', 'Special Promo Price')} ({t(currency)})
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={offerPrice}
                    onChange={(e) => setOfferPrice(e.target.value)}
                    className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] text-xs font-black awlad-tabular"
                  />
                </div>
              )}

              {offerType !== 'image_banner' && (discountType === 'percent' || discountType === 'fixed_amount') && (
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                    {discountType === 'percent'
                      ? t('نسبة الخصم (%)', 'Discount %')
                      : `${t('مبلغ الخصم الثابت', 'Fixed Discount')} (${t(currency)})`}
                  </label>
                  <input
                    type="number"
                    min="0"
                    max={discountType === 'percent' ? 99 : undefined}
                    step="any"
                    value={discountValue}
                    onChange={(e) => setDiscountValue(e.target.value)}
                    className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] text-xs font-black awlad-tabular"
                  />
                </div>
              )}

              {offerType !== 'image_banner' && discountType === 'buy_x_get_y' && (
                <>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                      {t('اشترِ كمية (X)', 'Buy Quantity (X)')}
                    </label>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={buyQty}
                      onChange={(e) => setBuyQty(e.target.value)}
                      className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] text-xs font-black awlad-tabular"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                      {t('واحصل على إضافي (Y)', 'Get Free Qty (Y)')}
                    </label>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={getQty}
                      onChange={(e) => setGetQty(e.target.value)}
                      className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] text-xs font-black awlad-tabular"
                    />
                  </div>
                </>
              )}

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                  {t('الحد الأدنى للكمية', 'Min Quantity')}
                </label>
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={minQuantity}
                  onChange={(e) => setMinQuantity(e.target.value)}
                  className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] text-xs font-black awlad-tabular"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                  {t('حالة العرض', 'Offer Status')}
                </label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as MarketingOfferStatus)}
                  className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] text-xs font-bold"
                >
                  {OFFER_STATUS_META.map((st) => (
                    <option key={st.value} value={st.value}>
                      {language === 'en' ? st.labelEn : st.labelAr}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Row: Dates + SortOrder */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                  {t('تاريخ ووقت بداية العرض', 'Starts At')}
                </label>
                <input
                  type="datetime-local"
                  value={startsAt}
                  onChange={(e) => setStartsAt(e.target.value)}
                  className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                  {t('تاريخ ووقت انتهاء العرض', 'Ends At')}
                </label>
                <input
                  type="datetime-local"
                  value={endsAt}
                  onChange={(e) => setEndsAt(e.target.value)}
                  className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                  {t('ترتيب ظهور العرض', 'Display Sort Order')}
                </label>
                <input
                  type="number"
                  min="1"
                  value={sortOrder}
                  onChange={(e) => setSortOrder(e.target.value)}
                  className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] text-xs font-black awlad-tabular"
                />
              </div>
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
                  `السعر الأساسي في المخزون (${formatLocaleNumber(singleSelectedProduct.sellingPrice)} ${t(currency)}) محفوظ ولا يتعدل بدون موافقة التسعير.`,
                  `Base inventory selling price (${singleSelectedProduct.sellingPrice}) remains untouched.`
                )}
              </div>
            </div>
          )}

          {/* Cross-Section Multi-Item Bundle Builder & Pre-Publish Feasibility Panel */}
          {offerType === 'bundle' && (
            <div className="border border-blue-200 dark:border-[#21375C] bg-blue-50/40 dark:bg-[#0F1F3A] rounded-lg p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <p className="text-xs font-black text-[#011E58] dark:text-[#85B8FF]">
                  {t('أصناف الباقة (من أي قسم أو مجموعة) وسعر كل صنف داخل العرض', 'Bundle Items (Any Group/Section) & Offer Unit Price')}
                </p>
                <span className="text-[10.5px] font-bold text-slate-500">
                  {t('سعر البيع الأساسي في المخزون لن يتغير أبداً', 'Base catalog selling price is never modified')}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 rounded-md border border-slate-200 dark:border-[#21375C] bg-white dark:bg-[#0E1C36] p-2">
                <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-[#DCE6F5]">
                  <input type="checkbox" checked={allowRepeat} onChange={(e) => setAllowRepeat(e.target.checked)} />
                  {t('السماح بتكرار الباقة داخل الفاتورة', 'Allow bundle repetition in one invoice')}
                </label>
                {allowRepeat && (
                  <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-[#DCE6F5]">
                    {t('الحد الأقصى للتكرار', 'Maximum repeats')}
                    <input type="number" min="1" max="100" step="1" value={maxRepeatsPerInvoice}
                      onChange={(e) => setMaxRepeatsPerInvoice(e.target.value)}
                      className="w-20 h-7 rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-2 text-center font-mono" />
                  </label>
                )}
                {!allowRepeat && <span className="text-[11px] text-slate-500">{t('الباقة تُضاف مرة واحدة فقط افتراضيًا.', 'A bundle is limited to one complete set by default.')}</span>}
                <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-[#DCE6F5]">
                  <input type="checkbox" checked={hideComponentPrices} onChange={(e) => setHideComponentPrices(e.target.checked)} />
                  {t('إخفاء أسعار مكونات الباقة عن العميل', 'Hide component prices from customers')}
                </label>
              </div>
              <div className="space-y-1.5">
                <input
                  type="text"
                  value={bundleSearch}
                  onChange={(e) => setBundleSearch(e.target.value)}
                  placeholder={t('ابحث لإضافة صنف من أي قسم/مجموعة (الاسم، الكود، الباركود)...', 'Search any product across all sections/groups...')}
                  className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] text-xs"
                />
                {bundleSearch.trim() && (
                  <div className="max-h-36 overflow-y-auto rounded-md border border-slate-200 dark:border-[#21375C] bg-white dark:bg-[#0E1C36] divide-y divide-slate-100 dark:divide-[#1A2F54]">
                    {bundleSearchMatches.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setBundleItems((prev) =>
                            prev.some((x) => x.productId === p.id)
                              ? prev
                              : [...prev, { productId: p.id, unit: p.baseUnit, quantity: 1, offerUnitPrice: p.sellingPrice }]
                          );
                          setBundleSearch('');
                        }}
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs hover:bg-blue-50 dark:hover:bg-[#162C54] cursor-pointer text-right"
                      >
                        <span className="font-bold text-slate-800 dark:text-[#E5F0FF] truncate">
                          {p.name}
                          {p.category ? <span className="text-[10px] text-slate-500 ms-1">({p.category})</span> : null}
                        </span>
                        <span className="text-[10.5px] font-mono text-slate-600 dark:text-[#B5C9E8] shrink-0">
                          {formatLocaleNumber(p.purchasePrice)} / {formatLocaleNumber(p.sellingPrice)} {t(currency)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {bundleItems.length > 0 && (
                <div className="overflow-x-auto rounded-md border border-slate-200 dark:border-[#21375C] bg-white dark:bg-[#0E1C36]">
                  <table className="w-full text-[11px]">
                    <thead className="bg-slate-100 dark:bg-[#132544] text-slate-700 dark:text-[#DCE6F5]">
                      <tr>
                        <th className="p-1.5 text-right">{t('الصنف', 'Item')}</th>
                        <th className="p-1.5 text-center">{t('الوحدة', 'Unit')}</th>
                        <th className="p-1.5 text-center">{t('الكمية', 'Qty')}</th>
                        <th className="p-1.5 text-center">{t('تكلفة الوحدة', 'Unit Cost')}</th>
                        <th className="p-1.5 text-center">{t('السعر العادي', 'Regular Price')}</th>
                        <th className="p-1.5 text-center">{t('سعر العرض/وحدة', 'Offer Price/Unit')}</th>
                        <th className="p-1.5 text-center"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#1A2F54]">
                      {bundleItems.map((bi, idx) => {
                        const p = activeProducts.find((x) => x.id === bi.productId);
                        if (!p) return null;
                        const units = [p.baseUnit, ...(p.units || []).map((u) => u.name)].filter(Boolean);
                        const uObj = (p.units || []).find((u) => u.name === (bi.unit || p.baseUnit));
                        const factor = uObj ? Math.max(0.001, Number(uObj.conversionFactor || 1)) : 1;
                        const uCost = uObj && Number(uObj.purchasePrice || 0) > 0 ? Number(uObj.purchasePrice) : Number(p.purchasePrice || 0) * factor;
                        const uReg = uObj && Number(uObj.sellingPrice || 0) > 0 ? Number(uObj.sellingPrice) : Number(p.sellingPrice || 0) * factor;
                        return (
                          <tr key={`${bi.productId}-${idx}`}>
                            <td className="p-1.5 font-bold text-slate-800 dark:text-[#F3F7FC]">{p.name}</td>
                            <td className="p-1.5 text-center">
                              <select
                                value={bi.unit || p.baseUnit}
                                onChange={(e) =>
                                  setBundleItems((prev) =>
                                    prev.map((row, i) => (i === idx ? { ...row, unit: e.target.value } : row))
                                  )
                                }
                                className="rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-1 py-0.5"
                              >
                                {units.map((u) => (
                                  <option key={u} value={u}>{u}</option>
                                ))}
                              </select>
                            </td>
                            <td className="p-1.5 text-center">
                              <input
                                type="number"
                                min={0.001}
                                step="any"
                                value={bi.quantity}
                                onChange={(e) =>
                                  setBundleItems((prev) =>
                                    prev.map((row, i) =>
                                      i === idx ? { ...row, quantity: Math.max(0.001, Number(e.target.value) || 1) } : row
                                    )
                                  )
                                }
                                className="w-16 rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-1 py-0.5 text-center font-mono"
                              />
                            </td>
                            <td className="p-1.5 text-center font-mono text-slate-600 dark:text-[#CBD9EE]">
                              {formatLocaleNumber(uCost)}
                            </td>
                            <td className="p-1.5 text-center font-mono text-slate-600 dark:text-[#CBD9EE]">
                              {formatLocaleNumber(uReg)}
                            </td>
                            <td className="p-1.5 text-center">
                              <input
                                type="number"
                                min={0}
                                step="any"
                                value={bi.offerUnitPrice ?? ''}
                                placeholder={String(uReg)}
                                onChange={(e) =>
                                  setBundleItems((prev) =>
                                    prev.map((row, i) =>
                                      i === idx
                                        ? {
                                            ...row,
                                            offerUnitPrice: e.target.value === '' ? undefined : Math.max(0, Number(e.target.value)),
                                          }
                                        : row
                                    )
                                  )
                                }
                                className="w-20 rounded border border-blue-300 dark:border-[#3A5A91] bg-blue-50/40 dark:bg-[#132544] px-1 py-0.5 text-center font-mono font-bold"
                              />
                            </td>
                            <td className="p-1.5 text-center">
                              <button
                                type="button"
                                onClick={() => setBundleItems((prev) => prev.filter((_, i) => i !== idx))}
                                className="p-1 text-red-500 hover:bg-red-50 rounded cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Pre-Publish Offer Feasibility Calculator */}
          {feasibility.rows.length > 0 && offerType !== 'image_banner' && (
            <div
              className={`rounded-lg border p-3 space-y-2 text-xs ${
                feasibility.isLoss
                  ? 'border-rose-400 bg-rose-50 dark:border-rose-800 dark:bg-rose-950/30'
                  : 'border-emerald-300 bg-emerald-50/60 dark:border-emerald-800 dark:bg-emerald-950/20'
              }`}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-black text-slate-900 dark:text-[#F3F7FC]">
                  {t('تحليل جدوى العرض قبل النشر (مبني على تكلفة المخزون الفعلية)', 'Pre-Publish Feasibility Analysis (Actual Stock Cost)')}
                </span>
                {feasibility.isLoss && (
                  <span className="font-black text-rose-700 dark:text-rose-300">
                    {t('تحذير: العرض يحقق خسارة متوقعة!', 'Warning: Negative expected profit!')}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-[11px]">
                <div className="rounded bg-white/80 dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] p-2">
                  <div className="text-slate-500 font-semibold">{t('إجمالي التكلفة', 'Total Cost')}</div>
                  <div className="font-black font-mono text-slate-800 dark:text-[#E5F0FF]">{formatLocaleNumber(feasibility.totalCost)} {t(currency)}</div>
                </div>
                <div className="rounded bg-white/80 dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] p-2">
                  <div className="text-slate-500 font-semibold">{t('إجمالي السعر العادي', 'Regular Total')}</div>
                  <div className="font-black font-mono text-slate-800 dark:text-[#E5F0FF]">{formatLocaleNumber(feasibility.totalRegular)} {t(currency)}</div>
                </div>
                <div className="rounded bg-white/80 dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] p-2">
                  <div className="text-slate-500 font-semibold">{t('سعر العرض الكلي', 'Total Offer Price')}</div>
                  <div className="font-black font-mono text-[#003589] dark:text-[#85B8FF]">{formatLocaleNumber(feasibility.totalOffer)} {t(currency)}</div>
                </div>
                <div className="rounded bg-white/80 dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] p-2">
                  <div className="text-slate-500 font-semibold">{t('توفير العميل', 'Customer Savings')}</div>
                  <div className="font-black font-mono text-amber-700 dark:text-amber-300">{formatLocaleNumber(feasibility.savings)} {t(currency)}</div>
                </div>
                <div className="rounded bg-white/80 dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] p-2">
                  <div className="text-slate-500 font-semibold">{t('الربح المتوقع', 'Expected Profit')}</div>
                  <div className={`font-black font-mono ${feasibility.isLoss ? 'text-rose-700 dark:text-rose-300' : 'text-emerald-700 dark:text-emerald-300'}`}>
                    {formatLocaleNumber(feasibility.expectedProfit)} {t(currency)}
                  </div>
                </div>
                <div className="rounded bg-white/80 dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] p-2">
                  <div className="text-slate-500 font-semibold">{t('هامش الربح %', 'Margin %')}</div>
                  <div className={`font-black font-mono ${feasibility.isLoss ? 'text-rose-700 dark:text-rose-300' : 'text-emerald-700 dark:text-emerald-300'}`}>
                    {feasibility.marginPct.toFixed(1)}%
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Drag-and-Drop Multi-Image Uploader */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsImgDragOver(true);
            }}
            onDragLeave={() => setIsImgDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsImgDragOver(false);
              void handleMultiImageUpload(e.dataTransfer.files);
            }}
            className={`p-2.5 rounded-lg border-2 border-dashed space-y-2 transition-colors ${
              isImgDragOver
                ? 'border-[#003589] bg-blue-50/70 dark:bg-[#132952]'
                : 'border-slate-300 dark:border-[#21375C] bg-slate-50 dark:bg-[#10203D]'
            }`}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <p className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
                  {t('الصورة الرئيسية والصور الإضافية للعرض (سحب وإفلات أو رفع وقص)', 'Primary & Gallery Offer Photos (Drag & Drop or Upload/Crop)')}
                </p>
                <p className="text-[10px] text-slate-500 dark:text-[#97AECE]">
                  {t('اضغط النجمة لتعيين الصورة الرئيسية للعرض، أو قص أي صورة بالضغط على زر القص.', 'Click the star for primary cover or crop any photo.')}
                </p>
              </div>
              <label className="h-8 px-3 rounded-md bg-[#011E58] hover:bg-[#003589] text-white text-xs font-black flex items-center gap-1.5 cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>{t('رفع صور من الكمبيوتر', 'Upload Images')}</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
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
                    <div className="flex items-center justify-between gap-0.5">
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
                        onClick={() =>
                          setCropModal({
                            open: true,
                            editIndex: idx,
                            sourceUrl: resolveMarketingAssetUrl(img.imageUrl),
                          })
                        }
                        title={t('قص وضبط الصورة', 'Crop')}
                        className="p-1 rounded text-[#003589] hover:bg-blue-50 cursor-pointer"
                      >
                        <Crop className="w-3 h-3" />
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

          {/* Targets: Collections, Brands & Products */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            <div className="border border-slate-200 dark:border-[#21375C] rounded-lg p-2.5 space-y-1.5">
              <p className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
                {t('الأقسام والمجموعات المرتبطة بالعرض', 'Linked Collections / Sections')} ({formatLocaleNumber(targetCollectionIds.length)})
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
                  <p className="text-[11px] text-slate-400">{t('لا توجد أقسام مسجلة بعد.', 'No collections yet.')}</p>
                )}
              </div>
            </div>

            <div className="border border-slate-200 dark:border-[#21375C] rounded-lg p-2.5 space-y-1.5">
              <p className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
                {t('الشركات والعلامات المشمولة في العرض', 'Target Brands / Companies')} ({formatLocaleNumber(targetBrandIds.length)})
              </p>
              <div className="max-h-40 overflow-y-auto space-y-1">
                {brands.map((b) => {
                  const checked = targetBrandIds.includes(b.id);
                  return (
                    <label
                      key={b.id}
                      className="flex items-center gap-2 text-xs px-1.5 py-1 rounded hover:bg-slate-50 dark:hover:bg-[#10203D] cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setTargetBrandIds((prev) =>
                            e.target.checked ? [...prev, b.id] : prev.filter((id) => id !== b.id)
                          )
                        }
                      />
                      <span className="font-bold text-slate-800 dark:text-[#DCE6F5]">{b.name}</span>
                    </label>
                  );
                })}
                {brands.length === 0 && (
                  <p className="text-[11px] text-slate-400">{t('لا توجد شركات مسجلة بعد.', 'No brands yet.')}</p>
                )}
              </div>
            </div>

            <div className="border border-slate-200 dark:border-[#21375C] rounded-lg p-2.5 space-y-1.5">
              <p className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
                {t('المنتجات الداخلة في العرض', 'Included Products')} ({formatLocaleNumber(targetProductIds.length)})
              </p>
              <input
                type="text"
                value={prodPickerSearch}
                onChange={(e) => setProdPickerSearch(e.target.value)}
                placeholder={t('بحث باسم الصنف أو الكود أو العلامة...', 'Search products...')}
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

          {/* Target Audience: Specific Customer Groups + Specific Customers */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="border border-slate-200 dark:border-[#21375C] rounded-lg p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] flex items-center gap-1">
                  <Users className="w-3.5 h-3.5 text-[#003589]" />
                  <span>
                    {t('مجموعات العملاء المستهدفة (فارغ = للجميع)', 'Target Customer Groups (Empty = All)')}
                    {targetCustomerGroups.length > 0 ? ` (${formatLocaleNumber(targetCustomerGroups.length)})` : ''}
                  </span>
                </p>
                {targetCustomerGroups.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setTargetCustomerGroups([])}
                    className="text-[11px] font-bold text-[#003589] cursor-pointer"
                  >
                    {t('مسح المجموعات', 'Clear')}
                  </button>
                )}
              </div>

              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={customGroupInput}
                  onChange={(e) => setCustomGroupInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddCustomerGroupTag();
                    }
                  }}
                  placeholder={t('أضف اسم مجموعة عملاء (مثل: جملة VIP أو الجيزة)...', 'Add customer group / area...')}
                  className="flex-1 h-7 px-2 rounded border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] text-[11px]"
                />
                <button
                  type="button"
                  onClick={handleAddCustomerGroupTag}
                  className="h-7 px-2.5 rounded bg-[#011E58] text-white text-[11px] font-bold cursor-pointer"
                >
                  {t('إضافة', 'Add')}
                </button>
              </div>

              <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                {Array.from(new Set([...availableCustomerGroups, ...targetCustomerGroups])).map((grp) => {
                  const picked = targetCustomerGroups.includes(grp);
                  return (
                    <label
                      key={grp}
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
                          setTargetCustomerGroups((prev) =>
                            e.target.checked ? [...prev, grp] : prev.filter((g) => g !== grp)
                          )
                        }
                      />
                      <span>{grp}</span>
                    </label>
                  );
                })}
                {availableCustomerGroups.length === 0 && targetCustomerGroups.length === 0 && (
                  <p className="text-[11px] text-slate-400">
                    {t('اكتب اسم المجموعة أعلاه أو حدد المحافظة/المجموعة في ملفات العملاء.', 'Add group above or assign groups in Customer profiles.')}
                  </p>
                )}
              </div>
            </div>

            <div className="border border-slate-200 dark:border-[#21375C] rounded-lg p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <p className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
                  {t('تخصيص عملاء محددين (فارغ = عام للجميع)', 'Specific Customers (Empty = Public)')}
                  {targetCustomerIds.length > 0 ? ` (${formatLocaleNumber(targetCustomerIds.length)})` : ''}
                </p>
                {targetCustomerIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setTargetCustomerIds([])}
                    className="text-[11px] font-bold text-[#003589] cursor-pointer"
                  >
                    {t('تعميم للجميع', 'Reset')}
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
          </div>

          {/* Discount Stacking & Rules Toggles + Submit */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-4 text-xs font-bold text-slate-700 dark:text-[#DCE6F5]">
              {offerType !== 'image_banner' && discountType !== 'none' && (
                <>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={applyToPricing}
                      onChange={(e) => setApplyToPricing(e.target.checked)}
                    />
                    <span>{t('تطبيق الخصم تلقائياً على الطلبات', 'Apply Promo Discount to Orders')}</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer" title={t('يمنع افتراضياً دمج أكثر من خصم على نفس الصنف', 'Prevents double-discounting by default')}>
                    <input
                      type="checkbox"
                      checked={allowStacking}
                      onChange={(e) => setAllowStacking(e.target.checked)}
                    />
                    <span className="flex items-center gap-1">
                      <Layers className="w-3.5 h-3.5 text-[#003589]" />
                      {t('السماح بدمج الخصم مع عروض أخرى (استثنائي)', 'Allow Stacking (Optional)')}
                    </span>
                  </label>
                </>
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
                <span>{editingId ? t('حفظ التعديلات', 'Update Offer') : status === 'published' ? t('حفظ ونشر العرض', 'Save & Publish Offer') : t('حفظ العرض', 'Save Offer')}</span>
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Search Bar & Status Filter & Offers List */}
      <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute start-2.5 top-2.5" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder={t('ابحث باسم العرض أو النوع أو الشارة...', 'Search current offers...')}
              className="w-full h-8 ps-8 pe-2.5 rounded-md border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] text-xs"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | MarketingOfferStatus)}
            className="h-8 px-2.5 rounded-md border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] text-xs font-bold"
          >
            <option value="all">{t('كل الحالات', 'All Statuses')}</option>
            {OFFER_STATUS_META.map((st) => (
              <option key={st.value} value={st.value}>
                {language === 'en' ? st.labelEn : st.labelAr}
              </option>
            ))}
          </select>
          <span className="text-xs font-bold text-slate-500 dark:text-[#97AECE] awlad-tabular">
            {t('العروض:', 'Offers:')} {formatLocaleNumber(filteredOffers.length)} / {formatLocaleNumber(offers.length)}
          </span>
        </div>

        {filteredOffers.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400 space-y-2">
            <Sparkles className="w-7 h-7 mx-auto text-slate-300 dark:text-[#4F6B96]" />
            <p className="font-bold">{t('لا توجد عروض مطابقة.', 'No matching offers.')}</p>
          </div>
        ) : (
          <div className="space-y-2">
            {filteredOffers.map((offer, idx) => {
              const typeMeta = OFFER_TYPE_META.find((m) => m.value === offer.offerType);
              const curStatus = resolveOfferStatus(offer);
              const statusMeta = OFFER_STATUS_META.find((s) => s.value === curStatus);
              const cover = offer.images?.find((i) => i.isPrimary) || offer.images?.[0];
              const isEnabled = curStatus === 'published' || curStatus === 'scheduled';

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
                        <span className={`text-[10px] font-black px-1.5 py-0.5 rounded ${statusMeta?.badgeClass || 'bg-slate-200 text-slate-700'}`}>
                          {language === 'en' ? statusMeta?.labelEn : statusMeta?.labelAr}
                        </span>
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
                        {offer.offerType === 'bundle' && (offer.bundleItems || []).some((item) => item.offerUnitPrice !== undefined && item.offerUnitPrice !== null)
                          ? t('تسعير مخصص لكل صنف داخل الباقة', 'Custom price per bundle item')
                          : offer.discountType === 'fixed_price' && offer.offerPrice
                            ? `${t('سعر خاص:', 'Promo Price:')} ${formatLocaleNumber(offer.offerPrice)} ${t(currency)}`
                            : offer.discountType === 'percent' && offer.discountValue > 0
                          ? `${t('خصم:', 'Discount:')} ${formatLocaleNumber(offer.discountValue)}%`
                          : offer.discountType === 'fixed_amount' && offer.discountValue > 0
                          ? `${t('خصم:', 'Discount:')} ${formatLocaleNumber(offer.discountValue)} ${t(currency)}`
                          : offer.discountType === 'buy_x_get_y' && offer.buyQty && offer.getQty
                          ? `${t('اشترِ', 'Buy')} ${formatLocaleNumber(offer.buyQty)} + ${formatLocaleNumber(offer.getQty)} ${t('مجاناً', 'free')}`
                          : t('بانر/ترويج بدون خصم سعري', 'Showcase Offer')}
                        {(offer.minQuantity || 1) > 1 ? ` · ${t('حد أدنى:', 'Min:')} ${formatLocaleNumber(offer.minQuantity || 1)}` : ''}
                        {(offer.targetCustomerGroups?.length || 0) > 0
                          ? ` · ${formatLocaleNumber(offer.targetCustomerGroups!.length)} ${t('مجموعة عملاء', 'groups')}`
                          : (offer.targetCustomerIds?.length || 0) > 0
                          ? ` · ${formatLocaleNumber(offer.targetCustomerIds!.length)} ${t('عميل مخصص', 'customers')}`
                          : ` · ${t('عام للجميع', 'Public')}`}
                        {offer.allowStacking === false ? ` · ${t('منع الدمج', 'No double discount')}` : ''}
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
                      title={isEnabled ? t('إيقاف العرض', 'Pause') : t('نشر العرض', 'Publish')}
                      className={`h-7 px-2 rounded border text-[11px] font-bold flex items-center gap-1 cursor-pointer ${
                        isEnabled
                          ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                          : 'bg-slate-100 dark:bg-[#132544] border-slate-200 dark:border-[#2A436E] text-slate-500'
                      }`}
                    >
                      {isEnabled ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                      <span>{isEnabled ? t('مفعل', 'Active') : t('إعادة تفعيل', 'Resume')}</span>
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

      {/* Interactive Offer Image Cropper */}
      <ImageUploadCropModal
        isOpen={cropModal.open}
        onClose={() => setCropModal((prev) => ({ ...prev, open: false }))}
        initialImageUrl={cropModal.sourceUrl}
        defaultAspect="16:9"
        defaultMaxDimension={1280}
        title={t('قص وضبط صورة العرض', 'Crop & Compress Offer Photo')}
        onConfirm={(dataUrl) => {
          void handleCropConfirmed(dataUrl);
        }}
      />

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
