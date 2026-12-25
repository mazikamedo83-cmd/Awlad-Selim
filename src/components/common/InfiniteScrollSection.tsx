import React, { useRef } from 'react';
import { DEFAULT_INFINITE_BATCH_SIZE, useInfiniteSlice } from '../../hooks/useInfiniteDataList';
import { InfiniteScrollSentinel } from './InfiniteScrollSentinel';

interface InfiniteScrollSectionProps<T> {
  items: T[];
  getKey: (item: T, index: number) => string;
  batchSize?: number;
  resetKey?: string | number;
  className?: string;
  showEndMessage?: boolean;
  children: (visibleItems: T[], meta: { loadedCount: number; totalCount: number; hasMore: boolean }) => React.ReactNode;
}

/**
 * Reusable scroll container wrapper that applies automatic 30-record infinite scroll
 * to any existing table or list without changing its columns, layout, or horizontal scroll.
 */
export function InfiniteScrollSection<T>({
  items,
  getKey,
  batchSize = DEFAULT_INFINITE_BATCH_SIZE,
  resetKey,
  className = '',
  showEndMessage = true,
  children,
}: InfiniteScrollSectionProps<T>) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const { visibleItems, totalCount, loadedCount, hasMore, isLoadingMore, sentinelRef } = useInfiniteSlice({
    items,
    getKey,
    initialBatchSize: batchSize,
    batchSize,
    resetKey,
    rootRef,
  });

  return (
    <div ref={rootRef} className={className}>
      {children(visibleItems, { loadedCount, totalCount, hasMore })}
      <InfiniteScrollSentinel
        sentinelRef={sentinelRef}
        hasMore={hasMore}
        isLoadingMore={isLoadingMore}
        loadedCount={loadedCount}
        totalCount={totalCount}
        showEndMessage={showEndMessage && totalCount > batchSize}
      />
    </div>
  );
}
