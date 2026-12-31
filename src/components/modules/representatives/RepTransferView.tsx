import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { 
  ArrowLeftRight, CheckCircle2, XCircle, Clock, AlertCircle, Plus, 
  Printer, History, User, Boxes, Truck, Edit, Eye, Check,
  Download, PackageCheck, RotateCcw, AlertTriangle, Wallet, RefreshCw, Barcode
} from 'lucide-react';
import { useData } from '../../../context/DataContext';
import { useAuth } from '../../../context/AuthContext';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleDateTime, formatLocaleNumber } from '../../../i18n/translator';
import { RepTransfer, RepItemTransferRequest, Representative, RepCustodyStatementResponse, UserPermissions, TransferOrderIntegratedReportRow } from '../../../types';
import { apiRequest } from '../../../services/api';
import { Modal } from '../../common/Modal';
import { DocumentActionFooter, SavedDocumentMeta } from '../../common/DocumentActionFooter';
import { ConfirmDialog } from '../../common/ConfirmDialog';
import { ProductSearchSelect } from '../../common/ProductSearchSelect';
import {
  LinkedGroupCategoryFilter,
  filterProductsByGroupCategory,
  resolveGroupCategoryCascade,
} from '../../common/LinkedGroupCategoryFilter';
import { EditableItemGrid } from '../../common/EditableItemGrid';
import { QuantityInput } from '../../common/QuantityInput';
import { PrintDocumentModal, PrintData } from '../../common/PrintDocument';
import { SearchableFilterSelect } from '../../common/SearchableFilterSelect';
import { handleDocumentKeyDown } from '../../../utils/keyboardForm';
import { RepCustodyReturnRequestsPanel } from './RepCustodyReturnRequestsPanel';

const roundQty3 = (val: number) => Math.round((Number(val || 0) + Number.EPSILON) * 1000) / 1000;
import { exportToExcel } from '../../common/ExcelExporter';
import { UnifiedDataTable } from '../../common/UnifiedDataTable';
import { CashTransferIcon, StockTransfersIcon, RepsFleetIcon, AccountsLedgerIcon } from '../../common/AppIcons';
import { TransferOrderLedgerModal } from './TransferOrderLedgerModal';
import { UnifiedRepStatementView } from './UnifiedRepStatementView';

const REP_DEFAULT_PERMISSIONS: UserPermissions = {
  canView: true,
  canAdd: true,
  canEdit: true,
  canDelete: false,
  canPrint: true,
  canExport: false,
  canViewReports: false,
  canManageSales: true,
  canManagePurchases: false,
  canCreatePurchase: true,
  canManageInventory: false,
  canManageWarehouses: false,
  canManageCashboxes: false,
  canManageAccounts: false,
  canManageReps: false,
  canManageTransfers: true,
  canManageEmployees: false,
  canManageUsers: false,
  canManageSettings: false,
  canAllowNegativeInventory: false,
  canApprove: false,
  canSend: true,
  canReceive: true,
  canReviewRepInvoices: false,
  canViewPersonalAccounts: false,
  canCreatePersonalTx: false,
  canEditPersonalTx: false,
  canApprovePersonalAdjustment: false,
  canCreateStockCount: false,
  canApproveStockCount: false,
  canCreateStockTransfer: false,
  canApproveStockTransfer: false,
  canExecuteStockTransfer: false,
  canViewDeletedInvoices: false,
};

interface RepTransferViewProps {
  initialTab?: 'cash-transfers' | 'item-transfers' | 'reps-list' | 'rep-custody-statement' | 'custody-returns' | 'unified-statement';
  embeddedMode?: boolean;
}

export const RepTransferView: React.FC<RepTransferViewProps> = ({
  initialTab = 'cash-transfers',
  embeddedMode = false,
}) => {
  const { 
    repTransfers, repItemTransfers = [], representatives, repTransferTargets = [], customers, products, productGroups = [], categories = [], warehouses, invoices, cashboxes, settings, 
    createRepTransfer, confirmRepTransferReceipt, rejectRepTransfer,
    createRepItemTransfer, updateRepItemTransferStatus, addRepresentative, updateRepresentative, addUser,
    getRepCustodyStatement, recordRepCustodyDelivery, recordRepCustodyReturn, recordRepCustodyAdjustment,
  } = useData();
  const { currentUser, hasPermission } = useAuth();
  const { t, isRtl } = usePreferences();

  const [activeTab, setActiveTab] = useState<'cash-transfers' | 'item-transfers' | 'reps-list' | 'rep-custody-statement' | 'custody-returns' | 'unified-statement'>(initialTab);
  const [ledgerTransferId, setLedgerTransferId] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [confirmState, setConfirmState] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    confirmLabel?: string;
    variant: 'danger' | 'warning' | 'info' | 'success';
    requireInput?: boolean;
    inputLabel?: string;
    inputPlaceholder?: string;
    onConfirm: (inputValue?: string) => Promise<void> | void;
  } | null>(null);

  const itemReqGroupTriggerRef = useRef<HTMLButtonElement | null>(null);
  const itemReqCategoryTriggerRef = useRef<HTMLButtonElement | null>(null);
  const repProdSearchRef = useRef<HTMLInputElement | null>(null);
  const repProdQtyRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // Cash Transfers state
  const [isNewCashModalOpen, setIsNewCashModalOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [activeTransferForAudit, setActiveTransferForAudit] = useState<RepTransfer | null>(null);

  // New cash transfer form state
  const [direction, setDirection] = useState<'owner_to_rep' | 'rep_to_owner' | 'rep_to_rep'>('rep_to_owner');
  const [senderRepId, setSenderRepId] = useState<string>('');
  const [selectedRepId, setSelectedRepId] = useState<string>('');
  const [selectedCashboxId, setSelectedCashboxId] = useState<string>('');
  const [amount, setAmount] = useState<number | ''>('');
  const [notes, setNotes] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Print state
  const [printData, setPrintData] = useState<PrintData | null>(null);
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);

  // Rep Item Transfers (Custody linked to invoice) state
  const [isNewItemReqModalOpen, setIsNewItemReqModalOpen] = useState(false);
  const [activeItemReqDetail, setActiveItemReqDetail] = useState<RepItemTransferRequest | null>(null);
  const [receiptRequest, setReceiptRequest] = useState<RepItemTransferRequest | null>(null);
  const [receiptQuantities, setReceiptQuantities] = useState<Record<string, string>>({});
  const [isSavingReceipt, setIsSavingReceipt] = useState(false);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [itemReqSenderRepId, setItemReqSenderRepId] = useState<string>('');
  const [itemReqRepId, setItemReqRepId] = useState<string>('');
  const [itemReqDate, setItemReqDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [itemReqInvoiceId, setItemReqInvoiceId] = useState<string>('');
  const [itemReqSourceWhId, setItemReqSourceWhId] = useState<string>('');
  const [itemReqTargetWhId, setItemReqTargetWhId] = useState<string>('');
  const [itemReqTransferMode, setItemReqTransferMode] = useState<'transfer' | 'custody_dispatch' | 'rep_to_rep'>('transfer');
  const [itemReqAutoDispatch, setItemReqAutoDispatch] = useState<boolean>(true);
  const [itemReqAttachedCash, setItemReqAttachedCash] = useState<string>('');
  const [itemReqCashboxId, setItemReqCashboxId] = useState<string>('');
  const [itemReqNotes, setItemReqNotes] = useState<string>('');
  const [itemReqBarcodeInput, setItemReqBarcodeInput] = useState<string>('');
  const [selectedItemsForReq, setSelectedItemsForReq] = useState<Array<{
    productId: string;
    productName: string;
    barcode?: string;
    unit: string;
    unitFactor: number;
    requestedQty: number;
    availableInVanQty: number;
    shortageQty: number;
    referencePrice: number;
    notes?: string;
  }>>([]);
  // Integrated Transfer Report state
  const [reportRows, setReportRows] = useState<TransferOrderIntegratedReportRow[]>([]);
  const [reportTotals, setReportTotals] = useState<Record<string, number> | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportRepId, setReportRepId] = useState<string>('');
  const [reportDateFrom, setReportDateFrom] = useState<string>('');
  const [reportDateTo, setReportDateTo] = useState<string>('');
  const [reportLifecycle, setReportLifecycle] = useState<string>('all');
  const [reportSearch, setReportSearch] = useState<string>('');
  const [showIntegratedReport, setShowIntegratedReport] = useState<boolean>(false);
  const [itemReqGroupFilter, setItemReqGroupFilter] = useState<string>('');
  const [itemReqCatFilter, setItemReqCatFilter] = useState<string>('');
  const [tempProdId, setTempProdId] = useState<string>('');
  const [tempUnitName, setTempUnitName] = useState<string>('');
  const [tempQty, setTempQty] = useState<number | ''>('');
  const [isSubmittingItemReq, setIsSubmittingItemReq] = useState(false);
  const [itemReqError, setItemReqError] = useState<string | null>(null);

  // Add Representative Modal state
  const [isAddRepModalOpen, setIsAddRepModalOpen] = useState(false);
  const [editingRep, setEditingRep] = useState<Representative | null>(null);
  const [repName, setRepName] = useState('');
  const [repPhone, setRepPhone] = useState('');
  const [repVehicle, setRepVehicle] = useState('');
  const [repOpening, setRepOpening] = useState<number | ''>('');
  const [createRepAccount, setCreateRepAccount] = useState(true);
  const [repUsername, setRepUsername] = useState('');
  const [repPassword, setRepPassword] = useState('');
  const [isSavingRep, setIsSavingRep] = useState(false);
  const [repFormError, setRepFormError] = useState<string | null>(null);
  const [isConfirmBusy, setIsConfirmBusy] = useState(false);

  // Rep Custody Statement state
  const [custodyRepId, setCustodyRepId] = useState<string>('');
  const [custodyDateFrom, setCustodyDateFrom] = useState<string>('');
  const [custodyDateTo, setCustodyDateTo] = useState<string>('');
  const [custodyStatement, setCustodyStatement] = useState<RepCustodyStatementResponse | null>(null);
  const [isCustodyLoading, setIsCustodyLoading] = useState(false);
  const [custodyError, setCustodyError] = useState<string | null>(null);

  // Custody Action Modals (Delivery / Return / Admin Adjustment)
  const [custodyActionModal, setCustodyActionModal] = useState<'deliver' | 'return' | 'adjust' | null>(null);
  const [custodyOpProductId, setCustodyOpProductId] = useState('');
  const [custodyOpQty, setCustodyOpQty] = useState<number | ''>('');
  const [custodyOpCustomerId, setCustodyOpCustomerId] = useState('');
  const [custodyOpCustomerName, setCustodyOpCustomerName] = useState('');
  const [custodyOpTargetWhId, setCustodyOpTargetWhId] = useState('');
  const [custodyOpType, setCustodyOpType] = useState<'custody_damaged' | 'custody_shortage' | 'custody_adjustment'>('custody_damaged');
  const [custodyOpDate, setCustodyOpDate] = useState(new Date().toISOString().split('T')[0]);
  const [custodyOpNotes, setCustodyOpNotes] = useState('');
  const [isSubmittingCustodyOp, setIsSubmittingCustodyOp] = useState(false);

  const [savedCashTransferSnap, setSavedCashTransferSnap] = useState<{ meta: SavedDocumentMeta; printData: PrintData } | null>(null);
  const [savedItemReqSnap, setSavedItemReqSnap] = useState<{ meta: SavedDocumentMeta; printData: PrintData } | null>(null);
  const [savedCustodyOpSnap, setSavedCustodyOpSnap] = useState<{ meta: SavedDocumentMeta; printData: PrintData } | null>(null);

  // Role & permission flags aligned with backend endpoints
  const isRepUser = currentUser?.role === 'representative';
  const canPrintDoc = currentUser?.role === 'admin' || hasPermission('canPrint');
  const canCreateCashTransfer =
    isRepUser ||
    currentUser?.role === 'admin' ||
    hasPermission('canManageTransfers') ||
    hasPermission('canManageReps');
  const canCreateItemTransfer =
    isRepUser ||
    currentUser?.role === 'admin' ||
    hasPermission('canManageTransfers') ||
    hasPermission('canManageReps');
  const canManageRepsPerm =
    !isRepUser &&
    (currentUser?.role === 'admin' || hasPermission('canManageReps'));
  const canDeliverCustody =
    isRepUser ||
    currentUser?.role === 'admin' ||
    hasPermission('canManageTransfers');
  const canReturnCustody =
    isRepUser ||
    currentUser?.role === 'admin' ||
    hasPermission('canManageTransfers') ||
    hasPermission('canManageReps') ||
    hasPermission('canManageInventory');
  const canAdjustCustody =
    !isRepUser &&
    (currentUser?.role === 'admin' || hasPermission('canManageTransfers') || hasPermission('canManageReps'));

  const myRepProfile = useMemo(() => {
    return (
      representatives.find((r) => r.userId && r.userId === currentUser?.id) ||
      (!isRepUser ? representatives.find((r) => !r.userId && r.name === currentUser?.fullName) : undefined)
    );
  }, [representatives, currentUser, isRepUser]);

  // Merge representatives and repTransferTargets so reps can transfer to peer reps
  const allRepOptions = useMemo(() => {
    const map = new Map<string, { id: string; name: string; warehouseId?: string; currentBalance?: number; balanceHidden?: boolean }>();
    for (const r of representatives) {
      map.set(r.id, { id: r.id, name: r.name, warehouseId: r.warehouseId, currentBalance: r.currentBalance, balanceHidden: r.balanceHidden });
    }
    for (const tg of repTransferTargets) {
      if (!map.has(tg.id)) {
        map.set(tg.id, { id: tg.id, name: tg.name, warehouseId: tg.warehouseId, balanceHidden: true });
      } else if (tg.warehouseId && !map.get(tg.id)!.warehouseId) {
        map.get(tg.id)!.warehouseId = tg.warehouseId;
      }
    }
    return Array.from(map.values());
  }, [representatives, repTransferTargets]);

  // Lock rep's own identity when signed in as a representative; never auto-select [0] for admin operational forms
  useEffect(() => {
    if (isRepUser && myRepProfile) {
      if (!senderRepId) setSenderRepId(myRepProfile.id);
      if (!itemReqSenderRepId) setItemReqSenderRepId(myRepProfile.id);
      setCustodyRepId(myRepProfile.id);
    }
  }, [isRepUser, myRepProfile, senderRepId, itemReqSenderRepId]);

  const loadCustodyStatement = useCallback(async (targetRepId?: string) => {
    const rid = targetRepId || custodyRepId;
    if (!rid) return;
    setIsCustodyLoading(true);
    setCustodyError(null);
    const res = await getRepCustodyStatement(rid, {
      dateFrom: custodyDateFrom || undefined,
      dateTo: custodyDateTo || undefined,
    });
    setIsCustodyLoading(false);
    if (!res.success || !res.statement) {
      setCustodyError(t(res.error || 'تعذر تحميل كشف حساب وعهدة المندوب', res.error || 'Could not load representative custody statement'));
    } else {
      setCustodyStatement(res.statement);
    }
  }, [custodyRepId, custodyDateFrom, custodyDateTo, getRepCustodyStatement, t]);

  useEffect(() => {
    if (activeTab === 'rep-custody-statement' && custodyRepId) {
      loadCustodyStatement(custodyRepId);
    }
  }, [activeTab, custodyRepId, loadCustodyStatement]);

  const operationalMainCashboxes = useMemo(() => {
    return (cashboxes || []).filter((c) => {
      const sub = String((c as any).subtype || '').toLowerCase();
      if (c.isArchived || (c.status && c.status !== 'active')) return false;
      if (sub === 'in_transit' || sub === 'rep_cashbox' || sub === 'employee_cashbox') {
        return false;
      }
      return true;
    });
  }, [cashboxes]);

  const defaultDrawerCashbox = useMemo(() => {
    return (
      operationalMainCashboxes.find((c) => (c as any).isPrimary) ||
      operationalMainCashboxes.find((c) => (c as any).isDefault) ||
      operationalMainCashboxes[0] ||
      null
    );
  }, [operationalMainCashboxes]);

  const loadIntegratedReport = useCallback(async () => {
    setReportLoading(true);
    try {
      const qs = new URLSearchParams();
      if (reportRepId) qs.set('representativeId', reportRepId);
      if (reportDateFrom) qs.set('dateFrom', reportDateFrom);
      if (reportDateTo) qs.set('dateTo', reportDateTo);
      if (reportLifecycle && reportLifecycle !== 'all') qs.set('lifecycleStatus', reportLifecycle);
      if (reportSearch.trim()) qs.set('search', reportSearch.trim());
      const res = await apiRequest<{ ok: boolean; rows: TransferOrderIntegratedReportRow[]; totals: Record<string, number> }>(
        `/api/inventory/rep-item-transfers/report${qs.toString() ? `?${qs.toString()}` : ''}`
      );
      setReportRows(Array.isArray(res?.rows) ? res.rows : []);
      setReportTotals(res?.totals || null);
    } catch {
      setReportRows([]);
      setReportTotals(null);
    } finally {
      setReportLoading(false);
    }
  }, [reportRepId, reportDateFrom, reportDateTo, reportLifecycle, reportSearch]);

  useEffect(() => {
    if (activeTab === 'item-transfers' && showIntegratedReport) {
      void loadIntegratedReport();
    }
  }, [activeTab, showIntegratedReport, loadIntegratedReport, repItemTransfers.length]);

  const filteredTransfers = useMemo(() => {
    return repTransfers.filter(t => {
      if (isRepUser && myRepProfile) {
        if (t.senderId !== myRepProfile.id && t.receiverId !== myRepProfile.id) {
          return false;
        }
      }
      return statusFilter === 'all' ? true : t.status === statusFilter;
    });
  }, [repTransfers, statusFilter, isRepUser, myRepProfile]);

  const filteredItemTransfers = useMemo(() => {
    return repItemTransfers.filter(r => {
      if (isRepUser && myRepProfile) {
        if (r.representativeId !== myRepProfile.id && r.senderRepresentativeId !== myRepProfile.id) return false;
      }
      return true;
    });
  }, [repItemTransfers, isRepUser, myRepProfile]);

  const openNewCashTransferModal = (preset?: { repId?: string; direction?: 'owner_to_rep' | 'rep_to_owner' | 'rep_to_rep' }) => {
    if (!canCreateCashTransfer) return;
    setError(null);
    setSavedCashTransferSnap(null);
    setAmount('');
    setNotes('');
    if (preset?.direction) setDirection(preset.direction);
    if (preset?.repId) setSelectedRepId(preset.repId);
    setIsNewCashModalOpen(true);
  };

  const openNewItemReqModal = () => {
    if (!canCreateItemTransfer) return;
    setItemReqError(null);
    setSavedItemReqSnap(null);
    setSelectedItemsForReq([]);
    setItemReqAttachedCash('');
    setItemReqCashboxId(defaultDrawerCashbox?.id || '');
    setItemReqNotes('');
    setTempProdId('');
    setTempUnitName('');
    setTempQty('');
    setIsNewItemReqModalOpen(true);
  };

  const buildTransferPrintData = (tr: RepTransfer): PrintData => ({
    title: t('إيصال طلب تحويل بالنصف (إشعار تحويل مالي بين المندوب والفرع)', 'Two-Way Cash Transfer Receipt (Representative / Branch Notice)'),
    docNumber: tr.transferNumber,
    docType: t('إيصال استلام', 'Receipt Voucher'),
    date: tr.date,
    partyName: tr.direction === 'rep_to_owner' ? tr.senderName : tr.receiverName,
    representativeName: tr.direction === 'rep_to_owner' ? tr.senderName : tr.receiverName,
    grandTotal: tr.amount,
    paidAmount: tr.amount,
    paymentType: t('تحويل نقدي بالنصف', 'Two-Way Cash Transfer'),
    isDraft: tr.status !== 'received',
    notes: t(
      `حالة التحويل: ${tr.status === 'received' ? 'تم الاستلام والتأكيد' : 'قيد الاستلام'} | الخزينة: ${t(tr.cashboxName || '') || '—'} | ملاحظات: ${tr.notes || 'لا يوجد'}`,
      `Transfer Status: ${tr.status === 'received' ? 'Received & Confirmed' : 'Awaiting Receipt'} | Cashbox: ${t(tr.cashboxName || '') || '—'} | Notes: ${tr.notes || 'None'}`
    ),
  });

  // Handle Submit Cash Transfer (Save Only — Printing Enabled After Save)
  const submitCashTransfer = async () => {
    if (isSubmitting || savedCashTransferSnap || !canCreateCashTransfer) return;
    setError(null);
    const numAmt = Number(amount || 0);
    if (numAmt <= 0) {
      setError(t('يرجى تحديد مبلغ صالح أكبر من الصفر', 'Please enter a valid amount greater than zero'));
      return;
    }

    let senderId = '';
    let senderName = '';
    let receiverId = '';
    let receiverName = '';
    let cbId = selectedCashboxId;
    let cbName = '';

    if (direction === 'rep_to_rep') {
      const sRep = isRepUser && myRepProfile ? myRepProfile : allRepOptions.find(r => r.id === senderRepId);
      const rRep = allRepOptions.find(r => r.id === selectedRepId);
      if (!sRep || !rRep) {
        setError(t('يرجى تحديد المندوب المرسل والمندوب المستلم', 'Please select sender and receiver representatives'));
        return;
      }
      if (sRep.id === rRep.id) {
        setError(t('لا يمكن التحويل من المندوب إلى نفسه', 'Cannot transfer from a representative to themselves'));
        return;
      }
      senderId = sRep.id;
      senderName = sRep.name;
      receiverId = rRep.id;
      receiverName = rRep.name;
      cbId = '';
    } else {
      const rep = allRepOptions.find(r => r.id === selectedRepId);
      if (!rep) {
        setError(t('يرجى اختيار المندوب المعني', 'Please select the representative'));
        return;
      }
      const cb = cashboxes.find(c => c.id === selectedCashboxId);
      if (!cb) {
        setError(t('يرجى تحديد الخزينة', 'Please select the cashbox'));
        return;
      }
      cbName = cb.name;
      if (direction === 'rep_to_owner') {
        senderId = rep.id;
        senderName = rep.name;
        receiverId = 'OWNER';
        receiverName = 'الفرع الرئيسي (الخزينة)';
      } else {
        senderId = 'OWNER';
        senderName = 'الفرع الرئيسي (الخزينة)';
        receiverId = rep.id;
        receiverName = rep.name;
      }
    }

    setIsSubmitting(true);
    try {
      const res = await createRepTransfer({
        direction,
        senderId,
        senderName,
        receiverId,
        receiverName,
        amount: numAmt,
        cashboxId: cbId,
        notes,
      });

      if (res.success) {
        const nowIso = new Date().toISOString();
        const savedTr: RepTransfer = res.transfer || {
          id: `local-${Date.now()}`,
          transferNumber: `CTR-${Date.now().toString().slice(-6)}`,
          date: nowIso.split('T')[0],
          timestamp: nowIso,
          sentAt: nowIso,
          direction,
          senderId,
          senderName,
          receiverId,
          receiverName,
          amount: numAmt,
          cashboxId: cbId,
          cashboxName: cbName,
          status: 'awaiting_receipt',
          notes,
          auditTrail: [],
        };
        setSavedCashTransferSnap({
          meta: {
            docNumber: savedTr.transferNumber,
            docTypeLabel: t('طلب تحويل مالي', 'Cash Transfer'),
            statusLabel: res.queuedOffline
              ? t('محفوظ محلياً للمزامنة', 'Queued Offline')
              : savedTr.status === 'received'
              ? t('تم الاستلام', 'Received')
              : t('في انتظار الاستلام', 'Awaiting Receipt'),
          },
          printData: buildTransferPrintData(savedTr),
        });
        setStatusBanner({
          type: 'success',
          text: res.queuedOffline
            ? t('تم حفظ طلب التحويل المالي محلياً وسيتم إرساله عند المزامنة.', 'Cash transfer saved locally and will sync when sent.')
            : t(`تم حفظ طلب التحويل النقدي (${savedTr.transferNumber}) بنجاح.`, `Cash transfer request (${savedTr.transferNumber}) saved successfully.`),
        });
      } else {
        setError(t(res.error || 'تعذر إرسال طلب التحويل', res.error || 'Could not submit transfer request'));
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmitCashTransfer = async (e?: React.FormEvent) => {
    e?.preventDefault();
    await submitCashTransfer();
  };

  const handleConfirmReceipt = (tr: RepTransfer) => {
    setConfirmState({
      isOpen: true,
      title: t('تأكيد استلام التحويل النقدي', 'Confirm Cash Transfer Receipt'),
      message: t(
        `هل أنت متأكد من تأكيد استلام مبلغ (${formatLocaleNumber(tr.amount)} ${t(settings.currency)}) الخاص بالتحويل ${tr.transferNumber}؟ سيتم تحديث أرصدة الخزينة وحساب المندوب فوراً.`,
        `Confirm receipt of (${formatLocaleNumber(tr.amount)} ${t(settings.currency)}) for transfer ${tr.transferNumber}? Cashbox and representative balances will be updated immediately.`
      ),
      confirmLabel: t('تأكيد الاستلام', 'Confirm Receipt'),
      variant: 'success',
      onConfirm: async () => {
        setConfirmState(null);
        const res = await confirmRepTransferReceipt(tr.id, 'تم التأكيد والاستلام الفعلي');
        if (!res.success) {
          setStatusBanner({ type: 'error', text: t(res.error || 'فشل تأكيد الاستلام', res.error || 'Failed to confirm receipt') });
        } else {
          setStatusBanner({
            type: 'success',
            text: t(`تم تأكيد استلام التحويل (${tr.transferNumber}) وتحديث الأرصدة.`, `Transfer (${tr.transferNumber}) receipt confirmed and balances updated.`),
          });
        }
      },
    });
  };

  const handleRejectTransfer = (tr: RepTransfer) => {
    setConfirmState({
      isOpen: true,
      title: t('رفض التحويل النقدي', 'Reject Cash Transfer'),
      message: t(
        `رفض التحويل رقم (${tr.transferNumber}) بمبلغ (${formatLocaleNumber(tr.amount)} ${t(settings.currency)}).`,
        `Reject transfer #(${tr.transferNumber}) for (${formatLocaleNumber(tr.amount)} ${t(settings.currency)}).`
      ),
      confirmLabel: t('تأكيد الرفض', 'Confirm Rejection'),
      variant: 'danger',
      requireInput: true,
      inputLabel: t('سبب رفض التحويل:', 'Rejection Reason:'),
      inputPlaceholder: t('اكتب سبب رفض التحويل...', 'Enter transfer rejection reason...'),
      onConfirm: async (reason) => {
        setConfirmState(null);
        if (!reason) return;
        const res = await rejectRepTransfer(tr.id, reason);
        if (!res.success) {
          setStatusBanner({ type: 'error', text: t(res.error || 'فشل رفض التحويل', res.error || 'Failed to reject transfer') });
        } else {
          setStatusBanner({ type: 'success', text: t(`تم رفض التحويل (${tr.transferNumber}).`, `Transfer (${tr.transferNumber}) rejected.`) });
        }
      },
    });
  };

  const handlePrintTransfer = (tr: RepTransfer) => {
    if (!canPrintDoc) return;
    setPrintData(buildTransferPrintData(tr));
    setIsPrintModalOpen(true);
  };

  const buildItemTransferPrintData = (req: RepItemTransferRequest): PrintData => {
    const isUnapproved = req.status !== 'received' && req.status !== 'executed';
    const computedGoodsTotal =
      Number(req.goodsTotalValue || 0) > 0
        ? Number(req.goodsTotalValue || 0)
        : req.items.reduce((s, it) => s + Number(it.lineTotal ?? Number(it.referencePrice || 0) * Number(it.requestedQty || 0)), 0);
    return {
      title: t('إذن تحويل أصناف وعهدة سيارة مندوب', 'Rep Goods Transfer & Van Custody Voucher'),
      docNumber: req.goodsTransferInvoiceNumber || req.requestNumber,
      docType: t('فاتورة تحويل أصناف', 'Item Transfer Invoice'),
      date: req.date,
      partyName: req.representativeName,
      warehouseName: `${req.sourceWarehouseName} -> ${req.targetWarehouseName}`,
      representativeName: req.representativeName,
      isDraft: isUnapproved,
      tableHeaders: [
        t('م', '#'),
        t('الصنف', 'Item'),
        t('الوحدة', 'Unit'),
        t('الكمية المطلوبة', 'Requested Qty'),
        t('السعر المرجعي', 'Ref Price'),
        t('القيمة', 'Line Total'),
      ],
      items: req.items.map((it) => {
        const refPrice = Number(it.referencePrice || 0);
        const lineTotal = Number(it.lineTotal ?? refPrice * Number(it.requestedQty || 0));
        return {
          name: it.productName,
          unit: t(it.unit),
          quantity: it.requestedQty,
          price: refPrice,
          discount: 0,
          total: lineTotal,
        };
      }),
      grandTotal: computedGoodsTotal > 0 ? computedGoodsTotal : req.items.reduce((s, it) => s + Number(it.requestedQty || 0), 0),
      notes: [
        req.requestNumber ? `${t('رقم أمر التحويل:', 'Transfer Order:')} ${req.requestNumber}` : '',
        req.goodsTransferInvoiceNumber ? `${t('فاتورة التحويل:', 'Goods Invoice:')} ${req.goodsTransferInvoiceNumber}` : '',
        req.financialVoucherNumber ? `${t('السند المالي المرفق:', 'Cash Voucher:')} ${req.financialVoucherNumber} (${formatLocaleNumber(req.attachedCashAmount || 0)} ${t(settings.currency)})` : '',
        req.settlementBatchNumber ? `${t('دفعة التسوية:', 'Settlement Batch:')} ${req.settlementBatchNumber}` : '',
        req.invoiceNumber ? `${t('الفاتورة المرتبطة:', 'Linked Invoice:')} ${req.invoiceNumber}` : '',
        req.notes || '',
      ].filter(Boolean).join(' | '),
    };
  };

  const handlePrintItemTransfer = (req: RepItemTransferRequest) => {
    if (!canPrintDoc) return;
    setPrintData(buildItemTransferPrintData(req));
    setIsPrintModalOpen(true);
  };

  const filteredRepTransferProducts = useMemo(
    () => filterProductsByGroupCategory(products, productGroups, categories, itemReqGroupFilter, itemReqCatFilter),
    [products, productGroups, categories, itemReqGroupFilter, itemReqCatFilter]
  );

  const activeTempReqProduct = useMemo(
    () => products.find((p) => p.id === tempProdId) || null,
    [products, tempProdId]
  );

  const tempReqUnitOptions = useMemo(() => {
    if (!activeTempReqProduct) return [];
    return [
      { name: activeTempReqProduct.baseUnit, conversionFactor: 1 },
      ...(activeTempReqProduct.units || []).map((u) => ({
        name: u.name,
        conversionFactor: u.conversionFactor || 1,
      })),
    ];
  }, [activeTempReqProduct]);

  const handleSelectTempReqProduct = (prodId: string) => {
    setTempProdId(prodId);
    const prod = products.find((p) => p.id === prodId);
    if (!prod) return;
    setTempUnitName(prod.baseUnit);
    setTempQty('');
    setItemReqError(null);
    window.setTimeout(() => {
      repProdQtyRef.current?.focus();
      repProdQtyRef.current?.select();
    }, 30);
  };

  const handleItemReqBarcodeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const term = itemReqBarcodeInput.trim().toLowerCase();
    if (!term) return;
    const matched = products.find(
      (p) =>
        p.status === 'active' &&
        (String(p.barcode || '').toLowerCase() === term ||
          String(p.code || '').toLowerCase() === term ||
          p.units?.some((u) => String(u.barcode || '').toLowerCase() === term))
    );
    if (!matched) {
      setItemReqError(t(`لم يتم العثور على صنف بالكود أو الباركود: ${itemReqBarcodeInput}`, `No item found matching code/barcode: ${itemReqBarcodeInput}`));
      return;
    }
    const unitMatch = matched.units?.find((u) => String(u.barcode || '').toLowerCase() === term);
    const chosenUnit = unitMatch?.name || matched.baseUnit;
    const chosenFactor = unitMatch?.conversionFactor || 1;
    const targetWhStock = matched.stockPerWarehouse[itemReqTargetWhId] || 0;
    const reqBase = 1 * chosenFactor;

    setSelectedItemsForReq((prev) => {
      const existingIdx = prev.findIndex((it) => it.productId === matched.id && it.unit === chosenUnit);
      if (existingIdx >= 0) {
        return prev.map((it, idx) => {
          if (idx !== existingIdx) return it;
          const nextQty = roundQty3(it.requestedQty + 1);
          const nextBase = nextQty * it.unitFactor;
          return {
            ...it,
            requestedQty: nextQty,
            availableInVanQty: targetWhStock,
            shortageQty: Math.max(0, roundQty3(nextBase - targetWhStock)),
          };
        });
      }
      const refPrice = Math.round(Number(unitMatch?.sellingPrice ?? matched.sellingPrice ?? matched.purchasePrice ?? 0) * 100) / 100;
      return [
        ...prev,
        {
          productId: matched.id,
          productName: matched.name,
          barcode: matched.barcode,
          unit: chosenUnit,
          unitFactor: chosenFactor,
          requestedQty: 1,
          availableInVanQty: targetWhStock,
          shortageQty: Math.max(0, roundQty3(reqBase - targetWhStock)),
          referencePrice: refPrice,
        },
      ];
    });
    setItemReqBarcodeInput('');
    setItemReqError(null);
  };

  // Add item to request
  const handleAddItemToReq = () => {
    const qtyVal = Number(tempQty || 0);
    if (!tempProdId || qtyVal <= 0) return;
    const prod = products.find(p => p.id === tempProdId);
    if (!prod) return;

    const chosenOpt = tempReqUnitOptions.find((u) => u.name === tempUnitName) || tempReqUnitOptions[0];
    const effectiveUnit = chosenOpt?.name || prod.baseUnit;
    const unitFactor = chosenOpt?.conversionFactor || 1;
    const vanStock = prod.stockPerWarehouse[itemReqTargetWhId] || 0;
    const reqBase = qtyVal * unitFactor;
    const shortage = Math.max(0, roundQty3(reqBase - vanStock));

    setSelectedItemsForReq((prev) => {
      const existingIdx = prev.findIndex((it) => it.productId === prod.id && it.unit === effectiveUnit);
      if (existingIdx >= 0) {
        return prev.map((it, idx) => {
          if (idx !== existingIdx) return it;
          const nextQty = roundQty3(it.requestedQty + qtyVal);
          const nextBase = nextQty * it.unitFactor;
          return {
            ...it,
            requestedQty: nextQty,
            availableInVanQty: vanStock,
            shortageQty: Math.max(0, roundQty3(nextBase - vanStock)),
          };
        });
      }
      const unitObj = prod.units?.find((u) => u.name === effectiveUnit);
      const refPrice = Math.round(Number(unitObj?.sellingPrice ?? (prod.sellingPrice ?? prod.purchasePrice ?? 0) * unitFactor) * 100) / 100;
      return [
        ...prev,
        {
          productId: prod.id,
          productName: prod.name,
          barcode: prod.barcode,
          unit: effectiveUnit,
          unitFactor,
          requestedQty: qtyVal,
          availableInVanQty: vanStock,
          shortageQty: shortage,
          referencePrice: refPrice,
        },
      ];
    });
    setTempProdId('');
    setTempUnitName('');
    setTempQty('');
    window.setTimeout(() => repProdSearchRef.current?.focus(), 25);
  };

  const handleUpdateReqRowQty = (idx: number, nextQty: number) => {
    const safeQty = Math.max(0.001, roundQty3(nextQty));
    setSelectedItemsForReq((prev) =>
      prev.map((it, i) => {
        if (i !== idx) return it;
        const prod = products.find((p) => p.id === it.productId);
        const vanStock = prod ? prod.stockPerWarehouse[itemReqTargetWhId] || 0 : it.availableInVanQty;
        const reqBase = safeQty * (it.unitFactor || 1);
        return {
          ...it,
          requestedQty: safeQty,
          availableInVanQty: vanStock,
          shortageQty: Math.max(0, roundQty3(reqBase - vanStock)),
        };
      })
    );
  };

  const handleRemoveItemFromReq = (idx: number) => {
    setSelectedItemsForReq(prev => prev.filter((_, i) => i !== idx));
  };

  const submitItemTransferRequest = async () => {
    if (isSubmittingItemReq || savedItemReqSnap || !canCreateItemTransfer) return;
    setItemReqError(null);
    if (selectedItemsForReq.length === 0) {
      setItemReqError(t('يرجى إضافة صنف واحد على الأقل للتحويل', 'Please add at least one item to transfer'));
      return;
    }

    const targetRep = allRepOptions.find(r => r.id === itemReqRepId);
    if (!targetRep) {
      setItemReqError(t('يرجى اختيار المندوب المستلم', 'Please select the receiving representative'));
      return;
    }

    const senderRep =
      itemReqTransferMode === 'rep_to_rep'
        ? (isRepUser && myRepProfile ? myRepProfile : allRepOptions.find(r => r.id === itemReqSenderRepId))
        : undefined;

    if (itemReqTransferMode === 'rep_to_rep') {
      if (!senderRep) {
        setItemReqError(t('يرجى اختيار المندوب المرسل', 'Please select the sending representative'));
        return;
      }
      if (senderRep.id === targetRep.id) {
        setItemReqError(t('لا يمكن تحويل البضاعة من المندوب إلى نفسه', 'Cannot transfer goods to the same representative'));
        return;
      }
    } else {
      if (!itemReqSourceWhId || !itemReqTargetWhId) {
        setItemReqError(t('يرجى اختيار المستودع المصدر والمستودع الوجهة.', 'Please select source and target warehouses.'));
        return;
      }
    }

    const findRepVanWh = (rep?: { id: string; name: string; warehouseId?: string } | null) => {
      if (!rep) return undefined;
      if (rep.warehouseId) {
        const byId = warehouses.find(w => w.id === rep.warehouseId);
        if (byId) return byId;
      }
      return warehouses.find(
        w =>
          w.name === `سيارة المندوب - ${rep.name}` ||
          w.name === `سيارة المندوب (${rep.name})` ||
          w.name.includes(rep.name)
      );
    };

    const sourceWh =
      itemReqTransferMode === 'rep_to_rep' && senderRep
        ? findRepVanWh(senderRep)
        : warehouses.find(w => w.id === itemReqSourceWhId);
    const targetWh =
      itemReqTransferMode === 'rep_to_rep' || itemReqTransferMode === 'custody_dispatch'
        ? (findRepVanWh(targetRep) || warehouses.find(w => w.id === itemReqTargetWhId))
        : warehouses.find(w => w.id === itemReqTargetWhId);

    const linkedInv = invoices.find(i => i.id === itemReqInvoiceId);
    const autoDispatchFlag = itemReqTransferMode === 'rep_to_rep' ? true : itemReqTransferMode === 'custody_dispatch' ? itemReqAutoDispatch : false;
    const effectiveMode = itemReqTransferMode;
    const effectiveDate = itemReqDate || new Date().toISOString().split('T')[0];
    const itemNotesSummary = selectedItemsForReq
      .filter((it) => it.notes && it.notes.trim())
      .map((it) => `${it.productName}: ${it.notes!.trim()}`)
      .join(' | ');
    const combinedNotes = [itemReqNotes.trim(), itemNotesSummary].filter(Boolean).join(' — ');
    const snapshotPrintItems = selectedItemsForReq.map((it) => ({
      name: it.productName,
      unit: t(it.unit),
      quantity: it.requestedQty,
      price: it.availableInVanQty || 0,
      discount: it.shortageQty || 0,
      total: it.requestedQty,
    }));
    const snapshotGrandTotal = selectedItemsForReq.reduce((s, it) => s + Number(it.requestedQty || 0), 0);

    const attachedCashNum = !isRepUser ? Math.max(0, Number(itemReqAttachedCash || 0)) : 0;
    const goodsTotalValueNum = Math.round(
      selectedItemsForReq.reduce((s, it) => s + Number(it.referencePrice || 0) * Number(it.requestedQty || 0), 0) * 100
    ) / 100;
    setIsSubmittingItemReq(true);
    try {
      const res = await createRepItemTransfer({
        date: effectiveDate,
        representativeId: targetRep.id,
        representativeName: targetRep.name,
        senderRepresentativeId: senderRep?.id,
        senderRepresentativeName: senderRep?.name,
        invoiceId: linkedInv?.id,
        invoiceNumber: linkedInv?.invoiceNumber,
        sourceWarehouseId: sourceWh?.id || '',
        sourceWarehouseName: sourceWh?.name || (senderRep ? `سيارة المندوب - ${senderRep.name}` : ''),
        targetWarehouseId: targetWh?.id || '',
        targetWarehouseName: targetWh?.name || `سيارة المندوب - ${targetRep.name}`,
        transferMode: effectiveMode,
        autoDispatch: autoDispatchFlag,
        goodsTotalValue: goodsTotalValueNum,
        attachedCashAmount: attachedCashNum > 0 ? attachedCashNum : undefined,
        cashboxId: attachedCashNum > 0 ? (itemReqCashboxId || defaultDrawerCashbox?.id || undefined) : undefined,
        items: selectedItemsForReq.map(it => {
          const rp = Math.max(0, Math.round(Number(it.referencePrice || 0) * 100) / 100);
          const lt = Math.round(rp * Number(it.requestedQty || 0) * 100) / 100;
          return {
            productId: it.productId,
            productName: it.productName,
            unit: it.unit,
            requestedQty: it.requestedQty,
            approvedQty: it.requestedQty,
            availableInVanQty: it.availableInVanQty,
            shortageQty: it.shortageQty,
            referencePrice: rp,
            lineTotal: lt,
          };
        }),
        notes: combinedNotes,
      });

      if (res.success) {
        const docNum = res.request?.requestNumber || `TR-${Date.now().toString().slice(-6)}`;
        const builtPrint: PrintData = res.request
          ? buildItemTransferPrintData(res.request)
          : {
              title:
                effectiveMode === 'rep_to_rep'
                  ? t('أمر تحويل بضاعة بين المناديب', 'Rep-to-Rep Goods Transfer')
                  : effectiveMode === 'custody_dispatch' && autoDispatchFlag
                  ? t('إذن صرف عهدة للمندوب', 'Custody Dispatch Voucher')
                  : t('طلب تحويل أصناف للمندوب', 'Representative Stock Transfer Request'),
              docNumber: docNum,
              docType: t('تحويل بضاعة', 'Stock Transfer'),
              date: effectiveDate,
              isDraft: !autoDispatchFlag,
              partyName: senderRep
                ? `${senderRep.name} ← ${targetRep.name}`
                : `${targetRep.name} (${t(sourceWh?.name || '')} ← ${t(targetWh?.name || '')})`,
              warehouseName: `${t(sourceWh?.name || '')} -> ${t(targetWh?.name || '')}`,
              representativeName: targetRep.name,
              tableHeaders: [
                t('م', '#'),
                t('الصنف', 'Item'),
                t('الوحدة', 'Unit'),
                t('الكمية المطلوبة', 'Requested Qty'),
                t('المتاح بالسيارة', 'Available in Van'),
                t('العجز', 'Shortage'),
                t('المعتمد', 'Approved'),
              ],
              items: snapshotPrintItems,
              grandTotal: snapshotGrandTotal,
              notes: combinedNotes || undefined,
            };
        setSavedItemReqSnap({
          meta: {
            docNumber: docNum,
            docTypeLabel: t('طلب تحويل أصناف', 'Item Transfer Request'),
            statusLabel: res.queuedOffline
              ? t('محفوظ محلياً للمزامنة', 'Queued Offline')
              : autoDispatchFlag
              ? t('مصروف بانتظار الاستلام', 'Dispatched / Awaiting Receipt')
              : t('قيد المراجعة', 'Pending Review'),
          },
          printData: builtPrint,
        });
        setStatusBanner({
          type: 'success',
          text: res.queuedOffline
            ? t('تم حفظ طلب تحويل الأصناف محلياً وسيتم إرساله عند المزامنة.', 'Item transfer saved locally and will sync when sent.')
            : effectiveMode === 'rep_to_rep'
            ? t('تم شحن تحويل البضاعة بين المناديب — بانتظار تأكيد استلام المندوب المستلم.', 'Rep-to-rep goods transfer dispatched — awaiting receiving rep confirmation.')
            : effectiveMode === 'custody_dispatch' && autoDispatchFlag
            ? t('تم صرف العهدة من المخزن الرئيسي — بانتظار تأكيد استلام المندوب.', 'Custody dispatched from main warehouse — awaiting representative confirmation.')
            : t(`تم حفظ طلب تحويل الأصناف (${docNum}) بنجاح.`, `Item transfer request (${docNum}) saved successfully.`),
        });
      } else {
        setItemReqError(t(res.error || 'فشل إرسال طلب التحويل', res.error || 'Failed to submit transfer request'));
      }
    } catch (err: any) {
      setItemReqError(err?.message ? t(err.message) : t('فشل إرسال طلب التحويل', 'Failed to submit transfer request'));
    } finally {
      setIsSubmittingItemReq(false);
    }
  };

  const handleSubmitItemTransferRequest = async (e?: React.FormEvent) => {
    e?.preventDefault();
    await submitItemTransferRequest();
  };

  const handleConfirmCustodyReceipt = (req: RepItemTransferRequest) => {
    const initial: Record<string, string> = {};
    (req.items || []).forEach((item, index) => {
      const key = item.id || `${item.productId}-${index}`;
      initial[key] = '';
    });
    setReceiptQuantities(initial);
    setReceiptError(null);
    setReceiptRequest(req);
  };

  const submitCustodyReceipt = async () => {
    if (!receiptRequest || isSavingReceipt) return;
    setIsSavingReceipt(true);
    setReceiptError(null);
    try {
      const receivedItems = (receiptRequest.items || []).map((item, index) => {
        const key = item.id || `${item.productId}-${index}`;
        const raw = receiptQuantities[key];
        const actualReceivedQty = Number(raw);
        const sentQty = Number((item as any).executedQty ?? item.approvedQty ?? item.requestedQty ?? 0);
        if (raw === '' || !Number.isFinite(actualReceivedQty) || actualReceivedQty < 0 || actualReceivedQty > sentQty) {
          throw new Error(t(`أدخل كمية مستلمة صحيحة للصنف ${item.productName} من 0 إلى ${sentQty}.`, `Enter a valid received quantity for ${item.productName}, from 0 to ${sentQty}.`));
        }
        return { id: item.id, productId: item.productId, unit: item.unit, actualReceivedQty };
      });
      const res = await updateRepItemTransferStatus(receiptRequest.id, 'received', undefined, undefined, receivedItems);
      if (!res.success) {
        setReceiptError(t(res.error || 'فشل تأكيد استلام العهدة', res.error || 'Failed to confirm custody receipt'));
        return;
      }
      const shortageLines = receivedItems.filter((line, index) => {
        const item = receiptRequest.items[index];
        return line.actualReceivedQty < Number((item as any).executedQty ?? item.approvedQty ?? item.requestedQty ?? 0);
      });
      setStatusBanner({
        type: 'success',
        text: shortageLines.length
          ? t(`تم تسجيل الاستلام الفعلي مع إثبات عجز/نقص في ${shortageLines.length} صنف. راجع محضر الفروق.`, `Physical receipt saved with shortages recorded for ${shortageLines.length} item(s). Review the discrepancy report.`)
          : t(`تم تأكيد استلام العهدة كاملة (${receiptRequest.requestNumber}) وإضافتها لسيارة المندوب.`, `Custody (${receiptRequest.requestNumber}) fully received and added to the representative van.`),
      });
      setReceiptRequest(null);
      setActiveItemReqDetail(null);
    } catch (err: any) {
      setReceiptError(err?.message || t('تعذر حفظ كميات الاستلام الفعلية.', 'Could not save actual received quantities.'));
    } finally {
      setIsSavingReceipt(false);
    }
  };

  const submitCustodyOp = async () => {
    if (isSubmittingCustodyOp || savedCustodyOpSnap || !custodyActionModal) return;
    if (custodyActionModal === 'deliver' && !canDeliverCustody) return;
    if (custodyActionModal === 'return' && !canReturnCustody) return;
    if (custodyActionModal === 'adjust' && !canAdjustCustody) return;
    const qtyVal = Number(custodyOpQty || 0);
    if (!custodyOpProductId || !Number.isFinite(qtyVal) || qtyVal <= 0) {
      setStatusBanner({ type: 'error', text: t('يرجى اختيار الصنف وإدخال كمية صحيحة أكبر من صفر.', 'Please select a product and enter a valid quantity greater than zero.') });
      return;
    }
    setIsSubmittingCustodyOp(true);
    try {
      let res: { success: boolean; error?: string } = { success: false };
      if (custodyActionModal === 'deliver') {
        const cust = customers.find((c) => c.id === custodyOpCustomerId);
        res = await recordRepCustodyDelivery({
          representativeId: custodyRepId,
          customerId: cust?.id,
          customerName: cust?.name || custodyOpCustomerName.trim() || undefined,
          productId: custodyOpProductId,
          quantity: qtyVal,
          date: custodyOpDate,
          notes: custodyOpNotes.trim() || undefined,
        });
      } else if (custodyActionModal === 'return') {
        if (!custodyOpTargetWhId) {
          setStatusBanner({ type: 'error', text: t('يرجى اختيار المستودع المستلم للمرتجع.', 'Please select receiving warehouse for return.') });
          return;
        }
        res = await recordRepCustodyReturn({
          representativeId: custodyRepId,
          targetWarehouseId: custodyOpTargetWhId,
          productId: custodyOpProductId,
          quantity: qtyVal,
          date: custodyOpDate,
          notes: custodyOpNotes.trim() || undefined,
        });
      } else {
        res = await recordRepCustodyAdjustment({
          representativeId: custodyRepId,
          productId: custodyOpProductId,
          operationType: custodyOpType,
          quantity: qtyVal,
          date: custodyOpDate,
          notes: custodyOpNotes.trim() || undefined,
        });
      }
      if (!res.success) {
        setStatusBanner({ type: 'error', text: t(res.error || 'تعذر تنفيذ عملية العهدة', res.error || 'Could not execute custody operation') });
      } else {
        const repObj = representatives.find((r) => r.id === custodyRepId);
        const prodObj = products.find((p) => p.id === custodyOpProductId);
        const opTitle =
          custodyActionModal === 'deliver'
            ? t('إيصال تسليم عهدة من المندوب للعميل', 'Rep Custody Delivery Receipt')
            : custodyActionModal === 'return'
            ? t('إذن إرجاع عهدة من المندوب للمخزن', 'Rep Custody Return Voucher')
            : t('إشعار تسوية عهدة مندوب', 'Rep Custody Adjustment Notice');
        const docNumber = `CUS-${Date.now().toString().slice(-6)}`;
        setSavedCustodyOpSnap({
          meta: {
            docNumber,
            docTypeLabel: t('حركة عهدة', 'Custody Movement'),
            statusLabel: t('محفوظ ومقيد', 'Saved & Posted'),
          },
          printData: {
            title: opTitle,
            docNumber,
            docType: t('حركة عهدة', 'Custody Movement'),
            date: custodyOpDate,
            partyName: repObj?.name || '',
            representativeName: repObj?.name || '',
            items: prodObj
              ? [
                  {
                    name: prodObj.name,
                    unit: t(prodObj.baseUnit),
                    quantity: qtyVal,
                    price: 0,
                    discount: 0,
                    total: qtyVal,
                  },
                ]
              : undefined,
            grandTotal: qtyVal,
            notes: custodyOpNotes.trim() || opTitle,
          },
        });
        setStatusBanner({
          type: 'success',
          text: t('تم تسجيل حركة العهدة وتحديث رصيد المندوب بنجاح.', 'Custody movement recorded and representative balance updated.'),
        });
        await loadCustodyStatement(custodyRepId);
      }
    } catch (err: any) {
      setStatusBanner({ type: 'error', text: err?.message ? t(err.message) : t('تعذر تنفيذ عملية العهدة', 'Could not execute custody operation') });
    } finally {
      setIsSubmittingCustodyOp(false);
    }
  };

  const handleSubmitCustodyOp = async (e?: React.FormEvent) => {
    e?.preventDefault();
    await submitCustodyOp();
  };

  const handleExportCustodyExcel = () => {
    if (!custodyStatement) return;
    const headers = [
      t('كود الصنف', 'Item Code'),
      t('اسم الصنف', 'Item Name'),
      t('الوحدة', 'Unit'),
      t('المستلم فعلياً', 'Received'),
      t('قيد الاستلام', 'Pending Receipt'),
      t('مسلم للعملاء', 'Delivered to Customers'),
      t('مرتجع للمخزن', 'Returned to Warehouse'),
      t('تسويات/تالف', 'Adjustments/Damaged'),
      t('المتبقي بالعهدة', 'Remaining Custody'),
      t('رصيد السيارة الفعلي', 'Van Physical Stock'),
      t('القيمة بالتكلفة', 'Value at Cost'),
    ];
    const rows = custodyStatement.itemsSummary.map((it) => [
      it.productCode,
      it.productName,
      t(it.baseUnit),
      it.receivedQty,
      it.pendingReceiveQty,
      it.deliveredToCustomersQty,
      it.returnedToWarehouseQty,
      it.approvedReductionsQty,
      it.remainingCustodyQty,
      it.vanPhysicalStockQty,
      it.custodyValueAtCost,
    ]);
    exportToExcel(`Custody_${custodyStatement.representative.name}_${new Date().toISOString().split('T')[0]}`, headers, rows);
  };

  const handlePrintCustodyStatement = () => {
    if (!custodyStatement) return;
    setPrintData({
      title: t(`كشف حساب وعهدة المندوب — ${custodyStatement.representative.name}`, `Representative Account & Custody Statement — ${custodyStatement.representative.name}`),
      docNumber: custodyStatement.representative.id,
      docType: t('كشف حساب', 'Account Statement'),
      date: new Date().toISOString().split('T')[0],
      partyName: custodyStatement.representative.name,
      partyPhone: custodyStatement.representative.phone,
      representativeName: custodyStatement.representative.name,
      tableHeaders: [
        t('م', '#'),
        t('الصنف', 'Item'),
        t('الوحدة', 'Unit'),
        t('مستلم', 'Received'),
        t('مسلم للعملاء', 'Delivered'),
        t('مرتجع', 'Returned'),
        t('المتبقي بالعهدة', 'Remaining'),
      ],
      items: custodyStatement.itemsSummary.map((it) => ({
        name: it.productName,
        unit: t(it.baseUnit),
        quantity: it.receivedQty,
        price: it.deliveredToCustomersQty,
        discount: it.returnedToWarehouseQty,
        total: it.remainingCustodyQty,
      })),
      grandTotal: custodyStatement.totals.totalCustodyCostValue,
      paidAmount: custodyStatement.financialSummary.totalSalesPaidAmount,
      remainingAmount: custodyStatement.financialSummary.currentCashCustodyBalance,
      notes: t(
        `إجمالي المبيعات: ${formatLocaleNumber(custodyStatement.financialSummary.totalSalesAmount)} ${t(settings.currency)} | إجمالي المسلم للعملاء: ${formatLocaleNumber(custodyStatement.totals.totalDeliveredQty)} | المتبقي بالعهدة: ${formatLocaleNumber(custodyStatement.totals.totalRemainingCustodyQty)}`,
        `Total Sales: ${formatLocaleNumber(custodyStatement.financialSummary.totalSalesAmount)} ${t(settings.currency)} | Delivered: ${formatLocaleNumber(custodyStatement.totals.totalDeliveredQty)} | Remaining Custody: ${formatLocaleNumber(custodyStatement.totals.totalRemainingCustodyQty)}`
      ),
    });
    setIsPrintModalOpen(true);
  };

  const handleExecuteItemTransfer = (req: RepItemTransferRequest) => {
    setConfirmState({
      isOpen: true,
      title: t('اعتماد وتنفيذ صرف العهدة من المخزن الرئيسي', 'Approve & Dispatch Custody from Main Warehouse'),
      message: t(
        `سيتم خصم البضاعة من (${t(req.sourceWarehouseName)}) للطلب (${req.requestNumber}). لن تُضاف الكمية إلى سيارة المندوب إلا بعد تأكيد استلام المندوب لها.`,
        `Stock will be deducted from (${t(req.sourceWarehouseName)}) for request (${req.requestNumber}). Quantities will only be added to the van after the representative confirms receipt.`
      ),
      confirmLabel: t('اعتماد وصرف من المخزن', 'Approve & Dispatch'),
      variant: 'success',
      onConfirm: async () => {
        setConfirmState(null);
        const res = await updateRepItemTransferStatus(req.id, 'executed');
        if (!res.success) {
          setStatusBanner({ type: 'error', text: t(res.error || 'فشل تنفيذ تحويل الأصناف', res.error || 'Failed to execute item transfer') });
        } else {
          setStatusBanner({
            type: 'success',
            text: t(
              'تم الصرف من المخزن الرئيسي — بانتظار تأكيد استلام المندوب لإضافتها لعهدة السيارة.',
              'Dispatched from main warehouse — awaiting representative receipt confirmation.'
            ),
          });
          setActiveItemReqDetail(null);
        }
      },
    });
  };

  const handleRejectItemTransfer = (req: RepItemTransferRequest) => {
    setConfirmState({
      isOpen: true,
      title: t('رفض طلب تحويل الأصناف', 'Reject Item Transfer Request'),
      message: t(
        `رفض طلب تحويل العهدة رقم (${req.requestNumber}) للمندوب ${req.representativeName}.`,
        `Reject custody transfer request #(${req.requestNumber}) for representative ${req.representativeName}.`
      ),
      confirmLabel: t('تأكيد الرفض', 'Confirm Rejection'),
      variant: 'danger',
      requireInput: true,
      inputLabel: t('سبب رفض طلب تحويل الأصناف:', 'Rejection Reason:'),
      inputPlaceholder: t('اكتب سبب الرفض...', 'Enter rejection reason...'),
      onConfirm: async (reason) => {
        setConfirmState(null);
        if (!reason) return;
        const res = await updateRepItemTransferStatus(req.id, 'rejected', undefined, reason);
        if (!res.success) {
          setStatusBanner({ type: 'error', text: t(res.error || 'فشل رفض الطلب', res.error || 'Failed to reject request') });
        } else {
          setStatusBanner({ type: 'success', text: t(`تم رفض الطلب (${req.requestNumber}).`, `Request (${req.requestNumber}) rejected.`) });
          setActiveItemReqDetail(null);
        }
      },
    });
  };

  // Add / Edit Representative
  const handleSaveRep = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingRep) return;
    setRepFormError(null);
    if (!repName.trim()) {
      setRepFormError(t('يرجى إدخال اسم المندوب.', 'Please enter the representative name.'));
      return;
    }
    if (!editingRep && createRepAccount) {
      if (repUsername.trim().length < 3) {
        setRepFormError(t('يرجى إدخال اسم مستخدم للمندوب (3 أحرف على الأقل).', 'Please enter a username (at least 3 characters).'));
        return;
      }
      if (repPassword.length < 6) {
        setRepFormError(t('كلمة مرور حساب المندوب يجب أن لا تقل عن 6 أحرف.', 'Password must be at least 6 characters.'));
        return;
      }
    }
    setIsSavingRep(true);
    try {
      if (editingRep) {
        await updateRepresentative(editingRep.id, {
          name: repName.trim(),
          phone: repPhone.trim(),
          vehicleNumber: repVehicle.trim(),
        });
        setStatusBanner({
          type: 'success',
          text: t(`تم تحديث بيانات المندوب (${repName.trim()}) بنجاح.`, `Representative (${repName.trim()}) updated successfully.`),
        });
      } else if (createRepAccount) {
        const userRes = await addUser({
          fullName: repName.trim(),
          username: repUsername.trim(),
          password: repPassword,
          phone: repPhone.trim(),
          role: 'representative',
          jobTitle: 'مندوب مبيعات ميداني',
          department: 'المبيعات الخارجية',
          isActive: true,
          permissions: REP_DEFAULT_PERMISSIONS,
          autoCreateRepProfile: true,
        } as any);
        if (!userRes.success || !userRes.user) {
          setRepFormError(t(userRes.error || 'تعذر إنشاء حساب الدخول التلقائي للمندوب', userRes.error || 'Could not create automatic login account'));
          return;
        }
        if (Number(repOpening) !== 0 || repVehicle.trim()) {
          await addRepresentative({
            userId: userRes.user.id,
            name: repName.trim(),
            phone: repPhone.trim(),
            vehicleNumber: repVehicle.trim(),
            openingBalance: Number(repOpening) || 0,
            status: 'active',
          });
        }
        setStatusBanner({
          type: 'success',
          text: t(
            `تم إنشاء ملف المندوب (${repName.trim()}) وحساب الدخول (${repUsername.trim()}) بصلاحيات المندوب الافتراضية تلقائياً.`,
            `Representative (${repName.trim()}) and login account (${repUsername.trim()}) created automatically with default permissions.`
          ),
        });
      } else {
        await addRepresentative({
          name: repName.trim(),
          phone: repPhone.trim(),
          vehicleNumber: repVehicle.trim(),
          openingBalance: Number(repOpening) || 0,
          status: 'active',
        });
        setStatusBanner({
          type: 'success',
          text: t(`تمت إضافة المندوب (${repName.trim()}) بنجاح.`, `Representative (${repName.trim()}) added successfully.`),
        });
      }
      setIsAddRepModalOpen(false);
      setEditingRep(null);
      setRepName('');
      setRepPhone('');
      setRepVehicle('');
      setRepOpening('');
      setRepUsername('');
      setRepPassword('');
    } catch (err: any) {
      setRepFormError(t(err?.message || 'تعذر حفظ بيانات المندوب', err?.message || 'Could not save representative details'));
    } finally {
      setIsSavingRep(false);
    }
  };

  const getStatusBadge = (status: RepTransfer['status']) => {
    switch (status) {
      case 'received':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-bold">
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>{t('تم الاستلام وتعديل الأرصدة', 'Received & Balances Updated')}</span>
          </span>
        );
      case 'awaiting_receipt':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-300 text-xs font-bold">
            <Clock className="w-3.5 h-3.5" />
            <span>{t('في انتظار تأكيد الاستلام', 'Awaiting Receipt')}</span>
          </span>
        );
      case 'rejected':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 text-xs font-bold">
            <XCircle className="w-3.5 h-3.5" />
            <span>{t('مرفوض', 'Rejected')}</span>
          </span>
        );
      case 'cancelled':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 bg-slate-100 text-slate-700 text-xs font-bold">
            {t('ملغى', 'Cancelled')}
          </span>
        );
      default:
        return <span className="text-xs font-bold text-slate-500">{t('جديد', 'New')}</span>;
    }
  };

  const getItemReqStatusBadge = (status: RepItemTransferRequest['status'], lifecycleStatus?: RepItemTransferRequest['lifecycleStatus']) => {
    if (lifecycleStatus === 'settled') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 border border-emerald-400 text-[10px] font-black">
          <CheckCircle2 className="w-3 h-3" />
          <span>{t('تمت التسوية النهائية', 'Settled')}</span>
        </span>
      );
    }
    switch (status) {
      case 'received':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-300 text-[10px] font-bold">
            <CheckCircle2 className="w-3 h-3" />
            <span>{t('مستلم بعهدة المندوب', 'Received in Rep Custody')}</span>
          </span>
        );
      case 'executed':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#EEF3FA] text-[#003589] border border-[#DCE6F5] text-[10px] font-bold">
            <Check className="w-3 h-3" />
            <span>{t('مرسل — بانتظار استلام المندوب', 'Sent — Awaiting Rep Receipt')}</span>
          </span>
        );
      case 'approved':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-bold">
            <CheckCircle2 className="w-3 h-3" />
            <span>{t('معتمد (بانتظار الصرف)', 'Approved (Awaiting Dispatch)')}</span>
          </span>
        );
      case 'rejected':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 text-[10px] font-bold">
            <XCircle className="w-3 h-3" />
            <span>{t('مرفوض من الإدارة', 'Rejected by Management')}</span>
          </span>
        );
      case 'cancelled':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-300 text-[10px] font-bold">
            <XCircle className="w-3 h-3" />
            <span>{t('ملغي', 'Cancelled')}</span>
          </span>
        );
      case 'pending':
      default:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-300 text-[10px] font-bold">
            <Clock className="w-3 h-3" />
            <span>{t('مسودة / قيد المراجعة', 'Draft / Pending Review')}</span>
          </span>
        );
    }
  };

  return (
    <div className="space-y-2">
      {/* Top Header Card (Full standalone mode) or Compact Action Strip (Embedded mode inside unified screen) */}
      {!embeddedMode ? (
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 bg-white dark:bg-[#0E1C36] px-2.5 py-2 rounded-lg border border-slate-200 dark:border-[#21375C]">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-black text-slate-900 dark:text-[#F3F7FC] tracking-tight">
                {t('إدارة المندوبين والتحويلات والعهد', 'Representatives, Transfers & Custody Management')}
              </h2>
              <span className="bg-blue-50 dark:bg-[#16366B] text-blue-800 dark:text-[#85B8FF] text-[10px] font-bold px-2 py-0.5 rounded border border-blue-200 dark:border-[#2A436E]">
                {t('ربط الفواتير والتحصيل', 'Invoice & Collection Link')}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-[#97AECE] mt-0.5">
              {t(
                'متابعة عهدة البضاعة في سيارات المناديب، التحويلات النقدية بالنصف، وطلبات تحويل الأصناف المرتبطة بالفواتير',
                'Track van inventory custody, two-way cash transfers, and invoice-linked stock transfer requests'
              )}
            </p>
          </div>

          <div className="flex items-center gap-2">
            {activeTab === 'cash-transfers' && canCreateCashTransfer && (
              <button
                onClick={() => openNewCashTransferModal()}
                className="h-8 flex items-center gap-1.5 px-2.5 bg-[#003589] hover:bg-[#0049B0] text-white text-xs font-black rounded-md transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('طلب تحويل مالي جديد', 'New Cash Transfer')}</span>
              </button>
            )}

            {activeTab === 'item-transfers' && canCreateItemTransfer && (
              <button
                onClick={openNewItemReqModal}
                className="h-8 flex items-center gap-1.5 px-2.5 bg-[#003589] hover:bg-[#0049B0] text-white text-xs font-black rounded-md transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('طلب تحويل أصناف وعهدة (+)', 'New Item & Custody Transfer (+)')}</span>
              </button>
            )}

            {activeTab === 'reps-list' && canManageRepsPerm && (
              <button
                onClick={() => {
                  setEditingRep(null);
                  setRepFormError(null);
                  setRepName('');
                  setRepPhone('');
                  setRepVehicle('');
                  setRepOpening('');
                  setRepUsername('');
                  setRepPassword('');
                  setCreateRepAccount(true);
                  setIsAddRepModalOpen(true);
                }}
                className="h-8 flex items-center gap-1.5 px-2.5 bg-[#003589] hover:bg-[#0049B0] text-white text-xs font-black rounded-md transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('إضافة مندوب جديد', 'Add New Representative')}</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        (activeTab === 'cash-transfers' || activeTab === 'item-transfers') && (
          <div className="flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-[#0E1C36] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-[#21375C]">
            <span className="text-xs font-black text-slate-900 dark:text-[#EEF4FC]">
              {activeTab === 'cash-transfers'
                ? t('التحويلات المالية (إدارة ↔ مندوب · مندوب ↔ مندوب)', 'Financial Transfers (Admin ↔ Rep · Rep ↔ Rep)')
                : t('تحويلات البضائع وعهد السيارات', 'Goods & Van Custody Transfers')}
            </span>
            {activeTab === 'cash-transfers' && canCreateCashTransfer ? (
              <button
                type="button"
                onClick={() => openNewCashTransferModal()}
                className="h-8 flex items-center gap-1.5 px-2.5 bg-[#003589] hover:bg-[#0049B0] text-white text-xs font-black rounded-md transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('طلب تحويل مالي جديد', 'New Cash Transfer')}</span>
              </button>
            ) : activeTab === 'item-transfers' && canCreateItemTransfer ? (
              <button
                type="button"
                onClick={openNewItemReqModal}
                className="h-8 flex items-center gap-1.5 px-2.5 bg-[#003589] hover:bg-[#0049B0] text-white text-xs font-black rounded-md transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('طلب تحويل أصناف وعهدة (+)', 'New Item & Custody Transfer (+)')}</span>
              </button>
            ) : null}
          </div>
        )
      )}

      {statusBanner && (
        <div
          className={`px-2.5 py-1.5 rounded-lg border text-xs font-bold flex items-center justify-between gap-2 ${
            statusBanner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <span>{statusBanner.text}</span>
          <button type="button" onClick={() => setStatusBanner(null)} className="underline text-[11px] cursor-pointer">
            {t('إغلاق', 'Close')}
          </button>
        </div>
      )}

      {/* Tabs Switcher */}
      {!embeddedMode && (
      <div className="flex items-center gap-1 p-1 bg-slate-200/80 dark:bg-[#132544] border border-transparent dark:border-[#21375C] rounded-lg overflow-x-auto text-xs font-bold no-print">
        <button
          onClick={() => setActiveTab('cash-transfers')}
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md transition-all cursor-pointer whitespace-nowrap ${
            activeTab === 'cash-transfers'
              ? 'bg-white dark:bg-[#1659C8] text-blue-950 dark:text-white shadow-xs font-black'
              : 'text-slate-600 dark:text-[#A9BCD9] hover:text-slate-900 dark:hover:text-[#F3F7FC]'
          }`}
        >
          <CashTransferIcon className="w-4 h-4 shrink-0" />
          <span>{t('التحويل المالي والنقدي', 'Cash Transfers')}</span>
        </button>

        <button
          onClick={() => setActiveTab('reps-list')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-all cursor-pointer whitespace-nowrap ${
            activeTab === 'reps-list' ? 'bg-white text-blue-950 shadow-xs font-black' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <RepsFleetIcon className="w-4 h-4 shrink-0" />
          <span>{t(`دليل المناديب ومتابعة العهد (${formatLocaleNumber(representatives.length)})`, `Representatives & Custody (${formatLocaleNumber(representatives.length)})`)}</span>
        </button>

        <button
          onClick={() => setActiveTab('rep-custody-statement')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-all cursor-pointer whitespace-nowrap ${
            activeTab === 'rep-custody-statement' ? 'bg-white text-blue-950 shadow-xs font-black' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <AccountsLedgerIcon className="w-4 h-4 shrink-0" />
          <span>{t('كشف حساب وعهدة المندوب', 'Rep Account & Custody Statement')}</span>
        </button>

        <button
          onClick={() => setActiveTab('custody-returns')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-all cursor-pointer whitespace-nowrap ${
            activeTab === 'custody-returns' ? 'bg-white text-blue-950 shadow-xs font-black' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <PackageCheck className="w-4 h-4 shrink-0" />
          <span>{t('طلبات إرجاع العهدة', 'Custody Return Requests')}</span>
        </button>

        <button
          onClick={() => setActiveTab('unified-statement')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-all cursor-pointer whitespace-nowrap ${
            activeTab === 'unified-statement' ? 'bg-white text-blue-950 shadow-xs font-black' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Wallet className="w-4 h-4 shrink-0" />
          <span>{t('كشف الحساب الموحد', 'Unified Statement')}</span>
        </button>
      </div>
      )}

      {/* TAB 1: Cash Transfers (Two-way) */}
      {activeTab === 'cash-transfers' && (
        <UnifiedDataTable<RepTransfer>
          compact
          title={t('طلبات التحويل النقدية والعهد المالية', 'Cash Transfers & Rep Custody Requests')}
          subtitle={t('التحويلات المتبادلة بين المناديب والخزائن (توريد تحصيلات أو صرف عهدة)', 'Two-way transfers between reps and cashboxes (collections deposit or custody issue)')}
          data={filteredTransfers}
          rowKey={(tr) => tr.id}
          serverEntity="rep_transfers"
          serverFilters={{ status: statusFilter !== 'all' ? statusFilter : undefined }}
          serverSortMap={{ date: 'date', amount: 'amount', transferNumber: 'createdAt' }}
          defaultPageSize={30}
          onRowClick={(tr) => setActiveTransferForAudit(tr)}
          searchValue={searchTerm}
          onSearchChange={setSearchTerm}
          searchPlaceholder={t('بحث برقم التحويل أو اسم المندوب أو الخزينة...', 'Search by transfer #, rep name, or cashbox...')}
          searchFilter={(tr, q) =>
            tr.transferNumber.toLowerCase().includes(q) ||
            tr.senderName.toLowerCase().includes(q) ||
            tr.receiverName.toLowerCase().includes(q) ||
            tr.cashboxName.toLowerCase().includes(q)
          }
          toolbarFilters={
            <label className="inline-flex items-center gap-1 h-8 px-2 border border-slate-300 rounded-md bg-white text-xs shrink-0">
              <span className="text-[10.5px] text-slate-500 font-bold">{t('الحالة:', 'Status:')}</span>
              <select
                aria-label={t('حالة التحويل', 'Transfer status')}
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="bg-transparent font-bold text-xs outline-hidden"
              >
                <option value="all">{t('جميع الحالات', 'All Statuses')}</option>
                <option value="awaiting_receipt">{t('في انتظار تأكيد الاستلام', 'Awaiting Receipt Confirmation')}</option>
                <option value="received">{t('تم الاستلام وتعديل الأرصدة', 'Received & Balances Updated')}</option>
                <option value="rejected">{t('مرفوض', 'Rejected')}</option>
              </select>
            </label>
          }
          exportFilename={t('التحويلات_النقدية_للمناديب', 'Rep_Cash_Transfers')}
          pdfTitle={t('سجل التحويلات النقدية والعهد المالية للمناديب', 'Rep Cash Transfers & Custody Log')}
          emptyTitle={t('لا توجد طلبات تحويل نقدية مسجلة', 'No cash transfer requests recorded')}
          emptySubtitle={t('يمكنك إنشاء طلب تحويل مالي جديد من الزر بالأعلى', 'You can create a new cash transfer request from the button above')}
          columns={[
            {
              key: 'transferNumber',
              header: t('رقم التحويل', 'Transfer #'),
              sortable: true,
              sortValue: (tr) => tr.transferNumber,
              exportValue: (tr) => tr.transferNumber,
              render: (tr) => <span className="font-bold font-mono text-blue-900">{tr.transferNumber}</span>,
            },
            {
              key: 'date',
              header: t('التاريخ', 'Date'),
              sortable: true,
              sortValue: (tr) => tr.date,
              exportValue: (tr) => tr.date,
              render: (tr) => <span className="font-mono text-slate-600">{tr.date}</span>,
            },
            {
              key: 'direction',
              header: t('اتجاه التحويل', 'Direction'),
              sortable: true,
              sortValue: (tr) => tr.direction,
              exportValue: (tr) =>
                tr.direction === 'rep_to_owner'
                  ? t('توريد تحصيل (من مندوب لفرع)', 'Collection Deposit (Rep to Branch)')
                  : tr.direction === 'rep_to_rep'
                  ? t('تحويل بين مناديب', 'Rep-to-Rep Transfer')
                  : t('صرف عهدة (من فرع لمندوب)', 'Custody Issue (Branch to Rep)'),
              render: (tr) => (
                <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                  tr.direction === 'rep_to_owner'
                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                    : tr.direction === 'rep_to_rep'
                    ? 'bg-indigo-50 text-indigo-900 border border-indigo-200'
                    : 'bg-blue-50 text-blue-800 border border-blue-200'
                }`}>
                  {tr.direction === 'rep_to_owner'
                    ? t('توريد تحصيل (من مندوب لفرع)', 'Collection Deposit (Rep to Branch)')
                    : tr.direction === 'rep_to_rep'
                    ? t('تحويل بين مناديب', 'Rep-to-Rep Transfer')
                    : t('صرف عهدة (من فرع لمندوب)', 'Custody Issue (Branch to Rep)')}
                </span>
              ),
            },
            {
              key: 'senderName',
              header: t('الطرف المرسل', 'Sender'),
              sortable: true,
              sortValue: (tr) => tr.senderName,
              exportValue: (tr) => tr.senderName,
              render: (tr) => <span className="font-bold text-slate-800">{tr.senderName}</span>,
            },
            {
              key: 'receiverName',
              header: t('الطرف المستلم', 'Receiver'),
              sortable: true,
              sortValue: (tr) => tr.receiverName,
              exportValue: (tr) => tr.receiverName,
              render: (tr) => <span className="font-bold text-slate-800">{tr.receiverName}</span>,
            },
            {
              key: 'amount',
              header: t('المبلغ المحول', 'Transferred Amount'),
              align: 'center',
              sortable: true,
              sortValue: (tr) => tr.amount,
              exportValue: (tr) => tr.amount,
              render: (tr) => (
                <span className="font-black text-slate-900 font-mono tabular-nums">
                  {formatLocaleNumber(tr.amount)} {t(settings.currency)}
                </span>
              ),
            },
            {
              key: 'cashboxName',
              header: t('الخزينة المتأثرة', 'Affected Cashbox'),
              sortable: true,
              sortValue: (tr) => tr.cashboxName,
              exportValue: (tr) => tr.cashboxName || (tr.direction === 'rep_to_rep' ? t('تحويل بين عهد المناديب', 'Rep Custody Only') : ''),
              render: (tr) => (
                <span className="text-slate-600">
                  {tr.cashboxName || (tr.direction === 'rep_to_rep' ? t('تحويل عهدة (بدون خزينة)', 'Rep-to-Rep (No Cashbox)') : '—')}
                </span>
              ),
            },
            {
              key: 'status',
              header: t('الحالة', 'Status'),
              align: 'center',
              sortable: true,
              sortValue: (tr) => tr.status,
              exportValue: (tr) => tr.status,
              render: (tr) => getStatusBadge(tr.status),
            },
            {
              key: 'actions',
              header: t('الإجراءات', 'Actions'),
              align: 'center',
              render: (tr) => {
                const canConfirmCash =
                  tr.status === 'awaiting_receipt' &&
                  (!isRepUser ||
                    (Boolean(myRepProfile) &&
                      (tr.direction === 'owner_to_rep' || tr.direction === 'rep_to_rep') &&
                      tr.receiverId === myRepProfile!.id &&
                      tr.senderId !== myRepProfile!.id));
                const canRejectCash =
                  tr.status === 'awaiting_receipt' &&
                  (!isRepUser || (Boolean(myRepProfile) && (tr.receiverId === myRepProfile!.id || tr.senderId === myRepProfile!.id)));
                return (
                <div className="flex items-center justify-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                  {canConfirmCash && (
                      <button
                        onClick={() => handleConfirmReceipt(tr)}
                        className="px-2.5 py-1 bg-[#003589] hover:bg-[#0049B0] text-white rounded-md font-bold text-[11px] cursor-pointer"
                        title={t('تأكيد الاستلام الفعلي واعتماد القيد المحاسبي', 'Confirm physical receipt and post accounting entry')}
                      >
                        {t('تأكيد الاستلام', 'Confirm Receipt')}
                      </button>
                  )}
                  {canRejectCash && (
                      <button
                        onClick={() => handleRejectTransfer(tr)}
                        className="px-2.5 py-1 bg-red-100 hover:bg-red-200 text-red-700 rounded-lg font-bold text-[11px] cursor-pointer"
                        title={t('رفض استلام التحويل', 'Reject transfer receipt')}
                      >
                        {t('رفض', 'Reject')}
                      </button>
                  )}
                  {canPrintDoc && (
                    <button
                      onClick={() => handlePrintTransfer(tr)}
                      className="p-1.5 rounded-lg text-slate-600 hover:text-blue-900 hover:bg-blue-50 cursor-pointer"
                      title={t('طباعة إيصال التحويل', 'Print transfer receipt')}
                    >
                      <Printer className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    onClick={() => setActiveTransferForAudit(tr)}
                    className="p-1.5 rounded-lg text-slate-600 hover:text-blue-900 hover:bg-blue-50 cursor-pointer"
                    title={t('سجل التتبع والمراجعة (Audit Trail)', 'Audit Trail')}
                  >
                    <History className="w-4 h-4" />
                  </button>
                </div>
                );
              },
            },
          ]}
        />
      )}

      {/* TAB 2: Item Transfer Requests Linked to Invoice (Section 16) */}
      {activeTab === 'item-transfers' && (
        <div className="space-y-2">
          <div className="bg-[#EEF3FA] border border-[#DCE6F5] px-3 py-2 rounded-lg text-xs text-[#011E58] flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-start gap-2.5 min-w-0">
              <Truck className="w-4 h-4 text-[#003589] shrink-0 mt-0.5" />
              <div>
                <h4 className="font-black text-xs">{t('دورة عمل أوامر تحويل الأصناف والعهدة المالية:', 'Transfer Orders & Custody Workflow:')}</h4>
                <p className="mt-0.5 leading-relaxed text-[#002160] text-[11px]">
                  {t(
                    'يصدر كل أمر تحويل برقم فاتورة بضاعة (TINV) ورقم سند مالي (TVCH) عند إرفاق نقدية من الخزينة الرئيسية. لا تدخل البضاعة أو النقدية عهدة المندوب إلا بعد ضغط المندوب «استلام».',
                    'Each transfer order issues a goods invoice (TINV) and optional financial voucher (TVCH) from the primary cashbox. Goods and cash only enter rep custody upon clicking Receive.'
                  )}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowIntegratedReport((v) => !v)}
              className={`h-8 px-3 rounded-md text-xs font-black border cursor-pointer shrink-0 ${
                showIntegratedReport
                  ? 'bg-[#011E58] text-white border-[#011E58]'
                  : 'bg-white text-[#011E58] border-[#B8CAE8] hover:bg-blue-50'
              }`}
            >
              {showIntegratedReport
                ? t('إخفاء التقرير المتكامل', 'Hide Integrated Report')
                : t('سجل وتقرير أوامر التحويل المتكامل', 'Integrated Transfer Log & Report')}
            </button>
          </div>

          {showIntegratedReport && (
            <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2.5 text-xs shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="font-black text-[#011E58]">
                  {t('سجل وتقرير أوامر التحويل المتكامل', 'Integrated Transfer Orders Log & Report')}
                </h4>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void loadIntegratedReport()}
                    disabled={reportLoading}
                    className="h-7 px-2.5 rounded border border-slate-300 bg-white hover:bg-slate-50 font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${reportLoading ? 'animate-spin' : ''}`} />
                    <span>{t('تحديث', 'Refresh')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={reportRows.length === 0}
                    onClick={() => {
                      const headers = [
                        t('رقم التحويل', 'Transfer #'),
                        t('فاتورة التحويل', 'Goods Inv #'),
                        t('السند المالي', 'Cash Voucher #'),
                        t('المندوب', 'Rep'),
                        t('الإنشاء', 'Created'),
                        t('الإرسال', 'Sent'),
                        t('الاستلام', 'Received'),
                        t('التسوية', 'Settled'),
                        t('الكميات', 'Qty'),
                        t('قيمة البضاعة', 'Goods Value'),
                        t('النقدية المرفقة', 'Attached Cash'),
                        t('التحصيلات', 'Collections'),
                        t('المصروفات', 'Expenses'),
                        t('المرتجعات', 'Returns'),
                        t('صافي التسوية', 'Net Settlement'),
                        t('الحالة', 'Lifecycle'),
                      ];
                      exportToExcel(
                        'تقرير_أوامر_التحويل_المتكامل',
                        headers,
                        reportRows.map((r) => [
                          r.requestNumber,
                          r.goodsTransferInvoiceNumber || '',
                          r.financialVoucherNumber || '',
                          r.representativeName,
                          r.createdAt || r.date,
                          r.sentAt || '',
                          r.receivedAt || '',
                          r.settledAt || '',
                          r.totalRequestedQty,
                          r.goodsTotalValue || 0,
                          r.attachedCashAmount || 0,
                          r.collectionsTotal || 0,
                          r.expensesTotal || 0,
                          r.returnsTotal || 0,
                          r.netSettlementAmount || 0,
                          r.lifecycleStatus || r.status,
                        ])
                      );
                    }}
                    className="h-7 px-2.5 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Excel</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
                <select
                  value={reportRepId}
                  onChange={(e) => setReportRepId(e.target.value)}
                  className="h-8 px-2 rounded border border-slate-300 bg-white font-bold"
                >
                  <option value="">{t('جميع المناديب', 'All Reps')}</option>
                  {allRepOptions.map((r) => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))}
                </select>
                <input type="date" value={reportDateFrom} onChange={(e) => setReportDateFrom(e.target.value)} className="h-8 px-2 rounded border border-slate-300 font-mono" />
                <input type="date" value={reportDateTo} onChange={(e) => setReportDateTo(e.target.value)} className="h-8 px-2 rounded border border-slate-300 font-mono" />
                <select
                  value={reportLifecycle}
                  onChange={(e) => setReportLifecycle(e.target.value)}
                  className="h-8 px-2 rounded border border-slate-300 bg-white font-bold"
                >
                  <option value="all">{t('كل الحالات', 'All Statuses')}</option>
                  <option value="draft">{t('مسودة', 'Draft')}</option>
                  <option value="sent">{t('مرسل', 'Sent')}</option>
                  <option value="received">{t('مستلم', 'Received')}</option>
                  <option value="settled">{t('تمت التسوية', 'Settled')}</option>
                  <option value="rejected">{t('مرفوض', 'Rejected')}</option>
                  <option value="cancelled">{t('ملغي', 'Cancelled')}</option>
                </select>
                <input
                  type="text"
                  value={reportSearch}
                  onChange={(e) => setReportSearch(e.target.value)}
                  placeholder={t('بحث برقم أمر/فاتورة/صنف...', 'Search order/TINV/item...')}
                  className="h-8 px-2 rounded border border-slate-300"
                />
              </div>

              {reportTotals && (
                <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 tabular-nums">
                  <div className="p-2 rounded bg-slate-50 border border-slate-200"><div className="text-[10px] text-slate-500">{t('عدد الأوامر', 'Count')}</div><div className="font-black text-[#011E58]">{formatLocaleNumber(reportTotals.count || 0)}</div></div>
                  <div className="p-2 rounded bg-slate-50 border border-slate-200"><div className="text-[10px] text-slate-500">{t('قيمة البضاعة', 'Goods')}</div><div className="font-black text-[#011E58]">{formatLocaleNumber(reportTotals.totalGoodsValue || 0)}</div></div>
                  <div className="p-2 rounded bg-slate-50 border border-slate-200"><div className="text-[10px] text-slate-500">{t('نقدية مرفقة', 'Attached Cash')}</div><div className="font-black text-emerald-700">{formatLocaleNumber(reportTotals.totalAttachedCash || 0)}</div></div>
                  <div className="p-2 rounded bg-slate-50 border border-slate-200"><div className="text-[10px] text-slate-500">{t('التحصيلات', 'Collections')}</div><div className="font-black text-blue-700">{formatLocaleNumber(reportTotals.totalCollections || 0)}</div></div>
                  <div className="p-2 rounded bg-slate-50 border border-slate-200"><div className="text-[10px] text-slate-500">{t('المصروفات / المرتجعات', 'Exp / Ret')}</div><div className="font-black text-rose-700">{formatLocaleNumber((reportTotals.totalExpenses || 0) + (reportTotals.totalReturns || 0))}</div></div>
                  <div className="p-2 rounded bg-emerald-50 border border-emerald-200"><div className="text-[10px] text-emerald-700">{t('صافي التسوية', 'Net Settlement')}</div><div className="font-black text-emerald-900">{formatLocaleNumber(reportTotals.totalNetSettlement || 0)}</div></div>
                </div>
              )}

              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-[11px] text-right border-collapse">
                  <thead className="bg-slate-50 text-slate-700 border-b border-slate-200">
                    <tr>
                      <th className="p-2">{t('أمر التحويل / TINV / TVCH', 'Order / TINV / TVCH')}</th>
                      <th className="p-2">{t('المندوب', 'Rep')}</th>
                      <th className="p-2">{t('التواريخ (إنشاء/إرسال/استلام/تسوية)', 'Dates')}</th>
                      <th className="p-2">{t('الأصناف والكميات', 'Items & Qty')}</th>
                      <th className="p-2 text-left">{t('قيمة البضاعة', 'Goods')}</th>
                      <th className="p-2 text-left">{t('النقدية المرفقة', 'Cash')}</th>
                      <th className="p-2 text-left">{t('التحصيلات', 'Collections')}</th>
                      <th className="p-2 text-left">{t('المصروفات', 'Expenses')}</th>
                      <th className="p-2 text-left">{t('المرتجعات', 'Returns')}</th>
                      <th className="p-2 text-left">{t('صافي التسوية', 'Net')}</th>
                      <th className="p-2 text-center">{t('الحالة', 'Status')}</th>
                      <th className="p-2">{t('المستخدمون', 'Users')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {reportRows.length === 0 ? (
                      <tr><td colSpan={12} className="p-4 text-center text-slate-500 font-bold">{reportLoading ? t('جاري التحميل...', 'Loading...') : t('لا توجد سجلات مطابقة', 'No matching rows')}</td></tr>
                    ) : (
                      reportRows.map((r) => (
                        <tr key={r.id} className="hover:bg-slate-50 cursor-pointer" onClick={() => setLedgerTransferId(r.id)}>
                          <td className="p-2 font-mono">
                            <div className="font-black text-[#011E58]">{r.requestNumber}</div>
                            {r.goodsTransferInvoiceNumber && <div className="text-[10px] text-[#003589]">{r.goodsTransferInvoiceNumber}</div>}
                            {r.financialVoucherNumber && <div className="text-[10px] text-emerald-700">{r.financialVoucherNumber}</div>}
                          </td>
                          <td className="p-2 font-bold">{r.representativeName}</td>
                          <td className="p-2 font-mono text-[10px] space-y-0.5">
                            <div>{t('إ:', 'C:')} {r.date}</div>
                            {r.sentAt && <div>{t('ر:', 'S:')} {String(r.sentAt).slice(0, 10)}</div>}
                            {r.receivedAt && <div>{t('ت:', 'R:')} {String(r.receivedAt).slice(0, 10)}</div>}
                            {r.settledAt && <div className="text-emerald-700 font-bold">{t('س:', 'F:')} {String(r.settledAt).slice(0, 10)}</div>}
                          </td>
                          <td className="p-2 max-w-[180px] truncate" title={(r.items || []).map((i) => `${i.productName} (${i.requestedQty})`).join(' · ')}>
                            <span className="font-mono font-bold">{formatLocaleNumber(r.totalRequestedQty)}</span> · {(r.items || []).map((i) => i.productName).join('، ')}
                          </td>
                          <td className="p-2 text-left font-bold">{formatLocaleNumber(r.goodsTotalValue || 0)}</td>
                          <td className="p-2 text-left font-bold text-emerald-700">{formatLocaleNumber(r.attachedCashAmount || 0)}</td>
                          <td className="p-2 text-left">{formatLocaleNumber(r.collectionsTotal || 0)}</td>
                          <td className="p-2 text-left text-rose-700">{formatLocaleNumber(r.expensesTotal || 0)}</td>
                          <td className="p-2 text-left text-amber-700">{formatLocaleNumber(r.returnsTotal || 0)}</td>
                          <td className="p-2 text-left font-black text-[#011E58]">{formatLocaleNumber(r.netSettlementAmount || 0)}</td>
                          <td className="p-2 text-center">{getItemReqStatusBadge(r.status, r.lifecycleStatus)}</td>
                          <td className="p-2 text-[10px] text-slate-600 space-y-0.5">
                            {r.createdBy && <div>{t('إنشاء:', 'C:')} {r.createdBy}</div>}
                            {r.sentBy && <div>{t('إرسال:', 'S:')} {r.sentBy}</div>}
                            {r.receivedBy && <div>{t('استلام:', 'R:')} {r.receivedBy}</div>}
                            {r.settledBy && <div className="text-emerald-700 font-bold">{t('تسوية:', 'F:')} {r.settledBy}</div>}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <UnifiedDataTable<RepItemTransferRequest>
            compact
            title={t('طلبات تحويل الأصناف وعهدة السيارات', 'Item Transfer & Van Custody Requests')}
            subtitle={t('طلبات سحب البضاعة من المخزن الرئيسي إلى سيارات المناديب وتأكيد الاستلام', 'Requests to dispatch stock from main warehouse to rep vans and confirm receipt')}
            data={filteredItemTransfers}
            rowKey={(req) => req.id}
            serverEntity="rep_item_transfers"
            serverSortMap={{ requestNumber: 'requestNumber', date: 'date' }}
            defaultPageSize={30}
            onRowClick={(req) => setActiveItemReqDetail(req)}
            searchPlaceholder={t('بحث برقم الطلب أو اسم المندوب أو رقم الفاتورة...', 'Search by request #, rep name, or invoice #...')}
            searchFilter={(r, q) =>
              r.requestNumber.toLowerCase().includes(q) ||
              r.representativeName.toLowerCase().includes(q) ||
              (r.invoiceNumber ? r.invoiceNumber.toLowerCase().includes(q) : false)
            }
            exportFilename={t('طلبات_تحويل_أصناف_المناديب', 'Rep_Item_Transfer_Requests')}
            pdfTitle={t('سجل طلبات تحويل الأصناف وعهد سيارات المناديب', 'Rep Item Transfers & Van Custody Log')}
            emptyTitle={t('لا توجد طلبات تحويل أصناف أو عهدة مسجلة حتى الآن', 'No item transfer or custody requests recorded yet')}
            columns={[
              {
                key: 'requestNumber',
                header: t('رقم الطلب', 'Request #'),
                sortable: true,
                sortValue: (req) => req.requestNumber,
                exportValue: (req) => req.requestNumber,
                render: (req) => (
                  <div className="font-bold font-mono text-[#011E58]">
                    <div>{req.requestNumber}</div>
                    {req.goodsTransferInvoiceNumber && (
                      <div className="text-[10px] text-[#003589] font-mono">{req.goodsTransferInvoiceNumber}</div>
                    )}
                    {req.financialVoucherNumber && (
                      <div className="text-[10px] text-emerald-700 font-mono">
                        {req.financialVoucherNumber} · {formatLocaleNumber(req.attachedCashAmount || 0)}
                      </div>
                    )}
                    {req.transferMode === 'custody_dispatch' && (
                      <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-[#DCE6F5] text-[#002160] border border-[#B8CAE8] text-[9px] font-sans font-bold">
                        {t('صرف عهدة مباشر', 'Direct Custody Dispatch')}
                      </span>
                    )}
                    {req.transferMode === 'rep_to_rep' && (
                      <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-900 border border-indigo-200 text-[9px] font-sans font-bold">
                        {t('تحويل بين مناديب', 'Rep-to-Rep Transfer')}
                      </span>
                    )}
                    {req.linkedCustomerOrderNumber && (
                      <span className="block mt-0.5 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[9px] font-mono font-bold">
                        {t('طلب عميل:', 'Order:')} {req.linkedCustomerOrderNumber}
                      </span>
                    )}
                  </div>
                ),
              },
              {
                key: 'date',
                header: t('التاريخ', 'Date'),
                sortable: true,
                sortValue: (req) => req.date,
                exportValue: (req) => req.date,
                render: (req) => <span className="font-mono text-slate-600">{req.date}</span>,
              },
              {
                key: 'representativeName',
                header: t('المندوب المستلم', 'Receiving Rep'),
                sortable: true,
                sortValue: (req) => req.representativeName,
                exportValue: (req) => req.representativeName,
                render: (req) => (
                  <div>
                    <span className="font-bold text-slate-800">{req.representativeName}</span>
                    {req.senderRepresentativeName && (
                      <div className="text-[10px] text-slate-500">{t('المرسل:', 'From:')} {req.senderRepresentativeName}</div>
                    )}
                  </div>
                ),
              },
              {
                key: 'invoiceNumber',
                header: t('الفاتورة المرتبطة', 'Linked Invoice'),
                sortable: true,
                sortValue: (req) => req.invoiceNumber || '',
                exportValue: (req) => req.invoiceNumber || t('تحويل إداري مباشر', 'Direct Admin Transfer'),
                render: (req) => (
                  <span className="font-mono font-bold text-blue-800">
                    {req.invoiceNumber ? `${t('فاتورة:', 'Invoice:')} ${req.invoiceNumber}` : t('تحويل إداري مباشر', 'Direct Admin Transfer')}
                  </span>
                ),
              },
              {
                key: 'sourceWarehouseName',
                header: t('المستودع المصدر', 'Source Warehouse'),
                exportValue: (req) => req.sourceWarehouseName,
                render: (req) => <span className="text-slate-600">{req.sourceWarehouseName}</span>,
              },
              {
                key: 'targetWarehouseName',
                header: t('المستودع الوجهة (السيارة)', 'Target Warehouse (Van)'),
                exportValue: (req) => req.targetWarehouseName,
                render: (req) => <span className="text-slate-600">{req.targetWarehouseName}</span>,
              },
              {
                key: 'itemsCount',
                header: t('عدد الأصناف', 'Items Count'),
                align: 'center',
                sortable: true,
                sortValue: (req) => req.items.length,
                exportValue: (req) => req.items.length,
                render: (req) => <span className="font-bold text-slate-700 tabular-nums">{req.items.length} {t('أصناف', 'items')}</span>,
              },
              {
                key: 'status',
                header: t('الحالة', 'Status'),
                align: 'center',
                sortable: true,
                sortValue: (req) => req.status,
                exportValue: (req) => req.status,
                render: (req) => getItemReqStatusBadge(req.status, req.lifecycleStatus),
              },
              {
                key: 'actions',
                header: t('الإجراءات', 'Actions'),
                align: 'center',
                render: (req) => (
                  <div className="flex items-center justify-center gap-1.5 flex-wrap" onClick={(e) => e.stopPropagation()}>
                    {canPrintDoc && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handlePrintItemTransfer(req);
                        }}
                        className="p-1.5 bg-slate-100 hover:bg-slate-200 text-blue-900 rounded-lg cursor-pointer"
                        title={t('طباعة إذن التحويل', 'Print Transfer Permit')}
                      >
                        <Printer className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveItemReqDetail(req)}
                      className="px-2.5 py-1 bg-blue-50 text-blue-900 hover:bg-blue-100 rounded-lg font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>{t('فحص الأصناف', 'Inspect Items')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setLedgerTransferId(req.id);
                      }}
                      className="px-2.5 py-1 bg-[#EEF3FA] text-[#003589] hover:bg-[#DCE6F5] rounded-lg font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                      title={t('فتح دفتر أمر التحويل الموحد', 'Open unified transfer order ledger')}
                    >
                      <History className="w-3.5 h-3.5" />
                      <span>{t('دفتر التحويل', 'Ledger')}</span>
                    </button>
                    {req.status === 'pending' && (!isRepUser) && (currentUser?.role === 'admin' || hasPermission('canManageTransfers')) && (
                      <button
                        type="button"
                        onClick={() => handleExecuteItemTransfer(req)}
                        className="px-2.5 py-1 bg-[#003589] hover:bg-[#0049B0] text-white rounded-md font-bold text-[11px] cursor-pointer"
                        title={t('موافقة وصرف البضاعة من المخزن الرئيسي', 'Approve & dispatch goods from main warehouse')}
                      >
                        {t('اعتماد وصرف', 'Approve & Dispatch')}
                      </button>
                    )}
                    {req.status === 'executed' && !(isRepUser && (req.senderRepresentativeId === myRepProfile?.id || req.representativeId !== myRepProfile?.id)) && (
                      <button
                        type="button"
                        onClick={() => handleConfirmCustodyReceipt(req)}
                        className="px-2.5 py-1 bg-[#011E58] hover:bg-[#003589] text-white rounded-md font-bold text-[11px] cursor-pointer"
                        title={t('تأكيد استلام المندوب وإضافة البضاعة لعهدة السيارة', 'Confirm rep receipt and add stock to van custody')}
                      >
                        {t('تأكيد استلام المندوب', 'Confirm Rep Receipt')}
                      </button>
                    )}
                  </div>
                ),
              },
            ]}
          />
        </div>
      )}

      {/* TAB 3: Representatives Directory & Custody Balances */}
      {activeTab === 'reps-list' && (
        <UnifiedDataTable<Representative>
          compact
          title={t('دليل المناديب ومتابعة العهد المالية', 'Representatives Directory & Cash Custody')}
          subtitle={t('قائمة مندوبي التوزيع الميدانيين وأرصدة العهد النقدية الحالية', 'List of field distribution reps and current cash custody balances')}
          data={representatives}
          rowKey={(rep) => rep.id}
          serverEntity="representatives"
          serverSortMap={{ name: 'name', phone: 'createdAt', currentBalance: 'createdAt' }}
          defaultPageSize={30}
          onRowClick={(rep) => {
            setCustodyRepId(rep.id);
            setActiveTab('rep-custody-statement');
          }}
          searchPlaceholder={t('بحث باسم المندوب أو الهاتف أو رقم السيارة...', 'Search by rep name, phone, or vehicle #...')}
          searchFilter={(rep, q) =>
            rep.name.toLowerCase().includes(q) ||
            (rep.phone || '').includes(q) ||
            (rep.vehicleNumber || '').toLowerCase().includes(q)
          }
          exportFilename={t('دليل_المناديب', 'Representatives_Directory')}
          pdfTitle={t('دليل المناديب ومتابعة العهد المالية', 'Representatives Directory & Cash Custody')}
          emptyTitle={t('لا يوجد مناديب مسجلون حالياً', 'No representatives registered yet')}
          columns={[
            {
              key: 'name',
              header: t('اسم المندوب', 'Rep Name'),
              sortable: true,
              sortValue: (rep) => rep.name,
              exportValue: (rep) => rep.name,
              render: (rep) => <span className="font-black text-slate-900">{rep.name}</span>,
            },
            {
              key: 'phone',
              header: t('رقم الهاتف', 'Phone'),
              sortable: true,
              sortValue: (rep) => rep.phone || '',
              exportValue: (rep) => rep.phone || '-',
              render: (rep) => <span className="font-mono text-slate-600">{rep.phone || '-'}</span>,
            },
            {
              key: 'vehicleNumber',
              header: t('رقم السيارة / العهدة', 'Vehicle / Custody #'),
              sortable: true,
              sortValue: (rep) => rep.vehicleNumber || '',
              exportValue: (rep) => rep.vehicleNumber || t('سيارة التوزيع 1', 'Distribution Van 1'),
              render: (rep) => <span className="font-bold text-slate-800">{rep.vehicleNumber || t('سيارة التوزيع 1', 'Distribution Van 1')}</span>,
            },
            {
              key: 'currentBalance',
              header: t('العهدة المالية الحالية', 'Current Cash Custody'),
              align: 'center',
              sortable: true,
              sortValue: (rep) => (rep.balanceHidden || rep.currentBalance === undefined ? 0 : rep.currentBalance),
              exportValue: (rep) =>
                rep.balanceHidden || rep.currentBalance === undefined ? t('محجوب', 'Hidden') : rep.currentBalance,
              render: (rep) => (
                <span className="text-emerald-700 font-black font-mono tabular-nums">
                  {rep.balanceHidden || rep.currentBalance === undefined
                    ? t('محجوب', 'Hidden')
                    : `${formatLocaleNumber(rep.currentBalance)} ${t(settings.currency)}`}
                </span>
              ),
            },
            {
              key: 'status',
              header: t('الحالة', 'Status'),
              align: 'center',
              sortable: true,
              sortValue: (rep) => rep.status,
              exportValue: (rep) => (rep.status === 'active' ? t('نشط ميدانياً', 'Active in Field') : t('موقف', 'Suspended')),
              render: (rep) => (
                <span className={`px-2 py-0.5 rounded border text-[10px] font-bold ${
                  rep.status === 'active' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-slate-100 border-slate-200 text-slate-700'
                }`}>
                  {rep.status === 'active' ? t('نشط ميدانياً', 'Active in Field') : t('موقف', 'Suspended')}
                </span>
              ),
            },
            {
              key: 'actions',
              header: t('الإجراءات', 'Actions'),
              align: 'center',
              render: (rep) => (
                <div className="flex items-center justify-center gap-2 flex-wrap" onClick={(e) => e.stopPropagation()}>
                  {canCreateCashTransfer && (
                    <button
                      onClick={() => openNewCashTransferModal({ repId: rep.id, direction: 'rep_to_owner' })}
                      className="px-2.5 py-1 rounded-lg bg-blue-50 text-blue-900 hover:bg-blue-100 font-bold text-[11px] cursor-pointer"
                    >
                      {t('توريد نقدية', 'Deposit Cash')}
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setCustodyRepId(rep.id);
                      setActiveTab('rep-custody-statement');
                    }}
                    className="px-2.5 py-1 rounded-md bg-[#EEF3FA] text-[#011E58] hover:bg-[#DCE6F5] font-bold text-[11px] cursor-pointer"
                  >
                    {t('كشف العهدة', 'Custody Statement')}
                  </button>
                  {canManageRepsPerm && (
                    <button
                      onClick={() => {
                        setEditingRep(rep);
                        setRepName(rep.name);
                        setRepPhone(rep.phone);
                        setRepVehicle(rep.vehicleNumber || '');
                        setRepOpening(rep.openingBalance ?? 0);
                        setIsAddRepModalOpen(true);
                      }}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                      title={t('تعديل بيانات المندوب', 'Edit Representative')}
                    >
                      <Edit className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ),
            },
          ]}
        />
      )}

      {activeTab === 'unified-statement' && (
        <UnifiedRepStatementView isRepMode={isRepUser} initialRepId={custodyRepId} />
      )}

      {(activeTab === 'custody-returns' || (embeddedMode && activeTab === 'rep-custody-statement')) && <RepCustodyReturnRequestsPanel />}

      {/* TAB 4: Rep Custody & Account Statement */}
      {activeTab === 'rep-custody-statement' && (
        <div className="space-y-3">
          {/* Controls Strip */}
          <div className="bg-white dark:bg-[#0D1A32] p-1.5 rounded-lg border border-slate-200 dark:border-[#233961] shadow-xs text-xs">
            <div className="awlad-filter-row justify-between" data-testid="rep-custody-filter-row">
              <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
                <label className="inline-flex items-center gap-1.5 h-7 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] flex-1 min-w-[160px]">
                  <span className="text-[10px] font-bold text-slate-500 dark:text-[#9CB0D4] shrink-0">{t('المندوب:', 'Rep:')}</span>
                  <select
                    aria-label={t('المندوب', 'Representative')}
                    value={custodyRepId}
                    disabled={isRepUser}
                    onChange={(e) => setCustodyRepId(e.target.value)}
                    className="bg-transparent font-bold text-[11px] w-full min-w-0 outline-hidden text-slate-800 dark:text-[#EEF4FC]"
                  >
                    {!isRepUser && <option value="">{t('-- اختر المندوب --', '-- Select Rep --')}</option>}
                    {representatives.map((r) => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                  </select>
                </label>
                <label className="inline-flex items-center gap-0.5 h-7 px-1.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] shrink-0">
                  <span className="text-[10px] font-bold text-slate-500 dark:text-[#9CB0D4]">{t('من:', 'From:')}</span>
                  <input
                    type="date"
                    aria-label={t('من تاريخ', 'From date')}
                    value={custodyDateFrom}
                    onChange={(e) => setCustodyDateFrom(e.target.value)}
                    className="bg-transparent font-mono text-[11px] w-[98px] outline-hidden text-slate-800 dark:text-[#EEF4FC]"
                  />
                </label>
                <label className="inline-flex items-center gap-0.5 h-7 px-1.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] shrink-0">
                  <span className="text-[10px] font-bold text-slate-500 dark:text-[#9CB0D4]">{t('إلى:', 'To:')}</span>
                  <input
                    type="date"
                    aria-label={t('إلى تاريخ', 'To date')}
                    value={custodyDateTo}
                    onChange={(e) => setCustodyDateTo(e.target.value)}
                    className="bg-transparent font-mono text-[11px] w-[98px] outline-hidden text-slate-800 dark:text-[#EEF4FC]"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => loadCustodyStatement(custodyRepId)}
                  disabled={isCustodyLoading}
                  className="inline-flex items-center gap-1 h-7 px-2 rounded-md bg-blue-900 hover:bg-blue-950 text-white font-bold text-[11px] cursor-pointer disabled:opacity-50 shrink-0"
                >
                  <RefreshCw className={`w-3 h-3 ${isCustodyLoading ? 'animate-spin' : ''}`} />
                  <span>{t('تحديث الكشف', 'Refresh')}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                {canDeliverCustody && (
                  <button
                    type="button"
                    onClick={() => {
                      setSavedCustodyOpSnap(null);
                      setCustodyOpProductId('');
                      setCustodyOpQty('');
                      setCustodyOpCustomerId('');
                      setCustodyOpCustomerName('');
                      setCustodyOpNotes('');
                      setCustodyActionModal('deliver');
                    }}
                    className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md bg-[#003589] hover:bg-[#0049B0] text-white font-bold cursor-pointer shrink-0"
                  >
                    <PackageCheck className="w-3.5 h-3.5" />
                    <span>{t('تسليم جزئي للعميل', 'Partial Delivery')}</span>
                  </button>
                )}
                {canReturnCustody && (
                  <button
                    type="button"
                    onClick={() => {
                      setSavedCustodyOpSnap(null);
                      setCustodyOpProductId('');
                      setCustodyOpQty('');
                      setCustodyOpTargetWhId('');
                      setCustodyOpNotes('');
                      setCustodyActionModal('return');
                    }}
                    className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md bg-[#EEF3FA] hover:bg-[#DCE6F5] text-[#011E58] border border-[#B8CAE8] font-bold cursor-pointer shrink-0"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{t('إرجاع للمخزن الرئيسي', 'Return to Main Warehouse')}</span>
                  </button>
                )}
                {canAdjustCustody && (
                  <button
                    type="button"
                    onClick={() => {
                      setSavedCustodyOpSnap(null);
                      setCustodyOpProductId('');
                      setCustodyOpQty('');
                      setCustodyOpType('custody_damaged');
                      setCustodyOpNotes('');
                      setCustodyActionModal('adjust');
                    }}
                    className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md bg-slate-800 hover:bg-slate-900 text-white font-bold cursor-pointer shrink-0"
                  >
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>{t('تسوية / تالف / عجز', 'Adjust / Damaged / Shortage')}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleExportCustodyExcel}
                  disabled={!custodyStatement}
                  className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 font-bold text-slate-700 cursor-pointer disabled:opacity-50 shrink-0"
                >
                  <Download className="w-3.5 h-3.5 text-[#003589]" />
                  <span>Excel</span>
                </button>
                {canPrintDoc && (
                  <button
                    type="button"
                    onClick={handlePrintCustodyStatement}
                    disabled={!custodyStatement}
                    className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 font-bold text-slate-700 cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    <Printer className="w-3.5 h-3.5 text-[#011E58]" />
                    <span>{t('طباعة', 'Print')}</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {custodyError && (
            <div className="px-3 py-2 bg-red-50 border border-red-200 text-red-800 rounded-lg text-xs font-bold">
              {custodyError}
            </div>
          )}

          {custodyStatement && (
            <>
              {/* Financial Summary Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200 border border-slate-200 rounded-lg overflow-hidden text-xs">
                <div className="bg-white px-3 py-2">
                  <span className="text-[11px] text-slate-500 font-bold flex items-center gap-1">
                    <Wallet className="w-3.5 h-3.5 text-[#003589]" /> {t('رصيد العهدة النقدية الحالية', 'Current Cash Custody Balance')}
                  </span>
                  <p className="text-base font-black text-[#011E58] font-mono tabular-nums mt-0.5">
                    {formatLocaleNumber(custodyStatement.financialSummary.currentCashCustodyBalance)} {t(settings.currency)}
                  </p>
                </div>
                <div className="bg-white px-3 py-2">
                  <span className="text-[11px] text-slate-500 font-bold">{t('إجمالي مبيعات المندوب', 'Total Rep Sales')}</span>
                  <p className="text-base font-black text-slate-900 font-mono tabular-nums mt-0.5">
                    {formatLocaleNumber(custodyStatement.financialSummary.totalSalesAmount)} {t(settings.currency)}
                  </p>
                </div>
                <div className="bg-white px-3 py-2">
                  <span className="text-[11px] text-emerald-700 font-bold">{t('المحصّل من الفواتير', 'Collected from Invoices')}</span>
                  <p className="text-base font-black text-emerald-700 font-mono tabular-nums mt-0.5">
                    {formatLocaleNumber(custodyStatement.financialSummary.totalSalesPaidAmount)} {t(settings.currency)}
                  </p>
                </div>
                <div className="bg-white px-3 py-2">
                  <span className="text-[11px] text-amber-700 font-bold">{t('المتبقي بالآجل عند العملاء', 'Credit Due from Customers')}</span>
                  <p className="text-base font-black text-amber-800 font-mono tabular-nums mt-0.5">
                    {formatLocaleNumber(custodyStatement.financialSummary.totalSalesRemainingAmount)} {t(settings.currency)}
                  </p>
                </div>
              </div>

              {/* Item Custody Totals Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2 bg-[#011E58] text-white p-2.5 rounded-lg text-center text-[11px] tabular-nums">
                <div>
                  <span className="text-[#B8CAE8] block">{t('المستلم فعلياً', 'Physically Received')}</span>
                  <strong className="text-xs font-mono">{formatLocaleNumber(custodyStatement.totals.totalReceivedQty)}</strong>
                </div>
                <div>
                  <span className="text-amber-300 block">{t('بانتظار الاستلام', 'Pending Receipt')}</span>
                  <strong className="text-xs font-mono">{formatLocaleNumber(custodyStatement.totals.totalPendingReceiveQty)}</strong>
                </div>
                <div>
                  <span className="text-emerald-300 block">{t('مسلم للعملاء', 'Delivered to Customers')}</span>
                  <strong className="text-xs font-mono">{formatLocaleNumber(custodyStatement.totals.totalDeliveredQty)}</strong>
                </div>
                <div>
                  <span className="text-[#DCE6F5] block">{t('مرتجع للمخزن', 'Returned to Warehouse')}</span>
                  <strong className="text-xs font-mono">{formatLocaleNumber(custodyStatement.totals.totalReturnedQty)}</strong>
                </div>
                <div>
                  <span className="text-rose-300 block">{t('تسويات / تالف', 'Adjustments / Damaged')}</span>
                  <strong className="text-xs font-mono">{formatLocaleNumber(custodyStatement.totals.totalReductionsQty)}</strong>
                </div>
                <div>
                  <span className="text-[#B8CAE8] block">{t('المتبقي بالعهدة', 'Remaining Custody')}</span>
                  <strong className="text-xs font-mono text-white">{formatLocaleNumber(custodyStatement.totals.totalRemainingCustodyQty)}</strong>
                </div>
                <div>
                  <span className="text-[#DCE6F5] block">{t('رصيد السيارة الفعلي', 'Actual Van Stock')}</span>
                  <strong className="text-xs font-mono">{formatLocaleNumber(custodyStatement.totals.totalVanPhysicalQty)}</strong>
                </div>
                <div>
                  <span className="text-emerald-200 block">{t('قيمة العهدة بالتكلفة', 'Custody Cost Value')}</span>
                  <strong className="text-xs font-mono">{formatLocaleNumber(custodyStatement.totals.totalCustodyCostValue)}</strong>
                </div>
              </div>

              {/* Items Summary Table */}
              <UnifiedDataTable
                compact
                title={t('ملخص الأصناف في عهدة المندوب', 'Summary of Items in Rep Custody')}
                subtitle={t('المتبقي = المستلم − المسلم للعملاء − المرتجع − التسويات', 'Remaining = Received − Delivered − Returned − Adjustments')}
                data={custodyStatement.itemsSummary}
                rowKey={(it) => it.productId}
                searchPlaceholder={t('بحث باسم الصنف أو الكود...', 'Search by item name or code...')}
                searchFilter={(it, q) =>
                  it.productName.toLowerCase().includes(q) || (it.productCode || '').toLowerCase().includes(q)
                }
                exportFilename={t('ملخص_أصناف_عهدة_المندوب', 'Rep_Custody_Items_Summary')}
                pdfTitle={t('ملخص الأصناف في عهدة المندوب', 'Summary of Items in Rep Custody')}
                emptyTitle={t('لا توجد حركات أصناف مسجلة لهذا المندوب في الفترة المحددة', 'No item movements recorded for this rep in the selected period')}
                columns={[
                  {
                    key: 'productName',
                    header: t('الصنف', 'Item'),
                    sortable: true,
                    sortValue: (it) => it.productName,
                    exportValue: (it) => it.productName,
                    render: (it) => (
                      <div>
                        <div className="font-bold text-slate-900">{it.productName}</div>
                        <div className="text-[10px] font-mono text-slate-400">{it.productCode}</div>
                      </div>
                    ),
                  },
                  { key: 'baseUnit', header: t('الوحدة', 'Unit'), align: 'center', exportValue: (it) => it.baseUnit, render: (it) => t(it.baseUnit) },
                  {
                    key: 'receivedQty',
                    header: t('مستلم', 'Received'),
                    align: 'center',
                    sortable: true,
                    sortValue: (it) => it.receivedQty,
                    exportValue: (it) => it.receivedQty,
                    render: (it) => <span className="font-mono font-bold text-blue-900 tabular-nums">{formatLocaleNumber(it.receivedQty)}</span>,
                  },
                  {
                    key: 'pendingReceiveQty',
                    header: t('معلّق (قيد الاستلام)', 'Pending Receipt'),
                    align: 'center',
                    exportValue: (it) => it.pendingReceiveQty,
                    render: (it) => <span className="font-mono text-amber-700 tabular-nums">{formatLocaleNumber(it.pendingReceiveQty)}</span>,
                  },
                  {
                    key: 'deliveredToCustomersQty',
                    header: t('مسلم للعملاء', 'Delivered'),
                    align: 'center',
                    exportValue: (it) => it.deliveredToCustomersQty,
                    render: (it) => <span className="font-mono font-bold text-emerald-700 tabular-nums">{formatLocaleNumber(it.deliveredToCustomersQty)}</span>,
                  },
                  {
                    key: 'invoicedSoldQty',
                    header: t('مفوتر', 'Invoiced'),
                    align: 'center',
                    exportValue: (it) => it.invoicedSoldQty,
                    render: (it) => <span className="font-mono text-slate-700 tabular-nums">{formatLocaleNumber(it.invoicedSoldQty)}</span>,
                  },
                  {
                    key: 'returnedToWarehouseQty',
                    header: t('مرتجع للمخزن', 'Returned'),
                    align: 'center',
                    exportValue: (it) => it.returnedToWarehouseQty,
                    render: (it) => <span className="font-mono text-[#003589] tabular-nums">{formatLocaleNumber(it.returnedToWarehouseQty)}</span>,
                  },
                  {
                    key: 'approvedReductionsQty',
                    header: t('تالف/عجز/تسوية', 'Damaged/Short/Adj'),
                    align: 'center',
                    exportValue: (it) => it.approvedReductionsQty,
                    render: (it) => <span className="font-mono text-rose-700 tabular-nums">{formatLocaleNumber(it.approvedReductionsQty)}</span>,
                  },
                  {
                    key: 'remainingCustodyQty',
                    header: t('المتبقي بالعهدة', 'Remaining Custody'),
                    align: 'center',
                    sortable: true,
                    sortValue: (it) => it.remainingCustodyQty,
                    exportValue: (it) => it.remainingCustodyQty,
                    cellClassName: 'bg-blue-50/60',
                    render: (it) => <span className="font-mono font-black text-blue-950 tabular-nums">{formatLocaleNumber(it.remainingCustodyQty)}</span>,
                  },
                  {
                    key: 'vanPhysicalStockQty',
                    header: t('رصيد السيارة', 'Van Stock'),
                    align: 'center',
                    exportValue: (it) => it.vanPhysicalStockQty,
                    render: (it) => <span className="font-mono font-bold text-slate-800 tabular-nums">{formatLocaleNumber(it.vanPhysicalStockQty)}</span>,
                  },
                  {
                    key: 'custodyValueAtCost',
                    header: t('القيمة بالتكلفة', 'Value at Cost'),
                    align: 'center',
                    sortable: true,
                    sortValue: (it) => it.custodyValueAtCost,
                    exportValue: (it) => it.custodyValueAtCost,
                    render: (it) => (
                      <span className="font-mono font-bold text-slate-900 tabular-nums">
                        {formatLocaleNumber(it.custodyValueAtCost)} {t(settings.currency)}
                      </span>
                    ),
                  },
                ]}
              />

              {/* Chronological Custody Ledger Table */}
              <UnifiedDataTable
                compact
                title={`${t('سجل حركات العهدة التفصيلي', 'Detailed Custody Movements Ledger')} (${custodyStatement.ledger.length})`}
                data={custodyStatement.ledger}
                rowKey={(row) => row.id}
                searchPlaceholder={t('بحث برقم المستند أو الصنف أو العميل...', 'Search by document #, item, or customer...')}
                searchFilter={(row, q) =>
                  (row.docNumber || '').toLowerCase().includes(q) ||
                  (row.productName || '').toLowerCase().includes(q) ||
                  (row.customerName || '').toLowerCase().includes(q)
                }
                exportFilename={t('سجل_حركات_عهدة_المندوب', 'Rep_Custody_Ledger')}
                pdfTitle={t('سجل حركات عهدة المندوب التفصيلي', 'Detailed Rep Custody Ledger')}
                emptyTitle={t('لا توجد حركات مسجلة في دفتر العهدة', 'No movements recorded in custody ledger')}
                columns={[
                  { key: 'date', header: t('التاريخ', 'Date'), sortable: true, sortValue: (r) => r.date, exportValue: (r) => r.date, render: (r) => <span className="font-mono text-slate-600">{r.date}</span> },
                  { key: 'docType', header: t('نوع الحركة', 'Type'), exportValue: (r) => r.docType, render: (r) => <span className="font-bold text-slate-800">{t(r.docType)}</span> },
                  { key: 'docNumber', header: t('رقم المستند', 'Document #'), exportValue: (r) => r.docNumber, render: (r) => <span className="font-mono text-blue-900 font-bold">{r.docNumber}</span> },
                  { key: 'productName', header: t('الصنف', 'Item'), exportValue: (r) => r.productName, render: (r) => <span className="font-bold">{r.productName}</span> },
                  { key: 'customerName', header: t('العميل / الجهة', 'Customer / Party'), exportValue: (r) => r.customerName || '-', render: (r) => <span className="text-slate-600">{r.customerName || '-'}</span> },
                  {
                    key: 'quantityIn',
                    header: t('وارد للعهدة (+)', 'In (+)'),
                    align: 'center',
                    exportValue: (r) => r.quantityIn,
                    render: (r) => <span className="font-mono font-bold text-emerald-700 tabular-nums">{r.quantityIn > 0 ? `+${formatLocaleNumber(r.quantityIn)}` : '-'}</span>,
                  },
                  {
                    key: 'quantityOut',
                    header: t('صادر من العهدة (-)', 'Out (-)'),
                    align: 'center',
                    exportValue: (r) => r.quantityOut,
                    render: (r) => <span className="font-mono font-bold text-rose-700 tabular-nums">{r.quantityOut > 0 ? `-${formatLocaleNumber(r.quantityOut)}` : '-'}</span>,
                  },
                  { key: 'notes', header: t('ملاحظات', 'Notes'), exportValue: (r) => r.notes || '-', render: (r) => <span className="text-slate-500">{r.notes || '-'}</span> },
                ]}
              />
            </>
          )}
        </div>
      )}

      {/* New Cash Transfer Modal */}
      {isNewCashModalOpen && (
        <Modal
          isOpen={isNewCashModalOpen}
          onClose={() => !isSubmitting && setIsNewCashModalOpen(false)}
          title={t('طلب تحويل مالي (توريد تحصيلات أو صرف عهدة)', 'Cash Transfer Request (Collections Deposit or Custody Issue)')}
          footer={
            <DocumentActionFooter
              isSaving={isSubmitting}
              canSave={canCreateCashTransfer}
              saveDisabled={Boolean(savedCashTransferSnap) || Number(amount || 0) <= 0}
              saveDisabledReason={
                !canCreateCashTransfer
                  ? t('لا تملك صلاحية إنشاء تحويلات مالية', 'Missing cash transfer permission')
                  : savedCashTransferSnap
                  ? t('تم حفظ التحويل بالفعل — اضغط طباعة أو ابدأ تحويلاً جديداً', 'Transfer already saved — print or start a new one')
                  : Number(amount || 0) <= 0
                  ? t('أدخل مبلغاً أكبر من صفر', 'Enter an amount greater than zero')
                  : undefined
              }
              canPrint={canPrintDoc}
              savedDoc={savedCashTransferSnap?.meta || null}
              printDisabledReason={
                !canPrintDoc
                  ? t('لا تملك صلاحية الطباعة', 'Missing print permission')
                  : t('احفظ طلب التحويل أولاً لتفعيل الطباعة', 'Save cash transfer first to enable print')
              }
              onSave={() => { void submitCashTransfer(); }}
              onPrint={() => {
                if (!savedCashTransferSnap || !canPrintDoc) return;
                setPrintData(savedCashTransferSnap.printData);
                setIsPrintModalOpen(true);
              }}
              onNewDocument={canCreateCashTransfer ? () => openNewCashTransferModal() : undefined}
              newDocumentLabel={t('تحويل جديد', 'New Transfer')}
              onCancel={() => setIsNewCashModalOpen(false)}
            />
          }
        >
          <form id="cash-transfer-form" onSubmit={handleSubmitCashTransfer} className="space-y-3 text-xs">
            {error && (
              <div className="px-3 py-2 bg-red-50 text-red-700 rounded-lg flex items-center gap-2 border border-red-200">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <fieldset disabled={Boolean(savedCashTransferSnap) || isSubmitting} className="space-y-3">
              <div>
                <label className="block font-bold mb-1">{t('اتجاه التحويل:', 'Transfer Direction:')}</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setDirection('rep_to_owner')}
                    className={`h-8 px-2.5 rounded-md border text-center font-bold cursor-pointer transition-all ${
                      direction === 'rep_to_owner' ? 'bg-[#003589] text-white border-[#003589]' : 'bg-slate-50 text-slate-700 border-slate-300'
                    }`}
                  >
                    {t('من مندوب إلى الفرع', 'Rep to Branch')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDirection('owner_to_rep')}
                    className={`h-8 px-2.5 rounded-md border text-center font-bold cursor-pointer transition-all ${
                      direction === 'owner_to_rep' ? 'bg-[#011E58] text-white border-[#011E58]' : 'bg-slate-50 text-slate-700 border-slate-300'
                    }`}
                  >
                    {t('من الفرع إلى مندوب', 'Branch to Rep')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDirection('rep_to_rep');
                      if (isRepUser && myRepProfile?.id) {
                        setSenderRepId(myRepProfile.id);
                      }
                    }}
                    className={`h-8 px-2.5 rounded-md border text-center font-bold cursor-pointer transition-all ${
                      direction === 'rep_to_rep' ? 'bg-[#003589] text-white border-[#003589]' : 'bg-slate-50 text-slate-700 border-slate-300'
                    }`}
                  >
                    {t('من مندوب إلى مندوب', 'Rep to Rep')}
                  </button>
                </div>
              </div>

              {direction === 'rep_to_rep' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block font-bold mb-1">{t('المندوب المرسل:', 'Sending Representative:')}</label>
                    <select
                      disabled={Boolean(savedCashTransferSnap) || isSubmitting || (isRepUser && Boolean(myRepProfile))}
                      value={isRepUser && myRepProfile ? myRepProfile.id : senderRepId}
                      onChange={(e) => setSenderRepId(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white disabled:bg-slate-100"
                    >
                      <option value="">{t('-- اختر المندوب المرسل --', '-- Select Sending Rep --')}</option>
                      {allRepOptions.map(r => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-bold mb-1">{t('المندوب المستلم:', 'Receiving Representative:')}</label>
                    <select
                      value={selectedRepId}
                      onChange={(e) => setSelectedRepId(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                    >
                      <option value="">{t('-- اختر المندوب المستلم --', '-- Select Receiving Rep --')}</option>
                      {allRepOptions
                        .filter(r => r.id !== (isRepUser && myRepProfile ? myRepProfile.id : senderRepId))
                        .map(r => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                    </select>
                  </div>
                </div>
              ) : (
              <div>
                <label className="block font-bold mb-1">{t('المندوب المعني:', 'Representative:')}</label>
                <select
                  value={selectedRepId}
                  onChange={(e) => setSelectedRepId(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                >
                  <option value="">{t('-- اختر المندوب --', '-- Select Representative --')}</option>
                  {allRepOptions.map(r => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({t('رصيد عهدته:', 'Custody balance:')} {r.balanceHidden || r.currentBalance === undefined ? t('محجوب', 'Hidden') : `${formatLocaleNumber(r.currentBalance)} ${t(settings.currency)}`})
                    </option>
                  ))}
                </select>
              </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className={direction === 'rep_to_rep' ? 'sm:col-span-2' : ''}>
                  <label className="block font-bold mb-1">{t('المبلغ المحول', 'Transferred Amount')} ({t(settings.currency)}):</label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={amount}
                    onChange={(e) => setAmount(e.target.value === '' ? '' : parseFloat(e.target.value) || 0)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 font-bold text-sm"
                  />
                </div>

                {direction !== 'rep_to_rep' && (
                <div>
                  <label className="block font-bold mb-1">{t('الخزينة المتأثرة للفرع:', 'Affected Branch Cashbox:')}</label>
                  <select
                    value={selectedCashboxId}
                    onChange={(e) => setSelectedCashboxId(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                  >
                    <option value="">{t('-- اختر الخزينة --', '-- Select Cashbox --')}</option>
                    {cashboxes.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.balanceHidden ? `${c.name} (${t('رصيد محجوب', 'Hidden balance')})` : `${c.name} (${formatLocaleNumber(c.currentBalance ?? 0)} ${t(settings.currency)})`}
                      </option>
                    ))}
                  </select>
                </div>
                )}
              </div>

              <div>
                <label className="block font-bold mb-1">{t('ملاحظات التحويل:', 'Transfer Notes:')}</label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300"
                />
              </div>
            </fieldset>
          </form>
        </Modal>
      )}

      {/* New Item Transfer Request Modal (Classic Stacked Form & Table) */}
      {isNewItemReqModalOpen && (
        <Modal
          isOpen={isNewItemReqModalOpen}
          onClose={() => !isSubmittingItemReq && setIsNewItemReqModalOpen(false)}
          title={t('تحويل بضائع من الإدارة إلى المندوب / طلب تحويل مخزني', 'Goods Transfer from Management to Rep / Stock Transfer')}
          maxWidth="4xl"
          footer={
            <DocumentActionFooter
              isSaving={isSubmittingItemReq}
              canSave={canCreateItemTransfer}
              saveDisabled={Boolean(savedItemReqSnap) || selectedItemsForReq.length === 0}
              saveDisabledReason={
                !canCreateItemTransfer
                  ? t('لا تملك صلاحية إنشاء تحويلات أصناف', 'Missing item transfer permission')
                  : savedItemReqSnap
                  ? t('تم حفظ طلب التحويل بالفعل — اضغط طباعة أو ابدأ طلباً جديداً', 'Transfer already saved — print or start a new one')
                  : selectedItemsForReq.length === 0
                  ? t('أضف صنفاً واحداً على الأقل أولاً', 'Add at least one item first')
                  : undefined
              }
              saveLabel={
                itemReqTransferMode === 'rep_to_rep'
                  ? t('حفظ وشحن التحويل', 'Save & Dispatch Transfer')
                  : itemReqTransferMode === 'custody_dispatch' && itemReqAutoDispatch
                  ? t('حفظ وصرف العهدة', 'Save & Dispatch Custody')
                  : t('حفظ طلب التحويل', 'Save Transfer Request')
              }
              canPrint={canPrintDoc}
              savedDoc={savedItemReqSnap?.meta || null}
              printDisabledReason={
                !canPrintDoc
                  ? t('لا تملك صلاحية الطباعة', 'Missing print permission')
                  : t('احفظ طلب التحويل أولاً لتفعيل الطباعة', 'Save item transfer first to enable print')
              }
              onSave={() => { void submitItemTransferRequest(); }}
              onPrint={() => {
                if (!savedItemReqSnap || !canPrintDoc) return;
                setPrintData(savedItemReqSnap.printData);
                setIsPrintModalOpen(true);
              }}
              onNewDocument={canCreateItemTransfer ? openNewItemReqModal : undefined}
              newDocumentLabel={t('طلب تحويل جديد', 'New Transfer Request')}
              onCancel={() => setIsNewItemReqModalOpen(false)}
            />
          }
        >
          <form
            id="item-transfer-request-form"
            data-document-hotkey-scope="true"
            onSubmit={handleSubmitItemTransferRequest}
            onKeyDown={(e) =>
              handleDocumentKeyDown(e, {
                onFocusProductSearch: () => repProdSearchRef.current?.focus(),
              })
            }
            className="space-y-2.5 text-xs"
          >
            {itemReqError && (
              <div className="p-2 bg-red-50 border border-red-200 text-red-700 rounded-md font-bold flex items-center gap-1.5">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{itemReqError}</span>
              </div>
            )}
            <fieldset disabled={Boolean(savedItemReqSnap) || isSubmittingItemReq} className="space-y-2.5">

            {/* Transfer Mode & Header Grid */}
            <div className="bg-slate-50 p-2.5 rounded-lg border border-slate-200 space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-0.5">{t('نوع الإذن / المسار:', 'Request Type / Flow:')}</label>
                  <div className="grid grid-cols-3 gap-1">
                    <button
                      type="button"
                      onClick={() => setItemReqTransferMode('transfer')}
                      className={`h-8 px-1 rounded border text-[11px] font-bold cursor-pointer ${
                        itemReqTransferMode === 'transfer' ? 'bg-[#011E58] text-white border-[#011E58]' : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      {t('تحويل عادي', 'Standard')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setItemReqTransferMode('custody_dispatch')}
                      className={`h-8 px-1 rounded border text-[11px] font-bold cursor-pointer ${
                        itemReqTransferMode === 'custody_dispatch' ? 'bg-[#003589] text-white border-[#003589]' : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      {t('صرف عهدة', 'Custody')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setItemReqTransferMode('rep_to_rep');
                        if (isRepUser && myRepProfile?.id) {
                          setItemReqSenderRepId(myRepProfile.id);
                        }
                      }}
                      className={`h-8 px-1 rounded border text-[11px] font-bold cursor-pointer ${
                        itemReqTransferMode === 'rep_to_rep' ? 'bg-[#003589] text-white border-[#003589]' : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      {t('بين مناديب', 'Rep to Rep')}
                    </button>
                  </div>
                </div>

                {itemReqTransferMode === 'rep_to_rep' && (
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-0.5">{t('المندوب المرسل:', 'Sending Rep:')}</label>
                    <select
                      disabled={isRepUser && Boolean(myRepProfile)}
                      value={isRepUser && myRepProfile ? myRepProfile.id : itemReqSenderRepId}
                      onChange={(e) => setItemReqSenderRepId(e.target.value)}
                      className="w-full h-8 px-2 rounded-md border border-slate-300 bg-white font-bold text-xs disabled:bg-slate-100"
                    >
                      <option value="">{t('-- اختر المندوب المرسل --', '-- Select Sending Rep --')}</option>
                      {allRepOptions.map(r => (
                        <option key={r.id} value={r.id}>{r.name}</option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-0.5">{t('المندوب المستلم:', 'Receiving Rep:')}</label>
                  <select
                    value={itemReqRepId}
                    onChange={(e) => setItemReqRepId(e.target.value)}
                    className="w-full h-8 px-2 rounded-md border border-slate-300 bg-white font-bold text-xs"
                  >
                    <option value="">{t('-- اختر المندوب المستلم --', '-- Select Receiving Rep --')}</option>
                    {(itemReqTransferMode === 'rep_to_rep'
                      ? allRepOptions.filter(r => r.id !== (isRepUser && myRepProfile ? myRepProfile.id : itemReqSenderRepId))
                      : allRepOptions
                    ).map(r => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-0.5">{t('تاريخ التحويل:', 'Transfer Date:')}</label>
                  <input
                    type="date"
                    value={itemReqDate}
                    onChange={(e) => setItemReqDate(e.target.value)}
                    className="w-full h-8 px-2 rounded-md border border-slate-300 bg-white font-mono font-bold text-xs"
                  />
                </div>
              </div>

              {itemReqTransferMode === 'custody_dispatch' && (
                <label className="flex items-center gap-1.5 text-xs font-bold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={itemReqAutoDispatch}
                    onChange={(e) => setItemReqAutoDispatch(e.target.checked)}
                    className="w-3.5 h-3.5 accent-[#003589]"
                  />
                  <span>{t('صرف فوري من المخزن بانتظار تأكيد استلام المندوب', 'Dispatch immediately awaiting rep receipt')}</span>
                </label>
              )}

              {itemReqTransferMode !== 'rep_to_rep' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-0.5">{t('المستودع المصدر:', 'Source WH:')}</label>
                    <select
                      value={itemReqSourceWhId}
                      onChange={(e) => setItemReqSourceWhId(e.target.value)}
                      className="w-full h-8 px-2 rounded-md border border-slate-300 bg-white text-xs font-bold"
                    >
                      <option value="">{t('-- اختر المستودع المصدر --', '-- Select Source WH --')}</option>
                      {warehouses.map(w => (
                        <option key={w.id} value={w.id}>{t(w.name)}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-0.5">{t('مستودع الوجهة:', 'Target WH:')}</label>
                    <select
                      value={itemReqTargetWhId}
                      onChange={(e) => setItemReqTargetWhId(e.target.value)}
                      className="w-full h-8 px-2 rounded-md border border-slate-300 bg-white text-xs font-bold"
                    >
                      <option value="">{t('-- اختر مستودع الوجهة --', '-- Select Target WH --')}</option>
                      {warehouses.map(w => (
                        <option key={w.id} value={w.id}>{t(w.name)}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-0.5">{t('الفاتورة المرتبطة (اختياري):', 'Linked Invoice (optional):')}</label>
                    <select
                      value={itemReqInvoiceId}
                      onChange={(e) => setItemReqInvoiceId(e.target.value)}
                      className="w-full h-8 px-2 rounded-md border border-slate-300 bg-white text-xs font-bold"
                    >
                      <option value="">{t('-- بدون ربط بفاتورة --', '-- No Linked Invoice --')}</option>
                      {invoices.filter(i => i.type === 'sales').map(inv => (
                        <option key={inv.id} value={inv.id}>
                          {inv.invoiceNumber} - {inv.customerName} ({formatLocaleNumber(inv.grandTotal)})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>

            {/* Classic Add Item Bar */}
            <div className="bg-blue-50/60 p-2.5 rounded-lg border border-blue-200 space-y-2">
              <LinkedGroupCategoryFilter
                productGroups={productGroups}
                categories={categories}
                selectedGroupId={itemReqGroupFilter}
                selectedCategoryId={itemReqCatFilter}
                groupTriggerRef={itemReqGroupTriggerRef}
                categoryTriggerRef={itemReqCategoryTriggerRef}
                allowAll={false}
                minSearchChars={1}
                autoAdvanceOnSelect
                onCategoryAfterSelect={() => window.setTimeout(() => repProdSearchRef.current?.focus(), 20)}
                onFilterChange={(nextGroupId, nextCategoryId) => {
                  setItemReqGroupFilter(nextGroupId);
                  setItemReqCatFilter(nextCategoryId);
                  const { clearSelectedProduct } = resolveGroupCategoryCascade(
                    products,
                    productGroups,
                    categories,
                    nextGroupId,
                    nextCategoryId,
                    tempProdId
                  );
                  if (clearSelectedProduct) {
                    setTempProdId('');
                    setTempUnitName('');
                    setTempQty('');
                  }
                }}
                compact
              />
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                <div className="sm:col-span-4">
                  <label className="block text-[11px] font-bold text-slate-700 mb-0.5">{t('باركود سريع:', 'Quick Barcode:')}</label>
                  <div className="relative flex items-center">
                    <Barcode className="w-3.5 h-3.5 text-slate-400 absolute start-2 pointer-events-none" />
                    <input
                      type="text"
                      value={itemReqBarcodeInput}
                      onChange={(e) => setItemReqBarcodeInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleItemReqBarcodeSubmit(e);
                        }
                      }}
                      placeholder={t('امسح الباركود واضغط Enter...', 'Scan barcode & press Enter...')}
                      className="w-full h-8 ps-7 pe-2 bg-white border border-slate-300 rounded-md text-xs font-mono"
                    />
                  </div>
                </div>
                <div className="sm:col-span-4">
                  <label className="block text-[11px] font-bold text-slate-700 mb-0.5">{t('اختيار الصنف:', 'Select Item:')}</label>
                  <ProductSearchSelect
                    inputRef={repProdSearchRef}
                    products={filteredRepTransferProducts}
                    warehouses={warehouses}
                    warehouseId={itemReqSourceWhId}
                    selectedProductId={tempProdId}
                    priceMode={isRepUser ? 'selling' : 'purchase'}
                    currency={settings.currency}
                    minSearchChars={1}
                    placeholder={t('ابحث باسم الصنف أو الكود (حرف واحد فأكثر)...', 'Search item by name or code (min 1 char)...')}
                    onSelect={(prod) => handleSelectTempReqProduct(prod.id)}
                    onAfterSelect={() => window.setTimeout(() => repProdQtyRef.current?.focus(), 20)}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-700 mb-0.5">{t('الوحدة:', 'Unit:')}</label>
                  <select
                    disabled={!activeTempReqProduct}
                    value={tempUnitName}
                    onChange={(e) => setTempUnitName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        repProdQtyRef.current?.focus();
                        repProdQtyRef.current?.select();
                      }
                    }}
                    className="w-full h-8 bg-white border border-slate-300 rounded-md px-2 text-xs font-bold disabled:bg-slate-100"
                  >
                    {tempReqUnitOptions.length === 0 ? (
                      <option value="">{t('-- الوحدة --', '-- Unit --')}</option>
                    ) : (
                      tempReqUnitOptions.map((u) => (
                        <option key={u.name} value={u.name}>{t(u.name)}</option>
                      ))
                    )}
                  </select>
                </div>
                <div className="sm:col-span-1">
                  <label className="block text-[11px] font-bold text-slate-700 mb-0.5">{t('الكمية:', 'Qty:')}</label>
                  <QuantityInput
                    inputRef={repProdQtyRef}
                    allowDecimals
                    min={0.001}
                    disabled={!activeTempReqProduct}
                    value={tempQty}
                    onChange={(val) => setTempQty(val)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        handleAddItemToReq();
                      }
                    }}
                    ariaLabel={t('كمية التحويل', 'Transfer Qty')}
                    inputClassName="w-full h-8 px-1.5 rounded-md border border-slate-300 bg-white text-center font-mono font-bold disabled:bg-slate-100"
                  />
                </div>
                <div className="sm:col-span-1">
                  <button
                    type="button"
                    disabled={!activeTempReqProduct}
                    onClick={handleAddItemToReq}
                    className="w-full h-8 rounded-md bg-[#003589] hover:bg-[#0049B0] text-white font-bold cursor-pointer disabled:opacity-50"
                  >
                    {t('+', '+')}
                  </button>
                </div>
              </div>
            </div>

            {/* Editable Transfer Items Grid */}
            <EditableItemGrid
              rows={selectedItemsForReq.map((item, idx) => ({
                rowKey: `${item.productId}-${item.unit}-${idx}`,
                productId: item.productId,
                productName: item.productName,
                barcode: item.barcode,
                unit: item.unit,
                unitFactor: item.unitFactor,
                quantity: item.requestedQty,
                unitPrice: item.referencePrice || 0,
                total: Math.round(Number(item.referencePrice || 0) * Number(item.requestedQty || 0) * 100) / 100,
                availableStock: item.availableInVanQty,
                secondaryBadge:
                  item.shortageQty > 0
                    ? `${t('عجز:', 'Shortage:')} ${formatLocaleNumber(item.shortageQty)}`
                    : undefined,
              }))}
              products={products}
              warehouses={warehouses}
              currency={settings.currency}
              priceMode="selling"
              showPriceColumns
              showStockColumn
              stockColumnLabel={t('المتاح بالوجهة', 'Available')}
              qtyColumnLabel={t('الكمية المطلوبة', 'Requested Qty')}
              allowUnitEdit
              allowQtyEdit
              allowPriceEdit
              hideCostInfo={isRepUser}
              recalcPriceOnUnitChange={false}
              onUpdateRow={(idx, patch) => {
                if (patch.quantity !== undefined && patch.unit === undefined && patch.unitPrice === undefined) {
                  handleUpdateReqRowQty(idx, patch.quantity);
                  return;
                }
                setSelectedItemsForReq((prev) =>
                  prev.map((it, i) => {
                    if (i !== idx) return it;
                    const nextUnit = patch.unit ?? it.unit;
                    const nextFactor = patch.unitFactor ?? it.unitFactor ?? 1;
                    const nextRefPrice =
                      patch.unitPrice !== undefined ? Math.max(0, Math.round(Number(patch.unitPrice || 0) * 100) / 100) : it.referencePrice;
                    const safeQty =
                      patch.quantity !== undefined ? Math.max(0.001, roundQty3(patch.quantity)) : it.requestedQty;
                    const prod = products.find((p) => p.id === it.productId);
                    const vanStock = prod ? prod.stockPerWarehouse[itemReqTargetWhId] || 0 : it.availableInVanQty;
                    const reqBase = safeQty * nextFactor;
                    return {
                      ...it,
                      unit: nextUnit,
                      unitFactor: nextFactor,
                      requestedQty: safeQty,
                      referencePrice: nextRefPrice,
                      availableInVanQty: vanStock,
                      shortageQty: Math.max(0, roundQty3(reqBase - vanStock)),
                    };
                  })
                );
              }}
              onDuplicateRow={(idx) => {
                const target = selectedItemsForReq[idx];
                if (!target) return;
                setSelectedItemsForReq((prev) => {
                  const next = [...prev];
                  next.splice(idx + 1, 0, { ...target });
                  return next;
                });
              }}
              onDeleteRow={handleRemoveItemFromReq}
              onAddNewItem={() => window.setTimeout(() => repProdSearchRef.current?.focus(), 20)}
              onGridAdvanceOut={() => window.setTimeout(() => repProdSearchRef.current?.focus(), 20)}
              onNotify={(msg) => setStatusBanner({ type: 'success', text: msg })}
              maxHeightClass="max-h-56"
              emptyStateText={t('لم يتم إضافة أصناف للتحويل بعد', 'No items added to transfer yet')}
            />

            {/* Totals & Optional Attached Cash Voucher (Admin / Non-Rep only) */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-2.5 bg-emerald-50/60 border border-emerald-200 rounded-lg">
              <div>
                <span className="block text-[10px] font-bold text-slate-600">{t('إجمالي قيمة البضاعة (مرجعي):', 'Goods Total Value (Ref):')}</span>
                <span className="font-mono font-black text-sm text-[#011E58]">
                  {formatLocaleNumber(
                    Math.round(selectedItemsForReq.reduce((s, it) => s + Number(it.referencePrice || 0) * Number(it.requestedQty || 0), 0) * 100) / 100
                  )} {t(settings.currency)}
                </span>
              </div>
              {!isRepUser && itemReqTransferMode !== 'rep_to_rep' && (
                <>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-700 mb-0.5">
                      {t('مبلغ مالي مرفق (اختياري — يُنشئ سند TVCH):', 'Attached Cash (Optional — issues TVCH):')}
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={itemReqAttachedCash}
                      onChange={(e) => setItemReqAttachedCash(e.target.value)}
                      placeholder="0.00"
                      className="w-full h-8 px-2 rounded-md border border-emerald-300 bg-white font-mono font-bold text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-700 mb-0.5">
                      {t('الخزنة المصدر للنقدية:', 'Source Cashbox:')}
                    </label>
                    <select
                      value={itemReqCashboxId || defaultDrawerCashbox?.id || ''}
                      onChange={(e) => setItemReqCashboxId(e.target.value)}
                      className="w-full h-8 px-2 rounded-md border border-emerald-300 bg-white text-xs font-bold"
                    >
                      {operationalMainCashboxes.map((cb) => (
                        <option key={cb.id} value={cb.id}>
                          {cb.balanceHidden ? cb.name : `${cb.name} (${formatLocaleNumber(cb.currentBalance ?? 0)} ${t(settings.currency)})`}
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              )}
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-0.5">{t('ملاحظات التحويل:', 'Transfer Notes:')}</label>
              <input
                type="text"
                value={itemReqNotes}
                onChange={(e) => setItemReqNotes(e.target.value)}
                className="w-full h-8 px-2 rounded-md border border-slate-300 bg-white text-xs"
              />
            </div>
            </fieldset>
          </form>
        </Modal>
      )}

      {/* Item Transfer Request Detail Modal (Approval & Execution) */}
      {activeItemReqDetail && (
        <Modal
          isOpen={!!activeItemReqDetail}
          onClose={() => setActiveItemReqDetail(null)}
          title={`${t('تفاصيل طلب تحويل أصناف رقم:', 'Item Transfer Request Details #:')} ${activeItemReqDetail.requestNumber}`}
          footer={
            <div className="flex flex-wrap justify-between items-center gap-2 text-xs">
              <div>{getItemReqStatusBadge(activeItemReqDetail.status, activeItemReqDetail.lifecycleStatus)}</div>
              <div className="flex flex-wrap items-center gap-2">
                {canPrintDoc && (
                  <button
                    type="button"
                    onClick={() => handlePrintItemTransfer(activeItemReqDetail)}
                    className="h-8 px-3 bg-white border border-slate-300 hover:bg-slate-50 text-blue-900 font-bold rounded-md flex items-center gap-1 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>{t('طباعة', 'Print')}</span>
                  </button>
                )}
                {activeItemReqDetail.status === 'pending' && !isRepUser && (currentUser?.role === 'admin' || hasPermission('canManageTransfers')) && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleRejectItemTransfer(activeItemReqDetail)}
                      className="h-8 px-3 bg-red-100 hover:bg-red-200 text-red-800 font-bold rounded-md cursor-pointer"
                    >
                      {t('رفض الطلب', 'Reject Request')}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExecuteItemTransfer(activeItemReqDetail)}
                      className="h-8 px-3.5 bg-[#003589] hover:bg-[#0049B0] text-white font-black rounded-md cursor-pointer"
                    >
                      {t('اعتماد وصرف من المخزن الرئيسي', 'Approve & Dispatch from Main Warehouse')}
                    </button>
                  </>
                )}
                {activeItemReqDetail.status === 'executed' && !(isRepUser && (activeItemReqDetail.senderRepresentativeId === myRepProfile?.id || activeItemReqDetail.representativeId !== myRepProfile?.id)) && (
                  <button
                    type="button"
                    onClick={() => handleConfirmCustodyReceipt(activeItemReqDetail)}
                    className="h-8 px-3.5 bg-[#011E58] hover:bg-[#003589] text-white font-black rounded-md cursor-pointer"
                  >
                    {t('تأكيد استلام المندوب', 'Confirm Rep Receipt')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setActiveItemReqDetail(null)}
                  className="h-8 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-md cursor-pointer"
                >
                  {t('إغلاق', 'Close')}
                </button>
              </div>
            </div>
          }
        >
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 p-2.5 bg-slate-50 rounded-lg border border-slate-200">
              <div>
                <p className="text-slate-500">{t('المندوب:', 'Representative:')} <strong className="text-slate-800">{activeItemReqDetail.representativeName}</strong></p>
                <p className="text-slate-500">{t('المستودع المصدر:', 'Source Warehouse:')} <strong className="text-slate-800">{activeItemReqDetail.sourceWarehouseName}</strong></p>
              </div>
              <div>
                <p className="text-slate-500">{t('التاريخ:', 'Date:')} <strong className="font-mono text-slate-800">{activeItemReqDetail.date}</strong></p>
                <p className="text-slate-500">{t('الفاتورة المرتبطة:', 'Linked Invoice:')} <strong className="text-blue-900">{activeItemReqDetail.invoiceNumber || t('تحويل مباشر', 'Direct Transfer')}</strong></p>
              </div>
              <div>
                <p className="text-slate-500">{t('فاتورة التحويل:', 'Goods Inv:')} <strong className="font-mono text-[#003589]">{activeItemReqDetail.goodsTransferInvoiceNumber || '-'}</strong></p>
                <p className="text-slate-500">{t('السند المالي المرفق:', 'Cash Voucher:')} <strong className="font-mono text-emerald-700">{activeItemReqDetail.financialVoucherNumber ? `${activeItemReqDetail.financialVoucherNumber} (${formatLocaleNumber(activeItemReqDetail.attachedCashAmount || 0)})` : '-'}</strong></p>
                <p className="text-slate-500">{t('قيمة البضاعة:', 'Goods Value:')} <strong className="font-mono text-[#011E58]">{formatLocaleNumber(activeItemReqDetail.goodsTotalValue || 0)} {t(settings.currency)}</strong></p>
              </div>
            </div>

            <div>
              <span className="font-bold text-slate-800 block mb-1.5">{t('الأصناف المطلوبة وحالة العجز:', 'Requested Items & Shortage Status:')}</span>
              <UnifiedDataTable
                compact
                searchable={false}
                paginated={false}
                data={activeItemReqDetail.items.map((item, idx) => ({ ...item, _idx: idx }))}
                rowKey={(item) => `${item.productId}-${item._idx}`}
                columns={[
                  { key: 'productName', header: t('الصنف', 'Item'), render: (item) => <span className="font-bold text-slate-800">{item.productName}</span> },
                  { key: 'unit', header: t('الوحدة', 'Unit'), align: 'center', render: (item) => <span className="text-slate-600">{t(item.unit)}</span> },
                  { key: 'requestedQty', header: t('الكمية المطلوبة', 'Requested Qty'), align: 'center', render: (item) => <span className="font-bold text-blue-900 tabular-nums">{formatLocaleNumber(item.requestedQty)}</span> },
                  { key: 'availableInVanQty', header: t('المتاح بالسيارة', 'Available in Van'), align: 'center', render: (item) => <span className="text-slate-600 tabular-nums">{formatLocaleNumber(item.availableInVanQty)}</span> },
                  { key: 'shortageQty', header: t('العجز', 'Shortage'), align: 'center', render: (item) => <span className="font-black text-red-600 tabular-nums">{formatLocaleNumber(item.shortageQty)}</span> },
                ]}
              />
            </div>

            {activeItemReqDetail.notes && (
              <p className="text-slate-600 italic">{t('ملاحظات:', 'Notes:')} {activeItemReqDetail.notes}</p>
            )}
          </div>
        </Modal>
      )}

      {receiptRequest && (
        <Modal
          isOpen={Boolean(receiptRequest)}
          onClose={() => !isSavingReceipt && setReceiptRequest(null)}
          title={t(`تسجيل الاستلام الفعلي — ${receiptRequest.requestNumber}`, `Record Physical Receipt — ${receiptRequest.requestNumber}`)}
          maxWidth="md"
          footer={
            <div className="flex justify-end gap-2">
              <button type="button" disabled={isSavingReceipt} onClick={() => setReceiptRequest(null)} className="h-9 px-4 rounded-lg border border-slate-300 text-slate-700 disabled:opacity-50">{t('إلغاء', 'Cancel')}</button>
              <button type="button" disabled={isSavingReceipt} onClick={() => { void submitCustodyReceipt(); }} className="h-9 px-4 rounded-lg bg-[#011E58] text-white font-bold disabled:opacity-50">{isSavingReceipt ? t('جارٍ الحفظ...', 'Saving...') : t('حفظ الاستلام الفعلي', 'Save Physical Receipt')}</button>
            </div>
          }
        >
          <div className="space-y-3 text-xs">
            <p className="text-slate-600">{t('سجّل الكمية التي وصلت فعلياً لكل صنف. الصفر يعني أن الصنف لم يصل. الفرق عن الكمية المصروفة سيُسجّل كعجز/فرق استلام، ولن يُضاف إلى عهدة السيارة.', 'Enter the quantity physically received for each item. Zero means the item did not arrive. Any difference from the dispatched quantity is recorded as a receipt discrepancy and is not added to van custody.')}</p>
            {(receiptRequest.items || []).map((item, index) => {
              const key = item.id || `${item.productId}-${index}`;
              const sentQty = Number((item as any).executedQty ?? item.approvedQty ?? item.requestedQty ?? 0);
              return (
                <div key={key} className="grid grid-cols-[minmax(0,1fr)_auto_112px] items-center gap-2 p-2 rounded-lg border border-slate-200">
                  <div className="min-w-0">
                    <div className="font-bold text-slate-800">{item.productName}</div>
                    <div className="text-slate-500">{t(item.unit)} · {t('المصروف', 'Dispatched')}: <b className="font-mono">{formatLocaleNumber(sentQty)}</b></div>
                  </div>
                  <label className="text-slate-600">{t('المستلم فعلياً', 'Actually received')}</label>
                  <input
                    type="number"
                    min="0"
                    max={sentQty}
                    step="0.001"
                    value={receiptQuantities[key] ?? ''}
                    onChange={(e) => setReceiptQuantities((prev) => ({ ...prev, [key]: e.target.value }))}
                    disabled={isSavingReceipt}
                    placeholder={t('أدخل الكمية', 'Enter qty')}
                    className="w-full h-9 px-2 rounded-lg border border-slate-300 font-mono font-bold"
                  />
                </div>
              );
            })}
            {receiptError && <div className="p-2 rounded-lg bg-red-50 border border-red-200 text-red-700">{receiptError}</div>}
          </div>
        </Modal>
      )}

      {/* Custody Operation Modal (Deliver / Return / Adjust) */}
      {custodyActionModal && (
        <Modal
          isOpen={Boolean(custodyActionModal)}
          onClose={() => !isSubmittingCustodyOp && setCustodyActionModal(null)}
          title={
            custodyActionModal === 'deliver'
              ? t('تسجيل تسليم جزئي من العهدة للعميل', 'Record Partial Custody Delivery to Customer')
              : custodyActionModal === 'return'
              ? t('تسجيل إرجاع أصناف من العهدة للمخزن الرئيسي', 'Record Custody Return to Main Warehouse')
              : t('تسوية عهدة المندوب (تالف / عجز / تسوية)', 'Adjust Rep Custody (Damaged / Shortage / Adjustment)')
          }
          maxWidth="md"
          footer={
            <DocumentActionFooter
              isSaving={isSubmittingCustodyOp}
              canSave={
                custodyActionModal === 'deliver'
                  ? canDeliverCustody
                  : custodyActionModal === 'return'
                  ? canReturnCustody
                  : canAdjustCustody
              }
              saveDisabled={Boolean(savedCustodyOpSnap) || !custodyOpProductId || Number(custodyOpQty || 0) <= 0}
              saveDisabledReason={
                savedCustodyOpSnap
                  ? t('تم حفظ حركة العهدة بالفعل — اضغط طباعة أو ابدأ حركة جديدة', 'Custody operation already saved')
                  : !custodyOpProductId || Number(custodyOpQty || 0) <= 0
                  ? t('اختر الصنف وأدخل كمية أكبر من صفر', 'Select item and enter quantity greater than zero')
                  : undefined
              }
              canPrint={canPrintDoc}
              savedDoc={savedCustodyOpSnap?.meta || null}
              printDisabledReason={
                !canPrintDoc
                  ? t('لا تملك صلاحية الطباعة', 'Missing print permission')
                  : t('احفظ حركة العهدة أولاً لتفعيل الطباعة', 'Save custody movement first to print')
              }
              onSave={() => { void submitCustodyOp(); }}
              onPrint={() => {
                if (!savedCustodyOpSnap || !canPrintDoc) return;
                setPrintData(savedCustodyOpSnap.printData);
                setIsPrintModalOpen(true);
              }}
              onNewDocument={() => {
                setSavedCustodyOpSnap(null);
                setCustodyOpProductId('');
                setCustodyOpQty('');
                setCustodyOpNotes('');
                setCustodyOpCustomerName('');
              }}
              newDocumentLabel={t('حركة عهدة جديدة', 'New Custody Entry')}
              onCancel={() => setCustodyActionModal(null)}
            />
          }
        >
          <form id="custody-op-form" onSubmit={handleSubmitCustodyOp} className="space-y-3 text-xs">
            <fieldset disabled={Boolean(savedCustodyOpSnap) || isSubmittingCustodyOp} className="space-y-3">
            <div>
              <SearchableFilterSelect
                label={t('الصنف:', 'Item:')}
                value={custodyOpProductId}
                onChange={setCustodyOpProductId}
                includeAllOption={false}
                minSearchChars={1}
                placeholder={t('-- ابحث عن الصنف --', '-- Search Item --')}
                searchPlaceholder={t('اكتب حرفاً واحداً على الأقل...', 'Type at least 1 char...')}
                options={products.map((p) => ({
                  value: p.id,
                  label: p.name,
                  subtitle: `${p.code}${p.barcode ? ` · ${p.barcode}` : ''}`,
                  searchText: `${p.name} ${p.code} ${p.barcode || ''}`,
                }))}
              />
            </div>

            {custodyActionModal === 'deliver' && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <SearchableFilterSelect
                    label={t('العميل (من الدليل):', 'Customer (Directory):')}
                    value={custodyOpCustomerId}
                    onChange={setCustodyOpCustomerId}
                    includeAllOption={false}
                    allowClear
                    minSearchChars={1}
                    placeholder={t('-- عميل نقدي / إدخال يدوي --', '-- Cash Customer / Manual --')}
                    searchPlaceholder={t('اكتب حرفاً واحداً على الأقل...', 'Type at least 1 char...')}
                    options={customers.map((c) => ({
                      value: c.id,
                      label: c.shopName || c.name,
                      subtitle: c.phone || undefined,
                      searchText: `${c.name} ${c.shopName || ''} ${c.phone || ''}`,
                    }))}
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">{t('أو اسم العميل:', 'Or Customer Name:')}</label>
                  <input
                    type="text"
                    value={custodyOpCustomerName}
                    onChange={(e) => setCustodyOpCustomerName(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300"
                  />
                </div>
              </div>
            )}

            {custodyActionModal === 'return' && (
              <div>
                <label className="block font-bold mb-1">{t('المستودع المستلم للمرتجع:', 'Receiving Warehouse for Return:')}</label>
                <select
                  required
                  value={custodyOpTargetWhId}
                  onChange={(e) => setCustodyOpTargetWhId(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold"
                >
                  <option value="">{t('-- اختر المستودع --', '-- Select Warehouse --')}</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>{w.name}</option>
                  ))}
                </select>
              </div>
            )}

            {custodyActionModal === 'adjust' && (
              <div>
                <label className="block font-bold mb-1">{t('نوع التسوية:', 'Adjustment Type:')}</label>
                <select
                  value={custodyOpType}
                  onChange={(e) => setCustodyOpType(e.target.value as any)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold"
                >
                  <option value="custody_damaged">{t('تالف عهدة', 'Damaged Custody')}</option>
                  <option value="custody_shortage">{t('عجز عهدة', 'Custody Shortage')}</option>
                  <option value="custody_adjustment">{t('تسوية إدارية للعهدة', 'Administrative Custody Adjustment')}</option>
                </select>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block font-bold mb-1">{t('الكمية:', 'Quantity:')}</label>
                <input
                  type="number"
                  required
                  min={0.001}
                  step="0.001"
                  value={custodyOpQty}
                  onChange={(e) => setCustodyOpQty(e.target.value === '' ? '' : parseFloat(e.target.value) || '')}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 font-mono font-bold"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">{t('التاريخ:', 'Date:')}</label>
                <input
                  type="date"
                  required
                  value={custodyOpDate}
                  onChange={(e) => setCustodyOpDate(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block font-bold mb-1">{t('ملاحظات / سبب:', 'Notes / Reason:')}</label>
              <input
                type="text"
                value={custodyOpNotes}
                onChange={(e) => setCustodyOpNotes(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300"
              />
            </div>
            </fieldset>
          </form>
        </Modal>
      )}

      {/* Add / Edit Representative Modal */}
      {isAddRepModalOpen && (
        <Modal
          isOpen={isAddRepModalOpen}
          onClose={() => !isSavingRep && setIsAddRepModalOpen(false)}
          title={editingRep ? t('تعديل بيانات المندوب', 'Edit Representative') : t('إضافة مندوب مبيعات جديد', 'Add New Sales Representative')}
          footer={
            <div className="flex justify-end gap-2 text-xs">
              <button
                type="button"
                disabled={isSavingRep}
                onClick={() => setIsAddRepModalOpen(false)}
                className="h-8 px-3.5 rounded-md border border-slate-300 text-slate-600 font-bold cursor-pointer disabled:opacity-50"
              >
                {t('إلغاء', 'Cancel')}
              </button>
              <button
                type="submit"
                form="rep-manage-form"
                disabled={isSavingRep}
                className="h-8 px-4 rounded-md bg-[#003589] hover:bg-[#0049B0] text-white font-black cursor-pointer disabled:opacity-50"
              >
                {isSavingRep ? t('جاري الحفظ...', 'Saving...') : editingRep ? t('حفظ التعديلات', 'Save Changes') : t('حفظ', 'Save')}
              </button>
            </div>
          }
        >
          <form id="rep-manage-form" onSubmit={handleSaveRep} className="space-y-3 text-xs">
            {repFormError && (
              <div className="px-3 py-2 bg-red-50 text-red-700 rounded-lg flex items-center gap-2 border border-red-200 font-bold">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{repFormError}</span>
              </div>
            )}
            <div>
              <label className="block font-bold mb-1">{t('اسم المندوب:', 'Representative Name:')}</label>
              <input
                type="text"
                required
                value={repName}
                onChange={(e) => setRepName(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block font-bold mb-1">{t('رقم الهاتف:', 'Phone Number:')}</label>
                <input
                  type="text"
                  required
                  dir="ltr"
                  value={repPhone}
                  onChange={(e) => setRepPhone(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 font-mono"
                />
              </div>

              <div>
                <label className="block font-bold mb-1">{t('رقم السيارة / رمز العهدة:', 'Vehicle # / Custody Code:')}</label>
                <input
                  type="text"
                  value={repVehicle}
                  onChange={(e) => setRepVehicle(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300"
                />
              </div>
            </div>

            {!editingRep && (
              <>
                <div>
                  <label className="block font-bold mb-1">{t('رصيد العهدة الافتتاحي', 'Opening Custody Balance')} ({t(settings.currency)}):</label>
                  <input
                    type="number"
                    value={repOpening}
                    onChange={(e) => setRepOpening(e.target.value === '' ? '' : parseFloat(e.target.value) || 0)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 font-mono"
                  />
                </div>

                {(currentUser?.role === 'admin' || hasPermission('canManageUsers')) && (
                  <div className="p-2.5 rounded-lg bg-[#EEF3FA] border border-[#DCE6F5] space-y-2.5">
                    <label className="flex items-start gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={createRepAccount}
                        onChange={(e) => setCreateRepAccount(e.target.checked)}
                        className="mt-0.5 w-4 h-4 rounded accent-[#003589]"
                      />
                      <div>
                        <span className="font-black text-[#011E58] block">
                          {t('إنشاء حساب دخول تلقائي بصلاحيات المندوب الافتراضية', 'Create automatic login account with default rep permissions')}
                        </span>
                        <span className="text-[11px] text-[#003589] block mt-0.5">
                          {t(
                            'يفعّل المبيعات والعملاء والتحويلات وإنشاء مسودات الشراء وإرسالها، مع إنشاء مستودع سيارة مربوط 1:1 (يمكن تعديل الصلاحيات لاحقاً من إدارة المستخدمين).',
                            'Enables sales, customers, transfers, purchase drafts & messaging, plus a 1:1 linked van warehouse (permissions can be edited later in User Management).'
                          )}
                        </span>
                      </div>
                    </label>

                    {createRepAccount && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">{t('اسم المستخدم للدخول: *', 'Login Username: *')}</label>
                          <input
                            type="text"
                            required={createRepAccount}
                            value={repUsername}
                            onChange={(e) => setRepUsername(e.target.value)}
                            dir="ltr"
                            className="w-full h-8 px-2 rounded-md border border-[#B8CAE8] bg-white font-mono"
                          />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">{t('كلمة المرور: *', 'Password: *')}</label>
                          <input
                            type="password"
                            required={createRepAccount}
                            value={repPassword}
                            onChange={(e) => setRepPassword(e.target.value)}
                            dir="ltr"
                            className="w-full h-8 px-2 rounded-md border border-[#B8CAE8] bg-white font-mono"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

          </form>
        </Modal>
      )}

      {/* Cash Transfer Audit Trail Modal */}
      {activeTransferForAudit && (
        <Modal
          isOpen={!!activeTransferForAudit}
          onClose={() => setActiveTransferForAudit(null)}
          title={`${t('سجل المراجعة والتأكيد الثنائي للتحويل:', 'Dual-Confirmation Audit Trail for Transfer:')} ${activeTransferForAudit.transferNumber}`}
          footer={
            <div className="flex justify-end gap-2 text-xs">
              {canPrintDoc && (
                <button
                  type="button"
                  onClick={() => handlePrintTransfer(activeTransferForAudit)}
                  className="h-8 px-3 bg-[#003589] hover:bg-[#0049B0] text-white font-bold rounded-md inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{t('طباعة الإيصال', 'Print Receipt')}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setActiveTransferForAudit(null)}
                className="h-8 px-3.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-md cursor-pointer"
              >
                {t('إغلاق', 'Close')}
              </button>
            </div>
          }
        >
          <div className="space-y-3 text-xs">
            <div className="p-2.5 bg-slate-50 rounded-lg border flex items-center justify-between">
              <div>
                <span className="block text-slate-500">{t('المبلغ المحول:', 'Transferred Amount:')}</span>
                <span className="text-sm font-black text-blue-950 font-mono">
                  {formatLocaleNumber(activeTransferForAudit.amount)} {t(settings.currency)}
                </span>
              </div>
              <div>{getStatusBadge(activeTransferForAudit.status)}</div>
            </div>

            <div className="space-y-2.5 relative before:absolute before:top-2 before:bottom-2 before:start-3.5 before:w-0.5 before:bg-slate-200">
              {activeTransferForAudit.auditTrail.map((log, idx) => (
                <div key={idx} className="relative flex items-start gap-2.5 ms-1">
                  <div className="w-6 h-6 rounded-full bg-blue-900 text-white flex items-center justify-center font-bold text-[10px] shrink-0 z-10">
                    {idx + 1}
                  </div>
                  <div className="flex-1 bg-white p-2.5 rounded-lg border border-slate-200 shadow-xs">
                    <div className="flex justify-between items-center mb-0.5">
                      <span className="font-bold text-slate-900">{t(log.action)}</span>
                      <span className="text-[10px] text-slate-400 font-mono">
                        {formatLocaleDateTime(log.timestamp)}
                      </span>
                    </div>
                    <div className="text-slate-600">
                      {t('بواسطة:', 'By:')} <strong className="text-blue-900">{log.user}</strong>
                    </div>
                    {log.note && (
                      <p className="mt-1 text-[11px] text-slate-500 italic">"{log.note}"</p>
                    )}
                  </div>
                </div>
              ))}
            </div>

          </div>
        </Modal>
      )}

      {/* Print Document Modal */}
      <PrintDocumentModal
        isOpen={isPrintModalOpen}
        onClose={() => setIsPrintModalOpen(false)}
        data={printData}
      />

      {confirmState && (
        <ConfirmDialog
          isOpen={confirmState.isOpen}
          onClose={() => !isConfirmBusy && setConfirmState(null)}
          onConfirm={async (val) => {
            if (isConfirmBusy) return;
            setIsConfirmBusy(true);
            try {
              await confirmState.onConfirm(val);
            } finally {
              setIsConfirmBusy(false);
            }
          }}
          isLoading={isConfirmBusy}
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel={confirmState.confirmLabel}
          variant={confirmState.variant}
          requireInput={confirmState.requireInput}
          inputLabel={confirmState.inputLabel}
          inputPlaceholder={confirmState.inputPlaceholder}
        />
      )}
      <TransferOrderLedgerModal
        isOpen={Boolean(ledgerTransferId)}
        transferId={ledgerTransferId}
        onClose={() => setLedgerTransferId(null)}
      />
    </div>
  );
};
