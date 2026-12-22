import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  History,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  UserCheck,
  UserMinus,
  Users,
} from 'lucide-react';
import { usePreferences } from '../../../../context/PreferencesContext';
import { formatLocaleDateTime, formatLocaleNumber } from '../../../../i18n/translator';
import {
  bulkSetCustomerMinOrderApi,
  bulkSetCustomerMinOrderFlagsApi,
  clearCustomerMinOrderApi,
  fetchAdminMinOrderApi,
  setCustomerMinOrderApi,
  setCustomerMinOrderFlagsApi,
  updateGlobalMinOrderApi,
} from '../../../../services/api';
import {
  MinOrderAdminSettings,
  MinOrderAuditLogItem,
  MinOrderCustomerRow,
  MinOrderScopeMode,
} from '../../../../types';

interface MinOrderSettingsPanelProps {
  onFeedback?: (feedback: { type: 'success' | 'error'; text: string } | null) => void;
}

type CustomerFilterMode = 'all' | 'applied' | 'exempt' | 'custom' | 'targeted';

function formatAuditScope(scope: MinOrderAuditLogItem['scope'], isEn: boolean): string {
  if (scope === 'global') return isEn ? 'Global' : 'عام';
  if (scope === 'bulk_override') return isEn ? 'Bulk Action' : 'تطبيق جماعي';
  return isEn ? 'Single Customer' : 'عميل محدد';
}

function formatAuditAction(action: MinOrderAuditLogItem['action'], isEn: boolean): string {
  switch (action) {
    case 'set_global':
      return isEn ? 'Update Global Amount' : 'تعديل الحد العام';
    case 'set_enabled':
      return isEn ? 'Toggle System' : 'تفعيل / تعطيل النظام';
    case 'set_scope_mode':
      return isEn ? 'Change Scope Mode' : 'تغيير طريقة تحديد العملاء';
    case 'set_exempt':
      return isEn ? 'Toggle Exemption' : 'تعديل إعفاء العميل';
    case 'set_targeted':
      return isEn ? 'Toggle Selection' : 'تعديل شمول العميل';
    case 'bulk_exempt':
      return isEn ? 'Bulk Exemption' : 'إعفاء / تفعيل جماعي';
    case 'bulk_targeted':
      return isEn ? 'Bulk Targeting' : 'شمول / استبعاد جماعي';
    case 'bulk_clear':
      return isEn ? 'Bulk Reset' : 'إعادة تعيين جماعي';
    case 'clear_override':
      return isEn ? 'Reset to Global' : 'إلغاء الإعدادات الخاصة';
    default:
      return isEn ? 'Set Custom Limit' : 'تحديد حد مخصص';
  }
}

export const MinOrderSettingsPanel: React.FC<MinOrderSettingsPanelProps> = ({ onFeedback }) => {
  const { t, language } = usePreferences();
  const isEn = language === 'en';

  const [settings, setSettings] = useState<MinOrderAdminSettings | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Global form state
  const [globalInput, setGlobalInput] = useState('');
  const [isSavingGlobal, setIsSavingGlobal] = useState(false);
  const [isTogglingSystem, setIsTogglingSystem] = useState(false);
  const [isChangingScope, setIsChangingScope] = useState(false);

  // Search, filter & multi-select
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<CustomerFilterMode>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Bulk bar state
  const [bulkAmountInput, setBulkAmountInput] = useState('');
  const [bulkNotesInput, setBulkNotesInput] = useState('');
  const [isSavingBulk, setIsSavingBulk] = useState(false);

  // Inline per-customer inputs
  const [rowAmountDrafts, setRowAmountDrafts] = useState<Record<string, string>>({});
  const [rowNotesDrafts, setRowNotesDrafts] = useState<Record<string, string>>({});
  const [busyCustomerId, setBusyCustomerId] = useState<string | null>(null);

  const [localFeedback, setLocalFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const emitFeedback = useCallback(
    (msg: { type: 'success' | 'error'; text: string } | null) => {
      setLocalFeedback(msg);
      onFeedback?.(msg);
    },
    [onFeedback]
  );

  const applyServerSettings = useCallback((data: MinOrderAdminSettings) => {
    const normalized: MinOrderAdminSettings = {
      defaultMinOrderAmount: data.defaultMinOrderAmount,
      isEnabled: data.isEnabled !== false,
      scopeMode: data.scopeMode || 'all',
      updatedByName: data.updatedByName,
      updatedAt: data.updatedAt,
      currency: data.currency || 'ج.م',
      overrides: data.overrides || [],
      customers: data.customers || [],
      auditLogs: data.auditLogs || [],
    };
    setSettings(normalized);
    setGlobalInput(String(normalized.defaultMinOrderAmount));
    setRowAmountDrafts((prev) => {
      const next: Record<string, string> = {};
      for (const c of normalized.customers) {
        if (c.customMinOrderAmount !== null && c.customMinOrderAmount !== undefined) {
          next[c.id] = String(c.customMinOrderAmount);
        } else if (prev[c.id]) {
          next[c.id] = prev[c.id];
        }
      }
      return next;
    });
    setRowNotesDrafts((prev) => {
      const next: Record<string, string> = {};
      for (const c of normalized.customers) {
        if (c.overrideNotes) next[c.id] = c.overrideNotes;
        else if (prev[c.id]) next[c.id] = prev[c.id];
      }
      return next;
    });
    setSelectedIds((prev) => {
      const valid = new Set(normalized.customers.map((c) => c.id));
      return prev.filter((id) => valid.has(id));
    });
  }, []);

  const loadSettings = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const res = await fetchAdminMinOrderApi();
      if (!res?.ok) {
        throw new Error(t('تعذر تحميل إعدادات الحد الأدنى للطلب', 'Failed to load minimum order settings'));
      }
      applyServerSettings(res);
    } catch (err: any) {
      setLoadError(err?.message || t('تعذر تحميل إعدادات الحد الأدنى للطلب', 'Failed to load minimum order settings'));
    } finally {
      setIsLoading(false);
    }
  }, [applyServerSettings, t]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const currencyLabel = settings?.currency || 'ج.م';
  const isSystemEnabled = settings?.isEnabled !== false;
  const scopeMode: MinOrderScopeMode = settings?.scopeMode || 'all';

  const stats = useMemo(() => {
    const list = settings?.customers || [];
    return {
      total: list.length,
      applied: list.filter((c) => c.applies !== false).length,
      exempt: list.filter((c) => Boolean(c.isExempt)).length,
      custom: list.filter((c) => c.customMinOrderAmount !== null && c.customMinOrderAmount !== undefined).length,
      targeted: list.filter((c) => Boolean(c.isTargeted)).length,
    };
  }, [settings?.customers]);

  const filteredCustomers = useMemo<MinOrderCustomerRow[]>(() => {
    const list = settings?.customers || [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter((c) => {
      if (filterMode === 'applied' && c.applies === false) return false;
      if (filterMode === 'exempt' && !c.isExempt) return false;
      if (filterMode === 'custom' && (c.customMinOrderAmount === null || c.customMinOrderAmount === undefined)) return false;
      if (filterMode === 'targeted' && !c.isTargeted) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.code.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        c.shopName.toLowerCase().includes(q) ||
        c.customerGroup.toLowerCase().includes(q)
      );
    });
  }, [settings?.customers, searchQuery, filterMode]);

  const allFilteredSelected =
    filteredCustomers.length > 0 && filteredCustomers.every((c) => selectedIds.includes(c.id));

  const toggleSelectAllFiltered = () => {
    if (allFilteredSelected) {
      const filteredSet = new Set(filteredCustomers.map((c) => c.id));
      setSelectedIds((prev) => prev.filter((id) => !filteredSet.has(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...filteredCustomers.map((c) => c.id)])));
    }
  };

  const toggleSelectCustomer = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const parseAmount = (raw: string): number | null => {
    const cleaned = raw.trim();
    if (!cleaned) return null;
    const num = Number(cleaned);
    if (!Number.isFinite(num) || num < 0) return null;
    return Math.round(num * 100) / 100;
  };

  const handleToggleSystemEnabled = async () => {
    if (!settings || isTogglingSystem) return;
    const nextEnabled = !isSystemEnabled;
    setIsTogglingSystem(true);
    emitFeedback(null);
    try {
      const res = await updateGlobalMinOrderApi({ isEnabled: nextEnabled });
      applyServerSettings(res);
      emitFeedback({
        type: 'success',
        text: nextEnabled
          ? t('تم تفعيل نظام الحد الأدنى للطلب بنجاح.', 'Minimum order system enabled.')
          : t('تم تعطيل نظام الحد الأدنى للطلب. يمكن لجميع العملاء إتمام الطلب بأي قيمة.', 'Minimum order system disabled.'),
      });
    } catch (err: any) {
      emitFeedback({
        type: 'error',
        text: err?.message || t('تعذر تحديث حالة النظام', 'Failed to toggle system status'),
      });
    } finally {
      setIsTogglingSystem(false);
    }
  };

  const handleChangeScopeMode = async (nextMode: MinOrderScopeMode) => {
    if (!settings || isChangingScope || nextMode === scopeMode) return;
    setIsChangingScope(true);
    emitFeedback(null);
    try {
      const res = await updateGlobalMinOrderApi({ scopeMode: nextMode });
      applyServerSettings(res);
      const label =
        nextMode === 'selected_only'
          ? t('عملاء محددون فقط', 'Selected customers only')
          : nextMode === 'all_except_excluded'
          ? t('جميع العملاء مع استثناء عملاء', 'All customers except excluded')
          : t('جميع العملاء', 'All customers');
      emitFeedback({
        type: 'success',
        text: t(`تم تحديث طريقة تحديد العملاء إلى: ${label}.`, `Scope mode updated to: ${label}.`),
      });
    } catch (err: any) {
      emitFeedback({
        type: 'error',
        text: err?.message || t('تعذر تحديث طريقة تحديد العملاء', 'Failed to change scope mode'),
      });
    } finally {
      setIsChangingScope(false);
    }
  };

  const handleSaveGlobal = async (e: React.FormEvent) => {
    e.preventDefault();
    const amount = parseAmount(globalInput);
    if (amount === null) {
      emitFeedback({
        type: 'error',
        text: t('يرجى إدخال قيمة رقمية صحيحة غير سالبة للحد الأدنى العام.', 'Please enter a valid non-negative number.'),
      });
      return;
    }
    setIsSavingGlobal(true);
    emitFeedback(null);
    try {
      const res = await updateGlobalMinOrderApi({ defaultMinOrderAmount: amount });
      applyServerSettings(res);
      emitFeedback({
        type: 'success',
        text: t(
          `تم حفظ الحد الأدنى العام (${formatLocaleNumber(res.defaultMinOrderAmount)} ${currencyLabel}) في قاعدة البيانات.`,
          `Global minimum saved (${formatLocaleNumber(res.defaultMinOrderAmount)} ${currencyLabel}).`
        ),
      });
    } catch (err: any) {
      emitFeedback({
        type: 'error',
        text: err?.message || t('تعذر حفظ الحد الأدنى العام', 'Failed to save global minimum'),
      });
    } finally {
      setIsSavingGlobal(false);
    }
  };

  const handleApplyBulkAmount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedIds.length === 0) {
      emitFeedback({
        type: 'error',
        text: t('حدد عميلاً واحداً على الأقل لتطبيق الحد المخصص.', 'Select at least one customer.'),
      });
      return;
    }
    const amount = parseAmount(bulkAmountInput);
    if (amount === null) {
      emitFeedback({
        type: 'error',
        text: t('يرجى إدخال قيمة رقمية صحيحة غير سالبة للحد المخصص.', 'Please enter a valid non-negative custom limit.'),
      });
      return;
    }
    setIsSavingBulk(true);
    emitFeedback(null);
    try {
      const res = await bulkSetCustomerMinOrderApi(selectedIds, amount, bulkNotesInput.trim());
      applyServerSettings(res);
      setBulkAmountInput('');
      setBulkNotesInput('');
      setSelectedIds([]);
      emitFeedback({
        type: 'success',
        text: t(
          `تم تطبيق الحد المخصص (${formatLocaleNumber(amount)} ${currencyLabel}) على ${formatLocaleNumber(res.updatedCount)} عميل.`,
          `Custom limit (${formatLocaleNumber(amount)} ${currencyLabel}) applied to ${formatLocaleNumber(res.updatedCount)} customer(s).`
        ),
      });
    } catch (err: any) {
      emitFeedback({
        type: 'error',
        text: err?.message || t('تعذر تطبيق الحد الجماعي', 'Failed to apply bulk limit'),
      });
    } finally {
      setIsSavingBulk(false);
    }
  };

  const handleBulkFlags = async (flags: { isExempt?: boolean; isTargeted?: boolean; clearOverride?: boolean }) => {
    if (selectedIds.length === 0) {
      emitFeedback({
        type: 'error',
        text: t('حدد عميلاً واحداً على الأقل أولاً.', 'Select at least one customer first.'),
      });
      return;
    }
    setIsSavingBulk(true);
    emitFeedback(null);
    try {
      const res = await bulkSetCustomerMinOrderFlagsApi(selectedIds, {
        ...flags,
        ...(bulkNotesInput.trim() ? { notes: bulkNotesInput.trim() } : {}),
      });
      applyServerSettings(res);
      setSelectedIds([]);
      const msg = flags.clearOverride
        ? t(`تم إعادة تعيين ${formatLocaleNumber(res.updatedCount)} عميل للوضع العام.`, `Reset ${formatLocaleNumber(res.updatedCount)} customer(s) to default.`)
        : flags.isExempt === true
        ? t(`تم استثناء / تعطيل الحد الأدنى لعدد ${formatLocaleNumber(res.updatedCount)} عميل.`, `Exempted ${formatLocaleNumber(res.updatedCount)} customer(s).`)
        : flags.isExempt === false
        ? t(`تم تفعيل الحد الأدنى لعدد ${formatLocaleNumber(res.updatedCount)} عميل.`, `Enabled minimum order for ${formatLocaleNumber(res.updatedCount)} customer(s).`)
        : flags.isTargeted === true
        ? t(`تم شمول ${formatLocaleNumber(res.updatedCount)} عميل ضمن العملاء المحددين.`, `Included ${formatLocaleNumber(res.updatedCount)} customer(s).`)
        : t(`تم استبعاد ${formatLocaleNumber(res.updatedCount)} عميل من العملاء المحددين.`, `Removed ${formatLocaleNumber(res.updatedCount)} customer(s) from selected list.`);
      emitFeedback({ type: 'success', text: msg });
    } catch (err: any) {
      emitFeedback({
        type: 'error',
        text: err?.message || t('تعذر تنفيذ الإجراء الجماعي', 'Bulk action failed'),
      });
    } finally {
      setIsSavingBulk(false);
    }
  };

  const handleSaveCustomerOverride = async (customer: MinOrderCustomerRow) => {
    const raw = rowAmountDrafts[customer.id] ?? '';
    const amount = parseAmount(raw);
    if (amount === null) {
      emitFeedback({
        type: 'error',
        text: t(`يرجى إدخال حد أدنى صحيح للعميل (${customer.name}).`, `Enter a valid limit for (${customer.name}).`),
      });
      return;
    }
    setBusyCustomerId(customer.id);
    emitFeedback(null);
    try {
      const res = await setCustomerMinOrderApi(customer.id, amount, (rowNotesDrafts[customer.id] || '').trim());
      applyServerSettings(res);
      emitFeedback({
        type: 'success',
        text: t(
          `تم حفظ الحد المخصص للعميل (${customer.name}): ${formatLocaleNumber(amount)} ${currencyLabel}.`,
          `Custom limit saved for (${customer.name}): ${formatLocaleNumber(amount)} ${currencyLabel}.`
        ),
      });
    } catch (err: any) {
      emitFeedback({
        type: 'error',
        text: err?.message || t('تعذر حفظ الحد المخصص للعميل', 'Failed to save override'),
      });
    } finally {
      setBusyCustomerId(null);
    }
  };

  const handleToggleCustomerFlag = async (
    customer: MinOrderCustomerRow,
    flags: { isExempt?: boolean; isTargeted?: boolean }
  ) => {
    setBusyCustomerId(customer.id);
    emitFeedback(null);
    try {
      const res = await setCustomerMinOrderFlagsApi(customer.id, flags);
      applyServerSettings(res);
      emitFeedback({
        type: 'success',
        text: t(`تم تحديث حالة الحد الأدنى للعميل (${customer.name}).`, `Updated status for (${customer.name}).`),
      });
    } catch (err: any) {
      emitFeedback({
        type: 'error',
        text: err?.message || t('تعذر تحديث حالة العميل', 'Failed to update customer status'),
      });
    } finally {
      setBusyCustomerId(null);
    }
  };

  const handleClearCustomerOverride = async (customer: MinOrderCustomerRow) => {
    setBusyCustomerId(customer.id);
    emitFeedback(null);
    try {
      const res = await clearCustomerMinOrderApi(customer.id);
      applyServerSettings(res);
      setRowAmountDrafts((prev) => {
        const next = { ...prev };
        delete next[customer.id];
        return next;
      });
      setRowNotesDrafts((prev) => {
        const next = { ...prev };
        delete next[customer.id];
        return next;
      });
      emitFeedback({
        type: 'success',
        text: t(`تم إعادة العميل (${customer.name}) للوضع العام.`, `Reset (${customer.name}) to global policy.`),
      });
    } catch (err: any) {
      emitFeedback({
        type: 'error',
        text: err?.message || t('تعذر إلغاء التخصيص', 'Failed to reset customer'),
      });
    } finally {
      setBusyCustomerId(null);
    }
  };

  const getCustomerStatusBadge = (c: MinOrderCustomerRow) => {
    if (!isSystemEnabled) {
      return {
        label: t('النظام معطل', 'System Off'),
        cls: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-600',
      };
    }
    if (c.isExempt) {
      return {
        label: t('مستثنى / معطل', 'Exempt'),
        cls: 'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/40',
      };
    }
    if (c.applies === false) {
      return {
        label: t('غير مشمول', 'Not Included'),
        cls: 'bg-slate-100 dark:bg-[#132544] text-slate-600 dark:text-[#97AECE] border-slate-200 dark:border-[#21375C]',
      };
    }
    if (c.source === 'customer_override') {
      return {
        label: t('مُطبّق (مخصص)', 'Applied (Custom)'),
        cls: 'bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-500/40',
      };
    }
    return {
      label: t('مُطبّق (عام)', 'Applied (Global)'),
      cls: 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-500/40',
    };
  };

  if (isLoading && !settings) {
    return (
      <div className="bg-white dark:bg-[#0E1C36] rounded-xl border border-slate-200 dark:border-[#21375C] p-6 text-center text-xs font-bold text-slate-600 dark:text-[#A9BCD9] flex items-center justify-center gap-2">
        <RefreshCw className="w-4 h-4 animate-spin text-[#0B3C91] dark:text-[#60A5FA]" />
        <span>{t('جاري تحميل إعدادات الحد الأدنى للطلب من قاعدة البيانات...', 'Loading minimum order settings...')}</span>
      </div>
    );
  }

  if (loadError && !settings) {
    return (
      <div className="bg-red-50 dark:bg-red-950/30 rounded-xl border border-red-200 dark:border-red-800 p-4 text-xs font-bold text-red-700 dark:text-red-300 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{loadError}</span>
        </div>
        <button
          type="button"
          onClick={() => void loadSettings()}
          className="h-8 px-3 rounded-md bg-white dark:bg-[#132544] border border-red-300 dark:border-red-700 text-red-700 dark:text-red-200 font-black cursor-pointer shrink-0"
        >
          {t('إعادة المحاولة', 'Retry')}
        </button>
      </div>
    );
  }

  const scopeOptions: Array<{
    key: MinOrderScopeMode;
    title: string;
    desc: string;
    icon: React.ElementType;
  }> = [
    {
      key: 'all',
      title: t('جميع العملاء', 'All Customers'),
      desc: t('تطبيق الحد الأدنى تلقائياً على كل عملاء المتجر.', 'Apply the minimum order value to every customer.'),
      icon: Users,
    },
    {
      key: 'selected_only',
      title: t('عملاء محددون', 'Selected Customers Only'),
      desc: t('يُطبّق الحد الأدنى فقط على العملاء الذين تختارهم من القائمة أدناه.', 'Enforce only on customers you explicitly select below.'),
      icon: UserCheck,
    },
    {
      key: 'all_except_excluded',
      title: t('جميع العملاء مع استثناء عملاء', 'All Except Excluded'),
      desc: t('يُطبّق على الجميع باستثناء العملاء المعفيين أو المستثنين من القائمة.', 'Apply to everyone except customers marked as exempt below.'),
      icon: UserMinus,
    },
  ];

  return (
    <div className="space-y-3">
      {localFeedback && (
        <div
          role="status"
          className={`px-3 py-2 rounded-lg border text-xs font-bold flex items-center gap-2 ${
            localFeedback.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-300 dark:border-emerald-500/40 text-emerald-900 dark:text-emerald-200'
              : 'bg-red-50 dark:bg-red-500/15 border-red-200 dark:border-red-500/40 text-red-700 dark:text-red-200'
          }`}
        >
          {localFeedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{localFeedback.text}</span>
        </div>
      )}

      {/* Section A: System Toggle + Global Minimum Value + Scope Modes */}
      <div className="bg-white dark:bg-[#0E1C36] rounded-xl border border-slate-200 dark:border-[#21375C] p-3 sm:p-4 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-[#011E58] dark:bg-[#1659C8] text-white flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-black text-slate-900 dark:text-[#F3F7FC]">
                {t('إعدادات الحد الأدنى للطلب', 'Minimum Order Settings')}
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-[#9DB4D6]">
                {t(
                  'تُحفظ الإعدادات في PostgreSQL وتُطبَّق فوراً من الخادم عند إنشاء أو تعديل طلبات المتجر دون المساس بالفواتير أو الأسعار.',
                  'Saved in PostgreSQL and enforced server-side on storefront orders without affecting invoices or pricing.'
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="min-order-enable-toggle"
              disabled={isTogglingSystem}
              onClick={() => void handleToggleSystemEnabled()}
              aria-pressed={isSystemEnabled}
              className={`min-h-[34px] px-3 rounded-lg border text-xs font-black flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-60 ${
                isSystemEnabled
                  ? 'bg-emerald-600 hover:bg-emerald-700 border-emerald-700 text-white'
                  : 'bg-slate-200 hover:bg-slate-300 dark:bg-[#132544] dark:hover:bg-[#1B335C] border-slate-300 dark:border-[#2A436E] text-slate-800 dark:text-[#DCE6F5]'
              }`}
            >
              <Power className="w-3.5 h-3.5" />
              <span>
                {isSystemEnabled
                  ? t('النظام مفعّل (اضغط للتعطيل)', 'Enabled (Click to Disable)')
                  : t('النظام معطّل (اضغط للتفعيل)', 'Disabled (Click to Enable)')}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void loadSettings()}
              disabled={isLoading}
              className="min-h-[34px] px-2.5 rounded-lg border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] hover:bg-slate-50 dark:hover:bg-[#1B335C] text-slate-700 dark:text-[#DCE6F5] text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>{t('تحديث', 'Refresh')}</span>
            </button>
          </div>
        </div>

        {/* Global Value Form + Summary Cards */}
        <form onSubmit={handleSaveGlobal} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-4">
            <label className="block text-[11px] font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">
              {t(`قيمة الحد الأدنى العام (${currencyLabel})`, `Global Minimum (${currencyLabel})`)}
            </label>
            <input
              type="number"
              min={0}
              step="0.01"
              dir="ltr"
              data-testid="min-order-global-input"
              value={globalInput}
              onChange={(e) => setGlobalInput(e.target.value)}
              className="w-full h-9 px-3 rounded-lg border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#091529] text-slate-900 dark:text-white text-sm font-black font-mono text-start awlad-tabular"
            />
          </div>
          <div className="md:col-span-3">
            <button
              type="submit"
              disabled={isSavingGlobal}
              data-testid="min-order-save-global"
              className="w-full h-9 px-4 rounded-lg bg-[#0B3C91] hover:bg-[#082F7A] dark:bg-[#1659C8] dark:hover:bg-[#1E6AE8] text-white text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{isSavingGlobal ? t('جاري الحفظ...', 'Saving...') : t('حفظ الحد العام', 'Save Global Limit')}</span>
            </button>
          </div>
          <div className="md:col-span-5 grid grid-cols-3 gap-2 text-[11px]">
            <div className="rounded-lg border border-slate-200 dark:border-[#21375C] bg-slate-50 dark:bg-[#091529] px-2.5 py-1.5">
              <div className="text-slate-500 dark:text-[#97AECE] font-bold">{t('مُطبّق عليهم', 'Applied')}</div>
              <div className="text-sm font-black text-emerald-700 dark:text-emerald-300 awlad-tabular">
                {formatLocaleNumber(stats.applied)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-[#21375C] bg-slate-50 dark:bg-[#091529] px-2.5 py-1.5">
              <div className="text-slate-500 dark:text-[#97AECE] font-bold">{t('مستثنون', 'Exempt')}</div>
              <div className="text-sm font-black text-rose-700 dark:text-rose-300 awlad-tabular">
                {formatLocaleNumber(stats.exempt)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-[#21375C] bg-slate-50 dark:bg-[#091529] px-2.5 py-1.5">
              <div className="text-slate-500 dark:text-[#97AECE] font-bold">{t('حد مخصص', 'Custom')}</div>
              <div className="text-sm font-black text-amber-700 dark:text-amber-300 awlad-tabular">
                {formatLocaleNumber(stats.custom)}
              </div>
            </div>
          </div>
        </form>

        {/* 3 Scope Mode Selectors */}
        <div className="space-y-1.5">
          <p className="text-[11px] font-black text-slate-700 dark:text-[#CBD9EE]">
            {t('طريقة تحديد العملاء:', 'Customer Targeting Mode:')}
          </p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            {scopeOptions.map((opt) => {
              const Icon = opt.icon;
              const active = scopeMode === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  data-testid={`scope-mode-${opt.key}`}
                  disabled={isChangingScope}
                  onClick={() => void handleChangeScopeMode(opt.key)}
                  aria-pressed={active}
                  className={`p-3 rounded-xl border text-start transition-all cursor-pointer flex items-start gap-2.5 disabled:opacity-60 ${
                    active
                      ? 'bg-[#EEF3FA] dark:bg-[#1659C8]/20 border-[#0B3C91] dark:border-[#60A5FA] ring-1 ring-[#0B3C91]/30 dark:ring-[#60A5FA]/30'
                      : 'bg-slate-50/70 dark:bg-[#091529] border-slate-200 dark:border-[#21375C] hover:border-slate-300 dark:hover:border-[#325183]'
                  }`}
                >
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                      active
                        ? 'bg-[#0B3C91] dark:bg-[#1659C8] text-white'
                        : 'bg-white dark:bg-[#132544] text-slate-600 dark:text-[#9DB4D6] border border-slate-200 dark:border-[#21375C]'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">{opt.title}</div>
                    <div className="text-[10.5px] text-slate-500 dark:text-[#97AECE] mt-0.5 leading-snug">{opt.desc}</div>
                  </div>
                </button>
              );
            })}
          </div>
          {settings?.updatedAt && (
            <p className="text-[10.5px] text-slate-500 dark:text-[#8FA6C9]">
              {t('آخر تحديث:', 'Last updated:')} {formatLocaleDateTime(settings.updatedAt)}
              {settings.updatedByName ? ` · ${settings.updatedByName}` : ''}
            </p>
          )}
        </div>
      </div>

      {/* Section B: Customers Search, Multi-Select Bulk Controls & Table */}
      <div className="bg-white dark:bg-[#0E1C36] rounded-xl border border-slate-200 dark:border-[#21375C] p-3 sm:p-4 shadow-xs space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-[#0B3C91] dark:text-[#60A5FA]" />
            <h3 className="text-sm font-black text-slate-900 dark:text-[#F3F7FC]">
              {t('إعدادات الحد الأدنى لكل عميل', 'Per-Customer Minimum Order Rules')}
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { key: 'all', label: t(`الكل (${stats.total})`, `All (${stats.total})`) },
                { key: 'applied', label: t(`مُطبّق (${stats.applied})`, `Applied (${stats.applied})`) },
                { key: 'exempt', label: t(`مستثنون (${stats.exempt})`, `Exempt (${stats.exempt})`) },
                { key: 'custom', label: t(`حد مخصص (${stats.custom})`, `Custom (${stats.custom})`) },
                ...(scopeMode === 'selected_only'
                  ? [{ key: 'targeted' as CustomerFilterMode, label: t(`مشمولون (${stats.targeted})`, `Selected (${stats.targeted})`) }]
                  : []),
              ] as Array<{ key: CustomerFilterMode; label: string }>
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setFilterMode(opt.key)}
                className={`h-8 px-2.5 rounded-lg text-xs font-black cursor-pointer border transition-colors ${
                  filterMode === opt.key
                    ? 'bg-[#0B3C91] dark:bg-[#1659C8] text-white border-[#0B3C91] dark:border-[#1659C8]'
                    : 'bg-slate-50 dark:bg-[#132544] text-slate-700 dark:text-[#CBD9EE] border-slate-200 dark:border-[#21375C] hover:bg-slate-100 dark:hover:bg-[#1B335C]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Search + Bulk Actions */}
        <div className="space-y-2">
          <div className="relative max-w-md">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute start-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('ابحث باسم العميل أو الكود أو الهاتف أو المحل...', 'Search by name, code, phone or shop...')}
              className="w-full h-9 ps-8 pe-3 rounded-lg border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#091529] text-slate-900 dark:text-white text-xs font-bold"
            />
          </div>

          <div className="bg-[#F4F7FC] dark:bg-[#091529] border border-[#DCE6F5] dark:border-[#21375C] rounded-xl p-2.5 space-y-2">
            <form onSubmit={handleApplyBulkAmount} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
              <div className="sm:col-span-3">
                <label className="block text-[10.5px] font-bold text-[#0B3C91] dark:text-[#93C5FD] mb-0.5">
                  {t(`حد جماعي (${currencyLabel})`, `Bulk Limit (${currencyLabel})`)}
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  dir="ltr"
                  value={bulkAmountInput}
                  onChange={(e) => setBulkAmountInput(e.target.value)}
                  placeholder="0"
                  className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] text-slate-900 dark:text-white text-xs font-black font-mono text-start"
                />
              </div>
              <div className="sm:col-span-5">
                <label className="block text-[10.5px] font-bold text-[#0B3C91] dark:text-[#93C5FD] mb-0.5">
                  {t('ملاحظة (اختياري)', 'Notes (Optional)')}
                </label>
                <input
                  type="text"
                  value={bulkNotesInput}
                  onChange={(e) => setBulkNotesInput(e.target.value)}
                  placeholder={t('مثال: عملاء كبار أو منطقة خاصة', 'e.g. Key accounts or special route')}
                  className="w-full h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] text-slate-900 dark:text-white text-xs font-bold"
                />
              </div>
              <div className="sm:col-span-4">
                <button
                  type="submit"
                  disabled={isSavingBulk || selectedIds.length === 0}
                  className="w-full h-8 px-3 rounded-md bg-[#0B3C91] hover:bg-[#082F7A] dark:bg-[#1659C8] text-white text-xs font-black disabled:opacity-50 cursor-pointer"
                >
                  {t(
                    `تطبيق حد مخصص (${formatLocaleNumber(selectedIds.length)})`,
                    `Apply Custom (${formatLocaleNumber(selectedIds.length)})`
                  )}
                </button>
              </div>
            </form>

            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[#DCE6F5] dark:border-[#1B2F52]">
              <span className="text-[10.5px] font-bold text-slate-600 dark:text-[#97AECE] me-1">
                {t(`إجراءات جماعية للمحدد (${formatLocaleNumber(selectedIds.length)}):`, `Bulk Actions (${formatLocaleNumber(selectedIds.length)}):`)}
              </span>
              {scopeMode === 'selected_only' && (
                <>
                  <button
                    type="button"
                    disabled={isSavingBulk || selectedIds.length === 0}
                    onClick={() => void handleBulkFlags({ isTargeted: true, isExempt: false })}
                    className="h-7 px-2.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold disabled:opacity-40 cursor-pointer"
                  >
                    {t('شمول المحدد بالتطبيق', 'Include Selected')}
                  </button>
                  <button
                    type="button"
                    disabled={isSavingBulk || selectedIds.length === 0}
                    onClick={() => void handleBulkFlags({ isTargeted: false })}
                    className="h-7 px-2.5 rounded-md bg-slate-600 hover:bg-slate-700 text-white text-[11px] font-bold disabled:opacity-40 cursor-pointer"
                  >
                    {t('إخراج من المحددين', 'Remove from Selected')}
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={isSavingBulk || selectedIds.length === 0}
                onClick={() => void handleBulkFlags({ isExempt: true })}
                className="h-7 px-2.5 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold disabled:opacity-40 cursor-pointer"
              >
                {t('استثناء / تعطيل المحدد', 'Exempt Selected')}
              </button>
              <button
                type="button"
                disabled={isSavingBulk || selectedIds.length === 0}
                onClick={() => void handleBulkFlags({ isExempt: false })}
                className="h-7 px-2.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold disabled:opacity-40 cursor-pointer"
              >
                {t('إلغاء إعفاء المحدد', 'Re-enable Selected')}
              </button>
              <button
                type="button"
                disabled={isSavingBulk || selectedIds.length === 0}
                onClick={() => void handleBulkFlags({ clearOverride: true })}
                className="h-7 px-2.5 rounded-md bg-white dark:bg-[#132544] hover:bg-slate-100 dark:hover:bg-[#1B335C] border border-slate-300 dark:border-[#2A436E] text-slate-700 dark:text-[#DCE6F5] text-[11px] font-bold disabled:opacity-40 cursor-pointer"
              >
                {t('إعادة للوضع العام', 'Reset to Global')}
              </button>
            </div>
          </div>
        </div>

        {/* Customers Table */}
        <div className="border border-slate-200 dark:border-[#21375C] rounded-xl overflow-x-auto">
          <table className="w-full text-xs text-start min-w-[880px]">
            <thead className="bg-slate-50 dark:bg-[#091529] text-slate-700 dark:text-[#CBD9EE] border-b border-slate-200 dark:border-[#21375C] font-black">
              <tr>
                <th className="p-2 w-9 text-center">
                  <input
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={toggleSelectAllFiltered}
                    aria-label={t('تحديد الكل', 'Select all')}
                    className="w-4 h-4 accent-[#0B3C91] cursor-pointer"
                  />
                </th>
                <th className="p-2 text-start">{t('العميل وحالة التطبيق', 'Customer & Status')}</th>
                <th className="p-2 text-start">{t('الهاتف / المجموعة', 'Phone / Group')}</th>
                <th className="p-2 text-center">{t('الحد الفعلي', 'Effective Limit')}</th>
                <th className="p-2 text-center">{t('تفعيل / استثناء', 'Enable / Exempt')}</th>
                <th className="p-2 text-start">{t('حد مخصص / ملاحظة', 'Custom Limit / Notes')}</th>
                <th className="p-2 text-center w-40">{t('حفظ / إعادة', 'Actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#1B2F52]">
              {filteredCustomers.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-6 text-center text-slate-500 dark:text-[#97AECE] font-bold">
                    {t('لا يوجد عملاء مطابقون للبحث أو التصفية الحالية.', 'No customers match the current filter.')}
                  </td>
                </tr>
              ) : (
                filteredCustomers.map((c) => {
                  const isBusy = busyCustomerId === c.id;
                  const isSelected = selectedIds.includes(c.id);
                  const badge = getCustomerStatusBadge(c);
                  const hasOverrideRow =
                    (c.customMinOrderAmount !== null && c.customMinOrderAmount !== undefined) ||
                    Boolean(c.isExempt) ||
                    Boolean(c.isTargeted);
                  return (
                    <tr
                      key={c.id}
                      className={
                        isSelected
                          ? 'bg-[#EEF3FA]/70 dark:bg-[#1659C8]/15'
                          : 'hover:bg-slate-50/80 dark:hover:bg-[#132544]/50'
                      }
                    >
                      <td className="p-2 text-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectCustomer(c.id)}
                          aria-label={c.name}
                          className="w-4 h-4 accent-[#0B3C91] cursor-pointer"
                        />
                      </td>
                      <td className="p-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-black text-slate-900 dark:text-[#F3F7FC]">{c.name}</span>
                          <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-black border whitespace-nowrap ${badge.cls}`}>
                            {badge.label}
                          </span>
                        </div>
                        <div className="text-[10.5px] text-slate-500 dark:text-[#97AECE] font-mono mt-0.5">
                          {c.code || c.id}
                          {c.shopName && c.shopName !== c.name ? ` · ${c.shopName}` : ''}
                        </div>
                      </td>
                      <td className="p-2 text-slate-600 dark:text-[#CBD9EE]">
                        <div className="font-mono" dir="ltr">
                          {c.phone || '—'}
                        </div>
                        {c.customerGroup && (
                          <div className="text-[10.5px] text-slate-500 dark:text-[#97AECE] font-bold">{c.customerGroup}</div>
                        )}
                      </td>
                      <td className="p-2 text-center awlad-tabular">
                        {c.applies === false ? (
                          <span className="text-slate-400 dark:text-[#7892B8] font-bold">
                            {t('لا يوجد حد', 'No limit')}
                          </span>
                        ) : (
                          <span className="font-black text-[#0B3C91] dark:text-[#93C5FD]">
                            {formatLocaleNumber(c.effectiveMinOrderAmount)} {currencyLabel}
                          </span>
                        )}
                      </td>
                      <td className="p-2">
                        <div className="flex flex-wrap items-center justify-center gap-1">
                          {scopeMode === 'selected_only' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleToggleCustomerFlag(c, {
                                  isTargeted: !c.isTargeted,
                                  ...(!c.isTargeted ? { isExempt: false } : {}),
                                })
                              }
                              className={`h-7 px-2 rounded-md border text-[10.5px] font-black cursor-pointer disabled:opacity-50 whitespace-nowrap ${
                                c.isTargeted
                                  ? 'bg-emerald-600 text-white border-emerald-700'
                                  : 'bg-white dark:bg-[#132544] text-slate-700 dark:text-[#CBD9EE] border-slate-300 dark:border-[#2A436E]'
                              }`}
                            >
                              {c.isTargeted ? t('مشمول', 'Included') : t('غير مشمول', 'Exclude')}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleToggleCustomerFlag(c, { isExempt: !c.isExempt })}
                            className={`h-7 px-2 rounded-md border text-[10.5px] font-black cursor-pointer disabled:opacity-50 flex items-center gap-1 whitespace-nowrap ${
                              c.isExempt
                                ? 'bg-rose-600 text-white border-rose-700'
                                : 'bg-white dark:bg-[#132544] text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/40 hover:bg-rose-50 dark:hover:bg-rose-500/15'
                            }`}
                          >
                            <Ban className="w-3 h-3" />
                            <span>{c.isExempt ? t('معفى (تفعيل)', 'Exempt (Enable)') : t('استثناء', 'Exempt')}</span>
                          </button>
                        </div>
                      </td>
                      <td className="p-2">
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            dir="ltr"
                            value={rowAmountDrafts[c.id] ?? ''}
                            onChange={(e) =>
                              setRowAmountDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))
                            }
                            placeholder={String(settings?.defaultMinOrderAmount ?? '')}
                            className="w-24 h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#091529] text-slate-900 dark:text-white text-xs font-black font-mono text-start"
                          />
                          <input
                            type="text"
                            value={rowNotesDrafts[c.id] ?? ''}
                            onChange={(e) =>
                              setRowNotesDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))
                            }
                            placeholder={t('ملاحظة...', 'Note...')}
                            className="flex-1 min-w-[90px] h-8 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#091529] text-slate-900 dark:text-white text-[11px]"
                          />
                        </div>
                      </td>
                      <td className="p-2">
                        <div className="flex items-center justify-center gap-1">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleSaveCustomerOverride(c)}
                            className="h-8 px-2.5 rounded-md bg-[#0B3C91] hover:bg-[#082F7A] dark:bg-[#1659C8] text-white text-[11px] font-black cursor-pointer disabled:opacity-50 flex items-center gap-1"
                          >
                            <Save className="w-3 h-3" />
                            <span>{t('حفظ', 'Save')}</span>
                          </button>
                          {hasOverrideRow && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleClearCustomerOverride(c)}
                              title={t('إلغاء الإعدادات الخاصة والعودة للوضع العام', 'Reset to global policy')}
                              className="h-8 px-2 rounded-md bg-white dark:bg-[#132544] hover:bg-red-50 dark:hover:bg-red-500/15 border border-slate-300 dark:border-[#2A436E] text-slate-700 dark:text-[#CBD9EE] hover:text-red-700 text-[11px] font-bold cursor-pointer disabled:opacity-50 flex items-center gap-1"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>{t('إعادة', 'Reset')}</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Section C: Audit Trail */}
      <div className="bg-white dark:bg-[#0E1C36] rounded-xl border border-slate-200 dark:border-[#21375C] p-3 sm:p-4 shadow-xs space-y-2.5">
        <div className="flex items-center gap-2">
          <History className="w-4 h-4 text-[#0B3C91] dark:text-[#60A5FA]" />
          <h3 className="text-sm font-black text-slate-900 dark:text-[#F3F7FC]">
            {t('سجل تعديلات الحد الأدنى للطلب', 'Minimum Order Change Audit Log')}
          </h3>
        </div>
        <div className="border border-slate-200 dark:border-[#21375C] rounded-xl overflow-x-auto">
          <table className="w-full text-[11px] text-start min-w-[640px]">
            <thead className="bg-slate-50 dark:bg-[#091529] text-slate-700 dark:text-[#CBD9EE] border-b border-slate-200 dark:border-[#21375C] font-black">
              <tr>
                <th className="p-2 text-start">{t('النطاق', 'Scope')}</th>
                <th className="p-2 text-start">{t('الإجراء', 'Action')}</th>
                <th className="p-2 text-start">{t('العميل / التفاصيل', 'Customer / Details')}</th>
                <th className="p-2 text-center">{t('السابق', 'Old')}</th>
                <th className="p-2 text-center">{t('الجديد', 'New')}</th>
                <th className="p-2 text-start">{t('بواسطة', 'Actor')}</th>
                <th className="p-2 text-start">{t('التاريخ والوقت', 'Date / Time')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#1B2F52]">
              {!settings?.auditLogs || settings.auditLogs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-4 text-center text-slate-500 dark:text-[#97AECE] font-bold">
                    {t('لا توجد تعديلات مسجلة بعد.', 'No changes recorded yet.')}
                  </td>
                </tr>
              ) : (
                settings.auditLogs.map((log) => {
                  const isFlagAction = ['set_enabled', 'set_exempt', 'set_targeted', 'bulk_exempt', 'bulk_targeted'].includes(log.action);
                  const formatVal = (val: number | null | undefined) => {
                    if (val === null || val === undefined) return '—';
                    if (isFlagAction) return val ? t('نعم', 'Yes') : t('لا', 'No');
                    return `${formatLocaleNumber(val)} ${currencyLabel}`;
                  };
                  return (
                    <tr key={log.id} className="hover:bg-slate-50/70 dark:hover:bg-[#132544]/50">
                      <td className="p-2 font-bold text-slate-700 dark:text-[#CBD9EE]">{formatAuditScope(log.scope, isEn)}</td>
                      <td className="p-2 font-black text-slate-900 dark:text-[#F3F7FC]">{formatAuditAction(log.action, isEn)}</td>
                      <td className="p-2 text-slate-700 dark:text-[#CBD9EE]">{log.customerName || '—'}</td>
                      <td className="p-2 text-center font-mono awlad-tabular text-slate-600 dark:text-[#97AECE]">{formatVal(log.oldAmount)}</td>
                      <td className="p-2 text-center font-mono font-black awlad-tabular text-[#0B3C91] dark:text-[#93C5FD]">
                        {log.action === 'clear_override' || log.action === 'bulk_clear' ? t('الوضع العام', 'Global') : formatVal(log.newAmount)}
                      </td>
                      <td className="p-2 text-slate-700 dark:text-[#CBD9EE] font-bold">{log.changedByName || '—'}</td>
                      <td className="p-2 text-slate-600 dark:text-[#97AECE] awlad-tabular">{formatLocaleDateTime(log.changedAt)}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
