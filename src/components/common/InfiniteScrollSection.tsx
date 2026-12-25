import React, { useRef } from 'react';
import { DEFAULT_INFINITE_BATCH_SIZE, useInfiniteSlice } from '../../hooks/useInfiniteDataList';
import { useServerRecordsInfiniteScroll } from '../../hooks/useServerRecordsInfiniteScroll';
import { InfiniteScrollSentinel } from './InfiniteScrollSentinel';

interface InfiniteScrollSectionProps<T> {
  items: T[];
  getKey: (item: T, index: number) => string;
  batchSize?: number;
  resetKey?: string | number;
  className?: string;
  showEndMessage?: boolean;
  /** Optional server-side progressive cursor loading via GET /api/records/:entity (offline-safe). */
  serverEntity?: string;
  serverEnabled?: boolean;
  serverSearch?: string;
  serverDateFrom?: string;
  serverDateTo?: string;
  serverSortBy?: string;
  serverSortDir?: 'asc' | 'desc';
  serverFilters?: Record<string, string | number | boolean | null | undefined>;
  children: (
    visibleItems: T[],
    meta: { loadedCount: number; totalCount: number; hasMore: boolean; sourceMode?: string }
  ) => React.ReactNode;
}

/**
 * Reusable scroll container wrapper that applies automatic 30-record infinite scroll
 * to any existing table or list without changing its columns, layout, or horizontal scroll.
 * When `serverEntity` is provided, loads progressively from GET /api/records/:entity
 * with automatic offline fallback to `items`.
 */
export function InfiniteScrollSection<T>({
  items,
  getKey,
  batchSize = DEFAULT_INFINITE_BATCH_SIZE,
  resetKey,
  className = '',
  showEndMessage = true,
  serverEntity,
  serverEnabled = true,
  serverSearch = '',
  serverDateFrom,
  serverDateTo,
  serverSortBy,
  serverSortDir,
  serverFilters,
  children,
}: InfiniteScrollSectionProps<T>) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const useServer = Boolean(serverEntity && serverEnabled);

  const serverScroll = useServerRecordsInfiniteScroll<T>({
    entity: serverEntity,
    enabled: useServer,
    localItems: items,
    getKey,
    search: serverSearch,
    dateFrom: serverDateFrom,
    dateTo: serverDateTo,
    sortBy: serverSortBy,
    sortDir: serverSortDir,
    filters: serverFilters,
    pageSize: batchSize,
    rootRef,
  });

  const usingServer =
    useServer && (serverScroll.sourceMode === 'server' || serverScroll.sourceMode === 'hybrid');

  const slice = useInfiniteSlice({
    items,
    getKey,
    initialBatchSize: batchSize,
    batchSize,
    resetKey,
    rootRef,
    enabled: !usingServer,
  });

  const visibleItems = usingServer ? serverScroll.items : slice.visibleItems;
  const totalCount = usingServer
    ? typeof serverScroll.totalCount === 'number'
      ? serverScroll.totalCount
      : serverScroll.items.length
    : slice.totalCount;
  const loadedCount = usingServer ? serverScroll.items.length : slice.loadedCount;
  const hasMore = usingServer ? serverScroll.hasMore : slice.hasMore;
  const isLoadingMore = usingServer
    ? serverScroll.isLoadingMore || serverScroll.isInitialLoading
    : slice.isLoadingMore;
  const sentinelRef = usingServer ? serverScroll.sentinelRef : slice.sentinelRef;

  return (
    <div ref={rootRef} className={className}>
      {children(visibleItems, {
        loadedCount,
        totalCount,
        hasMore,
        sourceMode: useServer ? serverScroll.sourceMode : 'local_slice',
      })}
      <InfiniteScrollSentinel
        sentinelRef={sentinelRef}
        hasMore={hasMore}
        isLoadingMore={isLoadingMore}
        error={usingServer ? serverScroll.error : null}
        onRetry={usingServer ? serverScroll.retry : undefined}
        loadedCount={loadedCount}
        totalCount={totalCount}
        showEndMessage={showEndMessage && (totalCount > batchSize || usingServer)}
      />
    </div>
  );
}
