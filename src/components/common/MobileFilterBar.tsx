import React, { useEffect } from 'react';
import { SlidersHorizontal, X, RotateCcw } from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext';

export interface MobileFilterChip {
  key: string;
  label: string;
  active?: boolean;
  count?: number;
  onClick: () => void;
  testId?: string;
}

interface MobileFilterBarProps {
  /** Quick single-line filter chips displayed in a touch-scrollable horizontal RTL strip. */
  chips?: MobileFilterChip[];
  /** Optional custom inline filter controls (compact selects, inputs, chips). */
  children?: React.ReactNode;
  /** Optional handler to open a bottom sheet/dialog for complex filters. */
  onOpenSheet?: () => void;
  /** Number of active complex filters currently applied inside the sheet. */
  activeSheetCount?: number;
  sheetButtonLabel?: string;
  className?: string;
  testId?: string;
}

/**
 * Unified single-row RTL touch-scrollable horizontal filter strip for mobile screens.
 * - Zero wrapping into multiple vertical rows
 * - Hidden scrollbar with smooth touch drag (`touch-pan-x`)
 * - Compact vertical footprint
 * - Clear active state & optional complex-filter bottom-sheet trigger
 */
export const MobileFilterBar: React.FC<MobileFilterBarProps> = ({
  chips,
  children,
  onOpenSheet,
  activeSheetCount = 0,
  sheetButtonLabel,
  className = '',
  testId = 'mobile-filter-bar',
}) => {
  const { t, dir } = usePreferences();

  return (
    <div
      dir={dir}
      data-testid={testId}
      className={`tejarty-mobile-filter-strip flex flex-nowrap items-center gap-1.5 overflow-x-auto no-scrollbar touch-pan-x py-0.5 pe-2 ${className}`}
    >
      {onOpenSheet && (
        <button
          type="button"
          onClick={onOpenSheet}
          data-testid={`${testId}-sheet-btn`}
          className={`h-8 px-2.5 rounded-lg border text-[11px] font-black inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
            activeSheetCount > 0
              ? 'bg-[var(--tejarty-royal-700)] text-white border-[var(--tejarty-royal-700)] dark:bg-[#1659C8] dark:border-[#60A5FA]/50'
              : 'bg-white dark:bg-[#10203D] text-[var(--tejarty-navy-900)] dark:text-[#DCE6F5] border-slate-300 dark:border-[#2A436E]'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
          <span>{sheetButtonLabel ?? t('تصفية', 'Filter')}</span>
          {activeSheetCount > 0 && (
            <span className="min-w-[16px] h-4 px-1 rounded bg-white/20 text-[10px] font-mono tabular-nums inline-flex items-center justify-center">
              {activeSheetCount}
            </span>
          )}
        </button>
      )}

      {chips?.map((chip) => {
        const isActive = Boolean(chip.active);
        return (
          <button
            key={chip.key}
            type="button"
            data-testid={chip.testId}
            aria-pressed={isActive}
            onClick={chip.onClick}
            className={`h-8 px-3 rounded-lg border text-[11px] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              isActive
                ? 'bg-[var(--tejarty-royal-700)] text-white border-[var(--tejarty-royal-700)] font-black dark:bg-[#1659C8] dark:border-[#60A5FA]/50 shadow-2xs'
                : 'bg-white dark:bg-[#10203D] text-slate-700 dark:text-[#DCE6F5] border-slate-300 dark:border-[#2A436E] font-bold hover:bg-[#EEF3FA] dark:hover:bg-[#1A3461]'
            }`}
          >
            <span>{chip.label}</span>
            {typeof chip.count === 'number' && (
              <span
                className={`text-[10px] font-mono tabular-nums ${
                  isActive ? 'text-blue-100' : 'text-slate-500 dark:text-[#95ACCE]'
                }`}
              >
                ({chip.count})
              </span>
            )}
          </button>
        );
      })}

      {children}
    </div>
  );
};

interface MobileFilterSheetProps {
  isOpen: boolean;
  title?: string;
  onClose: () => void;
  onApply?: () => void;
  onReset?: () => void;
  applyLabel?: string;
  resetLabel?: string;
  children: React.ReactNode;
}

/**
 * Clean mobile bottom sheet (centered dialog on larger screens) for complex filters
 * such as date ranges, customer, supplier, product, warehouse, status, and type.
 */
export const MobileFilterSheet: React.FC<MobileFilterSheetProps> = ({
  isOpen,
  title,
  onClose,
  onApply,
  onReset,
  applyLabel,
  resetLabel,
  children,
}) => {
  const { t, dir } = usePreferences();

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      dir={dir}
      role="dialog"
      aria-modal="true"
      aria-label={title ?? t('تصفية النتائج', 'Filter Results')}
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-lg max-h-[86dvh] bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-3.5 py-2.5 border-b border-slate-200 dark:border-[#21375C] flex items-center justify-between gap-2 bg-slate-50 dark:bg-[#132544]">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-[var(--tejarty-royal-700)] dark:text-[#85B8FF]" />
            <h3 className="text-xs sm:text-sm font-black text-[var(--tejarty-navy-900)] dark:text-[#F3F7FC]">
              {title ?? t('تصفية متقدمة', 'Advanced Filters')}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('إغلاق', 'Close')}
            className="w-7 h-7 rounded-lg bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#2A436E] flex items-center justify-center text-slate-600 dark:text-[#DCE6F5] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">{children}</div>

        <div className="shrink-0 px-3.5 py-2.5 border-t border-slate-200 dark:border-[#21375C] bg-slate-50 dark:bg-[#132544] pb-safe flex items-center gap-2">
          {onReset && (
            <button
              type="button"
              onClick={onReset}
              className="h-9 px-3 rounded-lg border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] hover:bg-rose-50 dark:hover:bg-rose-950/40 text-slate-700 dark:text-[#DCE6F5] hover:text-rose-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{resetLabel ?? t('إعادة تعيين', 'Reset')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              onApply?.();
              onClose();
            }}
            className="flex-1 h-9 px-4 rounded-lg bg-[var(--tejarty-royal-700)] hover:bg-[var(--tejarty-navy-900)] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] text-white text-xs font-black cursor-pointer"
          >
            {applyLabel ?? t('تطبيق الفلاتر', 'Apply Filters')}
          </button>
        </div>
      </div>
    </div>
  );
};
