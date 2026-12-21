import React from 'react';
import { History } from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext';
import { formatLocaleNumber } from '../../i18n/translator';
import {
  DisplayCustomerPriceEntry,
  NO_PREVIOUS_PRICES_AR,
  NO_PREVIOUS_PRICES_EN,
} from '../../utils/customerPriceHistory';

export interface CustomerLastPricesBarProps {
  entries: DisplayCustomerPriceEntry[];
  currencyLabel: string;
  loading?: boolean;
  allowSelect?: boolean;
  onSelectPrice: (unitPrice: number, entry: DisplayCustomerPriceEntry) => void;
  compact?: boolean;
}

const formatDisplayDate = (raw?: string): string => {
  const s = String(raw || '').trim().split('T')[0];
  if (!s) return '—';
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  return s;
};

export const CustomerLastPricesBar: React.FC<CustomerLastPricesBarProps> = ({
  entries,
  currencyLabel,
  loading = false,
  allowSelect = true,
  onSelectPrice,
  compact = false,
}) => {
  const { t } = usePreferences();

  // Enforce strict ordering: lowest price first while preserving each price's own sale date, quantity, unit, and invoice number
  const sortedEntries = [...(entries || [])]
    .filter((e) => Number(e.unitPrice) > 0)
    .sort(
      (a, b) =>
        a.unitPrice - b.unitPrice ||
        String(b.date || '').localeCompare(String(a.date || '')) ||
        String(b.invoiceNumber || '').localeCompare(String(a.invoiceNumber || ''))
    )
    .slice(0, 3);

  return (
    <div
      data-testid="customer-last-3-prices-bar"
      className={`rounded-md border border-blue-200/80 bg-white/95 px-2 ${compact ? 'py-1' : 'py-1.5'} text-[11px]`}
    >
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-1 font-bold text-[#011E58]">
          <History className="w-3.5 h-3.5 text-[#003589] shrink-0" />
          <span>{t('آخر 3 أسعار بيع للعميل (من الأقل إلى الأعلى):', 'Last 3 Selling Prices (Lowest to Highest):')}</span>
        </div>

        {loading && sortedEntries.length === 0 ? (
          <span className="text-[10px] font-semibold text-slate-500">
            {t('جاري تحديث سجل الأسعار...', 'Loading price history...')}
          </span>
        ) : sortedEntries.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[360px] max-w-2xl border-collapse text-[11px]">
              <thead>
                <tr className="bg-slate-50 text-slate-700 border-b border-slate-200">
                  <th className="py-1 px-2 text-start font-black whitespace-nowrap">{t('التاريخ', 'Date')}</th>
                  <th className="py-1 px-2 text-end font-black whitespace-nowrap">{t('سعر الوحدة', 'Unit Price')}</th>
                  <th className="py-1 px-2 text-center font-black whitespace-nowrap">{t('الكمية', 'Qty')}</th>
                  <th className="py-1 px-2 text-center font-black whitespace-nowrap">{t('الوحدة', 'Unit')}</th>
                  <th className="py-1 px-2 text-start font-black whitespace-nowrap">{t('رقم الفاتورة', 'Invoice #')}</th>
                </tr>
              </thead>
              <tbody>
                {sortedEntries.map((entry, idx) => (
                  <tr
                    key={`${entry.invoiceId || idx}-${entry.date}-${entry.unitPrice}-${entry.invoiceNumber || ''}`}
                    data-testid={`customer-last-price-option-${idx}`}
                    onClick={() => allowSelect && onSelectPrice(entry.unitPrice, entry)}
                    title={
                      allowSelect
                        ? t('انقر لتطبيق هذا السعر على الصنف الحالي', 'Click to apply this price to current item')
                        : undefined
                    }
                    className={`border-b border-slate-100 last:border-b-0 ${
                      allowSelect
                        ? 'hover:bg-blue-50 cursor-pointer transition-colors'
                        : 'cursor-default'
                    }`}
                  >
                    <td className="py-1 px-2 font-mono font-semibold text-slate-700 tabular-nums whitespace-nowrap">
                      {formatDisplayDate(entry.date)}
                    </td>
                    <td className="py-1 px-2 text-end font-mono font-black text-[#011E58] tabular-nums whitespace-nowrap">
                      {formatLocaleNumber(entry.unitPrice)} {currencyLabel}
                    </td>
                    <td className="py-1 px-2 text-center font-mono font-bold text-slate-700 tabular-nums whitespace-nowrap">
                      {Number(entry.quantity) > 0 ? formatLocaleNumber(entry.quantity) : '—'}
                    </td>
                    <td className="py-1 px-2 text-center font-semibold text-slate-700 whitespace-nowrap">
                      {entry.unit || '—'}
                    </td>
                    <td className="py-1 px-2 font-mono font-semibold text-slate-700 tabular-nums whitespace-nowrap" dir="ltr">
                      {entry.invoiceNumber || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <span
            data-testid="customer-last-prices-empty"
            className="text-slate-600 font-semibold"
          >
            {t(NO_PREVIOUS_PRICES_AR, NO_PREVIOUS_PRICES_EN)}
          </span>
        )}
      </div>
    </div>
  );
};
