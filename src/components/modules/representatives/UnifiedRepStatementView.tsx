import React, { useState, useEffect, useCallback } from 'react';
import { useCursorEndpointPagination } from '../../../hooks/useCursorEndpointPagination';
import {
  RefreshCw,
  Printer,
  Download,
  Search,
  Package,
  Wallet,
  CheckCircle2,
  AlertTriangle,
  ArrowLeftRight,
  AlertCircle,
} from 'lucide-react';
import { apiRequest } from '../../../services/api';
import { useData } from '../../../context/DataContext';
import { useAuth } from '../../../context/AuthContext';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleNumber } from '../../../i18n/translator';
import { exportToExcel } from '../../common/ExcelExporter';
import { PrintDocumentModal, PrintData } from '../../common/PrintDocument';
import { TransferOrderLedgerModal } from './TransferOrderLedgerModal';

interface UnifiedStatementResponse {
  representative: {
    id?: string;
    name?: string;
    code?: string;
    phone?: string;
  };
  filters: {
    dateFrom: string;
    dateTo: string;
    search: string;
    transferNumber: string;
  };
  redactedForRole: boolean;
  goodsCustody: {
    vanWarehouseId?: string;
    totals: {
      totalReceivedQty: number;
      totalPendingReceiveQty: number;
      totalSoldQty: number;
      totalCustomerReturnsQty: number;
      totalReturnedToWarehouseQty: number;
      totalReductionsQty: number;
      totalRemainingCustodyQty: number;
      totalVanPhysicalQty: number;
      totalCustodyCostValue?: number;
    };
    itemsSummary: Array<{
      productId: string;
      productName: string;
      unit: string;
      receivedQty: number;
      deliveredQty: number;
      returnedQty: number;
      remainingCustodyQty: number;
      vanPhysicalQty: number;
      custodyValueAtCost?: number;
    }>;
    ledger: Array<{
      date: string;
      docType: string;
      docNumber: string;
      productName?: string;
      customerName?: string;
      quantityIn?: number;
      quantityOut?: number;
      balanceAfter?: number;
      notes?: string;
      linkedRepTransferId?: string;
      linkedRepTransferNumber?: string;
    }>;
  };
  financialCustody: {
    custodyCashbox?: {
      id: string;
      name: string;
      balance: number;
    } | null;
    summary: {
      openingBalance: number;
      receivedCustody: number;
      collections: number;
      approvedExpenses: number;
      deposits: number;
      settlementsIn: number;
      settlementsOut: number;
      reversalsNet: number;
      closingBalance: number;
      currentCashboxBalance: number;
    };
    entries: Array<{
      id: string;
      entryNumber: string;
      entryDate: string;
      entryType: string;
      direction: 'in' | 'out';
      amount: number;
      balanceAfter: number;
      runningBalance?: number;
      relatedTransferNumber?: string;
      relatedInvoiceNumber?: string;
      relatedCustomerName?: string;
      linkedRepTransferId?: string;
      linkedRepTransferNumber?: string;
      notes?: string;
    }>;
  };
  reconciliation: {
    isUnfilteredPeriod: boolean;
    financialCashboxBalance: number;
    financialStatementClosing: number;
    financialDifference: number;
    financialMatched: boolean;
    goodsVanPhysicalQty: number;
    goodsCalculatedRemainingQty: number;
    goodsDifference: number;
    goodsMatched: boolean;
  };
}

interface UnifiedRepStatementViewProps {
  isRepMode?: boolean;
  initialRepId?: string;
}

const ENTRY_TYPE_LABELS: Record<string, string> = {
  opening: 'رصيد افتتاحي',
  handover_in: 'استلام عهدة',
  transfer_in: 'تحويل وارد',
  collection_in: 'تحصيل عميل',
  deposit_out: 'توريد نقدي',
  transfer_out: 'تحويل صادر',
  expense_out: 'مصروف معتمد',
  settlement_in: 'تسوية مدينة (+)',
  settlement_out: 'تسوية دائنة (-)',
  return_to_cashbox: 'إرجاع عهدة للخزينة',
  reversal: 'قيد عكسي',
};

export const UnifiedRepStatementView: React.FC<UnifiedRepStatementViewProps> = ({
  isRepMode = false,
  initialRepId = '',
}) => {
  const { representatives = [], settings } = useData();
  const { currentUser, hasPermission } = useAuth();
  const { t } = usePreferences();
  const currency = settings.currency || 'ج.م';
  const canPrintDoc =
    currentUser?.role === 'admin' ||
    hasPermission('canPrint') ||
    currentUser?.role === 'representative';

  const [selectedRepId, setSelectedRepId] = useState<string>(initialRepId);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [search, setSearch] = useState('');
  const [transferNumber, setTransferNumber] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statement, setStatement] = useState<UnifiedStatementResponse | null>(null);
  const [ledgerTransferId, setLedgerTransferId] = useState<string | null>(null);
  const [printData, setPrintData] = useState<PrintData | null>(null);

  useEffect(() => {
    if (!isRepMode && !selectedRepId && representatives.length > 0) {
      setSelectedRepId(initialRepId || representatives[0].id);
    }
  }, [isRepMode, selectedRepId, initialRepId, representatives]);

  const loadStatement = useCallback(async () => {
    if (!isRepMode && !selectedRepId) return;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (!isRepMode && selectedRepId) params.set('representativeId', selectedRepId);
      if (dateFrom) params.set('dateFrom', dateFrom);
      if (dateTo) params.set('dateTo', dateTo);
      if (search.trim()) params.set('search', search.trim());
      if (transferNumber.trim()) params.set('transferNumber', transferNumber.trim());
      const res = await apiRequest<UnifiedStatementResponse>(
        `/api/inventory/rep-account-statement?${params.toString()}`
      );
      setStatement(res);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('تعذر تحميل كشف حساب المندوب الموحد', 'Failed to load unified rep account statement')
      );
      setStatement(null);
    } finally {
      setLoading(false);
    }
  }, [isRepMode, selectedRepId, dateFrom, dateTo, search, transferNumber, t]);

  useEffect(() => {
    loadStatement();
  }, [loadStatement]);

  const goodsLedgerPage = useCursorEndpointPagination<UnifiedStatementResponse['goodsCustody']['ledger'][number]>({
    endpoint: '/api/inventory/rep-account-statement/page',
    queryParams: {
      section: 'goods_ledger',
      representativeId: !isRepMode && selectedRepId ? selectedRepId : undefined,
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
      search: search.trim() || undefined,
      transferNumber: transferNumber.trim() || undefined,
    },
    enabled: Boolean(statement && (isRepMode || selectedRepId)),
    pageSize: 30,
    fallbackItems: statement?.goodsCustody?.ledger || [],
    getRowKey: (l, idx) => `${l.docNumber}-${idx}`,
  });

  const financialEntriesPage = useCursorEndpointPagination<UnifiedStatementResponse['financialCustody']['entries'][number]>({
    endpoint: '/api/inventory/rep-account-statement/page',
    queryParams: {
      section: 'financial_entries',
      representativeId: !isRepMode && selectedRepId ? selectedRepId : undefined,
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
      search: search.trim() || undefined,
      transferNumber: transferNumber.trim() || undefined,
    },
    enabled: Boolean(statement && (isRepMode || selectedRepId)),
    pageSize: 30,
    fallbackItems: statement?.financialCustody?.entries || [],
    getRowKey: (e) => String(e.id),
  });

  const fmtMoney = (v?: number) => `${formatLocaleNumber(Number(v || 0))} ${t(currency)}`;
  const fmtQty = (v?: number) => formatLocaleNumber(Number(v || 0));

  const handleExportExcel = () => {
    if (!statement) return;
    const headers = [
      t('القسم', 'Section'),
      t('التاريخ', 'Date'),
      t('رقم العملية', 'Doc #'),
      t('البيان', 'Description'),
      t('أمر التحويل المرتبط', 'Linked Transfer #'),
      t('داخل (+)', 'In (+)'),
      t('خارج (-)', 'Out (-)'),
      t('الرصيد بعد الحركة', 'Balance After'),
    ];
    const goodsRows = statement.goodsCustody.ledger.map((l) => [
      t('عهدة بضاعة', 'Goods'),
      l.date || '',
      l.docNumber || '',
      `${l.docType || ''} ${l.productName || ''} ${l.customerName || ''}`.trim(),
      l.linkedRepTransferNumber || '',
      Number(l.quantityIn || 0),
      Number(l.quantityOut || 0),
      Number(l.balanceAfter || 0),
    ]);
    const finRows = statement.financialCustody.entries.map((e) => [
      t('عهدة مالية', 'Financial'),
      e.entryDate || '',
      e.entryNumber || '',
      `${ENTRY_TYPE_LABELS[e.entryType] || e.entryType} ${e.relatedInvoiceNumber || ''} ${e.relatedCustomerName || ''} ${e.notes || ''}`.trim(),
      e.linkedRepTransferNumber || '',
      e.direction === 'in' ? Number(e.amount || 0) : 0,
      e.direction === 'out' ? Number(e.amount || 0) : 0,
      Number(e.runningBalance ?? e.balanceAfter ?? 0),
    ]);
    exportToExcel(
      `كشف_حساب_موحد_${statement.representative.name || selectedRepId || 'rep'}`,
      headers,
      [...goodsRows, ...finRows]
    );
  };

  const handlePrint = () => {
    if (!statement) return;
    const period =
      dateFrom || dateTo ? `${dateFrom || '—'} → ${dateTo || '—'}` : undefined;
    setPrintData({
      title: t('كشف حساب المندوب الموحد (بضاعة + مالية)', 'Unified Representative Account Statement'),
      docNumber: statement.representative.code || statement.representative.id || 'REP',
      docType: t('كشف حساب موحد', 'Unified Statement'),
      date: new Date().toISOString().split('T')[0],
      statementPeriod: period,
      partyName: statement.representative.name || '',
      partyPhone: statement.representative.phone || '',
      representativeName: statement.representative.name || '',
      previousBalance: statement.financialCustody.summary.openingBalance,
      currentBalance: statement.financialCustody.summary.closingBalance,
      grandTotal: statement.financialCustody.summary.closingBalance,
      statementRows: [
        ...statement.goodsCustody.ledger.map((l) => ({
          date: l.date,
          docNumber: l.docNumber,
          type: `[${t('بضاعة', 'Goods')}] ${l.docType}`,
          description: `${l.productName || ''} ${l.linkedRepTransferNumber ? `(${t('تحويل:', 'TR:')} ${l.linkedRepTransferNumber})` : ''}`.trim(),
          debit: Number(l.quantityIn || 0),
          credit: Number(l.quantityOut || 0),
          balanceAfter: Number(l.balanceAfter || 0),
        })),
        ...statement.financialCustody.entries.map((e) => ({
          date: e.entryDate,
          docNumber: e.entryNumber,
          type: `[${t('مالي', 'Cash')}] ${ENTRY_TYPE_LABELS[e.entryType] || e.entryType}`,
          description: `${e.notes || ''} ${e.linkedRepTransferNumber ? `(${t('تحويل:', 'TR:')} ${e.linkedRepTransferNumber})` : ''}`.trim(),
          debit: e.direction === 'in' ? Number(e.amount || 0) : 0,
          credit: e.direction === 'out' ? Number(e.amount || 0) : 0,
          balanceAfter: Number(e.runningBalance ?? e.balanceAfter ?? 0),
        })),
      ],
      notes: `${t('المتبقي من البضاعة:', 'Remaining Goods:')} ${fmtQty(statement.goodsCustody.totals.totalRemainingCustodyQty)} | ${t('الرصيد المالي:', 'Financial Balance:')} ${fmtMoney(statement.financialCustody.summary.closingBalance)}`,
    });
  };

  return (
    <div className="space-y-3 text-xs">
      {/* Header & Filters */}
      <div className="bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] rounded-xl p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-black text-[#011E58] dark:text-[#F3F7FC]">
              {t('كشف حساب المندوب الموحد (عهدة البضاعة + العهدة المالية)', 'Unified Representative Account Statement (Goods + Financial)')}
            </h3>
            <p className="text-[11px] text-slate-500">
              {t('عرض متكامل وقابل للمطابقة والربط المباشر بدفاتر أوامر التحويل', 'Complete reconciled view linked bidirectionally with transfer order ledgers')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 no-print">
            <button
              type="button"
              onClick={loadStatement}
              disabled={loading}
              className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              {t('تحديث', 'Refresh')}
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              disabled={!statement}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              {t('تصدير Excel', 'Export Excel')}
            </button>
            {canPrintDoc && (
              <button
                type="button"
                onClick={handlePrint}
                disabled={!statement}
                className="px-3 py-1.5 rounded-lg bg-[#011E58] hover:bg-[#003589] text-white font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <Printer className="w-3.5 h-3.5" />
                {t('طباعة', 'Print')}
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 no-print">
          {!isRepMode && (
            <select
              value={selectedRepId}
              onChange={(e) => setSelectedRepId(e.target.value)}
              className="h-9 px-2.5 rounded-lg border border-slate-300 bg-white dark:bg-[#132544] font-bold"
            >
              {representatives.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} {r.code ? `(${r.code})` : ''}
                </option>
              ))}
            </select>
          )}
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="h-9 px-2.5 rounded-lg border border-slate-300 bg-white dark:bg-[#132544]"
            title={t('من تاريخ', 'Date From')}
          />
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="h-9 px-2.5 rounded-lg border border-slate-300 bg-white dark:bg-[#132544]"
            title={t('إلى تاريخ', 'Date To')}
          />
          <input
            type="text"
            value={transferNumber}
            onChange={(e) => setTransferNumber(e.target.value)}
            placeholder={t('رقم أمر التحويل...', 'Transfer order #...')}
            className="h-9 px-2.5 rounded-lg border border-slate-300 bg-white dark:bg-[#132544]"
          />
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute top-2.5 right-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('بحث برقم العملية أو البيان...', 'Search doc # or text...')}
              className="h-9 w-full pr-8 pl-2.5 rounded-lg border border-slate-300 bg-white dark:bg-[#132544]"
            />
          </div>
        </div>
      </div>

      {loading && (
        <div className="py-10 text-center font-bold text-slate-500 flex items-center justify-center gap-2">
          <RefreshCw className="w-4 h-4 animate-spin text-[#003589]" />
          <span>{t('جاري تحميل كشف الحساب الموحد...', 'Loading unified statement...')}</span>
        </div>
      )}

      {!loading && error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 font-bold flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {!loading && statement && (
        <div className="space-y-3">
          {/* Reconciliation Status */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            <div
              className={`p-3 rounded-xl border flex items-center justify-between gap-2 ${
                statement.reconciliation.goodsMatched
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <div className="flex items-center gap-2">
                {statement.reconciliation.goodsMatched ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-600" />
                )}
                <div>
                  <div className="font-black">{t('مطابقة عهدة البضاعة', 'Goods Custody Reconciliation')}</div>
                  <div className="text-[11px] tabular-nums">
                    {t('الفعلي بالسيارة:', 'Van Physical:')} {fmtQty(statement.reconciliation.goodsVanPhysicalQty)} ·{' '}
                    {t('المحسوب بالكشف:', 'Calculated:')} {fmtQty(statement.reconciliation.goodsCalculatedRemainingQty)}
                  </div>
                </div>
              </div>
              <div className="font-mono font-black">
                {statement.reconciliation.goodsMatched
                  ? t('متطابق', 'Matched')
                  : `${t('فرق:', 'Diff:')} ${fmtQty(statement.reconciliation.goodsDifference)}`}
              </div>
            </div>

            <div
              className={`p-3 rounded-xl border flex items-center justify-between gap-2 ${
                statement.reconciliation.financialMatched
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <div className="flex items-center gap-2">
                {statement.reconciliation.financialMatched ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-600" />
                )}
                <div>
                  <div className="font-black">{t('مطابقة العهدة المالية', 'Financial Custody Reconciliation')}</div>
                  <div className="text-[11px] tabular-nums">
                    {t('رصيد السجل:', 'Balance:')} {fmtMoney(statement.reconciliation.financialCashboxBalance)} ·{' '}
                    {t('خاتمة الكشف:', 'Closing:')} {fmtMoney(statement.reconciliation.financialStatementClosing)}
                  </div>
                </div>
              </div>
              <div className="font-mono font-black">
                {statement.reconciliation.financialMatched
                  ? t('متطابق', 'Matched')
                  : `${t('فرق:', 'Diff:')} ${fmtMoney(statement.reconciliation.financialDifference)}`}
              </div>
            </div>
          </div>

          {/* SECTION 1: Goods Custody */}
          <div className="bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] rounded-xl overflow-hidden">
            <div className="px-3 py-2 bg-[#EEF3FA] dark:bg-[#132544] border-b border-[#DCE6F5] dark:border-[#21375C] flex items-center gap-1.5 font-black text-[#011E58] dark:text-white">
              <Package className="w-4 h-4" />
              <span>{t('عهدة البضاعة', 'Goods Custody')}</span>
            </div>
            <div className="p-3 space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 tabular-nums">
                <div className="p-2.5 rounded-lg border border-slate-200 bg-slate-50">
                  <div className="text-[10px] text-slate-500">{t('المستلم', 'Received')}</div>
                  <div className="font-black text-sm text-blue-900">{fmtQty(statement.goodsCustody.totals.totalReceivedQty)}</div>
                </div>
                <div className="p-2.5 rounded-lg border border-slate-200 bg-slate-50">
                  <div className="text-[10px] text-slate-500">{t('المباع', 'Sold')}</div>
                  <div className="font-black text-sm text-emerald-700">{fmtQty(statement.goodsCustody.totals.totalSoldQty)}</div>
                </div>
                <div className="p-2.5 rounded-lg border border-slate-200 bg-slate-50">
                  <div className="text-[10px] text-slate-500">{t('مرتجعات العملاء', 'Customer Returns')}</div>
                  <div className="font-black text-sm text-amber-700">{fmtQty(statement.goodsCustody.totals.totalCustomerReturnsQty)}</div>
                </div>
                <div className="p-2.5 rounded-lg border border-slate-200 bg-slate-50">
                  <div className="text-[10px] text-slate-500">{t('المرتجع للمخزن', 'Returned to Warehouse')}</div>
                  <div className="font-black text-sm text-indigo-700">{fmtQty(statement.goodsCustody.totals.totalReturnedToWarehouseQty)}</div>
                </div>
                <div className="p-2.5 rounded-lg border border-[#011E58]/20 bg-[#011E58]/5">
                  <div className="text-[10px] text-[#011E58]">{t('المتبقي', 'Remaining')}</div>
                  <div className="font-black text-sm text-[#011E58]">{fmtQty(statement.goodsCustody.totals.totalRemainingCustodyQty)}</div>
                </div>
              </div>

              {!statement.redactedForRole && typeof statement.goodsCustody.totals.totalCustodyCostValue === 'number' && (
                <div className="text-[11px] font-bold text-slate-600 tabular-nums">
                  {t('إجمالي قيمة عهدة البضاعة بالتكلفة (خاص بالإدارة):', 'Total Custody Value at Cost (Admin Only):')}{' '}
                  <span className="text-[#011E58] font-black">{fmtMoney(statement.goodsCustody.totals.totalCustodyCostValue)}</span>
                </div>
              )}

              <div className="overflow-x-auto max-h-[60vh] overflow-y-auto border border-slate-200 rounded-lg">
                <table className="w-full text-right border-collapse">
                  <thead className="bg-slate-50 text-[11px] text-slate-600">
                    <tr>
                      <th className="p-2">{t('التاريخ', 'Date')}</th>
                      <th className="p-2">{t('رقم العملية', 'Doc #')}</th>
                      <th className="p-2">{t('النوع', 'Type')}</th>
                      <th className="p-2">{t('الصنف / العميل', 'Item / Customer')}</th>
                      <th className="p-2">{t('أمر التحويل', 'Transfer Order')}</th>
                      <th className="p-2 text-center">{t('وارد (+)', 'In (+)')}</th>
                      <th className="p-2 text-center">{t('منصرف (-)', 'Out (-)')}</th>
                      <th className="p-2 text-center">{t('الرصيد', 'Balance')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {goodsLedgerPage.items.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="p-4 text-center text-slate-400">
                          {t('لا توجد حركات عهدة بضاعة مطابقة للفلاتر', 'No goods custody movements match the filters')}
                        </td>
                      </tr>
                    ) : (
                      goodsLedgerPage.items.map((l, idx) => (
                        <tr key={`${l.docNumber}-${idx}`} className="hover:bg-slate-50">
                          <td className="p-2 font-mono">{l.date}</td>
                          <td className="p-2 font-mono font-bold">{l.docNumber}</td>
                          <td className="p-2">{l.docType}</td>
                          <td className="p-2">{l.productName || l.customerName || l.notes || '-'}</td>
                          <td className="p-2">
                            {l.linkedRepTransferId ? (
                              <button
                                type="button"
                                onClick={() => setLedgerTransferId(l.linkedRepTransferId!)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#EEF3FA] hover:bg-[#DCE6F5] text-[#003589] font-mono font-bold text-[11px] cursor-pointer"
                              >
                                <ArrowLeftRight className="w-3 h-3" />
                                {l.linkedRepTransferNumber || l.linkedRepTransferId}
                              </button>
                            ) : (
                              <span className="text-slate-400">-</span>
                            )}
                          </td>
                          <td className="p-2 text-center text-emerald-700 font-mono">{l.quantityIn ? fmtQty(l.quantityIn) : '-'}</td>
                          <td className="p-2 text-center text-rose-700 font-mono">{l.quantityOut ? fmtQty(l.quantityOut) : '-'}</td>
                          <td className="p-2 text-center font-mono font-bold">{fmtQty(l.balanceAfter)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
                <div ref={goodsLedgerPage.sentinelRef} className="h-2" />
                {goodsLedgerPage.isLoadingMore && (
                  <div className="p-2 text-center text-[11px] text-slate-500">{t('جاري تحميل المزيد...', 'Loading more...')}</div>
                )}
                {goodsLedgerPage.hasMore && !goodsLedgerPage.isLoadingMore && (
                  <div className="p-2 text-center">
                    <button type="button" onClick={goodsLedgerPage.loadMore} className="px-3 py-1 text-xs font-bold rounded border border-slate-300 bg-white hover:bg-slate-50 cursor-pointer">
                      {t('تحميل 30 حركة إضافية', 'Load 30 more')}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* SECTION 2: Financial Custody */}
          <div className="bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] rounded-xl overflow-hidden">
            <div className="px-3 py-2 bg-[#EEF3FA] dark:bg-[#132544] border-b border-[#DCE6F5] dark:border-[#21375C] flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-black text-[#011E58] dark:text-white">
                <Wallet className="w-4 h-4" />
                <span>{t('العهدة المالية', 'Financial Custody')}</span>
              </div>
              {!statement.redactedForRole && statement.financialCustody.custodyCashbox && (
                <span className="text-[11px] font-bold text-slate-600">
                  {t('الخزينة:', 'Cashbox:')} {statement.financialCustody.custodyCashbox.name}
                </span>
              )}
            </div>
            <div className="p-3 space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 tabular-nums">
                <div className="p-2.5 rounded-lg border border-slate-200 bg-slate-50">
                  <div className="text-[10px] text-slate-500">{t('المستلم (عهدة)', 'Received Custody')}</div>
                  <div className="font-black text-sm text-blue-900">{fmtMoney(statement.financialCustody.summary.receivedCustody)}</div>
                </div>
                <div className="p-2.5 rounded-lg border border-slate-200 bg-slate-50">
                  <div className="text-[10px] text-slate-500">{t('التحصيلات', 'Collections')}</div>
                  <div className="font-black text-sm text-emerald-700">{fmtMoney(statement.financialCustody.summary.collections)}</div>
                </div>
                <div className="p-2.5 rounded-lg border border-slate-200 bg-slate-50">
                  <div className="text-[10px] text-slate-500">{t('المصروفات المعتمدة', 'Approved Expenses')}</div>
                  <div className="font-black text-sm text-rose-700">{fmtMoney(statement.financialCustody.summary.approvedExpenses)}</div>
                </div>
                <div className="p-2.5 rounded-lg border border-slate-200 bg-slate-50">
                  <div className="text-[10px] text-slate-500">{t('التوريدات', 'Deposits')}</div>
                  <div className="font-black text-sm text-indigo-700">{fmtMoney(statement.financialCustody.summary.deposits)}</div>
                </div>
                <div className="p-2.5 rounded-lg border border-slate-200 bg-slate-50">
                  <div className="text-[10px] text-slate-500">{t('التسويات (صافي)', 'Settlements (Net)')}</div>
                  <div className="font-black text-sm text-teal-700">
                    {fmtMoney(statement.financialCustody.summary.settlementsIn - statement.financialCustody.summary.settlementsOut)}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg border border-[#011E58]/20 bg-[#011E58]/5">
                  <div className="text-[10px] text-[#011E58]">{t('الرصيد', 'Balance')}</div>
                  <div className="font-black text-sm text-[#011E58]">{fmtMoney(statement.financialCustody.summary.closingBalance)}</div>
                </div>
              </div>

              <div className="overflow-x-auto max-h-[60vh] overflow-y-auto border border-slate-200 rounded-lg">
                <table className="w-full text-right border-collapse">
                  <thead className="bg-slate-50 text-[11px] text-slate-600">
                    <tr>
                      <th className="p-2">{t('التاريخ', 'Date')}</th>
                      <th className="p-2">{t('رقم الحركة', 'Entry #')}</th>
                      <th className="p-2">{t('النوع', 'Type')}</th>
                      <th className="p-2">{t('التفاصيل / المصدر', 'Details / Source')}</th>
                      <th className="p-2">{t('أمر التحويل', 'Transfer Order')}</th>
                      <th className="p-2 text-left">{t('داخل (+)', 'In (+)')}</th>
                      <th className="p-2 text-left">{t('خارج (-)', 'Out (-)')}</th>
                      <th className="p-2 text-left">{t('الرصيد بعد الحركة', 'Balance After')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {financialEntriesPage.items.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="p-4 text-center text-slate-400">
                          {t('لا توجد حركات عهدة مالية مطابقة للفلاتر', 'No financial custody movements match the filters')}
                        </td>
                      </tr>
                    ) : (
                      financialEntriesPage.items.map((e) => (
                        <tr key={e.id} className="hover:bg-slate-50">
                          <td className="p-2 font-mono">{e.entryDate}</td>
                          <td className="p-2 font-mono font-bold">{e.entryNumber}</td>
                          <td className="p-2 font-bold">{ENTRY_TYPE_LABELS[e.entryType] || e.entryType}</td>
                          <td className="p-2">
                            {e.relatedInvoiceNumber ? `${t('فاتورة:', 'Inv:')} ${e.relatedInvoiceNumber} ` : ''}
                            {e.relatedCustomerName ? `- ${e.relatedCustomerName} ` : ''}
                            {e.notes || ''}
                          </td>
                          <td className="p-2">
                            {e.linkedRepTransferId ? (
                              <button
                                type="button"
                                onClick={() => setLedgerTransferId(e.linkedRepTransferId!)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#EEF3FA] hover:bg-[#DCE6F5] text-[#003589] font-mono font-bold text-[11px] cursor-pointer"
                              >
                                <ArrowLeftRight className="w-3 h-3" />
                                {e.linkedRepTransferNumber || e.linkedRepTransferId}
                              </button>
                            ) : (
                              <span className="text-slate-400">-</span>
                            )}
                          </td>
                          <td className="p-2 text-left font-mono text-emerald-700">{e.direction === 'in' ? fmtMoney(e.amount) : '-'}</td>
                          <td className="p-2 text-left font-mono text-rose-700">{e.direction === 'out' ? fmtMoney(e.amount) : '-'}</td>
                          <td className="p-2 text-left font-mono font-bold">{fmtMoney(e.runningBalance ?? e.balanceAfter)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
                <div ref={financialEntriesPage.sentinelRef} className="h-2" />
                {financialEntriesPage.isLoadingMore && (
                  <div className="p-2 text-center text-[11px] text-slate-500">{t('جاري تحميل المزيد...', 'Loading more...')}</div>
                )}
                {financialEntriesPage.hasMore && !financialEntriesPage.isLoadingMore && (
                  <div className="p-2 text-center">
                    <button type="button" onClick={financialEntriesPage.loadMore} className="px-3 py-1 text-xs font-bold rounded border border-slate-300 bg-white hover:bg-slate-50 cursor-pointer">
                      {t('تحميل 30 حركة إضافية', 'Load 30 more')}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <TransferOrderLedgerModal
        isOpen={Boolean(ledgerTransferId)}
        transferId={ledgerTransferId}
        onClose={() => setLedgerTransferId(null)}
      />
      <PrintDocumentModal
        isOpen={Boolean(printData)}
        onClose={() => setPrintData(null)}
        data={printData}
      />
    </div>
  );
};
