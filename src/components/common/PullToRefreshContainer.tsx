import React, { useCallback, useRef, useState } from 'react';
import { AlertCircle, Loader2, RefreshCw } from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext';

interface PullToRefreshContainerProps {
  onRefresh: () => Promise<{ ok: boolean; error?: string }>;
  isRefreshing?: boolean;
  className?: string;
  children: React.ReactNode;
}

const PULL_THRESHOLD_PX = 52;
const MAX_PULL_PX = 80;

/**
 * حاوية السحب للأسفل لتحديث بيانات الشاشة الحالية فقط (قراءة وتحديث العرض بدون مزامنة إرسال أو استلام تلقائية).
 */
export const PullToRefreshContainer: React.FC<PullToRefreshContainerProps> = ({
  onRefresh,
  isRefreshing = false,
  className = '',
  children,
}) => {
  const { t } = usePreferences();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const startYRef = useRef<number | null>(null);
  const trackingPullRef = useRef(false);
  const inFlightRef = useRef(false);

  const [pullDistance, setPullDistance] = useState(0);
  const [localRefreshing, setLocalRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const busy = localRefreshing || isRefreshing;

  const runRefresh = useCallback(async () => {
    if (inFlightRef.current || isRefreshing) return;
    inFlightRef.current = true;
    setLocalRefreshing(true);
    setRefreshError(null);
    try {
      const result = await onRefresh();
      if (result && result.ok === false) {
        setRefreshError(
          result.error ||
            t('تعذر تحديث بيانات الشاشة الحالية.', 'Failed to refresh current screen data.')
        );
      }
    } catch (err: any) {
      setRefreshError(
        err?.message ||
          t('تعذر تحديث بيانات الشاشة الحالية.', 'Failed to refresh current screen data.')
      );
    } finally {
      inFlightRef.current = false;
      setLocalRefreshing(false);
      setPullDistance(0);
    }
  }, [isRefreshing, onRefresh, t]);

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (busy || e.touches.length !== 1) return;
    const container = scrollContainerRef.current;
    if (!container || container.scrollTop > 1) {
      startYRef.current = null;
      trackingPullRef.current = false;
      return;
    }
    startYRef.current = e.touches[0].clientY;
    trackingPullRef.current = true;
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!trackingPullRef.current || startYRef.current === null || busy || e.touches.length !== 1) {
      return;
    }
    const container = scrollContainerRef.current;
    if (container && container.scrollTop > 1) {
      trackingPullRef.current = false;
      setPullDistance(0);
      return;
    }
    const delta = e.touches[0].clientY - startYRef.current;
    if (delta <= 0) {
      setPullDistance(0);
      return;
    }
    const damped = Math.min(MAX_PULL_PX, Math.round(delta * 0.55));
    setPullDistance(damped);
  };

  const handleTouchEnd = () => {
    if (!trackingPullRef.current) return;
    trackingPullRef.current = false;
    startYRef.current = null;
    if (pullDistance >= PULL_THRESHOLD_PX && !busy) {
      void runRefresh();
    } else {
      setPullDistance(0);
    }
  };

  const showIndicator = busy || pullDistance > 12;
  const readyToRelease = pullDistance >= PULL_THRESHOLD_PX;

  return (
    <main
      ref={scrollContainerRef}
      data-testid="pull-to-refresh-container"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      className={className}
    >
      {/* Circular Pull-to-Refresh Loader */}
      <div
        aria-live="polite"
        data-testid="pull-to-refresh-indicator"
        className={`flex items-center justify-center overflow-hidden transition-all duration-200 no-print ${
          showIndicator ? 'max-h-14 py-1.5 opacity-100' : 'max-h-0 py-0 opacity-0 pointer-events-none'
        }`}
      >
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E] shadow-sm text-xs font-black text-[#003589] dark:text-[#85B8FF]">
          {busy ? (
            <Loader2 className="w-4 h-4 animate-spin text-[#003589] dark:text-[#60A5FA]" />
          ) : (
            <RefreshCw
              className={`w-4 h-4 transition-transform duration-150 ${
                readyToRelease ? 'rotate-180 text-[#003589] dark:text-[#60A5FA]' : 'text-slate-500 dark:text-[#97AECE]'
              }`}
            />
          )}
          <span>
            {busy
              ? t('جاري التحديث...', 'Refreshing...')
              : readyToRelease
              ? t('اترك للتحديث', 'Release to refresh')
              : t('اسحب للتحديث', 'Pull to refresh')}
          </span>
        </div>
      </div>

      {/* Non-destructive Inline Refresh Error + Retry Button */}
      {refreshError && (
        <div
          role="alert"
          data-testid="pull-to-refresh-error"
          className="px-2.5 py-1.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-500/35 text-xs font-bold text-red-800 dark:text-red-200 flex items-center justify-between gap-2 no-print"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
            <span className="truncate">{t(refreshError)}</span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runRefresh()}
            className="px-2.5 py-1 rounded-md bg-red-600 hover:bg-red-700 text-white text-[11px] font-black shrink-0 disabled:opacity-50 cursor-pointer"
          >
            {t('إعادة المحاولة', 'Retry')}
          </button>
        </div>
      )}

      {children}
    </main>
  );
};
