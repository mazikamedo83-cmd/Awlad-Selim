import React from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext';

interface InfiniteScrollSentinelProps {
  sentinelRef: React.RefObject<HTMLDivElement | null>;
  hasMore: boolean;
  isLoadingMore?: boolean;
  error?: string | null;
  onRetry?: () => void;
  loadedCount?: number;
  totalCount?: number;
  showEndMessage?: boolean;
  className?: string;
}

/**
 * Quiet bottom sentinel for automatic infinite scroll lists.
 * Contains NO manual pagination controls and NO manual "Load More" buttons.
 * Renders a subtle spinner while fetching the next batch, an end-of-records notice
 * once all records are loaded, and an inline retry only on error.
 */
export const InfiniteScrollSentinel: React.FC<InfiniteScrollSentinelProps> = ({
  sentinelRef,
  hasMore,
  isLoadingMore = false,
  error = null,
  onRetry,
  loadedCount,
  totalCount,
  showEndMessage = false,
  className = '',
}) => {
  const { t } = usePreferences();
  const isEndReached =
    !hasMore &&
    !isLoadingMore &&
    !error &&
    showEndMessage &&
    typeof loadedCount === 'number' &&
    loadedCount > 0;

  return (
    <div
      ref={sentinelRef}
      data-testid="infinite-scroll-sentinel"
      aria-live="polite"
      className={`w-full flex items-center justify-center ${
        isLoadingMore || error || isEndReached ? 'py-2.5' : hasMore ? 'h-2' : 'h-px'
      } ${className}`}
    >
      {error ? (
        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-[11px] font-bold">
          <span>{error}</span>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white text-[10.5px] font-black cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>{t('إعادة المحاولة', 'Retry')}</span>
            </button>
          )}
        </div>
      ) : isLoadingMore ? (
        <div className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-500 dark:text-[#95ACCE]">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--tejarty-royal-700)] dark:text-[#60A5FA]" />
          <span>{t('جاري تحميل المزيد...', 'Loading more...')}</span>
        </div>
      ) : isEndReached ? (
        <div
          data-testid="infinite-scroll-end"
          className="text-[10.5px] font-bold text-slate-400 dark:text-[#7D95B8]"
        >
          {typeof totalCount === 'number' && totalCount > 0
            ? t(`تم عرض جميع السجلات (${totalCount})`, `All records loaded (${totalCount})`)
            : t('تم عرض جميع السجلات', 'All records loaded')}
        </div>
      ) : null}
    </div>
  );
};
