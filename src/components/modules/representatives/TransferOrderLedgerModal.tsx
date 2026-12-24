import React, { useEffect, useState, useCallback } from 'react';
import {
  FileText,
  Printer,
  Download,
  RefreshCw,
  ArrowLeftRight,
  Wallet,
  Package,
  AlertCircle,
  ClipboardList,
  Receipt,
  RotateCcw,
  CheckCircle2,
  Clock,
} from 'lucide-react';
import { Modal } from '../../common/Modal';
import { PrintDocumentModal, PrintData } from '../../common/PrintDocument';
import { exportToExcel } from '../../common/ExcelExporter';
import { apiRequest } from '../../../services/api';
import { usePreferences } from '../../../context/PreferencesContext';
import { useData } from '../../../context/DataContext';
import { useAuth } from '../../../context/AuthContext';
import { formatLocaleDateTime, formatLocaleNumber } from '../../../i18n/translator';

interface TransferLedgerResponse {
  transfer: {
    id: string;
    requestNumber: string;
    date: string;
    representativeId: string;
    representativeName: string;
    senderRepresentativeId?: string;
    senderRepresentativeName?: string;
    invoiceId?: string;
    invoiceNumber?: string;
    linkedCustomerOrderId?: string;
    linkedCustomerOrderNumber?: string;
    sourceWarehouseName: string;
    targetWarehouseName: string;
    transferMode?: string;
    status: string;
    lifecycleStatus?: string;
    goodsTransferInvoiceNumber?: string;
    financialVoucherNumber?: string;
    goodsTotalValue?: number;
    attachedCashAmount?: number;
    attachedCashTransferId?: string;
    attachedCashTransferNumber?: string;
    cashboxId?: string;
    cashboxName?: string;
    settlementBatchId?: string;
    settlementBatchNumber?: string;
    settledBy?: string;
    settledAt?: string;
    settlementSummary?: Record<string, unknown> | null;
    notes?: string;
    rejectionReason?: string;
    createdBy?: string;
    createdAt?: string;
    items: Array<{
      id?: string;
      productId: string;
      productName: string;
      unit: string;
      requestedQty: number;
      executedQty?: number | null;
      receivedQty?: number | null;
      discrepancyQty?: number | null;
      referencePrice?: number;
      lineTotal?: number;
    }>;
  };
  customerOrder: {
    id: string;
    requestNumber: string;
    customerName: string;
    deliveryRepName?: string;
    status: string;
    totalAmount: number;
    advancePaidAmount: number;
    remainingAmount: number;
    invoiceNumber?: string;
  } | null;
  summary: {
    linkedDocumentsCount: number;
    totalSalesInvoices: number;
    totalPurchaseInvoices?: number;
    totalInvoicePayments: number;
    totalCustodyCollections: number;
    totalDeposits: number;
    totalExpenses: number;
    totalSalesReturns: number;
    totalPurchaseReturns?: number;
    totalSettlementsApproved: number;
    totalRequestedQty: number;
    totalReceivedQty: number;
  };
  invoices: Array<Record<string, unknown>>;
  invoicePayments: Array<Record<string, unknown>>;
  orderAdvancePayments: Array<Record<string, unknown>>;
  repTransfers: Array<Record<string, unknown>>;
  treasuryTransfers: Array<Record<string, unknown>>;
  custodyLedger: Array<Record<string, unknown>>;
  expenses: Array<Record<string, unknown>>;
  custodyExpenses: Array<Record<string, unknown>>;
  returns: Array<Record<string, unknown>>;
  salesReturnRequests: Array<Record<string, unknown>>;
  purchaseReturnRequests: Array<Record<string, unknown>>;
  custodyReturnRequests: Array<Record<string, unknown>>;
  custodyOperations: Array<Record<string, unknown>>;
  custodySettlements: Array<Record<string, unknown>>;
  financialTransactions: Array<Record<string, unknown>>;
  timeline: Array<{
    kind: string;
    id: string;
    docNumber: string;
    date: string;
    createdAt?: string;
    amount: number;
    status: string;
    label: string;
  }>;
}

interface TransferOrderLedgerModalProps {
  transferId: string | null;
  isOpen: boolean;
  onClose: () => void;
}

export const TransferOrderLedgerModal: React.FC<TransferOrderLedgerModalProps> = ({
  transferId,
  isOpen,
  onClose,
}) => {
  const { t } = usePreferences();
  const { settings } = useData();
  const { currentUser, hasPermission } = useAuth();
  const currency = settings.currency || 'ج.م';
  const canPrintDoc = currentUser?.role === 'admin' || hasPermission('canPrint') || currentUser?.role === 'representative';

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<TransferLedgerResponse | null>(null);
  const [printData, setPrintData] = useState<PrintData | null>(null);

  const loadLedger = useCallback(async () => {
    if (!transferId || !isOpen) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ ok?: boolean; ledger?: TransferLedgerResponse } & Partial<TransferLedgerResponse>>(
        `/api/inventory/rep-item-transfers/${encodeURIComponent(transferId)}/ledger`
      );
      const unwrapped = (res && res.ledger ? res.ledger : res) as TransferLedgerResponse;
      setData(unwrapped && unwrapped.transfer ? unwrapped : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('تعذر تحميل دفتر أمر التحويل', 'Failed to load transfer order ledger'));
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [transferId, isOpen, t]);

  useEffect(() => {
    if (isOpen && transferId) {
      loadLedger();
    } else if (!isOpen) {
      setData(null);
      setError(null);
    }
  }, [isOpen, transferId, loadLedger]);

  const fmtMoney = (v?: number) => `${formatLocaleNumber(Number(v || 0))} ${t(currency)}`;

  const handleExportExcel = () => {
    if (!data) return;
    const headers = [
      t('التاريخ', 'Date'),
      t('نوع المستند', 'Type'),
      t('رقم المستند', 'Document #'),
      t('البيان', 'Description'),
      t('القيمة / الكمية', 'Amount / Qty'),
      t('الحالة', 'Status'),
    ];
    const rows = data.timeline.map((row) => [
      row.date || '',
      row.kind,
      row.docNumber || '',
      row.label || '',
      Number(row.amount || 0),
      row.status || '',
    ]);
    exportToExcel(`دفتر_تحويل_${data.transfer.requestNumber}`, headers, rows);
  };

  const handlePrint = () => {
    if (!data) return;
    setPrintData({
      title: t(`دفتر أمر التحويل ${data.transfer.requestNumber}`, `Transfer Order Ledger ${data.transfer.requestNumber}`),
      docNumber: data.transfer.requestNumber,
      docType: t('دفتر أمر تحويل', 'Transfer Ledger'),
      date: data.transfer.date,
      representativeName: data.transfer.representativeName,
      warehouseName: `${data.transfer.sourceWarehouseName} ← ${data.transfer.targetWarehouseName}`,
      grandTotal: data.summary.totalSalesInvoices,
      notes: data.customerOrder
        ? `${t('طلب العميل المرتبط:', 'Linked Order:')} ${data.customerOrder.requestNumber} | ${t('عدد المستندات المرتبطة:', 'Linked Docs:')} ${data.summary.linkedDocumentsCount}`
        : `${t('عدد المستندات المرتبطة:', 'Linked Docs:')} ${data.summary.linkedDocumentsCount}`,
      statementRows: data.timeline.map((row) => ({
        date: row.date,
        docNumber: row.docNumber || '-',
        type: row.kind,
        description: row.label,
        debit: Number(row.amount || 0),
        credit: 0,
        balanceAfter: 0,
      })),
    });
  };

  const renderSection = (
    title: string,
    icon: React.ReactNode,
    count: number,
    content: React.ReactNode
  ) => {
    if (count === 0) return null;
    return (
      <div className="border border-slate-200 dark:border-[#21375C] rounded-xl overflow-hidden bg-white dark:bg-[#0E1C36]">
        <div className="px-3 py-2 bg-slate-50 dark:bg-[#132544] border-b border-slate-200 dark:border-[#21375C] flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-black text-[#011E58] dark:text-[#F3F7FC]">
            {icon}
            <span>{title}</span>
          </div>
          <span className="text-[11px] font-mono font-bold text-slate-600 dark:text-[#A9BCD9]">
            {formatLocaleNumber(count)}
          </span>
        </div>
        <div className="overflow-x-auto">{content}</div>
      </div>
    );
  };

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        maxWidth="6xl"
        title={
          data
            ? t(`دفتر أمر التحويل: ${data.transfer.requestNumber}`, `Transfer Order Ledger: ${data.transfer.requestNumber}`)
            : t('دفتر أمر التحويل', 'Transfer Order Ledger')
        }
        subtitle={
          data
            ? `${data.transfer.representativeName} · ${data.transfer.sourceWarehouseName} ← ${data.transfer.targetWarehouseName}`
            : t('عرض جميع المستندات والحركات المرتبطة بأمر التحويل الأصلي', 'All documents and movements linked to the original transfer order')
        }
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2 w-full">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={loadLedger}
                disabled={loading}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                {t('تحديث', 'Refresh')}
              </button>
              {data && (
                <button
                  type="button"
                  onClick={handleExportExcel}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  {t('تصدير Excel', 'Export Excel')}
                </button>
              )}
              {data && canPrintDoc && (
                <button
                  type="button"
                  onClick={handlePrint}
                  className="px-3 py-1.5 rounded-lg bg-[#011E58] hover:bg-[#003589] text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  {t('طباعة الدفتر', 'Print Ledger')}
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 rounded-lg bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-bold cursor-pointer"
            >
              {t('إغلاق', 'Close')}
            </button>
          </div>
        }
      >
        {loading && (
          <div className="py-10 text-center text-xs font-bold text-slate-500 flex items-center justify-center gap-2">
            <RefreshCw className="w-4 h-4 animate-spin text-[#003589]" />
            <span>{t('جاري تحميل دفتر أمر التحويل...', 'Loading transfer order ledger...')}</span>
          </div>
        )}

        {!loading && error && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs font-bold flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {!loading && data && (
          <div className="space-y-3 text-xs">
            {/* Header links */}
            <div className="grid grid-cols-1 md:grid-cols-4 gap-2 p-3 rounded-xl bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#21375C]">
              <div>
                <div className="text-[11px] text-slate-500">{t('أمر التحويل الأصلي', 'Original Transfer')}</div>
                <div className="font-mono font-black text-[#011E58] dark:text-white">{data.transfer.requestNumber}</div>
                <div className="text-[11px] text-slate-600 dark:text-[#A9BCD9] mt-0.5 flex flex-wrap items-center gap-1.5">
                  <span className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${
                    data.transfer.lifecycleStatus === 'settled'
                      ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                      : data.transfer.lifecycleStatus === 'received'
                      ? 'bg-teal-100 text-teal-800 border border-teal-300'
                      : data.transfer.lifecycleStatus === 'sent'
                      ? 'bg-blue-100 text-blue-800 border border-blue-300'
                      : data.transfer.lifecycleStatus === 'rejected' || data.transfer.lifecycleStatus === 'cancelled'
                      ? 'bg-rose-100 text-rose-800 border border-rose-300'
                      : 'bg-amber-100 text-amber-800 border border-amber-300'
                  }`}>
                    {data.transfer.lifecycleStatus === 'settled'
                      ? t('تمت التسوية', 'Settled')
                      : data.transfer.lifecycleStatus === 'received'
                      ? t('مستلم', 'Received')
                      : data.transfer.lifecycleStatus === 'sent'
                      ? t('مرسل', 'Sent')
                      : data.transfer.lifecycleStatus === 'rejected'
                      ? t('مرفوض', 'Rejected')
                      : data.transfer.lifecycleStatus === 'cancelled'
                      ? t('ملغي', 'Cancelled')
                      : t('مسودة', 'Draft')}
                  </span>
                  <span>{data.transfer.date}</span>
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">{t('فاتورة التحويل / السند المالي', 'Goods Inv / Cash Voucher')}</div>
                <div className="font-mono font-bold text-[#003589] text-[11px]">
                  {data.transfer.goodsTransferInvoiceNumber || t('بدون رقم فاتورة تحويل', 'No TINV #')}
                </div>
                <div className="font-mono text-[11px] text-emerald-700 mt-0.5">
                  {data.transfer.financialVoucherNumber
                    ? `${data.transfer.financialVoucherNumber} · ${fmtMoney(data.transfer.attachedCashAmount || 0)}`
                    : t('بدون مبلغ مالي مرفق', 'No attached cash')}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">{t('قيمة البضاعة والتسوية', 'Goods Value & Settlement')}</div>
                <div className="font-bold text-[#011E58] dark:text-white">
                  {t('البضاعة:', 'Goods:')} {fmtMoney(data.transfer.goodsTotalValue || 0)}
                </div>
                <div className="text-[11px] text-slate-600 dark:text-[#A9BCD9] mt-0.5">
                  {data.transfer.settlementBatchNumber
                    ? `${t('دفعة التسوية:', 'Batch:')} ${data.transfer.settlementBatchNumber}${data.transfer.settledBy ? ` (${data.transfer.settledBy})` : ''}`
                    : t('لم تتم التسوية النهائية بعد', 'Not settled yet')}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">{t('طلب العميل / الفاتورة المرتبطة', 'Linked Order / Invoice')}</div>
                {data.customerOrder ? (
                  <div className="font-mono font-bold text-[#003589] text-[11px]">
                    {data.customerOrder.requestNumber} · {data.customerOrder.customerName}
                  </div>
                ) : (
                  <div className="text-[11px] text-slate-500">{t('غير مربوط بطلب عميل', 'No customer order')}</div>
                )}
                {data.transfer.invoiceNumber && (
                  <div className="font-mono font-bold text-emerald-700 text-[11px] mt-0.5">{data.transfer.invoiceNumber}</div>
                )}
              </div>
            </div>

            {/* Summary KPIs */}
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2 tabular-nums">
              <div className="p-2.5 rounded-lg border border-slate-200 bg-white dark:bg-[#0E1C36]">
                <div className="text-[10px] text-slate-500">{t('المستندات المرتبطة', 'Linked Docs')}</div>
                <div className="font-black text-sm text-[#011E58] dark:text-white">{formatLocaleNumber(data.summary.linkedDocumentsCount)}</div>
              </div>
              <div className="p-2.5 rounded-lg border border-slate-200 bg-white dark:bg-[#0E1C36]">
                <div className="text-[10px] text-slate-500">{t('فواتير البيع', 'Sales Invoices')}</div>
                <div className="font-black text-sm text-blue-900">{fmtMoney(data.summary.totalSalesInvoices)}</div>
              </div>
              <div className="p-2.5 rounded-lg border border-slate-200 bg-white dark:bg-[#0E1C36]">
                <div className="text-[10px] text-slate-500">{t('التحصيلات', 'Collections')}</div>
                <div className="font-black text-sm text-emerald-700">{fmtMoney(data.summary.totalInvoicePayments + data.summary.totalCustodyCollections)}</div>
              </div>
              <div className="p-2.5 rounded-lg border border-slate-200 bg-white dark:bg-[#0E1C36]">
                <div className="text-[10px] text-slate-500">{t('التوريدات', 'Deposits')}</div>
                <div className="font-black text-sm text-indigo-700">{fmtMoney(data.summary.totalDeposits)}</div>
              </div>
              <div className="p-2.5 rounded-lg border border-slate-200 bg-white dark:bg-[#0E1C36]">
                <div className="text-[10px] text-slate-500">{t('المصروفات', 'Expenses')}</div>
                <div className="font-black text-sm text-rose-700">{fmtMoney(data.summary.totalExpenses)}</div>
              </div>
              <div className="p-2.5 rounded-lg border border-slate-200 bg-white dark:bg-[#0E1C36]">
                <div className="text-[10px] text-slate-500">{t('مرتجعات المبيعات', 'Sales Returns')}</div>
                <div className="font-black text-sm text-amber-700">{fmtMoney(data.summary.totalSalesReturns)}</div>
              </div>
              {typeof data.summary.totalPurchaseInvoices === 'number' && (
                <div className="p-2.5 rounded-lg border border-slate-200 bg-white dark:bg-[#0E1C36]">
                  <div className="text-[10px] text-slate-500">{t('فواتير الشراء', 'Purchase Invoices')}</div>
                  <div className="font-black text-sm text-slate-800">{fmtMoney(data.summary.totalPurchaseInvoices)}</div>
                </div>
              )}
              <div className="p-2.5 rounded-lg border border-slate-200 bg-white dark:bg-[#0E1C36]">
                <div className="text-[10px] text-slate-500">{t('تسويات معتمدة', 'Approved Settlements')}</div>
                <div className="font-black text-sm text-teal-700">{fmtMoney(data.summary.totalSettlementsApproved)}</div>
              </div>
            </div>

            {/* Transfer Items */}
            {renderSection(
              t('أصناف أمر التحويل', 'Transfer Order Items'),
              <Package className="w-3.5 h-3.5" />,
              data.transfer.items.length,
              <table className="w-full text-right border-collapse">
                <thead className="bg-slate-50 text-[11px] text-slate-600">
                  <tr>
                    <th className="p-2">{t('الصنف', 'Product')}</th>
                    <th className="p-2 text-center">{t('الوحدة', 'Unit')}</th>
                    <th className="p-2 text-center">{t('المطلوب', 'Requested')}</th>
                    <th className="p-2 text-center">{t('المصروف', 'Executed')}</th>
                    <th className="p-2 text-center">{t('المستلم', 'Received')}</th>
                    <th className="p-2 text-left">{t('السعر المرجعي', 'Ref Price')}</th>
                    <th className="p-2 text-left">{t('الإجمالي', 'Line Total')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {data.transfer.items.map((it, idx) => (
                    <tr key={it.id || `${it.productId}-${idx}`}>
                      <td className="p-2 font-bold">{it.productName}</td>
                      <td className="p-2 text-center">{it.unit}</td>
                      <td className="p-2 text-center font-mono">{formatLocaleNumber(it.requestedQty)}</td>
                      <td className="p-2 text-center font-mono">{it.executedQty != null ? formatLocaleNumber(it.executedQty) : '-'}</td>
                      <td className="p-2 text-center font-mono font-bold text-emerald-700">{it.receivedQty != null ? formatLocaleNumber(it.receivedQty) : '-'}</td>
                      <td className="p-2 text-left font-mono">{it.referencePrice != null ? fmtMoney(it.referencePrice) : '-'}</td>
                      <td className="p-2 text-left font-bold text-[#011E58]">{it.lineTotal != null ? fmtMoney(it.lineTotal) : '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {/* Invoices */}
            {renderSection(
              t('الفواتير المرتبطة (بيع / شراء)', 'Linked Invoices (Sales / Purchase)'),
              <FileText className="w-3.5 h-3.5" />,
              data.invoices.length,
              <table className="w-full text-right border-collapse">
                <thead className="bg-slate-50 text-[11px] text-slate-600">
                  <tr>
                    <th className="p-2">{t('رقم الفاتورة', 'Invoice #')}</th>
                    <th className="p-2">{t('النوع', 'Type')}</th>
                    <th className="p-2">{t('الطرف', 'Party')}</th>
                    <th className="p-2">{t('التاريخ', 'Date')}</th>
                    <th className="p-2 text-left">{t('الإجمالي', 'Total')}</th>
                    <th className="p-2 text-left">{t('المدفوع', 'Paid')}</th>
                    <th className="p-2 text-left">{t('المتبقي', 'Remaining')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {data.invoices.map((inv) => (
                    <tr key={String(inv.id)}>
                      <td className="p-2 font-mono font-bold text-[#003589]">{String(inv.invoiceNumber || '')}</td>
                      <td className="p-2">{inv.type === 'purchase' ? t('شراء', 'Purchase') : t('بيع', 'Sales')}</td>
                      <td className="p-2">{String(inv.partyName || '')}</td>
                      <td className="p-2 font-mono">{String(inv.date || '')}</td>
                      <td className="p-2 text-left font-bold">{fmtMoney(Number(inv.grandTotal || 0))}</td>
                      <td className="p-2 text-left text-emerald-700">{fmtMoney(Number(inv.paidAmount || 0))}</td>
                      <td className="p-2 text-left text-rose-700">{fmtMoney(Number(inv.remainingAmount || 0))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {/* Payments & Deposits */}
            {renderSection(
              t('التحصيلات والتوريدات والتحويلات المالية', 'Collections, Deposits & Transfers'),
              <Wallet className="w-3.5 h-3.5" />,
              data.invoicePayments.length + data.orderAdvancePayments.length + data.repTransfers.length + data.treasuryTransfers.length + data.custodyLedger.length,
              <table className="w-full text-right border-collapse">
                <thead className="bg-slate-50 text-[11px] text-slate-600">
                  <tr>
                    <th className="p-2">{t('النوع', 'Type')}</th>
                    <th className="p-2">{t('الرقم', 'Doc #')}</th>
                    <th className="p-2">{t('التاريخ', 'Date')}</th>
                    <th className="p-2">{t('البيان', 'Details')}</th>
                    <th className="p-2 text-left">{t('المبلغ', 'Amount')}</th>
                    <th className="p-2 text-center">{t('الحالة', 'Status')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {data.invoicePayments.map((p) => (
                    <tr key={`pay-${String(p.id)}`}>
                      <td className="p-2 font-bold">{t('تحصيل فاتورة', 'Invoice Payment')}</td>
                      <td className="p-2 font-mono">{String(p.invoiceNumber || '')}</td>
                      <td className="p-2 font-mono">{String(p.date || '')}</td>
                      <td className="p-2">{String(p.notes || p.paymentMethod || '')}</td>
                      <td className="p-2 text-left font-bold text-emerald-700">{fmtMoney(Number(p.amount || 0))}</td>
                      <td className="p-2 text-center">{t('مسجل', 'Posted')}</td>
                    </tr>
                  ))}
                  {data.orderAdvancePayments.map((a) => (
                    <tr key={`adv-${String(a.id)}`}>
                      <td className="p-2 font-bold">{t('دفعة مقدمة', 'Advance Payment')}</td>
                      <td className="p-2 font-mono">{String(a.paymentNumber || '')}</td>
                      <td className="p-2 font-mono">{String(a.date || '')}</td>
                      <td className="p-2">{String(a.notes || '')}</td>
                      <td className="p-2 text-left font-bold text-emerald-700">{fmtMoney(Number(a.amount || 0))}</td>
                      <td className="p-2 text-center">{String(a.status || '')}</td>
                    </tr>
                  ))}
                  {data.repTransfers.map((rt) => (
                    <tr key={`rt-${String(rt.id)}`}>
                      <td className="p-2 font-bold">{t('تحويل/توريد مندوب', 'Rep Transfer')}</td>
                      <td className="p-2 font-mono">{String(rt.transferNumber || '')}</td>
                      <td className="p-2 font-mono">{String(rt.date || '')}</td>
                      <td className="p-2">{`${String(rt.senderName || '')} ← ${String(rt.receiverName || '')}`}</td>
                      <td className="p-2 text-left font-bold">{fmtMoney(Number(rt.amount || 0))}</td>
                      <td className="p-2 text-center">{String(rt.status || '')}</td>
                    </tr>
                  ))}
                  {data.treasuryTransfers.map((tt) => (
                    <tr key={`tt-${String(tt.id)}`}>
                      <td className="p-2 font-bold">{t('تحويل خزينة/عهدة', 'Treasury Transfer')}</td>
                      <td className="p-2 font-mono">{String(tt.transferNumber || '')}</td>
                      <td className="p-2 font-mono">{String(tt.transferDate || '')}</td>
                      <td className="p-2">{String(tt.notes || tt.transferType || '')}</td>
                      <td className="p-2 text-left font-bold">{fmtMoney(Number(tt.amount || 0))}</td>
                      <td className="p-2 text-center">{String(tt.status || '')}</td>
                    </tr>
                  ))}
                  {data.custodyLedger.map((cl) => (
                    <tr key={`cl-${String(cl.id)}`}>
                      <td className="p-2 font-bold">{t('دفتر العهدة المالية', 'Custody Ledger')}</td>
                      <td className="p-2 font-mono">{String(cl.entryNumber || '')}</td>
                      <td className="p-2 font-mono">{String(cl.entryDate || '')}</td>
                      <td className="p-2">{`${String(cl.entryType || '')} ${cl.notes ? `- ${String(cl.notes)}` : ''}`}</td>
                      <td className="p-2 text-left font-bold">{fmtMoney(Number(cl.amount || 0))}</td>
                      <td className="p-2 text-center">{String(cl.direction || '')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {/* Expenses */}
            {renderSection(
              t('المصروفات ومصروفات العهدة', 'Expenses & Custody Expenses'),
              <Receipt className="w-3.5 h-3.5" />,
              data.expenses.length + data.custodyExpenses.length,
              <table className="w-full text-right border-collapse">
                <thead className="bg-slate-50 text-[11px] text-slate-600">
                  <tr>
                    <th className="p-2">{t('الرقم', 'Doc #')}</th>
                    <th className="p-2">{t('التصنيف', 'Category')}</th>
                    <th className="p-2">{t('التاريخ', 'Date')}</th>
                    <th className="p-2">{t('الوصف', 'Description')}</th>
                    <th className="p-2 text-left">{t('المبلغ', 'Amount')}</th>
                    <th className="p-2 text-center">{t('الحالة', 'Status')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {data.expenses.map((ex) => (
                    <tr key={`ex-${String(ex.id)}`}>
                      <td className="p-2 font-mono">{String(ex.voucherNumber || '')}</td>
                      <td className="p-2 font-bold">{String(ex.category || '')}</td>
                      <td className="p-2 font-mono">{String(ex.date || '')}</td>
                      <td className="p-2">{String(ex.notes || '')}</td>
                      <td className="p-2 text-left font-bold text-rose-700">{fmtMoney(Number(ex.amount || 0))}</td>
                      <td className="p-2 text-center">{t('مرحل', 'Posted')}</td>
                    </tr>
                  ))}
                  {data.custodyExpenses.map((ce) => (
                    <tr key={`ce-${String(ce.id)}`}>
                      <td className="p-2 font-mono">{String(ce.expenseNumber || '')}</td>
                      <td className="p-2 font-bold">{String(ce.category || '')}</td>
                      <td className="p-2 font-mono">{String(ce.expenseDate || '')}</td>
                      <td className="p-2">{String(ce.description || '')}</td>
                      <td className="p-2 text-left font-bold text-rose-700">{fmtMoney(Number(ce.amount || 0))}</td>
                      <td className="p-2 text-center">{String(ce.status || '')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {/* Returns & Return Requests */}
            {renderSection(
              t('المرتجعات وطلبات الإرجاع', 'Returns & Return Requests'),
              <RotateCcw className="w-3.5 h-3.5" />,
              data.returns.length + data.salesReturnRequests.length + data.purchaseReturnRequests.length + data.custodyReturnRequests.length,
              <table className="w-full text-right border-collapse">
                <thead className="bg-slate-50 text-[11px] text-slate-600">
                  <tr>
                    <th className="p-2">{t('النوع', 'Type')}</th>
                    <th className="p-2">{t('الرقم', 'Doc #')}</th>
                    <th className="p-2">{t('التاريخ', 'Date')}</th>
                    <th className="p-2">{t('السبب / البيان', 'Reason')}</th>
                    <th className="p-2 text-left">{t('القيمة', 'Amount')}</th>
                    <th className="p-2 text-center">{t('التسوية / الحالة', 'Refund / Status')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {data.returns.map((r) => (
                    <tr key={`ret-${String(r.id)}`}>
                      <td className="p-2 font-bold">{r.type === 'purchase_return' ? t('مرتجع شراء', 'Purchase Return') : t('مرتجع بيع', 'Sales Return')}</td>
                      <td className="p-2 font-mono">{String(r.returnNumber || '')}</td>
                      <td className="p-2 font-mono">{String(r.date || '')}</td>
                      <td className="p-2">{String(r.reason || r.notes || '')}</td>
                      <td className="p-2 text-left font-bold text-amber-700">{fmtMoney(Number(r.grandTotal || 0))}</td>
                      <td className="p-2 text-center">{r.refundType === 'cash' ? t('رد نقدي', 'Cash') : t('خصم رصيد', 'Balance')}</td>
                    </tr>
                  ))}
                  {data.salesReturnRequests.map((r) => (
                    <tr key={`srr-${String(r.id)}`}>
                      <td className="p-2">{t('طلب مرتجع بيع', 'Sales Return Req')}</td>
                      <td className="p-2 font-mono">{String(r.requestNumber || '')}</td>
                      <td className="p-2 font-mono">{String(r.date || '')}</td>
                      <td className="p-2">{String(r.reason || '')}</td>
                      <td className="p-2 text-left font-bold">{fmtMoney(Number(r.grandTotal || 0))}</td>
                      <td className="p-2 text-center">{String(r.status || '')}</td>
                    </tr>
                  ))}
                  {data.purchaseReturnRequests.map((r) => (
                    <tr key={`prr-${String(r.id)}`}>
                      <td className="p-2">{t('طلب مرتجع شراء', 'Purchase Return Req')}</td>
                      <td className="p-2 font-mono">{String(r.requestNumber || '')}</td>
                      <td className="p-2 font-mono">{String(r.date || '')}</td>
                      <td className="p-2">{String(r.reason || '')}</td>
                      <td className="p-2 text-left font-bold">{fmtMoney(Number(r.grandTotal || 0))}</td>
                      <td className="p-2 text-center">{String(r.status || '')}</td>
                    </tr>
                  ))}
                  {data.custodyReturnRequests.map((r) => (
                    <tr key={`crr-${String(r.id)}`}>
                      <td className="p-2">{t('طلب إرجاع عهدة للمخزن', 'Custody Return Req')}</td>
                      <td className="p-2 font-mono">{String(r.requestNumber || '')}</td>
                      <td className="p-2 font-mono">{String(r.date || '')}</td>
                      <td className="p-2">{String(r.reason || '')}</td>
                      <td className="p-2 text-left">-</td>
                      <td className="p-2 text-center">{String(r.status || '')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {/* Custody Operations & Settlements */}
            {renderSection(
              t('تسويات عهدة البضاعة والمال', 'Goods & Financial Custody Settlements'),
              <CheckCircle2 className="w-3.5 h-3.5" />,
              data.custodyOperations.length + data.custodySettlements.length,
              <table className="w-full text-right border-collapse">
                <thead className="bg-slate-50 text-[11px] text-slate-600">
                  <tr>
                    <th className="p-2">{t('النوع', 'Type')}</th>
                    <th className="p-2">{t('الرقم', 'Doc #')}</th>
                    <th className="p-2">{t('التاريخ', 'Date')}</th>
                    <th className="p-2">{t('التفاصيل', 'Details')}</th>
                    <th className="p-2 text-left">{t('الكمية / المبلغ', 'Qty / Amount')}</th>
                    <th className="p-2 text-center">{t('الحالة', 'Status')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {data.custodyOperations.map((op) => (
                    <tr key={`cop-${String(op.id)}`}>
                      <td className="p-2 font-bold">{t('عهدة بضاعة', 'Goods Custody')} ({String(op.operationType || '')})</td>
                      <td className="p-2 font-mono">{String(op.operationNumber || '')}</td>
                      <td className="p-2 font-mono">{String(op.date || '')}</td>
                      <td className="p-2">{String(op.productName || '')}</td>
                      <td className="p-2 text-left font-mono">{formatLocaleNumber(Number(op.baseQuantity || op.quantity || 0))}</td>
                      <td className="p-2 text-center">{String(op.status || '')}</td>
                    </tr>
                  ))}
                  {data.custodySettlements.map((st) => (
                    <tr key={`cst-${String(st.id)}`}>
                      <td className="p-2 font-bold">{t('تسوية مالية', 'Financial Settlement')} ({String(st.settlementType || '')})</td>
                      <td className="p-2 font-mono">{String(st.settlementNumber || '')}</td>
                      <td className="p-2 font-mono">{String(st.settlementDate || '')}</td>
                      <td className="p-2">{String(st.reason || st.notes || '')}</td>
                      <td className="p-2 text-left font-bold">{fmtMoney(Number(st.amount || 0))}</td>
                      <td className="p-2 text-center">{String(st.status || '')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {/* Financial Transactions (Admin / Authorized only — already redacted server-side) */}
            {renderSection(
              t('الحركات المالية المرتبطة بالخزينة', 'Linked Cashbox Transactions'),
              <ArrowLeftRight className="w-3.5 h-3.5" />,
              data.financialTransactions.length,
              <table className="w-full text-right border-collapse">
                <thead className="bg-slate-50 text-[11px] text-slate-600">
                  <tr>
                    <th className="p-2">{t('رقم الحركة', 'Tx #')}</th>
                    <th className="p-2">{t('التاريخ', 'Date')}</th>
                    <th className="p-2">{t('الخزينة', 'Cashbox')}</th>
                    <th className="p-2">{t('الوصف', 'Description')}</th>
                    <th className="p-2 text-left">{t('المبلغ', 'Amount')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {data.financialTransactions.map((tx) => (
                    <tr key={`tx-${String(tx.id)}`}>
                      <td className="p-2 font-mono">{String(tx.transactionNumber || '')}</td>
                      <td className="p-2 font-mono">{String(tx.date || '')}</td>
                      <td className="p-2">{String(tx.cashboxName || '')}</td>
                      <td className="p-2">{String(tx.description || '')}</td>
                      <td className="p-2 text-left font-bold">{fmtMoney(Number(tx.amount || 0))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {/* Full chronological timeline */}
            {renderSection(
              t('الخط الزمني الكامل لأمر التحويل', 'Complete Chronological Timeline'),
              <Clock className="w-3.5 h-3.5" />,
              data.timeline.length,
              <table className="w-full text-right border-collapse">
                <thead className="bg-slate-50 text-[11px] text-slate-600">
                  <tr>
                    <th className="p-2">{t('الوقت / التاريخ', 'Date / Time')}</th>
                    <th className="p-2">{t('رقم المستند', 'Doc #')}</th>
                    <th className="p-2">{t('البيان', 'Event')}</th>
                    <th className="p-2 text-left">{t('القيمة / الكمية', 'Amount / Qty')}</th>
                    <th className="p-2 text-center">{t('الحالة', 'Status')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {data.timeline.map((ev, i) => (
                    <tr key={`${ev.kind}-${ev.id}-${i}`}>
                      <td className="p-2 font-mono text-[11px]">{ev.createdAt ? formatLocaleDateTime(ev.createdAt) : ev.date}</td>
                      <td className="p-2 font-mono font-bold">{ev.docNumber || '-'}</td>
                      <td className="p-2">{ev.label}</td>
                      <td className="p-2 text-left font-mono">{ev.amount ? formatLocaleNumber(ev.amount) : '-'}</td>
                      <td className="p-2 text-center">{ev.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </Modal>

      <PrintDocumentModal
        isOpen={Boolean(printData)}
        onClose={() => setPrintData(null)}
        data={printData}
      />
    </>
  );
};
