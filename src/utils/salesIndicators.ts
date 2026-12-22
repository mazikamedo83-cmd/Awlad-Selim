import type {
  Invoice,
  InvoiceReturn,
  ReportChannelMetrics,
  SalesIndicatorVisibilityMode,
  SalesIndicatorsSettings,
} from '../types';

export const DEFAULT_SALES_INDICATORS_SETTINGS: Required<
  Pick<SalesIndicatorsSettings, 'retailMode' | 'combinedMode'>
> = {
  retailMode: 'auto',
  combinedMode: 'auto',
};

const VALID_MODES: ReadonlySet<SalesIndicatorVisibilityMode> = new Set(['auto', 'show', 'hide']);

export function normalizeSalesIndicatorsSettings(
  raw?: Partial<SalesIndicatorsSettings> | null
): SalesIndicatorsSettings {
  const retailMode: SalesIndicatorVisibilityMode =
    raw?.retailMode && VALID_MODES.has(raw.retailMode) ? raw.retailMode : 'auto';
  const combinedMode: SalesIndicatorVisibilityMode =
    raw?.combinedMode && VALID_MODES.has(raw.combinedMode) ? raw.combinedMode : 'auto';

  return {
    retailMode,
    combinedMode,
    ...(raw?.updatedAt ? { updatedAt: String(raw.updatedAt) } : {}),
    ...(raw?.updatedBy ? { updatedBy: String(raw.updatedBy) } : {}),
  };
}

export interface SalesIndicatorsVisibilityResult {
  showWholesale: true;
  showRetail: boolean;
  showCombined: boolean;
  visibleCount: 1 | 2 | 3;
  gridColsClass: string;
}

/**
 * Computes which sales channel indicators are visible on the main Dashboard.
 * Rules:
 * - Wholesale ('مبيعات الجملة') is ALWAYS visible by default.
 * - Retail ('مبيعات القطاعي'):
 *     - 'show' => visible
 *     - 'hide' => hidden (respects admin's explicit manual hide even when retail sales exist)
 *     - 'auto' => visible iff real non-cancelled retail sales exist
 * - Combined ('الإجمالي للجملة والقطاعي'):
 *     - 'show' => visible
 *     - 'hide' => hidden (respects admin's explicit manual hide even when both channels have sales)
 *     - 'auto' => visible iff real non-cancelled sales exist in BOTH wholesale and retail
 */
export function resolveSalesIndicatorsVisibility(input: {
  settings?: Partial<SalesIndicatorsSettings> | null;
  hasWholesaleSales: boolean;
  hasRetailSales: boolean;
}): SalesIndicatorsVisibilityResult {
  const cfg = normalizeSalesIndicatorsSettings(input.settings);
  const showWholesale: true = true;
  const showRetail =
    cfg.retailMode === 'show'
      ? true
      : cfg.retailMode === 'hide'
      ? false
      : Boolean(input.hasRetailSales);
  const showCombined =
    cfg.combinedMode === 'show'
      ? true
      : cfg.combinedMode === 'hide'
      ? false
      : Boolean(input.hasWholesaleSales && input.hasRetailSales);

  const visibleCount = (1 + (showRetail ? 1 : 0) + (showCombined ? 1 : 0)) as 1 | 2 | 3;
  const gridColsClass =
    visibleCount === 1
      ? 'grid-cols-1'
      : visibleCount === 2
      ? 'grid-cols-1 sm:grid-cols-2'
      : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3';

  return {
    showWholesale,
    showRetail,
    showCombined,
    visibleCount,
    gridColsClass,
  };
}

export type ChannelBreakdownBuckets = {
  wholesale: ReportChannelMetrics;
  retail: ReportChannelMetrics;
  combined: ReportChannelMetrics;
};

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

function makeEmptyBucket(): ReportChannelMetrics {
  return {
    invoicesCount: 0,
    returnsCount: 0,
    salesTotal: 0,
    discounts: 0,
    returnsTotal: 0,
    netSales: 0,
    salesCogs: 0,
    returnsCogs: 0,
    netCogs: 0,
    salesProfit: 0,
    returnsProfit: 0,
    netProfit: 0,
    profitMarginPct: 0,
  };
}

/**
 * Strictly read-only fallback used ONLY while the authoritative `/api/reports/comprehensive`
 * response is loading or when offline. Mirrors the exact exclusion rules:
 * - Only `type === 'sales'` and `status === 'confirmed'` invoices (never cancelled or draft).
 * - Only `type === 'sales_return'` returns (if not cancelled).
 * - Zero double-counting; `combined === wholesale + retail`.
 */
export function computeFallbackChannelBreakdown(
  invoices: Invoice[],
  returns: InvoiceReturn[],
  startStr: string,
  endStr: string
): ChannelBreakdownBuckets {
  const wholesale = makeEmptyBucket();
  const retail = makeEmptyBucket();

  const seenInvoiceIds = new Set<string>();
  for (const inv of invoices || []) {
    if (!inv || inv.type !== 'sales' || inv.status !== 'confirmed') continue;
    const day = (inv.date || '').slice(0, 10);
    if (!day || day < startStr || day > endStr) continue;
    if (inv.id && seenInvoiceIds.has(inv.id)) continue;
    if (inv.id) seenInvoiceIds.add(inv.id);

    const bucket = inv.saleChannel === 'retail' ? retail : wholesale;
    bucket.invoicesCount += 1;
    bucket.salesTotal = round2(bucket.salesTotal + Number(inv.grandTotal || 0));
    bucket.discounts = round2(bucket.discounts + Number(inv.discountTotal || 0));
  }

  const seenReturnIds = new Set<string>();
  for (const ret of returns || []) {
    if (!ret || ret.type !== 'sales_return') continue;
    const day = (ret.date || '').slice(0, 10);
    if (!day || day < startStr || day > endStr) continue;
    if (ret.id && seenReturnIds.has(ret.id)) continue;
    if (ret.id) seenReturnIds.add(ret.id);

    const origInv = ret.originalInvoiceId
      ? invoices.find((i) => i.id === ret.originalInvoiceId)
      : undefined;
    const retSaleChannel = (ret as InvoiceReturn & { saleChannel?: string }).saleChannel;
    const bucket =
      retSaleChannel === 'retail' || origInv?.saleChannel === 'retail' ? retail : wholesale;
    bucket.returnsCount += 1;
    bucket.returnsTotal = round2(bucket.returnsTotal + Number(ret.grandTotal || 0));
  }

  wholesale.netSales = round2(wholesale.salesTotal - wholesale.returnsTotal);
  retail.netSales = round2(retail.salesTotal - retail.returnsTotal);

  const combined: ReportChannelMetrics = {
    invoicesCount: wholesale.invoicesCount + retail.invoicesCount,
    returnsCount: wholesale.returnsCount + retail.returnsCount,
    salesTotal: round2(wholesale.salesTotal + retail.salesTotal),
    discounts: round2(wholesale.discounts + retail.discounts),
    returnsTotal: round2(wholesale.returnsTotal + retail.returnsTotal),
    netSales: round2(wholesale.netSales + retail.netSales),
    salesCogs: 0,
    returnsCogs: 0,
    netCogs: 0,
    salesProfit: 0,
    returnsProfit: 0,
    netProfit: 0,
    profitMarginPct: 0,
  };

  return { wholesale, retail, combined };
}

/**
 * Determines whether a channel has real active (confirmed, non-cancelled) sales.
 * Checks invoice count (> 0) from the channel breakdown so cancelled/draft invoices
 * are never counted as activity.
 */
export function hasActiveChannelSales(
  bucket?: Partial<ReportChannelMetrics> | null
): boolean {
  if (!bucket) return false;
  return Number(bucket.invoicesCount || 0) > 0;
}
