import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Boxes, Plus, ArrowLeftRight,
  Trash2, Edit, Download, Printer,
  Tag, Ruler, Warehouse as WarehouseIcon, History, Package, Power, Layers,
  Upload, X, Eye, Crop, CheckCircle2, AlertTriangle, RefreshCw, FileSpreadsheet, ArrowUp, ArrowDown
} from 'lucide-react';
import { useData } from '../../../context/DataContext';
import { useAuth } from '../../../context/AuthContext';
import { useShortcuts } from '../../../context/ShortcutsContext';
import { usePreferences } from '../../../context/PreferencesContext';
import { useRegisterUnsavedChanges } from '../../../context/UnsavedChangesContext';
import { checkProductDuplicateGetApi, resolveAuthenticatedApiUrl } from '../../../services/api';
import { getOrCreatePersistentDeviceId } from '../../../services/native';
import { formatLocaleNumber } from '../../../i18n/translator';
import { Product, ProductCategory, ProductGroup, ProductUnit, UnitCatalogItem, Warehouse, WholesalePriceTier } from '../../../types';
import { compressImageFileToDataUrl, isSupportedImageFile } from '../../../utils/image';
import { generateClientUniqueProductCode } from '../../../utils/productCode';
import {
  clearTaxonomyFailureForItem,
  getCachedProductImageMap,
  resolveProductMediaUrl,
  warmProductMediaCache,
} from '../../../services/mediaCache';
import { handleFormEnterAdvance } from '../../../utils/keyboardForm';
import { Modal } from '../../common/Modal';
import { DocumentActionFooter, SavedDocumentMeta } from '../../common/DocumentActionFooter';
import { ImageUploadCropModal } from '../../common/ImageUploadCropModal';
import { ProductImagePicker } from '../../common/ProductImagePicker';
import { ResilientImage } from '../../common/ResilientImage';
import { ConfirmDialog } from '../../common/ConfirmDialog';
import { QuickAddProductModal } from '../../common/QuickAddProductModal';
import { ProductSearchSelect } from '../../common/ProductSearchSelect';
import { SearchableFilterSelect, normalizeArabicSearchText } from '../../common/SearchableFilterSelect';
import { SearchableTaxonomySelect } from '../../common/SearchableTaxonomySelect';
import { UnifiedDataTable } from '../../common/UnifiedDataTable';
import {
  filterProductsByGroupCategory,
  getScopedCategoriesForGroup,
  LinkedGroupCategoryFilter,
  resolveGroupCategoryCascade,
} from '../../common/LinkedGroupCategoryFilter';
import { exportToExcel } from '../../common/ExcelExporter';
import { PrintDocumentModal, PrintData } from '../../common/PrintDocument';
import { StockCountView } from './StockCountView';
import { StockTransfersView } from './StockTransfersView';

export interface InventoryViewProps {
  initialTab?: 'products' | 'categories' | 'warehouses' | 'transfers' | 'adjustments' | 'damaged' | 'movements' | 'stock-counts' | 'stock-transfers' | 'units' | string;
  onOpenItemMovementReport?: (productId?: string) => void;
  onNavigate?: (page: any) => void;
}

export const InventoryView: React.FC<InventoryViewProps> = ({ initialTab = 'products', onOpenItemMovementReport, onNavigate }) => {
  const {
    products, warehouses, productGroups, categories: categoryList, productUnits, stockMovements, settings, addProduct, updateProduct,
    deleteProduct, toggleProductStatus, transferStock, adjustStock, recordDamagedStock,
    addProductGroup, updateProductGroup, reorderProductGroups, deleteProductGroup, toggleProductGroupStatus,
    addCategory, updateCategory, reorderProductCategories, deleteCategory, renameCategoryGlobal, toggleCategoryStatus,
    addProductUnit, updateProductUnit, deleteProductUnit, toggleProductUnitStatus,
    addWarehouse, updateWarehouse, toggleWarehouseStatus,
    marketingAdmin, publishedMarketing, refreshMarketingAdmin,
  } = useData();
  const { currentUser, hasPermission } = useAuth();
  const { registerHandler, consumePendingAction } = useShortcuts();
  const { t, isRtl, isLtr } = usePreferences();
  const fmt = (n: number) => formatLocaleNumber(n);

  const canViewPurchaseCost =
    currentUser?.role === 'admin' ||
    currentUser?.role === 'manager' ||
    currentUser?.role === 'accountant' ||
    hasPermission('canManagePurchases') ||
    hasPermission('canManageSettings');
  const canManageInv = currentUser?.role === 'admin' || hasPermission('canManageInventory');
  const canManageCats =
    currentUser?.role === 'admin' ||
    (currentUser?.permissions?.canManageCategories !== false &&
      (hasPermission('canManageCategories') || hasPermission('canManageInventory')));
  const canChangeTaxImages =
    currentUser?.role === 'admin' ||
    (currentUser?.permissions?.canChangeTaxonomyImages !== false &&
      (hasPermission('canChangeTaxonomyImages') || hasPermission('canManageInventory')));
  const canAddProduct = currentUser?.role === 'admin' || (canManageInv && hasPermission('canAdd'));
  const canEditProduct = currentUser?.role === 'admin' || (canManageInv && hasPermission('canEdit'));
  const canDeleteProduct =
    currentUser?.role === 'admin' ||
    (typeof currentUser?.permissions?.canDeleteProduct === 'boolean'
      ? currentUser.permissions.canDeleteProduct
      : hasPermission('canDelete'));
  const canEditBuyPrice =
    currentUser?.role === 'admin' ||
    (canViewPurchaseCost && currentUser?.permissions?.canEditPurchasePrice !== false);
  const canEditWholesale =
    currentUser?.role === 'admin' || currentUser?.permissions?.canEditWholesalePrice !== false;
  const canEditRetail =
    currentUser?.role === 'admin' || currentUser?.permissions?.canEditRetailPrice !== false;
  const canPrintDoc = currentUser?.role === 'admin' || hasPermission('canPrint');

  const [searchTerm, setSearchTerm] = useState('');
  const [groupFilter, setGroupFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [brandFilter, setBrandFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'archived'>('all');
  const [class1Filter, setClass1Filter] = useState('all');
  const [class2Filter, setClass2Filter] = useState('all');
  const [warehouseFilter, setWarehouseFilter] = useState('all');
  const [stockHealthFilter, setStockHealthFilter] = useState<'all' | 'low' | 'ok' | 'inactive'>('all');
  const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [productModalError, setProductModalError] = useState<string | null>(null);
  const [transferModalError, setTransferModalError] = useState<string | null>(null);
  const [adjustModalError, setAdjustModalError] = useState<string | null>(null);
  const [damageModalError, setDamageModalError] = useState<string | null>(null);
  const [isSavingProduct, setIsSavingProduct] = useState(false);
  const [isSubmittingTransfer, setIsSubmittingTransfer] = useState(false);
  const [isSubmittingAdjust, setIsSubmittingAdjust] = useState(false);
  const [isSubmittingDamage, setIsSubmittingDamage] = useState(false);
  const [isSavingWh, setIsSavingWh] = useState(false);
  const [isAddingGroup, setIsAddingGroup] = useState(false);
  const [isAddingCategory, setIsAddingCategory] = useState(false);
  const [printData, setPrintData] = useState<PrintData | null>(null);

  // Warehouses Management & Confirm Dialog State
  const [isWarehouseModalOpen, setIsWarehouseModalOpen] = useState(false);
  const [editingWarehouse, setEditingWarehouse] = useState<Warehouse | null>(null);
  const [whModalError, setWhModalError] = useState<string | null>(null);
  const [whForm, setWhForm] = useState<{
    name: string;
    code: string;
    location: string;
    managerName: string;
    phone: string;
    isDefault: boolean;
  }>({
    name: '',
    code: '',
    location: '',
    managerName: '',
    phone: '',
    isDefault: false,
  });

  // Movements Filter State
  const [movementSearch, setMovementSearch] = useState('');
  const [movementTypeFilter, setMovementTypeFilter] = useState('all');
  const [movementWhFilter, setMovementWhFilter] = useState('all');

  const [confirmState, setConfirmState] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    variant: 'danger' | 'warning' | 'info' | 'success';
    onConfirm: () => Promise<void> | void;
  } | null>(null);

  // Groups & Categories Management State (Level 1: Department / productGroups, Level 2: Group / categories)
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupDesc, setNewGroupDesc] = useState('');
  const [newGroupImage, setNewGroupImage] = useState('');
  const [editingGroup, setEditingGroup] = useState<ProductGroup | null>(null);
  const [editGroupName, setEditGroupName] = useState('');
  const [editGroupDesc, setEditGroupDesc] = useState('');
  const [editGroupImage, setEditGroupImage] = useState('');
  const [editGroupClearImage, setEditGroupClearImage] = useState(false);
  const [isSavingGroup, setIsSavingGroup] = useState(false);
  const [groupSearch, setGroupSearch] = useState('');
  const [selectedCategoryGroupFilter, setSelectedCategoryGroupFilter] = useState('all');

  const [newCategoryGroupId, setNewCategoryGroupId] = useState('');
  const [newCategoryName, setNewCategoryName] = useState('');
  const [newCategoryDesc, setNewCategoryDesc] = useState('');
  const [newCategoryImage, setNewCategoryImage] = useState('');
  const [editingCategory, setEditingCategory] = useState<ProductCategory | null>(null);
  const [editCatName, setEditCatName] = useState('');
  const [editCatGroupId, setEditCatGroupId] = useState('');
  const [editCatDesc, setEditCatDesc] = useState('');
  const [editCatImage, setEditCatImage] = useState('');
  const [editCatClearImage, setEditCatClearImage] = useState(false);
  const [isSavingCatEdit, setIsSavingCatEdit] = useState(false);
  const [renamingCategory, setRenamingCategory] = useState<{ id: string; currentName: string } | null>(null);
  const [renameTargetValue, setRenameTargetValue] = useState('');
  const [isRenamingCat, setIsRenamingCat] = useState(false);

  // Units Catalog State
  const [newUnitName, setNewUnitName] = useState('');
  const [newUnitCode, setNewUnitCode] = useState('');
  const [newUnitNotes, setNewUnitNotes] = useState('');
  const [isSavingUnits, setIsSavingUnits] = useState(false);
  const [editingUnit, setEditingUnit] = useState<UnitCatalogItem | null>(null);
  const [editUnitName, setEditUnitName] = useState('');
  const [editUnitCode, setEditUnitCode] = useState('');
  const [editUnitNotes, setEditUnitNotes] = useState('');
  const [isSavingUnitEdit, setIsSavingUnitEdit] = useState(false);

  // Modals state
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [previewProduct, setPreviewProduct] = useState<Product | null>(null);
  const [cachedProductMedia, setCachedProductMedia] = useState<Record<string, string>>({});
  const [lightboxImage, setLightboxImage] = useState<{ src: string; title: string } | null>(null);
  const [cropModalOpen, setCropModalOpen] = useState(false);
  const [cropSourceUrl, setCropSourceUrl] = useState<string | null>(null);
  const [isProductImgDragOver, setIsProductImgDragOver] = useState(false);
  const [isProductFormDirty, setIsProductFormDirty] = useState(false);
  const [savedProductDoc, setSavedProductDoc] = useState<{ meta: SavedDocumentMeta; product: Product } | null>(null);
  const [modalNoticeBanner, setModalNoticeBanner] = useState<string | null>(null);
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);
  const [codeAutoGenerated, setCodeAutoGenerated] = useState<boolean>(true);
  const [codeLockedOnEdit, setCodeLockedOnEdit] = useState<boolean>(true);

  useRegisterUnsavedChanges('inventory-product-modal', isAddModalOpen && isProductFormDirty, t('نموذج الصنف'));

  const [isTransferModalOpen, setIsTransferModalOpen] = useState(false);
  const [transferGroupFilter, setTransferGroupFilter] = useState('');
  const [transferCatFilter, setTransferCatFilter] = useState('');
  const [transferProdId, setTransferProdId] = useState('');
  const [fromWhId, setFromWhId] = useState('');
  const [toWhId, setToWhId] = useState('');
  const [transferQty, setTransferQty] = useState<number | ''>('');
  const [transferNotes, setTransferNotes] = useState('');
  const [savedTransferDoc, setSavedTransferDoc] = useState<{ meta: SavedDocumentMeta; printData: PrintData } | null>(null);

  const [isAdjustModalOpen, setIsAdjustModalOpen] = useState(false);
  const [adjustGroupFilter, setAdjustGroupFilter] = useState('');
  const [adjustCatFilter, setAdjustCatFilter] = useState('');
  const [adjustProdId, setAdjustProdId] = useState('');
  const [adjustWhId, setAdjustWhId] = useState('');
  const [adjustNewQty, setAdjustNewQty] = useState<number | ''>('');
  const [adjustReason, setAdjustReason] = useState('');
  const [savedAdjustDoc, setSavedAdjustDoc] = useState<{ meta: SavedDocumentMeta; printData: PrintData } | null>(null);

  const [isDamageModalOpen, setIsDamageModalOpen] = useState(false);
  const [damageGroupFilter, setDamageGroupFilter] = useState('');
  const [damageCatFilter, setDamageCatFilter] = useState('');
  const [damageProdId, setDamageProdId] = useState('');
  const [damageWhId, setDamageWhId] = useState('');
  const [damageQty, setDamageQty] = useState<number | ''>('');
  const [damageReason, setDamageReason] = useState('');
  const [savedDamageDoc, setSavedDamageDoc] = useState<{ meta: SavedDocumentMeta; printData: PrintData } | null>(null);
  const [unifiedProductModal, setUnifiedProductModal] = useState<{ isOpen: boolean; editProduct: Product | null }>({
    isOpen: false,
    editProduct: null,
  });

  // Product form
  const [formData, setFormData] = useState<{
    code: string;
    barcode: string;
    name: string;
    brandId: string;
    brand: string;
    shortDescription: string;
    status: 'active' | 'archived';
    groupId: string;
    groupName: string;
    categoryId: string;
    category: string;
    class1?: string;
    class2?: string;
    unitId: string;
    baseUnit: string;
    units: ProductUnit[];
    wholesaleTiers: WholesalePriceTier[];
    size?: string;
    color?: string;
    purchasePrice: number | '';
    sellingPrice: number | '';
    wholesaleSellingPrice: number | '';
    retailSellingPrice: number | '';
    wholesaleVisible: boolean;
    retailVisible: boolean;
    minStockLevel: number | '';
    reorderLevel: number | '';
    notes: string;
    image?: string;
    clearImage?: boolean;
    initialStockPerWarehouse: Record<string, number>;
  }>({
    code: '',
    barcode: '',
    name: '',
    brandId: '',
    brand: '',
    shortDescription: '',
    status: 'active',
    groupId: '',
    groupName: '',
    categoryId: '',
    category: '',
    class1: '',
    class2: '',
    unitId: '',
    baseUnit: '',
    units: [],
    wholesaleTiers: [],
    size: '',
    color: '',
    purchasePrice: '',
    sellingPrice: '',
    wholesaleSellingPrice: '',
    retailSellingPrice: '',
    wholesaleVisible: true,
    retailVisible: true,
    minStockLevel: '',
    reorderLevel: '',
    notes: '',
    image: '',
    clearImage: false,
    initialStockPerWarehouse: {},
  });

  const brandCatalogOptions = useMemo(() => {
    const raw =
      (marketingAdmin?.brands && marketingAdmin.brands.length > 0
        ? marketingAdmin.brands
        : publishedMarketing?.brands) || [];
    return raw.filter((b) => b.isActive !== false || b.id === formData.brandId);
  }, [marketingAdmin?.brands, publishedMarketing?.brands, formData.brandId]);

  useEffect(() => {
    if (isAddModalOpen && !marketingAdmin) {
      void refreshMarketingAdmin();
    }
  }, [isAddModalOpen, marketingAdmin, refreshMarketingAdmin]);

  useEffect(() => {
    if (!isAddModalOpen) {
      setDuplicateWarning(null);
      return;
    }
    const cleanCode = formData.code.trim();
    const cleanBarcode = formData.barcode.trim();
    const cleanName = formData.name.trim();
    if (!cleanCode && !cleanBarcode && cleanName.length < 3) {
      setDuplicateWarning(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await checkProductDuplicateGetApi({
          code: cleanCode || undefined,
          barcode: cleanBarcode || undefined,
          name: cleanName.length >= 3 ? cleanName : undefined,
          excludeId: editingProduct?.id,
        });
        if (cancelled) return;
        if (res.exactMatch) {
          setDuplicateWarning(
            t(
              `تنبيه تطابق مباشر: الكود أو الباركود أو الاسم مستخدم بالفعل للصنف "${res.exactMatch.name}" (${res.exactMatch.code})`,
              `Duplicate warning: code, barcode, or name already used by "${res.exactMatch.name}" (${res.exactMatch.code})`
            )
          );
        } else if (res.similarMatches && res.similarMatches.length > 0) {
          setDuplicateWarning(
            t(
              `أصناف مشابهة مسجلة: ${res.similarMatches.slice(0, 2).map((m) => `${m.name} (${m.code})`).join('، ')}`,
              `Similar products exist: ${res.similarMatches.slice(0, 2).map((m) => `${m.name} (${m.code})`).join(', ')}`
            )
          );
        } else {
          setDuplicateWarning(null);
        }
      } catch {
        if (!cancelled) setDuplicateWarning(null);
      }
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isAddModalOpen, formData.code, formData.barcode, formData.name, editingProduct?.id, t]);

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

  const modalScopedCategories = useMemo(
    () => getScopedCategoriesForGroup(categoryList, formData.groupId || 'all', false),
    [categoryList, formData.groupId]
  );

  const modalUnitOptions = useMemo(() => {
    return (productUnits || []).filter(
      (u) => u.status !== 'suspended' || (formData.unitId && u.id === formData.unitId)
    );
  }, [productUnits, formData.unitId]);

  const brandOptions = useMemo(() => {
    const vals = new Set<string>();
    products.forEach((p) => {
      const v = String(p.brand || '').trim();
      if (v) vals.add(v);
    });
    return Array.from(vals).sort((a, b) => a.localeCompare(b, 'ar')).map((v) => ({ value: v, label: v }));
  }, [products]);

  const class1Options = useMemo(() => {
    const vals = new Set<string>();
    products.forEach((p) => {
      const v = String(p.class1 || '').trim();
      if (v) vals.add(v);
    });
    return Array.from(vals).sort((a, b) => a.localeCompare(b, 'ar')).map((v) => ({ value: v, label: v }));
  }, [products]);

  const class2Options = useMemo(() => {
    const vals = new Set<string>();
    products.forEach((p) => {
      const v = String(p.class2 || '').trim();
      if (v) vals.add(v);
    });
    return Array.from(vals).sort((a, b) => a.localeCompare(b, 'ar')).map((v) => ({ value: v, label: v }));
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = searchTerm.toLowerCase();
    const scopedByGroupCat = filterProductsByGroupCategory(
      products,
      productGroups,
      categoryList,
      groupFilter,
      categoryFilter
    );
    return scopedByGroupCat.filter((p) => {
      const unitNames = (p.units || []).map((u) => u.name || '').join(' ').toLowerCase();
      const unitBarcodes = (p.units || []).map((u) => u.barcode || '').join(' ').toLowerCase();
      const matchSearch =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.code.toLowerCase().includes(q) ||
        (p.barcode || '').toLowerCase().includes(q) ||
        (p.baseUnit || '').toLowerCase().includes(q) ||
        unitNames.includes(q) ||
        unitBarcodes.includes(q) ||
        (p.brand || '').toLowerCase().includes(q) ||
        (p.shortDescription || '').toLowerCase().includes(q) ||
        (p.groupName || '').toLowerCase().includes(q) ||
        (p.category || '').toLowerCase().includes(q) ||
        (p.class1 || '').toLowerCase().includes(q) ||
        (p.class2 || '').toLowerCase().includes(q);

      if (!matchSearch) return false;
      if (brandFilter !== 'all' && String(p.brand || '').trim().toLowerCase() !== brandFilter.trim().toLowerCase()) return false;
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (class1Filter !== 'all' && String(p.class1 || '').trim().toLowerCase() !== class1Filter.trim().toLowerCase()) return false;
      if (class2Filter !== 'all' && String(p.class2 || '').trim().toLowerCase() !== class2Filter.trim().toLowerCase()) return false;

      if (stockHealthFilter === 'all') return true;
      if (stockHealthFilter === 'inactive') return p.status !== 'active';
      const qty =
        warehouseFilter === 'all'
          ? Object.values(p.stockPerWarehouse || {}).reduce((a, b) => a + b, 0)
          : Number(p.stockPerWarehouse?.[warehouseFilter] || 0);
      if (stockHealthFilter === 'low') return p.status === 'active' && qty <= p.minStockLevel;
      if (stockHealthFilter === 'ok') return p.status === 'active' && qty > p.minStockLevel;
      return true;
    });
  }, [products, productGroups, categoryList, searchTerm, groupFilter, categoryFilter, brandFilter, statusFilter, class1Filter, class2Filter, warehouseFilter, stockHealthFilter]);

  const transferScopedProducts = useMemo(
    () => filterProductsByGroupCategory(products, productGroups, categoryList, transferGroupFilter, transferCatFilter),
    [products, productGroups, categoryList, transferGroupFilter, transferCatFilter]
  );
  const adjustScopedProducts = useMemo(
    () => filterProductsByGroupCategory(products, productGroups, categoryList, adjustGroupFilter, adjustCatFilter),
    [products, productGroups, categoryList, adjustGroupFilter, adjustCatFilter]
  );
  const damageScopedProducts = useMemo(
    () => filterProductsByGroupCategory(products, productGroups, categoryList, damageGroupFilter, damageCatFilter),
    [products, productGroups, categoryList, damageGroupFilter, damageCatFilter]
  );

  const inventoryStats = useMemo(() => {
    let activeCount = 0;
    let lowCount = 0;
    let totalCostValue = 0;
    products.forEach((p) => {
      const qty =
        warehouseFilter === 'all'
          ? Object.values(p.stockPerWarehouse || {}).reduce((a, b) => a + b, 0)
          : Number(p.stockPerWarehouse?.[warehouseFilter] || 0);
      totalCostValue += qty * p.purchasePrice;
      if (p.status === 'active') {
        activeCount += 1;
        if (qty <= p.minStockLevel) lowCount += 1;
      }
    });
    return { activeCount, lowCount, totalCostValue, warehouseCount: warehouses.length };
  }, [products, warehouses, warehouseFilter]);

  React.useEffect(() => {
    if (initialTab === 'transfers') {
      setIsTransferModalOpen(true);
    } else if (initialTab === 'adjustments') {
      setIsAdjustModalOpen(true);
    } else if (initialTab === 'damaged') {
      setIsDamageModalOpen(true);
    }
  }, [initialTab]);

  const generateAutoCode = () =>
    generateClientUniqueProductCode(products, {
      offlineDeviceId: typeof navigator !== 'undefined' && navigator.onLine === false ? getOrCreatePersistentDeviceId() : undefined,
    });

  const resetBlankProductForm = (preserveClassification = false, nextCodeOverride?: string) => {
    setDuplicateWarning(null);
    setCodeAutoGenerated(true);
    setCodeLockedOnEdit(true);
    setFormData((prev) => ({
      code: nextCodeOverride ?? generateAutoCode(),
      barcode: '',
      name: '',
      brandId: preserveClassification ? prev.brandId : '',
      brand: preserveClassification ? prev.brand : '',
      shortDescription: '',
      status: 'active',
      groupId: preserveClassification ? prev.groupId : '',
      groupName: preserveClassification ? prev.groupName : '',
      categoryId: preserveClassification ? prev.categoryId : '',
      category: preserveClassification ? prev.category : '',
      class1: '',
      class2: '',
      unitId: preserveClassification ? prev.unitId : '',
      baseUnit: preserveClassification ? prev.baseUnit : '',
      units: [],
      wholesaleTiers: [],
      size: '',
      color: '',
      purchasePrice: '',
      sellingPrice: '',
      wholesaleSellingPrice: '',
      retailSellingPrice: '',
      wholesaleVisible: true,
      retailVisible: true,
      minStockLevel: '',
      reorderLevel: '',
      notes: '',
      image: '',
      clearImage: false,
      initialStockPerWarehouse: {},
    }));
  };

  const handleOpenAdd = () => {
    setUnifiedProductModal({ isOpen: true, editProduct: null });
  };

  const handleOpenEdit = (p: Product) => {
    setUnifiedProductModal({ isOpen: true, editProduct: p });
  };

  const openAdvancedEdit = (p: Product) => {
    const matchedCat = categoryList.find(
      (c) => (p.categoryId && c.id === p.categoryId) || (p.category && c.name === p.category && (!p.groupId || (c.groupId || '') === p.groupId))
    );
    const resolvedGroupId = p.groupId || matchedCat?.groupId || '';
    const resolvedGroupName =
      p.groupName ||
      productGroups.find((g) => g.id === resolvedGroupId)?.name ||
      matchedCat?.groupName ||
      '';
    const matchedUnit = (productUnits || []).find(
      (u) => (p.unitId && u.id === p.unitId) || normalizeArabicSearchText(u.name) === normalizeArabicSearchText(p.baseUnit)
    );
    const matchedBrand = brandCatalogOptions.find(
      (b) => (p.brandId && b.id === p.brandId) || (p.brand && normalizeArabicSearchText(b.name) === normalizeArabicSearchText(p.brand))
    );
    setCodeAutoGenerated(false);
    setCodeLockedOnEdit(true);
    setFormData({
      code: p.code,
      barcode: p.barcode || '',
      name: p.name,
      brandId: p.brandId || matchedBrand?.id || '',
      brand: matchedBrand?.name || p.brand || '',
      shortDescription: p.shortDescription || '',
      status: p.status || 'active',
      groupId: resolvedGroupId,
      groupName: resolvedGroupName,
      categoryId: p.categoryId || matchedCat?.id || '',
      category: p.category || matchedCat?.name || '',
      class1: p.class1 || '',
      class2: p.class2 || '',
      unitId: p.unitId || matchedUnit?.id || '',
      baseUnit: matchedUnit?.name || p.baseUnit,
      units: Array.isArray(p.units) ? p.units.map((u) => ({ ...u })) : [],
      wholesaleTiers: Array.isArray(p.wholesaleTiers) ? p.wholesaleTiers.map((wt) => ({ ...wt })) : [],
      size: p.size || '',
      color: p.color || '',
      purchasePrice: p.purchasePrice,
      sellingPrice: p.sellingPrice,
      wholesaleSellingPrice:
        p.wholesaleSellingPrice !== undefined && p.wholesaleSellingPrice !== null
          ? p.wholesaleSellingPrice
          : '',
      retailSellingPrice:
        p.retailSellingPrice !== undefined && p.retailSellingPrice !== null
          ? p.retailSellingPrice
          : '',
      wholesaleVisible: p.wholesaleVisible !== false,
      retailVisible: p.retailVisible !== false,
      minStockLevel: p.minStockLevel,
      reorderLevel: p.reorderLevel !== undefined ? p.reorderLevel : '',
      notes: p.notes || '',
      image: resolveProductMediaUrl(p, cachedProductMedia) || '',
      clearImage: false,
      initialStockPerWarehouse: p.stockPerWarehouse,
    });
    setDuplicateWarning(null);
    setProductModalError(null);
    setModalNoticeBanner(null);
    setEditingProduct(p);
    setSavedProductDoc({
      meta: {
        docNumber: p.code,
        statusLabel: p.status === 'active' ? t('نشط', 'Active') : t('غير نشط', 'Inactive'),
        isDraft: false,
      },
      product: p,
    });
    setIsProductFormDirty(false);
    setIsAddModalOpen(true);
  };

  const updateProductField = (updater: (prev: typeof formData) => typeof formData) => {
    setFormData(updater);
    setIsProductFormDirty(true);
  };

  const handleSelectProductImageFile = async (file?: File | null, openCropAfter = false) => {
    if (!file) return;
    setProductModalError(null);
    if (!isSupportedImageFile(file)) {
      setProductModalError(t('صيغة الصورة غير مدعومة. الصيغ المسموحة هي JPG و PNG و WebP فقط.'));
      return;
    }
    try {
      const dataUrl = await compressImageFileToDataUrl(file, 960, 0.86, 'image/webp');
      if (openCropAfter) {
        setCropSourceUrl(dataUrl);
        setCropModalOpen(true);
      } else {
        updateProductField((prev) => ({ ...prev, image: dataUrl, clearImage: false }));
      }
    } catch (err: any) {
      setProductModalError(err?.message ? t(err.message) : t('تعذر معالجة صورة الصنف', 'Could not process product image'));
    }
  };

  const openAddRef = useRef(handleOpenAdd);
  openAddRef.current = handleOpenAdd;

  useEffect(() => {
    if (canAddProduct && consumePendingAction('action:add_product')) {
      openAddRef.current();
    }
    if (canManageInv && consumePendingAction('action:new_damaged_stock')) {
      setDamageModalError(null);
      setSavedDamageDoc(null);
      setIsDamageModalOpen(true);
    }
    const u1 = registerHandler('action:add_product', () => {
      if (canAddProduct) openAddRef.current();
    });
    const u2 = registerHandler('action:new_damaged_stock', () => {
      if (!canManageInv) return;
      setDamageModalError(null);
      setSavedDamageDoc(null);
      setIsDamageModalOpen(true);
    });
    return () => {
      u1();
      u2();
    };
  }, [consumePendingAction, registerHandler, canAddProduct, canManageInv]);

  const submitProductSave = async (keepOpenForAnother = false) => {
    if (isSavingProduct) return;
    if (editingProduct ? !canEditProduct : !canAddProduct) {
      setProductModalError(t('ليس لديك صلاحية حفظ بيانات الأصناف', 'You do not have permission to save product records'));
      return;
    }
    setProductModalError(null);
    setModalNoticeBanner(null);
    const cleanName = formData.name.trim();
    const cleanCode = formData.code.trim();
    const cleanBarcode = formData.barcode.trim();
    const cleanBaseUnit = formData.baseUnit.trim();

    if (!cleanName) {
      setProductModalError(t('يرجى إدخال اسم الصنف', 'Please enter the product name'));
      return;
    }
    if (!cleanCode) {
      setProductModalError(t('يرجى إدخال كود الصنف', 'Please enter the product code'));
      return;
    }
    if (!cleanBaseUnit) {
      setProductModalError(t('يرجى اختيار أو إدخال وحدة الصنف', 'Please select or enter the product unit'));
      return;
    }

    const dupCodeProd = products.find(
      (p) => (!editingProduct || p.id !== editingProduct.id) && p.code.trim().toLowerCase() === cleanCode.toLowerCase()
    );
    if (dupCodeProd) {
      setProductModalError(`${t('كود الصنف مستخدم مسبقًا في صنف آخر:', 'Product code already exists on:')} (${dupCodeProd.name})`);
      return;
    }
    if (cleanBarcode) {
      const dupBcProd = products.find(
        (p) => (!editingProduct || p.id !== editingProduct.id) && String(p.barcode || '').trim().toLowerCase() === cleanBarcode.toLowerCase()
      );
      if (dupBcProd) {
        setProductModalError(`${t('الباركود مستخدم مسبقًا في صنف آخر:', 'Barcode already exists on:')} (${dupBcProd.name})`);
        return;
      }
    }

    const purchasePriceVal = canViewPurchaseCost ? Number(formData.purchasePrice || 0) : Number(editingProduct?.purchasePrice || 0);
    const sellingPriceVal = Number(formData.sellingPrice || 0);
    const wholesalePriceVal =
      formData.wholesaleSellingPrice !== ''
        ? Math.max(0, Number(formData.wholesaleSellingPrice))
        : undefined;
    const retailPriceVal =
      formData.retailSellingPrice !== ''
        ? Math.max(0, Number(formData.retailSellingPrice))
        : undefined;
    const minStockVal = Number(formData.minStockLevel || 0);
    const reorderLevelVal = formData.reorderLevel !== '' ? Number(formData.reorderLevel) : undefined;
    if (purchasePriceVal < 0 || sellingPriceVal < 0) {
      setProductModalError(t('لا يمكن أن تكون أسعار الشراء أو البيع سالبة', 'Purchase or selling prices cannot be negative'));
      return;
    }

    const cleanedUnits: ProductUnit[] = (formData.units || [])
      .filter((u) => String(u.name || '').trim())
      .map((u, idx) => ({
        id: u.id || `PU-${Date.now()}-${idx + 1}`,
        name: String(u.name || '').trim(),
        conversionFactor: Math.max(0.001, Number(u.conversionFactor || 1)),
        barcode: String(u.barcode || '').trim(),
        purchasePrice: canViewPurchaseCost ? Math.max(0, Number(u.purchasePrice ?? 0)) : Math.max(0, Number(editingProduct?.units?.[idx]?.purchasePrice ?? 0)),
        sellingPrice: Math.max(0, Number(u.sellingPrice ?? 0)),
      }));

    const cleanedWholesaleTiers: WholesalePriceTier[] = (formData.wholesaleTiers || [])
      .filter((wt) => String(wt.name || '').trim() || Number(wt.price || 0) > 0)
      .map((wt, idx) => ({
        id: wt.id || `WT-${Date.now()}-${idx + 1}`,
        name: String(wt.name || `شريحة ${idx + 1}`).trim(),
        minQty: Math.max(1, Number(wt.minQty || 1)),
        unitName: String(wt.unitName || cleanBaseUnit).trim(),
        price: Math.max(0, Number(wt.price || 0)),
      }));

    setIsSavingProduct(true);

    try {
      let savedProductRecord: Product | null = null;
      const wasEditing = Boolean(editingProduct);
      if (editingProduct) {
        const nextImg = formData.image?.startsWith('data:') ? formData.image : undefined;
        await updateProduct(editingProduct.id, {
          name: cleanName,
          code: codeLockedOnEdit ? editingProduct.code : cleanCode,
          preserveCode: codeLockedOnEdit,
          barcode: cleanBarcode,
          brandId: formData.brandId || undefined,
          brand: formData.brand.trim(),
          shortDescription: formData.shortDescription.trim(),
          status: formData.status,
          groupId: formData.groupId || undefined,
          groupName: formData.groupName || undefined,
          categoryId: formData.categoryId || undefined,
          category: formData.category.trim(),
          class1: formData.class1?.trim() || undefined,
          class2: formData.class2?.trim() || undefined,
          unitId: formData.unitId || undefined,
          baseUnit: cleanBaseUnit,
          units: cleanedUnits,
          wholesaleTiers: cleanedWholesaleTiers,
          size: formData.size?.trim() || undefined,
          color: formData.color?.trim() || undefined,
          purchasePrice: purchasePriceVal,
          sellingPrice: sellingPriceVal,
          wholesaleSellingPrice: wholesalePriceVal,
          retailSellingPrice: retailPriceVal,
          wholesaleVisible: formData.wholesaleVisible,
          retailVisible: formData.retailVisible,
          minStockLevel: minStockVal,
          reorderLevel: reorderLevelVal,
          notes: formData.notes.trim(),
          ...(formData.clearImage ? { image: '', clearImage: true } : nextImg ? { image: nextImg, clearImage: false } : {}),
        });
        savedProductRecord = {
          ...editingProduct,
          name: cleanName,
          code: codeLockedOnEdit ? editingProduct.code : cleanCode,
          barcode: cleanBarcode,
          brandId: formData.brandId || undefined,
          brand: formData.brand.trim(),
          shortDescription: formData.shortDescription.trim(),
          status: formData.status,
          groupId: formData.groupId || undefined,
          groupName: formData.groupName || undefined,
          categoryId: formData.categoryId || undefined,
          category: formData.category.trim(),
          class1: formData.class1?.trim() || undefined,
          class2: formData.class2?.trim() || undefined,
          unitId: formData.unitId || undefined,
          baseUnit: cleanBaseUnit,
          units: cleanedUnits,
          wholesaleTiers: cleanedWholesaleTiers,
          size: formData.size?.trim() || undefined,
          color: formData.color?.trim() || undefined,
          purchasePrice: purchasePriceVal,
          sellingPrice: sellingPriceVal,
          wholesaleSellingPrice: wholesalePriceVal,
          retailSellingPrice: retailPriceVal,
          wholesaleVisible: formData.wholesaleVisible,
          retailVisible: formData.retailVisible,
          minStockLevel: minStockVal,
          reorderLevel: reorderLevelVal,
          notes: formData.notes.trim(),
        };
      } else {
        savedProductRecord = await addProduct({
          code: cleanCode,
          codeAutoGenerated,
          barcode: cleanBarcode,
          name: cleanName,
          brandId: formData.brandId || undefined,
          brand: formData.brand.trim() || undefined,
          shortDescription: formData.shortDescription.trim() || undefined,
          groupId: formData.groupId || undefined,
          groupName: formData.groupName || undefined,
          categoryId: formData.categoryId || undefined,
          category: formData.category.trim(),
          class1: formData.class1?.trim() || undefined,
          class2: formData.class2?.trim() || undefined,
          unitId: formData.unitId || undefined,
          baseUnit: cleanBaseUnit,
          units: cleanedUnits,
          wholesaleTiers: cleanedWholesaleTiers,
          size: formData.size?.trim() || undefined,
          color: formData.color?.trim() || undefined,
          purchasePrice: purchasePriceVal,
          sellingPrice: sellingPriceVal,
          wholesaleSellingPrice: wholesalePriceVal,
          retailSellingPrice: retailPriceVal,
          wholesaleVisible: formData.wholesaleVisible,
          retailVisible: formData.retailVisible,
          minStockLevel: minStockVal,
          reorderLevel: reorderLevelVal,
          stockPerWarehouse: formData.initialStockPerWarehouse,
          status: formData.status,
          notes: formData.notes.trim(),
          image: formData.image && !formData.clearImage ? formData.image : undefined,
        });
      }

      setIsProductFormDirty(false);
      if (keepOpenForAnother && !wasEditing) {
        const nextProductsPool = savedProductRecord ? [savedProductRecord, ...products] : products;
        resetBlankProductForm(true, generateClientUniqueProductCode(nextProductsPool));
        setEditingProduct(null);
        setSavedProductDoc(null);
        setModalNoticeBanner(`${t('تم حفظ الصنف بنجاح:', 'Product saved successfully:')} (${cleanName})`);
      } else if (savedProductRecord) {
        setEditingProduct(savedProductRecord);
        setSavedProductDoc({
          meta: {
            docNumber: savedProductRecord.code || cleanCode,
            statusLabel: wasEditing ? t('تم تحديث الصنف', 'Updated') : t('تم حفظ الصنف', 'Saved'),
            isDraft: false,
          },
          product: savedProductRecord,
        });
        setStatusBanner({
          type: 'success',
          text: wasEditing
            ? t('تم تحديث بيانات الصنف بنجاح.', 'Product updated successfully.')
            : t('تمت إضافة الصنف للمخزن بنجاح.', 'Product added to inventory successfully.'),
        });
      }
    } catch (err: any) {
      setProductModalError(err.message ? t(err.message) : t('حدث خطأ أثناء حفظ الصنف', 'Error saving product'));
    } finally {
      setIsSavingProduct(false);
    }
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitProductSave(false);
  };

  const resetTransferModal = () => {
    setTransferProdId('');
    setTransferQty('');
    setTransferNotes('');
    setTransferModalError(null);
    setSavedTransferDoc(null);
  };

  const submitTransfer = async () => {
    if (isSubmittingTransfer || savedTransferDoc) return;
    if (!canManageInv) {
      setTransferModalError(t('ليس لديك صلاحية تنفيذ التحويل المخزني', 'You do not have permission to execute stock transfers'));
      return;
    }
    setTransferModalError(null);
    if (!transferProdId) {
      setTransferModalError(t('يرجى البحث واختيار الصنف المطلوب تحويله.', 'Please search and select the product to transfer.'));
      return;
    }
    if (!fromWhId || !toWhId) {
      setTransferModalError(t('يرجى تحديد المستودع المحول منه والمستودع المحول إليه.', 'Please select source and target warehouses.'));
      return;
    }
    if (fromWhId === toWhId) {
      setTransferModalError(t('يجب اختيار مستودعين مختلفين للتحويل.', 'Please select different source and target warehouses.'));
      return;
    }
    const qtyVal = Number(transferQty || 0);
    if (!Number.isFinite(qtyVal) || qtyVal <= 0) {
      setTransferModalError(t('يرجى إدخال كمية محولة أكبر من صفر.', 'Please enter a transfer quantity greater than zero.'));
      return;
    }
    setIsSubmittingTransfer(true);
    try {
      const res = await transferStock(transferProdId, fromWhId, toWhId, qtyVal, transferNotes || 'تحويل داخلي');
      if (!res.success) {
        setTransferModalError(res.error ? t(res.error) : t('فشل التحويل المخزني', 'Stock transfer failed'));
      } else {
        const prod = products.find((p) => p.id === transferProdId);
        const fromWh = warehouses.find((w) => w.id === fromWhId);
        const toWh = warehouses.find((w) => w.id === toWhId);
        const noteSnapshot = transferNotes.trim();
        const docNum = `TRF-${Date.now().toString().slice(-6)}`;
        setStatusBanner({ type: 'success', text: t('تم تنفيذ التحويل المخزني بنجاح.', 'Stock transfer executed successfully.') });
        if (prod) {
          setSavedTransferDoc({
            meta: {
              docNumber: docNum,
              statusLabel: t('تم تنفيذ التحويل', 'Transfer Executed'),
              isDraft: false,
            },
            printData: {
              title: t('إيصال تحويل مخزني بين المستودعات', 'Inter-Warehouse Stock Transfer Voucher'),
              docNumber: docNum,
              docType: t('سند تحويل مخزني', 'Stock Transfer Voucher'),
              date: new Date().toISOString().split('T')[0],
              partyName: `${fromWh ? t(fromWh.name) : ''} ${isRtl ? '←' : '→'} ${toWh ? t(toWh.name) : ''}`,
              warehouseName: fromWh ? t(fromWh.name) : '',
              tableHeaders: [t('م', '#'), t('الصنف', 'Product'), t('الوحدة', 'Unit'), t('الكمية المحولة', 'Transferred Qty'), t('سعر التكلفة', 'Cost'), t('ملاحظة', 'Note'), t('الإجمالي', 'Qty')],
              items: [{
                name: prod.name,
                unit: t(prod.baseUnit),
                quantity: qtyVal,
                price: Number(prod.purchasePrice || 0),
                total: qtyVal,
              }],
              grandTotal: qtyVal,
              notes: noteSnapshot || undefined,
            },
          });
        }
      }
    } catch (err: any) {
      setTransferModalError(err?.message ? t(err.message) : t('فشل التحويل المخزني', 'Stock transfer failed'));
    } finally {
      setIsSubmittingTransfer(false);
    }
  };

  const handleExecuteTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitTransfer();
  };

  const resetAdjustModal = () => {
    setAdjustProdId('');
    setAdjustNewQty('');
    setAdjustReason('');
    setAdjustModalError(null);
    setSavedAdjustDoc(null);
  };

  const submitAdjust = async () => {
    if (isSubmittingAdjust || savedAdjustDoc) return;
    if (!canManageInv) {
      setAdjustModalError(t('ليس لديك صلاحية تنفيذ التسوية الجردية', 'You do not have permission to execute stock adjustments'));
      return;
    }
    setAdjustModalError(null);
    if (!adjustProdId) {
      setAdjustModalError(t('يرجى اختيار الصنف المطلوب تسويته.', 'Please select the product to adjust.'));
      return;
    }
    if (!adjustWhId) {
      setAdjustModalError(t('يرجى اختيار المستودع.', 'Please select the warehouse.'));
      return;
    }
    if (adjustNewQty === '' || Number(adjustNewQty) < 0) {
      setAdjustModalError(t('يرجى إدخال الرصيد الفعلي الجديد بعد الجرد.', 'Please enter the new actual counted balance.'));
      return;
    }
    setIsSubmittingAdjust(true);
    try {
      const nextQtyVal = Number(adjustNewQty);
      const reasonSnapshot = adjustReason.trim();
      const prod = products.find((p) => p.id === adjustProdId);
      const wh = warehouses.find((w) => w.id === adjustWhId);
      const prevQty = Number(prod?.stockPerWarehouse?.[adjustWhId] || 0);
      await adjustStock(adjustProdId, adjustWhId, nextQtyVal, reasonSnapshot);
      const docNum = `ADJ-${Date.now().toString().slice(-6)}`;
      setStatusBanner({ type: 'success', text: t('تم اعتماد التسوية الجردية للمخزون بنجاح.', 'Stock adjustment approved successfully.') });
      if (prod) {
        setSavedAdjustDoc({
          meta: {
            docNumber: docNum,
            statusLabel: t('تمت التسوية الجردية', 'Adjustment Saved'),
            isDraft: false,
          },
          printData: {
            title: t('إذن تسوية جردية للمخزون', 'Stock Adjustment Voucher'),
            docNumber: docNum,
            docType: t('سند تسوية مخزنية', 'Stock Adjustment'),
            date: new Date().toISOString().split('T')[0],
            partyName: wh ? t(wh.name) : '',
            warehouseName: wh ? t(wh.name) : '',
            tableHeaders: [t('م', '#'), t('الصنف', 'Product'), t('الوحدة', 'Unit'), t('الرصيد الجديد', 'New Stock'), t('الرصيد السابق', 'Previous Stock'), t('السبب', 'Reason'), t('الفرق', 'Variance')],
            items: [{
              name: prod.name,
              unit: t(prod.baseUnit),
              quantity: nextQtyVal,
              price: prevQty,
              total: Number((nextQtyVal - prevQty).toFixed(4)),
            }],
            grandTotal: nextQtyVal,
            notes: reasonSnapshot || undefined,
          },
        });
      }
    } catch (err: any) {
      setAdjustModalError(err?.message ? t(err.message) : t('تعذر اعتماد التسوية الجردية', 'Unable to approve stock adjustment'));
    } finally {
      setIsSubmittingAdjust(false);
    }
  };

  const handleExecuteAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitAdjust();
  };

  const resetDamageModal = () => {
    setDamageProdId('');
    setDamageQty('');
    setDamageReason('');
    setDamageModalError(null);
    setSavedDamageDoc(null);
  };

  const submitDamage = async () => {
    if (isSubmittingDamage || savedDamageDoc) return;
    if (!canManageInv) {
      setDamageModalError(t('ليس لديك صلاحية تسجيل التالف', 'You do not have permission to record damaged goods'));
      return;
    }
    setDamageModalError(null);
    if (!damageProdId) {
      setDamageModalError(t('يرجى اختيار الصنف التالف.', 'Please select the damaged product.'));
      return;
    }
    if (!damageWhId) {
      setDamageModalError(t('يرجى اختيار المستودع.', 'Please select the warehouse.'));
      return;
    }
    const qtyVal = Number(damageQty || 0);
    if (qtyVal <= 0) {
      setDamageModalError(t('يرجى إدخال الكمية التالفة أكبر من صفر.', 'Please enter a damaged quantity greater than zero.'));
      return;
    }
    setIsSubmittingDamage(true);
    try {
      const reasonSnapshot = damageReason.trim();
      const prod = products.find((p) => p.id === damageProdId);
      const wh = warehouses.find((w) => w.id === damageWhId);
      await recordDamagedStock(damageProdId, damageWhId, qtyVal, reasonSnapshot);
      const docNum = `DMG-${Date.now().toString().slice(-6)}`;
      setStatusBanner({ type: 'success', text: t('تم تسجيل وخصم التالف من المخزون بنجاح.', 'Damaged goods recorded and deducted successfully.') });
      if (prod) {
        const unitCost = Number(prod.purchasePrice || 0);
        setSavedDamageDoc({
          meta: {
            docNumber: docNum,
            statusLabel: t('تم إثبات وخصم التالف', 'Damaged Recorded'),
            isDraft: false,
          },
          printData: {
            title: t('محضر إثبات وخصم بضاعة تالفة', 'Damaged Goods Deduction Voucher'),
            docNumber: docNum,
            docType: t('محضر تالف', 'Damaged Stock Voucher'),
            date: new Date().toISOString().split('T')[0],
            partyName: wh ? t(wh.name) : '',
            warehouseName: wh ? t(wh.name) : '',
            items: [{
              name: prod.name,
              unit: t(prod.baseUnit),
              quantity: qtyVal,
              price: unitCost,
              total: qtyVal * unitCost,
            }],
            grandTotal: qtyVal * unitCost,
            notes: reasonSnapshot || undefined,
          },
        });
      }
    } catch (err: any) {
      setDamageModalError(err?.message ? t(err.message) : t('تعذر تسجيل البضاعة التالفة', 'Unable to record damaged goods'));
    } finally {
      setIsSubmittingDamage(false);
    }
  };

  const handleExecuteDamage = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitDamage();
  };

  const handleExportExcel = () => {
    const headers = [
      t('كود الصنف', 'Item Code'),
      t('الباركود', 'Barcode'),
      t('اسم الصنف', 'Product Name'),
      t('المجموعة', 'Group'),
      t('التصنيف', 'Category'),
      t('التصنيف 1', 'Class 1'),
      t('التصنيف 2', 'Class 2'),
      t('الوحدة', 'Unit'),
      t('سعر شراء الوحدة', 'Unit Purchase Price'),
      t('سعر بيع الوحدة', 'Unit Selling Price'),
      t('إجمالي الرصيد', 'Total Stock'),
      t('قيمة المخزون', 'Stock Value'),
    ];
    const rows = filteredProducts.map(p => {
      const totalQty = Object.values(p.stockPerWarehouse).reduce((a, b) => a + b, 0);
      return [
        p.code,
        p.barcode,
        p.name,
        p.groupName || '',
        p.category ? t(p.category) : '',
        p.class1 || '',
        p.class2 || '',
        t(p.baseUnit),
        p.purchasePrice,
        p.sellingPrice,
        totalQty,
        totalQty * p.purchasePrice,
      ];
    });
    exportToExcel(`${t('مخزون_تجارتي_ستور', 'Tejarty_Store_Inventory')}_${new Date().toISOString().split('T')[0]}`, headers, rows);
  };

  const handlePrintProductsList = () => {
    const activeWhObj = warehouseFilter === 'all' ? null : warehouses.find((w) => w.id === warehouseFilter);
    let totalCost = 0;
    const rows = filteredProducts.map((p) => {
      const qty =
        warehouseFilter === 'all'
          ? Object.values(p.stockPerWarehouse || {}).reduce((a, b) => a + b, 0)
          : Number(p.stockPerWarehouse?.[warehouseFilter] || 0);
      const val = qty * Number(p.purchasePrice || 0);
      totalCost += val;
      return {
        name: `${p.code ? `${p.code} - ` : ''}${p.name}`,
        unit: t(p.baseUnit),
        quantity: qty,
        price: Number(p.sellingPrice || 0),
        total: val,
      };
    });
    setPrintData({
      title: t('تقرير قائمة الأصناف وأرصدة المخازن', 'Products & Warehouse Stock Report'),
      docNumber: `INV-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`,
      docType: t('تقرير أرصدة مخزنية', 'Inventory Stock Report'),
      date: new Date().toISOString().split('T')[0],
      partyName: activeWhObj ? t(activeWhObj.name) : t('كل المستودعات', 'All Warehouses'),
      warehouseName: activeWhObj ? t(activeWhObj.name) : t('كل المستودعات', 'All Warehouses'),
      tableHeaders: [t('م', '#'), t('الصنف', 'Product'), t('الوحدة', 'Unit'), t('الرصيد', 'Stock'), t('سعر البيع', 'Sell Price'), t('ملاحظة', '-'), t('قيمة التكلفة', 'Cost Value')],
      items: rows,
      grandTotal: totalCost,
      notes: `${t('عدد الأصناف:', 'Items count:')} ${fmt(rows.length)}`,
    });
  };

  const handlePrintProductCard = (prod: Product) => {
    const whRows = warehouses.map((w) => ({
      name: `${t(w.name)} (${w.code})`,
      unit: t(prod.baseUnit),
      quantity: Number(prod.stockPerWarehouse?.[w.id] || 0),
      price: Number(prod.sellingPrice || 0),
      total: Number(prod.stockPerWarehouse?.[w.id] || 0) * Number(prod.purchasePrice || 0),
    }));
    const totalQty = whRows.reduce((s, r) => s + r.quantity, 0);
    setPrintData({
      title: `${t('بطاقة صنف وأرصدته بالمستودعات', 'Product Card & Warehouse Stock')} (${prod.name})`,
      docNumber: prod.code || prod.id,
      docType: t('بطاقة صنف', 'Product Card'),
      date: new Date().toISOString().split('T')[0],
      partyName: `${prod.name}${prod.groupName ? ` · ${prod.groupName}` : ''}${prod.category ? ` / ${t(prod.category)}` : ''}`,
      tableHeaders: [t('م', '#'), t('المستودع', 'Warehouse'), t('الوحدة', 'Unit'), t('الرصيد المتاح', 'Available Qty'), t('سعر البيع', 'Selling Price'), t('حد الطلب', '-'), t('القيمة (تكلفة)', 'Cost Value')],
      items: whRows,
      grandTotal: totalQty * Number(prod.purchasePrice || 0),
      notes: `${t('إجمالي الكمية بكل المستودعات:', 'Total Stock All Warehouses:')} ${fmt(totalQty)} ${t(prod.baseUnit)} | ${t('حد الطلب الأدنى:', 'Min Level:')} ${fmt(prod.minStockLevel)}${prod.notes ? ` | ${prod.notes}` : ''}`,
    });
  };

  if (initialTab === 'stock-counts') {
    return <StockCountView />;
  }

  if (initialTab === 'stock-transfers') {
    return <StockTransfersView onNavigate={onNavigate} />;
  }

  if (initialTab === 'warehouses') {
    const handleSaveWh = async (e: React.FormEvent) => {
      e.preventDefault();
      if (isSavingWh) return;
      setWhModalError(null);
      if (!whForm.name.trim()) {
        setWhModalError(t('يرجى إدخال اسم المستودع', 'Please enter warehouse name'));
        return;
      }
      setIsSavingWh(true);
      try {
        if (editingWarehouse) {
          await updateWarehouse(editingWarehouse.id, {
            name: whForm.name.trim(),
            code: whForm.code.trim() || editingWarehouse.code,
            location: whForm.location.trim(),
            managerName: whForm.managerName.trim(),
            phone: whForm.phone.trim(),
            isDefault: whForm.isDefault,
          });
          setStatusBanner({
            type: 'success',
            text: `${t('تم تحديث بيانات المستودع', 'Warehouse updated:')} (${t(whForm.name.trim())})`,
          });
          setIsWarehouseModalOpen(false);
        } else {
          const res = await addWarehouse({
            name: whForm.name.trim(),
            code: whForm.code.trim() || `WH-${(warehouses.length + 1).toString().padStart(2, '0')}`,
            location: whForm.location.trim() || 'الفرع',
            managerName: whForm.managerName.trim(),
            phone: whForm.phone.trim(),
            isDefault: whForm.isDefault,
            status: 'active',
          });
          if (!res.success) {
            setWhModalError(res.error ? t(res.error) : t('تعذر إضافة المستودع', 'Unable to add warehouse'));
            return;
          }
          setStatusBanner({
            type: 'success',
            text: `${t('تمت إضافة المستودع', 'Warehouse added:')} (${t(whForm.name.trim())})`,
          });
          setIsWarehouseModalOpen(false);
        }
      } catch (err: any) {
        setWhModalError(err?.message ? t(err.message) : t('تعذر حفظ بيانات المستودع', 'Unable to save warehouse details'));
      } finally {
        setIsSavingWh(false);
      }
    };

    return (
      <div className="space-y-3">
        <div className="bg-white px-3.5 py-2.5 rounded-lg border border-slate-200 shadow-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5">
          <div>
            <h2 className="text-base font-black text-[#011E58] flex items-center gap-2">
              <WarehouseIcon className="w-4 h-4 text-[#003589]" />
              <span>{t('إدارة المستودعات والمخازن', 'Warehouses & Storage Management')}</span>
            </h2>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {t('إضافة وتعديل المستودعات ومتابعة إجمالي الكميات والقيمة المخزنية في كل مستودع', 'Add/edit warehouses and track total stock quantities and inventory value per warehouse')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setEditingWarehouse(null);
              setWhForm({
                name: '',
                code: `WH-${(warehouses.length + 1).toString().padStart(2, '0')}`,
                location: '',
                managerName: '',
                phone: '',
                isDefault: false,
              });
              setWhModalError(null);
              setIsWarehouseModalOpen(true);
            }}
            className="flex items-center gap-1.5 h-8 px-3 bg-[#003589] hover:bg-[#0049B0] text-white rounded-md text-xs font-black shadow-xs cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t('إضافة مستودع جديد', 'Add New Warehouse')}</span>
          </button>
        </div>

        {statusBanner && (
          <div className={`px-3 py-2 rounded-lg border text-xs font-bold flex items-center justify-between ${
            statusBanner.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-red-50 border-red-200 text-red-900'
          }`}>
            <span>{statusBanner.text}</span>
            <button onClick={() => setStatusBanner(null)} className="underline text-[11px] cursor-pointer">{t('إغلاق', 'Close')}</button>
          </div>
        )}

        <UnifiedDataTable<Warehouse>
          title={t('قائمة المستودعات', 'Warehouses List')}
          subtitle={t('المخازن والفروع المسجلة وإجمالي الوحدات والقيمة الشرائية', 'Registered warehouses and branches with total units and cost value')}
          data={warehouses}
          rowKey={(wh) => wh.id}
          serverEntity="warehouses"
          serverSortMap={{ code: 'code', name: 'name' }}
          defaultPageSize={30}
          compact
          searchPlaceholder={t('بحث باسم المستودع أو الكود أو الموقع...', 'Search by warehouse name, code, or location...')}
          searchFilter={(wh, q) =>
            `${wh.name} ${t(wh.name)} ${wh.code} ${wh.location || ''} ${wh.managerName || ''} ${wh.phone || ''}`.toLowerCase().includes(q)
          }
          exportFilename="TEJARTY_STORE_Warehouses"
          pdfTitle={t('قائمة المستودعات', 'Warehouses List')}
          emptyTitle={t('لا توجد مستودعات مسجلة', 'No warehouses registered')}
          rowClassName={(wh) => wh.status === 'suspended' ? 'opacity-70 bg-slate-50/70' : ''}
          columns={[
            {
              key: 'code',
              header: t('الكود', 'Code'),
              sortable: true,
              sortValue: (wh) => wh.code,
              exportValue: (wh) => wh.code,
              render: (wh) => <span className="font-mono font-bold text-[#011E58]">{wh.code}</span>,
            },
            {
              key: 'name',
              header: t('المستودع', 'Warehouse'),
              sortable: true,
              sortValue: (wh) => wh.name,
              exportValue: (wh) => t(wh.name),
              render: (wh) => (
                <div className="flex items-center gap-2">
                  <span className="font-black text-slate-900">{t(wh.name)}</span>
                  {wh.isDefault && (
                    <span className="px-2 py-0.5 rounded bg-[#EEF3FA] text-[#011E58] border border-[#DCE6F5] text-[10px] font-black">{t('افتراضي', 'Default')}</span>
                  )}
                </div>
              ),
            },
            {
              key: 'location',
              header: t('الموقع', 'Location'),
              exportValue: (wh) => (wh.location ? t(wh.location) : '-'),
              render: (wh) => <span className="text-slate-700">{wh.location ? t(wh.location) : '-'}</span>,
            },
            {
              key: 'managerName',
              header: t('أمين المستودع / الهاتف', 'Manager / Phone'),
              exportValue: (wh) => `${wh.managerName || '-'} ${wh.phone || ''}`,
              render: (wh) => (
                <div>
                  <div className="font-bold text-slate-800">{wh.managerName || '-'}</div>
                  {wh.phone && <div className="font-mono text-[11px] text-slate-500">{wh.phone}</div>}
                </div>
              ),
            },
            {
              key: 'activeSkuCount',
              header: t('أصناف متوفرة', 'In-Stock Items'),
              align: 'center',
              sortable: true,
              sortValue: (wh) => products.filter((p) => Number(p.stockPerWarehouse?.[wh.id] || 0) > 0).length,
              exportValue: (wh) => products.filter((p) => Number(p.stockPerWarehouse?.[wh.id] || 0) > 0).length,
              render: (wh) => (
                <span className="font-mono font-bold text-slate-900 tabular-nums">
                  {fmt(products.filter((p) => Number(p.stockPerWarehouse?.[wh.id] || 0) > 0).length)}
                </span>
              ),
            },
            {
              key: 'totalUnits',
              header: t('إجمالي الوحدات', 'Total Units'),
              align: 'center',
              sortable: true,
              sortValue: (wh) => products.reduce((sum, p) => sum + Number(p.stockPerWarehouse?.[wh.id] || 0), 0),
              exportValue: (wh) => products.reduce((sum, p) => sum + Number(p.stockPerWarehouse?.[wh.id] || 0), 0),
              render: (wh) => (
                <span className="font-mono font-black text-[#003589] tabular-nums">
                  {fmt(products.reduce((sum, p) => sum + Number(p.stockPerWarehouse?.[wh.id] || 0), 0))}
                </span>
              ),
            },
            {
              key: 'totalValue',
              header: t('القيمة الشرائية', 'Cost Value'),
              align: 'center',
              sortable: true,
              sortValue: (wh) => products.reduce((sum, p) => sum + Number(p.stockPerWarehouse?.[wh.id] || 0) * Number(p.purchasePrice || 0), 0),
              exportValue: (wh) => Math.round(products.reduce((sum, p) => sum + Number(p.stockPerWarehouse?.[wh.id] || 0) * Number(p.purchasePrice || 0), 0)),
              render: (wh) => (
                <span className="font-mono font-black text-emerald-700 tabular-nums">
                  {fmt(Math.round(products.reduce((sum, p) => sum + Number(p.stockPerWarehouse?.[wh.id] || 0) * Number(p.purchasePrice || 0), 0)))} {t(settings.currency)}
                </span>
              ),
            },
            {
              key: 'status',
              header: t('الحالة', 'Status'),
              align: 'center',
              exportValue: (wh) => (wh.status === 'suspended' ? t('موقوف', 'Suspended') : t('نشط', 'Active')),
              render: (wh) => {
                const isSuspended = wh.status === 'suspended';
                return (
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${isSuspended ? 'bg-red-100 text-red-800' : 'bg-emerald-100 text-emerald-800'}`}>
                    {isSuspended ? t('موقوف', 'Suspended') : t('نشط', 'Active')}
                  </span>
                );
              },
            },
            {
              key: 'actions',
              header: t('الإجراءات', 'Actions'),
              align: 'center',
              render: (wh) => {
                const isSuspended = wh.status === 'suspended';
                return (
                  <div className="flex items-center justify-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingWarehouse(wh);
                        setWhForm({
                          name: wh.name,
                          code: wh.code,
                          location: wh.location || '',
                          managerName: wh.managerName || '',
                          phone: wh.phone || '',
                          isDefault: Boolean(wh.isDefault),
                        });
                        setWhModalError(null);
                        setIsWarehouseModalOpen(true);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold cursor-pointer"
                    >
                      {t('تعديل', 'Edit')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmState({
                          isOpen: true,
                          title: isSuspended ? t('تفعيل المستودع', 'Activate Warehouse') : t('إيقاف المستودع', 'Suspend Warehouse'),
                          message: isLtr
                            ? `Do you want to ${isSuspended ? 'activate' : 'suspend'} warehouse (${t(wh.name)})?`
                            : `هل تريد ${isSuspended ? 'تفعيل' : 'إيقاف'} المستودع (${wh.name})؟`,
                          variant: isSuspended ? 'info' : 'warning',
                          onConfirm: async () => {
                            const res = await toggleWarehouseStatus(wh.id);
                            setConfirmState(null);
                            if (!res.success) {
                              setStatusBanner({ type: 'error', text: res.error ? t(res.error) : t('تعذر تغيير حالة المستودع', 'Unable to update warehouse status') });
                            } else {
                              setStatusBanner({
                                type: 'success',
                                text: isSuspended
                                  ? t('تم تفعيل المستودع بنجاح.', 'Warehouse activated successfully.')
                                  : t('تم إيقاف المستودع بنجاح.', 'Warehouse suspended successfully.'),
                              });
                            }
                          },
                        });
                      }}
                      className={`px-2.5 py-1 rounded-lg font-bold cursor-pointer ${isSuspended ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-amber-50 text-amber-800 border border-amber-200'}`}
                    >
                      {isSuspended ? t('تفعيل', 'Activate') : t('إيقاف', 'Suspend')}
                    </button>
                  </div>
                );
              },
            },
          ]}
        />

        <Modal
          isOpen={isWarehouseModalOpen}
          onClose={() => setIsWarehouseModalOpen(false)}
          title={editingWarehouse ? `${t('تعديل المستودع:', 'Edit Warehouse:')} ${t(editingWarehouse.name)}` : t('إضافة مستودع جديد', 'Add New Warehouse')}
          maxWidth="lg"
        >
          <form onSubmit={handleSaveWh} className="space-y-3 text-xs">
            {whModalError && (
              <div className="p-2 rounded-lg bg-red-50 border border-red-200 text-red-800 font-bold">{whModalError}</div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block font-bold mb-1">{t('اسم المستودع: *', 'Warehouse Name: *')}</label>
                <input
                  type="text"
                  required
                  value={whForm.name}
                  onChange={(e) => setWhForm({ ...whForm, name: e.target.value })}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 font-bold"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">{t('كود المستودع:', 'Warehouse Code:')}</label>
                <input
                  type="text"
                  value={whForm.code}
                  onChange={(e) => setWhForm({ ...whForm, code: e.target.value })}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 font-mono font-bold"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">{t('العنوان / الموقع:', 'Address / Location:')}</label>
                <input
                  type="text"
                  value={whForm.location}
                  onChange={(e) => setWhForm({ ...whForm, location: e.target.value })}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">{t('أمين المستودع المسؤول:', 'Warehouse Keeper / Manager:')}</label>
                <input
                  type="text"
                  value={whForm.managerName}
                  onChange={(e) => setWhForm({ ...whForm, managerName: e.target.value })}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">{t('رقم الهاتف:', 'Phone Number:')}</label>
                <input
                  type="text"
                  value={whForm.phone}
                  onChange={(e) => setWhForm({ ...whForm, phone: e.target.value })}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 font-mono"
                />
              </div>
              <div className="flex items-center gap-2 pt-4">
                <input
                  id="wh-default-check"
                  type="checkbox"
                  checked={whForm.isDefault}
                  onChange={(e) => setWhForm({ ...whForm, isDefault: e.target.checked })}
                />
                <label htmlFor="wh-default-check" className="font-bold cursor-pointer">{t('مستودع افتراضي للفواتير', 'Default Warehouse for Invoices')}</label>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2.5 border-t">
              <button type="button" onClick={() => setIsWarehouseModalOpen(false)} className="px-3.5 py-1.5 border rounded-lg font-bold cursor-pointer">{t('إلغاء', 'Cancel')}</button>
              <button type="submit" disabled={isSavingWh} className="h-8 px-4 bg-[#003589] hover:bg-[#0049B0] text-white rounded-md font-black cursor-pointer disabled:opacity-50">
                {isSavingWh ? t('جاري الحفظ...', 'Saving...') : editingWarehouse ? t('حفظ التعديلات', 'Save Changes') : t('حفظ', 'Save')}
              </button>
            </div>
          </form>
        </Modal>

        {confirmState && (
          <ConfirmDialog
            isOpen={confirmState.isOpen}
            onClose={() => setConfirmState(null)}
            onConfirm={confirmState.onConfirm}
            title={confirmState.title}
            message={confirmState.message}
            variant={confirmState.variant}
          />
        )}
      </div>
    );
  }

  if (initialTab === 'movements') {
    const MOVEMENT_LABELS: Record<string, { label: string; cls: string }> = {
      opening: { label: t('رصيد افتتاحي', 'Opening Balance'), cls: 'bg-slate-100 text-slate-700' },
      purchase: { label: t('فاتورة شراء (+)', 'Purchase Invoice (+)'), cls: 'bg-emerald-100 text-emerald-800' },
      sale: { label: t('فاتورة بيع (-)', 'Sales Invoice (-)'), cls: 'bg-[#EEF3FA] text-[#011E58] border border-[#DCE6F5]' },
      sale_return: { label: t('مرتجع بيع (+)', 'Sales Return (+)'), cls: 'bg-emerald-50 text-emerald-800 border border-emerald-200' },
      purchase_return: { label: t('مرتجع شراء (-)', 'Purchase Return (-)'), cls: 'bg-amber-100 text-amber-800' },
      transfer_in: { label: t('تحويل وارد (+)', 'Transfer In (+)'), cls: 'bg-[#EEF3FA] text-[#003589] border border-[#DCE6F5]' },
      transfer_out: { label: t('تحويل صادر (-)', 'Transfer Out (-)'), cls: 'bg-slate-100 text-[#002160] border border-slate-300' },
      adjustment: { label: t('تسوية جردية', 'Stock Adjustment'), cls: 'bg-[#DCE6F5] text-[#011E58]' },
      damaged: { label: t('إثبات تالف (-)', 'Damaged (-)'), cls: 'bg-red-100 text-red-800' },
    };

    const q = movementSearch.trim().toLowerCase();
    const filteredMovements = [...stockMovements]
      .sort((a, b) => String(b.createdAt || b.date).localeCompare(String(a.createdAt || a.date)))
      .filter((m) => {
        if (movementTypeFilter !== 'all' && m.type !== movementTypeFilter) return false;
        if (movementWhFilter !== 'all' && m.warehouseId !== movementWhFilter && m.targetWarehouseId !== movementWhFilter) return false;
        if (q) {
          return (
            (m.productName || '').toLowerCase().includes(q) ||
            (m.referenceNumber || '').toLowerCase().includes(q) ||
            (m.notes || '').toLowerCase().includes(q) ||
            (m.warehouseName || '').toLowerCase().includes(q)
          );
        }
        return true;
      });

    return (
      <div className="space-y-2.5">
        <div className="bg-white px-3 py-2 rounded-lg border border-slate-200 shadow-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-black text-[#011E58] flex items-center gap-2">
              <History className="w-4 h-4 text-[#003589]" />
              <span>{t('سجل حركات المخازن التفصيلي', 'Detailed Stock Movements Log')}</span>
            </h2>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {t('تتبع كل حركة دخول وخروج وتحويل وتسوية وجرد وتلف للأصناف عبر جميع المستودعات', 'Track every stock in/out, transfer, adjustment, count, and damage across all warehouses')} ({fmt(filteredMovements.length)} {t('حركة', 'movements')})
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setPrintData({
                  title: t('سجل حركات المخازن التفصيلي', 'Detailed Stock Movements Log'),
                  docNumber: `MOV-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`,
                  docType: t('سجل حركات مخازن', 'Stock Movements Log'),
                  date: new Date().toISOString().split('T')[0],
                  partyName: movementWhFilter === 'all' ? t('كل المستودعات', 'All Warehouses') : t(warehouses.find((w) => w.id === movementWhFilter)?.name || ''),
                  tableHeaders: [t('م', '#'), t('الصنف والبيان', 'Product & Type'), t('المستودع', 'Warehouse'), t('الكمية', 'Quantity'), t('السعر', 'Rate'), t('المرجع', '-'), t('الإجمالي', 'Qty')],
                  items: filteredMovements.slice(0, 200).map((m) => ({
                    name: `${m.productName} [${MOVEMENT_LABELS[m.type]?.label || m.type}] (${m.date})`,
                    unit: m.warehouseName ? t(m.warehouseName) : '-',
                    quantity: Number(m.quantity || 0),
                    price: 0,
                    total: Number(m.quantity || 0),
                  })),
                  grandTotal: filteredMovements.slice(0, 200).reduce((s, m) => s + Number(m.quantity || 0), 0),
                  notes: filteredMovements.length > 200 ? t('يعرض أحدث 200 حركة في المعاينة السريعة', 'Showing latest 200 movements in print preview') : undefined,
                });
              }}
              className="flex items-center gap-1.5 h-8 px-2.5 bg-[#EEF3FA] border border-[#DCE6F5] rounded-md text-xs font-bold hover:bg-[#DCE6F5] text-[#011E58] cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5 text-[#003589]" />
              <span>{t('طباعة السجل', 'Print Log')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const headers = [
                  t('التاريخ', 'Date'),
                  t('نوع الحركة', 'Movement Type'),
                  t('الصنف', 'Item'),
                  t('المستودع', 'Warehouse'),
                  t('الكمية', 'Quantity'),
                  t('رقم المرجع', 'Ref. No.'),
                  t('ملاحظات', 'Notes'),
                  t('بواسطة', 'By'),
                ];
                const rows = filteredMovements.map((m) => [
                  m.date,
                  MOVEMENT_LABELS[m.type]?.label || m.type,
                  m.productName,
                  m.warehouseName ? t(m.warehouseName) : '',
                  m.quantity,
                  m.referenceNumber || '-',
                  m.notes || '-',
                  m.createdBy,
                ]);
                exportToExcel(`${t('سجل_حركات_المخازن', 'Stock_Movements_Log')}_${new Date().toISOString().split('T')[0]}`, headers, rows);
              }}
              className="flex items-center gap-1.5 h-8 px-2.5 border border-slate-300 rounded-md text-xs font-bold hover:bg-slate-50 text-slate-700 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-[#003589]" />
              <span>{t('تصدير Excel', 'Export Excel')}</span>
            </button>
          </div>
        </div>

        <UnifiedDataTable
          title={t('حركات المخازن', 'Stock Movements')}
          subtitle={t('أرصدة الدخول والخروج والتحويل والتسويات', 'Stock in/out, transfers, and adjustment balances')}
          data={filteredMovements}
          serverEntity="stock_movements"
          serverFilters={{
            movementType: movementTypeFilter !== 'all' ? movementTypeFilter : undefined,
          }}
          serverSortMap={{
            date: 'date',
            createdAt: 'createdAt',
          }}
          rowKey={(m, idx) => `${m.id || m.referenceNumber}-${idx}`}
          compact
          searchValue={movementSearch}
          onSearchChange={setMovementSearch}
          searchPlaceholder={t('بحث بالصنف أو رقم المرجع أو البيان...', 'Search by item, reference #, or description...')}
          exportFilename="TEJARTY_STORE_StockMovements"
          pdfTitle={t('سجل حركات المخازن التفصيلي', 'Detailed Stock Movements Log')}
          emptyTitle={t('لا توجد حركات مخزنية مطابقة للبحث', 'No matching stock movements found')}
          toolbarFilters={
            <div className="awlad-filter-row w-full text-xs">
              <div className="w-full sm:w-auto sm:flex-1 min-w-[140px] lg:min-w-0">
                <SearchableFilterSelect
                  id="inv-mov-type"
                  inlinePrefix={t('الحركة', 'Type')}
                  value={movementTypeFilter}
                  onChange={setMovementTypeFilter}
                  options={Object.entries(MOVEMENT_LABELS).map(([k, v]) => ({
                    value: k,
                    label: v.label,
                  }))}
                  allOptionLabel={t('الكل', 'All')}
                  allOptionValue="all"
                  allowClear
                  buttonClassName="rounded-md h-7 min-h-[28px] text-[11px]"
                />
              </div>
              <div className="w-full sm:w-auto sm:flex-1 min-w-[140px] lg:min-w-0">
                <SearchableFilterSelect
                  id="inv-mov-wh"
                  inlinePrefix={t('المستودع', 'Warehouse')}
                  value={movementWhFilter}
                  onChange={setMovementWhFilter}
                  options={warehouses.map((w) => ({
                    value: w.id,
                    label: t(w.name),
                    subtitle: w.code,
                  }))}
                  allOptionLabel={t('الكل', 'All')}
                  allOptionValue="all"
                  allowClear
                  buttonClassName="rounded-md h-7 min-h-[28px] text-[11px]"
                />
              </div>
            </div>
          }
          columns={[
            {
              key: 'date',
              header: t('التاريخ', 'Date'),
              sortable: true,
              sortValue: (m) => m.date,
              exportValue: (m) => m.date,
              render: (m) => <span className="font-mono text-slate-600">{m.date}</span>,
            },
            {
              key: 'type',
              header: t('نوع الحركة', 'Movement Type'),
              exportValue: (m) => MOVEMENT_LABELS[m.type]?.label || m.type,
              render: (m) => {
                const meta = MOVEMENT_LABELS[m.type] || { label: m.type, cls: 'bg-slate-100 text-slate-700' };
                return <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${meta.cls}`}>{meta.label}</span>;
              },
            },
            {
              key: 'productName',
              header: t('الصنف', 'Item'),
              sortable: true,
              sortValue: (m) => m.productName || '',
              exportValue: (m) => m.productName || '-',
              render: (m) => <span className="font-bold text-slate-900">{m.productName}</span>,
            },
            {
              key: 'warehouseName',
              header: t('المستودع', 'Warehouse'),
              exportValue: (m) => m.targetWarehouseName ? `${t(m.warehouseName)} ${isRtl ? '←' : '→'} ${t(m.targetWarehouseName)}` : t(m.warehouseName),
              render: (m) => (
                <span className="inline-flex items-center gap-1 whitespace-nowrap">
                  <span>{t(m.warehouseName)}</span>
                  {m.targetWarehouseName && (
                    <span className="text-[10px] text-[#003589] font-bold">{isRtl ? '←' : '→'} {t(m.targetWarehouseName)}</span>
                  )}
                </span>
              ),
            },
            {
              key: 'quantity',
              header: t('الكمية', 'Quantity'),
              align: 'center',
              sortable: true,
              sortValue: (m) => Number(m.quantity || 0),
              exportValue: (m) => Number(m.quantity || 0),
              render: (m) => <span className="font-mono font-black tabular-nums">{fmt(Number(m.quantity || 0))}</span>,
            },
            {
              key: 'referenceNumber',
              header: t('المرجع', 'Reference'),
              exportValue: (m) => m.referenceNumber || '-',
              render: (m) => <span className="font-mono text-[#011E58] font-bold">{m.referenceNumber || '-'}</span>,
            },
            {
              key: 'notes',
              header: t('ملاحظات', 'Notes'),
              exportValue: (m) => m.notes || '-',
              render: (m) => <span className="text-slate-600">{m.notes || '-'}</span>,
            },
            {
              key: 'createdBy',
              header: t('بواسطة', 'By'),
              exportValue: (m) => m.createdBy || '-',
              render: (m) => <span>{m.createdBy}</span>,
            },
          ]}
        />
        <PrintDocumentModal isOpen={!!printData} onClose={() => setPrintData(null)} data={printData} />
      </div>
    );
  }

  const handleAddGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isAddingGroup || !newGroupName.trim()) return;
    setIsAddingGroup(true);
    try {
      const res = await addProductGroup(newGroupName.trim(), newGroupDesc.trim(), newGroupImage);
      if (res.success) {
        setNewGroupName('');
        setNewGroupDesc('');
        setNewGroupImage('');
        if (res.productGroup) {
          setNewCategoryGroupId((prev) => prev || res.productGroup!.id);
        }
        setStatusBanner({
          type: 'success',
          text: `${t('تمت إضافة القسم الرئيسي', 'Department added:')} (${res.productGroup?.name})`,
        });
      } else {
        setStatusBanner({ type: 'error', text: res.error ? t(res.error) : t('تعذر إضافة القسم الرئيسي', 'Unable to add department') });
      }
    } finally {
      setIsAddingGroup(false);
    }
  };

  const handleSaveGroupEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingGroup || !editGroupName.trim() || isSavingGroup) return;
    setIsSavingGroup(true);
    try {
      const payload: Partial<ProductGroup> = {
        name: editGroupName.trim(),
        description: editGroupDesc.trim(),
      };
      if (editGroupClearImage) {
        payload.clearImage = true;
        payload.image = '';
      } else if (editGroupImage && editGroupImage !== (editingGroup.image || '')) {
        payload.image = editGroupImage;
      }
      const res = await updateProductGroup(editingGroup.id, payload);
      if (res.success) {
        if (payload.image !== undefined || payload.clearImage) {
          clearTaxonomyFailureForItem('group', editingGroup.id);
        }
        setStatusBanner({
          type: 'success',
          text: `${t('تم تحديث القسم الرئيسي بنجاح:', 'Department updated:')} (${editGroupName.trim()})`,
        });
        setEditingGroup(null);
      } else {
        setStatusBanner({ type: 'error', text: res.error ? t(res.error) : t('تعذر تحديث القسم الرئيسي', 'Unable to update department') });
      }
    } finally {
      setIsSavingGroup(false);
    }
  };

  const handleMoveGroupOrder = async (groupId: string, direction: -1 | 1) => {
    const sorted = [...productGroups].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    const idx = sorted.findIndex((g) => g.id === groupId);
    const targetIdx = idx + direction;
    if (idx < 0 || targetIdx < 0 || targetIdx >= sorted.length) return;
    const next = [...sorted];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    const res = await reorderProductGroups(next.map((g) => g.id));
    if (!res.success) {
      setStatusBanner({ type: 'error', text: res.error ? t(res.error) : t('تعذر تغيير ترتيب الأقسام', 'Unable to reorder departments') });
    }
  };

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isAddingCategory || !newCategoryName.trim()) return;
    setIsAddingCategory(true);
    try {
      const targetGroupId =
        newCategoryGroupId || (selectedCategoryGroupFilter !== 'all' ? selectedCategoryGroupFilter : '');
      const res = await addCategory(newCategoryName.trim(), newCategoryDesc.trim(), targetGroupId, newCategoryImage);
      if (res.success) {
        setNewCategoryName('');
        setNewCategoryDesc('');
        setNewCategoryImage('');
        setStatusBanner({
          type: 'success',
          text: `${t('تمت إضافة المجموعة', 'Group added:')} (${res.category?.name})`,
        });
      } else {
        setStatusBanner({ type: 'error', text: res.error ? t(res.error) : t('تعذر إضافة المجموعة', 'Unable to add group') });
      }
    } finally {
      setIsAddingCategory(false);
    }
  };

  const handleSaveCategoryEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCategory || !editCatName.trim() || isSavingCatEdit) return;
    setIsSavingCatEdit(true);
    try {
      const payload: Partial<ProductCategory> = {
        name: editCatName.trim(),
        groupId: editCatGroupId || '',
        description: editCatDesc.trim(),
      };
      if (editCatClearImage) {
        payload.clearImage = true;
        payload.image = '';
      } else if (editCatImage && editCatImage !== (editingCategory.image || '')) {
        payload.image = editCatImage;
      }
      await updateCategory(editingCategory.id, payload);
      if (payload.image !== undefined || payload.clearImage) {
        clearTaxonomyFailureForItem('category', editingCategory.id);
      }
      setStatusBanner({
        type: 'success',
        text: `${t('تم تحديث المجموعة وربطها بالقسم الرئيسي بنجاح:', 'Group updated successfully:')} (${editCatName.trim()})`,
      });
      setEditingCategory(null);
    } catch (err: any) {
      setStatusBanner({
        type: 'error',
        text: err?.message ? t(err.message) : t('تعذر تحديث المجموعة', 'Unable to update group'),
      });
    } finally {
      setIsSavingCatEdit(false);
    }
  };

  const handleMoveCategoryOrder = async (cat: ProductCategory, direction: -1 | 1) => {
    const siblings = categoryList
      .filter((c) => (c.groupId || '') === (cat.groupId || ''))
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    const idx = siblings.findIndex((c) => c.id === cat.id);
    const targetIdx = idx + direction;
    if (idx < 0 || targetIdx < 0 || targetIdx >= siblings.length) return;
    const next = [...siblings];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    const res = await reorderProductCategories(next.map((c) => c.id));
    if (!res.success) {
      setStatusBanner({ type: 'error', text: res.error ? t(res.error) : t('تعذر تغيير ترتيب المجموعات', 'Unable to reorder groups') });
    }
  };

  const handleConfirmRenameCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingCategory || !renameTargetValue.trim() || isRenamingCat) return;
    setIsRenamingCat(true);
    const res = await renameCategoryGlobal(renamingCategory.id, renameTargetValue.trim());
    setIsRenamingCat(false);
    if (res.success) {
      setStatusBanner({
        type: 'success',
        text: isLtr
          ? `Renamed category from (${renamingCategory.currentName}) to (${renameTargetValue.trim()}) and updated all linked products.`
          : `تم تغيير اسم التصنيف من (${renamingCategory.currentName}) إلى (${renameTargetValue.trim()}) وتحديث جميع الأصناف المرتبطة به.`,
      });
      setRenamingCategory(null);
      setRenameTargetValue('');
    } else {
      setStatusBanner({ type: 'error', text: res.error ? t(res.error) : t('فشل تغيير اسم التصنيف', 'Failed to rename category') });
    }
  };

  const handleAddUnitItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUnitName.trim() || isSavingUnits) return;
    setIsSavingUnits(true);
    try {
      const res = await addProductUnit(newUnitName.trim(), newUnitCode.trim(), newUnitNotes.trim());
      if (res.success) {
        setStatusBanner({
          type: 'success',
          text: `${t('تمت إضافة الوحدة:', 'Unit added:')} (${res.productUnit?.name || newUnitName.trim()})`,
        });
        setNewUnitName('');
        setNewUnitCode('');
        setNewUnitNotes('');
      } else {
        setStatusBanner({ type: 'error', text: res.error ? t(res.error) : t('تعذر إضافة الوحدة', 'Unable to add unit') });
      }
    } finally {
      setIsSavingUnits(false);
    }
  };

  const handleSaveUnitEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUnit || !editUnitName.trim() || isSavingUnitEdit) return;
    setIsSavingUnitEdit(true);
    try {
      const res = await updateProductUnit(editingUnit.id, {
        name: editUnitName.trim(),
        shortCode: editUnitCode.trim(),
        notes: editUnitNotes.trim(),
      });
      if (res.success) {
        setStatusBanner({
          type: 'success',
          text: `${t('تم تحديث الوحدة والأصناف المرتبطة بها:', 'Unit and linked products updated:')} (${editUnitName.trim()})`,
        });
        setEditingUnit(null);
      } else {
        setStatusBanner({ type: 'error', text: res.error ? t(res.error) : t('تعذر تحديث الوحدة', 'Unable to update unit') });
      }
    } finally {
      setIsSavingUnitEdit(false);
    }
  };

  if (initialTab === 'categories') {
    const sortedGroupsAll = [...productGroups].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    const filteredCategoriesForTab = (
      selectedCategoryGroupFilter === 'all'
        ? categoryList
        : categoryList.filter((cat) => (cat.groupId || '') === selectedCategoryGroupFilter)
    )
      .slice()
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    const groupQueryNorm = normalizeArabicSearchText(groupSearch);
    const filteredGroupsForTab = groupQueryNorm
      ? sortedGroupsAll.filter((g) => normalizeArabicSearchText(`${g.name} ${g.description || ''}`).includes(groupQueryNorm))
      : sortedGroupsAll;

    return (
      <div className="space-y-3">
        <div className="bg-white dark:bg-[#0E1C36] px-3 py-2 rounded-lg border border-slate-200 dark:border-[#21375C] shadow-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-black text-[#011E58] dark:text-[#F3F7FC] flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#003589] dark:text-[#85B8FF]" />
              <span>{t('إدارة الأقسام الرئيسية والمجموعات (صور مستقلة وترتيب يدوي)', 'Departments & Product Groups Management')}</span>
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-[#97AECE] mt-0.5">
              {t('الهيكل الهرمي: 1. القسم الرئيسي ← 2. المجموعة التابعة للقسم ← 3. الأصناف (كل مستوى بصورة مستقلة)', '3-Level Hierarchy: 1. Main Department -> 2. Group -> 3. Products (each with its own independent image)')}
            </p>
          </div>
        </div>

        {statusBanner && (
          <div className={`px-3 py-2 rounded-lg border text-xs font-bold flex items-center justify-between ${
            statusBanner.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-red-50 border-red-200 text-red-900'
          }`}>
            <span>{statusBanner.text}</span>
            <button onClick={() => setStatusBanner(null)} className="underline text-[11px] cursor-pointer">{t('إغلاق', 'Close')}</button>
          </div>
        )}

        {/* Level 1: Main Departments (product_groups) */}
        <div className="bg-white dark:bg-[#0E1C36] p-3 rounded-lg border border-slate-200 dark:border-[#21375C] space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-black text-[#011E58] dark:text-[#F3F7FC] flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-[#003589] dark:text-[#85B8FF]" />
                <span>{t('1. الأقسام الرئيسية (مثال: السناكس، المشروبات)', '1. Main Departments')}</span>
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-[#97AECE]">
                {t('اضغط على أي قسم لعرض المجموعات التابعة له بالأسفل، أو استخدم الأسهم للترتيب اليدوي', 'Click any department to filter its linked groups below, or use arrows to reorder')}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={groupSearch}
                onChange={(e) => setGroupSearch(e.target.value)}
                placeholder={t('بحث باسم القسم...', 'Search departments...')}
                className="h-7 px-2.5 text-xs border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] rounded-md w-48"
              />
              {selectedCategoryGroupFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => setSelectedCategoryGroupFilter('all')}
                  className="h-7 px-2.5 rounded-md bg-slate-100 dark:bg-[#132544] text-slate-700 dark:text-[#DCE6F5] text-[11px] font-bold cursor-pointer"
                >
                  {t('عرض جميع الأقسام', 'Show All Departments')}
                </button>
              )}
            </div>
          </div>

          {canManageCats && (
            <form onSubmit={handleAddGroup} className="space-y-2.5 text-xs bg-slate-50 dark:bg-[#132544] p-2.5 rounded-lg border border-slate-200 dark:border-[#21375C]">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-end">
                <div>
                  <label className="block font-bold mb-1">{t('اسم القسم الرئيسي الجديد: *', 'New Department Name: *')}</label>
                  <input
                    type="text"
                    required
                    value={newGroupName}
                    onChange={(e) => setNewGroupName(e.target.value)}
                    placeholder={t('مثال: السناكس', 'e.g. Snacks')}
                    className="w-full h-8 border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] rounded-md px-2.5 font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">{t('وصف القسم (اختياري):', 'Description (Optional):')}</label>
                  <input
                    type="text"
                    value={newGroupDesc}
                    onChange={(e) => setNewGroupDesc(e.target.value)}
                    className="w-full h-8 border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] rounded-md px-2.5"
                  />
                </div>
                <button type="submit" disabled={isAddingGroup} className="h-8 px-3.5 bg-[#003589] hover:bg-[#0049B0] text-white rounded-md font-black cursor-pointer disabled:opacity-50">
                  {isAddingGroup ? t('جاري الحفظ...', 'Saving...') : t('حفظ وإضافة قسم رئيسي', 'Save New Department')}
                </button>
              </div>
              {canChangeTaxImages && (
                <div className="pt-1 border-t border-slate-200/70 dark:border-[#21375C]">
                  <label className="block font-bold mb-1 text-[11px] text-slate-700 dark:text-[#CBD9EE]">
                    {t('صورة القسم الرئيسي (مستقلة — رفع أو كاميرا):', 'Department Image (Independent — Upload or Camera):')}
                  </label>
                  <ProductImagePicker
                    compact
                    value={newGroupImage}
                    productName={newGroupName || t('قسم رئيسي', 'Department')}
                    onChange={(nextUrl) => setNewGroupImage(nextUrl)}
                    onError={(msg) => msg && setStatusBanner({ type: 'error', text: msg })}
                  />
                </div>
              )}
            </form>
          )}

          {filteredGroupsForTab.length === 0 ? (
            <div className="p-4 text-center text-xs text-slate-500 dark:text-[#97AECE] border border-dashed border-slate-200 dark:border-[#21375C] rounded-lg">
              {productGroups.length === 0
                ? t('لا توجد أقسام رئيسية مسجلة بعد — أضف أول قسم من النموذج أعلاه.', 'No departments created yet — add your first department above.')
                : t('لا توجد أقسام مطابقة للبحث.', 'No matching departments found.')}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
              {filteredGroupsForTab.map((grp, idx) => {
                const linkedCatsCount = categoryList.filter((c) => (c.groupId || '') === grp.id).length;
                const linkedProdsCount = products.filter((p) => p.groupId === grp.id || p.groupName === grp.name).length;
                const isSelected = selectedCategoryGroupFilter === grp.id;
                const grpRawImg = grp.image || '';
                return (
                  <div
                    key={grp.id}
                    className={`p-2.5 rounded-lg border transition-colors ${
                      isSelected
                        ? 'border-[#003589] bg-[#EEF3FA] dark:bg-[#16366B]'
                        : 'border-slate-200 dark:border-[#21375C] bg-white dark:bg-[#10203D]'
                    } ${grp.status === 'suspended' ? 'opacity-70' : ''}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedCategoryGroupFilter((prev) => (prev === grp.id ? 'all' : grp.id))}
                        className="text-start flex items-center gap-2.5 flex-1 min-w-0 cursor-pointer"
                      >
                        <div className="w-12 h-12 rounded-lg bg-slate-50 dark:bg-[#0B172C] border border-slate-200 dark:border-[#2A436E] overflow-hidden flex items-center justify-center shrink-0">
                          <ResilientImage
                            rawUrl={grpRawImg}
                            cacheKind="group"
                            cacheId={grp.id}
                            alt={grp.name}
                            className="w-full h-full object-contain p-0.5"
                            fallback={<Layers className="w-5 h-5 text-slate-400" />}
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="font-black text-[#011E58] dark:text-[#F3F7FC] flex items-center gap-1.5 flex-wrap">
                            <span className="truncate">{grp.name}</span>
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${grp.status !== 'suspended' ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-slate-100 text-slate-600'}`}>
                              {grp.status !== 'suspended' ? t('مفعل', 'Active') : t('معطل', 'Disabled')}
                            </span>
                          </div>
                          {grp.description && (
                            <div className="text-[11px] text-slate-500 dark:text-[#97AECE] mt-0.5 truncate">{grp.description}</div>
                          )}
                          <div className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-[#CBD9EE] mt-1 font-bold">
                            <span>{fmt(linkedCatsCount)} {t('مجموعة', 'groups')}</span>
                            <span>•</span>
                            <span>{fmt(linkedProdsCount)} {t('صنف', 'products')}</span>
                          </div>
                        </div>
                      </button>
                      {canManageCats && (
                        <div className="flex flex-col items-center gap-1 shrink-0">
                          <div className="flex items-center gap-0.5">
                            {!groupQueryNorm && (
                              <>
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => handleMoveGroupOrder(grp.id, -1)}
                                  className="p-1 rounded bg-slate-100 dark:bg-[#172E56] hover:bg-slate-200 disabled:opacity-30 cursor-pointer"
                                  title={t('تحريك لأعلى', 'Move Up')}
                                >
                                  <ArrowUp className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === filteredGroupsForTab.length - 1}
                                  onClick={() => handleMoveGroupOrder(grp.id, 1)}
                                  className="p-1 rounded bg-slate-100 dark:bg-[#172E56] hover:bg-slate-200 disabled:opacity-30 cursor-pointer"
                                  title={t('تحريك لأسفل', 'Move Down')}
                                >
                                  <ArrowDown className="w-3 h-3" />
                                </button>
                              </>
                            )}
                          </div>
                          <div className="flex items-center gap-0.5">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingGroup(grp);
                                setEditGroupName(grp.name);
                                setEditGroupDesc(grp.description || '');
                                setEditGroupImage(grp.image || '');
                                setEditGroupClearImage(false);
                              }}
                              className="p-1 rounded bg-slate-100 dark:bg-[#172E56] hover:bg-slate-200 text-slate-700 dark:text-[#DCE6F5] cursor-pointer"
                              title={t('تعديل القسم والصورة', 'Edit Department & Image')}
                            >
                              <Edit className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const res = await toggleProductGroupStatus(grp.id);
                                if (!res.success) {
                                  setStatusBanner({ type: 'error', text: res.error ? t(res.error) : t('تعذر تغيير حالة القسم', 'Unable to update department status') });
                                }
                              }}
                              className="p-1 rounded bg-slate-100 dark:bg-[#172E56] hover:bg-amber-50 text-slate-700 dark:text-[#DCE6F5] cursor-pointer"
                              title={grp.status !== 'suspended' ? t('تعطيل', 'Disable') : t('تفعيل', 'Enable')}
                            >
                              <Power className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmState({
                                  isOpen: true,
                                  title: t('حذف القسم الرئيسي', 'Delete Department'),
                                  message: isLtr
                                    ? `Are you sure you want to delete department (${grp.name})? Deletion is blocked if it has linked groups or products.`
                                    : `هل تريد حذف القسم الرئيسي (${grp.name})؟ (يُمنع الحذف إذا كان مرتبطاً بمجموعات أو أصناف).`,
                                  variant: 'danger',
                                  onConfirm: async () => {
                                    setConfirmState(null);
                                    const res = await deleteProductGroup(grp.id);
                                    if (!res.success) {
                                      setStatusBanner({ type: 'error', text: res.error ? t(res.error) : t('تعذر حذف القسم', 'Cannot delete department') });
                                    } else {
                                      if (selectedCategoryGroupFilter === grp.id) setSelectedCategoryGroupFilter('all');
                                      setStatusBanner({ type: 'success', text: `${t('تم حذف القسم الرئيسي:', 'Department deleted:')} (${grp.name})` });
                                    }
                                  },
                                });
                              }}
                              className="p-1 rounded text-red-500 hover:bg-red-50 cursor-pointer"
                              title={t('حذف القسم الرئيسي', 'Delete Department')}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Level 2: Groups scoped by Main Department (product_categories) */}
        {canManageCats && (
          <form onSubmit={handleAddCategory} className="bg-white dark:bg-[#0E1C36] p-2.5 rounded-lg border border-slate-200 dark:border-[#21375C] shadow-xs space-y-2.5 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
              <div>
                <label className="block font-bold mb-1">{t('2. القسم الرئيسي التابع له:', '2. Parent Department:')}</label>
                <select
                  value={newCategoryGroupId || (selectedCategoryGroupFilter !== 'all' ? selectedCategoryGroupFilter : '')}
                  onChange={(e) => setNewCategoryGroupId(e.target.value)}
                  className="w-full h-8 border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] rounded-md px-2 font-bold"
                >
                  <option value="">{t('-- بدون قسم / عام --', '-- No Department / General --')}</option>
                  {sortedGroupsAll.filter((g) => g.status !== 'suspended').map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold mb-1">{t('اسم المجموعة الجديدة: *', 'New Group Name: *')}</label>
                <input
                  type="text"
                  required
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                  placeholder={t('مثال: شيبسي', 'e.g. Chipsy')}
                  className="w-full h-8 border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] rounded-md px-2.5 font-bold"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">{t('وصف مختصر:', 'Short Description:')}</label>
                <input
                  type="text"
                  value={newCategoryDesc}
                  onChange={(e) => setNewCategoryDesc(e.target.value)}
                  className="w-full h-8 border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] rounded-md px-2.5"
                />
              </div>
              <button type="submit" disabled={isAddingCategory} className="h-8 px-3.5 bg-[#003589] hover:bg-[#0049B0] text-white rounded-md font-black cursor-pointer disabled:opacity-50">
                {isAddingCategory ? t('جاري الحفظ...', 'Saving...') : t('حفظ وإضافة مجموعة', 'Save New Group')}
              </button>
            </div>
            {canChangeTaxImages && (
              <div className="pt-1 border-t border-slate-200/70 dark:border-[#21375C]">
                <label className="block font-bold mb-1 text-[11px] text-slate-700 dark:text-[#CBD9EE]">
                  {t('صورة المجموعة (مستقلة — رفع أو كاميرا):', 'Group Image (Independent — Upload or Camera):')}
                </label>
                <ProductImagePicker
                  compact
                  value={newCategoryImage}
                  productName={newCategoryName || t('مجموعة', 'Group')}
                  onChange={(nextUrl) => setNewCategoryImage(nextUrl)}
                  onError={(msg) => msg && setStatusBanner({ type: 'error', text: msg })}
                />
              </div>
            )}
          </form>
        )}

        <UnifiedDataTable
          title={
            selectedCategoryGroupFilter !== 'all'
              ? `${t('مجموعات القسم الرئيسي:', 'Groups in Department:')} ${productGroups.find((g) => g.id === selectedCategoryGroupFilter)?.name || ''}`
              : t('المجموعات المرتبطة بالأقسام الرئيسية', 'Groups by Department')
          }
          data={filteredCategoriesForTab}
          serverEntity="categories"
          serverFilters={
            selectedCategoryGroupFilter !== 'all'
              ? { groupId: selectedCategoryGroupFilter }
              : undefined
          }
          rowKey={(cat) => cat.id}
          compact
          searchPlaceholder={t('بحث باسم المجموعة أو القسم...', 'Search by group or department name...')}
          searchFilter={(cat, q) => `${cat.name} ${t(cat.name)} ${cat.groupName || ''} ${cat.description || ''}`.toLowerCase().includes(q)}
          exportFilename="TEJARTY_STORE_Categories"
          pdfTitle={t('دليل الأقسام الرئيسية والمجموعات', 'Departments & Groups Directory')}
          toolbarFilters={
            <select
              aria-label={t('تصفية المجموعات حسب القسم الرئيسي', 'Filter groups by department')}
              value={selectedCategoryGroupFilter}
              onChange={(e) => setSelectedCategoryGroupFilter(e.target.value)}
              className="h-8 bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-2 text-xs font-bold"
            >
              <option value="all">{t('كل الأقسام الرئيسية', 'All Departments')}</option>
              {sortedGroupsAll.map((g) => (
                <option key={g.id} value={g.id}>{g.name}</option>
              ))}
            </select>
          }
          columns={[
            {
              key: 'name',
              header: t('المجموعة والصورة', 'Group & Image'),
              sortable: true,
              sortValue: (cat) => cat.name,
              exportValue: (cat) => t(cat.name),
              render: (cat) => {
                const catRawImg = cat.image || '';
                return (
                  <div className="flex items-center gap-2">
                    <div className="w-9 h-9 rounded-md bg-slate-50 border border-slate-200 overflow-hidden flex items-center justify-center shrink-0">
                      <ResilientImage
                        rawUrl={catRawImg}
                        cacheKind="category"
                        cacheId={cat.id}
                        alt={cat.name}
                        className="w-full h-full object-contain p-0.5"
                        fallback={<Tag className="w-4 h-4 text-slate-400" />}
                      />
                    </div>
                    <span className="font-black text-slate-900 dark:text-[#F3F7FC]">{t(cat.name)}</span>
                  </div>
                );
              },
            },
            {
              key: 'groupName',
              header: t('القسم الرئيسي', 'Main Department'),
              sortable: true,
              sortValue: (cat) => cat.groupName || '',
              exportValue: (cat) => cat.groupName || '-',
              render: (cat) =>
                cat.groupName ? (
                  <span className="px-2 py-0.5 rounded bg-[#EEF3FA] text-[#011E58] border border-[#DCE6F5] text-[10px] font-black">
                    {cat.groupName}
                  </span>
                ) : (
                  <span className="text-slate-400 text-[10px]">{t('غير مرتبط بقسم', 'Unassigned')}</span>
                ),
            },
            {
              key: 'description',
              header: t('الوصف', 'Description'),
              exportValue: (cat) => cat.description || '-',
              render: (cat) => <span className="text-slate-600">{cat.description || '-'}</span>,
            },
            {
              key: 'linkedCount',
              header: t('عدد الأصناف المرتبطة', 'Linked Products'),
              align: 'center',
              sortable: true,
              sortValue: (cat) => products.filter(p => p.categoryId ? p.categoryId === cat.id : p.category === cat.name).length,
              exportValue: (cat) => products.filter(p => p.categoryId ? p.categoryId === cat.id : p.category === cat.name).length,
              render: (cat) => (
                <span className="font-mono font-bold text-[#011E58] tabular-nums">
                  {fmt(products.filter(p => p.categoryId ? p.categoryId === cat.id : p.category === cat.name).length)} {t('صنف', 'items')}
                </span>
              ),
            },
            {
              key: 'status',
              header: t('الحالة', 'Status'),
              align: 'center',
              exportValue: (cat) => (cat.status !== 'suspended' ? t('مفعل', 'Active') : t('معطل', 'Disabled')),
              render: (cat) => (
                <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${cat.status !== 'suspended' ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-slate-100 text-slate-600'}`}>
                  {cat.status !== 'suspended' ? t('مفعل', 'Active') : t('معطل', 'Disabled')}
                </span>
              ),
            },
            {
              key: 'actions',
              header: t('الإجراءات', 'Actions'),
              align: 'center',
              render: (cat) => (
                <div className="flex items-center justify-center gap-1 flex-wrap">
                  {canManageCats && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleMoveCategoryOrder(cat, -1)}
                        className="p-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
                        title={t('تحريك لأعلى', 'Move Up')}
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleMoveCategoryOrder(cat, 1)}
                        className="p-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
                        title={t('تحريك لأسفل', 'Move Down')}
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCategory(cat);
                          setEditCatName(cat.name);
                          setEditCatGroupId(cat.groupId || '');
                          setEditCatDesc(cat.description || '');
                          setEditCatImage(cat.image || '');
                          setEditCatClearImage(false);
                        }}
                        className="px-2 py-1 rounded-md bg-[#EEF3FA] hover:bg-[#DCE6F5] text-[#011E58] font-bold border border-[#DCE6F5] cursor-pointer"
                      >
                        {t('تعديل / نقل / صورة', 'Edit / Move / Image')}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRenamingCategory({ id: cat.id, currentName: cat.name });
                          setRenameTargetValue(cat.name);
                        }}
                        className="px-2 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold cursor-pointer"
                      >
                        {t('إعادة تسمية', 'Rename')}
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleCategoryStatus(cat.id)}
                        className="px-2 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold cursor-pointer"
                      >
                        {cat.status !== 'suspended' ? t('تعطيل', 'Disable') : t('تفعيل', 'Enable')}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmState({
                            isOpen: true,
                            title: t('حذف المجموعة', 'Delete Group'),
                            message: isLtr
                              ? `Are you sure you want to delete group (${cat.name})? Deletion is blocked if linked to existing products.`
                              : `هل تريد حذف المجموعة (${cat.name})؟ (يُمنع الحذف إذا كانت مرتبطة بأصناف).`,
                            variant: 'danger',
                            onConfirm: async () => {
                              setConfirmState(null);
                              const res = await deleteCategory(cat.id);
                              if (!res.success) {
                                setStatusBanner({ type: 'error', text: res.error ? t(res.error) : t('تعذر حذف المجموعة', 'Cannot delete group') });
                              } else {
                                setStatusBanner({ type: 'success', text: `${t('تم حذف المجموعة:', 'Group deleted:')} (${cat.name})` });
                              }
                            },
                          });
                        }}
                        className="p-1 rounded text-red-500 hover:bg-red-50 cursor-pointer"
                        title={t('حذف المجموعة', 'Delete Group')}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              ),
            },
          ]}
        />

        {/* Edit Main Department Modal */}
        <Modal
          isOpen={!!editingGroup}
          onClose={() => setEditingGroup(null)}
          title={`${t('تعديل القسم الرئيسي:', 'Edit Department:')} ${editingGroup?.name || ''}`}
          maxWidth="md"
        >
          <form onSubmit={handleSaveGroupEdit} className="space-y-3 text-xs">
            <div>
              <label className="block font-bold mb-1">{t('اسم القسم الرئيسي: *', 'Department Name: *')}</label>
              <input
                type="text"
                required
                value={editGroupName}
                onChange={(e) => setEditGroupName(e.target.value)}
                className="w-full h-8 border border-slate-300 rounded-md px-2.5 font-bold"
              />
            </div>
            <div>
              <label className="block font-bold mb-1">{t('الوصف:', 'Description:')}</label>
              <input
                type="text"
                value={editGroupDesc}
                onChange={(e) => setEditGroupDesc(e.target.value)}
                className="w-full h-8 border border-slate-300 rounded-md px-2.5"
              />
            </div>
            {canChangeTaxImages && (
              <div className="pt-2 border-t">
                <label className="block font-bold mb-1">{t('صورة القسم الرئيسي (مستقلة):', 'Department Image (Independent):')}</label>
                <ProductImagePicker
                  value={editGroupClearImage ? '' : editGroupImage}
                  previewSrc={
                    editGroupClearImage
                      ? ''
                      : editGroupImage && !/^(?:data:|blob:)/i.test(editGroupImage)
                      ? resolveAuthenticatedApiUrl(editGroupImage)
                      : editGroupImage
                  }
                  productName={editGroupName}
                  onChange={(nextUrl, cleared) => {
                    setEditGroupImage(nextUrl);
                    setEditGroupClearImage(Boolean(cleared));
                  }}
                  onError={(msg) => msg && setStatusBanner({ type: 'error', text: msg })}
                />
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2 border-t">
              <button type="button" onClick={() => setEditingGroup(null)} className="h-8 px-3.5 border rounded-md font-bold cursor-pointer">
                {t('إلغاء', 'Cancel')}
              </button>
              <button type="submit" disabled={isSavingGroup} className="h-8 px-4 bg-[#003589] hover:bg-[#0049B0] text-white rounded-md font-black cursor-pointer disabled:opacity-50">
                {isSavingGroup ? t('جاري الحفظ...', 'Saving...') : t('حفظ التعديلات', 'Save Changes')}
              </button>
            </div>
          </form>
        </Modal>

        {/* Edit Group Modal (Name + Parent Department + Independent Image + Description) */}
        <Modal
          isOpen={!!editingCategory}
          onClose={() => setEditingCategory(null)}
          title={`${t('تعديل المجموعة:', 'Edit Group:')} ${editingCategory ? t(editingCategory.name) : ''}`}
          maxWidth="md"
        >
          <form onSubmit={handleSaveCategoryEdit} className="space-y-3 text-xs">
            <div>
              <label className="block font-bold mb-1">{t('القسم الرئيسي التابع له (نقل بين الأقسام):', 'Parent Department:')}</label>
              <select
                value={editCatGroupId}
                onChange={(e) => setEditCatGroupId(e.target.value)}
                className="w-full h-8 border border-slate-300 rounded-md px-2 font-bold bg-white"
              >
                <option value="">{t('-- بدون قسم / عام --', '-- No Department / General --')}</option>
                {sortedGroupsAll.map((g) => (
                  <option key={g.id} value={g.id}>{g.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-bold mb-1">{t('اسم المجموعة: *', 'Group Name: *')}</label>
              <input
                type="text"
                required
                value={editCatName}
                onChange={(e) => setEditCatName(e.target.value)}
                className="w-full h-8 border border-slate-300 rounded-md px-2.5 font-bold"
              />
            </div>
            <div>
              <label className="block font-bold mb-1">{t('الوصف:', 'Description:')}</label>
              <input
                type="text"
                value={editCatDesc}
                onChange={(e) => setEditCatDesc(e.target.value)}
                className="w-full h-8 border border-slate-300 rounded-md px-2.5"
              />
            </div>
            {canChangeTaxImages && (
              <div className="pt-2 border-t">
                <label className="block font-bold mb-1">{t('صورة المجموعة (مستقلة):', 'Group Image (Independent):')}</label>
                <ProductImagePicker
                  value={editCatClearImage ? '' : editCatImage}
                  previewSrc={
                    editCatClearImage
                      ? ''
                      : editCatImage && !/^(?:data:|blob:)/i.test(editCatImage)
                      ? resolveAuthenticatedApiUrl(editCatImage)
                      : editCatImage
                  }
                  productName={editCatName}
                  onChange={(nextUrl, cleared) => {
                    setEditCatImage(nextUrl);
                    setEditCatClearImage(Boolean(cleared));
                  }}
                  onError={(msg) => msg && setStatusBanner({ type: 'error', text: msg })}
                />
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2 border-t">
              <button type="button" onClick={() => setEditingCategory(null)} className="h-8 px-3.5 border rounded-md font-bold cursor-pointer">
                {t('إلغاء', 'Cancel')}
              </button>
              <button type="submit" disabled={isSavingCatEdit} className="h-8 px-4 bg-[#003589] hover:bg-[#0049B0] text-white rounded-md font-black cursor-pointer disabled:opacity-50">
                {isSavingCatEdit ? t('جاري الحفظ...', 'Saving...') : t('حفظ التعديلات', 'Save Changes')}
              </button>
            </div>
          </form>
        </Modal>

        <Modal
          isOpen={!!renamingCategory}
          onClose={() => setRenamingCategory(null)}
          title={`${t('تغيير اسم التصنيف:', 'Rename Category:')} ${renamingCategory?.currentName ? t(renamingCategory.currentName) : ''}`}
          subtitle={t('سيتم تحديث اسم التصنيف في جميع المنتجات المرتبطة به تلقائياً على الخادم', 'The category name will be automatically updated across all linked products on the server')}
          maxWidth="md"
        >
          <form onSubmit={handleConfirmRenameCategory} className="space-y-3 text-xs">
            <div>
              <label className="block font-bold mb-1">{t('الاسم الجديد للتصنيف: *', 'New Category Name: *')}</label>
              <input
                type="text"
                required
                value={renameTargetValue}
                onChange={(e) => setRenameTargetValue(e.target.value)}
                className="w-full h-8 border border-slate-300 rounded-md px-2.5 font-bold"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t">
              <button type="button" onClick={() => setRenamingCategory(null)} className="h-8 px-3.5 border rounded-md font-bold cursor-pointer">
                {t('إلغاء', 'Cancel')}
              </button>
              <button type="submit" disabled={isRenamingCat} className="h-8 px-4 bg-[#003589] hover:bg-[#0049B0] text-white rounded-md font-black cursor-pointer disabled:opacity-50">
                {isRenamingCat ? t('جاري التحديث...', 'Updating...') : t('تطبيق التغيير الشامل', 'Apply Global Rename')}
              </button>
            </div>
          </form>
        </Modal>

        {confirmState && (
          <ConfirmDialog
            isOpen={confirmState.isOpen}
            onClose={() => setConfirmState(null)}
            onConfirm={confirmState.onConfirm}
            title={confirmState.title}
            message={confirmState.message}
            variant={confirmState.variant}
          />
        )}
      </div>
    );
  }

  if (initialTab === 'units') {
    const getUnitLinkedCount = (unit: UnitCatalogItem) => {
      const normU = normalizeArabicSearchText(unit.name);
      return products.filter(
        (p) => p.unitId === unit.id || (!p.unitId && normalizeArabicSearchText(p.baseUnit) === normU)
      ).length;
    };

    return (
      <div className="space-y-2.5">
        <div className="bg-white dark:bg-[#0E1C36] px-3 py-2 rounded-lg border border-slate-200 dark:border-[#21375C] shadow-xs">
          <h2 className="text-base font-black text-[#011E58] dark:text-[#F3F7FC] flex items-center gap-2">
            <Ruler className="w-4 h-4 text-[#003589] dark:text-[#85B8FF]" />
            <span>{t('إدارة الوحدات المسجلة', 'Registered Units Management')}</span>
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-[#97AECE] mt-0.5">
            {t('إضافة وتعديل وبحث وإدارة وحدات الأصناف المسجلة؛ وعند تعديل اسم الوحدة يتحدث في الأصناف الحالية دون المساس بالفواتير التاريخية', 'Add, search, edit, and manage registered item units; unit renames update current products without modifying historical invoices')}
          </p>
        </div>

        {statusBanner && (
          <div className={`px-3 py-2 rounded-lg border text-xs font-bold flex items-center justify-between ${
            statusBanner.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-red-50 border-red-200 text-red-900'
          }`}>
            <span>{statusBanner.text}</span>
            <button onClick={() => setStatusBanner(null)} className="underline text-[11px] cursor-pointer">{t('إغلاق', 'Close')}</button>
          </div>
        )}

        <form onSubmit={handleAddUnitItem} className="bg-white dark:bg-[#0E1C36] p-2.5 rounded-lg border border-slate-200 dark:border-[#21375C] shadow-xs grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs items-end">
          <div>
            <label className="block font-bold mb-1">{t('اسم الوحدة: *', 'Unit Name: *')}</label>
            <input
              type="text"
              required
              value={newUnitName}
              onChange={(e) => setNewUnitName(e.target.value)}
              className="w-full h-8 border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] rounded-md px-2.5 font-bold"
            />
          </div>
          <div>
            <label className="block font-bold mb-1">{t('الرمز المختصر (اختياري):', 'Short Code (Optional):')}</label>
            <input
              type="text"
              value={newUnitCode}
              onChange={(e) => setNewUnitCode(e.target.value)}
              className="w-full h-8 border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] rounded-md px-2.5 font-mono"
            />
          </div>
          <div>
            <label className="block font-bold mb-1">{t('ملاحظات (اختياري):', 'Notes (Optional):')}</label>
            <input
              type="text"
              value={newUnitNotes}
              onChange={(e) => setNewUnitNotes(e.target.value)}
              className="w-full h-8 border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] rounded-md px-2.5"
            />
          </div>
          <button type="submit" disabled={isSavingUnits} className="h-8 px-3.5 bg-[#003589] hover:bg-[#0049B0] text-white rounded-md font-black cursor-pointer disabled:opacity-50">
            {isSavingUnits ? t('جاري الحفظ...', 'Saving...') : t('+ إضافة وحدة جديدة', '+ Add New Unit')}
          </button>
        </form>

        <UnifiedDataTable<UnitCatalogItem>
          title={t('الوحدات المسجلة', 'Registered Units')}
          data={productUnits || []}
          rowKey={(u) => u.id}
          serverEntity="product_units"
          serverSortMap={{ name: 'name' }}
          defaultPageSize={30}
          compact
          searchPlaceholder={t('بحث باسم الوحدة أو جزء منه...', 'Search by unit name or partial name...')}
          searchFilter={(u, q) =>
            normalizeArabicSearchText(`${u.name} ${t(u.name)} ${u.shortCode || ''} ${u.notes || ''}`).includes(normalizeArabicSearchText(q))
          }
          exportFilename="TEJARTY_STORE_Units"
          pdfTitle={t('إدارة الوحدات المسجلة', 'Registered Units')}
          emptyTitle={t('لا توجد وحدات مسجلة بعد — أضف أول وحدة من النموذج أعلاه أو مباشرة من شاشة الصنف', 'No registered units yet — add your first unit above or directly from the product screen')}
          columns={[
            {
              key: 'name',
              header: t('اسم الوحدة', 'Unit Name'),
              sortable: true,
              sortValue: (u) => u.name,
              exportValue: (u) => t(u.name),
              render: (u) => <span className="font-black text-slate-900 dark:text-[#F3F7FC]">{t(u.name)}</span>,
            },
            {
              key: 'shortCode',
              header: t('الرمز', 'Code'),
              exportValue: (u) => u.shortCode || '-',
              render: (u) => <span className="font-mono text-[#011E58] dark:text-[#85B8FF] font-bold">{u.shortCode || '-'}</span>,
            },
            {
              key: 'linkedProducts',
              header: t('الأصناف المرتبطة', 'Linked Products'),
              align: 'center',
              sortable: true,
              sortValue: (u) => getUnitLinkedCount(u),
              exportValue: (u) => getUnitLinkedCount(u),
              render: (u) => (
                <span className="font-mono font-bold text-[#011E58] dark:text-[#F3F7FC] tabular-nums">
                  {fmt(getUnitLinkedCount(u))} {t('صنف', 'items')}
                </span>
              ),
            },
            {
              key: 'notes',
              header: t('ملاحظات', 'Notes'),
              exportValue: (u) => (u.notes ? t(u.notes) : '-'),
              render: (u) => <span className="text-slate-600 dark:text-[#97AECE]">{u.notes ? t(u.notes) : '-'}</span>,
            },
            {
              key: 'status',
              header: t('الحالة', 'Status'),
              align: 'center',
              exportValue: (u) => (u.status !== 'suspended' ? t('نشط', 'Active') : t('موقوف', 'Suspended')),
              render: (u) => (
                <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${u.status !== 'suspended' ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-slate-100 text-slate-600'}`}>
                  {u.status !== 'suspended' ? t('نشط', 'Active') : t('موقوف', 'Suspended')}
                </span>
              ),
            },
            {
              key: 'actions',
              header: t('الإجراءات', 'Actions'),
              align: 'center',
              render: (u) => (
                <div className="flex items-center justify-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingUnit(u);
                      setEditUnitName(u.name);
                      setEditUnitCode(u.shortCode || '');
                      setEditUnitNotes(u.notes || '');
                    }}
                    className="px-2 py-1 rounded-md bg-[#EEF3FA] hover:bg-[#DCE6F5] text-[#011E58] font-bold border border-[#DCE6F5] cursor-pointer"
                  >
                    {t('تعديل', 'Edit')}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await toggleProductUnitStatus(u.id);
                      if (!res.success && res.error) {
                        setStatusBanner({ type: 'error', text: t(res.error) });
                      }
                    }}
                    className="px-2 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold cursor-pointer"
                  >
                    {u.status !== 'suspended' ? t('إيقاف', 'Suspend') : t('تفعيل', 'Activate')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmState({
                        isOpen: true,
                        title: t('حذف الوحدة', 'Delete Unit'),
                        message: isLtr
                          ? `Are you sure you want to delete unit (${u.name})? Deletion is blocked if linked to existing products.`
                          : `هل تريد حذف الوحدة (${u.name})؟ (يُمنع الحذف إذا كانت مرتبطة بأصناف حالية).`,
                        variant: 'danger',
                        onConfirm: async () => {
                          setConfirmState(null);
                          const res = await deleteProductUnit(u.id);
                          if (!res.success) {
                            setStatusBanner({ type: 'error', text: res.error ? t(res.error) : t('تعذر حذف الوحدة', 'Cannot delete unit') });
                          } else {
                            setStatusBanner({ type: 'success', text: `${t('تم حذف الوحدة:', 'Unit deleted:')} (${u.name})` });
                          }
                        },
                      });
                    }}
                    className="p-1.5 text-red-600 hover:bg-red-50 rounded-lg cursor-pointer"
                    title={t('حذف الوحدة', 'Delete Unit')}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ),
            },
          ]}
        />

        <Modal
          isOpen={!!editingUnit}
          onClose={() => setEditingUnit(null)}
          title={`${t('تعديل الوحدة:', 'Edit Unit:')} ${editingUnit?.name || ''}`}
          subtitle={t('سيتم تحديث اسم الوحدة في الأصناف الحالية المرتبطة بها تلقائيًا دون تعديل الفواتير التاريخية', 'Renaming updates current linked products without changing historical invoices')}
          maxWidth="md"
        >
          <form onSubmit={handleSaveUnitEdit} className="space-y-3 text-xs">
            <div>
              <label className="block font-bold mb-1">{t('اسم الوحدة: *', 'Unit Name: *')}</label>
              <input
                type="text"
                required
                value={editUnitName}
                onChange={(e) => setEditUnitName(e.target.value)}
                className="w-full h-8 border border-slate-300 rounded-md px-2.5 font-bold"
              />
            </div>
            <div>
              <label className="block font-bold mb-1">{t('الرمز المختصر:', 'Short Code:')}</label>
              <input
                type="text"
                value={editUnitCode}
                onChange={(e) => setEditUnitCode(e.target.value)}
                className="w-full h-8 border border-slate-300 rounded-md px-2.5 font-mono"
              />
            </div>
            <div>
              <label className="block font-bold mb-1">{t('ملاحظات:', 'Notes:')}</label>
              <input
                type="text"
                value={editUnitNotes}
                onChange={(e) => setEditUnitNotes(e.target.value)}
                className="w-full h-8 border border-slate-300 rounded-md px-2.5"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t">
              <button type="button" onClick={() => setEditingUnit(null)} className="h-8 px-3.5 border rounded-md font-bold cursor-pointer">
                {t('إلغاء', 'Cancel')}
              </button>
              <button type="submit" disabled={isSavingUnitEdit} className="h-8 px-4 bg-[#003589] hover:bg-[#0049B0] text-white rounded-md font-black cursor-pointer disabled:opacity-50">
                {isSavingUnitEdit ? t('جاري الحفظ...', 'Saving...') : t('حفظ التعديلات', 'Save Changes')}
              </button>
            </div>
          </form>
        </Modal>

        {confirmState && (
          <ConfirmDialog
            isOpen={confirmState.isOpen}
            onClose={() => setConfirmState(null)}
            onConfirm={confirmState.onConfirm}
            title={confirmState.title}
            message={confirmState.message}
            variant={confirmState.variant}
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 bg-white dark:bg-[#0E1C36] px-2.5 py-2 rounded-lg border border-slate-200 dark:border-[#21375C]">
        <div>
          <h2 className="text-sm font-black text-[#011E58] dark:text-[#F3F7FC] tracking-tight">{t('إدارة المخازن والمنتجات الغذائية', 'Warehouses & Food Products Management')}</h2>
          <p className="text-[11px] text-slate-500 dark:text-[#97AECE]">
            {t('متابعة أرصدة السلع، أسعار الجملة، التحويلات بين المستودعات، والجرد', 'Monitor stock balances, wholesale prices, inter-warehouse transfers, and stocktaking')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handlePrintProductsList}
            className="flex items-center gap-1.5 h-8 px-2.5 bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E] rounded-md text-xs font-bold hover:bg-[#DCE6F5] dark:hover:bg-[#1A3461] text-[#011E58] dark:text-[#85B8FF] cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5 text-[#003589] dark:text-[#85B8FF]" />
            <span>{t('طباعة', 'Print')}</span>
          </button>

          <button
            onClick={handleExportExcel}
            className="flex items-center gap-1.5 h-8 px-2.5 border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] rounded-md text-xs font-bold hover:bg-slate-50 dark:hover:bg-[#1A3461] text-slate-700 dark:text-[#DCE6F5] cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#003589] dark:text-[#85B8FF]" />
            <span>{t('تصدير Excel', 'Export Excel')}</span>
          </button>

          {canManageInv && onNavigate && (
            <button
              type="button"
              onClick={() => {
                try {
                  sessionStorage.setItem('tejarty_excel_import_entity', 'products');
                } catch {}
                onNavigate('excel-import');
              }}
              className="flex items-center gap-1.5 h-8 px-2.5 border border-emerald-600/30 dark:border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/40 rounded-md text-xs font-bold hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-emerald-800 dark:text-emerald-300 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>{t('استيراد من Excel', 'Import Excel')}</span>
            </button>
          )}

          <button
            onClick={() => {
              setTransferProdId('');
              setTransferGroupFilter('');
              setTransferCatFilter('');
              setFromWhId('');
              setToWhId('');
              setTransferModalError(null);
              setIsTransferModalOpen(true);
            }}
            className="flex items-center gap-1.5 h-8 px-2.5 bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E] text-[#011E58] dark:text-[#85B8FF] rounded-md text-xs font-bold hover:bg-[#DCE6F5] dark:hover:bg-[#1A3461] transition-colors cursor-pointer"
          >
            <ArrowLeftRight className="w-3.5 h-3.5 text-[#003589] dark:text-[#85B8FF]" />
            <span>{t('تحويل بين المستودعات', 'Warehouse Transfer')}</span>
          </button>

          <button
            onClick={handleOpenAdd}
            className="flex items-center gap-1.5 h-8 px-3 bg-[#003589] hover:bg-[#0049B0] text-white rounded-md text-xs font-black shadow-xs active:scale-95 transition-all cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t('إضافة صنف جديد', 'Add New Product')}</span>
          </button>
        </div>
      </div>

      {/* Compact Inventory Summary Ledger Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200 dark:bg-[#21375C] border border-slate-200 dark:border-[#21375C] rounded-lg overflow-hidden text-xs">
        <div className="bg-white dark:bg-[#0E1C36] px-2.5 py-1.5">
          <div className="text-[11px] font-bold text-slate-500 dark:text-[#A9BCD9]">{t('إجمالي الأصناف النشطة', 'Total Active Products')}</div>
          <div className="text-sm font-black font-mono tabular-nums text-[var(--tejarty-navy-950)] dark:text-[#F3F7FC]">
            {fmt(inventoryStats.activeCount)} <span className="text-[10px] font-sans text-slate-500 dark:text-[#97AECE]">{t('صنف', 'items')}</span>
          </div>
        </div>
        <div className="bg-white dark:bg-[#0E1C36] px-2.5 py-1.5">
          <div className="text-[11px] font-bold text-slate-500 dark:text-[#A9BCD9]">{t('أصناف عند حد الطلب الأدنى', 'Items at Low Stock')}</div>
          <div className="text-sm font-black font-mono tabular-nums text-rose-700 dark:text-rose-400">
            {fmt(inventoryStats.lowCount)} <span className="text-[10px] font-sans text-slate-500 dark:text-[#97AECE]">{t('صنف', 'items')}</span>
          </div>
        </div>
        <div className="bg-white dark:bg-[#0E1C36] px-2.5 py-1.5">
          <div className="text-[11px] font-bold text-slate-500 dark:text-[#A9BCD9]">{t('تقييم المخزون (تكلفة)', 'Inventory Valuation (Cost)')}</div>
          <div className="text-sm font-black font-mono tabular-nums text-[var(--tejarty-royal-700)] dark:text-[#85B8FF]">
            {fmt(inventoryStats.totalCostValue)} <span className="text-[10px] font-sans text-slate-500 dark:text-[#97AECE]">{t(settings.currency)}</span>
          </div>
        </div>
        <div className="bg-white dark:bg-[#0E1C36] px-2.5 py-1.5">
          <div className="text-[11px] font-bold text-slate-500 dark:text-[#A9BCD9]">{t('المستودعات المسجلة', 'Registered Warehouses')}</div>
          <div className="text-sm font-black font-mono tabular-nums text-slate-900 dark:text-[#F3F7FC]">
            {fmt(inventoryStats.warehouseCount)} <span className="text-[10px] font-sans text-slate-500 dark:text-[#97AECE]">{t('مستودع', 'warehouses')}</span>
          </div>
        </div>
      </div>

      {statusBanner && (
        <div className={`px-3 py-1.5 rounded-lg border text-xs font-bold flex items-center justify-between ${
          statusBanner.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-red-50 border-red-200 text-red-900'
        }`}>
          <span>{statusBanner.text}</span>
          <button onClick={() => setStatusBanner(null)} className="underline text-[11px] cursor-pointer">{t('إغلاق', 'Close')}</button>
        </div>
      )}

      {/* Products Table */}
      <UnifiedDataTable<Product>
        title={t('قائمة الأصناف وأرصدة المخازن', 'Products List & Warehouse Stock')}
        subtitle={`${t('إجمالي الأصناف المعروضة:', 'Displayed Products:')} ${fmt(filteredProducts.length)} ${t('صنف', 'items')}`}
        data={filteredProducts}
        serverEntity="products"
        serverFilters={{
          groupId: groupFilter !== 'all' ? groupFilter : undefined,
          categoryId: categoryFilter !== 'all' ? categoryFilter : undefined,
        }}
        serverSortMap={{
          name: 'name',
          code: 'code',
          sellingPrice: 'sellingPrice',
        }}
        rowKey={(prod) => prod.id}
        onRowClick={(prod) => setPreviewProduct(prod)}
        compact
        searchValue={searchTerm}
        onSearchChange={setSearchTerm}
        searchPlaceholder={t('بحث بالاسم أو الباركود أو الكود أو التصنيف...', 'Search by name, barcode, code, or category...')}
        exportFilename="TEJARTY_STORE_Products"
        pdfTitle={t('قائمة الأصناف وأرصدة المخازن', 'Products List & Warehouse Stock')}
        emptyTitle={t('لا توجد أصناف غذائية مطابقة للبحث أو لم تتم إضافة أصناف بعد', 'No matching food products found or none added yet')}
        rowClassName={(prod) => prod.status !== 'active' ? 'opacity-65 bg-slate-50 dark:bg-[#101E38]' : ''}
        toolbarFilters={
          <div className="awlad-filter-row w-full text-xs flex-wrap">
            <div className="w-full sm:w-auto sm:flex-[1.8] min-w-[180px]">
              <LinkedGroupCategoryFilter
                productGroups={productGroups}
                categories={categoryList}
                selectedGroupId={groupFilter}
                selectedCategoryId={categoryFilter}
                onGroupChange={setGroupFilter}
                onCategoryChange={setCategoryFilter}
                compact
              />
            </div>
            <div className="w-full sm:w-auto sm:flex-1 min-w-[135px]">
              <SearchableFilterSelect
                id="inv-prod-brand"
                inlinePrefix={t('العلامة', 'Brand')}
                value={brandFilter}
                onChange={setBrandFilter}
                options={brandOptions}
                allOptionLabel={t('الكل', 'All')}
                allOptionValue="all"
                allowClear
                buttonClassName="rounded-md h-7 min-h-[28px] text-[11px]"
              />
            </div>
            <div className="w-full sm:w-auto sm:flex-1 min-w-[135px]">
              <SearchableFilterSelect
                id="inv-prod-class1"
                inlinePrefix={t('تصنيف 1', 'Class 1')}
                value={class1Filter}
                onChange={setClass1Filter}
                options={class1Options}
                allOptionLabel={t('الكل', 'All')}
                allOptionValue="all"
                allowClear
                buttonClassName="rounded-md h-7 min-h-[28px] text-[11px]"
              />
            </div>
            <div className="w-full sm:w-auto sm:flex-1 min-w-[135px]">
              <SearchableFilterSelect
                id="inv-prod-class2"
                inlinePrefix={t('تصنيف 2', 'Class 2')}
                value={class2Filter}
                onChange={setClass2Filter}
                options={class2Options}
                allOptionLabel={t('الكل', 'All')}
                allOptionValue="all"
                allowClear
                buttonClassName="rounded-md h-7 min-h-[28px] text-[11px]"
              />
            </div>
            <div className="w-full sm:w-auto sm:flex-1 min-w-[140px]">
              <SearchableFilterSelect
                id="inv-prod-wh"
                inlinePrefix={t('المستودع', 'Warehouse')}
                value={warehouseFilter}
                onChange={setWarehouseFilter}
                options={warehouses.map((w) => ({
                  value: w.id,
                  label: t(w.name),
                  subtitle: w.code,
                }))}
                allOptionLabel={t('الكل', 'All')}
                allOptionValue="all"
                allowClear
                buttonClassName="rounded-md h-7 min-h-[28px] text-[11px]"
              />
            </div>
            <select
              aria-label={t('تصفية حسب حالة الصنف', 'Filter by item status')}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
              className="h-7 w-full sm:w-auto sm:flex-1 min-w-[125px] bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1.5 text-[11px] font-bold text-slate-800 dark:text-[#EEF4FC] focus:outline-hidden focus:border-[var(--tejarty-royal-700)]"
            >
              <option value="all">{t('كل الحالات', 'All Statuses')}</option>
              <option value="active">{t('نشط فقط', 'Active Only')}</option>
              <option value="archived">{t('غير نشط / موقوف', 'Inactive Only')}</option>
            </select>
            <select
              aria-label={t('تصفية حسب حالة المخزون', 'Filter by stock status')}
              value={stockHealthFilter}
              onChange={(e) => setStockHealthFilter(e.target.value as any)}
              className="h-7 w-full sm:w-auto sm:flex-1 min-w-[130px] sm:max-w-[170px] bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1.5 text-[11px] font-bold text-slate-800 dark:text-[#EEF4FC] focus:outline-hidden focus:border-[var(--tejarty-royal-700)]"
            >
              <option value="all">{t('كل حالات المخزون', 'All Stock Statuses')}</option>
              <option value="low">{t('نقص مخزون (حد أدنى)', 'Low Stock (Min Level)')}</option>
              <option value="ok">{t('متوفر كافي', 'Sufficient Stock')}</option>
              <option value="inactive">{t('أصناف موقوفة', 'Suspended Items')}</option>
            </select>
          </div>
        }
        columns={[
          {
            key: 'code',
            header: t('الكود / الباركود', 'Code / Barcode'),
            sortable: true,
            sortValue: (prod) => prod.code,
            exportValue: (prod) => `${prod.code} ${prod.barcode || ''}`.trim(),
            render: (prod) => {
              const imgSrc = resolveProductMediaUrl(prod, cachedProductMedia);
              return (
                <div className="inline-flex items-center gap-2 font-mono whitespace-nowrap">
                  {imgSrc ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setLightboxImage({ src: imgSrc, title: prod.name });
                      }}
                      className="w-7 h-7 rounded-md bg-slate-100 border border-slate-200 overflow-hidden shrink-0 cursor-pointer hover:ring-2 hover:ring-[#003589]/40"
                      title={t('معاينة الصورة', 'Preview Image')}
                    >
                      <img src={imgSrc} alt={prod.name} className="w-full h-full object-cover" loading="lazy" />
                    </button>
                  ) : (
                    <div className="w-7 h-7 rounded-md bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-400 shrink-0">
                      <Package className="w-3.5 h-3.5" />
                    </div>
                  )}
                  <span className="font-bold text-blue-950">{prod.code}</span>
                  {prod.barcode && <span className="text-[10px] text-slate-400">· {prod.barcode}</span>}
                </div>
              );
            },
          },
          {
            key: 'name',
            header: t('اسم الصنف', 'Product Name'),
            sortable: true,
            sortValue: (prod) => prod.name,
            exportValue: (prod) => prod.name,
            render: (prod) => (
              <span className="font-bold text-slate-900 text-xs inline-flex items-center gap-1 whitespace-nowrap">
                <span>{prod.name}</span>
                {prod.status !== 'active' && (
                  <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 text-[9px]">{t('موقوف', 'Suspended')}</span>
                )}
              </span>
            ),
          },
          {
            key: 'category',
            header: t('المجموعة / التصنيف', 'Group / Category'),
            sortable: true,
            sortValue: (prod) => `${prod.groupName || ''} ${prod.category || ''}`,
            exportValue: (prod) => [prod.groupName, prod.category ? t(prod.category) : ''].filter(Boolean).join(' / '),
            render: (prod) => (
              <div className="flex flex-wrap items-center gap-1">
                {prod.groupName && (
                  <span className="px-1.5 py-0.5 rounded bg-[#EEF3FA] text-[#011E58] border border-[#DCE6F5] font-black text-[10px]">
                    {prod.groupName}
                  </span>
                )}
                {prod.category ? (
                  <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-bold text-[10px]">
                    {t(prod.category)}
                  </span>
                ) : !prod.groupName ? (
                  <span className="text-slate-400 text-[10px]">—</span>
                ) : null}
              </div>
            ),
          },
          {
            key: 'classifications',
            header: t('التصنيف 1 / التصنيف 2', 'Class 1 / Class 2'),
            sortable: true,
            sortValue: (prod) => `${prod.class1 || ''} ${prod.class2 || ''}`,
            exportValue: (prod) => [prod.class1, prod.class2].filter(Boolean).join(' | '),
            render: (prod) => (
              <div className="flex flex-wrap items-center gap-1">
                {prod.class1 && (
                  <span className="px-1.5 py-0.5 rounded bg-[#EEF3FA] text-[#003589] border border-[#DCE6F5] font-bold text-[10px]">
                    {prod.class1}
                  </span>
                )}
                {prod.class2 && (
                  <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 font-bold text-[10px]">
                    {prod.class2}
                  </span>
                )}
                {!prod.class1 && !prod.class2 && <span className="text-slate-400 text-[10px]">—</span>}
              </div>
            ),
          },
          {
            key: 'baseUnit',
            header: t('الوحدة', 'Unit'),
            sortable: true,
            sortValue: (prod) => prod.baseUnit || '',
            exportValue: (prod) => t(prod.baseUnit),
            render: (prod) => (
              <span className="px-2 py-0.5 rounded bg-[#EEF3FA] text-[#011E58] text-[11px] font-bold border border-[#DCE6F5]">
                {t(prod.baseUnit)}
              </span>
            ),
          },
          ...(canViewPurchaseCost
            ? [
                {
                  key: 'purchasePrice',
                  header: t('سعر شراء الوحدة', 'Unit Purchase Price'),
                  align: 'center' as const,
                  sortable: true,
                  sortValue: (prod: Product) => prod.purchasePrice,
                  exportValue: (prod: Product) => prod.purchasePrice,
                  render: (prod: Product) => (
                    <span className="font-mono font-bold text-slate-700 tabular-nums">
                      {fmt(Number(prod.purchasePrice.toFixed(2)))}
                    </span>
                  ),
                },
              ]
            : []),
          {
            key: 'sellingPrice',
            header: t('سعر بيع الوحدة', 'Unit Selling Price'),
            align: 'center',
            sortable: true,
            sortValue: (prod) => prod.sellingPrice,
            exportValue: (prod) => prod.sellingPrice,
            render: (prod) => <span className="font-mono font-black text-[#011E58] tabular-nums">{fmt(Number(prod.sellingPrice.toFixed(2)))} {t(settings.currency)}</span>,
          },
          {
            key: 'totalStock',
            header: warehouseFilter === 'all' ? t('الرصيد الإجمالي', 'Total Stock') : t('رصيد المستودع', 'Warehouse Stock'),
            align: 'center',
            sortable: true,
            sortValue: (prod) => warehouseFilter === 'all'
              ? Object.values(prod.stockPerWarehouse || {}).reduce((a, b) => a + b, 0)
              : Number(prod.stockPerWarehouse?.[warehouseFilter] || 0),
            exportValue: (prod) => warehouseFilter === 'all'
              ? Object.values(prod.stockPerWarehouse || {}).reduce((a, b) => a + b, 0)
              : Number(prod.stockPerWarehouse?.[warehouseFilter] || 0),
            render: (prod) => {
              const totalStock = warehouseFilter === 'all'
                ? Object.values(prod.stockPerWarehouse || {}).reduce((a, b) => a + b, 0)
                : Number(prod.stockPerWarehouse?.[warehouseFilter] || 0);
              return (
                <span className="font-mono font-black text-sm tabular-nums">
                  {fmt(totalStock)} <span className="text-[10px] font-normal text-slate-500">{t(prod.baseUnit)}</span>
                </span>
              );
            },
          },
          {
            key: 'stockHealth',
            header: t('حالة المخزون', 'Stock Health'),
            align: 'center',
            exportValue: (prod) => {
              const totalStock = warehouseFilter === 'all'
                ? Object.values(prod.stockPerWarehouse || {}).reduce((a, b) => a + b, 0)
                : Number(prod.stockPerWarehouse?.[warehouseFilter] || 0);
              return totalStock <= prod.minStockLevel ? t('نقص مخزون', 'Low Stock') : t('متوفر كافي', 'Sufficient');
            },
            render: (prod) => {
              const totalStock = warehouseFilter === 'all'
                ? Object.values(prod.stockPerWarehouse || {}).reduce((a, b) => a + b, 0)
                : Number(prod.stockPerWarehouse?.[warehouseFilter] || 0);
              const isLow = totalStock <= prod.minStockLevel;
              return isLow ? (
                <span className="px-2 py-0.5 rounded bg-red-100 text-red-800 font-bold text-[10px] border border-red-300">
                  {t('نقص مخزون', 'Low Stock')} ({t('حد أدنى:', 'Min:')} {fmt(prod.minStockLevel)})
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                  {t('متوفر كافي', 'Sufficient')}
                </span>
              );
            },
          },
          {
            key: 'actions',
            header: t('الإجراءات', 'Actions'),
            align: 'center',
            render: (prod) => (
              <div className="flex items-center justify-center gap-1 flex-wrap">
                {onOpenItemMovementReport && (
                  <button
                    type="button"
                    onClick={() => onOpenItemMovementReport(prod.id)}
                    className="px-2 py-1 rounded-md bg-[#EEF3FA] text-[#011E58] hover:bg-[#DCE6F5] border border-[#DCE6F5] text-[11px] font-bold cursor-pointer"
                    title={t('تقرير حركة الصنف المفصل', 'Detailed Item Movement Report')}
                  >
                    {t('حركة الصنف', 'Movement')}
                  </button>
                )}
                {canManageInv && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setAdjustProdId(prod.id);
                        setAdjustNewQty(Number(prod.stockPerWarehouse?.[adjustWhId] || 0));
                        setAdjustModalError(null);
                        setSavedAdjustDoc(null);
                        setIsAdjustModalOpen(true);
                      }}
                      className="p-1 rounded-lg text-slate-500 hover:text-blue-900 hover:bg-slate-100 text-[11px] font-bold cursor-pointer"
                      title={t('تسوية جردية', 'Stock Adjustment')}
                    >
                      {t('تسوية', 'Adjust')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDamageProdId(prod.id);
                        setDamageModalError(null);
                        setSavedDamageDoc(null);
                        setIsDamageModalOpen(true);
                      }}
                      className="p-1 rounded-lg text-amber-600 hover:bg-amber-50 text-[11px] font-bold cursor-pointer"
                      title={t('إثبات تالف', 'Record Damaged')}
                    >
                      {t('تالف', 'Damaged')}
                    </button>
                  </>
                )}
                {canEditProduct && (
                  <button
                    type="button"
                    onClick={() => handleOpenEdit(prod)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-blue-900 hover:bg-slate-100 cursor-pointer"
                    title={t('تعديل', 'Edit')}
                  >
                    <Edit className="w-4 h-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setConfirmState({
                      isOpen: true,
                      title: prod.status === 'active' ? t('إيقاف الصنف', 'Suspend Product') : t('تفعيل الصنف', 'Activate Product'),
                      message: isLtr
                        ? `Do you want to ${prod.status === 'active' ? 'suspend' : 'reactivate'} product (${prod.name})?`
                        : `هل تريد ${prod.status === 'active' ? 'إيقاف' : 'إعادة تفعيل'} الصنف (${prod.name})؟`,
                      variant: 'warning',
                      onConfirm: async () => {
                        setConfirmState(null);
                        const res = await toggleProductStatus(prod.id);
                        if (!res.success) {
                          setStatusBanner({ type: 'error', text: res.error ? t(res.error) : t('تعذر تغيير حالة الصنف', 'Unable to update product status') });
                        }
                      },
                    });
                  }}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-amber-700 hover:bg-amber-50 cursor-pointer"
                  title={prod.status === 'active' ? t('إيقاف مؤقت', 'Suspend') : t('تفعيل', 'Activate')}
                >
                  <Power className="w-4 h-4" />
                </button>
                {canDeleteProduct && (
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmState({
                        isOpen: true,
                        title: t('حذف الصنف من قاعدة البيانات', 'Delete Product from Database'),
                        message: isLtr
                          ? `Are you sure you want to permanently delete product (${prod.name})? (Deletion is blocked if linked to previous invoices or movements).`
                          : `هل أنت متأكد من حذف الصنف (${prod.name}) نهائياً؟ (لن يُسمح بالحذف إذا كان الصنف مرتبطاً بفواتير أو حركات سابقة).`,
                        variant: 'danger',
                        onConfirm: async () => {
                          setConfirmState(null);
                          const res = await deleteProduct(prod.id);
                          if (!res.success) {
                            setStatusBanner({ type: 'error', text: res.error ? t(res.error) : t('لا يمكن حذف الصنف لارتباطه بعمليات مسجلة', 'Cannot delete product linked to existing transactions') });
                          } else {
                            setStatusBanner({ type: 'success', text: `${t('تم حذف الصنف', 'Product deleted:')} (${prod.name})` });
                          }
                        },
                      });
                    }}
                    className="p-1.5 rounded-lg text-red-400 hover:text-red-700 hover:bg-red-50 cursor-pointer"
                    title={t('حذف الصنف', 'Delete Product')}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            ),
          },
        ]}
      />

      {/* Add / Edit Product Modal */}
      <Modal
        isOpen={isAddModalOpen}
        onClose={() => {
          setIsProductFormDirty(false);
          setIsAddModalOpen(false);
        }}
        title={editingProduct ? t('تعديل بيانات الصنف', 'Edit Product Details') : t('إضافة صنف جديد', 'Add New Product')}
        subtitle={t('بطاقة تعريف الصنف، التسعير، وحدات التعبئة، وصورة المتجر الدائمة', 'Product identity, wholesale pricing tiers, packaging units, and persistent storefront image')}
        maxWidth="6xl"
        footer={
          <DocumentActionFooter
            isSaving={isSavingProduct}
            canSave={(editingProduct ? canEditProduct : canAddProduct) && (!savedProductDoc || isProductFormDirty)}
            saveDisabledReason={!(editingProduct ? canEditProduct : canAddProduct) ? t('ليس لديك صلاحية حفظ بيانات الأصناف', 'You do not have permission to save products') : undefined}
            canPrint={canPrintDoc}
            savedDoc={savedProductDoc?.meta || null}
            isDirtyAfterSave={isProductFormDirty}
            onSaveDraft={!editingProduct && !savedProductDoc ? () => void submitProductSave(true) : undefined}
            saveDraftLabel={t('حفظ وإضافة صنف آخر', 'Save & Add Another')}
            canSaveDraft={canAddProduct}
            onSave={() => void submitProductSave(false)}
            saveLabel={editingProduct ? t('حفظ التعديلات', 'Save Changes') : t('حفظ', 'Save')}
            onPrint={() => {
              if (savedProductDoc && !isProductFormDirty && canPrintDoc) {
                handlePrintProductCard(savedProductDoc.product);
              }
            }}
            printLabel={t('طباعة بطاقة الصنف', 'Print Product Card')}
            onNewDocument={canAddProduct ? handleOpenAdd : undefined}
            newDocumentLabel={t('صنف جديد', 'New Product')}
            onClose={() => {
              setIsProductFormDirty(false);
              setIsAddModalOpen(false);
            }}
          />
        }
      >
        <form
          id="inventory-product-form"
          onSubmit={handleSaveProduct}
          onKeyDown={(e) => handleFormEnterAdvance(e)}
          className="space-y-3 text-xs"
        >
          {productModalError && (
            <div className="p-2 rounded-lg bg-red-50 dark:bg-red-500/15 border border-red-200 dark:border-red-500/30 text-red-800 dark:text-red-300 font-bold">
              {productModalError}
            </div>
          )}
          {modalNoticeBanner && (
            <div className="p-2 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-emerald-800 dark:text-emerald-300 font-bold flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" />
                {modalNoticeBanner}
              </span>
              <button type="button" onClick={() => setModalNoticeBanner(null)} className="underline text-[11px] cursor-pointer">
                {t('إغلاق')}
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
            {/* Main Left/Right Form Columns (8 cols) */}
            <div className="lg:col-span-8 space-y-2.5">
              {/* Row 1: Identity & Status */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 bg-slate-50/80 dark:bg-[#10203D] p-2.5 rounded-lg border border-slate-200 dark:border-[#21375C]">
                <div className="sm:col-span-8">
                  <label className="block font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">{t('1. اسم الصنف: *', '1. Product Name: *')}</label>
                  <input
                    type="text"
                    required
                    value={formData.name}
                    onChange={(e) => updateProductField((p) => ({ ...p, name: e.target.value }))}
                    placeholder={t('مثال: شيبسي عائلي ملح 10 جم', 'e.g. Chipsy Family Salt')}
                    className="w-full h-8 bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded-md px-2.5 font-bold text-slate-900 dark:text-[#F3F7FC] focus:border-blue-700 outline-hidden"
                  />
                </div>
                <div className="sm:col-span-4">
                  <label className="block font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">{t('حالة الصنف:', 'Item Status:')}</label>
                  <select
                    value={formData.status}
                    onChange={(e) => updateProductField((p) => ({ ...p, status: e.target.value as 'active' | 'archived' }))}
                    className="w-full h-8 bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded-md px-2 font-bold text-slate-900 dark:text-[#F3F7FC]"
                  >
                    <option value="active">{t('نشط (ظاهر في الفواتير والمتجر)', 'Active')}</option>
                    <option value="archived">{t('غير نشط (مخفي مؤقتًا)', 'Inactive / Suspended')}</option>
                  </select>
                </div>

                <div className="sm:col-span-4">
                  <label className="block font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">
                    {t('2. كود الصنف (تلقائي): *', '2. Product Code (Auto): *')}
                  </label>
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      required
                      readOnly={Boolean(editingProduct ? codeLockedOnEdit : codeAutoGenerated)}
                      value={formData.code}
                      onChange={(e) => updateProductField((p) => ({ ...p, code: e.target.value }))}
                      className={`flex-1 min-w-0 h-8 border border-slate-300 dark:border-[#2A436E] rounded-md px-2.5 font-mono font-bold ${
                        (editingProduct ? codeLockedOnEdit : codeAutoGenerated)
                          ? 'bg-slate-100 dark:bg-[#0B172C] text-[#011E58] dark:text-[#85B8FF]'
                          : 'bg-white dark:bg-[#0E1C36]'
                      }`}
                    />
                    {editingProduct ? (
                      <button
                        type="button"
                        onClick={() => setCodeLockedOnEdit((prev) => !prev)}
                        className="h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] text-[10px] font-bold text-slate-700 dark:text-[#CBD9EE] cursor-pointer shrink-0"
                        title={codeLockedOnEdit ? t('الكود محمي من التغيير التلقائي — اضغط للتعديل اليدوي', 'Code protected — click to edit') : t('إعادة قفل الكود الأصلي', 'Lock original code')}
                      >
                        {codeLockedOnEdit ? t('تعديل', 'Edit') : t('محمي', 'Locked')}
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setCodeAutoGenerated((prev) => !prev);
                            if (!codeAutoGenerated) {
                              updateProductField((p) => ({ ...p, code: generateAutoCode() }));
                            }
                          }}
                          className="h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] text-[10px] font-bold text-slate-700 dark:text-[#CBD9EE] cursor-pointer shrink-0"
                        >
                          {codeAutoGenerated ? t('يدوي', 'Manual') : t('تلقائي', 'Auto')}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCodeAutoGenerated(true);
                            updateProductField((p) => ({ ...p, code: generateAutoCode() }));
                          }}
                          className="h-8 w-8 rounded-md border border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] flex items-center justify-center text-[#003589] dark:text-[#85B8FF] cursor-pointer shrink-0"
                          title={t('توليد كود جديد', 'Generate next unique code')}
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
                <div className="sm:col-span-4">
                  <label className="block font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">{t('3. الباركود:', '3. Barcode:')}</label>
                  <input
                    type="text"
                    value={formData.barcode}
                    onChange={(e) => updateProductField((p) => ({ ...p, barcode: e.target.value }))}
                    className="w-full h-8 bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded-md px-2.5 font-mono font-bold"
                  />
                </div>
                <div className="sm:col-span-4">
                  <label className="block font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">{t('الشركة / العلامة التجارية:', 'Brand / Company:')}</label>
                  <select
                    value={formData.brandId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      const found = brandCatalogOptions.find((b) => b.id === nextId);
                      updateProductField((p) => ({
                        ...p,
                        brandId: nextId,
                        brand: found ? found.name : nextId ? p.brand : '',
                      }));
                    }}
                    className="w-full h-8 bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded-md px-2 font-bold mb-1"
                  >
                    <option value="">{t('-- اختر الشركة / علامة تجارية --', '-- Select Brand / Company --')}</option>
                    {brandCatalogOptions.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                  {!formData.brandId && (
                    <input
                      type="text"
                      value={formData.brand}
                      onChange={(e) => updateProductField((p) => ({ ...p, brand: e.target.value }))}
                      placeholder={t('أو اكتب اسم العلامة يدوياً...', 'Or type brand manually...')}
                      className="w-full h-7 bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#2A436E] rounded-md px-2 text-[11px] font-bold"
                    />
                  )}
                </div>

                {duplicateWarning && (
                  <div className="sm:col-span-12 px-2.5 py-1.5 rounded-md bg-amber-50 dark:bg-amber-900/20 border border-amber-300 dark:border-amber-600/40 text-amber-800 dark:text-amber-200 text-[11px] font-bold flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>{duplicateWarning}</span>
                  </div>
                )}

                <div className="sm:col-span-12">
                  <label className="block font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">{t('وصف مختصر للصنف (يظهر في بطاقة المتجر):', 'Short Storefront Description:')}</label>
                  <input
                    type="text"
                    value={formData.shortDescription}
                    onChange={(e) => updateProductField((p) => ({ ...p, shortDescription: e.target.value }))}
                    placeholder={t('وصف مختصر للعميل عن العبوة والنكهة والمواصفات...', 'Short customer-facing summary...')}
                    className="w-full h-8 bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded-md px-2.5"
                  />
                </div>
              </div>

              {/* Linked Group -> Category -> Base Unit */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 bg-slate-50 dark:bg-[#10203D] p-2.5 rounded-lg border border-slate-200 dark:border-[#21375C]">
                <SearchableTaxonomySelect
                  label={t('1. القسم الرئيسي', '1. Main Department')}
                  items={productGroups.filter((g) => g.status !== 'suspended' || g.id === formData.groupId)}
                  valueId={formData.groupId}
                  valueText={formData.groupName}
                  allowClear
                  emptyDisplayText={t('بدون قسم رئيسي', 'No Department')}
                  clearLabel={t('بدون قسم رئيسي', 'No Department')}
                  createLabel={t('إضافة قسم رئيسي جديد', 'Add Main Department')}
                  searchPlaceholder={t('بحث باسم القسم الرئيسي...', 'Search main department...')}
                  onChange={({ id, name }) => {
                    const nextGroupId = id || '';
                    const stillValidCat = getScopedCategoriesForGroup(categoryList, nextGroupId || 'all', false).find(
                      (c) => c.id === formData.categoryId
                    );
                    updateProductField((prev) => ({
                      ...prev,
                      groupId: nextGroupId,
                      groupName: name,
                      categoryId: stillValidCat ? prev.categoryId : '',
                      category: stillValidCat ? prev.category : '',
                    }));
                  }}
                  onCreate={async (name) => {
                    const res = await addProductGroup(name);
                    if (res.success && res.productGroup) {
                      return { success: true, item: { id: res.productGroup.id, name: res.productGroup.name } };
                    }
                    return { success: false, error: res.error ? t(res.error) : t('تعذر إضافة المجموعة', 'Unable to add group') };
                  }}
                  onRename={async (id, newName) => {
                    const res = await updateProductGroup(id, { name: newName });
                    if (res.success) {
                      updateProductField((prev) => (prev.groupId === id ? { ...prev, groupName: newName } : prev));
                      return { success: true };
                    }
                    return { success: false, error: res.error ? t(res.error) : t('تعذر تعديل المجموعة', 'Unable to rename group') };
                  }}
                />

                <SearchableTaxonomySelect
                  label={t('2. المجموعة', '2. Group')}
                  items={modalScopedCategories.map((c) => ({
                    id: c.id,
                    name: c.name,
                    subtitle: !formData.groupId && c.groupName ? c.groupName : undefined,
                    status: c.status,
                  }))}
                  valueId={formData.categoryId}
                  valueText={formData.category}
                  allowClear
                  emptyDisplayText={
                    formData.groupId && modalScopedCategories.length === 0
                      ? t('لا توجد مجموعات بهذا القسم', 'No groups in department')
                      : t('اختر المجموعة', 'Select Group')
                  }
                  clearLabel={t('بدون مجموعة', 'No Group')}
                  createLabel={t('إضافة مجموعة جديدة', 'Add New Group')}
                  searchPlaceholder={t('بحث باسم المجموعة...', 'Search group...')}
                  onChange={({ id, name }) => {
                    const cat = id ? categoryList.find((c) => c.id === id) : undefined;
                    const grp = cat?.groupId ? productGroups.find((g) => g.id === cat.groupId) : undefined;
                    updateProductField((prev) => ({
                      ...prev,
                      categoryId: id || '',
                      category: cat?.name || name || '',
                      groupId: prev.groupId || cat?.groupId || '',
                      groupName: prev.groupName || grp?.name || cat?.groupName || '',
                    }));
                  }}
                  onCreate={async (name) => {
                    const res = await addCategory(name, '', formData.groupId || '');
                    if (res.success && res.category) {
                      const cat = res.category;
                      updateProductField((prev) => ({
                        ...prev,
                        groupId: cat.groupId || prev.groupId,
                        groupName: cat.groupName || prev.groupName,
                      }));
                      return { success: true, item: { id: cat.id, name: cat.name } };
                    }
                    return { success: false, error: res.error ? t(res.error) : t('تعذر إضافة التصنيف', 'Unable to add category') };
                  }}
                  onRename={async (id, newName) => {
                    try {
                      await updateCategory(id, { name: newName });
                      updateProductField((prev) => (prev.categoryId === id ? { ...prev, category: newName } : prev));
                      return { success: true };
                    } catch (err: any) {
                      return { success: false, error: err?.message ? t(err.message) : t('تعذر تعديل التصنيف', 'Unable to rename category') };
                    }
                  }}
                />

                <SearchableTaxonomySelect
                  label={t('وحدة البيع الأساسية', 'Base Selling Unit')}
                  required
                  items={modalUnitOptions.map((u) => ({
                    id: u.id,
                    name: u.name,
                    subtitle: u.shortCode || undefined,
                    status: u.status,
                  }))}
                  valueId={formData.unitId}
                  valueText={formData.baseUnit}
                  allowManualText
                  emptyDisplayText={t('اختر أو اكتب الوحدة', 'Select or type unit')}
                  createLabel={t('إضافة وحدة جديدة', 'Add New Unit')}
                  searchPlaceholder={t('بحث باسم الوحدة أو كتابتها...', 'Search or type unit name...')}
                  onChange={({ id, name }) => {
                    updateProductField((prev) => ({
                      ...prev,
                      unitId: id || '',
                      baseUnit: name,
                    }));
                  }}
                  onCreate={async (name) => {
                    const res = await addProductUnit(name);
                    if (res.success && res.productUnit) {
                      return { success: true, item: { id: res.productUnit.id, name: res.productUnit.name } };
                    }
                    return { success: false, error: res.error ? t(res.error) : t('تعذر إضافة الوحدة', 'Unable to add unit') };
                  }}
                  onRename={async (id, newName) => {
                    const res = await updateProductUnit(id, { name: newName });
                    if (res.success) {
                      updateProductField((prev) =>
                        prev.unitId === id || normalizeArabicSearchText(prev.baseUnit) === normalizeArabicSearchText(modalUnitOptions.find((u) => u.id === id)?.name || '')
                          ? { ...prev, unitId: id, baseUnit: newName }
                          : prev
                      );
                      return { success: true };
                    }
                    return { success: false, error: res.error ? t(res.error) : t('تعذر تعديل الوحدة', 'Unable to rename unit') };
                  }}
                />
              </div>

              {/* Pricing & Cost (cost gated by purchase permission) */}
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 bg-slate-50 dark:bg-[#10203D] p-2.5 rounded-lg border border-slate-200 dark:border-[#21375C]">
                {canViewPurchaseCost && (
                  <div>
                    <label className="block font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">{t('سعر شراء / تكلفة الوحدة:', 'Unit Cost / Purchase Price:')}</label>
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      disabled={!canEditBuyPrice}
                      value={formData.purchasePrice}
                      onChange={(e) => updateProductField((p) => ({ ...p, purchasePrice: e.target.value === '' ? '' : Number(e.target.value) }))}
                      className="w-full h-8 bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded-md px-2 font-mono font-bold disabled:opacity-50"
                    />
                  </div>
                )}
                <div>
                  <label className="block font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">{t('سعر البيع الأساسي (جملة): *', 'Base Wholesale Price: *')}</label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    required
                    value={formData.sellingPrice}
                    onChange={(e) => updateProductField((p) => ({ ...p, sellingPrice: e.target.value === '' ? '' : Number(e.target.value) }))}
                    className="w-full h-8 bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded-md px-2 font-mono font-black text-[#011E58] dark:text-[#85B8FF]"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">{t('الحد الأدنى للمخزون (أمان المتجر):', 'Min Stock Alert Level:')}</label>
                  <input
                    type="number"
                    min="0"
                    value={formData.minStockLevel}
                    onChange={(e) => updateProductField((p) => ({ ...p, minStockLevel: e.target.value === '' ? '' : Number(e.target.value) }))}
                    className="w-full h-8 bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded-md px-2 font-mono font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">{t('حد إعادة الطلب:', 'Reorder Level:')}</label>
                  <input
                    type="number"
                    min="0"
                    value={formData.reorderLevel}
                    onChange={(e) => updateProductField((p) => ({ ...p, reorderLevel: e.target.value === '' ? '' : Number(e.target.value) }))}
                    placeholder={t('اختياري', 'Optional')}
                    className="w-full h-8 bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded-md px-2 font-mono font-bold"
                  />
                </div>
              </div>

              {/* Dual-Channel Pricing & Visibility (Wholesale / Retail) */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 bg-blue-50/60 dark:bg-[#10203D] p-2.5 rounded-lg border border-blue-200/80 dark:border-[#21375C]">
                <div>
                  <label className="block font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">
                    {t('سعر بيع الجملة المستقل:', 'Wholesale Price:')}
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    disabled={!canEditWholesale}
                    value={formData.wholesaleSellingPrice}
                    placeholder={formData.sellingPrice !== '' ? String(formData.sellingPrice) : '0'}
                    onChange={(e) =>
                      updateProductField((p) => ({
                        ...p,
                        wholesaleSellingPrice: e.target.value === '' ? '' : Number(e.target.value),
                      }))
                    }
                    className="w-full h-8 bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded-md px-2 font-mono font-bold text-[#011E58] dark:text-[#85B8FF] disabled:opacity-50"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">
                    {t('سعر بيع التجزئة المستقل:', 'Retail Price:')}
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    disabled={!canEditRetail}
                    value={formData.retailSellingPrice}
                    placeholder={formData.sellingPrice !== '' ? String(formData.sellingPrice) : '0'}
                    onChange={(e) =>
                      updateProductField((p) => ({
                        ...p,
                        retailSellingPrice: e.target.value === '' ? '' : Number(e.target.value),
                      }))
                    }
                    className="w-full h-8 bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded-md px-2 font-mono font-bold text-emerald-800 dark:text-emerald-300 disabled:opacity-50"
                  />
                </div>
                <label className="flex items-center gap-2 pt-5 font-bold text-slate-700 dark:text-[#CBD9EE] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={formData.wholesaleVisible}
                    onChange={(e) => updateProductField((p) => ({ ...p, wholesaleVisible: e.target.checked }))}
                    className="w-4 h-4 accent-[#003589] rounded"
                  />
                  <span>{t('ظاهر في قسم الجملة', 'Visible in Wholesale')}</span>
                </label>
                <label className="flex items-center gap-2 pt-5 font-bold text-slate-700 dark:text-[#CBD9EE] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={formData.retailVisible}
                    onChange={(e) => updateProductField((p) => ({ ...p, retailVisible: e.target.checked }))}
                    className="w-4 h-4 accent-emerald-700 rounded"
                  />
                  <span>{t('ظاهر في قسم التجزئة', 'Visible in Retail')}</span>
                </label>
              </div>

              {/* Packaging Units (وحدات البيع والعبوة) */}
              <div className="bg-slate-50 dark:bg-[#10203D] p-2.5 rounded-lg border border-slate-200 dark:border-[#21375C] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-black text-[#011E58] dark:text-[#F3F7FC]">
                    {t('وحدات العبوة والبيع الإضافية (مثل كرتونة / باكت)', 'Additional Packaging Units (e.g. Carton / Pack)')}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      updateProductField((prev) => ({
                        ...prev,
                        units: [
                          ...(prev.units || []),
                          {
                            id: `PU-${Date.now()}-${(prev.units?.length || 0) + 1}`,
                            name: '',
                            conversionFactor: 1,
                            barcode: '',
                            purchasePrice: 0,
                            sellingPrice: 0,
                          },
                        ],
                      }))
                    }
                    className="px-2 py-1 rounded bg-[#EEF3FA] text-[#003589] border border-[#DCE6F5] font-bold hover:bg-[#DCE6F5] cursor-pointer text-[11px]"
                  >
                    + {t('إضافة وحدة عبوة', 'Add Unit')}
                  </button>
                </div>
                {formData.units.length > 0 && (
                  <div className="space-y-1.5">
                    {formData.units.map((u, idx) => (
                      <div key={u.id || idx} className="grid grid-cols-12 gap-1.5 items-center bg-white dark:bg-[#0E1C36] p-1.5 rounded border border-slate-200 dark:border-[#21375C]">
                        <input
                          type="text"
                          placeholder={t('اسم الوحدة', 'Unit name')}
                          value={u.name}
                          onChange={(e) => {
                            const val = e.target.value;
                            updateProductField((prev) => ({
                              ...prev,
                              units: prev.units.map((item, i) => (i === idx ? { ...item, name: val } : item)),
                            }));
                          }}
                          className="col-span-3 h-7 border border-slate-200 dark:border-[#2A436E] rounded px-1.5 font-bold text-[11px]"
                        />
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          placeholder={t('المعامل', 'Factor')}
                          value={u.conversionFactor}
                          onChange={(e) => {
                            const val = Number(e.target.value || 1);
                            updateProductField((prev) => ({
                              ...prev,
                              units: prev.units.map((item, i) => (i === idx ? { ...item, conversionFactor: val } : item)),
                            }));
                          }}
                          className="col-span-2 h-7 border border-slate-200 dark:border-[#2A436E] rounded px-1.5 font-mono text-center text-[11px]"
                        />
                        <input
                          type="text"
                          placeholder={t('باركود الوحدة', 'Barcode')}
                          value={u.barcode || ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            updateProductField((prev) => ({
                              ...prev,
                              units: prev.units.map((item, i) => (i === idx ? { ...item, barcode: val } : item)),
                            }));
                          }}
                          className="col-span-3 h-7 border border-slate-200 dark:border-[#2A436E] rounded px-1.5 font-mono text-[11px]"
                        />
                        {canViewPurchaseCost && (
                          <input
                            type="number"
                            step="0.5"
                            min="0"
                            placeholder={t('شراء', 'Cost')}
                            value={u.purchasePrice ?? ''}
                            onChange={(e) => {
                              const val = Number(e.target.value || 0);
                              updateProductField((prev) => ({
                                ...prev,
                                units: prev.units.map((item, i) => (i === idx ? { ...item, purchasePrice: val } : item)),
                              }));
                            }}
                            className="col-span-1 h-7 border border-slate-200 dark:border-[#2A436E] rounded px-1 font-mono text-center text-[11px]"
                          />
                        )}
                        <input
                          type="number"
                          step="0.5"
                          min="0"
                          placeholder={t('سعر البيع', 'Sell Price')}
                          value={u.sellingPrice ?? ''}
                          onChange={(e) => {
                            const val = Number(e.target.value || 0);
                            updateProductField((prev) => ({
                              ...prev,
                              units: prev.units.map((item, i) => (i === idx ? { ...item, sellingPrice: val } : item)),
                            }));
                          }}
                          className={`${canViewPurchaseCost ? 'col-span-2' : 'col-span-3'} h-7 border border-slate-200 dark:border-[#2A436E] rounded px-1.5 font-mono font-bold text-[#003589] text-center text-[11px]`}
                        />
                        <button
                          type="button"
                          onClick={() =>
                            updateProductField((prev) => ({
                              ...prev,
                              units: prev.units.filter((_, i) => i !== idx),
                            }))
                          }
                          className="col-span-1 h-7 flex items-center justify-center text-red-600 hover:bg-red-50 rounded cursor-pointer"
                          title={t('حذف')}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Wholesale Pricing Tiers (مستويات تسعير الجملة) */}
              <div className="bg-slate-50 dark:bg-[#10203D] p-2.5 rounded-lg border border-slate-200 dark:border-[#21375C] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-black text-[#011E58] dark:text-[#F3F7FC]">
                    {t('مستويات تسعير الجملة حسب الكمية / الفئة', 'Wholesale Pricing Tiers')}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      updateProductField((prev) => ({
                        ...prev,
                        wholesaleTiers: [
                          ...(prev.wholesaleTiers || []),
                          {
                            id: `WT-${Date.now()}-${(prev.wholesaleTiers?.length || 0) + 1}`,
                            name: t('جملة مميزة'),
                            minQty: 5,
                            unitName: prev.baseUnit || '',
                            price: Number(prev.sellingPrice || 0),
                          },
                        ],
                      }))
                    }
                    className="px-2 py-1 rounded bg-[#EEF3FA] text-[#003589] border border-[#DCE6F5] font-bold hover:bg-[#DCE6F5] cursor-pointer text-[11px]"
                  >
                    + {t('إضافة مستوى جملة', 'Add Tier')}
                  </button>
                </div>
                {formData.wholesaleTiers.length > 0 && (
                  <div className="space-y-1.5">
                    {formData.wholesaleTiers.map((wt, idx) => (
                      <div key={wt.id || idx} className="grid grid-cols-12 gap-1.5 items-center bg-white dark:bg-[#0E1C36] p-1.5 rounded border border-slate-200 dark:border-[#21375C]">
                        <input
                          type="text"
                          placeholder={t('اسم المستوى (جملة/جملة كبرى)', 'Tier name')}
                          value={wt.name}
                          onChange={(e) => {
                            const val = e.target.value;
                            updateProductField((prev) => ({
                              ...prev,
                              wholesaleTiers: prev.wholesaleTiers.map((item, i) => (i === idx ? { ...item, name: val } : item)),
                            }));
                          }}
                          className="col-span-4 h-7 border border-slate-200 dark:border-[#2A436E] rounded px-1.5 font-bold text-[11px]"
                        />
                        <input
                          type="number"
                          min="1"
                          placeholder={t('أقل كمية', 'Min Qty')}
                          value={wt.minQty}
                          onChange={(e) => {
                            const val = Math.max(1, Number(e.target.value || 1));
                            updateProductField((prev) => ({
                              ...prev,
                              wholesaleTiers: prev.wholesaleTiers.map((item, i) => (i === idx ? { ...item, minQty: val } : item)),
                            }));
                          }}
                          className="col-span-2 h-7 border border-slate-200 dark:border-[#2A436E] rounded px-1.5 font-mono text-center text-[11px]"
                        />
                        <input
                          type="text"
                          placeholder={t('الوحدة', 'Unit')}
                          value={wt.unitName || formData.baseUnit}
                          onChange={(e) => {
                            const val = e.target.value;
                            updateProductField((prev) => ({
                              ...prev,
                              wholesaleTiers: prev.wholesaleTiers.map((item, i) => (i === idx ? { ...item, unitName: val } : item)),
                            }));
                          }}
                          className="col-span-2 h-7 border border-slate-200 dark:border-[#2A436E] rounded px-1.5 font-bold text-[11px]"
                        />
                        <input
                          type="number"
                          step="0.5"
                          min="0"
                          placeholder={t('السعر', 'Price')}
                          value={wt.price}
                          onChange={(e) => {
                            const val = Math.max(0, Number(e.target.value || 0));
                            updateProductField((prev) => ({
                              ...prev,
                              wholesaleTiers: prev.wholesaleTiers.map((item, i) => (i === idx ? { ...item, price: val } : item)),
                            }));
                          }}
                          className="col-span-3 h-7 border border-slate-200 dark:border-[#2A436E] rounded px-1.5 font-mono font-bold text-[#003589] text-center text-[11px]"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            updateProductField((prev) => ({
                              ...prev,
                              wholesaleTiers: prev.wholesaleTiers.filter((_, i) => i !== idx),
                            }))
                          }
                          className="col-span-1 h-7 flex items-center justify-center text-red-600 hover:bg-red-50 rounded cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Optional Classifications + Specs + Opening Stock + Notes */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div>
                  <label className="block font-bold text-slate-600 dark:text-[#9BB0D1] mb-1">{t('تصنيف 1:', 'Class 1:')}</label>
                  <input
                    type="text"
                    value={formData.class1 || ''}
                    onChange={(e) => updateProductField((p) => ({ ...p, class1: e.target.value }))}
                    className="w-full h-7 bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded px-2 font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-600 dark:text-[#9BB0D1] mb-1">{t('تصنيف 2:', 'Class 2:')}</label>
                  <input
                    type="text"
                    value={formData.class2 || ''}
                    onChange={(e) => updateProductField((p) => ({ ...p, class2: e.target.value }))}
                    className="w-full h-7 bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded px-2 font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-600 dark:text-[#9BB0D1] mb-1">{t('المقاس:', 'Size:')}</label>
                  <input
                    type="text"
                    value={formData.size || ''}
                    onChange={(e) => updateProductField((p) => ({ ...p, size: e.target.value }))}
                    className="w-full h-7 bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded px-2 font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-600 dark:text-[#9BB0D1] mb-1">{t('اللون / النكهة:', 'Color / Flavor:')}</label>
                  <input
                    type="text"
                    value={formData.color || ''}
                    onChange={(e) => updateProductField((p) => ({ ...p, color: e.target.value }))}
                    className="w-full h-7 bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded px-2 font-bold"
                  />
                </div>
              </div>

              {!editingProduct && warehouses.length > 0 && (
                <div className="bg-slate-50 dark:bg-[#10203D] p-2.5 rounded-lg border border-slate-200 dark:border-[#21375C] space-y-1.5">
                  <label className="block font-bold text-slate-700 dark:text-[#CBD9EE]">{t('الأرصدة الافتتاحية في المستودعات:', 'Opening Stock Balances by Warehouse:')}</label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {warehouses.map((w) => (
                      <div key={w.id} className="bg-white dark:bg-[#0E1C36] p-1.5 rounded-lg border border-slate-200 dark:border-[#21375C]">
                        <span className="block text-[10px] text-slate-500 font-bold whitespace-normal break-words mb-1">{t(w.name)}</span>
                        <input
                          type="number"
                          min="0"
                          value={formData.initialStockPerWarehouse[w.id] ?? ''}
                          onChange={(e) => {
                            const raw = e.target.value;
                            updateProductField((prev) => {
                              const next = { ...prev.initialStockPerWarehouse };
                              if (raw === '') {
                                delete next[w.id];
                              } else {
                                next[w.id] = Math.max(0, Number(raw) || 0);
                              }
                              return { ...prev, initialStockPerWarehouse: next };
                            });
                          }}
                          className="w-full border border-slate-200 dark:border-[#2A436E] rounded p-1 font-mono font-bold text-center"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="block font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">{t('ملاحظات الصنف وتواريخ الصلاحية:', 'Product Notes & Expiry Dates:')}</label>
                <textarea
                  rows={2}
                  value={formData.notes}
                  onChange={(e) => updateProductField((p) => ({ ...p, notes: e.target.value }))}
                  className="w-full bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded-lg px-2.5 py-1.5 outline-hidden"
                />
              </div>
            </div>

            {/* Right Sidebar: Drag-and-Drop Image Uploader + Crop + Live Storefront Card Preview (4 cols) */}
            <div className="lg:col-span-4 space-y-2.5">
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsProductImgDragOver(true);
                }}
                onDragLeave={() => setIsProductImgDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsProductImgDragOver(false);
                  const f = e.dataTransfer.files?.[0];
                  if (f) handleSelectProductImageFile(f, true);
                }}
                className={`rounded-xl border-2 border-dashed p-3 transition-colors space-y-2 ${
                  isProductImgDragOver
                    ? 'border-[#003589] bg-blue-50/70 dark:bg-[#132952]'
                    : 'border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-black text-[#011E58] dark:text-[#F3F7FC]">{t('صورة الصنف للمتجر', 'Product Storefront Photo')}</span>
                  <span className="text-[10px] text-slate-500">JPG · PNG · WebP</span>
                </div>

                <div className="aspect-square max-w-[200px] mx-auto rounded-xl bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] overflow-hidden relative flex items-center justify-center">
                  {formData.image && !formData.clearImage ? (
                    <img
                      src={formData.image}
                      alt={formData.name || t('معاينة الصنف', 'Product Preview')}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-contain p-1.5 cursor-pointer"
                      onClick={() => setLightboxImage({ src: formData.image!, title: formData.name || t('معاينة الصنف', 'Product Preview') })}
                    />
                  ) : (
                    <div className="text-center p-3 text-slate-400">
                      <Upload className="w-7 h-7 mx-auto mb-1 text-[#003589]/70" />
                      <div className="text-[11px] font-bold">{t('اسحب الصورة وأفلتها هنا أو التقط بالكاميرا')}</div>
                    </div>
                  )}
                </div>

                <ProductImagePicker
                  compact
                  value={formData.image && !formData.clearImage ? formData.image : ''}
                  productName={formData.name}
                  canEdit={editingProduct ? canEditProduct : canAddProduct}
                  canDelete={editingProduct ? canEditProduct : canAddProduct}
                  onChange={(nextUrl, clearFlag) => {
                    updateProductField((prev) => ({
                      ...prev,
                      image: nextUrl,
                      clearImage: clearFlag,
                    }));
                  }}
                  onRequestCrop={(srcUrl) => {
                    setCropSourceUrl(srcUrl);
                    setCropModalOpen(true);
                  }}
                  onError={(msg) => setProductModalError(msg)}
                />
              </div>

              {/* Live Storefront Card Preview */}
              <div className="rounded-xl border border-slate-200 dark:border-[#21375C] bg-white dark:bg-[#0E1C36] p-2.5 space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-black text-[#011E58] dark:text-[#F3F7FC]">{t('معاينة الصنف في تطبيق Android')}</span>
                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                    formData.status === 'active'
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-slate-200 text-slate-700'
                  }`}>
                    {formData.status === 'active' ? t('نشط') : t('موقوف')}
                  </span>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-[#21375C] p-2 bg-slate-50/70 dark:bg-[#0B172C] space-y-1.5">
                  <div className="aspect-square w-28 mx-auto rounded-lg bg-white border border-slate-200 overflow-hidden flex items-center justify-center">
                    {formData.image && !formData.clearImage ? (
                      <img src={formData.image} alt="" referrerPolicy="no-referrer" className="w-full h-full object-contain p-1" />
                    ) : (
                      <Package className="w-8 h-8 text-slate-300" />
                    )}
                  </div>
                  <div className="text-[10px] text-slate-500 truncate">
                    {[formData.groupName, formData.category, formData.brand].filter(Boolean).join(' · ') || t('بدون تصنيف')}
                  </div>
                  <div className="font-black text-xs text-slate-900 dark:text-[#F3F7FC] line-clamp-2 min-h-[2em]">
                    {formData.name || t('اسم الصنف يظهر هنا')}
                  </div>
                  {formData.shortDescription && (
                    <div className="text-[10px] text-slate-500 line-clamp-1">{formData.shortDescription}</div>
                  )}
                  <div className="flex items-center justify-between pt-1 border-t border-slate-200/70">
                    <span className="font-mono font-black text-sm text-[#003589] dark:text-[#85B8FF] tabular-nums">
                      {fmt(Number(formData.sellingPrice || 0))} {t(settings.currency)}
                    </span>
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-200/70 text-slate-700">
                      {formData.baseUnit || t('الوحدة')}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>

        </form>
      </Modal>

      <ImageUploadCropModal
        isOpen={cropModalOpen}
        onClose={() => setCropModalOpen(false)}
        initialImageUrl={cropSourceUrl}
        defaultAspect="1:1"
        defaultMaxDimension={1000}
        title={t('قص وضبط صورة الصنف')}
        onConfirm={(croppedDataUrl) => {
          updateProductField((prev) => ({ ...prev, image: croppedDataUrl, clearImage: false }));
        }}
      />

      {/* Inter-Warehouse Stock Transfer Modal */}
      <Modal
        isOpen={isTransferModalOpen}
        onClose={() => setIsTransferModalOpen(false)}
        title={t('تحويل مخزني سريع بين المستودعات', 'Quick Inter-Warehouse Stock Transfer')}
        subtitle={t('نقل كميات بضائع من مستودع لآخر مع توثيق الحركة', 'Transfer product quantities from one warehouse to another with movement logging')}
        maxWidth="lg"
        footer={
          <DocumentActionFooter
            isSaving={isSubmittingTransfer}
            canSave={canManageInv && !savedTransferDoc}
            saveDisabledReason={!canManageInv ? t('ليس لديك صلاحية التحويل المخزني', 'You do not have permission for stock transfers') : undefined}
            canPrint={canPrintDoc}
            savedDoc={savedTransferDoc?.meta || null}
            onSave={() => void submitTransfer()}
            onPrint={() => {
              if (savedTransferDoc && canPrintDoc) setPrintData(savedTransferDoc.printData);
            }}
            onNewDocument={resetTransferModal}
            onClose={() => setIsTransferModalOpen(false)}
          />
        }
      >
        <form onSubmit={handleExecuteTransfer} onKeyDown={(e) => handleFormEnterAdvance(e)} className="space-y-3 text-xs">
          {transferModalError && (
            <div className="p-2 rounded-lg bg-red-50 border border-red-200 text-red-800 font-bold">
              {transferModalError}
            </div>
          )}
          <fieldset disabled={Boolean(savedTransferDoc)} className="space-y-3 border-0 p-0 m-0 min-w-0">
          <div className="space-y-1.5">
            <label className="block font-bold text-slate-700">{t('تصفية واختيار الصنف:', 'Filter & Select Product:')}</label>
            <LinkedGroupCategoryFilter
              productGroups={productGroups}
              categories={categoryList}
              selectedGroupId={transferGroupFilter}
              selectedCategoryId={transferCatFilter}
              allowAll={false}
              minSearchChars={1}
              onFilterChange={(nextGroupId, nextCategoryId) => {
                setTransferGroupFilter(nextGroupId);
                setTransferCatFilter(nextCategoryId);
                const { clearSelectedProduct } = resolveGroupCategoryCascade(
                  products,
                  productGroups,
                  categoryList,
                  nextGroupId,
                  nextCategoryId,
                  transferProdId
                );
                if (clearSelectedProduct) {
                  setTransferProdId('');
                }
              }}
            />
            <ProductSearchSelect
              products={transferScopedProducts}
              selectedProductId={transferProdId}
              onSelect={(prod) => setTransferProdId(prod.id)}
              warehouseId={fromWhId}
              warehouses={warehouses}
              currency={t(settings.currency)}
              minSearchChars={1}
              placeholder={t('ابحث بالاسم أو الكود أو الباركود (حرف واحد فأكثر)...', 'Search by name, code, or barcode (min 1 char)...')}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block font-bold text-slate-700 mb-1">{t('من مستودع:', 'From Warehouse:')}</label>
              <SearchableFilterSelect
                id="inv-transfer-from-wh"
                value={fromWhId}
                onChange={setFromWhId}
                options={warehouses.map((w) => ({ value: w.id, label: t(w.name), subtitle: w.code }))}
                includeAllOption={false}
                minSearchChars={1}
                placeholder={t('اختر المستودع المصدر...', 'Select source warehouse...')}
                buttonClassName="rounded-md h-8"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">{t('إلى مستودع:', 'To Warehouse:')}</label>
              <SearchableFilterSelect
                id="inv-transfer-to-wh"
                value={toWhId}
                onChange={setToWhId}
                options={warehouses.map((w) => ({ value: w.id, label: t(w.name), subtitle: w.code }))}
                includeAllOption={false}
                minSearchChars={1}
                placeholder={t('اختر المستودع الوجهة...', 'Select target warehouse...')}
                buttonClassName="rounded-md h-8"
              />
            </div>
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">{t('الكمية المحولة (بالوحدة الأساسية):', 'Transferred Quantity (Base Unit):')}</label>
            <input
              type="number"
              min="1"
              required
              value={transferQty}
              onChange={(e) => setTransferQty(e.target.value === '' ? '' : Number(e.target.value))}
              className="w-full h-8 bg-slate-50 border border-slate-300 rounded-md px-2.5 font-mono font-black text-center text-sm"
            />
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">{t('بيان وسبب التحويل:', 'Transfer Description & Reason:')}</label>
            <input
              type="text"
              value={transferNotes}
              onChange={(e) => setTransferNotes(e.target.value)}
              className="w-full h-8 bg-white border border-slate-300 rounded-md px-2.5"
            />
          </div>
          </fieldset>
        </form>
      </Modal>

      {/* Stock Adjustment Modal */}
      <Modal
        isOpen={isAdjustModalOpen}
        onClose={() => setIsAdjustModalOpen(false)}
        title={t('تسوية جردية للمخزون', 'Inventory Stock Adjustment')}
        subtitle={t('تعديل الرصيد الفعلي بعد الجرد وتوثيق الفروقات', 'Update actual stock balance after counting and log variances')}
        maxWidth="md"
        footer={
          <DocumentActionFooter
            isSaving={isSubmittingAdjust}
            canSave={canManageInv && !savedAdjustDoc}
            saveDisabledReason={!canManageInv ? t('ليس لديك صلاحية التسوية الجردية', 'You do not have permission to adjust stock') : undefined}
            canPrint={canPrintDoc}
            savedDoc={savedAdjustDoc?.meta || null}
            onSave={() => void submitAdjust()}
            onPrint={() => {
              if (savedAdjustDoc && canPrintDoc) setPrintData(savedAdjustDoc.printData);
            }}
            onNewDocument={resetAdjustModal}
            onClose={() => setIsAdjustModalOpen(false)}
          />
        }
      >
        <form onSubmit={handleExecuteAdjust} onKeyDown={(e) => handleFormEnterAdvance(e)} className="space-y-3 text-xs">
          {adjustModalError && (
            <div className="p-2 rounded-lg bg-red-50 border border-red-200 text-red-800 font-bold">
              {adjustModalError}
            </div>
          )}
          <fieldset disabled={Boolean(savedAdjustDoc)} className="space-y-3 border-0 p-0 m-0 min-w-0">
          <div className="space-y-1.5">
            <label className="block font-bold text-slate-700">{t('الصنف:', 'Product:')}</label>
            <LinkedGroupCategoryFilter
              productGroups={productGroups}
              categories={categoryList}
              selectedGroupId={adjustGroupFilter}
              selectedCategoryId={adjustCatFilter}
              allowAll={false}
              minSearchChars={1}
              onFilterChange={(nextGroupId, nextCategoryId) => {
                setAdjustGroupFilter(nextGroupId);
                setAdjustCatFilter(nextCategoryId);
                const { clearSelectedProduct } = resolveGroupCategoryCascade(
                  products,
                  productGroups,
                  categoryList,
                  nextGroupId,
                  nextCategoryId,
                  adjustProdId
                );
                if (clearSelectedProduct) {
                  setAdjustProdId('');
                  setAdjustNewQty('');
                }
              }}
            />
            <ProductSearchSelect
              products={adjustScopedProducts}
              selectedProductId={adjustProdId}
              onSelect={(prod) => {
                setAdjustProdId(prod.id);
                setAdjustNewQty(adjustWhId ? Number(prod.stockPerWarehouse?.[adjustWhId] || 0) : '');
              }}
              warehouseId={adjustWhId}
              warehouses={warehouses}
              currency={t(settings.currency)}
              minSearchChars={1}
            />
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">{t('المستودع:', 'Warehouse:')}</label>
            <SearchableFilterSelect
              id="inv-adjust-wh"
              value={adjustWhId}
              onChange={(nextWh) => {
                setAdjustWhId(nextWh);
                const prod = products.find((p) => p.id === adjustProdId);
                if (prod) setAdjustNewQty(Number(prod.stockPerWarehouse?.[nextWh] || 0));
              }}
              options={warehouses.map((w) => ({ value: w.id, label: t(w.name), subtitle: w.code }))}
              includeAllOption={false}
              minSearchChars={1}
              placeholder={t('اختر المستودع...', 'Select warehouse...')}
              buttonClassName="rounded-md h-8"
            />
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">{t('الرصيد الفعلي الجديد بعد الجرد:', 'New Actual Balance After Count:')}</label>
            <input
              type="number"
              min="0"
              required
              value={adjustNewQty}
              onChange={(e) => setAdjustNewQty(e.target.value === '' ? '' : Number(e.target.value))}
              className="w-full bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 font-mono font-black text-center text-sm"
            />
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">{t('سبب التسوية:', 'Adjustment Reason:')}</label>
            <input
              type="text"
              required
              value={adjustReason}
              onChange={(e) => setAdjustReason(e.target.value)}
              className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5"
            />
          </div>
          </fieldset>
        </form>
      </Modal>

      {/* Damaged Goods Modal */}
      <Modal
        isOpen={isDamageModalOpen}
        onClose={() => setIsDamageModalOpen(false)}
        title={t('إثبات بضاعة تالفة / منتهية الصلاحية', 'Record Damaged / Expired Goods')}
        subtitle={t('خصم الكميات التالفة من المستودع مع توثيق الأسباب', 'Deduct damaged quantities from warehouse and document reasons')}
        maxWidth="md"
        footer={
          <DocumentActionFooter
            isSaving={isSubmittingDamage}
            canSave={canManageInv && !savedDamageDoc}
            saveDisabledReason={!canManageInv ? t('ليس لديك صلاحية تسجيل التالف', 'You do not have permission to record damaged goods') : undefined}
            canPrint={canPrintDoc}
            savedDoc={savedDamageDoc?.meta || null}
            onSave={() => void submitDamage()}
            onPrint={() => {
              if (savedDamageDoc && canPrintDoc) setPrintData(savedDamageDoc.printData);
            }}
            onNewDocument={resetDamageModal}
            onClose={() => setIsDamageModalOpen(false)}
          />
        }
      >
        <form onSubmit={handleExecuteDamage} onKeyDown={(e) => handleFormEnterAdvance(e)} className="space-y-3 text-xs">
          {damageModalError && (
            <div className="p-2 rounded-lg bg-red-50 border border-red-200 text-red-800 font-bold">
              {damageModalError}
            </div>
          )}
          <fieldset disabled={Boolean(savedDamageDoc)} className="space-y-3 border-0 p-0 m-0 min-w-0">
          <div className="space-y-1.5">
            <label className="block font-bold text-slate-700">{t('الصنف:', 'Product:')}</label>
            <LinkedGroupCategoryFilter
              productGroups={productGroups}
              categories={categoryList}
              selectedGroupId={damageGroupFilter}
              selectedCategoryId={damageCatFilter}
              allowAll={false}
              minSearchChars={1}
              onFilterChange={(nextGroupId, nextCategoryId) => {
                setDamageGroupFilter(nextGroupId);
                setDamageCatFilter(nextCategoryId);
                const { clearSelectedProduct } = resolveGroupCategoryCascade(
                  products,
                  productGroups,
                  categoryList,
                  nextGroupId,
                  nextCategoryId,
                  damageProdId
                );
                if (clearSelectedProduct) {
                  setDamageProdId('');
                }
              }}
            />
            <ProductSearchSelect
              products={damageScopedProducts}
              selectedProductId={damageProdId}
              onSelect={(prod) => setDamageProdId(prod.id)}
              warehouseId={damageWhId}
              warehouses={warehouses}
              currency={t(settings.currency)}
              minSearchChars={1}
            />
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">{t('المستودع:', 'Warehouse:')}</label>
            <SearchableFilterSelect
              id="inv-damage-wh"
              value={damageWhId}
              onChange={setDamageWhId}
              options={warehouses.map((w) => ({ value: w.id, label: t(w.name), subtitle: w.code }))}
              includeAllOption={false}
              minSearchChars={1}
              placeholder={t('اختر المستودع...', 'Select warehouse...')}
              buttonClassName="rounded-md h-8"
            />
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">{t('الكمية التالفة:', 'Damaged Quantity:')}</label>
            <input
              type="number"
              min="1"
              required
              value={damageQty}
              onChange={(e) => setDamageQty(e.target.value === '' ? '' : Number(e.target.value))}
              className="w-full bg-red-50 border border-red-300 rounded-lg px-2.5 py-1.5 font-mono font-black text-center text-red-900 text-sm"
            />
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">{t('سبب التلف:', 'Damage Reason:')}</label>
            <input
              type="text"
              required
              value={damageReason}
              onChange={(e) => setDamageReason(e.target.value)}
              className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5"
            />
          </div>
          </fieldset>
        </form>
      </Modal>

      {confirmState && (
        <ConfirmDialog
          isOpen={confirmState.isOpen}
          onClose={() => setConfirmState(null)}
          onConfirm={confirmState.onConfirm}
          title={confirmState.title}
          message={confirmState.message}
          variant={confirmState.variant}
        />
      )}

      {/* Read-only Product Detail Modal */}
      <Modal
        isOpen={!!previewProduct}
        onClose={() => setPreviewProduct(null)}
        title={previewProduct ? `${t('بطاقة الصنف:', 'Product Card:')} ${previewProduct.name}` : t('بطاقة الصنف', 'Product Card')}
        subtitle={previewProduct ? `${previewProduct.code}${previewProduct.barcode ? ` · ${t('باركود:', 'Barcode:')} ${previewProduct.barcode}` : ''}` : undefined}
        maxWidth="2xl"
        footer={
          previewProduct ? (
            <div className="awlad-action-bar w-full">
              {canPrintDoc && (
                <button
                  type="button"
                  onClick={() => handlePrintProductCard(previewProduct)}
                  className="flex items-center justify-center gap-1 h-8 px-3 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{t('طباعة بطاقة الصنف', 'Print Product Card')}</span>
                </button>
              )}
              {onOpenItemMovementReport && (
                <button
                  type="button"
                  onClick={() => {
                    const id = previewProduct.id;
                    setPreviewProduct(null);
                    onOpenItemMovementReport(id);
                  }}
                  className="h-8 px-3 rounded-md bg-slate-100 dark:bg-[#132544] text-slate-800 dark:text-[#EEF4FC] font-bold cursor-pointer"
                >
                  {t('تقرير حركة الصنف', 'Item Movement Report')}
                </button>
              )}
              {canEditProduct && (
                <button
                  type="button"
                  onClick={() => {
                    const target = previewProduct;
                    setPreviewProduct(null);
                    handleOpenEdit(target);
                  }}
                  className="h-8 px-3 rounded-md bg-[#003589] hover:bg-[#0049B0] text-white font-bold cursor-pointer"
                >
                  {t('تعديل الصنف', 'Edit Product')}
                </button>
              )}
              <button
                type="button"
                onClick={() => setPreviewProduct(null)}
                className="h-8 px-3 rounded-md border border-slate-300 dark:border-[#2A436E] font-bold cursor-pointer"
              >
                {t('إغلاق', 'Close')}
              </button>
            </div>
          ) : undefined
        }
      >
        {previewProduct && (
          <div className="space-y-3 text-xs">
            <div className="flex flex-col sm:flex-row gap-3 p-2.5 rounded-lg bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C]">
              {(() => {
                const imgSrc = resolveProductMediaUrl(previewProduct, cachedProductMedia);
                return imgSrc ? (
                  <button
                    type="button"
                    onClick={() => setLightboxImage({ src: imgSrc, title: previewProduct.name })}
                    className="relative w-20 h-20 rounded-lg bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] overflow-hidden shrink-0 cursor-pointer group"
                    title={t('تكبير الصورة', 'Zoom Image')}
                  >
                    <img src={imgSrc} alt={previewProduct.name} className="w-full h-full object-cover" />
                    <span className="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white transition-opacity">
                      <Eye className="w-4 h-4" />
                    </span>
                  </button>
                ) : (
                  <div className="w-16 h-16 rounded-lg bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] flex items-center justify-center text-slate-400 shrink-0">
                    <Package className="w-7 h-7" />
                  </div>
                );
              })()}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 flex-1">
                <div>
                  <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('المجموعة', 'Group')}</span>
                  <strong className="text-slate-900 dark:text-[#F3F7FC]">{previewProduct.groupName || '—'}</strong>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('التصنيف', 'Category')}</span>
                  <strong className="text-slate-900 dark:text-[#F3F7FC]">{previewProduct.category ? t(previewProduct.category) : '—'}</strong>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('العلامة التجارية', 'Brand')}</span>
                  <strong className="text-slate-900 dark:text-[#F3F7FC]">{previewProduct.brand || '—'}</strong>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('الوحدة', 'Unit')}</span>
                  <strong className="text-slate-900 dark:text-[#F3F7FC]">{t(previewProduct.baseUnit)}</strong>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('سعر بيع الوحدة', 'Unit Selling Price')}</span>
                  <strong className="font-mono tabular-nums text-[#003589] dark:text-[#85B8FF]">
                    {fmt(Number(previewProduct.sellingPrice || 0))} {t(settings.currency)}
                  </strong>
                </div>
                {previewProduct.purchasePrice !== undefined && canViewPurchaseCost && (
                  <div>
                    <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('سعر شراء الوحدة', 'Unit Purchase Price')}</span>
                    <strong className="font-mono tabular-nums text-slate-900 dark:text-[#F3F7FC]">
                      {fmt(Number(previewProduct.purchasePrice || 0))} {t(settings.currency)}
                    </strong>
                  </div>
                )}
                <div>
                  <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('حد الطلب', 'Min Stock Level')}</span>
                  <strong className="font-mono tabular-nums text-slate-900 dark:text-[#F3F7FC]">{fmt(previewProduct.minStockLevel ?? 0)}</strong>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('الحالة', 'Status')}</span>
                  <strong className="text-slate-900 dark:text-[#F3F7FC]">
                    {previewProduct.status === 'active' ? t('نشط', 'Active') : t('غير نشط', 'Inactive')}
                  </strong>
                </div>
                {previewProduct.shortDescription && (
                  <div className="col-span-2 sm:col-span-3">
                    <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('وصف مختصر', 'Short Description')}</span>
                    <span className="font-bold text-slate-800 dark:text-[#DCE6F5]">{previewProduct.shortDescription}</span>
                  </div>
                )}
              </div>
            </div>

            {Array.isArray(previewProduct.wholesaleTiers) && previewProduct.wholesaleTiers.length > 0 && (
              <div className="border border-slate-200 dark:border-[#21375C] rounded-lg overflow-hidden">
                <div className="px-2.5 py-1.5 bg-slate-100 dark:bg-[#172E56] font-bold text-slate-800 dark:text-[#F3F7FC]">
                  {t('مستويات تسعير الجملة المعتمدة', 'Approved Wholesale Pricing Tiers')}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-2.5">
                  {previewProduct.wholesaleTiers.map((tier) => (
                    <div key={tier.id} className="p-2 rounded border border-slate-200 dark:border-[#21375C] bg-white dark:bg-[#10203D]">
                      <div className="text-[10px] text-slate-500 dark:text-[#97AECE]">{tier.name} ({t('من', 'Min')} {fmt(tier.minQty || 1)})</div>
                      <div className="font-mono font-black text-[#003589] dark:text-[#85B8FF] tabular-nums">
                        {fmt(Number(tier.price || 0))} {t(settings.currency)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {Array.isArray(previewProduct.units) && previewProduct.units.length > 0 && (
              <div className="border border-slate-200 dark:border-[#21375C] rounded-lg overflow-hidden">
                <div className="px-2.5 py-1.5 bg-slate-100 dark:bg-[#172E56] font-bold text-slate-800 dark:text-[#F3F7FC]">
                  {t('الوحدات والأسعار', 'Units & Prices')} ({fmt(previewProduct.units.length)})
                </div>
                <table className="w-full text-start text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#21375C] text-[11px] text-slate-500 dark:text-[#97AECE]">
                      <th className="p-2">{t('الوحدة', 'Unit')}</th>
                      <th className="p-2 text-center">{t('المعامل', 'Factor')}</th>
                      <th className="p-2 text-center">{t('الباركود', 'Barcode')}</th>
                      <th className="p-2 text-center">{t('سعر البيع', 'Selling Price')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#1B2F52]">
                    {previewProduct.units.map((u, idx) => (
                      <tr key={u.id || `${u.name}-${idx}`}>
                        <td className="p-2 font-bold">{t(u.name)}</td>
                        <td className="p-2 text-center font-mono tabular-nums">{fmt(u.conversionFactor)}</td>
                        <td className="p-2 text-center font-mono">{u.barcode || '—'}</td>
                        <td className="p-2 text-center font-mono tabular-nums font-bold">
                          {fmt(Number(u.sellingPrice || 0))} {t(settings.currency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="border border-slate-200 dark:border-[#21375C] rounded-lg overflow-hidden">
              <div className="px-2.5 py-1.5 bg-slate-100 dark:bg-[#172E56] font-bold text-slate-800 dark:text-[#F3F7FC]">
                {t('الأرصدة التفصيلية بالمستودعات', 'Detailed Balances by Warehouse')}
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 p-2.5">
                {warehouses.map((w) => (
                  <div key={w.id} className="p-2 rounded border border-slate-200 dark:border-[#21375C] bg-white dark:bg-[#10203D]">
                    <div className="text-[10px] text-slate-500 dark:text-[#97AECE] truncate">{t(w.name)}</div>
                    <div className="font-mono font-black text-slate-900 dark:text-[#F3F7FC] tabular-nums">
                      {fmt(Number(previewProduct.stockPerWarehouse?.[w.id] || 0))} {t(previewProduct.baseUnit)}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {previewProduct.notes && (
              <div className="p-2 rounded-md bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C]">
                <span className="font-bold text-slate-600 dark:text-[#97AECE]">{t('ملاحظات:', 'Notes:')} </span>
                <span>{previewProduct.notes}</span>
              </div>
            )}
          </div>
        )}
      </Modal>

      {lightboxImage && (
        <div
          className="fixed inset-0 z-[70] bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setLightboxImage(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-2xl w-full bg-white dark:bg-[#0E1C36] rounded-xl border border-slate-200 dark:border-[#21375C] p-3 shadow-2xl space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <h4 className="font-black text-xs text-slate-900 dark:text-[#F3F7FC] truncate">{lightboxImage.title}</h4>
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                className="w-7 h-7 rounded-md bg-slate-100 dark:bg-[#132544] text-slate-700 dark:text-[#DCE6F5] flex items-center justify-center cursor-pointer"
                aria-label={t('إغلاق', 'Close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="rounded-lg bg-slate-50 dark:bg-[#081326] border border-slate-200 dark:border-[#21375C] overflow-hidden flex items-center justify-center max-h-[75vh]">
              <img
                src={lightboxImage.src}
                alt={lightboxImage.title}
                className="max-h-[72vh] w-auto max-w-full object-contain"
              />
            </div>
          </div>
        </div>
      )}
      <PrintDocumentModal isOpen={!!printData} onClose={() => setPrintData(null)} data={printData} />
      <QuickAddProductModal
        isOpen={unifiedProductModal.isOpen}
        editProduct={unifiedProductModal.editProduct}
        mode="default"
        allowOpeningStock
        onClose={() => setUnifiedProductModal({ isOpen: false, editProduct: null })}
        onOpenAdvancedEdit={(p) => openAdvancedEdit(p)}
        onProductCreated={(created) => {
          setStatusBanner({
            type: 'success',
            text: t(`تم إضافة الصنف "${created.name}" بنجاح.`, `Added product "${created.name}".`),
          });
        }}
        onProductUpdated={(updated) => {
          setStatusBanner({
            type: 'success',
            text: t(
              `تم تحديث بيانات الصنف "${updated.name}" دون تغيير أسعار الفواتير السابقة.`,
              `Updated "${updated.name}" without altering historical invoice prices.`
            ),
          });
        }}
      />
    </div>
  );
};
