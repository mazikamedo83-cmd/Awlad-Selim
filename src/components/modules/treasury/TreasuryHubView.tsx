import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { InfiniteScrollSection } from '../../common/InfiniteScrollSection';
import {
  Landmark,
  ArrowLeftRight,
  Wallet,
  FileText,
  Activity,
  BarChart3,
  Plus,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Ban,
  Send,
  ShieldAlert,
  Download,
  Printer,
  Edit2,
  PauseCircle,
  PlayCircle,
  History,
  Scale,
  Search,
  Star,
  Trash2,
  Archive,
} from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { useData } from '../../../context/DataContext';
import { Modal } from '../../common/Modal';
import { exportToExcel } from '../../common/ExcelExporter';
import { PrintDocumentModal, type PrintData } from '../../common/PrintDocument';
import { TransferOrderLedgerModal } from '../representatives/TransferOrderLedgerModal';
import { UnifiedRepStatementView } from '../representatives/UnifiedRepStatementView';
import {
  treasuryApi,
  TreasuryAccount,
  TreasuryAccountSubtype,
  TreasuryTransfer,
  TreasuryTransferType,
  RepCustodyExpense,
  RepCustodySettlement,
  RepCustodyStatement,
  TreasuryLedgerMovement,
  TreasuryReportsData,
} from '../../../services/treasuryApi';

export type TreasuryHubTab =
  | 'accounts'
  | 'transfers'
  | 'custody'
  | 'statement'
  | 'movements'
  | 'reports';

interface TreasuryHubViewProps {
  initialTab?: TreasuryHubTab;
}

const SUBTYPE_LABELS: Record<TreasuryAccountSubtype, string> = {
  main_cashbox: 'خزينة رئيسية',
  sub_cashbox: 'خزينة فرعية',
  branch_cashbox: 'خزينة فرع',
  rep_cashbox: 'خزنة مندوب',
  employee_cashbox: 'خزنة موظف',
  bank: 'حساب بنكي',
  ewallet: 'محفظة إلكترونية',
  in_transit: 'سجل تاريخي موقوف',
};

const TRANSFER_TYPE_LABELS: Record<TreasuryTransferType, string> = {
  cashbox_to_cashbox: 'تحويل بين خزائن',
  cashbox_to_bank: 'خزينة ← بنك',
  bank_to_cashbox: 'بنك ← خزينة',
  custody_handover: 'تسليم عهدة لمندوب',
  custody_return: 'توريد عهدة إلى خزينة',
  rep_to_rep: 'تحويل بين مندوبين',
  branch_to_branch: 'تحويل بين فروع',
};
type RelatedDocumentPatch = {
  relatedDocType?: string;
  relatedDocId?: string;
  relatedDocNumber?: string;
};

function RelatedDocumentFields({
  relatedDocType = '',
  relatedDocId = '',
  relatedDocNumber = '',
  onChange,
}: {
  relatedDocType?: string;
  relatedDocId?: string;
  relatedDocNumber?: string;
  onChange: (patch: RelatedDocumentPatch) => void;
}) {
  return (
    <div className="rounded-xl border border-indigo-100 bg-indigo-50/60 p-3 space-y-2">
      <div className="text-xs font-black text-indigo-900">ربط بالمستند الأصلي (اختياري)</div>
      <select
        value={relatedDocType}
        onChange={(e) => onChange({ relatedDocType: e.target.value })}
        className="w-full px-3 py-2 border rounded-xl text-sm bg-white"
      >
        <option value="">بدون مستند مرتبط</option>
        <option value="sales_invoice">فاتورة مبيعات</option>
        <option value="purchase_invoice">فاتورة مشتريات</option>
        <option value="sales_return">مرتجع مبيعات</option>
        <option value="purchase_return">مرتجع مشتريات</option>
        <option value="expense_income">مصروف / إيراد</option>
        <option value="invoice_payment">سند سداد فاتورة</option>
        <option value="custody_expense">مصروف عهدة</option>
        <option value="custody_collection">تحصيل عهدة</option>
        <option value="financial_transaction">حركة خزينة</option>
        <option value="treasury_transfer">تحويل خزينة</option>
        <option value="rep_transfer">تحويل مندوب</option>
      </select>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input
          value={relatedDocId}
          onChange={(e) => onChange({ relatedDocId: e.target.value })}
          placeholder="معرف المستند الأصلي"
          className="w-full px-3 py-2 border rounded-xl text-sm font-mono bg-white"
        />
        <input
          value={relatedDocNumber}
          onChange={(e) => onChange({ relatedDocNumber: e.target.value })}
          placeholder="رقم المستند الأصلي"
          className="w-full px-3 py-2 border rounded-xl text-sm bg-white"
        />
      </div>
    </div>
  );
}


const STATUS_LABELS: Record<string, { label: string; cls: string }> = {
  draft: { label: 'مسودة', cls: 'bg-slate-100 text-slate-700' },
  pending_send: { label: 'بانتظار الإرسال', cls: 'bg-amber-100 text-amber-800' },
  sent: { label: 'مُرسَل', cls: 'bg-blue-100 text-blue-800' },
  pending_receipt: { label: 'بانتظار الاستلام', cls: 'bg-indigo-100 text-indigo-800' },
  completed: { label: 'مكتمل', cls: 'bg-emerald-100 text-emerald-800' },
  rejected: { label: 'مرفوض', cls: 'bg-rose-100 text-rose-800' },
  cancelled: { label: 'ملغى (قيد عكسي)', cls: 'bg-red-100 text-red-800' },
  pending: { label: 'قيد المراجعة', cls: 'bg-amber-100 text-amber-800' },
  approved: { label: 'معتمد', cls: 'bg-emerald-100 text-emerald-800' },
  recorded: { label: 'مسجل', cls: 'bg-slate-100 text-slate-700' },
  reviewed: { label: 'تمت المراجعة', cls: 'bg-blue-100 text-blue-800' },
  resolved: { label: 'تمت المعالجة', cls: 'bg-emerald-100 text-emerald-800' },
};

const CUSTODY_ENTRY_LABELS: Record<string, string> = {
  opening_balance: 'رصيد افتتاحي',
  handover_in: 'عهدة مستلمة',
  collection_in: 'تحصيل عميل',
  transfer_in: 'تحويل مستلم',
  deposit_out: 'توريد لخزينة',
  transfer_out: 'تحويل مرسل',
  expense_out: 'مصروف معتمد',
  settlement_in: 'تسوية داخلة',
  settlement_out: 'تسوية خارجة',
  return_out: 'مرتجع عهدة',
  reversal: 'قيد عكسي',
};

const fmtMoney = (n: number) =>
  `${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ج.م`;

const todayStr = () => new Date().toISOString().split('T')[0];

export const TreasuryHubView: React.FC<TreasuryHubViewProps> = ({ initialTab = 'accounts' }) => {
  const { currentUser } = useAuth();
  const { representatives = [], customers = [], settings, refreshData } = useData();
  const isAdmin = currentUser?.role === 'admin';
  const perms = (currentUser?.permissions || {}) as Record<string, boolean | undefined>;
  const can = useCallback(
    (key: string, fallbacks: string[] = []) => {
      if (isAdmin) return true;
      if (typeof perms[key] === 'boolean') return Boolean(perms[key]);
      return fallbacks.some((fk) => perms[fk] === true);
    },
    [isAdmin, perms]
  );

  const canCreateCashbox = can('canCreateCashbox', ['canManageCashboxes']);
  const canCreateTransfer = can('canCreateTreasuryTransfer', ['canManageCashboxes']);
  const canDeliverCustody = can('canDeliverCustody', ['canManageCashboxes', 'canManageAccounts']);
  const canReceiveCustody = can('canReceiveCustody', ['canManageCashboxes', 'canManageAccounts']);
  const canApproveTransfer = can('canApproveTreasuryTransfer', ['canManageCashboxes', 'canApprove']);
  const canConfirmReceipt = can('canConfirmTreasuryReceipt', ['canManageCashboxes', 'canReceive']);
  const canApproveExpense = can('canApproveCustodyExpense', ['canManageCashboxes', 'canApprove']);
  const canApproveSettlement = can('canApproveCustodySettlement', ['canManageCashboxes', 'canApprove']);
  const canCancelFinTx = isAdmin || perms.canCancelFinancialTx === true;
  const canViewReports = can('canViewTreasuryReports', ['canViewReports', 'canManageCashboxes']);

  const [tab, setTab] = useState<TreasuryHubTab>(initialTab);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [accounts, setAccounts] = useState<TreasuryAccount[]>([]);
  const [transfers, setTransfers] = useState<TreasuryTransfer[]>([]);
  const [expenses, setExpenses] = useState<RepCustodyExpense[]>([]);
  const [settlements, setSettlements] = useState<RepCustodySettlement[]>([]);
  const [movements, setMovements] = useState<TreasuryLedgerMovement[]>([]);
  const [reports, setReports] = useState<TreasuryReportsData | null>(null);
  const [statement, setStatement] = useState<RepCustodyStatement | null>(null);

  // Filters
  const [transferSearch, setTransferSearch] = useState('');
  const [transferStatusFilter, setTransferStatusFilter] = useState('');
  const [movementSearch, setMovementSearch] = useState('');
  const [movementCashboxId, setMovementCashboxId] = useState('');
  const [movementDateFrom, setMovementDateFrom] = useState('');
  const [movementDateTo, setMovementDateTo] = useState('');

  // Statement filters
  const [stmtRepId, setStmtRepId] = useState('');
  const [stmtDateFrom, setStmtDateFrom] = useState('');
  const [stmtDateTo, setStmtDateTo] = useState('');
  const [stmtEntryType, setStmtEntryType] = useState('');
  const [stmtInvoiceNo, setStmtInvoiceNo] = useState('');
  const [stmtTransferNo, setStmtTransferNo] = useState('');

  // Report sub-tab
  const [reportSubTab, setReportSubTab] = useState<
    'overview' | 'balances' | 'transfers' | 'open_custody' | 'custody_moves' | 'deposits' | 'bank_ops' | 'in_transit' | 'reconciliations' | 'audit'
  >('overview');

  // Accounts filter
  const [accountFilter, setAccountFilter] = useState<'all' | 'active' | 'archived' | 'company' | 'rep' | 'employee'>('all');
  const [accountSearch, setAccountSearch] = useState('');

  // Modals
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<TreasuryAccount | null>(null);
  const [accForm, setAccForm] = useState({
    name: '',
    subtype: 'sub_cashbox' as TreasuryAccountSubtype,
    accountNumber: '',
    openingBalance: '0',
    responsibleUserName: '',
    notes: '',
    isPrimary: false,
  });
  const [deleteTarget, setDeleteTarget] = useState<TreasuryAccount | null>(null);

  const [transferModalOpen, setTransferModalOpen] = useState(false);
  const [trfForm, setTrfForm] = useState({
    transferType: 'cashbox_to_cashbox' as TreasuryTransferType,
    sourceCashboxId: '',
    targetCashboxId: '',
    sourceRepId: '',
    targetRepId: '',
    amount: '',
    feeAmount: '0',
    transferDate: todayStr(),
    notes: '',
    relatedDocType: '',
    relatedDocId: '',
    relatedDocNumber: '',
    attachmentName: '',
    sendNow: true,
    confirmImmediately: false,
  });

  const [auditModalTransfer, setAuditModalTransfer] = useState<TreasuryTransfer | null>(null);
  const [reasonModal, setReasonModal] = useState<{
    kind: 'reject_transfer' | 'cancel_transfer' | 'reject_expense' | 'reject_settlement';
    id: string;
    label: string;
  } | null>(null);
  const [reasonText, setReasonText] = useState('');
  const [statementPrintData, setStatementPrintData] = useState<PrintData | null>(null);
  const [ledgerTransferId, setLedgerTransferId] = useState<string | null>(null);
  const [showUnifiedStatement, setShowUnifiedStatement] = useState(false);

  const [handoverModalOpen, setHandoverModalOpen] = useState(false);
  const [handoverForm, setHandoverForm] = useState({
    sourceCashboxId: '',
    targetRepId: '',
    amount: '',
    transferDate: todayStr(),
    notes: '',
    relatedDocType: '',
    relatedDocId: '',
    relatedDocNumber: '',
    confirmImmediately: true,
  });

  const [collectionModalOpen, setCollectionModalOpen] = useState(false);
  const [collectionForm, setCollectionForm] = useState({
    representativeId: '',
    customerId: '',
    amount: '',
    collectionDate: todayStr(),
    notes: '',
    relatedDocType: '',
    relatedDocId: '',
    relatedDocNumber: '',
  });

  const [depositModalOpen, setDepositModalOpen] = useState(false);
  const [depositForm, setDepositForm] = useState({
    sourceRepId: '',
    targetCashboxId: '',
    amount: '',
    transferDate: todayStr(),
    notes: '',
    relatedDocType: '',
    relatedDocId: '',
    relatedDocNumber: '',
    confirmImmediately: false,
  });

  const [expenseModalOpen, setExpenseModalOpen] = useState(false);
  const [expenseForm, setExpenseForm] = useState({
    representativeId: '',
    category: 'مواصلات وميداني',
    amount: '',
    expenseDate: todayStr(),
    description: '',
    attachmentName: '',
    relatedDocType: '',
    relatedDocId: '',
    relatedDocNumber: '',
  });

  const [settlementModalOpen, setSettlementModalOpen] = useState(false);
  const [settlementForm, setSettlementForm] = useState({
    representativeId: '',
    settlementType: 'return_to_cashbox' as 'return_to_cashbox' | 'adjustment_in' | 'adjustment_out' | 'shortage_settlement',
    counterpartyCashboxId: '',
    amount: '',
    settlementDate: todayStr(),
    relatedDocNumber: '',
    relatedDocType: '',
    relatedDocId: '',
    reason: '',
  });

  const [reconModalOpen, setReconModalOpen] = useState(false);
  const [reconForm, setReconForm] = useState({
    cashboxId: '',
    physicalBalance: '',
    reconciliationDate: todayStr(),
    notes: '',
  });

  const [legacySettleModalOpen, setLegacySettleModalOpen] = useState(false);
  const [legacySettleForm, setLegacySettleForm] = useState({
    targetCashboxId: '',
    amount: '',
    reason: 'تسوية رصيد تاريخي من الحساب الملغى إلى خزينة نشطة',
  });
  const [settlingLegacy, setSettlingLegacy] = useState(false);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const showNotice = (msg: string) => {
    setNotice(msg);
    setError('');
    setTimeout(() => setNotice(''), 4000);
  };

  const primaryAccount = useMemo(
    () =>
      accounts.find((a) => a.isPrimary && !a.isArchived && a.status === 'active' && a.id !== 'cb-in-transit' && a.subtype !== 'in_transit') ||
      accounts.find((a) => a.isDefault && !a.isArchived && a.status === 'active' && a.id !== 'cb-in-transit' && a.subtype !== 'in_transit') ||
      null,
    [accounts]
  );

  const operationalAccounts = useMemo(
    () =>
      accounts.filter(
        (a) => !a.isSystem && !a.isArchived && a.id !== 'cb-in-transit' && a.subtype !== 'in_transit' && a.status === 'active'
      ),
    [accounts]
  );
  const companyCashAndBanks = useMemo(
    () => operationalAccounts.filter((a) => a.subtype !== 'rep_cashbox' && a.subtype !== 'employee_cashbox'),
    [operationalAccounts]
  );

  const filteredAccounts = useMemo(() => {
    const q = accountSearch.trim().toLowerCase();
    return accounts.filter((a) => {
      if (accountFilter === 'active' && (a.isArchived || a.status !== 'active')) return false;
      if (accountFilter === 'archived' && !a.isArchived) return false;
      if (accountFilter === 'company' && (a.isArchived || !['main_cashbox', 'sub_cashbox', 'branch_cashbox', 'bank', 'ewallet'].includes(a.subtype))) return false;
      if (accountFilter === 'rep' && (a.isArchived || a.subtype !== 'rep_cashbox')) return false;
      if (accountFilter === 'employee' && (a.isArchived || a.subtype !== 'employee_cashbox')) return false;
      if (q) {
        const hay = `${a.name} ${a.accountCode || ''} ${a.accountNumber || ''} ${a.responsibleUserName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [accounts, accountFilter, accountSearch]);

  const loadCore = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [accRes, trfRes, expRes, stlRes] = await Promise.all([
        treasuryApi.listAccounts(false, true),
        treasuryApi.listTransfers({
          status: transferStatusFilter || undefined,
          search: transferSearch || undefined,
        }),
        treasuryApi.listExpenses(),
        treasuryApi.listSettlements(),
      ]);
      setAccounts(accRes.accounts || []);
      setTransfers(trfRes.transfers || []);
      setExpenses(expRes.expenses || []);
      setSettlements(stlRes.settlements || []);
    } catch (e: any) {
      setError(e?.message || 'تعذر تحميل بيانات الخزائن والعهد');
    } finally {
      setLoading(false);
    }
  }, [transferSearch, transferStatusFilter]);

  const loadMovements = useCallback(async () => {
    try {
      const res = await treasuryApi.listMovements({
        cashboxId: movementCashboxId || undefined,
        dateFrom: movementDateFrom || undefined,
        dateTo: movementDateTo || undefined,
        search: movementSearch || undefined,
      });
      setMovements(res.movements || []);
    } catch (e: any) {
      setError(e?.message || 'تعذر تحميل حركة الأموال');
    }
  }, [movementCashboxId, movementDateFrom, movementDateTo, movementSearch]);

  const loadReports = useCallback(async () => {
    if (!canViewReports) return;
    try {
      const res = await treasuryApi.getReports();
      setReports(res.reports);
    } catch (e: any) {
      setError(e?.message || 'تعذر تحميل تقارير الخزائن');
    }
  }, [canViewReports]);

  const loadStatement = useCallback(async () => {
    const repId = stmtRepId || representatives[0]?.id || '';
    if (!repId && currentUser?.role !== 'representative') return;
    try {
      const res = await treasuryApi.getCustodyStatement({
        representativeId: repId || undefined,
        dateFrom: stmtDateFrom || undefined,
        dateTo: stmtDateTo || undefined,
        entryType: stmtEntryType || undefined,
        invoiceNumber: stmtInvoiceNo || undefined,
        transferNumber: stmtTransferNo || undefined,
      });
      setStatement(res.statement);
    } catch (e: any) {
      setError(e?.message || 'تعذر تحميل كشف حساب العهدة');
    }
  }, [stmtRepId, stmtDateFrom, stmtDateTo, stmtEntryType, stmtInvoiceNo, stmtTransferNo, representatives, currentUser?.role]);

  useEffect(() => {
    loadCore();
  }, [loadCore]);

  useEffect(() => {
    if (tab === 'movements') loadMovements();
    if (tab === 'reports') loadReports();
    if (tab === 'statement') loadStatement();
  }, [tab, loadMovements, loadReports, loadStatement]);

  const refreshAll = async () => {
    await loadCore();
    if (tab === 'movements') await loadMovements();
    if (tab === 'reports') await loadReports();
    if (tab === 'statement') await loadStatement();
    if (refreshData) {
      refreshData().catch(() => {});
    }
  };

  // --- Summary Totals ---
  const summaryTotals = useMemo(() => {
    const active = accounts.filter((a) => !a.isSystem && !a.isArchived);
    const cash = active
      .filter((a) => ['main_cashbox', 'sub_cashbox', 'branch_cashbox'].includes(a.subtype))
      .reduce((s, a) => s + a.currentBalance, 0);
    const bank = active
      .filter((a) => ['bank', 'ewallet'].includes(a.subtype))
      .reduce((s, a) => s + a.currentBalance, 0);
    const rep = active
      .filter((a) => a.subtype === 'rep_cashbox')
      .reduce((s, a) => s + a.currentBalance, 0);
    const employee = active
      .filter((a) => a.subtype === 'employee_cashbox')
      .reduce((s, a) => s + a.currentBalance, 0);
    return { cash, bank, rep, employee, total: cash + bank + rep + employee };
  }, [accounts]);

  // --- Handlers ---
  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingAccount) {
        await treasuryApi.updateAccount(editingAccount.id, {
          name: accForm.name,
          subtype: accForm.subtype,
          accountNumber: accForm.accountNumber,
          responsibleUserName: accForm.responsibleUserName,
          notes: accForm.notes,
          ...(accForm.isPrimary ? { isPrimary: true } : {}),
        });
        showNotice('تم تحديث بيانات الخزينة بنجاح');
      } else {
        await treasuryApi.createAccount({
          name: accForm.name,
          subtype: accForm.subtype,
          accountNumber: accForm.accountNumber,
          openingBalance: Number(accForm.openingBalance || 0),
          responsibleUserName: accForm.responsibleUserName,
          notes: accForm.notes,
          isPrimary: accForm.isPrimary,
        });
        showNotice(accForm.isPrimary ? 'تم إنشاء الخزينة وتعيينها كخزنة رئيسية بنجاح' : 'تم إنشاء الخزينة / الحساب البنكي بنجاح');
      }
      setAccountModalOpen(false);
      setEditingAccount(null);
      await refreshAll();
    } catch (err: any) {
      setError(err?.message || 'فشل حفظ الحساب');
    }
  };

  const handleSetPrimary = async (acc: TreasuryAccount) => {
    try {
      await treasuryApi.setPrimaryAccount(acc.id);
      showNotice(`تم تعيين «${acc.name}» كخزنة رئيسية للنظام بنجاح`);
      await refreshAll();
    } catch (err: any) {
      setError(err?.message || 'تعذر تعيين الخزنة الرئيسية');
    }
  };

  const handleToggleAccountStatus = async (acc: TreasuryAccount) => {
    try {
      const next = acc.status === 'active' && !acc.isArchived ? 'suspended' : 'active';
      await treasuryApi.setAccountStatus(acc.id, next);
      showNotice(next === 'suspended' ? 'تم إيقاف الخزينة مع حفظ كامل السجل التاريخي' : 'تم إعادة تفعيل الخزينة');
      await refreshAll();
    } catch (err: any) {
      setError(err?.message || 'فشل تغيير حالة الحساب');
    }
  };

  const handleDeleteOrArchiveAccount = async (acc: TreasuryAccount) => {
    try {
      const res = await treasuryApi.deleteAccount(acc.id);
      setDeleteTarget(null);
      if (res.mode === 'archived') {
        showNotice(`تمت أرشفة «${acc.name}» مع الحفاظ الكامل على سجل حركاتها السابق`);
      } else {
        showNotice(`تم حذف الخزينة الفارغة «${acc.name}» بنجاح`);
      }
      await refreshAll();
    } catch (err: any) {
      setDeleteTarget(null);
      setError(err?.message || 'تعذر حذف أو أرشفة الخزينة');
    }
  };

  const handleCreateTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await treasuryApi.createTransfer({
        ...trfForm,
        amount: Number(trfForm.amount),
        feeAmount: Number(trfForm.feeAmount || 0),
      });
      setTransferModalOpen(false);
      showNotice(
        trfForm.confirmImmediately
          ? 'تم تنفيذ وتأكيد التحويل المالي بنجاح'
          : trfForm.sendNow
          ? 'تم إرسال أمر التحويل المالي بانتظار تأكيد الاستلام اليدوي'
          : 'تم حفظ التحويل كمسودة'
      );
      await refreshAll();
    } catch (err: any) {
      setError(err?.message || 'فشل تنفيذ التحويل المالي');
    }
  };

  const handleTransferAction = async (id: string, action: 'send' | 'approve' | 'confirm') => {
    try {
      if (action === 'send') await treasuryApi.sendTransfer(id);
      else if (action === 'approve') await treasuryApi.approveTransfer(id);
      else await treasuryApi.confirmReceipt(id);
      showNotice(
        action === 'send'
          ? 'تم إرسال أمر التحويل بانتظار تأكيد الاستلام اليدوي'
          : action === 'approve'
          ? 'تم اعتماد التحويل المالي'
          : 'تم تأكيد الاستلام وتحديث الأرصدة'
      );
      await refreshAll();
    } catch (err: any) {
      setError(err?.message || 'تعذر تنفيذ الإجراء');
    }
  };

  const handleConfirmReasonAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reasonModal) return;
    try {
      if (reasonModal.kind === 'reject_transfer') await treasuryApi.rejectTransfer(reasonModal.id, reasonText);
      else if (reasonModal.kind === 'cancel_transfer') await treasuryApi.cancelTransfer(reasonModal.id, reasonText);
      else if (reasonModal.kind === 'reject_expense') await treasuryApi.rejectExpense(reasonModal.id, reasonText);
      else await treasuryApi.rejectSettlement(reasonModal.id, reasonText);
      setReasonModal(null);
      setReasonText('');
      showNotice('تم تنفيذ الإجراء وتوثيق السبب في سجل التدقيق');
      await refreshAll();
    } catch (err: any) {
      setError(err?.message || 'فشل تنفيذ الإجراء');
    }
  };

  const handleHandover = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await treasuryApi.handoverCustody({
        ...handoverForm,
        amount: Number(handoverForm.amount),
      });
      setHandoverModalOpen(false);
      showNotice('تم تسليم العهدة للمندوب بنجاح (لا تُسجّل كمصروف)');
      await refreshAll();
    } catch (err: any) {
      setError(err?.message || 'فشل تسليم العهدة');
    }
  };

  const handleCollection = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await treasuryApi.recordCollection({
        ...collectionForm,
        amount: Number(collectionForm.amount),
      });
      setCollectionModalOpen(false);
      showNotice('تم تسجيل تحصيل العميل وإضافته للعهدة وتخفيض المديونية (بدون تسجيل إيراد مكرر)');
      await refreshAll();
    } catch (err: any) {
      setError(err?.message || 'فشل تسجيل التحصيل');
    }
  };

  const handleDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await treasuryApi.depositCustody({
        ...depositForm,
        amount: Number(depositForm.amount),
      });
      setDepositModalOpen(false);
      showNotice('تم تسجيل توريد العهدة إلى الخزينة بنجاح');
      await refreshAll();
    } catch (err: any) {
      setError(err?.message || 'فشل تسجيل التوريد');
    }
  };

  const handleCreateExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await treasuryApi.createExpense({
        ...expenseForm,
        amount: Number(expenseForm.amount),
      });
      setExpenseModalOpen(false);
      showNotice('تم رفع المصروف كطلب معلق بانتظار الاعتماد الإداري');
      await refreshAll();
    } catch (err: any) {
      setError(err?.message || 'فشل تسجيل المصروف');
    }
  };

  const handleCreateSettlement = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await treasuryApi.createSettlement({
        ...settlementForm,
        amount: Number(settlementForm.amount),
      });
      setSettlementModalOpen(false);
      showNotice('تم إنشاء طلب تسوية العهدة بانتظار الاعتماد');
      await refreshAll();
    } catch (err: any) {
      setError(err?.message || 'فشل إنشاء التسوية');
    }
  };

  const handleCreateReconciliation = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await treasuryApi.createReconciliation({
        ...reconForm,
        physicalBalance: Number(reconForm.physicalBalance),
      });
      setReconModalOpen(false);
      showNotice('تم تسجيل الجرد والمطابقة دون تعديل مباشر على رصيد الخزينة');
      await refreshAll();
    } catch (err: any) {
      setError(err?.message || 'فشل تسجيل المطابقة');
    }
  };

  const handleSettleLegacyInTransit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (settlingLegacy) return;
    setSettlingLegacy(true);
    try {
      const res = await treasuryApi.settleLegacyInTransit({
        targetCashboxId: legacySettleForm.targetCashboxId,
        amount: Number(legacySettleForm.amount),
        reason: legacySettleForm.reason.trim() || undefined,
      });
      setLegacySettleModalOpen(false);
      showNotice(`تمت تسوية ${fmtMoney(res.settledAmount)} بنجاح (مرجع: ${res.referenceNumber})`);
      await refreshAll();
    } catch (err: any) {
      setError(err?.message || 'تعذر تسوية الرصيد التاريخي');
    } finally {
      setSettlingLegacy(false);
    }
  };

  const exportStatementExcel = () => {
    if (!statement) return;
    const headers = ['التاريخ', 'رقم الحركة', 'نوع الحركة', 'داخل (+)', 'خارج (-)', 'الرصيد بعد', 'المرجع', 'ملاحظات'];
    const rows = statement.entries.map((e) => [
      e.entryDate,
      e.entryNumber,
      CUSTODY_ENTRY_LABELS[e.entryType] || e.entryType,
      e.direction === 'in' ? e.amount : 0,
      e.direction === 'out' ? e.amount : 0,
      e.runningBalance ?? e.balanceAfter,
      e.relatedTransferNumber || e.relatedInvoiceNumber || e.relatedCustomerName || '-',
      e.notes || '',
    ]);
    exportToExcel(`كشف_حساب_عهدة_${statement.representative.name}_${todayStr()}`, headers, rows);
  };

  const tabs: Array<{ key: TreasuryHubTab; label: string; icon: React.ElementType; visible?: boolean }> = [
    { key: 'accounts', label: 'الخزائن والحسابات البنكية', icon: Landmark, visible: true },
    { key: 'transfers', label: 'التحويلات المالية', icon: ArrowLeftRight, visible: true },
    { key: 'custody', label: 'تسليم وتوريد العهد', icon: Wallet, visible: true },
    { key: 'statement', label: 'كشف حساب العهدة', icon: FileText, visible: true },
    { key: 'movements', label: 'حركة الأموال المركزية', icon: Activity, visible: true },
    { key: 'reports', label: 'التقارير والمطابقة', icon: BarChart3, visible: canViewReports },
  ];

  return (
    <div className="space-y-5" dir="rtl">
      {/* Header */}
      <div className="bg-gradient-to-l from-slate-900 via-slate-800 to-emerald-950 text-white rounded-2xl p-5 shadow-lg">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold flex items-center gap-2">
              <Landmark className="w-6 h-6 text-emerald-400" />
              نظام إدارة الخزائن والعهد والتحويلات المالية
            </h1>
            <p className="text-slate-300 text-xs sm:text-sm mt-1">
              {settings?.companyName || 'تجارتي ستور'} — إدارة مرنة للخزائن · الخزنة الرئيسية الحالية:{' '}
              <span className="text-amber-300 font-bold">{primaryAccount?.name || 'غير محددة'}</span>
            </p>
          </div>
          <button
            onClick={refreshAll}
            disabled={loading}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-sm font-medium transition cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            تحديث
          </button>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mt-5">
          <div className="bg-white/10 rounded-xl p-3 border border-white/10">
            <div className="text-[11px] text-slate-300">الخزائن النقدية</div>
            <div className="text-base sm:text-lg font-bold mt-1">{fmtMoney(summaryTotals.cash)}</div>
          </div>
          <div className="bg-white/10 rounded-xl p-3 border border-white/10">
            <div className="text-[11px] text-slate-300">البنوك والمحافظ</div>
            <div className="text-base sm:text-lg font-bold mt-1 text-sky-300">{fmtMoney(summaryTotals.bank)}</div>
          </div>
          <div className="bg-white/10 rounded-xl p-3 border border-white/10">
            <div className="text-[11px] text-slate-300">خزائن الموظفين</div>
            <div className="text-base sm:text-lg font-bold mt-1 text-cyan-300">{fmtMoney(summaryTotals.employee)}</div>
          </div>
          <div className="bg-white/10 rounded-xl p-3 border border-white/10">
            <div className="text-[11px] text-slate-300">خزائن المندوبين</div>
            <div className="text-base sm:text-lg font-bold mt-1 text-amber-300">{fmtMoney(summaryTotals.rep)}</div>
          </div>
          <div className="bg-emerald-500/20 rounded-xl p-3 border border-emerald-400/30 col-span-2 md:col-span-1">
            <div className="text-[11px] text-emerald-200">إجمالي أموال الشركة</div>
            <div className="text-base sm:text-lg font-bold mt-1 text-emerald-300">{fmtMoney(summaryTotals.total)}</div>
          </div>
        </div>
      </div>

      {/* Alerts */}
      {error && (
        <div className="flex items-center justify-between gap-2 bg-rose-50 border border-rose-200 text-rose-800 px-4 py-3 rounded-xl text-sm">
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button onClick={() => setError('')} className="text-rose-500 hover:text-rose-700 cursor-pointer">
            <XCircle className="w-4 h-4" />
          </button>
        </div>
      )}
      {notice && (
        <div className="flex items-center gap-2 bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-sm">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 bg-white p-2 rounded-2xl border border-slate-200 shadow-sm print:hidden">
        {tabs.filter((t) => t.visible !== false).map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              onClick={() => setTab(item.key)}
              className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition cursor-pointer ${
                active
                  ? 'bg-slate-900 text-white shadow'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Icon className="w-4 h-4" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: ACCOUNTS */}
      {tab === 'accounts' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold text-slate-900">الخزائن والحسابات البنكية والمحافظ</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                تحكم كامل: إنشاء، تعديل اسم وإعدادات، تعيين أي خزينة نشطة كرئيسية، استعراض الحركات، وأرشفة أو حذف آمن.
              </p>
            </div>
            {canCreateCashbox && (
              <button
                onClick={() => {
                  setEditingAccount(null);
                  setAccForm({
                    name: '',
                    subtype: 'sub_cashbox',
                    accountNumber: '',
                    openingBalance: '0',
                    responsibleUserName: '',
                    notes: '',
                    isPrimary: !primaryAccount,
                  });
                  setAccountModalOpen(true);
                }}
                className="flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                إضافة خزينة / حساب بنكي
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {([
                ['all', `الكل (${accounts.length})`],
                ['active', `النشطة (${accounts.filter((a) => !a.isArchived && a.status === 'active').length})`],
                ['company', 'خزائن وبنوك الشركة'],
                ['rep', 'خزائن المندوبين'],
                ['employee', 'خزائن الموظفين'],
                ['archived', `المؤرشفة (${accounts.filter((a) => a.isArchived).length})`],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setAccountFilter(key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
                    accountFilter === key
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-2" />
              <input
                value={accountSearch}
                onChange={(e) => setAccountSearch(e.target.value)}
                placeholder="بحث باسم الخزينة أو الكود..."
                className="pr-9 pl-3 py-1.5 border border-slate-300 rounded-xl text-xs"
              />
            </div>
          </div>

          <InfiniteScrollSection items={filteredAccounts} getKey={(acc) => String(acc.id)} serverEntity="cashboxes" className="overflow-x-auto max-h-[65vh] overflow-y-auto">
            {(visibleAccounts) => (
            <table className="w-full text-sm text-right border-collapse">
              <thead>
                <tr className="bg-slate-50 border-y border-slate-200 text-slate-600 text-xs">
                  <th className="p-3">الكود</th>
                  <th className="p-3">الاسم</th>
                  <th className="p-3">التصنيف</th>
                  <th className="p-3">رقم الحساب</th>
                  <th className="p-3">المسؤول</th>
                  <th className="p-3">الرصيد الافتتاحي</th>
                  <th className="p-3">الرصيد الحالي</th>
                  <th className="p-3">الحالة</th>
                  <th className="p-3">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleAccounts.map((acc) => {
                  const isPrimary = Boolean(acc.isPrimary);
                  const isArchived = Boolean(acc.isArchived);
                  return (
                    <tr key={acc.id} className={`hover:bg-slate-50/70 ${isPrimary ? 'bg-amber-50/40' : isArchived ? 'opacity-70 bg-slate-50/40' : ''}`}>
                      <td className="p-3 font-mono text-xs text-slate-600">{acc.accountCode || '-'}</td>
                      <td className="p-3 font-semibold text-slate-900">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span>{acc.name}</span>
                          {isPrimary && (
                            <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 font-bold">
                              <Star className="w-3 h-3 fill-amber-500 text-amber-600" />
                              رئيسية
                            </span>
                          )}
                          {isArchived && (
                            <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-slate-200 text-slate-700 font-bold">
                              <Archive className="w-3 h-3" />
                              مؤرشفة
                            </span>
                          )}
                          {acc.isSystem && (
                            <span className="text-[10px] px-2 py-0.5 rounded bg-indigo-100 text-indigo-700">حساب نظام</span>
                          )}
                        </div>
                      </td>
                      <td className="p-3 text-slate-600">{SUBTYPE_LABELS[acc.subtype] || acc.subtype}</td>
                      <td className="p-3 font-mono text-xs text-slate-500">{acc.accountNumber || '-'}</td>
                      <td className="p-3 text-slate-600">{acc.responsibleUserName || '-'}</td>
                      <td className="p-3">{fmtMoney(acc.openingBalance)}</td>
                      <td className="p-3 font-bold text-slate-900">{fmtMoney(acc.currentBalance)}</td>
                      <td className="p-3">
                        <span
                          className={`text-xs px-2 py-1 rounded-lg font-medium ${
                            isArchived
                              ? 'bg-slate-200 text-slate-700'
                              : acc.status === 'active'
                              ? 'bg-emerald-100 text-emerald-700'
                              : 'bg-rose-100 text-rose-700'
                          }`}
                        >
                          {isArchived ? 'مؤرشفة' : acc.status === 'active' ? 'نشط' : 'موقوف'}
                        </span>
                      </td>
                      <td className="p-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            onClick={() => {
                              setMovementCashboxId(acc.id);
                              setTab('movements');
                            }}
                            className="p-1.5 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 cursor-pointer"
                            title="عرض الحركات والسجل"
                          >
                            <Activity className="w-3.5 h-3.5" />
                          </button>
                          {!acc.isSystem && canCreateCashbox && (
                            <>
                              {!isPrimary && !isArchived && acc.status === 'active' && acc.id !== 'cb-in-transit' && acc.subtype !== 'in_transit' && (
                                <button
                                  onClick={() => handleSetPrimary(acc)}
                                  className="px-2 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                                  title="تعيين كخزنة رئيسية للنظام"
                                >
                                  <Star className="w-3 h-3" />
                                  تعيين كرئيسية
                                </button>
                              )}
                              <button
                                onClick={() => {
                                  setEditingAccount(acc);
                                  setAccForm({
                                    name: acc.name,
                                    subtype: acc.subtype === 'in_transit' ? 'sub_cashbox' : acc.subtype,
                                    accountNumber: acc.accountNumber || '',
                                    openingBalance: String(acc.openingBalance),
                                    responsibleUserName: acc.responsibleUserName || '',
                                    notes: acc.notes || '',
                                    isPrimary: Boolean(acc.isPrimary),
                                  });
                                  setAccountModalOpen(true);
                                }}
                                className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
                                title="تعديل الاسم والإعدادات"
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                              {!isPrimary && (
                                <button
                                  onClick={() => handleToggleAccountStatus(acc)}
                                  className={`p-1.5 rounded-lg cursor-pointer ${
                                    acc.status === 'active' && !isArchived
                                      ? 'bg-rose-50 hover:bg-rose-100 text-rose-700'
                                      : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700'
                                  }`}
                                  title={acc.status === 'active' && !isArchived ? 'تعطيل الخزينة' : 'إعادة تفعيل'}
                                >
                                  {acc.status === 'active' && !isArchived ? <PauseCircle className="w-3.5 h-3.5" /> : <PlayCircle className="w-3.5 h-3.5" />}
                                </button>
                              )}
                              {!isArchived && (
                                <button
                                  onClick={() => setDeleteTarget(acc)}
                                  className="p-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 cursor-pointer"
                                  title="حذف / أرشفة آمنة"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredAccounts.length === 0 && (
                  <tr>
                    <td colSpan={9} className="p-6 text-center text-slate-400">
                      لا توجد خزائن مطابقة للفلتر الحالي
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            )}
          </InfiniteScrollSection>
        </div>
      )}

      {/* TAB 2: TRANSFERS */}
      {tab === 'transfers' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-bold text-slate-900">التحويلات المالية (استلام يدوي مباشر)</h2>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-2.5" />
                <input
                  value={transferSearch}
                  onChange={(e) => setTransferSearch(e.target.value)}
                  placeholder="بحث برقم التحويل أو الحساب..."
                  className="pr-9 pl-3 py-1.5 border border-slate-300 rounded-xl text-sm"
                />
              </div>
              <select
                value={transferStatusFilter}
                onChange={(e) => setTransferStatusFilter(e.target.value)}
                className="px-3 py-1.5 border border-slate-300 rounded-xl text-sm"
              >
                <option value="">كل الحالات</option>
                <option value="draft">مسودة</option>
                <option value="pending_receipt">بانتظار الاستلام</option>
                <option value="completed">مكتمل</option>
                <option value="rejected">مرفوض</option>
                <option value="cancelled">ملغى</option>
              </select>
              {canCreateTransfer && (
                <button
                  onClick={() => {
                    setTrfForm({
                      transferType: 'cashbox_to_cashbox',
                      sourceCashboxId: companyCashAndBanks[0]?.id || '',
                      targetCashboxId: companyCashAndBanks[1]?.id || '',
                      sourceRepId: '',
                      targetRepId: '',
                      amount: '',
                      feeAmount: '0',
                      transferDate: todayStr(),
                      notes: '',
                      relatedDocType: '',
                      relatedDocId: '',
                      relatedDocNumber: '',
                      attachmentName: '',
                      sendNow: true,
                      confirmImmediately: false,
                    });
                    setTransferModalOpen(true);
                  }}
                  className="flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  تحويل مالي جديد
                </button>
              )}
            </div>
          </div>

          <InfiniteScrollSection items={transfers} getKey={(trf) => String(trf.id)} serverEntity="treasury_transfers" className="overflow-x-auto max-h-[65vh] overflow-y-auto">
            {(visibleTransfers) => (
            <table className="w-full text-sm text-right border-collapse">
              <thead>
                <tr className="bg-slate-50 border-y border-slate-200 text-slate-600 text-xs">
                  <th className="p-3">رقم التحويل</th>
                  <th className="p-3">التاريخ</th>
                  <th className="p-3">النوع</th>
                  <th className="p-3">من</th>
                  <th className="p-3">إلى</th>
                  <th className="p-3">المبلغ</th>
                  <th className="p-3">الرسوم</th>
                  <th className="p-3">الحالة</th>
                  <th className="p-3">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleTransfers.map((trf) => {
                  const st = STATUS_LABELS[trf.status] || { label: trf.status, cls: 'bg-slate-100 text-slate-700' };
                  return (
                    <tr key={trf.id} className="hover:bg-slate-50/70">
                      <td className="p-3 font-mono text-xs font-semibold text-slate-900">
                        <div>{trf.transferNumber}</div>
                        {trf.linkedRepTransferId && (
                          <button
                            type="button"
                            onClick={() => setLedgerTransferId(trf.linkedRepTransferId!)}
                            className="mt-0.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#EEF3FA] hover:bg-[#DCE6F5] text-[#003589] text-[10px] font-mono font-bold cursor-pointer"
                          >
                            <ArrowLeftRight className="w-2.5 h-2.5" />
                            {trf.linkedRepTransferNumber || trf.linkedRepTransferId}
                          </button>
                        )}
                      </td>
                      <td className="p-3 text-slate-600">{trf.transferDate}</td>
                      <td className="p-3 text-xs text-slate-700">{TRANSFER_TYPE_LABELS[trf.transferType] || trf.transferType}</td>
                      <td className="p-3">{trf.sourceCashboxName}</td>
                      <td className="p-3">{trf.targetCashboxName}</td>
                      <td className="p-3 font-bold text-slate-900">{fmtMoney(trf.amount)}</td>
                      <td className="p-3 text-slate-500">{trf.feeAmount > 0 ? fmtMoney(trf.feeAmount) : '-'}</td>
                      <td className="p-3">
                        <span className={`text-xs px-2 py-1 rounded-lg font-medium ${st.cls}`}>{st.label}</span>
                      </td>
                      <td className="p-3">
                        <div className="flex flex-wrap items-center gap-1">
                          {(trf.status === 'draft' || trf.status === 'pending_send') && canCreateTransfer && (
                            <button
                              onClick={() => handleTransferAction(trf.id, 'send')}
                              className="px-2 py-1 rounded-lg bg-blue-600 text-white text-xs flex items-center gap-1 cursor-pointer"
                              title="إرسال أمر التحويل بانتظار الاستلام اليدوي"
                            >
                              <Send className="w-3 h-3" /> إرسال
                            </button>
                          )}
                          {(trf.status === 'sent' || trf.status === 'pending_receipt') && canConfirmReceipt && (
                            <button
                              onClick={() => handleTransferAction(trf.id, 'confirm')}
                              className="px-2 py-1 rounded-lg bg-emerald-600 text-white text-xs flex items-center gap-1 cursor-pointer"
                            >
                              <CheckCircle2 className="w-3 h-3" /> تأكيد استلام
                            </button>
                          )}
                          {!['completed', 'rejected', 'cancelled'].includes(trf.status) && canApproveTransfer && (
                            <button
                              onClick={() => handleTransferAction(trf.id, 'approve')}
                              className="px-2 py-1 rounded-lg bg-slate-700 text-white text-xs cursor-pointer"
                            >
                              اعتماد
                            </button>
                          )}
                          {!['completed', 'rejected', 'cancelled'].includes(trf.status) && (canConfirmReceipt || canApproveTransfer) && (
                            <button
                              onClick={() => setReasonModal({ kind: 'reject_transfer', id: trf.id, label: `رفض التحويل ${trf.transferNumber}` })}
                              className="px-2 py-1 rounded-lg bg-rose-100 text-rose-700 text-xs cursor-pointer"
                            >
                              رفض
                            </button>
                          )}
                          {trf.status !== 'cancelled' && canCancelFinTx && (
                            <button
                              onClick={() => setReasonModal({ kind: 'cancel_transfer', id: trf.id, label: `إلغاء التحويل ${trf.transferNumber} بقيد عكسي` })}
                              className="px-2 py-1 rounded-lg bg-red-600 text-white text-xs flex items-center gap-1 cursor-pointer"
                            >
                              <Ban className="w-3 h-3" /> عكس
                            </button>
                          )}
                          <button
                            onClick={() => setAuditModalTransfer(trf)}
                            className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
                            title="سجل التتبع"
                          >
                            <History className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {transfers.length === 0 && (
                  <tr>
                    <td colSpan={9} className="p-6 text-center text-slate-400">لا توجد تحويلات مالية مسجلة</td>
                  </tr>
                )}
              </tbody>
            </table>
            )}
          </InfiniteScrollSection>
        </div>
      )}

      {/* TAB 3: REP CUSTODY */}
      {tab === 'custody' && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-5">
            <h2 className="text-lg font-bold text-slate-900 mb-3">عمليات العهدة المالية للمندوبين</h2>
            <div className="flex flex-wrap gap-2">
              {canDeliverCustody && (
                <button
                  onClick={() => {
                    setHandoverForm({
                      sourceCashboxId: companyCashAndBanks[0]?.id || '',
                      targetRepId: representatives[0]?.id || '',
                      amount: '',
                      transferDate: todayStr(),
                      notes: '',
                      relatedDocType: '',
                      relatedDocId: '',
                      relatedDocNumber: '',
                      confirmImmediately: canConfirmReceipt,
                    });
                    setHandoverModalOpen(true);
                  }}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold cursor-pointer"
                >
                  + تسليم عهدة لمندوب
                </button>
              )}
              <button
                onClick={() => {
                  setCollectionForm({
                    representativeId: representatives[0]?.id || '',
                    customerId: customers[0]?.id || '',
                    amount: '',
                    collectionDate: todayStr(),
                    notes: '',
                    relatedDocType: '',
                    relatedDocId: '',
                    relatedDocNumber: '',
                  });
                  setCollectionModalOpen(true);
                }}
                className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-sm font-semibold cursor-pointer"
              >
                + تحصيل من عميل بعهدة
              </button>
              <button
                onClick={() => {
                  setDepositForm({
                    sourceRepId: representatives[0]?.id || '',
                    targetCashboxId: companyCashAndBanks[0]?.id || '',
                    amount: '',
                    transferDate: todayStr(),
                    notes: '',
                    relatedDocType: '',
                    relatedDocId: '',
                    relatedDocNumber: '',
                    confirmImmediately: false,
                  });
                  setDepositModalOpen(true);
                }}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold cursor-pointer"
              >
                + توريد عهدة إلى خزينة
              </button>
              <button
                onClick={() => {
                  setExpenseForm({
                    representativeId: representatives[0]?.id || '',
                    category: 'مواصلات وميداني',
                    amount: '',
                    expenseDate: todayStr(),
                    description: '',
                    attachmentName: '',
                    relatedDocType: '',
                    relatedDocId: '',
                    relatedDocNumber: '',
                  });
                  setExpenseModalOpen(true);
                }}
                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold cursor-pointer"
              >
                + طلب مصروف من العهدة
              </button>
              <button
                onClick={() => {
                  setSettlementForm({
                    representativeId: representatives[0]?.id || '',
                    settlementType: 'return_to_cashbox',
                    counterpartyCashboxId: companyCashAndBanks[0]?.id || '',
                    amount: '',
                    settlementDate: todayStr(),
                    relatedDocNumber: '',
                    relatedDocType: '',
                    relatedDocId: '',
                    reason: '',
                  });
                  setSettlementModalOpen(true);
                }}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-sm font-semibold cursor-pointer"
              >
                + تسوية / مرتجع عهدة
              </button>
            </div>
          </div>

          {/* Pending & History Expenses */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-5 space-y-3">
            <h3 className="font-bold text-slate-900">مصروفات عهد المندوبين (لا تُخصم إلا بعد الاعتماد)</h3>
            <InfiniteScrollSection items={expenses} getKey={(ex) => String(ex.id)} serverEntity="rep_custody_expenses" className="overflow-x-auto max-h-[60vh] overflow-y-auto">
              {(visibleExpenses) => (
              <table className="w-full text-sm text-right border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-y border-slate-200 text-slate-600 text-xs">
                    <th className="p-2.5">الرقم</th>
                    <th className="p-2.5">التاريخ</th>
                    <th className="p-2.5">المندوب</th>
                    <th className="p-2.5">البند</th>
                    <th className="p-2.5">المبلغ</th>
                    <th className="p-2.5">الوصف</th>
                    <th className="p-2.5">الحالة</th>
                    <th className="p-2.5">إجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleExpenses.map((ex) => {
                    const st = STATUS_LABELS[ex.status] || { label: ex.status, cls: 'bg-slate-100 text-slate-700' };
                    return (
                      <tr key={ex.id}>
                        <td className="p-2.5 font-mono text-xs">
                          <div>{ex.expenseNumber}</div>
                          {ex.linkedRepTransferId && (
                            <button
                              type="button"
                              onClick={() => setLedgerTransferId(ex.linkedRepTransferId!)}
                              className="mt-0.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#EEF3FA] hover:bg-[#DCE6F5] text-[#003589] text-[10px] font-mono font-bold cursor-pointer"
                            >
                              <ArrowLeftRight className="w-2.5 h-2.5" />
                              {ex.linkedRepTransferNumber || ex.linkedRepTransferId}
                            </button>
                          )}
                        </td>
                        <td className="p-2.5">{ex.expenseDate}</td>
                        <td className="p-2.5 font-medium">{ex.representativeName}</td>
                        <td className="p-2.5">{ex.category}</td>
                        <td className="p-2.5 font-bold">{fmtMoney(ex.amount)}</td>
                        <td className="p-2.5 text-slate-600">{ex.description || '-'}</td>
                        <td className="p-2.5">
                          <span className={`text-xs px-2 py-0.5 rounded-lg ${st.cls}`}>{st.label}</span>
                        </td>
                        <td className="p-2.5">
                          {ex.status === 'pending' && canApproveExpense ? (
                            <div className="flex gap-1">
                              <button
                                onClick={async () => {
                                  try {
                                    await treasuryApi.approveExpense(ex.id);
                                    showNotice('تم اعتماد المصروف وخصمه من العهدة وتسجيله مرة واحدة في المصروفات');
                                    await refreshAll();
                                  } catch (err: any) {
                                    setError(err?.message || 'فشل الاعتماد');
                                  }
                                }}
                                className="px-2 py-1 rounded-lg bg-emerald-600 text-white text-xs cursor-pointer"
                              >
                                اعتماد
                              </button>
                              <button
                                onClick={() => setReasonModal({ kind: 'reject_expense', id: ex.id, label: `رفض المصروف ${ex.expenseNumber}` })}
                                className="px-2 py-1 rounded-lg bg-rose-100 text-rose-700 text-xs cursor-pointer"
                              >
                                رفض
                              </button>
                            </div>
                          ) : (
                            <span className="text-xs text-slate-400">{ex.reviewedByName || '-'}</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {expenses.length === 0 && (
                    <tr><td colSpan={8} className="p-5 text-center text-slate-400">لا توجد مصروفات عهدة</td></tr>
                  )}
                </tbody>
              </table>
              )}
            </InfiniteScrollSection>
          </div>

          {/* Settlements */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-5 space-y-3">
            <h3 className="font-bold text-slate-900">تسويات ومرتجعات العهد المالية</h3>
            <InfiniteScrollSection items={settlements} getKey={(s) => String(s.id)} serverEntity="rep_custody_settlements" className="overflow-x-auto max-h-[60vh] overflow-y-auto">
              {(visibleSettlements) => (
              <table className="w-full text-sm text-right border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-y border-slate-200 text-slate-600 text-xs">
                    <th className="p-2.5">الرقم</th>
                    <th className="p-2.5">التاريخ</th>
                    <th className="p-2.5">المندوب</th>
                    <th className="p-2.5">النوع</th>
                    <th className="p-2.5">المبلغ</th>
                    <th className="p-2.5">المستند المرجعي</th>
                    <th className="p-2.5">الحالة</th>
                    <th className="p-2.5">إجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleSettlements.map((s) => {
                    const st = STATUS_LABELS[s.status] || { label: s.status, cls: 'bg-slate-100 text-slate-700' };
                    return (
                      <tr key={s.id}>
                        <td className="p-2.5 font-mono text-xs">
                          <div>{s.settlementNumber}</div>
                          {s.linkedRepTransferId && (
                            <button
                              type="button"
                              onClick={() => setLedgerTransferId(s.linkedRepTransferId!)}
                              className="mt-0.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#EEF3FA] hover:bg-[#DCE6F5] text-[#003589] text-[10px] font-mono font-bold cursor-pointer"
                            >
                              <ArrowLeftRight className="w-2.5 h-2.5" />
                              {s.linkedRepTransferNumber || s.linkedRepTransferId}
                            </button>
                          )}
                        </td>
                        <td className="p-2.5">{s.settlementDate}</td>
                        <td className="p-2.5 font-medium">{s.representativeName}</td>
                        <td className="p-2.5">{s.settlementType}</td>
                        <td className="p-2.5 font-bold">{fmtMoney(s.amount)}</td>
                        <td className="p-2.5 font-mono text-xs">{s.relatedDocNumber || '-'}</td>
                        <td className="p-2.5">
                          <span className={`text-xs px-2 py-0.5 rounded-lg ${st.cls}`}>{st.label}</span>
                        </td>
                        <td className="p-2.5">
                          {s.status === 'pending' && canApproveSettlement ? (
                            <div className="flex gap-1">
                              <button
                                onClick={async () => {
                                  try {
                                    await treasuryApi.approveSettlement(s.id);
                                    showNotice('تم اعتماد التسوية وتحديث رصيد العهدة');
                                    await refreshAll();
                                  } catch (err: any) {
                                    setError(err?.message || 'فشل الاعتماد');
                                  }
                                }}
                                className="px-2 py-1 rounded-lg bg-emerald-600 text-white text-xs cursor-pointer"
                              >
                                اعتماد
                              </button>
                              <button
                                onClick={() => setReasonModal({ kind: 'reject_settlement', id: s.id, label: `رفض التسوية ${s.settlementNumber}` })}
                                className="px-2 py-1 rounded-lg bg-rose-100 text-rose-700 text-xs cursor-pointer"
                              >
                                رفض
                              </button>
                            </div>
                          ) : (
                            <span className="text-xs text-slate-400">{s.reviewedByName || '-'}</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {settlements.length === 0 && (
                    <tr><td colSpan={8} className="p-5 text-center text-slate-400">لا توجد تسويات عهدة</td></tr>
                  )}
                </tbody>
              </table>
              )}
            </InfiniteScrollSection>
          </div>
        </div>
      )}

      {/* TAB 4: REP CUSTODY STATEMENT */}
      {tab === 'statement' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
            <h2 className="text-lg font-bold text-slate-900">
              {showUnifiedStatement ? 'كشف حساب المندوب الموحد (بضاعة + مالية)' : 'كشف حساب العهدة المالية للمندوب'}
            </h2>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setShowUnifiedStatement((prev) => !prev)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#003589] hover:bg-[#011E58] text-white text-xs font-semibold cursor-pointer"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
                {showUnifiedStatement ? 'العودة للكشف المالي التفصيلي' : 'عرض كشف الحساب الموحد'}
              </button>
              {!showUnifiedStatement && (
              <>
              <button
                onClick={exportStatementExcel}
                disabled={!statement}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" /> تصدير Excel
              </button>
              <button
                type="button"
                disabled={!statement}
                onClick={() => {
                  if (!statement) return;
                  const repObj = representatives.find((r) => r.id === stmtRepId);
                  const period =
                    stmtDateFrom || stmtDateTo
                      ? `${stmtDateFrom || '—'} → ${stmtDateTo || '—'}`
                      : undefined;
                  setStatementPrintData({
                    title: 'كشف حساب العهدة المالية للمندوب',
                    docNumber: repObj?.code || stmtRepId || 'CUSTODY',
                    docType: 'كشف حساب عهدة',
                    date: todayStr(),
                    statementPeriod: period,
                    partyName: repObj?.name || 'مندوب',
                    partyPhone: repObj?.phone,
                    representativeName: repObj?.name,
                    previousBalance: statement.summary.openingBalance,
                    currentBalance: statement.summary.closingBalance,
                    grandTotal: statement.summary.closingBalance,
                    statementRows: statement.entries.map((e) => ({
                      date: e.entryDate,
                      docNumber: e.entryNumber,
                      type: CUSTODY_ENTRY_LABELS[e.entryType] || e.entryType,
                      description: e.notes || '',
                      debit: e.direction === 'in' ? e.amount : 0,
                      credit: e.direction === 'out' ? e.amount : 0,
                      balanceAfter: e.runningBalance ?? e.balanceAfter,
                    })),
                    tableHeaders: ['م', 'نوع الحركة والبيان', 'التاريخ', 'العدد', 'داخل (+)', 'خارج (-)', 'الرصيد'],
                    items: statement.entries.map((e) => ({
                      name: `${CUSTODY_ENTRY_LABELS[e.entryType] || e.entryType} (${e.entryNumber}) ${e.notes ? `- ${e.notes}` : ''}`.trim(),
                      unit: e.entryDate,
                      quantity: 1,
                      price: e.direction === 'in' ? e.amount : 0,
                      discount: e.direction === 'out' ? e.amount : 0,
                      total: e.runningBalance ?? e.balanceAfter,
                    })),
                    notes: `رصيد افتتاحي: ${fmtMoney(statement.summary.openingBalance)} | رصيد نهائي: ${fmtMoney(statement.summary.closingBalance)}`,
                  });
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                <Printer className="w-3.5 h-3.5" /> طباعة / PDF
              </button>
              </>
              )}
            </div>
          </div>

          {showUnifiedStatement ? (
            <UnifiedRepStatementView initialRepId={stmtRepId} />
          ) : (
          <>

          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 print:hidden">
            <select
              value={stmtRepId}
              onChange={(e) => setStmtRepId(e.target.value)}
              className="px-3 py-2 border border-slate-300 rounded-xl text-xs"
            >
              <option value="">اختر المندوب</option>
              {representatives.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
            <input type="date" value={stmtDateFrom} onChange={(e) => setStmtDateFrom(e.target.value)} className="px-2 py-2 border border-slate-300 rounded-xl text-xs" />
            <input type="date" value={stmtDateTo} onChange={(e) => setStmtDateTo(e.target.value)} className="px-2 py-2 border border-slate-300 rounded-xl text-xs" />
            <select value={stmtEntryType} onChange={(e) => setStmtEntryType(e.target.value)} className="px-2 py-2 border border-slate-300 rounded-xl text-xs">
              <option value="">كل الحركات</option>
              {Object.entries(CUSTODY_ENTRY_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
            <input value={stmtInvoiceNo} onChange={(e) => setStmtInvoiceNo(e.target.value)} placeholder="رقم الفاتورة" className="px-2 py-2 border border-slate-300 rounded-xl text-xs" />
            <input value={stmtTransferNo} onChange={(e) => setStmtTransferNo(e.target.value)} placeholder="رقم التحويل" className="px-2 py-2 border border-slate-300 rounded-xl text-xs" />
          </div>

          {statement && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-slate-50 border">
                  <div className="text-slate-500">رصيد افتتاحي</div>
                  <div className="font-bold text-sm mt-1">{fmtMoney(statement.summary.openingBalance)}</div>
                </div>
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                  <div className="text-emerald-700">+ عهد مستلمة</div>
                  <div className="font-bold text-sm mt-1 text-emerald-900">{fmtMoney(statement.summary.handoversIn)}</div>
                </div>
                <div className="p-3 rounded-xl bg-sky-50 border border-sky-200">
                  <div className="text-sky-700">+ تحصيلات عملاء</div>
                  <div className="font-bold text-sm mt-1 text-sky-900">{fmtMoney(statement.summary.collectionsIn)}</div>
                </div>
                <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200">
                  <div className="text-indigo-700">+ تحويلات مستلمة</div>
                  <div className="font-bold text-sm mt-1 text-indigo-900">{fmtMoney(statement.summary.transfersIn)}</div>
                </div>
                <div className="p-3 rounded-xl bg-orange-50 border border-orange-200">
                  <div className="text-orange-700">- توريدات للخزائن</div>
                  <div className="font-bold text-sm mt-1 text-orange-900">{fmtMoney(statement.summary.depositsOut)}</div>
                </div>
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
                  <div className="text-amber-700">- مصروفات معتمدة</div>
                  <div className="font-bold text-sm mt-1 text-amber-900">{fmtMoney(statement.summary.expensesOut)}</div>
                </div>
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
                  <div className="text-rose-700">- تسويات ومرتجعات</div>
                  <div className="font-bold text-sm mt-1 text-rose-900">{fmtMoney(statement.summary.settlementsAndReturnsOut)}</div>
                </div>
                <div className="p-3 rounded-xl bg-slate-900 text-white">
                  <div className="text-slate-300">= رصيد العهدة النهائي</div>
                  <div className="font-bold text-base mt-1 text-emerald-300">{fmtMoney(statement.summary.closingBalance)}</div>
                </div>
              </div>

              <InfiniteScrollSection
                items={statement.entries}
                getKey={(e) => String(e.id)}
                serverEntity="rep_custody_ledger"
                serverEnabled={Boolean(stmtRepId || statement.representative?.id)}
                serverDateFrom={stmtDateFrom}
                serverDateTo={stmtDateTo}
                serverSearch={stmtInvoiceNo || stmtTransferNo}
                serverFilters={{
                  representativeId: stmtRepId || statement.representative?.id,
                  entryType: stmtEntryType && stmtEntryType !== 'all' ? stmtEntryType : undefined,
                }}
                resetKey={`custody-stmt-${stmtRepId || statement.representative?.id || ''}-${stmtDateFrom}-${stmtDateTo}-${stmtEntryType}`}
                className="overflow-x-auto max-h-[60vh] overflow-y-auto"
              >
                {(visibleStatementEntries) => (
                <table className="w-full text-sm text-right border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-y border-slate-200 text-slate-600 text-xs">
                      <th className="p-2.5">التاريخ</th>
                      <th className="p-2.5">رقم الحركة</th>
                      <th className="p-2.5">البيان</th>
                      <th className="p-2.5">داخل (+)</th>
                      <th className="p-2.5">خارج (-)</th>
                      <th className="p-2.5">الرصيد</th>
                      <th className="p-2.5">المرجع</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visibleStatementEntries.map((e) => (
                      <tr key={e.id}>
                        <td className="p-2.5">{e.entryDate}</td>
                        <td className="p-2.5 font-mono text-xs">{e.entryNumber}</td>
                        <td className="p-2.5">{CUSTODY_ENTRY_LABELS[e.entryType] || e.entryType} — {e.notes}</td>
                        <td className="p-2.5 text-emerald-700 font-semibold">{e.direction === 'in' ? fmtMoney(e.amount) : '-'}</td>
                        <td className="p-2.5 text-rose-700 font-semibold">{e.direction === 'out' ? fmtMoney(e.amount) : '-'}</td>
                        <td className="p-2.5 font-bold">{fmtMoney(e.runningBalance ?? e.balanceAfter)}</td>
                        <td className="p-2.5 font-mono text-xs">
                          <div>{e.relatedTransferNumber || e.relatedInvoiceNumber || e.relatedCustomerName || '-'}</div>
                          {e.linkedRepTransferId && (
                            <button
                              type="button"
                              onClick={() => setLedgerTransferId(e.linkedRepTransferId!)}
                              className="mt-0.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#EEF3FA] hover:bg-[#DCE6F5] text-[#003589] text-[10px] font-mono font-bold cursor-pointer"
                            >
                              <ArrowLeftRight className="w-2.5 h-2.5" />
                              {e.linkedRepTransferNumber || e.linkedRepTransferId}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {statement.entries.length === 0 && (
                      <tr><td colSpan={7} className="p-5 text-center text-slate-400">لا توجد حركات مطابقة للفلاتر</td></tr>
                    )}
                  </tbody>
                </table>
                )}
              </InfiniteScrollSection>
            </>
          )}
          </>
          )}
        </div>
      )}

      {/* TAB 5: CENTRAL MONEY MOVEMENTS */}
      {tab === 'movements' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold text-slate-900">حركة الأموال المركزية (القيد المزدوج)</h2>
            <div className="flex flex-wrap gap-2">
              <input value={movementSearch} onChange={(e) => setMovementSearch(e.target.value)} placeholder="بحث برقم القيد / المستند..." className="px-3 py-1.5 border border-slate-300 rounded-xl text-xs" />
              <select value={movementCashboxId} onChange={(e) => setMovementCashboxId(e.target.value)} className="px-2 py-1.5 border border-slate-300 rounded-xl text-xs">
                <option value="">كل الخزائن</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
              <input type="date" value={movementDateFrom} onChange={(e) => setMovementDateFrom(e.target.value)} className="px-2 py-1.5 border border-slate-300 rounded-xl text-xs" />
              <input type="date" value={movementDateTo} onChange={(e) => setMovementDateTo(e.target.value)} className="px-2 py-1.5 border border-slate-300 rounded-xl text-xs" />
              <button onClick={loadMovements} className="px-3 py-1.5 rounded-xl bg-slate-900 text-white text-xs cursor-pointer">تطبيق</button>
            </div>
          </div>

          <InfiniteScrollSection items={movements} getKey={(m) => String(m.id)} serverEntity="treasury_ledger" className="overflow-x-auto max-h-[65vh] overflow-y-auto">
            {(visibleMovements) => (
            <table className="w-full text-sm text-right border-collapse">
              <thead>
                <tr className="bg-slate-50 border-y border-slate-200 text-slate-600 text-xs">
                  <th className="p-2.5">التاريخ</th>
                  <th className="p-2.5">رقم القيد</th>
                  <th className="p-2.5">الحساب</th>
                  <th className="p-2.5">مدين (+)</th>
                  <th className="p-2.5">دائن (-)</th>
                  <th className="p-2.5">الرصيد بعد</th>
                  <th className="p-2.5">البيان</th>
                  <th className="p-2.5">أرباح وخسائر؟</th>
                  <th className="p-2.5">المستخدم</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleMovements.map((m) => (
                  <tr key={m.id} className={m.isReversal ? 'bg-red-50/40' : ''}>
                    <td className="p-2.5 text-xs">{m.entryDate}</td>
                    <td className="p-2.5 font-mono text-xs">{m.entryNumber}</td>
                    <td className="p-2.5 font-medium">{m.cashboxName}</td>
                    <td className="p-2.5 text-emerald-700 font-semibold">{m.debit > 0 ? fmtMoney(m.debit) : '-'}</td>
                    <td className="p-2.5 text-rose-700 font-semibold">{m.credit > 0 ? fmtMoney(m.credit) : '-'}</td>
                    <td className="p-2.5 font-bold">{fmtMoney(m.balanceAfter)}</td>
                    <td className="p-2.5 text-xs text-slate-700">{m.description}</td>
                    <td className="p-2.5 text-xs">{m.affectsPnl ? 'نعم' : 'لا'}</td>
                    <td className="p-2.5 text-xs text-slate-500">{m.createdByName}</td>
                  </tr>
                ))}
                {movements.length === 0 && (
                  <tr><td colSpan={9} className="p-5 text-center text-slate-400">لا توجد قيود مسجلة</td></tr>
                )}
              </tbody>
            </table>
            )}
          </InfiniteScrollSection>
        </div>
      )}

      {/* TAB 6: 10 REPORTS & RECONCILIATION */}
      {tab === 'reports' && canViewReports && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-bold text-slate-900">التقارير الرقابية العشرة والمطابقة الدورية</h2>
              <button
                onClick={() => {
                  setReconForm({
                    cashboxId: companyCashAndBanks[0]?.id || '',
                    physicalBalance: '',
                    reconciliationDate: todayStr(),
                    notes: '',
                  });
                  setReconModalOpen(true);
                }}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold cursor-pointer"
              >
                <Scale className="w-4 h-4" /> تسجيل جرد ومطابقة خزينة
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {[
                ['overview', '2. إجمالي أموال الشركة'],
                ['balances', '1. أرصدة الخزائن'],
                ['transfers', '3. التحويلات'],
                ['open_custody', '4. العهد المفتوحة'],
                ['custody_moves', '5. حركة العهد'],
                ['deposits', '6. التوريدات اليومية'],
                ['bank_ops', '7. الإيداع والسحب البنكي'],
                ['in_transit', '8. تحويلات بانتظار الاستلام'],
                ['reconciliations', '9. فروقات المطابقة'],
                ['audit', '10. سجل التدقيق'],
              ].map(([k, lbl]) => (
                <button
                  key={k}
                  onClick={() => setReportSubTab(k as any)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                    reportSubTab === k ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          {reports && (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-5 space-y-4">
              {reports.legacyInTransitReview && (reports.legacyInTransitReview.currentBalance > 0 || reports.legacyInTransitReview.pendingLegacyTransfers.length > 0) && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold">تنبيه مراجعة تاريخية: يوجد رصيد/معاملات سابقة في الحساب الملغى «أموال بالطريق»</div>
                    <div className="mt-0.5">
                      الرصيد التاريخي المحفوظ: <strong className="font-mono">{fmtMoney(reports.legacyInTransitReview.currentBalance)}</strong>
                      {' · '}
                      تحويلات تاريخية معلقة: <strong>{reports.legacyInTransitReview.pendingLegacyTransfers.length}</strong>
                      {' — لم يتم حذف أو تعديل أي سجل تلقائياً.'}
                    </div>
                  </div>
                  {currentUser?.role === 'admin' && reports.legacyInTransitReview.currentBalance > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setLegacySettleForm({
                          targetCashboxId: primaryAccount?.id || companyCashAndBanks[0]?.id || '',
                          amount: String(reports.legacyInTransitReview!.currentBalance),
                          reason: 'تسوية رصيد تاريخي من الحساب الملغى إلى خزينة نشطة',
                        });
                        setLegacySettleModalOpen(true);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-800 text-white font-bold cursor-pointer shrink-0"
                    >
                      تسوية الرصيد إلى خزينة نشطة
                    </button>
                  )}
                </div>
              )}
              {reportSubTab === 'overview' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                  <div className="p-4 rounded-xl bg-slate-50 border">
                    <div className="text-xs text-slate-500">
                      الخزائن النقدية {reports.primaryCashboxName ? `(الرئيسية: ${reports.primaryCashboxName})` : ''}
                    </div>
                    <div className="text-lg font-bold mt-1">{fmtMoney(reports.totalFundsBreakdown.companyCashBalance)}</div>
                  </div>
                  <div className="p-4 rounded-xl bg-sky-50 border border-sky-200">
                    <div className="text-xs text-sky-700">البنوك والمحافظ</div>
                    <div className="text-lg font-bold mt-1 text-sky-900">{fmtMoney(reports.totalFundsBreakdown.bankAndWalletBalance)}</div>
                  </div>
                  <div className="p-4 rounded-xl bg-cyan-50 border border-cyan-200">
                    <div className="text-xs text-cyan-700">خزائن الموظفين</div>
                    <div className="text-lg font-bold mt-1 text-cyan-900">{fmtMoney(reports.totalFundsBreakdown.employeeCashboxBalance || 0)}</div>
                  </div>
                  <div className="p-4 rounded-xl bg-amber-50 border border-amber-200">
                    <div className="text-xs text-amber-700">خزائن المندوبين</div>
                    <div className="text-lg font-bold mt-1 text-amber-900">{fmtMoney(reports.totalFundsBreakdown.repCustodyBalance)}</div>
                  </div>
                  <div className="p-4 rounded-xl bg-emerald-600 text-white">
                    <div className="text-xs text-emerald-100">الإجمالي الكلي لأموال الشركة</div>
                    <div className="text-lg font-bold mt-1">{fmtMoney(reports.totalFundsBreakdown.totalCompanyFunds)}</div>
                  </div>
                </div>
              )}

              {reportSubTab === 'balances' && (
                <InfiniteScrollSection items={reports.allCashboxesBalances} getKey={(a) => String(a.id)} className="overflow-x-auto max-h-[60vh] overflow-y-auto">
                  {(visibleBalances) => (
                  <table className="w-full text-sm text-right">
                    <thead><tr className="bg-slate-50 text-xs text-slate-600"><th className="p-2.5">الكود</th><th className="p-2.5">الحساب</th><th className="p-2.5">النوع</th><th className="p-2.5">الرصيد</th></tr></thead>
                    <tbody className="divide-y">{visibleBalances.map((a) => (
                      <tr key={a.id}><td className="p-2.5 font-mono text-xs">{a.accountCode}</td><td className="p-2.5 font-medium">{a.name}</td><td className="p-2.5">{SUBTYPE_LABELS[a.subtype]}</td><td className="p-2.5 font-bold">{fmtMoney(a.currentBalance)}</td></tr>
                    ))}</tbody>
                  </table>
                  )}
                </InfiniteScrollSection>
              )}

              {(reportSubTab === 'transfers' || reportSubTab === 'deposits' || reportSubTab === 'bank_ops' || reportSubTab === 'in_transit') && (() => {
                const list =
                  reportSubTab === 'transfers' ? reports.cashboxTransfers
                  : reportSubTab === 'deposits' ? reports.dailyDeposits
                  : reportSubTab === 'bank_ops' ? reports.bankOperations
                  : reports.pendingInTransit;
                return (
                  <InfiniteScrollSection items={list} getKey={(t) => String(t.id)} resetKey={reportSubTab} className="overflow-x-auto max-h-[60vh] overflow-y-auto">
                    {(visibleList) => (
                    <table className="w-full text-sm text-right">
                      <thead><tr className="bg-slate-50 text-xs text-slate-600"><th className="p-2.5">الرقم</th><th className="p-2.5">التاريخ</th><th className="p-2.5">من</th><th className="p-2.5">إلى</th><th className="p-2.5">المبلغ</th><th className="p-2.5">الحالة</th></tr></thead>
                      <tbody className="divide-y">{visibleList.map((t) => (
                        <tr key={t.id}><td className="p-2.5 font-mono text-xs">{t.transferNumber}</td><td className="p-2.5">{t.transferDate}</td><td className="p-2.5">{t.sourceCashboxName}</td><td className="p-2.5">{t.targetCashboxName}</td><td className="p-2.5 font-bold">{fmtMoney(t.amount)}</td><td className="p-2.5">{STATUS_LABELS[t.status]?.label || t.status}</td></tr>
                      ))}</tbody>
                    </table>
                    )}
                  </InfiniteScrollSection>
                );
              })()}

              {reportSubTab === 'open_custody' && (
                <InfiniteScrollSection items={reports.openRepCustody} getKey={(r, i) => `${r.accountCode}-${i}`} className="overflow-x-auto max-h-[60vh] overflow-y-auto">
                  {(visibleCustody) => (
                  <table className="w-full text-sm text-right">
                    <thead><tr className="bg-slate-50 text-xs text-slate-600"><th className="p-2.5">الكود</th><th className="p-2.5">المندوب / العهدة</th><th className="p-2.5">الرصيد المفتوح</th></tr></thead>
                    <tbody className="divide-y">{visibleCustody.map((r, i) => (
                      <tr key={i}><td className="p-2.5 font-mono text-xs">{r.accountCode}</td><td className="p-2.5 font-medium">{r.name}</td><td className="p-2.5 font-bold text-amber-800">{fmtMoney(r.currentBalance)}</td></tr>
                    ))}</tbody>
                  </table>
                  )}
                </InfiniteScrollSection>
              )}

              {reportSubTab === 'custody_moves' && (
                <InfiniteScrollSection items={reports.repCustodyMovement} getKey={(m) => String(m.id)} className="overflow-x-auto max-h-[60vh] overflow-y-auto">
                  {(visibleMoves) => (
                  <table className="w-full text-sm text-right">
                    <thead><tr className="bg-slate-50 text-xs text-slate-600"><th className="p-2.5">التاريخ</th><th className="p-2.5">المندوب</th><th className="p-2.5">النوع</th><th className="p-2.5">الاتجاه</th><th className="p-2.5">المبلغ</th><th className="p-2.5">الرصيد بعد</th></tr></thead>
                    <tbody className="divide-y">{visibleMoves.map((m) => (
                      <tr key={m.id}><td className="p-2.5">{m.entryDate}</td><td className="p-2.5">{m.representativeName}</td><td className="p-2.5">{CUSTODY_ENTRY_LABELS[m.entryType] || m.entryType}</td><td className="p-2.5">{m.direction === 'in' ? 'داخل' : 'خارج'}</td><td className="p-2.5 font-bold">{fmtMoney(m.amount)}</td><td className="p-2.5">{fmtMoney(m.balanceAfter)}</td></tr>
                    ))}</tbody>
                  </table>
                  )}
                </InfiniteScrollSection>
              )}

              {reportSubTab === 'reconciliations' && (
                <InfiniteScrollSection items={reports.reconciliationVariances} getKey={(r) => String(r.id)} serverEntity="treasury_reconciliations" className="overflow-x-auto max-h-[60vh] overflow-y-auto">
                  {(visibleReconciliations) => (
                  <table className="w-full text-sm text-right">
                    <thead><tr className="bg-slate-50 text-xs text-slate-600"><th className="p-2.5">الرقم</th><th className="p-2.5">الخزينة</th><th className="p-2.5">دفتري</th><th className="p-2.5">فعلي</th><th className="p-2.5">الفرق</th><th className="p-2.5">النتيجة</th><th className="p-2.5">الملاحظات</th></tr></thead>
                    <tbody className="divide-y">{visibleReconciliations.map((r) => (
                      <tr key={r.id}>
                        <td className="p-2.5 font-mono text-xs">{r.reconciliationNumber}</td>
                        <td className="p-2.5 font-medium">{r.cashboxName}</td>
                        <td className="p-2.5">{fmtMoney(r.bookBalance)}</td>
                        <td className="p-2.5">{fmtMoney(r.physicalBalance)}</td>
                        <td className={`p-2.5 font-bold ${r.varianceAmount < 0 ? 'text-rose-700' : r.varianceAmount > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>{fmtMoney(r.varianceAmount)}</td>
                        <td className="p-2.5">{r.varianceType === 'matched' ? 'مطابق' : r.varianceType === 'surplus' ? 'زيادة' : 'عجز'}</td>
                        <td className="p-2.5 text-xs">{r.notes || '-'}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                  )}
                </InfiniteScrollSection>
              )}

              {reportSubTab === 'audit' && (
                <InfiniteScrollSection items={reports.auditLogs} getKey={(a) => String(a.id)} className="overflow-x-auto max-h-[60vh] overflow-y-auto">
                  {(visibleAudit) => (
                  <table className="w-full text-sm text-right">
                    <thead><tr className="bg-slate-50 text-xs text-slate-600"><th className="p-2.5">الوقت</th><th className="p-2.5">المستخدم</th><th className="p-2.5">الإجراء</th><th className="p-2.5">التفاصيل</th></tr></thead>
                    <tbody className="divide-y">{visibleAudit.map((a) => (
                      <tr key={a.id}><td className="p-2.5 font-mono text-xs">{a.timestamp?.slice(0, 19).replace('T', ' ')}</td><td className="p-2.5">{a.userName}</td><td className="p-2.5 font-mono text-xs">{a.action}</td><td className="p-2.5 text-xs">{a.details}</td></tr>
                    ))}</tbody>
                  </table>
                  )}
                </InfiniteScrollSection>
              )}
            </div>
          )}
        </div>
      )}

      {/* MODALS */}
      <Modal isOpen={accountModalOpen} onClose={() => setAccountModalOpen(false)} title={editingAccount ? 'تعديل خزينة / حساب بنكي' : 'إضافة خزينة / حساب بنكي'}>
        <form onSubmit={handleSaveAccount} className="space-y-3" dir="rtl">
          <input required value={accForm.name} onChange={(e) => setAccForm({ ...accForm, name: e.target.value })} placeholder="اسم الخزينة أو الحساب البنكي" className="w-full px-3 py-2 border rounded-xl text-sm" />
          <select value={accForm.subtype} onChange={(e) => setAccForm({ ...accForm, subtype: e.target.value as TreasuryAccountSubtype })} className="w-full px-3 py-2 border rounded-xl text-sm">
            <option value="main_cashbox">خزينة رئيسية</option>
            <option value="sub_cashbox">خزينة فرعية</option>
            <option value="branch_cashbox">خزينة فرع</option>
            <option value="bank">حساب بنكي</option>
            <option value="ewallet">محفظة إلكترونية</option>
          </select>
          <input value={accForm.accountNumber} onChange={(e) => setAccForm({ ...accForm, accountNumber: e.target.value })} placeholder="رقم الحساب البنكي / المحفظة (اختياري)" className="w-full px-3 py-2 border rounded-xl text-sm" />
          {!editingAccount && (
            <input type="number" step="0.01" min="0" value={accForm.openingBalance} onChange={(e) => setAccForm({ ...accForm, openingBalance: e.target.value })} placeholder="الرصيد الافتتاحي" className="w-full px-3 py-2 border rounded-xl text-sm" />
          )}
          <input value={accForm.responsibleUserName} onChange={(e) => setAccForm({ ...accForm, responsibleUserName: e.target.value })} placeholder="اسم المسؤول عن الخزينة" className="w-full px-3 py-2 border rounded-xl text-sm" />
          <textarea value={accForm.notes} onChange={(e) => setAccForm({ ...accForm, notes: e.target.value })} placeholder="ملاحظات" className="w-full px-3 py-2 border rounded-xl text-sm" rows={2} />
          <label className="flex items-center gap-2 text-sm text-slate-800 bg-amber-50 border border-amber-200 px-3 py-2 rounded-xl cursor-pointer">
            <input
              type="checkbox"
              checked={accForm.isPrimary}
              disabled={Boolean(editingAccount && (editingAccount.isArchived || editingAccount.status !== 'active'))}
              onChange={(e) => setAccForm({ ...accForm, isPrimary: e.target.checked })}
            />
            <Star className="w-4 h-4 text-amber-600" />
            <span className="font-semibold">تعيين كخزنة رئيسية للنظام</span>
          </label>
          <button type="submit" className="w-full py-2.5 rounded-xl bg-emerald-600 text-white font-semibold cursor-pointer">حفظ</button>
        </form>
      </Modal>

      <Modal
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title={deleteTarget ? `حذف / أرشفة الخزينة «${deleteTarget.name}»` : ''}
      >
        {deleteTarget && (
          <div className="space-y-4 text-sm" dir="rtl">
            {deleteTarget.isPrimary ? (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-900">
                <div className="font-bold">لا يمكن حذف أو أرشفة الخزنة الرئيسية الحالية</div>
                <p className="mt-1 text-xs">
                  يرجى تعيين خزينة نشطة أخرى كخزنة رئيسية أولًا قبل حذف أو أرشفة «{deleteTarget.name}».
                </p>
              </div>
            ) : Math.abs(deleteTarget.currentBalance) > 0.009 ? (
              <div className="space-y-3">
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-300 text-rose-900">
                  <div className="font-bold">لا يمكن حذف خزينة تحتوي على رصيد غير صفري</div>
                  <p className="mt-1 text-xs">
                    الرصيد الحالي: <strong className="font-mono">{fmtMoney(deleteTarget.currentBalance)}</strong>. يرجى تحويل الرصيد إلى خزينة أخرى أولًا لتصفيرها.
                  </p>
                </div>
                {canCreateTransfer && (
                  <button
                    type="button"
                    onClick={() => {
                      const src = deleteTarget;
                      setDeleteTarget(null);
                      const fallbackTarget = operationalAccounts.find((a) => a.id !== src.id && !a.isArchived)?.id || '';
                      setTrfForm({
                        transferType: 'cashbox_to_cashbox',
                        sourceCashboxId: src.id,
                        targetCashboxId: fallbackTarget,
                        sourceRepId: '',
                        targetRepId: '',
                        amount: String(Math.abs(src.currentBalance)),
                        feeAmount: '0',
                        transferDate: todayStr(),
                        notes: `تصفية رصيد الخزينة «${src.name}» قبل الأرشفة`,
                        relatedDocType: '',
                        relatedDocId: '',
                        relatedDocNumber: '',
                        attachmentName: '',
                        sendNow: true,
                        confirmImmediately: canConfirmReceipt,
                      });
                      setTransferModalOpen(true);
                    }}
                    className="w-full py-2.5 rounded-xl bg-slate-900 text-white font-semibold cursor-pointer"
                  >
                    تحويل الرصيد لتصفير الخزينة الآن
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-800 text-xs leading-relaxed">
                  رصيد الخزينة صفري ({fmtMoney(0)}). إذا كانت لها حركات سابقة فسيتم <strong>أرشفتها بأمان</strong> مع الحفاظ الكامل على سجلها التاريخي؛ وإذا كانت فارغة تمامًا فسيتم حذفها نهائيًا.
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleDeleteOrArchiveAccount(deleteTarget)}
                    className="flex-1 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-semibold cursor-pointer"
                  >
                    تأكيد الحذف / الأرشفة
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(null)}
                    className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold cursor-pointer"
                  >
                    إلغاء
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal isOpen={transferModalOpen} onClose={() => setTransferModalOpen(false)} title="إنشاء تحويل مالي جديد">
        <form onSubmit={handleCreateTransfer} className="space-y-3" dir="rtl">
          <select value={trfForm.transferType} onChange={(e) => setTrfForm({ ...trfForm, transferType: e.target.value as TreasuryTransferType })} className="w-full px-3 py-2 border rounded-xl text-sm">
            {Object.entries(TRANSFER_TYPE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-slate-500">من حساب</label>
              <select required value={trfForm.sourceCashboxId} onChange={(e) => setTrfForm({ ...trfForm, sourceCashboxId: e.target.value })} className="w-full px-3 py-2 border rounded-xl text-sm mt-1">
                <option value="">اختر المصدر</option>
                {operationalAccounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({fmtMoney(a.currentBalance)})</option>)}
              </select>
            </div>
            <div>
              <label className="text-xs text-slate-500">إلى حساب</label>
              <select required value={trfForm.targetCashboxId} onChange={(e) => setTrfForm({ ...trfForm, targetCashboxId: e.target.value })} className="w-full px-3 py-2 border rounded-xl text-sm mt-1">
                <option value="">اختر المستلم</option>
                {operationalAccounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({fmtMoney(a.currentBalance)})</option>)}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <input required type="number" step="0.01" min="0.01" value={trfForm.amount} onChange={(e) => setTrfForm({ ...trfForm, amount: e.target.value })} placeholder="المبلغ" className="px-3 py-2 border rounded-xl text-sm" />
            <input type="number" step="0.01" min="0" value={trfForm.feeAmount} onChange={(e) => setTrfForm({ ...trfForm, feeAmount: e.target.value })} placeholder="رسوم التحويل" className="px-3 py-2 border rounded-xl text-sm" />
            <input type="date" value={trfForm.transferDate} onChange={(e) => setTrfForm({ ...trfForm, transferDate: e.target.value })} className="px-3 py-2 border rounded-xl text-sm" />
          </div>
          <input value={trfForm.attachmentName} onChange={(e) => setTrfForm({ ...trfForm, attachmentName: e.target.value })} placeholder="اسم / مرجع المرفق (اختياري)" className="w-full px-3 py-2 border rounded-xl text-sm" />
          <RelatedDocumentFields relatedDocType={trfForm.relatedDocType} relatedDocId={trfForm.relatedDocId} relatedDocNumber={trfForm.relatedDocNumber} onChange={(patch) => setTrfForm({ ...trfForm, ...patch })} />
          <textarea value={trfForm.notes} onChange={(e) => setTrfForm({ ...trfForm, notes: e.target.value })} placeholder="ملاحظات التحويل" className="w-full px-3 py-2 border rounded-xl text-sm" rows={2} />
          <div className="flex flex-wrap gap-4 text-xs">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={trfForm.sendNow} onChange={(e) => setTrfForm({ ...trfForm, sendNow: e.target.checked })} />
              إرسال أمر التحويل بانتظار الاستلام اليدوي
            </label>
            {canConfirmReceipt && (
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={trfForm.confirmImmediately} onChange={(e) => setTrfForm({ ...trfForm, confirmImmediately: e.target.checked, sendNow: e.target.checked || trfForm.sendNow })} />
                تأكيد استلام فوري
              </label>
            )}
          </div>
          <button type="submit" className="w-full py-2.5 rounded-xl bg-slate-900 text-white font-semibold cursor-pointer">تنفيذ التحويل</button>
        </form>
      </Modal>

      <Modal isOpen={handoverModalOpen} onClose={() => setHandoverModalOpen(false)} title="تسليم عهدة مالية لمندوب">
        <form onSubmit={handleHandover} className="space-y-3" dir="rtl">
          <select required value={handoverForm.sourceCashboxId} onChange={(e) => setHandoverForm({ ...handoverForm, sourceCashboxId: e.target.value })} className="w-full px-3 py-2 border rounded-xl text-sm">
            <option value="">اختر خزينة الصرف</option>
            {companyCashAndBanks.map((a) => <option key={a.id} value={a.id}>{a.name} ({fmtMoney(a.currentBalance)})</option>)}
          </select>
          <select required value={handoverForm.targetRepId} onChange={(e) => setHandoverForm({ ...handoverForm, targetRepId: e.target.value })} className="w-full px-3 py-2 border rounded-xl text-sm">
            <option value="">اختر المندوب</option>
            {representatives.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          <input required type="number" step="0.01" min="0.01" value={handoverForm.amount} onChange={(e) => setHandoverForm({ ...handoverForm, amount: e.target.value })} placeholder="مبلغ العهدة" className="w-full px-3 py-2 border rounded-xl text-sm" />
          <input type="date" value={handoverForm.transferDate} onChange={(e) => setHandoverForm({ ...handoverForm, transferDate: e.target.value })} className="w-full px-3 py-2 border rounded-xl text-sm" />
          <RelatedDocumentFields relatedDocType={handoverForm.relatedDocType} relatedDocId={handoverForm.relatedDocId} relatedDocNumber={handoverForm.relatedDocNumber} onChange={(patch) => setHandoverForm({ ...handoverForm, ...patch })} />
          <textarea value={handoverForm.notes} onChange={(e) => setHandoverForm({ ...handoverForm, notes: e.target.value })} placeholder="ملاحظات" className="w-full px-3 py-2 border rounded-xl text-sm" rows={2} />
          <button type="submit" className="w-full py-2.5 rounded-xl bg-emerald-600 text-white font-semibold cursor-pointer">تسليم العهدة</button>
        </form>
      </Modal>

      <Modal isOpen={collectionModalOpen} onClose={() => setCollectionModalOpen(false)} title="تحصيل عميل بعهدة المندوب">
        <form onSubmit={handleCollection} className="space-y-3" dir="rtl">
          <select required value={collectionForm.representativeId} onChange={(e) => setCollectionForm({ ...collectionForm, representativeId: e.target.value })} className="w-full px-3 py-2 border rounded-xl text-sm">
            <option value="">اختر المندوب</option>
            {representatives.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          <select required value={collectionForm.customerId} onChange={(e) => setCollectionForm({ ...collectionForm, customerId: e.target.value })} className="w-full px-3 py-2 border rounded-xl text-sm">
            <option value="">اختر العميل</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name} (الرصيد: {fmtMoney(c.currentBalance)})</option>)}
          </select>
          <input required type="number" step="0.01" min="0.01" value={collectionForm.amount} onChange={(e) => setCollectionForm({ ...collectionForm, amount: e.target.value })} placeholder="مبلغ التحصيل" className="w-full px-3 py-2 border rounded-xl text-sm" />
          <input type="date" value={collectionForm.collectionDate} onChange={(e) => setCollectionForm({ ...collectionForm, collectionDate: e.target.value })} className="w-full px-3 py-2 border rounded-xl text-sm" />
          <RelatedDocumentFields relatedDocType={collectionForm.relatedDocType} relatedDocId={collectionForm.relatedDocId} relatedDocNumber={collectionForm.relatedDocNumber} onChange={(patch) => setCollectionForm({ ...collectionForm, ...patch })} />
          <textarea value={collectionForm.notes} onChange={(e) => setCollectionForm({ ...collectionForm, notes: e.target.value })} placeholder="ملاحظات" className="w-full px-3 py-2 border rounded-xl text-sm" rows={2} />
          <button type="submit" className="w-full py-2.5 rounded-xl bg-sky-600 text-white font-semibold cursor-pointer">تسجيل التحصيل</button>
        </form>
      </Modal>

      <Modal isOpen={depositModalOpen} onClose={() => setDepositModalOpen(false)} title="توريد عهدة إلى خزينة الشركة">
        <form onSubmit={handleDeposit} className="space-y-3" dir="rtl">
          <select required value={depositForm.sourceRepId} onChange={(e) => setDepositForm({ ...depositForm, sourceRepId: e.target.value })} className="w-full px-3 py-2 border rounded-xl text-sm">
            <option value="">اختر المندوب</option>
            {representatives.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          <select required value={depositForm.targetCashboxId} onChange={(e) => setDepositForm({ ...depositForm, targetCashboxId: e.target.value })} className="w-full px-3 py-2 border rounded-xl text-sm">
            <option value="">اختر خزينة الاستلام</option>
            {companyCashAndBanks.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <input required type="number" step="0.01" min="0.01" value={depositForm.amount} onChange={(e) => setDepositForm({ ...depositForm, amount: e.target.value })} placeholder="مبلغ التوريد" className="w-full px-3 py-2 border rounded-xl text-sm" />
          <input type="date" value={depositForm.transferDate} onChange={(e) => setDepositForm({ ...depositForm, transferDate: e.target.value })} className="w-full px-3 py-2 border rounded-xl text-sm" />
          <RelatedDocumentFields relatedDocType={depositForm.relatedDocType} relatedDocId={depositForm.relatedDocId} relatedDocNumber={depositForm.relatedDocNumber} onChange={(patch) => setDepositForm({ ...depositForm, ...patch })} />
          <textarea value={depositForm.notes} onChange={(e) => setDepositForm({ ...depositForm, notes: e.target.value })} placeholder="ملاحظات" className="w-full px-3 py-2 border rounded-xl text-sm" rows={2} />
          <button type="submit" className="w-full py-2.5 rounded-xl bg-indigo-600 text-white font-semibold cursor-pointer">إرسال التوريد</button>
        </form>
      </Modal>

      <Modal isOpen={expenseModalOpen} onClose={() => setExpenseModalOpen(false)} title="طلب مصروف من عهدة المندوب">
        <form onSubmit={handleCreateExpense} className="space-y-3" dir="rtl">
          <select required value={expenseForm.representativeId} onChange={(e) => setExpenseForm({ ...expenseForm, representativeId: e.target.value })} className="w-full px-3 py-2 border rounded-xl text-sm">
            <option value="">اختر المندوب</option>
            {representatives.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          <input required value={expenseForm.category} onChange={(e) => setExpenseForm({ ...expenseForm, category: e.target.value })} placeholder="بند المصروف" className="w-full px-3 py-2 border rounded-xl text-sm" />
          <input required type="number" step="0.01" min="0.01" value={expenseForm.amount} onChange={(e) => setExpenseForm({ ...expenseForm, amount: e.target.value })} placeholder="المبلغ" className="w-full px-3 py-2 border rounded-xl text-sm" />
          <input type="date" value={expenseForm.expenseDate} onChange={(e) => setExpenseForm({ ...expenseForm, expenseDate: e.target.value })} className="w-full px-3 py-2 border rounded-xl text-sm" />
          <RelatedDocumentFields relatedDocType={expenseForm.relatedDocType} relatedDocId={expenseForm.relatedDocId} relatedDocNumber={expenseForm.relatedDocNumber} onChange={(patch) => setExpenseForm({ ...expenseForm, ...patch })} />
          <textarea value={expenseForm.description} onChange={(e) => setExpenseForm({ ...expenseForm, description: e.target.value })} placeholder="وصف المصروف" className="w-full px-3 py-2 border rounded-xl text-sm" rows={2} />
          <button type="submit" className="w-full py-2.5 rounded-xl bg-amber-600 text-white font-semibold cursor-pointer">إرسال للاعتماد</button>
        </form>
      </Modal>

      <Modal isOpen={settlementModalOpen} onClose={() => setSettlementModalOpen(false)} title="تسوية / مرتجع عهدة مالية">
        <form onSubmit={handleCreateSettlement} className="space-y-3" dir="rtl">
          <select required value={settlementForm.representativeId} onChange={(e) => setSettlementForm({ ...settlementForm, representativeId: e.target.value })} className="w-full px-3 py-2 border rounded-xl text-sm">
            <option value="">اختر المندوب</option>
            {representatives.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          <select value={settlementForm.settlementType} onChange={(e) => setSettlementForm({ ...settlementForm, settlementType: e.target.value as any })} className="w-full px-3 py-2 border rounded-xl text-sm">
            <option value="return_to_cashbox">رد مبلغ إلى خزينة الشركة</option>
            <option value="adjustment_out">تسوية خصم من العهدة</option>
            <option value="adjustment_in">تسوية إضافة للعهدة</option>
            <option value="shortage_settlement">تسوية عجز عهدة</option>
          </select>
          {settlementForm.settlementType === 'return_to_cashbox' && (
            <select value={settlementForm.counterpartyCashboxId} onChange={(e) => setSettlementForm({ ...settlementForm, counterpartyCashboxId: e.target.value })} className="w-full px-3 py-2 border rounded-xl text-sm">
              <option value="">اختر الخزينة المستلمة</option>
              {companyCashAndBanks.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          )}
          <input required type="number" step="0.01" min="0.01" value={settlementForm.amount} onChange={(e) => setSettlementForm({ ...settlementForm, amount: e.target.value })} placeholder="المبلغ" className="w-full px-3 py-2 border rounded-xl text-sm" />
          <RelatedDocumentFields relatedDocType={settlementForm.relatedDocType} relatedDocId={settlementForm.relatedDocId} relatedDocNumber={settlementForm.relatedDocNumber} onChange={(patch) => setSettlementForm({ ...settlementForm, ...patch })} />
          <textarea value={settlementForm.reason} onChange={(e) => setSettlementForm({ ...settlementForm, reason: e.target.value })} placeholder="سبب التسوية" className="w-full px-3 py-2 border rounded-xl text-sm" rows={2} />
          <button type="submit" className="w-full py-2.5 rounded-xl bg-slate-900 text-white font-semibold cursor-pointer">حفظ الطلب للاعتماد</button>
        </form>
      </Modal>

      <Modal isOpen={reconModalOpen} onClose={() => setReconModalOpen(false)} title="جرد ومطابقة خزينة (بدون تعديل مباشر للرصيد)">
        <form onSubmit={handleCreateReconciliation} className="space-y-3" dir="rtl">
          <select required value={reconForm.cashboxId} onChange={(e) => setReconForm({ ...reconForm, cashboxId: e.target.value })} className="w-full px-3 py-2 border rounded-xl text-sm">
            <option value="">اختر الخزينة</option>
            {accounts.filter((a) => !a.isSystem).map((a) => (
              <option key={a.id} value={a.id}>{a.name} — الدفتري: {fmtMoney(a.currentBalance)}</option>
            ))}
          </select>
          <input required type="number" step="0.01" min="0" value={reconForm.physicalBalance} onChange={(e) => setReconForm({ ...reconForm, physicalBalance: e.target.value })} placeholder="الرصيد الفعلي بالجرد" className="w-full px-3 py-2 border rounded-xl text-sm" />
          <input type="date" value={reconForm.reconciliationDate} onChange={(e) => setReconForm({ ...reconForm, reconciliationDate: e.target.value })} className="w-full px-3 py-2 border rounded-xl text-sm" />
          <textarea value={reconForm.notes} onChange={(e) => setReconForm({ ...reconForm, notes: e.target.value })} placeholder="ملاحظات الجرد وتفسير أي فرق" className="w-full px-3 py-2 border rounded-xl text-sm" rows={2} />
          <button type="submit" className="w-full py-2.5 rounded-xl bg-slate-900 text-white font-semibold cursor-pointer">تسجيل المطابقة</button>
        </form>
      </Modal>

      <Modal isOpen={Boolean(auditModalTransfer)} onClose={() => setAuditModalTransfer(null)} title={`سجل تتبع التحويل ${auditModalTransfer?.transferNumber || ''}`}>
        <div className="space-y-2 text-sm" dir="rtl">
          {(auditModalTransfer?.auditTrail || []).map((item, idx) => (
            <div key={idx} className="p-3 rounded-xl bg-slate-50 border border-slate-200">
              <div className="flex justify-between text-xs text-slate-500">
                <span className="font-bold text-slate-800">{item.byName} ({item.action})</span>
                <span>{item.at?.slice(0, 19).replace('T', ' ')}</span>
              </div>
              <div className="mt-1 text-slate-700">{item.note}</div>
            </div>
          ))}
        </div>
      </Modal>

      <Modal isOpen={Boolean(reasonModal)} onClose={() => setReasonModal(null)} title={reasonModal?.label || ''}>
        <form onSubmit={handleConfirmReasonAction} className="space-y-3" dir="rtl">
          <textarea required value={reasonText} onChange={(e) => setReasonText(e.target.value)} placeholder="اكتب السبب الموثّق..." className="w-full px-3 py-2 border rounded-xl text-sm" rows={3} />
          <button type="submit" className="w-full py-2.5 rounded-xl bg-rose-600 text-white font-semibold cursor-pointer">تأكيد التنفيذ</button>
        </form>
      </Modal>

      <Modal
        isOpen={legacySettleModalOpen}
        onClose={() => setLegacySettleModalOpen(false)}
        title="تسوية الرصيد التاريخي للحساب الملغى"
      >
        <form onSubmit={handleSettleLegacyInTransit} className="space-y-3 text-sm" dir="rtl">
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs leading-relaxed">
            سيتم إنشاء قيد تسوية محاسبي مزدوج موثّق لنقل الرصيد من السجل التاريخي القديم إلى الخزينة النشطة المختارة دون حذف أي حركات سابقة.
          </div>
          <div>
            <label className="block text-xs font-bold mb-1">الخزينة المستهدفة النشطة</label>
            <select
              required
              value={legacySettleForm.targetCashboxId}
              onChange={(e) => setLegacySettleForm({ ...legacySettleForm, targetCashboxId: e.target.value })}
              className="w-full px-3 py-2 border rounded-xl text-sm"
            >
              <option value="">-- اختر الخزينة --</option>
              {companyCashAndBanks.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({fmtMoney(a.currentBalance)})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-bold mb-1">مبلغ التسوية</label>
            <input
              type="number"
              step="0.01"
              min="0.01"
              max={reports?.legacyInTransitReview?.currentBalance || undefined}
              required
              value={legacySettleForm.amount}
              onChange={(e) => setLegacySettleForm({ ...legacySettleForm, amount: e.target.value })}
              className="w-full px-3 py-2 border rounded-xl text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-bold mb-1">السبب / البيان</label>
            <textarea
              required
              value={legacySettleForm.reason}
              onChange={(e) => setLegacySettleForm({ ...legacySettleForm, reason: e.target.value })}
              className="w-full px-3 py-2 border rounded-xl text-sm"
              rows={2}
            />
          </div>
          <button
            type="submit"
            disabled={settlingLegacy}
            className="w-full py-2.5 rounded-xl bg-amber-700 hover:bg-amber-800 disabled:opacity-60 text-white font-semibold cursor-pointer"
          >
            {settlingLegacy ? 'جاري التنفيذ...' : 'تأكيد التسوية الموثّقة'}
          </button>
        </form>
      </Modal>

      <PrintDocumentModal
        isOpen={Boolean(statementPrintData)}
        onClose={() => setStatementPrintData(null)}
        data={statementPrintData}
      />
      <TransferOrderLedgerModal
        isOpen={Boolean(ledgerTransferId)}
        transferId={ledgerTransferId}
        onClose={() => setLedgerTransferId(null)}
      />
    </div>
  );
};
