import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../services/api';
import { DEFAULT_INFINITE_BATCH_SIZE } from './useInfiniteDataList';

export interface CursorEndpointPageResponse<T> {
  ok?: boolean;
  items?: T[];
  data?: T[];
  total?: number;
  totalCount?: number;
  hasMore?: boolean;
  hasNextPage?: boolean;
  nextCursor?: string | null;
  summary?: Record<string, unknown> | null;
  totals?: Record<string, unknown> | null;
  reconciliation?: Record<string, unknown> | null;
}

export interface UseCursorEndpointPaginationOptions<T> {
  endpoint: string | null;
  queryParams?: Record<string, string | number | boolean | null | undefined>;
  enabled?: boolean;
  pageSize?: number;
  fallbackItems?: T[];
  getRowKey: (item: T, index: number) => string;
  debounceMs?: number;
}

export interface UseCursorEndpointPaginationResult<T> {
  items: T[];
  total: number;
  hasMore: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
  error: string | null;
  usingFallback: boolean;
  summary: Record<string, unknown> | null;
  totals: Record<string, unknown> | null;
  loadMore: () => void;
  retry: () => void;
  reset: () => void;
  sentinelRef: (node: HTMLElement | null) => void;
}

export function useCursorEndpointPagination<T>({
  endpoint,
  queryParams,
  enabled = true,
  pageSize = DEFAULT_INFINITE_BATCH_SIZE,
  fallbackItems = [],
  getRowKey,
  debounceMs = 250,
}: UseCursorEndpointPaginationOptions<T>): UseCursorEndpointPaginationResult<T> {
  const [serverItems, setServerItems] = useState<T[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isLoadingMore, setIsLoadingMore] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [usingFallback, setUsingFallback] = useState<boolean>(false);
  const [summary, setSummary] = useState<Record<string, unknown> | null>(null);
  const [totals, setTotals] = useState<Record<string, unknown> | null>(null);

  const inFlightRef = useRef<boolean>(false);
  const abortRef = useRef<AbortController | null>(null);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const mountedRef = useRef<boolean>(true);
  const generationRef = useRef<number>(0);
  const nextCursorRef = useRef<string | null>(null);
  const hasMoreRef = useRef<boolean>(false);

  const getRowKeyRef = useRef(getRowKey);
  getRowKeyRef.current = getRowKey;

  const paramsKey = useMemo(() => {
    if (!queryParams) return '';
    const entries = Object.entries(queryParams)
      .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '' && String(v).trim() !== 'all')
      .sort(([a], [b]) => a.localeCompare(b));
    return entries.map(([k, v]) => `${k}=${String(v).trim()}`).join('&');
  }, [queryParams]);

  const buildUrl = useCallback(
    (cursor: string | null) => {
      if (!endpoint) return null;
      const qs = new URLSearchParams();
      if (queryParams) {
        for (const [k, v] of Object.entries(queryParams)) {
          if (v !== undefined && v !== null && String(v).trim() !== '' && String(v).trim() !== 'all') {
            qs.set(k, String(v).trim());
          }
        }
      }
      qs.set('limit', String(pageSize));
      if (cursor) {
        qs.set('cursor', cursor);
      }
      const sep = endpoint.includes('?') ? '&' : '?';
      return `${endpoint}${sep}${qs.toString()}`;
    },
    [endpoint, paramsKey, pageSize] // eslint-disable-line react-hooks/exhaustive-deps
  );

  const fetchBatch = useCallback(
    async (cursor: string | null, append: boolean) => {
      if (!enabled || !endpoint) return;
      if (append && inFlightRef.current) return;

      if (!append) {
        generationRef.current += 1;
        if (abortRef.current) {
          abortRef.current.abort();
        }
      }
      const currentGen = generationRef.current;
      const url = buildUrl(cursor);
      if (!url) return;

      const controller = new AbortController();
      abortRef.current = controller;
      inFlightRef.current = true;
      setError(null);
      if (append) setIsLoadingMore(true);
      else setIsLoading(true);

      try {
        const res = await apiRequest<CursorEndpointPageResponse<T>>(url, {
          method: 'GET',
          signal: controller.signal,
        });
        if (!mountedRef.current || currentGen !== generationRef.current) return;

        const incoming = Array.isArray(res?.items)
          ? res.items
          : Array.isArray(res?.data)
          ? res.data
          : [];
        const more = Boolean(res?.hasMore ?? res?.hasNextPage ?? false);
        const cur = more ? res?.nextCursor || null : null;

        setServerItems((prev) => {
          if (!append) return incoming;
          const seen = new Set(prev.map((row, idx) => getRowKeyRef.current(row, idx)));
          const merged = [...prev];
          for (let i = 0; i < incoming.length; i++) {
            const row = incoming[i];
            const k = getRowKeyRef.current(row, prev.length + i);
            if (!seen.has(k)) {
              seen.add(k);
              merged.push(row);
            }
          }
          return merged;
        });
        setTotal(Number(res?.total ?? res?.totalCount ?? incoming.length));
        setHasMore(more);
        setNextCursor(cur);
        hasMoreRef.current = more;
        nextCursorRef.current = cur;
        setUsingFallback(false);
        if (res?.summary !== undefined) setSummary(res.summary ?? null);
        if (res?.totals !== undefined) setTotals(res.totals ?? null);
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        if (!mountedRef.current || currentGen !== generationRef.current) return;
        setError(err instanceof Error ? err.message : 'تعذر تحميل البيانات من الخادم');
        if (!append) {
          setUsingFallback(true);
        }
      } finally {
        if (currentGen === generationRef.current) {
          inFlightRef.current = false;
          if (mountedRef.current) {
            setIsLoading(false);
            setIsLoadingMore(false);
          }
        }
      }
    },
    [enabled, endpoint, buildUrl]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (abortRef.current) abortRef.current.abort();
      if (observerRef.current) observerRef.current.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!enabled || !endpoint) {
      setServerItems([]);
      setHasMore(false);
      setNextCursor(null);
      hasMoreRef.current = false;
      nextCursorRef.current = null;
      setUsingFallback(true);
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setUsingFallback(true);
      setHasMore(false);
      setNextCursor(null);
      return;
    }

    const timer = window.setTimeout(() => {
      fetchBatch(null, false);
    }, debounceMs);
    return () => window.clearTimeout(timer);
  }, [enabled, endpoint, paramsKey, pageSize, debounceMs, fetchBatch]);

  const loadMore = useCallback(() => {
    if (!enabled || !endpoint || inFlightRef.current || !hasMoreRef.current || !nextCursorRef.current) {
      return;
    }
    fetchBatch(nextCursorRef.current, true);
  }, [enabled, endpoint, fetchBatch]);

  const retry = useCallback(() => {
    if (!enabled || !endpoint) return;
    if (serverItems.length > 0 && hasMoreRef.current && nextCursorRef.current) {
      fetchBatch(nextCursorRef.current, true);
    } else {
      fetchBatch(null, false);
    }
  }, [enabled, endpoint, serverItems.length, fetchBatch]);

  const reset = useCallback(() => {
    setServerItems([]);
    setNextCursor(null);
    setHasMore(false);
    nextCursorRef.current = null;
    hasMoreRef.current = false;
    setError(null);
    if (enabled && endpoint) fetchBatch(null, false);
  }, [enabled, endpoint, fetchBatch]);

  const sentinelRef = useCallback(
    (node: HTMLElement | null) => {
      if (observerRef.current) {
        observerRef.current.disconnect();
        observerRef.current = null;
      }
      if (!node || typeof IntersectionObserver === 'undefined') return;
      observerRef.current = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            loadMore();
          }
        },
        { rootMargin: '220px' }
      );
      observerRef.current.observe(node);
    },
    [loadMore]
  );

  const items = usingFallback || !enabled || !endpoint ? fallbackItems : serverItems;
  const effectiveTotal = usingFallback || !enabled || !endpoint ? fallbackItems.length : total;

  return {
    items,
    total: effectiveTotal,
    hasMore: usingFallback ? false : hasMore,
    isLoading,
    isLoadingMore,
    error,
    usingFallback,
    summary,
    totals,
    loadMore,
    retry,
    reset,
    sentinelRef,
  };
}
