import type { Product } from '../types';
import { getConfiguredApiBaseUrl, getStoredTokens, resolveAuthenticatedApiUrl } from './api';
import { localDb } from './localDb';

const MAX_CACHEABLE_BYTES = 2 * 1024 * 1024;

function hashString(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i += 1) {
    hash = ((hash << 5) + hash) ^ input.charCodeAt(i);
  }
  return (hash >>> 0).toString(36);
}

function getProductImageSrc(product?: Partial<Product> | null): string {
  return String(product?.image || product?.imageUrl || '').trim();
}

function getMediaCacheKey(product: Product): string {
  return `prod_${product.id}_${hashString(getProductImageSrc(product))}`;
}

function resolveMediaFetchUrl(rawUrl: string): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  if (/^(?:data:|blob:|https?:\/\/)/i.test(clean)) return clean;
  const base = getConfiguredApiBaseUrl().replace(/\/+$/, '');
  if (!base) return clean;
  return clean.startsWith('/') ? `${base}${clean}` : `${base}/${clean}`;
}

export function resolveProductMediaUrl(
  product?: Partial<Product> | null,
  cachedMap?: Record<string, string>
): string {
  if (!product) return '';
  if (product.id && cachedMap?.[product.id]) {
    return cachedMap[product.id];
  }
  const raw = getProductImageSrc(product);
  if (!raw) return '';
  if (/^(?:data:|blob:)/i.test(raw)) return raw;
  return resolveAuthenticatedApiUrl(raw);
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read media blob'));
    reader.readAsDataURL(blob);
  });
}

export async function getCachedProductImageMap(products: Product[]): Promise<Record<string, string>> {
  const map: Record<string, string> = {};
  if (!Array.isArray(products) || products.length === 0) return map;

  await Promise.all(
    products.map(async (prod) => {
      const img = prod?.id ? getProductImageSrc(prod) : '';
      if (!prod?.id || !img) return;
      if (img.startsWith('data:')) {
        map[prod.id] = img;
        return;
      }
      const cached = await localDb.readMedia(getMediaCacheKey(prod)).catch(() => null);
      if (cached) {
        map[prod.id] = cached;
      }
    })
  );

  return map;
}

const DEFAULT_FETCH_TIMEOUT_MS = 12000;
const PRODUCT_FETCH_TIMEOUT_MS = 20000;
const FAILURE_COOLDOWN_MS = 15000;
const WARM_CONCURRENCY = 3;

const marketingFailureAt = new Map<string, number>();
const taxonomyFailureAt = new Map<string, number>();

export type TaxonomyMediaKind = 'group' | 'category' | 'display';

export interface TaxonomyMediaItem {
  kind: TaxonomyMediaKind;
  id: string;
  rawUrl: string;
}

function isCoolingDown(map: Map<string, number>, key: string): boolean {
  const ts = map.get(key);
  if (!ts) return false;
  if (Date.now() - ts >= FAILURE_COOLDOWN_MS) {
    map.delete(key);
    return false;
  }
  return true;
}

export function clearTaxonomyMediaFailures(): void {
  taxonomyFailureAt.clear();
  marketingFailureAt.clear();
}

export function getTaxonomyMediaMapKey(kind: TaxonomyMediaKind, id: string, rawUrl: string): string {
  return `${kind}:${String(id || '').trim()}:${hashString(String(rawUrl || '').trim())}`;
}

export function getTaxonomyMediaCacheKey(kind: TaxonomyMediaKind, id: string, rawUrl: string): string {
  return `tax_${kind}_${String(id || '').trim()}_${hashString(String(rawUrl || '').trim())}`;
}

async function fetchBlobWithTimeout(
  fetchUrl: string,
  options: {
    accessToken?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {}
): Promise<string | null> {
  if (!fetchUrl) return null;
  if (options.signal?.aborted) return null;

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  let timedOut = false;

  const onParentAbort = () => {
    try {
      controller.abort();
    } catch {
      // ignore
    }
  };
  if (options.signal) {
    options.signal.addEventListener('abort', onParentAbort, { once: true });
  }

  const timer =
    typeof globalThis.setTimeout === 'function'
      ? globalThis.setTimeout(() => {
          timedOut = true;
          try {
            controller.abort();
          } catch {
            // ignore
          }
        }, timeoutMs)
      : null;

  try {
    const res = await fetch(fetchUrl, {
      mode: 'cors',
      credentials: 'include',
      headers: options.accessToken ? { Authorization: `Bearer ${options.accessToken}` } : undefined,
      cache: 'default',
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob || blob.size === 0 || blob.size > MAX_CACHEABLE_BYTES) return null;
    const dataUrl = await blobToDataUrl(blob);
    if (!dataUrl.startsWith('data:')) return null;
    return dataUrl;
  } catch {
    if (timedOut) return null;
    return null;
  } finally {
    if (timer !== null && typeof globalThis.clearTimeout === 'function') {
      globalThis.clearTimeout(timer);
    }
    if (options.signal) {
      options.signal.removeEventListener('abort', onParentAbort);
    }
  }
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
  signal?: AbortSignal
): Promise<void> {
  if (items.length === 0) return;
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < items.length) {
      if (signal?.aborted) return;
      const idx = cursor;
      cursor += 1;
      await worker(items[idx]);
    }
  });
  await Promise.all(workers);
}

export async function fetchAuthenticatedImageDataUrl(
  rawUrl: string,
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<string | null> {
  const clean = String(rawUrl || '').trim();
  if (!clean) return null;
  if (/^(?:data:|blob:)/i.test(clean)) return clean;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
  const fetchUrl = resolveMediaFetchUrl(clean);
  if (!fetchUrl) return null;
  const accessToken = getStoredTokens()?.accessToken;
  return fetchBlobWithTimeout(fetchUrl, {
    accessToken,
    timeoutMs: options?.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
    signal: options?.signal,
  });
}

export async function warmProductMediaCache(
  products: Product[],
  onItemCached?: (productId: string, dataUrl: string) => void
): Promise<void> {
  if (!Array.isArray(products) || products.length === 0) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  const accessToken = getStoredTokens()?.accessToken;

  for (const prod of products) {
    const img = prod?.id ? getProductImageSrc(prod) : '';
    if (!prod?.id || !img) continue;
    if (img.startsWith('data:')) {
      await localDb.writeMedia(getMediaCacheKey(prod), img).catch(() => {});
      onItemCached?.(prod.id, img);
      continue;
    }

    const key = getMediaCacheKey(prod);
    const existing = await localDb.readMedia(key).catch(() => null);
    if (existing) continue;

    const url = resolveMediaFetchUrl(img);
    if (!url) continue;

    const dataUrl = await fetchBlobWithTimeout(url, {
      accessToken,
      timeoutMs: PRODUCT_FETCH_TIMEOUT_MS,
    });
    if (!dataUrl) continue;
    await localDb.writeMedia(key, dataUrl).catch(() => {});
    onItemCached?.(prod.id, dataUrl);
  }
}

export function resolveTaxonomyAssetUrl(
  kind: TaxonomyMediaKind,
  id: string,
  rawUrl?: string | null,
  cachedMap?: Record<string, string>
): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  if (/^(?:data:|blob:)/i.test(clean)) return clean;
  if (cachedMap && id) {
    const mapKey = getTaxonomyMediaMapKey(kind, id, clean);
    if (cachedMap[mapKey]) return cachedMap[mapKey];
  }
  return resolveAuthenticatedApiUrl(clean);
}

export async function getCachedTaxonomyImageMap(
  items: TaxonomyMediaItem[]
): Promise<Record<string, string>> {
  const map: Record<string, string> = {};
  if (!Array.isArray(items) || items.length === 0) return map;

  await Promise.all(
    items.map(async (item) => {
      const id = String(item?.id || '').trim();
      const rawUrl = String(item?.rawUrl || '').trim();
      if (!id || !rawUrl) return;
      const mapKey = getTaxonomyMediaMapKey(item.kind, id, rawUrl);
      if (rawUrl.startsWith('data:')) {
        map[mapKey] = rawUrl;
        return;
      }
      const cached = await localDb
        .readMedia(getTaxonomyMediaCacheKey(item.kind, id, rawUrl))
        .catch(() => null);
      if (cached) {
        map[mapKey] = cached;
      }
    })
  );

  return map;
}

export async function warmTaxonomyMediaCache(
  items: TaxonomyMediaItem[],
  onItemCached?: (mapKey: string, dataUrl: string) => void,
  options?: { signal?: AbortSignal; timeoutMs?: number; concurrency?: number }
): Promise<void> {
  if (!Array.isArray(items) || items.length === 0) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  const dedup = new Map<string, TaxonomyMediaItem>();
  for (const item of items) {
    const id = String(item?.id || '').trim();
    const rawUrl = String(item?.rawUrl || '').trim();
    if (!id || !rawUrl) continue;
    dedup.set(getTaxonomyMediaMapKey(item.kind, id, rawUrl), { kind: item.kind, id, rawUrl });
  }
  const uniqueItems = Array.from(dedup.values());
  if (uniqueItems.length === 0) return;

  const accessToken = getStoredTokens()?.accessToken;
  await runWithConcurrency(
    uniqueItems,
    options?.concurrency ?? WARM_CONCURRENCY,
    async (item) => {
      if (options?.signal?.aborted) return;
      const mapKey = getTaxonomyMediaMapKey(item.kind, item.id, item.rawUrl);
      const storageKey = getTaxonomyMediaCacheKey(item.kind, item.id, item.rawUrl);

      if (item.rawUrl.startsWith('data:')) {
        await localDb.writeMedia(storageKey, item.rawUrl).catch(() => {});
        onItemCached?.(mapKey, item.rawUrl);
        return;
      }

      if (isCoolingDown(taxonomyFailureAt, storageKey)) return;

      const existing = await localDb.readMedia(storageKey).catch(() => null);
      if (existing) {
        onItemCached?.(mapKey, existing);
        return;
      }

      const fetchUrl = resolveMediaFetchUrl(item.rawUrl);
      if (!fetchUrl) return;

      const dataUrl = await fetchBlobWithTimeout(fetchUrl, {
        accessToken,
        timeoutMs: options?.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
        signal: options?.signal,
      });
      if (!dataUrl) {
        if (!options?.signal?.aborted) {
          taxonomyFailureAt.set(storageKey, Date.now());
        }
        return;
      }
      taxonomyFailureAt.delete(storageKey);
      await localDb.writeMedia(storageKey, dataUrl).catch(() => {});
      if (!options?.signal?.aborted) {
        onItemCached?.(mapKey, dataUrl);
      }
    },
    options?.signal
  );
}

export function clearTaxonomyFailureForItem(kind: TaxonomyMediaKind, id: string, rawUrl?: string | null): void {
  const cleanId = String(id || '').trim();
  const cleanUrl = String(rawUrl || '').trim();
  if (!cleanId) return;
  if (cleanUrl) {
    taxonomyFailureAt.delete(getTaxonomyMediaCacheKey(kind, cleanId, cleanUrl));
    return;
  }
  const prefix = `tax_${kind}_${cleanId}_`;
  for (const key of Array.from(taxonomyFailureAt.keys())) {
    if (key.startsWith(prefix)) taxonomyFailureAt.delete(key);
  }
}

function getMarketingMediaCacheKey(rawUrl: string): string {
  return `mkt_${hashString(rawUrl)}`;
}

export function resolveMarketingAssetUrl(
  rawUrl?: string | null,
  cachedMap?: Record<string, string>
): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  if (cachedMap?.[clean]) return cachedMap[clean];
  if (/^(?:data:|blob:)/i.test(clean)) return clean;
  return resolveAuthenticatedApiUrl(clean);
}

export async function getCachedMarketingMediaMap(urls: string[]): Promise<Record<string, string>> {
  const map: Record<string, string> = {};
  const uniqueUrls = Array.from(new Set((urls || []).map((u) => String(u || '').trim()).filter(Boolean)));
  if (uniqueUrls.length === 0) return map;

  await Promise.all(
    uniqueUrls.map(async (rawUrl) => {
      if (rawUrl.startsWith('data:')) {
        map[rawUrl] = rawUrl;
        return;
      }
      const cached = await localDb.readMedia(getMarketingMediaCacheKey(rawUrl)).catch(() => null);
      if (cached) {
        map[rawUrl] = cached;
      }
    })
  );

  return map;
}

export async function warmMarketingMediaCache(
  urls: string[],
  onItemCached?: (rawUrl: string, dataUrl: string) => void,
  options?: { signal?: AbortSignal; timeoutMs?: number; concurrency?: number }
): Promise<void> {
  const uniqueUrls = Array.from(new Set((urls || []).map((u) => String(u || '').trim()).filter(Boolean)));
  if (uniqueUrls.length === 0) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  const accessToken = getStoredTokens()?.accessToken;
  await runWithConcurrency(
    uniqueUrls,
    options?.concurrency ?? WARM_CONCURRENCY,
    async (rawUrl) => {
      if (options?.signal?.aborted) return;
      if (rawUrl.startsWith('data:')) {
        await localDb.writeMedia(getMarketingMediaCacheKey(rawUrl), rawUrl).catch(() => {});
        onItemCached?.(rawUrl, rawUrl);
        return;
      }

      const key = getMarketingMediaCacheKey(rawUrl);
      if (isCoolingDown(marketingFailureAt, key)) return;

      const existing = await localDb.readMedia(key).catch(() => null);
      if (existing) {
        onItemCached?.(rawUrl, existing);
        return;
      }

      const fetchUrl = resolveMediaFetchUrl(rawUrl);
      if (!fetchUrl) return;

      const dataUrl = await fetchBlobWithTimeout(fetchUrl, {
        accessToken,
        timeoutMs: options?.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
        signal: options?.signal,
      });
      if (!dataUrl) {
        if (!options?.signal?.aborted) {
          marketingFailureAt.set(key, Date.now());
        }
        return;
      }
      marketingFailureAt.delete(key);
      await localDb.writeMedia(key, dataUrl).catch(() => {});
      if (!options?.signal?.aborted) {
        onItemCached?.(rawUrl, dataUrl);
      }
    },
    options?.signal
  );
}


