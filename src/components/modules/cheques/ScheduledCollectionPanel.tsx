import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { InfiniteScrollSection } from '../../common/InfiniteScrollSection';
import {
  Calendar,
  Plus,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Edit3,
  History,
  Coins,
  Banknote,
  ToggleLeft,
  ToggleRight,
  RefreshCw,
} from 'lucide-react';
import { apiRequest } from '../../../services/api';
import { useData } from '../../../context/DataContext';
import { useAuth } from '../../../context/AuthContext';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleNumber } from '../../../i18n/translator';
import { Modal } from '../../common/Modal';
import type {
  InstallmentSchedule,
  InstallmentItem,
  PaymentPlanIntervalType,
} from '../../../types';

const INTERVAL_OPTIONS: Array<{ value: PaymentPlanIntervalType; ar: string; en: string; days: number }> = [
  { value: 'daily', ar: 'يومياً', en: 'Daily', days: 1 },
  { value: 'every_2_days', ar: 'كل يومين', en: 'Every 2 days', days: 2 },
  { value: 'every_4_days', ar: 'كل 4 أيام', en: 'Every 4 days', days: 4 },
  { value: 'weekly', ar: 'كل أسبوع', en: 'Weekly', days: 7 },
  { value: 'custom_days', ar: 'فترة مخصصة (أيام)', en: 'Custom days', days: 10 },
];

function computeLocalDates(startDate: string, count: number, days: number): string[] {
  const out: string[] = [];
  const base = startDate || new Date().toISOString().slice(0, 10);
  const [y, m, d] = base.split('-').map(Number);
  for (let i = 0; i < count; i++) {
    const dt = new Date(Date.UTC(y, m - 1, d + i * days));
    out.push(dt.toISOString().slice(0, 10));
  }
  return out;
}

function splitLocalAmounts(total: number, count: number): number[] {
  const totalCents = Math.round(Math.max(0, total) * 100);
  if (count <= 0 || totalCents <= 0) return [];
  const base = Math.floor(totalCents / count);
  const rem = totalCents - base * count;
  return Array.from({ length: count }, (_, i) => (base + (i < rem ? 1 : 0)) / 100);
}

export const ScheduledCollectionPanel: React.FC = () => {
  const { customers, cashboxes, settings, refreshData } = useData();
  const { currentUser } = useAuth();
  const { isRtl, t } = usePreferences();

  const isAdmin = currentUser?.role === 'admin';
  const isRep = currentUser?.role === 'representative';

  const [plans, setPlans] = useState<InstallmentSchedule[]>([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [customerFilter, setCustomerFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'completed'>('all');

  // Create Plan modal
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [selCustomerId, setSelCustomerId] = useState('');
  const [totalAmount, setTotalAmount] = useState<string>('');
  const [installmentCount, setInstallmentCount] = useState<number>(4);
  const [startDate, setStartDate] = useState<string>(new Date().toISOString().slice(0, 10));
  const [intervalType, setIntervalType] = useState<PaymentPlanIntervalType>('weekly');
  const [customDays, setCustomDays] = useState<number>(10);
  const [planNotes, setPlanNotes] = useState('');
  const [enableForCustomer, setEnableForCustomer] = useState(true);
  const [draftItems, setDraftItems] = useState<Array<{ amount: string; dueDate: string }>>([]);
  const [savingPlan, setSavingPlan] = useState(false);

  // Edit Item modal (Admin only)
  const [editingItem, setEditingItem] = useState<{ schedule: InstallmentSchedule; item: InstallmentItem } | null>(null);
  const [editAmount, setEditAmount] = useState('');
  const [editDueDate, setEditDueDate] = useState('');
  const [editReason, setEditReason] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Record Payment modal (Admin or Rep)
  const [payingItem, setPayingItem] = useState<{ schedule: InstallmentSchedule; item: InstallmentItem } | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payCashboxId, setPayCashboxId] = useState('');
  const [payMethod, setPayMethod] = useState<'cash' | 'transfer' | 'card'>('cash');
  const [payNotes, setPayNotes] = useState('');
  const [savingPay, setSavingPay] = useState(false);

  // Audit log modal
  const [auditPlan, setAuditPlan] = useState<InstallmentSchedule | null>(null);

  const loadPlans = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (customerFilter) qs.set('customerId', customerFilter);
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      const res = await apiRequest<{ ok: boolean; plans: InstallmentSchedule[] }>(
        `/api/admin/payment-plans${qs.toString() ? `?${qs.toString()}` : ''}`
      );
      setPlans(Array.isArray(res?.plans) ? res.plans : []);
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || t('تعذر تحميل خطط التحصيل المجدول.', 'Failed to load payment plans.') });
    } finally {
      setLoading(false);
    }
  }, [customerFilter, statusFilter, t]);

  useEffect(() => {
    void loadPlans();
  }, [loadPlans]);

  useEffect(() => {
    if (cashboxes.length > 0 && !payCashboxId) {
      const primary = cashboxes.find((c) => c.isPrimary || c.isDefault) || cashboxes[0];
      if (primary) setPayCashboxId(primary.id);
    }
  }, [cashboxes, payCashboxId]);

  const effectiveIntervalDays = useMemo(() => {
    if (intervalType === 'custom_days') return Math.max(1, Number(customDays) || 1);
    return INTERVAL_OPTIONS.find((o) => o.value === intervalType)?.days || 7;
  }, [intervalType, customDays]);

  const regenerateDraft = useCallback(() => {
    const total = Number(totalAmount || 0);
    const cnt = Math.max(1, Math.min(120, Number(installmentCount) || 1));
    const amounts = splitLocalAmounts(total, cnt);
    const dates = computeLocalDates(startDate, cnt, effectiveIntervalDays);
    setDraftItems(dates.map((dueDate, idx) => ({ dueDate, amount: String(amounts[idx] ?? 0) })));
  }, [totalAmount, installmentCount, startDate, effectiveIntervalDays]);

  useEffect(() => {
    if (isCreateOpen) {
      regenerateDraft();
    }
  }, [isCreateOpen, totalAmount, installmentCount, startDate, effectiveIntervalDays, regenerateDraft]);

  const selectedCustomer = customers.find((c) => c.id === selCustomerId);

  const handleToggleCustomerFlag = async (customerId: string, nextEnabled: boolean) => {
    try {
      await apiRequest(`/api/admin/payment-plans/customers/${encodeURIComponent(customerId)}/toggle`, {
        method: 'PUT',
        body: { enabled: nextEnabled },
      });
      setBanner({
        type: 'success',
        text: nextEnabled
          ? t('تم تفعيل التحصيل المجدول للعميل.', 'Scheduled collection enabled for customer.')
          : t('تم إيقاف التحصيل المجدول للعميل.', 'Scheduled collection disabled for customer.'),
      });
      await refreshData?.();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || t('تعذر تحديث حالة التفعيل.', 'Failed to update customer flag.') });
    }
  };

  const handleCreatePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selCustomerId || savingPlan) return;
    setSavingPlan(true);
    setBanner(null);
    try {
      await apiRequest('/api/admin/payment-plans', {
        method: 'POST',
        body: {
          customerId: selCustomerId,
          totalAmount: Number(totalAmount || 0),
          numberOfInstallments: draftItems.length || installmentCount,
          startDate,
          intervalType,
          customDays: intervalType === 'custom_days' ? effectiveIntervalDays : undefined,
          enableForCustomer,
          notes: planNotes,
          items: draftItems.map((it) => ({
            amount: Number(it.amount || 0),
            dueDate: it.dueDate,
          })),
        },
      });
      setIsCreateOpen(false);
      setPlanNotes('');
      setBanner({ type: 'success', text: t('تم إنشاء جدول السداد بنجاح دون التأثير على أصل المديونية.', 'Payment plan created without altering customer debt balance.') });
      await loadPlans();
      await refreshData?.();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || t('تعذر إنشاء جدول السداد.', 'Failed to create payment plan.') });
    } finally {
      setSavingPlan(false);
    }
  };

  const handleSaveEditItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem || savingEdit) return;
    setSavingEdit(true);
    try {
      await apiRequest(
        `/api/admin/payment-plans/${encodeURIComponent(editingItem.schedule.id)}/items/${encodeURIComponent(editingItem.item.id)}`,
        {
          method: 'PUT',
          body: {
            amount: Number(editAmount || 0),
            dueDate: editDueDate,
            reason: editReason,
          },
        }
      );
      setEditingItem(null);
      setEditReason('');
      setBanner({ type: 'success', text: t('تم تعديل الدفعة وحفظ التعديل في سجل المراجعة.', 'Installment updated and logged to audit history.') });
      await loadPlans();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || t('تعذر تعديل الدفعة.', 'Failed to update installment.') });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payingItem || savingPay) return;
    setSavingPay(true);
    try {
      const res = await apiRequest<{ ok: boolean; receipt: { transactionNumber: string } }>(
        `/api/admin/payment-plans/${encodeURIComponent(payingItem.schedule.id)}/pay`,
        {
          method: 'POST',
          body: {
            itemId: payingItem.item.id,
            amount: Number(payAmount || 0),
            cashboxId: isRep ? undefined : payCashboxId,
            paymentMethod: payMethod,
            notes: payNotes,
          },
        }
      );
      setPayingItem(null);
      setPayNotes('');
      setBanner({
        type: 'success',
        text: t(
          `تم تسجيل التحصيل بنجاح وإصدار إيصال رقم ${res?.receipt?.transactionNumber || ''}.`,
          `Payment recorded successfully with receipt ${res?.receipt?.transactionNumber || ''}.`
        ),
      });
      await loadPlans();
      await refreshData?.();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || t('تعذر تسجيل التحصيل.', 'Failed to record payment.') });
    } finally {
      setSavingPay(false);
    }
  };

  const draftSum = draftItems.reduce((acc, it) => acc + Number(it.amount || 0), 0);

  return (
    <div className="space-y-3">
      {/* Header & Controls */}
      <div className="bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] rounded-xl p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-lg bg-[#0B224C] text-[#E8B838] flex items-center justify-center shrink-0">
              <Coins className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-black text-[#0B224C] dark:text-white">
                {t('نظام التحصيل المجدول (جدول السداد)', 'Scheduled Collection System')}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-[#97AECE]">
                {t(
                  'تفعيل مرن لكل عميل · تقسيم تلقائي مع تعديل يدوي وسجل مراجعة · ربط مباشر بالتحصيل الفعلي والخزينة',
                  'Admin-controlled per customer · Auto-split with manual edit & audit trail · Linked to real receipts'
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadPlans()}
              className="h-9 px-3 rounded-lg border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#132544] text-slate-700 dark:text-[#DCE6F5] text-xs font-bold flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{t('تحديث', 'Refresh')}</span>
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  const firstCust = customers.find((c) => Number(c.currentBalance || 0) > 0) || customers[0];
                  if (firstCust) {
                    setSelCustomerId(firstCust.id);
                    setTotalAmount(String(Math.max(0, Number(firstCust.currentBalance || 0)) || ''));
                    setEnableForCustomer(true);
                  }
                  setIsCreateOpen(true);
                }}
                className="h-9 px-3.5 rounded-lg bg-[#0B224C] hover:bg-[#102A5C] text-[#E8B838] text-xs font-black flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>{t('إنشاء جدول سداد جديد', 'New Payment Plan')}</span>
              </button>
            )}
          </div>
        </div>

        {/* Independent Labels ABOVE every filter input */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-2 border-t border-slate-100 dark:border-[#21375C]">
          <div className="flex flex-col gap-1">
            <label className="text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9]">
              {t('تصفية حسب العميل', 'Filter by Customer')}
            </label>
            <select
              value={customerFilter}
              onChange={(e) => setCustomerFilter(e.target.value)}
              className="h-9 rounded-lg border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-slate-900 dark:text-white px-2.5 text-xs font-bold"
            >
              <option value="">{t('جميع العملاء', 'All Customers')}</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} {c.scheduledCollectionEnabled ? '✓' : ''}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9]">
              {t('حالة الجدول', 'Schedule Status')}
            </label>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
              className="h-9 rounded-lg border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-slate-900 dark:text-white px-2.5 text-xs font-bold"
            >
              <option value="all">{t('الكل', 'All')}</option>
              <option value="active">{t('نشط', 'Active')}</option>
              <option value="completed">{t('مكتمل', 'Completed')}</option>
            </select>
          </div>
          {isAdmin && customerFilter && (() => {
            const fc = customers.find((c) => c.id === customerFilter);
            if (!fc) return null;
            const en = Boolean(fc.scheduledCollectionEnabled);
            return (
              <div className="flex flex-col gap-1">
                <label className="text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9]">
                  {t('تفعيل الميزة للعميل المختار', 'Customer Feature Toggle')}
                </label>
                <button
                  type="button"
                  onClick={() => void handleToggleCustomerFlag(fc.id, !en)}
                  className={`h-9 px-3 rounded-lg border text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer ${
                    en
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                      : 'bg-slate-50 border-slate-300 text-slate-700'
                  }`}
                >
                  {en ? <ToggleRight className="w-4 h-4 text-emerald-600" /> : <ToggleLeft className="w-4 h-4 text-slate-500" />}
                  <span>{en ? t('مفعّل للعميل', 'Enabled') : t('معطّل للعميل', 'Disabled')}</span>
                </button>
              </div>
            );
          })()}
        </div>
      </div>

      {banner && (
        <div
          className={`p-2.5 rounded-xl border text-xs font-bold ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Plans List */}
      {loading ? (
        <div className="bg-white dark:bg-[#0E1C36] border border-slate-200 rounded-xl p-6 text-center text-xs text-slate-500">
          {t('جاري تحميل الجداول...', 'Loading schedules...')}
        </div>
      ) : plans.length === 0 ? (
        <div className="bg-white dark:bg-[#0E1C36] border border-slate-200 rounded-xl p-6 text-center text-xs text-slate-500">
          {t('لا توجد جداول تحصيل مجدول مسجلة بعد.', 'No scheduled payment plans yet.')}
        </div>
      ) : (
        <InfiniteScrollSection
          items={plans}
          getKey={(plan) => String(plan.id)}
          serverEntity="installments"
          serverEnabled
          resetKey="scheduled-collection-plans"
          className="space-y-3"
        >
          {(visiblePlans) => (
            <div className="space-y-3">
              {visiblePlans.map((plan) => (
            <div
              key={plan.id}
              className="bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] rounded-xl overflow-hidden shadow-xs"
            >
              <div className="p-3 bg-[#F8FAFC] dark:bg-[#132544] border-b border-slate-200 dark:border-[#21375C] flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-black text-[#0B224C] dark:text-[#E8B838]">
                      {plan.scheduleNumber}
                    </span>
                    <span className="text-xs font-black text-slate-900 dark:text-white">
                      {plan.customerName}
                    </span>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        plan.status === 'completed'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {plan.status === 'completed' ? t('مكتمل', 'Completed') : t('نشط', 'Active')}
                    </span>
                  </div>
                  <div className="text-[11px] font-bold text-slate-500 tabular-nums flex flex-wrap gap-x-3">
                    <span>{t('الإجمالي:', 'Total:')} {formatLocaleNumber(plan.totalAmount)} {t(settings.currency)}</span>
                    <span className="text-emerald-700">{t('المسدد:', 'Paid:')} {formatLocaleNumber(plan.paidAmount)}</span>
                    <span className="text-red-700">{t('المتبقي:', 'Remaining:')} {formatLocaleNumber(plan.remainingAmount)}</span>
                    <span>{t('الفترة:', 'Every')} {formatLocaleNumber(plan.intervalDays || 7)} {t('يوم', 'days')}</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setAuditPlan(plan)}
                  className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-[#0B224C] text-[11px] font-bold flex items-center gap-1 cursor-pointer hover:bg-slate-50"
                >
                  <History className="w-3.5 h-3.5" />
                  <span>{t('سجل التعديلات', 'Audit Log')} ({formatLocaleNumber((plan.auditLog || []).length)})</span>
                </button>
              </div>

              <div className="p-3 overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-[#10203D] text-slate-600 dark:text-[#A9BCD9] border-b border-slate-200 dark:border-[#21375C]">
                      <th className="p-2 text-start">{t('الدفعة', '#')}</th>
                      <th className="p-2 text-start">{t('تاريخ الاستحقاق', 'Due Date')}</th>
                      <th className="p-2 text-center">{t('المبلغ', 'Amount')}</th>
                      <th className="p-2 text-center">{t('المسدد', 'Paid')}</th>
                      <th className="p-2 text-center">{t('المتبقي', 'Remaining')}</th>
                      <th className="p-2 text-center">{t('الحالة', 'Status')}</th>
                      <th className="p-2 text-center">{t('إجراءات', 'Actions')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#1B2F52] tabular-nums">
                    {(plan.items || []).map((item) => {
                      const rem = Math.max(0, Number(item.amount || 0) - Number(item.paidAmount || 0));
                      return (
                        <tr key={item.id}>
                          <td className="p-2 font-black text-[#0B224C] dark:text-white">
                            {t(`دفعة ${item.installmentNumber}`, `#${item.installmentNumber}`)}
                          </td>
                          <td className="p-2 font-mono">{item.dueDate}</td>
                          <td className="p-2 text-center font-mono font-bold">{formatLocaleNumber(item.amount)}</td>
                          <td className="p-2 text-center font-mono text-emerald-700 font-bold">{formatLocaleNumber(item.paidAmount)}</td>
                          <td className="p-2 text-center font-mono text-red-700 font-bold">{formatLocaleNumber(rem)}</td>
                          <td className="p-2 text-center">
                            {item.status === 'paid' ? (
                              <span className="inline-flex items-center gap-1 text-emerald-700 font-bold">
                                <CheckCircle2 className="w-3.5 h-3.5" /> {t('مسددة', 'Paid')}
                              </span>
                            ) : item.status === 'partial' ? (
                              <span className="inline-flex items-center gap-1 text-amber-700 font-bold">
                                <Clock className="w-3.5 h-3.5" /> {t('جزئية', 'Partial')}
                              </span>
                            ) : item.status === 'overdue' ? (
                              <span className="inline-flex items-center gap-1 text-red-700 font-bold">
                                <AlertTriangle className="w-3.5 h-3.5" /> {t('متأخرة', 'Overdue')}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-slate-600 font-bold">
                                <Calendar className="w-3.5 h-3.5" /> {t('مستحقة', 'Pending')}
                              </span>
                            )}
                          </td>
                          <td className="p-2 text-center">
                            <div className="flex items-center justify-center gap-1.5">
                              {item.status !== 'paid' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPayingItem({ schedule: plan, item });
                                    setPayAmount(String(rem));
                                  }}
                                  className="h-7 px-2.5 rounded-lg bg-[#0B224C] hover:bg-[#102A5C] text-[#E8B838] text-[11px] font-black inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Banknote className="w-3.5 h-3.5" />
                                  <span>{t('تحصيل', 'Collect')}</span>
                                </button>
                              )}
                              {isAdmin && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingItem({ schedule: plan, item });
                                    setEditAmount(String(item.amount));
                                    setEditDueDate(item.dueDate);
                                    setEditReason('');
                                  }}
                                  className="h-7 px-2 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Edit3 className="w-3 h-3" />
                                  <span>{t('تعديل', 'Edit')}</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
              ))}
            </div>
          )}
        </InfiniteScrollSection>
      )}

      {/* Create Plan Modal */}
      <Modal
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        title={t('إنشاء جدول سداد جديد للعميل', 'Create Customer Payment Plan')}
        maxWidth="lg"
      >
        <form onSubmit={handleCreatePlan} className="space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="flex flex-col gap-1">
              <label className="font-bold text-slate-700">{t('العميل', 'Customer')}</label>
              <select
                required
                value={selCustomerId}
                onChange={(e) => {
                  const cid = e.target.value;
                  setSelCustomerId(cid);
                  const found = customers.find((c) => c.id === cid);
                  if (found && Number(found.currentBalance || 0) > 0) {
                    setTotalAmount(String(found.currentBalance));
                  }
                }}
                className="h-9 rounded-lg border border-slate-300 px-2.5 font-bold bg-white"
              >
                <option value="">{t('اختر عميل...', 'Select customer...')}</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({t('رصيد:', 'Bal:')} {formatLocaleNumber(c.currentBalance || 0)})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label className="font-bold text-slate-700">{t('إجمالي المبلغ المجدول', 'Total Scheduled Amount')}</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={totalAmount}
                onChange={(e) => setTotalAmount(e.target.value)}
                className="h-9 rounded-lg border border-slate-300 px-2.5 font-mono font-black"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="font-bold text-slate-700">{t('عدد الدفعات', 'Number of Installments')}</label>
              <input
                type="number"
                min="1"
                max="120"
                required
                value={installmentCount}
                onChange={(e) => setInstallmentCount(Math.max(1, Math.min(120, Number(e.target.value) || 1)))}
                className="h-9 rounded-lg border border-slate-300 px-2.5 font-mono font-bold"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="font-bold text-slate-700">{t('تاريخ أول دفعة', 'Start Date')}</label>
              <input
                type="date"
                required
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="h-9 rounded-lg border border-slate-300 px-2.5 font-mono font-bold"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="font-bold text-slate-700">{t('الفترة بين الدفعات', 'Interval')}</label>
              <select
                value={intervalType}
                onChange={(e) => setIntervalType(e.target.value as PaymentPlanIntervalType)}
                className="h-9 rounded-lg border border-slate-300 px-2.5 font-bold bg-white"
              >
                {INTERVAL_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {isRtl ? o.ar : o.en}
                  </option>
                ))}
              </select>
            </div>
            {intervalType === 'custom_days' && (
              <div className="flex flex-col gap-1">
                <label className="font-bold text-slate-700">{t('عدد الأيام بين كل دفعة', 'Days Between Payments')}</label>
                <input
                  type="number"
                  min="1"
                  max="365"
                  value={customDays}
                  onChange={(e) => setCustomDays(Math.max(1, Number(e.target.value) || 1))}
                  className="h-9 rounded-lg border border-slate-300 px-2.5 font-mono font-bold"
                />
              </div>
            )}
          </div>

          {selectedCustomer && !selectedCustomer.scheduledCollectionEnabled && (
            <label className="flex items-center gap-2 p-2.5 rounded-lg bg-amber-50 border border-amber-200 font-bold text-amber-900 cursor-pointer">
              <input
                type="checkbox"
                checked={enableForCustomer}
                onChange={(e) => setEnableForCustomer(e.target.checked)}
              />
              <span>{t('تفعيل التحصيل المجدول لهذا العميل تلقائياً عند الحفظ', 'Enable scheduled collection for this customer upon save')}</span>
            </label>
          )}

          {draftItems.length > 0 && (
            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                <span className="font-black text-[#0B224C]">
                  {t('معاينة الدفعات (قابلة للتعديل اليدوي)', 'Installments Preview (Manually Editable)')}
                </span>
                <span className="font-mono font-bold text-slate-600">
                  {t('المجموع:', 'Sum:')} {draftSum.toFixed(2)}
                </span>
              </div>
              <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 p-2 space-y-1.5">
                {draftItems.map((it, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center pt-1.5 first:pt-0">
                    <span className="col-span-3 font-bold text-slate-700">
                      {t(`الدفعة ${idx + 1}`, `#${idx + 1}`)}
                    </span>
                    <input
                      type="date"
                      value={it.dueDate}
                      onChange={(e) =>
                        setDraftItems((prev) =>
                          prev.map((row, rIdx) => (rIdx === idx ? { ...row, dueDate: e.target.value } : row))
                        )
                      }
                      className="col-span-5 h-8 rounded border border-slate-300 px-2 font-mono"
                    />
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={it.amount}
                      onChange={(e) =>
                        setDraftItems((prev) =>
                          prev.map((row, rIdx) => (rIdx === idx ? { ...row, amount: e.target.value } : row))
                        )
                      }
                      className="col-span-4 h-8 rounded border border-slate-300 px-2 font-mono font-bold text-center"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-col gap-1">
            <label className="font-bold text-slate-700">{t('ملاحظات (اختياري)', 'Notes (Optional)')}</label>
            <input
              type="text"
              value={planNotes}
              onChange={(e) => setPlanNotes(e.target.value)}
              className="h-9 rounded-lg border border-slate-300 px-2.5"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setIsCreateOpen(false)}
              className="h-9 px-4 rounded-lg border border-slate-300 text-slate-700 font-bold cursor-pointer"
            >
              {t('إلغاء', 'Cancel')}
            </button>
            <button
              type="submit"
              disabled={savingPlan}
              className="h-9 px-5 rounded-lg bg-[#0B224C] hover:bg-[#102A5C] text-[#E8B838] font-black cursor-pointer disabled:opacity-50"
            >
              {savingPlan ? t('جاري الحفظ...', 'Saving...') : t('حفظ جدول السداد', 'Save Payment Plan')}
            </button>
          </div>
        </form>
      </Modal>

      {/* Edit Item Modal */}
      {editingItem && (
        <Modal
          isOpen={Boolean(editingItem)}
          onClose={() => setEditingItem(null)}
          title={t(`تعديل الدفعة رقم ${editingItem.item.installmentNumber}`, `Edit Payment #${editingItem.item.installmentNumber}`)}
          maxWidth="md"
        >
          <form onSubmit={handleSaveEditItem} className="space-y-3 text-xs">
            <div className="flex flex-col gap-1">
              <label className="font-bold text-slate-700">{t('مبلغ الدفعة الجديد', 'New Amount')}</label>
              <input
                type="number"
                step="0.01"
                min={Math.max(0.01, Number(editingItem.item.paidAmount || 0))}
                required
                value={editAmount}
                onChange={(e) => setEditAmount(e.target.value)}
                className="h-9 rounded-lg border border-slate-300 px-2.5 font-mono font-bold"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="font-bold text-slate-700">{t('تاريخ الاستحقاق الجديد', 'New Due Date')}</label>
              <input
                type="date"
                required
                value={editDueDate}
                onChange={(e) => setEditDueDate(e.target.value)}
                className="h-9 rounded-lg border border-slate-300 px-2.5 font-mono font-bold"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="font-bold text-slate-700">{t('سبب التعديل (يُسجّل في سجل المراجعة)', 'Reason for Edit')}</label>
              <input
                type="text"
                value={editReason}
                onChange={(e) => setEditReason(e.target.value)}
                className="h-9 rounded-lg border border-slate-300 px-2.5"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditingItem(null)} className="h-9 px-4 rounded-lg border font-bold cursor-pointer">
                {t('إلغاء', 'Cancel')}
              </button>
              <button type="submit" disabled={savingEdit} className="h-9 px-5 rounded-lg bg-[#0B224C] text-[#E8B838] font-black cursor-pointer">
                {savingEdit ? t('جاري الحفظ...', 'Saving...') : t('حفظ التعديل', 'Save Changes')}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Record Payment Modal */}
      {payingItem && (
        <Modal
          isOpen={Boolean(payingItem)}
          onClose={() => setPayingItem(null)}
          title={t(`تحصيل الدفعة رقم ${payingItem.item.installmentNumber}`, `Collect Payment #${payingItem.item.installmentNumber}`)}
          maxWidth="md"
        >
          <form onSubmit={handleRecordPayment} className="space-y-3 text-xs">
            <div className="p-2.5 rounded-lg bg-[#F3F5F8] border border-slate-200 space-y-1 font-bold">
              <div>{t('العميل:', 'Customer:')} {payingItem.schedule.customerName}</div>
              <div className="tabular-nums">
                {t('المتبقي على الدفعة:', 'Remaining:')} {formatLocaleNumber(Math.max(0, payingItem.item.amount - payingItem.item.paidAmount))} {t(settings.currency)}
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <label className="font-bold text-slate-700">{t('المبلغ المحصل فعلياً', 'Collected Amount')}</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                max={Math.max(0.01, payingItem.item.amount - payingItem.item.paidAmount)}
                required
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                className="h-9 rounded-lg border border-slate-300 px-2.5 font-mono font-black text-center"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="font-bold text-slate-700">{t('طريقة التحصيل', 'Payment Method')}</label>
              <select
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value as any)}
                className="h-9 rounded-lg border border-slate-300 px-2.5 font-bold bg-white"
              >
                <option value="cash">{t('نقدي', 'Cash')}</option>
                <option value="transfer">{t('تحويل', 'Transfer')}</option>
                <option value="card">{t('بطاقة', 'Card')}</option>
              </select>
            </div>
            {!isRep ? (
              <div className="flex flex-col gap-1">
                <label className="font-bold text-slate-700">{t('الخزينة المستلمة للتحصيل', 'Deposit Cashbox')}</label>
                <select
                  required
                  value={payCashboxId}
                  onChange={(e) => setPayCashboxId(e.target.value)}
                  className="h-9 rounded-lg border border-slate-300 px-2.5 font-bold bg-white"
                >
                  {cashboxes.map((cb) => (
                    <option key={cb.id} value={cb.id}>{cb.name}</option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 font-bold">
                {t('سيتم إيداع التحصيل تلقائياً في خزينتك الشخصية كعهدة مالية دون أي تكرار عند التوريد للدرج.', 'Collection is deposited directly into your personal rep cashbox with zero duplicate counting upon handover.')}
              </div>
            )}
            <div className="flex flex-col gap-1">
              <label className="font-bold text-slate-700">{t('ملاحظات الإيصال (اختياري)', 'Receipt Notes')}</label>
              <input
                type="text"
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
                className="h-9 rounded-lg border border-slate-300 px-2.5"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setPayingItem(null)} className="h-9 px-4 rounded-lg border font-bold cursor-pointer">
                {t('إلغاء', 'Cancel')}
              </button>
              <button type="submit" disabled={savingPay} className="h-9 px-5 rounded-lg bg-[#0B224C] text-[#E8B838] font-black cursor-pointer">
                {savingPay ? t('جاري التسجيل...', 'Recording...') : t('تأكيد التحصيل وإصدار إيصال', 'Confirm Collection')}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Audit Log Modal */}
      {auditPlan && (
        <Modal
          isOpen={Boolean(auditPlan)}
          onClose={() => setAuditPlan(null)}
          title={t(`سجل تعديلات جدول ${auditPlan.scheduleNumber}`, `Audit Log — ${auditPlan.scheduleNumber}`)}
          maxWidth="md"
        >
          <div className="space-y-2 text-xs max-h-96 overflow-y-auto">
            {(auditPlan.auditLog || []).length === 0 ? (
              <div className="p-4 text-center text-slate-500">{t('لا توجد تعديلات مسجلة.', 'No audit entries yet.')}</div>
            ) : (
              (auditPlan.auditLog || []).map((entry) => (
                <div key={entry.id} className="p-2.5 rounded-lg border border-slate-200 bg-slate-50 space-y-0.5">
                  <div className="flex items-center justify-between font-bold text-[#0B224C]">
                    <span>{entry.action === 'item_edited' ? t('تعديل دفعة', 'Edit Item') : entry.action === 'payment_recorded' ? t('تسجيل تحصيل', 'Payment Recorded') : t('إنشاء جدول', 'Created')}</span>
                    <span className="font-mono text-[10.5px] text-slate-500">{String(entry.at || '').slice(0, 19).replace('T', ' ')}</span>
                  </div>
                  <div className="text-[11px] text-slate-700">{t('بواسطة:', 'By:')} {entry.byName || '-'}</div>
                  {entry.details && <div className="text-[11px] text-slate-600">{entry.details}</div>}
                  {entry.action === 'item_edited' && (
                    <div className="text-[11px] font-mono text-slate-700">
                      #{entry.installmentNumber}: {entry.oldAmount} → {entry.newAmount} | {entry.oldDueDate} → {entry.newDueDate}
                      {entry.reason ? ` (${entry.reason})` : ''}
                    </div>
                  )}
                  {entry.action === 'payment_recorded' && (
                    <div className="text-[11px] font-mono text-emerald-700">
                      #{entry.installmentNumber}: +{entry.amount} ({entry.transactionNumber}) → {entry.cashboxName}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </Modal>
      )}
    </div>
  );
};
