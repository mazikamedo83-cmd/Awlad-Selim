import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  History,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { usePreferences } from '../../../../context/PreferencesContext';
import { formatLocaleDateTime, formatLocaleNumber } from '../../../../i18n/translator';
import {
  bulkSetCustomerMinOrderApi,
  clearCustomerMinOrderApi,
  fetchAdminMinOrderApi,
  setCustomerMinOrderApi,
  updateGlobalMinOrderApi,
} from '../../../../services/api';
import { MinOrderAdminSettings, MinOrderAuditLogItem, MinOrderCustomerRow } from '../../../../types';

interface MinOrderSettingsPanelProps {
  onFeedback?: (feedback: { type: 'success' | 'error'; text: string } | null) => void;
}

type CustomerFilterMode = 'all' | 'custom' | 'global';

function formatAuditScope(scope: MinOrderAuditLogItem['scope'], isEn: boolean): string {
  if (scope === 'global') return isEn ? 'Global Default' : 'الحد العام';
  if (scope === 'bulk_override') return isEn ? 'Bulk Override' : 'تطبيق جماعي';
  return isEn ? 'Single Customer' : 'عميل محدد';
}

function formatAuditAction(action: MinOrderAuditLogItem['action'], isEn: boolean): string {
  if (action === 'set_global') return isEn ? 'Update Global' : 'تعديل الحد العام';
  if (action === 'clear_override') return isEn ? 'Reset to Global' : 'إلغاء التخصيص';
  return isEn ? 'Set Custom Limit' : 'تحديد حد مخصص';
}

export const MinOrderSettingsPanel: React.FC<MinOrderSettingsPanelProps> = ({ onFeedback }) => {
  const { t, language } = usePreferences();
  const isEn = language === 'en';

  const [settings, setSettings] = useState<MinOrderAdminSettings | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Global limit form
  const [globalInput, setGlobalInput] = useState('');
  const [isSavingGlobal, setIsSavingGlobal] = useState(false);

  // Search, filter & selection
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<CustomerFilterMode>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Bulk override form
  const [bulkAmountInput, setBulkAmountInput] = useState('');
  const [bulkNotesInput, setBulkNotesInput] = useState('');
  const [isSavingBulk, setIsSavingBulk] = useState(false);

  // Inline per-customer override inputs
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
    setSettings(data);
    setGlobalInput(String(data.defaultMinOrderAmount));
    setRowAmountDrafts((prev) => {
      const next: Record<string, string> = {};
      for (const c of data.customers) {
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
      for (const c of data.customers) {
        if (c.overrideNotes) next[c.id] = c.overrideNotes;
        else if (prev[c.id]) next[c.id] = prev[c.id];
      }
      return next;
    });
    setSelectedIds((prev) => {
      const valid = new Set(data.customers.map((c) => c.id));
      return prev.filter((id) => valid.has(id));
    });
  }, []);

  const loadSettings = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const res = await fetchAdminMinOrderApi();
      if (!res?.ok) {
        throw new Error(t('تعذر تحميل إعدادات الحد الأدنى للطلبات', 'Failed to load minimum order settings'));
      }
      applyServerSettings({
        defaultMinOrderAmount: res.defaultMinOrderAmount,
        updatedByName: res.updatedByName,
        updatedAt: res.updatedAt,
        currency: res.currency || 'ج.م',
        overrides: res.overrides || [],
        customers: res.customers || [],
        auditLogs: res.auditLogs || [],
      });
    } catch (err: any) {
      const message = err?.message || t('تعذر تحميل إعدادات الحد الأدنى للطلبات', 'Failed to load minimum order settings');
      setLoadError(message);
    } finally {
      setIsLoading(false);
    }
  }, [applyServerSettings, t]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const currencyLabel = settings?.currency || 'ج.م';

  const filteredCustomers = useMemo<MinOrderCustomerRow[]>(() => {
    const list = settings?.customers || [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter((c) => {
      if (filterMode === 'custom' && c.source !== 'customer_override') return false;
      if (filterMode === 'global' && c.source !== 'global_default') return false;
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

  const handleSaveGlobal = async (e: React.FormEvent) => {
    e.preventDefault();
    const amount = parseAmount(globalInput);
    if (amount === null) {
      emitFeedback({
        type: 'error',
        text: t('يرجى إدخال قيمة رقمية صحيحة غير سالبة للحد الأدنى العام.', 'Please enter a valid non-negative number for the global minimum.'),
      });
      return;
    }
    setIsSavingGlobal(true);
    emitFeedback(null);
    try {
      const res = await updateGlobalMinOrderApi(amount);
      applyServerSettings({
        defaultMinOrderAmount: res.defaultMinOrderAmount,
        updatedByName: res.updatedByName,
        updatedAt: res.updatedAt,
        currency: res.currency || 'ج.م',
        overrides: res.overrides || [],
        customers: res.customers || [],
        auditLogs: res.auditLogs || [],
      });
      emitFeedback({
        type: 'success',
        text: t(
          `تم تحديث الحد الأدنى العام إلى ${formatLocaleNumber(res.defaultMinOrderAmount)} ${currencyLabel}. لن تتأثر حدود العملاء المخصصة.`,
          `Global minimum updated to ${formatLocaleNumber(res.defaultMinOrderAmount)} ${currencyLabel}. Custom customer overrides remain unchanged.`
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

  const handleApplyBulk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedIds.length === 0) {
      emitFeedback({
        type: 'error',
        text: t('حدد عميلاً واحداً على الأقل من الجدول لتطبيق الحد المخصص.', 'Select at least one customer from the table.'),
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
      applyServerSettings({
        defaultMinOrderAmount: res.defaultMinOrderAmount,
        updatedByName: res.updatedByName,
        updatedAt: res.updatedAt,
        currency: res.currency || 'ج.م',
        overrides: res.overrides || [],
        customers: res.customers || [],
        auditLogs: res.auditLogs || [],
      });
      setBulkAmountInput('');
      setBulkNotesInput('');
      setSelectedIds([]);
      emitFeedback({
        type: 'success',
        text: t(
          `تم تطبيق الحد المخصص (${formatLocaleNumber(amount)} ${currencyLabel}) على ${formatLocaleNumber(res.updatedCount)} عميل بنجاح.`,
          `Custom minimum (${formatLocaleNumber(amount)} ${currencyLabel}) applied to ${formatLocaleNumber(res.updatedCount)} customer(s).`
        ),
      });
    } catch (err: any) {
      emitFeedback({
        type: 'error',
        text: err?.message || t('تعذر تطبيق الحد الجماعي', 'Failed to apply bulk override'),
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
        text: t(
          `يرجى إدخال حد أدنى صحيح للعميل (${customer.name}).`,
          `Please enter a valid minimum amount for (${customer.name}).`
        ),
      });
      return;
    }
    setBusyCustomerId(customer.id);
    emitFeedback(null);
    try {
      const res = await setCustomerMinOrderApi(
        customer.id,
        amount,
        (rowNotesDrafts[customer.id] || '').trim()
      );
      applyServerSettings({
        defaultMinOrderAmount: res.defaultMinOrderAmount,
        updatedByName: res.updatedByName,
        updatedAt: res.updatedAt,
        currency: res.currency || 'ج.م',
        overrides: res.overrides || [],
        customers: res.customers || [],
        auditLogs: res.auditLogs || [],
      });
      emitFeedback({
        type: 'success',
        text: t(
          `تم حفظ الحد المخصص للعميل (${customer.name}) بقيمة ${formatLocaleNumber(amount)} ${currencyLabel}.`,
          `Custom minimum saved for (${customer.name}): ${formatLocaleNumber(amount)} ${currencyLabel}.`
        ),
      });
    } catch (err: any) {
      emitFeedback({
        type: 'error',
        text: err?.message || t('تعذر حفظ الحد المخصص للعميل', 'Failed to save customer override'),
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
      applyServerSettings({
        defaultMinOrderAmount: res.defaultMinOrderAmount,
        updatedByName: res.updatedByName,
        updatedAt: res.updatedAt,
        currency: res.currency || 'ج.م',
        overrides: res.overrides || [],
        customers: res.customers || [],
        auditLogs: res.auditLogs || [],
      });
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
        text: t(
          `تم إلغاء الحد المخصص للعميل (${customer.name}) وإعادته للحد العام (${formatLocaleNumber(res.defaultMinOrderAmount)} ${currencyLabel}).`,
          `Custom override cleared for (${customer.name}); returned to global minimum (${formatLocaleNumber(res.defaultMinOrderAmount)} ${currencyLabel}).`
        ),
      });
    } catch (err: any) {
      emitFeedback({
        type: 'error',
        text: err?.message || t('تعذر إلغاء الحد المخصص للعميل', 'Failed to clear customer override'),
      });
    } finally {
      setBusyCustomerId(null);
    }
  };

  if (isLoading && !settings) {
    return (
      <div className="bg-white rounded-lg border border-slate-200 p-6 text-center text-xs font-bold text-slate-600 flex items-center justify-center gap-2">
        <RefreshCw className="w-4 h-4 animate-spin text-[#011E58]" />
        <span>{t('جاري تحميل إعدادات الحد الأدنى لقيمة الطلبات من قاعدة البيانات...', 'Loading minimum order settings from database...')}</span>
      </div>
    );
  }

  if (loadError && !settings) {
    return (
      <div className="bg-red-50 rounded-lg border border-red-200 p-4 text-xs font-bold text-red-700 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{loadError}</span>
        </div>
        <button
          type="button"
          onClick={() => void loadSettings()}
          className="h-8 px-3 rounded-md bg-white border border-red-300 text-red-700 font-black cursor-pointer shrink-0"
        >
          {t('إعادة المحاولة', 'Retry')}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {localFeedback && (
        <div
          className={`px-3 py-2 rounded-lg border text-xs font-bold flex items-center gap-2 ${
            localFeedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {localFeedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-700" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
          )}
          <span>{localFeedback.text}</span>
        </div>
      )}

      {/* Section A: Global Default Limit */}
      <form
        onSubmit={handleSaveGlobal}
        className="bg-white rounded-lg border border-slate-200 p-3 sm:p-4 shadow-xs space-y-3"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-start gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#011E58] text-white flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-black text-slate-900">
                {t('الحد الأدنى العام لقيمة طلبات العملاء', 'Global Minimum Order Value')}
              </h2>
              <p className="text-[11px] text-slate-500">
                {t(
                  'يُطبق تلقائياً على جميع طلبات العملاء من المتجر الإلكتروني بعد الخصومات وبدون مصاريف شحن، ما لم يكن للعميل حد مخصص.',
                  'Applies to all customer storefront orders after discounts (no shipping fees) unless a customer override is configured.'
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadSettings()}
            disabled={isLoading}
            className="min-h-[32px] px-2.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer self-start sm:self-auto"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>{t('تحديث من السيرفر', 'Refresh')}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-4">
            <label className="block text-[11px] font-bold text-slate-700 mb-1">
              {t(`الحد الأدنى العام (${currencyLabel})`, `Global Minimum (${currencyLabel})`)}
            </label>
            <input
              type="number"
              min={0}
              step="0.01"
              dir="ltr"
              value={globalInput}
              onChange={(e) => setGlobalInput(e.target.value)}
              className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm font-black font-mono text-start awlad-tabular"
            />
          </div>
          <div className="md:col-span-3">
            <button
              type="submit"
              disabled={isSavingGlobal}
              className="w-full h-9 px-4 rounded-md bg-[#003589] hover:bg-[#011E58] text-white text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{isSavingGlobal ? t('جاري الحفظ...', 'Saving...') : t('حفظ الحد العام', 'Save Global Limit')}</span>
            </button>
          </div>
          <div className="md:col-span-5 grid grid-cols-2 gap-2 text-[11px]">
            <div className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5">
              <div className="text-slate-500 font-bold">{t('العملاء بحد مخصص', 'Custom Overrides')}</div>
              <div className="text-sm font-black text-[#011E58] awlad-tabular">
                {formatLocaleNumber(settings?.overrides.length || 0)}
              </div>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5">
              <div className="text-slate-500 font-bold">{t('آخر تعديل عام', 'Last Updated')}</div>
              <div className="text-[11px] font-bold text-slate-800 truncate">
                {settings?.updatedAt ? formatLocaleDateTime(settings.updatedAt) : t('الافتراضي الأولي', 'Initial Default')}
                {settings?.updatedByName ? ` · ${settings.updatedByName}` : ''}
              </div>
            </div>
          </div>
        </div>
      </form>

      {/* Section B: Customers Search, Bulk Assignment & Table */}
      <div className="bg-white rounded-lg border border-slate-200 p-3 sm:p-4 shadow-xs space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-[#011E58]" />
            <h3 className="text-sm font-black text-slate-900">
              {t('الحدود المخصصة للعملاء والتطبيق الجماعي', 'Customer Overrides & Bulk Assignment')}
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { key: 'all', label: t(`الكل (${settings?.customers.length || 0})`, `All (${settings?.customers.length || 0})`) },
                { key: 'custom', label: t(`حد مخصص (${settings?.overrides.length || 0})`, `Custom (${settings?.overrides.length || 0})`) },
                {
                  key: 'global',
                  label: t(
                    `حد عام (${Math.max(0, (settings?.customers.length || 0) - (settings?.overrides.length || 0))})`,
                    `Global (${Math.max(0, (settings?.customers.length || 0) - (settings?.overrides.length || 0))})`
                  ),
                },
              ] as Array<{ key: CustomerFilterMode; label: string }>
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setFilterMode(opt.key)}
                className={`h-8 px-2.5 rounded-md text-xs font-black cursor-pointer border transition-colors ${
                  filterMode === opt.key
                    ? 'bg-[#011E58] text-white border-[#011E58]'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Search + Bulk Bar */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-2.5 items-end">
          <div className="xl:col-span-4 relative">
            <label className="block text-[11px] font-bold text-slate-600 mb-1">
              {t('بحث عن عميل (الاسم / الكود / الهاتف / المجموعة)', 'Search Customer')}
            </label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute start-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('ابحث باسم العميل أو رقم الهاتف...', 'Search name or phone...')}
                className="w-full h-9 ps-8 pe-3 rounded-md border border-slate-300 text-xs font-bold"
              />
            </div>
          </div>

          <form onSubmit={handleApplyBulk} className="xl:col-span-8 grid grid-cols-1 sm:grid-cols-12 gap-2 items-end bg-[#F4F7FC] border border-[#DCE6F5] rounded-md p-2">
            <div className="sm:col-span-3">
              <label className="block text-[10.5px] font-bold text-[#011E58] mb-0.5">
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
                className="w-full h-8 px-2 rounded border border-slate-300 bg-white text-xs font-black font-mono text-start"
              />
            </div>
            <div className="sm:col-span-5">
              <label className="block text-[10.5px] font-bold text-[#011E58] mb-0.5">
                {t('ملاحظة سبب التخصيص (اختياري)', 'Reason / Notes (Optional)')}
              </label>
              <input
                type="text"
                value={bulkNotesInput}
                onChange={(e) => setBulkNotesInput(e.target.value)}
                placeholder={t('مثال: عملاء منطقة أو فئة خاصة', 'e.g. Special route or tier')}
                className="w-full h-8 px-2 rounded border border-slate-300 bg-white text-xs font-bold"
              />
            </div>
            <div className="sm:col-span-4">
              <button
                type="submit"
                disabled={isSavingBulk || selectedIds.length === 0}
                className="w-full h-8 px-3 rounded bg-[#011E58] hover:bg-[#003589] text-white text-xs font-black disabled:opacity-50 cursor-pointer"
              >
                {isSavingBulk
                  ? t('جاري التطبيق...', 'Applying...')
                  : t(
                      `تطبيق على المحدد (${formatLocaleNumber(selectedIds.length)})`,
                      `Apply to Selected (${formatLocaleNumber(selectedIds.length)})`
                    )}
              </button>
            </div>
          </form>
        </div>

        {/* Customers Table */}
        <div className="border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-xs text-start min-w-[760px]">
            <thead className="bg-slate-50 text-slate-700 border-b border-slate-200 font-black">
              <tr>
                <th className="p-2 w-9 text-center">
                  <input
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={toggleSelectAllFiltered}
                    aria-label={t('تحديد الكل', 'Select all')}
                    className="w-4 h-4 accent-[#011E58] cursor-pointer"
                  />
                </th>
                <th className="p-2 text-start">{t('العميل', 'Customer')}</th>
                <th className="p-2 text-start">{t('الهاتف / المجموعة', 'Phone / Group')}</th>
                <th className="p-2 text-center">{t('الحد الفعلي الحالي', 'Effective Limit')}</th>
                <th className="p-2 text-center">{t('المصدر', 'Source')}</th>
                <th className="p-2 text-start">{t('تخصيص الحد / ملاحظة', 'Custom Limit / Notes')}</th>
                <th className="p-2 text-center w-44">{t('إجراءات', 'Actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredCustomers.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-6 text-center text-slate-500 font-bold">
                    {t('لا يوجد عملاء مطابقون للبحث أو التصفية الحالية.', 'No customers match the current filter.')}
                  </td>
                </tr>
              ) : (
                filteredCustomers.map((c) => {
                  const isBusy = busyCustomerId === c.id;
                  const isCustom = c.source === 'customer_override';
                  const isSelected = selectedIds.includes(c.id);
                  return (
                    <tr key={c.id} className={isSelected ? 'bg-[#EEF3FA]/60' : 'hover:bg-slate-50/80'}>
                      <td className="p-2 text-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectCustomer(c.id)}
                          aria-label={c.name}
                          className="w-4 h-4 accent-[#011E58] cursor-pointer"
                        />
                      </td>
                      <td className="p-2">
                        <div className="font-black text-slate-900">{c.name}</div>
                        <div className="text-[10.5px] text-slate-500 font-mono">
                          {c.code || c.id}
                          {c.shopName && c.shopName !== c.name ? ` · ${c.shopName}` : ''}
                        </div>
                      </td>
                      <td className="p-2 text-slate-600">
                        <div className="font-mono" dir="ltr">
                          {c.phone || '—'}
                        </div>
                        {c.customerGroup && (
                          <div className="text-[10.5px] text-slate-500 font-bold">{c.customerGroup}</div>
                        )}
                      </td>
                      <td className="p-2 text-center awlad-tabular">
                        <span className="font-black text-[#011E58]">
                          {formatLocaleNumber(c.effectiveMinOrderAmount)} {currencyLabel}
                        </span>
                      </td>
                      <td className="p-2 text-center">
                        <span
                          className={`inline-block px-2 py-0.5 rounded text-[10.5px] font-black border ${
                            isCustom
                              ? 'bg-amber-50 text-amber-800 border-amber-300'
                              : 'bg-slate-100 text-slate-700 border-slate-200'
                          }`}
                        >
                          {isCustom ? t('حد مخصص', 'Custom') : t('حد عام', 'Global')}
                        </span>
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
                            className="w-24 h-8 px-2 rounded border border-slate-300 bg-white text-xs font-black font-mono text-start"
                          />
                          <input
                            type="text"
                            value={rowNotesDrafts[c.id] ?? ''}
                            onChange={(e) =>
                              setRowNotesDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))
                            }
                            placeholder={t('ملاحظة...', 'Note...')}
                            className="flex-1 min-w-[90px] h-8 px-2 rounded border border-slate-300 bg-white text-[11px]"
                          />
                        </div>
                      </td>
                      <td className="p-2">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleSaveCustomerOverride(c)}
                            className="h-8 px-2.5 rounded bg-[#003589] hover:bg-[#011E58] text-white text-[11px] font-black cursor-pointer disabled:opacity-50 flex items-center gap-1"
                          >
                            <Save className="w-3 h-3" />
                            <span>{t('حفظ', 'Save')}</span>
                          </button>
                          {isCustom && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleClearCustomerOverride(c)}
                              title={t('إلغاء التخصيص والعودة للحد العام', 'Clear override and use global limit')}
                              className="h-8 px-2 rounded bg-white hover:bg-red-50 border border-slate-300 hover:border-red-300 text-slate-700 hover:text-red-700 text-[11px] font-bold cursor-pointer disabled:opacity-50 flex items-center gap-1"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>{t('إلغاء', 'Reset')}</span>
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
      <div className="bg-white rounded-lg border border-slate-200 p-3 sm:p-4 shadow-xs space-y-2.5">
        <div className="flex items-center gap-2">
          <History className="w-4 h-4 text-[#011E58]" />
          <h3 className="text-sm font-black text-slate-900">
            {t('سجل تعديلات الحد الأدنى لقيمة الطلبات', 'Minimum Order Change Audit Log')}
          </h3>
        </div>
        <div className="border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-[11px] text-start min-w-[640px]">
            <thead className="bg-slate-50 text-slate-700 border-b border-slate-200 font-black">
              <tr>
                <th className="p-2 text-start">{t('النطاق', 'Scope')}</th>
                <th className="p-2 text-start">{t('الإجراء', 'Action')}</th>
                <th className="p-2 text-start">{t('العميل', 'Customer')}</th>
                <th className="p-2 text-center">{t('القيمة السابقة', 'Old Value')}</th>
                <th className="p-2 text-center">{t('القيمة الجديدة', 'New Value')}</th>
                <th className="p-2 text-start">{t('بواسطة', 'Actor')}</th>
                <th className="p-2 text-start">{t('التاريخ والوقت', 'Date / Time')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {!settings?.auditLogs || settings.auditLogs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-4 text-center text-slate-500 font-bold">
                    {t('لا توجد تعديلات مسجلة بعد.', 'No changes recorded yet.')}
                  </td>
                </tr>
              ) : (
                settings.auditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/70">
                    <td className="p-2 font-bold text-slate-700">{formatAuditScope(log.scope, isEn)}</td>
                    <td className="p-2 font-black text-slate-900">{formatAuditAction(log.action, isEn)}</td>
                    <td className="p-2 text-slate-700">{log.customerName || '—'}</td>
                    <td className="p-2 text-center font-mono awlad-tabular text-slate-600">
                      {log.oldAmount !== null && log.oldAmount !== undefined
                        ? `${formatLocaleNumber(log.oldAmount)} ${currencyLabel}`
                        : '—'}
                    </td>
                    <td className="p-2 text-center font-mono font-black awlad-tabular text-[#011E58]">
                      {log.newAmount !== null && log.newAmount !== undefined
                        ? `${formatLocaleNumber(log.newAmount)} ${currencyLabel}`
                        : t('الحد العام', 'Global')}
                    </td>
                    <td className="p-2 text-slate-700 font-bold">{log.changedByName || '—'}</td>
                    <td className="p-2 text-slate-600 awlad-tabular">{formatLocaleDateTime(log.changedAt)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
