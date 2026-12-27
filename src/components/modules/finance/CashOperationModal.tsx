import React, { useState, useEffect } from 'react';
import { Wallet, AlertCircle } from 'lucide-react';
import { useData } from '../../../context/DataContext';
import { useAuth } from '../../../context/AuthContext';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleNumber } from '../../../i18n/translator';
import { CashOperationType, FinancialTransaction } from '../../../types';
import { Modal } from '../../common/Modal';
import { DocumentActionFooter, SavedDocumentMeta } from '../../common/DocumentActionFooter';
import { PrintDocumentModal, PrintData } from '../../common/PrintDocument';
import { handleFormEnterAdvance, handleDocumentKeyDown } from '../../../utils/keyboardForm';

interface CashOperationModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialMode?: CashOperationType;
  onCompleted?: (tx?: FinancialTransaction) => void;
}

const OP_LABELS: Record<
  CashOperationType,
  { titleAr: string; titleEn: string; badgeAr: string; badgeEn: string; defaultCategory: string }
> = {
  cash_withdrawal: {
    titleAr: 'سحب نقدي من الخزينة',
    titleEn: 'Cash Withdrawal from Cashbox',
    badgeAr: 'سحب نقدي',
    badgeEn: 'Withdrawal',
    defaultCategory: 'سحب نقدي',
  },
  cash_deposit: {
    titleAr: 'إيداع نقدي بالخزينة',
    titleEn: 'Cash Deposit to Cashbox',
    badgeAr: 'إيداع نقدي',
    badgeEn: 'Deposit',
    defaultCategory: 'إيداع نقدي',
  },
  cashbox_transfer: {
    titleAr: 'ترحيل / تحويل بين الخزائن',
    titleEn: 'Transfer Between Cashboxes',
    badgeAr: 'ترحيل نقدي',
    badgeEn: 'Transfer',
    defaultCategory: 'ترحيل بين الخزائن',
  },
  expense: {
    titleAr: 'تسجيل مصروف تشغيل',
    titleEn: 'Record Operating Expense',
    badgeAr: 'مصروفات',
    badgeEn: 'Expense',
    defaultCategory: 'مصروفات تشغيل',
  },
  profit_deposit: {
    titleAr: 'إيداع ربحي / إيراد خزينة',
    titleEn: 'Profit / Revenue Deposit',
    badgeAr: 'إيداع ربحي',
    badgeEn: 'Profit Deposit',
    defaultCategory: 'إيداع ربحي',
  },
};

export const CashOperationModal: React.FC<CashOperationModalProps> = ({
  isOpen,
  onClose,
  initialMode = 'cash_deposit',
  onCompleted,
}) => {
  const { cashboxes, settings, executeCashOperation } = useData();
  const { currentUser, hasPermission } = useAuth();
  const { t } = usePreferences();
  const [opType, setOpType] = useState<CashOperationType>(initialMode);
  const [cashboxId, setCashboxId] = useState<string>('');
  const [targetCashboxId, setTargetCashboxId] = useState<string>('');
  const [amount, setAmount] = useState<number | ''>('');
  const [date, setDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [category, setCategory] = useState<string>('');
  const [recipientOrPayer, setRecipientOrPayer] = useState<string>('');
  const [relatedDocType, setRelatedDocType] = useState<string>('');
  const [relatedDocId, setRelatedDocId] = useState<string>('');
  const [relatedDocNumber, setRelatedDocNumber] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [savedOpSnapshot, setSavedOpSnapshot] = useState<{ meta: SavedDocumentMeta; printData: PrintData } | null>(null);
  const [printData, setPrintData] = useState<PrintData | null>(null);

  const canSaveOp = currentUser?.role === 'admin' || hasPermission('canManageCashboxes');
  const canPrintDoc = currentUser?.role === 'admin' || hasPermission('canPrint');

  const resetFormFields = (nextMode: CashOperationType) => {
    setOpType(nextMode);
    setCategory('');
    setCashboxId(cashboxes[0]?.id || '');
    setTargetCashboxId(cashboxes[1]?.id || cashboxes[0]?.id || '');
    setAmount('');
    setDate(new Date().toISOString().split('T')[0]);
    setRecipientOrPayer('');
    setRelatedDocType('');
    setRelatedDocId('');
    setRelatedDocNumber('');
    setNotes('');
    setError(null);
    setSavedOpSnapshot(null);
  };

  useEffect(() => {
    if (isOpen) {
      resetFormFields(initialMode);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialMode]);

  useEffect(() => {
    if (!isOpen || cashboxes.length === 0) return;
    if (!cashboxId || !cashboxes.some((c) => c.id === cashboxId)) {
      setCashboxId(cashboxes[0].id);
    }
    if (!targetCashboxId || !cashboxes.some((c) => c.id === targetCashboxId)) {
      setTargetCashboxId(cashboxes[1]?.id || cashboxes[0].id);
    }
  }, [isOpen, cashboxes, cashboxId, targetCashboxId]);

  const handleModeChange = (nextMode: CashOperationType) => {
    if (savedOpSnapshot) return;
    setOpType(nextMode);
    setError(null);
  };

  const selectedCb = cashboxes.find((c) => c.id === cashboxId);
  const targetCb = cashboxes.find((c) => c.id === targetCashboxId);
  const isOutflow = opType === 'cash_withdrawal' || opType === 'cashbox_transfer' || opType === 'expense';
  const currentBalance = Number(selectedCb?.currentBalance || 0);
  const amountNum = Number(amount || 0);
  const projectedBalance = isOutflow ? currentBalance - amountNum : currentBalance + amountNum;

  const handleSave = async () => {
    if (isSubmitting || savedOpSnapshot) return;
    if (!canSaveOp) {
      setError(t('ليس لديك صلاحية تنفيذ العمليات النقدية', 'You do not have permission to record cashbox operations'));
      return;
    }
    setError(null);

    if (!cashboxId) {
      setError(t('يرجى تحديد الخزينة', 'Please select a cashbox'));
      return;
    }
    if (opType === 'cashbox_transfer' && (!targetCashboxId || targetCashboxId === cashboxId)) {
      setError(t('يرجى تحديد خزينة وجهة مختلفة للترحيل', 'Please select a different destination cashbox'));
      return;
    }
    if ((relatedDocId.trim() || relatedDocNumber.trim()) && !relatedDocType) {
      setError(t('يرجى تحديد نوع المستند الأصلي المرتبط', 'Please choose the source document type'));
      return;
    }
    if (!amountNum || amountNum <= 0) {
      setError(t('يرجى إدخال مبلغ صحيح أكبر من الصفر', 'Please enter a valid amount greater than zero'));
      return;
    }
    if (isOutflow && currentBalance < amountNum) {
      setError(
        t(
          `الرصيد المتاح (${formatLocaleNumber(currentBalance)}) في ${selectedCb?.name || 'الخزينة'} لا يكفي لهذه العملية.`,
          `Available balance (${formatLocaleNumber(currentBalance)}) in ${selectedCb ? t(selectedCb.name) : 'Cashbox'} is insufficient for this operation.`
        )
      );
      return;
    }

    setIsSubmitting(true);
    let res: { success: boolean; transaction?: any; error?: string };
    try {
      res = await executeCashOperation({
        type: opType,
        cashboxId,
        targetCashboxId: opType === 'cashbox_transfer' ? targetCashboxId : undefined,
        amount: amountNum,
        date,
        category: category.trim() || OP_LABELS[opType].defaultCategory,
        recipientOrPayer: recipientOrPayer.trim(),
        relatedDocType: relatedDocType || undefined,
        relatedDocId: relatedDocId.trim() || undefined,
        relatedDocNumber: relatedDocNumber.trim() || undefined,
        notes: notes.trim(),
      });
    } finally {
      setIsSubmitting(false);
    }

    if (!res.success) {
      setError(res.error ? t(res.error) : t('تعذر تنفيذ العملية النقدية', 'Failed to execute cash operation'));
      return;
    }

    if (onCompleted) onCompleted(res.transaction);

    const m = OP_LABELS[opType];
    const txNum = res.transaction?.transactionNumber || `CASH-${Date.now().toString().slice(-6)}`;
    const transferNote =
      opType === 'cashbox_transfer' && targetCb
        ? `${t('من:', 'From:')} ${selectedCb ? t(selectedCb.name) : ''} → ${t('إلى:', 'To:')} ${t(targetCb.name)}`
        : '';
    const combinedNotes = [transferNote, category.trim(), notes.trim()].filter(Boolean).join(' | ');

    setSavedOpSnapshot({
      meta: {
        docNumber: txNum,
        statusLabel: t(m.badgeAr, m.badgeEn),
      },
      printData: {
        title: t(m.titleAr, m.titleEn),
        docNumber: txNum,
        docType: isOutflow ? t('سند صرف', 'Payment Voucher') : t('سند قبض', 'Receipt Voucher'),
        date: res.transaction?.date || date,
        partyName:
          recipientOrPayer.trim() ||
          (opType === 'cashbox_transfer' && targetCb
            ? `${selectedCb ? t(selectedCb.name) : ''} → ${t(targetCb.name)}`
            : selectedCb
            ? t(selectedCb.name)
            : ''),
        warehouseName: selectedCb ? t(selectedCb.name) : undefined,
        paymentType: t(m.badgeAr, m.badgeEn),
        grandTotal: amountNum,
        paidAmount: amountNum,
        previousBalance: currentBalance,
        currentBalance: projectedBalance,
        notes: combinedNotes,
      },
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await handleSave();
  };

  const meta = OP_LABELS[opType];
  const isLockedSaved = Boolean(savedOpSnapshot);

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        title={t(meta.titleAr, meta.titleEn)}
        subtitle={t('تسجيل وتوثيق فوري للعملية النقدية على الخزينة وسجل المراجعة', 'Instant recording and audit logging of cashbox transaction')}
        maxWidth="lg"
        footer={
          <DocumentActionFooter
            isSaving={isSubmitting}
            canSave={canSaveOp}
            saveDisabledReason={t('ليس لديك صلاحية تنفيذ العمليات النقدية', 'No permission to record cashbox transactions')}
            canPrint={canPrintDoc}
            savedDoc={savedOpSnapshot?.meta || null}
            onSave={handleSave}
            onPrint={() => {
              if (!savedOpSnapshot || !canPrintDoc) return;
              setPrintData(savedOpSnapshot.printData);
            }}
            onNewDocument={() => resetFormFields(opType)}
            onClose={onClose}
            compact
          />
        }
      >
        <form
          data-document-hotkey-scope="true"
          onSubmit={handleSubmit}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
              handleDocumentKeyDown(e, { onSave: handleSave });
              return;
            }
            handleFormEnterAdvance(e);
          }}
          className="space-y-2.5 text-xs"
        >
          {/* Operation Type Switcher */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-1 bg-slate-100 p-1 rounded-lg">
            {(Object.keys(OP_LABELS) as CashOperationType[]).map((key) => (
              <button
                key={key}
                type="button"
                disabled={isLockedSaved}
                onClick={() => handleModeChange(key)}
                className={`py-1.5 px-2 rounded-md font-bold text-[11px] transition-all cursor-pointer disabled:opacity-60 ${
                  opType === key
                    ? 'bg-blue-900 text-white shadow-xs'
                    : 'text-slate-600 hover:bg-white'
                }`}
              >
                {t(OP_LABELS[key].badgeAr, OP_LABELS[key].badgeEn)}
              </button>
            ))}
          </div>

          {error && (
            <div className="p-2 rounded-lg bg-red-50 border border-red-200 text-red-800 font-bold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block font-bold text-slate-700 mb-0.5">
                {opType === 'cashbox_transfer' ? t('من خزينة / حساب:', 'From Cashbox / Account:') : t('الخزينة / الحساب البنكي:', 'Cashbox / Bank Account:')}
              </label>
              <select
                value={cashboxId}
                disabled={isLockedSaved}
                onChange={(e) => setCashboxId(e.target.value)}
                required
                className="w-full h-8 bg-white border border-slate-300 rounded-md px-2.5 py-1 font-bold disabled:bg-slate-100"
              >
                {cashboxes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.balanceHidden
                      ? `${t(c.name)} (${t('رصيد محجوب', 'Balance Hidden')})`
                      : `${t(c.name)} (${formatLocaleNumber(c.currentBalance ?? 0)} ${t(settings.currency)})`}
                  </option>
                ))}
              </select>
            </div>

            {opType === 'cashbox_transfer' ? (
              <div>
                <label className="block font-bold text-slate-700 mb-0.5">{t('إلى خزينة / حساب وجهة:', 'To Destination Cashbox / Account:')}</label>
                <select
                  value={targetCashboxId}
                  disabled={isLockedSaved}
                  onChange={(e) => setTargetCashboxId(e.target.value)}
                  required
                  className="w-full h-8 bg-white border border-slate-300 rounded-md px-2.5 py-1 font-bold disabled:bg-slate-100"
                >
                  {cashboxes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.balanceHidden
                        ? `${t(c.name)} (${t('رصيد محجوب', 'Balance Hidden')})`
                        : `${t(c.name)} (${formatLocaleNumber(c.currentBalance ?? 0)} ${t(settings.currency)})`}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div>
                <label className="block font-bold text-slate-700 mb-0.5">{t('تاريخ العملية:', 'Transaction Date:')}</label>
                <input
                  type="date"
                  required
                  disabled={isLockedSaved}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="w-full h-8 bg-white border border-slate-300 rounded-md px-2.5 py-1 font-mono font-bold disabled:bg-slate-100"
                />
              </div>
            )}
          </div>

          {/* Live balance preview */}
          {selectedCb && (
            <div className="px-2.5 py-2 rounded-lg bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Wallet className="w-3.5 h-3.5 text-blue-900" />
                <span className="text-slate-600 font-bold">{t('الرصيد الحالي', 'Current Balance')} ({t(selectedCb.name)}):</span>
                <strong className="font-mono text-slate-900 tabular-nums">
                  {formatLocaleNumber(currentBalance)} {t(settings.currency)}
                </strong>
              </div>
              {amountNum > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-500">{t('الرصيد بعد العملية:', 'Balance After:')}</span>
                  <strong className={`font-mono font-black tabular-nums ${projectedBalance < 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                    {formatLocaleNumber(projectedBalance)} {t(settings.currency)}
                  </strong>
                  {opType === 'cashbox_transfer' && targetCb && (
                    <span className="text-blue-800 font-mono font-bold tabular-nums">
                      ({t('الوجهة:', 'Destination:')} {targetCb.balanceHidden ? t('محجوب', 'Hidden') : formatLocaleNumber((targetCb.currentBalance ?? 0) + amountNum)})
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block font-bold text-slate-700 mb-0.5">{t('المبلغ', 'Amount')} ({t(settings.currency)}):</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                disabled={isLockedSaved}
                value={amount}
                onChange={(e) => setAmount(e.target.value === '' ? '' : Math.max(0, Number(e.target.value)))}
                className="w-full h-8 bg-blue-50 border border-blue-300 rounded-md px-2.5 py-1 font-mono font-black text-center text-sm text-blue-950 disabled:bg-slate-100"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-0.5">
                {opType === 'expense'
                  ? t('بند المصروف:', 'Expense Item:')
                  : opType === 'profit_deposit'
                  ? t('تصنيف الربح / الإيراد:', 'Profit / Revenue Category:')
                  : t('التصنيف / البيان:', 'Category / Description:')}
              </label>
              <input
                type="text"
                disabled={isLockedSaved}
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full h-8 bg-white border border-slate-300 rounded-md px-2.5 py-1 font-bold disabled:bg-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block font-bold text-slate-700 mb-0.5">{t('المستفيد / المودع / المسؤول:', 'Beneficiary / Payer / Responsible:')}</label>
              <input
                type="text"
                disabled={isLockedSaved}
                value={recipientOrPayer}
                onChange={(e) => setRecipientOrPayer(e.target.value)}
                className="w-full h-8 bg-white border border-slate-300 rounded-md px-2.5 py-1 font-bold disabled:bg-slate-100"
              />
            </div>
            {opType === 'cashbox_transfer' && (
              <div>
                <label className="block font-bold text-slate-700 mb-0.5">{t('تاريخ الترحيل:', 'Transfer Date:')}</label>
                <input
                  type="date"
                  required
                  disabled={isLockedSaved}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="w-full h-8 bg-white border border-slate-300 rounded-md px-2.5 py-1 font-mono font-bold disabled:bg-slate-100"
                />
              </div>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
            <div className="font-black text-sm text-slate-800">{t('ربط بالمستند الأصلي (اختياري)', 'Link to original source document (optional)')}</div>
            <select
              disabled={isLockedSaved}
              value={relatedDocType}
              onChange={(e) => setRelatedDocType(e.target.value)}
              className="w-full h-9 bg-white border border-slate-300 rounded-md px-2.5 font-bold disabled:bg-slate-100"
            >
              <option value="">{t('بدون مستند مرتبط', 'No linked document')}</option>
              <option value="sales_invoice">{t('فاتورة مبيعات', 'Sales invoice')}</option>
              <option value="purchase_invoice">{t('فاتورة مشتريات', 'Purchase invoice')}</option>
              <option value="sales_return">{t('مرتجع مبيعات', 'Sales return')}</option>
              <option value="purchase_return">{t('مرتجع مشتريات', 'Purchase return')}</option>
              <option value="expense_income">{t('مصروف / إيراد', 'Expense / income')}</option>
              <option value="invoice_payment">{t('سند سداد فاتورة', 'Invoice payment')}</option>
              <option value="custody_expense">{t('مصروف عهدة', 'Custody expense')}</option>
              <option value="custody_collection">{t('تحصيل عهدة', 'Custody collection')}</option>
              <option value="financial_transaction">{t('حركة خزينة', 'Cash transaction')}</option>
              <option value="treasury_transfer">{t('تحويل خزينة', 'Treasury transfer')}</option>
              <option value="rep_transfer">{t('تحويل مندوب', 'Representative transfer')}</option>
            </select>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="text"
                disabled={isLockedSaved}
                value={relatedDocId}
                onChange={(e) => setRelatedDocId(e.target.value)}
                placeholder={t('معرف المستند الأصلي', 'Original document ID')}
                className="w-full h-8 bg-white border border-slate-300 rounded-md px-2.5 font-mono disabled:bg-slate-100"
              />
              <input
                type="text"
                disabled={isLockedSaved}
                value={relatedDocNumber}
                onChange={(e) => setRelatedDocNumber(e.target.value)}
                placeholder={t('رقم المستند الأصلي', 'Original document number')}
                className="w-full h-8 bg-white border border-slate-300 rounded-md px-2.5 font-bold disabled:bg-slate-100"
              />
            </div>
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-0.5">{t('ملاحظات وتفاصيل:', 'Notes & Details:')}</label>
            <textarea
              rows={2}
              disabled={isLockedSaved}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full bg-white border border-slate-300 rounded-md p-2 disabled:bg-slate-100"
            />
          </div>
        </form>
      </Modal>

      <PrintDocumentModal
        isOpen={!!printData}
        onClose={() => setPrintData(null)}
        data={printData}
      />
    </>
  );
};

