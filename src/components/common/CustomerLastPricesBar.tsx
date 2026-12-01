import React from 'react';
import { History } from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext';
import { formatLocaleNumber } from '../../i18n/translator';
import { formatQuantity } from '../../utils/quantity';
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

export const CustomerLastPricesBar: React.FC<CustomerLastPricesBarProps> = ({
  entries,
  currencyLabel,
  loading = false,
  allowSelect = true,
  onSelectPrice,
  compact = false,
}) => {
  const { t } = usePreferences();

  return (
    <div
      data-testid="customer-last-3-prices-bar"
      className={`rounded-md border border-blue-200/80 bg-white/95 px-2 ${compact ? 'py-1' : 'py-1.5'} text-[11px]`}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 font-bold text-[#011E58]">
          <History className="w-3.5 h-3.5 text-[#003589]" />
          <span>{t('آخر 3 أسعار بيع للعميل:', 'Last 3 Selling Prices:')}</span>
        </span>

        {loading && entries.length === 0 ? (
          <span className="text-[10px] font-semibold text-slate-500">
            {t('جاري تحديث سجل الأسعار...', 'Loading price history...')}
          </span>
        ) : entries.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {entries.map((entry, idx) => (
              <button
                key={`${entry.invoiceId || entry.invoiceNumber || idx}-${entry.unitPrice}-${idx}`}
                type="button"
                disabled={!allowSelect}
                data-testid={`customer-last-price-option-${idx}`}
                onClick={() => allowSelect && onSelectPrice(entry.unitPrice, entry)}
                title={
                  allowSelect
                    ? t('انقر لتطبيق هذا السعر على الصنف الحالي', 'Click to apply this price to current item')
                    : undefined
                }
                className={`px-2 py-0.5 rounded border text-[11px] font-bold inline-flex flex-wrap items-center gap-1.5 transition-colors ${
                  allowSelect
                    ? 'bg-blue-50/70 border-[#003589]/40 hover:bg-[#003589] hover:text-white text-[#011E58] cursor-pointer group'
                    : 'bg-slate-50 border-slate-200 text-slate-700 cursor-default'
                }`}
              >
                <span className="font-mono font-black">
                  {formatLocaleNumber(entry.unitPrice)} {currencyLabel}
                </span>
                <span className="text-[10px] opacity-80 font-semibold">
                  | {t('الكمية:', 'Qty:')}{' '}
                  <span className="font-mono font-bold">
                    {entry.quantity > 0 ? formatQuantity(entry.quantity) : '—'}
                  </span>
                  {entry.unit ? ` ${t(entry.unit)}` : ''}
                </span>
                {entry.date && (
                  <span className="text-[10px] opacity-80 font-mono">
                    | {entry.date}
                  </span>
                )}
                {entry.invoiceNumber && (
                  <span className="text-[10px] font-mono font-bold text-[#003589] group-hover:text-blue-100">
                    | {entry.invoiceNumber}
                  </span>
                )}
              </button>
            ))}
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
