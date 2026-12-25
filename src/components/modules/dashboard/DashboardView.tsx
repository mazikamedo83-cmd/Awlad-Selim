import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownCircle,
  ArrowLeftRight,
  ArrowUpCircle,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Eye,
  EyeOff,
  FilePlus2,
  Inbox,
  PackagePlus,
  PackageX,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Settings2,
  ShoppingCart,
  Truck,
  UserPlus,
  XCircle,
} from 'lucide-react';
import { useData } from '../../../context/DataContext';
import { useAuth } from '../../../context/AuthContext';
import { useOptionalShortcuts } from '../../../context/ShortcutsContext';
import {
  DashboardBalanceSectionKey,
  MASKED_BALANCE_TEXT,
  usePreferences,
} from '../../../context/PreferencesContext';
import { NavItemKey } from '../../layout/Sidebar';
import { resolveDisplayCompanyName } from '../../../utils/branding';
import { UnifiedDataTable } from '../../common/UnifiedDataTable';
import { Modal } from '../../common/Modal';
import { PrintDocumentModal, PrintData } from '../../common/PrintDocument';
import { FontSizeControls } from '../../common/FontSizeControls';
import {
  CashOperationType,
  Cashbox,
  ReceiveFromRepsConfirmResponse,
  ReceiveFromRepsPreviewResponse,
  ReportChannelMetrics,
  SalesIndicatorVisibilityMode,
  UserPermissions,
} from '../../../types';
import { fetchComprehensiveReport } from '../../../services/api';
import {
  ChannelBreakdownBuckets,
  computeFallbackChannelBreakdown,
  hasActiveChannelSales,
  normalizeSalesIndicatorsSettings,
  resolveSalesIndicatorsVisibility,
} from '../../../utils/salesIndicators';
import {
  isMobileAppPlatform,
  isNativeCapacitor,
  isWindowsDesktopApp,
} from '../../../services/native';
import { formatLocaleDate, formatLocaleNumber } from '../../../i18n/translator';
import {
  buildRecentMovements,
  DashboardMovementFilter,
  getAllowedMovementFilters,
  UnifiedRecentMovementKind,
  UnifiedRecentMovementRow,
} from '../../../utils/recentTransactions';

interface DashboardViewProps {
  onNavigate: (page: NavItemKey) => void;
  onViewInvoice?: (invoiceId: string) => void;
  onOpenCashOp?: (mode: CashOperationType) => void;
  isMobileShell?: boolean;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  onNavigate,
  onOpenCashOp,
  isMobileShell = false,
}) => {
  const {
    invoices,
    invoiceReturns = [],
    stockMovements = [],
    products,
    customers,
    suppliers,
    cashboxes,
    repTransfers,
    expenseIncomes,
    settings,
    pendingSendReceiveCount = 0,
    windowsIncomingFromRepsCount = 0,
    previewReceiveFromReps,
    confirmReceiveFromReps,
    saveSalesIndicatorsSettings,
    isSyncing,
  } = useData();
  const { currentUser, hasPermission } = useAuth();
  const shortcuts = useOptionalShortcuts();
  const {
    language,
    dir,
    t,
    isDashboardBalanceHidden,
    toggleDashboardBalanceSection,
    areAllDashboardBalancesHidden,
    areAnyDashboardBalancesHidden,
    toggleAllDashboardBalances,
    resetDashboardBalancesVisibility,
  } = usePreferences();

  const NavArrow = dir === 'ltr' ? ChevronRight : ChevronLeft;
  const currencyLabel = t(settings.currency, settings.currency === 'ج.م' ? 'EGP' : settings.currency);

  const [dateFilter, setDateFilter] = useState<'today' | 'yesterday' | '7days' | 'thisMonth' | 'prevMonth' | 'thisYear'>('thisMonth');

  const formatYMD = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  // Filter calculations based on date filter
  const dateRange = useMemo(() => {
    const now = new Date();
    let startDate = new Date();
    let endDate = new Date();

    if (dateFilter === 'today') {
      startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    } else if (dateFilter === 'yesterday') {
      startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 59, 59);
    } else if (dateFilter === '7days') {
      startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
    } else if (dateFilter === 'thisMonth') {
      startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    } else if (dateFilter === 'prevMonth') {
      startDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      endDate = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);
    } else if (dateFilter === 'thisYear') {
      startDate = new Date(now.getFullYear(), 0, 1);
    }

    return {
      startStr: formatYMD(startDate),
      endStr: formatYMD(endDate),
    };
  }, [dateFilter]);

  const todayStr = formatYMD(new Date());

  const isWithinPeriod = (dateStr?: string) => {
    if (!dateStr) return false;
    const day = dateStr.slice(0, 10);
    return day >= dateRange.startStr && day <= dateRange.endStr;
  };

  // Sales totals
  const confirmedSales = invoices.filter(i => i.type === 'sales' && i.status === 'confirmed');
  const periodSales = confirmedSales.filter(i => isWithinPeriod(i.date));
  const totalSales = periodSales.reduce((acc, i) => acc + i.grandTotal, 0);
  const todaySales = confirmedSales.filter(i => (i.date || '').slice(0, 10) === todayStr).reduce((acc, i) => acc + i.grandTotal, 0);

  // Purchases totals
  const confirmedPurchases = invoices.filter(i => i.type === 'purchase' && i.status === 'confirmed');
  const periodPurchases = confirmedPurchases.filter(i => isWithinPeriod(i.date));
  const totalPurchases = periodPurchases.reduce((acc, i) => acc + i.grandTotal, 0);
  const todayPurchases = confirmedPurchases.filter(i => (i.date || '').slice(0, 10) === todayStr).reduce((acc, i) => acc + i.grandTotal, 0);

  // Expenses & Income (within selected period)
  const periodExpensesIncome = expenseIncomes.filter(e => isWithinPeriod(e.date));
  const totalExpenses = periodExpensesIncome.filter(e => e.type === 'expense').reduce((acc, e) => acc + e.amount, 0);
  const totalIncome = periodExpensesIncome.filter(e => e.type === 'income').reduce((acc, e) => acc + e.amount, 0);

  // Real period profits (computed strictly from confirmed sales & item purchase cost without modifying DB/ledger state)
  const productMap = useMemo(() => {
    const map = new Map<string, (typeof products)[number]>();
    for (const p of products) map.set(p.id, p);
    return map;
  }, [products]);

  const { grossProfit, netProfit } = useMemo(() => {
    let totalGross = 0;
    for (const inv of periodSales) {
      let invCogs = 0;
      for (const it of inv.items || []) {
        const prod = productMap.get(it.productId);
        const uf = Number(it.unitFactor || 1);
        const baseQty = Number(it.quantity || 0) * uf;
        const costPerBase = Number(it.purchasePriceAtTime || 0) > 0
          ? Number(it.purchasePriceAtTime)
          : Number(prod?.purchasePrice || 0);
        invCogs += costPerBase * baseQty;
      }
      totalGross += Number(inv.grandTotal || 0) - invCogs;
    }
    const roundedGross = Math.round(totalGross * 100) / 100;
    const roundedNet = Math.round((roundedGross + totalIncome - totalExpenses) * 100) / 100;
    return { grossProfit: roundedGross, netProfit: roundedNet };
  }, [periodSales, productMap, totalIncome, totalExpenses]);

  // Real last-7-days chart aggregation from confirmed invoices
  const last7DaysChart = useMemo(() => {
    const dayNames = language === 'en'
      ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
      : ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
    const buckets: Array<{ day: string; dateStr: string; sales: number; purchases: number }> = [];
    const now = new Date();
    for (let offset = 6; offset >= 0; offset--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
      const dStr = formatYMD(d);
      const daySales = confirmedSales
        .filter(i => (i.date || '').slice(0, 10) === dStr)
        .reduce((sum, i) => sum + i.grandTotal, 0);
      const dayPurchases = confirmedPurchases
        .filter(i => (i.date || '').slice(0, 10) === dStr)
        .reduce((sum, i) => sum + i.grandTotal, 0);
      buckets.push({
        day: offset === 0 ? t('اليوم', 'Today') : dayNames[d.getDay()],
        dateStr: dStr,
        sales: daySales,
        purchases: dayPurchases,
      });
    }
    const maxVal = Math.max(1000, ...buckets.map(b => Math.max(b.sales, b.purchases)));
    return { buckets, maxVal };
  }, [confirmedSales, confirmedPurchases, language, t]);

  // Cashbox total
  const totalCashAndBanks = cashboxes.reduce((acc, c) => acc + (c.currentBalance ?? 0), 0);

  // Debts
  const customerDebtsTotal = customers.reduce((acc, c) => acc + (c.currentBalance > 0 ? c.currentBalance : 0), 0);
  const supplierDebtsTotal = suppliers.reduce((acc, s) => acc + (s.currentBalance > 0 ? s.currentBalance : 0), 0);

  // Inventory value & low stock alerts
  const inventoryValue = products.reduce((acc, prod) => {
    const totalQty = Object.values(prod.stockPerWarehouse || {}).reduce((q, v) => q + v, 0);
    return acc + (totalQty * prod.purchasePrice);
  }, 0);

  const lowStockProducts = products.filter(prod => {
    if (prod.status === 'archived') return false;
    const totalQty = Object.values(prod.stockPerWarehouse || {}).reduce((q, v) => q + v, 0);
    return totalQty <= prod.minStockLevel;
  });

  // Unified pending send/receive/transfer alerts count
  const pendingTransfers = repTransfers.filter(t => t.status === 'awaiting_receipt');
  const unifiedPendingAlertCount = Math.max(pendingSendReceiveCount, pendingTransfers.length);

  // Visibility flags per financial group
  const salesHidden = isDashboardBalanceHidden('sales');
  const purchasesHidden = isDashboardBalanceHidden('purchases');
  const cashboxesHidden = isDashboardBalanceHidden('cashboxes');
  const inventoryHidden = isDashboardBalanceHidden('inventory');
  const customerDebtsHidden = isDashboardBalanceHidden('customerDebts');
  const supplierDebtsHidden = isDashboardBalanceHidden('supplierDebts');
  const expensesHidden = isDashboardBalanceHidden('expenses');
  const incomeHidden = isDashboardBalanceHidden('income');
  const profitsHidden = isDashboardBalanceHidden('profits');
  const chartHidden = isDashboardBalanceHidden('chart');
  const cashboxesTableHidden = isDashboardBalanceHidden('cashboxesTable');
  const invoicesTableHidden = isDashboardBalanceHidden('invoicesTable');

  // --- Sales Channel Indicators (Wholesale / Retail / Combined) ---
  const isAdminUser = currentUser?.role === 'admin';
  const isRepRole = currentUser?.role === 'representative';
  const canFetchReportsForDashboard =
    isAdminUser || currentUser?.role === 'manager' || hasPermission('canViewReports');

  const savedSalesIndicators = useMemo(
    () => normalizeSalesIndicatorsSettings(settings?.extraSettings?.salesIndicators),
    [settings?.extraSettings?.salesIndicators]
  );

  // Signature of confirmed sales invoices & returns so channel breakdown refreshes immediately on create/cancel
  const confirmedSalesSig = useMemo(() => {
    let wsCount = 0;
    let rtCount = 0;
    let wsSum = 0;
    let rtSum = 0;
    for (const inv of invoices) {
      if (!inv || inv.type !== 'sales' || inv.status !== 'confirmed') continue;
      if (!isWithinPeriod(inv.date)) continue;
      if (inv.saleChannel === 'retail') {
        rtCount += 1;
        rtSum += Number(inv.grandTotal || 0);
      } else {
        wsCount += 1;
        wsSum += Number(inv.grandTotal || 0);
      }
    }
    let retCount = 0;
    let retSum = 0;
    for (const ret of invoiceReturns) {
      if (!ret || ret.type !== 'sales_return') continue;
      if (!isWithinPeriod(ret.date)) continue;
      retCount += 1;
      retSum += Number(ret.grandTotal || 0);
    }
    return `${dateRange.startStr}|${dateRange.endStr}|${wsCount}:${wsSum.toFixed(2)}|${rtCount}:${rtSum.toFixed(2)}|${retCount}:${retSum.toFixed(2)}`;
  }, [invoices, invoiceReturns, dateRange.startStr, dateRange.endStr]);

  const [reportChannelBreakdown, setReportChannelBreakdown] = useState<ChannelBreakdownBuckets | null>(null);
  const channelFetchSeqRef = useRef(0);

  useEffect(() => {
    if (!canFetchReportsForDashboard) {
      setReportChannelBreakdown(null);
      return;
    }
    const seq = ++channelFetchSeqRef.current;
    let cancelled = false;
    fetchComprehensiveReport({
      reportType: 'sales_items',
      dateFrom: dateRange.startStr,
      dateTo: dateRange.endStr,
      page: 1,
      pageSize: 1,
    })
      .then((res) => {
        if (cancelled || seq !== channelFetchSeqRef.current) return;
        if (res?.channelBreakdown) {
          setReportChannelBreakdown(res.channelBreakdown);
        }
      })
      .catch(() => {
        // Offline / transient failure gracefully keeps read-only invoice fallback
      });
    return () => {
      cancelled = true;
    };
  }, [canFetchReportsForDashboard, dateRange.startStr, dateRange.endStr, confirmedSalesSig]);

  const fallbackChannelBreakdown = useMemo(
    () =>
      computeFallbackChannelBreakdown(
        invoices,
        invoiceReturns,
        dateRange.startStr,
        dateRange.endStr
      ),
    [invoices, invoiceReturns, dateRange.startStr, dateRange.endStr]
  );

  // Use authoritative server report channelBreakdown whenever available; fallback only when offline/loading/no report perm
  const effectiveChannelBreakdown: ChannelBreakdownBuckets =
    reportChannelBreakdown || fallbackChannelBreakdown;

  const hasWholesaleActivity = hasActiveChannelSales(effectiveChannelBreakdown.wholesale);
  const hasRetailActivity = hasActiveChannelSales(effectiveChannelBreakdown.retail);

  const indicatorVisibility = useMemo(
    () =>
      resolveSalesIndicatorsVisibility({
        settings: savedSalesIndicators,
        hasWholesaleSales: hasWholesaleActivity,
        hasRetailSales: hasRetailActivity,
      }),
    [savedSalesIndicators, hasWholesaleActivity, hasRetailActivity]
  );

  const [isSalesIndicatorsModalOpen, setIsSalesIndicatorsModalOpen] = useState(false);
  const [draftRetailMode, setDraftRetailMode] = useState<SalesIndicatorVisibilityMode>(
    savedSalesIndicators.retailMode
  );
  const [draftCombinedMode, setDraftCombinedMode] = useState<SalesIndicatorVisibilityMode>(
    savedSalesIndicators.combinedMode
  );
  const [isSavingIndicators, setIsSavingIndicators] = useState(false);
  const [indicatorsSaveError, setIndicatorsSaveError] = useState<string | null>(null);

  const openSalesIndicatorsModal = () => {
    if (!isAdminUser) return;
    setDraftRetailMode(savedSalesIndicators.retailMode);
    setDraftCombinedMode(savedSalesIndicators.combinedMode);
    setIndicatorsSaveError(null);
    setIsSalesIndicatorsModalOpen(true);
  };

  const handleSaveSalesIndicators = async () => {
    if (!isAdminUser || isSavingIndicators) return;
    setIsSavingIndicators(true);
    setIndicatorsSaveError(null);
    try {
      const res = await saveSalesIndicatorsSettings({
        retailMode: draftRetailMode,
        combinedMode: draftCombinedMode,
      });
      if (res.success) {
        setIsSalesIndicatorsModalOpen(false);
      } else {
        setIndicatorsSaveError(
          res.error || t('تعذر حفظ إعدادات مؤشرات المبيعات', 'Could not save sales indicators settings')
        );
      }
    } finally {
      setIsSavingIndicators(false);
    }
  };

  const visibleSalesIndicatorCards: Array<{
    key: 'wholesale' | 'retail' | 'combined';
    label: string;
    metrics: ReportChannelMetrics;
    tone: string;
    titleCls: string;
  }> = useMemo(() => {
    const cards: Array<{
      key: 'wholesale' | 'retail' | 'combined';
      label: string;
      metrics: ReportChannelMetrics;
      tone: string;
      titleCls: string;
    }> = [];
    if (indicatorVisibility.showWholesale) {
      cards.push({
        key: 'wholesale',
        label: t('مبيعات الجملة', 'Wholesale Sales'),
        metrics: effectiveChannelBreakdown.wholesale,
        tone: 'border-blue-300/80 bg-blue-50/70 dark:bg-[#102446] dark:border-[#274A7E]',
        titleCls: 'text-[#011E58] dark:text-[#85B8FF]',
      });
    }
    if (indicatorVisibility.showRetail) {
      cards.push({
        key: 'retail',
        label: t('مبيعات القطاعي', 'Retail Sales'),
        metrics: effectiveChannelBreakdown.retail,
        tone: 'border-amber-300/80 bg-amber-50/70 dark:bg-[#2A2212] dark:border-[#6A5222]',
        titleCls: 'text-amber-900 dark:text-amber-300',
      });
    }
    if (indicatorVisibility.showCombined) {
      cards.push({
        key: 'combined',
        label: t('الإجمالي للجملة والقطاعي', 'Wholesale & Retail Total'),
        metrics: effectiveChannelBreakdown.combined,
        tone: 'border-emerald-300/80 bg-emerald-50/70 dark:bg-[#0E2924] dark:border-[#1E5C4E]',
        titleCls: 'text-emerald-900 dark:text-emerald-300',
      });
    }
    return cards;
  }, [indicatorVisibility, effectiveChannelBreakdown, language, t]);

  const renderCardEyeButton = (sectionKey: DashboardBalanceSectionKey, sectionLabel: string) => {
    const hidden = isDashboardBalanceHidden(sectionKey);
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          toggleDashboardBalanceSection(sectionKey);
        }}
        data-testid={`toggle-balance-${sectionKey}`}
        aria-pressed={hidden}
        aria-label={hidden ? `${t('إظهار', 'Show')} ${sectionLabel}` : `${t('إخفاء', 'Hide')} ${sectionLabel}`}
        title={hidden ? `${t('إظهار', 'Show')} ${sectionLabel}` : `${t('إخفاء', 'Hide')} ${sectionLabel}`}
        className={`h-6 w-6 rounded flex items-center justify-center border transition-colors cursor-pointer shrink-0 ${
          hidden
            ? 'bg-[#011E58] text-white border-[#003589] dark:bg-[#1659C8] dark:border-[#60A5FA]/50'
            : 'bg-[#EEF3FA] hover:bg-[#DCE6F5] text-[#011E58] border-[#DCE6F5] dark:bg-[#132544] dark:hover:bg-[#1A3461] dark:text-[#85B8FF] dark:border-[#2A436E]'
        }`}
      >
        {hidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
      </button>
    );
  };

  const checkPerm = (perm?: keyof UserPermissions | Array<keyof UserPermissions>) => {
    if (!perm) return true;
    if (currentUser?.role === 'admin') return true;
    if (Array.isArray(perm)) return perm.some((p) => hasPermission(p));
    return hasPermission(perm);
  };

  const movementPermissions = useMemo(
    () => ({
      canViewSales: checkPerm('canManageSales'),
      canViewPurchases: checkPerm(['canManagePurchases', 'canCreatePurchase']),
      canViewDamaged: checkPerm('canManageInventory'),
    }),
    [currentUser?.role, hasPermission]
  );

  const allowedMovementFilters = useMemo(
    () => getAllowedMovementFilters(movementPermissions),
    [movementPermissions]
  );

  const [recentMovementFilter, setRecentMovementFilter] = useState<DashboardMovementFilter>('all');
  const [selectedMovement, setSelectedMovement] = useState<UnifiedRecentMovementRow | null>(null);
  const [printModalData, setPrintModalData] = useState<PrintData | null>(null);

  // Windows Desktop Home-only "استلام من المندوبين" modal state (100% manual trigger, zero auto-receive)
  const [isReceiveRepsModalOpen, setIsReceiveRepsModalOpen] = useState(false);
  const [isLoadingReceiveRepsPreview, setIsLoadingReceiveRepsPreview] = useState(false);
  const [receiveRepsPreview, setReceiveRepsPreview] = useState<ReceiveFromRepsPreviewResponse | null>(null);
  const [receiveRepsPreviewError, setReceiveRepsPreviewError] = useState<string | null>(null);
  const [confirmPurchaseOnReceive, setConfirmPurchaseOnReceive] = useState(false);
  const [isConfirmingReceiveReps, setIsConfirmingReceiveReps] = useState(false);
  const [receiveRepsResult, setReceiveRepsResult] = useState<ReceiveFromRepsConfirmResponse | null>(null);
  const [receiveRepsActionError, setReceiveRepsActionError] = useState<string | null>(null);
  const receiveRepsConfirmLockRef = useRef(false);

  const canConfirmPurchasesOnReceive = checkPerm(['canManagePurchases', 'canApprove']);

  const isWindowsReceiveAllowed = useMemo(() => {
    if (isMobileShell) return false;
    if (isNativeCapacitor() || isMobileAppPlatform()) return false;
    const isDesktopPlatform =
      isWindowsDesktopApp() ||
      (typeof window !== 'undefined' &&
        window.innerWidth >= 768 &&
        !/android|iphone|ipad|ipod/i.test(typeof navigator !== 'undefined' ? navigator.userAgent || '' : ''));
    if (!isDesktopPlatform) return false;
    if (!currentUser || currentUser.role === 'representative' || currentUser.role === 'customer') {
      return false;
    }
    return Boolean(
      currentUser.role === 'admin' ||
        currentUser.role === 'manager' ||
        hasPermission('canReceive') ||
        hasPermission('canApprove') ||
        hasPermission('canManageSales') ||
        hasPermission('canManagePurchases') ||
        hasPermission('canManageTransfers')
    );
  }, [isMobileShell, currentUser, hasPermission]);

  const loadReceiveFromRepsPreview = async () => {
    setIsLoadingReceiveRepsPreview(true);
    setReceiveRepsPreviewError(null);
    try {
      const res = await previewReceiveFromReps();
      if (res.ok && res.preview) {
        setReceiveRepsPreview(res.preview);
      } else {
        setReceiveRepsPreviewError(
          res.error || t('تعذر تحميل قائمة العمليات الواردة من المندوبين', 'Failed to load incoming operations from reps')
        );
      }
    } finally {
      setIsLoadingReceiveRepsPreview(false);
    }
  };

  const handleOpenReceiveFromRepsModal = () => {
    setReceiveRepsResult(null);
    setReceiveRepsActionError(null);
    setConfirmPurchaseOnReceive(false);
    setIsReceiveRepsModalOpen(true);
    void loadReceiveFromRepsPreview();
  };

  const handleConfirmReceiveFromReps = async (retryOnlyFailed = false) => {
    if (receiveRepsConfirmLockRef.current || isConfirmingReceiveReps || isSyncing) return;
    receiveRepsConfirmLockRef.current = true;
    setIsConfirmingReceiveReps(true);
    setReceiveRepsActionError(null);

    try {
      const idempotencyKey = `RFR-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 8)}`;
      let payload: Parameters<typeof confirmReceiveFromReps>[0] = {
        idempotencyKey,
        confirmPurchaseOnReceive,
      };

      if (retryOnlyFailed && receiveRepsResult?.failedItems?.length) {
        const failedBatches = receiveRepsResult.failedItems
          .filter((f) => f.type === 'dispatch_batch')
          .map((f) => f.id);
        const failedPurchases = receiveRepsResult.failedItems
          .filter((f) => f.type === 'purchase_invoice')
          .map((f) => f.id);
        const failedCash = receiveRepsResult.failedItems
          .filter((f) => f.type === 'cash_transfer')
          .map((f) => f.id);
        payload = {
          idempotencyKey,
          confirmBatchIds: failedBatches,
          confirmPurchaseInvoiceIds: failedPurchases,
          confirmCashTransferIds: failedCash,
          confirmPurchaseOnReceive,
          allowRetryFailed: true,
          retryFailedOnly: true,
        };
      }

      const res = await confirmReceiveFromReps(payload);
      if (res.response) {
        setReceiveRepsResult(res.response);
        if (!res.response.allSucceeded && res.error) {
          setReceiveRepsActionError(res.error);
        }
        await loadReceiveFromRepsPreview();
      } else {
        setReceiveRepsActionError(
          res.error || t('تعذر إتمام الاستلام من المندوبين', 'Failed to complete receipt from representatives')
        );
      }
    } finally {
      receiveRepsConfirmLockRef.current = false;
      setIsConfirmingReceiveReps(false);
    }
  };

  useEffect(() => {
    if (allowedMovementFilters.length > 0 && !allowedMovementFilters.includes(recentMovementFilter)) {
      setRecentMovementFilter(allowedMovementFilters[0]);
    }
  }, [allowedMovementFilters, recentMovementFilter]);

  const movementFilterCounts = useMemo(() => {
    const allRows = buildRecentMovements({
      invoices,
      invoiceReturns,
      stockMovements,
      cashboxes,
      filter: 'all',
      permissions: movementPermissions,
    });
    const counts: Record<DashboardMovementFilter, number> = {
      all: allRows.length,
      sales: 0,
      sales_return: 0,
      purchase: 0,
      purchase_return: 0,
      damaged: 0,
    };
    for (const row of allRows) {
      counts[row.kind] = (counts[row.kind] || 0) + 1;
    }
    return counts;
  }, [invoices, invoiceReturns, stockMovements, cashboxes, movementPermissions]);

  const recentMovementRows = useMemo(
    () =>
      buildRecentMovements({
        invoices,
        invoiceReturns,
        stockMovements,
        cashboxes,
        filter: recentMovementFilter,
        permissions: movementPermissions,
      }),
    [invoices, invoiceReturns, stockMovements, cashboxes, recentMovementFilter, movementPermissions]
  );

  const quickShortcuts = useMemo(
    () =>
      [
        {
          id: 'cash_deposit',
          label: t('إيداع نقدي', 'Cash Deposit'),
          icon: ArrowDownCircle,
          allowed: checkPerm('canManageCashboxes'),
          colorClass:
            'bg-[#0B2C6D] hover:bg-[#0E3787] border-[#1A4394] text-white dark:bg-[#0D2E70] dark:hover:bg-[#133D91] dark:border-[#2C56A8]',
          onClick: () =>
            onOpenCashOp ? onOpenCashOp('cash_deposit') : shortcuts?.triggerAction('action:cash_deposit'),
        },
        {
          id: 'cash_withdrawal',
          label: t('سحب نقدي', 'Cash Withdrawal'),
          icon: ArrowUpCircle,
          allowed: checkPerm('canManageCashboxes'),
          colorClass:
            'bg-[#8B1E32] hover:bg-[#A1233B] border-[#A83248] text-white dark:bg-[#7F1D2E] dark:hover:bg-[#9B2439] dark:border-[#B63D52]',
          onClick: () =>
            onOpenCashOp ? onOpenCashOp('cash_withdrawal') : shortcuts?.triggerAction('action:cash_withdrawal'),
        },
        {
          id: 'new_supplier',
          label: t('مورد جديد', 'New Supplier'),
          icon: Truck,
          allowed: checkPerm(['canManagePurchases', 'canCreatePurchase']) && checkPerm('canAdd'),
          colorClass:
            'bg-[#166564] hover:bg-[#1C7A79] border-[#268584] text-white dark:bg-[#145C5B] dark:hover:bg-[#1A7372] dark:border-[#2C8E8C]',
          onClick: () =>
            shortcuts ? shortcuts.triggerAction('action:add_supplier') : onNavigate('suppliers'),
        },
        {
          id: 'add_product',
          label: t('إضافة صنف', 'Add Product'),
          icon: PackagePlus,
          allowed: checkPerm('canManageInventory') || checkPerm('canAdd'),
          colorClass:
            'bg-[#0E5A7A] hover:bg-[#126F96] border-[#1F7EA6] text-white dark:bg-[#0C4E6B] dark:hover:bg-[#10668B] dark:border-[#247BA0]',
          onClick: () =>
            shortcuts ? shortcuts.triggerAction('action:add_product') : onNavigate('products'),
        },
        {
          id: 'add_expense',
          label: t('تسجيل مصروف', 'Record Expense'),
          icon: Receipt,
          allowed: checkPerm('canManageCashboxes'),
          colorClass:
            'bg-[#6D2E6B] hover:bg-[#823880] border-[#964993] text-white dark:bg-[#5E275C] dark:hover:bg-[#753273] dark:border-[#8D4A8B]',
          onClick: () =>
            shortcuts ? shortcuts.triggerAction('action:add_expense') : onNavigate('expenses'),
        },
        {
          id: 'new_customer',
          label: t('عميل جديد', 'New Customer'),
          icon: UserPlus,
          allowed: checkPerm('canManageSales') && checkPerm('canAdd'),
          colorClass:
            'bg-[#1465A6] hover:bg-[#1978C4] border-[#2A86CF] text-white dark:bg-[#135A94] dark:hover:bg-[#186EB4] dark:border-[#3288CE]',
          onClick: () =>
            shortcuts ? shortcuts.triggerAction('action:new_customer') : onNavigate('customers'),
        },
        {
          id: 'damaged_stock',
          label: t('تالف', 'Damaged'),
          icon: PackageX,
          allowed: checkPerm('canManageInventory'),
          colorClass:
            'bg-[#A32727] hover:bg-[#BA2E2E] border-[#C44242] text-white dark:bg-[#8E2222] dark:hover:bg-[#AA2B2B] dark:border-[#BE4848]',
          onClick: () =>
            shortcuts ? shortcuts.triggerAction('action:new_damaged_stock') : onNavigate('damaged-stock'),
        },
        {
          id: 'stock_transfer',
          label: t('تحويل الأصناف', 'Transfer Items'),
          icon: ArrowLeftRight,
          allowed: checkPerm([
            'canCreateStockTransfer',
            'canApproveStockTransfer',
            'canExecuteStockTransfer',
            'canManageInventory',
          ]),
          colorClass:
            'bg-[#2D4570] hover:bg-[#375385] border-[#456399] text-white dark:bg-[#23385E] dark:hover:bg-[#2D4775] dark:border-[#416099]',
          onClick: () =>
            checkPerm('canCreateStockTransfer') && shortcuts
              ? shortcuts.triggerAction('action:new_stock_transfer')
              : onNavigate('stock-transfers-orders'),
        },
        {
          id: 'purchase_return',
          label: t('مرتجع شراء', 'Purchase Return'),
          icon: RotateCw,
          allowed: checkPerm('canManagePurchases'),
          colorClass:
            'bg-[#785319] hover:bg-[#8E6320] border-[#9C702B] text-white dark:bg-[#6B4A16] dark:hover:bg-[#835B1D] dark:border-[#9E732F]',
          onClick: () =>
            shortcuts ? shortcuts.triggerAction('action:new_purchase_return') : onNavigate('purchase-returns'),
        },
        {
          id: 'purchase_invoice',
          label: t('فاتورة شراء', 'Purchase Invoice'),
          icon: ShoppingCart,
          allowed: checkPerm(['canManagePurchases', 'canCreatePurchase']),
          colorClass:
            'bg-[#146C53] hover:bg-[#198264] border-[#259474] text-white dark:bg-[#115E48] dark:hover:bg-[#17775B] dark:border-[#278F71]',
          onClick: () =>
            shortcuts ? shortcuts.triggerAction('action:new_purchase_invoice') : onNavigate('new-purchase'),
        },
        {
          id: 'sales_return',
          label: t('مرتجع بيع', 'Sales Return'),
          icon: RotateCcw,
          allowed: checkPerm('canManageSales'),
          colorClass:
            'bg-[#9F2B48] hover:bg-[#B73354] border-[#C44766] text-white dark:bg-[#8D243F] dark:hover:bg-[#A82C4B] dark:border-[#BF4563]',
          onClick: () =>
            shortcuts ? shortcuts.triggerAction('action:new_sales_return') : onNavigate('sales-returns'),
        },
        {
          id: 'sales_invoice',
          label: t('فاتورة بيع', 'Sales Invoice'),
          icon: FilePlus2,
          allowed: checkPerm('canManageSales'),
          colorClass:
            'bg-[#003589] hover:bg-[#0046B3] border-[#1659C8] text-white dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] dark:border-[#60A5FA]/50',
          onClick: () =>
            shortcuts ? shortcuts.triggerAction('action:new_sale_invoice') : onNavigate('new-sale'),
        },
        {
          id: 'receive_from_reps',
          label: t('استلام من المندوبين', 'Receive from Reps'),
          icon: Inbox,
          badgeCount: windowsIncomingFromRepsCount,
          allowed: isWindowsReceiveAllowed,
          colorClass:
            'bg-[#0A4D68] hover:bg-[#0C5E7F] border-[#166E91] text-white dark:bg-[#0D4A6B] dark:hover:bg-[#12618C] dark:border-[#2C7DA8]',
          onClick: handleOpenReceiveFromRepsModal,
        },
      ].filter((sc) => sc.allowed),
    [
      currentUser?.role,
      hasPermission,
      language,
      onNavigate,
      onOpenCashOp,
      shortcuts,
      windowsIncomingFromRepsCount,
      isWindowsReceiveAllowed,
    ]
  );

  const kindLabelMap: Record<UnifiedRecentMovementKind, string> = {
    sales: t('بيع', 'Sale'),
    sales_return: t('مرتجع بيع', 'Sales Return'),
    purchase: t('شراء', 'Purchase'),
    purchase_return: t('مرتجع شراء', 'Purchase Return'),
    damaged: t('تالف', 'Damaged'),
  };

  const kindBadgeClassMap: Record<UnifiedRecentMovementKind, string> = {
    sales:
      'bg-[#EEF3FA] dark:bg-[#16366B] text-[var(--tejarty-royal-700)] dark:text-[#85B8FF] border border-[#DCE6F5] dark:border-[#2A436E]',
    sales_return:
      'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-400/30',
    purchase:
      'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-400/30',
    purchase_return:
      'bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-400/30',
    damaged:
      'bg-red-50 dark:bg-red-500/15 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-400/30',
  };

  const filterButtonMeta: Array<{ key: DashboardMovementFilter; label: string }> = [
    { key: 'all', label: t('الكل', 'All') },
    { key: 'sales', label: t('بيع', 'Sales') },
    { key: 'sales_return', label: t('مرتجع بيع', 'Sales Return') },
    { key: 'purchase', label: t('شراء', 'Purchase') },
    { key: 'purchase_return', label: t('مرتجع شراء', 'Purchase Return') },
    { key: 'damaged', label: t('تالف', 'Damaged') },
  ];

  const handlePrintSelectedMovement = (row: UnifiedRecentMovementRow) => {
    if (row.sourceInvoice) {
      const inv = row.sourceInvoice;
      setPrintModalData({
        title: inv.type === 'sales' ? t('فاتورة مبيعات', 'Sales Invoice') : t('فاتورة مشتريات', 'Purchase Invoice'),
        docNumber: inv.invoiceNumber,
        docType: inv.type === 'sales' ? t('مبيعات', 'Sales') : t('مشتريات', 'Purchases'),
        date: inv.date,
        partyName: inv.customerName || inv.supplierName || t('نقدي / عام', 'Cash / General'),
        warehouseName: inv.warehouseName ? t(inv.warehouseName) : undefined,
        paymentType:
          inv.paymentType === 'cash'
            ? t('نقدي', 'Cash')
            : inv.paymentType === 'partial'
            ? t('جزئي', 'Partial')
            : t('آجل', 'Credit'),
        items: (inv.items || []).map((it) => ({
          name: it.productName,
          unit: t(it.unit),
          quantity: it.quantity,
          price: it.unitPrice,
          discount: it.discount,
          total: it.total,
        })),
        subtotal: inv.subtotal,
        discountTotal: inv.discountTotal,
        taxTotal: inv.taxTotal,
        grandTotal: inv.grandTotal,
        paidAmount: inv.paidAmount,
        remainingAmount: inv.remainingAmount,
        notes: inv.notes || undefined,
        isDraft: inv.status === 'draft',
      });
      return;
    }

    if (row.sourceReturn) {
      const ret = row.sourceReturn;
      setPrintModalData({
        title:
          ret.type === 'sales_return'
            ? t('مستند مرتجع مبيعات', 'Sales Return Document')
            : t('مستند مرتجع مشتريات', 'Purchase Return Document'),
        docNumber: ret.returnNumber,
        docType: ret.type === 'sales_return' ? t('مرتجع بيع', 'Sales Return') : t('مرتجع شراء', 'Purchase Return'),
        date: ret.date,
        partyName: ret.partyName,
        warehouseName: ret.warehouseName ? t(ret.warehouseName) : undefined,
        paymentType: ret.refundType === 'cash' ? t('رد نقدي', 'Cash Refund') : t('خصم من الرصيد', 'Balance Credit'),
        items: (ret.items || []).map((it) => ({
          name: it.productName,
          unit: t(it.unit),
          quantity: it.quantity,
          price: it.unitPrice,
          total: it.total,
        })),
        grandTotal: ret.grandTotal,
        paidAmount: ret.refundType === 'cash' ? ret.grandTotal : 0,
        notes: `${t('الفاتورة الأصلية:', 'Original Invoice:')} ${ret.originalInvoiceNumber}${
          ret.reason ? ` | ${t('السبب:', 'Reason:')} ${ret.reason}` : ''
        }`,
      });
      return;
    }

    if (row.sourceDamaged) {
      const dmg = row.sourceDamaged;
      const qty = Number(dmg.quantity || 0);
      const unitCost = Number(dmg.unitCost || 0);
      setPrintModalData({
        title: t('محضر إثبات وخصم بضاعة تالفة', 'Damaged Goods Voucher'),
        docNumber: row.docNumber,
        docType: t('تالف', 'Damaged Stock'),
        date: dmg.date,
        partyName: dmg.productName,
        warehouseName: dmg.warehouseName ? t(dmg.warehouseName) : undefined,
        items: [
          {
            name: dmg.productName,
            unit: row.unit ? t(row.unit) : t('وحدة', 'Unit'),
            quantity: qty,
            price: unitCost,
            total: row.grandTotal,
          },
        ],
        grandTotal: row.grandTotal,
        notes: dmg.notes || undefined,
      });
    }
  };

  return (
    <div dir={dir} className="space-y-2.5">
      {/* Top Quick Operation Shortcuts Bar (Desktop/Windows only; hidden on Android/mobile shell) */}
      {!isMobileShell && quickShortcuts.length > 0 && (
        <section
          data-testid="dashboard-quick-shortcuts"
          aria-label={t('شريط الاختصارات السريعة', 'Quick Operations Shortcuts')}
          className="grid grid-cols-2 sm:grid-cols-5 xl:grid-flow-col xl:auto-cols-fr gap-1.5"
        >
          {quickShortcuts.map((sc) => {
            const Icon = sc.icon;
            const hasBadge = 'badgeCount' in sc && typeof sc.badgeCount === 'number';
            return (
              <button
                key={sc.id}
                type="button"
                data-testid={`dashboard-shortcut-${sc.id}`}
                onClick={sc.onClick}
                className={`relative min-h-[54px] px-2 py-1.5 rounded-md border flex flex-col items-center justify-center gap-1 text-center transition-colors shadow-2xs cursor-pointer ${sc.colorClass}`}
              >
                {hasBadge && (
                  <span
                    data-testid={`dashboard-shortcut-badge-${sc.id}`}
                    className={`absolute top-1 ${dir === 'ltr' ? 'right-1' : 'left-1'} min-w-[18px] h-4 px-1 rounded text-[10px] font-mono font-black leading-none inline-flex items-center justify-center border ${
                      (sc.badgeCount || 0) > 0
                        ? 'bg-amber-400 text-slate-950 border-amber-200'
                        : 'bg-white/20 text-white border-white/30'
                    }`}
                  >
                    {formatLocaleNumber(sc.badgeCount || 0)}
                  </span>
                )}
                <Icon className="w-4 h-4 shrink-0" />
                <span className="text-[11.5px] font-bold leading-tight whitespace-nowrap truncate max-w-full">
                  {sc.label}
                </span>
              </button>
            );
          })}
        </section>
      )}

      {/* Compact Font Size Controls (T− / T+) directly beneath Quick Shortcuts */}
      <FontSizeControls />

      {/* Compact Header, Balance Visibility Master Control & Period Filter */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 bg-white dark:bg-[#0E1C36] px-3 py-2 rounded-lg border border-slate-200 dark:border-[#21375C]">
        <div>
          <h2 className="text-sm font-black text-[var(--tejarty-navy-950)] dark:text-[#F3F7FC] flex flex-wrap items-center gap-2">
            <span>{t('ملخص الحسابات', 'Accounts Summary')} — {currentUser?.fullName}</span>
            {currentUser?.jobTitle && (
              <span className="text-[11px] font-bold text-[var(--tejarty-royal-700)] dark:text-[#85B8FF] bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E] px-1.5 py-0.5 rounded">
                {t(currentUser.jobTitle)}
              </span>
            )}
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-[#97AECE]">
            {resolveDisplayCompanyName(settings.companyName, language)} • {formatLocaleDate(new Date())}
          </p>
        </div>

        <div className="awlad-filter-row w-auto max-w-full" data-testid="dashboard-filter-row">
          {/* Global Hide / Show All Dashboard Balances Button */}
          <button
            type="button"
            onClick={toggleAllDashboardBalances}
            data-testid="dashboard-toggle-all-balances"
            aria-pressed={areAllDashboardBalancesHidden}
            title={
              areAllDashboardBalancesHidden
                ? t('إظهار جميع الأرصدة والمبالغ المالية', 'Show all balances and financial amounts')
                : t('إخفاء جميع الأرصدة والمبالغ المالية', 'Hide all balances and financial amounts')
            }
            className={`h-8 px-2.5 rounded-md border text-xs font-black inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              areAllDashboardBalancesHidden
                ? 'bg-[#011E58] hover:bg-[#003589] text-white border-[#011E58] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] dark:border-[#60A5FA]/50'
                : 'bg-[#EEF3FA] hover:bg-[#DCE6F5] text-[#011E58] border-[#B8CAE8] dark:bg-[#132544] dark:hover:bg-[#1A3461] dark:text-[#EEF4FC] dark:border-[#2A436E]'
            }`}
          >
            {areAllDashboardBalancesHidden ? (
              <EyeOff className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <Eye className="w-3.5 h-3.5 shrink-0 text-[#003589] dark:text-[#85B8FF]" />
            )}
            <span>{areAllDashboardBalancesHidden ? t('إظهار الأرصدة', 'Show Balances') : t('إخفاء الأرصدة', 'Hide Balances')}</span>
          </button>

          {areAnyDashboardBalancesHidden && !areAllDashboardBalancesHidden && (
            <button
              type="button"
              onClick={resetDashboardBalancesVisibility}
              data-testid="dashboard-show-all-partial"
              title={t('إعادة إظهار جميع الأرصدة المخفية', 'Reveal all hidden balances')}
              className="h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] hover:bg-slate-50 dark:hover:bg-[#1A3461] text-[#003589] dark:text-[#85B8FF] text-xs font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Eye className="w-3.5 h-3.5 shrink-0" />
              <span>{t('إظهار الكل', 'Show All')}</span>
            </button>
          )}

          <div className="inline-flex items-center gap-1.5 bg-[#EEF3FA] dark:bg-[#132544] px-2 rounded-md border border-[#DCE6F5] dark:border-[#2A436E] text-xs h-8 shrink-0">
            <Calendar className="w-3.5 h-3.5 text-[var(--tejarty-royal-700)] dark:text-[#85B8FF]" />
            <span className="text-[var(--tejarty-navy-950)] dark:text-[#DCE6F5] font-bold">{t('الفترة:', 'Period:')}</span>
            <select
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value as any)}
              className="h-6 bg-white dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded px-1.5 text-xs font-bold text-slate-800 dark:text-[#EEF4FC] focus:outline-hidden focus:border-[var(--tejarty-royal-700)] dark:focus:border-[#3B82F6]"
            >
              <option value="today">{t('اليوم', 'Today')}</option>
              <option value="yesterday">{t('أمس', 'Yesterday')}</option>
              <option value="7days">{t('آخر 7 أيام', 'Last 7 Days')}</option>
              <option value="thisMonth">{t('الشهر الحالي', 'This Month')}</option>
              <option value="prevMonth">{t('الشهر السابق', 'Previous Month')}</option>
              <option value="thisYear">{t('السنة المالية الحالية', 'Current Fiscal Year')}</option>
            </select>
          </div>
        </div>
      </div>

      {/* Operational Alerts Strip */}
      {(unifiedPendingAlertCount > 0 || lowStockProducts.length > 0) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {unifiedPendingAlertCount > 0 && (
            <button
              type="button"
              onClick={() => onNavigate('refresh-sync')}
              className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-300 text-amber-950 text-start hover:bg-amber-100/70 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2">
                <ArrowLeftRight className="w-4 h-4 text-amber-700 shrink-0" />
                <div>
                  <div className="text-xs font-black">
                    {t(
                      `${unifiedPendingAlertCount} عملية إرسال واستلام وتحويل بانتظار المراجعة`,
                      `${unifiedPendingAlertCount} send, receive & transfer operations awaiting review`
                    )}
                  </div>
                  <div className="text-[11px] text-amber-800">
                    {t('فتح مركز الإرسال والاستلام والتحويل للمراجعة والتأكيد', 'Open Send, Receive & Transfer Center to review and confirm')}
                  </div>
                </div>
              </div>
              <NavArrow className="w-4 h-4 text-amber-700 shrink-0" />
            </button>
          )}

          {lowStockProducts.length > 0 && (
            <button
              type="button"
              onClick={() => onNavigate('products')}
              className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-red-50 border border-red-200 text-red-950 text-start hover:bg-red-100/70 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-red-700 shrink-0" />
                <div>
                  <div className="text-xs font-black">
                    {t(
                      `تنبيه مخزون: ${lowStockProducts.length} أصناف عند أو دون حد الطلب الأدنى`,
                      `Stock Alert: ${lowStockProducts.length} items at or below minimum stock level`
                    )}
                  </div>
                  <div className="text-[11px] text-red-800">
                    {t('مراجعة الأصناف الناقصة في دليل المخزون', 'Review low-stock items in Inventory Catalog')}
                  </div>
                </div>
              </div>
              <NavArrow className="w-4 h-4 text-red-700 shrink-0" />
            </button>
          )}
        </div>
      )}

      {/* Smart Sales Channel Indicators (Wholesale / Retail / Wholesale & Retail Total) */}
      <section
        data-testid="dashboard-sales-indicators"
        aria-label={t('مؤشرات المبيعات', 'Sales Indicators')}
        className="space-y-1.5"
      >
        <div className="flex items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <h3 className="text-[11.5px] font-black text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC] truncate">
              {t('مؤشرات المبيعات', 'Sales Indicators')}
            </h3>
            <span className="text-[10px] font-bold text-slate-500 dark:text-[#97AECE] hidden sm:inline whitespace-nowrap">
              ({dateFilter === 'today'
                ? t('اليوم', 'Today')
                : dateFilter === 'yesterday'
                ? t('أمس', 'Yesterday')
                : dateFilter === '7days'
                ? t('آخر 7 أيام', 'Last 7 Days')
                : dateFilter === 'thisMonth'
                ? t('الشهر الحالي', 'This Month')
                : dateFilter === 'prevMonth'
                ? t('الشهر السابق', 'Previous Month')
                : t('السنة المالية الحالية', 'Current Fiscal Year')})
            </span>
          </div>
          {isAdminUser && (
            <button
              type="button"
              onClick={openSalesIndicatorsModal}
              data-testid="sales-indicators-settings-btn"
              title={t('إعدادات إظهار وإخفاء مؤشرات المبيعات', 'Sales indicators visibility settings')}
              aria-label={t('إعدادات مؤشرات المبيعات', 'Sales indicators settings')}
              className="h-6 w-6 rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] hover:bg-[#EEF3FA] dark:hover:bg-[#1A3461] text-[#011E58] dark:text-[#85B8FF] inline-flex items-center justify-center cursor-pointer shrink-0 transition-colors"
            >
              <Settings2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div
          data-testid="dashboard-sales-indicators-grid"
          className={`grid ${indicatorVisibility.gridColsClass} gap-1.5`}
        >
          {visibleSalesIndicatorCards.map((card) => {
            const m = card.metrics;
            return (
              <button
                key={card.key}
                type="button"
                data-testid={`dashboard-channel-card-${card.key}`}
                onClick={() => onNavigate('reports')}
                className={`text-start rounded-lg border px-2.5 py-2 transition cursor-pointer hover:opacity-95 min-w-0 ${card.tone}`}
              >
                <div className="flex items-center justify-between gap-2 mb-0.5 min-w-0">
                  <span className={`text-[11.5px] font-black truncate ${card.titleCls}`}>
                    {card.label}
                  </span>
                  <span className="text-[10px] font-mono font-bold text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap shrink-0">
                    {formatLocaleNumber(m.invoicesCount)} {t('ف', 'inv')} / {formatLocaleNumber(m.returnsCount)} {t('م', 'ret')}
                  </span>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                  <span
                    className="text-sm font-black font-mono tabular-nums text-slate-900 dark:text-white"
                    data-testid={`dashboard-channel-net-${card.key}`}
                  >
                    {salesHidden ? (
                      <span className="tracking-widest text-[#003589] dark:text-[#85B8FF]">{MASKED_BALANCE_TEXT}</span>
                    ) : (
                      <>
                        {formatLocaleNumber(m.netSales)}{' '}
                        <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-300">
                          {currencyLabel}
                        </span>
                      </>
                    )}
                  </span>
                  <span className="text-[10px] text-slate-600 dark:text-slate-300 tabular-nums">
                    {t('مرتجعات:', 'Ret:')}{' '}
                    <strong className="font-mono text-rose-700 dark:text-rose-300">
                      {salesHidden ? MASKED_BALANCE_TEXT : formatLocaleNumber(m.returnsTotal)}
                    </strong>
                    {' · '}
                    {t('خصومات:', 'Disc:')}{' '}
                    <strong className="font-mono">
                      {salesHidden ? MASKED_BALANCE_TEXT : formatLocaleNumber(m.discounts)}
                    </strong>
                  </span>
                </div>
                {!isRepRole && reportChannelBreakdown && (
                  <div className="mt-0.5 text-[10px] text-slate-600 dark:text-slate-300 tabular-nums">
                    {t('صافي الربح:', 'Net Profit:')}{' '}
                    <strong className={`font-mono ${m.netProfit >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-300'}`}>
                      {salesHidden || profitsHidden ? MASKED_BALANCE_TEXT : `${formatLocaleNumber(m.netProfit)} ${currencyLabel}`}
                    </strong>
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </section>

      {/* Accounting Summary Ledger Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-px bg-slate-200 dark:bg-[#21375C] border border-slate-200 dark:border-[#21375C] rounded-lg overflow-hidden">
        {/* 1. Sales Total */}
        <div
          onClick={() => onNavigate('sales-invoices')}
          className="bg-white dark:bg-[#0E1C36] px-2.5 py-2 hover:bg-[#EEF3FA]/50 dark:hover:bg-[#15284A] cursor-pointer transition-colors"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9]">{t('إجمالي المبيعات', 'Total Sales')}</span>
            {renderCardEyeButton('sales', t('إجمالي المبيعات', 'Total Sales'))}
          </div>
          <div className="text-sm font-black text-[var(--tejarty-navy-950)] dark:text-[#F3F7FC] tabular-nums mt-0.5" data-testid="balance-value-sales">
            {salesHidden ? (
              <span className="tracking-widest font-mono text-[#003589] dark:text-[#85B8FF]">{MASKED_BALANCE_TEXT}</span>
            ) : (
              <>
                {formatLocaleNumber(totalSales)} <span className="text-[11px] font-semibold text-slate-500 dark:text-[#97AECE]">{currencyLabel}</span>
              </>
            )}
          </div>
          <div className="text-[11px] text-[var(--tejarty-royal-700)] dark:text-[#85B8FF] font-bold tabular-nums mt-1">
            {t('اليوم:', 'Today:')} {salesHidden ? MASKED_BALANCE_TEXT : `${formatLocaleNumber(todaySales)} ${currencyLabel}`} · ({periodSales.length} {t('فاتورة', 'inv.')})
          </div>
        </div>

        {/* 2. Purchases Total */}
        <div
          onClick={() => onNavigate('purchase-invoices')}
          className="bg-white dark:bg-[#0E1C36] px-2.5 py-2 hover:bg-[#EEF3FA]/50 dark:hover:bg-[#15284A] cursor-pointer transition-colors"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9]">{t('إجمالي المشتريات', 'Total Purchases')}</span>
            {renderCardEyeButton('purchases', t('إجمالي المشتريات', 'Total Purchases'))}
          </div>
          <div className="text-sm font-black text-[var(--tejarty-navy-950)] dark:text-[#F3F7FC] tabular-nums mt-0.5" data-testid="balance-value-purchases">
            {purchasesHidden ? (
              <span className="tracking-widest font-mono text-[#003589] dark:text-[#85B8FF]">{MASKED_BALANCE_TEXT}</span>
            ) : (
              <>
                {formatLocaleNumber(totalPurchases)} <span className="text-[11px] font-semibold text-slate-500 dark:text-[#97AECE]">{currencyLabel}</span>
              </>
            )}
          </div>
          <div className="text-[11px] text-[var(--tejarty-silver-600)] dark:text-[#97AECE] font-bold tabular-nums mt-1">
            {t('اليوم:', 'Today:')} {purchasesHidden ? MASKED_BALANCE_TEXT : `${formatLocaleNumber(todayPurchases)} ${currencyLabel}`} · ({periodPurchases.length} {t('فاتورة', 'inv.')})
          </div>
        </div>

        {/* 3. Cash & Banks Balance */}
        <div
          onClick={() => onNavigate('cashboxes')}
          className="bg-white dark:bg-[#0E1C36] px-2.5 py-2 hover:bg-[#EEF3FA]/50 dark:hover:bg-[#15284A] cursor-pointer transition-colors"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9]">{t('رصيد النقدية والخزائن', 'Cash & Treasury Balance')}</span>
            {renderCardEyeButton('cashboxes', t('رصيد النقدية والخزائن', 'Cash & Treasury Balance'))}
          </div>
          <div className="text-sm font-black text-[var(--tejarty-royal-700)] dark:text-[#85B8FF] tabular-nums mt-0.5" data-testid="balance-value-cashboxes">
            {cashboxesHidden ? (
              <span className="tracking-widest font-mono">{MASKED_BALANCE_TEXT}</span>
            ) : (
              <>
                {formatLocaleNumber(totalCashAndBanks)} <span className="text-[11px] font-semibold text-slate-500 dark:text-[#97AECE]">{currencyLabel}</span>
              </>
            )}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#97AECE] font-medium mt-1">
            {cashboxes.length} {t('خزائن وحسابات نشطة', 'active cashboxes & accounts')}
          </div>
        </div>

        {/* 4. Inventory Value */}
        <div
          onClick={() => onNavigate('products')}
          className="bg-white dark:bg-[#0E1C36] px-2.5 py-2 hover:bg-[#EEF3FA]/50 dark:hover:bg-[#15284A] cursor-pointer transition-colors"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9]">{t('قيمة المخزون (تكلفة)', 'Inventory Value (Cost)')}</span>
            {renderCardEyeButton('inventory', t('قيمة المخزون', 'Inventory Value'))}
          </div>
          <div className="text-sm font-black text-[var(--tejarty-navy-950)] dark:text-[#F3F7FC] tabular-nums mt-0.5" data-testid="balance-value-inventory">
            {inventoryHidden ? (
              <span className="tracking-widest font-mono text-[#003589] dark:text-[#85B8FF]">{MASKED_BALANCE_TEXT}</span>
            ) : (
              <>
                {formatLocaleNumber(inventoryValue)} <span className="text-[11px] font-semibold text-slate-500 dark:text-[#97AECE]">{currencyLabel}</span>
              </>
            )}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#97AECE] font-medium mt-1">
            {products.length} {t('صنف مسجل', 'registered items')}
          </div>
        </div>

        {/* 5. Customer Receivables */}
        <div
          onClick={() => onNavigate('customer-accounts')}
          className="bg-white dark:bg-[#0E1C36] px-2.5 py-2 hover:bg-[#EEF3FA]/50 dark:hover:bg-[#15284A] cursor-pointer transition-colors"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9]">{t('مستحقات العملاء', 'Customer Receivables')}</span>
            {renderCardEyeButton('customerDebts', t('مستحقات العملاء', 'Customer Receivables'))}
          </div>
          <div className="text-sm font-black text-rose-700 dark:text-rose-400 tabular-nums mt-0.5" data-testid="balance-value-customerDebts">
            {customerDebtsHidden ? (
              <span className="tracking-widest font-mono text-[#003589] dark:text-[#85B8FF]">{MASKED_BALANCE_TEXT}</span>
            ) : (
              <>
                {formatLocaleNumber(customerDebtsTotal)} <span className="text-[11px] font-semibold text-slate-500 dark:text-[#97AECE]">{currencyLabel}</span>
              </>
            )}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#97AECE] font-medium mt-1">
            {t('من أصل', 'Out of')} {customers.length} {t('عميل', 'customers')}
          </div>
        </div>

        {/* 6. Supplier Payables */}
        <div
          onClick={() => onNavigate('supplier-accounts')}
          className="bg-white dark:bg-[#0E1C36] px-2.5 py-2 hover:bg-[#EEF3FA]/50 dark:hover:bg-[#15284A] cursor-pointer transition-colors"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9]">{t('مستحقات الموردين', 'Supplier Payables')}</span>
            {renderCardEyeButton('supplierDebts', t('مستحقات الموردين', 'Supplier Payables'))}
          </div>
          <div className="text-sm font-black text-[var(--tejarty-navy-900)] dark:text-[#DCE6F5] tabular-nums mt-0.5" data-testid="balance-value-supplierDebts">
            {supplierDebtsHidden ? (
              <span className="tracking-widest font-mono text-[#003589] dark:text-[#85B8FF]">{MASKED_BALANCE_TEXT}</span>
            ) : (
              <>
                {formatLocaleNumber(supplierDebtsTotal)} <span className="text-[11px] font-semibold text-slate-500 dark:text-[#97AECE]">{currencyLabel}</span>
              </>
            )}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#97AECE] font-medium mt-1">
            {t('من أصل', 'Out of')} {suppliers.length} {t('مورد', 'suppliers')}
          </div>
        </div>

        {/* 7. Expenses */}
        <div
          onClick={() => onNavigate('expenses')}
          className="bg-white dark:bg-[#0E1C36] px-2.5 py-2 hover:bg-[#EEF3FA]/50 dark:hover:bg-[#15284A] cursor-pointer transition-colors"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9]">{t('المصروفات', 'Expenses')}</span>
            {renderCardEyeButton('expenses', t('المصروفات', 'Expenses'))}
          </div>
          <div className="text-sm font-black text-[var(--tejarty-silver-600)] dark:text-[#DCE6F5] tabular-nums mt-0.5" data-testid="balance-value-expenses">
            {expensesHidden ? (
              <span className="tracking-widest font-mono text-[#003589] dark:text-[#85B8FF]">{MASKED_BALANCE_TEXT}</span>
            ) : (
              <>
                {formatLocaleNumber(totalExpenses)} <span className="text-[11px] font-semibold text-slate-500 dark:text-[#97AECE]">{currencyLabel}</span>
              </>
            )}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#97AECE] font-medium mt-1">
            {t('خلال الفترة المحددة', 'Within selected period')}
          </div>
        </div>

        {/* 8. Misc Income */}
        <div
          onClick={() => onNavigate('expenses')}
          className="bg-white dark:bg-[#0E1C36] px-2.5 py-2 hover:bg-[#EEF3FA]/50 dark:hover:bg-[#15284A] cursor-pointer transition-colors"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9]">{t('الإيرادات المتنوعة', 'Misc Income')}</span>
            {renderCardEyeButton('income', t('الإيرادات المتنوعة', 'Misc Income'))}
          </div>
          <div className="text-sm font-black text-[var(--tejarty-royal-500)] dark:text-[#85B8FF] tabular-nums mt-0.5" data-testid="balance-value-income">
            {incomeHidden ? (
              <span className="tracking-widest font-mono">{MASKED_BALANCE_TEXT}</span>
            ) : (
              <>
                {formatLocaleNumber(totalIncome)} <span className="text-[11px] font-semibold text-slate-500 dark:text-[#97AECE]">{currencyLabel}</span>
              </>
            )}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#97AECE] font-medium mt-1">
            {t('خلال الفترة المحددة', 'Within selected period')}
          </div>
        </div>

        {/* 9. Net & Gross Profit */}
        <div
          onClick={() => onNavigate('reports')}
          className="col-span-2 sm:col-span-1 lg:col-span-2 bg-[#EEF3FA]/55 dark:bg-[#112343] px-2.5 py-2 hover:bg-[#DCE6F5]/60 dark:hover:bg-[#16305C] cursor-pointer transition-colors"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-black text-[#011E58] dark:text-[#85B8FF]">
              {t('الأرباح خلال الفترة (الصافي / المجمل)', 'Period Profit (Net / Gross)')}
            </span>
            {renderCardEyeButton('profits', t('الأرباح', 'Profits'))}
          </div>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 mt-0.5" data-testid="balance-value-profits">
            <span className={`text-sm font-black tabular-nums ${netProfit >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-rose-400'}`}>
              {profitsHidden ? (
                <span className="tracking-widest font-mono text-[#003589] dark:text-[#85B8FF]">{MASKED_BALANCE_TEXT}</span>
              ) : (
                <>
                  {formatLocaleNumber(netProfit)} <span className="text-[11px] font-semibold text-slate-500 dark:text-[#97AECE]">{currencyLabel}</span>
                </>
              )}
            </span>
            <span className="text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] tabular-nums">
              {t('مجمل المبيعات:', 'Gross Margin:')} {profitsHidden ? MASKED_BALANCE_TEXT : `${formatLocaleNumber(grossProfit)} ${currencyLabel}`}
            </span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-[#97AECE] font-medium mt-1">
            {t(
              `محسوب من ${periodSales.length} فاتورة بيع مؤكدة بعد المصروفات`,
              `Calculated from ${periodSales.length} confirmed sales invoices net of expenses`
            )}
          </div>
        </div>
      </div>

      {/* Activity Chart & Cashboxes Ledger Table */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-2.5">
        <div className="lg:col-span-2 bg-white dark:bg-[#0E1C36] p-2.5 rounded-lg border border-slate-200 dark:border-[#21375C] space-y-2">
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-[#1B2F52] pb-1.5">
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-black text-[var(--tejarty-navy-950)] dark:text-[#F3F7FC]">
                {t('حركة المبيعات والمشتريات (آخر 7 أيام)', 'Sales & Purchases Activity (Last 7 Days)')}
              </h3>
              {renderCardEyeButton('chart', t('قيم الرسم البياني للمبيعات والمشتريات', 'Sales & purchases chart values'))}
            </div>
            <div className="flex items-center gap-3 text-[11px] font-bold dark:text-[#DCE6F5]">
              <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-xs bg-[var(--tejarty-royal-700)] dark:bg-[#1D63D8]"></span> {t('المبيعات', 'Sales')}</span>
              <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-xs bg-[var(--tejarty-silver-500)]/50 dark:bg-[#5E7BA8]"></span> {t('المشتريات', 'Purchases')}</span>
            </div>
          </div>

          {chartHidden ? (
            <div
              data-testid="balance-value-chart"
              className="h-32 flex flex-col items-center justify-center gap-1.5 rounded-md border border-dashed border-[#B8CAE8] dark:border-[#2A436E] bg-[#EEF3FA]/50 dark:bg-[#132544]/60 text-center px-3"
            >
              <EyeOff className="w-5 h-5 text-[#003589] dark:text-[#85B8FF]" />
              <div className="text-xs font-black text-[#011E58] dark:text-[#EEF4FC] font-mono tracking-widest">
                {MASKED_BALANCE_TEXT}
              </div>
              <div className="text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9]">
                {t(
                  'قيم الرسم البياني للمبيعات والمشتريات مخفية بصرياً — اضغط على أيقونة العين للإظهار',
                  'Sales and purchases chart values are visually hidden — click the eye icon to reveal'
                )}
              </div>
            </div>
          ) : (
            <div className="h-32 pt-2 flex items-end justify-between gap-2 border-b border-slate-200 dark:border-[#21375C]">
              {last7DaysChart.buckets.map((d, idx) => {
                const salesH = d.sales > 0 ? Math.max(4, Math.min(100, (d.sales / last7DaysChart.maxVal) * 100)) : 0;
                const purH = d.purchases > 0 ? Math.max(4, Math.min(100, (d.purchases / last7DaysChart.maxVal) * 100)) : 0;

                return (
                  <div key={d.dateStr || idx} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
                    <div className="flex items-end gap-1 w-full justify-center h-full">
                      <div
                        style={{ height: `${salesH}%` }}
                        className="w-4 sm:w-5 bg-[var(--tejarty-royal-700)] dark:bg-[#1D63D8] rounded-t-xs hover:bg-[var(--tejarty-royal-500)] dark:hover:bg-[#3B82F6] transition-colors"
                        title={`${d.dateStr} — ${t('مبيعات:', 'Sales:')} ${formatLocaleNumber(d.sales)} ${currencyLabel}`}
                      />
                      <div
                        style={{ height: `${purH}%` }}
                        className="w-4 sm:w-5 bg-[var(--tejarty-silver-500)]/45 dark:bg-[#5E7BA8] rounded-t-xs hover:bg-[var(--tejarty-silver-600)]/60 dark:hover:bg-[#7A98C6] transition-colors"
                        title={`${d.dateStr} — ${t('مشتريات:', 'Purchases:')} ${formatLocaleNumber(d.purchases)} ${currencyLabel}`}
                      />
                    </div>
                    <span className="text-[10px] font-bold text-slate-500 dark:text-[#97AECE] mt-1">{d.day}</span>
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex items-center justify-end text-xs">
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="text-[var(--tejarty-royal-700)] dark:text-[#85B8FF] font-bold hover:underline flex items-center gap-1 cursor-pointer"
            >
              {t('تقرير المبيعات والأرباح المفصل', 'Detailed Sales & Profit Report')} <NavArrow className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Cashboxes Ledger Table */}
        <UnifiedDataTable<Cashbox>
          title={t('أرصدة الخزائن والبنوك', 'Cashbox & Bank Balances')}
          data={cashboxes}
          rowKey={(cb) => cb.id}
          serverEntity="cashboxes"
          serverSortMap={{ name: 'name', currentBalance: 'currentBalance' }}
          searchable={false}
          compact
          defaultPageSize={30}
          exportFilename={t('أرصدة-الخزائن-والبنوك', 'cashbox-bank-balances')}
          pdfTitle={t('أرصدة الخزائن والبنوك', 'Cashbox & Bank Balances')}
          headerActions={
            <div className="flex items-center gap-1.5">
              {renderCardEyeButton('cashboxesTable', t('أرصدة الخزائن والبنوك في الجدول', 'Table cashbox and bank balances'))}
              <button
                type="button"
                onClick={() => onNavigate('cashboxes')}
                className="text-[11px] text-blue-900 dark:text-[#85B8FF] font-bold hover:underline cursor-pointer whitespace-nowrap"
              >
                {t('إدارة الخزائن', 'Manage Cashboxes')}
              </button>
            </div>
          }
          columns={[
            {
              key: 'name',
              header: t('الحساب / الخزينة', 'Account / Cashbox'),
              align: 'right',
              sortValue: (cb) => cb.name,
              exportValue: (cb) => cb.name,
              render: (cb) => (
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <span className="font-bold text-slate-800 dark:text-[#F3F7FC]">{cb.name}</span>
                  <span className="text-[10px] text-slate-500 dark:text-[#97AECE]">
                    · {cb.type === 'bank'
                      ? `${t('بنك:', 'Bank:')} ${cb.accountNumber || t('جاري', 'Current')}`
                      : t('خزينة نقدية', 'Cash Treasury')}
                  </span>
                </span>
              ),
            },
            {
              key: 'currentBalance',
              header: t('الرصيد', 'Balance'),
              align: 'left',
              sortValue: (cb) => (cashboxesTableHidden || cb.balanceHidden ? 0 : cb.currentBalance ?? 0),
              exportValue: (cb) => (cashboxesTableHidden || cb.balanceHidden ? MASKED_BALANCE_TEXT : cb.currentBalance ?? 0),
              render: (cb) => {
                const isMasked = cashboxesTableHidden || cb.balanceHidden;
                return (
                  <span
                    className="font-black text-blue-950 dark:text-[#85B8FF] font-mono tabular-nums whitespace-nowrap"
                    data-testid={`cashbox-balance-${cb.id}`}
                  >
                    {isMasked ? (
                      <span className="tracking-widest">{MASKED_BALANCE_TEXT}</span>
                    ) : (
                      <>
                        {formatLocaleNumber(cb.currentBalance ?? 0)}{' '}
                        <span className="text-[10px] font-normal text-slate-500 dark:text-[#97AECE]">{currencyLabel}</span>
                      </>
                    )}
                  </span>
                );
              },
            },
          ]}
        />
      </div>

      {/* Recent Invoices & Movements Section with 6 Standalone Rectangular Filter Buttons */}
      <section aria-label={t('أحدث الفواتير والحركات المسجلة', 'Recent Recorded Invoices & Movements')} className="space-y-2">
        {allowedMovementFilters.length > 0 && (
          <div
            data-testid="dashboard-invoices-filters"
            role="tablist"
            aria-label={t('فلاتر آخر الفواتير', 'Latest Invoices Filters')}
            className="tejarty-mobile-filter-strip flex-nowrap overflow-x-auto no-scrollbar md:flex-wrap md:overflow-visible items-center gap-1.5"
          >
            {filterButtonMeta
              .filter((btn) => allowedMovementFilters.includes(btn.key))
              .map((btn) => {
                const isActive = recentMovementFilter === btn.key;
                const count = movementFilterCounts[btn.key] ?? 0;
                return (
                  <button
                    key={btn.key}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    data-testid={`dashboard-invoices-filter-${btn.key}`}
                    onClick={() => setRecentMovementFilter(btn.key)}
                    className={`h-8 px-3 rounded-md border text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-[#003589] hover:bg-[#0046B3] text-white border-[#003589] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] dark:text-white dark:border-[#60A5FA]/50 shadow-2xs font-black'
                        : 'bg-white hover:bg-[#EEF3FA] text-slate-700 border-slate-300 dark:bg-[#0E1C36] dark:hover:bg-[#1A3461] dark:text-[#DCE6F5] dark:border-[#2A436E]'
                    }`}
                  >
                    <span>{btn.label}</span>
                    <span
                      className={`text-[11px] font-mono tabular-nums ${
                        isActive ? 'text-blue-100' : 'text-slate-500 dark:text-[#97AECE]'
                      }`}
                    >
                      ({formatLocaleNumber(count)})
                    </span>
                  </button>
                );
              })}
          </div>
        )}

        <UnifiedDataTable<UnifiedRecentMovementRow>
          title={t('آخر الفواتير والحركات المسجلة', 'Latest Recorded Invoices & Movements')}
          data={recentMovementRows}
          rowKey={(row) => row.rowKey}
          compact
          defaultPageSize={30}
          exportFilename={t('أحدث-الفواتير', 'recent-invoices')}
          pdfTitle={t('آخر الفواتير والحركات المسجلة', 'Latest Recorded Invoices & Movements')}
          searchPlaceholder={t(
            'ابحث برقم المستند أو اسم العميل أو المورد أو المندوب أو الصنف...',
            'Search by doc #, customer, supplier, rep or item...'
          )}
          searchFilter={(row, q) =>
            `${row.docNumber} ${row.originalDocNumber || ''} ${row.partyName} ${row.sourceInvoice?.representativeName || ''} ${row.warehouseName} ${row.notes || ''} ${row.date}`
              .toLowerCase()
              .includes(q)
          }
          onRowClick={(row) => setSelectedMovement(row)}
          headerActions={
            <div className="flex items-center gap-1.5">
              {renderCardEyeButton('invoicesTable', t('مبالغ أحدث الفواتير', 'Recent invoice amounts'))}
              <button
                type="button"
                onClick={() =>
                  onNavigate(
                    recentMovementFilter === 'purchase'
                      ? 'purchase-invoices'
                      : recentMovementFilter === 'sales_return'
                      ? 'sales-returns'
                      : recentMovementFilter === 'purchase_return'
                      ? 'purchase-returns'
                      : recentMovementFilter === 'damaged'
                      ? 'stock-movements'
                      : 'sales-invoices'
                  )
                }
                className="text-xs text-blue-900 dark:text-[#85B8FF] font-bold hover:underline flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                {t('عرض الكل في القسم المختص', 'Open Full Section')} <NavArrow className="w-3.5 h-3.5" />
              </button>
            </div>
          }
          columns={[
            {
              key: 'docNumber',
              header: t('رقم الفاتورة / المستند', 'Doc / Invoice #'),
              align: 'right',
              sortValue: (row) => row.docNumber,
              exportValue: (row) => row.docNumber,
              render: (row) => (
                <div className="whitespace-nowrap">
                  <span className="font-bold text-blue-900 dark:text-[#85B8FF] font-mono">{row.docNumber}</span>
                  {row.originalDocNumber && (
                    <span className="block text-[10px] text-slate-500 dark:text-[#97AECE] font-mono">
                      {t('أصل:', 'Orig:')} {row.originalDocNumber}
                    </span>
                  )}
                </div>
              ),
            },
            {
              key: 'kind',
              header: t('النوع', 'Type'),
              align: 'center',
              sortValue: (row) => row.kind,
              exportValue: (row) => kindLabelMap[row.kind],
              render: (row) => (
                <span className={`px-2 py-0.5 rounded text-[10px] font-bold whitespace-nowrap ${kindBadgeClassMap[row.kind]}`}>
                  {kindLabelMap[row.kind]}
                </span>
              ),
            },
            {
              key: 'partyName',
              header: t('العميل / المورد / الصنف', 'Customer / Supplier / Item'),
              align: 'right',
              sortValue: (row) => row.partyName,
              exportValue: (row) => row.partyName,
              render: (row) => (
                <div>
                  <span className="font-semibold text-slate-800 dark:text-[#F3F7FC]">
                    {t(row.partyName)}
                  </span>
                  {row.sourceInvoice?.representativeName && (
                    <span className="block text-[10px] font-bold text-[#003589] dark:text-[#85B8FF]">
                      {t('المندوب:', 'Rep:')} {row.sourceInvoice.representativeName}
                    </span>
                  )}
                </div>
              ),
            },
            {
              key: 'date',
              header: t('التاريخ', 'Date'),
              align: 'center',
              sortValue: (row) => `${row.date} ${row.createdAt}`,
              exportValue: (row) => row.date,
              render: (row) => (
                <span className="text-slate-500 dark:text-[#97AECE] font-mono tabular-nums whitespace-nowrap">
                  {row.date}
                </span>
              ),
            },
            {
              key: 'warehouseName',
              header: t('المستودع', 'Warehouse'),
              align: 'right',
              sortValue: (row) => row.warehouseName || '',
              exportValue: (row) => row.warehouseName || '',
              render: (row) => (
                <span className="text-slate-600 dark:text-[#A9BCD9]">
                  {row.warehouseName ? t(row.warehouseName) : '—'}
                </span>
              ),
            },
            {
              key: 'grandTotal',
              header: t('الإجمالي / القيمة', 'Total / Value'),
              align: 'center',
              sortValue: (row) => (invoicesTableHidden ? 0 : row.grandTotal),
              exportValue: (row) => (invoicesTableHidden ? MASKED_BALANCE_TEXT : row.grandTotal),
              render: (row) => (
                <span className="font-black text-slate-900 dark:text-[#F3F7FC] font-mono tabular-nums whitespace-nowrap">
                  {invoicesTableHidden ? (
                    <span className="tracking-widest text-[#003589] dark:text-[#85B8FF]">{MASKED_BALANCE_TEXT}</span>
                  ) : row.kind === 'damaged' ? (
                    <span>
                      {formatLocaleNumber(row.grandTotal)} {currencyLabel}
                      {row.quantity ? (
                        <span className="block text-[10px] font-semibold text-red-600 dark:text-rose-300">
                          {formatLocaleNumber(row.quantity)} {row.unit ? t(row.unit) : t('وحدة', 'unit')}
                        </span>
                      ) : null}
                    </span>
                  ) : (
                    `${formatLocaleNumber(row.grandTotal)} ${currencyLabel}`
                  )}
                </span>
              ),
            },
            {
              key: 'paidAmount',
              header: t('المدفوع', 'Paid'),
              align: 'center',
              sortValue: (row) => (invoicesTableHidden ? 0 : row.paidAmount),
              exportValue: (row) => (invoicesTableHidden ? MASKED_BALANCE_TEXT : row.paidAmount),
              render: (row) => (
                <span className="font-bold text-emerald-700 dark:text-emerald-400 font-mono tabular-nums whitespace-nowrap">
                  {invoicesTableHidden ? MASKED_BALANCE_TEXT : formatLocaleNumber(row.paidAmount)}
                </span>
              ),
            },
            {
              key: 'remainingAmount',
              header: t('المتبقي', 'Remaining'),
              align: 'center',
              sortValue: (row) => (invoicesTableHidden ? 0 : row.remainingAmount),
              exportValue: (row) => (invoicesTableHidden ? MASKED_BALANCE_TEXT : row.remainingAmount),
              render: (row) => (
                <span className="font-bold text-red-600 dark:text-rose-400 font-mono tabular-nums whitespace-nowrap">
                  {invoicesTableHidden ? MASKED_BALANCE_TEXT : formatLocaleNumber(row.remainingAmount)}
                </span>
              ),
            },
            {
              key: 'status',
              header: t('الحالة', 'Status'),
              align: 'center',
              sortValue: (row) => row.status,
              exportValue: (row) =>
                row.status === 'confirmed'
                  ? t('مؤكدة', 'Confirmed')
                  : row.status === 'draft'
                  ? t('مسودة', 'Draft')
                  : row.status === 'recorded'
                  ? t('مسجل', 'Recorded')
                  : t('ملغاة', 'Cancelled'),
              render: (row) =>
                row.status === 'confirmed' ? (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-400/30 text-[10px] font-bold">
                    {t('مؤكدة', 'Confirmed')}
                  </span>
                ) : row.status === 'draft' ? (
                  <span className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-400/30 text-[10px] font-bold">
                    {t('مسودة', 'Draft')}
                  </span>
                ) : row.status === 'recorded' ? (
                  <span className="px-1.5 py-0.5 rounded bg-red-50 dark:bg-red-500/15 text-red-700 dark:text-rose-300 border border-red-200 dark:border-rose-400/30 text-[10px] font-bold">
                    {t('خصم تالف', 'Deducted')}
                  </span>
                ) : (
                  <span className="px-1.5 py-0.5 rounded bg-red-50 dark:bg-red-500/15 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-400/30 text-[10px] font-bold">
                    {t('ملغاة', 'Cancelled')}
                  </span>
                ),
            },
            {
              key: 'actions',
              header: t('الإجراءات', 'Actions'),
              align: 'center',
              sortable: false,
              render: (row) => (
                <div className="inline-flex items-center gap-1" data-no-row-activate="true">
                  <button
                    type="button"
                    onClick={() => setSelectedMovement(row)}
                    className="p-1.5 rounded text-slate-600 dark:text-[#A9BCD9] hover:text-blue-900 dark:hover:text-[#85B8FF] hover:bg-blue-50 dark:hover:bg-[#1A3461] transition-colors cursor-pointer"
                    title={t('عرض التفاصيل', 'View Details')}
                    aria-label={t('عرض التفاصيل', 'View Details')}
                  >
                    <Eye className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate(row.targetNavPage)}
                    className="p-1.5 rounded text-slate-500 dark:text-[#97AECE] hover:text-blue-900 dark:hover:text-[#85B8FF] hover:bg-blue-50 dark:hover:bg-[#1A3461] transition-colors cursor-pointer"
                    title={t('فتح في الشاشة المختصة', 'Open Module')}
                    aria-label={t('فتح في الشاشة المختصة', 'Open Module')}
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                </div>
              ),
            },
          ]}
        />
      </section>

      {/* Selected Document Details Preview Modal */}
      <Modal
        isOpen={Boolean(selectedMovement)}
        onClose={() => setSelectedMovement(null)}
        title={
          selectedMovement
            ? `${kindLabelMap[selectedMovement.kind]} — ${selectedMovement.docNumber}`
            : ''
        }
        subtitle={
          selectedMovement
            ? `${t(selectedMovement.partyName)} • ${selectedMovement.date}${
                selectedMovement.warehouseName ? ` • ${t(selectedMovement.warehouseName)}` : ''
              }`
            : undefined
        }
        maxWidth="3xl"
      >
        {selectedMovement && (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-slate-50 dark:bg-[#132544] p-2.5 rounded-lg border border-slate-200 dark:border-[#21375C]">
              <div>
                <span className="block text-[10px] text-slate-500 dark:text-[#97AECE]">{t('النوع', 'Type')}</span>
                <span className="font-black text-[#011E58] dark:text-[#F3F7FC]">{kindLabelMap[selectedMovement.kind]}</span>
              </div>
              <div>
                <span className="block text-[10px] text-slate-500 dark:text-[#97AECE]">{t('الطرف / الصنف', 'Party / Item')}</span>
                <span className="font-bold text-slate-800 dark:text-[#DCE6F5]">{t(selectedMovement.partyName)}</span>
                {selectedMovement.sourceInvoice?.representativeName && (
                  <span className="block text-[10px] font-bold text-[#003589] dark:text-[#85B8FF]">
                    {t('المندوب:', 'Rep:')} {selectedMovement.sourceInvoice.representativeName}
                  </span>
                )}
              </div>
              <div>
                <span className="block text-[10px] text-slate-500 dark:text-[#97AECE]">{t('المستودع', 'Warehouse')}</span>
                <span className="font-bold text-slate-800 dark:text-[#DCE6F5]">
                  {selectedMovement.warehouseName ? t(selectedMovement.warehouseName) : '—'}
                </span>
              </div>
              <div>
                <span className="block text-[10px] text-slate-500 dark:text-[#97AECE]">{t('التاريخ', 'Date')}</span>
                <span className="font-mono font-bold text-slate-800 dark:text-[#DCE6F5] tabular-nums">{selectedMovement.date}</span>
              </div>
            </div>

            {selectedMovement.sourceInvoice && (
              <>
                <div className="overflow-x-auto border border-slate-200 dark:border-[#21375C] rounded-lg">
                  <table className="w-full text-xs">
                    <thead className="bg-[#011E58] dark:bg-[#172E56] text-white">
                      <tr>
                        <th className="p-2 text-start font-bold">{t('الصنف', 'Item')}</th>
                        <th className="p-2 text-center font-bold">{t('الوحدة', 'Unit')}</th>
                        <th className="p-2 text-center font-bold">{t('الكمية', 'Qty')}</th>
                        <th className="p-2 text-center font-bold">{t('السعر', 'Price')}</th>
                        <th className="p-2 text-center font-bold">{t('الإجمالي', 'Total')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#1B2F52]">
                      {(selectedMovement.sourceInvoice.items || []).map((it, idx) => (
                        <tr key={`${it.productId}-${idx}`} className="bg-white dark:bg-[#0E1C36]">
                          <td className="p-2 font-bold text-slate-800 dark:text-[#F3F7FC]">{it.productName}</td>
                          <td className="p-2 text-center">{t(it.unit)}</td>
                          <td className="p-2 text-center font-mono tabular-nums">{formatLocaleNumber(it.quantity)}</td>
                          <td className="p-2 text-center font-mono tabular-nums">{formatLocaleNumber(it.unitPrice)}</td>
                          <td className="p-2 text-center font-mono font-bold tabular-nums">{formatLocaleNumber(it.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-[#EEF3FA]/70 dark:bg-[#132544] p-2.5 rounded-lg border border-[#DCE6F5] dark:border-[#2A436E] tabular-nums">
                  <div>
                    <span className="block text-[10px] text-slate-500 dark:text-[#97AECE]">{t('الخصم', 'Discount')}</span>
                    <span className="font-mono font-bold">
                      {invoicesTableHidden ? MASKED_BALANCE_TEXT : `${formatLocaleNumber(selectedMovement.discountAmount)} ${currencyLabel}`}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[10px] text-slate-500 dark:text-[#97AECE]">{t('الإجمالي', 'Grand Total')}</span>
                    <span className="font-mono font-black text-[#011E58] dark:text-[#85B8FF]">
                      {invoicesTableHidden ? MASKED_BALANCE_TEXT : `${formatLocaleNumber(selectedMovement.grandTotal)} ${currencyLabel}`}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[10px] text-slate-500 dark:text-[#97AECE]">{t('المدفوع', 'Paid')}</span>
                    <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400">
                      {invoicesTableHidden ? MASKED_BALANCE_TEXT : `${formatLocaleNumber(selectedMovement.paidAmount)} ${currencyLabel}`}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[10px] text-slate-500 dark:text-[#97AECE]">{t('المتبقي', 'Remaining')}</span>
                    <span className="font-mono font-bold text-red-600 dark:text-rose-400">
                      {invoicesTableHidden ? MASKED_BALANCE_TEXT : `${formatLocaleNumber(selectedMovement.remainingAmount)} ${currencyLabel}`}
                    </span>
                  </div>
                </div>
              </>
            )}

            {selectedMovement.sourceReturn && (
              <>
                <div className="overflow-x-auto border border-slate-200 dark:border-[#21375C] rounded-lg">
                  <table className="w-full text-xs">
                    <thead className="bg-[#011E58] dark:bg-[#172E56] text-white">
                      <tr>
                        <th className="p-2 text-start font-bold">{t('الصنف المرتجع', 'Returned Item')}</th>
                        <th className="p-2 text-center font-bold">{t('الوحدة', 'Unit')}</th>
                        <th className="p-2 text-center font-bold">{t('الكمية', 'Qty')}</th>
                        <th className="p-2 text-center font-bold">{t('السعر', 'Price')}</th>
                        <th className="p-2 text-center font-bold">{t('الإجمالي', 'Total')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#1B2F52]">
                      {(selectedMovement.sourceReturn.items || []).map((it, idx) => (
                        <tr key={`${it.productId}-${idx}`} className="bg-white dark:bg-[#0E1C36]">
                          <td className="p-2 font-bold text-slate-800 dark:text-[#F3F7FC]">{it.productName}</td>
                          <td className="p-2 text-center">{t(it.unit)}</td>
                          <td className="p-2 text-center font-mono tabular-nums">{formatLocaleNumber(it.quantity)}</td>
                          <td className="p-2 text-center font-mono tabular-nums">{formatLocaleNumber(it.unitPrice)}</td>
                          <td className="p-2 text-center font-mono font-bold tabular-nums">{formatLocaleNumber(it.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 bg-[#EEF3FA]/70 dark:bg-[#132544] p-2.5 rounded-lg border border-[#DCE6F5] dark:border-[#2A436E]">
                  <span>
                    {t('الفاتورة الأصلية:', 'Original Invoice:')}{' '}
                    <strong className="font-mono">{selectedMovement.sourceReturn.originalInvoiceNumber}</strong>
                  </span>
                  <span>
                    {t('إجمالي المرتجع:', 'Return Total:')}{' '}
                    <strong className="font-mono text-[#011E58] dark:text-[#85B8FF]">
                      {invoicesTableHidden ? MASKED_BALANCE_TEXT : `${formatLocaleNumber(selectedMovement.grandTotal)} ${currencyLabel}`}
                    </strong>
                  </span>
                </div>
              </>
            )}

            {selectedMovement.sourceDamaged && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 bg-red-50/70 dark:bg-red-500/10 p-3 rounded-lg border border-red-200 dark:border-red-400/30">
                <div>
                  <span className="block text-[10px] text-slate-500 dark:text-[#97AECE]">{t('الكمية التالفة', 'Damaged Qty')}</span>
                  <span className="font-mono font-black text-red-700 dark:text-rose-300 tabular-nums">
                    {formatLocaleNumber(selectedMovement.quantity || 0)} {selectedMovement.unit ? t(selectedMovement.unit) : ''}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] text-slate-500 dark:text-[#97AECE]">{t('تكلفة التالف المقدرة', 'Estimated Cost')}</span>
                  <span className="font-mono font-black text-slate-900 dark:text-[#F3F7FC] tabular-nums">
                    {invoicesTableHidden ? MASKED_BALANCE_TEXT : `${formatLocaleNumber(selectedMovement.grandTotal)} ${currencyLabel}`}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] text-slate-500 dark:text-[#97AECE]">{t('سُجل بواسطة', 'Recorded By')}</span>
                  <span className="font-bold">{selectedMovement.sourceDamaged.createdBy || '—'}</span>
                </div>
              </div>
            )}

            {selectedMovement.notes && (
              <div className="p-2 rounded bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C] text-slate-700 dark:text-[#DCE6F5]">
                <strong>{t('ملاحظات / السبب:', 'Notes / Reason:')}</strong> {selectedMovement.notes}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-[#21375C]">
              <button
                type="button"
                onClick={() => handlePrintSelectedMovement(selectedMovement)}
                className="h-8 px-3 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] hover:bg-slate-50 dark:hover:bg-[#1A3461] text-slate-800 dark:text-[#F3F7FC] font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{t('طباعة المستند', 'Print Document')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const page = selectedMovement.targetNavPage;
                  setSelectedMovement(null);
                  onNavigate(page);
                }}
                className="h-8 px-3.5 rounded-md bg-[#003589] hover:bg-[#0046B3] text-white dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] font-black inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>{t('فتح الشاشة المختصة', 'Open Full Screen')}</span>
              </button>
            </div>
          </div>
        )}
      </Modal>

      <PrintDocumentModal
        isOpen={Boolean(printModalData)}
        onClose={() => setPrintModalData(null)}
        data={printModalData}
      />

      {/* Windows Desktop Home Manual Receive From Reps Modal */}
      <Modal
        isOpen={isReceiveRepsModalOpen}
        onClose={() => {
          if (!isConfirmingReceiveReps) setIsReceiveRepsModalOpen(false);
        }}
        title={t('استلام من المندوبين — المراجعة والتأكيد اليدوي', 'Receive from Reps — Manual Review & Confirmation')}
        subtitle={t(
          'يعرض فقط العمليات التي قام المندوب بإرسالها فعلياً بانتظار استلام الفرع (مع استبعاد المسودات والمرفوضات وطلبات الإرجاع)',
          'Shows only operations already sent by reps awaiting branch receipt (excludes drafts, rejected items, and return requests)'
        )}
        maxWidth="3xl"
      >
        <div className="space-y-3 text-xs" dir={dir} data-testid="receive-from-reps-modal">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-[#EEF3FA] dark:bg-[#132544] px-3 py-2 rounded-lg border border-[#DCE6F5] dark:border-[#2A436E]">
            <div className="font-bold text-[#011E58] dark:text-[#EEF4FC]">
              {t('العناصر الواردة القابلة للاستلام الآن:', 'Actionable incoming items ready to receive:')}{' '}
              <span className="font-mono font-black">
                {formatLocaleNumber(receiveRepsPreview?.actionableCount ?? windowsIncomingFromRepsCount)}
              </span>
            </div>
            <button
              type="button"
              disabled={isLoadingReceiveRepsPreview || isConfirmingReceiveReps}
              onClick={() => void loadReceiveFromRepsPreview()}
              className="h-7 px-2.5 rounded-md border border-[#B8CAE8] dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] text-[#011E58] dark:text-[#85B8FF] font-bold inline-flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-[#1A3461] disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingReceiveRepsPreview ? 'animate-spin' : ''}`} />
              <span>{t('فحص الوارد الآن', 'Check Incoming')}</span>
            </button>
          </div>

          {receiveRepsPreviewError && (
            <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-red-800 font-bold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{receiveRepsPreviewError}</span>
            </div>
          )}

          {receiveRepsActionError && (
            <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-300 text-amber-950 font-bold flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700" />
              <span>{receiveRepsActionError}</span>
            </div>
          )}

          {/* Result summary after execution */}
          {receiveRepsResult && (
            <div
              data-testid="receive-from-reps-result"
              className={`p-3 rounded-lg border space-y-2.5 ${
                receiveRepsResult.nothingAvailable
                  ? 'bg-slate-50 border-slate-200 text-slate-800'
                  : receiveRepsResult.allSucceeded
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                  : 'bg-amber-50 border-amber-300 text-amber-950'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-black text-sm">
                  {receiveRepsResult.allSucceeded ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  ) : (
                    <XCircle className="w-4 h-4 text-amber-700 shrink-0" />
                  )}
                  <span>{receiveRepsResult.statusMessageAr}</span>
                </div>
                {receiveRepsResult.receivedAt && (
                  <span className="font-mono text-[10px] opacity-80">
                    {formatLocaleDate(receiveRepsResult.receivedAt)}
                  </span>
                )}
              </div>

              {!receiveRepsResult.nothingAvailable && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div className="bg-white/85 px-2.5 py-1.5 rounded border border-emerald-200">
                    <span className="block text-[10px] text-slate-600">{t('فواتير البيع', 'Sales Invoices')}</span>
                    <strong className="font-mono text-sm text-[#011E58]">
                      {formatLocaleNumber(receiveRepsResult.summary.salesCount)}
                    </strong>
                  </div>
                  <div className="bg-white/85 px-2.5 py-1.5 rounded border border-emerald-200">
                    <span className="block text-[10px] text-slate-600">{t('فواتير الشراء', 'Purchase Invoices')}</span>
                    <strong className="font-mono text-sm text-[#011E58]">
                      {formatLocaleNumber(receiveRepsResult.summary.purchasesCount)}
                    </strong>
                  </div>
                  <div className="bg-white/85 px-2.5 py-1.5 rounded border border-emerald-200">
                    <span className="block text-[10px] text-slate-600">{t('إجمالي الفواتير', 'Total Invoices')}</span>
                    <strong className="font-mono text-sm text-emerald-800">
                      {formatLocaleNumber(receiveRepsResult.summary.totalInvoicesCount)}
                    </strong>
                  </div>
                  <div className="bg-white/85 px-2.5 py-1.5 rounded border border-emerald-200">
                    <span className="block text-[10px] text-slate-600">{t('تحصيلات / تحويلات', 'Collections / Transfers')}</span>
                    <strong className="font-mono text-sm text-slate-800">
                      {formatLocaleNumber(
                        receiveRepsResult.summary.collectionsCount + receiveRepsResult.summary.cashTransfersCount
                      )}
                    </strong>
                  </div>
                </div>
              )}

              {receiveRepsResult.succeededItems.length > 0 && (
                <div className="text-[11px] space-y-1">
                  <div className="font-bold text-emerald-900">
                    {t('العمليات التي تم استلامها:', 'Successfully received operations:')} (
                    {formatLocaleNumber(receiveRepsResult.succeededItems.length)})
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {receiveRepsResult.succeededItems.map((it) => (
                      <span
                        key={`${it.type}-${it.id}`}
                        className="px-1.5 py-0.5 rounded bg-white border border-emerald-200 font-mono text-[10px] font-bold"
                      >
                        {it.label || it.id}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {receiveRepsResult.failedItems.length > 0 && (
                <div className="p-2 rounded bg-red-50 border border-red-200 text-red-900 space-y-1.5">
                  <div className="font-black text-[11px]">
                    {t('عمليات تعذر استلامها:', 'Operations that failed to receive:')} (
                    {formatLocaleNumber(receiveRepsResult.failedItems.length)})
                  </div>
                  <ul className="space-y-1 text-[11px]">
                    {receiveRepsResult.failedItems.map((f) => (
                      <li key={`${f.type}-${f.id}`} className="flex items-center justify-between gap-2">
                        <span className="font-mono font-bold">{f.label || f.id}</span>
                        <span>{f.error}</span>
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    disabled={isConfirmingReceiveReps || isSyncing}
                    onClick={() => void handleConfirmReceiveFromReps(true)}
                    data-testid="retry-failed-receive-from-reps-btn"
                    className="h-8 px-3 rounded-md bg-red-700 hover:bg-red-800 text-white font-black inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <RotateCw className={`w-3.5 h-3.5 ${isConfirmingReceiveReps ? 'animate-spin' : ''}`} />
                    <span>{t('إعادة محاولة العمليات الفاشلة فقط', 'Retry Failed Operations Only')}</span>
                  </button>
                </div>
              )}

              {receiveRepsResult.summary.totalInvoicesCount > 0 && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {receiveRepsResult.summary.salesCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsReceiveRepsModalOpen(false);
                        onNavigate('sales-invoices');
                      }}
                      className="h-7 px-2.5 rounded bg-[#003589] text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>{t('عرض فواتير المبيعات المستلمة', 'View Received Sales Invoices')}</span>
                    </button>
                  )}
                  {receiveRepsResult.summary.purchasesCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsReceiveRepsModalOpen(false);
                        onNavigate('purchase-invoices');
                      }}
                      className="h-7 px-2.5 rounded bg-[#146C53] text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>{t('عرض فواتير المشتريات المستلمة', 'View Received Purchase Invoices')}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Pending Preview List */}
          {isLoadingReceiveRepsPreview && !receiveRepsPreview ? (
            <div className="py-8 text-center text-slate-500 font-bold">
              {t('جاري فحص العمليات المرسلة من المندوبين...', 'Checking sent operations from representatives...')}
            </div>
          ) : receiveRepsPreview && !receiveRepsPreview.hasPendingItems ? (
            <div
              data-testid="receive-from-reps-empty"
              className="py-6 px-4 rounded-lg border border-dashed border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#132544] text-center space-y-1"
            >
              <Inbox className="w-6 h-6 mx-auto text-slate-400" />
              <div className="font-black text-slate-700 dark:text-[#F3F7FC]">
                {receiveRepsPreview.noPendingMessage || t('لا توجد عمليات جديدة للاستلام', 'No new operations to receive')}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-[#97AECE]">
                {t(
                  'تظهر هنا فقط العمليات التي ضغط المندوب على «إرسال» فيها، بينما تبقى المسودات والمرفوضات خارج الاستلام المجمع.',
                  'Only operations explicitly sent by reps appear here; unsent drafts and rejected items remain excluded.'
                )}
              </p>
            </div>
          ) : receiveRepsPreview ? (
            <div className="space-y-3">
              {/* Summary Breakdown */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="p-2 rounded-lg bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C]">
                  <span className="block text-[10px] text-slate-500">{t('دفعات المناديب', 'Rep Batches')}</span>
                  <strong className="font-mono text-sm text-[#011E58] dark:text-[#F3F7FC]">
                    {formatLocaleNumber(receiveRepsPreview.summary.dispatchBatchesCount)}
                  </strong>
                </div>
                <div className="p-2 rounded-lg bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C]">
                  <span className="block text-[10px] text-slate-500">{t('فواتير البيع', 'Sales Invoices')}</span>
                  <strong className="font-mono text-sm text-[#003589] dark:text-[#85B8FF]">
                    {formatLocaleNumber(receiveRepsPreview.summary.salesCount)}
                  </strong>
                </div>
                <div className="p-2 rounded-lg bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C]">
                  <span className="block text-[10px] text-slate-500">{t('فواتير الشراء', 'Purchase Invoices')}</span>
                  <strong className="font-mono text-sm text-[#146C53] dark:text-emerald-400">
                    {formatLocaleNumber(receiveRepsPreview.summary.purchasesCount)}
                  </strong>
                </div>
                <div className="p-2 rounded-lg bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C]">
                  <span className="block text-[10px] text-slate-500">{t('تحصيلات / تحويلات', 'Collections / Cash')}</span>
                  <strong className="font-mono text-sm text-slate-800 dark:text-[#F3F7FC]">
                    {formatLocaleNumber(
                      receiveRepsPreview.summary.collectionsCount + receiveRepsPreview.summary.cashTransfersCount
                    )}
                  </strong>
                </div>
              </div>

              {/* Batches */}
              {receiveRepsPreview.items.dispatchBatches.length > 0 && (
                <div className="border border-slate-200 dark:border-[#21375C] rounded-lg overflow-hidden">
                  <div className="bg-[#011E58] text-white px-3 py-1.5 font-bold flex items-center justify-between">
                    <span>{t('دفعات العمليات المرسلة من المناديب', 'Sent Representative Sync Batches')}</span>
                    <span className="font-mono">{formatLocaleNumber(receiveRepsPreview.items.dispatchBatches.length)}</span>
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-[#1B2F52] max-h-44 overflow-y-auto">
                    {receiveRepsPreview.items.dispatchBatches.map((b) => (
                      <div key={b.id} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="font-mono font-black text-[#011E58] dark:text-[#F3F7FC]">
                            {b.batchNumber} · {b.representativeName || b.senderName}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-[#97AECE]">
                            {t('بيع:', 'Sales:')} {formatLocaleNumber(b.salesCount)}
                            {' · '}
                            {t('شراء:', 'Purchases:')} {formatLocaleNumber(b.purchasesCount || 0)}
                            {' · '}
                            {t('تحصيل:', 'Collections:')} {formatLocaleNumber(b.collectionsCount)}
                            {b.returnsCount > 0 ? ` · ${t('مرتجع:', 'Returns:')} ${formatLocaleNumber(b.returnsCount)}` : ''}
                          </div>
                        </div>
                        <div className="text-end font-mono">
                          <div className="font-black text-slate-900 dark:text-[#F3F7FC]">
                            {formatLocaleNumber(b.totalAmount)} {currencyLabel}
                          </div>
                          <div className="text-[10px] text-slate-500">{b.receiptStatus}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Rep-Sent Purchase Invoices */}
              {receiveRepsPreview.items.purchaseInvoices.length > 0 && (
                <div className="border border-slate-200 dark:border-[#21375C] rounded-lg overflow-hidden">
                  <div className="bg-[#146C53] text-white px-3 py-1.5 font-bold flex items-center justify-between">
                    <span>{t('فواتير الشراء المرسلة من المناديب', 'Purchase Invoices Sent by Reps')}</span>
                    <span className="font-mono">{formatLocaleNumber(receiveRepsPreview.items.purchaseInvoices.length)}</span>
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-[#1B2F52] max-h-40 overflow-y-auto">
                    {receiveRepsPreview.items.purchaseInvoices.map((inv) => (
                      <div key={inv.id} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="font-mono font-black text-[#011E58] dark:text-[#F3F7FC]">
                            {inv.invoiceNumber} · {inv.representativeName || t('مندوب', 'Rep')}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-[#97AECE]">
                            {inv.supplierName} · {inv.date} · {formatLocaleNumber(inv.itemsCount)} {t('صنف', 'items')}
                          </div>
                        </div>
                        <div className="font-mono font-black text-slate-900 dark:text-[#F3F7FC]">
                          {formatLocaleNumber(inv.grandTotal)} {currencyLabel}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Rep-to-Owner Cash Transfers */}
              {receiveRepsPreview.items.cashTransfers.length > 0 && (
                <div className="border border-slate-200 dark:border-[#21375C] rounded-lg overflow-hidden">
                  <div className="bg-[#2D4570] text-white px-3 py-1.5 font-bold flex items-center justify-between">
                    <span>{t('التحويلات النقدية المرسلة من المناديب', 'Cash Remittances Sent by Reps')}</span>
                    <span className="font-mono">{formatLocaleNumber(receiveRepsPreview.items.cashTransfers.length)}</span>
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-[#1B2F52] max-h-36 overflow-y-auto">
                    {receiveRepsPreview.items.cashTransfers.map((tr) => (
                      <div key={tr.id} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="font-mono font-black text-[#011E58] dark:text-[#F3F7FC]">
                            {tr.transferNumber} · {tr.senderName}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-[#97AECE]">
                            {tr.date}{tr.notes ? ` · ${tr.notes}` : ''}
                          </div>
                        </div>
                        <div className="font-mono font-black text-emerald-700 dark:text-emerald-400">
                          {formatLocaleNumber(tr.amount)} {currencyLabel}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {canConfirmPurchasesOnReceive && receiveRepsPreview.items.purchaseInvoices.length > 0 && (
                <label className="flex items-center gap-2 p-2.5 rounded-lg bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmPurchaseOnReceive}
                    onChange={(e) => setConfirmPurchaseOnReceive(e.target.checked)}
                    className="rounded border-slate-300 text-[#003589]"
                  />
                  <span className="font-bold text-slate-800 dark:text-[#F3F7FC]">
                    {t(
                      'اعتماد وترحيل فواتير الشراء الواردة للمخزون وحساب الموردين فور الاستلام (بدون اختيارها تبقى كمستلمة قيد المراجعة)',
                      'Confirm and post incoming purchase invoices to stock & supplier accounts immediately upon receipt'
                    )}
                  </span>
                </label>
              )}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-[#21375C]">
            <button
              type="button"
              disabled={isConfirmingReceiveReps}
              onClick={() => setIsReceiveRepsModalOpen(false)}
              className="h-9 px-3 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] text-slate-700 dark:text-[#F3F7FC] font-bold hover:bg-slate-50 cursor-pointer disabled:opacity-50"
            >
              {t('إغلاق', 'Close')}
            </button>
            <button
              type="button"
              disabled={
                isConfirmingReceiveReps ||
                isSyncing ||
                isLoadingReceiveRepsPreview ||
                !receiveRepsPreview?.hasPendingItems
              }
              onClick={() => void handleConfirmReceiveFromReps(false)}
              data-testid="confirm-receive-from-reps-btn"
              className="h-9 px-4 rounded-md bg-[#0A4D68] hover:bg-[#0C5E7F] text-white font-black inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>
                {isConfirmingReceiveReps
                  ? t('جاري الاستلام...', 'Receiving...')
                  : t('تأكيد واستلام الكل', 'Confirm & Receive All')}
              </span>
            </button>
          </div>
        </div>
      </Modal>

      {/* Admin-Only Sales Indicators Visibility Settings Modal */}
      {isAdminUser && (
        <Modal
          isOpen={isSalesIndicatorsModalOpen}
          onClose={() => {
            if (!isSavingIndicators) setIsSalesIndicatorsModalOpen(false);
          }}
          title={t('إعدادات مؤشرات المبيعات', 'Sales Indicators Settings')}
        >
          <div className="space-y-3 text-xs" dir={dir} data-testid="sales-indicators-settings-modal">
            <p className="text-[11px] text-slate-600 dark:text-[#A9BCD9] leading-relaxed">
              {t(
                'مؤشر «مبيعات الجملة» يظهر افتراضيًا دائمًا. تحكّم في ظهور «مبيعات القطاعي» و«الإجمالي للجملة والقطاعي» لجميع المستخدمين:',
                'Wholesale Sales is always visible by default. Configure visibility of Retail Sales and Wholesale & Retail Total for all users:'
              )}
            </p>

            {/* Retail Mode */}
            <div className="p-2.5 rounded-lg border border-slate-200 dark:border-[#21375C] bg-slate-50/80 dark:bg-[#10203D] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-black text-[#011E58] dark:text-[#EEF4FC]">
                  {t('مبيعات القطاعي', 'Retail Sales')}
                </span>
                <span className="text-[10px] font-bold text-slate-500 dark:text-[#97AECE]">
                  {hasRetailActivity
                    ? t('يوجد نشاط قطاعي في الفترة', 'Retail activity detected')
                    : t('لا توجد مبيعات قطاعي في الفترة', 'No retail sales in period')}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { value: 'auto', label: t('تلقائي (حسب النشاط)', 'Auto (by activity)') },
                    { value: 'show', label: t('إظهار دائمًا', 'Always Show') },
                    { value: 'hide', label: t('إخفاء يدوي', 'Manual Hide') },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    data-testid={`indicator-retail-mode-${opt.value}`}
                    onClick={() => setDraftRetailMode(opt.value)}
                    className={`h-8 px-2 rounded-md border text-[11px] font-bold transition-colors cursor-pointer ${
                      draftRetailMode === opt.value
                        ? 'bg-[#011E58] text-white border-[#011E58] dark:bg-[#1659C8] dark:border-[#60A5FA]/60'
                        : 'bg-white dark:bg-[#0E1C36] text-slate-700 dark:text-[#DCE6F5] border-slate-300 dark:border-[#2A436E] hover:bg-slate-100 dark:hover:bg-[#172E56]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Combined Mode */}
            <div className="p-2.5 rounded-lg border border-slate-200 dark:border-[#21375C] bg-slate-50/80 dark:bg-[#10203D] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-black text-[#011E58] dark:text-[#EEF4FC]">
                  {t('الإجمالي للجملة والقطاعي', 'Wholesale & Retail Total')}
                </span>
                <span className="text-[10px] font-bold text-slate-500 dark:text-[#97AECE]">
                  {hasWholesaleActivity && hasRetailActivity
                    ? t('يوجد نشاط في القناتين', 'Both channels active')
                    : t('لا يوجد نشاط مكتمل في القناتين', 'Needs both channels active')}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { value: 'auto', label: t('تلقائي (القناتين)', 'Auto (both active)') },
                    { value: 'show', label: t('إظهار دائمًا', 'Always Show') },
                    { value: 'hide', label: t('إخفاء يدوي', 'Manual Hide') },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    data-testid={`indicator-combined-mode-${opt.value}`}
                    onClick={() => setDraftCombinedMode(opt.value)}
                    className={`h-8 px-2 rounded-md border text-[11px] font-bold transition-colors cursor-pointer ${
                      draftCombinedMode === opt.value
                        ? 'bg-[#011E58] text-white border-[#011E58] dark:bg-[#1659C8] dark:border-[#60A5FA]/60'
                        : 'bg-white dark:bg-[#0E1C36] text-slate-700 dark:text-[#DCE6F5] border-slate-300 dark:border-[#2A436E] hover:bg-slate-100 dark:hover:bg-[#172E56]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {indicatorsSaveError && (
              <div className="p-2 rounded-md bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-700/50 text-rose-800 dark:text-rose-200 text-[11px] font-bold">
                {indicatorsSaveError}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-[#21375C]">
              <button
                type="button"
                disabled={isSavingIndicators}
                onClick={() => {
                  setDraftRetailMode('auto');
                  setDraftCombinedMode('auto');
                }}
                className="h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] text-[#003589] dark:text-[#85B8FF] text-[11px] font-bold hover:bg-slate-50 cursor-pointer disabled:opacity-50"
              >
                {t('إعادة للوضع التلقائي', 'Reset to Auto')}
              </button>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={isSavingIndicators}
                  onClick={() => setIsSalesIndicatorsModalOpen(false)}
                  className="h-8 px-3 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] text-slate-700 dark:text-[#F3F7FC] text-[11px] font-bold hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                >
                  {t('إلغاء', 'Cancel')}
                </button>
                <button
                  type="button"
                  disabled={isSavingIndicators}
                  onClick={() => void handleSaveSalesIndicators()}
                  data-testid="sales-indicators-save-btn"
                  className="h-8 px-3.5 rounded-md bg-[#011E58] hover:bg-[#003589] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] text-white text-[11px] font-black cursor-pointer disabled:opacity-50"
                >
                  {isSavingIndicators ? t('جاري الحفظ...', 'Saving...') : t('حفظ الإعدادات', 'Save Settings')}
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};


