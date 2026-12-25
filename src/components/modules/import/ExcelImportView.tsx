import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
  Edit3,
  FileSpreadsheet,
  History,
  Layers,
  Lock,
  Package,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Truck,
  Upload,
  Users,
  XCircle,
} from 'lucide-react';
import { useData } from '../../../context/DataContext';
import { useAuth } from '../../../context/AuthContext';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleDateTime, formatLocaleNumber } from '../../../i18n/translator';
import { Modal } from '../../common/Modal';
import { ConfirmDialog } from '../../common/ConfirmDialog';
import { InfiniteScrollSection } from '../../common/InfiniteScrollSection';
import type { NavItemKey } from '../../layout/Sidebar';
import type {
  ExcelImportBatch,
  ExcelImportDuplicateMode,
  ExcelImportEntityType,
  ExcelImportExecuteResponse,
  ExcelImportMappingPreset,
  ExcelImportRowAction,
  ExcelImportRowCandidate,
} from '../../../types';
import {
  EXCEL_FIELD_SPECS,
  ParsedWorkbookBundle,
  autoMapColumns,
  buildBackendImportRows,
  downloadExcelImportTemplate,
  downloadRejectedRowsReport,
  evaluateImportRows,
  extractWorksheetData,
  parseExcelWorkbookFile,
} from '../../../utils/excelImportEngine';

import { useInfiniteSlice } from '../../../hooks/useInfiniteDataList';
import { InfiniteScrollSentinel } from '../../common/InfiniteScrollSentinel';

interface ExcelImportViewProps {
  onNavigate?: (page: NavItemKey) => void;
  initialEntity?: ExcelImportEntityType;
}

const PREVIEW_BATCH_SIZE = 30;

export const ExcelImportView: React.FC<ExcelImportViewProps> = ({
  onNavigate,
  initialEntity,
}) => {
  const {
    customers,
    suppliers,
    products,
    warehouses,
    networkStatus,
    listExcelImportBatches,
    listExcelImportPresets,
    saveExcelImportPreset,
    deleteExcelImportPreset,
    executeExcelImport,
    rollbackExcelImportBatch,
  } = useData();
  const { currentUser, hasPermission } = useAuth();
  const { t, language, isRtl } = usePreferences();

  const isBlockedRole =
    !currentUser ||
    currentUser.role === 'customer' ||
    currentUser.role === 'representative';

  const canImportCustomers =
    !isBlockedRole &&
    (currentUser?.role === 'admin' || hasPermission('canImportCustomers'));

  const canImportSuppliers =
    !isBlockedRole &&
    (currentUser?.role === 'admin' || hasPermission('canImportSuppliers'));

  const canImportProducts =
    !isBlockedRole &&
    (currentUser?.role === 'admin' || hasPermission('canImportProducts'));

  const canEditRecords =
    !isBlockedRole &&
    (currentUser?.role === 'admin' || hasPermission('canEdit'));

  const canRollbackBatches =
    !isBlockedRole &&
    (currentUser?.role === 'admin' ||
      hasPermission('canDelete') ||
      hasPermission('canManageSettings') ||
      canImportCustomers ||
      canImportSuppliers ||
      canImportProducts);

  const defaultEntity = useMemo<ExcelImportEntityType>(() => {
    let handoffEntity: string | null = null;
    try {
      handoffEntity = sessionStorage.getItem('tejarty_excel_import_entity');
      if (handoffEntity) sessionStorage.removeItem('tejarty_excel_import_entity');
    } catch {
      handoffEntity = null;
    }
    const preferred = initialEntity || handoffEntity;
    if (preferred === 'customers' && canImportCustomers) return 'customers';
    if (preferred === 'suppliers' && canImportSuppliers) return 'suppliers';
    if (preferred === 'products' && canImportProducts) return 'products';
    if (canImportProducts) return 'products';
    if (canImportCustomers) return 'customers';
    if (canImportSuppliers) return 'suppliers';
    return 'products';
  }, [initialEntity, canImportCustomers, canImportSuppliers, canImportProducts]);

  const activeWarehouses = useMemo(
    () => (warehouses || []).filter((w) => w.status !== 'suspended' && !w.isRepWarehouse),
    [warehouses]
  );

  const defaultWarehouseId = useMemo(() => {
    const def = activeWarehouses.find((w) => w.isDefault) || activeWarehouses[0];
    return def?.id || '';
  }, [activeWarehouses]);

  // Top Tabs
  const [activeTab, setActiveTab] = useState<'wizard' | 'history'>('wizard');
  const [step, setStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [entityType, setEntityType] = useState<ExcelImportEntityType>(defaultEntity);

  // Workbook State
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [workbook, setWorkbook] = useState<ParsedWorkbookBundle | null>(null);
  const [selectedSheet, setSelectedSheet] = useState<string>('');
  const [headerRowOverride, setHeaderRowOverride] = useState<number | undefined>(undefined);
  const [isParsingFile, setIsParsingFile] = useState(false);

  // Mapping & Presets State
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [presets, setPresets] = useState<ExcelImportMappingPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');
  const [presetNameInput, setPresetNameInput] = useState<string>('');
  const [isSavingPreset, setIsSavingPreset] = useState(false);

  // Duplicate & Execution Options
  const [duplicateMode, setDuplicateMode] = useState<ExcelImportDuplicateMode>('skip');
  const [allowUpdateBalancesAndStock, setAllowUpdateBalancesAndStock] = useState<boolean>(false);
  const [skipInvalidRows, setSkipInvalidRows] = useState<boolean>(true);
  const [targetWarehouseId, setTargetWarehouseId] = useState<string>(defaultWarehouseId);
  const [rowOverrides, setRowOverrides] = useState<
    Record<
      number,
      Partial<ExcelImportRowCandidate['mapped']> & {
        _action?: ExcelImportRowAction;
        _excluded?: boolean;
      }
    >
  >({});

  // Preview Table UI
  const [previewFilter, setPreviewFilter] = useState<'all' | 'valid' | 'duplicate' | 'invalid'>('all');
  const [previewSearch, setPreviewSearch] = useState('');
  const previewScrollRef = useRef<HTMLDivElement | null>(null);
  const [editingRow, setEditingRow] = useState<ExcelImportRowCandidate | null>(null);
  const [editDraft, setEditDraft] = useState<Record<string, string>>({});

  // Execution & Result State
  const [isExecuting, setIsExecuting] = useState(false);
  const [importResult, setImportResult] = useState<{
    queuedOffline?: boolean;
    response?: ExcelImportExecuteResponse;
  } | null>(null);

  // Batch History State
  const [batches, setBatches] = useState<ExcelImportBatch[]>([]);
  const [isLoadingBatches, setIsLoadingBatches] = useState(false);
  const [batchToRollback, setBatchToRollback] = useState<ExcelImportBatch | null>(null);
  const [isRollingBack, setIsRollingBack] = useState(false);

  // Banner Feedback
  const [banner, setBanner] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  useEffect(() => {
    if (!targetWarehouseId && defaultWarehouseId) {
      setTargetWarehouseId(defaultWarehouseId);
    }
  }, [defaultWarehouseId, targetWarehouseId]);

  const loadPresetsForEntity = useCallback(
    async (targetEntity: ExcelImportEntityType) => {
      const res = await listExcelImportPresets(targetEntity);
      if (res.success) {
        setPresets(res.presets || []);
      }
    },
    [listExcelImportPresets]
  );

  const loadBatchHistory = useCallback(async () => {
    setIsLoadingBatches(true);
    const res = await listExcelImportBatches();
    setIsLoadingBatches(false);
    if (res.success) {
      setBatches(res.batches || []);
    } else if (res.error) {
      setBanner({ type: 'error', text: res.error });
    }
  }, [listExcelImportBatches]);

  useEffect(() => {
    if (!isBlockedRole) {
      loadPresetsForEntity(entityType);
    }
  }, [entityType, isBlockedRole, loadPresetsForEntity]);

  useEffect(() => {
    if (activeTab === 'history' && !isBlockedRole) {
      loadBatchHistory();
    }
  }, [activeTab, isBlockedRole, loadBatchHistory]);

  // Extract worksheet data whenever workbook, sheet, or header row changes
  const worksheetData = useMemo(() => {
    if (!workbook || !selectedSheet || !workbook.sheets[selectedSheet]) return null;
    return extractWorksheetData(
      workbook.sheets[selectedSheet],
      selectedSheet,
      entityType,
      headerRowOverride
    );
  }, [workbook, selectedSheet, entityType, headerRowOverride]);

  // Auto-map when headers change
  useEffect(() => {
    if (!worksheetData) return;
    setMapping(autoMapColumns(worksheetData.headers, entityType));
    setSelectedPresetId('');
    setRowOverrides({});
    if (previewScrollRef.current) previewScrollRef.current.scrollTop = 0;
  }, [worksheetData?.sheetName, worksheetData?.headerRowIndex, entityType]);

  // Evaluate candidates
  const candidates = useMemo(() => {
    if (!worksheetData) return [];
    return evaluateImportRows({
      entityType,
      rawRows: worksheetData.rawRows,
      mapping,
      duplicateMode,
      existingCustomers: customers || [],
      existingSuppliers: suppliers || [],
      existingProducts: products || [],
      rowOverrides,
    });
  }, [
    worksheetData,
    entityType,
    mapping,
    duplicateMode,
    customers,
    suppliers,
    products,
    rowOverrides,
  ]);

  const stats = useMemo(() => {
    const active = candidates.filter((c) => !c.excluded);
    let valid = 0;
    let duplicate = 0;
    let invalid = 0;
    let willCreate = 0;
    let willUpdate = 0;
    let willSkip = 0;

    for (const c of active) {
      if (c.status === 'valid') valid += 1;
      else if (c.status === 'duplicate') duplicate += 1;
      else invalid += 1;

      if (c.status !== 'invalid') {
        if (c.action === 'create') willCreate += 1;
        else if (c.action === 'update') willUpdate += 1;
        else willSkip += 1;
      }
    }
    return {
      total: candidates.length,
      activeCount: active.length,
      excludedCount: candidates.length - active.length,
      valid,
      duplicate,
      invalid,
      willCreate,
      willUpdate,
      willSkip,
    };
  }, [candidates]);

  const filteredCandidates = useMemo(() => {
    const q = previewSearch.trim().toLowerCase();
    return candidates.filter((c) => {
      if (c.excluded) return false;
      if (previewFilter !== 'all' && c.status !== previewFilter) return false;
      if (!q) return true;
      return (
        String(c.mapped.name || '').toLowerCase().includes(q) ||
        String(c.mapped.code || '').toLowerCase().includes(q) ||
        String(c.mapped.barcode || '').toLowerCase().includes(q) ||
        String(c.mapped.phone || '').toLowerCase().includes(q) ||
        String(c.mapped.category || '').toLowerCase().includes(q) ||
        String(c.mapped.groupName || '').toLowerCase().includes(q)
      );
    });
  }, [candidates, previewFilter, previewSearch]);

  const {
    visibleItems: paginatedCandidates,
    totalCount: previewTotalCount,
    loadedCount: previewLoadedCount,
    hasMore: hasMorePreview,
    isLoadingMore: isLoadingMorePreview,
    sentinelRef: previewSentinelRef,
  } = useInfiniteSlice({
    items: filteredCandidates,
    getKey: (c) => String(c.rowIndex),
    initialBatchSize: PREVIEW_BATCH_SIZE,
    batchSize: PREVIEW_BATCH_SIZE,
    resetKey: `${entityType}::${previewFilter}::${previewSearch}`,
    rootRef: previewScrollRef,
    enabled: true,
  });

  const canAccessSelectedEntity =
    (entityType === 'customers' && canImportCustomers) ||
    (entityType === 'suppliers' && canImportSuppliers) ||
    (entityType === 'products' && canImportProducts);

  const entityLabelAr =
    entityType === 'customers'
      ? 'العملاء'
      : entityType === 'suppliers'
      ? 'الموردين'
      : 'الأصناف والمنتجات';

  const entityLabelEn =
    entityType === 'customers'
      ? 'Customers'
      : entityType === 'suppliers'
      ? 'Suppliers'
      : 'Products';

  const handleSelectEntity = (nextEntity: ExcelImportEntityType) => {
    setEntityType(nextEntity);
    setBanner(null);
    setImportResult(null);
    setRowOverrides({});
  };

  const handleDownloadTemplate = async (targetEntity: ExcelImportEntityType) => {
    setBanner(null);
    const res = await downloadExcelImportTemplate(targetEntity, language === 'en' ? 'en' : 'ar');
    if (res.ok) {
      setBanner({
        type: 'success',
        text: t(
          'تم تجهيز وتنزيل نموذج Excel بنجاح. يمكنك تعبئته ثم رفعه مباشرة في الخطوة التالية.',
          'Excel template downloaded successfully. Fill it out and upload it in the next step.'
        ),
      });
    } else if (res.error) {
      setBanner({ type: 'error', text: res.error });
    }
  };

  const handleFileUpload = async (file: File | null | undefined) => {
    if (!file) return;
    setBanner(null);
    setIsParsingFile(true);
    setImportResult(null);
    try {
      const parsed = await parseExcelWorkbookFile(file);
      setWorkbook(parsed);
      setSelectedSheet(parsed.sheetNames[0]);
      setHeaderRowOverride(undefined);
      setStep(3);
    } catch (err: any) {
      setBanner({
        type: 'error',
        text: err?.message || t('تعذر قراءة ملف Excel.', 'Could not read Excel file.'),
      });
    } finally {
      setIsParsingFile(false);
    }
  };

  const handleApplyPreset = (presetId: string) => {
    setSelectedPresetId(presetId);
    if (!presetId) {
      if (worksheetData) {
        setMapping(autoMapColumns(worksheetData.headers, entityType));
      }
      return;
    }
    const found = presets.find((p) => p.id === presetId);
    if (!found || !worksheetData) return;
    const headerSet = new Set(worksheetData.headers);
    const nextMap: Record<string, string> = {};
    Object.entries(found.mapping || {}).forEach(([fieldKey, headerName]) => {
      if (typeof headerName === 'string' && headerSet.has(headerName)) {
        nextMap[fieldKey] = headerName;
      }
    });
    setMapping(nextMap);
    setBanner({
      type: 'info',
      text: t(`تم تطبيق قالب الربط (${found.name}).`, `Applied mapping preset (${found.name}).`),
    });
  };

  const handleSavePreset = async () => {
    const cleanName = presetNameInput.trim();
    if (!cleanName) {
      setBanner({
        type: 'error',
        text: t('يرجى كتابة اسم لقالب الربط قبل الحفظ.', 'Please enter a preset name before saving.'),
      });
      return;
    }
    setIsSavingPreset(true);
    const res = await saveExcelImportPreset({
      name: cleanName,
      entityType,
      sourceProgram: worksheetData?.detectedSourceProgram || 'excel_generic',
      mapping,
    });
    setIsSavingPreset(false);
    if (res.success && res.preset) {
      setPresetNameInput('');
      await loadPresetsForEntity(entityType);
      setSelectedPresetId(res.preset.id);
      setBanner({
        type: 'success',
        text: t(`تم حفظ قالب الربط "${res.preset.name}" بنجاح.`, `Saved mapping preset "${res.preset.name}".`),
      });
    } else {
      setBanner({
        type: 'error',
        text: res.error || t('تعذر حفظ قالب الربط.', 'Could not save preset.'),
      });
    }
  };

  const handleDeletePreset = async (id: string) => {
    const res = await deleteExcelImportPreset(id);
    if (res.success) {
      if (selectedPresetId === id) setSelectedPresetId('');
      await loadPresetsForEntity(entityType);
    } else if (res.error) {
      setBanner({ type: 'error', text: res.error });
    }
  };

  const openEditRowModal = (candidate: ExcelImportRowCandidate) => {
    const draft: Record<string, string> = {};
    EXCEL_FIELD_SPECS[entityType].forEach((f) => {
      draft[f.key] = String(candidate.mapped[f.key] ?? '');
    });
    setEditingRow(candidate);
    setEditDraft(draft);
  };

  const saveEditRowModal = () => {
    if (!editingRow) return;
    setRowOverrides((prev) => ({
      ...prev,
      [editingRow.rowIndex]: {
        ...(prev[editingRow.rowIndex] || {}),
        ...editDraft,
      },
    }));
    setEditingRow(null);
  };

  const handleRowActionChange = (rowIndex: number, action: ExcelImportRowAction) => {
    if (action === 'update' && !canEditRecords) {
      setBanner({
        type: 'error',
        text: t('تحديث السجلات المكررة يتطلب صلاحية التعديل.', 'Updating duplicates requires edit permission.'),
      });
      return;
    }
    setDuplicateMode('manual');
    setRowOverrides((prev) => ({
      ...prev,
      [rowIndex]: {
        ...(prev[rowIndex] || {}),
        _action: action,
      },
    }));
  };

  const handleExcludeRow = (rowIndex: number) => {
    setRowOverrides((prev) => ({
      ...prev,
      [rowIndex]: {
        ...(prev[rowIndex] || {}),
        _excluded: true,
      },
    }));
  };

  const handleDuplicateModeChange = (mode: ExcelImportDuplicateMode) => {
    if (mode === 'update' && !canEditRecords) {
      setBanner({
        type: 'error',
        text: t(
          'تحديث البيانات المكررة يتطلب صلاحية التعديل (canEdit). يمكنك استخدام وضع تخطي المكرر.',
          'Updating duplicate records requires edit permission.'
        ),
      });
      return;
    }
    setDuplicateMode(mode);
    if (mode !== 'manual') {
      // Clear manual per-row actions while preserving cell edits & exclusions
      setRowOverrides((prev) => {
        const next: typeof prev = {};
        Object.entries(prev).forEach(([k, v]) => {
          const { _action, ...rest } = v;
          if (Object.keys(rest).length > 0) next[Number(k)] = rest;
        });
        return next;
      });
    }
  };

  const handleExecuteImport = async () => {
    if (!canAccessSelectedEntity) return;
    const backendRows = buildBackendImportRows(entityType, candidates);
    if (backendRows.length === 0) {
      setBanner({
        type: 'error',
        text: t('لا توجد صفوف مؤهلة للاستيراد.', 'No rows available for import.'),
      });
      return;
    }
    if (stats.invalid > 0 && !skipInvalidRows) {
      setBanner({
        type: 'error',
        text: t(
          `يوجد (${stats.invalid}) صفوف خاطئة. يرجى إصلاحها في المعاينة أو تفعيل خيار "استيراد الصفوف الصحيحة وتجاهل الصفوف الخاطئة".`,
          `There are (${stats.invalid}) invalid rows. Fix them in preview or enable "Import valid rows & ignore invalid rows".`
        ),
      });
      return;
    }

    setIsExecuting(true);
    setBanner(null);

    const effectiveAllowBalanceUpdate =
      (duplicateMode === 'update' ||
        candidates.some((c) => !c.excluded && c.action === 'update')) &&
      allowUpdateBalancesAndStock;

    const res = await executeExcelImport({
      entityType,
      sourceProgram: worksheetData?.detectedSourceProgram || 'excel_generic',
      fileName: workbook?.fileName || 'excel_import.xlsx',
      sheetName: selectedSheet || 'Sheet1',
      duplicateMode,
      allowUpdateBalancesAndStock: effectiveAllowBalanceUpdate,
      skipInvalidRows,
      defaultWarehouseId: entityType === 'products' ? targetWarehouseId : undefined,
      mapping,
      rows: backendRows,
    });

    setIsExecuting(false);

    if (!res.success) {
      setBanner({
        type: 'error',
        text: res.error || t('فشل تنفيذ استيراد البيانات.', 'Excel import failed.'),
      });
      return;
    }

    setImportResult({
      queuedOffline: res.queuedOffline,
      response: res.response,
    });

    if (res.queuedOffline) {
      setBanner({
        type: 'info',
        text: t(
          'تم حفظ دفعة الاستيراد محليًا في قائمة المزامنة (Offline) وسيتم اعتمادها بالكامل فور الإرسال أو استعادة الاتصال بالسيرفر.',
          'Import batch queued locally offline and will sync atomically upon connection.'
        ),
      });
    } else {
      setBanner({
        type: 'success',
        text: t(
          `تم تنفيذ الاستيراد بنجاح: إضافة ${res.response?.createdCount || 0}، تحديث ${res.response?.updatedCount || 0}، تخطي ${res.response?.skippedCount || 0}.`,
          `Import completed: ${res.response?.createdCount || 0} created, ${res.response?.updatedCount || 0} updated, ${res.response?.skippedCount || 0} skipped.`
        ),
      });
    }
  };

  const handleConfirmRollback = async () => {
    if (!batchToRollback) return;
    setIsRollingBack(true);
    const res = await rollbackExcelImportBatch(batchToRollback.id);
    setIsRollingBack(false);
    setBatchToRollback(null);
    if (!res.success) {
      setBanner({
        type: 'error',
        text: res.error || t('تعذر التراجع عن الدفعة.', 'Could not roll back batch.'),
      });
      return;
    }
    setBanner({
      type: 'success',
      text: t(
        `تم التراجع عن الدفعة: حذف ${res.revertedCreatedCount || 0} سجل مضاف، استعادة ${res.restoredUpdatedCount || 0} سجل محدّث${
          (res.retainedReferencedCount || 0) > 0
            ? `، مع الإبقاء على ${res.retainedReferencedCount} سجل مرتبط بفواتير أو حركات.`
            : '.'
        }`,
        `Rollback done: ${res.revertedCreatedCount || 0} created removed, ${res.restoredUpdatedCount || 0} updated restored.`
      ),
    });
    await loadBatchHistory();
  };

  const resetWizardForNewImport = () => {
    setWorkbook(null);
    setSelectedSheet('');
    setHeaderRowOverride(undefined);
    setMapping({});
    setRowOverrides({});
    setImportResult(null);
    setAllowUpdateBalancesAndStock(false);
    setDuplicateMode('skip');
    setPreviewFilter('all');
    setPreviewSearch('');
    setStep(1);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  if (isBlockedRole || (!canImportCustomers && !canImportSuppliers && !canImportProducts)) {
    return (
      <div className="p-6 max-w-3xl mx-auto">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center space-y-3">
          <Lock className="w-10 h-10 text-amber-500 mx-auto" />
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">
            {t('غير مصرح بالوصول إلى استيراد البيانات من Excel', 'Access Denied to Excel Data Import')}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {t(
              'هذه الشاشة متاحة فقط للموظفين المصرح لهم بإدارة العملاء أو الموردين أو المخزون والأصناف.',
              'This module is restricted to authorized staff managing customers, suppliers, or inventory.'
            )}
          </p>
        </div>
      </div>
    );
  }

  const fieldSpecs = EXCEL_FIELD_SPECS[entityType];
  const hasMappedName = Boolean(mapping.name);

  return (
    <div className="p-4 sm:p-6 max-w-[1440px] mx-auto space-y-5" dir={isRtl ? 'rtl' : 'ltr'}>
      {/* Page Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-lg bg-emerald-600/10 dark:bg-emerald-500/15 border border-emerald-600/20 flex items-center justify-center shrink-0">
            <FileSpreadsheet className="w-6 h-6 text-emerald-700 dark:text-emerald-400" />
          </div>
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white">
              {t('استيراد البيانات من Excel', 'Excel Data Import (XLSX / XLS)')}
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-0.5">
              {t(
                'استيراد جماعي ذكي وآمن للعملاء والموردين والأصناف من ملفات XLSX وXLS وملفات Brand Store مع المعاينة وكشف التكرارات قبل الحفظ.',
                'Smart bulk import for customers, suppliers, and products from XLSX, XLS, and Brand Store exports with pre-commit audit.'
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('wizard')}
            className={`px-3.5 py-2 rounded-lg text-sm font-semibold border transition flex items-center gap-2 ${
              activeTab === 'wizard'
                ? 'bg-emerald-600 text-white border-emerald-600'
                : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
            }`}
          >
            <Sparkles className="w-4 h-4" />
            <span>{t('معالج الاستيراد', 'Import Wizard')}</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`px-3.5 py-2 rounded-lg text-sm font-semibold border transition flex items-center gap-2 ${
              activeTab === 'history'
                ? 'bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 border-slate-900 dark:border-amber-500'
                : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
            }`}
          >
            <History className="w-4 h-4" />
            <span>{t('سجل الدفعات والتراجع', 'Batch History & Rollback')}</span>
          </button>
        </div>
      </div>

      {banner && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm flex items-start gap-2.5 ${
            banner.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
              : banner.type === 'error'
              ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200'
              : 'bg-sky-50 dark:bg-sky-950/40 border-sky-200 dark:border-sky-800 text-sky-900 dark:text-sky-200'
          }`}
        >
          {banner.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
          ) : banner.type === 'error' ? (
            <XCircle className="w-4 h-4 mt-0.5 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          )}
          <span className="font-medium leading-relaxed">{banner.text}</span>
        </div>
      )}

      {activeTab === 'history' ? (
        /* Batch History & Safe Rollback Tab */
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-4 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                {t('سجل عمليات الاستيراد السابقة', 'Previous Excel Import Batches')}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t(
                  'يمكن التراجع بأمان عن أي دفعة استيراد دون المساس بالسجلات المرتبطة بفواتير أو حركات مخزنية.',
                  'Safely roll back import batches; records referenced by invoices or movements remain protected.'
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={loadBatchHistory}
              disabled={isLoadingBatches}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingBatches ? 'animate-spin' : ''}`} />
              <span>{t('تحديث السجل', 'Refresh')}</span>
            </button>
          </div>

          {batches.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
              {isLoadingBatches
                ? t('جاري تحميل سجل دفعات الاستيراد...', 'Loading import batches...')
                : t('لا توجد دفعات استيراد Excel مسجلة حتى الآن.', 'No Excel import batches recorded yet.')}
            </div>
          ) : (
            <InfiniteScrollSection
              items={batches}
              getKey={(b) => String(b.id)}
              serverEntity="import_batches"
              serverEnabled
              resetKey="excel-import-batches"
              className="overflow-x-auto max-h-[60vh] overflow-y-auto"
            >
              {(visibleBatches) => (
              <table className="w-full text-sm text-start border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700 text-xs">
                    <th className="py-2.5 px-3 font-semibold text-start">{t('التاريخ', 'Date')}</th>
                    <th className="py-2.5 px-3 font-semibold text-start">{t('القسم', 'Entity')}</th>
                    <th className="py-2.5 px-3 font-semibold text-start">{t('الملف والورقة', 'File / Sheet')}</th>
                    <th className="py-2.5 px-3 font-semibold text-start">{t('المصدر', 'Source')}</th>
                    <th className="py-2.5 px-3 font-semibold text-start tabular-nums">{t('الإضافة / التحديث / التخطي', 'Created / Updated / Skipped')}</th>
                    <th className="py-2.5 px-3 font-semibold text-start">{t('الحالة', 'Status')}</th>
                    <th className="py-2.5 px-3 font-semibold text-start">{t('المستخدم', 'User')}</th>
                    <th className="py-2.5 px-3 font-semibold text-end">{t('إجراء', 'Action')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {visibleBatches.map((b) => (
                    <tr key={b.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-3 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap tabular-nums">
                        {formatLocaleDateTime(b.createdAt)}
                      </td>
                      <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-white">
                        {b.entityType === 'customers'
                          ? t('العملاء', 'Customers')
                          : b.entityType === 'suppliers'
                          ? t('الموردين', 'Suppliers')
                          : t('الأصناف', 'Products')}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-slate-800 dark:text-slate-200 text-xs">{b.fileName}</div>
                        <div className="text-[11px] text-slate-500">{b.sheetName}</div>
                      </td>
                      <td className="py-2.5 px-3 text-xs text-slate-600 dark:text-slate-400">
                        {b.sourceProgram === 'brand_store' ? 'Brand Store' : 'Excel'}
                      </td>
                      <td className="py-2.5 px-3 text-xs tabular-nums">
                        <span className="text-emerald-700 dark:text-emerald-400 font-bold">+{b.createdCount}</span>
                        <span className="mx-1.5 text-slate-400">/</span>
                        <span className="text-sky-700 dark:text-sky-400 font-bold">~{b.updatedCount}</span>
                        <span className="mx-1.5 text-slate-400">/</span>
                        <span className="text-slate-500">{b.skippedCount}</span>
                      </td>
                      <td className="py-2.5 px-3 text-xs">
                        {b.status === 'rolled_back' ? (
                          <span className="inline-block px-2 py-0.5 rounded border border-rose-300 dark:border-rose-700 bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 font-semibold">
                            {t('تم التراجع', 'Rolled back')}
                          </span>
                        ) : b.status === 'partially_rolled_back' ? (
                          <span className="inline-block px-2 py-0.5 rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 font-semibold">
                            {t('تراجع جزئي', 'Partial rollback')}
                          </span>
                        ) : (
                          <span className="inline-block px-2 py-0.5 rounded border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 font-semibold">
                            {t('معتمد', 'Committed')}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-xs text-slate-600 dark:text-slate-300">
                        {b.createdByName || '-'}
                      </td>
                      <td className="py-2.5 px-3 text-end">
                        {canRollbackBatches && b.status === 'committed' && (
                          <button
                            type="button"
                            onClick={() => setBatchToRollback(b)}
                            className="px-2.5 py-1 rounded border border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-semibold inline-flex items-center gap-1"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>{t('تراجع', 'Rollback')}</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              )}
            </InfiniteScrollSection>
          )}
        </div>
      ) : (
        /* Wizard View */
        <div className="space-y-4">
          {/* Stepper Bar */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-5 gap-2">
              {[
                { num: 1 as const, label: t('1. القسم والنماذج', '1. Section & Templates') },
                { num: 2 as const, label: t('2. رفع الملف والورقة', '2. File & Sheet') },
                { num: 3 as const, label: t('3. ربط الأعمدة', '3. Column Mapping') },
                { num: 4 as const, label: t('4. المعاينة والتصحيح', '4. Preview & Audit') },
                { num: 5 as const, label: t('5. التأكيد والتنفيذ', '5. Confirm & Import') },
              ].map((s) => {
                const isActive = step === s.num;
                const isDone = step > s.num || Boolean(importResult && s.num === 5);
                const canJump =
                  s.num === 1 ||
                  (s.num === 2 && canAccessSelectedEntity) ||
                  (s.num >= 3 && Boolean(workbook && worksheetData));
                return (
                  <button
                    key={s.num}
                    type="button"
                    disabled={!canJump || Boolean(importResult && s.num < 5)}
                    onClick={() => canJump && setStep(s.num)}
                    className={`px-3 py-2 rounded-lg text-xs font-bold border text-start transition flex items-center justify-between gap-2 ${
                      isActive
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : isDone
                        ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                        : 'bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700 disabled:opacity-45'
                    }`}
                  >
                    <span className="truncate">{s.label}</span>
                    {isDone && !isActive && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* STEP 1: Section & Templates */}
          {step === 1 && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {(
                  [
                    {
                      key: 'customers' as const,
                      title: t('استيراد العملاء', 'Import Customers'),
                      desc: t(
                        'الاسم، الكود، الهاتف، الهاتف الإضافي، العنوان، المحافظة والمنطقة، الرصيد الافتتاحي، الحد الائتماني، ونوع التعامل (نقدي/آجل).',
                        'Name, code, phones, address, governorate/area, opening balance, credit limit, dealing type.'
                      ),
                      icon: Users,
                      allowed: canImportCustomers,
                      count: (customers || []).length,
                    },
                    {
                      key: 'suppliers' as const,
                      title: t('استيراد الموردين', 'Import Suppliers'),
                      desc: t(
                        'الاسم، الكود، اسم الشركة، الهاتف، الهاتف الإضافي، العنوان، المحافظة، الرصيد الافتتاحي، وبيانات التواصل.',
                        'Name, code, company, phones, address, region, opening balance, contact details.'
                      ),
                      icon: Truck,
                      allowed: canImportSuppliers,
                      count: (suppliers || []).length,
                    },
                    {
                      key: 'products' as const,
                      title: t('استيراد الأصناف والمنتجات', 'Import Products & Inventory'),
                      desc: t(
                        'الاسم، الكود، الباركود، المجموعة، التصنيف، الوحدة، أسعار الشراء والبيع والجملة، الحد الأدنى، والكمية الافتتاحية.',
                        'Name, code, barcode, group, category, unit, purchase/selling/wholesale prices, min stock & opening stock.'
                      ),
                      icon: Package,
                      allowed: canImportProducts,
                      count: (products || []).length,
                    },
                  ]
                ).map((card) => {
                  const Icon = card.icon;
                  const selected = entityType === card.key;
                  return (
                    <div
                      key={card.key}
                      className={`rounded-xl border p-4 flex flex-col justify-between gap-4 transition ${
                        !card.allowed
                          ? 'bg-slate-50 dark:bg-slate-900/40 border-slate-200 dark:border-slate-800 opacity-60'
                          : selected
                          ? 'bg-white dark:bg-slate-900 border-emerald-600 ring-1 ring-emerald-600'
                          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                      }`}
                    >
                      <div className="space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            disabled={!card.allowed}
                            onClick={() => handleSelectEntity(card.key)}
                            className="flex items-center gap-2.5 text-start"
                          >
                            <div
                              className={`w-10 h-10 rounded-lg border flex items-center justify-center ${
                                selected
                                  ? 'bg-emerald-600 text-white border-emerald-600'
                                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                              }`}
                            >
                              <Icon className="w-5 h-5" />
                            </div>
                            <div>
                              <div className="font-bold text-slate-900 dark:text-white text-sm">
                                {card.title}
                              </div>
                              <div className="text-xs text-slate-500 tabular-nums">
                                {t(`السجلات الحالية: ${formatLocaleNumber(card.count)}`, `Current records: ${card.count}`)}
                              </div>
                            </div>
                          </button>
                          {!card.allowed && <Lock className="w-4 h-4 text-slate-400 shrink-0" />}
                        </div>

                        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                          {card.desc}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                        <button
                          type="button"
                          disabled={!card.allowed}
                          onClick={() => {
                            handleSelectEntity(card.key);
                            setStep(2);
                          }}
                          className={`flex-1 px-3 py-2 rounded-lg text-xs font-bold border transition ${
                            selected && card.allowed
                              ? 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700'
                              : 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100 disabled:opacity-40'
                          }`}
                        >
                          {t('اختيار والانتقال للرفع', 'Select & Upload')}
                        </button>

                        <button
                          type="button"
                          disabled={!card.allowed}
                          onClick={() => handleDownloadTemplate(card.key)}
                          className="px-3 py-2 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 disabled:opacity-40"
                          title={t('تنزيل نموذج Excel جاهز للتعبئة', 'Download Ready Excel Template')}
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>{t('نموذج XLSX', 'Template')}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-400">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                  <span>
                    {t(
                      'يدعم المعالج ملفات Brand Store وبرامج المحاسبة الأخرى تلقائياً، ويكتشف الأعمدة العربية والإنجليزية والتكرارات دون تعديل الأرصدة أو المخزون إلا بموافقتك الصريحة.',
                      'Supports Brand Store & other accounting exports automatically, detecting duplicates and preserving existing balances/stock unless explicitly permitted.'
                    )}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={!canAccessSelectedEntity}
                  onClick={() => setStep(2)}
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold inline-flex items-center gap-2 shrink-0 disabled:opacity-50"
                >
                  <span>{t(`متابعة لاستيراد ${entityLabelAr}`, `Continue to ${entityLabelEn}`)}</span>
                  {isRtl ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                </button>
              </div>
            </div>
          )}

          {/* STEP 2: Upload Excel File & Select Worksheet */}
          {step === 2 && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    {t(`رفع ملف Excel (${entityLabelAr})`, `Upload Excel File (${entityLabelEn})`)}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {t('يدعم صيغ .xlsx و .xls متعددة الأوراق (Multi-Sheet) حتى 25 ميجابايت.', 'Supports multi-sheet .xlsx and .xls up to 25MB.')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleDownloadTemplate(entityType)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{t('تحميل نموذج جاهز (.xlsx)', 'Download Template (.xlsx)')}</span>
                </button>
              </div>

              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  handleFileUpload(e.dataTransfer.files?.[0]);
                }}
                onClick={() => fileInputRef.current?.click()}
                className="cursor-pointer border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-emerald-500 dark:hover:border-emerald-500 rounded-xl p-8 text-center transition bg-slate-50/70 dark:bg-slate-800/30 space-y-2.5"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.xlsm,.xlsb"
                  className="hidden"
                  onChange={(e) => handleFileUpload(e.target.files?.[0])}
                />
                <Upload className="w-9 h-9 text-emerald-600 mx-auto" />
                <div className="text-sm font-bold text-slate-800 dark:text-slate-100">
                  {isParsingFile
                    ? t('جاري قراءة وتحليل ملف Excel...', 'Reading and parsing Excel file...')
                    : workbook
                    ? `${workbook.fileName} — ${t('انقر لاستبدال الملف', 'Click to replace file')}`
                    : t('اسحب ملف Excel (.xlsx / .xls) هنا أو انقر للاختيار', 'Drag & drop .xlsx / .xls here or click to browse')}
                </div>
                <div className="text-xs text-slate-500">
                  {t('الأرقام العربية واللاتينية وصفوف العناوين في Brand Store تُكتشف تلقائياً.', 'Arabic/Latin digits and Brand Store header rows are auto-detected.')}
                </div>
              </div>

              {workbook && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                      {t('ورقة العمل (Worksheet)', 'Worksheet')}
                    </label>
                    <select
                      value={selectedSheet}
                      onChange={(e) => {
                        setSelectedSheet(e.target.value);
                        setHeaderRowOverride(undefined);
                      }}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-slate-900 dark:text-white"
                    >
                      {workbook.sheetNames.map((name) => (
                        <option key={name} value={name}>
                          {name} ({Math.max(0, (workbook.sheets[name]?.length || 1) - 1)} {t('صف', 'rows')})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                      {t('رقم صف عناوين الأعمدة (تلقائي قابل للتعديل)', 'Header Row Number')}
                    </label>
                    <select
                      value={worksheetData?.headerRowIndex ?? 0}
                      onChange={(e) => setHeaderRowOverride(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-slate-900 dark:text-white"
                    >
                      {(workbook.sheets[selectedSheet] || []).slice(0, 12).map((row, idx) => (
                        <option key={idx} value={idx}>
                          {t(`صف ${idx + 1}`, `Row ${idx + 1}`)}:{' '}
                          {(Array.isArray(row) ? row : [])
                            .filter(Boolean)
                            .slice(0, 4)
                            .join(' | ')
                            .slice(0, 60)}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5"
                >
                  {isRtl ? <ArrowRight className="w-4 h-4" /> : <ArrowLeft className="w-4 h-4" />}
                  <span>{t('السابق', 'Back')}</span>
                </button>
                <button
                  type="button"
                  disabled={!workbook || !worksheetData || worksheetData.totalNonEmptyRows === 0}
                  onClick={() => setStep(3)}
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold inline-flex items-center gap-1.5 disabled:opacity-45"
                >
                  <span>{t('التالي: ربط الأعمدة', 'Next: Column Mapping')}</span>
                  {isRtl ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                </button>
              </div>
            </div>
          )}

          {/* STEP 3: Column Mapping & Saved Presets */}
          {step === 3 && worksheetData && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-bold text-slate-900 dark:text-white">
                      {t('ربط أعمدة Excel بحقول النظام', 'Map Excel Columns to System Fields')}
                    </h2>
                    {worksheetData.detectedSourceProgram === 'brand_store' && (
                      <span className="px-2 py-0.5 rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 text-xs font-bold">
                        {t('تم التعرف على تنسيق Brand Store تلقائياً', 'Brand Store format detected')}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {t(
                      `الملف: ${workbook?.fileName} • الورقة: ${worksheetData.sheetName} • عدد الصفوف: ${formatLocaleNumber(worksheetData.totalNonEmptyRows)}`,
                      `File: ${workbook?.fileName} • Sheet: ${worksheetData.sheetName} • Rows: ${worksheetData.totalNonEmptyRows}`
                    )}
                  </p>
                </div>

                {/* Preset Bar */}
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={selectedPresetId}
                    onChange={(e) => handleApplyPreset(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-white"
                  >
                    <option value="">{t('ربط تلقائي ذكي (افتراضي)', 'Smart Auto-Mapping')}</option>
                    {presets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>

                  {selectedPresetId && (
                    <button
                      type="button"
                      onClick={() => handleDeletePreset(selectedPresetId)}
                      className="p-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                      title={t('حذف القالب المحدد', 'Delete selected preset')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}

                  <div className="flex flex-wrap sm:flex-nowrap items-center gap-1 w-full sm:w-auto">
                    <input
                      type="text"
                      value={presetNameInput}
                      onChange={(e) => setPresetNameInput(e.target.value)}
                      placeholder={t('اسم قالب جديد...', 'New preset name...')}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs w-full sm:w-40 flex-1 min-w-[120px] text-slate-900 dark:text-white"
                    />
                    <button
                      type="button"
                      disabled={isSavingPreset}
                      onClick={handleSavePreset}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center gap-1 shrink-0"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{t('حفظ القالب', 'Save')}</span>
                    </button>
                  </div>
                </div>
              </div>

              {workbook && workbook.sheetNames.length > 1 && (
                <div className="flex flex-wrap items-center gap-3 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-xs">
                  <span className="font-bold text-slate-700 dark:text-slate-200">
                    {t('الورقة النشطة:', 'Active sheet:')}
                  </span>
                  <select
                    value={selectedSheet}
                    onChange={(e) => {
                      setSelectedSheet(e.target.value);
                      setHeaderRowOverride(undefined);
                    }}
                    className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                  >
                    {workbook.sheetNames.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
                <table className="w-full text-sm border-collapse text-start">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300">
                      <th className="py-2.5 px-3 font-semibold text-start">{t('حقل برنامج تجارتي', 'System Field')}</th>
                      <th className="py-2.5 px-3 font-semibold text-start">{t('العمود في ملف Excel', 'Excel Column')}</th>
                      <th className="py-2.5 px-3 font-semibold text-start">{t('عينة من البيانات', 'Sample Values')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {fieldSpecs.map((spec) => {
                      const chosenCol = mapping[spec.key] || '';
                      const sampleVals = chosenCol
                        ? worksheetData.rawRows
                            .slice(0, 3)
                            .map((r) => String(r[chosenCol] ?? '').trim())
                            .filter(Boolean)
                        : [];
                      return (
                        <tr key={spec.key} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                          <td className="py-2 px-3">
                            <div className="font-semibold text-slate-900 dark:text-white text-xs sm:text-sm">
                              {language === 'en' ? spec.labelEn : spec.labelAr}
                            </div>
                          </td>
                          <td className="py-2 px-3 min-w-[220px]">
                            <select
                              value={chosenCol}
                              onChange={(e) =>
                                setMapping((prev) => ({
                                  ...prev,
                                  [spec.key]: e.target.value,
                                }))
                              }
                              className={`w-full px-2.5 py-1.5 rounded-lg border text-xs sm:text-sm bg-white dark:bg-slate-800 text-slate-900 dark:text-white ${
                                spec.required && !chosenCol
                                  ? 'border-rose-400 dark:border-rose-700'
                                  : chosenCol
                                  ? 'border-emerald-400 dark:border-emerald-700'
                                  : 'border-slate-300 dark:border-slate-700'
                              }`}
                            >
                              <option value="">{t('-- غير مربوط (تجاهل) --', '-- Unmapped --')}</option>
                              {worksheetData.headers.map((h) => (
                                <option key={h} value={h}>
                                  {h}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2 px-3 text-xs text-slate-500 dark:text-slate-400 max-w-xs truncate">
                            {sampleVals.length > 0 ? sampleVals.join(' • ') : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {!hasMappedName && (
                <div className="text-xs text-rose-700 dark:text-rose-300 font-semibold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{t('يجب ربط الحقل الإلزامي (الاسم) قبل الانتقال للمعاينة.', 'You must map the required Name column before continuing.')}</span>
                </div>
              )}

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5"
                >
                  {isRtl ? <ArrowRight className="w-4 h-4" /> : <ArrowLeft className="w-4 h-4" />}
                  <span>{t('السابق', 'Back')}</span>
                </button>
                <button
                  type="button"
                  disabled={!hasMappedName}
                  onClick={() => setStep(4)}
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold inline-flex items-center gap-1.5 disabled:opacity-45"
                >
                  <span>{t('التالي: معاينة البيانات وتدقيقها', 'Next: Preview & Audit')}</span>
                  {isRtl ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                </button>
              </div>
            </div>
          )}

          {/* STEP 4: Full Preview, Validation, Duplicate Strategy & Inline Repair */}
          {step === 4 && (
            <div className="space-y-4">
              {/* Summary Metrics Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
                  <div className="text-xs text-slate-500">{t('إجمالي الصفوف', 'Total Rows')}</div>
                  <div className="text-xl font-bold text-slate-900 dark:text-white mt-1 tabular-nums">
                    {formatLocaleNumber(stats.activeCount)}
                  </div>
                </div>
                <div className="bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-900 rounded-xl p-3.5">
                  <div className="text-xs text-emerald-700 dark:text-emerald-400">{t('صفوف صحيحة وجاهزة', 'Valid Rows')}</div>
                  <div className="text-xl font-bold text-emerald-700 dark:text-emerald-400 mt-1 tabular-nums">
                    {formatLocaleNumber(stats.valid)}
                  </div>
                </div>
                <div className="bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-900 rounded-xl p-3.5">
                  <div className="text-xs text-amber-700 dark:text-amber-400">{t('صفوف مكررة', 'Duplicate Rows')}</div>
                  <div className="text-xl font-bold text-amber-700 dark:text-amber-400 mt-1 tabular-nums">
                    {formatLocaleNumber(stats.duplicate)}
                  </div>
                </div>
                <div className="bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-900 rounded-xl p-3.5">
                  <div className="text-xs text-rose-700 dark:text-rose-400">{t('صفوف خاطئة', 'Invalid Rows')}</div>
                  <div className="text-xl font-bold text-rose-700 dark:text-rose-400 mt-1 tabular-nums">
                    {formatLocaleNumber(stats.invalid)}
                  </div>
                </div>
              </div>

              {/* Controls Card */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-4">
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                      {t('سياسة التعامل مع السجلات المكررة', 'Duplicate Handling Policy')}
                    </label>
                    <select
                      value={duplicateMode}
                      onChange={(e) => handleDuplicateModeChange(e.target.value as ExcelImportDuplicateMode)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-slate-900 dark:text-white"
                    >
                      <option value="skip">{t('تخطي المكرر (عدم التعديل)', 'Skip duplicates (Default)')}</option>
                      <option value="update" disabled={!canEditRecords}>
                        {t('تحديث بيانات السجلات المكررة', 'Update existing duplicate records')}
                      </option>
                      <option value="manual">{t('مراجعة وتحديد يدوي لكل صف', 'Manual per-row decision')}</option>
                    </select>
                  </div>

                  {entityType === 'products' && (
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                        {t('المستودع الافتراضي للكميات الافتتاحية', 'Target Warehouse for Opening Stock')}
                      </label>
                      <select
                        value={targetWarehouseId}
                        onChange={(e) => setTargetWarehouseId(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-slate-900 dark:text-white"
                      >
                        {activeWarehouses.map((wh) => (
                          <option key={wh.id} value={wh.id}>
                            {wh.name} {wh.isDefault ? t('(افتراضي)', '(Default)') : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="flex flex-col justify-end gap-2">
                    <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={skipInvalidRows}
                        onChange={(e) => setSkipInvalidRows(e.target.checked)}
                        className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                      />
                      <span>
                        {t('استيراد الصفوف الصحيحة وتجاهل الصفوف الخاطئة فقط', 'Import valid rows and ignore invalid rows')}
                      </span>
                    </label>
                  </div>
                </div>

                {/* Critical Financial & Inventory Protection Gate */}
                {(duplicateMode === 'update' ||
                  candidates.some((c) => !c.excluded && c.action === 'update')) && (
                  <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 mt-0.5 shrink-0" />
                    <div className="space-y-1.5 text-xs text-amber-900 dark:text-amber-200">
                      <div className="font-bold">
                        {t(
                          'حماية الأرصدة والمخزون الحالية مفعلة تلقائياً',
                          'Existing Balances & Stock Protection Active'
                        )}
                      </div>
                      <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
                        <input
                          type="checkbox"
                          checked={allowUpdateBalancesAndStock}
                          onChange={(e) => setAllowUpdateBalancesAndStock(e.target.checked)}
                          className="rounded border-amber-400 text-amber-600 focus:ring-amber-500"
                        />
                        <span>
                          {t(
                            'أوافق صراحة على السماح بتحديث الأرصدة الافتتاحية أو كميات المخزون للسجلات المكررة (افتراضياً: لا تُعدّل)',
                            'Explicitly allow updating opening balances or stock quantities on duplicate records (default: protected)'
                          )}
                        </span>
                      </label>
                    </div>
                  </div>
                )}

                {/* Filters, Search & Error Export */}
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="tejarty-mobile-filter-strip md:flex-wrap md:overflow-visible items-center gap-1.5">
                    {(
                      [
                        { id: 'all' as const, label: `${t('الكل', 'All')} (${stats.activeCount})` },
                        { id: 'valid' as const, label: `${t('صحيحة', 'Valid')} (${stats.valid})` },
                        { id: 'duplicate' as const, label: `${t('مكررة', 'Duplicates')} (${stats.duplicate})` },
                        { id: 'invalid' as const, label: `${t('خاطئة', 'Invalid')} (${stats.invalid})` },
                      ]
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => {
                          setPreviewFilter(tab.id);
                          if (previewScrollRef.current) previewScrollRef.current.scrollTop = 0;
                        }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition whitespace-nowrap shrink-0 ${
                          previewFilter === tab.id
                            ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                            : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
                    <div className="relative w-full sm:w-56">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute top-1/2 -translate-y-1/2 start-2.5 pointer-events-none" />
                      <input
                        type="text"
                        value={previewSearch}
                        onChange={(e) => {
                          setPreviewSearch(e.target.value);
                          if (previewScrollRef.current) previewScrollRef.current.scrollTop = 0;
                        }}
                        placeholder={t('بحث داخل المعاينة...', 'Search preview...')}
                        className="ps-8 pe-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs w-full text-slate-900 dark:text-white"
                      />
                    </div>

                    {stats.invalid + stats.duplicate > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          downloadRejectedRowsReport(
                            entityType,
                            candidates,
                            language === 'en' ? 'en' : 'ar'
                          )
                        }
                        className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{t('تصدير الأخطاء والتكرارات (.xlsx)', 'Export Issues (.xlsx)')}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Preview Table */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                <div ref={previewScrollRef} className="overflow-x-auto overflow-y-auto max-h-[60vh]">
                  <table className="w-full text-xs sm:text-sm border-collapse text-start">
                    <thead>
                      <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300">
                        <th className="py-2.5 px-3 font-semibold text-start">#</th>
                        <th className="py-2.5 px-3 font-semibold text-start">{t('الحالة', 'Status')}</th>
                        <th className="py-2.5 px-3 font-semibold text-start">{t('الاسم', 'Name')}</th>
                        <th className="py-2.5 px-3 font-semibold text-start">{t('الكود', 'Code')}</th>
                        {entityType === 'products' ? (
                          <>
                            <th className="py-2.5 px-3 font-semibold text-start">{t('التصنيف / المجموعة', 'Category / Group')}</th>
                            <th className="py-2.5 px-3 font-semibold text-start tabular-nums">{t('شراء / بيع', 'Cost / Sell')}</th>
                            <th className="py-2.5 px-3 font-semibold text-start tabular-nums">{t('الكمية', 'Qty')}</th>
                          </>
                        ) : (
                          <>
                            <th className="py-2.5 px-3 font-semibold text-start">{t('الهاتف', 'Phone')}</th>
                            <th className="py-2.5 px-3 font-semibold text-start">{t('المحافظة / المنطقة', 'Region')}</th>
                            <th className="py-2.5 px-3 font-semibold text-start tabular-nums">{t('الرصيد الافتتاحي', 'Opening Bal.')}</th>
                          </>
                        )}
                        <th className="py-2.5 px-3 font-semibold text-start">{t('ملاحظات الفحص', 'Audit Notes')}</th>
                        <th className="py-2.5 px-3 font-semibold text-start">{t('القرار', 'Action')}</th>
                        <th className="py-2.5 px-3 font-semibold text-end">{t('تعديل', 'Edit')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {paginatedCandidates.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="py-8 text-center text-slate-500 text-sm">
                            {t('لا توجد صفوف مطابقة للفلتر الحالي.', 'No rows match the current filter.')}
                          </td>
                        </tr>
                      ) : (
                        paginatedCandidates.map((c) => {
                          const rowBg =
                            c.status === 'invalid'
                              ? 'bg-rose-50/50 dark:bg-rose-950/20'
                              : c.status === 'duplicate'
                              ? 'bg-amber-50/40 dark:bg-amber-950/15'
                              : '';
                          return (
                            <tr key={c.rowIndex} className={`${rowBg} hover:bg-slate-50/70 dark:hover:bg-slate-800/40`}>
                              <td className="py-2 px-3 tabular-nums text-xs text-slate-500">
                                {c.rowIndex}
                              </td>
                              <td className="py-2 px-3 text-xs whitespace-nowrap">
                                {c.status === 'valid' ? (
                                  <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-bold">
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    {t('صحيح', 'Valid')}
                                  </span>
                                ) : c.status === 'duplicate' ? (
                                  <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-bold">
                                    <Layers className="w-3.5 h-3.5" />
                                    {t('مكرر', 'Duplicate')}
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-rose-700 dark:text-rose-400 font-bold">
                                    <XCircle className="w-3.5 h-3.5" />
                                    {t('خاطئ', 'Invalid')}
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-3 font-semibold text-slate-900 dark:text-white">
                                {c.mapped.name || <span className="text-rose-500 italic">{t('(فارغ)', '(Empty)')}</span>}
                              </td>
                              <td className="py-2 px-3 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                                {c.mapped.code || t('تلقائي', 'Auto')}
                              </td>
                              {entityType === 'products' ? (
                                <>
                                  <td className="py-2 px-3 text-xs text-slate-600 dark:text-slate-300">
                                    {[c.mapped.groupName, c.mapped.category].filter(Boolean).join(' / ') || t('عام', 'General')}
                                  </td>
                                  <td className="py-2 px-3 text-xs tabular-nums text-slate-700 dark:text-slate-200">
                                    {formatLocaleNumber(c.mapped._purchasePriceNum || 0)} / {formatLocaleNumber(c.mapped._sellingPriceNum || 0)}
                                  </td>
                                  <td className="py-2 px-3 text-xs tabular-nums font-semibold">
                                    {formatLocaleNumber(c.mapped._openingQuantityNum || 0)}
                                  </td>
                                </>
                              ) : (
                                <>
                                  <td className="py-2 px-3 text-xs tabular-nums text-slate-700 dark:text-slate-200">
                                    {c.mapped.phone || '—'}
                                  </td>
                                  <td className="py-2 px-3 text-xs text-slate-600 dark:text-slate-300">
                                    {[c.mapped.governorate, c.mapped.area].filter(Boolean).join(' - ') || '—'}
                                  </td>
                                  <td className="py-2 px-3 text-xs tabular-nums font-semibold">
                                    {formatLocaleNumber(c.mapped._openingBalanceNum || 0)}
                                  </td>
                                </>
                              )}
                              <td className="py-2 px-3 text-xs max-w-[240px]">
                                {c.errors.length > 0 ? (
                                  <span className="text-rose-700 dark:text-rose-300 font-medium">
                                    {c.errors.map((er) => (language === 'en' ? er.messageEn : er.messageAr)).join('، ')}
                                  </span>
                                ) : c.status === 'duplicate' ? (
                                  <span className="text-amber-800 dark:text-amber-300">
                                    {c.isDuplicateInBatch
                                      ? t('مكرر داخل نفس ملف Excel', 'Duplicate inside Excel sheet')
                                      : t(
                                          `مطابق لسجل: ${c.duplicateMatchName || ''} (${c.duplicateMatchCode || ''})`,
                                          `Matches: ${c.duplicateMatchName || ''} (${c.duplicateMatchCode || ''})`
                                        )}
                                  </span>
                                ) : (
                                  <span className="text-slate-400">—</span>
                                )}
                              </td>
                              <td className="py-2 px-3">
                                {c.status !== 'invalid' && (
                                  <select
                                    value={c.action}
                                    onChange={(e) =>
                                      handleRowActionChange(c.rowIndex, e.target.value as ExcelImportRowAction)
                                    }
                                    className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-white"
                                  >
                                    {c.status === 'valid' && <option value="create">{t('إضافة جديد', 'Create')}</option>}
                                    {c.status === 'duplicate' && !c.isDuplicateInBatch && canEditRecords && (
                                      <option value="update">{t('تحديث الموجود', 'Update')}</option>
                                    )}
                                    <option value="skip">{t('تخطي', 'Skip')}</option>
                                  </select>
                                )}
                              </td>
                              <td className="py-2 px-3 text-end whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => openEditRowModal(c)}
                                  className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                                  title={t('تعديل بيانات الصف', 'Edit row')}
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleExcludeRow(c.rowIndex)}
                                  className="p-1.5 rounded hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400"
                                  title={t('استبعاد الصف من الاستيراد', 'Exclude row')}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                  <InfiniteScrollSentinel
                    sentinelRef={previewSentinelRef}
                    hasMore={hasMorePreview}
                    isLoadingMore={isLoadingMorePreview}
                  />
                </div>

                {previewTotalCount > 0 && (
                  <div className="px-4 py-2 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-600 dark:text-slate-300 bg-slate-50/70 dark:bg-slate-800/40">
                    <span className="tabular-nums font-semibold">
                      {t('إجمالي الصفوف:', 'Total Rows:')} {formatLocaleNumber(previewTotalCount)}
                      {previewLoadedCount < previewTotalCount
                        ? ` (${t('معروض:', 'Loaded:')} ${formatLocaleNumber(previewLoadedCount)})`
                        : ''}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setStep(3)}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5"
                >
                  {isRtl ? <ArrowRight className="w-4 h-4" /> : <ArrowLeft className="w-4 h-4" />}
                  <span>{t('السابق: تعديل الربط', 'Back: Mapping')}</span>
                </button>
                <button
                  type="button"
                  disabled={stats.activeCount === 0 || (stats.invalid > 0 && !skipInvalidRows)}
                  onClick={() => setStep(5)}
                  className="px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold inline-flex items-center gap-1.5 disabled:opacity-45"
                >
                  <span>{t('التالي: التأكيد النهائي والاعتماد', 'Next: Final Confirmation')}</span>
                  {isRtl ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                </button>
              </div>
            </div>
          )}

          {/* STEP 5: Final Explicit Confirmation & Result */}
          {step === 5 && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5">
              {!importResult ? (
                <>
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-lg bg-emerald-600/10 border border-emerald-600/20 flex items-center justify-center shrink-0">
                      <Database className="w-5 h-5 text-emerald-700 dark:text-emerald-400" />
                    </div>
                    <div>
                      <h2 className="text-base font-bold text-slate-900 dark:text-white">
                        {t('مراجعة وتأكيد الاستيراد النهائي', 'Final Review & Import Confirmation')}
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {t(
                          'يتم تنفيذ الحفظ داخل معاملة ذرية واحدة (Atomic Transaction) مع تسجيل كل التفاصيل في سجل المراجعة.',
                          'Committed inside a single atomic transaction with full audit trail logging.'
                        )}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40">
                      <div className="text-xs text-slate-500">{t('القسم المستهدف', 'Target Section')}</div>
                      <div className="text-sm font-bold text-slate-900 dark:text-white mt-1">
                        {language === 'en' ? entityLabelEn : entityLabelAr}
                      </div>
                    </div>
                    <div className="p-3.5 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/30">
                      <div className="text-xs text-emerald-700 dark:text-emerald-400">{t('سيتم إضافته', 'To Create')}</div>
                      <div className="text-lg font-bold text-emerald-700 dark:text-emerald-400 mt-0.5 tabular-nums">
                        {formatLocaleNumber(stats.willCreate)}
                      </div>
                    </div>
                    <div className="p-3.5 rounded-lg border border-sky-200 dark:border-sky-900 bg-sky-50/50 dark:bg-sky-950/30">
                      <div className="text-xs text-sky-700 dark:text-sky-400">{t('سيتم تحديثه', 'To Update')}</div>
                      <div className="text-lg font-bold text-sky-700 dark:text-sky-400 mt-0.5 tabular-nums">
                        {formatLocaleNumber(stats.willUpdate)}
                      </div>
                    </div>
                    <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40">
                      <div className="text-xs text-slate-500">{t('تخطي / تجاهل أخطاء', 'Skip / Invalid Ignored')}</div>
                      <div className="text-lg font-bold text-slate-700 dark:text-slate-200 mt-0.5 tabular-nums">
                        {formatLocaleNumber(stats.willSkip + (skipInvalidRows ? stats.invalid : 0))}
                      </div>
                    </div>
                  </div>

                  {networkStatus === 'disconnected' && (
                    <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-900 dark:text-amber-200">
                      {t(
                        'السيرفر غير متصل حالياً — سيتم حفظ هذه الدفعة في طابور المزامنة (Offline Sync Queue) وإرسالها تلقائياً عند الإرسال اليدوي أو عودة الاتصال.',
                        'Offline mode detected — this batch will be queued safely in your Offline Sync Queue for delivery when online.'
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <button
                      type="button"
                      disabled={isExecuting}
                      onClick={() => setStep(4)}
                      className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5"
                    >
                      {isRtl ? <ArrowRight className="w-4 h-4" /> : <ArrowLeft className="w-4 h-4" />}
                      <span>{t('العودة للمعاينة', 'Back to Preview')}</span>
                    </button>

                    <button
                      type="button"
                      disabled={isExecuting || (stats.willCreate === 0 && stats.willUpdate === 0)}
                      onClick={handleExecuteImport}
                      className="px-6 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold inline-flex items-center gap-2 disabled:opacity-45"
                    >
                      {isExecuting ? (
                        <>
                          <RefreshCw className="w-4 h-4 animate-spin" />
                          <span>{t('جاري تنفيذ الاستيراد...', 'Importing...')}</span>
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="w-4 h-4" />
                          <span>{t('تأكيد واعتماد الاستيراد الآن', 'Confirm & Execute Import')}</span>
                        </>
                      )}
                    </button>
                  </div>
                </>
              ) : (
                /* Completion Summary */
                <div className="space-y-4 text-center py-4">
                  <CheckCircle2 className="w-12 h-12 text-emerald-600 mx-auto" />
                  <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                    {importResult.queuedOffline
                      ? t('تمت جدولة الاستيراد للمزامنة بنجاح', 'Import Batch Queued Offline')
                      : t('اكتمل استيراد البيانات بنجاح', 'Excel Data Import Completed')}
                  </h2>

                  {!importResult.queuedOffline && importResult.response && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 max-w-2xl mx-auto pt-2">
                      <div className="p-3 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/30">
                        <div className="text-xs text-emerald-700 dark:text-emerald-400">{t('تمت إضافتهم', 'Created')}</div>
                        <div className="text-xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                          {formatLocaleNumber(importResult.response.createdCount)}
                        </div>
                      </div>
                      <div className="p-3 rounded-lg border border-sky-200 dark:border-sky-900 bg-sky-50/50 dark:bg-sky-950/30">
                        <div className="text-xs text-sky-700 dark:text-sky-400">{t('تم تحديثهم', 'Updated')}</div>
                        <div className="text-xl font-bold text-sky-700 dark:text-sky-400 tabular-nums">
                          {formatLocaleNumber(importResult.response.updatedCount)}
                        </div>
                      </div>
                      <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50">
                        <div className="text-xs text-slate-500">{t('تم تخطيهم', 'Skipped')}</div>
                        <div className="text-xl font-bold text-slate-700 dark:text-slate-200 tabular-nums">
                          {formatLocaleNumber(importResult.response.skippedCount)}
                        </div>
                      </div>
                      <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50/50 dark:bg-rose-950/30">
                        <div className="text-xs text-rose-700 dark:text-rose-400">{t('مرفوض / خطأ', 'Errors')}</div>
                        <div className="text-xl font-bold text-rose-700 dark:text-rose-400 tabular-nums">
                          {formatLocaleNumber(importResult.response.errorCount)}
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-center gap-2.5 pt-3">
                    <button
                      type="button"
                      onClick={resetWizardForNewImport}
                      className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold"
                    >
                      {t('استيراد ملف جديد', 'Import Another File')}
                    </button>

                    <button
                      type="button"
                      onClick={() => setActiveTab('history')}
                      className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-semibold text-slate-700 dark:text-slate-200"
                    >
                      {t('عرض سجل الدفعات / التراجع', 'View Batch History / Rollback')}
                    </button>

                    {onNavigate && (
                      <button
                        type="button"
                        onClick={() =>
                          onNavigate(
                            entityType === 'customers'
                              ? 'customers'
                              : entityType === 'suppliers'
                              ? 'suppliers'
                              : 'products'
                          )
                        }
                        className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-semibold text-slate-700 dark:text-slate-200"
                      >
                        {t(`الانتقال إلى ${entityLabelAr}`, `Go to ${entityLabelEn}`)}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Inline Row Edit Modal */}
      <Modal
        isOpen={Boolean(editingRow)}
        onClose={() => setEditingRow(null)}
        title={t(
          `تصحيح بيانات الصف رقم ${editingRow?.rowIndex || ''}`,
          `Edit Row #${editingRow?.rowIndex || ''}`
        )}
        maxWidth="2xl"
      >
        <div className="space-y-4" dir={isRtl ? 'rtl' : 'ltr'}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {fieldSpecs.map((spec) => (
              <div key={spec.key} className={spec.key === 'notes' || spec.key === 'address' ? 'sm:col-span-2' : ''}>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {language === 'en' ? spec.labelEn : spec.labelAr}
                </label>
                <input
                  type="text"
                  value={editDraft[spec.key] ?? ''}
                  onChange={(e) =>
                    setEditDraft((prev) => ({
                      ...prev,
                      [spec.key]: e.target.value,
                    }))
                  }
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-slate-900 dark:text-white"
                />
              </div>
            ))}
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setEditingRow(null)}
              className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-semibold text-slate-700 dark:text-slate-200"
            >
              {t('إلغاء', 'Cancel')}
            </button>
            <button
              type="button"
              onClick={saveEditRowModal}
              className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold"
            >
              {t('حفظ التعديلات على الصف', 'Save Row Changes')}
            </button>
          </div>
        </div>
      </Modal>

      {/* Rollback Confirmation Dialog */}
      <ConfirmDialog
        isOpen={Boolean(batchToRollback)}
        onClose={() => { if (!isRollingBack) setBatchToRollback(null); }}
        onConfirm={handleConfirmRollback}
        title={t('تأكيد التراجع الآمن عن دفعة الاستيراد', 'Confirm Safe Batch Rollback')}
        message={t(
          `سيتم حذف السجلات الجديدة غير المستخدمة واستعادة السجلات المحدّثة من الملف (${batchToRollback?.fileName || ''}). أي سجل تم استخدامه بالفعل في فواتير أو طلبات أو حركات مخزنية سيظل محمياً ولن يُحذف.`,
          `Unused newly created records from (${batchToRollback?.fileName || ''}) will be removed and updated records restored. Records already referenced in invoices or movements remain protected.`
        )}
        confirmLabel={t('تنفيذ التراجع الآمن', 'Execute Rollback')}
        cancelLabel={t('إلغاء', 'Cancel')}
        variant="danger"
        isLoading={isRollingBack}
      />
    </div>
  );
};
