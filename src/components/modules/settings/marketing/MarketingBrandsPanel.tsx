import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Building2,
  Check,
  Crop,
  Eye,
  EyeOff,
  FolderTree,
  Pencil,
  Plus,
  Save,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  MarketingAdminSnapshot,
  MarketingBrand,
  Product,
} from '../../../../types';
import { usePreferences } from '../../../../context/PreferencesContext';
import { useRegisterUnsavedChanges } from '../../../../context/UnsavedChangesContext';
import { formatLocaleNumber } from '../../../../i18n/translator';
import { resolveMarketingAssetUrl } from '../../../../services/mediaCache';
import {
  createMarketingBrandApi,
  deleteMarketingBrandApi,
  reorderMarketingBrandsApi,
  updateMarketingBrandApi,
} from '../../../../services/api';
import { uploadMarketingDataUrl } from './marketingUiUtils';
import { ImageUploadCropModal } from '../../../common/ImageUploadCropModal';
import { isSupportedImageFile, readFileAsDataUrl } from '../../../../utils/image';

interface MarketingBrandsPanelProps {
  snapshot: MarketingAdminSnapshot;
  products: Product[];
  onSnapshotChange: (next: MarketingAdminSnapshot) => void;
  onFeedback: (msg: { type: 'success' | 'error'; text: string }) => void;
}

export const MarketingBrandsPanel: React.FC<MarketingBrandsPanelProps> = ({
  snapshot,
  products,
  onSnapshotChange,
  onFeedback,
}) => {
  const { t } = usePreferences();

  const brands = useMemo(
    () => [...(snapshot.brands || [])].sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)),
    [snapshot.brands]
  );
  const collections = snapshot.collections || [];
  const sectionBrands = snapshot.sectionBrands || [];

  const [searchTerm, setSearchTerm] = useState('');
  const [busy, setBusy] = useState(false);

  // Create/Edit form state
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [clearLogo, setClearLogo] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [selectedCollectionIds, setSelectedCollectionIds] = useState<string[]>([]);
  const [imgDragOver, setImgDragOver] = useState(false);

  const [cropModal, setCropModal] = useState<{ open: boolean; sourceUrl: string }>({
    open: false,
    sourceUrl: '',
  });

  const [pendingDelete, setPendingDelete] = useState<{
    brand: MarketingBrand;
    requiresForce: boolean;
    errorMessage?: string;
  } | null>(null);

  useRegisterUnsavedChanges('mkt-brands', formOpen, t('الشركات والعلامات التجارية'));

  const brandCollectionsMap = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const sb of sectionBrands) {
      if (sb.isActive === false) continue;
      const list = map.get(sb.brandId) || [];
      if (!list.includes(sb.collectionId)) list.push(sb.collectionId);
      map.set(sb.brandId, list);
    }
    for (const b of brands) {
      if (Array.isArray(b.collectionIds) && b.collectionIds.length > 0 && !map.has(b.id)) {
        map.set(b.id, [...b.collectionIds]);
      }
    }
    return map;
  }, [sectionBrands, brands]);

  const collectionNameById = useMemo(
    () => new Map(collections.map((c) => [c.id, c.name])),
    [collections]
  );

  const productCountByBrandId = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of products) {
      if (p.brandId) {
        map.set(p.brandId, (map.get(p.brandId) || 0) + 1);
      }
    }
    return map;
  }, [products]);

  const filteredBrands = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return brands;
    return brands.filter(
      (b) =>
        b.name.toLowerCase().includes(q) ||
        (b.description || '').toLowerCase().includes(q) ||
        (b.slug || '').toLowerCase().includes(q)
    );
  }, [brands, searchTerm]);

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setDescription('');
    setLogoUrl('');
    setClearLogo(false);
    setIsActive(true);
    setSelectedCollectionIds([]);
  };

  const openCreate = () => {
    resetForm();
    setFormOpen(true);
  };

  const openEdit = (brand: MarketingBrand) => {
    setEditingId(brand.id);
    setName(brand.name || '');
    setDescription(brand.description || '');
    setLogoUrl(brand.logoUrl || '');
    setClearLogo(false);
    setIsActive(brand.isActive !== false);
    setSelectedCollectionIds(brandCollectionsMap.get(brand.id) || brand.collectionIds || []);
    setFormOpen(true);
  };

  const handleOpenCropFile = async (file: File | undefined | null) => {
    if (!file) return;
    if (!isSupportedImageFile(file)) {
      onFeedback({
        type: 'error',
        text: t('صيغة الصورة غير مدعومة. الصيغ المسموحة JPG و PNG و WebP فقط.'),
      });
      return;
    }
    try {
      const rawUrl = await readFileAsDataUrl(file);
      setCropModal({ open: true, sourceUrl: rawUrl });
    } catch (err: any) {
      onFeedback({ type: 'error', text: err?.message || t('تعذر قراءة الصورة') });
    }
  };

  const handleCropConfirmed = async (croppedDataUrl: string) => {
    setBusy(true);
    try {
      const uploadedUrl = await uploadMarketingDataUrl(croppedDataUrl, 'brand', editingId || 'new');
      setLogoUrl(uploadedUrl);
      setClearLogo(false);
      onFeedback({
        type: 'success',
        text: t('تم قص ورفع شعار الشركة بنجاح.', 'Brand logo cropped & uploaded.'),
      });
    } catch (err: any) {
      onFeedback({
        type: 'error',
        text: err?.message || t('تعذر رفع شعار الشركة', 'Failed to upload brand logo'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      onFeedback({
        type: 'error',
        text: t('يرجى إدخال اسم الشركة أو العلامة التجارية.', 'Please enter brand/company name.'),
      });
      return;
    }
    setBusy(true);
    try {
      const payload = {
        name: name.trim(),
        description: description.trim() || undefined,
        logoUrl: clearLogo ? '' : logoUrl.trim() || undefined,
        clearLogo,
        isActive,
        collectionIds: selectedCollectionIds,
        sortOrder: editingId ? undefined : brands.length + 1,
      };
      const res = editingId
        ? await updateMarketingBrandApi(editingId, payload)
        : await createMarketingBrandApi(payload);
      onSnapshotChange(res.snapshot);
      setFormOpen(false);
      resetForm();
      onFeedback({
        type: 'success',
        text: editingId
          ? t('تم تحديث بيانات الشركة وربطها بالأقسام ومزامنتها.', 'Brand updated and synced.')
          : t('تمت إضافة الشركة بنجاح ومزامنتها مع المتجر.', 'Brand created and synced.'),
      });
    } catch (err: any) {
      onFeedback({
        type: 'error',
        text: err?.message || t('تعذر حفظ بيانات الشركة', 'Failed to save brand'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleActive = async (brand: MarketingBrand) => {
    setBusy(true);
    try {
      const res = await updateMarketingBrandApi(brand.id, { isActive: brand.isActive === false });
      onSnapshotChange(res.snapshot);
    } catch (err: any) {
      onFeedback({ type: 'error', text: err?.message || t('تعذر تحديث الحالة', 'Failed to toggle status') });
    } finally {
      setBusy(false);
    }
  };

  const handleMove = async (index: number, delta: -1 | 1) => {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= brands.length) return;
    const copy = [...brands];
    const tmp = copy[index];
    copy[index] = copy[targetIdx];
    copy[targetIdx] = tmp;
    setBusy(true);
    try {
      const res = await reorderMarketingBrandsApi(
        copy.map((b, i) => ({ id: b.id, sortOrder: i + 1 }))
      );
      onSnapshotChange(res.snapshot);
    } catch (err: any) {
      onFeedback({ type: 'error', text: err?.message || t('تعذر حفظ الترتيب', 'Failed to reorder brands') });
    } finally {
      setBusy(false);
    }
  };

  const executeDelete = async (force: boolean) => {
    if (!pendingDelete) return;
    setBusy(true);
    try {
      const res = await deleteMarketingBrandApi(pendingDelete.brand.id, force);
      onSnapshotChange(res.snapshot);
      setPendingDelete(null);
      onFeedback({
        type: 'success',
        text: t('تم حذف العلامة التجارية بأمان دون التأثير على الفواتير.', 'Brand deleted safely.'),
      });
    } catch (err: any) {
      const errMsg = String(err?.message || '');
      if (!force && (err?.status === 409 || err?.code === 'BRAND_HAS_DEPENDENCIES' || errMsg.includes('مرتبط'))) {
        setPendingDelete({
          brand: pendingDelete.brand,
          requiresForce: true,
          errorMessage: errMsg,
        });
      } else {
        onFeedback({ type: 'error', text: errMsg || t('تعذر حذف الشركة', 'Failed to delete brand') });
        setPendingDelete(null);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      {/* Header Bar */}
      <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div>
          <h2 className="text-sm font-black text-slate-900 dark:text-[#F3F7FC] flex items-center gap-1.5">
            <Building2 className="w-4 h-4 text-[#003589] dark:text-[#85B8FF]" />
            <span>{t('إدارة الشركات والعلامات التجارية', 'Brands & Companies Directory')}</span>
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-[#97AECE]">
            {t(
              'أضف الشركات (شيبسي، جهينة، إيديتا...) واربط كل شركة بالأقسام الرئيسية ليظهر للعميل التسلسل: القسم ← الشركة ← المنتجات.',
              'Manage companies/brands and link them to storefront sections for Section -> Brand -> Products drill-down.'
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute start-2.5 top-2.5" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder={t('بحث باسم الشركة...', 'Search brands...')}
              className="h-8 w-44 ps-8 pe-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] text-xs"
            />
          </div>
          <button
            type="button"
            onClick={openCreate}
            className="h-8 px-3 rounded-md bg-[#003589] hover:bg-[#011E58] text-white text-xs font-black flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t('إضافة شركة / علامة', 'Add Brand')}</span>
          </button>
        </div>
      </div>

      {/* Create / Edit Form */}
      {formOpen && (
        <form
          onSubmit={handleSubmit}
          className="bg-white dark:bg-[#0E1C36] rounded-lg border-2 border-[#003589] p-3 space-y-3 shadow-sm"
        >
          <div className="flex items-center justify-between border-b border-slate-100 dark:border-[#21375C] pb-2">
            <h3 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
              {editingId ? t('تعديل بيانات الشركة', 'Edit Brand') : t('إضافة شركة / علامة تجارية جديدة', 'Create New Brand')}
            </h3>
            <button
              type="button"
              onClick={() => {
                setFormOpen(false);
                resetForm();
              }}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">
                {t('اسم الشركة / العلامة التجارية *', 'Brand Name *')}
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('مثال: شيبسي / جهينة / كوكاكولا', 'e.g. Chipsy / Juhayna')}
                className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs font-bold"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">
                {t('نبذة / وصف مختصر (اختياري)', 'Description (Optional)')}
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs"
              />
            </div>
          </div>

          {/* Logo upload + Crop */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setImgDragOver(true);
            }}
            onDragLeave={() => setImgDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setImgDragOver(false);
              void handleOpenCropFile(e.dataTransfer.files?.[0]);
            }}
            className={`rounded-lg border-2 border-dashed p-2.5 transition-colors ${
              imgDragOver
                ? 'border-[#003589] bg-blue-50'
                : 'border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D]'
            }`}
          >
            <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1.5">
              {t('شعار الشركة (Logo — JPG / PNG / WebP)', 'Company Logo (JPG / PNG / WebP)')}
            </label>
            <div className="flex items-center gap-2 flex-wrap">
              <label className="h-8 px-3 rounded-md bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E] text-[#011E58] dark:text-[#85B8FF] text-xs font-black flex items-center gap-1.5 cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>{logoUrl && !clearLogo ? t('تغيير الشعار', 'Change Logo') : t('رفع وقص الشعار', 'Upload & Crop Logo')}</span>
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

              {logoUrl && !clearLogo && (
                <>
                  <div className="w-10 h-10 rounded-full overflow-hidden border border-slate-300 bg-white flex items-center justify-center shrink-0">
                    <img
                      src={resolveMarketingAssetUrl(logoUrl)}
                      alt={name}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-contain p-1"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setCropModal({ open: true, sourceUrl: resolveMarketingAssetUrl(logoUrl) })}
                    className="h-7 px-2 rounded bg-white border border-slate-200 text-slate-700 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Crop className="w-3 h-3" />
                    <span>{t('قص')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setLogoUrl('');
                      setClearLogo(true);
                    }}
                    className="h-7 px-2 rounded bg-red-50 text-red-600 text-[11px] font-bold cursor-pointer"
                  >
                    {t('حذف الشعار')}
                  </button>
                </>
              )}

              <label className="ms-auto flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-[#DCE6F5] cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                />
                <span>{t('نشطة وتظهر للعملاء', 'Active & Visible in App')}</span>
              </label>
            </div>
          </div>

          {/* Link Brand to Sections */}
          <div className="border border-slate-200 dark:border-[#21375C] rounded-lg p-2.5 space-y-1.5">
            <p className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] flex items-center gap-1.5">
              <FolderTree className="w-3.5 h-3.5 text-[#003589] dark:text-[#85B8FF]" />
              <span>
                {t('الأقسام المرتبطة بهذه الشركة:', 'Linked Storefront Sections:')} ({formatLocaleNumber(selectedCollectionIds.length)})
              </span>
            </p>
            <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto">
              {collections.map((col) => {
                const picked = selectedCollectionIds.includes(col.id);
                return (
                  <label
                    key={col.id}
                    className={`px-2 py-1 rounded border text-[11px] font-bold flex items-center gap-1.5 cursor-pointer ${
                      picked
                        ? 'bg-[#EEF3FA] dark:bg-[#16366B] border-[#003589] text-[#011E58] dark:text-[#85B8FF]'
                        : 'bg-slate-50 dark:bg-[#10203D] border-slate-200 dark:border-[#21375C] text-slate-700 dark:text-[#DCE6F5]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={picked}
                      onChange={(e) =>
                        setSelectedCollectionIds((prev) =>
                          e.target.checked ? [...prev, col.id] : prev.filter((id) => id !== col.id)
                        )
                      }
                    />
                    <span>{col.name}</span>
                  </label>
                );
              })}
              {collections.length === 0 && (
                <p className="text-[11px] text-slate-400">
                  {t('أضف أقساماً أولاً من تبويب شجرة المجموعات والأقسام.', 'Create sections in Collections tab first.')}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2">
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
              {editingId ? <Save className="w-3.5 h-3.5" /> : <Check className="w-3.5 h-3.5" />}
              <span>{editingId ? t('حفظ التعديلات', 'Save Changes') : t('حفظ الشركة', 'Create Brand')}</span>
            </button>
          </div>
        </form>
      )}

      {/* Brands Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
        {filteredBrands.map((brand, idx) => {
          const linkedCols = brandCollectionsMap.get(brand.id) || [];
          const prodCount = productCountByBrandId.get(brand.id) ?? brand.productCount ?? 0;
          return (
            <div
              key={brand.id}
              className={`bg-white dark:bg-[#0E1C36] rounded-lg border p-2.5 flex items-start gap-2.5 ${
                brand.isActive === false
                  ? 'border-slate-200 dark:border-[#21375C] opacity-70'
                  : 'border-slate-200 dark:border-[#21375C]'
              }`}
            >
              <div className="w-12 h-12 rounded-full bg-slate-100 dark:bg-[#10203D] border border-slate-200 dark:border-[#2A436E] overflow-hidden flex items-center justify-center shrink-0">
                {brand.logoUrl ? (
                  <img
                    src={resolveMarketingAssetUrl(brand.logoUrl)}
                    alt={brand.name}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-contain p-1"
                  />
                ) : (
                  <Building2 className="w-5 h-5 text-slate-400" />
                )}
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <h4 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] truncate">
                    {brand.name}
                  </h4>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                      brand.isActive === false
                        ? 'bg-slate-100 text-slate-600'
                        : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    }`}
                  >
                    {brand.isActive === false ? t('مخفية') : t('نشطة')}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#132544] text-slate-600 dark:text-[#A9BCD9] text-[10px] font-bold awlad-tabular">
                    {formatLocaleNumber(prodCount)} {t('صنف')}
                  </span>
                </div>
                {brand.description && (
                  <p className="text-[11px] text-slate-500 dark:text-[#97AECE] truncate mt-0.5">
                    {brand.description}
                  </p>
                )}
                {linkedCols.length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-1.5">
                    {linkedCols.map((cid) => (
                      <span
                        key={cid}
                        className="px-1.5 py-0.5 rounded bg-[#EEF3FA] dark:bg-[#16366B] text-[#011E58] dark:text-[#85B8FF] text-[10px] font-bold"
                      >
                        {collectionNameById.get(cid) || cid}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  disabled={busy || idx === 0}
                  onClick={() => void handleMove(idx, -1)}
                  className="p-1 rounded hover:bg-slate-100 dark:hover:bg-[#132544] text-slate-500 disabled:opacity-30 cursor-pointer"
                  title={t('تحريك لأعلى')}
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={busy || idx === brands.length - 1}
                  onClick={() => void handleMove(idx, 1)}
                  className="p-1 rounded hover:bg-slate-100 dark:hover:bg-[#132544] text-slate-500 disabled:opacity-30 cursor-pointer"
                  title={t('تحريك لأسفل')}
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleToggleActive(brand)}
                  className="p-1 rounded hover:bg-slate-100 dark:hover:bg-[#132544] text-slate-600 cursor-pointer"
                  title={brand.isActive === false ? t('تفعيل') : t('إخفاء مؤقت')}
                >
                  {brand.isActive === false ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => openEdit(brand)}
                  className="p-1 rounded hover:bg-blue-50 text-[#003589] cursor-pointer"
                  title={t('تعديل')}
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setPendingDelete({ brand, requiresForce: false })}
                  className="p-1 rounded hover:bg-red-50 text-red-600 cursor-pointer"
                  title={t('حذف')}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        })}

        {filteredBrands.length === 0 && (
          <div className="md:col-span-2 bg-white dark:bg-[#0E1C36] rounded-lg border border-dashed border-slate-300 dark:border-[#21375C] p-6 text-center text-xs text-slate-400">
            {t('لا توجد شركات أو علامات تجارية مطابقة بعد. أضف أول شركة لربطها بالأقسام والأصناف.', 'No brands yet. Add your first company/brand.')}
          </div>
        )}
      </div>

      {/* Delete confirmation modal */}
      {pendingDelete && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#0E1C36] rounded-xl border border-slate-200 dark:border-[#21375C] max-w-md w-full p-4 space-y-3 shadow-xl">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-sm font-black text-slate-900 dark:text-[#F3F7FC]">
                  {pendingDelete.requiresForce
                    ? t('الشركة مرتبطة بأقسام أو أصناف حالياً', 'Brand Has Linked Records')
                    : t('تأكيد حذف العلامة التجارية', 'Confirm Delete Brand')}
                </h3>
                <p className="text-xs text-slate-600 dark:text-[#A9BCD9]">
                  {pendingDelete.errorMessage ||
                    t(
                      `هل تريد حذف "${pendingDelete.brand.name}"؟ لن تتأثر الفواتير التاريخية وسيتم الحفاظ على اسم النص في الأصناف إلا عند الحذف القسري لفك الربط.`,
                      `Delete "${pendingDelete.brand.name}"? Historical invoices are never altered.`
                    )}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setPendingDelete(null)}
                className="h-8 px-3 rounded-md border border-slate-300 text-xs font-bold cursor-pointer"
              >
                {t('إلغاء')}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void executeDelete(pendingDelete.requiresForce)}
                className="h-8 px-3 rounded-md bg-red-600 hover:bg-red-700 text-white text-xs font-black cursor-pointer"
              >
                {pendingDelete.requiresForce ? t('فك الربط وحذف الشركة', 'Force Unlink & Delete') : t('حذف', 'Delete')}
              </button>
            </div>
          </div>
        </div>
      )}

      <ImageUploadCropModal
        isOpen={cropModal.open}
        onClose={() => setCropModal({ open: false, sourceUrl: '' })}
        onConfirm={(dataUrl) => void handleCropConfirmed(dataUrl)}
        initialImageUrl={cropModal.sourceUrl}
        defaultAspect="1:1"
        defaultMaxDimension={600}
        title={t('قص وضبط شعار الشركة', 'Crop Brand Logo')}
      />
    </div>
  );
};
