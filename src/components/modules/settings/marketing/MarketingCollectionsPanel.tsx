import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Building2,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Crop,
  Eye,
  EyeOff,
  FolderPlus,
  FolderTree,
  GripVertical,
  Image as ImageIcon,
  Link2,
  Pencil,
  Plus,
  Save,
  Search,
  Smartphone,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  MarketingAdminSnapshot,
  MarketingCollection,
  Product,
} from '../../../../types';
import { usePreferences } from '../../../../context/PreferencesContext';
import { useRegisterUnsavedChanges } from '../../../../context/UnsavedChangesContext';
import { formatLocaleNumber } from '../../../../i18n/translator';
import { resolveMarketingAssetUrl } from '../../../../services/mediaCache';
import {
  assignProductsToCollectionsApi,
  createMarketingCollectionApi,
  deleteMarketingCollectionApi,
  reorderMarketingCollectionsApi,
  setMarketingCollectionBrandsApi,
  setMarketingCollectionProductsApi,
  updateMarketingCollectionApi,
} from '../../../../services/api';
import { uploadMarketingDataUrl } from './marketingUiUtils';
import { ImageUploadCropModal } from '../../../common/ImageUploadCropModal';
import { isSupportedImageFile, readFileAsDataUrl } from '../../../../utils/image';

interface MarketingCollectionsPanelProps {
  snapshot: MarketingAdminSnapshot;
  products: Product[];
  currency: string;
  onSnapshotChange: (next: MarketingAdminSnapshot) => void;
  onFeedback: (msg: { type: 'success' | 'error'; text: string }) => void;
}

function getDescendantIds(collections: MarketingCollection[], rootId: string): Set<string> {
  const blocked = new Set<string>([rootId]);
  let added = true;
  while (added) {
    added = false;
    for (const c of collections) {
      if (c.parentId && blocked.has(c.parentId) && !blocked.has(c.id)) {
        blocked.add(c.id);
        added = true;
      }
    }
  }
  return blocked;
}

function buildCollectionDepthLabel(
  col: MarketingCollection,
  byId: Map<string, MarketingCollection>
): string {
  const parts: string[] = [col.name];
  let curr = col.parentId ? byId.get(col.parentId) : undefined;
  const seen = new Set<string>([col.id]);
  while (curr && !seen.has(curr.id)) {
    seen.add(curr.id);
    parts.unshift(curr.name);
    curr = curr.parentId ? byId.get(curr.parentId) : undefined;
  }
  return parts.join(' ← ');
}

export const MarketingCollectionsPanel: React.FC<MarketingCollectionsPanelProps> = ({
  snapshot,
  products,
  currency,
  onSnapshotChange,
  onFeedback,
}) => {
  const { t, isRtl } = usePreferences();
  const BranchChevron = isRtl ? ChevronLeft : ChevronRight;

  const collections = snapshot.collections || [];
  const collectionProducts = snapshot.collectionProducts || [];
  const activeProducts = useMemo(
    () => products.filter((p) => p.status === 'active'),
    [products]
  );

  const byId = useMemo(
    () => new Map(collections.map((c) => [c.id, c])),
    [collections]
  );

  const directProductsByCollection = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const link of collectionProducts) {
      const list = map.get(link.collectionId) || [];
      list.push(link.productId);
      map.set(link.collectionId, list);
    }
    return map;
  }, [collectionProducts]);

  const collectionsPerProduct = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const link of collectionProducts) {
      const list = map.get(link.productId) || [];
      if (!list.includes(link.collectionId)) list.push(link.collectionId);
      map.set(link.productId, list);
    }
    return map;
  }, [collectionProducts]);

  const [selectedId, setSelectedId] = useState<string | null>(
    () => collections.find((c) => !c.parentId)?.id || collections[0]?.id || null
  );
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [treeSearch, setTreeSearch] = useState('');
  const [busy, setBusy] = useState(false);

  // Drag & Drop Reorder state
  const [draggedColId, setDraggedColId] = useState<string | null>(null);
  const [dragOverColId, setDragOverColId] = useState<string | null>(null);

  // Create form modal / inline card state
  const [createOpen, setCreateOpen] = useState(false);
  const [createParentId, setCreateParentId] = useState<string | null>(null);
  const [createName, setCreateName] = useState('');
  const [createDesc, setCreateDesc] = useState('');
  const [createImageUrl, setCreateImageUrl] = useState('');
  const [createActive, setCreateActive] = useState(true);
  const [createImgDragOver, setCreateImgDragOver] = useState(false);

  // Selected node inline edit state
  const selectedCollection = useMemo(
    () => (selectedId ? byId.get(selectedId) || null : null),
    [selectedId, byId]
  );
  const [editModeId, setEditModeId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editParentId, setEditParentId] = useState<string>('');
  const [editImageUrl, setEditImageUrl] = useState('');
  const [editActive, setEditActive] = useState(true);
  const [editImgDragOver, setEditImgDragOver] = useState(false);

  // Shared Crop Modal state
  const [cropState, setCropState] = useState<{
    open: boolean;
    target: 'create' | 'edit';
    sourceUrl: string;
  }>({ open: false, target: 'create', sourceUrl: '' });

  // Pre-publish Android 3-col circular grid preview
  const [showAndroidPreview, setShowAndroidPreview] = useState(true);
  const [previewRootId, setPreviewRootId] = useState<string>('');

  // Delete confirmation dialog state
  const [pendingDelete, setPendingDelete] = useState<{
    col: MarketingCollection;
    requiresForce: boolean;
    errorMessage?: string;
  } | null>(null);

  // Product & Brand linking search & multi-collection assignment state
  const [productSearch, setProductSearch] = useState('');
  const [draftProductIds, setDraftProductIds] = useState<string[] | null>(null);
  const [draftBrandIds, setDraftBrandIds] = useState<string[] | null>(null);
  const [bulkTargetCollectionIds, setBulkTargetCollectionIds] = useState<string[]>([]);

  useRegisterUnsavedChanges(
    'mkt-collections',
    createOpen || editModeId !== null || draftProductIds !== null || draftBrandIds !== null,
    t('الأقسام والمجموعات التسويقية')
  );

  const selectedLinkedIds = useMemo(() => {
    if (!selectedCollection) return [];
    if (draftProductIds !== null) return draftProductIds;
    return (
      selectedCollection.directProductIds ||
      directProductsByCollection.get(selectedCollection.id) ||
      []
    );
  }, [selectedCollection, draftProductIds, directProductsByCollection]);

  const selectedLinkedBrandIds = useMemo(() => {
    if (!selectedCollection) return [];
    if (draftBrandIds !== null) return draftBrandIds;
    const fromSectionBrands = (snapshot.sectionBrands || [])
      .filter((sb) => sb.collectionId === selectedCollection.id && sb.isActive !== false)
      .map((sb) => sb.brandId);
    if (fromSectionBrands.length > 0) return fromSectionBrands;
    return selectedCollection.brandIds || [];
  }, [selectedCollection, draftBrandIds, snapshot.sectionBrands]);

  const childrenByParent = useMemo(() => {
    const map = new Map<string, MarketingCollection[]>();
    const sorted = [...collections].sort(
      (a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)
    );
    for (const c of sorted) {
      const key = c.parentId || '__ROOT__';
      const arr = map.get(key) || [];
      arr.push(c);
      map.set(key, arr);
    }
    return map;
  }, [collections]);

  const openCreateModal = (parentId: string | null) => {
    setCreateParentId(parentId);
    setCreateName('');
    setCreateDesc('');
    setCreateImageUrl('');
    setCreateActive(true);
    setCreateOpen(true);
  };

  const startEditingNode = (col: MarketingCollection) => {
    setSelectedId(col.id);
    setDraftProductIds(null);
    setDraftBrandIds(null);
    setEditModeId(col.id);
    setEditName(col.name || '');
    setEditDesc(col.description || '');
    setEditParentId(col.parentId || '');
    setEditImageUrl(col.imageUrl || '');
    setEditActive(col.isActive !== false);
  };

  const handleSelectNode = (col: MarketingCollection) => {
    setSelectedId(col.id);
    setDraftProductIds(null);
    setDraftBrandIds(null);
    if (editModeId && editModeId !== col.id) {
      setEditModeId(null);
    }
  };

  const handleOpenCropForFile = async (file: File | undefined | null, target: 'create' | 'edit') => {
    if (!file) return;
    if (!isSupportedImageFile(file)) {
      onFeedback({
        type: 'error',
        text: t('صيغة الصورة غير مدعومة. الصيغ المدعومة هي JPG و PNG و WebP فقط.'),
      });
      return;
    }
    try {
      const rawUrl = await readFileAsDataUrl(file);
      setCropState({ open: true, target, sourceUrl: rawUrl });
    } catch (err: any) {
      onFeedback({
        type: 'error',
        text: err?.message || t('تعذر قراءة الصورة'),
      });
    }
  };

  const handleCropConfirmed = async (croppedDataUrl: string) => {
    setBusy(true);
    try {
      const entityId = cropState.target === 'edit' ? editModeId || 'edit' : createParentId || 'root';
      const uploadedUrl = await uploadMarketingDataUrl(croppedDataUrl, 'collection', entityId);
      if (cropState.target === 'edit') {
        setEditImageUrl(uploadedUrl);
      } else {
        setCreateImageUrl(uploadedUrl);
      }
      onFeedback({
        type: 'success',
        text: t('تم قص وضغط ورفع صورة القسم بنجاح.', 'Collection photo cropped & uploaded.'),
      });
    } catch (err: any) {
      onFeedback({
        type: 'error',
        text: err?.message || t('تعذر رفع صورة القسم', 'Failed to upload collection photo'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createName.trim()) {
      onFeedback({
        type: 'error',
        text: t('يرجى إدخال اسم المجموعة أو القسم.', 'Please enter collection name.'),
      });
      return;
    }
    setBusy(true);
    try {
      const siblings = childrenByParent.get(createParentId || '__ROOT__') || [];
      const res = await createMarketingCollectionApi({
        name: createName.trim(),
        parentId: createParentId || null,
        description: createDesc.trim() || undefined,
        imageUrl: createImageUrl.trim() || undefined,
        sortOrder: siblings.length + 1,
        isActive: createActive,
      });
      onSnapshotChange(res.snapshot);
      if (createParentId) {
        setExpandedIds((prev) => ({ ...prev, [createParentId]: true }));
      }
      setSelectedId(res.collection.id);
      setDraftProductIds(null);
      setCreateOpen(false);
      onFeedback({
        type: 'success',
        text: t(
          `تمت إضافة القسم "${res.collection.name}" ومزامنته مع قاعدة البيانات.`,
          `Collection "${res.collection.name}" created.`
        ),
      });
    } catch (err: any) {
      onFeedback({
        type: 'error',
        text: err?.message || t('تعذر إنشاء القسم', 'Failed to create collection'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editModeId || !editName.trim()) return;
    setBusy(true);
    try {
      const res = await updateMarketingCollectionApi(editModeId, {
        name: editName.trim(),
        description: editDesc.trim(),
        parentId: editParentId || null,
        imageUrl: editImageUrl.trim(),
        isActive: editActive,
      });
      onSnapshotChange(res.snapshot);
      setEditModeId(null);
      onFeedback({
        type: 'success',
        text: t('تم حفظ تعديلات المجموعة وتحديث الشجرة.', 'Collection updated successfully.'),
      });
    } catch (err: any) {
      onFeedback({
        type: 'error',
        text: err?.message || t('تعذر تحديث المجموعة', 'Failed to update collection'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleActive = async (col: MarketingCollection) => {
    setBusy(true);
    try {
      const res = await updateMarketingCollectionApi(col.id, {
        isActive: col.isActive === false,
      });
      onSnapshotChange(res.snapshot);
    } catch (err: any) {
      onFeedback({
        type: 'error',
        text: err?.message || t('تعذر تغيير حالة الظهور', 'Failed to toggle visibility'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleMoveSibling = async (col: MarketingCollection, direction: -1 | 1) => {
    const key = col.parentId || '__ROOT__';
    const siblings = [...(childrenByParent.get(key) || [])];
    const idx = siblings.findIndex((s) => s.id === col.id);
    if (idx < 0) return;
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= siblings.length) return;
    const temp = siblings[idx];
    siblings[idx] = siblings[targetIdx];
    siblings[targetIdx] = temp;
    setBusy(true);
    try {
      const res = await reorderMarketingCollectionsApi(
        siblings.map((s, i) => ({
          id: s.id,
          parentId: s.parentId ?? null,
          sortOrder: i + 1,
        }))
      );
      onSnapshotChange(res.snapshot);
    } catch (err: any) {
      onFeedback({
        type: 'error',
        text: err?.message || t('تعذر إعادة ترتيب الأقسام', 'Failed to reorder collections'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDropSibling = async (targetCol: MarketingCollection) => {
    setDragOverColId(null);
    if (!draggedColId || draggedColId === targetCol.id) {
      setDraggedColId(null);
      return;
    }
    const draggedCol = byId.get(draggedColId);
    setDraggedColId(null);
    if (!draggedCol) return;

    const sameParent = (draggedCol.parentId || null) === (targetCol.parentId || null);
    if (!sameParent) {
      onFeedback({
        type: 'error',
        text: t('اسحب وأفلت بين الأقسام التي في نفس المستوى فقط (أو انقل القسم الأب من التعديل).', 'Drag & drop works between siblings at the same tree level.'),
      });
      return;
    }

    const key = targetCol.parentId || '__ROOT__';
    const siblings = [...(childrenByParent.get(key) || [])];
    const fromIdx = siblings.findIndex((s) => s.id === draggedCol.id);
    const toIdx = siblings.findIndex((s) => s.id === targetCol.id);
    if (fromIdx < 0 || toIdx < 0) return;

    const [moved] = siblings.splice(fromIdx, 1);
    siblings.splice(toIdx, 0, moved);

    setBusy(true);
    try {
      const res = await reorderMarketingCollectionsApi(
        siblings.map((s, i) => ({
          id: s.id,
          parentId: s.parentId ?? null,
          sortOrder: i + 1,
        }))
      );
      onSnapshotChange(res.snapshot);
      onFeedback({
        type: 'success',
        text: t('تم تحديث ترتيب الأقسام ومزامنته مع تطبيق Android.', 'Collection order updated and synced.'),
      });
    } catch (err: any) {
      onFeedback({
        type: 'error',
        text: err?.message || t('تعذر حفظ ترتيب الأقسام', 'Failed to save order'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async (force: boolean) => {
    if (!pendingDelete) return;
    setBusy(true);
    try {
      const res = await deleteMarketingCollectionApi(pendingDelete.col.id, force);
      onSnapshotChange(res.snapshot);
      if (selectedId === pendingDelete.col.id) {
        setSelectedId(null);
        setDraftProductIds(null);
      }
      setPendingDelete(null);
      onFeedback({
        type: 'success',
        text: t('تم حذف القسم بنجاح دون المساس بالمنتجات الأساسية أو الفواتير.', 'Collection deleted without affecting base products or invoices.'),
      });
    } catch (err: any) {
      const errMsg = String(err?.message || '');
      if (!force && (err?.code === 'COLLECTION_HAS_DEPENDENCIES' || errMsg.includes('مرتبط') || err?.status === 409)) {
        setPendingDelete({
          col: pendingDelete.col,
          requiresForce: true,
          errorMessage: errMsg,
        });
      } else {
        onFeedback({
          type: 'error',
          text: errMsg || t('تعذر حذف القسم', 'Failed to delete collection'),
        });
        setPendingDelete(null);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSelectedCollectionBrands = async () => {
    if (!selectedCollection) return;
    setBusy(true);
    try {
      const res = await setMarketingCollectionBrandsApi(
        selectedCollection.id,
        selectedLinkedBrandIds
      );
      onSnapshotChange(res.snapshot);
      setDraftBrandIds(null);
      onFeedback({
        type: 'success',
        text: t(
          `تم ربط (${formatLocaleNumber(selectedLinkedBrandIds.length)}) شركة بالقسم "${selectedCollection.name}" لتطبيق Android.`,
          `Saved ${selectedLinkedBrandIds.length} linked brands to "${selectedCollection.name}".`
        ),
      });
    } catch (err: any) {
      onFeedback({
        type: 'error',
        text: err?.message || t('تعذر حفظ ربط الشركات بالقسم', 'Failed to save brand links'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSelectedCollectionProducts = async () => {
    if (!selectedCollection) return;
    setBusy(true);
    try {
      const res = await setMarketingCollectionProductsApi(
        selectedCollection.id,
        selectedLinkedIds
      );
      onSnapshotChange(res.snapshot);
      setDraftProductIds(null);
      onFeedback({
        type: 'success',
        text: t(
          `تم حفظ ربط (${formatLocaleNumber(selectedLinkedIds.length)}) صنف بالقسم "${selectedCollection.name}" دون تكرار الأصناف في قاعدة البيانات.`,
          `Saved ${selectedLinkedIds.length} linked products to "${selectedCollection.name}" with zero database duplication.`
        ),
      });
    } catch (err: any) {
      onFeedback({
        type: 'error',
        text: err?.message || t('تعذر حفظ ربط المنتجات', 'Failed to save product links'),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAssignToMultipleCollections = async () => {
    const targetCols = Array.from(
      new Set([
        ...(selectedCollection ? [selectedCollection.id] : []),
        ...bulkTargetCollectionIds,
      ])
    );
    if (targetCols.length === 0 || selectedLinkedIds.length === 0) {
      onFeedback({
        type: 'error',
        text: t('اختر قسماً واحداً وصنفاً واحداً على الأقل.', 'Select at least one collection and one product.'),
      });
      return;
    }
    setBusy(true);
    try {
      const res = await assignProductsToCollectionsApi({
        collectionIds: targetCols,
        productIds: selectedLinkedIds,
      });
      onSnapshotChange(res.snapshot);
      setBulkTargetCollectionIds([]);
      onFeedback({
        type: 'success',
        text: t(
          `تم ربط (${formatLocaleNumber(selectedLinkedIds.length)}) صنف بـ (${formatLocaleNumber(targetCols.length)}) مجموعة/قسم بنجاح دون تكرار المنتج.`,
          `Linked ${selectedLinkedIds.length} products across ${targetCols.length} collections without duplicating products.`
        ),
      });
    } catch (err: any) {
      onFeedback({
        type: 'error',
        text: err?.message || t('تعذر الربط المتعدد', 'Failed multi-collection link'),
      });
    } finally {
      setBusy(false);
    }
  };

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    const list = !q
      ? activeProducts
      : activeProducts.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            (p.code || '').toLowerCase().includes(q) ||
            (p.barcode || '').toLowerCase().includes(q) ||
            (p.category || '').toLowerCase().includes(q) ||
            (p.brand || '').toLowerCase().includes(q)
        );
    if (!q && selectedLinkedIds.length > 0) {
      const linkedSet = new Set(selectedLinkedIds);
      return [...list].sort((a, b) => Number(linkedSet.has(b.id)) - Number(linkedSet.has(a.id)));
    }
    return list;
  }, [activeProducts, productSearch, selectedLinkedIds]);

  const blockedParentIds = useMemo(
    () => (editModeId ? getDescendantIds(collections, editModeId) : new Set<string>()),
    [collections, editModeId]
  );

  const treeMatchingIds = useMemo(() => {
    const q = treeSearch.trim().toLowerCase();
    if (!q) return null;
    const matchSet = new Set<string>();
    for (const c of collections) {
      if (c.name.toLowerCase().includes(q)) {
        matchSet.add(c.id);
        let pid = c.parentId;
        while (pid) {
          matchSet.add(pid);
          pid = byId.get(pid)?.parentId || null;
        }
      }
    }
    return matchSet;
  }, [collections, treeSearch, byId]);

  // Live pre-publish preview list (visible collections at previewRootId + live draft create/edit overlay)
  const previewCollections = useMemo(() => {
    const baseList = (childrenByParent.get(previewRootId || '__ROOT__') || [])
      .filter((c) => {
        if (editModeId === c.id) return editActive;
        return c.isActive !== false;
      })
      .map((c) => {
        if (editModeId === c.id) {
          return {
            ...c,
            name: editName.trim() || c.name,
            imageUrl: editImageUrl || c.imageUrl,
          };
        }
        return c;
      });

    if (createOpen && createActive && (createParentId || '') === (previewRootId || '') && createName.trim()) {
      baseList.push({
        id: '__preview_new__',
        parentId: createParentId,
        name: createName.trim(),
        imageUrl: createImageUrl,
        sortOrder: baseList.length + 1,
        isActive: true,
      });
    }
    return baseList;
  }, [
    childrenByParent,
    previewRootId,
    editModeId,
    editActive,
    editName,
    editImageUrl,
    createOpen,
    createActive,
    createParentId,
    createName,
    createImageUrl,
  ]);

  const renderTreeNodes = (parentId: string | null, depth = 0): React.ReactNode => {
    const siblings = childrenByParent.get(parentId || '__ROOT__') || [];
    const visibleSiblings = treeMatchingIds
      ? siblings.filter((s) => treeMatchingIds.has(s.id))
      : siblings;

    if (visibleSiblings.length === 0) return null;

    return (
      <div className={depth > 0 ? 'ms-4 ps-2.5 border-s border-slate-200 dark:border-[#21375C] space-y-1 mt-1' : 'space-y-1.5'}>
        {visibleSiblings.map((col, idx) => {
          const children = childrenByParent.get(col.id) || [];
          const hasChildren = children.length > 0;
          const isExpanded = treeMatchingIds ? true : expandedIds[col.id] ?? depth === 0;
          const isSelected = selectedId === col.id;
          const directCount = (directProductsByCollection.get(col.id) || []).length;
          const imgSrc = resolveMarketingAssetUrl(col.imageUrl);
          const isDragOver = dragOverColId === col.id && draggedColId !== col.id;

          return (
            <div key={col.id}>
              <div
                draggable={!busy}
                onDragStart={(e) => {
                  e.stopPropagation();
                  setDraggedColId(col.id);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (draggedColId && draggedColId !== col.id) {
                    setDragOverColId(col.id);
                  }
                }}
                onDragLeave={() => {
                  if (dragOverColId === col.id) setDragOverColId(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  void handleDropSibling(col);
                }}
                onDragEnd={() => {
                  setDraggedColId(null);
                  setDragOverColId(null);
                }}
                className={`group rounded-lg border px-2 py-1.5 flex items-center justify-between gap-1.5 transition-colors ${
                  isDragOver
                    ? 'border-dashed border-2 border-[#003589] bg-blue-50/90 dark:bg-[#16366B]'
                    : isSelected
                    ? 'bg-[#EEF3FA] dark:bg-[#16366B] border-[#003589] dark:border-[#3B82F6]'
                    : 'bg-white dark:bg-[#0E1C36] border-slate-200 dark:border-[#21375C] hover:border-slate-300 dark:hover:border-[#2F4D7D]'
                } ${draggedColId === col.id ? 'opacity-50' : ''}`}
              >
                <div className="flex items-center gap-1.5 min-w-0 flex-1">
                  <span
                    className="text-slate-400 cursor-grab active:cursor-grabbing shrink-0"
                    title={t('اسحب وأفلت لإعادة ترتيب القسم بين إخوته', 'Drag & drop to reorder')}
                  >
                    <GripVertical className="w-3.5 h-3.5" />
                  </span>

                  {hasChildren ? (
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedIds((prev) => ({ ...prev, [col.id]: !isExpanded }))
                      }
                      className="w-6 h-6 rounded bg-slate-100 dark:bg-[#132544] text-slate-600 dark:text-[#A9BCD9] flex items-center justify-center shrink-0 cursor-pointer"
                      aria-label={isExpanded ? t('طي الفرع', 'Collapse') : t('توسيع الفرع', 'Expand')}
                    >
                      {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <BranchChevron className="w-3.5 h-3.5" />}
                    </button>
                  ) : (
                    <span className="w-5 h-6 flex items-center justify-center text-slate-300 dark:text-[#4F6B96] shrink-0">
                      •
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={() => handleSelectNode(col)}
                    className="flex items-center gap-2 min-w-0 flex-1 text-start cursor-pointer"
                  >
                    <div className="w-8 h-8 rounded-full bg-slate-100 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C] overflow-hidden flex items-center justify-center shrink-0">
                      {imgSrc ? (
                        <img
                          src={imgSrc}
                          alt={col.name}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <FolderTree className="w-4 h-4 text-[#003589] dark:text-[#85B8FF]" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] truncate">
                          {col.name}
                        </span>
                        {col.isActive === false && (
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-200 dark:bg-[#1C3359] text-slate-600 dark:text-[#A9BCD9]">
                            {t('مخفي', 'Hidden')}
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-slate-500 dark:text-[#8CA4C8] awlad-tabular">
                        {formatLocaleNumber(directCount)} {t('صنف', 'products')}
                        {hasChildren ? ` · ${formatLocaleNumber(children.length)} ${t('فرعي', 'sub')}` : ''}
                      </p>
                    </div>
                  </button>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => openCreateModal(col.id)}
                    title={t('إضافة قسم فرعي داخل هذا القسم', 'Add Sub-Section')}
                    className="w-7 h-7 rounded-md bg-[#EEF3FA] dark:bg-[#132544] hover:bg-[#DCE6F5] text-[#003589] dark:text-[#85B8FF] flex items-center justify-center cursor-pointer"
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={busy || idx === 0}
                    onClick={() => handleMoveSibling(col, -1)}
                    title={t('نقل للأعلى', 'Move up')}
                    className="w-6 h-7 rounded bg-slate-50 dark:bg-[#10203D] text-slate-600 dark:text-[#A9BCD9] disabled:opacity-30 flex items-center justify-center cursor-pointer"
                  >
                    <ArrowUp className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    disabled={busy || idx === siblings.length - 1}
                    onClick={() => handleMoveSibling(col, 1)}
                    title={t('نقل للأسفل', 'Move down')}
                    className="w-6 h-7 rounded bg-slate-50 dark:bg-[#10203D] text-slate-600 dark:text-[#A9BCD9] disabled:opacity-30 flex items-center justify-center cursor-pointer"
                  >
                    <ArrowDown className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleToggleActive(col)}
                    title={col.isActive !== false ? t('إخفاء القسم مؤقتاً', 'Hide') : t('إظهار القسم', 'Show')}
                    className="w-7 h-7 rounded-md bg-slate-50 dark:bg-[#10203D] text-slate-600 dark:text-[#A9BCD9] flex items-center justify-center cursor-pointer"
                  >
                    {col.isActive !== false ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 text-amber-600" />}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => startEditingNode(col)}
                    title={t('تعديل القسم', 'Edit')}
                    className="w-7 h-7 rounded-md bg-slate-50 dark:bg-[#10203D] text-[#011E58] dark:text-[#85B8FF] flex items-center justify-center cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setPendingDelete({ col, requiresForce: false })}
                    title={t('حذف القسم', 'Delete')}
                    className="w-7 h-7 rounded-md bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 flex items-center justify-center cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {hasChildren && isExpanded && renderTreeNodes(col.id, depth + 1)}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="space-y-3">
      {/* Header card */}
      <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div>
          <h2 className="text-sm font-black text-slate-900 dark:text-[#F3F7FC] flex items-center gap-1.5">
            <FolderTree className="w-4 h-4 text-[#003589] dark:text-[#85B8FF]" />
            <span>{t('إدارة الأقسام والمجموعات التسويقية (شبكة دائرية لـ Android)', 'Categories & Marketing Collections Manager')}</span>
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-[#97AECE] mt-0.5">
            {t(
              'أضف أقساماً رئيسية وفرعية، ارفع وقص صورها (1:1)، اسحب وأفلت للترتيب، وأخفِ أو عاين الشكل الدائري قبل النشر.',
              'Create nested sections, upload & crop circular photos (1:1), drag-and-drop reorder, toggle visibility, and preview before publish.'
            )}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowAndroidPreview((v) => !v)}
            className="h-9 px-3 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-slate-700 dark:text-[#DCE6F5] text-xs font-black flex items-center gap-1.5 cursor-pointer"
          >
            <Smartphone className="w-3.5 h-3.5 text-[#003589] dark:text-[#85B8FF]" />
            <span>{showAndroidPreview ? t('إخفاء معاينة الموبايل', 'Hide Preview') : t('معاينة شكل القسم', 'Preview Grid')}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => openCreateModal(null)}
            className="h-9 px-3 rounded-md bg-[#003589] hover:bg-[#011E58] text-white text-xs font-black flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>{t('إضافة قسم رئيسي', 'Add Root Section')}</span>
          </button>
        </div>
      </div>

      {/* Create form drawer/card */}
      {createOpen && (
        <form
          onSubmit={handleCreateSubmit}
          className="bg-[#EEF3FA]/70 dark:bg-[#10203D] rounded-lg border border-[#003589]/30 dark:border-[#2A436E] p-3 space-y-2.5"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-black text-[#011E58] dark:text-[#85B8FF]">
              {createParentId
                ? t(
                    `إضافة قسم فرعي داخل: ${byId.get(createParentId)?.name || ''}`,
                    `New Sub-Section inside: ${byId.get(createParentId)?.name || ''}`
                  )
                : t('إنشاء مجموعة أو قسم رئيسي جديد', 'New Root Marketing Section')}
            </h3>
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="p-1 rounded text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-start">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                {t('اسم القسم', 'Section Name')} *
              </label>
              <input
                type="text"
                required
                value={createName}
                onChange={(e) => setCreateName(e.target.value)}
                placeholder={t('مثال: سناكس أو شيبسي أو مشروبات', 'e.g. Snacks or Chipsy')}
                className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] text-xs font-bold text-slate-900 dark:text-[#F3F7FC]"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                {t('القسم الأب (اختياري)', 'Parent Section')}
              </label>
              <select
                value={createParentId || ''}
                onChange={(e) => setCreateParentId(e.target.value || null)}
                className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] text-xs font-bold text-slate-900 dark:text-[#F3F7FC]"
              >
                <option value="">{t('-- قسم رئيسي (المستوى الأول) --', '-- Root Level Section --')}</option>
                {collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {buildCollectionDepthLabel(c, byId)}
                  </option>
                ))}
              </select>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setCreateImgDragOver(true);
              }}
              onDragLeave={() => setCreateImgDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setCreateImgDragOver(false);
                void handleOpenCropForFile(e.dataTransfer.files?.[0], 'create');
              }}
              className={`rounded-lg border-2 border-dashed p-2 transition-colors ${
                createImgDragOver
                  ? 'border-[#003589] bg-blue-50'
                  : 'border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36]'
              }`}
            >
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                {t('صورة القسم (اسحب وأفلت أو ارفع وقص)', 'Section Photo (Drag or Upload)')}
              </label>
              <div className="flex items-center gap-2 flex-wrap">
                <label className="h-8 px-2.5 rounded-md bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E] text-[#011E58] dark:text-[#85B8FF] text-xs font-black flex items-center gap-1.5 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>{createImageUrl ? t('تغيير الصورة', 'Change') : t('رفع صورة', 'Upload')}</span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                    className="hidden"
                    onChange={(e) => {
                      void handleOpenCropForFile(e.target.files?.[0], 'create');
                      e.target.value = '';
                    }}
                  />
                </label>
                {createImageUrl && (
                  <>
                    <div className="w-9 h-9 rounded-full overflow-hidden border border-slate-300 shrink-0">
                      <img
                        src={resolveMarketingAssetUrl(createImageUrl)}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setCropState({ open: true, target: 'create', sourceUrl: resolveMarketingAssetUrl(createImageUrl) })}
                      className="h-7 px-2 rounded bg-slate-100 text-slate-700 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                    >
                      <Crop className="w-3 h-3" />
                      <span>{t('قص')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCreateImageUrl('')}
                      className="h-7 px-2 rounded bg-red-50 text-red-600 text-[11px] font-bold cursor-pointer"
                    >
                      {t('حذف')}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-center">
            <div className="sm:col-span-2">
              <input
                type="text"
                value={createDesc}
                onChange={(e) => setCreateDesc(e.target.value)}
                placeholder={t('وصف قصير للقسم (اختياري)', 'Short description (optional)')}
                className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] text-xs text-slate-900 dark:text-[#F3F7FC]"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-[#DCE6F5] cursor-pointer">
                <input
                  type="checkbox"
                  checked={createActive}
                  onChange={(e) => setCreateActive(e.target.checked)}
                />
                <span>{t('ظاهر للعملاء', 'Visible')}</span>
              </label>
              <button
                type="submit"
                disabled={busy}
                className="h-8 px-3 rounded-md bg-[#003589] hover:bg-[#011E58] text-white text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{t('حفظ القسم', 'Save Section')}</span>
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Split Workspace: Tree (5 cols) + Editor, Pre-publish Preview & Product Links (7 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
        {/* Tree Panel */}
        <div className="lg:col-span-5 bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-2.5 space-y-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute start-2.5 top-2.5" />
            <input
              type="text"
              value={treeSearch}
              onChange={(e) => setTreeSearch(e.target.value)}
              placeholder={t('بحث في شجرة الأقسام والمجموعات...', 'Search groups and sub-sections...')}
              className="w-full h-8 ps-8 pe-2.5 rounded-md border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] text-xs text-slate-900 dark:text-[#F3F7FC]"
            />
          </div>

          <p className="text-[10px] font-bold text-slate-400">
            {t('اسحب وأفلت أي قسم فوق قسم آخر في نفس المستوى لإعادة الترتيب مباشرة.', 'Drag & drop sections at the same level to reorder.')}
          </p>

          {collections.length === 0 ? (
            <div className="py-8 text-center space-y-2 text-xs text-slate-500 dark:text-[#97AECE]">
              <FolderTree className="w-8 h-8 text-slate-300 dark:text-[#4F6B96] mx-auto" />
              <p className="font-bold">{t('لا توجد أقسام تسويقية بعد.', 'No marketing collections yet.')}</p>
              <button
                type="button"
                onClick={() => openCreateModal(null)}
                className="h-8 px-3 rounded-md bg-[#003589] text-white font-black inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('ابدأ بإنشاء أول قسم', 'Create First Section')}</span>
              </button>
            </div>
          ) : (
            <div className="max-h-[540px] overflow-y-auto pe-0.5">
              {renderTreeNodes(null, 0)}
            </div>
          )}
        </div>

        {/* Right Workspace: Selected Collection Edit + Product Assignment + Pre-publish Mobile Preview */}
        <div className="lg:col-span-7 space-y-3">
          {showAndroidPreview && (
            <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5">
                  <Smartphone className="w-4 h-4 text-[#003589] dark:text-[#85B8FF]" />
                  <h3 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
                    {t('معاينة شكل الأقسام في Android قبل النشر (3 أعمدة دائرية)', 'Pre-Publish Android Categories Preview (3-Column Circular Grid)')}
                  </h3>
                </div>
                <select
                  value={previewRootId}
                  onChange={(e) => setPreviewRootId(e.target.value)}
                  className="h-7 px-2 rounded border border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] text-[11px] font-bold"
                >
                  <option value="">{t('المستوى الرئيسي (الصفحة الرئيسية)', 'Root Categories')}</option>
                  {collections
                    .filter((c) => (childrenByParent.get(c.id) || []).length > 0)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {t('فروع:', 'Sub of:')} {c.name}
                      </option>
                    ))}
                </select>
              </div>

              <div className="max-w-[340px] mx-auto rounded-2xl border-2 border-slate-800 bg-[#F4F6FA] p-3 space-y-2.5 shadow-inner">
                <div className="h-7 rounded-lg bg-white border border-slate-200 px-2.5 flex items-center gap-1.5 text-[10px] text-slate-400">
                  <Search className="w-3 h-3" />
                  <span>{t('ابحث عن صنف أو باركود...', 'Search products...')}</span>
                </div>
                {previewCollections.length === 0 ? (
                  <p className="py-4 text-center text-[11px] text-slate-400 font-bold">
                    {t('لا توجد أقسام ظاهرة في هذا المستوى', 'No visible categories at this level')}
                  </p>
                ) : (
                  <div className="grid grid-cols-3 gap-2.5">
                    {previewCollections.map((c) => {
                      const img = resolveMarketingAssetUrl(c.imageUrl);
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            if (c.id !== '__preview_new__') {
                              handleSelectNode(c);
                            }
                          }}
                          className="flex flex-col items-center text-center gap-1 cursor-pointer group"
                        >
                          <div className="w-16 h-16 rounded-full bg-white border border-slate-200 shadow-xs overflow-hidden flex items-center justify-center p-0.5">
                            {img ? (
                              <img
                                src={img}
                                alt={c.name}
                                referrerPolicy="no-referrer"
                                className="w-full h-full rounded-full object-cover group-hover:scale-105 transition-transform"
                              />
                            ) : (
                              <div className="w-full h-full rounded-full bg-[#EEF3FA] flex items-center justify-center">
                                <FolderTree className="w-5 h-5 text-[#003589]" />
                              </div>
                            )}
                          </div>
                          <span className="text-[11px] font-black text-slate-800 leading-tight line-clamp-2">
                            {c.name}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {!selectedCollection ? (
            <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-6 text-center text-xs text-slate-500 dark:text-[#97AECE]">
              {t('اختر أي مجموعة أو قسم من الشجرة لعرض وتعديل بياناته وربط الأصناف به.', 'Select any collection from the tree to edit details and link products.')}
            </div>
          ) : (
            <>
              {/* Edit Section Card */}
              <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-3 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-12 h-12 rounded-full bg-slate-100 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C] overflow-hidden flex items-center justify-center shrink-0">
                      {selectedCollection.imageUrl ? (
                        <img
                          src={resolveMarketingAssetUrl(selectedCollection.imageUrl)}
                          alt={selectedCollection.name}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <ImageIcon className="w-5 h-5 text-slate-400" />
                      )}
                    </div>
                    <div>
                      <p className="text-[10px] font-bold text-[#003589] dark:text-[#85B8FF]">
                        {buildCollectionDepthLabel(selectedCollection, byId)}
                      </p>
                      <h3 className="text-sm font-black text-slate-900 dark:text-[#F3F7FC]">
                        {selectedCollection.name}
                      </h3>
                      {selectedCollection.description && (
                        <p className="text-[11px] text-slate-500 dark:text-[#97AECE]">
                          {selectedCollection.description}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openCreateModal(selectedCollection.id)}
                      className="h-8 px-2.5 rounded-md bg-[#EEF3FA] dark:bg-[#132544] text-[#003589] dark:text-[#85B8FF] text-xs font-black flex items-center gap-1 cursor-pointer"
                    >
                      <FolderPlus className="w-3.5 h-3.5" />
                      <span>{t('+ قسم فرعي', '+ Sub-Section')}</span>
                    </button>
                    {editModeId !== selectedCollection.id && (
                      <button
                        type="button"
                        onClick={() => startEditingNode(selectedCollection)}
                        className="h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] text-xs font-black text-slate-700 dark:text-[#DCE6F5] flex items-center gap-1 cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>{t('تعديل / نقل', 'Edit / Move')}</span>
                      </button>
                    )}
                  </div>
                </div>

                {editModeId === selectedCollection.id && (
                  <form onSubmit={handleSaveEdit} className="pt-2.5 border-t border-slate-100 dark:border-[#21375C] space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                          {t('تعديل الاسم', 'Rename')}
                        </label>
                        <input
                          type="text"
                          required
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs font-bold text-slate-900 dark:text-[#F3F7FC]"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                          {t('نقل إلى قسم أب آخر', 'Move to Parent Section')}
                        </label>
                        <select
                          value={editParentId}
                          onChange={(e) => setEditParentId(e.target.value)}
                          className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs font-bold text-slate-900 dark:text-[#F3F7FC]"
                        >
                          <option value="">{t('-- مستوى رئيسي (بدون أب) --', '-- Root Level --')}</option>
                          {collections
                            .filter((c) => !blockedParentIds.has(c.id))
                            .map((c) => (
                              <option key={c.id} value={c.id}>
                                {buildCollectionDepthLabel(c, byId)}
                              </option>
                            ))}
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-start">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] mb-1">
                          {t('تغيير الوصف', 'Description')}
                        </label>
                        <input
                          type="text"
                          value={editDesc}
                          onChange={(e) => setEditDesc(e.target.value)}
                          className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-xs text-slate-900 dark:text-[#F3F7FC]"
                        />
                        <label className="flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-[#DCE6F5] cursor-pointer mt-2">
                          <input
                            type="checkbox"
                            checked={editActive}
                            onChange={(e) => setEditActive(e.target.checked)}
                          />
                          <span>{t('ظاهر في التطبيق', 'Visible in App')}</span>
                        </label>
                      </div>

                      <div
                        onDragOver={(e) => {
                          e.preventDefault();
                          setEditImgDragOver(true);
                        }}
                        onDragLeave={() => setEditImgDragOver(false)}
                        onDrop={(e) => {
                          e.preventDefault();
                          setEditImgDragOver(false);
                          void handleOpenCropForFile(e.dataTransfer.files?.[0], 'edit');
                        }}
                        className={`rounded-lg border-2 border-dashed p-2 transition-colors ${
                          editImgDragOver
                            ? 'border-[#003589] bg-blue-50'
                            : 'border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D]'
                        }`}
                      >
                        <div className="flex items-center gap-2 flex-wrap">
                          <label className="h-8 px-2.5 rounded-md bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E] text-[#011E58] dark:text-[#85B8FF] text-xs font-black flex items-center gap-1.5 cursor-pointer">
                            <Upload className="w-3.5 h-3.5" />
                            <span>{editImageUrl ? t('تغيير الصورة', 'Replace Image') : t('رفع صورة', 'Upload Image')}</span>
                            <input
                              type="file"
                              accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                              className="hidden"
                              onChange={(e) => {
                                void handleOpenCropForFile(e.target.files?.[0], 'edit');
                                e.target.value = '';
                              }}
                            />
                          </label>
                          {editImageUrl && (
                            <>
                              <div className="w-9 h-9 rounded-full overflow-hidden border border-slate-300 shrink-0">
                                <img
                                  src={resolveMarketingAssetUrl(editImageUrl)}
                                  alt=""
                                  referrerPolicy="no-referrer"
                                  className="w-full h-full object-cover"
                                />
                              </div>
                              <button
                                type="button"
                                onClick={() => setCropState({ open: true, target: 'edit', sourceUrl: resolveMarketingAssetUrl(editImageUrl) })}
                                className="h-7 px-2 rounded bg-white border border-slate-200 text-slate-700 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                              >
                                <Crop className="w-3 h-3" />
                                <span>{t('قص')}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditImageUrl('')}
                                className="h-7 px-2 rounded bg-red-50 text-red-600 text-[11px] font-bold cursor-pointer"
                              >
                                {t('حذف')}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditModeId(null)}
                        className="h-8 px-3 rounded-md border border-slate-300 dark:border-[#2A436E] text-xs font-bold text-slate-600 dark:text-[#A9BCD9] cursor-pointer"
                      >
                        {t('إلغاء', 'Cancel')}
                      </button>
                      <button
                        type="submit"
                        disabled={busy}
                        className="h-8 px-3 rounded-md bg-[#003589] hover:bg-[#011E58] text-white text-xs font-black flex items-center gap-1.5 cursor-pointer"
                      >
                        <Save className="w-3.5 h-3.5" />
                        <span>{t('حفظ التعديلات', 'Save Changes')}</span>
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Brand Assignment for Section -> Brand -> Product Drill-Down */}
              <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-3 space-y-2">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] flex items-center gap-1.5">
                      <Building2 className="w-4 h-4 text-[#003589] dark:text-[#85B8FF]" />
                      <span>
                        {t('الشركات والعلامات التجارية داخل القسم:', 'Brands Linked to Section:')} {selectedCollection.name} ({formatLocaleNumber(selectedLinkedBrandIds.length)})
                      </span>
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-[#97AECE]">
                      {t(
                        'يظهر للعميل عند فتح هذا القسم هذه الشركات فقط، ثم عند اختيار شركة تظهر أصنافها داخل هذا القسم.',
                        'Customers opening this section see these brands, then products belonging to both section and brand.'
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy || draftBrandIds === null}
                    onClick={handleSaveSelectedCollectionBrands}
                    className="h-8 px-3 rounded-md bg-[#003589] hover:bg-[#011E58] disabled:bg-slate-200 dark:disabled:bg-[#132544] disabled:text-slate-400 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{t('حفظ ربط الشركات', 'Save Brand Links')}</span>
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto">
                  {(snapshot.brands || []).map((b) => {
                    const picked = selectedLinkedBrandIds.includes(b.id);
                    return (
                      <label
                        key={b.id}
                        className={`px-2 py-1 rounded border text-[11px] font-bold flex items-center gap-1.5 cursor-pointer ${
                          picked
                            ? 'bg-[#EEF3FA] dark:bg-[#16366B] border-[#003589] text-[#011E58] dark:text-[#85B8FF]'
                            : 'bg-slate-50 dark:bg-[#10203D] border-slate-200 dark:border-[#21375C] text-slate-700 dark:text-[#DCE6F5]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={picked}
                          onChange={(e) => {
                            const next = e.target.checked
                              ? [...selectedLinkedBrandIds, b.id]
                              : selectedLinkedBrandIds.filter((id) => id !== b.id);
                            setDraftBrandIds(next);
                          }}
                        />
                        <span>{b.name}</span>
                        {b.isActive === false && (
                          <span className="text-[9px] text-slate-400">({t('مخفية')})</span>
                        )}
                      </label>
                    );
                  })}
                  {(snapshot.brands || []).length === 0 && (
                    <span className="text-[11px] text-slate-400">
                      {t('لم تتم إضافة شركات بعد — انتقل لتبويب الشركات والعلامات التجارية لإضافتها.', 'No brands created yet.')}
                    </span>
                  )}
                </div>
              </div>

              {/* Product Assignment Without Duplication */}
              <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-3 space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] flex items-center gap-1.5">
                      <Link2 className="w-4 h-4 text-[#003589] dark:text-[#85B8FF]" />
                      <span>
                        {t('المنتجات المرتبطة بالقسم:', 'Linked Products in:')} {selectedCollection.name} ({formatLocaleNumber(selectedLinkedIds.length)})
                      </span>
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-[#97AECE]">
                      {t(
                        'الربط يتم عبر جدول العلاقات دون تكرار المنتج أو تعديل سعره الأساسي.',
                        'Products are linked by reference only with zero product duplication or base price changes.'
                      )}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={busy || draftProductIds === null}
                    onClick={handleSaveSelectedCollectionProducts}
                    className="h-8 px-3 rounded-md bg-[#003589] hover:bg-[#011E58] disabled:bg-slate-200 dark:disabled:bg-[#132544] disabled:text-slate-400 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{t('حفظ ربط المنتجات', 'Save Product Links')}</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute start-2.5 top-2.5" />
                    <input
                      type="text"
                      value={productSearch}
                      onChange={(e) => setProductSearch(e.target.value)}
                      placeholder={t('ابحث باسم الصنف أو الكود أو الباركود أو العلامة التجارية...', 'Search by name, code, barcode, brand...')}
                      className="w-full h-8 ps-8 pe-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] text-xs text-slate-900 dark:text-[#F3F7FC]"
                    />
                  </div>
                </div>

                <div className="max-h-72 overflow-y-auto border border-slate-200 dark:border-[#21375C] rounded-lg divide-y divide-slate-100 dark:divide-[#21375C]">
                  {filteredProducts.slice(0, 100).map((prod) => {
                    const checked = selectedLinkedIds.includes(prod.id);
                    const memberCollections = collectionsPerProduct.get(prod.id) || [];
                    return (
                      <label
                        key={prod.id}
                        className={`px-2.5 py-1.5 flex items-center justify-between gap-2 cursor-pointer text-xs ${
                          checked
                            ? 'bg-[#EEF3FA]/70 dark:bg-[#16366B]/60'
                            : 'hover:bg-slate-50 dark:hover:bg-[#10203D]'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              const current = selectedLinkedIds;
                              const next = e.target.checked
                                ? [...current, prod.id]
                                : current.filter((id) => id !== prod.id);
                              setDraftProductIds(next);
                            }}
                          />
                          <div className="min-w-0">
                            <p className="font-bold text-slate-900 dark:text-[#F3F7FC] truncate">
                              {prod.name}
                            </p>
                            <p className="text-[10px] text-slate-500 dark:text-[#97AECE]">
                              {prod.code} · {prod.category}
                              {prod.brand ? ` · ${prod.brand}` : ''}
                              {memberCollections.length > 0
                                ? ` · ${t('مرتبط بـ', 'In')} ${formatLocaleNumber(memberCollections.length)} ${t('مجموعة', 'groups')}`
                                : ''}
                            </p>
                          </div>
                        </div>
                        <span className="text-[11px] font-black text-[#011E58] dark:text-[#85B8FF] awlad-tabular shrink-0">
                          {formatLocaleNumber(prod.sellingPrice)} {t(currency)}
                        </span>
                      </label>
                    );
                  })}
                  {filteredProducts.length === 0 && (
                    <div className="p-4 text-center text-xs text-slate-400">
                      {t('لا توجد أصناف مطابقة للبحث.', 'No matching products.')}
                    </div>
                  )}
                </div>

                {/* Also allow linking selected products to multiple other collections simultaneously */}
                {collections.length > 1 && selectedLinkedIds.length > 0 && (
                  <div className="pt-2 border-t border-slate-100 dark:border-[#21375C] space-y-1.5">
                    <p className="text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9]">
                      {t('توزيع الأصناف المختارة على مجموعات/أقسام إضافية بنفس الوقت (بدون تكرار المنتج):', 'Also assign selected products to additional collections (no duplication):')}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {collections
                        .filter((c) => c.id !== selectedCollection.id)
                        .map((c) => {
                          const picked = bulkTargetCollectionIds.includes(c.id);
                          return (
                            <label
                              key={c.id}
                              className={`px-2 py-1 rounded border text-[11px] font-bold flex items-center gap-1 cursor-pointer ${
                                picked
                                  ? 'bg-[#EEF3FA] dark:bg-[#16366B] border-[#003589] text-[#011E58] dark:text-[#85B8FF]'
                                  : 'bg-slate-50 dark:bg-[#10203D] border-slate-200 dark:border-[#21375C] text-slate-700 dark:text-[#DCE6F5]'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={picked}
                                onChange={(e) =>
                                  setBulkTargetCollectionIds((prev) =>
                                    e.target.checked
                                      ? [...prev, c.id]
                                      : prev.filter((id) => id !== c.id)
                                  )
                                }
                              />
                              <span>{c.name}</span>
                            </label>
                          );
                        })}
                    </div>
                    {bulkTargetCollectionIds.length > 0 && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleAssignToMultipleCollections}
                        className="h-8 px-3 rounded-md bg-slate-800 hover:bg-slate-900 text-white text-xs font-black cursor-pointer"
                      >
                        {t('تطبيق الربط المتعدد الآن', 'Apply Multi-Collection Link')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Crop Modal for Collection Images */}
      <ImageUploadCropModal
        isOpen={cropState.open}
        onClose={() => setCropState((prev) => ({ ...prev, open: false }))}
        initialImageUrl={cropState.sourceUrl}
        defaultAspect="1:1"
        defaultMaxDimension={900}
        title={t('قص وضبط صورة القسم الدائرية', 'Crop & Optimize Section Photo')}
        onConfirm={(dataUrl) => {
          void handleCropConfirmed(dataUrl);
        }}
      />

      {/* Dependency-Checked Delete Dialog */}
      {pendingDelete && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] max-w-md w-full p-4 space-y-3 shadow-xl">
            <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h3 className="text-sm font-black">
                {pendingDelete.requiresForce
                  ? t('تنبيه: القسم يحتوي على ارتباطات نشطة', 'Warning: Collection Has Active Dependencies')
                  : t('تأكيد حذف المجموعة / القسم', 'Confirm Collection Deletion')}
              </h3>
            </div>
            <p className="text-xs text-slate-600 dark:text-[#DCE6F5] leading-relaxed">
              {pendingDelete.requiresForce
                ? pendingDelete.errorMessage ||
                  t(
                    `القسم "${pendingDelete.col.name}" مرتبط بأقسام فرعية أو أصناف أو عروض. هل تريد بالتأكيد حذفه مع فك ارتباطاته فقط (دون حذف أي منتج من المخزون)؟`,
                    `Collection "${pendingDelete.col.name}" has linked sub-sections, products, or offers. Delete anyway and unlink safely?`
                  )
                : t(
                    `هل تريد حذف "${pendingDelete.col.name}"؟ سيتم فحص الارتباطات أولاً ولن يتأثر أي صنف أو فاتورة.`,
                    `Delete "${pendingDelete.col.name}"? Dependencies will be verified safely without touching products or invoices.`
                  )}
            </p>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => setPendingDelete(null)}
                className="h-8 px-3 rounded-md border border-slate-300 dark:border-[#2A436E] text-xs font-bold text-slate-700 dark:text-[#DCE6F5] cursor-pointer"
              >
                {t('إلغاء', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleConfirmDelete(pendingDelete.requiresForce)}
                className="h-8 px-3 rounded-md bg-red-600 hover:bg-red-700 text-white text-xs font-black cursor-pointer"
              >
                {pendingDelete.requiresForce
                  ? t('تأكيد الحذف القسري الآمن', 'Confirm Cascade Unlink & Delete')
                  : t('حذف الآن', 'Delete Now')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
