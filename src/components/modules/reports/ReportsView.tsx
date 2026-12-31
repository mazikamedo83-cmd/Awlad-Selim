import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import ReactDOM from 'react-dom';
import {
  Search,
  RotateCcw,
  ChevronDown,
  ChevronUp,
  ArrowUpDown,
  Printer,
  FileSpreadsheet,
  FileText,
  History,
  Table2,
  Receipt,
  Calendar,
  BarChart3,
} from 'lucide-react';
import { useData } from '../../../context/DataContext';
import { useAuth } from '../../../context/AuthContext';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleDateTime, formatLocaleNumber } from '../../../i18n/translator';
import { fetchComprehensiveReport, fetchReportSourceDocument } from '../../../services/api';
import { SearchableFilterSelect, type SearchableFilterOption } from '../../common/SearchableFilterSelect';
import { exportToExcel } from '../../common/ExcelExporter';
import { exportTableToPdf } from '../../common/PdfExporter';
import { PrintDocumentModal, type PrintData } from '../../common/PrintDocument';
import { SourceDocumentModal } from './SourceDocumentModal';
import { ItemLifecycleAndPnlPanel } from './ItemLifecycleAndPnlPanel';
import { StoreAnalyticsPanel } from './StoreAnalyticsPanel';
import { resolveDisplayCompanyName } from '../../../utils/branding';
import { InfiniteScrollSentinel } from '../../common/InfiniteScrollSentinel';
import { mergeUniqueByKey } from '../../../hooks/useInfiniteDataList';
import type {
  ComprehensiveReportOption,
  ComprehensiveReportResponse,
  ComprehensiveReportTypeKey,
  ReportMovementTypeKey,
  ReportSourceDocumentResponse,
} from '../../../types';

export interface ReportsViewProps {
  initialTab?: string;
  initialProductId?: string;
}

export const REPORT_TYPE_OPTIONS: ComprehensiveReportOption[] = [
  { key: 'all', label: 'الكل', group: 1 },
  { key: 'sales_items', label: 'أصناف البيع', group: 1 },
  { key: 'sales_invoices', label: 'فواتير بيع', group: 1 },
  { key: 'sales_items_by_unit', label: 'أصناف بيع/ بالوحدة', group: 1 },
  { key: 'sales_items_grouped', label: 'أصناف بيع/مَجمع', group: 1 },
  { key: 'sales_items_grouped_by_customer', label: 'أصناف بيع/مَجمع حسب العميل', group: 1 },
  { key: 'sales_items_grouped_by_category', label: 'أصناف بيع/مَجمع حسب المجموعة', group: 1 },
  { key: 'sales_items_grouped_by_category_class1', label: 'أصناف بيع/مَجمع حسب المجموعة وتصنيف 1', group: 1 },

  { key: 'sales_return_items', label: 'أصناف مرتجع بيع', group: 2 },
  { key: 'sales_return_invoices', label: 'فواتير مرتجع بيع', group: 2 },

  { key: 'purchase_items', label: 'أصناف شراء', group: 3 },
  { key: 'purchase_invoices', label: 'فواتير شراء', group: 3 },

  { key: 'purchase_return_items', label: 'أصناف مرتجع شراء', group: 4 },
  { key: 'purchase_return_invoices', label: 'فواتير مرتجع شراء', group: 4 },

  { key: 'damaged_items', label: 'أصناف تالف', group: 5 },
  { key: 'damaged_invoices', label: 'فواتير تالف', group: 5 },

  { key: 'cash_payment', label: 'سداد نقدى', group: 6 },
  { key: 'cash_payment_customer', label: 'سداد نقدى/عميل', group: 6 },
  { key: 'cash_payment_supplier', label: 'سداد نقدى/مورد', group: 6 },
  { key: 'cash_payment_employee', label: 'سداد نقدى/موظف', group: 6 },

  { key: 'cash_withdrawal', label: 'سحب نقدى', group: 7 },
  { key: 'cash_withdrawal_customer', label: 'سحب نقدى/عميل', group: 7 },
  { key: 'cash_withdrawal_supplier', label: 'سحب نقدى/مورد', group: 7 },
];

const REPORT_TYPE_EN_LABELS: Record<ComprehensiveReportTypeKey, string> = {
  all: 'All',
  sales_items: 'Sales Items',
  sales_invoices: 'Sales Invoices',
  sales_items_by_unit: 'Sales Items / By Unit',
  sales_items_grouped: 'Sales Items / Grouped',
  sales_items_grouped_by_customer: 'Sales Items / By Customer',
  sales_items_grouped_by_category: 'Sales Items / By Category',
  sales_items_grouped_by_category_class1: 'Sales Items / By Category & Class 1',
  sales_return_items: 'Sales Return Items',
  sales_return_invoices: 'Sales Return Invoices',
  purchase_items: 'Purchase Items',
  purchase_invoices: 'Purchase Invoices',
  purchase_return_items: 'Purchase Return Items',
  purchase_return_invoices: 'Purchase Return Invoices',
  damaged_items: 'Damaged Items',
  damaged_invoices: 'Damaged Invoices',
  cash_payment: 'Cash Payment',
  cash_payment_customer: 'Cash Payment / Customer',
  cash_payment_supplier: 'Cash Payment / Supplier',
  cash_payment_employee: 'Cash Payment / Employee',
  cash_withdrawal: 'Cash Withdrawal',
  cash_withdrawal_customer: 'Cash Withdrawal / Customer',
  cash_withdrawal_supplier: 'Cash Withdrawal / Supplier',
};

type SortColumnKey =
  | 'operationLabel'
  | 'productName'
  | 'groupName'
  | 'partyName'
  | 'movementType'
  | 'representativeName'
  | 'warehouseName'
  | 'userName'
  | 'quantity'
  | 'unit'
  | 'priceOrTotal'
  | 'valueOrPaid'
  | 'movementOrRemaining'
  | 'employeeName'
  | 'businessDate'
  | 'rawCreatedAt'
  | 'entryDate'
  | 'profit'
  | 'barcode'
  | 'displayId'
  | 'invoiceNumber'
  | 'branchName'
  | 'cashboxName'
  | 'paymentMethod'
  | 'notes'
  | 'profitPercent'
  | 'profitMarginPercent'
  | 'discount';

const TABLE_COLUMNS: Array<{ key: SortColumnKey; label: string; labelEn: string; align?: 'right' | 'center' }> = [
  { key: 'operationLabel', label: 'المستند', labelEn: 'Document', align: 'right' },
  { key: 'productName', label: 'الصنف', labelEn: 'Product', align: 'right' },
  { key: 'groupName', label: 'المجموعة', labelEn: 'Group', align: 'right' },
  { key: 'partyName', label: 'العميل / المورد', labelEn: 'Customer / Supplier', align: 'right' },
  { key: 'movementType', label: 'نوع الحركة', labelEn: 'Movement Type', align: 'right' },
  { key: 'quantity', label: 'الكمية', labelEn: 'Qty', align: 'center' },
  { key: 'unit', label: 'الوحدة', labelEn: 'Unit', align: 'center' },
  { key: 'priceOrTotal', label: 'السعر', labelEn: 'Price', align: 'center' },
  { key: 'valueOrPaid', label: 'القيمة', labelEn: 'Value', align: 'center' },
  { key: 'movementOrRemaining', label: 'الحركة / المتبقي', labelEn: 'Movement / Remaining', align: 'right' },
  { key: 'employeeName', label: 'الموظف', labelEn: 'Employee', align: 'center' },
  { key: 'representativeName', label: 'المندوب', labelEn: 'Representative', align: 'right' },
  { key: 'warehouseName', label: 'المخزن', labelEn: 'Warehouse', align: 'right' },
  { key: 'userName', label: 'اسم المستخدم', labelEn: 'Username', align: 'right' },
  { key: 'businessDate', label: 'اليومية', labelEn: 'Business Date', align: 'center' },
  { key: 'rawCreatedAt', label: 'التاريخ الفعلي', labelEn: 'Actual Date/Time', align: 'center' },
  { key: 'entryDate', label: 'التاريخ', labelEn: 'Date', align: 'center' },
  { key: 'profit', label: 'الربح', labelEn: 'Profit', align: 'center' },
  { key: 'barcode', label: 'الباركود', labelEn: 'Barcode', align: 'center' },
  { key: 'displayId', label: 'ID', labelEn: 'ID', align: 'center' },
  { key: 'invoiceNumber', label: 'رقم الفاتورة / الإيصال', labelEn: 'Invoice / Receipt #', align: 'center' },
  { key: 'branchName', label: 'الفرع', labelEn: 'Branch', align: 'center' },
  { key: 'cashboxName', label: 'الخزنة', labelEn: 'Cashbox', align: 'center' },
  { key: 'paymentMethod', label: 'طريقة الدفع', labelEn: 'Payment Method', align: 'center' },
  { key: 'notes', label: 'ملاحظات', labelEn: 'Notes', align: 'right' },
  { key: 'profitPercent', label: 'نسبة الربح من التكلفة', labelEn: 'Profit on Cost %', align: 'center' },
  { key: 'profitMarginPercent', label: 'هامش الربح', labelEn: 'Profit Margin %', align: 'center' },
  { key: 'discount', label: 'الخصم', labelEn: 'Discount', align: 'center' },
];

function formatEntryDateSlash(rawCreatedAt?: string, fallbackBusinessDate?: string): string {
  const src = String(rawCreatedAt || '').trim();
  if (src && src.includes('T')) {
    const d = new Date(src);
    if (!Number.isNaN(d.getTime())) {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}/${m}/${day}`;
    }
  }
  const fb = String(fallbackBusinessDate || '').trim();
  return fb ? fb.replace(/-/g, '/') : '-';
}

const fmtMoney = (v: number | null | undefined) => {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '0';
  const n = Number(v);
  return Number.isInteger(n) ? formatLocaleNumber(n) : formatLocaleNumber(n, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

function getReportProfitMarginPercent(row: { docType: string; productId?: string; valueOrPaid: number; priceOrTotal: number; profit: number }): number | null {
  if (row.docType !== 'sales_invoice') return null;
  const netSales = Number(row.productId ? row.valueOrPaid : row.priceOrTotal) || 0;
  if (netSales <= 0) return 0;
  return Math.round((Number(row.profit || 0) / netSales) * 10000) / 100;
}

function formatReportMovementType(docType: string, t: (ar: string, en?: string) => string): string {
  const labels: Record<string, [string, string]> = {
    sales_invoice: ['فاتورة بيع', 'Sales Invoice'],
    purchase_invoice: ['فاتورة شراء', 'Purchase Invoice'],
    sales_return: ['مرتجع بيع', 'Sales Return'],
    purchase_return: ['مرتجع شراء', 'Purchase Return'],
    sales_return_invoice: ['مستند مرتجع بيع', 'Sales Return Document'],
    purchase_return_invoice: ['مستند مرتجع شراء', 'Purchase Return Document'],
    damaged_voucher: ['بضاعة تالفة', 'Damaged Stock'],
    cash_payment: ['سند قبض / تحصيل', 'Cash Receipt / Collection'],
    cash_withdrawal: ['سند صرف', 'Cash Withdrawal'],
    expense: ['مصروف', 'Expense'],
    income: ['إيراد', 'Income'],
  };
  const label = labels[String(docType || '').toLowerCase()];
  return label ? t(label[0], label[1]) : (docType || '-');
}

function formatReportPaymentMethod(method?: string): string {
  const labels: Record<string, string> = { cash: 'نقدي', bank: 'تحويل بنكي', cheque: 'شيك' };
  return labels[String(method || '').toLowerCase()] || '-';
}

const fmtNum = (v: number | null | undefined) => {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '0';
  return formatLocaleNumber(Number(v), { maximumFractionDigits: 3 });
};

function todayYmd(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDaysYmd(ymd: string, delta: number): string {
  const base = ymd ? new Date(`${ymd}T00:00:00`) : new Date();
  if (Number.isNaN(base.getTime())) return todayYmd();
  base.setDate(base.getDate() + delta);
  const y = base.getFullYear();
  const m = String(base.getMonth() + 1).padStart(2, '0');
  const day = String(base.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export const ReportsView: React.FC<ReportsViewProps> = ({ initialTab, initialProductId }) => {
  const { settings } = useData();
  const { currentUser, hasPermission } = useAuth();
  const { t, dir, isRtl, language } = usePreferences();
  const isRepRole = currentUser?.role === 'representative';
  const visibleColumns = useMemo(
    () =>
      isRepRole
        ? TABLE_COLUMNS.filter((c) => c.key !== 'profit' && c.key !== 'profitPercent' && c.key !== 'profitMarginPercent' && c.key !== 'cashboxName')
        : TABLE_COLUMNS,
    [isRepRole]
  );
  const visibleColSpan = visibleColumns.length;
  const currency = t(settings.currency || 'ج.م');

  const [viewMode, setViewMode] = useState<'unified_grid' | 'item_lifecycle' | 'store_analytics'>(
    initialTab === 'item_movement' ? 'item_lifecycle' : initialTab === 'store_analytics' ? 'store_analytics' : 'unified_grid'
  );
  const [reportType, setReportType] = useState<ComprehensiveReportTypeKey>('sales_invoices');
  const [periodPreset, setPeriodPreset] = useState<'today' | 'this_month' | 'prev_month' | 'this_year' | 'prev_year' | 'all_time' | 'custom'>(
    initialTab === 'item_movement' ? 'all_time' : 'today'
  );
  const [dateFrom, setDateFrom] = useState<string>(() => (initialTab === 'item_movement' ? '' : todayYmd()));
  const [useDateTo, setUseDateTo] = useState<boolean>(() => initialTab !== 'item_movement');
  const [dateTo, setDateTo] = useState<string>(() => todayYmd());

  const [branchId, setBranchId] = useState('all');
  const [warehouseId, setWarehouseId] = useState('all');
  const [cashboxId, setCashboxId] = useState('all');
  const [productId, setProductId] = useState(initialProductId || 'all');
  const [class1, setClass1] = useState('all');
  const [class2, setClass2] = useState('all');
  const [productSearch, setProductSearch] = useState('');
  const [barcode, setBarcode] = useState('');
  const [partyKey, setPartyKey] = useState('all');
  const [movementType, setMovementType] = useState<ReportMovementTypeKey>('all');
  const [saleChannel, setSaleChannel] = useState<'all' | 'wholesale' | 'retail'>('all');
  const [employeeId, setEmployeeId] = useState('all');
  const [userId, setUserId] = useState('all');
  const [representativeId, setRepresentativeId] = useState('all');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [recordId, setRecordId] = useState('');
  const [search, setSearch] = useState('');
  const [inlineTableSearch, setInlineTableSearch] = useState('');

  const [debouncedTextFilters, setDebouncedTextFilters] = useState({
    search: '',
    productSearch: '',
    barcode: '',
    invoiceNumber: '',
    recordId: '',
  });
  const textDebounceTimerRef = useRef<number | null>(null);
  const requestSeqRef = useRef(0);

  const [sortCol, setSortCol] = useState<SortColumnKey | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const [reportData, setReportData] = useState<ComprehensiveReportResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [isReportDropdownOpen, setIsReportDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const reportDropdownBtnRef = useRef<HTMLButtonElement | null>(null);
  const reportDropdownPanelRef = useRef<HTMLDivElement | null>(null);
  const [reportDropdownPos, setReportDropdownPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxHeight: number;
  }>({ bottom: 60, left: 16, width: 288, maxHeight: 380 });

  const [sourceModalOpen, setSourceModalOpen] = useState(false);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [sourceDoc, setSourceDoc] = useState<ReportSourceDocumentResponse | null>(null);
  const [printModalData, setPrintModalData] = useState<PrintData | null>(null);
  const [exportScope, setExportScope] = useState<'filtered' | 'all'>('filtered');
  const REPORT_BATCH_SIZE = 30;
  const [page, setPage] = useState(1);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const reportScrollRef = useRef<HTMLDivElement | null>(null);
  const reportSentinelRef = useRef<HTMLDivElement | null>(null);
  const loadingMoreLockRef = useRef(false);

  useEffect(() => {
    if (initialProductId) {
      setProductId(initialProductId);
    }
    if (initialTab === 'item_movement') {
      setViewMode('item_lifecycle');
    } else {
      setViewMode('unified_grid');
      setReportType('sales_invoices');
    }
  }, [initialTab, initialProductId]);

  const updateReportDropdownPosition = useCallback(() => {
    const btn = reportDropdownBtnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 8;
    const width = Math.min(Math.max(rect.width, 288), vw - margin * 2);
    let left = isRtl ? rect.right - width : rect.left;
    if (left + width > vw - margin) left = vw - width - margin;
    if (left < margin) left = margin;

    const spaceAbove = rect.top - margin;
    const spaceBelow = vh - rect.bottom - margin;
    const openUpward = spaceAbove >= 220 || spaceAbove >= spaceBelow;
    const available = openUpward ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(180, Math.min(420, available - 8));

    if (openUpward) {
      setReportDropdownPos({
        bottom: vh - rect.top + 6,
        left,
        width,
        maxHeight,
      });
    } else {
      setReportDropdownPos({
        top: rect.bottom + 6,
        left,
        width,
        maxHeight,
      });
    }
  }, [isRtl]);

  useEffect(() => {
    if (!isReportDropdownOpen) return;
    updateReportDropdownPosition();
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        dropdownRef.current?.contains(target) ||
        reportDropdownPanelRef.current?.contains(target)
      ) {
        return;
      }
      setIsReportDropdownOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsReportDropdownOpen(false);
        reportDropdownBtnRef.current?.focus();
      }
    };
    const onReposition = () => updateReportDropdownPosition();
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [isReportDropdownOpen, updateReportDropdownPosition]);

  useEffect(() => {
    if (textDebounceTimerRef.current !== null) {
      window.clearTimeout(textDebounceTimerRef.current);
    }
    textDebounceTimerRef.current = window.setTimeout(() => {
      textDebounceTimerRef.current = null;
      setDebouncedTextFilters((prev) => {
        if (
          prev.search === search &&
          prev.productSearch === productSearch &&
          prev.barcode === barcode &&
          prev.invoiceNumber === invoiceNumber &&
          prev.recordId === recordId
        ) {
          return prev;
        }
        setPage(1);
        return { search, productSearch, barcode, invoiceNumber, recordId };
      });
    }, 320);
    return () => {
      if (textDebounceTimerRef.current !== null) {
        window.clearTimeout(textDebounceTimerRef.current);
        textDebounceTimerRef.current = null;
      }
    };
  }, [search, productSearch, barcode, invoiceNumber, recordId]);

  const loadReport = useCallback(
    async (
      overrideType?: ComprehensiveReportTypeKey,
      overrideText?: { search: string; productSearch: string; barcode: string; invoiceNumber: string; recordId: string },
      overridePage?: number
    ) => {
      const seq = ++requestSeqRef.current;
      const activeType = overrideType ?? reportType;
      const activeText = overrideText ?? debouncedTextFilters;
      const activePage = overridePage ?? page;
      const isAppending = activePage > 1;
      if (isAppending) {
        loadingMoreLockRef.current = true;
        setIsLoadingMore(true);
        setLoadMoreError(null);
      } else {
        loadingMoreLockRef.current = false;
        setIsLoading(true);
        setErrorMsg(null);
        setLoadMoreError(null);
      }
      try {
        const selectedCustomerId = partyKey.startsWith('customer:') ? partyKey.slice('customer:'.length) : undefined;
        const selectedSupplierId = partyKey.startsWith('supplier:') ? partyKey.slice('supplier:'.length) : undefined;
        const data = await fetchComprehensiveReport({
          reportType: activeType,
          dateFrom: dateFrom || undefined,
          dateTo: useDateTo && dateTo ? dateTo : undefined,
          branchId,
          warehouseId,
          cashboxId,
          productId,
          class1: class1 !== 'all' ? class1 : undefined,
          class2: class2 !== 'all' ? class2 : undefined,
          productSearch: activeText.productSearch.trim() || undefined,
          barcode: activeText.barcode.trim() || undefined,
          partyKey: partyKey !== 'all' ? partyKey : undefined,
          customerId: selectedCustomerId,
          supplierId: selectedSupplierId,
          movementType: movementType !== 'all' ? movementType : undefined,
          saleChannel: saleChannel !== 'all' ? saleChannel : undefined,
          employeeId,
          userId,
          representativeId,
          invoiceNumber: activeText.invoiceNumber.trim() || undefined,
          recordId: activeText.recordId.trim() || undefined,
          search: activeText.search.trim() || undefined,
          page: activePage,
          pageSize: REPORT_BATCH_SIZE,
        });
        if (seq !== requestSeqRef.current) return;
        if (isAppending) {
          setReportData((prev) => {
            if (!prev) return data;
            const prevMap = new Map(prev.sections.map((s) => [s.key, s]));
            const nextKeys = new Set<string>();
            const mergedSections = data.sections.map((nextSec) => {
              nextKeys.add(nextSec.key);
              const existingSec = prevMap.get(nextSec.key);
              if (!existingSec) return nextSec;
              return {
                ...nextSec,
                rows: mergeUniqueByKey(existingSec.rows, nextSec.rows, (r) => String(r.rowId)),
              };
            });
            for (const oldSec of prev.sections) {
              if (!nextKeys.has(oldSec.key)) mergedSections.push(oldSec);
            }
            return {
              ...data,
              sections: mergedSections,
            };
          });
        } else {
          setReportData(data);
        }
      } catch (err: any) {
        if (seq !== requestSeqRef.current) return;
        const msg = err?.message ? t(err.message) : t('تعذر تحميل بيانات التقرير', 'Unable to load report data');
        if (isAppending) setLoadMoreError(msg);
        else setErrorMsg(msg);
      } finally {
        if (seq === requestSeqRef.current) {
          loadingMoreLockRef.current = false;
          setIsLoading(false);
          setIsLoadingMore(false);
        }
      }
    },
    [
      reportType,
      dateFrom,
      useDateTo,
      dateTo,
      branchId,
      warehouseId,
      cashboxId,
      productId,
      class1,
      class2,
      partyKey,
      movementType,
      saleChannel,
      employeeId,
      userId,
      representativeId,
      debouncedTextFilters,
      page,
    ]
  );

  // Auto-load on mount and whenever reportType or core filters change
  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const hasMoreReportRows = Boolean(reportData?.pagination?.enabled && reportData.pagination.hasNextPage);

  // Automatic infinite scroll observer for server-side report batches
  useEffect(() => {
    if (viewMode !== 'unified_grid' || !hasMoreReportRows || isLoading || isLoadingMore || loadMoreError) return;
    const node = reportSentinelRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting) && !loadingMoreLockRef.current) {
          loadingMoreLockRef.current = true;
          setPage((p) => p + 1);
        }
      },
      {
        root: reportScrollRef.current || null,
        rootMargin: '320px 0px',
        threshold: 0,
      }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [viewMode, hasMoreReportRows, isLoading, isLoadingMore, loadMoreError, reportData?.pagination?.page]);

  const handleApplySearchSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (textDebounceTimerRef.current !== null) {
      window.clearTimeout(textDebounceTimerRef.current);
      textDebounceTimerRef.current = null;
    }
    const nextText = { search, productSearch, barcode, invoiceNumber, recordId };
    const textChanged =
      debouncedTextFilters.search !== nextText.search ||
      debouncedTextFilters.productSearch !== nextText.productSearch ||
      debouncedTextFilters.barcode !== nextText.barcode ||
      debouncedTextFilters.invoiceNumber !== nextText.invoiceNumber ||
      debouncedTextFilters.recordId !== nextText.recordId;
    if (textChanged || page !== 1) {
      setPage(1);
      setDebouncedTextFilters(nextText);
    } else {
      loadReport(undefined, nextText, 1);
    }
  };

  const applyPeriodPreset = (preset: typeof periodPreset) => {
    setPage(1);
    setPeriodPreset(preset);
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();
    const fmtD = (dt: Date) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;

    if (preset === 'today') {
      const t = todayYmd();
      setDateFrom(t);
      setUseDateTo(true);
      setDateTo(t);
    } else if (preset === 'this_month') {
      setDateFrom(fmtD(new Date(y, m, 1)));
      setUseDateTo(true);
      setDateTo(fmtD(new Date(y, m + 1, 0)));
    } else if (preset === 'prev_month') {
      setDateFrom(fmtD(new Date(y, m - 1, 1)));
      setUseDateTo(true);
      setDateTo(fmtD(new Date(y, m, 0)));
    } else if (preset === 'this_year') {
      setDateFrom(`${y}-01-01`);
      setUseDateTo(true);
      setDateTo(`${y}-12-31`);
    } else if (preset === 'prev_year') {
      setDateFrom(`${y - 1}-01-01`);
      setUseDateTo(true);
      setDateTo(`${y - 1}-12-31`);
    } else if (preset === 'all_time') {
      setDateFrom('');
      setUseDateTo(false);
    }
  };

  const handleResetFilters = () => {
    if (textDebounceTimerRef.current !== null) {
      window.clearTimeout(textDebounceTimerRef.current);
      textDebounceTimerRef.current = null;
    }
    setPage(1);
    setReportType('sales_invoices');
    const t = todayYmd();
    setPeriodPreset('today');
    setDateFrom(t);
    setUseDateTo(true);
    setDateTo(t);
    setBranchId('all');
    setWarehouseId('all');
    setCashboxId('all');
    setProductId('all');
    setClass1('all');
    setClass2('all');
    setProductSearch('');
    setBarcode('');
    setPartyKey('all');
    setMovementType('all');
    setEmployeeId('all');
    setUserId('all');
    setRepresentativeId('all');
    setInvoiceNumber('');
    setRecordId('');
    setSearch('');
    setDebouncedTextFilters({
      search: '',
      productSearch: '',
      barcode: '',
      invoiceNumber: '',
      recordId: '',
    });
    setInlineTableSearch('');
  };

  const handleInspectDocument = async (docType: string, docId: string) => {
    if (!docId || docType === 'product_aggregate') return;
    setSourceModalOpen(true);
    setSourceLoading(true);
    setSourceError(null);
    setSourceDoc(null);
    try {
      const res = await fetchReportSourceDocument(docType, docId);
      setSourceDoc(res);
    } catch (err: any) {
      setSourceError(err?.message ? t(err.message) : t('تعذر فتح تفاصيل المستند الأصلي', 'Unable to open source document details'));
    } finally {
      setSourceLoading(false);
    }
  };

  const handleSort = (col: SortColumnKey) => {
    if (sortCol === col) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortCol(col);
      setSortDir('desc');
    }
  };

  // Contextual visibility flags for top filters based on selected reportType
  const filterVisibility = useMemo(() => {
    const isSalesOnly = reportType.startsWith('sales');
    const isPurchaseOnly = reportType.startsWith('purchase');
    const isDamaged = reportType.startsWith('damaged');
    const isCashOnly = reportType.startsWith('cash_');
    const isCashCustomer = reportType === 'cash_payment_customer' || reportType === 'cash_withdrawal_customer';
    const isCashSupplier = reportType === 'cash_payment_supplier' || reportType === 'cash_withdrawal_supplier';
    const isCashEmployee = reportType === 'cash_payment_employee';

    const showCustomer = reportType === 'all' || isSalesOnly || isCashCustomer || reportType === 'cash_payment' || reportType === 'cash_withdrawal';
    const showSupplier = !isRepRole
      ? (reportType === 'all' || isPurchaseOnly || isCashSupplier || reportType === 'cash_payment' || reportType === 'cash_withdrawal')
      : ((hasPermission('canCreatePurchase') || hasPermission('canManagePurchases')) && (reportType === 'all' || isPurchaseOnly));

    return {
      showWarehouse: !isCashOnly,
      showCashbox: !isDamaged && !isRepRole,
      showProductFilters: !isCashOnly,
      showCustomer,
      showSupplier,
      showParty: showCustomer || showSupplier,
      showMovementType: true,
      showSaleChannel: reportType === 'all' || isSalesOnly,
      showRepresentative: !isRepRole && (reportType === 'all' || isSalesOnly || isDamaged || (!isCashSupplier && !isCashEmployee)),
      showEmployee: !isRepRole,
      showUser: !isRepRole,
      showInvoiceNumber: !isCashEmployee,
      showRecordId: true,
    };
  }, [reportType, isRepRole, hasPermission]);

  // Apply optional inline search + sorting within each section
  const processedSections = useMemo(() => {
    const sections = reportData?.sections || [];
    const q = inlineTableSearch.trim().toLowerCase();

    return sections.map((sec) => {
      let rows = sec.rows;
      if (q) {
        rows = rows.filter((r) =>
          [
            r.operationLabel,
            r.productName,
            r.groupName,
            r.movementOrRemaining,
            r.partyName,
            r.representativeName,
            r.warehouseName,
            r.employeeName,
            r.userName,
            r.barcode,
            r.class1,
            r.class2,
            r.displayId,
            r.invoiceNumber,
            r.branchName,
            r.cashboxName,
            formatReportPaymentMethod(r.paymentMethod),
            r.notes,
            r.actualDateTime,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .includes(q)
        );
      }

      if (sortCol) {
        rows = [...rows].sort((a, b) => {
          const av = sortCol === 'entryDate' ? formatEntryDateSlash(a.rawCreatedAt, a.businessDate) : sortCol === 'profitMarginPercent' ? getReportProfitMarginPercent(a) : (a as any)[sortCol];
          const bv = sortCol === 'entryDate' ? formatEntryDateSlash(b.rawCreatedAt, b.businessDate) : sortCol === 'profitMarginPercent' ? getReportProfitMarginPercent(b) : (b as any)[sortCol];
          let cmp = 0;
          if (typeof av === 'number' && typeof bv === 'number') {
            cmp = av - bv;
          } else {
            cmp = String(av ?? '').localeCompare(String(bv ?? ''), language);
          }
          return sortDir === 'asc' ? cmp : -cmp;
        });
      }

      const useServerTotals = Boolean(reportData?.pagination?.enabled && !q);
      if (useServerTotals) {
        return {
          ...sec,
          rows,
        };
      }

      const qtySum = rows.reduce((s, r) => s + Number(r.quantity || 0), 0);
      const priceSum = sec.isInvoiceLayout ? rows.reduce((s, r) => s + Number(r.priceOrTotal || 0), 0) : null;
      const valueSum = rows.reduce((s, r) => s + Number(r.valueOrPaid || 0), 0);
      const remSum = sec.isInvoiceLayout ? rows.reduce((s, r) => s + Number(r.movementOrRemaining || 0), 0) : null;
      const profitSum = rows.reduce((s, r) => s + Number(r.profit || 0), 0);
      const costSum = rows.reduce((s, r) => s + Number(r.costValue || 0), 0);
      const discSum = rows.reduce((s, r) => s + Number(r.discount || 0), 0);
      const profitPct = costSum > 0 ? Math.round((profitSum / costSum) * 1000) / 10 : profitSum > 0 ? 100 : profitSum < 0 ? -100 : 0;

      return {
        ...sec,
        rows,
        totals: {
          ...sec.totals,
          count: rows.length,
          quantity: qtySum,
          priceOrTotal: priceSum,
          valueOrPaid: valueSum,
          remaining: remSum,
          profit: profitSum,
          costValue: costSum,
          discount: discSum,
          profitPercent: profitPct,
        },
      };
    });
  }, [reportData?.sections, reportData?.pagination?.enabled, inlineTableSearch, sortCol, sortDir]);

  const activeReportOption =
    REPORT_TYPE_OPTIONS.find((opt) => opt.key === reportType) || REPORT_TYPE_OPTIONS[0];
  const getReportOptionLabel = useCallback(
    (opt: ComprehensiveReportOption) => t(opt.label, REPORT_TYPE_EN_LABELS[opt.key]),
    [t]
  );

  const handleExportExcel = async () => {
    const sourceReport =
      exportScope === 'all' && (inlineTableSearch || reportType !== 'all')
        ? await fetchComprehensiveReport({ reportType: 'all' })
        : null;
    const secsToExport = sourceReport ? sourceReport.sections : processedSections;
    const sumToExport = sourceReport ? sourceReport.summary : reportData?.summary;

    const headers = visibleColumns.map((c) => t(c.label, c.labelEn));
    const rows: Array<Array<string | number>> = [];

    // Header info rows for Excel clarity
    rows.push([
      resolveDisplayCompanyName(settings.companyName, language),
      `${t('نوع التقرير:', 'Report Type:')} ${sourceReport ? t('الكل (شامل)', 'All (Comprehensive)') : getReportOptionLabel(activeReportOption)}`,
      `${t('الفترة:', 'Period:')} ${dateFrom || t('البداية', 'Start')} ${t('إلى', 'to')} ${useDateTo ? dateTo : t('الآن', 'Now')}`,
      `${t('تاريخ الاستخراج:', 'Exported At:')} ${formatLocaleDateTime(new Date())}`,
    ]);

    for (const sec of secsToExport) {
      rows.push([`=== ${t(sec.title)} (${sec.rows.length}) ===`]);
      if (sec.isInvoiceLayout) {
        rows.push(['', '', '', '', '', t('اجمالى', 'Total'), t('مدفوع', 'Paid'), t('آجل', 'Credit')]);
      }
      for (const r of sec.rows) {
        const baseRow: Array<string | number> = [
          t(r.operationLabel),
          t(r.productName || (r.productId ? r.operationLabel : '') || ''),
          t(r.groupName || r.categoryName || ''),
          t(r.partyName || ''),
          formatReportMovementType(r.docType, t),
          r.quantity,
          t(r.unit),
          r.priceOrTotal,
          r.valueOrPaid,
          typeof r.movementOrRemaining === 'string' ? t(r.movementOrRemaining) : r.movementOrRemaining,
          r.employeeName,
          r.representativeName || '',
          r.warehouseName || '',
          r.userName || '',
          r.businessDate,
          r.actualDateTime,
          formatEntryDateSlash(r.rawCreatedAt, r.businessDate),
          ...(isRepRole ? [] : [r.profit]),
          r.barcode,
          r.displayId,
          r.invoiceNumber,
          t(r.branchName),
          ...(isRepRole ? [] : [t(r.cashboxName)]),
          t(formatReportPaymentMethod(r.paymentMethod)),
          r.notes,
          ...(isRepRole ? [] : [`${r.profitPercent}%`]),
          ...(isRepRole ? [] : [getReportProfitMarginPercent(r) === null ? '' : `${getReportProfitMarginPercent(r)}%`]),
          r.discount,
        ];
        rows.push(baseRow);
      }
      rows.push([
        t('الإجمالي', 'Total'),
        '',
        '',
        '',
        '',
        sec.totals.quantity,
        '',
        sec.totals.priceOrTotal ?? '',
        sec.totals.valueOrPaid,
        sec.totals.remaining ?? '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        ...(isRepRole ? [] : [sec.totals.profit]),
        '',
        '',
        '',
        '',
        ...(isRepRole ? [] : ['']),
        '',
        '',
        ...(isRepRole ? [] : [`${sec.totals.profitPercent}%`]),
        ...(isRepRole ? [] : ['']),
        sec.totals.discount,
      ]);
    }

    if (sumToExport && !isRepRole) {
      rows.push([]);
      rows.push([
        t('ربح التقرير', 'Report Profit'),
        sumToExport.reportProfit,
        t('مرحّل من الأمس', 'Carried Forward'),
        sumToExport.carriedFromYesterday,
        t('رصيد التقرير', 'Report Balance'),
        sumToExport.reportBalance,
        t('رصيد اليوم', 'Today Balance'),
        sumToExport.drawerBalance,
      ]);
    }

    exportToExcel(`TEJARTY_STORE_${reportType}_${todayYmd()}`, headers, rows);
  };

  const handleExportPdf = async () => {
    const sourceReport =
      exportScope === 'all' && (inlineTableSearch || reportType !== 'all')
        ? await fetchComprehensiveReport({ reportType: 'all' })
        : null;
    const secsToExport = sourceReport ? sourceReport.sections : processedSections;
    const sumToExport = sourceReport ? sourceReport.summary : reportData?.summary;

    const headers = visibleColumns.map((c) => t(c.label, c.labelEn));
    const rows: Array<Array<string | number>> = [];
    for (const sec of secsToExport) {
      rows.push([`[ ${t(sec.title)} (${sec.totals.count}) ]`]);
      for (const r of sec.rows) {
        const values: Record<SortColumnKey, string | number> = {
          operationLabel: t(r.operationLabel),
          productName: t(r.productName || (r.productId ? r.operationLabel : '-') || '-'),
          groupName: t(r.groupName || r.categoryName || '-'),
          partyName: r.partyName || '-',
          movementType: formatReportMovementType(r.docType, t),
          quantity: fmtNum(r.quantity),
          unit: t(r.unit || ''),
          priceOrTotal: fmtMoney(r.priceOrTotal),
          valueOrPaid: fmtMoney(r.valueOrPaid),
          movementOrRemaining: typeof r.movementOrRemaining === 'number'
            ? fmtMoney(r.movementOrRemaining)
            : t(String(r.movementOrRemaining ?? '')),
          employeeName: r.employeeName || '-',
          representativeName: r.representativeName || '-',
          warehouseName: r.warehouseName || '-',
          userName: r.userName || '-',
          businessDate: r.businessDate,
          rawCreatedAt: r.actualDateTime,
          entryDate: formatEntryDateSlash(r.rawCreatedAt, r.businessDate),
          profit: fmtMoney(r.profit),
          barcode: r.barcode || '-',
          displayId: r.displayId || '-',
          invoiceNumber: r.invoiceNumber || '-',
          branchName: t(r.branchName || '-'),
          cashboxName: t(r.cashboxName || '-'),
          paymentMethod: formatReportPaymentMethod(r.paymentMethod),
          notes: r.notes || '',
          profitPercent: `${r.profitPercent}%`,
          profitMarginPercent: getReportProfitMarginPercent(r) === null ? '-' : `${getReportProfitMarginPercent(r)}%`,
          discount: fmtMoney(r.discount),
        };
        rows.push(visibleColumns.map((col) => values[col.key] ?? ''));
      }
      const totalValues: Record<SortColumnKey, string | number> = {
        operationLabel: `${t('الإجمالي', 'Total')} (${formatLocaleNumber(sec.totals.count)})`,
        productName: '',
        groupName: '',
        partyName: '',
        movementType: '',
        quantity: fmtNum(sec.totals.quantity),
        unit: '',
        priceOrTotal: sec.totals.priceOrTotal === null ? '' : fmtMoney(sec.totals.priceOrTotal),
        valueOrPaid: fmtMoney(sec.totals.valueOrPaid),
        movementOrRemaining: sec.totals.remaining === null ? '' : fmtMoney(sec.totals.remaining),
        employeeName: '',
        representativeName: '',
        warehouseName: '',
        userName: '',
        businessDate: '',
        rawCreatedAt: '',
        entryDate: '',
        profit: fmtMoney(sec.totals.profit),
        barcode: '',
        displayId: '',
        invoiceNumber: '',
        branchName: '',
        cashboxName: '',
        paymentMethod: '',
        notes: '',
        profitPercent: `${sec.totals.profitPercent}%`,
        profitMarginPercent: '',
        discount: fmtMoney(sec.totals.discount),
      };
      rows.push(visibleColumns.map((col) => totalValues[col.key] ?? ''));
    }

    exportTableToPdf(`${t('تقرير', 'Report')} ${sourceReport ? t('الكل (شامل)', 'All (Comprehensive)') : getReportOptionLabel(activeReportOption)}`, headers, rows, {
      printRole: isRepRole ? 'rep' : 'admin',
      docTypeCategory: 'all',
      companyName: resolveDisplayCompanyName(settings.companyName, language),
      subtitle: t('نظام التقارير الشامل والموحد', 'Unified Comprehensive Reporting System'),
      dateRangeText: `${t('من:', 'From:')} ${dateFrom || t('البداية', 'Start')} ${t('إلى:', 'To:')} ${useDateTo ? dateTo : t('الآن', 'Now')}`,
      summaryPairs: sumToExport && !isRepRole
        ? [
            { label: sumToExport.reportProfit < -0.005 ? t('خسارة التقرير', 'Report Loss') : t('ربح التقرير', 'Report Profit'), value: `${fmtMoney(sumToExport.reportProfit)} ${currency}`, highlight: true },
            { label: t('مرحّل من الأمس', 'Carried Forward'), value: `${fmtMoney(sumToExport.carriedFromYesterday)} ${currency}` },
            { label: t('رصيد التقرير', 'Report Balance'), value: `${fmtMoney(sumToExport.reportBalance)} ${currency}` },
            { label: t('رصيد اليوم', 'Today Balance'), value: `${fmtMoney(sumToExport.drawerBalance)} ${currency}` },
          ]
        : sumToExport
        ? [
            { label: t('صافي المبيعات', 'Net Sales'), value: `${fmtMoney(sumToExport.filteredSalesNet)} ${currency}`, highlight: true },
            { label: t('عدد الحركات', 'Transactions Count'), value: String(sumToExport.totalRows ?? 0) },
          ]
        : [],
    });
  };

  const handleOpenThermalOrA4Print = () => {
    const items = processedSections.flatMap((sec) =>
      sec.rows.map((r) => ({
        name: `[${t(sec.title)}] ${t(r.operationLabel)}`,
        unit: t(r.unit),
        quantity: r.quantity,
        price: r.priceOrTotal,
        discount: r.discount,
        total: r.valueOrPaid,
      }))
    );
    setPrintModalData({
      title: `${t('تقرير', 'Report')} ${getReportOptionLabel(activeReportOption)}`,
      docNumber: `RPT-${todayYmd().replace(/-/g, '')}`,
      docType: 'كشف حساب',
      date: `${dateFrom || t('البداية', 'Start')} → ${useDateTo ? dateTo : t('الآن', 'Now')}`,
      partyName: `${t('تقرير:', 'Report:')} ${getReportOptionLabel(activeReportOption)}`,
      items,
      grandTotal: isRepRole ? (reportData?.summary.filteredSalesNet ?? 0) : (reportData?.summary.reportBalance ?? 0),
      paidAmount: isRepRole ? undefined : (reportData?.summary.drawerBalance ?? 0),
      remainingAmount: isRepRole ? undefined : (reportData?.summary.reportProfit ?? 0),
      notes: isRepRole
        ? `${t('صافي المبيعات:', 'Net Sales:')} ${fmtMoney(reportData?.summary.filteredSalesNet)} ${currency} | ${t('عدد الحركات:', 'Transactions:')} ${formatLocaleNumber(reportData?.summary.totalRows ?? 0)}`
        : `${t('مرحل من الأمس:', 'Carried Forward:')} ${fmtMoney(reportData?.summary.carriedFromYesterday)} ${currency} | ${t('ربح التقرير:', 'Report Profit:')} ${fmtMoney(reportData?.summary.reportProfit)} ${currency}`,
      tableHeaders: [t('م', '#'), t('القسم / العملية', 'Section / Operation'), t('الوحدة', 'Unit'), t('الكمية', 'Qty'), t('السعر', 'Price'), t('الخصم', 'Discount'), t('القيمة', 'Value')],
    });
  };

  const handlePrintSourceDoc = (src: ReportSourceDocumentResponse) => {
    const d = src.document || {};
    setPrintModalData({
      title: src.title,
      docNumber: d.invoiceNumber || d.returnNumber || d.docNumber || d.transactionNumber || '-',
      docType:
        src.docType === 'sales_invoice'
          ? 'فاتورة مبيعات'
          : src.docType === 'purchase_invoice'
          ? 'فاتورة مشتريات'
          : src.docType === 'sales_return'
          ? 'مرتجع مبيعات'
          : src.docType === 'purchase_return'
          ? 'مرتجع مشتريات'
          : 'سند قبض',
      date: d.actualDateTime || d.date || todayYmd(),
      partyName: d.customerName || d.supplierName || d.partyName || d.relatedEntityName,
      warehouseName: d.warehouseName,
      representativeName: d.representativeName,
      items: Array.isArray(d.items)
        ? d.items.map((it: any) => ({
            name: it.productName,
            unit: it.unit,
            quantity: Number(it.quantity || 0),
            price: Number(it.unitPrice || it.unitCost || 0),
            discount: Number(it.discount || 0),
            total: Number(it.total || it.totalLoss || 0),
          }))
        : undefined,
      subtotal: d.subtotal,
      discountTotal: d.discountTotal,
      grandTotal: Number(d.grandTotal ?? d.amount ?? 0),
      paidAmount: d.paidAmount,
      remainingAmount: d.remainingAmount,
      notes: d.notes || d.description || d.reason,
      isDraft: Boolean(d.status && ['draft', 'pending', 'rejected'].includes(String(d.status).toLowerCase())),
    });
  };

  const canExport = hasPermission('canExport');
  const canPrint = hasPermission('canPrint');
  const filterOpts = reportData?.filterOptions;
  const summary = reportData?.summary;

  const branchOptions = useMemo<SearchableFilterOption[]>(
    () =>
      (filterOpts?.branches || []).map((b) => ({
        value: b.id,
        label: b.name,
        subtitle: b.code,
        searchText: `${b.id} ${b.code || ''}`,
      })),
    [filterOpts?.branches]
  );

  const warehouseOptions = useMemo<SearchableFilterOption[]>(
    () =>
      (filterOpts?.warehouses || []).map((w) => ({
        value: w.id,
        label: w.name,
        subtitle: w.code,
        searchText: `${w.id} ${w.code || ''}`,
      })),
    [filterOpts?.warehouses]
  );

  const cashboxOptions = useMemo<SearchableFilterOption[]>(
    () =>
      (filterOpts?.cashboxes || []).map((cb) => ({
        value: cb.id,
        label: cb.name,
        badge: cb.type === 'bank' ? t('بنك', 'Bank') : t('خزنة', 'Cashbox'),
        searchText: cb.id,
      })),
    [filterOpts?.cashboxes, t]
  );

  // Strict separation: Employee options contain HR employees only
  const employeeOptions = useMemo<SearchableFilterOption[]>(
    () =>
      (filterOpts?.employees || []).map((emp) => ({
        value: emp.id,
        label: emp.name,
        subtitle: emp.jobTitle || t('موظف', 'Employee'),
        badge: emp.userId ? t('مرتبط بمستخدم', 'Linked User') : t('موظف', 'Employee'),
        searchText: `${emp.id} ${emp.jobTitle || ''} ${emp.identityId || ''}`,
      })),
    [filterOpts?.employees, t]
  );

  // Strict separation: User options contain system user accounts only
  const userOptions = useMemo<SearchableFilterOption[]>(
    () =>
      (filterOpts?.users || []).map((u) => ({
        value: u.id,
        label: u.fullName,
        subtitle: `@${u.username}`,
        badge: t(u.role),
        searchText: `${u.id} ${u.username} ${u.role} ${u.identityId || ''}`,
      })),
    [filterOpts?.users, t]
  );

  const representativeOptions = useMemo<SearchableFilterOption[]>(
    () =>
      (filterOpts?.representatives || []).map((r) => ({
        value: r.id,
        label: r.name,
        badge: r.identityId ? t('مندوب', 'Rep') : undefined,
        searchText: `${r.id} ${r.identityId || ''}`,
      })),
    [filterOpts?.representatives, t]
  );

  // Unified grouped Customer / Supplier options ("العميل / المورد")
  const partyOptions = useMemo<SearchableFilterOption[]>(() => {
    const list: SearchableFilterOption[] = [];
    if (filterVisibility.showCustomer) {
      for (const c of filterOpts?.customers || []) {
        list.push({
          value: `customer:${c.id}`,
          label: c.name,
          subtitle: c.phone || undefined,
          badge: t('عميل', 'Customer'),
          groupLabel: t('العملاء', 'Customers'),
          searchText: `${c.id} ${c.phone || ''} عميل customer`,
        });
      }
    }
    if (filterVisibility.showSupplier) {
      for (const s of filterOpts?.suppliers || []) {
        list.push({
          value: `supplier:${s.id}`,
          label: s.name,
          subtitle: s.phone || undefined,
          badge: t('مورد', 'Supplier'),
          groupLabel: t('الموردون', 'Suppliers'),
          searchText: `${s.id} ${s.phone || ''} مورد supplier`,
        });
      }
    }
    return list;
  }, [filterOpts?.customers, filterOpts?.suppliers, filterVisibility.showCustomer, filterVisibility.showSupplier, t]);

  const productOptions = useMemo<SearchableFilterOption[]>(
    () =>
      (filterOpts?.products || []).map((p) => ({
        value: p.id,
        label: p.name,
        subtitle: [p.code ? `${t('كود:', 'Code:')} ${p.code}` : '', p.barcode ? `${t('باركود:', 'Barcode:')} ${p.barcode}` : '', p.category ? t(p.category) : '']
          .filter(Boolean)
          .join(' • '),
        badge: p.code || undefined,
        searchText: `${p.id} ${p.code || ''} ${p.barcode || ''} ${p.category || ''} ${p.class1 || ''} ${p.class2 || ''} ${p.size || ''} ${p.color || ''}`,
      })),
    [filterOpts?.products, t]
  );

  const class1Options = useMemo<SearchableFilterOption[]>(() => {
    const vals = new Set<string>();
    for (const p of filterOpts?.products || []) {
      const v = String(p.class1 || '').trim();
      if (v) vals.add(v);
    }
    if (class1 && class1 !== 'all') vals.add(class1);
    return Array.from(vals).sort((a, b) => a.localeCompare(b)).map((val) => ({ value: val, label: val }));
  }, [filterOpts?.products, class1]);

  const class2Options = useMemo<SearchableFilterOption[]>(() => {
    const vals = new Set<string>();
    for (const p of filterOpts?.products || []) {
      const v = String(p.class2 || '').trim();
      if (v) vals.add(v);
    }
    if (class2 && class2 !== 'all') vals.add(class2);
    return Array.from(vals).sort((a, b) => a.localeCompare(b)).map((val) => ({ value: val, label: val }));
  }, [filterOpts?.products, class2]);

  const movementTypeOptions = useMemo<SearchableFilterOption[]>(() => {
    const canViewPurchases = !isRepRole || hasPermission('canCreatePurchase') || hasPermission('canManagePurchases');
    const items: SearchableFilterOption[] = [
      { value: 'sales', label: t('مبيعات', 'Sales'), badge: t('بيع', 'Sale') },
      { value: 'sales_return', label: t('مرتجع بيع', 'Sales Return'), badge: t('مرتجع', 'Return') },
    ];
    if (canViewPurchases) {
      items.push(
        { value: 'purchase', label: t('مشتريات', 'Purchases'), badge: t('شراء', 'Buy') },
        { value: 'purchase_return', label: t('مرتجع شراء', 'Purchase Return'), badge: t('مرتجع', 'Return') }
      );
    }
    items.push(
      { value: 'damaged', label: t('تالف وهالك', 'Damaged & Waste'), badge: t('تالف', 'Damaged') },
      { value: 'cash_in', label: t('مقبوضات وسداد عملاء', 'Receipts & Customer Payments'), badge: t('وارد', 'In') },
      { value: 'cash_out', label: t('مدفوعات ومصروفات وسحب', 'Payments, Expenses & Withdrawals'), badge: t('صادر', 'Out') }
    );
    return items;
  }, [isRepRole, hasPermission, t]);

  return (
    <div className="flex-1 flex flex-col min-h-0 text-slate-900 dark:text-[#EEF4FC] select-none sm:select-text" dir={dir}>
      {/* Slim Top Mode + Quick Period Presets + Export Strip (Single Horizontal Row, No Offscreen Clipping) */}
      <div className="bg-[#EEF3FA] dark:bg-[#132544] border border-slate-300 dark:border-[#21375C] border-b-slate-300/80 rounded-t-md px-1.5 py-1 awlad-filter-row justify-between">
        <div className="flex flex-wrap items-center gap-1.5 flex-1 min-w-0">
          <button
            type="button"
            onClick={() => setViewMode('unified_grid')}
            className={`flex items-center gap-1 h-7 px-2 rounded-sm text-[11px] font-extrabold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              viewMode === 'unified_grid'
                ? 'bg-[var(--tejarty-royal-700)] dark:bg-[#1659C8] text-white'
                : 'bg-white dark:bg-[#0E1C36] text-slate-700 dark:text-[#DCE6F5] border border-slate-300 dark:border-[#2A436E] hover:bg-slate-100 dark:hover:bg-[#1A3461]'
            }`}
          >
            <Table2 className="w-3.5 h-3.5 shrink-0" />
            <span>{t('نظام التقارير التفصيلية الموحد', 'Unified Detailed Reports System')}</span>
          </button>

          <button
            type="button"
            onClick={() => setViewMode('item_lifecycle')}
            className={`flex items-center gap-1 h-7 px-2 rounded-sm text-[11px] font-extrabold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              viewMode === 'item_lifecycle'
                ? 'bg-[var(--tejarty-navy-900)] dark:bg-[#173C7E] text-white'
                : 'bg-white dark:bg-[#0E1C36] text-slate-700 dark:text-[#DCE6F5] border border-slate-300 dark:border-[#2A436E] hover:bg-slate-100 dark:hover:bg-[#1A3461]'
            }`}
          >
            <History className="w-3.5 h-3.5 shrink-0" />
            <span>{t('تاريخ الصنف والأرباح والخسائر', 'Item History & Profit/Loss')}</span>
          </button>

          <button
            type="button"
            onClick={() => setViewMode('store_analytics')}
            className={`flex items-center gap-1 h-7 px-2 rounded-sm text-[11px] font-extrabold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              viewMode === 'store_analytics'
                ? 'bg-emerald-700 dark:bg-emerald-600 text-white'
                : 'bg-white dark:bg-[#0E1C36] text-slate-700 dark:text-[#DCE6F5] border border-slate-300 dark:border-[#2A436E] hover:bg-slate-100 dark:hover:bg-[#1A3461]'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5 shrink-0" />
            <span>{t('تحليلات المتجر والعروض', 'Store & Offer Analytics')}</span>
          </button>

          <div className="hidden lg:block h-4 w-px bg-slate-300 dark:bg-[#2A436E] mx-0.5 shrink-0" />

          {/* Quick Period Presets */}
          <div className="tejarty-mobile-filter-strip flex-nowrap overflow-x-auto no-scrollbar md:flex-wrap md:overflow-visible items-center gap-1.5 text-[10.5px] min-w-0 w-full md:w-auto">
            {[
              { id: 'today', label: t('تقرير اليوم', "Today's Report") },
              { id: 'this_month', label: t('الشهر الحالي', 'This Month') },
              { id: 'prev_month', label: t('الشهر السابق', 'Last Month') },
              { id: 'this_year', label: t('السنة الحالية', 'This Year') },
              { id: 'prev_year', label: t('السنة السابقة', 'Last Year') },
              { id: 'all_time', label: t('كل الفترات', 'All Periods') },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPeriodPreset(p.id as any)}
                className={`h-7 px-1.5 rounded-sm font-bold border whitespace-nowrap transition-colors cursor-pointer ${
                  periodPreset === p.id
                    ? 'bg-[var(--tejarty-navy-900)] dark:bg-[#1659C8] text-white border-[var(--tejarty-navy-900)] dark:border-[#3B82F6]'
                    : 'bg-white dark:bg-[#0E1C36] text-slate-700 dark:text-[#DCE6F5] border-slate-300 dark:border-[#2A436E] hover:bg-[#DCE6F5] dark:hover:bg-[#1A3461]'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {/* Print & Export Strip */}
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-1 w-full sm:w-auto shrink-0">
          <select
            value={exportScope}
            onChange={(e) => setExportScope(e.target.value as 'filtered' | 'all')}
            aria-label={t('نطاق التصدير', 'Export Scope')}
            className="h-7 flex-1 sm:flex-initial min-w-[130px] sm:min-w-0 px-1.5 text-[10.5px] font-bold bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-sm text-slate-700 dark:text-[#EEF4FC] focus:border-[var(--tejarty-royal-700)] focus:outline-none"
          >
            <option value="filtered">{t('تصدير المعروض المفلتر', 'Export Filtered View')}</option>
            <option value="all">{t('تصدير كامل التقرير', 'Export Full Report')}</option>
          </select>

          {canPrint && (
            <>
              <button
                type="button"
                onClick={handleOpenThermalOrA4Print}
                className="flex items-center gap-1 h-7 px-2 rounded-sm bg-[var(--tejarty-silver-600)] hover:bg-slate-700 text-white text-[10.5px] font-bold cursor-pointer"
                title={t('طباعة A4 أو حراري 80/58 مم', 'Print A4 or Thermal 80/58mm')}
              >
                <Printer className="w-3 h-3" />
                <span>{t('طباعة', 'Print')}</span>
              </button>
              <button
                type="button"
                onClick={handleExportPdf}
                className="flex items-center gap-1 h-7 px-2 rounded-sm bg-[var(--tejarty-royal-700)] hover:bg-[var(--tejarty-royal-600)] text-white text-[10.5px] font-bold cursor-pointer"
              >
                <FileText className="w-3 h-3" />
                <span>PDF</span>
              </button>
            </>
          )}
          {canExport && (
            <button
              type="button"
              onClick={handleExportExcel}
              className="flex items-center gap-1 h-7 px-2 rounded-sm bg-[var(--tejarty-navy-900)] hover:bg-[var(--tejarty-navy-950)] text-white text-[10.5px] font-bold cursor-pointer"
            >
              <FileSpreadsheet className="w-3 h-3" />
              <span>Excel</span>
            </button>
          )}
        </div>
      </div>

      {/* Unified Single-Row Horizontal Filters Strip (All visible filters fit proportionally on screen with zero horizontal scroll clipping) */}
      <form
        onSubmit={handleApplySearchSubmit}
        aria-label={t('فلاتر البحث والتصفية للتقارير', 'Report Search & Filter Controls')}
        className="w-full bg-[#F8FAFC] dark:bg-[#0E1C36] border-x border-b border-slate-300 dark:border-[#21375C] px-1.5 py-1 text-xs"
      >
        <div className="awlad-filter-row" data-testid="reports-single-filter-row">
          {/* بحث عام */}
          <div className="relative w-full sm:w-auto sm:flex-[1.2] min-w-[140px] lg:min-w-[95px]">
            <Search className="w-3 h-3 text-slate-400 dark:text-[#8CA3C7] absolute start-1.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="rpt-filter-search"
              type="text"
              aria-label={t('بحث عام', 'Global Search')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('بحث عام...', 'Search...')}
              className="w-full h-7 bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md ps-6 pe-1.5 text-[11px] text-slate-900 dark:text-[#EEF4FC] placeholder:text-slate-400 dark:placeholder:text-[#8CA3C7] focus:border-[var(--tejarty-royal-700)] focus:outline-none"
            />
          </div>

          {/* زر بحث + إعادة ضبط */}
          <button
            type="submit"
            disabled={isLoading}
            className="h-7 px-2 rounded-md bg-[var(--tejarty-royal-700)] hover:bg-[var(--tejarty-royal-600)] disabled:opacity-60 text-white font-extrabold text-[11px] flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            <Search className="w-3 h-3 shrink-0" />
            <span>{t('بحث', 'Search')}</span>
          </button>

          <button
            type="button"
            onClick={handleResetFilters}
            className="h-7 px-1.5 rounded-md bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:text-rose-700 dark:hover:text-rose-300 hover:border-rose-300 text-slate-700 dark:text-[#DCE6F5] font-bold text-[11px] flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
            title={t('إعادة ضبط الفلاتر (الافتراضي: فواتير بيع)', 'Reset Filters (Default: Sales Invoices)')}
          >
            <RotateCcw className="w-3 h-3 shrink-0" />
            <span className="hidden xl:inline">{t('إعادة ضبط', 'Reset')}</span>
          </button>

          {/* من تاريخ */}
          <div className="h-7 flex items-center gap-0.5 bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1 shrink-0">
            <Calendar className="w-3 h-3 text-[var(--tejarty-royal-700)] dark:text-[#85B8FF] shrink-0" />
            <span className="text-[10px] font-bold text-slate-500 dark:text-[#8CA3C7] whitespace-nowrap">{t('من', 'From')}</span>
            <button
              type="button"
              onClick={() => {
                setPeriodPreset('custom');
                setPage(1);
                setDateFrom((prev) => addDaysYmd(prev || todayYmd(), -1));
              }}
              className="h-5 w-4 shrink-0 bg-slate-100 dark:bg-[#132544] rounded hover:bg-[#EEF3FA] dark:hover:bg-[#1A3461] text-slate-700 dark:text-[#DCE6F5] font-bold leading-none cursor-pointer"
              title={t('يوم سابق', 'Previous Day')}
              aria-label={t('يوم سابق', 'Previous Day')}
            >
              -
            </button>
            <input
              id="rpt-filter-date-from"
              type="date"
              aria-label={t('من تاريخ', 'From Date')}
              value={dateFrom}
              onChange={(e) => {
                setPeriodPreset('custom');
                setPage(1);
                setDateFrom(e.target.value);
              }}
              className="h-5 w-[98px] bg-transparent border-0 px-0 text-[10.5px] font-mono tabular-nums text-slate-800 dark:text-[#EEF4FC] focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                setPeriodPreset('custom');
                setPage(1);
                setDateFrom((prev) => addDaysYmd(prev || todayYmd(), 1));
              }}
              className="h-5 w-4 shrink-0 bg-slate-100 dark:bg-[#132544] rounded hover:bg-[#EEF3FA] dark:hover:bg-[#1A3461] text-slate-700 dark:text-[#DCE6F5] font-bold leading-none cursor-pointer"
              title={t('يوم تالٍ', 'Next Day')}
              aria-label={t('يوم تالٍ', 'Next Day')}
            >
              +
            </button>
          </div>

          {/* إلى تاريخ */}
          <div className="h-7 flex items-center gap-0.5 bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1 shrink-0">
            <label htmlFor="rpt-filter-use-date-to" className="flex items-center gap-0.5 text-[10px] font-bold text-slate-600 dark:text-[#A9BCD9] cursor-pointer whitespace-nowrap">
              <input
                id="rpt-filter-use-date-to"
                type="checkbox"
                checked={useDateTo}
                onChange={(e) => {
                  setPeriodPreset('custom');
                  setPage(1);
                  setUseDateTo(e.target.checked);
                }}
                className="accent-[var(--tejarty-royal-700)] w-3 h-3 shrink-0"
              />
              <span>{t('إلى', 'To')}</span>
            </label>
            <input
              id="rpt-filter-date-to"
              type="date"
              disabled={!useDateTo}
              value={dateTo}
              onChange={(e) => {
                setPeriodPreset('custom');
                setPage(1);
                setDateTo(e.target.value);
              }}
              aria-label={t('إلى تاريخ', 'To Date')}
              className="h-5 w-[98px] bg-transparent border-0 px-0 text-[10.5px] font-mono tabular-nums text-slate-800 dark:text-[#EEF4FC] disabled:opacity-45 focus:outline-none"
            />
          </div>

          {/* نوع التقرير ضمن نفس الصف الأفقي */}
          <select
            id="rpt-filter-report-type"
            aria-label={t('نوع التقرير', 'Report Type')}
            value={reportType}
            onChange={(e) => {
              setReportType(e.target.value as ComprehensiveReportTypeKey);
              setPage(1);
              setViewMode('unified_grid');
            }}
            className="h-7 w-full sm:w-auto sm:flex-[1.1] min-w-[145px] lg:min-w-[92px] bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1.5 text-[11px] font-extrabold text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC] focus:border-[var(--tejarty-royal-700)] focus:outline-none"
          >
            {REPORT_TYPE_OPTIONS.map((opt) => (
              <option key={opt.key} value={opt.key}>
                {opt.key === 'all' ? t('نوع التقرير: الكل', 'Report Type: All') : t(opt.label, REPORT_TYPE_EN_LABELS[opt.key] || opt.label)}
              </option>
            ))}
          </select>

          {filterVisibility.showSaleChannel && (
            <select
              id="rpt-filter-sale-channel"
              aria-label={t('قناة البيع', 'Sale Channel')}
              value={saleChannel}
              onChange={(e) => {
                setSaleChannel(e.target.value as 'all' | 'wholesale' | 'retail');
                setPage(1);
              }}
              className="h-7 w-full sm:w-auto min-w-[110px] bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1.5 text-[11px] font-extrabold text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC] focus:border-[var(--tejarty-royal-700)] focus:outline-none"
            >
              <option value="all">{t('القناة: الكل', 'Channel: All')}</option>
              <option value="wholesale">{t('جملة فقط', 'Wholesale Only')}</option>
              <option value="retail">{t('قطاعي فقط', 'Retail Only')}</option>
            </select>
          )}

          {/* الفرع */}
          <div className="w-full sm:w-auto sm:flex-1 min-w-[140px] lg:min-w-0">
            <SearchableFilterSelect
              id="rpt-filter-branch"
              inlinePrefix={t('الفرع', 'Branch')}
              value={branchId}
              onChange={(val) => {
                setBranchId(val);
                setPage(1);
              }}
              options={branchOptions}
              allOptionLabel={t('كل الفروع', 'All Branches')}
              allowClear
              buttonClassName="h-7 text-[11px]"
            />
          </div>

          {/* العميل / المورد */}
          {filterVisibility.showParty && (
            <div className="w-full sm:w-auto sm:flex-[1.15] min-w-[150px] lg:min-w-0">
              <SearchableFilterSelect
                id="rpt-filter-party"
                inlinePrefix={filterVisibility.showSupplier ? t('الطرف', 'Party') : t('العميل', 'Customer')}
                value={partyKey}
                onChange={(val) => {
                  setPartyKey(val);
                  setPage(1);
                }}
                options={partyOptions}
                allOptionLabel={t('كل العملاء والموردين', 'All Customers & Suppliers')}
                searchPlaceholder={t('ابحث باسم العميل أو المورد أو الهاتف...', 'Search by customer, supplier, or phone...')}
                allowClear
                minPanelWidth={280}
                buttonClassName="h-7 text-[11px]"
              />
            </div>
          )}

          {/* نوع الحركة */}
          {filterVisibility.showMovementType && (
            <div className="w-full sm:w-auto sm:flex-1 min-w-[140px] lg:min-w-0">
              <SearchableFilterSelect
                id="rpt-filter-movement-type"
                inlinePrefix={t('الحركة', 'Movement')}
                value={movementType}
                onChange={(val) => {
                  setMovementType((val as ReportMovementTypeKey) || 'all');
                  setPage(1);
                }}
                options={movementTypeOptions}
                allOptionLabel={t('كل الحركات', 'All Movements')}
                allowClear
                buttonClassName="h-7 text-[11px]"
              />
            </div>
          )}

          {filterVisibility.showWarehouse && (
            <div className="w-full sm:w-auto sm:flex-1 min-w-[140px] lg:min-w-0">
              <SearchableFilterSelect
                id="rpt-filter-warehouse"
                inlinePrefix={t('المخزن', 'Warehouse')}
                value={warehouseId}
                onChange={(val) => {
                  setWarehouseId(val);
                  setPage(1);
                }}
                options={warehouseOptions}
                allOptionLabel={t('كل المخازن', 'All Warehouses')}
                allowClear
                buttonClassName="h-7 text-[11px]"
              />
            </div>
          )}

          {filterVisibility.showCashbox && (
            <div className="w-full sm:w-auto sm:flex-1 min-w-[140px] lg:min-w-0">
              <SearchableFilterSelect
                id="rpt-filter-cashbox"
                inlinePrefix={t('الخزنة', 'Cashbox')}
                value={cashboxId}
                onChange={(val) => {
                  setCashboxId(val);
                  setPage(1);
                }}
                options={cashboxOptions}
                allOptionLabel={t('كل الخزائن', 'All Cashboxes')}
                allowClear
                buttonClassName="h-7 text-[11px]"
              />
            </div>
          )}

          {filterVisibility.showRepresentative && (
            <div className="w-full sm:w-auto sm:flex-1 min-w-[140px] lg:min-w-0">
              <SearchableFilterSelect
                id="rpt-filter-rep"
                inlinePrefix={t('المندوب', 'Rep')}
                value={representativeId}
                onChange={(val) => {
                  setRepresentativeId(val);
                  setPage(1);
                }}
                options={representativeOptions}
                allOptionLabel={t('كل المندوبين', 'All Representatives')}
                allowClear
                buttonClassName="h-7 text-[11px]"
              />
            </div>
          )}

          {filterVisibility.showEmployee && (
            <div className="w-full sm:w-auto sm:flex-1 min-w-[140px] lg:min-w-0">
              <SearchableFilterSelect
                id="rpt-filter-employee"
                inlinePrefix={t('الموظف', 'Employee')}
                value={employeeId}
                onChange={(val) => {
                  setEmployeeId(val);
                  setPage(1);
                }}
                options={employeeOptions}
                allOptionLabel={t('كل الموظفين', 'All Employees')}
                searchPlaceholder={t('بحث في الموظفين...', 'Search employees...')}
                allowClear
                buttonClassName="h-7 text-[11px]"
              />
            </div>
          )}

          {filterVisibility.showUser && (
            <div className="w-full sm:w-auto sm:flex-1 min-w-[140px] lg:min-w-0">
              <SearchableFilterSelect
                id="rpt-filter-user"
                inlinePrefix={t('المستخدم', 'User')}
                value={userId}
                onChange={(val) => {
                  setUserId(val);
                  setPage(1);
                }}
                options={userOptions}
                allOptionLabel={t('كل المستخدمين', 'All Users')}
                searchPlaceholder={t('بحث في حسابات المستخدمين...', 'Search user accounts...')}
                allowClear
                buttonClassName="h-7 text-[11px]"
              />
            </div>
          )}

          {filterVisibility.showProductFilters && (
            <>
              <div className="w-full sm:w-auto sm:flex-1 min-w-[145px] lg:min-w-0">
                <SearchableFilterSelect
                  id="rpt-filter-product"
                  inlinePrefix={t('الصنف', 'Product')}
                  value={productId}
                  onChange={(val) => {
                    setProductId(val);
                    setPage(1);
                  }}
                  options={productOptions}
                  allOptionLabel={t('كل الأصناف', 'All Products')}
                  searchPlaceholder={t('ابحث بالاسم أو الكود أو الباركود...', 'Search by name, code, or barcode...')}
                  allowClear
                  minPanelWidth={290}
                  buttonClassName="h-7 text-[11px]"
                />
              </div>

              {productId !== 'all' && viewMode === 'unified_grid' && (
                <button
                  type="button"
                  onClick={() => setViewMode('item_lifecycle')}
                  className="h-7 px-1.5 rounded-md border border-[#DCE6F5] bg-[#EEF3FA] text-[10.5px] font-bold text-[var(--tejarty-royal-700)] hover:bg-[#DCE6F5] whitespace-nowrap shrink-0 cursor-pointer"
                  title={t('عرض تاريخ وربح الصنف', 'View Item History & Profit')}
                >
                  {t('تاريخ الصنف', 'Item History')}
                </button>
              )}

              <input
                id="rpt-filter-product-search"
                type="text"
                aria-label={t('اسم الصنف', 'Product Name')}
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                placeholder={t('اسم الصنف...', 'Item...')}
                className="flex-[0.85] min-w-[60px] h-7 bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1.5 text-[11px] text-slate-900 dark:text-[#EEF4FC] placeholder:text-slate-400 focus:border-[var(--tejarty-royal-700)] focus:outline-none"
              />

              <input
                id="rpt-filter-barcode"
                type="text"
                aria-label={t('الباركود', 'Barcode')}
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                placeholder={t('الباركود...', 'Barcode...')}
                className="flex-[0.75] min-w-[55px] h-7 bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1.5 text-[11px] font-mono tabular-nums text-slate-900 dark:text-[#EEF4FC] placeholder:text-slate-400 focus:border-[var(--tejarty-royal-700)] focus:outline-none"
              />

              <div className="flex-1 min-w-0">
                <SearchableFilterSelect
                  id="rpt-filter-class1"
                  inlinePrefix={t('تصنيف 1', 'Class 1')}
                  value={class1}
                  onChange={(val) => {
                    setClass1(val);
                    setPage(1);
                  }}
                  options={class1Options}
                  allOptionLabel={t('كل تصنيف 1', 'All Class 1')}
                  allOptionValue="all"
                  allowClear
                  buttonClassName="h-7 text-[11px]"
                />
              </div>

              <div className="flex-1 min-w-0">
                <SearchableFilterSelect
                  id="rpt-filter-class2"
                  inlinePrefix={t('تصنيف 2', 'Class 2')}
                  value={class2}
                  onChange={(val) => {
                    setClass2(val);
                    setPage(1);
                  }}
                  options={class2Options}
                  allOptionLabel={t('كل تصنيف 2', 'All Class 2')}
                  allOptionValue="all"
                  allowClear
                  buttonClassName="h-7 text-[11px]"
                />
              </div>
            </>
          )}

          {filterVisibility.showInvoiceNumber && (
            <input
              id="rpt-filter-invoice-no"
              type="text"
              aria-label={t('رقم الفاتورة', 'Invoice No.')}
              value={invoiceNumber}
              onChange={(e) => setInvoiceNumber(e.target.value)}
              placeholder={t('رقم الفاتورة...', 'Inv #...')}
              className="flex-[0.8] min-w-[58px] h-7 bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1.5 text-[11px] font-mono tabular-nums text-slate-900 dark:text-[#EEF4FC] placeholder:text-slate-400 focus:border-[var(--tejarty-royal-700)] focus:outline-none"
            />
          )}

          {filterVisibility.showRecordId && (
            <input
              id="rpt-filter-record-id"
              type="text"
              aria-label={t('كود السجل', 'Record ID')}
              value={recordId}
              onChange={(e) => setRecordId(e.target.value)}
              placeholder={t('كود السجل...', 'ID...')}
              className="flex-[0.75] min-w-[52px] h-7 bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1.5 text-[11px] font-mono tabular-nums text-slate-900 dark:text-[#EEF4FC] placeholder:text-slate-400 focus:border-[var(--tejarty-royal-700)] focus:outline-none"
            />
          )}
        </div>
      </form>

      {/* Error State */}
      {errorMsg && (
        <div className="mt-1 p-2 rounded-sm bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold">
          {errorMsg}
        </div>
      )}

      {/* MAIN CONTENT: Stretches via flex-1 to eliminate bottom viewport whitespace */}
      {viewMode === 'store_analytics' ? (
        <div className="mt-1.5 flex-1 flex flex-col min-h-0">
          <StoreAnalyticsPanel
            dateFrom={dateFrom || undefined}
            dateTo={useDateTo ? dateTo || undefined : undefined}
            allTime={periodPreset === 'all_time'}
            currency={currency}
          />
        </div>
      ) : viewMode === 'item_lifecycle' && reportData ? (
        <div className="mt-1.5 flex-1 flex flex-col min-h-0">
          <ItemLifecycleAndPnlPanel
            lifecycle={reportData.itemLifecycle}
            selectedPnl={reportData.itemPnl.selectedItem}
            pnlItems={reportData.itemPnl.items}
            portfolioTotals={reportData.itemPnl.portfolioTotals}
            currency={currency}
            onSelectProduct={(pid) => setProductId(pid)}
            onInspectDocument={handleInspectDocument}
          />
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-[260px] bg-white dark:bg-[#0E1C36] border border-t-0 border-slate-300 dark:border-[#21375C] rounded-b-lg overflow-hidden">
          {/* Unified Logo Navy Header Strip: عرض + in-table search */}
          <div className="bg-[var(--tejarty-navy-900)] text-white px-2.5 py-1.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 text-xs font-extrabold">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span className="truncate">{t('عرض', 'View')} — {t(activeReportOption.label, REPORT_TYPE_EN_LABELS[activeReportOption.key] || activeReportOption.label)}</span>
              <span className="bg-white/15 px-1.5 py-0.5 rounded font-mono text-[11px] tabular-nums shrink-0">
                {formatLocaleNumber(processedSections.reduce((s, sec) => s + sec.rows.length, 0))} {t('حركة', 'entries')}
              </span>
              {isLoading && <span className="text-[11px] opacity-90 shrink-0">{t('جاري التحديث...', 'Updating...')}</span>}
            </div>
            <div className="flex items-center gap-2 w-full sm:w-auto shrink-0">
              <input
                type="text"
                value={inlineTableSearch}
                onChange={(e) => setInlineTableSearch(e.target.value)}
                placeholder={t('تصفية سريعة داخل الجدول...', 'Quick filter in table...')}
                className="h-7 px-2 rounded-md bg-white dark:bg-[#10203D] text-slate-900 dark:text-[#EEF4FC] placeholder-slate-400 dark:placeholder-[#849BBF] border border-transparent dark:border-[#2A436E] text-[11px] font-normal w-full sm:w-44 shrink-0 focus:outline-none"
              />
            </div>
          </div>

          {/* Scrollable Compact Single-Row Table Container (vertical scroll with sticky column headers; zero artificial 1680px horizontal blowup) */}
          <div ref={reportScrollRef} className="flex-1 overflow-y-auto overflow-x-auto bg-white dark:bg-[#0E1C36]">
            <table className="w-full border-collapse text-[10.5px] awlad-tabular awlad-single-row-table">
              <thead className="sticky top-0 z-20 bg-[var(--tejarty-navy-950)] text-white border-b border-[var(--tejarty-blue-800)]">
                <tr>
                  {visibleColumns.map((col, idx) => (
                    <th
                      key={col.key}
                      onClick={() => handleSort(col.key)}
                      className={`px-1.5 py-1 border-e border-[var(--tejarty-blue-800)] font-extrabold whitespace-nowrap cursor-pointer hover:bg-[var(--tejarty-navy-900)] transition-colors ${
                        col.align === 'center' ? 'text-center' : 'text-start'
                      } ${idx === 0 ? `sticky ${isRtl ? 'right-0' : 'left-0'} z-30 bg-[var(--tejarty-navy-950)]` : ''}`}
                    >
                      <span className="inline-flex items-center gap-0.5">
                        <span>{t(col.label, col.labelEn)}</span>
                        <ArrowUpDown className={`w-2.5 h-2.5 ${sortCol === col.key ? 'text-blue-200' : 'text-blue-200/70'}`} />
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>

              <tbody>
                {processedSections.length === 0 && !isLoading && (
                  <tr>
                    <td colSpan={visibleColSpan} className="p-6 text-center text-slate-500 font-bold text-xs">
                      {t('لا توجد حركات مطابقة لمعايير البحث والتصفية الحالية.', 'No entries match the current search and filter criteria.')}
                    </td>
                  </tr>
                )}

                {processedSections.map((section) => {
                  const isSlate = section.theme === 'slate';
                  const headerBg = isSlate
                    ? 'bg-[var(--tejarty-silver-600)] text-white'
                    : 'bg-[var(--tejarty-royal-700)] text-white';

                  return (
                    <React.Fragment key={section.key}>
                      {/* Section Header Banner Row */}
                      <tr className={`${headerBg} font-extrabold text-xs`}>
                        <td colSpan={visibleColSpan} className="px-3 py-1.5 border-y border-slate-300">
                          <div className="flex items-center justify-between">
                            <span>{t(section.title)}</span>
                            <span className="text-[11px] opacity-90 font-mono">({formatLocaleNumber(section.rows.length)})</span>
                          </div>
                        </td>
                      </tr>

                      {/* Secondary Sub-header for Invoice Sections (اجمالى / مدفوع / آجل) */}
                      {section.isInvoiceLayout && (
                        <tr className="bg-[#EEF3FA] dark:bg-[#132544] text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC] font-bold text-[11px] border-b border-slate-300 dark:border-[#21375C]">
                          <td className={`sticky ${isRtl ? 'right-0' : 'left-0'} z-10 bg-[#EEF3FA] dark:bg-[#132544] px-2 py-1 border-e border-slate-300 dark:border-[#21375C]`} />
                          <td className="px-2 py-1 border-e border-slate-300 dark:border-[#21375C]" />
                          <td className="px-2 py-1 border-e border-slate-300 dark:border-[#21375C]" />
                          <td className="px-2 py-1 border-e border-slate-300 dark:border-[#21375C]" />
                          <td className="px-2 py-1 border-e border-slate-300 dark:border-[#21375C] text-center bg-[#DCE6F5] dark:bg-[#1A3461]">{t('اجمالى', 'Total')}</td>
                          <td className="px-2 py-1 border-e border-slate-300 dark:border-[#21375C] text-center bg-[#DCE6F5] dark:bg-[#1A3461]">{t('مدفوع', 'Paid')}</td>
                          <td className="px-2 py-1 border-e border-slate-300 dark:border-[#21375C] text-center bg-[#DCE6F5] dark:bg-[#1A3461]">{t('آجل', 'Credit')}</td>
                          <td colSpan={visibleColSpan - 7} className="px-2 py-1" />
                        </tr>
                      )}

                      {/* Data Rows */}
                      {section.rows.length === 0 ? (
                        <tr className="bg-slate-50 dark:bg-[#0E1C36] text-slate-400 dark:text-[#8DA2C5]">
                          <td colSpan={visibleColSpan} className="px-3 py-3 text-center text-xs">
                            {t(`لا توجد سجلات في قسم (${section.title}) ضمن هذه الفترة`, `No records in (${t(section.title)}) for this period`)}
                          </td>
                        </tr>
                      ) : (
                        section.rows.map((r) => {
                          const rowBg =
                            r.rowTone === 'invoice_blue'
                              ? 'bg-[#EEF3FA] hover:bg-[#DCE6F5] dark:bg-[#132544] dark:hover:bg-[#1A3461]'
                              : r.rowTone === 'warning_rose'
                              ? 'bg-[#fff5f6] hover:bg-[#ffe8eb] dark:bg-[#2A1420] dark:hover:bg-[#3A1C2B]'
                              : 'bg-white hover:bg-slate-50 dark:bg-[#0E1C36] dark:hover:bg-[#132544]';
                          const stickyCellBg =
                            r.rowTone === 'invoice_blue'
                              ? 'bg-[#EEF3FA] dark:bg-[#132544]'
                              : r.rowTone === 'warning_rose'
                              ? 'bg-[#fff5f6] dark:bg-[#2A1420]'
                              : 'bg-white dark:bg-[#0E1C36]';

                          const valueCellHighlight = section.cashHighlightCol
                            ? 'bg-[#EEF3FA] dark:bg-[#172E56] font-black text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC]'
                            : 'font-bold text-slate-900 dark:text-[#EEF4FC]';

                          return (
                            <tr
                              key={r.rowId}
                              onClick={() => handleInspectDocument(r.docType, r.docId)}
                              title={t('اضغط لعرض المستند الأصلي والتدقيق', 'Click to view original document & audit')}
                              className={`${rowBg} border-b border-slate-200 dark:border-[#21375C] transition-colors cursor-pointer`}
                            >
                              {/* 1. الصنف (مثبت أفقياً على الشاشات الصغيرة) */}
                              <td className={`sticky ${isRtl ? 'right-0' : 'left-0'} z-10 ${stickyCellBg} px-1.5 py-1 border-e border-slate-200 dark:border-[#21375C] font-bold text-slate-900 dark:text-[#EEF4FC] whitespace-nowrap`}>
                                <span className="inline-flex items-center gap-1">
                                  <Receipt className="w-3 h-3 text-[var(--tejarty-silver-600)] shrink-0" />
                                  <span>{t(r.operationLabel)}</span>
                                </span>
                              </td>
                              {/* 2. الصنف */}
                              <td className="px-1.5 py-1 border-e border-slate-200 dark:border-[#21375C] whitespace-nowrap text-slate-700 dark:text-[#CBD9EE]">{r.productName || (r.productId ? r.operationLabel : '') || '-'}</td>
                              {/* 3. المجموعة */}
                              <td className="px-1.5 py-1 border-e border-slate-200 dark:border-[#21375C] whitespace-nowrap text-slate-700 dark:text-[#CBD9EE]">{r.groupName || r.categoryName || '-'}</td>
                              {/* 3. العميل / المورد */}
                              <td className="px-1.5 py-1 border-e border-slate-200 dark:border-[#21375C] whitespace-nowrap text-slate-700 dark:text-[#CBD9EE]">
                                {r.partyName || '-'}
                              </td>
                              {/* 3. نوع الحركة */}
                              <td className="px-1.5 py-1 border-e border-slate-200 dark:border-[#21375C] whitespace-nowrap text-slate-700 dark:text-[#CBD9EE]">
                                {formatReportMovementType(r.docType, t)}
                              </td>
                              {/* 4. الكمية */}
                              <td className="px-1.5 py-1 border-e border-slate-200 dark:border-[#21375C] text-center font-mono font-bold whitespace-nowrap">
                                {fmtNum(r.quantity)}
                              </td>
                              {/* 3. الوحدة */}
                              <td className="px-1.5 py-1 border-e border-slate-200 dark:border-[#21375C] text-center whitespace-nowrap">
                                {r.unit ? t(r.unit) : ''}
                              </td>
                              {/* 4. السعر / اجمالى */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center font-mono whitespace-nowrap">
                                {fmtMoney(r.priceOrTotal)}
                              </td>
                              {/* 5. القيمة / مدفوع */}
                              <td className={`px-1.5 py-1 border-e border-slate-200 text-center font-mono whitespace-nowrap ${valueCellHighlight}`}>
                                {fmtMoney(r.valueOrPaid)}
                              </td>
                              {/* 6. الحركة / آجل */}
                              <td className="px-1.5 py-1 border-e border-slate-200 whitespace-nowrap text-slate-700">
                                {typeof r.movementOrRemaining === 'number'
                                  ? fmtMoney(r.movementOrRemaining)
                                  : typeof r.movementOrRemaining === 'string'
                                  ? t(r.movementOrRemaining)
                                  : r.movementOrRemaining}
                              </td>
                              {/* 7. الموظف */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center whitespace-nowrap">
                                {r.employeeName || '-'}
                              </td>
                              {/* 8. المندوب */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center whitespace-nowrap">
                                {r.representativeName || '-'}
                              </td>
                              {/* 9. المخزن */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center whitespace-nowrap">
                                {r.warehouseName || '-'}
                              </td>
                              {/* 10. اسم المستخدم */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center whitespace-nowrap">
                                {r.userName || '-'}
                              </td>
                              {/* 11. اليومية */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center font-mono whitespace-nowrap">
                                {r.businessDate}
                              </td>
                              {/* 9. التاريخ الفعلي */}
                              <td className="px-1.5 py-1 border-e border-slate-200 dark:border-[#21375C] text-center font-mono text-[10.5px] whitespace-nowrap text-slate-700 dark:text-[#CBD9EE]">
                                {r.actualDateTime}
                              </td>
                              {/* 10. التاريخ */}
                              <td className="px-1.5 py-1 border-e border-slate-200 dark:border-[#21375C] text-center font-mono text-[10.5px] whitespace-nowrap text-slate-700 dark:text-[#CBD9EE]">
                                {formatEntryDateSlash(r.rawCreatedAt, r.businessDate)}
                              </td>
                              {/* 11. الربح */}
                              {!isRepRole && (
                                <td
                                  className={`px-1.5 py-1 border-e border-slate-200 text-center font-mono font-bold whitespace-nowrap ${
                                    r.profit > 0
                                      ? 'text-emerald-700'
                                      : r.profit < 0
                                      ? 'text-rose-700'
                                      : 'text-slate-500'
                                  }`}
                                >
                                  {fmtMoney(r.profit)}
                                </td>
                              )}
                              {/* 12. الباركود */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center font-mono whitespace-nowrap text-slate-600">
                                {r.barcode || '-'}
                              </td>
                              {/* 13. ID */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center font-mono whitespace-nowrap text-slate-600">
                                {r.displayId}
                              </td>
                              {/* 14. رقم الفاتورة */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center font-mono font-bold text-[var(--tejarty-royal-700)] whitespace-nowrap">
                                {r.invoiceNumber || '-'}
                              </td>
                              {/* 15. الفرع */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center whitespace-nowrap">
                                {r.branchName ? t(r.branchName) : '-'}
                              </td>
                              {/* 16. الخزنة */}
                              {!isRepRole && (
                                <td className="px-1.5 py-1 border-e border-slate-200 text-center whitespace-nowrap">
                                  {r.cashboxName ? t(r.cashboxName) : '-'}
                                </td>
                              )}
                              {/* طريقة الدفع */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center whitespace-nowrap">
                                {formatReportPaymentMethod(r.paymentMethod)}
                              </td>
                              {/* ملاحظات */}
                              <td className="px-1.5 py-1 border-e border-slate-200 whitespace-nowrap text-slate-600">
                                {r.notes ? t(r.notes) : ''}
                              </td>
                              {/* 18. نسبة الربح من التكلفة */}
                              {!isRepRole && (
                                <td className="px-1.5 py-1 border-e border-slate-200 text-center font-mono whitespace-nowrap font-bold text-slate-700">
                                  {r.profitPercent !== 0 ? `(${r.profitPercent}%)` : '(0%)'}
                                </td>
                              )}
                              {/* 19. هامش الربح من صافي البيع */}
                              {!isRepRole && (
                                <td className="px-1.5 py-1 border-e border-slate-200 text-center font-mono whitespace-nowrap font-bold text-slate-700">
                                  {getReportProfitMarginPercent(r) === null ? '-' : `(${getReportProfitMarginPercent(r)}%)`}
                                </td>
                              )}
                              {/* 20. الخصم */}
                              <td className="px-1.5 py-1 text-center font-mono whitespace-nowrap text-amber-800">
                                {r.discount ? fmtMoney(r.discount) : '0'}
                              </td>
                            </tr>
                          );
                        })
                      )}

                      {/* Section Total Row (الإجمالي) */}
                      <tr className="bg-[#EEF3FA] dark:bg-[#132544] border-y-2 border-slate-300 dark:border-[#2A436E] font-black text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC]">
                        <td className={`sticky ${isRtl ? 'right-0' : 'left-0'} z-10 bg-[#EEF3FA] dark:bg-[#132544] px-1.5 py-1 border-e border-slate-300 dark:border-[#2A436E]`}>
                          {t('الإجمالي', 'Total')} ({formatLocaleNumber(section.totals.count)})
                        </td>
                        <td className="px-1.5 py-1 border-e border-slate-300 dark:border-[#2A436E]" />
                        <td className="px-1.5 py-1 border-e border-slate-300 dark:border-[#2A436E]" />
                        <td className="px-1.5 py-1 border-e border-slate-300 dark:border-[#2A436E] text-center font-mono">{fmtNum(section.totals.quantity)}</td>
                        <td className="px-1.5 py-1 border-e border-slate-300 dark:border-[#2A436E]" />
                        <td className="px-1.5 py-1 border-e border-slate-300 dark:border-[#2A436E] text-center font-mono">
                          {section.totals.priceOrTotal !== null ? fmtMoney(section.totals.priceOrTotal) : ''}
                        </td>
                        <td className="px-1.5 py-1 border-e border-slate-300 dark:border-[#2A436E] text-center font-mono bg-[#DCE6F5] dark:bg-[#1A3461] text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC]">
                          {fmtMoney(section.totals.valueOrPaid)}
                        </td>
                        <td className="px-1.5 py-1 border-e border-slate-300 text-center font-mono">
                          {section.totals.remaining !== null ? fmtMoney(section.totals.remaining) : ''}
                        </td>
                        <td colSpan={7} className="px-1.5 py-1 border-e border-slate-300" />
                        {!isRepRole && (
                          <td className={`px-1.5 py-1 border-e border-slate-300 text-center font-mono ${section.totals.profit >= 0 ? 'text-emerald-800' : 'text-rose-700'}`}>
                            {fmtMoney(section.totals.profit)}
                          </td>
                        )}
                        <td colSpan={isRepRole ? 6 : 7} className="px-1.5 py-1 border-e border-slate-300" />
                        {!isRepRole && (
                          <td className="px-1.5 py-1 border-e border-slate-300 text-center font-mono">({section.totals.profitPercent}%)</td>
                        )}
                        {!isRepRole && (
                          <td className="px-1.5 py-1 border-e border-slate-300 text-center font-mono">
                            {section.key.startsWith('sales') && Number(section.isInvoiceLayout ? section.totals.priceOrTotal : section.totals.valueOrPaid) > 0
                              ? `(${Math.round((section.totals.profit / Number(section.isInvoiceLayout ? section.totals.priceOrTotal : section.totals.valueOrPaid)) * 10000) / 100}%)`
                              : '-'}
                          </td>
                        )}
                        <td className="px-1.5 py-1 text-center font-mono">{fmtMoney(section.totals.discount)}</td>
                      </tr>
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
            <InfiniteScrollSentinel
              sentinelRef={reportSentinelRef}
              hasMore={hasMoreReportRows}
              isLoadingMore={isLoadingMore}
              error={loadMoreError}
              loadedCount={reportData?.sections?.reduce((acc, s) => acc + (s.rows?.length || 0), 0) || 0}
              totalCount={reportData?.pagination?.totalRows || 0}
              showEndMessage={Boolean(reportData?.pagination?.totalRows)}
              onRetry={() => {
                setLoadMoreError(null);
                loadReport(undefined, undefined, (reportData?.pagination?.page || page) + 1);
              }}
            />
          </div>
        </div>
      )}

      {/* Quiet Loaded Records Counter (automatic infinite scroll — zero manual pagination controls) */}
      {viewMode === 'unified_grid' && (reportData?.summary?.totalRows || 0) > 0 && (
        <div className="mt-1.5 bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#21375C] rounded-md px-2.5 py-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-[#A9BCD9]">
          <span className="font-bold tabular-nums">
            {t('إجمالي السجلات:', 'Total Records:')}{' '}
            <strong className="font-mono text-slate-900 dark:text-[#F3F7FC]">
              {formatLocaleNumber(reportData?.pagination?.totalRows ?? reportData?.summary?.totalRows ?? 0)}
            </strong>
            {(() => {
              const loaded = (reportData?.sections || []).reduce((s, sec) => s + sec.rows.length, 0);
              const total = reportData?.pagination?.totalRows ?? reportData?.summary?.totalRows ?? loaded;
              return loaded < total ? (
                <span className="ms-1.5 text-slate-500 dark:text-[#95ACCE] font-mono">
                  ({t('معروض:', 'Loaded:')} {formatLocaleNumber(loaded)})
                </span>
              ) : null;
            })()}
          </span>
        </div>
      )}

      {/* COMPACT WHOLESALE vs RETAIL ACCOUNTING BREAKDOWN */}
      {filterVisibility.showSaleChannel && reportData?.channelBreakdown && (
        <div
          data-testid="reports-channel-breakdown"
          className="mt-1.5 grid grid-cols-1 md:grid-cols-3 gap-1.5"
        >
          {(
            [
              {
                key: 'wholesale' as const,
                label: t('مبيعات الجملة', 'Wholesale'),
                tone: 'border-blue-300/80 bg-blue-50/70 dark:bg-[#102446] dark:border-[#274A7E]',
                titleCls: 'text-[#011E58] dark:text-[#85B8FF]',
              },
              {
                key: 'retail' as const,
                label: t('مبيعات القطاعي', 'Retail'),
                tone: 'border-amber-300/80 bg-amber-50/70 dark:bg-[#2A2212] dark:border-[#6A5222]',
                titleCls: 'text-amber-900 dark:text-amber-300',
              },
              {
                key: 'combined' as const,
                label: t('الإجمالي للجملة والقطاعي', 'Wholesale & Retail Total'),
                tone: 'border-emerald-300/80 bg-emerald-50/70 dark:bg-[#0E2924] dark:border-[#1E5C4E]',
                titleCls: 'text-emerald-900 dark:text-emerald-300',
              },
            ] as const
          ).map((ch) => {
            const m = reportData.channelBreakdown![ch.key];
            const isSelected =
              (ch.key === 'combined' && saleChannel === 'all') || saleChannel === ch.key;
            return (
              <button
                key={ch.key}
                type="button"
                data-testid={`channel-card-${ch.key}`}
                onClick={() => {
                  setSaleChannel(ch.key === 'combined' ? 'all' : ch.key);
                  setPage(1);
                }}
                className={`text-start rounded-md border px-2.5 py-1.5 transition cursor-pointer ${ch.tone} ${
                  isSelected ? 'ring-2 ring-[var(--tejarty-royal-700)]/40' : 'hover:opacity-95'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-0.5">
                  <span className={`text-[11px] font-black ${ch.titleCls}`}>{ch.label}</span>
                  <span className="text-[10px] font-mono font-bold text-slate-600 dark:text-slate-300 tabular-nums">
                    {formatLocaleNumber(m.invoicesCount)} {t('ف', 'inv')} / {formatLocaleNumber(m.returnsCount)} {t('م', 'ret')}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-2 gap-y-0.5 text-[10px]">
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">{t('الصافي:', 'Net:')} </span>
                    <strong className="font-mono tabular-nums text-slate-900 dark:text-white">{fmtMoney(m.netSales)}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">{t('مرتجعات:', 'Ret:')} </span>
                    <strong className="font-mono tabular-nums text-rose-700 dark:text-rose-300">{fmtMoney(m.returnsTotal)}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">{t('خصومات:', 'Disc:')} </span>
                    <strong className="font-mono tabular-nums text-slate-700 dark:text-slate-200">{fmtMoney(m.discounts)}</strong>
                  </div>
                  {!isRepRole && (
                    <>
                      <div>
                        <span className="text-slate-500 dark:text-slate-400">{t('التكلفة:', 'Cost:')} </span>
                        <strong className="font-mono tabular-nums text-slate-800 dark:text-slate-200">{fmtMoney(m.netCogs)}</strong>
                      </div>
                      <div className="col-span-2 sm:col-span-2">
                        <span className="text-slate-500 dark:text-slate-400">{m.netProfit < -0.005 ? t('الخسارة:', 'Loss:') : t('الربح:', 'Profit:')} </span>
                        <strong className={`font-mono tabular-nums ${m.netProfit >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                          {fmtMoney(m.netProfit)} ({m.profitMarginPct}%)
                        </strong>
                      </div>
                    </>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* FIXED BOTTOM BAR: Cashbox Balances + Report Selector («نوع التقرير») + عرض التقرير */}
      <div className="mt-1.5 bg-[#EEF3FA] dark:bg-[#132544] border border-slate-300 dark:border-[#21375C] rounded-md p-1.5 flex flex-wrap items-center justify-between gap-2">
        {/* 4 Summary Boxes */}
        {!isRepRole ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 flex-1 min-w-0 sm:min-w-[280px]">
            <div className="bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#21375C] rounded px-2.5 py-1 text-center">
              <span className="block text-[10px] font-bold text-slate-600 dark:text-[#97AECE]">{(summary?.reportProfit ?? 0) < -0.005 ? t('خسارة التقرير', 'Report Loss') : t('ربح التقرير', 'Report Profit')}</span>
              <strong className={`text-xs sm:text-sm font-black font-mono tabular-nums ${(summary?.reportProfit ?? 0) >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                {fmtMoney(summary?.reportProfit)}
                <span className="text-[10px] text-slate-500 dark:text-[#97AECE] ms-1">({summary?.reportProfitPercent ?? 0}%)</span>
              </strong>
            </div>

            <div className="bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#21375C] rounded px-2.5 py-1 text-center">
              <span className="block text-[10px] font-bold text-slate-600 dark:text-[#97AECE]">{t('مرحّل من الأمس', 'Carried Over')}</span>
              <strong className="text-xs sm:text-sm font-black font-mono text-[var(--tejarty-navy-900)] dark:text-[#85B8FF] tabular-nums">
                {fmtMoney(summary?.carriedFromYesterday)}
              </strong>
            </div>

            <div className="bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#21375C] rounded px-2.5 py-1 text-center">
              <span className="block text-[10px] font-bold text-slate-600 dark:text-[#97AECE]">{(summary?.reportBalance ?? 0) < -0.005 ? t('عجز التقرير', 'Report Deficit') : t('رصيد التقرير', 'Report Balance')}</span>
              <strong className={`text-xs sm:text-sm font-black font-mono tabular-nums ${(summary?.reportBalance ?? 0) >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                {fmtMoney(summary?.reportBalance)}
              </strong>
            </div>

            <div className="bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#21375C] rounded px-2.5 py-1 text-center">
              <span className="block text-[10px] font-bold text-slate-600 dark:text-[#97AECE]">{t('رصيد اليوم', 'Today Balance')}</span>
              <strong className="text-xs sm:text-sm font-black font-mono text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC] tabular-nums">
                {fmtMoney(summary?.drawerBalance)}
              </strong>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-1.5 flex-1 min-w-0 sm:min-w-[240px]">
            <div className="bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#21375C] rounded px-2.5 py-1 text-center">
              <span className="block text-[10px] font-bold text-slate-600 dark:text-[#97AECE]">{t('صافي المبيعات', 'Net Sales')}</span>
              <strong className="text-xs sm:text-sm font-black font-mono text-[var(--tejarty-royal-700)] dark:text-[#85B8FF] tabular-nums">
                {fmtMoney(summary?.filteredSalesNet)}
              </strong>
            </div>
            <div className="bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#21375C] rounded px-2.5 py-1 text-center">
              <span className="block text-[10px] font-bold text-slate-600 dark:text-[#97AECE]">{t('عدد الحركات', 'Entries Count')}</span>
              <strong className="text-xs sm:text-sm font-black font-mono text-[var(--tejarty-navy-900)] dark:text-[#EEF4FC] tabular-nums">
                {formatLocaleNumber(summary?.totalRows ?? 0)}
              </strong>
            </div>
          </div>
        )}

        {/* Single Unified Dropdown «نوع التقرير» + عرض التقرير */}
        <div className="flex items-center gap-1.5 flex-wrap w-full sm:w-auto">
          <div className="flex items-center gap-1.5 relative flex-1 min-w-0 sm:flex-initial" ref={dropdownRef}>
            <span className="text-xs font-extrabold text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC] whitespace-nowrap">{t('نوع التقرير', 'Report Type')}</span>
            <button
              ref={reportDropdownBtnRef}
              type="button"
              onClick={() => setIsReportDropdownOpen((o) => !o)}
              aria-haspopup="listbox"
              aria-expanded={isReportDropdownOpen}
              className="h-8 min-w-0 flex-1 sm:min-w-[230px] bg-white dark:bg-[#10203D] border border-slate-400 dark:border-[#2A436E] rounded px-2.5 text-xs font-extrabold text-slate-900 dark:text-[#EEF4FC] flex items-center justify-between gap-2 hover:border-[var(--tejarty-royal-700)] cursor-pointer"
            >
              <span className="truncate">{t(activeReportOption.label, REPORT_TYPE_EN_LABELS[activeReportOption.key] || activeReportOption.label)}</span>
              {isReportDropdownOpen ? <ChevronUp className="w-4 h-4 text-slate-600 dark:text-[#97AECE] shrink-0" /> : <ChevronDown className="w-4 h-4 text-slate-600 dark:text-[#97AECE] shrink-0" />}
            </button>

            {isReportDropdownOpen &&
              typeof document !== 'undefined' &&
              ReactDOM.createPortal(
                <div
                  ref={reportDropdownPanelRef}
                  dir={dir}
                  role="listbox"
                  aria-label={t('نوع التقرير', 'Report Type')}
                  style={{
                    position: 'fixed',
                    top: reportDropdownPos.top,
                    bottom: reportDropdownPos.bottom,
                    left: reportDropdownPos.left,
                    width: reportDropdownPos.width,
                    maxHeight: reportDropdownPos.maxHeight,
                    zIndex: 95,
                  }}
                  className="overflow-y-auto bg-white dark:bg-[#0E1C36] border border-slate-400 dark:border-[#2A436E] rounded-lg shadow-2xl py-1 text-start"
                >
                  {REPORT_TYPE_OPTIONS.map((opt, idx) => {
                    const prevGroup = idx > 0 ? REPORT_TYPE_OPTIONS[idx - 1].group : opt.group;
                    const showDivider = idx > 0 && opt.group !== prevGroup;
                    const isSelected = opt.key === reportType;
                    return (
                      <React.Fragment key={opt.key}>
                        {showDivider && <div className="my-1 border-t border-slate-300 dark:border-[#21375C]" role="separator" />}
                        <button
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          data-report-type={opt.key}
                          onClick={() => {
                            setReportType(opt.key);
                            setPage(1);
                            setViewMode('unified_grid');
                            setIsReportDropdownOpen(false);
                          }}
                          className={`w-full text-start px-3 py-1.5 text-xs transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-[var(--tejarty-royal-700)] dark:bg-[#1659C8] text-white font-extrabold'
                              : 'text-slate-800 dark:text-[#DCE6F5] font-semibold hover:bg-[#EEF3FA] dark:hover:bg-[#1A3461]'
                          }`}
                        >
                          {t(opt.label, REPORT_TYPE_EN_LABELS[opt.key] || opt.label)}
                        </button>
                      </React.Fragment>
                    );
                  })}
                </div>,
                document.body
              )}
          </div>

          <button
            type="button"
            onClick={() => {
              setViewMode('unified_grid');
              loadReport();
            }}
            className="h-8 px-3.5 rounded bg-[var(--tejarty-royal-700)] hover:bg-[var(--tejarty-royal-600)] text-white font-black text-xs transition-colors cursor-pointer shrink-0"
          >
            {t('عرض التقرير', 'View Report')}
          </button>
        </div>
      </div>

      {/* Source Document Inspection Modal */}
      <SourceDocumentModal
        isOpen={sourceModalOpen}
        isLoading={sourceLoading}
        error={sourceError}
        data={sourceDoc}
        currency={currency}
        onClose={() => setSourceModalOpen(false)}
        onPrint={handlePrintSourceDoc}
      />

      {/* Print Preview Modal (A4 + 80mm + 58mm + PDF) */}
      <PrintDocumentModal
        isOpen={Boolean(printModalData)}
        onClose={() => setPrintModalData(null)}
        data={printModalData}
      />
    </div>
  );
};

  const labels: Record<string, [string, string]> = {
    sales_invoice: ['فاتورة بيع', 'Sales Invoice'],
    purchase_invoice: ['فاتورة شراء', 'Purchase Invoice'],
    sales_return: ['مرتجع بيع', 'Sales Return'],
    purchase_return: ['مرتجع شراء', 'Purchase Return'],
    sales_return_invoice: ['مستند مرتجع بيع', 'Sales Return Document'],
    purchase_return_invoice: ['مستند مرتجع شراء', 'Purchase Return Document'],
    damaged_voucher: ['بضاعة تالفة', 'Damaged Stock'],
    cash_payment: ['سند قبض / تحصيل', 'Cash Receipt / Collection'],
    cash_withdrawal: ['سند صرف', 'Cash Withdrawal'],
    expense: ['مصروف', 'Expense'],
    income: ['إيراد', 'Income'],
  };
  const label = labels[String(docType || '').toLowerCase()];
  return label ? t(label[0], label[1]) : (docType || '-');
}

const fmtNum = (v: number | null | undefined) => {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '0';
  return formatLocaleNumber(Number(v), { maximumFractionDigits: 3 });
};

function todayYmd(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDaysYmd(ymd: string, delta: number): string {
  const base = ymd ? new Date(`${ymd}T00:00:00`) : new Date();
  if (Number.isNaN(base.getTime())) return todayYmd();
  base.setDate(base.getDate() + delta);
  const y = base.getFullYear();
  const m = String(base.getMonth() + 1).padStart(2, '0');
  const day = String(base.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export const ReportsView: React.FC<ReportsViewProps> = ({ initialTab, initialProductId }) => {
  const { settings } = useData();
  const { currentUser, hasPermission } = useAuth();
  const { t, dir, isRtl, language } = usePreferences();
  const isRepRole = currentUser?.role === 'representative';
  const visibleColumns = useMemo(
    () =>
      isRepRole
        ? TABLE_COLUMNS.filter((c) => c.key !== 'profit' && c.key !== 'profitPercent' && c.key !== 'cashboxName')
        : TABLE_COLUMNS,
    [isRepRole]
  );
  const visibleColSpan = visibleColumns.length;
  const currency = t(settings.currency || 'ج.م');

  const [viewMode, setViewMode] = useState<'unified_grid' | 'item_lifecycle' | 'store_analytics'>(
    initialTab === 'item_movement' ? 'item_lifecycle' : initialTab === 'store_analytics' ? 'store_analytics' : 'unified_grid'
  );
  const [reportType, setReportType] = useState<ComprehensiveReportTypeKey>('sales_invoices');
  const [periodPreset, setPeriodPreset] = useState<'today' | 'this_month' | 'prev_month' | 'this_year' | 'prev_year' | 'all_time' | 'custom'>(
    initialTab === 'item_movement' ? 'all_time' : 'today'
  );
  const [dateFrom, setDateFrom] = useState<string>(() => (initialTab === 'item_movement' ? '' : todayYmd()));
  const [useDateTo, setUseDateTo] = useState<boolean>(() => initialTab !== 'item_movement');
  const [dateTo, setDateTo] = useState<string>(() => todayYmd());

  const [branchId, setBranchId] = useState('all');
  const [warehouseId, setWarehouseId] = useState('all');
  const [cashboxId, setCashboxId] = useState('all');
  const [productId, setProductId] = useState(initialProductId || 'all');
  const [class1, setClass1] = useState('all');
  const [class2, setClass2] = useState('all');
  const [productSearch, setProductSearch] = useState('');
  const [barcode, setBarcode] = useState('');
  const [partyKey, setPartyKey] = useState('all');
  const [movementType, setMovementType] = useState<ReportMovementTypeKey>('all');
  const [saleChannel, setSaleChannel] = useState<'all' | 'wholesale' | 'retail'>('all');
  const [employeeId, setEmployeeId] = useState('all');
  const [userId, setUserId] = useState('all');
  const [representativeId, setRepresentativeId] = useState('all');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [recordId, setRecordId] = useState('');
  const [search, setSearch] = useState('');
  const [inlineTableSearch, setInlineTableSearch] = useState('');

  const [debouncedTextFilters, setDebouncedTextFilters] = useState({
    search: '',
    productSearch: '',
    barcode: '',
    invoiceNumber: '',
    recordId: '',
  });
  const textDebounceTimerRef = useRef<number | null>(null);
  const requestSeqRef = useRef(0);

  const [sortCol, setSortCol] = useState<SortColumnKey | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const [reportData, setReportData] = useState<ComprehensiveReportResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [isReportDropdownOpen, setIsReportDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const reportDropdownBtnRef = useRef<HTMLButtonElement | null>(null);
  const reportDropdownPanelRef = useRef<HTMLDivElement | null>(null);
  const [reportDropdownPos, setReportDropdownPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxHeight: number;
  }>({ bottom: 60, left: 16, width: 288, maxHeight: 380 });

  const [sourceModalOpen, setSourceModalOpen] = useState(false);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [sourceDoc, setSourceDoc] = useState<ReportSourceDocumentResponse | null>(null);
  const [printModalData, setPrintModalData] = useState<PrintData | null>(null);
  const [exportScope, setExportScope] = useState<'filtered' | 'all'>('filtered');
  const REPORT_BATCH_SIZE = 30;
  const [page, setPage] = useState(1);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const reportScrollRef = useRef<HTMLDivElement | null>(null);
  const reportSentinelRef = useRef<HTMLDivElement | null>(null);
  const loadingMoreLockRef = useRef(false);

  useEffect(() => {
    if (initialProductId) {
      setProductId(initialProductId);
    }
    if (initialTab === 'item_movement') {
      setViewMode('item_lifecycle');
    } else {
      setViewMode('unified_grid');
      setReportType('sales_invoices');
    }
  }, [initialTab, initialProductId]);

  const updateReportDropdownPosition = useCallback(() => {
    const btn = reportDropdownBtnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 8;
    const width = Math.min(Math.max(rect.width, 288), vw - margin * 2);
    let left = isRtl ? rect.right - width : rect.left;
    if (left + width > vw - margin) left = vw - width - margin;
    if (left < margin) left = margin;

    const spaceAbove = rect.top - margin;
    const spaceBelow = vh - rect.bottom - margin;
    const openUpward = spaceAbove >= 220 || spaceAbove >= spaceBelow;
    const available = openUpward ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(180, Math.min(420, available - 8));

    if (openUpward) {
      setReportDropdownPos({
        bottom: vh - rect.top + 6,
        left,
        width,
        maxHeight,
      });
    } else {
      setReportDropdownPos({
        top: rect.bottom + 6,
        left,
        width,
        maxHeight,
      });
    }
  }, [isRtl]);

  useEffect(() => {
    if (!isReportDropdownOpen) return;
    updateReportDropdownPosition();
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        dropdownRef.current?.contains(target) ||
        reportDropdownPanelRef.current?.contains(target)
      ) {
        return;
      }
      setIsReportDropdownOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsReportDropdownOpen(false);
        reportDropdownBtnRef.current?.focus();
      }
    };
    const onReposition = () => updateReportDropdownPosition();
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [isReportDropdownOpen, updateReportDropdownPosition]);

  useEffect(() => {
    if (textDebounceTimerRef.current !== null) {
      window.clearTimeout(textDebounceTimerRef.current);
    }
    textDebounceTimerRef.current = window.setTimeout(() => {
      textDebounceTimerRef.current = null;
      setDebouncedTextFilters((prev) => {
        if (
          prev.search === search &&
          prev.productSearch === productSearch &&
          prev.barcode === barcode &&
          prev.invoiceNumber === invoiceNumber &&
          prev.recordId === recordId
        ) {
          return prev;
        }
        setPage(1);
        return { search, productSearch, barcode, invoiceNumber, recordId };
      });
    }, 320);
    return () => {
      if (textDebounceTimerRef.current !== null) {
        window.clearTimeout(textDebounceTimerRef.current);
        textDebounceTimerRef.current = null;
      }
    };
  }, [search, productSearch, barcode, invoiceNumber, recordId]);

  const loadReport = useCallback(
    async (
      overrideType?: ComprehensiveReportTypeKey,
      overrideText?: { search: string; productSearch: string; barcode: string; invoiceNumber: string; recordId: string },
      overridePage?: number
    ) => {
      const seq = ++requestSeqRef.current;
      const activeType = overrideType ?? reportType;
      const activeText = overrideText ?? debouncedTextFilters;
      const activePage = overridePage ?? page;
      const isAppending = activePage > 1;
      if (isAppending) {
        loadingMoreLockRef.current = true;
        setIsLoadingMore(true);
        setLoadMoreError(null);
      } else {
        loadingMoreLockRef.current = false;
        setIsLoading(true);
        setErrorMsg(null);
        setLoadMoreError(null);
      }
      try {
        const selectedCustomerId = partyKey.startsWith('customer:') ? partyKey.slice('customer:'.length) : undefined;
        const selectedSupplierId = partyKey.startsWith('supplier:') ? partyKey.slice('supplier:'.length) : undefined;
        const data = await fetchComprehensiveReport({
          reportType: activeType,
          dateFrom: dateFrom || undefined,
          dateTo: useDateTo && dateTo ? dateTo : undefined,
          branchId,
          warehouseId,
          cashboxId,
          productId,
          class1: class1 !== 'all' ? class1 : undefined,
          class2: class2 !== 'all' ? class2 : undefined,
          productSearch: activeText.productSearch.trim() || undefined,
          barcode: activeText.barcode.trim() || undefined,
          partyKey: partyKey !== 'all' ? partyKey : undefined,
          customerId: selectedCustomerId,
          supplierId: selectedSupplierId,
          movementType: movementType !== 'all' ? movementType : undefined,
          saleChannel: saleChannel !== 'all' ? saleChannel : undefined,
          employeeId,
          userId,
          representativeId,
          invoiceNumber: activeText.invoiceNumber.trim() || undefined,
          recordId: activeText.recordId.trim() || undefined,
          search: activeText.search.trim() || undefined,
          page: activePage,
          pageSize: REPORT_BATCH_SIZE,
        });
        if (seq !== requestSeqRef.current) return;
        if (isAppending) {
          setReportData((prev) => {
            if (!prev) return data;
            const prevMap = new Map(prev.sections.map((s) => [s.key, s]));
            const nextKeys = new Set<string>();
            const mergedSections = data.sections.map((nextSec) => {
              nextKeys.add(nextSec.key);
              const existingSec = prevMap.get(nextSec.key);
              if (!existingSec) return nextSec;
              return {
                ...nextSec,
                rows: mergeUniqueByKey(existingSec.rows, nextSec.rows, (r) => String(r.rowId)),
              };
            });
            for (const oldSec of prev.sections) {
              if (!nextKeys.has(oldSec.key)) mergedSections.push(oldSec);
            }
            return {
              ...data,
              sections: mergedSections,
            };
          });
        } else {
          setReportData(data);
        }
      } catch (err: any) {
        if (seq !== requestSeqRef.current) return;
        const msg = err?.message ? t(err.message) : t('تعذر تحميل بيانات التقرير', 'Unable to load report data');
        if (isAppending) setLoadMoreError(msg);
        else setErrorMsg(msg);
      } finally {
        if (seq === requestSeqRef.current) {
          loadingMoreLockRef.current = false;
          setIsLoading(false);
          setIsLoadingMore(false);
        }
      }
    },
    [
      reportType,
      dateFrom,
      useDateTo,
      dateTo,
      branchId,
      warehouseId,
      cashboxId,
      productId,
      class1,
      class2,
      partyKey,
      movementType,
      saleChannel,
      employeeId,
      userId,
      representativeId,
      debouncedTextFilters,
      page,
    ]
  );

  // Auto-load on mount and whenever reportType or core filters change
  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const hasMoreReportRows = Boolean(reportData?.pagination?.enabled && reportData.pagination.hasNextPage);

  // Automatic infinite scroll observer for server-side report batches
  useEffect(() => {
    if (viewMode !== 'unified_grid' || !hasMoreReportRows || isLoading || isLoadingMore || loadMoreError) return;
    const node = reportSentinelRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting) && !loadingMoreLockRef.current) {
          loadingMoreLockRef.current = true;
          setPage((p) => p + 1);
        }
      },
      {
        root: reportScrollRef.current || null,
        rootMargin: '320px 0px',
        threshold: 0,
      }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [viewMode, hasMoreReportRows, isLoading, isLoadingMore, loadMoreError, reportData?.pagination?.page]);

  const handleApplySearchSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (textDebounceTimerRef.current !== null) {
      window.clearTimeout(textDebounceTimerRef.current);
      textDebounceTimerRef.current = null;
    }
    const nextText = { search, productSearch, barcode, invoiceNumber, recordId };
    const textChanged =
      debouncedTextFilters.search !== nextText.search ||
      debouncedTextFilters.productSearch !== nextText.productSearch ||
      debouncedTextFilters.barcode !== nextText.barcode ||
      debouncedTextFilters.invoiceNumber !== nextText.invoiceNumber ||
      debouncedTextFilters.recordId !== nextText.recordId;
    if (textChanged || page !== 1) {
      setPage(1);
      setDebouncedTextFilters(nextText);
    } else {
      loadReport(undefined, nextText, 1);
    }
  };

  const applyPeriodPreset = (preset: typeof periodPreset) => {
    setPage(1);
    setPeriodPreset(preset);
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();
    const fmtD = (dt: Date) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;

    if (preset === 'today') {
      const t = todayYmd();
      setDateFrom(t);
      setUseDateTo(true);
      setDateTo(t);
    } else if (preset === 'this_month') {
      setDateFrom(fmtD(new Date(y, m, 1)));
      setUseDateTo(true);
      setDateTo(fmtD(new Date(y, m + 1, 0)));
    } else if (preset === 'prev_month') {
      setDateFrom(fmtD(new Date(y, m - 1, 1)));
      setUseDateTo(true);
      setDateTo(fmtD(new Date(y, m, 0)));
    } else if (preset === 'this_year') {
      setDateFrom(`${y}-01-01`);
      setUseDateTo(true);
      setDateTo(`${y}-12-31`);
    } else if (preset === 'prev_year') {
      setDateFrom(`${y - 1}-01-01`);
      setUseDateTo(true);
      setDateTo(`${y - 1}-12-31`);
    } else if (preset === 'all_time') {
      setDateFrom('');
      setUseDateTo(false);
    }
  };

  const handleResetFilters = () => {
    if (textDebounceTimerRef.current !== null) {
      window.clearTimeout(textDebounceTimerRef.current);
      textDebounceTimerRef.current = null;
    }
    setPage(1);
    setReportType('sales_invoices');
    const t = todayYmd();
    setPeriodPreset('today');
    setDateFrom(t);
    setUseDateTo(true);
    setDateTo(t);
    setBranchId('all');
    setWarehouseId('all');
    setCashboxId('all');
    setProductId('all');
    setClass1('all');
    setClass2('all');
    setProductSearch('');
    setBarcode('');
    setPartyKey('all');
    setMovementType('all');
    setEmployeeId('all');
    setUserId('all');
    setRepresentativeId('all');
    setInvoiceNumber('');
    setRecordId('');
    setSearch('');
    setDebouncedTextFilters({
      search: '',
      productSearch: '',
      barcode: '',
      invoiceNumber: '',
      recordId: '',
    });
    setInlineTableSearch('');
  };

  const handleInspectDocument = async (docType: string, docId: string) => {
    if (!docId || docType === 'product_aggregate') return;
    setSourceModalOpen(true);
    setSourceLoading(true);
    setSourceError(null);
    setSourceDoc(null);
    try {
      const res = await fetchReportSourceDocument(docType, docId);
      setSourceDoc(res);
    } catch (err: any) {
      setSourceError(err?.message ? t(err.message) : t('تعذر فتح تفاصيل المستند الأصلي', 'Unable to open source document details'));
    } finally {
      setSourceLoading(false);
    }
  };

  const handleSort = (col: SortColumnKey) => {
    if (sortCol === col) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortCol(col);
      setSortDir('desc');
    }
  };

  // Contextual visibility flags for top filters based on selected reportType
  const filterVisibility = useMemo(() => {
    const isSalesOnly = reportType.startsWith('sales');
    const isPurchaseOnly = reportType.startsWith('purchase');
    const isDamaged = reportType.startsWith('damaged');
    const isCashOnly = reportType.startsWith('cash_');
    const isCashCustomer = reportType === 'cash_payment_customer' || reportType === 'cash_withdrawal_customer';
    const isCashSupplier = reportType === 'cash_payment_supplier' || reportType === 'cash_withdrawal_supplier';
    const isCashEmployee = reportType === 'cash_payment_employee';

    const showCustomer = reportType === 'all' || isSalesOnly || isCashCustomer || reportType === 'cash_payment' || reportType === 'cash_withdrawal';
    const showSupplier = !isRepRole
      ? (reportType === 'all' || isPurchaseOnly || isCashSupplier || reportType === 'cash_payment' || reportType === 'cash_withdrawal')
      : ((hasPermission('canCreatePurchase') || hasPermission('canManagePurchases')) && (reportType === 'all' || isPurchaseOnly));

    return {
      showWarehouse: !isCashOnly,
      showCashbox: !isDamaged && !isRepRole,
      showProductFilters: !isCashOnly,
      showCustomer,
      showSupplier,
      showParty: showCustomer || showSupplier,
      showMovementType: true,
      showSaleChannel: reportType === 'all' || isSalesOnly,
      showRepresentative: !isRepRole && (reportType === 'all' || isSalesOnly || isDamaged || (!isCashSupplier && !isCashEmployee)),
      showEmployee: !isRepRole,
      showUser: !isRepRole,
      showInvoiceNumber: !isCashEmployee,
      showRecordId: true,
    };
  }, [reportType, isRepRole, hasPermission]);

  // Apply optional inline search + sorting within each section
  const processedSections = useMemo(() => {
    const sections = reportData?.sections || [];
    const q = inlineTableSearch.trim().toLowerCase();

    return sections.map((sec) => {
      let rows = sec.rows;
      if (q) {
        rows = rows.filter((r) =>
          [
            r.operationLabel,
            r.movementOrRemaining,
            r.employeeName,
            r.userName,
            r.barcode,
            r.class1,
            r.class2,
            r.displayId,
            r.invoiceNumber,
            r.branchName,
            r.cashboxName,
            r.notes,
            r.actualDateTime,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .includes(q)
        );
      }

      if (sortCol) {
        rows = [...rows].sort((a, b) => {
          const av = sortCol === 'entryDate' ? formatEntryDateSlash(a.rawCreatedAt, a.businessDate) : a[sortCol];
          const bv = sortCol === 'entryDate' ? formatEntryDateSlash(b.rawCreatedAt, b.businessDate) : b[sortCol];
          let cmp = 0;
          if (typeof av === 'number' && typeof bv === 'number') {
            cmp = av - bv;
          } else {
            cmp = String(av ?? '').localeCompare(String(bv ?? ''), language);
          }
          return sortDir === 'asc' ? cmp : -cmp;
        });
      }

      const useServerTotals = Boolean(reportData?.pagination?.enabled && !q);
      if (useServerTotals) {
        return {
          ...sec,
          rows,
        };
      }

      const qtySum = rows.reduce((s, r) => s + Number(r.quantity || 0), 0);
      const priceSum = sec.isInvoiceLayout ? rows.reduce((s, r) => s + Number(r.priceOrTotal || 0), 0) : null;
      const valueSum = rows.reduce((s, r) => s + Number(r.valueOrPaid || 0), 0);
      const remSum = sec.isInvoiceLayout ? rows.reduce((s, r) => s + Number(r.movementOrRemaining || 0), 0) : null;
      const profitSum = rows.reduce((s, r) => s + Number(r.profit || 0), 0);
      const costSum = rows.reduce((s, r) => s + Number(r.costValue || 0), 0);
      const discSum = rows.reduce((s, r) => s + Number(r.discount || 0), 0);
      const profitPct = costSum > 0 ? Math.round((profitSum / costSum) * 1000) / 10 : profitSum > 0 ? 100 : profitSum < 0 ? -100 : 0;

      return {
        ...sec,
        rows,
        totals: {
          ...sec.totals,
          count: rows.length,
          quantity: qtySum,
          priceOrTotal: priceSum,
          valueOrPaid: valueSum,
          remaining: remSum,
          profit: profitSum,
          costValue: costSum,
          discount: discSum,
          profitPercent: profitPct,
        },
      };
    });
  }, [reportData?.sections, reportData?.pagination?.enabled, inlineTableSearch, sortCol, sortDir]);

  const activeReportOption =
    REPORT_TYPE_OPTIONS.find((opt) => opt.key === reportType) || REPORT_TYPE_OPTIONS[0];
  const getReportOptionLabel = useCallback(
    (opt: ComprehensiveReportOption) => t(opt.label, REPORT_TYPE_EN_LABELS[opt.key]),
    [t]
  );

  const handleExportExcel = async () => {
    const sourceReport =
      exportScope === 'all' && (inlineTableSearch || reportType !== 'all')
        ? await fetchComprehensiveReport({ reportType: 'all' })
        : null;
    const secsToExport = sourceReport ? sourceReport.sections : processedSections;
    const sumToExport = sourceReport ? sourceReport.summary : reportData?.summary;

    const headers = visibleColumns.map((c) => t(c.label, c.labelEn));
    const rows: Array<Array<string | number>> = [];

    // Header info rows for Excel clarity
    rows.push([
      resolveDisplayCompanyName(settings.companyName, language),
      `${t('نوع التقرير:', 'Report Type:')} ${sourceReport ? t('الكل (شامل)', 'All (Comprehensive)') : getReportOptionLabel(activeReportOption)}`,
      `${t('الفترة:', 'Period:')} ${dateFrom || t('البداية', 'Start')} ${t('إلى', 'to')} ${useDateTo ? dateTo : t('الآن', 'Now')}`,
      `${t('تاريخ الاستخراج:', 'Exported At:')} ${formatLocaleDateTime(new Date())}`,
    ]);

    for (const sec of secsToExport) {
      rows.push([`=== ${t(sec.title)} (${sec.rows.length}) ===`]);
      if (sec.isInvoiceLayout) {
        rows.push(['', '', '', t('اجمالى', 'Total'), t('مدفوع', 'Paid'), t('آجل', 'Credit')]);
      }
      for (const r of sec.rows) {
        const baseRow: Array<string | number> = [
          t(r.operationLabel),
          t(r.partyName || ''),
          formatReportMovementType(r.docType, t),
          r.quantity,
          t(r.unit),
          r.priceOrTotal,
          r.valueOrPaid,
          typeof r.movementOrRemaining === 'string' ? t(r.movementOrRemaining) : r.movementOrRemaining,
          r.employeeName,
          r.representativeName || '',
          r.warehouseName || '',
          r.userName || '',
          r.businessDate,
          r.actualDateTime,
          formatEntryDateSlash(r.rawCreatedAt, r.businessDate),
          ...(isRepRole ? [] : [r.profit]),
          r.barcode,
          r.displayId,
          r.invoiceNumber,
          t(r.branchName),
          ...(isRepRole ? [] : [t(r.cashboxName)]),
          r.notes,
          ...(isRepRole ? [] : [`${r.profitPercent}%`]),
          r.discount,
        ];
        rows.push(baseRow);
      }
      rows.push([
        t('الإجمالي', 'Total'),
        '',
        '',
        sec.totals.quantity,
        '',
        sec.totals.priceOrTotal ?? '',
        sec.totals.valueOrPaid,
        sec.totals.remaining ?? '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        ...(isRepRole ? [] : [sec.totals.profit]),
        '',
        '',
        '',
        '',
        ...(isRepRole ? [] : ['']),
        '',
        ...(isRepRole ? [] : [`${sec.totals.profitPercent}%`]),
        sec.totals.discount,
      ]);
    }

    if (sumToExport && !isRepRole) {
      rows.push([]);
      rows.push([
        t('ربح التقرير', 'Report Profit'),
        sumToExport.reportProfit,
        t('مرحّل من الأمس', 'Carried Forward'),
        sumToExport.carriedFromYesterday,
        t('رصيد التقرير', 'Report Balance'),
        sumToExport.reportBalance,
        t('رصيد اليوم', 'Today Balance'),
        sumToExport.drawerBalance,
      ]);
    }

    exportToExcel(`TEJARTY_STORE_${reportType}_${todayYmd()}`, headers, rows);
  };

  const handleExportPdf = async () => {
    const sourceReport =
      exportScope === 'all' && (inlineTableSearch || reportType !== 'all')
        ? await fetchComprehensiveReport({ reportType: 'all' })
        : null;
    const secsToExport = sourceReport ? sourceReport.sections : processedSections;
    const sumToExport = sourceReport ? sourceReport.summary : reportData?.summary;

    const headers = visibleColumns.map((c) => t(c.label, c.labelEn));
    const rows: Array<Array<string | number>> = [];
    for (const sec of secsToExport) {
      rows.push([
        `[ ${t(sec.title)} (${sec.totals.count}) ]`,
        fmtNum(sec.totals.quantity),
        '',
        sec.totals.priceOrTotal !== null ? fmtMoney(sec.totals.priceOrTotal) : '-',
        fmtMoney(sec.totals.valueOrPaid),
        sec.totals.remaining !== null ? fmtMoney(sec.totals.remaining) : '-',
        '',
        '',
        '',
        '',
        ...(isRepRole ? [] : [fmtMoney(sec.totals.profit)]),
        '',
        '',
        '',
        '',
        ...(isRepRole ? [] : ['']),
        '',
        ...(isRepRole ? [] : [`${sec.totals.profitPercent}%`]),
        fmtMoney(sec.totals.discount),
      ]);
      for (const r of sec.rows) {
        rows.push([
          t(r.operationLabel),
          fmtNum(r.quantity),
          t(r.unit),
          fmtMoney(r.priceOrTotal),
          fmtMoney(r.valueOrPaid),
          typeof r.movementOrRemaining === 'number' ? fmtMoney(r.movementOrRemaining) : t(String(r.movementOrRemaining)),
          r.employeeName,
          r.businessDate,
          r.actualDateTime,
          formatEntryDateSlash(r.rawCreatedAt, r.businessDate),
          ...(isRepRole ? [] : [fmtMoney(r.profit)]),
          r.barcode,
          r.displayId,
          r.invoiceNumber,
          t(r.branchName),
          ...(isRepRole ? [] : [t(r.cashboxName)]),
          r.notes,
          ...(isRepRole ? [] : [`${r.profitPercent}%`]),
          fmtMoney(r.discount),
        ]);
      }
    }

    exportTableToPdf(`${t('تقرير', 'Report')} ${sourceReport ? t('الكل (شامل)', 'All (Comprehensive)') : getReportOptionLabel(activeReportOption)}`, headers, rows, {
      printRole: isRepRole ? 'rep' : 'admin',
      docTypeCategory: 'all',
      companyName: resolveDisplayCompanyName(settings.companyName, language),
      subtitle: t('نظام التقارير الشامل والموحد', 'Unified Comprehensive Reporting System'),
      dateRangeText: `${t('من:', 'From:')} ${dateFrom || t('البداية', 'Start')} ${t('إلى:', 'To:')} ${useDateTo ? dateTo : t('الآن', 'Now')}`,
      summaryPairs: sumToExport && !isRepRole
        ? [
            { label: sumToExport.reportProfit < -0.005 ? t('خسارة التقرير', 'Report Loss') : t('ربح التقرير', 'Report Profit'), value: `${fmtMoney(sumToExport.reportProfit)} ${currency}`, highlight: true },
            { label: t('مرحّل من الأمس', 'Carried Forward'), value: `${fmtMoney(sumToExport.carriedFromYesterday)} ${currency}` },
            { label: t('رصيد التقرير', 'Report Balance'), value: `${fmtMoney(sumToExport.reportBalance)} ${currency}` },
            { label: t('رصيد اليوم', 'Today Balance'), value: `${fmtMoney(sumToExport.drawerBalance)} ${currency}` },
          ]
        : sumToExport
        ? [
            { label: t('صافي المبيعات', 'Net Sales'), value: `${fmtMoney(sumToExport.filteredSalesNet)} ${currency}`, highlight: true },
            { label: t('عدد الحركات', 'Transactions Count'), value: String(sumToExport.totalRows ?? 0) },
          ]
        : [],
    });
  };

  const handleOpenThermalOrA4Print = () => {
    const items = processedSections.flatMap((sec) =>
      sec.rows.map((r) => ({
        name: `[${t(sec.title)}] ${t(r.operationLabel)}`,
        unit: t(r.unit),
        quantity: r.quantity,
        price: r.priceOrTotal,
        discount: r.discount,
        total: r.valueOrPaid,
      }))
    );
    setPrintModalData({
      title: `${t('تقرير', 'Report')} ${getReportOptionLabel(activeReportOption)}`,
      docNumber: `RPT-${todayYmd().replace(/-/g, '')}`,
      docType: 'كشف حساب',
      date: `${dateFrom || t('البداية', 'Start')} → ${useDateTo ? dateTo : t('الآن', 'Now')}`,
      partyName: `${t('تقرير:', 'Report:')} ${getReportOptionLabel(activeReportOption)}`,
      items,
      grandTotal: isRepRole ? (reportData?.summary.filteredSalesNet ?? 0) : (reportData?.summary.reportBalance ?? 0),
      paidAmount: isRepRole ? undefined : (reportData?.summary.drawerBalance ?? 0),
      remainingAmount: isRepRole ? undefined : (reportData?.summary.reportProfit ?? 0),
      notes: isRepRole
        ? `${t('صافي المبيعات:', 'Net Sales:')} ${fmtMoney(reportData?.summary.filteredSalesNet)} ${currency} | ${t('عدد الحركات:', 'Transactions:')} ${formatLocaleNumber(reportData?.summary.totalRows ?? 0)}`
        : `${t('مرحل من الأمس:', 'Carried Forward:')} ${fmtMoney(reportData?.summary.carriedFromYesterday)} ${currency} | ${t('ربح التقرير:', 'Report Profit:')} ${fmtMoney(reportData?.summary.reportProfit)} ${currency}`,
      tableHeaders: [t('م', '#'), t('القسم / العملية', 'Section / Operation'), t('الوحدة', 'Unit'), t('الكمية', 'Qty'), t('السعر', 'Price'), t('الخصم', 'Discount'), t('القيمة', 'Value')],
    });
  };

  const handlePrintSourceDoc = (src: ReportSourceDocumentResponse) => {
    const d = src.document || {};
    setPrintModalData({
      title: src.title,
      docNumber: d.invoiceNumber || d.returnNumber || d.docNumber || d.transactionNumber || '-',
      docType:
        src.docType === 'sales_invoice'
          ? 'فاتورة مبيعات'
          : src.docType === 'purchase_invoice'
          ? 'فاتورة مشتريات'
          : src.docType === 'sales_return'
          ? 'مرتجع مبيعات'
          : src.docType === 'purchase_return'
          ? 'مرتجع مشتريات'
          : 'سند قبض',
      date: d.actualDateTime || d.date || todayYmd(),
      partyName: d.customerName || d.supplierName || d.partyName || d.relatedEntityName,
      warehouseName: d.warehouseName,
      representativeName: d.representativeName,
      items: Array.isArray(d.items)
        ? d.items.map((it: any) => ({
            name: it.productName,
            unit: it.unit,
            quantity: Number(it.quantity || 0),
            price: Number(it.unitPrice || it.unitCost || 0),
            discount: Number(it.discount || 0),
            total: Number(it.total || it.totalLoss || 0),
          }))
        : undefined,
      subtotal: d.subtotal,
      discountTotal: d.discountTotal,
      grandTotal: Number(d.grandTotal ?? d.amount ?? 0),
      paidAmount: d.paidAmount,
      remainingAmount: d.remainingAmount,
      notes: d.notes || d.description || d.reason,
      isDraft: Boolean(d.status && ['draft', 'pending', 'rejected'].includes(String(d.status).toLowerCase())),
    });
  };

  const canExport = hasPermission('canExport');
  const canPrint = hasPermission('canPrint');
  const filterOpts = reportData?.filterOptions;
  const summary = reportData?.summary;

  const branchOptions = useMemo<SearchableFilterOption[]>(
    () =>
      (filterOpts?.branches || []).map((b) => ({
        value: b.id,
        label: b.name,
        subtitle: b.code,
        searchText: `${b.id} ${b.code || ''}`,
      })),
    [filterOpts?.branches]
  );

  const warehouseOptions = useMemo<SearchableFilterOption[]>(
    () =>
      (filterOpts?.warehouses || []).map((w) => ({
        value: w.id,
        label: w.name,
        subtitle: w.code,
        searchText: `${w.id} ${w.code || ''}`,
      })),
    [filterOpts?.warehouses]
  );

  const cashboxOptions = useMemo<SearchableFilterOption[]>(
    () =>
      (filterOpts?.cashboxes || []).map((cb) => ({
        value: cb.id,
        label: cb.name,
        badge: cb.type === 'bank' ? t('بنك', 'Bank') : t('خزنة', 'Cashbox'),
        searchText: cb.id,
      })),
    [filterOpts?.cashboxes, t]
  );

  // Strict separation: Employee options contain HR employees only
  const employeeOptions = useMemo<SearchableFilterOption[]>(
    () =>
      (filterOpts?.employees || []).map((emp) => ({
        value: emp.id,
        label: emp.name,
        subtitle: emp.jobTitle || t('موظف', 'Employee'),
        badge: emp.userId ? t('مرتبط بمستخدم', 'Linked User') : t('موظف', 'Employee'),
        searchText: `${emp.id} ${emp.jobTitle || ''} ${emp.identityId || ''}`,
      })),
    [filterOpts?.employees, t]
  );

  // Strict separation: User options contain system user accounts only
  const userOptions = useMemo<SearchableFilterOption[]>(
    () =>
      (filterOpts?.users || []).map((u) => ({
        value: u.id,
        label: u.fullName,
        subtitle: `@${u.username}`,
        badge: t(u.role),
        searchText: `${u.id} ${u.username} ${u.role} ${u.identityId || ''}`,
      })),
    [filterOpts?.users, t]
  );

  const representativeOptions = useMemo<SearchableFilterOption[]>(
    () =>
      (filterOpts?.representatives || []).map((r) => ({
        value: r.id,
        label: r.name,
        badge: r.identityId ? t('مندوب', 'Rep') : undefined,
        searchText: `${r.id} ${r.identityId || ''}`,
      })),
    [filterOpts?.representatives, t]
  );

  // Unified grouped Customer / Supplier options ("العميل / المورد")
  const partyOptions = useMemo<SearchableFilterOption[]>(() => {
    const list: SearchableFilterOption[] = [];
    if (filterVisibility.showCustomer) {
      for (const c of filterOpts?.customers || []) {
        list.push({
          value: `customer:${c.id}`,
          label: c.name,
          subtitle: c.phone || undefined,
          badge: t('عميل', 'Customer'),
          groupLabel: t('العملاء', 'Customers'),
          searchText: `${c.id} ${c.phone || ''} عميل customer`,
        });
      }
    }
    if (filterVisibility.showSupplier) {
      for (const s of filterOpts?.suppliers || []) {
        list.push({
          value: `supplier:${s.id}`,
          label: s.name,
          subtitle: s.phone || undefined,
          badge: t('مورد', 'Supplier'),
          groupLabel: t('الموردون', 'Suppliers'),
          searchText: `${s.id} ${s.phone || ''} مورد supplier`,
        });
      }
    }
    return list;
  }, [filterOpts?.customers, filterOpts?.suppliers, filterVisibility.showCustomer, filterVisibility.showSupplier, t]);

  const productOptions = useMemo<SearchableFilterOption[]>(
    () =>
      (filterOpts?.products || []).map((p) => ({
        value: p.id,
        label: p.name,
        subtitle: [p.code ? `${t('كود:', 'Code:')} ${p.code}` : '', p.barcode ? `${t('باركود:', 'Barcode:')} ${p.barcode}` : '', p.category ? t(p.category) : '']
          .filter(Boolean)
          .join(' • '),
        badge: p.code || undefined,
        searchText: `${p.id} ${p.code || ''} ${p.barcode || ''} ${p.category || ''} ${p.class1 || ''} ${p.class2 || ''} ${p.size || ''} ${p.color || ''}`,
      })),
    [filterOpts?.products, t]
  );

  const class1Options = useMemo<SearchableFilterOption[]>(() => {
    const vals = new Set<string>();
    for (const p of filterOpts?.products || []) {
      const v = String(p.class1 || '').trim();
      if (v) vals.add(v);
    }
    if (class1 && class1 !== 'all') vals.add(class1);
    return Array.from(vals).sort((a, b) => a.localeCompare(b)).map((val) => ({ value: val, label: val }));
  }, [filterOpts?.products, class1]);

  const class2Options = useMemo<SearchableFilterOption[]>(() => {
    const vals = new Set<string>();
    for (const p of filterOpts?.products || []) {
      const v = String(p.class2 || '').trim();
      if (v) vals.add(v);
    }
    if (class2 && class2 !== 'all') vals.add(class2);
    return Array.from(vals).sort((a, b) => a.localeCompare(b)).map((val) => ({ value: val, label: val }));
  }, [filterOpts?.products, class2]);

  const movementTypeOptions = useMemo<SearchableFilterOption[]>(() => {
    const canViewPurchases = !isRepRole || hasPermission('canCreatePurchase') || hasPermission('canManagePurchases');
    const items: SearchableFilterOption[] = [
      { value: 'sales', label: t('مبيعات', 'Sales'), badge: t('بيع', 'Sale') },
      { value: 'sales_return', label: t('مرتجع بيع', 'Sales Return'), badge: t('مرتجع', 'Return') },
    ];
    if (canViewPurchases) {
      items.push(
        { value: 'purchase', label: t('مشتريات', 'Purchases'), badge: t('شراء', 'Buy') },
        { value: 'purchase_return', label: t('مرتجع شراء', 'Purchase Return'), badge: t('مرتجع', 'Return') }
      );
    }
    items.push(
      { value: 'damaged', label: t('تالف وهالك', 'Damaged & Waste'), badge: t('تالف', 'Damaged') },
      { value: 'cash_in', label: t('مقبوضات وسداد عملاء', 'Receipts & Customer Payments'), badge: t('وارد', 'In') },
      { value: 'cash_out', label: t('مدفوعات ومصروفات وسحب', 'Payments, Expenses & Withdrawals'), badge: t('صادر', 'Out') }
    );
    return items;
  }, [isRepRole, hasPermission, t]);

  return (
    <div className="flex-1 flex flex-col min-h-0 text-slate-900 dark:text-[#EEF4FC] select-none sm:select-text" dir={dir}>
      {/* Slim Top Mode + Quick Period Presets + Export Strip (Single Horizontal Row, No Offscreen Clipping) */}
      <div className="bg-[#EEF3FA] dark:bg-[#132544] border border-slate-300 dark:border-[#21375C] border-b-slate-300/80 rounded-t-md px-1.5 py-1 awlad-filter-row justify-between">
        <div className="flex flex-wrap items-center gap-1.5 flex-1 min-w-0">
          <button
            type="button"
            onClick={() => setViewMode('unified_grid')}
            className={`flex items-center gap-1 h-7 px-2 rounded-sm text-[11px] font-extrabold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              viewMode === 'unified_grid'
                ? 'bg-[var(--tejarty-royal-700)] dark:bg-[#1659C8] text-white'
                : 'bg-white dark:bg-[#0E1C36] text-slate-700 dark:text-[#DCE6F5] border border-slate-300 dark:border-[#2A436E] hover:bg-slate-100 dark:hover:bg-[#1A3461]'
            }`}
          >
            <Table2 className="w-3.5 h-3.5 shrink-0" />
            <span>{t('نظام التقارير التفصيلية الموحد', 'Unified Detailed Reports System')}</span>
          </button>

          <button
            type="button"
            onClick={() => setViewMode('item_lifecycle')}
            className={`flex items-center gap-1 h-7 px-2 rounded-sm text-[11px] font-extrabold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              viewMode === 'item_lifecycle'
                ? 'bg-[var(--tejarty-navy-900)] dark:bg-[#173C7E] text-white'
                : 'bg-white dark:bg-[#0E1C36] text-slate-700 dark:text-[#DCE6F5] border border-slate-300 dark:border-[#2A436E] hover:bg-slate-100 dark:hover:bg-[#1A3461]'
            }`}
          >
            <History className="w-3.5 h-3.5 shrink-0" />
            <span>{t('تاريخ الصنف والأرباح والخسائر', 'Item History & Profit/Loss')}</span>
          </button>

          <button
            type="button"
            onClick={() => setViewMode('store_analytics')}
            className={`flex items-center gap-1 h-7 px-2 rounded-sm text-[11px] font-extrabold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              viewMode === 'store_analytics'
                ? 'bg-emerald-700 dark:bg-emerald-600 text-white'
                : 'bg-white dark:bg-[#0E1C36] text-slate-700 dark:text-[#DCE6F5] border border-slate-300 dark:border-[#2A436E] hover:bg-slate-100 dark:hover:bg-[#1A3461]'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5 shrink-0" />
            <span>{t('تحليلات المتجر والعروض', 'Store & Offer Analytics')}</span>
          </button>

          <div className="hidden lg:block h-4 w-px bg-slate-300 dark:bg-[#2A436E] mx-0.5 shrink-0" />

          {/* Quick Period Presets */}
          <div className="tejarty-mobile-filter-strip flex-nowrap overflow-x-auto no-scrollbar md:flex-wrap md:overflow-visible items-center gap-1.5 text-[10.5px] min-w-0 w-full md:w-auto">
            {[
              { id: 'today', label: t('تقرير اليوم', "Today's Report") },
              { id: 'this_month', label: t('الشهر الحالي', 'This Month') },
              { id: 'prev_month', label: t('الشهر السابق', 'Last Month') },
              { id: 'this_year', label: t('السنة الحالية', 'This Year') },
              { id: 'prev_year', label: t('السنة السابقة', 'Last Year') },
              { id: 'all_time', label: t('كل الفترات', 'All Periods') },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPeriodPreset(p.id as any)}
                className={`h-7 px-1.5 rounded-sm font-bold border whitespace-nowrap transition-colors cursor-pointer ${
                  periodPreset === p.id
                    ? 'bg-[var(--tejarty-navy-900)] dark:bg-[#1659C8] text-white border-[var(--tejarty-navy-900)] dark:border-[#3B82F6]'
                    : 'bg-white dark:bg-[#0E1C36] text-slate-700 dark:text-[#DCE6F5] border-slate-300 dark:border-[#2A436E] hover:bg-[#DCE6F5] dark:hover:bg-[#1A3461]'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {/* Print & Export Strip */}
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-1 w-full sm:w-auto shrink-0">
          <select
            value={exportScope}
            onChange={(e) => setExportScope(e.target.value as 'filtered' | 'all')}
            aria-label={t('نطاق التصدير', 'Export Scope')}
            className="h-7 flex-1 sm:flex-initial min-w-[130px] sm:min-w-0 px-1.5 text-[10.5px] font-bold bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-sm text-slate-700 dark:text-[#EEF4FC] focus:border-[var(--tejarty-royal-700)] focus:outline-none"
          >
            <option value="filtered">{t('تصدير المعروض المفلتر', 'Export Filtered View')}</option>
            <option value="all">{t('تصدير كامل التقرير', 'Export Full Report')}</option>
          </select>

          {canPrint && (
            <>
              <button
                type="button"
                onClick={handleOpenThermalOrA4Print}
                className="flex items-center gap-1 h-7 px-2 rounded-sm bg-[var(--tejarty-silver-600)] hover:bg-slate-700 text-white text-[10.5px] font-bold cursor-pointer"
                title={t('طباعة A4 أو حراري 80/58 مم', 'Print A4 or Thermal 80/58mm')}
              >
                <Printer className="w-3 h-3" />
                <span>{t('طباعة', 'Print')}</span>
              </button>
              <button
                type="button"
                onClick={handleExportPdf}
                className="flex items-center gap-1 h-7 px-2 rounded-sm bg-[var(--tejarty-royal-700)] hover:bg-[var(--tejarty-royal-600)] text-white text-[10.5px] font-bold cursor-pointer"
              >
                <FileText className="w-3 h-3" />
                <span>PDF</span>
              </button>
            </>
          )}
          {canExport && (
            <button
              type="button"
              onClick={handleExportExcel}
              className="flex items-center gap-1 h-7 px-2 rounded-sm bg-[var(--tejarty-navy-900)] hover:bg-[var(--tejarty-navy-950)] text-white text-[10.5px] font-bold cursor-pointer"
            >
              <FileSpreadsheet className="w-3 h-3" />
              <span>Excel</span>
            </button>
          )}
        </div>
      </div>

      {/* Unified Single-Row Horizontal Filters Strip (All visible filters fit proportionally on screen with zero horizontal scroll clipping) */}
      <form
        onSubmit={handleApplySearchSubmit}
        aria-label={t('فلاتر البحث والتصفية للتقارير', 'Report Search & Filter Controls')}
        className="w-full bg-[#F8FAFC] dark:bg-[#0E1C36] border-x border-b border-slate-300 dark:border-[#21375C] px-1.5 py-1 text-xs"
      >
        <div className="awlad-filter-row" data-testid="reports-single-filter-row">
          {/* بحث عام */}
          <div className="relative w-full sm:w-auto sm:flex-[1.2] min-w-[140px] lg:min-w-[95px]">
            <Search className="w-3 h-3 text-slate-400 dark:text-[#8CA3C7] absolute start-1.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="rpt-filter-search"
              type="text"
              aria-label={t('بحث عام', 'Global Search')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('بحث عام...', 'Search...')}
              className="w-full h-7 bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md ps-6 pe-1.5 text-[11px] text-slate-900 dark:text-[#EEF4FC] placeholder:text-slate-400 dark:placeholder:text-[#8CA3C7] focus:border-[var(--tejarty-royal-700)] focus:outline-none"
            />
          </div>

          {/* زر بحث + إعادة ضبط */}
          <button
            type="submit"
            disabled={isLoading}
            className="h-7 px-2 rounded-md bg-[var(--tejarty-royal-700)] hover:bg-[var(--tejarty-royal-600)] disabled:opacity-60 text-white font-extrabold text-[11px] flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            <Search className="w-3 h-3 shrink-0" />
            <span>{t('بحث', 'Search')}</span>
          </button>

          <button
            type="button"
            onClick={handleResetFilters}
            className="h-7 px-1.5 rounded-md bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:text-rose-700 dark:hover:text-rose-300 hover:border-rose-300 text-slate-700 dark:text-[#DCE6F5] font-bold text-[11px] flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
            title={t('إعادة ضبط الفلاتر (الافتراضي: فواتير بيع)', 'Reset Filters (Default: Sales Invoices)')}
          >
            <RotateCcw className="w-3 h-3 shrink-0" />
            <span className="hidden xl:inline">{t('إعادة ضبط', 'Reset')}</span>
          </button>

          {/* من تاريخ */}
          <div className="h-7 flex items-center gap-0.5 bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1 shrink-0">
            <Calendar className="w-3 h-3 text-[var(--tejarty-royal-700)] dark:text-[#85B8FF] shrink-0" />
            <span className="text-[10px] font-bold text-slate-500 dark:text-[#8CA3C7] whitespace-nowrap">{t('من', 'From')}</span>
            <button
              type="button"
              onClick={() => {
                setPeriodPreset('custom');
                setPage(1);
                setDateFrom((prev) => addDaysYmd(prev || todayYmd(), -1));
              }}
              className="h-5 w-4 shrink-0 bg-slate-100 dark:bg-[#132544] rounded hover:bg-[#EEF3FA] dark:hover:bg-[#1A3461] text-slate-700 dark:text-[#DCE6F5] font-bold leading-none cursor-pointer"
              title={t('يوم سابق', 'Previous Day')}
              aria-label={t('يوم سابق', 'Previous Day')}
            >
              -
            </button>
            <input
              id="rpt-filter-date-from"
              type="date"
              aria-label={t('من تاريخ', 'From Date')}
              value={dateFrom}
              onChange={(e) => {
                setPeriodPreset('custom');
                setPage(1);
                setDateFrom(e.target.value);
              }}
              className="h-5 w-[98px] bg-transparent border-0 px-0 text-[10.5px] font-mono tabular-nums text-slate-800 dark:text-[#EEF4FC] focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                setPeriodPreset('custom');
                setPage(1);
                setDateFrom((prev) => addDaysYmd(prev || todayYmd(), 1));
              }}
              className="h-5 w-4 shrink-0 bg-slate-100 dark:bg-[#132544] rounded hover:bg-[#EEF3FA] dark:hover:bg-[#1A3461] text-slate-700 dark:text-[#DCE6F5] font-bold leading-none cursor-pointer"
              title={t('يوم تالٍ', 'Next Day')}
              aria-label={t('يوم تالٍ', 'Next Day')}
            >
              +
            </button>
          </div>

          {/* إلى تاريخ */}
          <div className="h-7 flex items-center gap-0.5 bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1 shrink-0">
            <label htmlFor="rpt-filter-use-date-to" className="flex items-center gap-0.5 text-[10px] font-bold text-slate-600 dark:text-[#A9BCD9] cursor-pointer whitespace-nowrap">
              <input
                id="rpt-filter-use-date-to"
                type="checkbox"
                checked={useDateTo}
                onChange={(e) => {
                  setPeriodPreset('custom');
                  setPage(1);
                  setUseDateTo(e.target.checked);
                }}
                className="accent-[var(--tejarty-royal-700)] w-3 h-3 shrink-0"
              />
              <span>{t('إلى', 'To')}</span>
            </label>
            <input
              id="rpt-filter-date-to"
              type="date"
              disabled={!useDateTo}
              value={dateTo}
              onChange={(e) => {
                setPeriodPreset('custom');
                setPage(1);
                setDateTo(e.target.value);
              }}
              aria-label={t('إلى تاريخ', 'To Date')}
              className="h-5 w-[98px] bg-transparent border-0 px-0 text-[10.5px] font-mono tabular-nums text-slate-800 dark:text-[#EEF4FC] disabled:opacity-45 focus:outline-none"
            />
          </div>

          {/* نوع التقرير ضمن نفس الصف الأفقي */}
          <select
            id="rpt-filter-report-type"
            aria-label={t('نوع التقرير', 'Report Type')}
            value={reportType}
            onChange={(e) => {
              setReportType(e.target.value as ComprehensiveReportTypeKey);
              setPage(1);
              setViewMode('unified_grid');
            }}
            className="h-7 w-full sm:w-auto sm:flex-[1.1] min-w-[145px] lg:min-w-[92px] bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1.5 text-[11px] font-extrabold text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC] focus:border-[var(--tejarty-royal-700)] focus:outline-none"
          >
            {REPORT_TYPE_OPTIONS.map((opt) => (
              <option key={opt.key} value={opt.key}>
                {opt.key === 'all' ? t('نوع التقرير: الكل', 'Report Type: All') : t(opt.label, REPORT_TYPE_EN_LABELS[opt.key] || opt.label)}
              </option>
            ))}
          </select>

          {filterVisibility.showSaleChannel && (
            <select
              id="rpt-filter-sale-channel"
              aria-label={t('قناة البيع', 'Sale Channel')}
              value={saleChannel}
              onChange={(e) => {
                setSaleChannel(e.target.value as 'all' | 'wholesale' | 'retail');
                setPage(1);
              }}
              className="h-7 w-full sm:w-auto min-w-[110px] bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1.5 text-[11px] font-extrabold text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC] focus:border-[var(--tejarty-royal-700)] focus:outline-none"
            >
              <option value="all">{t('القناة: الكل', 'Channel: All')}</option>
              <option value="wholesale">{t('جملة فقط', 'Wholesale Only')}</option>
              <option value="retail">{t('قطاعي فقط', 'Retail Only')}</option>
            </select>
          )}

          {/* الفرع */}
          <div className="w-full sm:w-auto sm:flex-1 min-w-[140px] lg:min-w-0">
            <SearchableFilterSelect
              id="rpt-filter-branch"
              inlinePrefix={t('الفرع', 'Branch')}
              value={branchId}
              onChange={(val) => {
                setBranchId(val);
                setPage(1);
              }}
              options={branchOptions}
              allOptionLabel={t('كل الفروع', 'All Branches')}
              allowClear
              buttonClassName="h-7 text-[11px]"
            />
          </div>

          {/* العميل / المورد */}
          {filterVisibility.showParty && (
            <div className="w-full sm:w-auto sm:flex-[1.15] min-w-[150px] lg:min-w-0">
              <SearchableFilterSelect
                id="rpt-filter-party"
                inlinePrefix={filterVisibility.showSupplier ? t('الطرف', 'Party') : t('العميل', 'Customer')}
                value={partyKey}
                onChange={(val) => {
                  setPartyKey(val);
                  setPage(1);
                }}
                options={partyOptions}
                allOptionLabel={t('كل العملاء والموردين', 'All Customers & Suppliers')}
                searchPlaceholder={t('ابحث باسم العميل أو المورد أو الهاتف...', 'Search by customer, supplier, or phone...')}
                allowClear
                minPanelWidth={280}
                buttonClassName="h-7 text-[11px]"
              />
            </div>
          )}

          {/* نوع الحركة */}
          {filterVisibility.showMovementType && (
            <div className="w-full sm:w-auto sm:flex-1 min-w-[140px] lg:min-w-0">
              <SearchableFilterSelect
                id="rpt-filter-movement-type"
                inlinePrefix={t('الحركة', 'Movement')}
                value={movementType}
                onChange={(val) => {
                  setMovementType((val as ReportMovementTypeKey) || 'all');
                  setPage(1);
                }}
                options={movementTypeOptions}
                allOptionLabel={t('كل الحركات', 'All Movements')}
                allowClear
                buttonClassName="h-7 text-[11px]"
              />
            </div>
          )}

          {filterVisibility.showWarehouse && (
            <div className="w-full sm:w-auto sm:flex-1 min-w-[140px] lg:min-w-0">
              <SearchableFilterSelect
                id="rpt-filter-warehouse"
                inlinePrefix={t('المخزن', 'Warehouse')}
                value={warehouseId}
                onChange={(val) => {
                  setWarehouseId(val);
                  setPage(1);
                }}
                options={warehouseOptions}
                allOptionLabel={t('كل المخازن', 'All Warehouses')}
                allowClear
                buttonClassName="h-7 text-[11px]"
              />
            </div>
          )}

          {filterVisibility.showCashbox && (
            <div className="w-full sm:w-auto sm:flex-1 min-w-[140px] lg:min-w-0">
              <SearchableFilterSelect
                id="rpt-filter-cashbox"
                inlinePrefix={t('الخزنة', 'Cashbox')}
                value={cashboxId}
                onChange={(val) => {
                  setCashboxId(val);
                  setPage(1);
                }}
                options={cashboxOptions}
                allOptionLabel={t('كل الخزائن', 'All Cashboxes')}
                allowClear
                buttonClassName="h-7 text-[11px]"
              />
            </div>
          )}

          {filterVisibility.showRepresentative && (
            <div className="w-full sm:w-auto sm:flex-1 min-w-[140px] lg:min-w-0">
              <SearchableFilterSelect
                id="rpt-filter-rep"
                inlinePrefix={t('المندوب', 'Rep')}
                value={representativeId}
                onChange={(val) => {
                  setRepresentativeId(val);
                  setPage(1);
                }}
                options={representativeOptions}
                allOptionLabel={t('كل المندوبين', 'All Representatives')}
                allowClear
                buttonClassName="h-7 text-[11px]"
              />
            </div>
          )}

          {filterVisibility.showEmployee && (
            <div className="w-full sm:w-auto sm:flex-1 min-w-[140px] lg:min-w-0">
              <SearchableFilterSelect
                id="rpt-filter-employee"
                inlinePrefix={t('الموظف', 'Employee')}
                value={employeeId}
                onChange={(val) => {
                  setEmployeeId(val);
                  setPage(1);
                }}
                options={employeeOptions}
                allOptionLabel={t('كل الموظفين', 'All Employees')}
                searchPlaceholder={t('بحث في الموظفين...', 'Search employees...')}
                allowClear
                buttonClassName="h-7 text-[11px]"
              />
            </div>
          )}

          {filterVisibility.showUser && (
            <div className="w-full sm:w-auto sm:flex-1 min-w-[140px] lg:min-w-0">
              <SearchableFilterSelect
                id="rpt-filter-user"
                inlinePrefix={t('المستخدم', 'User')}
                value={userId}
                onChange={(val) => {
                  setUserId(val);
                  setPage(1);
                }}
                options={userOptions}
                allOptionLabel={t('كل المستخدمين', 'All Users')}
                searchPlaceholder={t('بحث في حسابات المستخدمين...', 'Search user accounts...')}
                allowClear
                buttonClassName="h-7 text-[11px]"
              />
            </div>
          )}

          {filterVisibility.showProductFilters && (
            <>
              <div className="w-full sm:w-auto sm:flex-1 min-w-[145px] lg:min-w-0">
                <SearchableFilterSelect
                  id="rpt-filter-product"
                  inlinePrefix={t('الصنف', 'Product')}
                  value={productId}
                  onChange={(val) => {
                    setProductId(val);
                    setPage(1);
                  }}
                  options={productOptions}
                  allOptionLabel={t('كل الأصناف', 'All Products')}
                  searchPlaceholder={t('ابحث بالاسم أو الكود أو الباركود...', 'Search by name, code, or barcode...')}
                  allowClear
                  minPanelWidth={290}
                  buttonClassName="h-7 text-[11px]"
                />
              </div>

              {productId !== 'all' && viewMode === 'unified_grid' && (
                <button
                  type="button"
                  onClick={() => setViewMode('item_lifecycle')}
                  className="h-7 px-1.5 rounded-md border border-[#DCE6F5] bg-[#EEF3FA] text-[10.5px] font-bold text-[var(--tejarty-royal-700)] hover:bg-[#DCE6F5] whitespace-nowrap shrink-0 cursor-pointer"
                  title={t('عرض تاريخ وربح الصنف', 'View Item History & Profit')}
                >
                  {t('تاريخ الصنف', 'Item History')}
                </button>
              )}

              <input
                id="rpt-filter-product-search"
                type="text"
                aria-label={t('اسم الصنف', 'Product Name')}
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                placeholder={t('اسم الصنف...', 'Item...')}
                className="flex-[0.85] min-w-[60px] h-7 bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1.5 text-[11px] text-slate-900 dark:text-[#EEF4FC] placeholder:text-slate-400 focus:border-[var(--tejarty-royal-700)] focus:outline-none"
              />

              <input
                id="rpt-filter-barcode"
                type="text"
                aria-label={t('الباركود', 'Barcode')}
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                placeholder={t('الباركود...', 'Barcode...')}
                className="flex-[0.75] min-w-[55px] h-7 bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1.5 text-[11px] font-mono tabular-nums text-slate-900 dark:text-[#EEF4FC] placeholder:text-slate-400 focus:border-[var(--tejarty-royal-700)] focus:outline-none"
              />

              <div className="flex-1 min-w-0">
                <SearchableFilterSelect
                  id="rpt-filter-class1"
                  inlinePrefix={t('تصنيف 1', 'Class 1')}
                  value={class1}
                  onChange={(val) => {
                    setClass1(val);
                    setPage(1);
                  }}
                  options={class1Options}
                  allOptionLabel={t('كل تصنيف 1', 'All Class 1')}
                  allOptionValue="all"
                  allowClear
                  buttonClassName="h-7 text-[11px]"
                />
              </div>

              <div className="flex-1 min-w-0">
                <SearchableFilterSelect
                  id="rpt-filter-class2"
                  inlinePrefix={t('تصنيف 2', 'Class 2')}
                  value={class2}
                  onChange={(val) => {
                    setClass2(val);
                    setPage(1);
                  }}
                  options={class2Options}
                  allOptionLabel={t('كل تصنيف 2', 'All Class 2')}
                  allOptionValue="all"
                  allowClear
                  buttonClassName="h-7 text-[11px]"
                />
              </div>
            </>
          )}

          {filterVisibility.showInvoiceNumber && (
            <input
              id="rpt-filter-invoice-no"
              type="text"
              aria-label={t('رقم الفاتورة', 'Invoice No.')}
              value={invoiceNumber}
              onChange={(e) => setInvoiceNumber(e.target.value)}
              placeholder={t('رقم الفاتورة...', 'Inv #...')}
              className="flex-[0.8] min-w-[58px] h-7 bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1.5 text-[11px] font-mono tabular-nums text-slate-900 dark:text-[#EEF4FC] placeholder:text-slate-400 focus:border-[var(--tejarty-royal-700)] focus:outline-none"
            />
          )}

          {filterVisibility.showRecordId && (
            <input
              id="rpt-filter-record-id"
              type="text"
              aria-label={t('كود السجل', 'Record ID')}
              value={recordId}
              onChange={(e) => setRecordId(e.target.value)}
              placeholder={t('كود السجل...', 'ID...')}
              className="flex-[0.75] min-w-[52px] h-7 bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md px-1.5 text-[11px] font-mono tabular-nums text-slate-900 dark:text-[#EEF4FC] placeholder:text-slate-400 focus:border-[var(--tejarty-royal-700)] focus:outline-none"
            />
          )}
        </div>
      </form>

      {/* Error State */}
      {errorMsg && (
        <div className="mt-1 p-2 rounded-sm bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold">
          {errorMsg}
        </div>
      )}

      {/* MAIN CONTENT: Stretches via flex-1 to eliminate bottom viewport whitespace */}
      {viewMode === 'store_analytics' ? (
        <div className="mt-1.5 flex-1 flex flex-col min-h-0">
          <StoreAnalyticsPanel
            dateFrom={dateFrom || undefined}
            dateTo={useDateTo ? dateTo || undefined : undefined}
            allTime={periodPreset === 'all_time'}
            currency={currency}
          />
        </div>
      ) : viewMode === 'item_lifecycle' && reportData ? (
        <div className="mt-1.5 flex-1 flex flex-col min-h-0">
          <ItemLifecycleAndPnlPanel
            lifecycle={reportData.itemLifecycle}
            selectedPnl={reportData.itemPnl.selectedItem}
            pnlItems={reportData.itemPnl.items}
            portfolioTotals={reportData.itemPnl.portfolioTotals}
            currency={currency}
            onSelectProduct={(pid) => setProductId(pid)}
            onInspectDocument={handleInspectDocument}
          />
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-[260px] bg-white dark:bg-[#0E1C36] border border-t-0 border-slate-300 dark:border-[#21375C] rounded-b-lg overflow-hidden">
          {/* Unified Logo Navy Header Strip: عرض + in-table search */}
          <div className="bg-[var(--tejarty-navy-900)] text-white px-2.5 py-1.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 text-xs font-extrabold">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span className="truncate">{t('عرض', 'View')} — {t(activeReportOption.label, REPORT_TYPE_EN_LABELS[activeReportOption.key] || activeReportOption.label)}</span>
              <span className="bg-white/15 px-1.5 py-0.5 rounded font-mono text-[11px] tabular-nums shrink-0">
                {formatLocaleNumber(processedSections.reduce((s, sec) => s + sec.rows.length, 0))} {t('حركة', 'entries')}
              </span>
              {isLoading && <span className="text-[11px] opacity-90 shrink-0">{t('جاري التحديث...', 'Updating...')}</span>}
            </div>
            <div className="flex items-center gap-2 w-full sm:w-auto shrink-0">
              <input
                type="text"
                value={inlineTableSearch}
                onChange={(e) => setInlineTableSearch(e.target.value)}
                placeholder={t('تصفية سريعة داخل الجدول...', 'Quick filter in table...')}
                className="h-7 px-2 rounded-md bg-white dark:bg-[#10203D] text-slate-900 dark:text-[#EEF4FC] placeholder-slate-400 dark:placeholder-[#849BBF] border border-transparent dark:border-[#2A436E] text-[11px] font-normal w-full sm:w-44 shrink-0 focus:outline-none"
              />
            </div>
          </div>

          {/* Scrollable Compact Single-Row Table Container (vertical scroll with sticky column headers; zero artificial 1680px horizontal blowup) */}
          <div ref={reportScrollRef} className="flex-1 overflow-y-auto overflow-x-auto bg-white dark:bg-[#0E1C36]">
            <table className="w-full border-collapse text-[10.5px] awlad-tabular awlad-single-row-table">
              <thead className="sticky top-0 z-20 bg-[var(--tejarty-navy-950)] text-white border-b border-[var(--tejarty-blue-800)]">
                <tr>
                  {visibleColumns.map((col, idx) => (
                    <th
                      key={col.key}
                      onClick={() => handleSort(col.key)}
                      className={`px-1.5 py-1 border-e border-[var(--tejarty-blue-800)] font-extrabold whitespace-nowrap cursor-pointer hover:bg-[var(--tejarty-navy-900)] transition-colors ${
                        col.align === 'center' ? 'text-center' : 'text-start'
                      } ${idx === 0 ? `sticky ${isRtl ? 'right-0' : 'left-0'} z-30 bg-[var(--tejarty-navy-950)]` : ''}`}
                    >
                      <span className="inline-flex items-center gap-0.5">
                        <span>{t(col.label, col.labelEn)}</span>
                        <ArrowUpDown className={`w-2.5 h-2.5 ${sortCol === col.key ? 'text-blue-200' : 'text-blue-200/70'}`} />
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>

              <tbody>
                {processedSections.length === 0 && !isLoading && (
                  <tr>
                    <td colSpan={visibleColSpan} className="p-6 text-center text-slate-500 font-bold text-xs">
                      {t('لا توجد حركات مطابقة لمعايير البحث والتصفية الحالية.', 'No entries match the current search and filter criteria.')}
                    </td>
                  </tr>
                )}

                {processedSections.map((section) => {
                  const isSlate = section.theme === 'slate';
                  const headerBg = isSlate
                    ? 'bg-[var(--tejarty-silver-600)] text-white'
                    : 'bg-[var(--tejarty-royal-700)] text-white';

                  return (
                    <React.Fragment key={section.key}>
                      {/* Section Header Banner Row */}
                      <tr className={`${headerBg} font-extrabold text-xs`}>
                        <td colSpan={visibleColSpan} className="px-3 py-1.5 border-y border-slate-300">
                          <div className="flex items-center justify-between">
                            <span>{t(section.title)}</span>
                            <span className="text-[11px] opacity-90 font-mono">({formatLocaleNumber(section.rows.length)})</span>
                          </div>
                        </td>
                      </tr>

                      {/* Secondary Sub-header for Invoice Sections (اجمالى / مدفوع / آجل) */}
                      {section.isInvoiceLayout && (
                        <tr className="bg-[#EEF3FA] dark:bg-[#132544] text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC] font-bold text-[11px] border-b border-slate-300 dark:border-[#21375C]">
                          <td className={`sticky ${isRtl ? 'right-0' : 'left-0'} z-10 bg-[#EEF3FA] dark:bg-[#132544] px-2 py-1 border-e border-slate-300 dark:border-[#21375C]`} />
                          <td className="px-2 py-1 border-e border-slate-300 dark:border-[#21375C]" />
                          <td className="px-2 py-1 border-e border-slate-300 dark:border-[#21375C]" />
                          <td className="px-2 py-1 border-e border-slate-300 dark:border-[#21375C] text-center bg-[#DCE6F5] dark:bg-[#1A3461]">{t('اجمالى', 'Total')}</td>
                          <td className="px-2 py-1 border-e border-slate-300 dark:border-[#21375C] text-center bg-[#DCE6F5] dark:bg-[#1A3461]">{t('مدفوع', 'Paid')}</td>
                          <td className="px-2 py-1 border-e border-slate-300 dark:border-[#21375C] text-center bg-[#DCE6F5] dark:bg-[#1A3461]">{t('آجل', 'Credit')}</td>
                          <td colSpan={visibleColSpan - 6} className="px-2 py-1" />
                        </tr>
                      )}

                      {/* Data Rows */}
                      {section.rows.length === 0 ? (
                        <tr className="bg-slate-50 dark:bg-[#0E1C36] text-slate-400 dark:text-[#8DA2C5]">
                          <td colSpan={visibleColSpan} className="px-3 py-3 text-center text-xs">
                            {t(`لا توجد سجلات في قسم (${section.title}) ضمن هذه الفترة`, `No records in (${t(section.title)}) for this period`)}
                          </td>
                        </tr>
                      ) : (
                        section.rows.map((r) => {
                          const rowBg =
                            r.rowTone === 'invoice_blue'
                              ? 'bg-[#EEF3FA] hover:bg-[#DCE6F5] dark:bg-[#132544] dark:hover:bg-[#1A3461]'
                              : r.rowTone === 'warning_rose'
                              ? 'bg-[#fff5f6] hover:bg-[#ffe8eb] dark:bg-[#2A1420] dark:hover:bg-[#3A1C2B]'
                              : 'bg-white hover:bg-slate-50 dark:bg-[#0E1C36] dark:hover:bg-[#132544]';
                          const stickyCellBg =
                            r.rowTone === 'invoice_blue'
                              ? 'bg-[#EEF3FA] dark:bg-[#132544]'
                              : r.rowTone === 'warning_rose'
                              ? 'bg-[#fff5f6] dark:bg-[#2A1420]'
                              : 'bg-white dark:bg-[#0E1C36]';

                          const valueCellHighlight = section.cashHighlightCol
                            ? 'bg-[#EEF3FA] dark:bg-[#172E56] font-black text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC]'
                            : 'font-bold text-slate-900 dark:text-[#EEF4FC]';

                          return (
                            <tr
                              key={r.rowId}
                              onClick={() => handleInspectDocument(r.docType, r.docId)}
                              title={t('اضغط لعرض المستند الأصلي والتدقيق', 'Click to view original document & audit')}
                              className={`${rowBg} border-b border-slate-200 dark:border-[#21375C] transition-colors cursor-pointer`}
                            >
                              {/* 1. الصنف (مثبت أفقياً على الشاشات الصغيرة) */}
                              <td className={`sticky ${isRtl ? 'right-0' : 'left-0'} z-10 ${stickyCellBg} px-1.5 py-1 border-e border-slate-200 dark:border-[#21375C] font-bold text-slate-900 dark:text-[#EEF4FC] whitespace-nowrap`}>
                                <span className="inline-flex items-center gap-1">
                                  <Receipt className="w-3 h-3 text-[var(--tejarty-silver-600)] shrink-0" />
                                  <span>{t(r.operationLabel)}</span>
                                </span>
                              </td>
                              {/* 2. العميل / المورد */}
                              <td className="px-1.5 py-1 border-e border-slate-200 dark:border-[#21375C] whitespace-nowrap text-slate-700 dark:text-[#CBD9EE]">
                                {r.partyName || '-'}
                              </td>
                              {/* 3. نوع الحركة */}
                              <td className="px-1.5 py-1 border-e border-slate-200 dark:border-[#21375C] whitespace-nowrap text-slate-700 dark:text-[#CBD9EE]">
                                {formatReportMovementType(r.docType, t)}
                              </td>
                              {/* 4. الكمية */}
                              <td className="px-1.5 py-1 border-e border-slate-200 dark:border-[#21375C] text-center font-mono font-bold whitespace-nowrap">
                                {fmtNum(r.quantity)}
                              </td>
                              {/* 3. الوحدة */}
                              <td className="px-1.5 py-1 border-e border-slate-200 dark:border-[#21375C] text-center whitespace-nowrap">
                                {r.unit ? t(r.unit) : ''}
                              </td>
                              {/* 4. السعر / اجمالى */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center font-mono whitespace-nowrap">
                                {fmtMoney(r.priceOrTotal)}
                              </td>
                              {/* 5. القيمة / مدفوع */}
                              <td className={`px-1.5 py-1 border-e border-slate-200 text-center font-mono whitespace-nowrap ${valueCellHighlight}`}>
                                {fmtMoney(r.valueOrPaid)}
                              </td>
                              {/* 6. الحركة / آجل */}
                              <td className="px-1.5 py-1 border-e border-slate-200 whitespace-nowrap text-slate-700">
                                {typeof r.movementOrRemaining === 'number'
                                  ? fmtMoney(r.movementOrRemaining)
                                  : typeof r.movementOrRemaining === 'string'
                                  ? t(r.movementOrRemaining)
                                  : r.movementOrRemaining}
                              </td>
                              {/* 7. الموظف */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center whitespace-nowrap">
                                {r.employeeName || '-'}
                              </td>
                              {/* 8. المندوب */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center whitespace-nowrap">
                                {r.representativeName || '-'}
                              </td>
                              {/* 9. المخزن */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center whitespace-nowrap">
                                {r.warehouseName || '-'}
                              </td>
                              {/* 10. اسم المستخدم */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center whitespace-nowrap">
                                {r.userName || '-'}
                              </td>
                              {/* 11. اليومية */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center font-mono whitespace-nowrap">
                                {r.businessDate}
                              </td>
                              {/* 9. التاريخ الفعلي */}
                              <td className="px-1.5 py-1 border-e border-slate-200 dark:border-[#21375C] text-center font-mono text-[10.5px] whitespace-nowrap text-slate-700 dark:text-[#CBD9EE]">
                                {r.actualDateTime}
                              </td>
                              {/* 10. التاريخ */}
                              <td className="px-1.5 py-1 border-e border-slate-200 dark:border-[#21375C] text-center font-mono text-[10.5px] whitespace-nowrap text-slate-700 dark:text-[#CBD9EE]">
                                {formatEntryDateSlash(r.rawCreatedAt, r.businessDate)}
                              </td>
                              {/* 11. الربح */}
                              {!isRepRole && (
                                <td
                                  className={`px-1.5 py-1 border-e border-slate-200 text-center font-mono font-bold whitespace-nowrap ${
                                    r.profit > 0
                                      ? 'text-emerald-700'
                                      : r.profit < 0
                                      ? 'text-rose-700'
                                      : 'text-slate-500'
                                  }`}
                                >
                                  {fmtMoney(r.profit)}
                                </td>
                              )}
                              {/* 12. الباركود */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center font-mono whitespace-nowrap text-slate-600">
                                {r.barcode || '-'}
                              </td>
                              {/* 13. ID */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center font-mono whitespace-nowrap text-slate-600">
                                {r.displayId}
                              </td>
                              {/* 14. رقم الفاتورة */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center font-mono font-bold text-[var(--tejarty-royal-700)] whitespace-nowrap">
                                {r.invoiceNumber || '-'}
                              </td>
                              {/* 15. الفرع */}
                              <td className="px-1.5 py-1 border-e border-slate-200 text-center whitespace-nowrap">
                                {r.branchName ? t(r.branchName) : '-'}
                              </td>
                              {/* 16. الخزنة */}
                              {!isRepRole && (
                                <td className="px-1.5 py-1 border-e border-slate-200 text-center whitespace-nowrap">
                                  {r.cashboxName ? t(r.cashboxName) : '-'}
                                </td>
                              )}
                              {/* 17. ملاحظات */}
                              <td className="px-1.5 py-1 border-e border-slate-200 whitespace-nowrap text-slate-600">
                                {r.notes ? t(r.notes) : ''}
                              </td>
                              {/* 18. نسبة الربح */}
                              {!isRepRole && (
                                <td className="px-1.5 py-1 border-e border-slate-200 text-center font-mono whitespace-nowrap font-bold text-slate-700">
                                  {r.profitPercent !== 0 ? `(${r.profitPercent}%)` : '(0%)'}
                                </td>
                              )}
                              {/* 19. الخصم */}
                              <td className="px-1.5 py-1 text-center font-mono whitespace-nowrap text-amber-800">
                                {r.discount ? fmtMoney(r.discount) : '0'}
                              </td>
                            </tr>
                          );
                        })
                      )}

                      {/* Section Total Row (الإجمالي) */}
                      <tr className="bg-[#EEF3FA] dark:bg-[#132544] border-y-2 border-slate-300 dark:border-[#2A436E] font-black text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC]">
                        <td className={`sticky ${isRtl ? 'right-0' : 'left-0'} z-10 bg-[#EEF3FA] dark:bg-[#132544] px-1.5 py-1 border-e border-slate-300 dark:border-[#2A436E]`}>
                          {t('الإجمالي', 'Total')} ({formatLocaleNumber(section.totals.count)})
                        </td>
                        <td className="px-1.5 py-1 border-e border-slate-300 dark:border-[#2A436E]" />
                        <td className="px-1.5 py-1 border-e border-slate-300 dark:border-[#2A436E]" />
                        <td className="px-1.5 py-1 border-e border-slate-300 dark:border-[#2A436E] text-center font-mono">{fmtNum(section.totals.quantity)}</td>
                        <td className="px-1.5 py-1 border-e border-slate-300 dark:border-[#2A436E]" />
                        <td className="px-1.5 py-1 border-e border-slate-300 dark:border-[#2A436E] text-center font-mono">
                          {section.totals.priceOrTotal !== null ? fmtMoney(section.totals.priceOrTotal) : ''}
                        </td>
                        <td className="px-1.5 py-1 border-e border-slate-300 dark:border-[#2A436E] text-center font-mono bg-[#DCE6F5] dark:bg-[#1A3461] text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC]">
                          {fmtMoney(section.totals.valueOrPaid)}
                        </td>
                        <td className="px-1.5 py-1 border-e border-slate-300 text-center font-mono">
                          {section.totals.remaining !== null ? fmtMoney(section.totals.remaining) : ''}
                        </td>
                        <td colSpan={7} className="px-1.5 py-1 border-e border-slate-300" />
                        {!isRepRole && (
                          <td className={`px-1.5 py-1 border-e border-slate-300 text-center font-mono ${section.totals.profit >= 0 ? 'text-emerald-800' : 'text-rose-700'}`}>
                            {fmtMoney(section.totals.profit)}
                          </td>
                        )}
                        <td colSpan={isRepRole ? 5 : 6} className="px-1.5 py-1 border-e border-slate-300" />
                        {!isRepRole && (
                          <td className="px-1.5 py-1 border-e border-slate-300 text-center font-mono">({section.totals.profitPercent}%)</td>
                        )}
                        <td className="px-1.5 py-1 text-center font-mono">{fmtMoney(section.totals.discount)}</td>
                      </tr>
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
            <InfiniteScrollSentinel
              sentinelRef={reportSentinelRef}
              hasMore={hasMoreReportRows}
              isLoadingMore={isLoadingMore}
              error={loadMoreError}
              loadedCount={reportData?.sections?.reduce((acc, s) => acc + (s.rows?.length || 0), 0) || 0}
              totalCount={reportData?.pagination?.totalRows || 0}
              showEndMessage={Boolean(reportData?.pagination?.totalRows)}
              onRetry={() => {
                setLoadMoreError(null);
                loadReport(undefined, undefined, (reportData?.pagination?.page || page) + 1);
              }}
            />
          </div>
        </div>
      )}

      {/* Quiet Loaded Records Counter (automatic infinite scroll — zero manual pagination controls) */}
      {viewMode === 'unified_grid' && (reportData?.summary?.totalRows || 0) > 0 && (
        <div className="mt-1.5 bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#21375C] rounded-md px-2.5 py-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-[#A9BCD9]">
          <span className="font-bold tabular-nums">
            {t('إجمالي السجلات:', 'Total Records:')}{' '}
            <strong className="font-mono text-slate-900 dark:text-[#F3F7FC]">
              {formatLocaleNumber(reportData?.pagination?.totalRows ?? reportData?.summary?.totalRows ?? 0)}
            </strong>
            {(() => {
              const loaded = (reportData?.sections || []).reduce((s, sec) => s + sec.rows.length, 0);
              const total = reportData?.pagination?.totalRows ?? reportData?.summary?.totalRows ?? loaded;
              return loaded < total ? (
                <span className="ms-1.5 text-slate-500 dark:text-[#95ACCE] font-mono">
                  ({t('معروض:', 'Loaded:')} {formatLocaleNumber(loaded)})
                </span>
              ) : null;
            })()}
          </span>
        </div>
      )}

      {/* COMPACT WHOLESALE vs RETAIL ACCOUNTING BREAKDOWN */}
      {filterVisibility.showSaleChannel && reportData?.channelBreakdown && (
        <div
          data-testid="reports-channel-breakdown"
          className="mt-1.5 grid grid-cols-1 md:grid-cols-3 gap-1.5"
        >
          {(
            [
              {
                key: 'wholesale' as const,
                label: t('مبيعات الجملة', 'Wholesale'),
                tone: 'border-blue-300/80 bg-blue-50/70 dark:bg-[#102446] dark:border-[#274A7E]',
                titleCls: 'text-[#011E58] dark:text-[#85B8FF]',
              },
              {
                key: 'retail' as const,
                label: t('مبيعات القطاعي', 'Retail'),
                tone: 'border-amber-300/80 bg-amber-50/70 dark:bg-[#2A2212] dark:border-[#6A5222]',
                titleCls: 'text-amber-900 dark:text-amber-300',
              },
              {
                key: 'combined' as const,
                label: t('الإجمالي للجملة والقطاعي', 'Wholesale & Retail Total'),
                tone: 'border-emerald-300/80 bg-emerald-50/70 dark:bg-[#0E2924] dark:border-[#1E5C4E]',
                titleCls: 'text-emerald-900 dark:text-emerald-300',
              },
            ] as const
          ).map((ch) => {
            const m = reportData.channelBreakdown![ch.key];
            const isSelected =
              (ch.key === 'combined' && saleChannel === 'all') || saleChannel === ch.key;
            return (
              <button
                key={ch.key}
                type="button"
                data-testid={`channel-card-${ch.key}`}
                onClick={() => {
                  setSaleChannel(ch.key === 'combined' ? 'all' : ch.key);
                  setPage(1);
                }}
                className={`text-start rounded-md border px-2.5 py-1.5 transition cursor-pointer ${ch.tone} ${
                  isSelected ? 'ring-2 ring-[var(--tejarty-royal-700)]/40' : 'hover:opacity-95'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-0.5">
                  <span className={`text-[11px] font-black ${ch.titleCls}`}>{ch.label}</span>
                  <span className="text-[10px] font-mono font-bold text-slate-600 dark:text-slate-300 tabular-nums">
                    {formatLocaleNumber(m.invoicesCount)} {t('ف', 'inv')} / {formatLocaleNumber(m.returnsCount)} {t('م', 'ret')}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-2 gap-y-0.5 text-[10px]">
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">{t('الصافي:', 'Net:')} </span>
                    <strong className="font-mono tabular-nums text-slate-900 dark:text-white">{fmtMoney(m.netSales)}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">{t('مرتجعات:', 'Ret:')} </span>
                    <strong className="font-mono tabular-nums text-rose-700 dark:text-rose-300">{fmtMoney(m.returnsTotal)}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">{t('خصومات:', 'Disc:')} </span>
                    <strong className="font-mono tabular-nums text-slate-700 dark:text-slate-200">{fmtMoney(m.discounts)}</strong>
                  </div>
                  {!isRepRole && (
                    <>
                      <div>
                        <span className="text-slate-500 dark:text-slate-400">{t('التكلفة:', 'Cost:')} </span>
                        <strong className="font-mono tabular-nums text-slate-800 dark:text-slate-200">{fmtMoney(m.netCogs)}</strong>
                      </div>
                      <div className="col-span-2 sm:col-span-2">
                        <span className="text-slate-500 dark:text-slate-400">{m.netProfit < -0.005 ? t('الخسارة:', 'Loss:') : t('الربح:', 'Profit:')} </span>
                        <strong className={`font-mono tabular-nums ${m.netProfit >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                          {fmtMoney(m.netProfit)} ({m.profitMarginPct}%)
                        </strong>
                      </div>
                    </>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* FIXED BOTTOM BAR: Cashbox Balances + Report Selector («نوع التقرير») + عرض التقرير */}
      <div className="mt-1.5 bg-[#EEF3FA] dark:bg-[#132544] border border-slate-300 dark:border-[#21375C] rounded-md p-1.5 flex flex-wrap items-center justify-between gap-2">
        {/* 4 Summary Boxes */}
        {!isRepRole ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 flex-1 min-w-0 sm:min-w-[280px]">
            <div className="bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#21375C] rounded px-2.5 py-1 text-center">
              <span className="block text-[10px] font-bold text-slate-600 dark:text-[#97AECE]">{(summary?.reportProfit ?? 0) < -0.005 ? t('خسارة التقرير', 'Report Loss') : t('ربح التقرير', 'Report Profit')}</span>
              <strong className={`text-xs sm:text-sm font-black font-mono tabular-nums ${(summary?.reportProfit ?? 0) >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                {fmtMoney(summary?.reportProfit)}
                <span className="text-[10px] text-slate-500 dark:text-[#97AECE] ms-1">({summary?.reportProfitPercent ?? 0}%)</span>
              </strong>
            </div>

            <div className="bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#21375C] rounded px-2.5 py-1 text-center">
              <span className="block text-[10px] font-bold text-slate-600 dark:text-[#97AECE]">{t('مرحّل من الأمس', 'Carried Over')}</span>
              <strong className="text-xs sm:text-sm font-black font-mono text-[var(--tejarty-navy-900)] dark:text-[#85B8FF] tabular-nums">
                {fmtMoney(summary?.carriedFromYesterday)}
              </strong>
            </div>

            <div className="bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#21375C] rounded px-2.5 py-1 text-center">
              <span className="block text-[10px] font-bold text-slate-600 dark:text-[#97AECE]">{(summary?.reportBalance ?? 0) < -0.005 ? t('عجز التقرير', 'Report Deficit') : t('رصيد التقرير', 'Report Balance')}</span>
              <strong className={`text-xs sm:text-sm font-black font-mono tabular-nums ${(summary?.reportBalance ?? 0) >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                {fmtMoney(summary?.reportBalance)}
              </strong>
            </div>

            <div className="bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#21375C] rounded px-2.5 py-1 text-center">
              <span className="block text-[10px] font-bold text-slate-600 dark:text-[#97AECE]">{t('رصيد اليوم', 'Today Balance')}</span>
              <strong className="text-xs sm:text-sm font-black font-mono text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC] tabular-nums">
                {fmtMoney(summary?.drawerBalance)}
              </strong>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-1.5 flex-1 min-w-0 sm:min-w-[240px]">
            <div className="bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#21375C] rounded px-2.5 py-1 text-center">
              <span className="block text-[10px] font-bold text-slate-600 dark:text-[#97AECE]">{t('صافي المبيعات', 'Net Sales')}</span>
              <strong className="text-xs sm:text-sm font-black font-mono text-[var(--tejarty-royal-700)] dark:text-[#85B8FF] tabular-nums">
                {fmtMoney(summary?.filteredSalesNet)}
              </strong>
            </div>
            <div className="bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#21375C] rounded px-2.5 py-1 text-center">
              <span className="block text-[10px] font-bold text-slate-600 dark:text-[#97AECE]">{t('عدد الحركات', 'Entries Count')}</span>
              <strong className="text-xs sm:text-sm font-black font-mono text-[var(--tejarty-navy-900)] dark:text-[#EEF4FC] tabular-nums">
                {formatLocaleNumber(summary?.totalRows ?? 0)}
              </strong>
            </div>
          </div>
        )}

        {/* Single Unified Dropdown «نوع التقرير» + عرض التقرير */}
        <div className="flex items-center gap-1.5 flex-wrap w-full sm:w-auto">
          <div className="flex items-center gap-1.5 relative flex-1 min-w-0 sm:flex-initial" ref={dropdownRef}>
            <span className="text-xs font-extrabold text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC] whitespace-nowrap">{t('نوع التقرير', 'Report Type')}</span>
            <button
              ref={reportDropdownBtnRef}
              type="button"
              onClick={() => setIsReportDropdownOpen((o) => !o)}
              aria-haspopup="listbox"
              aria-expanded={isReportDropdownOpen}
              className="h-8 min-w-0 flex-1 sm:min-w-[230px] bg-white dark:bg-[#10203D] border border-slate-400 dark:border-[#2A436E] rounded px-2.5 text-xs font-extrabold text-slate-900 dark:text-[#EEF4FC] flex items-center justify-between gap-2 hover:border-[var(--tejarty-royal-700)] cursor-pointer"
            >
              <span className="truncate">{t(activeReportOption.label, REPORT_TYPE_EN_LABELS[activeReportOption.key] || activeReportOption.label)}</span>
              {isReportDropdownOpen ? <ChevronUp className="w-4 h-4 text-slate-600 dark:text-[#97AECE] shrink-0" /> : <ChevronDown className="w-4 h-4 text-slate-600 dark:text-[#97AECE] shrink-0" />}
            </button>

            {isReportDropdownOpen &&
              typeof document !== 'undefined' &&
              ReactDOM.createPortal(
                <div
                  ref={reportDropdownPanelRef}
                  dir={dir}
                  role="listbox"
                  aria-label={t('نوع التقرير', 'Report Type')}
                  style={{
                    position: 'fixed',
                    top: reportDropdownPos.top,
                    bottom: reportDropdownPos.bottom,
                    left: reportDropdownPos.left,
                    width: reportDropdownPos.width,
                    maxHeight: reportDropdownPos.maxHeight,
                    zIndex: 95,
                  }}
                  className="overflow-y-auto bg-white dark:bg-[#0E1C36] border border-slate-400 dark:border-[#2A436E] rounded-lg shadow-2xl py-1 text-start"
                >
                  {REPORT_TYPE_OPTIONS.map((opt, idx) => {
                    const prevGroup = idx > 0 ? REPORT_TYPE_OPTIONS[idx - 1].group : opt.group;
                    const showDivider = idx > 0 && opt.group !== prevGroup;
                    const isSelected = opt.key === reportType;
                    return (
                      <React.Fragment key={opt.key}>
                        {showDivider && <div className="my-1 border-t border-slate-300 dark:border-[#21375C]" role="separator" />}
                        <button
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          data-report-type={opt.key}
                          onClick={() => {
                            setReportType(opt.key);
                            setPage(1);
                            setViewMode('unified_grid');
                            setIsReportDropdownOpen(false);
                          }}
                          className={`w-full text-start px-3 py-1.5 text-xs transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-[var(--tejarty-royal-700)] dark:bg-[#1659C8] text-white font-extrabold'
                              : 'text-slate-800 dark:text-[#DCE6F5] font-semibold hover:bg-[#EEF3FA] dark:hover:bg-[#1A3461]'
                          }`}
                        >
                          {t(opt.label, REPORT_TYPE_EN_LABELS[opt.key] || opt.label)}
                        </button>
                      </React.Fragment>
                    );
                  })}
                </div>,
                document.body
              )}
          </div>

          <button
            type="button"
            onClick={() => {
              setViewMode('unified_grid');
              loadReport();
            }}
            className="h-8 px-3.5 rounded bg-[var(--tejarty-royal-700)] hover:bg-[var(--tejarty-royal-600)] text-white font-black text-xs transition-colors cursor-pointer shrink-0"
          >
            {t('عرض التقرير', 'View Report')}
          </button>
        </div>
      </div>

      {/* Source Document Inspection Modal */}
      <SourceDocumentModal
        isOpen={sourceModalOpen}
        isLoading={sourceLoading}
        error={sourceError}
        data={sourceDoc}
        currency={currency}
        onClose={() => setSourceModalOpen(false)}
        onPrint={handlePrintSourceDoc}
      />

      {/* Print Preview Modal (A4 + 80mm + 58mm + PDF) */}
      <PrintDocumentModal
        isOpen={Boolean(printModalData)}
        onClose={() => setPrintModalData(null)}
        data={printModalData}
      />
    </div>
  );
};
