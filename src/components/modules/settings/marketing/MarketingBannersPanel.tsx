import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Crop,
  Eye,
  EyeOff,
  GripVertical,
  Image as ImageIcon,
  Pencil,
  Plus,
  Save,
  Smartphone,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  MarketingAdminSnapshot,
  MarketingBanner,
  MarketingBannerTargetType,
  Product,
} from '../../../../types';
import { usePreferences } from '../../../../context/PreferencesContext';
import { useRegisterUnsavedChanges } from '../../../../context/UnsavedChangesContext';
import { formatLocaleNumber } from '../../../../i18n/translator';
import { resolveMarketingAssetUrl } from '../../../../services/mediaCache';
import {
  createMarketingBannerApi,
  deleteMarketingBannerApi,
  reorderMarketingBannersApi,
  updateMarketingBannerApi,
} from '../../../../services/api';
import {
  BANNER_TARGET_OPTIONS,
  toDatetimeLocalValue,
  uploadMarketingDataUrl,
} from './marketingUiUtils';
import { ImageUploadCropModal } from '../../../common/ImageUploadCropModal';
import { isSupportedImageFile, readFileAsDataUrl } from '../../../../utils/image';

interface MarketingBannersPanelProps {
  snapshot: MarketingAdminSnapshot;
  products: Product[];
  onSnapshotChange: (next: MarketingAdminSnapshot) => void;
  onFeedback: (msg: { type: 'success' | 'error'; text: string }) => void;
}

export const MarketingBannersPanel: React.FC<MarketingBannersPanelProps> = ({
  snapshot,
  products,
  onSnapshotChange,
  onFeedback,
}) => {
  const { t, language, isRtl } = usePreferences();

  const banners = useMemo(
    () => [...(snapshot.banners || [])].sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)),
    [snapshot.banners]
  );
  const offers = snapshot.offers || [];
  const collections = snapshot.collections || [];
  const brands = snapshot.brands || [];
  const activeProducts = useMemo(
    () => products.filter((p) => p.status === 'active'),
    [products]
  );

  const [busy, setBusy] = useState(false);
  const [draggedBannerId, setDraggedBannerId] = useState<string | null>(null);
  const [isImgDragOver, setIsImgDragOver] = useState(false);
  const [cropOpen, setCropOpen] = useState(false);
  const [cropSourceUrl, setCropSourceUrl] = useState<string>('');
  const [showSliderPreview, setShowSliderPreview] = useState(true);
  const [previewSlideIdx, setPreviewSlideIdx] = useState(0);

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [targetType, setTargetType] = useState<MarketingBannerTargetType>('offer');
  const [targetId, setTargetId] = useState('');
  const [offerId, setOfferId] = useState('');
  const [isStatic, setIsStatic] = useState(false);
  const [durationSeconds, setDurationSeconds] = useState('4.5');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [isActive, setIsActive] = useState(true);

  useRegisterUnsavedChanges('mkt-banners', formOpen, t('البانرات الإعلانية'));

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setSubtitle('');
    setImageUrl('');
    setTargetType('offer');
    setTargetId('');
    setOfferId('');
    setIsStatic(false);
    setDurationSeconds('4.5');
    setStartsAt('');
    setEndsAt('');
    setIsActive(true);
  };

  const openEdit = (bnr: MarketingBanner) => {
    setEditingId(bnr.id);
    setTitle(bnr.title || '');
    setSubtitle(bnr.subtitle || '');
    setImageUrl(bnr.imageUrl || '');
    setTargetType(bnr.targetType || 'none');
    setTargetId(bnr.targetId || '');
    setOfferId(bnr.offerId || '');
    setIsStatic(Boolean(bnr.isStatic));
    setDurationSeconds(String(Math.max(1.5, Math.round(((bnr.durationMs || 4500) / 1000) * 10) / 10)));
    setStartsAt(toDatetimeLocalValue(bnr.startsAt));
    setEndsAt(toDatetimeLocalValue(bnr.endsAt));
    setIsActive(bnr.isActive !== false);
    setFormOpen(true);
  };

  const handleOpenCropFile = async (file: File | undefined | null) => {
    if (!file) return;
    if (!isSupportedImageFile(file)) {
      onFeedback({
        type: 'error',
        text: t('صيغة الصورة غير مدعومة (JPG / PNG / WebP فقط).'),
      });
      return;
    }
    try {
      const rawUrl = await readFileAsDataUrl(file);
      setCropSourceUrl(rawUrl);
      setCropOpen(true);
    } catch (err: any) {
      onFeedback({ type: 'error', text: err?.message || t('تعذر قراءة الصورة') });
    }
  };

  const handleCropConfirmed = async (croppedDataUrl: string) => {
    setBusy(true);
    try {
      const uploadedUrl = await uploadMarketingDataUrl(croppedDataUrl, 'banner', editingId || 'new');
      setImageUrl(uploadedUrl);
      onFeedback({
        type: 'success',
        text: t('تم قص وضغط ورفع صورة البانر بنجاح.', 'Banner image cropped & uploaded.'),
      });
    } catch (err: any) {
      onFeedback({
        type: 'error',
        text: err?.message || t('فشل رفع صورة البانر', 'Banner upload failed'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() && !imageUrl.trim()) {
      onFeedback({
        type: 'error',
        text: t('يرجى إدخال عنوان البانر أو رفع صورة.', 'Please enter banner title or upload an image.'),
      });
      return;
    }

    const durationMs = Math.max(1500, Math.min(30000, Math.round((Number(durationSeconds) || 4.5) * 1000)));
    const payload: Partial<MarketingBanner> = {
      title: title.trim() || t('بانر إعلاني', 'Promo Banner'),
      subtitle: subtitle.trim() || undefined,
      imageUrl: imageUrl.trim(),
      targetType,
      targetId: targetType === 'none' || targetType === 'offers' ? '' : targetId,
      offerId: targetType === 'offer' ? targetId || offerId || null : offerId || null,
      isStatic,
      durationMs,
      isActive,
      startsAt: startsAt ? new Date(startsAt).toISOString() : null,
      endsAt: endsAt ? new Date(endsAt).toISOString() : null,
      sortOrder: editingId ? undefined : banners.length + 1,
    };

    setBusy(true);
    try {
      const res = editingId
        ? await updateMarketingBannerApi(editingId, payload)
        : await createMarketingBannerApi(payload);
      onSnapshotChange(res.snapshot);
      setFormOpen(false);
      resetForm();
      onFeedback({
        type: 'success',
        text: editingId
          ? t('تم تحديث البانر ومزامنته مع تطبيق العملاء.', 'Banner updated.')
          : t('تمت إضافة البانر ومزامنته مع تطبيق العملاء.', 'Banner added.'),
      });
    } catch (err: any) {
      onFeedback({ type: 'error', text: err?.message || t('تعذر حفظ البانر', 'Failed to save banner') });
    } finally {
      setBusy(false);
    }
  };

  const persistBannerOrder = async (nextList: MarketingBanner[]) => {
    setBusy(true);
    try {
      const res = await reorderMarketingBannersApi(
        nextList.map((b, i) => ({ id: b.id, sortOrder: i + 1 }))
      );
      onSnapshotChange(res.snapshot);
    } catch (err: any) {
      onFeedback({ type: 'error', text: err?.message || t('تعذر حفظ ترتيب البانرات', 'Failed to reorder banners') });
    } finally {
      setBusy(false);
    }
  };

  const handleDropOnBanner = async (targetBannerId: string) => {
    if (!draggedBannerId || draggedBannerId === targetBannerId) {
      setDraggedBannerId(null);
      return;
    }
    const fromIdx = banners.findIndex((b) => b.id === draggedBannerId);
    const toIdx = banners.findIndex((b) => b.id === targetBannerId);
    setDraggedBannerId(null);
    if (fromIdx < 0 || toIdx < 0) return;

    const copy = [...banners];
    const [moved] = copy.splice(fromIdx, 1);
    copy.splice(toIdx, 0, moved);
    await persistBannerOrder(copy);
  };

  const handleToggleBanner = async (bnr: MarketingBanner) => {
    setBusy(true);
    try {
      const res = await updateMarketingBannerApi(bnr.id, { isActive: bnr.isActive === false });
      onSnapshotChange(res.snapshot);
    } catch (err: any) {
      onFeedback({ type: 'error', text: err?.message || t('تعذر تحديث حالة البانر', 'Failed to toggle banner') });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteBanner = async (bnr: MarketingBanner) => {
    setBusy(true);
    try {
      const res = await deleteMarketingBannerApi(bnr.id);
      onSnapshotChange(res.snapshot);
      onFeedback({ type: 'success', text: t('تم حذف البانر بنجاح.', 'Banner deleted.') });
    } catch (err: any) {
      onFeedback({ type: 'error', text: err?.message || t('تعذر حذف البانر', 'Failed to delete banner') });
    } finally {
      setBusy(false);
    }
  };

  // Pre-publish preview banners (active banners + live draft if open)
  const previewSlides = useMemo(() => {
    const base = banners
      .filter((b) => (editingId === b.id ? isActive : b.isActive !== false))
      .map((b) =>
        editingId === b.id
          ? {
              ...b,
              title: title.trim() || b.title,
              subtitle: subtitle.trim() || b.subtitle,
              imageUrl: imageUrl || b.imageUrl,
            }
          : b
      );
    if (formOpen && !editingId && isActive && (imageUrl || title.trim())) {
      base.unshift({
        id: '__draft_banner__',
        title: title.trim() || t('معاينة البانر الجديد', 'New Banner Preview'),
        subtitle: subtitle.trim() || undefined,
        imageUrl,
        targetType,
        targetId,
        isStatic,
        durationMs: Math.round((Number(durationSeconds) || 4.5) * 1000),
        sortOrder: 0,
        isActive: true,
      });
    }
    return base;
  }, [banners, formOpen, editingId, isActive, title, subtitle, imageUrl, targetType, targetId, isStatic, durationSeconds, t]);

  const activePreviewIdx = previewSlides.length > 0 ? previewSlideIdx % previewSlides.length : 0;
  const currentPreviewBanner = previewSlides[activePreviewIdx] || null;
  const PrevIcon = isRtl ? ChevronRight : ChevronLeft;
  const NextIcon = isRtl ? ChevronLeft : ChevronRight;

  return (
    <div className="space-y-3">
      {/* Header */}
      <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div>
          <h2 className="text-sm font-black text-slate-900 dark:text-[#F3F7FC] flex items-center gap-1.5">
            <ImageIcon className="w-4 h-4 text-[#003589] dark:text-[#85B8FF]" />
            <span>{t('نظام إدارة البنرات الإعلانية (متحركة وثابتة)', 'Promotional Banners Manager (Slider & Static)')}</span>
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-[#97AECE] mt-0.5">
            {t(
              'ارفع وقص صور البنرات بدون قص النصوص أو المنتجات، حدد مدة الظهور والوجهة، وعاين شكلها على الموبايل قبل النشر.',
              'Upload & crop unclipped banner graphics, configure duration and tap target, and preview on mobile before publishing.'
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowSliderPreview((v) => !v)}
            className="h-9 px-3 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-slate-700 dark:text-[#DCE6F5] text-xs font-black flex items-center gap-1.5 cursor-pointer"
          >
            <Smartphone className="w-3.5 h-3.5 text-[#003589]" />
            <span>{showSliderPreview ? t('إخفاء المعاينة', 'Hide Preview') : t('معاينة البانر على الموبايل', 'Mobile Preview')}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              resetForm();
              setFormOpen(true);
            }}
            className="h-9 px-3 rounded-md bg-[#003589] hover:bg-[#011E58] text-white text-xs font-black flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>{t('إضافة بانر جديد', 'Add Banner')}</span>
          </button>
        </div>
      </div>

      {/* Pre-Publish Mobile Banner Slider Preview (Zero Clipping) */}
      {showSliderPreview && (
        <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] flex items-center gap-1.5">
              <Smartphone className="w-4 h-4 text-[#003589]" />
              {t('معاينة البانر على شاشة الموبايل (عرض كامل بدون قص النصوص أو المنتجات)', 'Mobile Banner Preview (Full Contain View, Zero Cropping)')}
            </span>
            {previewSlides.length > 0 && (
              <span className="text-[11px] font-bold text-slate-500 awlad-tabular">
                {activePreviewIdx + 1} / {previewSlides.length}
              </span>
            )}
          </div>

          {!currentPreviewBanner ? (
            <div className="max-w-[360px] mx-auto h-36 rounded-2xl bg-[#06183A] flex items-center justify-center text-xs text-slate-300 font-bold">
              {t('لا توجد بنرات نشطة للمعاينة', 'No active banners to preview')}
            </div>
          ) : (
            <div className="max-w-[380px] mx-auto space-y-2">
              <div className="relative w-full aspect-[16/9] rounded-2xl overflow-hidden bg-gradient-to-br from-[#011E58] to-[#003589] border-2 border-slate-800 shadow-md flex items-center justify-center">
                {currentPreviewBanner.imageUrl ? (
                  <img
                    src={resolveMarketingAssetUrl(currentPreviewBanner.imageUrl)}
                    alt={currentPreviewBanner.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <div className="px-6 text-center text-white space-y-1">
                    <p className="text-sm font-black">{currentPreviewBanner.title}</p>
                    {currentPreviewBanner.subtitle && (
                      <p className="text-[11px] text-slate-200">{currentPreviewBanner.subtitle}</p>
                    )}
                  </div>
                )}

                {(currentPreviewBanner.title || currentPreviewBanner.subtitle) && currentPreviewBanner.imageUrl && (
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/85 via-slate-950/40 to-transparent px-3 py-2 text-white pointer-events-none">
                    <p className="text-xs font-black truncate">{currentPreviewBanner.title}</p>
                    {currentPreviewBanner.subtitle && (
                      <p className="text-[10px] text-slate-200 truncate">{currentPreviewBanner.subtitle}</p>
                    )}
                  </div>
                )}

                {previewSlides.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={() => setPreviewSlideIdx((i) => (i - 1 + previewSlides.length) % previewSlides.length)}
                      className="absolute start-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-black/45 hover:bg-black/65 text-white flex items-center justify-center cursor-pointer"
                    >
                      <PrevIcon className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewSlideIdx((i) => (i + 1) % previewSlides.length)}
                      className="absolute end-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-black/45 hover:bg-black/65 text-white flex items-center justify-center cursor-pointer"
                    >
                      <NextIcon className="w-4 h-4" />
                    </button>
                  </>
                )}
              </div>

              {previewSlides.length > 1 && (
                <div className="flex items-center justify-center gap-1.5">
                  {previewSlides.map((s, idx) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setPreviewSlideIdx(idx)}
                      className={`h-1.5 rounded-full transition-all cursor-pointer ${
                        idx === activePreviewIdx ? 'w-5 bg-[#003589]' : 'w-1.5 bg-slate-300'
                      }`}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Add / Edit Banner Form */}
      {formOpen && (
        <form
          onSubmit={handleSubmit}
          className="bg-white dark:bg-[#0E1C36] rounded-lg border-2 border-[#003589]/40 dark:border-[#3B82F6]/50 p-3.5 space-y-2.5 shadow-sm"
        >
          <div className="flex items-center justify-between border-b border-slate-100 dark:border-[#21375C] pb-2">
            <h3 className="text-sm font-black text-[#011E58] dark:text-[#85B8FF]">
              {editingId ? t('تعديل البانر الإعلاني', 'Edit Promotional Banner') : t('إضافة بانر إعلاني جديد', 'New Promotional Banner')}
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

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                {t('عنوان البانر', 'Banner Title')}
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t('مثال: عروض شركة المستقبل لتجارة الجملة القوية', 'e.g. AL MOSTAKBAL WHOLESALE TRADING Big Weekly Deals')}
                className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs font-bold"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                {t('نص مختصر يظهر مع البانر (اختياري)', 'Short Subtitle (Optional)')}
              </label>
              <input
                type="text"
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
                className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-start">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsImgDragOver(true);
              }}
              onDragLeave={() => setIsImgDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsImgDragOver(false);
                void handleOpenCropFile(e.dataTransfer.files?.[0]);
              }}
              className={`rounded-lg border-2 border-dashed p-2 transition-colors ${
                isImgDragOver
                  ? 'border-[#003589] bg-blue-50'
                  : 'border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D]'
              }`}
            >
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                {t('صورة البانر (اسحب وأفلت أو ارفع وقص)', 'Banner Image (Drag & Drop or Upload/Crop)')}
              </label>
              <div className="flex items-center gap-2 flex-wrap">
                <label className="h-8 px-3 rounded-md bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E] text-[#011E58] dark:text-[#85B8FF] text-xs font-black flex items-center gap-1.5 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>{imageUrl ? t('تغيير الصورة', 'Change Photo') : t('رفع صورة البانر', 'Upload Image')}</span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                    className="hidden"
                    onChange={(e) => {
                      void handleOpenCropFile(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                </label>
                {imageUrl && (
                  <>
                    <div className="h-9 w-20 rounded bg-[#06183A] border border-slate-300 overflow-hidden flex items-center justify-center">
                      <img
                        src={resolveMarketingAssetUrl(imageUrl)}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-contain"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setCropSourceUrl(resolveMarketingAssetUrl(imageUrl));
                        setCropOpen(true);
                      }}
                      className="h-7 px-2 rounded bg-white border border-slate-200 text-slate-700 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                    >
                      <Crop className="w-3 h-3" />
                      <span>{t('قص')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setImageUrl('')}
                      className="h-7 px-2 rounded bg-red-50 text-red-600 text-[11px] font-bold cursor-pointer"
                    >
                      {t('حذف')}
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                  {t('الانتقال عند النقر', 'On Tap Target')}
                </label>
                <select
                  value={targetType}
                  onChange={(e) => {
                    setTargetType(e.target.value as MarketingBannerTargetType);
                    setTargetId('');
                  }}
                  className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs font-bold"
                >
                  {BANNER_TARGET_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {language === 'en' ? opt.labelEn : opt.labelAr}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                  {t('الهدف المرتبط', 'Linked Target')}
                </label>
                {targetType === 'offer' ? (
                  <select
                    value={targetId}
                    onChange={(e) => setTargetId(e.target.value)}
                    className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs font-bold"
                  >
                    <option value="">{t('-- اختر العرض --', '-- Select Offer --')}</option>
                    {offers.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.title}
                      </option>
                    ))}
                  </select>
                ) : targetType === 'collection' || targetType === 'section' ? (
                  <select
                    value={targetId}
                    onChange={(e) => setTargetId(e.target.value)}
                    className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs font-bold"
                  >
                    <option value="">{t('-- اختر المجموعة / القسم --', '-- Select Collection --')}</option>
                    {collections.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                ) : targetType === 'brand' ? (
                  <select
                    value={targetId}
                    onChange={(e) => setTargetId(e.target.value)}
                    className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs font-bold"
                  >
                    <option value="">{t('-- اختر الشركة / العلامة --', '-- Select Brand --')}</option>
                    {brands.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                ) : targetType === 'product' ? (
                  <select
                    value={targetId}
                    onChange={(e) => setTargetId(e.target.value)}
                    className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs font-bold"
                  >
                    <option value="">{t('-- اختر الصنف --', '-- Select Product --')}</option>
                    {activeProducts.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.code})
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    disabled
                    value={targetType === 'offers' ? t('شاشة كل العروض', 'Offers Screen') : t('بدون انتقال', 'No Link')}
                    className="w-full h-8 px-2 rounded-md border border-slate-200 dark:border-[#21375C] bg-slate-100 dark:bg-[#132544] text-xs text-slate-400"
                  />
                )}
              </div>
            </div>
          </div>

          {/* Slider Mode, Duration, Dates */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                {t('مدة الظهور (بالثواني)', 'Slide Duration (sec)')}
              </label>
              <input
                type="number"
                min="1.5"
                max="30"
                step="0.5"
                disabled={isStatic}
                value={durationSeconds}
                onChange={(e) => setDurationSeconds(e.target.value)}
                className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs font-black awlad-tabular disabled:opacity-50"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                {t('بداية الظهور', 'Starts At')}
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
                {t('نهاية الظهور', 'Ends At')}
              </label>
              <input
                type="datetime-local"
                value={endsAt}
                onChange={(e) => setEndsAt(e.target.value)}
                className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs"
              />
            </div>
            <div className="flex flex-col gap-1 text-xs font-bold text-slate-700 dark:text-[#DCE6F5]">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isStatic}
                  onChange={(e) => setIsStatic(e.target.checked)}
                />
                <span>{t('بانر ثابت (إيقاف التمرير عند ظهوره)', 'Static Banner (Pause Auto-Slide)')}</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                />
                <span>{t('تشغيل وظهور البانر', 'Active / Live')}</span>
              </label>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-1">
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
              className="h-8 px-4 rounded-md bg-[#003589] hover:bg-[#011E58] text-white text-xs font-black flex items-center gap-1.5 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{editingId ? t('حفظ تعديلات البانر', 'Save Banner') : t('حفظ البانر', 'Create Banner')}</span>
            </button>
          </div>
        </form>
      )}

      {/* Drag & Drop Reorderable Banner List */}
      <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-3 space-y-2">
        <div className="flex items-center justify-between text-xs font-bold text-slate-500 dark:text-[#97AECE]">
          <span>{t('اسحب وأفلت أو استخدم الأسهم لتغيير ترتيب البانرات في التطبيق:', 'Drag & drop or use arrows to reorder banners:')}</span>
          <span className="awlad-tabular">{formatLocaleNumber(banners.length)} {t('بانر', 'banners')}</span>
        </div>

        {banners.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400">
            {t('لا توجد بانرات إعلانية بعد.', 'No promotional banners yet.')}
          </div>
        ) : (
          <div className="space-y-2">
            {banners.map((bnr, idx) => (
              <div
                key={bnr.id}
                draggable={!busy}
                onDragStart={() => setDraggedBannerId(bnr.id)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => void handleDropOnBanner(bnr.id)}
                className={`rounded-lg border p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 transition-colors ${
                  draggedBannerId === bnr.id
                    ? 'border-[#003589] bg-[#EEF3FA]/80 dark:bg-[#16366B]/60 opacity-75'
                    : 'border-slate-200 dark:border-[#21375C] bg-slate-50/40 dark:bg-[#10203D]/40'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className="text-slate-400 cursor-grab active:cursor-grabbing shrink-0"
                    title={t('اسحب لإعادة الترتيب', 'Drag to reorder')}
                  >
                    <GripVertical className="w-4 h-4" />
                  </span>
                  <div className="w-24 h-12 rounded-md bg-[#06183A] border border-slate-200 dark:border-[#21375C] overflow-hidden flex items-center justify-center shrink-0">
                    {bnr.imageUrl ? (
                      <img
                        src={resolveMarketingAssetUrl(bnr.imageUrl)}
                        alt={bnr.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <ImageIcon className="w-4 h-4 text-slate-400" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <h4 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] truncate">
                        {bnr.title}
                      </h4>
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#132544] text-slate-600 dark:text-[#A9BCD9]">
                        {bnr.isStatic
                          ? t('ثابت', 'Static')
                          : `${formatLocaleNumber(Math.round(((bnr.durationMs || 4500) / 1000) * 10) / 10)}ث`}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-[#97AECE] truncate">
                      {bnr.subtitle || bnr.targetLabel || bnr.targetType}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={busy || idx === 0}
                    onClick={() => {
                      const copy = [...banners];
                      const tmp = copy[idx];
                      copy[idx] = copy[idx - 1];
                      copy[idx - 1] = tmp;
                      void persistBannerOrder(copy);
                    }}
                    className="w-7 h-7 rounded bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#2A436E] text-slate-600 dark:text-[#A9BCD9] disabled:opacity-30 flex items-center justify-center cursor-pointer"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={busy || idx === banners.length - 1}
                    onClick={() => {
                      const copy = [...banners];
                      const tmp = copy[idx];
                      copy[idx] = copy[idx + 1];
                      copy[idx + 1] = tmp;
                      void persistBannerOrder(copy);
                    }}
                    className="w-7 h-7 rounded bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#2A436E] text-slate-600 dark:text-[#A9BCD9] disabled:opacity-30 flex items-center justify-center cursor-pointer"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleToggleBanner(bnr)}
                    className={`h-7 px-2 rounded border text-[11px] font-bold flex items-center gap-1 cursor-pointer ${
                      bnr.isActive !== false
                        ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                        : 'bg-slate-100 dark:bg-[#132544] border-slate-200 dark:border-[#2A436E] text-slate-500'
                    }`}
                  >
                    {bnr.isActive !== false ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                    <span>{bnr.isActive !== false ? t('نشط', 'Live') : t('متوقف', 'Paused')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => openEdit(bnr)}
                    className="h-7 px-2 rounded bg-[#EEF3FA] dark:bg-[#132544] text-[#011E58] dark:text-[#85B8FF] text-[11px] font-black flex items-center gap-1 cursor-pointer"
                  >
                    <Pencil className="w-3 h-3" />
                    <span>{t('تعديل', 'Edit')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleDeleteBanner(bnr)}
                    className="w-7 h-7 rounded bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 flex items-center justify-center cursor-pointer"
                    aria-label={t('حذف البانر', 'Delete Banner')}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Interactive Cropper for Promotional Banners */}
      <ImageUploadCropModal
        isOpen={cropOpen}
        onClose={() => setCropOpen(false)}
        initialImageUrl={cropSourceUrl}
        defaultAspect="16:9"
        defaultMaxDimension={1440}
        title={t('قص وضبط صورة البانر الإعلاني', 'Crop & Compress Banner Photo')}
        onConfirm={(dataUrl) => {
          void handleCropConfirmed(dataUrl);
        }}
      />
    </div>
  );
};
