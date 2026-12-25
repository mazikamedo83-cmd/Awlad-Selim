import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Plus, Filter, Printer, Download, Eye, XCircle,
  CheckCircle, FileText, Calendar, ArrowLeftRight, DollarSign,
  Edit, AlertCircle, Check, History, Clock
} from 'lucide-react';
import { useData } from '../../../context/DataContext';
import { useAuth } from '../../../context/AuthContext';
import { useShortcuts } from '../../../context/ShortcutsContext';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleDateTime, formatLocaleNumber, translateSystemEntityName } from '../../../i18n/translator';
import { Invoice, InvoiceItem } from '../../../types';
import { NewSaleInvoiceModal } from './NewSaleInvoiceModal';
import { Modal } from '../../common/Modal';
import { DocumentActionFooter, SavedDocumentMeta } from '../../common/DocumentActionFooter';
import { PrintDocumentModal, PrintData } from '../../common/PrintDocument';
import { DualInvoicePrintModal } from '../../common/DualInvoicePrintModal';
import { ConfirmDialog } from '../../common/ConfirmDialog';
import { exportToExcel } from '../../common/ExcelExporter';
import { QuantityInput } from '../../common/QuantityInput';
import { ProductSearchSelect } from '../../common/ProductSearchSelect';
import {
  filterProductsByGroupCategory,
  LinkedGroupCategoryFilter,
  resolveGroupCategoryCascade,
} from '../../common/LinkedGroupCategoryFilter';
import { SearchableFilterSelect } from '../../common/SearchableFilterSelect';
import { EditableItemGrid } from '../../common/EditableItemGrid';
import { CustomerLastPricesBar } from '../../common/CustomerLastPricesBar';
import { UnifiedDataTable } from '../../common/UnifiedDataTable';
import { computeLineTotal } from '../../../utils/quantity';
import { computeInvoiceTotalPieces, formatTotalPiecesValue } from '../../../utils/dualInvoicePrint';
import { computeProductPurchaseCostVisibility } from '../../../utils/productCode';
import { formatCustomerPriceHistoryForDisplay } from '../../../utils/customerPriceHistory';
import { handleDocumentKeyDown, handleFormEnterAdvance } from '../../../utils/keyboardForm';
import {
  computeProductSellableQtyClient,
  isProductAvailableForStorefront,
} from '../../../utils/storefront';

export interface SalesInvoicesViewProps {
  initialStatusFilter?: 'all' | 'confirmed' | 'draft' | 'cancelled';
  initialOpenNew?: boolean;
  initialTab?: 'invoices' | 'quotes';
}

export const SalesInvoicesView: React.FC<SalesInvoicesViewProps> = ({
  initialStatusFilter = 'all',
  initialOpenNew = false,
  initialTab = 'invoices',
}) => {
  const {
    invoices,
    customers,
    products,
    productGroups,
    categories,
    warehouses,
    representatives,
    cashboxes,
    settings,
    cancelInvoice,
    confirmDraftInvoice,
    addInvoicePayment,
    editSalesInvoice,
    createSalesQuote,
    convertQuoteToInvoice,
    markInvoiceReviewed,
    getCustomerPriceHistory,
  } = useData();
  const { currentUser, hasPermission } = useAuth();
  const { registerHandler, consumePendingAction } = useShortcuts();
  const { t, isLtr, locale } = usePreferences();
  const fmt = (n: number) => formatLocaleNumber(n);
  const currencyLabel = t(settings.currency);
  const canManageSales =
    currentUser?.role === 'admin' || hasPermission('canManageSales');
  const canReviewInvoices =
    currentUser?.role === 'admin' ||
    hasPermission('canReviewRepInvoices') ||
    hasPermission('canManageSales') ||
    hasPermission('canApprove');
  const canEditSaleInvoice =
    currentUser?.role === 'admin' ||
    (hasPermission('canManageSales') && hasPermission('canEdit'));
  const canCollectInvoicePayment =
    currentUser?.role === 'admin' ||
    hasPermission('canManageSales') ||
    hasPermission('canManageCashboxes') ||
    hasPermission('canManageAccounts');
  const canPrintDoc =
    currentUser?.role === 'admin' || hasPermission('canPrint');
  const canViewPurchaseCost = computeProductPurchaseCostVisibility(currentUser, hasPermission);

  const [activeTab, setActiveTab] = useState<'invoices' | 'quotes'>(initialTab);
  const [isNewModalOpen, setIsNewModalOpen] = useState(initialOpenNew);
  const [actionMessage, setActionMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCustomerFilter, setSelectedCustomerFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'confirmed' | 'draft' | 'cancelled'>(initialStatusFilter);
  const [reviewFilter, setReviewFilter] = useState<'all' | 'needs_review' | 'reviewed'>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    setStatusFilter(initialStatusFilter);
  }, [initialStatusFilter]);

  useEffect(() => {
    if (initialOpenNew) {
      setIsNewModalOpen(true);
    }
  }, [initialOpenNew]);

  // Print modal state
  const [printData, setPrintData] = useState<PrintData | null>(null);
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
  const [dualPrintInvoice, setDualPrintInvoice] = useState<Invoice | null>(null);

  // Detail View modal state
  const [activeInvoice, setActiveInvoice] = useState<Invoice | null>(null);

  // Confirm Dialogs state (Cancel invoice / Confirm Draft)
  const [cancelTarget, setCancelTarget] = useState<Invoice | null>(null);
  const [confirmDraftTarget, setConfirmDraftTarget] = useState<Invoice | null>(null);
  const [isConfirmLoading, setIsConfirmLoading] = useState(false);

  // Subsequent Payment on Invoice Modal state
  const [paymentModalInvoice, setPaymentModalInvoice] = useState<Invoice | null>(null);
  const [paymentAmount, setPaymentAmount] = useState<number | ''>('');
  const [paymentCashboxId, setPaymentCashboxId] = useState<string>(cashboxes[0]?.id || '');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'bank' | 'cheque'>('cash');
  const [paymentDate, setPaymentDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [paymentNotes, setPaymentNotes] = useState<string>('');
  const [isSubmittingPayment, setIsSubmittingPayment] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [savedPaymentSnapshot, setSavedPaymentSnapshot] = useState<{
    meta: SavedDocumentMeta;
    invoice?: Invoice;
    fallbackPrintData?: PrintData;
  } | null>(null);

  useEffect(() => {
    if (!cashboxes.some((c) => c.id === paymentCashboxId) && cashboxes[0]?.id) {
      setPaymentCashboxId(cashboxes[0].id);
    }
  }, [cashboxes, paymentCashboxId]);

  // Edit Invoice Modal state
  const [editModalInvoice, setEditModalInvoice] = useState<Invoice | null>(null);
  const [editDate, setEditDate] = useState<string>('');
  const [editDiscount, setEditDiscount] = useState<number>(0);
  const [editNotes, setEditNotes] = useState<string>('');
  const [editReason, setEditReason] = useState<string>('');
  const [editItems, setEditItems] = useState<InvoiceItem[]>([]);
  const [editFocusedRowIndex, setEditFocusedRowIndex] = useState<number>(0);
  const [editPriceHistoryState, setEditPriceHistoryState] = useState<{
    customerId: string;
    map: Record<string, any[]>;
  }>({ customerId: '', map: {} });
  const [isLoadingEditPriceHistory, setIsLoadingEditPriceHistory] = useState(false);
  const [isSubmittingEdit, setIsSubmittingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [savedEditSnapshot, setSavedEditSnapshot] = useState<{
    meta: SavedDocumentMeta;
    invoice: Invoice;
  } | null>(null);
  const [isEditDirtyAfterSave, setIsEditDirtyAfterSave] = useState(false);

  useEffect(() => {
    let active = true;
    const targetCustomerId = editModalInvoice?.customerId || '';
    if (!editModalInvoice || !targetCustomerId) {
      setEditPriceHistoryState({ customerId: '', map: {} });
      setIsLoadingEditPriceHistory(false);
      return;
    }
    setEditFocusedRowIndex(0);
    setEditPriceHistoryState((prev) =>
      prev.customerId === targetCustomerId ? prev : { customerId: '', map: {} }
    );
    setIsLoadingEditPriceHistory(true);
    getCustomerPriceHistory(targetCustomerId)
      .then((hist) => {
        if (active) {
          setEditPriceHistoryState({ customerId: targetCustomerId, map: hist || {} });
          setIsLoadingEditPriceHistory(false);
        }
      })
      .catch(() => {
        if (active) {
          setEditPriceHistoryState({ customerId: targetCustomerId, map: {} });
          setIsLoadingEditPriceHistory(false);
        }
      });
    return () => {
      active = false;
    };
  }, [editModalInvoice?.id, editModalInvoice?.customerId, getCustomerPriceHistory]);

  // Review Rep Invoice modal state
  const [reviewTarget, setReviewTarget] = useState<Invoice | null>(null);
  const [reviewNotesInput, setReviewNotesInput] = useState('');
  const [isSubmittingReview, setIsSubmittingReview] = useState(false);

  // Create Quote modal state
  const [isNewQuoteOpen, setIsNewQuoteOpen] = useState(false);
  const [quoteCustomerId, setQuoteCustomerId] = useState('');
  const [quoteWarehouseId, setQuoteWarehouseId] = useState('');
  const [quoteRepId, setQuoteRepId] = useState('');
  const [quoteDate, setQuoteDate] = useState(new Date().toISOString().split('T')[0]);
  const [quoteDiscountTotal, setQuoteDiscountTotal] = useState<number | ''>('');
  const [quoteNotes, setQuoteNotes] = useState('');
  const [quoteItems, setQuoteItems] = useState<InvoiceItem[]>([]);
  const [quoteGroupFilter, setQuoteGroupFilter] = useState('');
  const [quoteCategoryFilter, setQuoteCategoryFilter] = useState('');
  const [quoteSelectedProductId, setQuoteSelectedProductId] = useState('');
  const [quoteQty, setQuoteQty] = useState<number | ''>('');
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [isSubmittingQuote, setIsSubmittingQuote] = useState(false);
  const [savedQuoteSnapshot, setSavedQuoteSnapshot] = useState<{
    meta: SavedDocumentMeta;
    invoice: Invoice;
  } | null>(null);
  const quoteGroupTriggerRef = useRef<HTMLButtonElement | null>(null);
  const quoteCategoryTriggerRef = useRef<HTMLButtonElement | null>(null);
  const quoteProductSearchRef = useRef<HTMLInputElement | null>(null);
  const quoteQtyInputRef = useRef<HTMLInputElement | null>(null);

  const scopedQuoteProducts = useMemo(
    () =>
      filterProductsByGroupCategory(
        products,
        productGroups,
        categories,
        quoteGroupFilter,
        quoteCategoryFilter
      ),
    [products, productGroups, categories, quoteGroupFilter, quoteCategoryFilter]
  );

  // Convert Quote to Invoice modal state
  const [convertQuoteTarget, setConvertQuoteTarget] = useState<Invoice | null>(null);
  const [convertWarehouseId, setConvertWarehouseId] = useState('');
  const [convertCashboxId, setConvertCashboxId] = useState('');
  const [convertPaymentType, setConvertPaymentType] = useState<'cash' | 'partial' | 'credit'>('cash');
  const [convertPaidAtInvoice, setConvertPaidAtInvoice] = useState<number | ''>('');
  const [convertDiscountTotal, setConvertDiscountTotal] = useState<number | ''>('');
  const [convertNotes, setConvertNotes] = useState('');
  const [isConvertingQuote, setIsConvertingQuote] = useState(false);
  const [convertError, setConvertError] = useState<string | null>(null);
  const [savedConvertSnapshot, setSavedConvertSnapshot] = useState<{
    meta: SavedDocumentMeta;
    invoice: Invoice;
  } | null>(null);

  // Filter sales invoices & quotes
  const salesInvoices = useMemo(() => {
    return invoices.filter(i => i.type === 'sales');
  }, [invoices]);

  const quotesList = useMemo(() => {
    return invoices.filter(i => i.type === 'quote');
  }, [invoices]);

  const convertedQuoteIds = useMemo(() => {
    return new Set(
      invoices
        .filter((i) => i.type === 'sales' && i.status !== 'cancelled' && i.convertedFromQuoteId)
        .map((i) => String(i.convertedFromQuoteId))
    );
  }, [invoices]);

  const filteredInvoices = useMemo(() => {
    return salesInvoices.filter(inv => {
      const matchSearch = 
        inv.invoiceNumber.toLowerCase().includes(searchTerm.toLowerCase()) ||
        (inv.customerName && inv.customerName.toLowerCase().includes(searchTerm.toLowerCase())) ||
        (inv.representativeName && inv.representativeName.toLowerCase().includes(searchTerm.toLowerCase())) ||
        (inv.linkedRepTransferNumber && inv.linkedRepTransferNumber.toLowerCase().includes(searchTerm.toLowerCase())) ||
        (inv.convertedFromQuoteNumber && inv.convertedFromQuoteNumber.toLowerCase().includes(searchTerm.toLowerCase()));

      const matchCustomer = selectedCustomerFilter ? inv.customerId === selectedCustomerFilter : true;
      const matchStatus = statusFilter === 'all' ? true : inv.status === statusFilter;
      const matchReview =
        reviewFilter === 'all'
          ? true
          : reviewFilter === 'needs_review'
          ? inv.reviewStatus === 'needs_review'
          : inv.reviewStatus === 'reviewed';
      const matchDateFrom = dateFrom ? inv.date >= dateFrom : true;
      const matchDateTo = dateTo ? inv.date <= dateTo : true;

      return matchSearch && matchCustomer && matchStatus && matchReview && matchDateFrom && matchDateTo;
    });
  }, [salesInvoices, searchTerm, selectedCustomerFilter, statusFilter, reviewFilter, dateFrom, dateTo]);

  const filteredQuotes = useMemo(() => {
    return quotesList.filter(q => {
      const matchSearch =
        q.invoiceNumber.toLowerCase().includes(searchTerm.toLowerCase()) ||
        (q.customerName && q.customerName.toLowerCase().includes(searchTerm.toLowerCase())) ||
        (q.representativeName && q.representativeName.toLowerCase().includes(searchTerm.toLowerCase()));
      const matchCustomer = selectedCustomerFilter ? q.customerId === selectedCustomerFilter : true;
      const matchDateFrom = dateFrom ? q.date >= dateFrom : true;
      const matchDateTo = dateTo ? q.date <= dateTo : true;
      return matchSearch && matchCustomer && matchDateFrom && matchDateTo;
    });
  }, [quotesList, searchTerm, selectedCustomerFilter, dateFrom, dateTo]);

  // Open print preview
  const handlePrint = (inv: Invoice) => {
    const isQuote = inv.type === 'quote';
    if (!isQuote) {
      setDualPrintInvoice(inv);
      return;
    }
    setPrintData({
      title: isQuote
        ? t('عرض سعر — تجارتي ستور', 'Price Quote — TEJARTY STORE')
        : t('فاتورة مبيعات تجارتي ستور', 'TEJARTY STORE Sales Invoice'),
      docNumber: inv.invoiceNumber,
      docType: isQuote ? t('عرض سعر', 'Price Quote') : t('فاتورة مبيعات', 'Sales Invoice'),
      date: inv.date,
      isDraft: !isQuote && inv.status === 'draft',
      partyName: inv.customerName ? translateSystemEntityName(inv.customerName) : undefined,
      warehouseName: inv.warehouseName ? translateSystemEntityName(inv.warehouseName) : undefined,
      representativeName: inv.representativeName,
      paymentType: isQuote
        ? t('عرض سعر استرشادي (بلا أثر مخزني أو مالي)', 'Indicative Price Quote (No stock/financial impact)')
        : inv.paymentType === 'cash'
        ? t('نقدي', 'Cash')
        : inv.paymentType === 'credit'
        ? t('آجل', 'Credit')
        : t('جزئي', 'Partial'),
      items: inv.items.map(it => ({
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
      paidAmount: isQuote ? undefined : inv.paidAmount,
      remainingAmount: isQuote ? undefined : inv.remainingAmount,
      notes: inv.notes,
    });
    setIsPrintModalOpen(true);
  };

  // Export to Excel
  const handleExportExcel = () => {
    const headers = [
      t('رقم الفاتورة', 'Invoice No.'),
      t('التاريخ', 'Date'),
      t('العميل', 'Customer'),
      t('المندوب', 'Representative'),
      t('المستودع', 'Warehouse'),
      t('الإجمالي', 'Total'),
      t('المدفوع', 'Paid'),
      t('المتبقي', 'Remaining'),
      t('نوع السداد', 'Payment Type'),
      t('الحالة', 'Status'),
      t('الملاحظات', 'Notes')
    ];

    const rows = filteredInvoices.map(inv => [
      inv.invoiceNumber,
      inv.date,
      inv.customerName ? translateSystemEntityName(inv.customerName) : t('نقدي', 'Cash'),
      inv.representativeName || '-',
      inv.warehouseName ? translateSystemEntityName(inv.warehouseName) : '-',
      inv.grandTotal,
      inv.paidAmount,
      inv.remainingAmount,
      inv.paymentType === 'cash' ? t('نقدي', 'Cash') : inv.paymentType === 'credit' ? t('آجل', 'Credit') : t('جزئي', 'Partial'),
      inv.status === 'confirmed' ? t('مؤكدة', 'Confirmed') : inv.status === 'draft' ? t('مسودة', 'Draft') : t('ملغاة', 'Cancelled'),
      inv.notes || ''
    ]);

    exportToExcel(
      `${isLtr ? 'TEJARTY_STORE_SalesInvoices' : 'فواتير_مبيعات_تجارتي_ستور'}_${new Date().toISOString().split('T')[0]}`,
      headers,
      rows
    );
  };

  const handleExecuteCancelInvoice = async (reason?: string) => {
    if (!cancelTarget || !reason || isConfirmLoading) return;
    setIsConfirmLoading(true);
    const res = await cancelInvoice(cancelTarget.id, reason);
    setIsConfirmLoading(false);
    if (!res.success) {
      setActionMessage({ type: 'error', text: res.error ? t(res.error) : t('تعذر إلغاء الفاتورة', 'Unable to cancel invoice') });
    } else {
      setActionMessage({
        type: 'success',
        text: isLtr
          ? `Invoice (${cancelTarget.invoiceNumber}) cancelled successfully.`
          : `تم إلغاء الفاتورة (${cancelTarget.invoiceNumber}) بنجاح.`,
      });
      setCancelTarget(null);
    }
  };

  const handleExecuteConfirmDraft = async () => {
    if (!confirmDraftTarget || isConfirmLoading) return;
    setIsConfirmLoading(true);
    const res = await confirmDraftInvoice(confirmDraftTarget.id);
    setIsConfirmLoading(false);
    if (!res.success) {
      setActionMessage({ type: 'error', text: res.error ? t(res.error) : t('تعذر اعتماد الفاتورة المسودة', 'Unable to confirm draft invoice') });
    } else {
      setActionMessage({
        type: 'success',
        text: res.queuedOffline
          ? (isLtr
              ? `Invoice (${confirmDraftTarget.invoiceNumber}) — Invoice saved locally and waiting to sync.`
              : `الفاتورة (${confirmDraftTarget.invoiceNumber}) — تم حفظ الفاتورة محليًا وتنتظر المزامنة.`)
          : isLtr
          ? `Invoice (${confirmDraftTarget.invoiceNumber}) confirmed and inventory & accounts updated successfully.`
          : `تم اعتماد الفاتورة (${confirmDraftTarget.invoiceNumber}) وتحديث المخزون والحسابات بنجاح.`,
      });
      setConfirmDraftTarget(null);
    }
  };

  useEffect(() => {
    const canCreateSale = currentUser?.role === 'admin' || hasPermission('canManageSales');
    if (canCreateSale && consumePendingAction('action:new_sale_invoice')) {
      setActiveTab('invoices');
      setIsNewModalOpen(true);
    }
    const unregNewSale = registerHandler('action:new_sale_invoice', () => {
      if (!canCreateSale) return;
      setActiveTab('invoices');
      setIsNewModalOpen(true);
    });
    const unregPrint = registerHandler('action:print_document', () => {
      if (!canPrintDoc) return;
      if (activeInvoice) {
        handlePrint(activeInvoice);
      } else if (filteredInvoices.length > 0 && !isNewModalOpen) {
        handlePrint(filteredInvoices[0]);
      }
    });
    return () => {
      unregNewSale();
      unregPrint();
    };
  }, [registerHandler, consumePendingAction, currentUser?.role, hasPermission, canPrintDoc, activeInvoice, filteredInvoices, isNewModalOpen]);

  // Handle Opening Payment Modal
  const handleOpenPaymentModal = (inv: Invoice) => {
    setPaymentModalInvoice(inv);
    setPaymentAmount(inv.remainingAmount);
    setPaymentCashboxId(cashboxes[0]?.id || '');
    setPaymentMethod('cash');
    setPaymentDate(new Date().toISOString().split('T')[0]);
    setPaymentNotes('');
    setPaymentError(null);
    setSavedPaymentSnapshot(null);
  };

  const submitPayment = async () => {
    if (!paymentModalInvoice || isSubmittingPayment || savedPaymentSnapshot) return;
    if (!canCollectInvoicePayment) {
      setPaymentError(t('ليس لديك صلاحية تسجيل دفعات على الفواتير', 'You do not have permission to record invoice payments'));
      return;
    }
    const amt = Number(paymentAmount || 0);
    if (amt <= 0) {
      setPaymentError(t('يرجى إدخال قيمة دفعة أكبر من صفر', 'Please enter a payment amount greater than zero'));
      return;
    }
    setPaymentError(null);
    setIsSubmittingPayment(true);
    const targetInv = paymentModalInvoice;
    const res = await addInvoicePayment(targetInv.id, {
      amount: amt,
      date: paymentDate,
      paymentMethod,
      cashboxId: paymentCashboxId,
      notes: paymentNotes,
    });
    setIsSubmittingPayment(false);
    if (!res.success) {
      setPaymentError(res.error ? t(res.error) : t('تعذر تسجيل الدفعة', 'Unable to record payment'));
    } else {
      const cb = cashboxes.find((c) => c.id === paymentCashboxId);
      const cashboxLabel = cb ? `${t('الخزينة', 'Cashbox')}: ${t(cb.name)}` : '';
      const baseNotes = paymentNotes || `${t('دفعة على فاتورة مبيعات رقم', 'Payment for sales invoice #')} ${targetInv.invoiceNumber}`;
      const fallbackPrintData: PrintData = {
        title: t('سند قبض دفعة فاتورة مبيعات', 'Sales Invoice Payment Receipt'),
        docNumber: targetInv.invoiceNumber,
        docType: t('سند قبض دفعة فاتورة', 'Invoice Payment Receipt'),
        date: paymentDate,
        partyName: targetInv.customerName ? translateSystemEntityName(targetInv.customerName) : undefined,
        paymentType: paymentMethod === 'cash' ? t('نقدي', 'Cash') : paymentMethod === 'bank' ? t('تحويل بنكي', 'Bank Transfer') : t('شيك', 'Cheque'),
        grandTotal: targetInv.grandTotal,
        paidAmount: amt,
        remainingAmount: Math.max(0, targetInv.remainingAmount - amt),
        notes: [cashboxLabel, baseNotes].filter(Boolean).join(' — '),
      };
      if (res.invoice) {
        setPaymentModalInvoice(res.invoice);
      }
      setSavedPaymentSnapshot({
        meta: {
          docNumber: res.invoice?.invoiceNumber || targetInv.invoiceNumber,
          statusLabel: t('تم تسجيل الدفعة', 'Payment Recorded'),
          isDraft: false,
        },
        invoice: res.invoice,
        fallbackPrintData,
      });
      setActionMessage({
        type: 'success',
        text: isLtr
          ? `Payment of ${fmt(amt)} ${currencyLabel} recorded for invoice (${targetInv.invoiceNumber}).`
          : `تم حفظ دفعة بمبلغ ${fmt(amt)} ${currencyLabel} للفاتورة (${targetInv.invoiceNumber}) بنجاح.`,
      });
    }
  };

  const handlePrintSavedPayment = () => {
    if (!savedPaymentSnapshot || !canPrintDoc) return;
    if (savedPaymentSnapshot.invoice) {
      handlePrint(savedPaymentSnapshot.invoice);
    } else if (savedPaymentSnapshot.fallbackPrintData) {
      setPrintData(savedPaymentSnapshot.fallbackPrintData);
      setIsPrintModalOpen(true);
    }
  };

  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitPayment();
  };

  // Handle Opening Edit Modal
  const handleOpenEditModal = (inv: Invoice) => {
    setEditModalInvoice(inv);
    setEditDate(inv.date);
    setEditDiscount(inv.discountTotal || 0);
    setEditNotes(inv.notes || '');
    setEditReason('');
    setEditItems(inv.items.map(it => ({ ...it })));
    setEditError(null);
    setSavedEditSnapshot(null);
    setIsEditDirtyAfterSave(false);
  };

  const submitEdit = async () => {
    if (!editModalInvoice || isSubmittingEdit) return;
    if (savedEditSnapshot && !isEditDirtyAfterSave) return;
    if (!canEditSaleInvoice) {
      setEditError(t('ليس لديك صلاحية تعديل فواتير المبيعات', 'You do not have permission to edit sales invoices'));
      return;
    }
    if (!editReason.trim()) {
      setEditError(t('يرجى كتابة سبب تعديل الفاتورة لتوثيقه في سجل المراجعة.', 'Please enter a reason for editing the invoice to document it in the audit log.'));
      return;
    }
    setEditError(null);
    const targetInv = editModalInvoice;
    const isDraftEdit = targetInv.status === 'draft';
    const nextByProd = new Map<string, number>();
    for (const it of editItems) {
      nextByProd.set(it.productId, (nextByProd.get(it.productId) || 0) + it.quantity * (it.unitFactor || 1));
    }
    const prevByProd = new Map<string, number>();
    for (const it of targetInv.items || []) {
      prevByProd.set(it.productId, (prevByProd.get(it.productId) || 0) + it.quantity * (it.unitFactor || 1));
    }
    for (const [pid, nextBase] of nextByProd.entries()) {
      const prevBase = prevByProd.get(pid) || 0;
      const deltaOut = isDraftEdit ? nextBase : Math.max(0, nextBase - prevBase);
      if (isDraftEdit || deltaOut > 0) {
        const prod = products.find((p) => p.id === pid);
        if (!prod || !isProductAvailableForStorefront(prod, warehouses)) {
          setEditError('هذا الصنف غير متوفر حاليًا، يمكنك استخدام اطلب نوفرهالك من متجر العملاء');
          return;
        }
        const sellable = computeProductSellableQtyClient(prod, warehouses);
        if (deltaOut > sellable + 0.0001) {
          setEditError(
            t(
              `الكمية المتاحة من (${prod.name}) هي ${sellable} ${prod.baseUnit} فقط.`,
              `Available stock for (${prod.name}) is ${sellable} ${t(prod.baseUnit)}.`
            )
          );
          return;
        }
      }
    }
    setIsSubmittingEdit(true);
    const res = await editSalesInvoice(targetInv.id, {
      date: editDate,
      discountTotal: editDiscount,
      notes: editNotes,
      reason: editReason.trim(),
      items: editItems,
    });
    setIsSubmittingEdit(false);
    if (!res.success) {
      setEditError(res.error ? t(res.error) : t('تعذر تعديل الفاتورة', 'Unable to update invoice'));
    } else {
      const updatedInv = res.invoice || targetInv;
      setEditModalInvoice(updatedInv);
      setIsEditDirtyAfterSave(false);
      setSavedEditSnapshot({
        meta: {
          docNumber: updatedInv.invoiceNumber,
          statusLabel: updatedInv.status === 'draft' ? t('مسودة محدثة', 'Updated Draft') : t('تم حفظ التعديلات', 'Changes Saved'),
          isDraft: updatedInv.status === 'draft',
        },
        invoice: updatedInv,
      });
      setActionMessage({
        type: 'success',
        text: isLtr
          ? `Sales invoice (${updatedInv.invoiceNumber}) updated successfully.`
          : `تم حفظ تعديل فاتورة المبيعات (${updatedInv.invoiceNumber}) بنجاح.`,
      });
    }
  };

  const handleSubmitEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitEdit();
  };

  const handleAddQuoteItem = (prodId?: string) => {
    const pid = prodId || quoteSelectedProductId;
    const prod = products.find((p) => p.id === pid);
    if (!prod) return;
    const qty = Math.max(0.001, Number(quoteQty || 1));
    const unitPrice = Number(prod.sellingPrice || 0);
    setQuoteItems((prev) => {
      const existingIdx = prev.findIndex((i) => i.productId === prod.id && i.unit === prod.baseUnit);
      if (existingIdx >= 0) {
        return prev.map((it, idx) =>
          idx === existingIdx
            ? {
                ...it,
                quantity: it.quantity + qty,
                total: computeLineTotal(it.quantity + qty, it.unitPrice, it.discount || 0),
              }
            : it
        );
      }
      return [
        ...prev,
        {
          productId: prod.id,
          productName: prod.name,
          barcode: prod.barcode || prod.code || '',
          groupId: prod.groupId,
          groupName: prod.groupName,
          categoryId: prod.categoryId,
          categoryName: prod.category,
          unit: prod.baseUnit,
          unitFactor: 1,
          quantity: qty,
          unitPrice,
          purchasePriceAtTime: Number(prod.purchasePrice || 0),
          discount: 0,
          total: computeLineTotal(qty, unitPrice, 0),
        },
      ];
    });
    setQuoteSelectedProductId('');
    setQuoteQty('');
  };

  const resetQuoteForm = () => {
    setQuoteCustomerId('');
    setQuoteWarehouseId('');
    setQuoteRepId('');
    setQuoteDate(new Date().toISOString().split('T')[0]);
    setQuoteDiscountTotal(0);
    setQuoteNotes('');
    setQuoteItems([]);
    setQuoteGroupFilter('');
    setQuoteCategoryFilter('');
    setQuoteSelectedProductId('');
    setQuoteQty('');
    setQuoteError(null);
    setSavedQuoteSnapshot(null);
  };

  const submitQuote = async () => {
    if (isSubmittingQuote || savedQuoteSnapshot) return;
    if (!canManageSales) {
      setQuoteError(t('ليس لديك صلاحية إنشاء عروض الأسعار', 'You do not have permission to create price quotes'));
      return;
    }
    setQuoteError(null);
    if (quoteItems.length === 0) {
      setQuoteError(t('أضف صنفاً واحداً على الأقل لعرض السعر', 'Add at least one item to the price quote'));
      return;
    }
    const cust = customers.find((c) => c.id === quoteCustomerId);
    const wh = warehouses.find((w) => w.id === quoteWarehouseId);
    if (!wh) {
      setQuoteError(t('يرجى اختيار المستودع المقترح أولاً', 'Please select the suggested warehouse first'));
      return;
    }
    const rep = representatives.find((r) => r.id === quoteRepId);
    const subtotal = quoteItems.reduce((s, it) => s + computeLineTotal(it.quantity, it.unitPrice, it.discount || 0), 0);
    const grandTotal = Math.max(0, subtotal - Number(quoteDiscountTotal || 0));

    setIsSubmittingQuote(true);
    const res = await createSalesQuote({
      date: quoteDate,
      customerId: cust?.id,
      customerName: cust?.name || 'عميل نقدي / عرض سعر عام',
      representativeId: rep?.id,
      representativeName: rep?.name,
      warehouseId: wh.id,
      warehouseName: wh.name,
      items: quoteItems,
      subtotal,
      discountTotal: Number(quoteDiscountTotal || 0),
      taxTotal: 0,
      grandTotal,
      paidAmount: 0,
      remainingAmount: grandTotal,
      paymentType: 'credit',
      paymentMethod: 'cash',
      cashboxId: '',
      status: 'draft',
      notes: quoteNotes.trim() || undefined,
    });
    setIsSubmittingQuote(false);
    if (!res.success || !res.invoice) {
      setQuoteError(res.error ? t(res.error) : t('تعذر إنشاء عرض السعر', 'Unable to create price quote'));
      return;
    }
    setSavedQuoteSnapshot({
      meta: {
        docNumber: res.invoice.invoiceNumber,
        statusLabel: t('عرض سعر محفوظ', 'Quote Saved'),
        isDraft: false,
      },
      invoice: res.invoice,
    });
    setActionMessage({
      type: 'success',
      text: isLtr
        ? `Price quote (${res.invoice.invoiceNumber}) created successfully with no impact on stock or accounts.`
        : `تم إنشاء عرض السعر (${res.invoice.invoiceNumber}) بنجاح دون أي تأثير على المخزون أو الحسابات.`,
    });
  };

  const handleSubmitQuote = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitQuote();
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewTarget || isSubmittingReview) return;
    setIsSubmittingReview(true);
    const res = await markInvoiceReviewed(reviewTarget.id, reviewNotesInput.trim() || undefined);
    setIsSubmittingReview(false);
    if (!res.success) {
      setActionMessage({ type: 'error', text: res.error ? t(res.error) : t('تعذر تأكيد مراجعة الفاتورة', 'Unable to confirm invoice review') });
    } else {
      setActionMessage({
        type: 'success',
        text: isLtr
          ? `Rep invoice (${reviewTarget.invoiceNumber}) review confirmed successfully without duplicating entries or stock.`
          : `تم اعتماد مراجعة فاتورة المندوب (${reviewTarget.invoiceNumber}) بنجاح دون تكرار القيد أو المخزون.`,
      });
      setReviewTarget(null);
      setReviewNotesInput('');
    }
  };

  const submitConvertQuote = async () => {
    if (!convertQuoteTarget || isConvertingQuote || savedConvertSnapshot) return;
    if (!canManageSales) {
      setConvertError(t('ليس لديك صلاحية تحويل عروض الأسعار لفواتير بيع', 'You do not have permission to convert price quotes to invoices'));
      return;
    }
    setConvertError(null);
    if (!convertWarehouseId) {
      setConvertError(t('يرجى اختيار مستودع الصرف أولاً.', 'Please select the dispatch warehouse first.'));
      return;
    }
    const paidNum = Number(convertPaidAtInvoice || 0);
    if ((convertPaymentType === 'cash' || paidNum > 0) && !convertCashboxId) {
      setConvertError(t('يرجى اختيار الخزينة للتحصيل النقدي أو الجزئي.', 'Please select a cashbox for cash or partial payment.'));
      return;
    }
    setIsConvertingQuote(true);
    const targetQuote = convertQuoteTarget;
    const res = await convertQuoteToInvoice(targetQuote.id, {
      warehouseId: convertWarehouseId,
      cashboxId: convertCashboxId,
      paymentType: convertPaymentType,
      paidAtInvoice: paidNum,
      discountTotal: Number(convertDiscountTotal || 0),
      notes: convertNotes.trim() || undefined,
    });
    setIsConvertingQuote(false);
    if (!res.success || !res.invoice) {
      setConvertError(res.error ? t(res.error) : t('تعذر تحويل عرض السعر لفاتورة', 'Unable to convert quote to invoice'));
      return;
    }
    setSavedConvertSnapshot({
      meta: {
        docNumber: res.invoice.invoiceNumber,
        statusLabel: t('تم التحويل لفاتورة', 'Converted to Invoice'),
        isDraft: res.invoice.status === 'draft',
      },
      invoice: res.invoice,
    });
    setActiveTab('invoices');
    setActionMessage({
      type: 'success',
      text: res.queuedOffline
        ? (isLtr
            ? `Quote (${targetQuote.invoiceNumber}) converted (${res.invoice.invoiceNumber}) — Invoice saved locally and waiting to sync.`
            : `تم تحويل عرض السعر (${targetQuote.invoiceNumber}) إلى (${res.invoice.invoiceNumber}) — تم حفظ الفاتورة محليًا وتنتظر المزامنة.`)
        : isLtr
        ? `Quote (${targetQuote.invoiceNumber}) converted to sales invoice (${res.invoice.invoiceNumber}) successfully.`
        : `تم تحويل عرض السعر (${targetQuote.invoiceNumber}) إلى فاتورة بيع (${res.invoice.invoiceNumber}) بنجاح.`,
    });
  };

  const handleSubmitConvertQuote = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitConvertQuote();
  };

  return (
    <div className="space-y-2">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 bg-white dark:bg-[#0E1C36] px-2.5 py-2 rounded-lg border border-slate-200 dark:border-[#21375C]">
        <div>
          <h2 className="text-sm font-black text-slate-900 dark:text-[#F3F7FC] tracking-tight">
            {t('إدارة فواتير المبيعات وعروض الأسعار', 'Sales Invoices & Price Quotes')}
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-[#97AECE]">
            {t(
              'عرض وتوليد وطباعة فواتير المبيعات ومراجعة فواتير المناديب وإصدار عروض الأسعار وتحويلها 1:1',
              'View, create, and print sales invoices, review rep invoices, issue price quotes, and convert 1:1'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center bg-slate-100 dark:bg-[#132544] dark:border dark:border-[#21375C] p-0.5 rounded-md text-xs font-bold">
            <button
              type="button"
              onClick={() => setActiveTab('invoices')}
              className={`px-2.5 py-1 rounded transition-colors cursor-pointer ${
                activeTab === 'invoices'
                  ? 'bg-[#011E58] dark:bg-[#1659C8] text-white'
                  : 'text-slate-700 dark:text-[#A9BCD9] hover:text-slate-900 dark:hover:text-[#F3F7FC]'
              }`}
            >
              {t('فواتير المبيعات', 'Sales Invoices')} ({fmt(salesInvoices.length)})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('quotes')}
              className={`px-2.5 py-1 rounded transition-colors cursor-pointer ${
                activeTab === 'quotes'
                  ? 'bg-[#011E58] dark:bg-[#1659C8] text-white'
                  : 'text-slate-700 dark:text-[#A9BCD9] hover:text-slate-900 dark:hover:text-[#F3F7FC]'
              }`}
            >
              {t('عروض الأسعار', 'Price Quotes')} ({fmt(quotesList.length)})
            </button>
          </div>

          <button
            type="button"
            onClick={handleExportExcel}
            className="flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-300 dark:border-[#2A436E] dark:bg-[#132544] text-slate-700 dark:text-[#DCE6F5] text-xs font-bold hover:bg-slate-50 dark:hover:bg-[#1A3461] transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#003589] dark:text-[#85B8FF]" />
            <span>{t('تصدير Excel', 'Export Excel')}</span>
          </button>

          {canManageSales && (
            <button
              type="button"
              onClick={() => {
                resetQuoteForm();
                setIsNewQuoteOpen(true);
              }}
              className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#011E58] hover:bg-[#002160] dark:bg-[#173C7E] dark:hover:bg-[#1659C8] dark:border dark:border-[#2E5CA8] text-white text-xs font-bold transition-all cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{t('عرض سعر جديد', 'New Quote')}</span>
            </button>
          )}

          {canManageSales && (
            <button
              type="button"
              onClick={() => setIsNewModalOpen(true)}
              className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#003589] hover:bg-[#0049B0] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] text-white text-xs font-black transition-all active:scale-95 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{t('فاتورة بيع جديدة', 'New Sales Invoice')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {actionMessage && (
        <div
          className={`px-3 py-2 rounded-lg border text-xs font-bold flex items-center justify-between gap-2 ${
            actionMessage.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <span>{actionMessage.text}</span>
          <button onClick={() => setActionMessage(null)} className="text-xs underline cursor-pointer">
            {t('إغلاق', 'Close')}
          </button>
        </div>
      )}

      {/* Invoices Table OR Quotes Table */}
      {activeTab === 'invoices' ? (
        <UnifiedDataTable<Invoice>
          title={t('سجل فواتير المبيعات', 'Sales Invoices Log')}
          subtitle={t('الفواتير المعتمدة والمسودات والمراجعة الإدارية', 'Confirmed invoices, drafts, and administrative review')}
          data={filteredInvoices}
          serverEntity="sales_invoices"
          serverFilters={{
            customerId: selectedCustomerFilter !== 'all' ? selectedCustomerFilter : undefined,
          }}
          serverSortMap={{
            date: 'date',
            invoiceNumber: 'invoiceNumber',
            grandTotal: 'grandTotal',
          }}
          rowKey={(inv) => inv.id}
          onRowClick={(inv) => setActiveInvoice(invoices.find((x) => x.id === inv.id) || inv)}
          compact
          searchValue={searchTerm}
          onSearchChange={setSearchTerm}
          searchPlaceholder={t('بحث برقم الفاتورة أو العميل أو المندوب...', 'Search by invoice #, customer, or rep...')}
          exportFilename="TEJARTY_STORE_SalesInvoices"
          pdfTitle={t('سجل فواتير المبيعات', 'Sales Invoices Log')}
          emptyTitle={t('لا توجد فواتير مبيعات مطابقة لمعايير البحث الحالية', 'No sales invoices match the current search criteria')}
          toolbarFilters={
            <div className="tejarty-mobile-filter-strip md:flex-wrap md:overflow-visible items-center gap-2 text-xs flex-1 min-w-0">
              <div className="w-full sm:w-auto sm:flex-1 min-w-[155px]">
                <SearchableFilterSelect
                  id="sales-filter-customer"
                  inlinePrefix={t('العميل', 'Customer')}
                  value={selectedCustomerFilter}
                  onChange={setSelectedCustomerFilter}
                  options={customers.map((c) => ({
                    value: c.id,
                    label: c.shopName || c.name,
                    subtitle: c.phone || c.name,
                    searchText: `${c.name} ${c.shopName || ''} ${c.phone || ''} ${c.code || ''}`,
                  }))}
                  allOptionLabel={t('الكل', 'All')}
                  allOptionValue=""
                  searchPlaceholder={t('ابحث باسم العميل أو المحل أو الهاتف...', 'Search by customer, shop, or phone...')}
                  allowClear
                  buttonClassName="rounded-md h-7 text-[11px]"
                />
              </div>
              <div className="w-full sm:w-auto sm:flex-1 min-w-[140px] lg:min-w-[90px]">
                <SearchableFilterSelect
                  id="sales-filter-status"
                  inlinePrefix={t('الحالة', 'Status')}
                  value={statusFilter}
                  onChange={(val) => setStatusFilter((val as any) || 'all')}
                  options={[
                    { value: 'confirmed', label: t('فواتير مؤكدة', 'Confirmed Invoices') },
                    { value: 'draft', label: t('مسودات', 'Drafts') },
                    { value: 'cancelled', label: t('فواتير ملغاة / محذوفة', 'Cancelled / Deleted Invoices') },
                  ]}
                  allOptionLabel={t('الكل', 'All')}
                  allOptionValue="all"
                  allowClear
                  buttonClassName="rounded-md h-7 text-[11px]"
                />
              </div>
              <div className="w-full sm:w-auto sm:flex-1 min-w-[140px] lg:min-w-[95px]">
                <SearchableFilterSelect
                  id="sales-filter-review"
                  inlinePrefix={t('المراجعة', 'Review')}
                  value={reviewFilter}
                  onChange={(val) => setReviewFilter((val as any) || 'all')}
                  options={[
                    { value: 'needs_review', label: t('تحتاج مراجعة الإدارة', 'Needs Admin Review') },
                    { value: 'reviewed', label: t('تمت المراجعة', 'Reviewed') },
                  ]}
                  allOptionLabel={t('الكل', 'All')}
                  allOptionValue="all"
                  allowClear
                  buttonClassName="rounded-md h-7 text-[11px]"
                />
              </div>
              <label className="inline-flex items-center gap-0.5 h-7 px-1.5 bg-slate-50 dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md shrink-0">
                <span className="text-[10px] font-bold text-slate-500">{t('من:', 'From:')}</span>
                <input
                  type="date"
                  aria-label={t('من تاريخ', 'From date')}
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="bg-transparent text-[11px] font-mono font-semibold text-slate-800 dark:text-[#EEF4FC] outline-hidden w-[98px]"
                  title={t('من تاريخ', 'From date')}
                />
              </label>
              <label className="inline-flex items-center gap-0.5 h-7 px-1.5 bg-slate-50 dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md shrink-0">
                <span className="text-[10px] font-bold text-slate-500">{t('إلى:', 'To:')}</span>
                <input
                  type="date"
                  aria-label={t('إلى تاريخ', 'To date')}
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="bg-transparent text-[11px] font-mono font-semibold text-slate-800 dark:text-[#EEF4FC] outline-hidden w-[98px]"
                  title={t('إلى تاريخ', 'To date')}
                />
              </label>
            </div>
          }
          columns={[
            {
              key: 'invoiceNumber',
              header: t('رقم الفاتورة', 'Invoice No.'),
              sortable: true,
              sortValue: (inv) => inv.invoiceNumber,
              exportValue: (inv) => inv.invoiceNumber,
              render: (inv) => (
                <div className="inline-flex items-center gap-1.5 font-mono font-bold text-[#011E58] whitespace-nowrap">
                  <span>{inv.invoiceNumber}</span>
                  {inv.linkedRepTransferNumber && (
                    <span className="px-1 py-0.5 bg-[#DCE6F5] border border-[#B8CAE8] text-[#011E58] rounded text-[9px] font-sans font-bold">
                      {t('عهدة:', 'Custody:')} {inv.linkedRepTransferNumber}
                    </span>
                  )}
                  {inv.linkedCustomerOrderId && (
                    <span className="px-1 py-0.5 bg-[#EEF3FA] border border-[#DCE6F5] text-[#003589] rounded text-[9px] font-sans font-bold">
                      {t('طلب عميل', 'Order')}
                    </span>
                  )}
                  {inv.convertedFromQuoteNumber && (
                    <span className="px-1 py-0.5 bg-slate-100 border border-slate-300 text-slate-700 rounded text-[9px] font-sans font-bold">
                      {t('عرض:', 'Quote:')} {inv.convertedFromQuoteNumber}
                    </span>
                  )}
                  <span className="text-[10px] font-sans font-normal text-slate-500">
                    · {inv.createdBy}
                    {inv.editedBy ? ` (${t('تعديل:', 'Ed:')} ${inv.editedBy})` : ''}
                  </span>
                </div>
              ),
            },
            {
              key: 'date',
              header: t('التاريخ', 'Date'),
              sortable: true,
              sortValue: (inv) => inv.date,
              exportValue: (inv) => inv.date,
              render: (inv) => <span className="font-mono text-slate-600">{inv.date}</span>,
            },
            {
              key: 'customerName',
              header: t('العميل', 'Customer'),
              sortable: true,
              sortValue: (inv) => inv.customerName || '',
              exportValue: (inv) => (inv.customerName ? translateSystemEntityName(inv.customerName) : t('نقدي عام', 'Walk-in Cash')),
              render: (inv) => <span className="font-bold text-slate-800">{inv.customerName ? translateSystemEntityName(inv.customerName) : t('نقدي عام', 'Walk-in Cash')}</span>,
            },
            {
              key: 'representativeName',
              header: t('المندوب', 'Representative'),
              sortable: true,
              sortValue: (inv) => inv.representativeName || '',
              exportValue: (inv) => inv.representativeName || '-',
              render: (inv) => <span className="text-slate-600">{inv.representativeName || '-'}</span>,
            },
            {
              key: 'warehouseName',
              header: t('المستودع', 'Warehouse'),
              sortable: true,
              sortValue: (inv) => inv.warehouseName || '',
              exportValue: (inv) => (inv.warehouseName ? translateSystemEntityName(inv.warehouseName) : '-'),
              render: (inv) => <span className="text-slate-600">{inv.warehouseName ? translateSystemEntityName(inv.warehouseName) : '-'}</span>,
            },
            {
              key: 'grandTotal',
              header: t('الإجمالي', 'Total'),
              align: 'center',
              sortable: true,
              sortValue: (inv) => inv.grandTotal,
              exportValue: (inv) => inv.grandTotal,
              render: (inv) => (
                <span className="font-black text-slate-900 tabular-nums font-mono">
                  {fmt(inv.grandTotal)} {currencyLabel}
                </span>
              ),
            },
            {
              key: 'paidAmount',
              header: t('المدفوع', 'Paid'),
              align: 'center',
              sortable: true,
              sortValue: (inv) => inv.paidAmount,
              exportValue: (inv) => inv.paidAmount,
              render: (inv) => <span className="font-bold text-emerald-700 tabular-nums font-mono">{fmt(inv.paidAmount)}</span>,
            },
            {
              key: 'remainingAmount',
              header: t('المتبقي', 'Remaining'),
              align: 'center',
              sortable: true,
              sortValue: (inv) => inv.remainingAmount,
              exportValue: (inv) => inv.remainingAmount,
              render: (inv) => <span className="font-bold text-red-600 tabular-nums font-mono">{fmt(inv.remainingAmount)}</span>,
            },
            {
              key: 'paymentType',
              header: t('نوع الدفع', 'Payment Type'),
              align: 'center',
              exportValue: (inv) => (inv.paymentType === 'cash' ? t('نقدي', 'Cash') : inv.paymentType === 'credit' ? t('آجل', 'Credit') : t('جزئي', 'Partial')),
              render: (inv) => (
                <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                  inv.paymentType === 'cash' ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' :
                  inv.paymentType === 'credit' ? 'bg-amber-50 text-amber-800 border border-amber-200' :
                  'bg-blue-50 text-blue-800 border border-blue-200'
                }`}>
                  {inv.paymentType === 'cash' ? t('نقدي', 'Cash') : inv.paymentType === 'credit' ? t('آجل', 'Credit') : t('جزئي', 'Partial')}
                </span>
              ),
            },
            {
              key: 'status',
              header: t('الحالة والمراجعة', 'Status & Review'),
              exportValue: (inv) => `${inv.status === 'confirmed' ? t('مؤكدة', 'Confirmed') : inv.status === 'draft' ? t('مسودة', 'Draft') : t('ملغاة', 'Cancelled')}${inv.reviewStatus === 'needs_review' ? ` - ${t('تحتاج مراجعة', 'Needs review')}` : inv.reviewStatus === 'reviewed' ? ` - ${t('تمت المراجعة', 'Reviewed')}` : ''}`,
              render: (inv) => (
                <div className="inline-flex items-center gap-1 whitespace-nowrap">
                  {inv.status === 'confirmed' ? (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                      {t('مؤكدة', 'Confirmed')}
                    </span>
                  ) : inv.status === 'draft' ? (
                    <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold">
                      {t('مسودة', 'Draft')}
                    </span>
                  ) : (
                    <span className="px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 text-[10px] font-bold">
                      {t('ملغاة', 'Cancelled')}
                    </span>
                  )}
                  {inv.reviewStatus === 'needs_review' && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold">
                      {t('تحتاج مراجعة', 'Review')}
                    </span>
                  )}
                  {inv.reviewStatus === 'reviewed' && (
                    <span className="px-1.5 py-0.5 rounded bg-[#EEF3FA] text-[#011E58] border border-[#DCE6F5] text-[10px] font-bold">
                      {t('روجع', 'Reviewed')}
                    </span>
                  )}
                </div>
              ),
            },
            {
              key: 'actions',
              header: t('الإجراءات', 'Actions'),
              align: 'center',
              render: (inv) => (
                <div className="flex items-center justify-center gap-1.5 flex-wrap">
                  {inv.reviewStatus === 'needs_review' && canReviewInvoices && (
                    <button
                      type="button"
                      onClick={() => {
                        setReviewTarget(inv);
                        setReviewNotesInput(inv.reviewNotes || '');
                      }}
                      className="px-2 py-1 rounded-md bg-[#003589] hover:bg-[#0049B0] text-white text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                      title={t('تأكيد مراجعة فاتورة المندوب بدون تكرار القيد', 'Confirm rep invoice review without duplicating entry')}
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>{t('تأكيد المراجعة', 'Confirm Review')}</span>
                    </button>
                  )}
                  {inv.status === 'draft' && (
                    <button
                      type="button"
                      onClick={() => setConfirmDraftTarget(inv)}
                      className="p-1.5 rounded-lg text-emerald-700 hover:bg-emerald-50 border border-emerald-200 transition-colors cursor-pointer"
                      title={t('اعتماد الفاتورة المسودة وخصم المخزون', 'Approve draft invoice and deduct inventory')}
                    >
                      <CheckCircle className="w-4 h-4" />
                    </button>
                  )}
                  {inv.status === 'confirmed' && inv.remainingAmount > 0 && canCollectInvoicePayment && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenPaymentModal(inv);
                      }}
                      className="p-1.5 rounded-lg text-emerald-600 hover:text-emerald-800 hover:bg-emerald-50 transition-colors cursor-pointer"
                      title={t('تسجيل دفعة سداد على نفس الفاتورة', 'Record payment on this invoice')}
                    >
                      <DollarSign className="w-4 h-4" />
                    </button>
                  )}
                  {inv.status === 'confirmed' && canEditSaleInvoice && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenEditModal(inv);
                      }}
                      className="p-1.5 rounded-lg text-amber-600 hover:text-amber-800 hover:bg-amber-50 transition-colors cursor-pointer"
                      title={t('تعديل بيانات الفاتورة والأصناف', 'Edit invoice details and items')}
                    >
                      <Edit className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!canPrintDoc}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (canPrintDoc) handlePrint(inv);
                    }}
                    className="p-1.5 rounded-lg text-slate-600 hover:text-blue-900 hover:bg-blue-50 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    title={
                      !canPrintDoc
                        ? t('ليس لديك صلاحية الطباعة', 'You do not have permission to print')
                        : t('طباعة (A4 / حراري 80mm / 58mm)', 'Print (A4 / Thermal 80mm / 58mm)')
                    }
                  >
                    <Printer className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setActiveInvoice(inv);
                    }}
                    className="p-1.5 rounded-lg text-slate-600 hover:text-blue-900 hover:bg-blue-50 transition-colors cursor-pointer"
                    title={t('عرض تفاصيل الفاتورة وسجل الدفعات', 'View invoice details and payment log')}
                  >
                    <Eye className="w-4 h-4" />
                  </button>
                  {inv.status !== 'cancelled' && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setCancelTarget(inv);
                      }}
                      className="p-1.5 rounded-lg text-red-400 hover:text-red-700 hover:bg-red-50 transition-colors cursor-pointer"
                      title={t('إلغاء الفاتورة', 'Cancel Invoice')}
                    >
                      <XCircle className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ),
            },
          ]}
        />
      ) : (
        <UnifiedDataTable<Invoice>
          title={t('سجل عروض الأسعار', 'Price Quotes Log')}
          subtitle={t('عروض الأسعار لا تخصم من المخزون ولا تُقيد مالياً حتى يتم تحويلها لفاتورة بيع معتمدة', 'Price quotes do not affect inventory or finances until converted to a confirmed sales invoice')}
          data={filteredQuotes}
          serverEntity="quotes"
          serverFilters={selectedCustomerFilter ? { customerId: selectedCustomerFilter } : undefined}
          serverDateFrom={dateFrom || undefined}
          serverDateTo={dateTo || undefined}
          rowKey={(q) => q.id}
          onRowClick={(q) => setActiveInvoice(q)}
          compact
          searchValue={searchTerm}
          onSearchChange={setSearchTerm}
          searchPlaceholder={t('بحث برقم العرض أو العميل...', 'Search by quote # or customer...')}
          exportFilename="TEJARTY_STORE_Quotes"
          pdfTitle={t('سجل عروض الأسعار', 'Price Quotes Log')}
          emptyTitle={t('لا توجد عروض أسعار مسجلة بعد', 'No price quotes recorded yet')}
          headerActions={
            canManageSales ? (
              <button
                type="button"
                onClick={() => {
                  resetQuoteForm();
                  setIsNewQuoteOpen(true);
                }}
                className="px-2.5 py-1 rounded-md bg-[#003589] hover:bg-[#0049B0] text-white text-xs font-bold cursor-pointer"
              >
                {t('+ إنشاء عرض سعر', '+ New Price Quote')}
              </button>
            ) : undefined
          }
          toolbarFilters={
            <div className="tejarty-mobile-filter-strip md:flex-wrap md:overflow-visible items-center gap-2 text-xs flex-1 min-w-0">
              <div className="w-full sm:w-auto sm:flex-1 min-w-[155px]">
                <SearchableFilterSelect
                  id="quotes-filter-customer"
                  inlinePrefix={t('العميل', 'Customer')}
                  value={selectedCustomerFilter}
                  onChange={setSelectedCustomerFilter}
                  options={customers.map((c) => ({
                    value: c.id,
                    label: c.shopName || c.name,
                    subtitle: c.phone || c.name,
                    searchText: `${c.name} ${c.shopName || ''} ${c.phone || ''} ${c.code || ''}`,
                  }))}
                  allOptionLabel={t('الكل', 'All')}
                  allOptionValue=""
                  allowClear
                  buttonClassName="rounded-md h-7 text-[11px]"
                />
              </div>
              <label className="inline-flex items-center gap-0.5 h-7 px-1.5 bg-slate-50 dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md shrink-0">
                <span className="text-[10px] font-bold text-slate-500">{t('من:', 'From:')}</span>
                <input
                  type="date"
                  aria-label={t('من تاريخ', 'From date')}
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="bg-transparent text-[11px] font-mono font-semibold text-slate-800 dark:text-[#EEF4FC] outline-hidden w-[98px]"
                  title={t('من تاريخ', 'From date')}
                />
              </label>
              <label className="inline-flex items-center gap-0.5 h-7 px-1.5 bg-slate-50 dark:bg-[#10203D] border border-slate-300 dark:border-[#2A436E] rounded-md shrink-0">
                <span className="text-[10px] font-bold text-slate-500">{t('إلى:', 'To:')}</span>
                <input
                  type="date"
                  aria-label={t('إلى تاريخ', 'To date')}
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="bg-transparent text-[11px] font-mono font-semibold text-slate-800 dark:text-[#EEF4FC] outline-hidden w-[98px]"
                  title={t('إلى تاريخ', 'To date')}
                />
              </label>
            </div>
          }
          columns={[
            {
              key: 'invoiceNumber',
              header: t('رقم عرض السعر', 'Quote No.'),
              sortable: true,
              sortValue: (q) => q.invoiceNumber,
              exportValue: (q) => q.invoiceNumber,
              render: (q) => (
                <div className="inline-flex items-center gap-1.5 font-mono font-bold text-blue-900 whitespace-nowrap">
                  <span>{q.invoiceNumber}</span>
                  <span className="text-[10px] font-sans font-normal text-slate-500">· {q.createdBy}</span>
                </div>
              ),
            },
            {
              key: 'date',
              header: t('التاريخ', 'Date'),
              sortable: true,
              sortValue: (q) => q.date,
              exportValue: (q) => q.date,
              render: (q) => <span className="font-mono text-slate-600">{q.date}</span>,
            },
            {
              key: 'customerName',
              header: t('العميل', 'Customer'),
              sortable: true,
              sortValue: (q) => q.customerName || '',
              exportValue: (q) => (q.customerName ? translateSystemEntityName(q.customerName) : t('عميل نقدي / عرض سعر عام', 'Walk-in / General Quote')),
              render: (q) => <span className="font-bold text-slate-800">{q.customerName ? translateSystemEntityName(q.customerName) : t('عميل نقدي / عرض سعر عام', 'Walk-in / General Quote')}</span>,
            },
            {
              key: 'warehouseName',
              header: t('المستودع', 'Warehouse'),
              exportValue: (q) => (q.warehouseName ? translateSystemEntityName(q.warehouseName) : '-'),
              render: (q) => <span className="text-slate-600">{q.warehouseName ? translateSystemEntityName(q.warehouseName) : '-'}</span>,
            },
            {
              key: 'itemsCount',
              header: t('الأصناف', 'Items'),
              align: 'center',
              sortable: true,
              sortValue: (q) => q.items.length,
              exportValue: (q) => q.items.length,
              render: (q) => <span className="font-mono font-bold">{fmt(q.items.length)}</span>,
            },
            {
              key: 'grandTotal',
              header: t('الإجمالي', 'Total'),
              align: 'center',
              sortable: true,
              sortValue: (q) => q.grandTotal,
              exportValue: (q) => q.grandTotal,
              render: (q) => (
                <span className="font-black text-slate-900 tabular-nums font-mono">
                  {fmt(q.grandTotal)} {currencyLabel}
                </span>
              ),
            },
            {
              key: 'status',
              header: t('الحالة', 'Status'),
              exportValue: (q) => (q.status === 'cancelled' ? t('ملغي', 'Cancelled') : convertedQuoteIds.has(q.id) ? t('تم التحويل لفاتورة', 'Converted to Invoice') : t('عرض سعر', 'Price Quote')),
              render: (q) => {
                const isConverted = convertedQuoteIds.has(q.id);
                return q.status === 'cancelled' ? (
                  <span className="px-2 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 text-[10px] font-bold">
                    {t('ملغي', 'Cancelled')}
                  </span>
                ) : isConverted ? (
                  <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                    {t('تم التحويل لفاتورة', 'Converted to Invoice')}
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200 text-[10px] font-bold">
                    {t('عرض سعر (بلا خصم مخزني)', 'Price Quote (No stock deduction)')}
                  </span>
                );
              },
            },
            {
              key: 'actions',
              header: t('الإجراءات', 'Actions'),
              align: 'center',
              render: (quote) => {
                const isConverted = convertedQuoteIds.has(quote.id);
                return (
                  <div className="flex items-center justify-center gap-1.5 flex-wrap">
                    {quote.status !== 'cancelled' && !isConverted && canManageSales && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConvertQuoteTarget(quote);
                          setConvertWarehouseId(quote.warehouseId || '');
                          setConvertCashboxId('');
                          setConvertPaymentType('cash');
                          setConvertPaidAtInvoice(quote.grandTotal);
                          setConvertDiscountTotal(quote.discountTotal || 0);
                          setConvertNotes(quote.notes || '');
                          setConvertError(null);
                          setSavedConvertSnapshot(null);
                        }}
                        className="px-2.5 py-1 rounded-md bg-[#003589] hover:bg-[#0049B0] text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <ArrowLeftRight className="w-3.5 h-3.5" />
                        <span>{t('تحويل لفاتورة بيع', 'Convert to Sales Invoice')}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!canPrintDoc}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (canPrintDoc) handlePrint(quote);
                      }}
                      className="p-1.5 rounded-lg text-slate-600 hover:text-blue-900 hover:bg-blue-50 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      title={!canPrintDoc ? t('ليس لديك صلاحية الطباعة', 'No print permission') : t('طباعة عرض السعر', 'Print Price Quote')}
                    >
                      <Printer className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveInvoice(quote)}
                      className="p-1.5 rounded-lg text-slate-600 hover:text-blue-900 hover:bg-blue-50 transition-colors cursor-pointer"
                      title={t('عرض التفاصيل', 'View Details')}
                    >
                      <Eye className="w-4 h-4" />
                    </button>
                    {quote.status !== 'cancelled' && !isConverted && (
                      <button
                        type="button"
                        onClick={() => setCancelTarget(quote)}
                        className="p-1.5 rounded-lg text-red-400 hover:text-red-700 hover:bg-red-50 transition-colors cursor-pointer"
                        title={t('إلغاء عرض السعر', 'Cancel Price Quote')}
                      >
                        <XCircle className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                );
              },
            },
          ]}
        />
      )}

      {/* New Invoice Modal */}
      <NewSaleInvoiceModal
        isOpen={isNewModalOpen}
        onClose={() => setIsNewModalOpen(false)}
        onInvoiceCreated={(newInv, shouldPrint) => {
          const isOfflineSaved = newInv.syncStatus === 'pending' || Boolean(newInv.localId);
          setActionMessage({
            type: 'success',
            text: isOfflineSaved
              ? (isLtr
                  ? `Invoice #(${newInv.invoiceNumber}) — Invoice saved locally and waiting to sync.`
                  : `الفاتورة رقم (${newInv.invoiceNumber}) — تم حفظ الفاتورة محليًا وتنتظر المزامنة.`)
              : isLtr
              ? `Invoice #(${newInv.invoiceNumber}) saved successfully${newInv.status === 'draft' ? ' (as draft)' : ''}.`
              : `تم حفظ الفاتورة رقم (${newInv.invoiceNumber}) بنجاح${newInv.status === 'draft' ? ' (كمسودة)' : ''}.`,
          });
          if (shouldPrint) {
            handlePrint(newInv);
          }
        }}
      />

      {/* Cancel Invoice Confirm Dialog */}
      <ConfirmDialog
        isOpen={!!cancelTarget}
        onClose={() => setCancelTarget(null)}
        onConfirm={handleExecuteCancelInvoice}
        title={`${t('إلغاء الفاتورة', 'Cancel Invoice')} ${cancelTarget?.invoiceNumber || ''}`}
        message={t('سيتم إلغاء الفاتورة ورد الكميات إلى المخزن وتسوية رصيد العميل والخزينة. يرجى كتابة سبب الإلغاء:', 'The invoice will be cancelled, quantities returned to stock, and customer & cashbox balances settled. Please enter a cancellation reason:')}
        confirmLabel={t('تأكيد إلغاء الفاتورة', 'Confirm Cancel Invoice')}
        variant="danger"
        requireInput
        inputLabel={t('سبب الإلغاء:', 'Cancellation Reason:')}
        inputPlaceholder={t('اكتب سبب إلغاء الفاتورة...', 'Enter invoice cancellation reason...')}
        isLoading={isConfirmLoading}
      />

      {/* Confirm Draft Invoice Dialog */}
      <ConfirmDialog
        isOpen={!!confirmDraftTarget}
        onClose={() => setConfirmDraftTarget(null)}
        onConfirm={handleExecuteConfirmDraft}
        title={`${t('اعتماد المسودة', 'Approve Draft')} ${confirmDraftTarget?.invoiceNumber || ''}`}
        message={
          isLtr
            ? `Do you want to approve draft invoice (${confirmDraftTarget?.invoiceNumber || ''}) now? Inventory will be deducted and financial balances updated.`
            : `هل تريد اعتماد الفاتورة المسودة (${confirmDraftTarget?.invoiceNumber || ''}) الآن؟ سيتم خصم المخزون وتحديث الأرصدة المالية.`
        }
        confirmLabel={t('اعتماد الفاتورة الآن', 'Approve Invoice Now')}
        variant="success"
        isLoading={isConfirmLoading}
      />

      {/* Print Document Modal (Quotes) */}
      <PrintDocumentModal
        isOpen={isPrintModalOpen}
        onClose={() => setIsPrintModalOpen(false)}
        data={printData}
      />

      {/* Dual Sales Invoice Print Modal */}
      <DualInvoicePrintModal
        isOpen={Boolean(dualPrintInvoice)}
        onClose={() => setDualPrintInvoice(null)}
        invoice={dualPrintInvoice}
      />

      {/* View Detail Modal */}
      {activeInvoice && (
        <Modal
          isOpen={Boolean(activeInvoice)}
          onClose={() => setActiveInvoice(null)}
          title={`${t('تفاصيل الفاتورة:', 'Invoice Details:')} ${activeInvoice.invoiceNumber}`}
          maxWidth="3xl"
          footer={
            <div className="awlad-action-bar-between text-xs">
              <div className="flex flex-wrap items-center gap-3 text-slate-600 dark:text-[#CBD9EE]">
                <span data-testid="detail-total-pieces">{t('إجمالي القطع:', 'Total Pieces:')} <strong className="text-sm font-black text-[#011E58] dark:text-[#85B8FF] tabular-nums">{formatTotalPiecesValue(computeInvoiceTotalPieces(activeInvoice.items))} {t('قطعة', 'pcs')}</strong></span>
                <span>{t('الإجمالي:', 'Total:')} <strong className="text-sm font-black text-slate-900 dark:text-[#F3F7FC]">{fmt(activeInvoice.grandTotal)} {currencyLabel}</strong></span>
                <span>{t('المدفوع:', 'Paid:')} <strong className="text-sm font-bold text-emerald-700 dark:text-emerald-300">{fmt(activeInvoice.paidAmount)}</strong></span>
                <span>{t('المتبقي:', 'Remaining:')} <strong className="text-sm font-bold text-red-600 dark:text-rose-300">{fmt(activeInvoice.remainingAmount)}</strong></span>
              </div>
              <div className="awlad-action-bar">
                <button
                  type="button"
                  onClick={() => setActiveInvoice(null)}
                  className="px-3 py-1.5 rounded-md border border-slate-300 dark:border-[#2A436E] text-slate-700 dark:text-[#CBD9EE] font-bold hover:bg-slate-100 cursor-pointer"
                >
                  {t('إغلاق', 'Close')}
                </button>
                <button
                  type="button"
                  disabled={!canPrintDoc}
                  title={!canPrintDoc ? t('ليس لديك صلاحية طباعة الفواتير', 'You do not have permission to print invoices') : undefined}
                  onClick={() => {
                    if (!canPrintDoc) return;
                    handlePrint(activeInvoice);
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-[#003589] text-white rounded-md font-bold hover:bg-[#0049B0] transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{activeInvoice.type === 'quote' ? t('طباعة عرض السعر', 'Print Quote') : t('طباعة الفاتورة', 'Print Invoice')}</span>
                </button>
              </div>
            </div>
          }
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs mb-2 p-2 bg-slate-50 dark:bg-[#132544] rounded-md border border-slate-200 dark:border-[#21375C]">
            <div>
              <p className="text-slate-500 dark:text-[#97AECE]">{t('العميل:', 'Customer:')} <strong className="text-slate-800 dark:text-[#F3F7FC]">{activeInvoice.customerName ? translateSystemEntityName(activeInvoice.customerName) : '-'}</strong></p>
              <p className="text-slate-500 dark:text-[#97AECE]">{t('المستودع:', 'Warehouse:')} <strong className="text-slate-800 dark:text-[#F3F7FC]">{activeInvoice.warehouseName ? translateSystemEntityName(activeInvoice.warehouseName) : '-'}</strong></p>
              <p className="text-slate-500 dark:text-[#97AECE]">{t('أنشئت بواسطة:', 'Created by:')} <strong className="text-slate-800 dark:text-[#F3F7FC]">{activeInvoice.createdBy}</strong></p>
              {activeInvoice.convertedFromQuoteNumber && (
                <p className="text-slate-500 dark:text-[#97AECE]">{t('محولة من عرض سعر:', 'Converted from quote:')} <strong className="font-mono text-blue-900 dark:text-[#85B8FF]">{activeInvoice.convertedFromQuoteNumber}</strong></p>
              )}
            </div>
            <div>
              <p className="text-slate-500 dark:text-[#97AECE]">{t('التاريخ:', 'Date:')} <strong className="font-mono text-slate-800 dark:text-[#F3F7FC]">{activeInvoice.date}</strong></p>
              <p className="text-slate-500 dark:text-[#97AECE]">{t('المندوب:', 'Representative:')} <strong className="text-slate-800 dark:text-[#F3F7FC]">{activeInvoice.representativeName || '-'}</strong></p>
              {activeInvoice.reviewedBy && (
                <p className="text-emerald-700 dark:text-emerald-300">{t('مراجعة الإدارة:', 'Admin Review:')} <strong>{activeInvoice.reviewedBy}</strong> {activeInvoice.reviewNotes ? `(${activeInvoice.reviewNotes})` : ''}</p>
              )}
              {activeInvoice.editedBy && (
                <p className="text-amber-700 dark:text-amber-300">{t('آخر تعديل:', 'Last edited by:')} <strong>{activeInvoice.editedBy}</strong></p>
              )}
              {activeInvoice.cancelledBy && (
                <p className="text-red-700 dark:text-rose-300">{t('ألغيت بواسطة:', 'Cancelled by:')} <strong>{activeInvoice.cancelledBy}</strong> {activeInvoice.cancelReason ? `— ${activeInvoice.cancelReason}` : ''}</p>
              )}
            </div>
          </div>

          <div className="mb-2.5">
            <UnifiedDataTable<InvoiceItem>
              title={t('أصناف الفاتورة', 'Invoice Items')}
              data={activeInvoice.items}
              rowKey={(it, i) => `${(it as { id?: string }).id || it.productId || it.productName}-${i}`}
              searchable
              serverEntity="invoice_items"
              serverEnabled={Boolean(activeInvoice.id)}
              serverFilters={{ invoiceId: activeInvoice.id }}
              compact
              defaultPageSize={30}
              columns={[
                {
                  key: 'productName',
                  header: t('الصنف', 'Product'),
                  render: (it) => <span className="font-semibold">{it.productName}</span>,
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
                  render: (it) => <span className="font-bold font-mono tabular-nums">{fmt(it.quantity)}</span>,
                },
                {
                  key: 'unitPrice',
                  header: t('السعر', 'Price'),
                  align: 'center',
                  render: (it) => <span className="font-mono tabular-nums">{fmt(it.unitPrice)}</span>,
                },
                {
                  key: 'total',
                  header: t('الإجمالي', 'Total'),
                  align: 'center',
                  render: (it) => <span className="font-bold font-mono text-blue-900 dark:text-[#85B8FF] tabular-nums">{fmt(it.total)}</span>,
                },
              ]}
            />
          </div>

          {/* Payments History on this Invoice */}
          <div className="mt-2 mb-2.5 p-2.5 bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C] rounded-lg">
            <div className="flex items-center justify-between mb-1.5">
              <div className="flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                <h4 className="text-xs font-black text-slate-800 dark:text-[#F3F7FC]">
                  {t('سجل الدفعات المسددة على هذه الفاتورة', 'Payments Recorded on This Invoice')} ({fmt(activeInvoice.payments?.length || (activeInvoice.paidAmount > 0 ? 1 : 0))})
                </h4>
              </div>
              {activeInvoice.remainingAmount > 0 && activeInvoice.status === 'confirmed' && canCollectInvoicePayment && (
                <button
                  type="button"
                  onClick={() => {
                    const inv = activeInvoice;
                    setActiveInvoice(null);
                    handleOpenPaymentModal(inv);
                  }}
                  className="h-7 flex items-center gap-1 px-2.5 rounded-md bg-[#003589] hover:bg-[#0049B0] text-white text-[11px] font-bold transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{t('سداد دفعة جديدة', 'Record New Payment')}</span>
                </button>
              )}
            </div>

            {(!activeInvoice.payments || activeInvoice.payments.length === 0) ? (
              <div className="text-[11px] text-slate-500 dark:text-[#97AECE] py-1">
                {activeInvoice.paidAmount > 0 ? (
                  <p>
                    {t('تم سداد دفعة نقدية بقيمة', 'A cash payment of')}{' '}
                    <strong className="text-emerald-700 dark:text-emerald-300 font-bold">{fmt(activeInvoice.paidAmount)} {currencyLabel}</strong>{' '}
                    {t('عند إنشاء الفاتورة.', 'was paid upon invoice creation.')}
                  </p>
                ) : (
                  <p className="text-amber-700 dark:text-amber-300">
                    {t('فاتورة آجلة بالكامل، لم يتم سداد أي دفعات بعد.', 'Fully credit invoice; no payments recorded yet.')}
                  </p>
                )}
              </div>
            ) : (
              <UnifiedDataTable
                title={t('سجل الدفعات', 'Payments Log')}
                data={activeInvoice.payments}
                rowKey={(p) => p.id}
                searchable={false}
                compact
                defaultPageSize={10}
                columns={[
                  {
                    key: 'date',
                    header: t('التاريخ', 'Date'),
                    render: (p) => <span className="font-mono">{p.date}</span>,
                  },
                  {
                    key: 'amount',
                    header: t('المبلغ', 'Amount'),
                    render: (p) => <span className="font-black text-emerald-700 font-mono tabular-nums">{fmt(p.amount)} {currencyLabel}</span>,
                  },
                  {
                    key: 'method',
                    header: t('طريقة الدفع', 'Payment Method'),
                    render: (p) => <span>{p.paymentMethod === 'cash' ? t('نقدي', 'Cash') : p.paymentMethod === 'bank' ? t('بنكي', 'Bank') : t('شيك', 'Cheque')}</span>,
                  },
                  {
                    key: 'cashboxName',
                    header: t('الخزينة', 'Cashbox'),
                    render: (p) => <span className="text-slate-600">{p.cashboxName ? t(p.cashboxName) : '-'}</span>,
                  },
                  {
                    key: 'createdBy',
                    header: t('المستخدم', 'User'),
                    render: (p) => <span className="text-slate-500">{p.createdBy}</span>,
                  },
                  {
                    key: 'notes',
                    header: t('ملاحظات', 'Notes'),
                    render: (p) => <span className="text-slate-500">{p.notes || '-'}</span>,
                  },
                ]}
              />
            )}
          </div>

          {Array.isArray(activeInvoice.editHistory) && activeInvoice.editHistory.length > 0 && (
            <div className="mb-3 p-2.5 bg-amber-50/70 border border-amber-200 rounded-lg space-y-1.5">
              <div className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-amber-700" />
                <h4 className="text-xs font-black text-amber-950">
                  {t('سجل التعديلات السابقة', 'Previous Edit History')} ({fmt(activeInvoice.editHistory.length)})
                </h4>
              </div>
              <div className="space-y-1">
                {activeInvoice.editHistory.map((entry, idx) => (
                  <div
                    key={`${entry.editedAt}-${idx}`}
                    className="p-2 bg-white border border-amber-200/80 rounded-lg text-[11px] flex flex-col sm:flex-row sm:items-center justify-between gap-1.5"
                  >
                    <div className="space-y-0.5">
                      <div className="font-bold text-slate-900">
                        {t('بواسطة:', 'By:')} {entry.editedBy || t('غير محدد', 'Unspecified')}
                        {entry.reason ? ` · ${t('السبب:', 'Reason:')} ${entry.reason}` : ''}
                      </div>
                      {entry.before && entry.after && (
                        <div className="text-slate-600 font-mono">
                          {t('الإجمالي:', 'Total:')} {fmt(Number(entry.before.grandTotal ?? 0))} →{' '}
                          <strong className="text-blue-900">{fmt(Number(entry.after.grandTotal ?? 0))} {currencyLabel}</strong>
                        </div>
                      )}
                    </div>
                    <span className="font-mono text-[10px] text-slate-500 shrink-0" dir="ltr">
                      {entry.editedAt ? formatLocaleDateTime(entry.editedAt) : ''}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Modal>
      )}

      {/* Record Subsequent Payment Modal */}
      {paymentModalInvoice && (
        <Modal
          isOpen={Boolean(paymentModalInvoice)}
          onClose={() => {
            setPaymentModalInvoice(null);
            setSavedPaymentSnapshot(null);
          }}
          title={`${t('تسجيل دفعة على الفاتورة:', 'Record Payment on Invoice:')} ${paymentModalInvoice.invoiceNumber}`}
          subtitle={`${t('العميل:', 'Customer:')} ${paymentModalInvoice.customerName ? translateSystemEntityName(paymentModalInvoice.customerName) : t('نقدي عام', 'Walk-in Cash')}`}
          maxWidth="lg"
          footer={
            <DocumentActionFooter
              isSaving={isSubmittingPayment}
              canSave={canCollectInvoicePayment}
              saveDisabledReason={
                !canCollectInvoicePayment
                  ? t('ليس لديك صلاحية تسجيل دفعات على الفواتير', 'You do not have permission to record invoice payments')
                  : undefined
              }
              canPrint={canPrintDoc}
              printDisabledReason={
                !canPrintDoc ? t('ليس لديك صلاحية طباعة الإيصالات', 'You do not have permission to print receipts') : undefined
              }
              savedDoc={savedPaymentSnapshot?.meta || null}
              onSave={() => submitPayment()}
              saveLabel={t('حفظ', 'Save')}
              onPrint={handlePrintSavedPayment}
              onClose={() => {
                setPaymentModalInvoice(null);
                setSavedPaymentSnapshot(null);
              }}
            />
          }
        >
          {paymentError && (
            <div className="mb-2 p-2 bg-red-50 border border-red-200 text-red-700 rounded-md text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{paymentError}</span>
            </div>
          )}

          {/* Summary strip */}
          <div className="grid grid-cols-3 gap-px bg-slate-200 rounded-md overflow-hidden text-center text-xs mb-2 border border-slate-200">
            <div className="bg-slate-50 px-2 py-1">
              <span className="block text-[10px] text-slate-500">{t('إجمالي الفاتورة', 'Invoice Total')}</span>
              <span className="font-bold text-slate-800 tabular-nums">{fmt(paymentModalInvoice.grandTotal)} {currencyLabel}</span>
            </div>
            <div className="bg-slate-50 px-2 py-1">
              <span className="block text-[10px] text-slate-500">{t('المدفوع سابقاً', 'Previously Paid')}</span>
              <span className="font-bold text-emerald-700 tabular-nums">{fmt(paymentModalInvoice.paidAmount)}</span>
            </div>
            <div className="bg-slate-50 px-2 py-1">
              <span className="block text-[10px] text-slate-500">{t('المتبقي المطلوب', 'Remaining Due')}</span>
              <span className="font-black text-red-600 tabular-nums">{fmt(paymentModalInvoice.remainingAmount)} {currencyLabel}</span>
            </div>
          </div>

          <form onSubmit={handleSubmitPayment} onKeyDown={(e) => handleFormEnterAdvance(e)} className="space-y-2 text-xs">
            <fieldset disabled={Boolean(savedPaymentSnapshot)} className="space-y-2 min-w-0">
              <div>
                <label className="block font-bold text-slate-700 mb-0.5">{t('قيمة الدفعة الجديدة', 'New Payment Amount')} ({currencyLabel}):</label>
                <input
                  type="number"
                  required
                  min={1}
                  max={paymentModalInvoice.remainingAmount}
                  value={paymentAmount}
                  onChange={(e) => setPaymentAmount(e.target.value === '' ? '' : parseFloat(e.target.value) || 0)}
                  className="w-full h-8 px-2 py-1 rounded-md border border-slate-300 font-bold text-sm text-emerald-800 focus:border-blue-600 focus:ring-1 focus:ring-blue-600 outline-hidden"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block font-bold text-slate-700 mb-0.5">{t('الخزينة / الحساب المستلم:', 'Receiving Cashbox / Account:')}</label>
                  <select
                    value={paymentCashboxId}
                    onChange={(e) => setPaymentCashboxId(e.target.value)}
                    className="w-full h-8 px-2 py-1 rounded-md border border-slate-300 bg-white"
                  >
                    {cashboxes.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.balanceHidden ? `${t(c.name)} (${t('رصيد محجوب', 'Balance hidden')})` : `${t(c.name)} (${fmt(c.currentBalance ?? 0)} ${currencyLabel})`}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-0.5">{t('طريقة الدفع:', 'Payment Method:')}</label>
                  <select
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value as any)}
                    className="w-full h-8 px-2 py-1 rounded-md border border-slate-300 bg-white"
                  >
                    <option value="cash">{t('نقداً (كاش)', 'Cash')}</option>
                    <option value="bank">{t('تحويل بنكي', 'Bank Transfer')}</option>
                    <option value="cheque">{t('شيك مصرفي', 'Bank Cheque')}</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block font-bold text-slate-700 mb-0.5">{t('تاريخ الدفعة:', 'Payment Date:')}</label>
                  <input
                    type="date"
                    value={paymentDate}
                    onChange={(e) => setPaymentDate(e.target.value)}
                    className="w-full h-8 px-2 py-1 rounded-md border border-slate-300 font-mono"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-0.5">{t('ملاحظات / رقم الإيصال:', 'Notes / Receipt No.:')}</label>
                  <input
                    type="text"
                    value={paymentNotes}
                    onChange={(e) => setPaymentNotes(e.target.value)}
                    className="w-full h-8 px-2 py-1 rounded-md border border-slate-300"
                  />
                </div>
              </div>
            </fieldset>
          </form>
        </Modal>
      )}

      {/* Edit Invoice Modal */}
      {editModalInvoice && (
        <Modal
          isOpen={Boolean(editModalInvoice)}
          onClose={() => {
            setEditModalInvoice(null);
            setSavedEditSnapshot(null);
            setIsEditDirtyAfterSave(false);
          }}
          title={`${t('تعديل الفاتورة رقم:', 'Edit Invoice #')} ${editModalInvoice.invoiceNumber}`}
          subtitle={`${t('العميل:', 'Customer:')} ${editModalInvoice.customerName ? translateSystemEntityName(editModalInvoice.customerName) : '-'} | ${t('المستودع:', 'Warehouse:')} ${editModalInvoice.warehouseName ? translateSystemEntityName(editModalInvoice.warehouseName) : '-'}`}
          maxWidth="2xl"
          footer={
            <DocumentActionFooter
              isSaving={isSubmittingEdit}
              canSave={canEditSaleInvoice}
              saveDisabledReason={
                !canEditSaleInvoice
                  ? t('ليس لديك صلاحية تعديل فواتير المبيعات', 'You do not have permission to edit sales invoices')
                  : undefined
              }
              canPrint={canPrintDoc}
              printDisabledReason={
                !canPrintDoc ? t('ليس لديك صلاحية طباعة الفواتير', 'You do not have permission to print invoices') : undefined
              }
              savedDoc={savedEditSnapshot?.meta || null}
              isDirtyAfterSave={isEditDirtyAfterSave}
              onSave={() => submitEdit()}
              saveLabel={t('حفظ التعديلات', 'Save Changes')}
              onPrint={() => {
                if (savedEditSnapshot && !isEditDirtyAfterSave && canPrintDoc) {
                  handlePrint(savedEditSnapshot.invoice);
                }
              }}
              onClose={() => {
                setEditModalInvoice(null);
                setSavedEditSnapshot(null);
                setIsEditDirtyAfterSave(false);
              }}
            />
          }
        >
          {editError && (
            <div className="mb-2 p-2 bg-red-50 border border-red-200 text-red-700 rounded-md text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{editError}</span>
            </div>
          )}

          <form
            data-document-hotkey-scope="true"
            onSubmit={handleSubmitEdit}
            onKeyDown={(e) => {
              handleDocumentKeyDown(e, {
                onSave: () => {
                  if (!isSubmittingEdit && canEditSaleInvoice) submitEdit();
                },
              });
              handleFormEnterAdvance(e);
            }}
            className="space-y-2 text-xs"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="block font-bold text-slate-700 mb-0.5">{t('تاريخ الفاتورة:', 'Invoice Date:')}</label>
                <input
                  type="date"
                  required
                  value={editDate}
                  onChange={(e) => {
                    setEditDate(e.target.value);
                    if (savedEditSnapshot) setIsEditDirtyAfterSave(true);
                  }}
                  className="w-full h-8 px-2 py-1 rounded-md border border-slate-300 font-mono"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-0.5">{t('إجمالي الخصم', 'Total Discount')} ({currencyLabel}):</label>
                <input
                  type="number"
                  min={0}
                  value={editDiscount || ''}
                  onChange={(e) => {
                    setEditDiscount(e.target.value === '' ? 0 : parseFloat(e.target.value) || 0);
                    if (savedEditSnapshot) setIsEditDirtyAfterSave(true);
                  }}
                  className="w-full h-8 px-2 py-1 rounded-md border border-slate-300 font-bold"
                />
              </div>
            </div>

            {/* Items Table for Editing Units, Quantities & Prices */}
            <div>
              <label className="block font-bold text-slate-700 mb-1">
                {t('أصناف الفاتورة (انقر للتعديل السريع أو بالزر الأيمن للخيارات):', 'Invoice Items (Click to Edit Inline or Right-Click for Options):')}
              </label>
              <EditableItemGrid
                rows={editItems.map((it, idx) => {
                  const prod = products.find((p) => p.id === it.productId);
                  return {
                    ...it,
                    productCode: it.productCode || prod?.code,
                    groupName: it.groupName || prod?.groupName,
                    categoryName: it.categoryName || prod?.category,
                    sellingPrice: it.unitPrice,
                    rowKey: `${it.productId}-${it.unit}-${idx}`,
                  };
                })}
                products={products}
                warehouses={warehouses}
                currency={settings.currency}
                priceMode="selling"
                showPriceColumns
                allowUnitEdit
                allowQtyEdit
                allowPriceEdit={canEditSaleInvoice}
                canDelete={editItems.length > 1}
                canDuplicate={false}
                canAddNew={false}
                hideCostInfo={!canViewPurchaseCost}
                canViewPurchasePrice={canViewPurchaseCost}
                recalcPriceOnUnitChange
                onUpdateRow={(idx, patch) => {
                  if (savedEditSnapshot) setIsEditDirtyAfterSave(true);
                  setEditItems((prev) =>
                    prev.map((it, i) => {
                      if (i !== idx) return it;
                      const nextUnit = patch.unit ?? it.unit;
                      const nextFactor = patch.unitFactor ?? it.unitFactor;
                      const nextQty = patch.quantity !== undefined ? Math.max(0.001, patch.quantity) : it.quantity;
                      const nextPrice = patch.unitPrice !== undefined ? Math.max(0, patch.unitPrice) : it.unitPrice;
                      const nextDisc = patch.discount !== undefined ? Math.max(0, patch.discount) : (it.discount || 0);
                      return {
                        ...it,
                        unit: nextUnit,
                        unitFactor: nextFactor,
                        quantity: nextQty,
                        unitPrice: nextPrice,
                        discount: nextDisc,
                        total: computeLineTotal(nextQty, nextPrice, nextDisc),
                      };
                    })
                  );
                }}
                onDeleteRow={(idx) => {
                  if (editItems.length <= 1) return;
                  if (savedEditSnapshot) setIsEditDirtyAfterSave(true);
                  setEditItems((prev) => prev.filter((_, i) => i !== idx));
                }}
                onFocusedRowChange={(_row, idx) => {
                  if (typeof idx === 'number' && idx >= 0) {
                    setEditFocusedRowIndex(idx);
                  }
                }}
                onNotify={(msg) => setActionMessage({ type: 'success', text: msg })}
                maxHeightClass="max-h-60"
              />
              {editModalInvoice.customerId && editItems[editFocusedRowIndex] && (() => {
                const focusedRow = editItems[editFocusedRowIndex];
                const focusedProd = products.find((p) => p.id === focusedRow.productId) || null;
                if (!focusedProd) return null;
                const editCustomer = customers.find((c) => c.id === editModalInvoice.customerId) || null;
                const activeMap =
                  editPriceHistoryState.customerId === editModalInvoice.customerId
                    ? editPriceHistoryState.map
                    : {};
                const raw =
                  activeMap[focusedProd.id] ||
                  (editPriceHistoryState.customerId !== editModalInvoice.customerId && !isLoadingEditPriceHistory
                    ? editCustomer?.priceHistory?.[focusedProd.id]
                    : undefined) ||
                  [];
                const entries = formatCustomerPriceHistoryForDisplay({
                  entries: raw,
                  product: focusedProd,
                  selectedUnitName: focusedRow.unit,
                  sortMode: 'price_asc',
                });
                return (
                  <div className="mt-1.5">
                    <CustomerLastPricesBar
                      entries={entries}
                      currencyLabel={currencyLabel}
                      loading={isLoadingEditPriceHistory && editPriceHistoryState.customerId !== editModalInvoice.customerId}
                      allowSelect={canEditSaleInvoice}
                      onSelectPrice={(unitPrice) => {
                        if (savedEditSnapshot) setIsEditDirtyAfterSave(true);
                        setEditItems((prev) =>
                          prev.map((it, idx) =>
                            idx === editFocusedRowIndex
                              ? {
                                  ...it,
                                  unitPrice,
                                  total: computeLineTotal(it.quantity, unitPrice, it.discount || 0),
                                }
                              : it
                          )
                        );
                      }}
                      compact
                    />
                  </div>
                );
              })()}
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-0.5">{t('ملاحظات الفاتورة:', 'Invoice Notes:')}</label>
              <textarea
                rows={2}
                value={editNotes}
                onChange={(e) => {
                  setEditNotes(e.target.value);
                  if (savedEditSnapshot) setIsEditDirtyAfterSave(true);
                }}
                className="w-full px-2 py-1 rounded-md border border-slate-300"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-0.5">
                {t('سبب التعديل (إلزامي للتدقيق):', 'Edit Reason (Required for Audit):')} <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                required
                value={editReason}
                onChange={(e) => {
                  setEditReason(e.target.value);
                  if (savedEditSnapshot) setIsEditDirtyAfterSave(true);
                }}
                className="w-full h-8 px-2 py-1 rounded-md border border-slate-300 font-semibold focus:border-blue-600 outline-hidden"
              />
            </div>

            {/* Recalculated Summary */}
            {(() => {
              const subtotal = editItems.reduce((acc, it) => acc + computeLineTotal(it.quantity, it.unitPrice, it.discount || 0), 0);
              const grand = Math.max(0, subtotal - editDiscount);
              const diff = grand - editModalInvoice.grandTotal;
              return (
                <div className="p-2 bg-blue-50/70 rounded-md border border-blue-200 flex items-center justify-between text-xs">
                  <div>
                    <span className="text-slate-600 block text-[10px]">{t('الإجمالي المحسوب الجديد:', 'New Calculated Total:')}</span>
                    <strong className="text-sm font-black text-blue-950">{fmt(grand)} {currencyLabel}</strong>
                  </div>
                  <div>
                    <span className="text-slate-600 block text-[10px]">{t('الفرق عن الفاتورة الأصلية:', 'Difference from Original:')}</span>
                    <strong className={`text-sm font-black ${diff > 0 ? 'text-red-700' : diff < 0 ? 'text-emerald-700' : 'text-slate-600'}`}>
                      {diff > 0 ? `+${fmt(diff)}` : fmt(diff)} {currencyLabel}
                    </strong>
                  </div>
                </div>
              );
            })()}
          </form>
        </Modal>
      )}

      {/* Confirm Rep Invoice Review Modal */}
      {reviewTarget && (
        <Modal
          isOpen={Boolean(reviewTarget)}
          onClose={() => setReviewTarget(null)}
          title={`${t('تأكيد مراجعة فاتورة المندوب', 'Confirm Rep Invoice Review')} (${reviewTarget.invoiceNumber})`}
          maxWidth="md"
          footer={
            <div className="awlad-action-bar">
              <button type="button" onClick={() => setReviewTarget(null)} className="px-3 py-1.5 rounded-md border border-slate-300 font-bold cursor-pointer">
                {t('إلغاء', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={isSubmittingReview || !canReviewInvoices}
                onClick={(e) => handleSubmitReview(e as unknown as React.FormEvent)}
                className="px-3 py-1.5 rounded-md bg-[#003589] hover:bg-[#0049B0] text-white font-black cursor-pointer disabled:opacity-50"
              >
                {isSubmittingReview ? t('جاري الحفظ...', 'Saving...') : t('حفظ المراجعة', 'Save Review')}
              </button>
            </div>
          }
        >
          <p className="text-xs text-slate-600 mb-2">
            {isLtr
              ? `This invoice was already executed and posted to inventory & accounts from the rep app (${reviewTarget.representativeName || reviewTarget.createdBy}). Confirming review only updates the review status without duplicating any entry.`
              : `هذه الفاتورة نُفذت وقُيدت بالفعل في المخزون والحسابات من تطبيق المندوب (${reviewTarget.representativeName || reviewTarget.createdBy}). تأكيد المراجعة يحدّث حالة المراجعة فقط دون تكرار أي قيد.`}
          </p>
          <form onSubmit={handleSubmitReview} onKeyDown={(e) => handleFormEnterAdvance(e)} className="space-y-2 text-xs">
            <div>
              <label className="block font-bold text-slate-700 mb-0.5">{t('ملاحظات المراجعة (اختياري):', 'Review Notes (Optional):')}</label>
              <textarea
                rows={2}
                value={reviewNotesInput}
                onChange={(e) => setReviewNotesInput(e.target.value)}
                className="w-full px-2 py-1 rounded-md border border-slate-300"
              />
            </div>
          </form>
        </Modal>
      )}

      {/* New Quote Modal */}
      {isNewQuoteOpen && (
        <Modal
          isOpen={isNewQuoteOpen}
          onClose={() => {
            setIsNewQuoteOpen(false);
            setSavedQuoteSnapshot(null);
          }}
          title={t('إنشاء عرض سعر جديد', 'Create New Price Quote')}
          subtitle={t('لا يخصم من المخزون ولا يُقيد مالياً إلا بعد التحويل لفاتورة بيع', 'Does not affect stock or finances until converted to a sales invoice')}
          maxWidth="3xl"
          footer={
            <DocumentActionFooter
              isSaving={isSubmittingQuote}
              canSave={canManageSales}
              saveDisabledReason={
                !canManageSales ? t('ليس لديك صلاحية إنشاء عروض الأسعار', 'You do not have permission to create quotes') : undefined
              }
              canPrint={canPrintDoc}
              printDisabledReason={
                !canPrintDoc ? t('ليس لديك صلاحية طباعة عروض الأسعار', 'You do not have permission to print quotes') : undefined
              }
              savedDoc={savedQuoteSnapshot?.meta || null}
              onSave={() => submitQuote()}
              saveLabel={t('حفظ', 'Save')}
              onPrint={() => {
                if (savedQuoteSnapshot && canPrintDoc) {
                  handlePrint(savedQuoteSnapshot.invoice);
                }
              }}
              onNewDocument={() => resetQuoteForm()}
              onClose={() => {
                setIsNewQuoteOpen(false);
                setSavedQuoteSnapshot(null);
              }}
              extraSummary={
                <div className="text-xs font-black text-blue-950 dark:text-[#85B8FF] tabular-nums">
                  {t('الصافي المقترح:', 'Suggested Net:')} {fmt(Math.max(0, quoteItems.reduce((s, it) => s + it.total, 0) - Number(quoteDiscountTotal || 0)))} {currencyLabel}
                </div>
              }
            />
          }
        >
          {quoteError && (
            <div className="mb-2 p-2 bg-red-50 border border-red-200 text-red-700 rounded-md text-xs font-bold">
              {quoteError}
            </div>
          )}

          <form
            data-document-hotkey-scope="true"
            onSubmit={handleSubmitQuote}
            onKeyDown={(e) => {
              handleDocumentKeyDown(e, {
                onSave: () => {
                  if (!isSubmittingQuote && !savedQuoteSnapshot && canManageSales) submitQuote();
                },
                onFocusProductSearch: () => quoteProductSearchRef.current?.focus(),
                onFocusPartySelect: () => {
                  const btn = e.currentTarget.querySelector<HTMLElement>('[data-doc-party-select="true"]');
                  btn?.focus();
                },
              });
              handleFormEnterAdvance(e);
            }}
            className="space-y-2 text-xs"
          >
            <fieldset disabled={Boolean(savedQuoteSnapshot)} className="space-y-2 min-w-0">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <SearchableFilterSelect
                    id="quote-modal-customer"
                    isDocPartySelect
                    label={t('العميل', 'Customer')}
                    disabled={Boolean(savedQuoteSnapshot)}
                    value={quoteCustomerId}
                    onChange={setQuoteCustomerId}
                    onValueSelected={() => {
                      window.setTimeout(() => quoteGroupTriggerRef.current?.focus(), 25);
                    }}
                    options={customers.map((c) => ({
                      value: c.id,
                      label: c.shopName ? `${c.shopName} (${c.name})` : c.name,
                      subtitle: c.phone || undefined,
                      searchText: `${c.name} ${c.shopName || ''} ${c.phone || ''}`,
                    }))}
                    includeAllOption={false}
                    minSearchChars={1}
                    placeholder={t('-- عميل عام / أو ابحث بحرف واحد --', '-- Walk-in / Search 1+ char --')}
                    searchPlaceholder={t('ابحث باسم العميل أو الهاتف...', 'Search customer or phone...')}
                    allowClear
                    buttonClassName="rounded-md h-8"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-0.5">{t('المستودع المقترح:', 'Suggested Warehouse:')}</label>
                  <select
                    value={quoteWarehouseId}
                    onChange={(e) => setQuoteWarehouseId(e.target.value)}
                    className="w-full h-8 px-2 py-1 rounded-md border border-slate-300 bg-white font-bold"
                  >
                    <option value="">{t('-- اختيار المستودع --', '-- Select Warehouse --')}</option>
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>{t(w.name)}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-0.5">{t('التاريخ:', 'Date:')}</label>
                  <input
                    type="date"
                    value={quoteDate}
                    onChange={(e) => setQuoteDate(e.target.value)}
                    className="w-full h-8 px-2 py-1 rounded-md border border-slate-300 font-mono"
                  />
                </div>
              </div>

              <div className="p-2.5 bg-slate-50 rounded-lg border border-slate-200 space-y-1.5">
                <label className="block font-bold text-slate-700">{t('إضافة أصناف لعرض السعر:', 'Add Items to Price Quote:')}</label>
                <LinkedGroupCategoryFilter
                  productGroups={productGroups}
                  categories={categories}
                  selectedGroupId={quoteGroupFilter}
                  selectedCategoryId={quoteCategoryFilter}
                  groupTriggerRef={quoteGroupTriggerRef}
                  categoryTriggerRef={quoteCategoryTriggerRef}
                  allowAll={false}
                  minSearchChars={1}
                  autoAdvanceOnSelect
                  onCategoryAfterSelect={() => {
                    window.setTimeout(() => quoteProductSearchRef.current?.focus(), 20);
                  }}
                  onFilterChange={(nextGroupId, nextCategoryId) => {
                    setQuoteGroupFilter(nextGroupId);
                    setQuoteCategoryFilter(nextCategoryId);
                    const { clearSelectedProduct } = resolveGroupCategoryCascade(
                      products,
                      productGroups,
                      categories,
                      nextGroupId,
                      nextCategoryId,
                      quoteSelectedProductId
                    );
                    if (clearSelectedProduct) {
                      setQuoteSelectedProductId('');
                    }
                  }}
                />
                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="flex-1">
                    <ProductSearchSelect
                      inputRef={quoteProductSearchRef}
                      products={scopedQuoteProducts}
                      warehouses={warehouses}
                      warehouseId={quoteWarehouseId}
                      selectedProductId={quoteSelectedProductId}
                      minSearchChars={1}
                      onSelect={(p) => {
                        if (savedQuoteSnapshot) return;
                        setQuoteSelectedProductId(p.id);
                        handleAddQuoteItem(p.id);
                      }}
                      onAfterSelect={() => {
                        window.setTimeout(() => quoteProductSearchRef.current?.focus(), 25);
                      }}
                      clearOnSelect
                      currency={currencyLabel}
                    />
                  </div>
                  <div className="w-full sm:w-28">
                    <QuantityInput
                      inputRef={quoteQtyInputRef}
                      allowDecimals
                      min={0.001}
                      value={quoteQty}
                      onChange={setQuoteQty}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.stopPropagation();
                          quoteProductSearchRef.current?.focus();
                        }
                      }}
                      ariaLabel={t('الكمية', 'Qty')}
                      inputClassName="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-center font-mono font-bold bg-white"
                    />
                  </div>
                </div>
              </div>

              <EditableItemGrid
                rows={quoteItems.map((it, idx) => {
                  const prod = products.find((p) => p.id === it.productId);
                  return {
                    ...it,
                    productCode: it.productCode || prod?.code,
                    groupName: it.groupName || prod?.groupName,
                    categoryName: it.categoryName || prod?.category,
                    sellingPrice: it.unitPrice,
                    rowKey: `${it.productId}-${it.unit}-${idx}`,
                  };
                })}
                products={products}
                warehouses={warehouses}
                currency={settings.currency}
                priceMode="selling"
                showPriceColumns
                allowUnitEdit={!savedQuoteSnapshot}
                allowQtyEdit={!savedQuoteSnapshot}
                allowPriceEdit={!savedQuoteSnapshot}
                canDelete={!savedQuoteSnapshot}
                canDuplicate={!savedQuoteSnapshot}
                canAddNew={!savedQuoteSnapshot}
                hideCostInfo={!canViewPurchaseCost}
                canViewPurchasePrice={canViewPurchaseCost}
                recalcPriceOnUnitChange
                onUpdateRow={(idx, patch) => {
                  if (savedQuoteSnapshot) return;
                  setQuoteItems((prev) =>
                    prev.map((row, i) => {
                      if (i !== idx) return row;
                      const nextUnit = patch.unit ?? row.unit;
                      const nextFactor = patch.unitFactor ?? row.unitFactor;
                      const nextQty = patch.quantity !== undefined ? Math.max(0.001, patch.quantity) : row.quantity;
                      const nextPrice = patch.unitPrice !== undefined ? Math.max(0, patch.unitPrice) : row.unitPrice;
                      const nextDisc = patch.discount !== undefined ? Math.max(0, patch.discount) : (row.discount || 0);
                      return {
                        ...row,
                        unit: nextUnit,
                        unitFactor: nextFactor,
                        quantity: nextQty,
                        unitPrice: nextPrice,
                        discount: nextDisc,
                        total: computeLineTotal(nextQty, nextPrice, nextDisc),
                      };
                    })
                  );
                }}
                onDuplicateRow={(idx) => {
                  if (savedQuoteSnapshot) return;
                  const target = quoteItems[idx];
                  if (!target) return;
                  setQuoteItems((prev) => {
                    const next = [...prev];
                    next.splice(idx + 1, 0, { ...target });
                    return next;
                  });
                }}
                onDeleteRow={(idx) => {
                  if (savedQuoteSnapshot) return;
                  setQuoteItems((prev) => prev.filter((_, i) => i !== idx));
                }}
                onAddNewItem={() => window.setTimeout(() => quoteProductSearchRef.current?.focus(), 20)}
                onGridAdvanceOut={() => window.setTimeout(() => quoteProductSearchRef.current?.focus(), 20)}
                onNotify={(msg) => setActionMessage({ type: 'success', text: msg })}
                emptyStateText={t('لم تُضف أصناف بعد', 'No items added yet')}
                maxHeightClass="max-h-56"
              />

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="block font-bold text-slate-700 mb-0.5">{t('المندوب (اختياري):', 'Representative (Optional):')}</label>
                  <select
                    value={quoteRepId}
                    onChange={(e) => setQuoteRepId(e.target.value)}
                    className="w-full h-8 px-2 py-1 rounded-md border border-slate-300 bg-white font-bold"
                  >
                    <option value="">{t('-- بدون مندوب --', '-- No Rep --')}</option>
                    {representatives.map((r) => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-0.5">{t('الخصم الإجمالي', 'Total Discount')} ({currencyLabel}):</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={quoteDiscountTotal}
                    onChange={(e) => setQuoteDiscountTotal(e.target.value === '' ? '' : parseFloat(e.target.value) || 0)}
                    className="w-full h-8 px-2 py-1 rounded-md border border-slate-300 font-mono font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-0.5">{t('ملاحظات عرض السعر:', 'Quote Notes:')}</label>
                  <input
                    type="text"
                    value={quoteNotes}
                    onChange={(e) => setQuoteNotes(e.target.value)}
                    className="w-full h-8 px-2 py-1 rounded-md border border-slate-300"
                  />
                </div>
              </div>
            </fieldset>
          </form>
        </Modal>
      )}

      {/* Convert Quote to Sales Invoice Modal */}
      {convertQuoteTarget && (
        <Modal
          isOpen={Boolean(convertQuoteTarget)}
          onClose={() => {
            setConvertQuoteTarget(null);
            setSavedConvertSnapshot(null);
            setConvertError(null);
          }}
          title={
            isLtr
              ? `Convert Price Quote ${convertQuoteTarget.invoiceNumber} to Sales Invoice`
              : `تحويل عرض السعر ${convertQuoteTarget.invoiceNumber} إلى فاتورة بيع`
          }
          maxWidth="lg"
          footer={
            <DocumentActionFooter
              isSaving={isConvertingQuote}
              canSave={canManageSales}
              saveDisabledReason={
                !canManageSales
                  ? t('ليس لديك صلاحية تحويل عروض الأسعار لفواتير بيع', 'You do not have permission to convert price quotes to invoices')
                  : undefined
              }
              canPrint={canPrintDoc}
              printDisabledReason={
                !canPrintDoc ? t('ليس لديك صلاحية طباعة الفواتير', 'You do not have permission to print invoices') : undefined
              }
              savedDoc={savedConvertSnapshot?.meta || null}
              onSave={() => submitConvertQuote()}
              saveLabel={t('حفظ وتحويل لفاتورة', 'Save & Convert')}
              onPrint={() => {
                if (savedConvertSnapshot && canPrintDoc) {
                  handlePrint(savedConvertSnapshot.invoice);
                }
              }}
              onClose={() => {
                setConvertQuoteTarget(null);
                setSavedConvertSnapshot(null);
                setConvertError(null);
              }}
            />
          }
        >
          {convertError && (
            <div className="mb-2 p-2 bg-red-50 border border-red-200 text-red-700 rounded-md text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{convertError}</span>
            </div>
          )}
          <form onSubmit={handleSubmitConvertQuote} onKeyDown={(e) => handleFormEnterAdvance(e)} className="space-y-2 text-xs">
            <fieldset disabled={Boolean(savedConvertSnapshot)} className="space-y-2 min-w-0">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block font-bold text-slate-700 mb-0.5">{t('مستودع الصرف:', 'Dispatch Warehouse:')}</label>
                  <select
                    value={convertWarehouseId}
                    onChange={(e) => setConvertWarehouseId(e.target.value)}
                    className="w-full h-8 px-2 py-1 rounded-md border border-slate-300 bg-white font-bold"
                  >
                    <option value="">{t('-- اختيار المستودع --', '-- Select Warehouse --')}</option>
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>{t(w.name)}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-0.5">{t('الخزينة:', 'Cashbox:')}</label>
                  <select
                    value={convertCashboxId}
                    onChange={(e) => setConvertCashboxId(e.target.value)}
                    className="w-full h-8 px-2 py-1 rounded-md border border-slate-300 bg-white font-bold"
                  >
                    <option value="">{t('-- اختيار الخزينة --', '-- Select Cashbox --')}</option>
                    {cashboxes.map((cb) => (
                      <option key={cb.id} value={cb.id}>{t(cb.name)}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="block font-bold text-slate-700 mb-0.5">{t('نوع الدفع:', 'Payment Type:')}</label>
                  <select
                    value={convertPaymentType}
                    onChange={(e) => {
                      const nextType = e.target.value as 'cash' | 'partial' | 'credit';
                      setConvertPaymentType(nextType);
                      if (nextType === 'cash') {
                        setConvertPaidAtInvoice(Math.max(0, convertQuoteTarget.subtotal - Number(convertDiscountTotal || 0)));
                      } else if (nextType === 'credit') {
                        setConvertPaidAtInvoice('');
                      }
                    }}
                    className="w-full h-8 px-2 py-1 rounded-md border border-slate-300 bg-white font-bold"
                  >
                    <option value="cash">{t('نقدي', 'Cash')}</option>
                    <option value="partial">{t('جزئي', 'Partial')}</option>
                    <option value="credit">{t('آجل', 'Credit')}</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-0.5">{t('المدفوع:', 'Paid:')}</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={convertPaidAtInvoice}
                    onChange={(e) => setConvertPaidAtInvoice(e.target.value === '' ? '' : parseFloat(e.target.value) || 0)}
                    className="w-full h-8 px-2 py-1 rounded-md border border-slate-300 font-mono font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-0.5">{t('الخصم:', 'Discount:')}</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={convertDiscountTotal}
                    onChange={(e) => setConvertDiscountTotal(e.target.value === '' ? '' : parseFloat(e.target.value) || 0)}
                    className="w-full h-8 px-2 py-1 rounded-md border border-slate-300 font-mono font-bold"
                  />
                </div>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-0.5">{t('ملاحظات الفاتورة:', 'Invoice Notes:')}</label>
                <input
                  type="text"
                  value={convertNotes}
                  onChange={(e) => setConvertNotes(e.target.value)}
                  className="w-full h-8 px-2 py-1 rounded-md border border-slate-300"
                />
              </div>
            </fieldset>
          </form>
        </Modal>
      )}
    </div>
  );
};
