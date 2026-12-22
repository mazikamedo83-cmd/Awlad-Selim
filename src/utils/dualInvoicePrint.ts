import type {
  Invoice,
  InvoiceItem,
  InvoiceReturn,
  Product,
  ProductCategory,
  ProductGroup,
  Representative,
  SystemSettings,
  Warehouse,
} from '../types';
import { OFFICIAL_LOGO_PATH, COMPANY_NAME_EN, resolveDisplayCompanyName } from './branding';

export type DualPrintFormat = 'a4' | 'thermal80' | 'thermal58';

export interface DualInvoiceBuildContext {
  products?: Product[];
  productGroups?: ProductGroup[];
  categories?: ProductCategory[];
  representatives?: Representative[];
  warehouses?: Warehouse[];
  invoiceReturns?: InvoiceReturn[];
  customerPhone?: string;
  customerAddress?: string;
  lang?: 'ar' | 'en';
  currencyLabel?: string;
  /**
   * Grouping mode for the dual invoice bundle:
   * - 'department' (default for backward compatibility): groups by main product department.
   * - 'company': groups by product manufacturer / brand company (prod.brand / brandId).
   */
  groupBy?: 'department' | 'company';
  /**
   * Optional per-company unit price override applied ONLY to this dual-invoice view/calculation
   * (never mutates database product base prices). Key: `${companyId}::${unit}` or `${companyId}`.
   */
  companyPriceOverrides?: Record<string, number>;
  /** Optional customer account balances for printing only (never mutates DB balances) */
  previousBalance?: number;
  currentBalance?: number;
  /** Optional issue timestamp & cashier/user name */
  issueTime?: string;
  issuedBy?: string;
  isReprint?: boolean;
}

export interface RepPrepItemRow {
  productId: string;
  productName: string;
  productCode: string;
  barcode: string;
  image?: string;
  brand: string;
  departmentId: string;
  departmentName: string;
  groupName: string;
  classification: string;
  unit: string;
  quantity: number;
  returnedQty: number;
  unitPrice: number;
  discount: number;
  total: number;
  isFreeGift: boolean;
  notes?: string;
}

export interface RepPrepDepartmentSection {
  departmentId: string;
  departmentName: string;
  items: RepPrepItemRow[];
  departmentSubtotal: number;
}

export interface RepPreparationInvoice {
  kind: 'rep_preparation';
  groupBy: 'department' | 'company';
  invoiceId: string;
  invoiceNumber: string;
  operationId?: string;
  date: string;
  status: Invoice['status'];
  statusLabel: string;
  saleChannel: 'wholesale' | 'retail';
  saleChannelLabel: string;
  paymentTypeLabel: string;
  customerName: string;
  customerPhone?: string;
  customerAddress?: string;
  representativeName?: string;
  representativePhone?: string;
  warehouseName?: string;
  branchName?: string;
  branchNumber?: string;
  sections: RepPrepDepartmentSection[];
  itemsCount: number;
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  grandTotal: number;
  paidAmount: number;
  remainingAmount: number;
  previousBalance?: number;
  currentBalance?: number;
  issueTime?: string;
  issuedBy?: string;
  isReprint?: boolean;
  notes?: string;
  currencyLabel: string;
}

export interface CustomerConsolidatedUnitQty {
  unit: string;
  quantity: number;
  unitPrice?: number;
  lineTotal?: number;
}

export interface CustomerConsolidatedRow {
  departmentId: string;
  departmentName: string;
  grossTotal: number;
  lineDiscountTotal: number;
  allocatedInvoiceDiscount: number;
  allocatedTax: number;
  netTotal: number;
  /**
   * Separate quantities per unit — NEVER sums mismatched units into one number.
   * Only populated when the department/company contains items with valid units.
   */
  unitQuantities: CustomerConsolidatedUnitQty[];
  hasMixedUnits: boolean;
  /** Effective unit price when all items share one unit (or safe converted base unit). */
  effectiveUnitPrice?: number;
  /** Display quantity label (e.g. '15 كرتونة') when unambiguous. */
  totalQtyDisplay?: number;
  displayUnit?: string;
}

export interface CustomerConsolidatedInvoice {
  kind: 'customer_consolidated';
  groupBy: 'department' | 'company';
  invoiceId: string;
  invoiceNumber: string;
  operationId?: string;
  date: string;
  status: Invoice['status'];
  statusLabel: string;
  saleChannel: 'wholesale' | 'retail';
  saleChannelLabel: string;
  paymentTypeLabel: string;
  customerName: string;
  customerPhone?: string;
  customerAddress?: string;
  representativeName?: string;
  warehouseName?: string;
  branchName?: string;
  branchNumber?: string;
  rows: CustomerConsolidatedRow[];
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  grandTotal: number;
  paidAmount: number;
  remainingAmount: number;
  previousBalance?: number;
  currentBalance?: number;
  issueTime?: string;
  issuedBy?: string;
  isReprint?: boolean;
  reconciliationDelta: number;
  isReconciled: boolean;
  currencyLabel: string;
}

export interface DualInvoiceBundle {
  repInvoice: RepPreparationInvoice;
  customerInvoice: CustomerConsolidatedInvoice;
}

function round2(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function toCents(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

/**
 * Exact penny/piaster proportional allocation using the largest-remainder method.
 * Guarantees that sum(allocated) === targetTotal with zero drift.
 */
function allocateAmountByWeights(targetAmount: number, weights: number[]): number[] {
  const count = weights.length;
  if (count === 0) return [];
  const targetCents = toCents(targetAmount);
  if (targetCents === 0) return new Array(count).fill(0);

  const safeWeights = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  const totalWeight = safeWeights.reduce((acc, w) => acc + w, 0);

  if (totalWeight <= 0) {
    const out = new Array(count).fill(0);
    out[0] = targetCents / 100;
    return out;
  }

  const raw = safeWeights.map((w, idx) => {
    const exact = (targetCents * w) / totalWeight;
    const floored = exact >= 0 ? Math.floor(exact) : Math.ceil(exact);
    return { idx, floored, rem: exact - floored, weight: w };
  });

  let allocatedSum = raw.reduce((acc, r) => acc + r.floored, 0);
  let diff = targetCents - allocatedSum;

  const sorted = [...raw].sort((a, b) => {
    if (diff >= 0) {
      if (b.rem !== a.rem) return b.rem - a.rem;
    } else {
      if (a.rem !== b.rem) return a.rem - b.rem;
    }
    return b.weight - a.weight || a.idx - b.idx;
  });

  let cursor = 0;
  const step = diff >= 0 ? 1 : -1;
  while (diff !== 0 && sorted.length > 0) {
    sorted[cursor % sorted.length].floored += step;
    diff -= step;
    cursor += 1;
  }

  const result = new Array(count).fill(0);
  for (const r of raw) {
    result[r.idx] = r.floored / 100;
  }
  return result;
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveStatusLabel(status: Invoice['status'], lang: 'ar' | 'en'): string {
  if (status === 'draft') return lang === 'en' ? 'Draft (Unconfirmed)' : 'مسودة غير معتمدة';
  if (status === 'cancelled') return lang === 'en' ? 'Cancelled' : 'ملغاة';
  return lang === 'en' ? 'Confirmed' : 'معتمدة';
}

function resolveChannelLabel(channel: 'wholesale' | 'retail', lang: 'ar' | 'en'): string {
  if (channel === 'retail') return lang === 'en' ? 'Retail' : 'قطاعي';
  return lang === 'en' ? 'Wholesale' : 'جملة';
}

function resolvePaymentLabel(paymentType: Invoice['paymentType'], lang: 'ar' | 'en'): string {
  if (paymentType === 'cash') return lang === 'en' ? 'Cash' : 'نقدي';
  if (paymentType === 'credit') return lang === 'en' ? 'Credit' : 'آجل';
  return lang === 'en' ? 'Partial' : 'جزئي';
}

function computeReturnedQtyByProductAndUnit(
  invoiceId: string,
  invoiceReturns: InvoiceReturn[] = []
): Map<string, number> {
  const map = new Map<string, number>();
  for (const ret of invoiceReturns) {
    if (!ret || ret.type !== 'sales_return' || ret.originalInvoiceId !== invoiceId) continue;
    for (const it of ret.items || []) {
      const key = `${it.productId}::${String(it.unit || '').trim()}`;
      map.set(key, round2((map.get(key) || 0) + Number(it.quantity || 0)));
    }
  }
  return map;
}

function resolveItemTaxonomy(
  item: InvoiceItem,
  productMap: Map<string, Product>,
  groupMap: Map<string, ProductGroup>,
  categoryMap: Map<string, ProductCategory>,
  lang: 'ar' | 'en'
): {
  departmentId: string;
  departmentName: string;
  groupName: string;
  classification: string;
  brand: string;
  code: string;
  barcode: string;
  image?: string;
} {
  const prod = productMap.get(item.productId);
  const cat =
    (item.categoryId ? categoryMap.get(item.categoryId) : undefined) ||
    (prod?.categoryId ? categoryMap.get(prod.categoryId) : undefined);
  const grp =
    (item.groupId ? groupMap.get(item.groupId) : undefined) ||
    (prod?.groupId ? groupMap.get(prod.groupId) : undefined) ||
    (cat?.groupId ? groupMap.get(cat.groupId) : undefined);

  const fallbackDeptLabel = lang === 'en' ? 'Uncategorized' : 'أصناف غير مصنفة';
  // Strictly resolve actual main department from product_groups / snapshot (zero hardcoded names)
  const resolvedDeptName = (
    grp?.name ||
    item.groupName ||
    prod?.groupName ||
    cat?.name ||
    item.categoryName ||
    prod?.category ||
    ''
  ).trim();
  const departmentName = resolvedDeptName || fallbackDeptLabel;
  const departmentId = grp?.id || item.groupId || prod?.groupId || (resolvedDeptName ? `dept:${resolvedDeptName.toLowerCase()}` : 'dept:uncategorized');
  const groupName = (cat?.name || item.categoryName || prod?.category || '').trim();
  const classification = [prod?.class1?.trim(), prod?.class2?.trim(), prod?.color?.trim(), prod?.size?.trim()]
    .filter(Boolean)
    .join(' / ');
  const brand = (prod?.brand || '').trim();
  const code = (item.productCode || prod?.code || '').trim();
  const barcode = (item.barcode || prod?.barcode || '').trim();
  const image = (prod?.image || prod?.imageUrl || '').trim() || undefined;

  return {
    departmentId,
    departmentName,
    groupName,
    classification,
    brand,
    code,
    barcode,
    image,
  };
}

/**
 * Pure builder producing BOTH linked documents from ONE single sales invoice:
 * 1) repInvoice (Representative Preparation Invoice) — full item details organized by department.
 * 2) customerInvoice (Customer Consolidated Invoice) — department totals ONLY, exact reconciliation.
 */
export function buildDualInvoiceDocuments(
  invoice: Invoice,
  context: DualInvoiceBuildContext = {}
): DualInvoiceBundle {
  const lang: 'ar' | 'en' = context.lang === 'en' ? 'en' : 'ar';
  const groupBy: 'department' | 'company' = context.groupBy === 'company' ? 'company' : 'department';
  const currencyLabel = context.currencyLabel || (lang === 'en' ? 'EGP' : 'ج.م');
  const overrides = context.companyPriceOverrides || {};

  const productMap = new Map((context.products || []).map((p) => [p.id, p]));
  const groupMap = new Map((context.productGroups || []).map((g) => [g.id, g]));
  const categoryMap = new Map((context.categories || []).map((c) => [c.id, c]));
  const repObj = invoice.representativeId
    ? (context.representatives || []).find((r) => r.id === invoice.representativeId)
    : invoice.representativeName
    ? (context.representatives || []).find((r) => r.name === invoice.representativeName)
    : undefined;
  const warehouseObj = (context.warehouses || []).find((w) => w.id === invoice.warehouseId);

  const returnedMap = computeReturnedQtyByProductAndUnit(invoice.id, context.invoiceReturns);
  const saleChannel: 'wholesale' | 'retail' = invoice.saleChannel === 'retail' ? 'retail' : 'wholesale';

  // Preserve department display order according to productGroups.sortOrder
  const groupOrderMap = new Map<string, number>();
  (context.productGroups || []).forEach((g, idx) => {
    groupOrderMap.set(g.id, Number.isFinite(Number(g.sortOrder)) ? Number(g.sortOrder) : idx);
  });

  // 1) Build detailed rep preparation items grouped by main department OR company/brand
  const sectionMap = new Map<string, RepPrepDepartmentSection>();
  const deptAggMap = new Map<
    string,
    {
      departmentId: string;
      departmentName: string;
      grossTotal: number;
      lineDiscountTotal: number;
      lineNetTotal: number;
      unitQtyMap: Map<string, number>;
      unitTotalMap: Map<string, number>;
      baseUnitsSeen: Set<string>;
      allConvertibleToBase: boolean;
      totalBaseQty: number;
    }
  >();

  let sumLineGross = 0;
  let sumLineDiscounts = 0;
  let sumLineNet = 0;

  for (const item of invoice.items || []) {
    const prod = productMap.get(item.productId);
    const tax = resolveItemTaxonomy(item, productMap, groupMap, categoryMap, lang);
    const fallbackCompanyLabel = lang === 'en' ? 'Unspecified Company' : 'غير محددة الشركة';
    const companyNameResolved = tax.brand || fallbackCompanyLabel;
    const companyIdResolved = prod?.brandId?.trim()
      ? `co:${prod.brandId.trim()}`
      : tax.brand
      ? `co:${tax.brand.toLowerCase()}`
      : 'co:unspecified';

    const bucketId = groupBy === 'company' ? companyIdResolved : tax.departmentId;
    const bucketName = groupBy === 'company' ? companyNameResolved : tax.departmentName;

    const unitKey = String(item.unit || '').trim() || (lang === 'en' ? 'unit' : 'وحدة');
    const overrideKeySpecific = `${bucketId}::${unitKey}`;
    const hasOverride =
      groupBy === 'company' &&
      !item.isFreeGift &&
      (Number.isFinite(Number(overrides[overrideKeySpecific])) ||
        Number.isFinite(Number(overrides[bucketId])));
    const overrideUnitPrice = hasOverride
      ? round2(
          Number.isFinite(Number(overrides[overrideKeySpecific]))
            ? Number(overrides[overrideKeySpecific])
            : Number(overrides[bucketId])
        )
      : undefined;

    const qty = Number(item.quantity || 0);
    const unitPrice = overrideUnitPrice !== undefined ? Math.max(0, overrideUnitPrice) : round2(item.unitPrice);
    const lineDiscount = round2(item.discount || 0);
    const lineGross = round2(item.isFreeGift ? 0 : qty * unitPrice);
    const lineNet = round2(
      overrideUnitPrice !== undefined
        ? Math.max(0, lineGross - lineDiscount)
        : item.total !== undefined && item.total !== null
        ? Number(item.total)
        : Math.max(0, lineGross - lineDiscount)
    );
    const returnedQty = returnedMap.get(`${item.productId}::${String(item.unit || '').trim()}`) || 0;

    sumLineGross = round2(sumLineGross + lineGross);
    sumLineDiscounts = round2(sumLineDiscounts + lineDiscount);
    sumLineNet = round2(sumLineNet + lineNet);

    const repRow: RepPrepItemRow = {
      productId: item.productId,
      productName: item.productName,
      productCode: tax.code,
      barcode: tax.barcode,
      image: tax.image,
      brand: tax.brand,
      departmentId: tax.departmentId,
      departmentName: tax.departmentName,
      groupName: tax.groupName,
      classification: tax.classification,
      unit: item.unit,
      quantity: qty,
      returnedQty,
      unitPrice,
      discount: lineDiscount,
      total: lineNet,
      isFreeGift: Boolean(item.isFreeGift),
      notes: item.isFreeGift
        ? lang === 'en' ? 'Free gift / Offer item' : 'صنف هدية / عرض'
        : undefined,
    };

    let section = sectionMap.get(bucketId);
    if (!section) {
      section = {
        departmentId: bucketId,
        departmentName: bucketName,
        items: [],
        departmentSubtotal: 0,
      };
      sectionMap.set(bucketId, section);
    }
    section.items.push(repRow);
    section.departmentSubtotal = round2(section.departmentSubtotal + lineNet);

    let agg = deptAggMap.get(bucketId);
    if (!agg) {
      agg = {
        departmentId: bucketId,
        departmentName: bucketName,
        grossTotal: 0,
        lineDiscountTotal: 0,
        lineNetTotal: 0,
        unitQtyMap: new Map<string, number>(),
        unitTotalMap: new Map<string, number>(),
        baseUnitsSeen: new Set<string>(),
        allConvertibleToBase: true,
        totalBaseQty: 0,
      };
      deptAggMap.set(bucketId, agg);
    }
    agg.grossTotal = round2(agg.grossTotal + lineGross);
    agg.lineDiscountTotal = round2(agg.lineDiscountTotal + lineDiscount);
    agg.lineNetTotal = round2(agg.lineNetTotal + lineNet);
    agg.unitQtyMap.set(unitKey, round2((agg.unitQtyMap.get(unitKey) || 0) + qty));
    agg.unitTotalMap.set(unitKey, round2((agg.unitTotalMap.get(unitKey) || 0) + lineGross));

    const itemBaseUnit = (prod?.baseUnit || '').trim();
    const itemFactor = Number(item.unitFactor || 0);
    if (itemBaseUnit && Number.isFinite(itemFactor) && itemFactor > 0) {
      agg.baseUnitsSeen.add(itemBaseUnit);
      agg.totalBaseQty = round2(agg.totalBaseQty + qty * itemFactor);
    } else {
      agg.allConvertibleToBase = false;
    }
  }

  const sortByDeptOrder = (a: { departmentId: string; departmentName: string }, b: { departmentId: string; departmentName: string }) => {
    if (groupBy === 'department') {
      const oa = groupOrderMap.has(a.departmentId) ? groupOrderMap.get(a.departmentId)! : 999999;
      const ob = groupOrderMap.has(b.departmentId) ? groupOrderMap.get(b.departmentId)! : 999999;
      if (oa !== ob) return oa - ob;
    }
    return a.departmentName.localeCompare(b.departmentName, 'ar');
  };

  const sections = Array.from(sectionMap.values()).sort(sortByDeptOrder);
  const orderedAggs = Array.from(deptAggMap.values()).sort(sortByDeptOrder);

  const hasAnyOverride =
    groupBy === 'company' &&
    Object.keys(overrides).some((k) => Number.isFinite(Number(overrides[k])));

  const invoiceDiscountTotal = round2(invoice.discountTotal || 0);
  const invoiceTaxTotal = round2(invoice.taxTotal || 0);
  const lineDiscountDelta = Math.max(0, round2(invoiceDiscountTotal - sumLineDiscounts));

  const invoiceSubtotal = hasAnyOverride ? sumLineGross : round2(invoice.subtotal !== undefined ? invoice.subtotal : sumLineGross);
  const invoiceGrandTotal = hasAnyOverride
    ? round2(Math.max(0, sumLineNet - lineDiscountDelta + invoiceTaxTotal))
    : round2(invoice.grandTotal);
  const invoicePaid = round2(invoice.paidAmount || 0);
  const invoiceRemaining = hasAnyOverride
    ? round2(Math.max(0, invoiceGrandTotal - invoicePaid))
    : round2(invoice.remainingAmount || 0);

  // Proportional exact allocation of invoice-level discount delta & tax & adjustments
  // Notice: discountTotal on invoice may include line discounts + cart-level discount.
  const weights = orderedAggs.map((a) => (a.lineNetTotal > 0 ? a.lineNetTotal : Math.max(0, a.grossTotal)));
  const allocatedInvDiscounts = allocateAmountByWeights(lineDiscountDelta, weights);
  const allocatedTaxes = allocateAmountByWeights(invoiceTaxTotal, weights);

  const preAdjustNetSum = round2(
    orderedAggs.reduce(
      (acc, a, idx) => acc + a.lineNetTotal - allocatedInvDiscounts[idx] + allocatedTaxes[idx],
      0
    )
  );
  // Any rounding or unrecorded adjustment difference is distributed proportionally so sum === grandTotal exactly
  const adjustmentDelta = round2(invoiceGrandTotal - preAdjustNetSum);
  const allocatedAdjustments = allocateAmountByWeights(adjustmentDelta, weights);

  const customerRows: CustomerConsolidatedRow[] = orderedAggs.map((agg, idx) => {
    const unitQuantities: CustomerConsolidatedUnitQty[] = Array.from(agg.unitQtyMap.entries()).map(
      ([unit, quantity]) => {
        const lineTotal = round2(agg.unitTotalMap.get(unit) || 0);
        const unitPrice = quantity > 0 ? round2(lineTotal / quantity) : 0;
        return { unit, quantity, unitPrice, lineTotal };
      }
    );
    const hasMixedUnits = unitQuantities.length > 1;
    const netTotal = round2(
      agg.lineNetTotal - allocatedInvDiscounts[idx] + allocatedTaxes[idx] + allocatedAdjustments[idx]
    );

    // Safe single-unit display OR approved base-unit conversion ONLY when unambiguous
    let totalQtyDisplay: number | undefined;
    let displayUnit: string | undefined;
    let effectiveUnitPrice: number | undefined;

    if (!hasMixedUnits && unitQuantities.length === 1) {
      totalQtyDisplay = unitQuantities[0].quantity;
      displayUnit = unitQuantities[0].unit;
      effectiveUnitPrice =
        totalQtyDisplay > 0 ? round2(agg.grossTotal / totalQtyDisplay) : undefined;
    } else if (hasMixedUnits && agg.allConvertibleToBase && agg.baseUnitsSeen.size === 1 && agg.totalBaseQty > 0) {
      totalQtyDisplay = agg.totalBaseQty;
      displayUnit = Array.from(agg.baseUnitsSeen)[0];
      effectiveUnitPrice = round2(agg.grossTotal / agg.totalBaseQty);
    }

    return {
      departmentId: agg.departmentId,
      departmentName: agg.departmentName,
      grossTotal: agg.grossTotal,
      lineDiscountTotal: agg.lineDiscountTotal,
      allocatedInvoiceDiscount: allocatedInvDiscounts[idx],
      allocatedTax: allocatedTaxes[idx],
      netTotal,
      unitQuantities,
      hasMixedUnits,
      effectiveUnitPrice,
      totalQtyDisplay,
      displayUnit,
    };
  });

  const customerNetSum = round2(customerRows.reduce((acc, r) => acc + r.netTotal, 0));
  const reconciliationDelta = round2(invoiceGrandTotal - customerNetSum);
  const isReconciled = Math.abs(reconciliationDelta) < 0.01;

  const commonHeader = {
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    operationId: invoice.operationId,
    date: invoice.date,
    status: invoice.status,
    statusLabel: resolveStatusLabel(invoice.status, lang),
    saleChannel,
    saleChannelLabel: resolveChannelLabel(saleChannel, lang),
    paymentTypeLabel: resolvePaymentLabel(invoice.paymentType, lang),
    customerName: invoice.customerName || (lang === 'en' ? 'Walk-in Customer' : 'عميل نقدي'),
    customerPhone: invoice.customerPhone || context.customerPhone || undefined,
    customerAddress: context.customerAddress || undefined,
    representativeName: invoice.representativeName || repObj?.name || undefined,
    warehouseName: invoice.warehouseName || warehouseObj?.name || undefined,
    subtotal: invoiceSubtotal,
    discountTotal: invoiceDiscountTotal,
    taxTotal: invoiceTaxTotal,
    grandTotal: invoiceGrandTotal,
    paidAmount: invoicePaid,
    remainingAmount: invoiceRemaining,
    previousBalance: context.previousBalance !== undefined ? round2(context.previousBalance) : undefined,
    currentBalance: context.currentBalance !== undefined ? round2(context.currentBalance) : undefined,
    issueTime: context.issueTime || (invoice.createdAt ? new Date(invoice.createdAt).toLocaleTimeString(lang === 'en' ? 'en-US' : 'ar-EG', { hour: '2-digit', minute: '2-digit' }) : undefined),
    issuedBy: context.issuedBy || invoice.createdBy || undefined,
    isReprint: Boolean(context.isReprint),
    currencyLabel,
  };

  return {
    repInvoice: {
      kind: 'rep_preparation',
      groupBy,
      ...commonHeader,
      representativePhone: repObj?.phone || undefined,
      sections,
      itemsCount: (invoice.items || []).length,
      notes: invoice.notes || undefined,
    },
    customerInvoice: {
      kind: 'customer_consolidated',
      groupBy,
      ...commonHeader,
      rows: customerRows,
      reconciliationDelta,
      isReconciled,
    },
  };
}

function getLogoSrc(settings?: Partial<SystemSettings> | null): string {
  const showLogo = settings?.extraSettings?.invoiceTemplate?.showLogo !== false;
  if (!showLogo) return '';
  if (typeof window !== 'undefined' && window.location.origin && !window.location.origin.startsWith('capacitor://')) {
    return `${window.location.origin}${OFFICIAL_LOGO_PATH}`;
  }
  return OFFICIAL_LOGO_PATH;
}

function buildStatusBannerHtml(status: Invoice['status'], lang: 'ar' | 'en'): string {
  if (status === 'cancelled') {
    const text =
      lang === 'en'
        ? 'CANCELLED INVOICE — NOT AN ACTIVE SALE / DO NOT DISPATCH OR COLLECT'
        : 'فاتورة ملغاة — لا يُعتد بها كعملية بيع نشطة ولا يتم الصرف أو التحصيل بموجبها';
    return `<div class="status-banner cancelled">${escapeHtml(text)}</div>`;
  }
  if (status === 'draft') {
    const text =
      lang === 'en'
        ? 'UNCONFIRMED DRAFT — FOR PREPARATION REVIEW ONLY'
        : 'مسودة غير معتمدة — للمراجعة فقط ولا يُعتد بها كفاتورة نهائية';
    return `<div class="status-banner draft">${escapeHtml(text)}</div>`;
  }
  return '';
}

interface ThermalLayoutCssOptions {
  printableWidthMm?: number;
  bottomFeedMm?: number;
  fontScale?: number;
}

function basePrintCss(
  dir: 'rtl' | 'ltr',
  format: DualPrintFormat,
  opts: ThermalLayoutCssOptions = {}
): string {
  const isThermal = format === 'thermal80' || format === 'thermal58';
  const paperMm = format === 'thermal58' ? 58 : 80;
  const defaultInnerMm = format === 'thermal58' ? 48 : 72; // XP-Q805K: 72mm / 576 dots @ 203 DPI
  const innerMm = isThermal
    ? Math.max(42, Math.min(paperMm - 2, Number(opts.printableWidthMm || defaultInnerMm)))
    : 210;
  const sideMarginMm = isThermal ? Math.max(0, Math.round(((paperMm - innerMm) / 2) * 10) / 10) : 10;
  const bottomFeedMm = isThermal ? Math.max(5, Math.min(25, Number(opts.bottomFeedMm ?? 8))) : 0;
  const fontScale = Number.isFinite(Number(opts.fontScale))
    ? Math.max(0.85, Math.min(1.35, Number(opts.fontScale)))
    : 1;
  const pageSize =
    format === 'thermal80' ? '80mm auto' : format === 'thermal58' ? '58mm auto' : 'A4';
  const pageMargin = isThermal ? `0mm ${sideMarginMm}mm` : '10mm';
  const bodyWidth = isThermal ? `${innerMm}mm` : '100%';
  const basePx = format === 'thermal58' ? 9.5 : format === 'thermal80' ? 11 : 11.5;
  const fontSize = `${Math.round(basePx * fontScale * 10) / 10}px`;
  const textAlign = dir === 'ltr' ? 'left' : 'right';

  return `
    @page { size: ${pageSize}; margin: ${pageMargin}; }
    * { box-sizing: border-box; font-family: 'Cairo', 'Segoe UI', Tahoma, Arial, sans-serif; }
    html, body { margin: 0; padding: 0; height: auto !important; overflow: visible !important; background: #fff; color: #000; color-scheme: light; direction: ${dir}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { width: ${bodyWidth}; max-width: ${bodyWidth}; margin: 0 auto; padding: ${isThermal ? `1.5mm 1mm ${bottomFeedMm}mm 1mm` : '6px'}; font-size: ${fontSize}; line-height: 1.42; }
    .doc-header { display: flex; justify-content: space-between; align-items: center; gap: 8px; border-bottom: 2px solid #001868; padding-bottom: 6px; margin-bottom: 8px; ${isThermal ? 'flex-direction: column; text-align: center; border-bottom-color: #000;' : ''} }
    .brand-block { display: flex; align-items: center; gap: 8px; ${isThermal ? 'flex-direction: column; justify-content: center; gap: 3px;' : ''} }
    .brand-logo { max-height: ${isThermal ? '34px' : '48px'}; max-width: ${isThermal ? '90px' : '130px'}; object-fit: contain; }
    .brand-name { margin: 0; font-size: ${isThermal ? '13px' : '18px'}; font-weight: 900; color: #001868; }
    .brand-sub { margin: 1px 0 0; font-size: ${isThermal ? '9px' : '10.5px'}; color: #475569; }
    .doc-badge { background: #EEF3FA; border: 1.5px solid #001868; border-radius: 6px; padding: ${isThermal ? '4px 8px' : '6px 12px'}; text-align: center; min-width: ${isThermal ? 'auto' : '170px'}; }
    .doc-badge .doc-kind { display: block; font-weight: 900; color: #001868; font-size: ${isThermal ? '11px' : '12.5px'}; }
    .doc-badge .doc-num { display: block; font-family: monospace; font-weight: 900; color: #C80000; font-size: ${isThermal ? '11.5px' : '14px'}; margin-top: 2px; }
    .status-banner { text-align: center; font-weight: 900; padding: 6px 8px; border-radius: 6px; margin-bottom: 8px; font-size: ${isThermal ? '9.5px' : '11.5px'}; }
    .status-banner.cancelled { background: #fef2f2; border: 2px solid #dc2626; color: #991b1b; }
    .status-banner.draft { background: #fffbeb; border: 1.5px dashed #d97706; color: #92400e; }
    .meta-grid { display: grid; grid-template-columns: ${isThermal ? '1fr' : 'repeat(3, 1fr)'}; gap: ${isThermal ? '3px' : '6px 10px'}; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 6px; padding: ${isThermal ? '6px' : '8px 10px'}; margin-bottom: 10px; font-size: ${isThermal ? '9.5px' : '11px'}; }
    .meta-item { display: flex; gap: 4px; flex-wrap: wrap; }
    .meta-label { color: #64748b; font-weight: 700; }
    .dept-section { margin-bottom: 10px; }
    .dept-title { background: #EEF3FA; border: 1px solid #C6D5EE; border-${dir === 'ltr' ? 'left' : 'right'}: 4px solid #001868; padding: 4px 8px; font-weight: 900; color: #001868; font-size: ${isThermal ? '10.5px' : '12px'}; display: flex; justify-content: space-between; page-break-after: avoid; break-after: avoid; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 6px; }
    thead { display: table-header-group; }
    tr { page-break-inside: avoid; break-inside: avoid; }
    th { background: #001868; color: #fff; padding: ${isThermal ? '3px 2px' : '5px 6px'}; border: 1px solid #001868; text-align: ${textAlign}; font-size: ${isThermal ? '8.5px' : '10.5px'}; font-weight: 800; }
    td { padding: ${isThermal ? '3px 2px' : '5px 6px'}; border: 1px solid #cbd5e1; text-align: ${textAlign}; vertical-align: middle; font-size: ${isThermal ? '8.8px' : '10.5px'}; }
    tbody tr:nth-child(even) td { background: #f8fafc; }
    .num { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; text-align: center; white-space: nowrap; }
    .prod-cell { display: flex; align-items: center; gap: 6px; }
    .prod-thumb { width: 28px; height: 28px; object-fit: contain; border: 1px solid #e2e8f0; border-radius: 4px; background: #fff; flex-shrink: 0; }
    .sub-detail { display: block; font-size: 9.2px; color: #475569; margin-top: 1px; }
    .gift-badge { display: inline-block; background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; font-size: 8.5px; font-weight: 800; padding: 0 4px; border-radius: 3px; margin-top: 2px; }
    .ret-badge { display: inline-block; background: #fef2f2; color: #991b1b; border: 1px solid #fecaca; font-size: 8.5px; font-weight: 800; padding: 0 4px; border-radius: 3px; margin-top: 2px; }
    .summary-wrap { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; margin-top: 10px; page-break-inside: avoid; break-inside: avoid; ${isThermal ? 'flex-direction: column;' : ''} }
    .notes-box { flex: 1; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px; font-size: 10.5px; }
    .totals-box { width: ${isThermal ? '100%' : '265px'}; background: #f8fafc; border: 1.5px solid #001868; border-radius: 6px; padding: 8px 10px; }
    .total-row { display: flex; justify-content: space-between; padding: 3px 0; border-bottom: 1px dashed #cbd5e1; font-size: ${isThermal ? '10px' : '11px'}; }
    .total-row:last-child { border-bottom: 0; }
    .total-row.grand { font-size: ${isThermal ? '12.5px' : '14px'}; font-weight: 900; color: #001868; border-top: 1.5px solid #001868; border-bottom: 0; margin-top: 3px; padding-top: 5px; }
    .total-row.paid { color: #047857; font-weight: 800; }
    .total-row.rem { color: #b91c1c; font-weight: 800; }
    .doc-footer { margin-top: 14px; padding-top: 6px; border-top: 1px solid #cbd5e1; display: flex; justify-content: space-between; font-size: ${isThermal ? '8px' : '9.5px'}; color: #64748b; page-break-inside: avoid; break-inside: avoid; }
    .sigs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; text-align: center; margin-top: 22px; font-size: 10.5px; page-break-inside: avoid; break-inside: avoid; }
    .sig-line { border-top: 1px solid #64748b; margin-top: 24px; padding-top: 3px; color: #475569; }
    .thermal-items-list { border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; margin-bottom: 6px; }
    .thermal-item-block { padding: 4px 1px; border-bottom: 1px dashed #64748b; page-break-inside: avoid; break-inside: avoid; }
    .thermal-item-block:last-child { border-bottom: 0; }
    .thermal-item-name { font-weight: 900; font-size: ${Math.round(10.8 * fontScale * 10) / 10}px; line-height: 1.35; word-break: break-word; overflow-wrap: anywhere; color: #000; }
    .thermal-item-meta { display: flex; justify-content: space-between; align-items: baseline; gap: 4px; margin-top: 2px; font-size: ${Math.round(9.8 * fontScale * 10) / 10}px; }
    .thermal-item-qty { color: #1e293b; font-weight: 700; }
    .thermal-item-total { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; font-weight: 900; color: #000; direction: ltr; unicode-bidi: isolate; white-space: nowrap; }
    .reprint-tag { display: inline-block; border: 1px dashed #000; padding: 1px 6px; font-size: 9px; font-weight: 900; margin-bottom: 4px; }
    .cut-safe-space { height: ${bottomFeedMm}mm; width: 100%; }
    @media print {
      html, body { height: auto !important; overflow: visible !important; background: #fff !important; color: #000 !important; }
      body { width: ${bodyWidth} !important; margin: 0 auto !important; }
      .no-print { display: none !important; }
    }
  `;
}

/**
 * Generates an independent printable HTML document for the Representative Preparation Invoice.
 * Contains ALL item details organized by Main Department.
 */
export function buildRepPreparationHtml(
  doc: RepPreparationInvoice,
  settings?: Partial<SystemSettings> | null,
  options: { format?: DualPrintFormat; lang?: 'ar' | 'en'; printableWidthMm?: number; bottomFeedMm?: number; fontScale?: number } = {}
): string {
  const lang: 'ar' | 'en' = options.lang === 'en' ? 'en' : 'ar';
  const dir: 'rtl' | 'ltr' = lang === 'en' ? 'ltr' : 'rtl';
  const format: DualPrintFormat = options.format || 'a4';
  const isThermal = format !== 'a4';
  const companyName = resolveDisplayCompanyName(settings?.companyName, lang);
  const logoSrc = getLogoSrc(settings);
  const printedAt = new Date().toLocaleString(lang === 'en' ? 'en-US' : 'ar-EG');

  const sectionsHtml = doc.sections
    .map((sec) => {
      const rowsHtml = sec.items
        .map((it, idx) => {
          const badges = [
            it.isFreeGift ? `<span class="gift-badge">${escapeHtml(it.notes || (lang === 'en' ? 'Gift' : 'هدية'))}</span>` : '',
            it.returnedQty > 0
              ? `<span class="ret-badge">${escapeHtml(lang === 'en' ? `Returned: ${it.returnedQty} ${it.unit}` : `مرتجع: ${it.returnedQty} ${it.unit}`)}</span>`
              : '',
          ].filter(Boolean).join(' ');

          if (isThermal) {
            const metaLine = [it.brand, it.classification, it.groupName, it.productCode].filter(Boolean).join(' · ');
            return `
              <tr>
                <td>
                  <strong>${escapeHtml(it.productName)}</strong>
                  ${metaLine ? `<span class="sub-detail">${escapeHtml(metaLine)}</span>` : ''}
                  ${badges}
                </td>
                <td class="num">${escapeHtml(it.quantity)} ${escapeHtml(it.unit)}</td>
                <td class="num">${it.unitPrice.toFixed(2)}</td>
                <td class="num"><strong>${it.total.toFixed(2)}</strong></td>
              </tr>`;
          }

          const taxMeta = [
            it.groupName ? `${lang === 'en' ? 'Group' : 'مجموعة'}: ${it.groupName}` : '',
            it.classification ? `${lang === 'en' ? 'Class' : 'تصنيف'}: ${it.classification}` : '',
            it.barcode ? `${lang === 'en' ? 'Barcode' : 'باركود'}: ${it.barcode}` : '',
          ].filter(Boolean).join(' | ');

          return `
            <tr>
              <td class="num">${idx + 1}</td>
              <td>
                <div class="prod-cell">
                  ${it.image ? `<img class="prod-thumb" src="${escapeHtml(it.image)}" alt="" onerror="this.style.display='none'" />` : ''}
                  <div>
                    <strong>${escapeHtml(it.productName)}</strong>
                    ${taxMeta ? `<span class="sub-detail">${escapeHtml(taxMeta)}</span>` : ''}
                    ${badges}
                  </div>
                </div>
              </td>
              <td>${escapeHtml(it.brand || '—')}</td>
              <td class="num">${escapeHtml(it.productCode || '—')}</td>
              <td class="num">${escapeHtml(it.unit)}</td>
              <td class="num"><strong>${escapeHtml(it.quantity)}</strong></td>
              <td class="num">${it.unitPrice.toFixed(2)}</td>
              <td class="num"><strong>${it.total.toFixed(2)}</strong></td>
            </tr>`;
        })
        .join('');

      if (isThermal) {
        const thermalItemsHtml = sec.items
          .map((it) => {
            const badges = [
              it.isFreeGift ? `<span class="gift-badge">${escapeHtml(it.notes || (lang === 'en' ? 'Gift' : 'هدية'))}</span>` : '',
              it.returnedQty > 0
                ? `<span class="ret-badge">${escapeHtml(lang === 'en' ? `Returned: ${it.returnedQty} ${it.unit}` : `مرتجع: ${it.returnedQty} ${it.unit}`)}</span>`
                : '',
            ].filter(Boolean).join(' ');
            const metaLine = [it.brand, it.classification, it.groupName, it.productCode].filter(Boolean).join(' · ');
            return `
              <div class="thermal-item-block">
                <div class="thermal-item-name">${escapeHtml(it.productName)} ${badges}</div>
                ${metaLine ? `<span class="sub-detail">${escapeHtml(metaLine)}</span>` : ''}
                <div class="thermal-item-meta">
                  <span class="thermal-item-qty">${escapeHtml(it.quantity)} ${escapeHtml(it.unit)} × <span dir="ltr">${it.unitPrice.toFixed(2)}</span>${it.discount > 0 ? ` (${lang === 'en' ? 'disc' : 'خصم'}: ${it.discount.toFixed(2)})` : ''}</span>
                  <span class="thermal-item-total">${it.total.toFixed(2)}</span>
                </div>
              </div>`;
          })
          .join('');
        return `
          <div class="dept-section">
            <div class="dept-title">
              <span>${
                doc.groupBy === 'company'
                  ? lang === 'en' ? 'Company:' : 'الشركة:'
                  : lang === 'en' ? 'Department:' : 'القسم:'
              } ${escapeHtml(sec.departmentName)}</span>
              <span class="num">${sec.departmentSubtotal.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</span>
            </div>
            <div class="thermal-items-list">${thermalItemsHtml}</div>
          </div>`;
      }

      const tableHeader = `<tr>
            <th class="num" style="width:28px;">#</th>
            <th>${lang === 'en' ? 'Product & Details' : 'الصنف والبيانات'}</th>
            <th>${lang === 'en' ? 'Brand / Co.' : 'الشركة / العلامة'}</th>
            <th class="num">${lang === 'en' ? 'Code' : 'الكود'}</th>
            <th class="num">${lang === 'en' ? 'Unit' : 'الوحدة'}</th>
            <th class="num">${lang === 'en' ? 'Qty' : 'الكمية'}</th>
            <th class="num">${lang === 'en' ? 'Price' : 'السعر'}</th>
            <th class="num">${lang === 'en' ? 'Total' : 'الإجمالي'}</th>
          </tr>`;

      return `
        <div class="dept-section">
          <div class="dept-title">
            <span>${
              doc.groupBy === 'company'
                ? lang === 'en' ? 'Company / Brand:' : 'الشركة المصنعة / الموردة:'
                : lang === 'en' ? 'Department:' : 'القسم الرئيسي:'
            } ${escapeHtml(sec.departmentName)}</span>
            <span class="num">${sec.departmentSubtotal.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</span>
          </div>
          <table>
            <thead>${tableHeader}</thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>`;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(lang === 'en' ? 'Representative Preparation Invoice' : 'فاتورة تحضير المندوب')} - ${escapeHtml(doc.invoiceNumber)}</title>
  <style>${basePrintCss(dir, format, options)}</style>
</head>
<body>
  ${buildStatusBannerHtml(doc.status, lang)}
  ${doc.isReprint ? `<div style="text-align:center;"><span class="reprint-tag">${escapeHtml(lang === 'en' ? 'REPRINT COPY' : 'نسخة معادة الطباعة')}</span></div>` : ''}
  <div class="doc-header">
    <div class="brand-block">
      ${logoSrc ? `<img class="brand-logo" src="${escapeHtml(logoSrc)}" alt="${escapeHtml(COMPANY_NAME_EN)}" onerror="this.style.display='none'" />` : ''}
      <div>
        <h1 class="brand-name">${escapeHtml(companyName)}</h1>
        <p class="brand-sub">${escapeHtml(lang === 'en' ? 'Internal Warehouse & Rep Preparation Copy' : 'نسخة داخلية للمخزن والمندوب لتجهيز وتسليم الطلب')}</p>
      </div>
    </div>
    <div class="doc-badge">
      <span class="doc-kind">${escapeHtml(lang === 'en' ? '1. Rep Preparation Invoice' : '1. فاتورة تحضير المندوب')}</span>
      <span class="doc-num">${escapeHtml(doc.invoiceNumber)}</span>
    </div>
  </div>

  <div class="meta-grid">
    <div class="meta-item"><span class="meta-label">${lang === 'en' ? 'Date:' : 'التاريخ:'}</span> <strong>${escapeHtml(doc.date)}${doc.issueTime ? ` — ${escapeHtml(doc.issueTime)}` : ''}</strong></div>
    <div class="meta-item"><span class="meta-label">${lang === 'en' ? 'Customer:' : 'العميل:'}</span> <strong>${escapeHtml(doc.customerName)}</strong></div>
    ${doc.customerPhone ? `<div class="meta-item"><span class="meta-label">${lang === 'en' ? 'Phone:' : 'هاتف العميل:'}</span> <strong dir="ltr">${escapeHtml(doc.customerPhone)}</strong></div>` : ''}
    ${doc.representativeName ? `<div class="meta-item"><span class="meta-label">${lang === 'en' ? 'Rep:' : 'المندوب:'}</span> <strong>${escapeHtml(doc.representativeName)}</strong></div>` : ''}
    ${doc.issuedBy ? `<div class="meta-item"><span class="meta-label">${lang === 'en' ? 'User:' : 'المستخدم:'}</span> <strong>${escapeHtml(doc.issuedBy)}</strong></div>` : ''}
    ${doc.warehouseName ? `<div class="meta-item"><span class="meta-label">${lang === 'en' ? 'Warehouse:' : 'المخزن:'}</span> <strong>${escapeHtml(doc.warehouseName)}</strong></div>` : ''}
    <div class="meta-item"><span class="meta-label">${lang === 'en' ? 'Sale Type:' : 'نوع البيع:'}</span> <strong>${escapeHtml(doc.saleChannelLabel)}</strong></div>
    <div class="meta-item"><span class="meta-label">${lang === 'en' ? 'Status:' : 'الحالة:'}</span> <strong>${escapeHtml(doc.statusLabel)}</strong></div>
    <div class="meta-item"><span class="meta-label">${lang === 'en' ? 'Payment:' : 'الدفع:'}</span> <strong>${escapeHtml(doc.paymentTypeLabel)}</strong></div>
    <div class="meta-item"><span class="meta-label">${lang === 'en' ? 'Items Count:' : 'عدد الأصناف:'}</span> <strong>${escapeHtml(doc.itemsCount)}</strong></div>
  </div>

  ${sectionsHtml}

  <div class="summary-wrap">
    ${doc.notes ? `<div class="notes-box"><strong>${lang === 'en' ? 'Notes:' : 'ملاحظات التجهيز:'}</strong> ${escapeHtml(doc.notes)}</div>` : '<div></div>'}
    <div class="totals-box">
      ${doc.previousBalance !== undefined ? `<div class="total-row"><span>${lang === 'en' ? 'Previous Balance' : 'الرصيد السابق'}</span><strong class="num">${doc.previousBalance.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</strong></div>` : ''}
      <div class="total-row"><span>${lang === 'en' ? 'Subtotal' : 'المجموع الفرعي'}</span><strong class="num">${doc.subtotal.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</strong></div>
      ${doc.discountTotal > 0 ? `<div class="total-row"><span>${lang === 'en' ? 'Discount' : 'الخصم'}</span><strong class="num">-${doc.discountTotal.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</strong></div>` : ''}
      ${doc.taxTotal > 0 ? `<div class="total-row"><span>${lang === 'en' ? 'Tax' : 'الضريبة'}</span><strong class="num">${doc.taxTotal.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</strong></div>` : ''}
      <div class="total-row grand"><span>${lang === 'en' ? 'Net Total' : 'الصافي الإجمالي'}</span><span class="num">${doc.grandTotal.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</span></div>
      <div class="total-row paid"><span>${lang === 'en' ? 'Paid' : 'المدفوع'}</span><span class="num">${doc.paidAmount.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</span></div>
      <div class="total-row rem"><span>${lang === 'en' ? 'Remaining' : 'المتبقي'}</span><span class="num">${doc.remainingAmount.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</span></div>
      ${doc.currentBalance !== undefined ? `<div class="total-row"><span>${lang === 'en' ? 'Current Balance' : 'الرصيد الحالي بعد الفاتورة'}</span><strong class="num">${doc.currentBalance.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</strong></div>` : ''}
    </div>
  </div>

  ${!isThermal ? `
    <div class="sigs">
      <div>${lang === 'en' ? 'Warehouse Picker' : 'أمين المخزن / المجهّز'}<div class="sig-line">${lang === 'en' ? 'Signature' : 'التوقيع'}</div></div>
      <div>${lang === 'en' ? 'Representative' : 'المندوب المستلم'}<div class="sig-line">${lang === 'en' ? 'Signature' : 'التوقيع'}</div></div>
      <div>${lang === 'en' ? 'Review / Audit' : 'مراجعة الحسابات'}<div class="sig-line">${lang === 'en' ? 'Signature' : 'التوقيع'}</div></div>
    </div>` : ''}

  <div class="doc-footer">
    <span>${escapeHtml(lang === 'en' ? 'TEJARTY STORE — Internal Copy (1/2)' : 'تجارتي ستور — نسخة التحضير الداخلية (1/2)')}</span>
    <span>${escapeHtml(printedAt)}</span>
  </div>
  ${isThermal ? '<div class="cut-safe-space"></div>' : ''}
</body>
</html>`;
}

/**
 * Generates an independent printable HTML document for the Customer Consolidated Invoice.
 * STRICT RULE: Displays Main Department names & totals ONLY — zero individual product names,
 * zero brands, zero codes, zero product images, and zero internal prep details.
 */
export function buildCustomerConsolidatedHtml(
  doc: CustomerConsolidatedInvoice,
  settings?: Partial<SystemSettings> | null,
  options: { format?: DualPrintFormat; lang?: 'ar' | 'en'; printableWidthMm?: number; bottomFeedMm?: number; fontScale?: number } = {}
): string {
  const lang: 'ar' | 'en' = options.lang === 'en' ? 'en' : 'ar';
  const dir: 'rtl' | 'ltr' = lang === 'en' ? 'ltr' : 'rtl';
  const format: DualPrintFormat = options.format || 'a4';
  const isThermal = format !== 'a4';
  const companyName = resolveDisplayCompanyName(settings?.companyName, lang);
  const logoSrc = getLogoSrc(settings);
  const printedAt = new Date().toLocaleString(lang === 'en' ? 'en-US' : 'ar-EG');

  const isCompanyMode = doc.groupBy === 'company';

  const rowsHtml = doc.rows
    .map((row, idx) => {
      if (!isCompanyMode) {
        return `
        <tr>
          ${isThermal ? '' : `<td class="num" style="width:36px;">${idx + 1}</td>`}
          <td><strong>${escapeHtml(row.departmentName)}</strong></td>
          <td class="num" style="width:${isThermal ? '34%' : '180px'};"><strong>${row.netTotal.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</strong></td>
        </tr>`;
      }

      const qtyCell =
        row.totalQtyDisplay !== undefined && row.displayUnit
          ? `<strong>${escapeHtml(row.totalQtyDisplay)}</strong> ${escapeHtml(row.displayUnit)}`
          : row.unitQuantities
              .map((uq) => `<div><strong>${escapeHtml(uq.quantity)}</strong> ${escapeHtml(uq.unit)}</div>`)
              .join('');

      const priceCell =
        row.effectiveUnitPrice !== undefined
          ? `${row.effectiveUnitPrice.toFixed(2)}`
          : row.unitQuantities
              .map((uq) => `<div>${(uq.unitPrice ?? 0).toFixed(2)}</div>`)
              .join('');

      return `
        <tr>
          ${isThermal ? '' : `<td class="num" style="width:32px;">${idx + 1}</td>`}
          <td><strong>${escapeHtml(row.departmentName)}</strong></td>
          <td class="num">${qtyCell}</td>
          <td class="num">${priceCell}</td>
          <td class="num"><strong>${row.netTotal.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</strong></td>
        </tr>`;
    })
    .join('');

  const showSeparateTax = doc.taxTotal > 0;
  const showSeparateDiscount = doc.discountTotal > 0;

  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(lang === 'en' ? 'Customer Consolidated Invoice' : 'فاتورة العميل المجمعة')} - ${escapeHtml(doc.invoiceNumber)}</title>
  <style>${basePrintCss(dir, format, options)}</style>
</head>
<body>
  ${buildStatusBannerHtml(doc.status, lang)}
  ${doc.isReprint ? `<div style="text-align:center;"><span class="reprint-tag">${escapeHtml(lang === 'en' ? 'REPRINT COPY' : 'نسخة معادة الطباعة')}</span></div>` : ''}
  <div class="doc-header">
    <div class="brand-block">
      ${logoSrc ? `<img class="brand-logo" src="${escapeHtml(logoSrc)}" alt="${escapeHtml(COMPANY_NAME_EN)}" onerror="this.style.display='none'" />` : ''}
      <div>
        <h1 class="brand-name">${escapeHtml(companyName)}</h1>
        ${settings?.phone1 ? `<p class="brand-sub" dir="ltr">${escapeHtml([settings.phone1, settings.phone2].filter(Boolean).join(' / '))}</p>` : ''}
        ${settings?.address ? `<p class="brand-sub">${escapeHtml(settings.address)}</p>` : ''}
      </div>
    </div>
    <div class="doc-badge">
      <span class="doc-kind">${escapeHtml(lang === 'en' ? 'Customer Invoice' : 'فاتورة مبيعات العميل')}</span>
      <span class="doc-num">${escapeHtml(doc.invoiceNumber)}</span>
    </div>
  </div>

  <div class="meta-grid">
    <div class="meta-item"><span class="meta-label">${lang === 'en' ? 'Customer:' : 'العميل:'}</span> <strong>${escapeHtml(doc.customerName)}</strong></div>
    ${doc.customerPhone ? `<div class="meta-item"><span class="meta-label">${lang === 'en' ? 'Phone:' : 'الهاتف:'}</span> <strong dir="ltr">${escapeHtml(doc.customerPhone)}</strong></div>` : ''}
    <div class="meta-item"><span class="meta-label">${lang === 'en' ? 'Date:' : 'التاريخ:'}</span> <strong>${escapeHtml(doc.date)}${doc.issueTime ? ` — ${escapeHtml(doc.issueTime)}` : ''}</strong></div>
    <div class="meta-item"><span class="meta-label">${lang === 'en' ? 'Sale Type:' : 'نوع البيع:'}</span> <strong>${escapeHtml(doc.saleChannelLabel)}</strong></div>
    <div class="meta-item"><span class="meta-label">${lang === 'en' ? 'Payment:' : 'الدفع:'}</span> <strong>${escapeHtml(doc.paymentTypeLabel)}</strong></div>
    ${doc.representativeName ? `<div class="meta-item"><span class="meta-label">${lang === 'en' ? 'Rep:' : 'المندوب:'}</span> <strong>${escapeHtml(doc.representativeName)}</strong></div>` : ''}
    ${doc.issuedBy ? `<div class="meta-item"><span class="meta-label">${lang === 'en' ? 'User:' : 'المستخدم:'}</span> <strong>${escapeHtml(doc.issuedBy)}</strong></div>` : ''}
  </div>

  ${
    isThermal && isCompanyMode
      ? `<div class="thermal-items-list">${doc.rows
          .map((row) => {
            const qtyStr =
              row.totalQtyDisplay !== undefined && row.displayUnit
                ? `${escapeHtml(row.totalQtyDisplay)} ${escapeHtml(row.displayUnit)}`
                : row.unitQuantities
                    .map((uq) => `${escapeHtml(uq.quantity)} ${escapeHtml(uq.unit)}`)
                    .join(' + ');
            const priceStr =
              row.effectiveUnitPrice !== undefined
                ? `× ${row.effectiveUnitPrice.toFixed(2)}`
                : '';
            return `<div class="thermal-item-block">
              <div class="thermal-item-name">${escapeHtml(row.departmentName)}</div>
              <div class="thermal-item-meta">
                <span class="thermal-item-qty">${qtyStr} ${priceStr}</span>
                <span class="thermal-item-total">${row.netTotal.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</span>
              </div>
            </div>`;
          })
          .join('')}</div>`
      : `<table>
    <thead>
      ${
        isCompanyMode
          ? `<tr>
              ${isThermal ? '' : `<th class="num" style="width:32px;">#</th>`}
              <th>${lang === 'en' ? 'Company' : 'الشركة'}</th>
              <th class="num">${lang === 'en' ? 'Total Qty' : 'إجمالي الكمية'}</th>
              <th class="num">${lang === 'en' ? 'Unit Price' : 'سعر الوحدة'}</th>
              <th class="num">${lang === 'en' ? 'Total' : 'الإجمالي'}</th>
            </tr>`
          : `<tr>
              ${isThermal ? '' : `<th class="num" style="width:36px;">#</th>`}
              <th>${lang === 'en' ? 'Department' : 'القسم'}</th>
              <th class="num" style="width:${isThermal ? '34%' : '180px'};">${lang === 'en' ? 'Total Value' : 'إجمالي القيمة'}</th>
            </tr>`
      }
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>`
  }

  <div class="summary-wrap">
    <div></div>
    <div class="totals-box">
      ${doc.previousBalance !== undefined ? `<div class="total-row"><span>${lang === 'en' ? 'Previous Balance' : 'الرصيد السابق'}</span><strong class="num">${doc.previousBalance.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</strong></div>` : ''}
      <div class="total-row"><span>${lang === 'en' ? 'Invoice Total' : 'إجمالي الفاتورة'}</span><strong class="num">${doc.subtotal.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</strong></div>
      ${showSeparateDiscount ? `<div class="total-row"><span>${lang === 'en' ? 'Discount' : 'الخصم'}</span><strong class="num">-${doc.discountTotal.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</strong></div>` : ''}
      ${showSeparateTax ? `<div class="total-row"><span>${lang === 'en' ? 'Tax' : 'الضريبة'}</span><strong class="num">${doc.taxTotal.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</strong></div>` : ''}
      <div class="total-row grand"><span>${lang === 'en' ? 'Net Invoice' : 'صافي الفاتورة'}</span><span class="num">${doc.grandTotal.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</span></div>
      <div class="total-row paid"><span>${lang === 'en' ? 'Paid Amount' : 'المبلغ المدفوع'}</span><span class="num">${doc.paidAmount.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</span></div>
      <div class="total-row rem"><span>${lang === 'en' ? 'Remaining Amount' : 'المبلغ المتبقي'}</span><span class="num">${doc.remainingAmount.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</span></div>
      ${doc.currentBalance !== undefined ? `<div class="total-row"><span>${lang === 'en' ? 'Current Balance' : 'الرصيد الحالي بعد الفاتورة'}</span><strong class="num">${doc.currentBalance.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</strong></div>` : ''}
    </div>
  </div>

  <div class="doc-footer">
    <span>${escapeHtml(settings?.invoiceNotes || (lang === 'en' ? 'Thank you for choosing TEJARTY STORE' : 'شكراً لتعاملكم مع تجارتي ستور'))}</span>
    <span>${escapeHtml(printedAt)}</span>
  </div>
  ${isThermal ? '<div class="cut-safe-space"></div>' : ''}
</body>
</html>`;
}
