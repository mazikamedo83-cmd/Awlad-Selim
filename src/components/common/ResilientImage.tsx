import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  clearTaxonomyMediaFailures,
  fetchAuthenticatedImageDataUrl,
  resolveTaxonomyAssetUrl,
  resolveMarketingAssetUrl,
} from '../../services/mediaCache';

export interface ResilientImageProps {
  /** Raw server/data/http URL (e.g. /api/products/groups/GRP-1/image?v=abc) */
  rawUrl?: string | null;
  /** Optional entity kind for independent taxonomy caching/invalidation */
  cacheKind?: 'group' | 'category' | 'display' | 'marketing';
  /** Optional entity id (used with cacheKind for taxonomy images) */
  cacheId?: string;
  /** Optional pre-warmed cache map keyed by entity id (for taxonomy) or rawUrl (for marketing) */
  cachedMap?: Record<string, string>;
  /** Alt text for accessibility */
  alt: string;
  /** CSS classes for the <img> element */
  className?: string;
  /** Fallback node rendered only when no URL exists or all retries are exhausted */
  fallback?: React.ReactNode;
  /** Loading mode; defaults to "eager" to avoid Android WebView lazy-load stalls inside scroll/tab views */
  loading?: 'eager' | 'lazy';
  /** Maximum automatic retries after the initial <img> failure (includes Bearer fetch fallback) */
  maxRetries?: number;
  /** Optional timeout in ms for Bearer fetch fallback */
  timeoutMs?: number;
  /** Optional callback when an authenticated fetch resolves a dataUrl so parents can reuse it */
  onResolvedDataUrl?: (dataUrl: string) => void;
  /** Optional click handler on the image itself */
  onClick?: React.MouseEventHandler<HTMLImageElement>;
}

const RETRY_DELAYS_MS = [700, 1800, 3500];

function appendRetryParam(url: string, attempt: number): string {
  if (!url || /^(?:data:|blob:)/i.test(url) || attempt <= 0) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}_rt=${attempt}`;
}

export const ResilientImage: React.FC<ResilientImageProps> = ({
  rawUrl,
  cacheKind = 'marketing',
  cacheId,
  cachedMap,
  alt,
  className = '',
  fallback = null,
  loading = 'eager',
  maxRetries = 2,
  timeoutMs = 10000,
  onResolvedDataUrl,
  onClick,
}) => {
  const cleanRawUrl = String(rawUrl || '').trim();

  const resolvedFromCache = useMemo(() => {
    if (!cleanRawUrl) return '';
    if (cleanRawUrl.startsWith('data:') || cleanRawUrl.startsWith('blob:')) {
      return cleanRawUrl;
    }
    if (cacheKind !== 'marketing' && cacheId) {
      return resolveTaxonomyAssetUrl(cacheKind, cacheId, cleanRawUrl, cachedMap);
    }
    return resolveMarketingAssetUrl(cleanRawUrl, cachedMap);
  }, [cleanRawUrl, cacheKind, cacheId, cachedMap]);

  const [attempt, setAttempt] = useState(0);
  const [fallbackDataUrl, setFallbackDataUrl] = useState<string>('');
  const [exhausted, setExhausted] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [retryEpoch, setRetryEpoch] = useState(0);
  const retryTimerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const recoveryInFlightRef = useRef(false);

  const clearPendingWork = () => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (abortRef.current) {
      try {
        abortRef.current.abort();
      } catch {
        // ignore abort cleanup errors
      }
      abortRef.current = null;
    }
    recoveryInFlightRef.current = false;
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearPendingWork();
    };
  }, []);

  // Reset per-image error/retry state whenever the authoritative raw URL or entity identity changes
  useEffect(() => {
    clearPendingWork();
    setAttempt(0);
    setFallbackDataUrl('');
    setExhausted(false);
    setLoaded(false);
  }, [cleanRawUrl, cacheKind, cacheId, retryEpoch]);

  // Auto-recover when connectivity returns or tab becomes visible again after a failure
  useEffect(() => {
    if (!exhausted || !cleanRawUrl || typeof window === 'undefined') return;

    const triggerAutoRecover = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      clearTaxonomyMediaFailures();
      setRetryEpoch((prev) => prev + 1);
    };

    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        triggerAutoRecover();
      }
    };

    window.addEventListener('online', triggerAutoRecover);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('online', triggerAutoRecover);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [exhausted, cleanRawUrl]);

  const effectiveSrc = useMemo(() => {
    if (!cleanRawUrl) return '';
    if (fallbackDataUrl) return fallbackDataUrl;
    if (resolvedFromCache.startsWith('data:') || resolvedFromCache.startsWith('blob:')) {
      return resolvedFromCache;
    }
    return appendRetryParam(resolvedFromCache, attempt);
  }, [cleanRawUrl, fallbackDataUrl, resolvedFromCache, attempt]);

  const handleImageError = () => {
    if (!mountedRef.current || !cleanRawUrl) return;
    if (cleanRawUrl.startsWith('data:') || cleanRawUrl.startsWith('blob:')) {
      setExhausted(true);
      return;
    }
    if (recoveryInFlightRef.current) return;

    // Strategy 1: If raw <img> query-token request failed (e.g. rotated/expired token),
    // immediately attempt an authenticated Bearer fetch before marking retry/failure.
    if (!fallbackDataUrl) {
      recoveryInFlightRef.current = true;
      const controller = new AbortController();
      abortRef.current = controller;
      void fetchAuthenticatedImageDataUrl(cleanRawUrl, {
        signal: controller.signal,
        timeoutMs,
      }).then((dataUrl) => {
        if (!mountedRef.current || controller.signal.aborted) return;
        recoveryInFlightRef.current = false;
        abortRef.current = null;
        if (dataUrl) {
          setFallbackDataUrl(dataUrl);
          setExhausted(false);
          setLoaded(true);
          onResolvedDataUrl?.(dataUrl);
          return;
        }
        // Strategy 2: Exponential backoff retry up to maxRetries
        if (attempt < maxRetries) {
          const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)] || 1800;
          retryTimerRef.current = window.setTimeout(() => {
            retryTimerRef.current = null;
            if (!mountedRef.current) return;
            setAttempt((prev) => prev + 1);
          }, delay);
        } else {
          setExhausted(true);
        }
      });
      return;
    }

    // Even fallbackDataUrl failed -> mark exhausted gracefully
    setExhausted(true);
  };

  if (!cleanRawUrl || exhausted || !effectiveSrc) {
    return <>{fallback}</>;
  }

  return (
    <img
      src={effectiveSrc}
      alt={alt}
      referrerPolicy="no-referrer"
      loading={loading}
      decoding="async"
      onLoad={() => {
        if (mountedRef.current) {
          setLoaded(true);
          setExhausted(false);
        }
      }}
      onError={handleImageError}
      onClick={onClick}
      className={`${className}${!loaded && !effectiveSrc.startsWith('data:') ? ' opacity-90' : ''}`}
    />
  );
};
