import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, fetchInfiniteRecordsApi } from '../services/api';
import {
  DEFAULT_INFINITE_BATCH_SIZE,
  computeHasMore,
  mergeUniqueByKey,
} from './useInfiniteDataList';

export type InfiniteRecordSourceMode = 'server' | 'hybrid' | 'offline_local';

export interface UseServerRecordsInfiniteScrollOptions<T> {
  entity?: string;
  enabled?: boolean;
  localItems: T[];
  getKey: (item: T, index: number) => string;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  filters?: Record<string, string | number | boolean | null | undefined>;
  pageSize?: number;
  rootRef?: React.RefObject<HTMLElement | null>;
  rootMargin?: string;
  searchDebounceMs?: number;
  /** Optional predicate to force-keep specific local-only records (e.g. client-derived filters). */
  localOnlyFilter?: (item: T) => boolean;
}

export interface UseServerRecordsInfiniteScrollResult<T> {
  items: T[];
  totalCount: number | undefined;
  hasMore: boolean;
  isInitialLoading: boolean;
  isLoadingMore: boolean;
  error: string | null;
  retry: () => void;
  reload: () => void;
  sentinelRef: React.RefObject<HTMLDivElement | null>;
  sourceMode: InfiniteRecordSourceMode;
  preservedPendingCount: number;
}

const LOCAL_PENDING_ID_PREFIXES = ['LOC-', 'LOCAL-', 'TMP-', 'OFF-', 'DRAFT-LOCAL-'];

function getRecordTimestamp(row: any): number {
  if (!row || typeof row !== 'object') return 0;
  const raw = row.updatedAt ?? row.updated_at ?? row.modifiedAt ?? row.createdAt ?? row.created_at ?? '';
  if (!raw) return 0;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) ? parsed : 0;
}

function getRecordVersion(row: any): number {
  if (!row || typeof row !== 'object') return 0;
  const v = row.version ?? row._version ?? row.syncVersion;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Pure helper: detects records created or modified locally that have not yet been synced
 * to PostgreSQL so server page refreshes never erase or overwrite pending offline work.
 */
export function isLocalPendingRecord(row: any): boolean {
  if (!row || typeof row !== 'object') return false;
  if (row._pendingSync === true || row.pendingSync === true || row.isLocalOnly === true) {
    return true;
  }
  if (row.syncStatus === 'pending' || row.syncStatus === 'queued' || row.syncStatus === 'failed') {
    return true;
  }
  const id = String(row.id ?? row.deviceId ?? '');
  if (id && LOCAL_PENDING_ID_PREFIXES.some((prefix) => id.startsWith(prefix))) {
    return true;
  }
  return false;
}

/**
 * Pure helper: conflict-safe merge between server-loaded cursor records and local in-memory records.
 * - Keeps all unique server records in server order.
 * - Never overwrites a local pending/unsynced record with an older server version.
 * - Prepends unsynced local-only records (LOC-*, _pendingSync, syncStatus=pending) so they stay visible.
 * - Strictly deduplicates by stable key.
 */
export function mergeServerAndLocalRecords<T>(params: {
  serverItems: T[];
  localItems: T[];
  getKey: (item: T, index: number) => string;
  localOnlyFilter?: (item: T) => boolean;
}): { items: T[]; preservedPendingCount: number } {
  const { serverItems, localItems, getKey, localOnlyFilter } = params;
  if (!Array.isArray(localItems) || localItems.length === 0) {
    return { items: serverItems, preservedPendingCount: 0 };
  }

  const localByKey = new Map<string, T>();
  const pendingLocalOnly: T[] = [];

  for (let i = 0; i < localItems.length; i += 1) {
    const row = localItems[i];
    const key = getKey(row, i);
    localByKey.set(key, row);
  }

  const serverKeys = new Set<string>();
  const mergedServer: T[] = [];
  let preservedPendingCount = 0;

  for (let i = 0; i < serverItems.length; i += 1) {
    const sRow = serverItems[i];
    const key = getKey(sRow, i);
    if (serverKeys.has(key)) continue;
    serverKeys.add(key);

    const lRow = localByKey.get(key);
    if (lRow) {
      const localPending = isLocalPendingRecord(lRow);
      const localVer = getRecordVersion(lRow);
      const serverVer = getRecordVersion(sRow);
      const localTs = getRecordTimestamp(lRow);
      const serverTs = getRecordTimestamp(sRow);

      const localIsStrictlyNewer =
        localPending ||
        (localVer > 0 && serverVer > 0 && localVer > serverVer) ||
        (localTs > 0 && serverTs > 0 && localTs > serverTs);

      if (localIsStrictlyNewer) {
        mergedServer.push(lRow);
        if (localPending) preservedPendingCount += 1;
        continue;
      }
    }
    mergedServer.push(sRow);
  }

  for (let i = 0; i < localItems.length; i += 1) {
    const lRow = localItems[i];
    const key = getKey(lRow, i);
    if (serverKeys.has(key)) continue;
    const isPending = isLocalPendingRecord(lRow);
    const keepByCustom = typeof localOnlyFilter === 'function' ? localOnlyFilter(lRow) : false;
    if (isPending || keepByCustom) {
      pendingLocalOnly.push(lRow);
      if (isPending) preservedPendingCount += 1;
    }
  }

  const items =
    pendingLocalOnly.length > 0
      ? mergeUniqueByKey(pendingLocalOnly, mergedServer, getKey)
      : mergedServer;

  return { items, preservedPendingCount };
}

function serializeFilters(
  filters?: Record<string, string | number | boolean | null | undefined>
): { cleanParams: Record<string, string | number>; signature: string } {
  if (!filters) return { cleanParams: {}, signature: '' };
  const cleanParams: Record<string, string | number> = {};
  const entries = Object.entries(filters)
    .filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== 'all')
    .sort(([a], [b]) => a.localeCompare(b));
  for (const [k, v] of entries) {
    if (v === undefined || v === null) continue;
    cleanParams[k] = typeof v === 'boolean' ? String(v) : v;
  }
  return {
    cleanParams,
    signature: entries.map(([k, v]) => `${k}=${String(v)}`).join('&'),
  };
}

function isNetworkOrOfflineError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (err instanceof ApiError) {
    return (
      err.status === 0 ||
      err.code === 'NETWORK_ERROR' ||
      err.code === 'TIMEOUT' ||
      err.code === 'SERVER_URL_NOT_CONFIGURED'
    );
  }
  const msg = String((err as any)?.message || '').toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network_error') ||
    msg.includes('unable to connect')
  );
}

/**
 * Offline-safe server cursor infinite scroll hook backed by GET /api/records/:entity.
 * - Loads 30 records per batch by default using keyset cursors.
 * - Debounces search queries and cancels stale in-flight requests on filter/search changes.
 * - Uses single in-flight lock + IntersectionObserver + scroll listener fallback.
 * - Falls back seamlessly to localItems when offline or server is unreachable.
 * - Reconciles local unsynced/pending records on top of server rows without duplicates or data loss.
 */
export function useServerRecordsInfiniteScroll<T>({
  entity,
  enabled = true,
  localItems,
  getKey,
  search = '',
  dateFrom,
  dateTo,
  sortBy,
  sortDir = 'desc',
  filters,
  pageSize = DEFAULT_INFINITE_BATCH_SIZE,
  rootRef,
  rootMargin = '360px 0px',
  searchDebounceMs = 250,
  localOnlyFilter,
}: UseServerRecordsInfiniteScrollOptions<T>): UseServerRecordsInfiniteScrollResult<T> {
  const safePageSize = Math.max(10, Math.min(100, Number(pageSize) || DEFAULT_INFINITE_BATCH_SIZE));
  const [debouncedSearch, setDebouncedSearch] = useState(search);

  useEffect(() => {
    const trimmed = search.trim();
    if (!trimmed) {
      setDebouncedSearch('');
      return;
    }
    const timer = setTimeout(() => setDebouncedSearch(trimmed), searchDebounceMs);
    return () => clearTimeout(timer);
  }, [search, searchDebounceMs]);

  const { cleanParams, signature: filtersSignature } = useMemo(
    () => serializeFilters(filters),
    [filters]
  );

  const [serverItems, setServerItems] = useState<T[]>([]);
  const [totalCount, setTotalCount] = useState<number | undefined>(undefined);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [isInitialLoading, setIsInitialLoading] = useState<boolean>(false);
  const [isLoadingMore, setIsLoadingMore] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [isOfflineFallback, setIsOfflineFallback] = useState<boolean>(
    () => typeof navigator !== 'undefined' && navigator.onLine === false
  );
  const [serverReadyOnce, setServerReadyOnce] = useState<boolean>(false);

  const cursorRef = useRef<string | null>(null);
  const pageRef = useRef<number>(1);
  const seqRef = useRef<number>(0);
  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef<boolean>(false);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const getKeyRef = useRef(getKey);
  const cleanParamsRef = useRef(cleanParams);

  getKeyRef.current = getKey;
  cleanParamsRef.current = cleanParams;

  const isActive = Boolean(enabled && entity);

  const filterKey = useMemo(() => {
    return [
      entity || '',
      safePageSize,
      debouncedSearch,
      dateFrom || '',
      dateTo || '',
      sortBy || '',
      sortDir || 'desc',
      filtersSignature,
    ].join('::');
  }, [entity, safePageSize, debouncedSearch, dateFrom, dateTo, sortBy, sortDir, filtersSignature]);

  const runFetch = useCallback(
    async (mode: 'reset' | 'append') => {
      if (!isActive || !entity) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setIsOfflineFallback(true);
        setIsInitialLoading(false);
        setIsLoadingMore(false);
        setHasMore(false);
        setError(null);
        return;
      }
      if (mode === 'append' && (inFlightRef.current || !hasMore)) return;

      if (mode === 'reset') {
        abortRef.current?.abort();
        cursorRef.current = null;
        pageRef.current = 1;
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
      const nextPage = mode === 'reset' ? 1 : pageRef.current + 1;
      const nextCursor = mode === 'reset' ? null : cursorRef.current;

      try {
        const res = await fetchInfiniteRecordsApi<T>(
          entity,
          {
            limit: safePageSize,
            page: nextCursor ? undefined : nextPage,
            cursor: nextCursor,
            search: debouncedSearch || undefined,
            dateFrom: dateFrom || undefined,
            dateTo: dateTo || undefined,
            sortBy: sortBy || undefined,
            sortDir: sortDir || undefined,
            ...cleanParamsRef.current,
          },
          controller.signal
        );

        if (mySeq !== seqRef.current || controller.signal.aborted) return;

        const incoming = Array.isArray(res?.items) ? res.items : Array.isArray(res?.data) ? res.data : [];
        setServerItems((prev) =>
          mode === 'reset'
            ? mergeUniqueByKey([], incoming, getKeyRef.current)
            : mergeUniqueByKey(prev, incoming, getKeyRef.current)
        );
        const srvTotal =
          typeof res?.totalCount === 'number'
            ? res.totalCount
            : typeof res?.total === 'number'
            ? res.total
            : undefined;
        if (typeof srvTotal === 'number' && Number.isFinite(srvTotal)) {
          setTotalCount(srvTotal);
        } else if (mode === 'reset') {
          setTotalCount(incoming.length);
        }

        pageRef.current = nextPage;
        cursorRef.current = res?.nextCursor ?? null;
        const nextHasMore = computeHasMore({
          loadedCount: mode === 'reset' ? incoming.length : nextPage * safePageSize,
          totalCount: srvTotal,
          batchLength: incoming.length,
          batchSize: safePageSize,
          explicitHasMore: typeof res?.hasMore === 'boolean' ? res.hasMore : undefined,
        });
        setHasMore(Boolean(nextHasMore && (res?.nextCursor || incoming.length >= safePageSize)));
        setIsOfflineFallback(false);
        setServerReadyOnce(true);
        setError(null);
      } catch (err: any) {
        if (mySeq !== seqRef.current || controller.signal.aborted || err?.name === 'AbortError') {
          return;
        }
        if (isNetworkOrOfflineError(err)) {
          // Stay safe offline without destroying already loaded server or local items.
          setIsOfflineFallback(true);
          setError(null);
        } else if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          // RBAC / auth boundary: never silently leak unauthorized local fallback rows on 403.
          setServerItems([]);
          setTotalCount(0);
          setHasMore(false);
          setError(err.message || 'غير مصرح بعرض هذه السجلات');
          setServerReadyOnce(true);
        } else {
          setError(err?.message || 'تعذر تحميل السجلات من الخادم');
          // Keep current server items on transient append errors so retry is smooth.
          if (mode === 'reset' && !serverReadyOnce) {
            setIsOfflineFallback(true);
          }
        }
      } finally {
        if (mySeq === seqRef.current) {
          inFlightRef.current = false;
          setIsInitialLoading(false);
          setIsLoadingMore(false);
        }
      }
    },
    [isActive, entity, hasMore, safePageSize, debouncedSearch, dateFrom, dateTo, sortBy, sortDir, serverReadyOnce]
  );

  // Trigger reset fetch when entity or query signature changes.
  useEffect(() => {
    if (!isActive) return;
    runFetch('reset');
    return () => {
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, filterKey]);

  // Automatically resume server cursor loading when browser reconnects online.
  useEffect(() => {
    if (!isActive || typeof window === 'undefined') return;
    const handleOnline = () => {
      setIsOfflineFallback(false);
      runFetch('reset');
    };
    const handleOffline = () => {
      abortRef.current?.abort();
      setIsOfflineFallback(true);
      setIsInitialLoading(false);
      setIsLoadingMore(false);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, filterKey]);

  // IntersectionObserver for automatic next-batch fetching.
  useEffect(() => {
    if (!isActive || isOfflineFallback || !hasMore || error || isInitialLoading || isLoadingMore) return;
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
  }, [isActive, isOfflineFallback, hasMore, error, isInitialLoading, isLoadingMore, runFetch, rootRef, rootMargin]);

  // Fallback scroll listener for WebViews / nested scroll containers.
  useEffect(() => {
    if (!isActive || isOfflineFallback || !hasMore || error || isInitialLoading || isLoadingMore) return;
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
  }, [isActive, isOfflineFallback, hasMore, error, isInitialLoading, isLoadingMore, runFetch, rootRef]);

  const merged = useMemo(() => {
    if (!isActive || isOfflineFallback || !serverReadyOnce) {
      return { items: localItems, preservedPendingCount: 0 };
    }
    return mergeServerAndLocalRecords({
      serverItems,
      localItems,
      getKey,
      localOnlyFilter,
    });
  }, [isActive, isOfflineFallback, serverReadyOnce, serverItems, localItems, getKey, localOnlyFilter]);

  const sourceMode: InfiniteRecordSourceMode = !isActive || isOfflineFallback || !serverReadyOnce
    ? 'offline_local'
    : merged.preservedPendingCount > 0
    ? 'hybrid'
    : 'server';

  const effectiveTotal = useMemo(() => {
    if (sourceMode === 'offline_local') return localItems.length;
    const base = typeof totalCount === 'number' ? totalCount : serverItems.length;
    return Math.max(base, merged.items.length);
  }, [sourceMode, localItems.length, totalCount, serverItems.length, merged.items.length]);

  const retry = useCallback(() => {
    runFetch(serverItems.length === 0 ? 'reset' : 'append');
  }, [serverItems.length, runFetch]);

  const reload = useCallback(() => {
    runFetch('reset');
  }, [runFetch]);

  return {
    items: merged.items,
    totalCount: effectiveTotal,
    hasMore: sourceMode === 'offline_local' ? false : hasMore,
    isInitialLoading: isActive ? isInitialLoading : false,
    isLoadingMore: isActive ? isLoadingMore : false,
    error: isActive ? error : null,
    retry,
    reload,
    sentinelRef,
    sourceMode,
    preservedPendingCount: merged.preservedPendingCount,
  };
}
