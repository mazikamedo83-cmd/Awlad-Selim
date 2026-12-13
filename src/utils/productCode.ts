import type { Product, User, UserPermissions } from '../types';

/**
 * Computes whether the logged-in user is strictly permitted to view purchase/cost prices
 * across product forms, search dropdowns, invoice line grids, and item detail drawers.
 */
export function computeProductPurchaseCostVisibility(
  user: User | null | undefined,
  hasPermission: (key: keyof UserPermissions) => boolean
): boolean {
  if (!user) return false;
  if (user.role === 'customer' || user.role === 'representative') return false;
  if (user.role === 'admin' || user.role === 'manager' || user.role === 'accountant') return true;
  return Boolean(
    hasPermission('canManagePurchases') ||
      hasPermission('canCreatePurchase') ||
      hasPermission('canManageSettings')
  );
}

/**
 * Computes whether the user is permitted to create a new product (e.g. inline inside invoices or inventory).
 */
export function computeCanAddProductPermission(
  user: User | null | undefined,
  hasPermission: (key: keyof UserPermissions) => boolean
): boolean {
  if (!user) return false;
  if (user.role === 'customer' || user.role === 'representative') return false;
  if (user.role === 'admin') return true;
  return Boolean(hasPermission('canManageInventory') && hasPermission('canAdd'));
}

/**
 * Computes whether the user is permitted to edit an existing product (including image replace/delete).
 */
export function computeCanEditProductPermission(
  user: User | null | undefined,
  hasPermission: (key: keyof UserPermissions) => boolean
): boolean {
  if (!user) return false;
  if (user.role === 'customer' || user.role === 'representative') return false;
  if (user.role === 'admin') return true;
  return Boolean(hasPermission('canManageInventory') && hasPermission('canEdit'));
}

/**
 * Computes whether the user is permitted to delete a product image or product record.
 */
export function computeCanDeleteProductPermission(
  user: User | null | undefined,
  hasPermission: (key: keyof UserPermissions) => boolean
): boolean {
  if (!user) return false;
  if (user.role === 'customer' || user.role === 'representative') return false;
  if (user.role === 'admin') return true;
  return Boolean(hasPermission('canManageInventory') && hasPermission('canDelete'));
}

/**
 * Generates a unique non-colliding sequential product code against all existing products.
 * - Online / default mode: `PRD-00001`, `PRD-00002`, ...
 * - Offline multi-device mode (when `offlineDeviceId` is provided): `PRD-<DEV>-00001` so concurrent
 *   Windows & Android offline creation never produces identical codes before manual sync.
 */
export function generateClientUniqueProductCode(
  existingProducts: Array<Pick<Product, 'code'> | string> = [],
  options?: {
    preferredPrefix?: string;
    offlineDeviceId?: string;
  }
): string {
  const existingSet = new Set(
    (Array.isArray(existingProducts) ? existingProducts : [])
      .map((item) => String(typeof item === 'string' ? item : item?.code || '').trim().toLowerCase())
      .filter(Boolean)
  );

  const rawDevice = String(options?.offlineDeviceId || '')
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase();
  const deviceSuffix = rawDevice ? `-${rawDevice.slice(-3)}` : '';
  const basePrefix =
    String(options?.preferredPrefix || 'PRD')
      .trim()
      .replace(/[^A-Za-z0-9_-]/g, '') || 'PRD';
  const fullPrefix = `${basePrefix}${deviceSuffix}`;
  const escaped = fullPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^${escaped}-(\\d+)$`, 'i');

  let maxSeq = 0;
  for (const code of existingSet) {
    const match = code.match(pattern);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n >= 0 && n <= 9999999 && n > maxSeq) {
        maxSeq = n;
      }
    }
  }

  let seq = maxSeq + 1;
  let candidate = `${fullPrefix}-${String(seq).padStart(5, '0')}`;
  while (existingSet.has(candidate.toLowerCase())) {
    seq += 1;
    candidate = `${fullPrefix}-${String(seq).padStart(5, '0')}`;
  }
  return candidate;
}

export function generateProductBarcodeCandidate(existingProducts: Array<Pick<Product, 'barcode'>> = []): string {
  const existingBarcodes = new Set(
    (Array.isArray(existingProducts) ? existingProducts : [])
      .map((p) => String(p?.barcode || '').trim().toLowerCase())
      .filter(Boolean)
  );
  for (let i = 0; i < 20; i += 1) {
    const candidate = `622${Date.now().toString().slice(-7)}${Math.floor(10 + Math.random() * 89)}`;
    if (!existingBarcodes.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `622${Date.now().toString().slice(-9)}`;
}
