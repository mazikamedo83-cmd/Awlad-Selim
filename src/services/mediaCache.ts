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

    try {
      const res = await fetch(url, {
        mode: 'cors',
        credentials: 'include',
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
        cache: 'force-cache',
      });
      if (!res.ok) continue;
      const blob = await res.blob();
      if (!blob || blob.size === 0 || blob.size > MAX_CACHEABLE_BYTES) continue;
      const dataUrl = await blobToDataUrl(blob);
      if (!dataUrl.startsWith('data:')) continue;
      await localDb.writeMedia(key, dataUrl);
      onItemCached?.(prod.id, dataUrl);
    } catch {
      // ignore unreachable remote media during warming
    }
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
  onItemCached?: (rawUrl: string, dataUrl: string) => void
): Promise<void> {
  const uniqueUrls = Array.from(new Set((urls || []).map((u) => String(u || '').trim()).filter(Boolean)));
  if (uniqueUrls.length === 0) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  const accessToken = getStoredTokens()?.accessToken;
  for (const rawUrl of uniqueUrls) {
    if (rawUrl.startsWith('data:')) {
      await localDb.writeMedia(getMarketingMediaCacheKey(rawUrl), rawUrl).catch(() => {});
      onItemCached?.(rawUrl, rawUrl);
      continue;
    }

    const key = getMarketingMediaCacheKey(rawUrl);
    const existing = await localDb.readMedia(key).catch(() => null);
    if (existing) continue;

    const fetchUrl = resolveMediaFetchUrl(rawUrl);
    if (!fetchUrl) continue;

    try {
      const res = await fetch(fetchUrl, {
        mode: 'cors',
        credentials: 'include',
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
        cache: 'force-cache',
      });
      if (!res.ok) continue;
      const blob = await res.blob();
      if (!blob || blob.size === 0 || blob.size > MAX_CACHEABLE_BYTES) continue;
      const dataUrl = await blobToDataUrl(blob);
      if (!dataUrl.startsWith('data:')) continue;
      await localDb.writeMedia(key, dataUrl);
      onItemCached?.(rawUrl, dataUrl);
    } catch {
      // ignore offline or unreachable image
    }
  }
}

