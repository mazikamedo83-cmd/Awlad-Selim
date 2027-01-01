import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ClipboardList,
  Clock,
  DollarSign,
  Minus,
  Plus,
  Eye,
  FileText,
  MapPin,
  Printer,
  RefreshCw,
  Truck,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { useData } from '../../../context/DataContext';
import { useAuth } from '../../../context/AuthContext';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleDate, formatLocaleNumber } from '../../../i18n/translator';
import { CustomerItemOrderRequest } from '../../../types';
import { Modal } from '../../common/Modal';
import { DocumentActionFooter, SavedDocumentMeta } from '../../common/DocumentActionFooter';
import { PrintDocumentModal, PrintData } from '../../common/PrintDocument';
import { UnifiedDataTable } from '../../common/UnifiedDataTable';
import { apiRequest } from '../../../services/api';
import { TransferOrderLedgerModal } from '../representatives/TransferOrderLedgerModal';

const STATUS_META: Record<string, { labelAr: string; labelEn: string; cls: string }> = {
  pending: { labelAr: 'طلب جديد', labelEn: 'New Request', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  under_review: { labelAr: 'قيد المراجعة', labelEn: 'Under Review', cls: 'bg-[#EEF3FA] text-[#011E58] border-[#DCE6F5]' },
  approved: { labelAr: 'معتمد', labelEn: 'Approved', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  invoiced: { labelAr: 'تمت الفوترة', labelEn: 'Invoiced', cls: 'bg-[#DCE6F5] text-[#011E58] border-[#B8CAE8]' },
  preparing: { labelAr: 'قيد التجهيز', labelEn: 'Preparing', cls: 'bg-[#EEF3FA] text-[#003589] border-[#B8CAE8]' },
  ready_for_delivery: { labelAr: 'بانتظار خروج الطلب للتوصيل', labelEn: 'Awaiting Dispatch', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  delivery_failed: { labelAr: 'تعذر التسليم', labelEn: 'Delivery Failed', cls: 'bg-rose-50 text-rose-800 border-rose-200' },
  rep_assigned: { labelAr: 'مُسند لمندوب', labelEn: 'Assigned to Rep', cls: 'bg-[#DCE6F5] text-[#002160] border-[#B8CAE8]' },
  out_for_delivery: { labelAr: 'خرج للتوصيل', labelEn: 'Out for Delivery', cls: 'bg-[#003589]/10 text-[#003589] border-[#003589]/30' },
  delivered: { labelAr: 'تم التسليم', labelEn: 'Delivered', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  collected: { labelAr: 'تم التحصيل', labelEn: 'Collected', cls: 'bg-emerald-100 text-emerald-900 border-emerald-300' },
  closed: { labelAr: 'مغلق', labelEn: 'Closed', cls: 'bg-slate-200 text-slate-900 border-slate-300' },
  rejected: { labelAr: 'مرفوض', labelEn: 'Rejected', cls: 'bg-red-50 text-red-700 border-red-200' },
  cancelled: { labelAr: 'ملغي', labelEn: 'Cancelled', cls: 'bg-slate-100 text-slate-500 border-slate-200' },
  needs_review: { labelAr: 'يحتاج مراجعة', labelEn: 'Needs Review', cls: 'bg-amber-50 text-amber-900 border-amber-300' },
};

export const CustomerRepOrdersView: React.FC = () => {
  const {
    customerItemOrders = [],
    customers = [],
    repItemTransfers = [],
    representatives,
    warehouses,
    cashboxes,
    settings,
    refreshData,
    reviewCustomerItemOrder,
    approveCustomerItemOrder,
    rejectCustomerItemOrder,
    assignOrderDeliveryRep,
    advanceOrderStage,
    recordOrderAdvancePayment,
    convertOrderToInvoice,
  } = useData();
  const { currentUser, hasPermission } = useAuth();
  const { t, locale, isRtl } = usePreferences();
  const canManageSales = currentUser?.role === 'admin' || hasPermission('canManageSales');
  const canRecordAdvance =
    currentUser?.role === 'admin' ||
    canManageSales ||
    hasPermission('canManageAccounts');
  const canAdvanceStage =
    currentUser?.role === 'admin' ||
    canManageSales ||
    hasPermission('canManageAccounts') ||
    hasPermission('canApprove');
  const canPrintDoc = currentUser?.role === 'admin' || hasPermission('canPrint');
  const hasTreasuryAccess =
    currentUser?.role === 'admin' ||
    hasPermission('canManageCashboxes') ||
    hasPermission('canManageAccounts');

  const activeCashboxes = cashboxes.filter(
    (cb) =>
      !cb.isArchived &&
      (cb.status || 'active') === 'active' &&
      cb.id !== 'cb-in-transit' &&
      !['in_transit', 'rep_cashbox', 'employee_cashbox'].includes(String(cb.subtype || ''))
  );
  const defaultCashboxId =
    (activeCashboxes.find((cb) => cb.isPrimary) || activeCashboxes.find((cb) => cb.isDefault) || activeCashboxes[0])?.id || '';
  const defaultWarehouseId = (warehouses.find((wh) => wh.isDefault) || warehouses[0])?.id || 'wh-main';

  const getStatusLabel = (status: string) => {
    const meta = STATUS_META[status];
    if (!meta) return t(status);
    return isRtl ? meta.labelAr : meta.labelEn;
  };

  const getStatusCls = (status: string) => {
    return STATUS_META[status]?.cls || 'bg-slate-100 text-slate-700 border-slate-200';
  };

  const [search, setSearch] = useState('');
  const [ordersTableFontSize, setOrdersTableFontSize] = useState(13);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [requesterFilter, setRequesterFilter] = useState<'all' | 'customer' | 'representative'>('all');
  const [routeFilter, setRouteFilter] = useState<string>('all');
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [printData, setPrintData] = useState<PrintData | null>(null);
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
  const [ledgerTransferId, setLedgerTransferId] = useState<string | null>(null);
  const [linkTransferChoice, setLinkTransferChoice] = useState('');
  const [linkTransferBusy, setLinkTransferBusy] = useState(false);

  // Action sub-modals
  const [rejectModalOrder, setRejectModalOrder] = useState<CustomerItemOrderRequest | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const [cancelModalOrder, setCancelModalOrder] = useState<CustomerItemOrderRequest | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  const [assignModalOrder, setAssignModalOrder] = useState<CustomerItemOrderRequest | null>(null);
  const [assignRepId, setAssignRepId] = useState('');
  const [assignNotes, setAssignNotes] = useState('');
  const [assignTransferId, setAssignTransferId] = useState('');

  const [advanceModalOrder, setAdvanceModalOrder] = useState<CustomerItemOrderRequest | null>(null);
  const [advanceAmount, setAdvanceAmount] = useState<number>(0);
  const [advanceCashboxId, setAdvanceCashboxId] = useState<string>(() => defaultCashboxId);
  const [advanceMethod, setAdvanceMethod] = useState<'cash' | 'bank' | 'cheque'>('cash');
  const [advanceNotes, setAdvanceNotes] = useState('');

  const [collectStageOrder, setCollectStageOrder] = useState<CustomerItemOrderRequest | null>(null);
  const [collectMode, setCollectMode] = useState<'cash' | 'credit' | 'partial'>('cash');
  const [collectAmount, setCollectAmount] = useState<number>(0);
  const [collectIdempotencyKey, setCollectIdempotencyKey] = useState<string>('');
  const [collectCashboxId, setCollectCashboxId] = useState<string>(() => defaultCashboxId);
  const [collectMethod, setCollectMethod] = useState<'cash' | 'bank' | 'cheque'>('cash');
  const [collectNotes, setCollectNotes] = useState('');

  const [convertModalOrder, setConvertModalOrder] = useState<CustomerItemOrderRequest | null>(null);
  const [convertWarehouseId, setConvertWarehouseId] = useState<string>(() => defaultWarehouseId);
  const [convertCashboxId, setConvertCashboxId] = useState<string>(() => defaultCashboxId);
  const [convertPaid, setConvertPaid] = useState<number>(0);
  const [convertDiscount, setConvertDiscount] = useState<number>(0);
  const [convertPaymentType, setConvertPaymentType] = useState<'cash' | 'credit' | 'partial'>(() =>
    hasTreasuryAccess ? 'cash' : 'credit'
  );
  const [convertNotes, setConvertNotes] = useState('');

  const [savedCollectSnap, setSavedCollectSnap] = useState<{ meta: SavedDocumentMeta; printData: PrintData } | null>(null);
  const [savedAdvanceSnap, setSavedAdvanceSnap] = useState<{ meta: SavedDocumentMeta; printData: PrintData } | null>(null);
  const [savedConvertSnap, setSavedConvertSnap] = useState<{ meta: SavedDocumentMeta; printData: PrintData } | null>(null);

  const availableOrderRoutes = useMemo(() => {
    const map = new Map<string, string>();
    for (const o of customerItemOrders) {
      if (o.salesRouteId) {
        map.set(o.salesRouteId, o.salesRouteName || o.salesRouteId);
      }
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [customerItemOrders]);

  const assignableRepTransfers = useMemo(
    () => repItemTransfers.filter(
      (tr) =>
        !['rejected', 'cancelled'].includes(tr.status) &&
        (!assignRepId || tr.representativeId === assignRepId) &&
        (!tr.linkedCustomerOrderId || tr.linkedCustomerOrderId === assignModalOrder?.id)
    ),
    [repItemTransfers, assignRepId, assignModalOrder?.id]
  );

  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return customerItemOrders
      .filter((o) => {
        if (statusFilter !== 'all' && o.status !== statusFilter) return false;
        const reqType = o.requesterType || (o.representativeId ? 'representative' : 'customer');
        if (requesterFilter !== 'all' && reqType !== requesterFilter) return false;
        if (routeFilter === '__unassigned__' && o.salesRouteId) return false;
        if (routeFilter !== 'all' && routeFilter !== '__unassigned__' && o.salesRouteId !== routeFilter) return false;
        if (!q) return true;
        return [
          o.requestNumber,
          o.customerName,
          o.shopName,
          o.customerPhone,
          o.salesRouteName,
          o.submittedByName,
          o.representativeName,
          o.deliveryRepName,
        ]
          .filter(Boolean)
          .some((val) => String(val).toLowerCase().includes(q));
      })
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }, [customerItemOrders, search, statusFilter, requesterFilter, routeFilter]);

  const selectedOrder = useMemo(
    () => customerItemOrders.find((o) => o.id === selectedOrderId) || null,
    [customerItemOrders, selectedOrderId]
  );

  const stats = useMemo(() => {
    return {
      pending: customerItemOrders.filter((o) => o.status === 'pending').length,
      inProgress: customerItemOrders.filter((o) => ['under_review', 'approved', 'invoiced'].includes(o.status)).length,
      delivery: customerItemOrders.filter((o) => ['preparing', 'ready_for_delivery', 'rep_assigned', 'out_for_delivery'].includes(o.status)).length,
      done: customerItemOrders.filter((o) => ['delivered', 'collected', 'closed'].includes(o.status)).length,
    };
  }, [customerItemOrders]);

  const runAction = async (fn: () => Promise<{ success: boolean; error?: string }>, okText: string) => {
    if (busy) return false;
    setBusy(true);
    setFeedback(null);
    const res = await fn();
    setBusy(false);
    if (res.success) {
      setFeedback({ type: 'ok', text: okText });
    } else {
      setFeedback({ type: 'err', text: res.error ? t(res.error) : t('تعذر تنفيذ العملية', 'Failed to execute action') });
    }
    return res.success;
  };

  const getOrderTotal = (ord: CustomerItemOrderRequest) => {
    if (Number(ord.totalAmount || 0) > 0) return Number(ord.totalAmount);
    if (Number(ord.totalEstimatedAmount || 0) > 0) return Number(ord.totalEstimatedAmount);
    return (ord.items || []).reduce(
      (s, it) => s + Number(it.unitPrice ?? 0) * Number(it.quantity || 0),
      0
    );
  };

  const buildOrderPrintData = (ord: CustomerItemOrderRequest): PrintData => {
    const total = Number(ord.invoiceTotal ?? getOrderTotal(ord));
    const paid = Number(ord.invoicePaidAmount ?? ord.advancePaidAmount ?? 0);
    const remaining = Number(ord.invoiceRemainingAmount ?? ord.remainingAmount ?? Math.max(0, total - paid));
    const isFinalized = ['invoiced', 'delivered', 'collected', 'closed'].includes(ord.status);
    return {
      title: t('بيان طلب عميل / مندوب', 'Customer / Representative Order Sheet'),
      docNumber: ord.invoiceNumber || ord.requestNumber,
      docType: ord.invoiceNumber ? t('طلب مفوتر', 'Invoiced Order') : t('طلب عميل / مندوب', 'Customer / Rep Order'),
      date: formatLocaleDate(ord.createdAt),
      isDraft: !isFinalized,
      partyName: ord.shopName ? `${ord.customerName} (${ord.shopName})` : ord.customerName,
      representativeName: ord.deliveryRepName || ord.representativeName || ord.submittedByName,
      items: (ord.items || []).map((it) => ({
        name: it.productName,
        unit: t(it.unit),
        quantity: Number(it.quantity || 0),
        price: Number(it.unitPrice ?? 0),
        total: Number(it.unitPrice ?? 0) * Number(it.quantity || 0),
      })),
      grandTotal: total,
      paidAmount: paid,
      remainingAmount: remaining,
      notes: [
        ord.deliveryAddress ? `${t('العنوان:', 'Address:')} ${ord.deliveryAddress}` : '',
        ord.notes || '',
      ].filter(Boolean).join(' | ') || undefined,
    };
  };

  const handlePrintOrder = (ord: CustomerItemOrderRequest) => {
    if (!canPrintDoc) return;
    setPrintData(buildOrderPrintData(ord));
    setIsPrintModalOpen(true);
  };

  const handleSaveCollectOrderStage = async () => {
    if (!collectStageOrder || savedCollectSnap || busy || !canAdvanceStage) return;
    const target = collectStageOrder;
    const ok = await runAction(
      () =>
        advanceOrderStage(target.id, {
          status: 'collected',
          collectedAmount: collectAmount,
          idempotencyKey: collectIdempotencyKey,
          ...(hasTreasuryAccess ? { cashboxId: collectCashboxId } : {}),
          paymentMethod: collectMethod,
          notes: collectNotes,
        }),
      t('تم تسجيل التحصيل وتحديث مرحلة الطلب', 'Collection recorded and order stage updated')
    );
    if (ok) {
      const updatedOrd: CustomerItemOrderRequest = {
        ...target,
        status: 'collected',
        invoicePaidAmount: Number(target.invoicePaidAmount ?? target.advancePaidAmount ?? 0) + Number(collectAmount || 0),
        invoiceRemainingAmount: Math.max(0, Number(target.invoiceRemainingAmount ?? target.remainingAmount ?? 0) - Number(collectAmount || 0)),
      };
      setSavedCollectSnap({
        meta: {
          docNumber: updatedOrd.invoiceNumber || updatedOrd.requestNumber,
          docTypeLabel: t('تحصيل دفعة طلب', 'Order Collection'),
          statusLabel: collectMode === 'credit'
            ? t('تم التسليم — آجل بدون تحصيل', 'Delivered — credit, no collection')
            : collectMode === 'partial'
              ? t('تم التسليم والتحصيل الجزئي', 'Delivered with partial collection')
              : t('تم التسليم والتحصيل بالكامل', 'Delivered and fully collected'),
        },
        printData: buildOrderPrintData(updatedOrd),
      });
    }
  };

  const handleSaveAdvancePayment = async () => {
    if (!advanceModalOrder || savedAdvanceSnap || busy || !canRecordAdvance || advanceAmount <= 0) return;
    const target = advanceModalOrder;
    const ok = await runAction(
      () =>
        recordOrderAdvancePayment(target.id, {
          amount: advanceAmount,
          ...(hasTreasuryAccess ? { cashboxId: advanceCashboxId } : {}),
          paymentMethod: advanceMethod,
          notes: advanceNotes,
        }),
      t('تم تسجيل الدفعة المقدمة بنجاح', 'Advance payment recorded successfully')
    );
    if (ok) {
      const updatedOrd: CustomerItemOrderRequest = {
        ...target,
        advancePaidAmount: Number(target.advancePaidAmount || 0) + Number(advanceAmount || 0),
      };
      setSavedAdvanceSnap({
        meta: {
          docNumber: updatedOrd.requestNumber,
          docTypeLabel: t('دفعة مقدمة على طلب', 'Order Advance Payment'),
          statusLabel: t('محفوظ ومقيد', 'Saved & Posted'),
        },
        printData: buildOrderPrintData(updatedOrd),
      });
    }
  };

  const handleSaveConvertOrder = async () => {
    if (!convertModalOrder || savedConvertSnap || busy || !canManageSales) return;
    const target = convertModalOrder;
    setBusy(true);
    setFeedback(null);
    const res = await convertOrderToInvoice(target.id, {
      warehouseId: convertWarehouseId,
      ...(hasTreasuryAccess
        ? {
            cashboxId: convertCashboxId,
            paymentType: convertPaymentType,
            paidAtInvoice: convertPaid,
          }
        : {
            paymentType: 'credit',
            paidAtInvoice: 0,
          }),
      discountTotal: convertDiscount,
      notes: convertNotes,
    });
    setBusy(false);
    if (res.success) {
      setFeedback({ type: 'ok', text: t('تم تحويل الطلب إلى فاتورة مبيعات معتمدة بنجاح', 'Order converted to confirmed sales invoice successfully') });
      const inv = res.invoice;
      const docNum = inv?.invoiceNumber || target.requestNumber;
      const invPrintData: PrintData = inv
        ? {
            title: t('فاتورة مبيعات تجارتي ستور', 'TEJARTY STORE Sales Invoice'),
            docNumber: inv.invoiceNumber,
            docType: t('فاتورة مبيعات', 'Sales Invoice'),
            date: inv.date,
            isDraft: inv.status === 'draft',
            partyName: inv.customerName,
            warehouseName: inv.warehouseName,
            representativeName: inv.representativeName,
            items: inv.items.map((it) => ({
              name: it.productName,
              unit: t(it.unit),
              quantity: it.quantity,
              price: it.unitPrice,
              discount: it.discount,
              total: it.total,
            })),
            subtotal: inv.subtotal,
            discountTotal: inv.discountTotal,
            grandTotal: inv.grandTotal,
            paidAmount: inv.paidAmount,
            remainingAmount: inv.remainingAmount,
            notes: inv.notes,
          }
        : buildOrderPrintData({ ...target, status: 'invoiced' });
      setSavedConvertSnap({
        meta: {
          docNumber: docNum,
          docTypeLabel: t('فاتورة مبيعات محوّلة', 'Converted Sales Invoice'),
          statusLabel: inv?.status === 'draft' ? t('مسودة', 'Draft') : t('معتمد', 'Confirmed'),
        },
        printData: invPrintData,
      });
    } else {
      setFeedback({ type: 'err', text: res.error ? t(res.error) : t('تعذر تنفيذ العملية', 'Failed to execute action') });
    }
  };

  return (
    <div className="space-y-2">
      <div className="bg-white px-2.5 py-2 rounded-lg border border-slate-200 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-sm font-black text-slate-900">{t('طلبات العملاء والمندوبين', 'Customer & Representative Orders')}</h1>
          <p className="text-[11px] text-slate-500">
            {t(
              'مسار مبسّط من مرحلتين: (1) مراجعة الطلب والتحقق من الكميات والأسعار ← (2) الاعتماد وتحويل الطلب إلى فاتورة بيع واحدة.',
              'Simplified 2-stage workflow: (1) Review order items, quantities & prices → (2) Approve & create a single sales invoice.'
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => refreshData()}
          className="px-2.5 py-1 rounded-md bg-white border border-slate-300 hover:bg-slate-50 text-xs font-bold text-slate-700 flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>{t('تحديث الطلبات', 'Refresh Orders')}</span>
        </button>
      </div>

      {feedback && (
        <div
          className={`px-2.5 py-1.5 rounded-md border text-xs font-bold ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Compact Summary Ledger Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200 border border-slate-200 rounded-md overflow-hidden">
        <div className="bg-white px-2.5 py-1.5 flex items-center justify-between">
          <span className="text-[11px] text-amber-800 font-bold flex items-center gap-1">
            <Clock className="w-3.5 h-3.5" /> {t('قيد المراجعة', 'Pending Review')}
          </span>
          <span className="text-sm font-black text-amber-950 font-mono tabular-nums">{stats.pending}</span>
        </div>
        <div className="bg-white px-2.5 py-1.5 flex items-center justify-between">
          <span className="text-[11px] text-blue-800 font-bold flex items-center gap-1">
            <ClipboardList className="w-3.5 h-3.5" /> {t('تمت المراجعة', 'Reviewed')}
          </span>
          <span className="text-sm font-black text-blue-950 font-mono tabular-nums">{stats.inProgress}</span>
        </div>
        <div className="bg-white px-2.5 py-1.5 flex items-center justify-between">
          <span className="text-[11px] text-[#003589] font-bold flex items-center gap-1">
            <Truck className="w-3.5 h-3.5" /> {t('بانتظار الإسناد / الفوترة', 'Awaiting Invoice/Rep')}
          </span>
          <span className="text-sm font-black text-[#011E58] font-mono tabular-nums">{stats.delivery}</span>
        </div>
        <div className="bg-white px-2.5 py-1.5 flex items-center justify-between">
          <span className="text-[11px] text-emerald-800 font-bold flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5" /> {t('تم اعتماد الفاتورة', 'Invoice Approved')}
          </span>
          <span className="text-sm font-black text-emerald-950 font-mono tabular-nums">{stats.done}</span>
        </div>
      </div>

      {/* Unified Orders Table */}
      <UnifiedDataTable<CustomerItemOrderRequest>
        compact
        title={t(`سجل طلبات العملاء والمندوبين (${filteredOrders.length})`, `Customer & Rep Orders Log (${filteredOrders.length})`)}
        data={filteredOrders}
        serverEntity="customer_orders"
        serverFilters={{
          status: statusFilter !== 'all' ? statusFilter : undefined,
          requesterType: requesterFilter !== 'all' ? requesterFilter : undefined,
        }}
        serverSortMap={{
          createdAt: 'createdAt',
          requestNumber: 'requestNumber',
          totalAmount: 'totalAmount',
        }}
        rowKey={(ord) => ord.id}
        onRowClick={(ord) => setSelectedOrderId(ord.id)}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder={t('بحث برقم الطلب، العميل، المحل، أو المندوب...', 'Search by order #, customer, shop, or rep...')}
        exportFilename="TEJARTY_STORE_Orders"
        pdfTitle={t('طلبات العملاء والمندوبين', 'Customer & Representative Orders')}
        emptyTitle={t('لا توجد طلبات مطابقة لخيارات البحث الحالية', 'No orders match the current filters')}
        emptySubtitle={t('جرّب تغيير فلاتر الحالة أو المصدر.', 'Try changing the status or source filters.')}
        toolbarFilters={
          <div className="awlad-filter-row w-full text-xs">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-7 flex-1 min-w-[155px] px-2 rounded-md border border-slate-300 font-bold bg-white text-[11px]"
            >
              <option value="all">{t('كل الحالات', 'All Statuses')}</option>
              {Object.entries(STATUS_META).map(([key, meta]) => (
                <option key={key} value={key}>
                  {isRtl ? meta.labelAr : meta.labelEn}
                </option>
              ))}
            </select>
            <select
              value={requesterFilter}
              onChange={(e) => setRequesterFilter(e.target.value as any)}
              className="h-7 flex-1 min-w-[155px] px-2 rounded-md border border-slate-300 font-bold bg-white text-[11px]"
            >
              <option value="all">{t('كل المصادر', 'All Sources')}</option>
              <option value="customer">{t('طلبات العملاء', 'Customer Orders')}</option>
              <option value="representative">{t('طلبات المناديب', 'Representative Orders')}</option>
            </select>
            <select
              value={routeFilter}
              onChange={(e) => setRouteFilter(e.target.value)}
              className="h-7 flex-1 min-w-[155px] px-2 rounded-md border border-slate-300 font-bold bg-white text-[11px]"
            >
              <option value="all">{t('كل خطوط السير', 'All Routes')}</option>
              <option value="__unassigned__">{t('بدون خط سير', 'No Route')}</option>
              {availableOrderRoutes.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </div>
        }
        headerActions={
          <div className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-1 py-0.5" aria-label={t('حجم خط الجدول', 'Table text size')}>
            <button type="button" onClick={() => setOrdersTableFontSize((size) => Math.max(11, size - 1))} disabled={ordersTableFontSize <= 11} className="h-9 w-9 md:h-7 md:w-7 inline-flex items-center justify-center rounded hover:bg-slate-100 disabled:opacity-40 touch-manipulation" title={t('تصغير النص', 'Decrease text size')} aria-label={t('تصغير النص', 'Decrease text size')}><Minus className="w-3.5 h-3.5" /></button>
            <span className="min-w-[38px] text-center text-xs font-bold tabular-nums">{ordersTableFontSize}px</span>
            <button type="button" onClick={() => setOrdersTableFontSize((size) => Math.min(18, size + 1))} disabled={ordersTableFontSize >= 18} className="h-6 w-7 inline-flex items-center justify-center rounded hover:bg-slate-100 disabled:opacity-40" title={t('تكبير النص', 'Increase text size')} aria-label={t('تكبير النص', 'Increase text size')}><Plus className="w-3.5 h-3.5" /></button>
          </div>
        }
        cellFontSize={ordersTableFontSize}
        columns={[
          {
            key: 'requestNumber',
            minWidth: '112px',
            header: t('رقم الطلب', 'Order #'),
            sortValue: (o) => o.requestNumber,
            exportValue: (o) => o.requestNumber,
            render: (ord) => <span className="font-mono font-bold text-slate-900">{ord.requestNumber}</span>,
          },
          {
            key: 'date',
            minWidth: '104px',
            header: t('التاريخ', 'Date'),
            sortValue: (o) => o.createdAt,
            exportValue: (o) => formatLocaleDate(o.createdAt),
            render: (ord) => <span className="font-mono tabular-nums">{formatLocaleDate(ord.createdAt)}</span>,
          },
          {
            key: 'time',
            minWidth: '76px',
            header: t('الوقت', 'Time'),
            sortValue: (o) => o.createdAt,
            exportValue: (o) => {
              const d = new Date(o.createdAt);
              return Number.isNaN(d.getTime()) ? '—' : new Intl.DateTimeFormat(locale === 'ar-EG' ? 'ar-EG' : 'en-US', { hour: '2-digit', minute: '2-digit' }).format(d);
            },
            render: (ord) => {
              const d = new Date(ord.createdAt);
              return <span className="font-mono tabular-nums">{Number.isNaN(d.getTime()) ? '—' : new Intl.DateTimeFormat(locale === 'ar-EG' ? 'ar-EG' : 'en-US', { hour: '2-digit', minute: '2-digit' }).format(d)}</span>;
            },
          },
          {
            key: 'customerName',
            minWidth: '145px',
            header: t('العميل', 'Customer'),
            sortValue: (o) => o.customerName,
            exportValue: (o) => o.customerName,
            render: (ord) => <span className="font-bold text-slate-900">{ord.customerName || '—'}</span>,
          },
          {
            key: 'shopName',
            minWidth: '135px',
            header: t('المحل', 'Shop'),
            sortValue: (o) => o.shopName || '',
            exportValue: (o) => o.shopName || '',
            render: (ord) => <span>{ord.shopName || '—'}</span>,
          },
          {
            key: 'customerPhone',
            minWidth: '120px',
            header: t('رقم التليفون', 'Phone'),
            sortValue: (o) => o.customerPhone || '',
            exportValue: (o) => o.customerPhone || '',
            render: (ord) => <span className="font-mono tabular-nums">{ord.customerPhone || customers.find((c) => c.id === ord.customerId)?.phone || '—'}</span>,
          },
          {
            key: 'source',
            minWidth: '120px',
            header: t('المصدر', 'Source'),
            sortValue: (o) => o.requesterType === 'representative' || Boolean(o.representativeId) ? o.representativeName || o.submittedByName || '' : t('تطبيق العميل', 'Customer App'),
            exportValue: (o) => o.requesterType === 'representative' || Boolean(o.representativeId) ? `${t('مندوب:', 'Rep:')} ${o.representativeName || o.submittedByName || ''}` : t('تطبيق العميل', 'Customer App'),
            render: (ord) => {
              const isRepReq = ord.requesterType === 'representative' || Boolean(ord.representativeId);
              const isStaffReq = ord.requesterType === 'staff';
              return <span className="font-bold text-slate-700">{isRepReq ? `${t('مندوب:', 'Rep:')} ${ord.representativeName || ord.submittedByName || ''}` : isStaffReq ? `${t('موظف:', 'Staff:')} ${ord.submittedByName || ''}` : t('تطبيق العميل', 'Customer App')}</span>;
            },
          },
          {
            key: 'itemsCount',
            minWidth: '82px',
            header: t('عدد الأصناف', 'Items Count'),
            align: 'center',
            sortValue: (o) => o.items?.length || 0,
            exportValue: (o) => o.items?.length || 0,
            render: (ord) => <span className="font-mono tabular-nums font-bold">{ord.items?.length || 0}</span>,
          },
          {
            key: 'total',
            minWidth: '112px',
            header: t('إجمالي الفاتورة', 'Invoice Total'),
            align: 'center',
            sortValue: (o) => o.invoiceTotal ?? getOrderTotal(o),
            exportValue: (o) => o.invoiceTotal ?? getOrderTotal(o),
            render: (ord) => <span className="font-mono font-black text-blue-950 tabular-nums">{formatLocaleNumber(ord.invoiceTotal ?? getOrderTotal(ord))} {t(settings.currency)}</span>,
          },
          {
            key: 'previousBalance',
            minWidth: '112px',
            header: t('الرصيد السابق', 'Previous Balance'),
            align: 'center',
            sortValue: (o) => {
              const balance = Number(customers.find((c) => c.id === o.customerId)?.currentBalance || 0);
              const invoiceDue = Number(o.invoiceRemainingAmount ?? o.remainingAmount ?? 0);
              return o.invoiceId ? balance - invoiceDue : balance;
            },
            exportValue: (o) => {
              const balance = Number(customers.find((c) => c.id === o.customerId)?.currentBalance || 0);
              const invoiceDue = Number(o.invoiceRemainingAmount ?? o.remainingAmount ?? 0);
              return o.invoiceId ? balance - invoiceDue : balance;
            },
            render: (ord) => {
              const customer = customers.find((c) => c.id === ord.customerId);
              if (!customer) return <span className="text-slate-400">—</span>;
              const balance = Number(customer.currentBalance || 0);
              const invoiceDue = Number(ord.invoiceRemainingAmount ?? ord.remainingAmount ?? 0);
              const previous = ord.invoiceId ? balance - invoiceDue : balance;
              return <span className="font-mono tabular-nums">{formatLocaleNumber(previous)} {t(settings.currency)}</span>;
            },
          },
          {
            key: 'currentBalance',
            minWidth: '112px',
            header: t('الرصيد الحالي', 'Current Balance'),
            align: 'center',
            sortValue: (o) => Number(customers.find((c) => c.id === o.customerId)?.currentBalance || 0),
            exportValue: (o) => Number(customers.find((c) => c.id === o.customerId)?.currentBalance || 0),
            render: (ord) => {
              const customer = customers.find((c) => c.id === ord.customerId);
              return customer
                ? <span className="font-mono font-bold tabular-nums">{formatLocaleNumber(Number(customer.currentBalance || 0))} {t(settings.currency)}</span>
                : <span className="text-slate-400">—</span>;
            },
          },
          {
            key: 'paid',
            minWidth: '100px',
            header: t('المدفوع', 'Paid'),
            align: 'center',
            sortValue: (o) => Number(o.invoicePaidAmount ?? o.advancePaidAmount ?? 0),
            exportValue: (o) => Number(o.invoicePaidAmount ?? o.advancePaidAmount ?? 0),
            render: (ord) => <span className="font-mono font-bold text-emerald-700 tabular-nums">{formatLocaleNumber(Number(ord.invoicePaidAmount ?? ord.advancePaidAmount ?? 0))} {t(settings.currency)}</span>,
          },
          {
            key: 'status',
            minWidth: '118px',
            header: t('حالة الفاتورة', 'Invoice Status'),
            align: 'center',
            sortValue: (o) => getStatusLabel(o.status),
            exportValue: (o) => getStatusLabel(o.status),
            render: (ord) => <span className={`inline-block px-2 py-0.5 rounded border font-bold ${getStatusCls(ord.status)}`}>{getStatusLabel(ord.status)}</span>,
          },
          {
            key: 'actions',
            minWidth: '116px',
            header: t('الإجراءات', 'Actions'),
            align: 'center',
            sortable: false,
            render: (ord) => (
              <div className="flex items-center justify-center gap-1 flex-wrap" onClick={(e) => e.stopPropagation()}>
                {canPrintDoc && (
                  <button type="button" onClick={() => handlePrintOrder(ord)} className="p-1.5 rounded-lg bg-slate-100 hover:bg-blue-50 text-slate-600 hover:text-blue-900 cursor-pointer" title={t('طباعة الطلب', 'Print Order')}><Printer className="w-4 h-4" /></button>
                )}
                <button type="button" onClick={() => setSelectedOrderId(ord.id)} className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer" title={t('عرض التفاصيل وسجل التحصيلات', 'View details & collection history')}><Eye className="w-4 h-4" /></button>
                {canManageSales && ord.status === 'pending' && (
                  <button type="button" disabled={busy} onClick={() => runAction(() => reviewCustomerItemOrder(ord.id), t('تمت مراجعة الطلب بنجاح', 'Order reviewed'))} className="px-2 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-800 font-bold cursor-pointer">{t('مراجعة الطلب', 'Review')}</button>
                )}
                {canManageSales && ['pending', 'under_review', 'approved'].includes(ord.status) && !ord.invoiceId && (
                  <>
                    <button type="button" disabled={busy} onClick={async () => { const ok = await runAction(() => approveCustomerItemOrder(ord.id), t('تم اعتماد الطلب وإنشاء فاتورة البيع تلقائيًا بنظام الآجل/الدفع عند التسليم', 'Order approved and sales invoice created automatically as credit / cash on delivery')); if (ok) await refreshData(); }} className="px-2 py-1 rounded-md bg-[#003589] hover:bg-[#0049B0] text-white font-bold cursor-pointer">{t(ord.status === 'approved' ? 'إعادة محاولة إصدار الفاتورة' : 'اعتماد وإصدار الفاتورة تلقائيًا', ord.status === 'approved' ? 'Retry Invoice Creation' : 'Approve & Create Invoice')}</button>
                    <button type="button" disabled={busy} onClick={() => { setRejectModalOrder(ord); setRejectReason(''); }} className="px-2 py-1 rounded-md bg-red-50 hover:bg-red-100 text-red-700 font-bold cursor-pointer">{t('رفض', 'Reject')}</button>
                  </>
                )}
                {canManageSales && ['approved', 'invoiced', 'preparing', 'ready_for_delivery', 'rep_assigned', 'out_for_delivery', 'delivered', 'collected', 'delivery_failed'].includes(ord.status) && (
                  <>
                    {['approved', 'invoiced', 'preparing', 'ready_for_delivery', 'rep_assigned', 'out_for_delivery', 'delivery_failed'].includes(ord.status) && (
                      <button type="button" onClick={() => { setAssignModalOrder(ord); setAssignRepId(ord.deliveryRepId || representatives[0]?.id || ''); setAssignTransferId(ord.linkedRepTransferId || ''); setAssignNotes(''); }} className="p-1.5 rounded-md bg-[#EEF3FA] hover:bg-[#DCE6F5] text-[#011E58] cursor-pointer" title={t('تعيين مندوب توصيل', 'Assign Delivery Rep')}><UserCheck className="w-4 h-4" /></button>
                    )}
                    {!ord.invoiceId && canRecordAdvance && (
                      <button type="button" onClick={() => { setSavedAdvanceSnap(null); setAdvanceModalOrder(ord); setAdvanceAmount(0); setAdvanceCashboxId(defaultCashboxId); setAdvanceNotes(''); }} className="p-1.5 rounded-md bg-[#EEF3FA] hover:bg-[#DCE6F5] text-[#003589] cursor-pointer" title={t('تسجيل دفعة مقدمة', 'Record Advance Payment')}><DollarSign className="w-4 h-4" /></button>
                    )}
                    {ord.invoiceId && canAdvanceStage && !['collected', 'closed', 'cancelled', 'rejected'].includes(ord.status) && (
                      <button type="button" onClick={() => { setCollectStageOrder(ord); setCollectMode('cash'); setCollectAmount(Number(ord.invoiceRemainingAmount ?? ord.remainingAmount ?? 0)); setCollectIdempotencyKey(`collect-order-${ord.id}-${Date.now()}`); setCollectCashboxId(defaultCashboxId); setCollectNotes(''); }} className="p-1.5 rounded-md bg-emerald-50 hover:bg-emerald-100 text-emerald-700 cursor-pointer" title={t('تسجيل التسليم والتحصيل', 'Record Delivery & Collection')}><CheckCircle2 className="w-4 h-4" /></button>
                    )}
                    {canManageSales && !['delivered', 'collected', 'closed', 'cancelled', 'rejected'].includes(ord.status) && (
                      <button type="button" onClick={() => { setCancelModalOrder(ord); setCancelReason(''); }} className="p-1.5 rounded-md bg-red-50 hover:bg-red-100 text-red-700 cursor-pointer" title={t('إلغاء الطلب', 'Cancel Order')}><XCircle className="w-4 h-4" /></button>
                    )}
                  </>
                )}
                {canManageSales && ['delivered', 'collected'].includes(ord.status) && !ord.invoiceId && (
                  <button type="button" onClick={() => { setCollectStageOrder(ord); setCollectMode('cash'); setCollectAmount(Number(ord.remainingAmount || 0)); setCollectIdempotencyKey(`collect-order-${ord.id}-${Date.now()}`); setCollectCashboxId(defaultCashboxId); setCollectNotes(''); }} className="p-1.5 rounded-md bg-emerald-50 hover:bg-emerald-100 text-emerald-700 cursor-pointer" title={t('تسجيل التحصيل', 'Record Collection')}><CheckCircle2 className="w-4 h-4" /></button>
                )}
                {canManageSales && ord.status === 'approved' && !ord.invoiceId && (
                  <button type="button" onClick={() => { setConvertModalOrder(ord); setConvertWarehouseId(defaultWarehouseId); setConvertCashboxId(defaultCashboxId); setConvertPaid(0); setConvertDiscount(0); setConvertPaymentType(hasTreasuryAccess ? 'cash' : 'credit'); setConvertNotes(''); }} className="px-2 py-1 rounded-md bg-[#003589] hover:bg-[#0049B0] text-white font-bold cursor-pointer">{t('تحويل لفاتورة', 'Convert to Invoice')}</button>
                )}
              </div>
            ),
          },
        ]}
      />

      {/* Order Detail Modal */}
      <Modal
        isOpen={Boolean(selectedOrder)}
        onClose={() => setSelectedOrderId(null)}
        title={selectedOrder ? t(`تفاصيل الطلب ${selectedOrder.requestNumber}`, `Order Details ${selectedOrder.requestNumber}`) : ''}
        subtitle={selectedOrder ? `${selectedOrder.customerName} · ${getStatusLabel(selectedOrder.status)}` : ''}
        maxWidth="4xl"
        footer={
          selectedOrder ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                {canPrintDoc && (
                  <button
                    type="button"
                    onClick={() => handlePrintOrder(selectedOrder)}
                    className="h-8 px-3 rounded-md bg-[#003589] hover:bg-[#0049B0] text-white font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>{t('طباعة الطلب', 'Print Order')}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedOrderId(null)}
                  className="h-8 px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-bold cursor-pointer"
                >
                  {t('إغلاق', 'Close')}
                </button>
              </div>
              {canManageSales &&
                ['approved', 'invoiced', 'preparing', 'ready_for_delivery', 'rep_assigned', 'out_for_delivery', 'delivered', 'collected', 'delivery_failed'].includes(selectedOrder.status) && (
                  <details className="group">
                    <summary className="h-8 px-2.5 rounded-md border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 font-bold inline-flex items-center cursor-pointer list-none select-none">
                      {t('مراحل التسليم المتقدمة (اختياري)', 'Advanced Delivery Stages (Optional)')}
                    </summary>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                    {['approved', 'invoiced', 'rep_assigned'].includes(selectedOrder.status) && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          runAction(
                            () => advanceOrderStage(selectedOrder.id, { status: 'preparing' }),
                            t('تم تحديث الحالة إلى قيد التجهيز', 'Status updated to preparing')
                          )
                        }
                        className="h-8 px-2.5 rounded-md bg-[#0049B0] hover:bg-[#003589] text-white font-bold cursor-pointer disabled:opacity-50"
                      >
                        {t('بدء التجهيز', 'Start Preparing')}
                      </button>
                    )}
                    {selectedOrder.status === 'delivery_failed' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          runAction(
                            () => advanceOrderStage(selectedOrder.id, { status: 'out_for_delivery', notes: t('إعادة إخراج الطلب للتوصيل بعد مراجعة الإدارة') }),
                            t('تمت إعادة اعتماد الطلب للتوصيل', 'Order approved for another delivery attempt')
                          )
                        }
                        className="h-8 px-2.5 rounded-md bg-amber-700 hover:bg-amber-800 text-white font-bold cursor-pointer disabled:opacity-50"
                      >
                        {t('إعادة اعتماد التوصيل', 'Approve Delivery Retry')}
                      </button>
                    )}
                    {selectedOrder.status === 'preparing' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          runAction(
                            () => advanceOrderStage(selectedOrder.id, {
                              status: 'out_for_delivery',
                              notes: t('اكتمل التجهيز وتم إخراج الطلب للتوصيل')
                            }),
                            t('تم إخراج الطلب للتوصيل', 'Order dispatched for delivery')
                          )
                        }
                        className="h-8 px-2.5 rounded-md bg-[#003589] hover:bg-[#0049B0] text-white font-bold cursor-pointer disabled:opacity-50"
                      >
                        {t('تأكيد التجهيز وخروج للتوصيل', 'Confirm Preparation & Dispatch')}
                      </button>
                    )}
                    {['out_for_delivery', 'rep_assigned'].includes(selectedOrder.status) && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          runAction(
                            () => advanceOrderStage(selectedOrder.id, { status: 'delivered' }),
                            t('تم تأكيد تسليم الطلب', 'Order delivery confirmed')
                          )
                        }
                        className="h-8 px-2.5 rounded-md bg-[#011E58] hover:bg-[#003589] text-white font-bold cursor-pointer disabled:opacity-50"
                      >
                        {t('تم التسليم', 'Mark Delivered')}
                      </button>
                    )}
                    {(selectedOrder.status === 'delivered' || (selectedOrder.status === 'collected' && selectedOrder.paymentStatus !== 'paid')) && canAdvanceStage && (
                      <button
                        type="button"
                        onClick={() => {
                          setSavedCollectSnap(null);
                          setCollectStageOrder(selectedOrder);
                          setCollectIdempotencyKey(`delivery-${selectedOrder.id}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
                          setCollectMode('cash');
                          setCollectAmount(Number(selectedOrder.invoiceRemainingAmount ?? selectedOrder.remainingAmount ?? 0));
                          setCollectCashboxId(defaultCashboxId);
                          setCollectMethod('cash');
                          setCollectNotes('');
                        }}
                        className="h-8 px-2.5 rounded-md bg-[#003589] hover:bg-[#0049B0] text-white font-bold cursor-pointer"
                      >
                        {t('تحصيل الدفعة', 'Collect Payment')}
                      </button>
                    )}
                    {['delivered', 'collected'].includes(selectedOrder.status) && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          runAction(
                            () => advanceOrderStage(selectedOrder.id, { status: 'closed' }),
                            t('تم إغلاق الطلب', 'Order closed')
                          )
                        }
                        className="h-8 px-2.5 rounded-md bg-slate-800 hover:bg-black text-white font-bold cursor-pointer disabled:opacity-50"
                      >
                        {t('إغلاق الطلب', 'Close Order')}
                      </button>
                    )}
                    {!selectedOrder.invoiceId && ['approved', 'preparing', 'rep_assigned', 'out_for_delivery'].includes(selectedOrder.status) && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setCancelModalOrder(selectedOrder);
                          setCancelReason('');
                        }}
                        className="h-8 px-2.5 rounded-md bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 font-bold cursor-pointer disabled:opacity-50"
                      >
                        {t('إلغاء الطلب', 'Cancel Order')}
                      </button>
                    )}
                    </div>
                  </details>
                )}
            </div>
          ) : undefined
        }
      >
        {selectedOrder && (
          <div className="space-y-2 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2 rounded-md bg-slate-50 border border-slate-200">
              <div>
                <p className="text-slate-500">{t('العميل:', 'Customer:')}</p>
                <p className="font-bold text-slate-900">{selectedOrder.customerName}</p>
                {selectedOrder.shopName && <p className="text-slate-600">{selectedOrder.shopName}</p>}
                {selectedOrder.customerPhone && <p className="font-mono text-slate-600" dir="ltr">{selectedOrder.customerPhone}</p>}
              </div>
              <div>
                <p className="text-slate-500">{t('التوصيل والملاحظات:', 'Delivery & Notes:')}</p>
                <p className="font-bold text-slate-800">{selectedOrder.deliveryAddress || t('غير محدد', 'Not specified')}</p>
                {selectedOrder.geoCoordinates && (
                  <a
                    href={`https://maps.google.com/?q=${encodeURIComponent(selectedOrder.geoCoordinates)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[#003589] hover:text-[#0049B0] font-bold mt-1"
                  >
                    <MapPin className="w-3.5 h-3.5" /> {t('عرض الموقع الجغرافي', 'View Location on Map')}
                  </a>
                )}
                {selectedOrder.deliveryRepName && (
                  <p className="text-[#011E58] font-bold mt-1">
                    {t('مندوب التوصيل:', 'Delivery Rep:')} {selectedOrder.deliveryRepName}
                  </p>
                )}
                {selectedOrder.linkedRepTransferId ? (
                  <div className="mt-1.5 flex items-center gap-2 flex-wrap">
                    <span className="text-[11px] font-bold text-slate-600">{t('أمر التحويل المرتبط:', 'Linked Transfer:')}</span>
                    <button
                      type="button"
                      onClick={() => setLedgerTransferId(selectedOrder.linkedRepTransferId!)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#EEF3FA] hover:bg-[#DCE6F5] text-[#003589] font-mono font-bold text-[11px] cursor-pointer"
                    >
                      <Truck className="w-3 h-3" />
                      {selectedOrder.linkedRepTransferNumber || selectedOrder.linkedRepTransferId}
                    </button>
                  </div>
                ) : (
                  canManageSales && !['rejected', 'cancelled'].includes(selectedOrder.status) && (
                    <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                      <select
                        value={linkTransferChoice}
                        onChange={(e) => setLinkTransferChoice(e.target.value)}
                        className="h-7 px-2 rounded border border-slate-300 bg-white text-[11px] font-bold max-w-[180px]"
                      >
                        <option value="">{t('-- ربط بأمر تحويل --', '-- Link Transfer --')}</option>
                        {repItemTransfers
                          .filter((tr) => !['rejected', 'cancelled'].includes(tr.status) && (!tr.linkedCustomerOrderId || tr.linkedCustomerOrderId === selectedOrder.id))
                          .map((tr) => (
                            <option key={tr.id} value={tr.id}>
                              {tr.requestNumber} - {tr.representativeName}
                            </option>
                          ))}
                      </select>
                      <button
                        type="button"
                        disabled={!linkTransferChoice || linkTransferBusy}
                        onClick={async () => {
                          if (!linkTransferChoice) return;
                          setLinkTransferBusy(true);
                          setFeedback(null);
                          try {
                            await apiRequest(`/api/orders/${encodeURIComponent(selectedOrder.id)}/link-transfer`, {
                              method: 'POST',
                              body: { transferId: linkTransferChoice },
                            });
                            setLinkTransferChoice('');
                            setFeedback({ type: 'ok', text: t('تم ربط الطلب بأمر التحويل بنجاح', 'Order linked to transfer order successfully') });
                            await refreshData();
                          } catch (err) {
                            setFeedback({ type: 'err', text: err instanceof Error ? err.message : t('تعذر ربط أمر التحويل', 'Failed to link transfer order') });
                          } finally {
                            setLinkTransferBusy(false);
                          }
                        }}
                        className="h-7 px-2.5 rounded bg-[#003589] hover:bg-[#011E58] text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
                      >
                        {linkTransferBusy ? t('جاري الربط...', 'Linking...') : t('ربط', 'Link')}
                      </button>
                    </div>
                  )
                )}
              </div>
            </div>

            <UnifiedDataTable<(typeof selectedOrder.items)[number]>
              compact
              searchable={false}
              data={selectedOrder.items || []}
              rowKey={(it, idx) => `${it.productId || it.productName}-${idx}`}
              maxHeightClassName="max-h-72"
              columns={[
                {
                  key: 'productName',
                  header: t('الصنف', 'Item'),
                  render: (it) => <span className="font-bold text-slate-900">{it.productName}</span>,
                },
                {
                  key: 'unit',
                  header: t('الوحدة', 'Unit'),
                  align: 'center',
                  render: (it) => <span>{t(it.unit)}</span>,
                },
                {
                  key: 'quantity',
                  header: t('الكمية', 'Qty'),
                  align: 'center',
                  render: (it) => <span className="font-mono tabular-nums font-bold">{it.quantity}</span>,
                },
                {
                  key: 'unitPrice',
                  header: t('السعر المرجعي', 'Ref. Price'),
                  align: 'center',
                  render: (it) => (
                    <span className="font-mono tabular-nums">
                      {formatLocaleNumber(Number(it.unitPrice ?? 0))} {t(settings.currency)}
                    </span>
                  ),
                },
                {
                  key: 'total',
                  header: t('الإجمالي', 'Total'),
                  align: 'center',
                  render: (it) => (
                    <span className="font-mono tabular-nums font-black text-blue-950">
                      {formatLocaleNumber(Number(it.unitPrice ?? 0) * Number(it.quantity || 0))} {t(settings.currency)}
                    </span>
                  ),
                },
              ]}
            />

            {selectedOrder.notes && (
              <div className="px-2.5 py-1.5 rounded-md bg-amber-50 border border-amber-200 text-amber-900">
                <strong>{t('ملاحظات:', 'Notes:')}</strong> {selectedOrder.notes}
              </div>
            )}

            {/* Linked Invoice Payment Summary & History */}
            {(selectedOrder.invoiceId || (selectedOrder.paymentsHistory && selectedOrder.paymentsHistory.length > 0)) && (
              <div className="p-2 rounded-md bg-slate-50 border border-slate-200 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-black text-slate-900">
                    {t('ملخص سداد الفاتورة', 'Invoice Payment Summary')} {selectedOrder.invoiceNumber ? `(${selectedOrder.invoiceNumber})` : ''}
                  </span>
                  <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                    selectedOrder.paymentStatus === 'paid'
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : selectedOrder.paymentStatus === 'partial'
                      ? 'bg-blue-50 text-blue-800 border-blue-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                  }`}>
                    {selectedOrder.paymentStatus === 'paid'
                      ? t('مسدد بالكامل', 'Fully Paid')
                      : selectedOrder.paymentStatus === 'partial'
                      ? t('مدفوع جزئياً', 'Partially Paid')
                      : t('غير مسدد', 'Unpaid')}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-px text-center bg-slate-200 rounded-md overflow-hidden border border-slate-200 tabular-nums">
                  <div className="bg-white px-2 py-1.5">
                    <span className="block text-[10px] text-slate-500">{t('إجمالي الفاتورة', 'Invoice Total')}</span>
                    <strong className="font-mono text-slate-900">{formatLocaleNumber(Number(selectedOrder.invoiceTotal ?? getOrderTotal(selectedOrder)))} {t(settings.currency)}</strong>
                  </div>
                  <div className="bg-white px-2 py-1.5">
                    <span className="block text-[10px] text-slate-500">{t('المدفوع', 'Paid')}</span>
                    <strong className="font-mono text-emerald-700">{formatLocaleNumber(Number(selectedOrder.invoicePaidAmount ?? selectedOrder.advancePaidAmount ?? 0))} {t(settings.currency)}</strong>
                  </div>
                  <div className="bg-white px-2 py-1.5">
                    <span className="block text-[10px] text-slate-500">{t('المتبقي', 'Remaining')}</span>
                    <strong className="font-mono text-red-600">{formatLocaleNumber(Number(selectedOrder.invoiceRemainingAmount ?? selectedOrder.remainingAmount ?? 0))} {t(settings.currency)}</strong>
                  </div>
                </div>
                {selectedOrder.paymentsHistory && selectedOrder.paymentsHistory.length > 0 && (
                  <UnifiedDataTable<NonNullable<CustomerItemOrderRequest['paymentsHistory']>[number]>
                    compact
                    searchable={false}
                    data={selectedOrder.paymentsHistory}
                    rowKey={(ph) => ph.id}
                    maxHeightClassName="max-h-60"
                    columns={[
                      {
                        key: 'paymentNumber',
                        header: t('رقم الدفعة', 'Payment #'),
                        render: (ph) => <span className="font-mono">{ph.paymentNumber}</span>,
                      },
                      {
                        key: 'date',
                        header: t('التاريخ', 'Date'),
                        render: (ph) => <span className="font-mono tabular-nums">{ph.date}</span>,
                      },
                      {
                        key: 'amount',
                        header: t('المبلغ', 'Amount'),
                        align: 'center',
                        render: (ph) => (
                          <span className="font-mono font-bold text-emerald-700 tabular-nums">
                            {formatLocaleNumber(ph.amount)} {t(settings.currency)}
                          </span>
                        ),
                      },
                      {
                        key: 'method',
                        header: t('الخزينة / الطريقة', 'Cashbox / Method'),
                        render: (ph) => <span>{ph.cashboxName || t(ph.paymentMethod)}</span>,
                      },
                      {
                        key: 'notes',
                        header: t('ملاحظات', 'Notes'),
                        render: (ph) => <span className="text-slate-500">{ph.notes || '—'}</span>,
                      },
                    ]}
                  />
                )}
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Collect Order Stage Modal */}
      <Modal
        isOpen={Boolean(collectStageOrder)}
        onClose={() => !busy && setCollectStageOrder(null)}
        title={collectStageOrder ? t(`تحصيل دفعة للطلب ${collectStageOrder.requestNumber}`, `Collect Payment for Order ${collectStageOrder.requestNumber}`) : ''}
        maxWidth="md"
        footer={
          <DocumentActionFooter
            isSaving={busy}
            canSave={canAdvanceStage}
            saveDisabled={Boolean(savedCollectSnap)}
            saveDisabledReason={
              !canAdvanceStage
                ? t('لا تملك صلاحية تسجيل تحصيل الطلب', 'Missing order collection permission')
                : savedCollectSnap
                ? t('تم حفظ التحصيل بالفعل — اضغط طباعة أو ابدأ مستنداً جديداً', 'Collection already saved — click Print or close')
                : undefined
            }
            canPrint={canPrintDoc}
            savedDoc={savedCollectSnap?.meta || null}
            printDisabledReason={
              !canPrintDoc
                ? t('لا تملك صلاحية الطباعة', 'Missing print permission')
                : t('احفظ التحصيل أولاً لتفعيل الطباعة', 'Save collection first to enable print')
            }
            onSave={() => { void handleSaveCollectOrderStage(); }}
            onPrint={() => {
              if (!savedCollectSnap || !canPrintDoc) return;
              setPrintData(savedCollectSnap.printData);
              setIsPrintModalOpen(true);
            }}
            onCancel={() => setCollectStageOrder(null)}
          />
        }
      >
        <form
          id="collect-order-stage-form"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSaveCollectOrderStage();
          }}
          className="space-y-2 text-xs"
        >
          <fieldset disabled={Boolean(savedCollectSnap) || busy} className="space-y-2">
            <div>
              <label className="block font-bold text-slate-700 mb-0.5">{t('طريقة السداد عند التسليم:', 'Payment at delivery:')}</label>
              <select
                value={collectMode}
                onChange={(e) => {
                  const mode = e.target.value as 'cash' | 'credit' | 'partial';
                  setCollectMode(mode);
                  const remaining = Number(collectStageOrder?.invoiceRemainingAmount ?? collectStageOrder?.remainingAmount ?? 0);
                  setCollectAmount(mode === 'cash' ? remaining : 0);
                  setCollectMethod('cash');
                }}
                className="w-full h-8 py-1 px-2 rounded-md border border-slate-300 bg-white font-bold"
              >
                <option value="cash">{t('نقدي — تحصيل كامل المتبقي', 'Cash — collect full balance')}</option>
                <option value="credit">{t('آجل — بدون تحصيل نقدي', 'Credit — no cash collected')}</option>
                <option value="partial">{t('تحصيل جزئي — أدخل المبلغ الفعلي', 'Partial — enter actual amount')}</option>
              </select>
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-0.5">{t(`المبلغ المحصل (${t(settings.currency)}):`, `Collected Amount (${t(settings.currency)}):`)}</label>
              <input
                type="number"
                min={0}
                step="0.01"
                required
                max={Number(collectStageOrder?.invoiceRemainingAmount ?? collectStageOrder?.remainingAmount ?? 0)}
                disabled={collectMode === 'credit' || collectMode === 'cash'}
                value={Number.isFinite(collectAmount) ? collectAmount : 0}
                onChange={(e) => setCollectAmount(e.target.value === '' ? 0 : Number(e.target.value))}
                className="w-full h-8 py-1 px-2 rounded-md border border-slate-300 font-mono font-bold disabled:bg-slate-100"
              />
            </div>
            <div className={hasTreasuryAccess ? 'grid grid-cols-1 sm:grid-cols-2 gap-2' : 'grid grid-cols-1 gap-2'}>
              {hasTreasuryAccess && (
                <div>
                  <label className="block font-bold text-slate-700 mb-0.5">{t('الخزينة:', 'Cashbox:')}</label>
                  <select
                    value={collectCashboxId}
                    onChange={(e) => setCollectCashboxId(e.target.value)}
                    className="w-full h-8 py-1 px-2 rounded-md border border-slate-300 bg-white font-bold"
                  >
                    {cashboxes.map((cb) => (
                      <option key={cb.id} value={cb.id}>{cb.name}</option>
                    ))}
                  </select>
                </div>
              )}
              <div className="text-[11px] text-slate-500 self-end pb-1">{t('يُسجل النظام النقدية الفعلية فقط في عهدة المندوب، ولا تُسجل قيمة الآجل كتحصيل.', 'Only actual cash is posted to representative custody; credit is never recorded as collected.')}</div>
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-0.5">{t('ملاحظات:', 'Notes:')}</label>
              <input
                type="text"
                value={collectNotes}
                onChange={(e) => setCollectNotes(e.target.value)}
                className="w-full h-8 py-1 px-2 rounded-md border border-slate-300"
              />
            </div>
          </fieldset>
        </form>
      </Modal>

      {/* Reject Modal */}
      <Modal
        isOpen={Boolean(rejectModalOrder)}
        onClose={() => !busy && setRejectModalOrder(null)}
        title={t('رفض الطلب', 'Reject Order')}
        maxWidth="md"
        footer={
          <div className="flex justify-end gap-2 text-xs">
            <button
              type="button"
              onClick={() => setRejectModalOrder(null)}
              className="h-8 px-3 rounded-md border border-slate-300 bg-white font-bold cursor-pointer"
            >
              {t('إلغاء', 'Cancel')}
            </button>
            <button
              type="submit"
              form="reject-order-form"
              disabled={busy}
              className="h-8 px-3 rounded-md bg-red-600 hover:bg-red-700 text-white font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <XCircle className="w-3.5 h-3.5" /> {t('تأكيد الرفض', 'Confirm Rejection')}
            </button>
          </div>
        }
      >
        <form
          id="reject-order-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!rejectModalOrder) return;
            const ok = await runAction(
              () => rejectCustomerItemOrder(rejectModalOrder.id, rejectReason.trim() || t('مرفوض من الإدارة', 'Rejected by management')),
              t('تم رفض الطلب', 'Order rejected')
            );
            if (ok) setRejectModalOrder(null);
          }}
          className="space-y-2 text-xs"
        >
          <label className="block font-bold text-slate-700">{t('سبب الرفض:', 'Rejection Reason:')}</label>
          <textarea
            required
            rows={3}
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            className="w-full py-1.5 px-2 rounded-md border border-slate-300"
          />
        </form>
      </Modal>

      {/* Cancel Order Modal */}
      <Modal
        isOpen={Boolean(cancelModalOrder)}
        onClose={() => !busy && setCancelModalOrder(null)}
        title={cancelModalOrder ? t(`إلغاء الطلب ${cancelModalOrder.requestNumber}`, `Cancel Order ${cancelModalOrder.requestNumber}`) : ''}
        maxWidth="md"
        footer={
          <div className="flex justify-end gap-2 text-xs">
            <button
              type="button"
              onClick={() => setCancelModalOrder(null)}
              className="h-8 px-3 rounded-md border border-slate-300 bg-white font-bold cursor-pointer"
            >
              {t('تراجع', 'Back')}
            </button>
            <button
              type="submit"
              form="cancel-order-form"
              disabled={busy}
              className="h-8 px-3 rounded-md bg-red-600 hover:bg-red-700 text-white font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <XCircle className="w-3.5 h-3.5" /> {busy ? t('جاري الإلغاء...', 'Cancelling...') : t('تأكيد الإلغاء', 'Confirm Cancellation')}
            </button>
          </div>
        }
      >
        <form
          id="cancel-order-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!cancelModalOrder) return;
            const ok = await runAction(
              () =>
                advanceOrderStage(cancelModalOrder.id, {
                  status: 'cancelled',
                  notes: cancelReason.trim() || t('إلغاء الطلب من الإدارة', 'Order cancelled by management'),
                }),
              t('تم إلغاء الطلب بنجاح', 'Order cancelled successfully')
            );
            if (ok) setCancelModalOrder(null);
          }}
          className="space-y-2 text-xs"
        >
          <p className="text-[11px] text-slate-600">
            {t(
              'سيتم إلغاء الطلب وتحويل أي دفعات مقدمة مسجلة عليه إلى رصيد دائن للعميل تلقائياً.',
              'The order will be cancelled and any active advance payments will be preserved as customer credit.'
            )}
          </p>
          <label className="block font-bold text-slate-700">{t('سبب الإلغاء:', 'Cancellation Reason:')}</label>
          <textarea
            rows={3}
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            className="w-full py-1.5 px-2 rounded-md border border-slate-300"
          />
        </form>
      </Modal>

      {/* Assign Delivery Rep Modal */}
      <Modal
        isOpen={Boolean(assignModalOrder)}
        onClose={() => !busy && setAssignModalOrder(null)}
        title={t('إسناد مندوب توصيل', 'Assign Delivery Representative')}
        maxWidth="md"
        footer={
          <div className="flex justify-end gap-2 text-xs">
            <button
              type="button"
              onClick={() => setAssignModalOrder(null)}
              className="h-8 px-3 rounded-md border border-slate-300 bg-white font-bold cursor-pointer"
            >
              {t('إلغاء', 'Cancel')}
            </button>
            <button
              type="submit"
              form="assign-rep-order-form"
              disabled={busy || !assignRepId}
              className="h-8 px-3 rounded-md bg-[#003589] hover:bg-[#0049B0] text-white font-bold cursor-pointer disabled:opacity-50"
            >
              {busy ? t('جاري الحفظ...', 'Saving...') : t('حفظ', 'Save')}
            </button>
          </div>
        }
      >
        <form
          id="assign-rep-order-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!assignModalOrder || !assignRepId) return;
            const ok = await runAction(
              () =>
                assignOrderDeliveryRep(
                  assignModalOrder.id,
                  assignRepId,
                  assignNotes,
                  assignTransferId ? { linkedRepTransferId: assignTransferId } : undefined
                ),
              t('تم إسناد المندوب للتوصيل بنجاح', 'Delivery rep assigned successfully')
            );
            if (ok) setAssignModalOrder(null);
          }}
          className="space-y-2 text-xs"
        >
          <div>
            <label className="block font-bold text-slate-700 mb-0.5">{t('اختر المندوب:', 'Select Representative:')}</label>
            <select
              required
              value={assignRepId}
              onChange={(e) => {
                const nextRep = e.target.value;
                setAssignRepId(nextRep);
                if (assignModalOrder && !assignModalOrder.linkedRepTransferId && assignTransferId) {
                  const chosenTr = repItemTransfers.find((tr) => tr.id === assignTransferId);
                  if (chosenTr && chosenTr.representativeId !== nextRep) {
                    setAssignTransferId('');
                  }
                }
              }}
              className="w-full h-8 py-1 px-2 rounded-md border border-slate-300 bg-white font-bold"
            >
              <option value="">{t('-- اختر مندوباً --', '-- Select Representative --')}</option>
              {representatives.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
          {assignModalOrder?.linkedRepTransferId ? (
            <div className="p-2 rounded border border-amber-200 bg-amber-50 text-amber-900 font-bold text-[11px]">
              {t('الطلب مربوط بأمر التحويل:', 'Order is linked to transfer:')}{' '}
              <span className="font-mono">{assignModalOrder.linkedRepTransferNumber || assignModalOrder.linkedRepTransferId}</span>
            </div>
          ) : (
            <div>
              <label className="block font-bold text-slate-700 mb-0.5">
                {t('ربط بأمر تحويل (اختياري):', 'Link Transfer Order (Optional):')}
              </label>
              <select
                value={assignTransferId}
                onChange={(e) => setAssignTransferId(e.target.value)}
                className="w-full h-8 py-1 px-2 rounded-md border border-slate-300 bg-white font-bold"
              >
                <option value="">{t('-- بدون ربط بأمر تحويل --', '-- No transfer order link --')}</option>
                {assignableRepTransfers.length === 0 ? (
                  <option value="" disabled>
                    {t('لا توجد أوامر تحويل متاحة لهذا المندوب حالياً', 'No available transfer orders for this representative')}
                  </option>
                ) : (
                  assignableRepTransfers.map((tr) => (
                    <option key={tr.id} value={tr.id}>
                      {tr.requestNumber} - {tr.representativeName}
                    </option>
                  ))
                )}
              </select>
            </div>
          )}
          <div>
            <label className="block font-bold text-slate-700 mb-0.5">{t('ملاحظات التوصيل:', 'Delivery Notes:')}</label>
            <input
              type="text"
              value={assignNotes}
              onChange={(e) => setAssignNotes(e.target.value)}
              className="w-full h-8 py-1 px-2 rounded-md border border-slate-300"
            />
          </div>
        </form>
      </Modal>

      {/* Advance Payment Modal */}
      <Modal
        isOpen={Boolean(advanceModalOrder)}
        onClose={() => !busy && setAdvanceModalOrder(null)}
        title={t('تسجيل دفعة مقدمة على الطلب', 'Record Advance Payment on Order')}
        maxWidth="md"
        footer={
          <DocumentActionFooter
            isSaving={busy}
            canSave={canRecordAdvance}
            saveDisabled={Boolean(savedAdvanceSnap) || advanceAmount <= 0}
            saveDisabledReason={
              !canRecordAdvance
                ? t('لا تملك صلاحية تسجيل الدفعات المقدمة', 'Missing advance payment permission')
                : savedAdvanceSnap
                ? t('تم تسجيل الدفعة بالفعل — اضغط طباعة أو إغلاق', 'Advance payment already saved')
                : advanceAmount <= 0
                ? t('أدخل مبلغاً أكبر من صفر', 'Enter an amount greater than zero')
                : undefined
            }
            canPrint={canPrintDoc}
            savedDoc={savedAdvanceSnap?.meta || null}
            printDisabledReason={
              !canPrintDoc
                ? t('لا تملك صلاحية الطباعة', 'Missing print permission')
                : t('احفظ الدفعة المقدمة أولاً لتفعيل الطباعة', 'Save advance payment first to print')
            }
            onSave={() => { void handleSaveAdvancePayment(); }}
            onPrint={() => {
              if (!savedAdvanceSnap || !canPrintDoc) return;
              setPrintData(savedAdvanceSnap.printData);
              setIsPrintModalOpen(true);
            }}
            onCancel={() => setAdvanceModalOrder(null)}
          />
        }
      >
        <form
          id="advance-payment-order-form"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSaveAdvancePayment();
          }}
          className="space-y-2 text-xs"
        >
          <fieldset disabled={Boolean(savedAdvanceSnap) || busy} className="space-y-2">
            <div>
              <label className="block font-bold text-slate-700 mb-0.5">{t(`المبلغ (${t(settings.currency)}):`, `Amount (${t(settings.currency)}):`)}</label>
              <input
                type="number"
                min={0.01}
                step="0.01"
                required
                value={advanceAmount || ''}
                onChange={(e) => setAdvanceAmount(e.target.value === '' ? 0 : Number(e.target.value))}
                className="w-full h-8 py-1 px-2 rounded-md border border-slate-300 font-mono font-bold"
              />
            </div>
            <div className={hasTreasuryAccess ? 'grid grid-cols-1 sm:grid-cols-2 gap-2' : 'grid grid-cols-1 gap-2'}>
              {hasTreasuryAccess && (
                <div>
                  <label className="block font-bold text-slate-700 mb-0.5">{t('الخزينة:', 'Cashbox:')}</label>
                  <select
                    value={advanceCashboxId}
                    onChange={(e) => setAdvanceCashboxId(e.target.value)}
                    className="w-full h-8 py-1 px-2 rounded-md border border-slate-300 bg-white font-bold"
                  >
                    {cashboxes.map((cb) => (
                      <option key={cb.id} value={cb.id}>
                        {cb.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="block font-bold text-slate-700 mb-0.5">{t('الطريقة:', 'Method:')}</label>
                <select
                  value={advanceMethod}
                  onChange={(e) => setAdvanceMethod(e.target.value as any)}
                  className="w-full h-8 py-1 px-2 rounded-md border border-slate-300 bg-white font-bold"
                >
                  <option value="cash">{t('نقدي', 'Cash')}</option>
                  <option value="bank">{t('تحويل بنكي', 'Bank Transfer')}</option>
                  <option value="cheque">{t('شيك', 'Cheque')}</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-0.5">{t('ملاحظات:', 'Notes:')}</label>
              <input
                type="text"
                value={advanceNotes}
                onChange={(e) => setAdvanceNotes(e.target.value)}
                className="w-full h-8 py-1 px-2 rounded-md border border-slate-300"
              />
            </div>
          </fieldset>
        </form>
      </Modal>

      {/* Convert Order to Sales Invoice Modal */}
      <Modal
        isOpen={Boolean(convertModalOrder)}
        onClose={() => !busy && setConvertModalOrder(null)}
        title={convertModalOrder ? t(`تحويل الطلب ${convertModalOrder.requestNumber} إلى فاتورة`, `Convert Order ${convertModalOrder.requestNumber} to Invoice`) : ''}
        maxWidth="md"
        footer={
          <DocumentActionFooter
            isSaving={busy}
            canSave={canManageSales}
            saveDisabled={Boolean(savedConvertSnap)}
            saveDisabledReason={
              !canManageSales
                ? t('لا تملك صلاحية إدارة المبيعات', 'Missing sales management permission')
                : savedConvertSnap
                ? t('تم تحويل الطلب إلى فاتورة بالفعل — اضغط طباعة لعرض الفاتورة', 'Order already converted — press Print to print invoice')
                : undefined
            }
            saveLabel={t('حفظ وتحويل لفاتورة', 'Save & Convert')}
            canPrint={canPrintDoc}
            savedDoc={savedConvertSnap?.meta || null}
            printDisabledReason={
              !canPrintDoc
                ? t('لا تملك صلاحية الطباعة', 'Missing print permission')
                : t('احفظ وحوّل الطلب لفاتورة أولاً لتفعيل الطباعة', 'Save & convert to invoice first to print')
            }
            onSave={() => { void handleSaveConvertOrder(); }}
            onPrint={() => {
              if (!savedConvertSnap || !canPrintDoc) return;
              setPrintData(savedConvertSnap.printData);
              setIsPrintModalOpen(true);
            }}
            onCancel={() => setConvertModalOrder(null)}
          />
        }
      >
        <form
          id="convert-order-invoice-form"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSaveConvertOrder();
          }}
          className="space-y-2 text-xs"
        >
          <fieldset disabled={Boolean(savedConvertSnap) || busy} className="space-y-2">
            <div className={hasTreasuryAccess ? 'grid grid-cols-1 sm:grid-cols-2 gap-2' : 'grid grid-cols-1 gap-2'}>
              <div>
                <label className="block font-bold text-slate-700 mb-0.5">{t('مستودع الصرف:', 'Issue Warehouse:')}</label>
                <select
                  value={convertWarehouseId}
                  onChange={(e) => setConvertWarehouseId(e.target.value)}
                  className="w-full h-8 py-1 px-2 rounded-md border border-slate-300 bg-white font-bold"
                >
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {t(w.name)}
                    </option>
                  ))}
                </select>
              </div>
              {hasTreasuryAccess && (
                <div>
                  <label className="block font-bold text-slate-700 mb-0.5">{t('الخزينة:', 'Cashbox:')}</label>
                  <select
                    value={convertCashboxId}
                    onChange={(e) => setConvertCashboxId(e.target.value)}
                    className="w-full h-8 py-1 px-2 rounded-md border border-slate-300 bg-white font-bold"
                  >
                    {cashboxes.map((cb) => (
                      <option key={cb.id} value={cb.id}>
                        {cb.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            <div className={hasTreasuryAccess ? 'grid grid-cols-1 sm:grid-cols-3 gap-2' : 'grid grid-cols-1 gap-2'}>
              {hasTreasuryAccess && (
                <>
                  <div>
                    <label className="block font-bold text-slate-700 mb-0.5">{t('نوع الدفع:', 'Payment Type:')}</label>
                    <select
                      value={convertPaymentType}
                      onChange={(e) => setConvertPaymentType(e.target.value as any)}
                      className="w-full h-8 py-1 px-2 rounded-md border border-slate-300 bg-white font-bold"
                    >
                      <option value="cash">{t('نقدي', 'Cash')}</option>
                      <option value="partial">{t('جزئي', 'Partial')}</option>
                      <option value="credit">{t('آجل', 'Credit')}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-0.5">{t('المدفوع عند الفاتورة:', 'Paid at Invoice:')}</label>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={convertPaid || ''}
                      onChange={(e) => setConvertPaid(e.target.value === '' ? 0 : Number(e.target.value))}
                      className="w-full h-8 py-1 px-2 rounded-md border border-slate-300 font-mono font-bold"
                    />
                  </div>
                </>
              )}
              <div>
                <label className="block font-bold text-slate-700 mb-0.5">{t('الخصم:', 'Discount:')}</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={convertDiscount || ''}
                  onChange={(e) => setConvertDiscount(e.target.value === '' ? 0 : Number(e.target.value))}
                  className="w-full h-8 py-1 px-2 rounded-md border border-slate-300 font-mono font-bold"
                />
              </div>
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-0.5">{t('ملاحظات الفاتورة:', 'Invoice Notes:')}</label>
              <input
                type="text"
                value={convertNotes}
                onChange={(e) => setConvertNotes(e.target.value)}
                className="w-full h-8 py-1 px-2 rounded-md border border-slate-300"
              />
            </div>
          </fieldset>
        </form>
      </Modal>

      <PrintDocumentModal
        isOpen={isPrintModalOpen}
        onClose={() => setIsPrintModalOpen(false)}
        data={printData}
      />
      <TransferOrderLedgerModal
        isOpen={Boolean(ledgerTransferId)}
        transferId={ledgerTransferId}
        onClose={() => setLedgerTransferId(null)}
      />
    </div>
  );
};

