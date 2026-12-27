import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, CheckCircle2, Clock, RefreshCw, RotateCcw, WifiOff } from 'lucide-react';
import { useData } from '../../context/DataContext';
import { usePreferences } from '../../context/PreferencesContext';
import type { AutoSyncDisplayState } from '../../services/autoSyncPolicy';

interface SyncStatusIndicatorProps {
  variant?: 'dark' | 'light' | 'compact';
  className?: string;
}

interface StateVisual {
  labelAr: string;
  labelEn: string;
  shortAr: string;
  shortEn: string;
  icon: React.ElementType;
  dotClass: string;
  darkClass: string;
  lightClass: string;
  compactClass: string;
  popoverAccent: string;
  spin?: boolean;
}

const STATE_VISUALS: Record<AutoSyncDisplayState, StateVisual> = {
  syncing: {
    labelAr: 'متصل وجارٍ المزامنة',
    labelEn: 'Connected & Syncing',
    shortAr: 'جارٍ المزامنة',
    shortEn: 'Syncing',
    icon: RefreshCw,
    dotClass: 'bg-sky-400',
    darkClass: 'bg-sky-500/20 border-sky-300/40 text-sky-50 hover:bg-sky-500/30',
    lightClass: 'bg-sky-50 border-sky-200 text-sky-800 hover:bg-sky-100',
    compactClass: 'bg-sky-500/25 border-sky-300/45 text-white hover:bg-sky-500/35',
    popoverAccent: 'text-sky-600 dark:text-sky-300 bg-sky-50 dark:bg-sky-500/15 border-sky-200 dark:border-sky-500/30',
    spin: true,
  },
  synced: {
    labelAr: 'تمت المزامنة بنجاح',
    labelEn: 'Synced Successfully',
    shortAr: 'متزامن',
    shortEn: 'Synced',
    icon: CheckCircle2,
    dotClass: 'bg-emerald-400',
    darkClass: 'bg-emerald-500/20 border-emerald-300/35 text-emerald-50 hover:bg-emerald-500/30',
    lightClass: 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100',
    compactClass: 'bg-emerald-500/25 border-emerald-300/40 text-white hover:bg-emerald-500/35',
    popoverAccent:
      'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-500/15 border-emerald-200 dark:border-emerald-500/30',
  },
  offline: {
    labelAr: 'لا يوجد اتصال بالإنترنت',
    labelEn: 'No Internet Connection',
    shortAr: 'غير متصل',
    shortEn: 'Offline',
    icon: WifiOff,
    dotClass: 'bg-slate-400',
    darkClass: 'bg-slate-500/30 border-slate-300/40 text-slate-100 hover:bg-slate-500/40',
    lightClass: 'bg-slate-100 border-slate-300 text-slate-700 hover:bg-slate-200',
    compactClass: 'bg-slate-900/35 border-white/35 text-slate-100 hover:bg-slate-900/50',
    popoverAccent:
      'text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-500/20 border-slate-300 dark:border-slate-500/30',
  },
  pending: {
    labelAr: 'توجد تغييرات تنتظر المزامنة',
    labelEn: 'Pending Changes Waiting to Sync',
    shortAr: 'قيد الانتظار',
    shortEn: 'Pending',
    icon: Clock,
    dotClass: 'bg-amber-400',
    darkClass: 'bg-amber-500/25 border-amber-300/45 text-amber-50 hover:bg-amber-500/35',
    lightClass: 'bg-amber-50 border-amber-300 text-amber-800 hover:bg-amber-100',
    compactClass: 'bg-amber-500/30 border-amber-300/50 text-white hover:bg-amber-500/40',
    popoverAccent:
      'text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-500/15 border-amber-200 dark:border-amber-500/30',
  },
  failed: {
    labelAr: 'فشلت المزامنة وسيتم إعادة المحاولة',
    labelEn: 'Sync Failed — Will Retry',
    shortAr: 'إعادة المحاولة',
    shortEn: 'Retrying',
    icon: AlertCircle,
    dotClass: 'bg-rose-400',
    darkClass: 'bg-rose-500/25 border-rose-300/50 text-rose-50 hover:bg-rose-500/35',
    lightClass: 'bg-rose-50 border-rose-300 text-rose-800 hover:bg-rose-100',
    compactClass: 'bg-rose-500/35 border-rose-300/55 text-white hover:bg-rose-500/45',
    popoverAccent:
      'text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-500/15 border-rose-200 dark:border-rose-500/30',
  },
};

function formatSyncTimestamp(iso: string | null | undefined, fallbackText: string, language: string): string {
  if (iso) {
    const parsed = new Date(iso);
    if (!Number.isNaN(parsed.getTime())) {
      try {
        return new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'ar-EG', {
          day: '2-digit',
          month: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }).format(parsed);
      } catch {
        return parsed.toLocaleTimeString();
      }
    }
  }
  return fallbackText;
}

export const SyncStatusIndicator: React.FC<SyncStatusIndicatorProps> = ({
  variant = 'dark',
  className = '',
}) => {
  const {
    autoSyncState,
    lastSuccessfulSyncAt,
    lastAutoSyncError,
    pendingGeneralSyncCount,
    lastSyncTime,
    retryFailedOutboxOps,
  } = useData();
  const { t, dir, language } = usePreferences();

  const [isOpen, setIsOpen] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);
  const [popoverCoords, setPopoverCoords] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const visual = STATE_VISUALS[autoSyncState] || STATE_VISUALS.synced;
  const Icon = visual.icon;
  const label = t(visual.labelAr, visual.labelEn);
  const shortLabel = t(visual.shortAr, visual.shortEn);
  const formattedLastSync = formatSyncTimestamp(
    lastSuccessfulSyncAt,
    lastSyncTime || t('لم تتم بعد', 'Not yet'),
    language
  );

  const updatePosition = () => {
    if (!buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    const popoverWidth = 288;
    const margin = 12;
    const top = Math.min(window.innerHeight - 220, rect.bottom + 8);
    let left = dir === 'rtl' ? rect.left : rect.right - popoverWidth;
    left = Math.max(margin, Math.min(window.innerWidth - popoverWidth - margin, left));
    setPopoverCoords({ top, left });
  };

  useEffect(() => {
    if (!isOpen) return;
    updatePosition();

    const handleOutsideClick = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        buttonRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      setIsOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };
    const handleResize = () => updatePosition();

    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);
    window.addEventListener('scroll', handleResize, true);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('scroll', handleResize, true);
    };
  }, [isOpen, dir]);

  const handleRetry = async () => {
    if (isRetrying) return;
    setIsRetrying(true);
    try {
      await retryFailedOutboxOps();
    } finally {
      setIsRetrying(false);
    }
  };

  const variantClasses =
    variant === 'light'
      ? visual.lightClass
      : variant === 'compact'
      ? visual.compactClass
      : visual.darkClass;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-testid="sync-status-indicator"
        data-sync-state={autoSyncState}
        aria-live="polite"
        aria-expanded={isOpen}
        aria-label={`${label}${lastSuccessfulSyncAt ? ` · ${formattedLastSync}` : ''}`}
        title={`${label} · ${t('آخر مزامنة', 'Last sync')}: ${formattedLastSync}`}
        onClick={() => setIsOpen((prev) => !prev)}
        className={`inline-flex items-center justify-center gap-1.5 rounded-md border text-[11px] font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
          variant === 'compact' ? 'min-h-[30px] px-1.5 sm:px-2' : 'min-h-[30px] px-2 py-1'
        } ${variantClasses} ${className}`}
      >
        <span className="relative flex h-2 w-2 shrink-0" aria-hidden="true">
          {autoSyncState === 'syncing' && (
            <span className={`absolute inline-flex h-full w-full rounded-full opacity-75 animate-ping ${visual.dotClass}`} />
          )}
          <span className={`relative inline-flex rounded-full h-2 w-2 ${visual.dotClass}`} />
        </span>
        <Icon className={`w-3.5 h-3.5 shrink-0 ${visual.spin ? 'animate-spin' : ''}`} />
        <span className={variant === 'compact' ? 'hidden sm:inline' : 'hidden xl:inline'}>
          {shortLabel}
        </span>
        {autoSyncState === 'pending' && pendingGeneralSyncCount > 0 && (
          <span className="px-1 py-0 rounded bg-amber-900/30 dark:bg-amber-950/60 text-[10px] font-mono tabular-nums leading-tight">
            {pendingGeneralSyncCount}
          </span>
        )}
      </button>

      {isOpen &&
        popoverCoords &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            dir={dir}
            role="status"
            aria-live="polite"
            data-testid="sync-status-popover"
            style={{ top: `${popoverCoords.top}px`, left: `${popoverCoords.left}px` }}
            className="fixed z-[120] w-72 rounded-xl bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] shadow-2xl p-3 text-start text-slate-800 dark:text-[#DCE6F5]"
          >
            <div className={`flex items-start gap-2 rounded-lg border p-2 ${visual.popoverAccent}`}>
              <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${visual.spin ? 'animate-spin' : ''}`} />
              <div className="min-w-0">
                <p className="text-xs font-black leading-snug">{label}</p>
                <p className="text-[10px] opacity-85 mt-0.5">
                  {t('الإرسال والاستلام يتمان يدويًا فقط من شاشة الإرسال والاستلام', 'Send and receive are manual only from the Send & Receive screen')}
                </p>
              </div>
            </div>

            <div className="mt-2.5 space-y-1.5 text-[11px]">
              <div className="flex items-center justify-between gap-2 text-slate-600 dark:text-[#A9BCD9]">
                <span className="font-semibold">{t('آخر مزامنة ناجحة', 'Last successful sync')}</span>
                <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-white">
                  {formattedLastSync}
                </span>
              </div>

              {pendingGeneralSyncCount > 0 && (
                <div className="flex items-center justify-between gap-2 text-amber-700 dark:text-amber-300">
                  <span className="font-semibold">{t('تغييرات تنتظر المزامنة', 'Pending changes')}</span>
                  <span className="font-mono tabular-nums font-black">{pendingGeneralSyncCount}</span>
                </div>
              )}

              {autoSyncState === 'failed' && lastAutoSyncError && (
                <p className="text-[10px] text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/25 rounded-md px-2 py-1 leading-relaxed break-words">
                  {t(lastAutoSyncError)}
                </p>
              )}

              <p className="text-[10px] text-slate-500 dark:text-[#8CA4C8] leading-relaxed pt-1 border-t border-slate-100 dark:border-[#1B2F52]">
                {t(
                  'ملاحظة: إعادة المحاولة تعالج العمليات التقنية المسموح بها فقط؛ وتبقى العمليات المالية والمخزنية والدفعات يدوية بالكامل من شاشة الإرسال والاستلام.',
                  'Note: Retry processes allowed technical sync operations only; financial, stock, and dispatch batch operations remain strictly manual in Send & Receive.'
                )}
              </p>
            </div>

            {(autoSyncState === 'failed' || autoSyncState === 'pending') && (
              <button
                type="button"
                disabled={isRetrying}
                onClick={() => void handleRetry()}
                className="mt-2.5 w-full min-h-[32px] px-3 py-1.5 rounded-lg bg-[#0B3C91] hover:bg-[#082F7A] text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
              >
                <RotateCcw className={`w-3.5 h-3.5 ${isRetrying ? 'animate-spin' : ''}`} />
                <span>{t('إعادة محاولة المزامنة التقنية', 'Retry technical sync')}</span>
              </button>
            )}
          </div>,
          document.body
        )}
    </>
  );
};
