import type {
  Customer,
  CustomerPriceHistoryEntry,
  Invoice,
  InvoiceReturn,
  Product,
} from '../types';
import { roundCurrency } from './quantity';

export const NO_PREVIOUS_PRICES_AR = 'لا توجد أسعار بيع سابقة لهذا الصنف لدى هذا العميل';
export const NO_PREVIOUS_PRICES_EN = 'No previous selling prices for this item for this customer';

const round3Qty = (n: number): number => Math.round((Number(n) || 0) * 1000) / 1000;

export interface DisplayCustomerPriceEntry {
  unitPrice: number;
  rawPrice: number;
  quantity: number;
  unit: string;
  unitFactor: number;
  date: string;
  invoiceNumber: string;
  invoiceId?: string;
}

export function deriveCustomerPriceHistoryFromLocalData({
  customerId,
  productId,
  invoices = [],
  invoiceReturns = [],
  customer,
}: {
  customerId: string;
  productId?: string;
  invoices?: Invoice[];
  invoiceReturns?: InvoiceReturn[];
  customer?: Customer | null;
}): Record<string, CustomerPriceHistoryEntry[]> {
  if (!customerId) return {};
  const cleanProdId = productId ? String(productId).trim() : null;
  const historyMap: Record<string, CustomerPriceHistoryEntry[]> = {};
  const seenOpKeysByProd = new Map<string, Set<string>>();

  const returnedBaseBudget = new Map<string, number>();
  for (const r of invoiceReturns || []) {
    if (r.type !== 'sales_return' || !r.originalInvoiceId) continue;
    if (r.partyId && r.partyId !== customerId) continue;
    for (const it of r.items || []) {
      const pid = String(it.productId || '').trim();
      if (!pid || (cleanProdId && pid !== cleanProdId)) continue;
      const factor = Math.max(0.0001, Number(it.unitFactor || 1) || 1);
      const retBase = round3Qty(Number(it.quantity || 0) * factor);
      if (retBase <= 0) continue;
      const k = `${r.originalInvoiceId}::${pid}`;
      returnedBaseBudget.set(k, round3Qty((returnedBaseBudget.get(k) || 0) + retBase));
    }
  }

  const pushActualEntry = (prodId: string, entry: CustomerPriceHistoryEntry) => {
    const priceNum = roundCurrency(Number(entry.price || 0));
    if (priceNum <= 0) return;
    const priceKey = priceNum.toFixed(2);
    const opKey = entry.invoiceId
      ? `${entry.invoiceId}::${priceKey}`
      : `legacy::${String(entry.invoiceNumber || '').trim()}::${String(entry.date || '').trim()}::${priceKey}`;
    let seen = seenOpKeysByProd.get(prodId);
    if (!seen) {
      seen = new Set<string>();
      seenOpKeysByProd.set(prodId, seen);
    }
    if (seen.has(opKey)) return;
    const list = historyMap[prodId] || [];
    if (list.length >= 3) return;
    seen.add(opKey);
    list.unshift(entry);
    historyMap[prodId] = list;
  };

  const custInvoices = (invoices || [])
    .filter((i) => i.customerId === customerId && i.type === 'sales' && i.status === 'confirmed')
    .slice()
    .sort(
      (a, b) =>
        String(b.date || '').localeCompare(String(a.date || '')) ||
        String(b.createdAt || '').localeCompare(String(a.createdAt || '')) ||
        String(b.id || '').localeCompare(String(a.id || ''))
    );

  for (const inv of custInvoices) {
    for (const it of inv.items || []) {
      const prodId = String(it.productId || '').trim();
      if (!prodId || (cleanProdId && prodId !== cleanProdId)) continue;
      if (it.isFreeGift || it.appliedOfferId || it.giftSourceOfferId || Number(it.offerDiscount || 0) > 0) continue;
      const factor = Math.max(0.0001, Number(it.unitFactor || 1) || 1);
      const rawQty = Number(it.quantity || 0);
      const soldBase = round3Qty(rawQty * factor);
      const budgetKey = `${inv.id}::${prodId}`;
      const budget = Number(returnedBaseBudget.get(budgetKey) || 0);
      const usedRet = Math.min(soldBase, Math.max(0, budget));
      if (usedRet > 0) {
        returnedBaseBudget.set(budgetKey, round3Qty(budget - usedRet));
      }
      const netBase = round3Qty(soldBase - usedRet);
      if (netBase <= 0.0001) continue;
      const netQty = usedRet > 0 ? round3Qty(netBase / factor) : rawQty;

      pushActualEntry(prodId, {
        invoiceId: inv.id,
        price: Number(it.unitPrice || 0),
        quantity: netQty,
        date: String(inv.date || '').split('T')[0],
        invoiceNumber: inv.invoiceNumber || '',
        unit: it.unit || '',
        unitFactor: Number(it.unitFactor || 1) || 1,
        createdAt: inv.createdAt,
      });
    }
  }

  const knownInvoiceNumbers = new Set(
    (invoices || [])
      .filter((i) => i.customerId === customerId)
      .map((i) => String(i.invoiceNumber || '').trim())
      .filter(Boolean)
  );

  const rawLegacy = customer?.priceHistory || {};
  for (const [prodId, entries] of Object.entries(rawLegacy)) {
    if (cleanProdId && prodId !== cleanProdId) continue;
    if (!Array.isArray(entries) || entries.length === 0) continue;
    const existingList = historyMap[prodId] || [];
    if (existingList.length >= 3) continue;
    const validLegacy = entries.filter((entry) => {
      if (typeof entry === 'object' && entry !== null && entry.invoiceNumber) {
        return !knownInvoiceNumbers.has(String(entry.invoiceNumber).trim());
      }
      return existingList.length === 0;
    });
    if (validLegacy.length === 0) continue;
    for (let i = validLegacy.length - 1; i >= 0; i--) {
      const entry = validLegacy[i];
      const normalized: CustomerPriceHistoryEntry =
        typeof entry === 'object' && entry !== null
          ? {
              invoiceId: entry.invoiceId,
              price: Number(entry.price || 0),
              quantity: entry.quantity !== undefined ? Number(entry.quantity || 0) : 0,
              date: String(entry.date || ''),
              invoiceNumber: String(entry.invoiceNumber || 'مسجل مسبقاً'),
              unit: String(entry.unit || ''),
              unitFactor: entry.unitFactor !== undefined ? Number(entry.unitFactor || 1) : 1,
            }
          : {
              price: Number(entry || 0),
              quantity: 0,
              date: String(customer?.createdAt || '').split('T')[0],
              invoiceNumber: 'سجل تاريخي',
              unit: '',
              unitFactor: 1,
            };
      pushActualEntry(prodId, normalized);
    }
  }

  return historyMap;
}

export function mergeServerAndLocalPendingPriceHistory({
  serverMap,
  customerId,
  productId,
  invoices = [],
  invoiceReturns = [],
  customer,
}: {
  serverMap: Record<string, CustomerPriceHistoryEntry[]>;
  customerId: string;
  productId?: string;
  invoices?: Invoice[];
  invoiceReturns?: InvoiceReturn[];
  customer?: Customer | null;
}): Record<string, CustomerPriceHistoryEntry[]> {
  const hasUnsyncedCustInvoices = (invoices || []).some(
    (inv) =>
      inv.customerId === customerId &&
      inv.type === 'sales' &&
      Boolean(inv.syncStatus) &&
      inv.syncStatus !== 'synced'
  );
  const hasUnsyncedCustReturns = (invoiceReturns || []).some(
    (r) =>
      r.type === 'sales_return' &&
      r.partyId === customerId &&
      Boolean((r as any).syncStatus) &&
      (r as any).syncStatus !== 'synced'
  );

  if (!hasUnsyncedCustInvoices && !hasUnsyncedCustReturns) {
    return serverMap || {};
  }

  // Pending offline operations exist on client state -> derive local map + backfill any older server entries
  const localMap = deriveCustomerPriceHistoryFromLocalData({
    customerId,
    productId,
    invoices,
    invoiceReturns,
    customer,
  });

  const merged: Record<string, CustomerPriceHistoryEntry[]> = { ...(serverMap || {}) };
  const localInvIds = new Set(
    (invoices || [])
      .filter((i) => i.customerId === customerId && Boolean(i.syncStatus) && i.syncStatus !== 'synced')
      .map((i) => i.id)
  );
  const offlineReturnedInvIds = new Set(
    (invoiceReturns || [])
      .filter(
        (r) =>
          r.type === 'sales_return' &&
          (!r.partyId || r.partyId === customerId) &&
          Boolean((r as any).syncStatus) &&
          (r as any).syncStatus !== 'synced' &&
          Boolean(r.originalInvoiceId)
      )
      .map((r) => String(r.originalInvoiceId))
  );

  const allPids = new Set<string>([
    ...Object.keys(localMap),
    ...Object.keys(serverMap || {}),
  ]);
  for (const pid of allPids) {
    if (productId && pid !== productId) continue;
    const localEntries = localMap[pid] || [];
    const serverEntries = merged[pid] || [];
    // Combine newest-first, deduplicate by invoiceId/invoiceNumber+price, cap at 3, and keep newest-first consistently.
    // Exclude any server entry whose invoice has pending local edits or offline sales returns (already computed in localEntries)
    const combinedNewestFirst = [
      ...[...localEntries].reverse(),
      ...[...serverEntries]
        .reverse()
        .filter(
          (se) =>
            !se.invoiceId ||
            (!localInvIds.has(se.invoiceId) && !offlineReturnedInvIds.has(se.invoiceId))
        ),
    ].sort(
      (a, b) =>
        String(b.date || '').localeCompare(String(a.date || '')) ||
        String(b.createdAt || '').localeCompare(String(a.createdAt || '')) ||
        String(b.invoiceId || b.invoiceNumber || '').localeCompare(String(a.invoiceId || a.invoiceNumber || ''))
    );

    const outNewestFirst: CustomerPriceHistoryEntry[] = [];
    const seen = new Set<string>();
    for (const entry of combinedNewestFirst) {
      const priceKey = roundCurrency(Number(entry.price || 0)).toFixed(2);
      const opKey = entry.invoiceId
        ? `${entry.invoiceId}::${priceKey}`
        : `${String(entry.invoiceNumber || '').trim()}::${String(entry.date || '').trim()}::${priceKey}`;
      if (seen.has(opKey)) continue;
      seen.add(opKey);
      outNewestFirst.push(entry);
      if (outNewestFirst.length >= 3) break;
    }
    if (outNewestFirst.length > 0) {
      merged[pid] = outNewestFirst;
    } else {
      delete merged[pid];
    }
  }

  return merged;
}

export function formatCustomerPriceHistoryForDisplay({
  entries = [],
  product,
  selectedUnitName,
  sortMode = 'price_asc',
}: {
  entries?: Array<CustomerPriceHistoryEntry | number>;
  product?: Product | null;
  selectedUnitName?: string;
  sortMode?: 'price_asc' | 'newest';
}): DisplayCustomerPriceEntry[] {
  if (!product || !Array.isArray(entries) || entries.length === 0) return [];

  const targetUnitName = selectedUnitName || product.baseUnit;
  const matchedUnit = (product.units || []).find((u) => u.name === targetUnitName);
  const curFactor = targetUnitName === product.baseUnit ? 1 : Number(matchedUnit?.conversionFactor || 1) || 1;

  // Sort by the actual sale date so callers with ascending or unsorted histories
  // still receive the latest three operations. Price sorting is display-only.
  const newestFirst = [...entries].sort((a, b) => {
    if (typeof a === 'number' || typeof b === 'number') return 0;
    return String(b.date || '').localeCompare(String(a.date || ''));
  });

  const mapped = newestFirst
    .slice(0, 3)
    .map((entry): DisplayCustomerPriceEntry => {
      if (typeof entry === 'number') {
        const adj = roundCurrency(entry * curFactor);
        return {
          unitPrice: adj,
          rawPrice: entry,
          quantity: 0,
          unit: product.baseUnit || '',
          unitFactor: 1,
          date: '',
          invoiceNumber: '',
        };
      }
      const histFactor = Number(entry.unitFactor || 1) || 1;
      const rawPrice = Number(entry.price || 0);
      const unitPrice = roundCurrency((rawPrice / histFactor) * curFactor);
      return {
        unitPrice,
        rawPrice,
        quantity: Number(entry.quantity || 0),
        unit: String(entry.unit || (histFactor === 1 ? product.baseUnit : '') || ''),
        unitFactor: histFactor,
        date: String(entry.date || '').trim(),
        invoiceNumber: String(entry.invoiceNumber || '').trim(),
        invoiceId: entry.invoiceId,
      };
    })
    .filter((e) => e.unitPrice > 0);

  if (sortMode === 'newest') {
    return mapped;
  }

  return mapped.sort(
    (a, b) =>
      a.unitPrice - b.unitPrice ||
      String(b.date || '').localeCompare(String(a.date || '')) ||
      String(b.invoiceNumber || '').localeCompare(String(a.invoiceNumber || ''))
  );
}
