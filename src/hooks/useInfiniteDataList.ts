import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/** Global standard batch size for automatic infinite scroll across TEJARTY STORE. */
export const DEFAULT_INFINITE_BATCH_SIZE = 30;

/**
 * Pure helper: merges incoming items into existing items while removing duplicates
 * by a stable string key and preserving insertion order.
 */
export function mergeUniqueByKey<T>(
  existing: T[],
  incoming: T[],
  getKey: (item: T, index: number) => string
): T[] {
  if (incoming.length === 0) return existing;
  const seen = new Set<string>();
  const out: T[] = [];
  for (let i = 0; i < existing.length; i += 1) {
    const item = existing[i];
    const k = getKey(item, i);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(item);
    }
  }
  for (let j = 0; j < incoming.length; j += 1) {
    const item = incoming[j];
    const k = getKey(item, existing.length + j);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(item);
    }
  }
  return out;
}

/**
 * Pure helper: computes whether more items remain based on explicit server metadata
 * or batch length comparison.
 */
export function computeHasMore(params: {
  loadedCount: number;
  totalCount?: number;
  batchLength?: number;
  batchSize?: number;
  explicitHasMore?: boolean;
}): boolean {
  if (typeof params.explicitHasMore === 'boolean') return params.explicitHasMore;
  if (typeof params.totalCount === 'number' && Number.isFinite(params.totalCount)) {
    return params.loadedCount < params.totalCount;
  }
  if (
    typeof params.batchLength === 'number' &&
    typeof params.batchSize === 'number' &&
    params.batchSize > 0
  ) {
    return params.batchLength >= params.batchSize;
  }
  return false;
}

export interface UseInfiniteSliceOptions<T> {
  items: T[];
  getKey?: (item: T, index: number) => string;
  initialBatchSize?: number;
  batchSize?: number;
  /** Change this value (e.g. search/filter/sort signature) to reset the visible window. */
  resetKey?: string | number;
  /** Optional scroll container ref (otherwise observes against viewport). */
  rootRef?: React.RefObject<HTMLElement | null>;
  /** Distance before bottom to automatically trigger loading the next batch. */
  rootMargin?: string;
  enabled?: boolean;
}

export interface UseInfiniteSliceResult<T> {
  visibleItems: T[];
  totalCount: number;
  loadedCount: number;
  hasMore: boolean;
  isLoadingMore: boolean;
  loadNextBatch: () => void;
  reset: () => void;
  sentinelRef: React.RefObject<HTMLDivElement | null>;
}

/**
 * Automatic client-side infinite scroll hook with internal batching,
 * stable-key deduplication, reset on filter/search/sort changes,
 * and automatic IntersectionObserver prefetch.
 */
export function useInfiniteSlice<T>({
  items,
  getKey,
  initialBatchSize = DEFAULT_INFINITE_BATCH_SIZE,
  batchSize = DEFAULT_INFINITE_BATCH_SIZE,
  resetKey,
  rootRef,
  rootMargin = '320px 0px',
  enabled = true,
}: UseInfiniteSliceOptions<T>): UseInfiniteSliceResult<T> {
  const safeInitial = Math.max(10, initialBatchSize);
  const safeBatch = Math.max(10, batchSize);
  const [visibleLimit, setVisibleLimit] = useState<number>(safeInitial);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const lastResetKeyRef = useRef<string | number | undefined>(resetKey);
  const loadingLockRef = useRef(false);

  // Deduplicate source list cleanly when a stable key selector is supplied.
  const deduplicatedItems = useMemo(() => {
    if (!getKey) return items;
    return mergeUniqueByKey([], items, getKey);
  }, [items, getKey]);

  // Reset only when search/filter/sort key changes — NOT when rows are added/edited/deleted.
  useEffect(() => {
    if (lastResetKeyRef.current !== resetKey) {
      lastResetKeyRef.current = resetKey;
      setVisibleLimit(safeInitial);
      setIsLoadingMore(false);
      loadingLockRef.current = false;
    }
  }, [resetKey, safeInitial]);

  const totalCount = deduplicatedItems.length;
  const visibleItems = useMemo(() => {
    if (!enabled) return deduplicatedItems;
    if (totalCount <= visibleLimit) return deduplicatedItems;
    return deduplicatedItems.slice(0, visibleLimit);
  }, [enabled, deduplicatedItems, totalCount, visibleLimit]);

  const hasMore = enabled && visibleItems.length < totalCount;

  const loadNextBatch = useCallback(() => {
    if (!enabled || !hasMore || loadingLockRef.current) return;
    loadingLockRef.current = true;
    setIsLoadingMore(true);
    // Use microtask/frame scheduling so UI stays snappy and scroll position is preserved.
    const commit = () => {
      setVisibleLimit((prev) => Math.min(totalCount, prev + safeBatch));
      setIsLoadingMore(false);
      loadingLockRef.current = false;
    };
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(commit);
    } else {
      commit();
    }
  }, [enabled, hasMore, safeBatch, totalCount]);

  const reset = useCallback(() => {
    setVisibleLimit(safeInitial);
    setIsLoadingMore(false);
    loadingLockRef.current = false;
  }, [safeInitial]);

  useEffect(() => {
    if (!enabled || !hasMore) return;
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;

    const rootEl = rootRef?.current || null;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          loadNextBatch();
        }
      },
      {
        root: rootEl,
        rootMargin,
        threshold: 0,
      }
    );

    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [enabled, hasMore, loadNextBatch, rootRef, rootMargin, visibleItems.length]);

  // Fallback scroll listener for containers where IntersectionObserver may be delayed on WebViews.
  useEffect(() => {
    if (!enabled || !hasMore) return;
    const target = rootRef?.current;
    if (!target) return;

    const onScroll = () => {
      if (loadingLockRef.current) return;
      const remaining = target.scrollHeight - target.scrollTop - target.clientHeight;
      if (remaining < 320) {
        loadNextBatch();
      }
    };

    target.addEventListener('scroll', onScroll, { passive: true });
    return () => target.removeEventListener('scroll', onScroll);
  }, [enabled, hasMore, loadNextBatch, rootRef]);

  return {
    visibleItems,
    totalCount,
    loadedCount: visibleItems.length,
    hasMore,
    isLoadingMore,
    loadNextBatch,
    reset,
    sentinelRef,
  };
}

export interface ServerBatchResult<T> {
  items: T[];
  totalCount?: number;
  hasMore?: boolean;
  nextCursor?: string | null;
}

export interface UseInfiniteServerListOptions<T> {
  /** Async fetcher receiving 1-based page number, optional cursor, and AbortSignal. */
  fetchPage: (params: {
    page: number;
    pageSize: number;
    cursor: string | null;
    signal: AbortSignal;
  }) => Promise<ServerBatchResult<T>>;
  getKey: (item: T, index: number) => string;
  pageSize?: number;
  /** Change this value to reset and re-fetch page 1 (cancelling stale requests). */
  filterKey: string;
  rootRef?: React.RefObject<HTMLElement | null>;
  rootMargin?: string;
  enabled?: boolean;
}

export interface UseInfiniteServerListResult<T> {
  items: T[];
  totalCount: number | undefined;
  hasMore: boolean;
  isInitialLoading: boolean;
  isLoadingMore: boolean;
  error: string | null;
  loadMore: () => void;
  retry: () => void;
  reload: () => void;
  reset: () => void;
  sentinelRef: React.RefObject<HTMLDivElement | null>;
}

/**
 * Automatic server-side infinite scroll hook with:
 * - Default batch size of 30 records (cursor-based or page-based)
 * - Single in-flight request lock (no duplicate fetches)
 * - Request sequence token + AbortController (prevents stale filter race conditions)
 * - Deduplication across pages via stable key
 * - Preserves already-loaded items while appending next batch
 * - Inline retry only on real error
 */
export function useInfiniteServerList<T>({
  fetchPage,
  getKey,
  pageSize = DEFAULT_INFINITE_BATCH_SIZE,
  filterKey,
  rootRef,
  rootMargin = '360px 0px',
  enabled = true,
}: UseInfiniteServerListOptions<T>): UseInfiniteServerListResult<T> {
  const [items, setItems] = useState<T[]>([]);
  const [totalCount, setTotalCount] = useState<number | undefined>(undefined);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [isInitialLoading, setIsInitialLoading] = useState<boolean>(false);
  const [isLoadingMore, setIsLoadingMore] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const pageRef = useRef<number>(1);
  const cursorRef = useRef<string | null>(null);
  const seqRef = useRef<number>(0);
  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef<boolean>(false);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const fetchPageRef = useRef(fetchPage);
  const getKeyRef = useRef(getKey);

  fetchPageRef.current = fetchPage;
  getKeyRef.current = getKey;

  const runFetch = useCallback(
    async (mode: 'reset' | 'append') => {
      if (!enabled) return;
      if (mode === 'append' && (inFlightRef.current || !hasMore)) return;

      if (mode === 'reset') {
        abortRef.current?.abort();
        pageRef.current = 1;
        cursorRef.current = null;
        setError(null);
        setIsInitialLoading(true);
        setIsLoadingMore(false);
      } else {
        setError(null);
        setIsLoadingMore(true);
      }

      const controller = new AbortController();
      abortRef.current = controller;
      const mySeq = ++seqRef.current;
      inFlightRef.current = true;
      const targetPage = mode === 'reset' ? 1 : pageRef.current + 1;
      const targetCursor = mode === 'reset' ? null : cursorRef.current;

      try {
        const res = await fetchPageRef.current({
          page: targetPage,
          pageSize,
          cursor: targetCursor,
          signal: controller.signal,
        });
        if (mySeq !== seqRef.current || controller.signal.aborted) return;

        const incoming = Array.isArray(res.items) ? res.items : [];
        setItems((prev) =>
          mode === 'reset'
            ? mergeUniqueByKey([], incoming, getKeyRef.current)
            : mergeUniqueByKey(prev, incoming, getKeyRef.current)
        );
        if (typeof res.totalCount === 'number' && Number.isFinite(res.totalCount)) {
          setTotalCount(res.totalCount);
        } else if (mode === 'reset') {
          setTotalCount(incoming.length);
        }
        pageRef.current = targetPage;
        cursorRef.current = res.nextCursor ?? null;

        const nextHasMore = computeHasMore({
          loadedCount:
            mode === 'reset' ? incoming.length : targetPage * pageSize,
          totalCount: res.totalCount,
          batchLength: incoming.length,
          batchSize: pageSize,
          explicitHasMore: res.hasMore,
        });
        setHasMore(nextHasMore);
      } catch (err: any) {
        if (mySeq !== seqRef.current || controller.signal.aborted || err?.name === 'AbortError') {
          return;
        }
        setError(err?.message || 'Unable to load records');
      } finally {
        if (mySeq === seqRef.current) {
          inFlightRef.current = false;
          setIsInitialLoading(false);
          setIsLoadingMore(false);
        }
      }
    },
    [enabled, hasMore, pageSize]
  );

  useEffect(() => {
    if (!enabled) return;
    runFetch('reset');
    return () => {
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, enabled, pageSize]);

  useEffect(() => {
    if (!enabled || !hasMore || error || isInitialLoading || isLoadingMore) return;
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          runFetch('append');
        }
      },
      {
        root: rootRef?.current || null,
        rootMargin,
        threshold: 0,
      }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled, hasMore, error, isInitialLoading, isLoadingMore, runFetch, rootRef, rootMargin]);

  // Fallback scroll listener for WebViews / nested scroll containers
  useEffect(() => {
    if (!enabled || !hasMore || error || isInitialLoading || isLoadingMore) return;
    const target = rootRef?.current;
    if (!target) return;
    const onScroll = () => {
      if (inFlightRef.current) return;
      const remaining = target.scrollHeight - target.scrollTop - target.clientHeight;
      if (remaining < 360) {
        runFetch('append');
      }
    };
    target.addEventListener('scroll', onScroll, { passive: true });
    return () => target.removeEventListener('scroll', onScroll);
  }, [enabled, hasMore, error, isInitialLoading, isLoadingMore, runFetch, rootRef]);

  const loadMore = useCallback(() => {
    runFetch('append');
  }, [runFetch]);

  const retry = useCallback(() => {
    runFetch(items.length === 0 ? 'reset' : 'append');
  }, [items.length, runFetch]);

  const reload = useCallback(() => {
    runFetch('reset');
  }, [runFetch]);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    pageRef.current = 1;
    cursorRef.current = null;
    inFlightRef.current = false;
    setItems([]);
    setTotalCount(undefined);
    setHasMore(false);
    setError(null);
    setIsInitialLoading(false);
    setIsLoadingMore(false);
  }, []);

  return {
    items,
    totalCount,
    hasMore,
    isInitialLoading,
    isLoadingMore,
    error,
    loadMore,
    retry,
    reload,
    reset,
    sentinelRef,
  };
}
