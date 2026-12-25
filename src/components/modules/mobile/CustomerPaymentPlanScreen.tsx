import React, { useEffect, useState, useCallback } from 'react';
import {
  Calendar,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Coins,
  RefreshCw,
  Receipt,
  ShieldCheck,
} from 'lucide-react';
import { apiRequest } from '../../../services/api';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleNumber } from '../../../i18n/translator';
import type { InstallmentSchedule, InstallmentItem } from '../../../types';
import { InfiniteScrollSection } from '../../common/InfiniteScrollSection';

interface CustomerPaymentPlanScreenProps {
  currency: string;
  allowPriceView: boolean;
}

const ORDINAL_AR = [
  'الأولى',
  'الثانية',
  'الثالثة',
  'الرابعة',
  'الخامسة',
  'السادسة',
  'السابعة',
  'الثامنة',
  'التاسعة',
  'العاشرة',
];

function formatInstallmentTitle(num: number, isRtl: boolean): string {
  if (!isRtl) return `Payment #${num}`;
  const ord = ORDINAL_AR[num - 1];
  return ord ? `الدفعة ${ord}` : `الدفعة رقم ${formatLocaleNumber(num)}`;
}

function formatIntervalLabel(intervalType: string | undefined, intervalDays: number | undefined, isRtl: boolean): string {
  const days = Number(intervalDays || 7);
  if (intervalType === 'daily' || days === 1) return isRtl ? 'يومياً' : 'Daily';
  if (intervalType === 'every_2_days' || days === 2) return isRtl ? 'كل يومين' : 'Every 2 days';
  if (intervalType === 'every_4_days' || days === 4) return isRtl ? 'كل 4 أيام' : 'Every 4 days';
  if (intervalType === 'weekly' || days === 7) return isRtl ? 'كل أسبوع' : 'Every week';
  return isRtl ? `كل ${formatLocaleNumber(days)} أيام` : `Every ${days} days`;
}

export const CustomerPaymentPlanScreen: React.FC<CustomerPaymentPlanScreenProps> = ({
  currency,
  allowPriceView,
}) => {
  const { isRtl, t } = usePreferences();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [plans, setPlans] = useState<InstallmentSchedule[]>([]);
  const [customerBalance, setCustomerBalance] = useState<number>(0);

  const loadPlans = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        scheduledCollectionEnabled: boolean;
        customerBalance: number;
        plans: InstallmentSchedule[];
      }>('/api/customers/me/installments');
      setEnabled(Boolean(res?.scheduledCollectionEnabled));
      setCustomerBalance(Number(res?.customerBalance || 0));
      setPlans(Array.isArray(res?.plans) ? res.plans : []);
    } catch (err: any) {
      setError(err?.message || t('تعذر تحميل جدول السداد حاليًا.', 'Unable to load payment schedule right now.'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadPlans();
  }, [loadPlans]);

  const todayStr = new Date().toISOString().slice(0, 10);

  const getItemBadge = (item: InstallmentItem) => {
    if (item.status === 'paid') {
      return {
        label: t('تم السداد', 'Paid'),
        bg: 'bg-[#ECFDF5] border-[#A7F3D0] dark:bg-emerald-950/40 dark:border-emerald-800',
        text: 'text-[#047857] dark:text-emerald-300',
        icon: <CheckCircle2 className="w-6 h-6 text-[#16A34A] shrink-0" />,
      };
    }
    if (item.status === 'partial') {
      return {
        label: t('سداد جزئي', 'Partially Paid'),
        bg: 'bg-[#FFFBEB] border-[#FDE68A] dark:bg-amber-950/40 dark:border-amber-800',
        text: 'text-[#B45309] dark:text-amber-300',
        icon: <Clock className="w-6 h-6 text-[#D9A426] shrink-0" />,
      };
    }
    if (item.status === 'overdue' || (item.dueDate && item.dueDate < todayStr)) {
      return {
        label: t('متأخرة', 'Overdue'),
        bg: 'bg-[#FEF2F2] border-[#FECACA] dark:bg-red-950/40 dark:border-red-800',
        text: 'text-[#B91C1C] dark:text-red-300',
        icon: <AlertTriangle className="w-6 h-6 text-[#DC2626] shrink-0" />,
      };
    }
    const diffDays = item.dueDate
      ? Math.round((new Date(item.dueDate).getTime() - new Date(todayStr).getTime()) / 86400000)
      : 99;
    if (diffDays <= 7) {
      return {
        label: t('مستحقة قريباً', 'Due Soon'),
        bg: 'bg-[#FFF9E6] border-[#E8B838]/60 dark:bg-amber-950/35 dark:border-amber-700/60',
        text: 'text-[#92400E] dark:text-amber-200',
        icon: <Clock className="w-6 h-6 text-[#D9A426] shrink-0" />,
      };
    }
    return {
      label: t('مستحقة لاحقاً', 'Upcoming'),
      bg: 'bg-[#F8FAFC] border-[#E2E8F0] dark:bg-[#132544] dark:border-[#21375C]',
      text: 'text-[#334155] dark:text-[#A9BCD9]',
      icon: <Clock className="w-6 h-6 text-[#64748B] dark:text-[#849BBF] shrink-0" />,
    };
  };

  return (
    <div className="space-y-3 pb-4">
      {/* Header Banner — Navy Royal Blue + Gold matching reference mockup */}
      <div className="rounded-2xl bg-gradient-to-l from-[#0B224C] via-[#102A5C] to-[#0B224C] text-white p-4 shadow-md border-b-2 border-[#E8B838] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-[#E8B838]/15 border border-[#E8B838]/40 flex items-center justify-center shrink-0">
            <Calendar className="w-5 h-5 text-[#E8B838]" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-black truncate">{t('جدول السداد', 'Payment Schedule')}</h2>
            <p className="text-[11px] text-slate-200/90 truncate">
              {t('متابعة الدفعات المجدولة والإيصالات الفعلية المعتمدة', 'Track scheduled payments and verified receipts')}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadPlans()}
          disabled={loading}
          className="h-9 w-9 rounded-xl bg-white/10 hover:bg-white/20 text-[#E8B838] flex items-center justify-center shrink-0 cursor-pointer transition-colors"
          aria-label={t('تحديث', 'Refresh')}
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-2xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-xs font-bold text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {loading ? (
        <div className="bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200 dark:border-[#21375C] p-6 text-center text-xs font-bold text-slate-500">
          {t('جاري تحميل جدول السداد...', 'Loading payment schedule...')}
        </div>
      ) : !enabled && plans.length === 0 ? (
        <div className="bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200 dark:border-[#21375C] p-6 text-center space-y-2">
          <div className="w-12 h-12 rounded-2xl bg-[#F3F5F8] dark:bg-[#132544] mx-auto flex items-center justify-center">
            <Calendar className="w-6 h-6 text-[#0B224C]/60 dark:text-[#E8B838]" />
          </div>
          <h3 className="text-sm font-black text-[#0B224C] dark:text-white">
            {t('نظام التحصيل المجدول غير مفعّل لحسابك', 'Scheduled collection is not enabled')}
          </h3>
          <p className="text-xs text-slate-500 dark:text-[#97AECE] max-w-sm mx-auto leading-relaxed">
            {t(
              'يتم تفعيل جدول السداد وتحديد مواعيد الدفعات عن طريق إدارة تجارتي ستور فقط.',
              'Scheduled payment plans are enabled and managed strictly by TEJARTY STORE administration.'
            )}
          </p>
        </div>
      ) : plans.length === 0 ? (
        <div className="bg-white dark:bg-[#0E1C36] rounded-2xl border border-slate-200 dark:border-[#21375C] p-6 text-center space-y-2">
          <div className="w-12 h-12 rounded-2xl bg-[#FFF9E6] dark:bg-[#132544] mx-auto flex items-center justify-center">
            <Coins className="w-6 h-6 text-[#D9A426]" />
          </div>
          <h3 className="text-sm font-black text-[#0B224C] dark:text-white">
            {t('لا توجد خطة سداد نشطة حالياً', 'No active payment plan yet')}
          </h3>
          {allowPriceView && customerBalance > 0 && (
            <p className="text-xs font-bold text-[#0B224C] dark:text-[#E8B838] tabular-nums">
              {t('رصيدك الحالي:', 'Current Balance:')} {formatLocaleNumber(customerBalance)} {t(currency)}
            </p>
          )}
        </div>
      ) : (
        <InfiniteScrollSection
          items={plans}
          getKey={(plan) => String(plan.id)}
          serverEntity="installments"
          serverEnabled
          resetKey="customer-plans"
        >
          {(visiblePlans) => (
            <div className="space-y-4">
              {visiblePlans.map((plan) => {
          const pct = plan.totalAmount > 0 ? Math.min(100, Math.round((plan.paidAmount / plan.totalAmount) * 100)) : 0;
          return (
            <div key={plan.id} className="space-y-3">
              {/* Summary Gold-accent Card matching reference mockup */}
              <div className="bg-white dark:bg-[#0E1C36] rounded-2xl border border-[#E8B838]/50 shadow-sm overflow-hidden">
                <div className="bg-gradient-to-l from-[#FFF6D6] via-[#FFFBF0] to-[#FEF3C7] dark:from-[#162C54] dark:via-[#132544] dark:to-[#10203D] p-4 flex items-center justify-between gap-3">
                  <div className="space-y-1">
                    <span className="text-[11px] font-bold text-[#0B224C]/80 dark:text-slate-300">
                      {t('إجمالي المديونية المجدولة', 'Total Scheduled Debt')}
                    </span>
                    {allowPriceView ? (
                      <div className="text-2xl font-black text-[#0B224C] dark:text-[#E8B838] tabular-nums">
                        {formatLocaleNumber(plan.totalAmount)} <span className="text-sm font-bold">{t(currency)}</span>
                      </div>
                    ) : (
                      <div className="text-sm font-black text-[#0B224C] dark:text-[#E8B838]">
                        {t('مخفي حسب الإعدادات', 'Hidden')}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-bold text-[#0B224C]/80 dark:text-slate-300 pt-0.5">
                      <span>
                        {t('عدد الدفعات:', 'Installments:')} {formatLocaleNumber(plan.items.length)}
                      </span>
                      <span>
                        {t('الفترة:', 'Interval:')} {formatIntervalLabel(plan.intervalType, plan.intervalDays, isRtl)}
                      </span>
                    </div>
                  </div>
                  <div className="w-14 h-14 rounded-2xl bg-[#E8B838]/20 border border-[#E8B838]/50 flex items-center justify-center shrink-0">
                    <Coins className="w-8 h-8 text-[#D9A426]" />
                  </div>
                </div>

                {allowPriceView && (
                  <div className="p-3.5 space-y-2 border-t border-slate-100 dark:border-[#21375C]">
                    <div className="flex items-center justify-between text-xs font-bold tabular-nums">
                      <span className="text-[#047857] dark:text-emerald-400">
                        {t('المسدد:', 'Paid:')} {formatLocaleNumber(plan.paidAmount)} {t(currency)}
                      </span>
                      <span className="text-[#B91C1C] dark:text-red-400">
                        {t('المتبقي:', 'Remaining:')} {formatLocaleNumber(plan.remainingAmount)} {t(currency)}
                      </span>
                    </div>
                    <div className="w-full h-2.5 rounded-full bg-slate-100 dark:bg-[#132544] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-l from-[#16A34A] to-[#22C55E] transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[10.5px] text-slate-500 dark:text-[#97AECE] font-mono">
                      <span>#{plan.scheduleNumber}</span>
                      <span>{pct}%</span>
                    </div>
                  </div>
                )}
              </div>

              {/* Installment Rows */}
              <InfiniteScrollSection items={plan.items || []} getKey={(item) => String(item.id)} resetKey={`plan-items-${plan.id}`}>
                {(visibleItems) => (
                  <div className="space-y-2">
                    {visibleItems.map((item) => {
                  const badge = getItemBadge(item);
                  const rem = Math.max(0, Number(item.amount || 0) - Number(item.paidAmount || 0));
                  return (
                    <div
                      key={item.id}
                      className={`rounded-2xl border p-3.5 shadow-2xs transition-colors ${badge.bg}`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {badge.icon}
                          <div className="min-w-0">
                            <div className="text-sm font-black text-[#0B224C] dark:text-white truncate">
                              {formatInstallmentTitle(item.installmentNumber, isRtl)}
                            </div>
                            <div className={`text-[11px] font-bold ${badge.text}`}>{badge.label}</div>
                          </div>
                        </div>

                        <div className="text-end shrink-0 tabular-nums">
                          {allowPriceView && (
                            <div className="text-sm font-black text-[#0B224C] dark:text-white">
                              {formatLocaleNumber(item.amount)} {t(currency)}
                            </div>
                          )}
                          <div className="text-[11px] font-mono text-slate-600 dark:text-[#A9BCD9]">
                            {item.dueDate}
                          </div>
                        </div>
                      </div>

                      {item.status === 'partial' && allowPriceView && (
                        <div className="mt-2 pt-2 border-t border-amber-200/70 dark:border-amber-800/60 flex items-center justify-between text-[11px] font-bold tabular-nums">
                          <span className="text-emerald-700 dark:text-emerald-400">
                            {t('المدفوع:', 'Paid:')} {formatLocaleNumber(item.paidAmount)} {t(currency)}
                          </span>
                          <span className="text-amber-800 dark:text-amber-300">
                            {t('المتبقي:', 'Remaining:')} {formatLocaleNumber(rem)} {t(currency)}
                          </span>
                        </div>
                      )}

                      {Array.isArray(item.payments) && item.payments.length > 0 && (
                        <div className="mt-2 pt-2 border-t border-black/5 dark:border-white/10 space-y-1">
                          {item.payments.map((p, idx) => (
                            <div
                              key={`${p.transactionId || idx}`}
                              className="flex items-center justify-between gap-2 text-[10.5px] font-bold text-slate-600 dark:text-[#CBD5E1]"
                            >
                              <span className="inline-flex items-center gap-1 min-w-0 truncate">
                                <Receipt className="w-3 h-3 text-[#0B224C] dark:text-[#E8B838] shrink-0" />
                                <span className="font-mono">{p.transactionNumber}</span>
                                <span className="text-slate-400">({p.date})</span>
                              </span>
                              {allowPriceView && (
                                <span className="font-mono text-[#047857] dark:text-emerald-400 shrink-0">
                                  +{formatLocaleNumber(p.amount)} {t(currency)}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
                  </div>
                )}
              </InfiniteScrollSection>
            </div>
          );
        })}
            </div>
          )}
        </InfiniteScrollSection>
      )}

      {/* Trust / Honesty note */}
      <div className="rounded-2xl bg-[#EEF2F7] dark:bg-[#132544] border border-slate-200/80 dark:border-[#21375C] p-3 flex items-start gap-2 text-[11px] font-bold text-[#0B224C] dark:text-[#CBD5E1]">
        <ShieldCheck className="w-4 h-4 text-[#D9A426] shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          {t(
            'لا يتم تسجيل أي دفعة إلا بعد التحصيل الفعلي وإصدار إيصال رسمي من المندوب أو الإدارة، ويُخصم المبلغ مباشرة من مديونيتك دون أي تكرار أو رسوم إضافية.',
            'Payments are only marked paid after actual verified collection and official receipt issuance by your representative or administration, with no duplicates or extra fees.'
          )}
        </p>
      </div>
    </div>
  );
};
