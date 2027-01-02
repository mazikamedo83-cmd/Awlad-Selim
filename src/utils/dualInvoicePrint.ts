import type {
  CustomerPriceHistoryEntry,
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

export type InvoiceDesignerDataSource =
  | 'none'
  | 'customerName'
  | 'customerPhone'
  | 'customerAddress'
  | 'repName'
  | 'issuedBy'
  | 'warehouseName'
  | 'invoiceNumber'
  | 'invoiceDate'
  | 'invoiceTime'
  | 'saleChannelLabel'
  | 'paymentTypeLabel'
  | 'statusLabel'
  | 'itemsCount'
  | 'totalPieces'
  | 'subtotal'
  | 'discountTotal'
  | 'grandTotal'
  | 'paidAmount'
  | 'remainingAmount'
  | 'previousBalance'
  | 'currentBalance'
  | 'companyName'
  | 'companyPhones'
  | 'companyAddress'
  | 'notes';

export type InvoiceDesignerBindableDataSource = Exclude<InvoiceDesignerDataSource, 'none'>;

export type InvoiceDesignerPlacement = 'header' | 'meta' | 'after_table' | 'totals' | 'footer';

export const INVOICE_DESIGNER_FONT_FAMILIES = [
  { value: "'Cairo', 'Segoe UI', Tahoma, Arial, sans-serif", labelAr: 'Cairo (افتراضي)', labelEn: 'Cairo (Default)' },
  { value: "'Tahoma', 'Segoe UI', Arial, sans-serif", labelAr: 'Tahoma', labelEn: 'Tahoma' },
  { value: "'Segoe UI', Tahoma, Arial, sans-serif", labelAr: 'Segoe UI', labelEn: 'Segoe UI' },
  { value: "ui-monospace, SFMono-Regular, Menlo, monospace", labelAr: 'Monospace', labelEn: 'Monospace' },
] as const;

export const INVOICE_DESIGNER_DATA_SOURCES: Array<{
  value: InvoiceDesignerDataSource;
  labelAr: string;
  labelEn: string;
}> = [
  { value: 'none', labelAr: '— نص ثابت فقط —', labelEn: '— Static text only —' },
  { value: 'customerName', labelAr: 'اسم العميل', labelEn: 'Customer Name' },
  { value: 'customerPhone', labelAr: 'هاتف العميل', labelEn: 'Customer Phone' },
  { value: 'customerAddress', labelAr: 'عنوان العميل', labelEn: 'Customer Address' },
  { value: 'repName', labelAr: 'اسم المندوب', labelEn: 'Representative Name' },
  { value: 'issuedBy', labelAr: 'اسم المستخدم', labelEn: 'Issued By' },
  { value: 'warehouseName', labelAr: 'المخزن', labelEn: 'Warehouse' }, 
  { value: 'invoiceNumber', labelAr: 'رقم الفاتورة', labelEn: 'Invoice Number' },
  { value: 'invoiceDate', labelAr: 'تاريخ الفاتورة', labelEn: 'Invoice Date' },
  { value: 'invoiceTime', labelAr: 'وقت الإصدار', labelEn: 'Issue Time' },
  { value: 'saleChannelLabel', labelAr: 'نوع البيع (جملة/قطاعي)', labelEn: 'Sale Channel' },
  { value: 'paymentTypeLabel', labelAr: 'طريقة الدفع', labelEn: 'Payment Method' },
  { value: 'statusLabel', labelAr: 'حالة الفاتورة', labelEn: 'Invoice Status' },
  { value: 'itemsCount', labelAr: 'عدد الأصناف (السطور)', labelEn: 'Line Items Count' },
  { value: 'totalPieces', labelAr: 'إجمالي عدد القطع', labelEn: 'Total Pieces Count' },
  { value: 'subtotal', labelAr: 'الإجمالي قبل الخصم', labelEn: 'Subtotal' },
  { value: 'discountTotal', labelAr: 'الخصم', labelEn: 'Discount' },
  { value: 'grandTotal', labelAr: 'صافي الفاتورة', labelEn: 'Net Invoice Total' },
  { value: 'paidAmount', labelAr: 'المدفوع', labelEn: 'Paid Amount' },
  { value: 'remainingAmount', labelAr: 'المتبقي', labelEn: 'Remaining Amount' },
  { value: 'previousBalance', labelAr: 'الرصيد السابق', labelEn: 'Previous Balance' },
  { value: 'currentBalance', labelAr: 'الرصيد الحالي', labelEn: 'Current Balance' },
  { value: 'companyName', labelAr: 'اسم المنشأة', labelEn: 'Company Name' },
  { value: 'companyPhones', labelAr: 'هواتف المنشأة', labelEn: 'Company Phones' },
  { value: 'companyAddress', labelAr: 'عنوان المنشأة', labelEn: 'Company Address' },
  { value: 'notes', labelAr: 'ملاحظات الفاتورة', labelEn: 'Invoice Notes' },
];

export const INVOICE_DESIGNER_PLACEMENTS: Array<{
  value: InvoiceDesignerPlacement;
  labelAr: string;
  labelEn: string;
}> = [
  { value: 'header', labelAr: 'أعلى الفاتورة', labelEn: 'Header' },
  { value: 'meta', labelAr: 'بيانات الفاتورة', labelEn: 'Meta Info' },
  { value: 'after_table', labelAr: 'أسفل الجدول', labelEn: 'Below Table' },
  { value: 'totals', labelAr: 'بجانب/أسفل الإجماليات', labelEn: 'Totals Area' },
  { value: 'footer', labelAr: 'التذييل', labelEn: 'Footer' },
];

export type InvoiceLayoutSection = 'header' | 'meta' | 'table' | 'totals' | 'footer';
export interface InvoiceSectionOffset { x: number; y: number; }

export interface InvoiceCopyPrintSettings {
  marginTopMm: number;
  marginBottomMm: number;
  marginRightMm: number;
  marginLeftMm: number;
  fontFamily?: string;
  fontSizePx: number;
  headerFontSizePx: number;
  metaFontSizePx: number;
  totalsFontSizePx: number;
  rowHeightPx: number;
  lineHeight: number;
  columnGapPx: number;
  spacingPx: number;
  tableToTotalsSpacingPx: number;
  columnWidthsPct: number[];
  columnOrder?: number[];
  columnLabels?: string[];
  hiddenColumns?: number[];
  textAlign: 'right' | 'center' | 'left';
  numberAlign: 'right' | 'center' | 'left';
  wrapText: boolean;
  logoSizePx: number;
  /** Where the logo sits relative to the company details; 'auto' keeps each template's own layout. */
  logoPosition?: 'auto' | 'top' | 'left' | 'right';
  /** Manual nudges in px (positive = right / down) and table box placement. Zero / 100% changes nothing. */
  logoOffsetX?: number;
  logoOffsetY?: number;
  tableAlign?: 'right' | 'center' | 'left';
  tableWidthPct?: number;
  tableOffsetX?: number;
  tableOffsetY?: number;
  showTotalPieces?: boolean;
  showLastThreePrices?: boolean;
  hiddenFields?: InvoiceDesignerBindableDataSource[];
  customElements?: InvoiceDesignerElement[];
  sectionOffsets?: Partial<Record<InvoiceLayoutSection, InvoiceSectionOffset>>;
  sectionOrder?: string[];
  paperLayouts?: Partial<Record<DualPrintFormat, Partial<Omit<InvoiceCopyPrintSettings, 'paperLayouts'>>>>;
}

export interface InvoiceDesignerElement {
  id: string;
  type: 'text' | 'image' | 'divider' | 'box' | 'field';
  label?: string;
  text?: string;
  imageUrl?: string;
  dataSource?: InvoiceDesignerDataSource;
  /** Custom entity binding, e.g. customers.phone or invoices.invoiceNumber. */
  customDataPath?: string;
  placement?: InvoiceDesignerPlacement;
  align?: 'right' | 'center' | 'left';
  fontFamily?: string;
  fontSizePx?: number;
  bold?: boolean;
  color?: string;
  bgColor?: string;
  borderWidthPx?: number;
  paddingPx?: number;
  marginTopPx?: number;
  marginBottomPx?: number;
  offsetXPx?: number;
  offsetYPx?: number;
  widthPct?: number;
  heightPx?: number;
  visible?: boolean;
}

export interface LastThreePriceEntry {
  date: string;
  unitPrice: number;
  quantity: number;
  unit: string;
  invoiceNumber: string;
}

/** Adapt the authoritative customer price-history API shape to the Rep print model. */
export function mapCustomerPriceHistoryToRepPrint(
  history: Record<string, CustomerPriceHistoryEntry[]> | null | undefined,
  products: Product[],
  excludeInvoiceId?: string
): Record<string, LastThreePriceEntry[]> | undefined {
  if (!history || typeof history !== 'object' || !Array.isArray(products)) return undefined;
  const result: Record<string, LastThreePriceEntry[]> = {};
  for (const [productId, entries] of Object.entries(history)) {
    const product = products.find((candidate) => candidate.id === productId);
    const productName = String(product?.name || '').trim();
    if (!productName || !Array.isArray(entries) || entries.length === 0) continue;
    const printableEntries = entries
      .filter((entry) => !excludeInvoiceId || entry.invoiceId !== excludeInvoiceId)
      .slice(0, 3);
    if (printableEntries.length === 0) continue;
    result[productName] = printableEntries.map((entry) => ({
      date: String(entry.date || ''),
      unitPrice: Number(entry.price || 0),
      quantity: Number(entry.quantity || 0),
      unit: String(entry.unit || ''),
      invoiceNumber: String(entry.invoiceNumber || ''),
    }));
  }
  return Object.keys(result).length ? result : undefined;
}


/**
 * Computes total actual pieces/quantity across all active (non-cancelled) invoice line items.
 * Example: [8, 1, 7, 5, 2] => 23 (NOT 5 distinct items). Supports decimal quantities safely.
 */
export function computeInvoiceTotalPieces(
  items: Array<{ quantity?: number | string; status?: string; isCancelled?: boolean; cancelled?: boolean }> | null | undefined
): number {
  if (!Array.isArray(items) || items.length === 0) return 0;
  let sum = 0;
  for (const it of items) {
    if (!it) continue;
    if (it.status === 'cancelled' || it.isCancelled === true || it.cancelled === true) continue;
    const q = Number(it.quantity);
    if (Number.isFinite(q) && q > 0) {
      sum += q;
    }
  }
  return Math.round((sum + Number.EPSILON) * 1000) / 1000;
}

export function formatTotalPiecesValue(value: number): string {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (Math.abs(n - Math.round(n)) < 0.0005) return String(Math.round(n));
  return String(Math.round(n * 1000) / 1000);
}

const VALID_DATA_SOURCES = new Set<string>(INVOICE_DESIGNER_DATA_SOURCES.map((d) => d.value));
const VALID_PLACEMENTS = new Set<string>(INVOICE_DESIGNER_PLACEMENTS.map((p) => p.value));
const SAFE_FONT_SET = new Set<string>(INVOICE_DESIGNER_FONT_FAMILIES.map((f) => f.value));

export function sanitizeDesignerFontFamily(raw: unknown): string {
  const s = String(raw || '').trim();
  if (SAFE_FONT_SET.has(s)) return s;
  return INVOICE_DESIGNER_FONT_FAMILIES[0].value;
}

export const DEFAULT_CUSTOMER_PRINT_SETTINGS: InvoiceCopyPrintSettings = {
  marginTopMm: 2,
  marginBottomMm: 6,
  marginRightMm: 2,
  marginLeftMm: 2,
  fontFamily: INVOICE_DESIGNER_FONT_FAMILIES[0].value,
  fontSizePx: 10,
  headerFontSizePx: 14,
  metaFontSizePx: 9.2,
  totalsFontSizePx: 10,
  rowHeightPx: 24,
  lineHeight: 1.42,
  columnGapPx: 3,
  spacingPx: 8,
  tableToTotalsSpacingPx: 8,
  // Exact 4 columns: المجموعة | إجمالي الكمية | الوحدة | إجمالي القيمة
  columnWidthsPct: [40, 18, 17, 25],
  columnOrder: [0, 1, 2, 3],
  hiddenColumns: [],
  textAlign: 'right',
  numberAlign: 'center',
  wrapText: true,
  logoSizePx: 40,
  showTotalPieces: true,
  showLastThreePrices: false,
};

export const DEFAULT_REP_PRINT_SETTINGS: InvoiceCopyPrintSettings = {
  marginTopMm: 2,
  marginBottomMm: 6,
  marginRightMm: 2,
  marginLeftMm: 2,
  fontFamily: INVOICE_DESIGNER_FONT_FAMILIES[0].value,
  fontSizePx: 8.8,
  headerFontSizePx: 13.5,
  metaFontSizePx: 8.8,
  totalsFontSizePx: 9.8,
  rowHeightPx: 22,
  lineHeight: 1.4,
  columnGapPx: 2,
  spacingPx: 6,
  tableToTotalsSpacingPx: 8,
  // 7 columns proportioned for 72mm printable width: م | الصنف | النوع/النكهة | الكمية | الوحدة | سعر الوحدة | الإجمالي
  columnWidthsPct: [5, 25, 14, 9, 11, 17, 19],
  columnOrder: [0, 1, 2, 3, 4, 5, 6],
  hiddenColumns: [],
  textAlign: 'right',
  numberAlign: 'center',
  wrapText: true,
  logoSizePx: 38,
  showTotalPieces: true,
  // Historical customer prices are opt-in on the representative preparation copy.
  showLastThreePrices: false,
};

export interface InvoicePrintFinancials {
  subtotal: number;
  discountTotal: number;
  showManualDiscount: boolean;
  taxTotal: number;
  showTax: boolean;
  netTotal: number;
  paidAmount: number;
  previousBalance: number | undefined;
  showPreviousBalance: boolean;
  remainingAmount: number;
  showRemainingAmount: boolean;
  currentBalance: number | undefined;
  showCurrentBalance: boolean;
}

/**
 * Single shared source of truth for invoice print totals & mandatory visibility rules:
 * - Manual discount: show ONLY if > 0
 * - Previous/current customer balances: show any non-zero balance, whether debt (positive) or credit (negative); render magnitude as positive and label its accounting meaning.
 * - Remaining amount: netTotal - paidAmount; show ONLY if > 0 (hide if paid in full)
 */
export function computeInvoicePrintFinancials(params: {
  subtotal?: number;
  discountTotal?: number;
  taxTotal?: number;
  grandTotal: number;
  paidAmount?: number;
  remainingAmount?: number;
  previousBalance?: number;
  currentBalance?: number;
}): InvoicePrintFinancials {
  const EPS = 0.005;
  const r = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round((n + Number.EPSILON) * 100) / 100 : 0;
  };
  const netTotal = r(params.grandTotal);
  const discountTotal = Math.max(0, r(params.discountTotal));
  const taxTotal = Math.max(0, r(params.taxTotal));
  const subtotal =
    params.subtotal !== undefined ? r(params.subtotal) : r(netTotal + discountTotal - taxTotal);
  const paidAmount = Math.max(0, r(params.paidAmount));
  const remainingAmount =
    params.paidAmount !== undefined
      ? Math.max(0, r(netTotal - paidAmount))
      : params.remainingAmount !== undefined
      ? Math.max(0, r(params.remainingAmount))
      : 0;
  const previousBalance =
    params.previousBalance !== undefined && Number.isFinite(Number(params.previousBalance))
      ? r(params.previousBalance)
      : undefined;
  const currentBalance =
    params.currentBalance !== undefined && Number.isFinite(Number(params.currentBalance))
      ? r(params.currentBalance)
      : undefined;

  return {
    subtotal,
    discountTotal,
    showManualDiscount: discountTotal > EPS,
    taxTotal,
    showTax: taxTotal > EPS,
    netTotal,
    paidAmount,
    previousBalance,
    showPreviousBalance: previousBalance !== undefined && Math.abs(previousBalance) > EPS,
    remainingAmount,
    showRemainingAmount: remainingAmount > EPS,
    currentBalance,
    showCurrentBalance: currentBalance !== undefined && Math.abs(currentBalance) > EPS,
  };
}

function formatPositivePrintAmount(value: number): string {
  return Math.abs(Number.isFinite(Number(value)) ? Number(value) : 0).toFixed(2);
}

function getCustomerBalanceKindLabel(value: number | undefined, lang: 'ar' | 'en', period: 'previous' | 'current'): string {
  const periodLabel = lang === 'en'
    ? (period === 'previous' ? 'Previous balance' : 'Current balance after invoice')
    : (period === 'previous' ? 'الرصيد السابق' : 'الرصيد الحالي بعد الفاتورة');
  const kindLabel = value !== undefined && value < 0
    ? (lang === 'en' ? 'Customer credit' : 'رصيد دائن للعميل')
    : (lang === 'en' ? 'Customer debt' : 'مديونية على العميل');
  return `${periodLabel} — ${kindLabel}`;
}

const PRINT_SETTINGS_STORAGE_KEY_PREFIX = 'tejarty_dual_print_settings_v1_';

export function normalizeCopyPrintSettings(
  raw: Partial<InvoiceCopyPrintSettings> | null | undefined,
  role: 'customer' | 'rep'
): InvoiceCopyPrintSettings {
  const base = role === 'customer' ? DEFAULT_CUSTOMER_PRINT_SETTINGS : DEFAULT_REP_PRINT_SETTINGS;
  const clamp = (v: unknown, min: number, max: number, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
  };
  const colCount = base.columnWidthsPct.length;
  let candidateCols: number[] | null = null;
  if (Array.isArray(raw?.columnWidthsPct)) {
    if (raw!.columnWidthsPct.length === colCount) {
      candidateCols = raw!.columnWidthsPct.map((w, i) => clamp(w, 3, 70, base.columnWidthsPct[i]));
    } else if (role === 'customer' && raw!.columnWidthsPct.length === 5) {
      // Safe auto-migration from legacy 5-col customer layout (with م) to exact 4-col layout
      const [, g, q, u, v] = raw!.columnWidthsPct.map((w, i) =>
        clamp(w, 4, 70, i === 0 ? 7 : base.columnWidthsPct[i - 1])
      );
      candidateCols = [g, q, u, v];
    } else if (role === 'rep' && raw!.columnWidthsPct.length === 8) {
      // Safe auto-migration from legacy 8-col rep layout to 7-col
      const [idx, name, brand, code, qty, unit, price, total] = raw!.columnWidthsPct.map((w) =>
        Number.isFinite(Number(w)) && Number(w) > 0 ? Number(w) : 10
      );
      candidateCols = [idx, name, brand + code * 0.5, qty, unit, price, total].map((w, i) =>
        clamp(w, 3, 70, base.columnWidthsPct[i])
      );
    }
  }
  const rawCols = candidateCols || [...base.columnWidthsPct];
  const colSum = rawCols.reduce((a, b) => a + b, 0) || 100;
  const normalizedCols = rawCols.map((w) => Math.round((w / colSum) * 1000) / 10);
  const validAlign = (a: unknown, fb: 'right' | 'center' | 'left') =>
    a === 'right' || a === 'center' || a === 'left' ? a : fb;
  const normalizeColOrder = (rawOrder: unknown): number[] => {
    const def = Array.from({ length: colCount }, (_, i) => i);
    if (!Array.isArray(rawOrder)) return def;
    const seen = new Set<number>();
    const out: number[] = [];
    for (const item of rawOrder) {
      const n = Math.floor(Number(item));
      if (Number.isFinite(n) && n >= 0 && n < colCount && !seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
    }
    for (const i of def) {
      if (!seen.has(i)) out.push(i);
    }
    return out;
  };
  const normalizeHiddenCols = (rawHidden: unknown): number[] => {
    if (!Array.isArray(rawHidden)) return [];
    const seen = new Set<number>();
    const out: number[] = [];
    for (const item of rawHidden) {
      const n = Math.floor(Number(item));
      if (Number.isFinite(n) && n >= 0 && n < colCount && !seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
    }
    // Always keep at least 1 column visible
    if (out.length >= colCount) return out.slice(0, Math.max(0, colCount - 1));
    return out;
  };
  const sanitizeColor = (v: unknown, fb: string) =>
    /^#[0-9a-fA-F]{3,8}$/.test(String(v || '')) ? String(v) : fb;
  const sanitizePaperLayouts = (rawPaper: unknown): InvoiceCopyPrintSettings['paperLayouts'] | undefined => {
    if (!rawPaper || typeof rawPaper !== 'object') return undefined;
    const obj = rawPaper as Record<string, unknown>;
    const out: NonNullable<InvoiceCopyPrintSettings['paperLayouts']> = {};
    for (const fmt of ['a4', 'thermal80', 'thermal58'] as DualPrintFormat[]) {
      const entry = obj[fmt];
      if (entry && typeof entry === 'object') {
        const cleaned = normalizeCopyPrintSettings({ ...(raw || {}), ...(entry as Partial<InvoiceCopyPrintSettings>), paperLayouts: undefined }, role);
        delete cleaned.paperLayouts;
        out[fmt] = cleaned;
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  };
  return {
    marginTopMm: clamp(raw?.marginTopMm, 0, 40, base.marginTopMm),
    marginBottomMm: clamp(raw?.marginBottomMm, 0, 40, base.marginBottomMm),
    marginRightMm: clamp(raw?.marginRightMm, 0, 40, base.marginRightMm),
    marginLeftMm: clamp(raw?.marginLeftMm, 0, 40, base.marginLeftMm),
    fontFamily: raw?.fontFamily ? sanitizeDesignerFontFamily(raw.fontFamily) : base.fontFamily,
    fontSizePx: clamp(raw?.fontSizePx, 5, 36, base.fontSizePx),
    headerFontSizePx: clamp(raw?.headerFontSizePx, 7, 48, base.headerFontSizePx),
    metaFontSizePx: clamp(raw?.metaFontSizePx, 5, 36, base.metaFontSizePx),
    totalsFontSizePx: clamp(raw?.totalsFontSizePx, 5, 40, base.totalsFontSizePx),
    rowHeightPx: clamp(raw?.rowHeightPx, 14, 56, base.rowHeightPx),
    lineHeight: clamp(raw?.lineHeight, 1.0, 2.4, base.lineHeight),
    columnGapPx: clamp(raw?.columnGapPx, 0, 20, base.columnGapPx),
    spacingPx: clamp(raw?.spacingPx, 0, 32, base.spacingPx),
    tableToTotalsSpacingPx: clamp(raw?.tableToTotalsSpacingPx, 0, 36, base.tableToTotalsSpacingPx),
    columnWidthsPct: normalizedCols,
    columnOrder: normalizeColOrder(raw?.columnOrder),
    columnLabels: Array.isArray(raw?.columnLabels) ? raw.columnLabels.slice(0, role === 'rep' ? 7 : 4).map((value) => String(value ?? '').trim().slice(0, 40)) : undefined,
    hiddenColumns: normalizeHiddenCols(raw?.hiddenColumns),
    textAlign: validAlign(raw?.textAlign, base.textAlign),
    numberAlign: validAlign(raw?.numberAlign, base.numberAlign),
    wrapText: raw?.wrapText !== undefined ? Boolean(raw.wrapText) : base.wrapText,
    logoSizePx: clamp(raw?.logoSizePx, 16, 200, base.logoSizePx),
    logoPosition: raw?.logoPosition === 'top' || raw?.logoPosition === 'left' || raw?.logoPosition === 'right' ? raw.logoPosition : 'auto',
    logoOffsetX: clamp(raw?.logoOffsetX ?? 0, -150, 150, 0),
    logoOffsetY: clamp(raw?.logoOffsetY ?? 0, -100, 100, 0),
    tableAlign: validAlign(raw?.tableAlign, 'center'),
    tableWidthPct: clamp(raw?.tableWidthPct ?? 100, 50, 100, 100),
    tableOffsetX: clamp(raw?.tableOffsetX ?? 0, -150, 150, 0),
    tableOffsetY: clamp(raw?.tableOffsetY ?? 0, -100, 100, 0),
    showTotalPieces: raw?.showTotalPieces !== undefined ? Boolean(raw.showTotalPieces) : true,
    // Historical customer prices are opt-in on the representative copy only.
    showLastThreePrices: role === 'rep' ? Boolean(raw?.showLastThreePrices) : false,
    hiddenFields: Array.isArray(raw?.hiddenFields) ? Array.from(new Set(raw.hiddenFields.filter((key): key is InvoiceDesignerBindableDataSource => VALID_DATA_SOURCES.has(String(key))))) : [],
    sectionOffsets: (() => {
      const source = raw?.sectionOffsets && typeof raw.sectionOffsets === 'object' ? raw.sectionOffsets : {};
      const keys: InvoiceLayoutSection[] = ['header', 'meta', 'table', 'totals', 'footer'];
      return keys.reduce<Partial<Record<InvoiceLayoutSection, InvoiceSectionOffset>>>((result, key) => {
        const offset = source[key];
        if (offset && typeof offset === 'object') {
          result[key] = {
            x: clamp(offset.x, -120, 120, 0),
            y: clamp(offset.y, -180, 180, 0),
          };
        }
        return result;
      }, {});
    })(),
    customElements: Array.isArray(raw?.customElements)
      ? raw!.customElements
          .filter((el): el is InvoiceDesignerElement =>
            Boolean(el && typeof el === 'object' && el.id && ['text', 'image', 'divider', 'box', 'field'].includes(String(el.type)))
          )
          .map((el) => ({
            id: String(el.id).slice(0, 64),
            type: el.type,
            label: typeof el.label === 'string' ? el.label.slice(0, 120) : undefined,
            text: typeof el.text === 'string' ? el.text.slice(0, 500) : '',
            imageUrl: typeof el.imageUrl === 'string' ? sanitizeDesignerImageUrl(el.imageUrl.slice(0, 120000)) : '',
            dataSource: VALID_DATA_SOURCES.has(String(el.dataSource || 'none'))
              ? (String(el.dataSource || 'none') as InvoiceDesignerDataSource)
              : 'none',
            customDataPath: /^[a-z][a-z0-9_]{0,39}\.[a-zA-Z][a-zA-Z0-9_]{0,59}$/.test(String(el.customDataPath || ''))
              ? String(el.customDataPath).slice(0, 100)
              : undefined,
            placement: VALID_PLACEMENTS.has(String(el.placement || 'after_table'))
              ? (String(el.placement || 'after_table') as InvoiceDesignerPlacement)
              : 'after_table',
            align: validAlign(el.align, 'center'),
            fontFamily: el.fontFamily ? sanitizeDesignerFontFamily(el.fontFamily) : undefined,
            fontSizePx: clamp(el.fontSizePx, 7, 26, 10),
            bold: Boolean(el.bold),
            color: sanitizeColor(el.color, '#0B224C'),
            bgColor: el.bgColor ? sanitizeColor(el.bgColor, '#f8fafc') : undefined,
            borderWidthPx: el.borderWidthPx !== undefined ? clamp(el.borderWidthPx, 0, 6, 0) : undefined,
            paddingPx: el.paddingPx !== undefined ? clamp(el.paddingPx, 0, 24, 4) : undefined,
            marginTopPx: el.marginTopPx !== undefined ? clamp(el.marginTopPx, 0, 40, 6) : undefined,
            marginBottomPx: el.marginBottomPx !== undefined ? clamp(el.marginBottomPx, 0, 40, 0) : undefined,
            offsetXPx: el.offsetXPx !== undefined ? clamp(el.offsetXPx, -120, 120, 0) : undefined,
            offsetYPx: el.offsetYPx !== undefined ? clamp(el.offsetYPx, -80, 80, 0) : undefined,
            widthPct: clamp(el.widthPct, 10, 100, 100),
            heightPx: clamp(el.heightPx, 1, 200, el.type === 'divider' ? 1 : 48),
            visible: el.visible !== false,
          }))
      : [],
    sectionOrder: Array.isArray(raw?.sectionOrder)
      ? raw!.sectionOrder.map((k) => String(k)).filter(Boolean).slice(0, 12)
      : undefined,
    paperLayouts: sanitizePaperLayouts(raw?.paperLayouts),
  };
}

export function resolveCopyPrintSettingsForFormat(
  raw: Partial<InvoiceCopyPrintSettings> | null | undefined,
  role: 'customer' | 'rep',
  format: DualPrintFormat
): InvoiceCopyPrintSettings {
  const base = normalizeCopyPrintSettings(raw, role);
  const override = base.paperLayouts?.[format];
  if (!override || typeof override !== 'object') return base;
  return normalizeCopyPrintSettings({ ...base, ...override, paperLayouts: base.paperLayouts }, role);
}

export function sanitizeDesignerImageUrl(url: string | undefined): string {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('data:image/png;base64,') || s.startsWith('data:image/jpeg;base64,') || s.startsWith('data:image/webp;base64,')) return s;
  if (s.startsWith('/') || s.startsWith('https://') || s.startsWith('http://')) return s;
  return '';
}

export type InvoiceDesignerDataContext = Partial<Record<Exclude<InvoiceDesignerDataSource, 'none'>, string>> & Record<string, string | undefined>;

export function buildDesignerDataContext(
  doc: {
    customerName?: string;
    customerPhone?: string;
    customerAddress?: string;
    representativeName?: string;
    issuedBy?: string;
    warehouseName?: string;
    invoiceNumber?: string;
    date?: string;
    issueTime?: string;
    saleChannelLabel?: string;
    paymentTypeLabel?: string;
    statusLabel?: string;
    itemsCount?: number;
    totalPieces?: number;
    subtotal?: number;
    discountTotal?: number;
    grandTotal?: number;
    paidAmount?: number;
    remainingAmount?: number;
    previousBalance?: number;
    currentBalance?: number;
    notes?: string;
    currencyLabel?: string;
    customEntities?: Record<string, Record<string, unknown>>;
  },
  company?: {
    companyName?: string;
    companyPhones?: string;
    companyAddress?: string;
  },
  lang: 'ar' | 'en' = 'ar'
): InvoiceDesignerDataContext {
  const cur = doc.currencyLabel || (lang === 'en' ? 'EGP' : 'ج.م');
  const pieceWord = lang === 'en' ? 'pcs' : 'قطعة';
  const result: InvoiceDesignerDataContext = {
    customerName: String(doc.customerName || ''),
    customerPhone: String(doc.customerPhone || ''),
    customerAddress: String(doc.customerAddress || ''),
    repName: String(doc.representativeName || ''),
    issuedBy: String(doc.issuedBy || ''),
    warehouseName: String(doc.warehouseName || ''),
    invoiceNumber: String(doc.invoiceNumber || ''),
    invoiceDate: String(doc.date || ''),
    invoiceTime: String(doc.issueTime || ''),
    saleChannelLabel: String(doc.saleChannelLabel || ''),
    paymentTypeLabel: String(doc.paymentTypeLabel || ''),
    statusLabel: String(doc.statusLabel || ''),
    itemsCount: doc.itemsCount !== undefined ? String(doc.itemsCount) : '',
    totalPieces: doc.totalPieces !== undefined ? `${formatTotalPiecesValue(doc.totalPieces)} ${pieceWord}` : '',
    subtotal: doc.subtotal !== undefined ? `${formatPositivePrintAmount(Number(doc.subtotal))} ${cur}` : '',
    discountTotal: doc.discountTotal !== undefined ? `${formatPositivePrintAmount(Number(doc.discountTotal))} ${cur}` : '',
    grandTotal: doc.grandTotal !== undefined ? `${formatPositivePrintAmount(Number(doc.grandTotal))} ${cur}` : '',
    paidAmount: doc.paidAmount !== undefined ? `${formatPositivePrintAmount(Number(doc.paidAmount))} ${cur}` : '',
    remainingAmount: doc.remainingAmount !== undefined ? `${formatPositivePrintAmount(Number(doc.remainingAmount))} ${cur}` : '',
    previousBalance: doc.previousBalance !== undefined ? `${formatPositivePrintAmount(Number(doc.previousBalance))} ${cur}` : '',
    currentBalance: doc.currentBalance !== undefined ? `${formatPositivePrintAmount(Number(doc.currentBalance))} ${cur}` : '',
    companyName: String(company?.companyName || ''),
    companyPhones: String(company?.companyPhones || ''),
    companyAddress: String(company?.companyAddress || ''),
    notes: String(doc.notes || ''),
  };
  // Designer bindings are intentionally allowlisted: custom labels may read known
  // business fields, but must never expose arbitrary record properties or secrets.
  const allowedEntityFields: Record<string, ReadonlySet<string>> = {
    customers: new Set(['id', 'code', 'name', 'phone', 'phone2', 'address', 'city', 'area', 'routeName', 'balance', 'previousBalance', 'currentBalance']),
    suppliers: new Set(['id', 'code', 'name', 'phone', 'phone2', 'address', 'balance']),
    invoices: new Set(['id', 'invoiceNumber', 'date', 'type', 'status', 'customerName', 'customerPhone', 'supplierName', 'representativeName', 'warehouseName', 'subtotal', 'discount', 'discountTotal', 'grandTotal', 'paidAmount', 'remainingAmount', 'notes']),
    representatives: new Set(['id', 'code', 'name', 'phone', 'address']),
    warehouses: new Set(['id', 'code', 'name', 'address']),
    company: new Set(['companyName', 'companyPhones', 'companyAddress', 'address', 'phone1', 'phone2']),
  };
  const entities = (doc as { customEntities?: Record<string, Record<string, unknown>> }).customEntities;
  if (entities && typeof entities === 'object' && !Array.isArray(entities)) {
    for (const [entityName, entity] of Object.entries(entities)) {
      const allowedFields = allowedEntityFields[entityName];
      if (!allowedFields || !entity || typeof entity !== 'object' || Array.isArray(entity)) continue;
      for (const [fieldName, rawValue] of Object.entries(entity)) {
        if (!allowedFields.has(fieldName)) continue;
        if (rawValue === null || rawValue === undefined || ['string', 'number', 'boolean'].includes(typeof rawValue)) {
          result[`${entityName}.${fieldName}`] = rawValue === null || rawValue === undefined ? '' : String(rawValue);
        }
      }
    }
  }
  return result;
}

export function renderDesignerElementsHtml(
  elements: InvoiceDesignerElement[] | undefined,
  fallbackAlign: string,
  dataContext?: InvoiceDesignerDataContext,
  placementFilter?: InvoiceDesignerPlacement
): string {
  if (!Array.isArray(elements) || elements.length === 0) return '';
  return elements
    .filter((el) => {
      if (!el || el.visible === false) return false;
      if (placementFilter) {
        const elPlacement: InvoiceDesignerPlacement =
          el.placement && VALID_PLACEMENTS.has(el.placement) ? el.placement : 'after_table';
        return elPlacement === placementFilter;
      }
      return true;
    })
    .map((el) => {
      const safeAlign = el.align === 'left' || el.align === 'right' || el.align === 'center' ? el.align : fallbackAlign;
      const safeColor = /^#[0-9a-fA-F]{3,8}$/.test(String(el.color || '')) ? String(el.color) : '#0B224C';
      const safeBg = el.bgColor && /^#[0-9a-fA-F]{3,8}$/.test(String(el.bgColor)) ? String(el.bgColor) : '';
      const w = Math.max(10, Math.min(100, Number(el.widthPct || 100)));
      const mt = el.marginTopPx !== undefined ? Math.max(0, Math.min(40, Number(el.marginTopPx))) : 6;
      const mb = el.marginBottomPx !== undefined ? Math.max(0, Math.min(40, Number(el.marginBottomPx))) : 0;
      const pad = el.paddingPx !== undefined ? Math.max(0, Math.min(24, Number(el.paddingPx))) : el.type === 'box' ? 4 : 0;
      const bw = el.borderWidthPx !== undefined ? Math.max(0, Math.min(6, Number(el.borderWidthPx))) : el.type === 'box' ? 1 : 0;
      const ox = el.offsetXPx !== undefined ? Math.max(-120, Math.min(120, Number(el.offsetXPx))) : 0;
      const oy = el.offsetYPx !== undefined ? Math.max(-80, Math.min(80, Number(el.offsetYPx))) : 0;
      const transformCss = ox !== 0 || oy !== 0 ? `transform:translate(${ox}px, ${oy}px);` : '';
      const fontCss = el.fontFamily ? `font-family:${sanitizeDesignerFontFamily(el.fontFamily)};` : '';
      const bgCss = safeBg ? `background:${safeBg};` : el.type === 'box' ? 'background:#f8fafc;' : '';
      const borderCss = bw > 0 ? `border:${bw}px solid ${safeColor};border-radius:4px;` : '';
      const minHeightCss = (el.type === 'text' || el.type === 'box' || el.type === 'field') && el.heightPx && Number(el.heightPx) >= 18
        ? `min-height:${Math.min(200, Number(el.heightPx))}px;`
        : '';
      const style = `margin-top:${mt}px;margin-bottom:${mb}px;text-align:${safeAlign};font-size:${Math.max(7, Math.min(26, Number(el.fontSizePx || 10)))}px;font-weight:${el.bold ? '800' : '500'};color:${safeColor};${fontCss}${bgCss}${borderCss}padding:${pad}px ${pad > 0 ? pad + 2 : 0}px;${minHeightCss}${transformCss}word-break:break-word;width:${w}%;margin-inline:auto;`;

      const customPath = /^[a-z][a-z0-9_]{0,39}\.[a-zA-Z][a-zA-Z0-9_]{0,59}$/.test(String(el.customDataPath || '')) ? String(el.customDataPath) : null;
      const boundKey = customPath || (el.dataSource && el.dataSource !== 'none' && VALID_DATA_SOURCES.has(el.dataSource) ? el.dataSource : null);
      const resolvedBoundVal = boundKey && dataContext ? String(dataContext[boundKey] ?? '') : '';
      const composedText = (() => {
        if (el.type === 'field' || boundKey) {
          const prefix = String(el.label || el.text || '').trim();
          if (boundKey && dataContext) {
            if (!resolvedBoundVal && !prefix) return '';
            return prefix ? `${prefix}: ${resolvedBoundVal}` : resolvedBoundVal;
          }
          if (boundKey) {
            const meta = INVOICE_DESIGNER_DATA_SOURCES.find((d) => d.value === boundKey);
            return prefix ? `${prefix}: {${meta?.labelAr || boundKey}}` : `{${meta?.labelAr || boundKey}}`;
          }
        }
        return String(el.text || '');
      })();

      if (el.type === 'divider') {
        const h = Math.max(1, Math.min(8, Number(el.heightPx || 1)));
        return `<div class="designer-el" data-designer-id="${escapeHtml(el.id)}" style="margin:${mt}px auto ${mb}px;border-top:${h}px solid ${safeColor};width:${w}%;${transformCss}"></div>`;
      }
      if (el.type === 'image') {
        const safeSrc = sanitizeDesignerImageUrl(el.imageUrl);
        if (!safeSrc) return '';
        const h = Math.max(20, Math.min(200, Number(el.heightPx || 48)));
        return `<div class="designer-el" data-designer-id="${escapeHtml(el.id)}" style="margin:${mt}px 0 ${mb}px;text-align:${safeAlign};${transformCss}"><img src="${escapeHtml(safeSrc)}" alt="" style="max-width:${w}%;max-height:${h}px;object-fit:contain;" /></div>`;
      }
      if (!composedText) return '';
      return `<div class="designer-el" data-designer-id="${escapeHtml(el.id)}" style="${style}">${escapeHtml(composedText)}</div>`;
    })
    .join('');
}

const copyPrintSettingsCache: Partial<Record<'customer' | 'rep', InvoiceCopyPrintSettings>> = {};
const copyPrintSettingsHydration: Partial<Record<'customer' | 'rep', Promise<void>>> = {};
const copyPrintSettingsMutationVersion: Record<'customer' | 'rep', number> = { customer: 0, rep: 0 };

function defaultCopyPrintSettings(role: 'customer' | 'rep'): InvoiceCopyPrintSettings {
  return role === 'customer'
    ? { ...DEFAULT_CUSTOMER_PRINT_SETTINGS, columnWidthsPct: [...DEFAULT_CUSTOMER_PRINT_SETTINGS.columnWidthsPct] }
    : { ...DEFAULT_REP_PRINT_SETTINGS, columnWidthsPct: [...DEFAULT_REP_PRINT_SETTINGS.columnWidthsPct] };
}

function hydrateCopyPrintSettings(role: 'customer' | 'rep'): void {
  if (copyPrintSettingsHydration[role]) return;
  const hydrationVersion = copyPrintSettingsMutationVersion[role];
  copyPrintSettingsHydration[role] = (async () => {
    const { getKV, setKV } = await import('../services/localDb');
    const stored = await getKV<InvoiceCopyPrintSettings>('dual_invoice_print_settings', role);
    if (stored && typeof stored === 'object') {
      if (hydrationVersion === copyPrintSettingsMutationVersion[role]) {
        copyPrintSettingsCache[role] = normalizeCopyPrintSettings(stored, role);
      }
      return;
    }
    if (hydrationVersion !== copyPrintSettingsMutationVersion[role]) return;
    try {
      const raw = typeof localStorage !== 'undefined'
        ? localStorage.getItem(`${PRINT_SETTINGS_STORAGE_KEY_PREFIX}${role}`)
        : null;
      if (!raw) return;
      const legacy = normalizeCopyPrintSettings(JSON.parse(raw), role);
      if (hydrationVersion !== copyPrintSettingsMutationVersion[role]) return;
      await setKV('dual_invoice_print_settings', role, legacy);
      const verified = await getKV<InvoiceCopyPrintSettings>('dual_invoice_print_settings', role);
      if (!verified || JSON.stringify(verified) !== JSON.stringify(legacy)) {
        throw new Error('SQLite print settings migration read-back did not match; legacy source was retained.');
      }
      if (hydrationVersion === copyPrintSettingsMutationVersion[role]) {
        copyPrintSettingsCache[role] = normalizeCopyPrintSettings(verified, role);
      }
      try { localStorage.removeItem(`${PRINT_SETTINGS_STORAGE_KEY_PREFIX}${role}`); } catch { /* legacy cleanup only */ }
    } catch (error) {
      console.error('[TEJARTY] SQLite print settings migration failed:', error);
    }
  })().catch((error) => {
    console.error('[TEJARTY] SQLite invoice print settings hydration failed:', error);
  }).finally(() => { delete copyPrintSettingsHydration[role]; });
}

export function loadCopyPrintSettings(role: 'customer' | 'rep'): InvoiceCopyPrintSettings {
  // Hydration imports legacy browser values asynchronously into SQLite. Never
  // read localStorage as a synchronous operational fallback during rendering.
  hydrateCopyPrintSettings(role);
  if (copyPrintSettingsCache[role]) return normalizeCopyPrintSettings(copyPrintSettingsCache[role], role);
  return defaultCopyPrintSettings(role);
}

export function saveCopyPrintSettings(role: 'customer' | 'rep', value: InvoiceCopyPrintSettings): void {
  const normalized = normalizeCopyPrintSettings(value, role);
  copyPrintSettingsMutationVersion[role] += 1;
  copyPrintSettingsCache[role] = normalized;
  void import('../services/localDb').then(async ({ getKV, setKV }) => {
    await setKV('dual_invoice_print_settings', role, normalized);
    const verified = await getKV<InvoiceCopyPrintSettings>('dual_invoice_print_settings', role);
    if (!verified || JSON.stringify(verified) !== JSON.stringify(normalized)) {
      throw new Error('SQLite print settings read-back did not match; legacy source was retained.');
    }
    try { localStorage.removeItem(`${PRINT_SETTINGS_STORAGE_KEY_PREFIX}${role}`); } catch { /* legacy cleanup only */ }
  }).catch((error) => console.error('[TEJARTY] SQLite print settings persistence failed:', error));
}

export function resetCopyPrintSettings(role: 'customer' | 'rep'): InvoiceCopyPrintSettings {
  const defaults = role === 'customer'
    ? { ...DEFAULT_CUSTOMER_PRINT_SETTINGS, columnWidthsPct: [...DEFAULT_CUSTOMER_PRINT_SETTINGS.columnWidthsPct] }
    : { ...DEFAULT_REP_PRINT_SETTINGS, columnWidthsPct: [...DEFAULT_REP_PRINT_SETTINGS.columnWidthsPct] };
  saveCopyPrintSettings(role, defaults);
  return defaults;
}

/**
 * Resolves independent copy layout settings exclusively from Settings & Backup:
 * 1) Persisted central PostgreSQL settings (`settings.extraSettings.dualInvoicePrintSettings[role]`)
 * 2) Device-local SQLite cache saved by Settings & Backup
 * 3) Approved defaults
 */
const SHARED_INVOICE_DESIGNER_FIELDS = [
  'fontFamily',
  'marginTopMm',
  'marginBottomMm',
  'marginRightMm',
  'marginLeftMm',
  'fontSizePx',
  'headerFontSizePx',
  'metaFontSizePx',
  'totalsFontSizePx',
  'rowHeightPx',
  'lineHeight',
  'columnGapPx',
  'spacingPx',
  'tableToTotalsSpacingPx',
  'textAlign',
  'numberAlign',
  'wrapText',
  'logoSizePx',
  'logoPosition',
  'logoOffsetX',
  'logoOffsetY',
  'tableAlign',
  'tableWidthPct',
  'tableOffsetX',
  'tableOffsetY',
  'showTotalPieces',
  'hiddenFields',
  'customElements',
  'sectionOffsets',
  'sectionOrder',
] as const;

/** Merge the central visual designer while retaining each copy's table geometry. */
/** Inline style for the logo nudge; empty when the user has not moved it. */
export function logoNudgeStyle(ps?: Partial<InvoiceCopyPrintSettings> | null): { position?: 'relative'; left?: string; top?: string } {
  const x = Number(ps?.logoOffsetX) || 0;
  const y = Number(ps?.logoOffsetY) || 0;
  return x || y ? { position: 'relative', left: `${x}px`, top: `${y}px` } : {};
}

/** Inline style for the items table box; empty at the default full width with no nudge. */
export function tableBoxStyle(ps?: Partial<InvoiceCopyPrintSettings> | null): {
  width?: string; minWidth?: string; marginLeft?: string; marginRight?: string; position?: 'relative'; left?: string; top?: string;
} {
  const width = Number(ps?.tableWidthPct) || 100;
  const x = Number(ps?.tableOffsetX) || 0;
  const y = Number(ps?.tableOffsetY) || 0;
  const align = ps?.tableAlign || 'center';
  return {
    ...(width < 100
      ? { width: `${width}%`, minWidth: '0', marginLeft: align === 'left' ? '0' : 'auto', marginRight: align === 'right' ? '0' : 'auto' }
      : {}),
    ...(x || y ? { position: 'relative' as const, left: `${x}px`, top: `${y}px` } : {}),
  };
}

const toCssText = (style: Record<string, string | undefined>): string =>
  Object.entries(style)
    .map(([key, value]) => `${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}: ${value} !important;`)
    .join(' ');

export function applySharedInvoiceDesignerSettings(
  target: InvoiceCopyPrintSettings,
  source: InvoiceCopyPrintSettings
): InvoiceCopyPrintSettings {
  const mergeFields = (base: Record<string, any>, shared: Record<string, any>) => {
    const merged = { ...base };
    for (const key of SHARED_INVOICE_DESIGNER_FIELDS) {
      if (shared[key] !== undefined) merged[key] = shared[key];
    }
    return merged;
  };
  const merged = mergeFields(target as unknown as Record<string, any>, source as unknown as Record<string, any>);
  // Keep role-specific designer elements when explicitly configured; the shared
  // preview fills them only for a role that has no own elements.
  if (Array.isArray(target.customElements) && target.customElements.length > 0) {
    merged.customElements = target.customElements;
  }
  const paperLayouts = { ...(target.paperLayouts || {}) };
  for (const format of ['a4', 'thermal80', 'thermal58'] as DualPrintFormat[]) {
    const sharedFormat = source.paperLayouts?.[format];
    if (!sharedFormat || typeof sharedFormat !== 'object') continue;
    const targetFormat = paperLayouts[format] || {};
    paperLayouts[format] = mergeFields(
      targetFormat as unknown as Record<string, any>,
      sharedFormat as unknown as Record<string, any>
    ) as Partial<Omit<InvoiceCopyPrintSettings, 'paperLayouts'>>;
  }
  if (Object.keys(paperLayouts).length > 0) merged.paperLayouts = paperLayouts;
  return merged as unknown as InvoiceCopyPrintSettings;
}

export function resolveEffectiveCopyPrintSettings(
  role: 'customer' | 'rep',
  settings?: Partial<SystemSettings> | null
): InvoiceCopyPrintSettings {
  const allCopies = settings?.extraSettings?.dualInvoicePrintSettings;
  const roleSpecific = allCopies?.[role];
  // The Settings & Backup designer is the single visual source of truth.
  // Keep only role-specific table geometry; shared visual controls and designer
  // elements always come from the same central preview configuration.
  const sharedSource = allCopies?.customer || allCopies?.rep;
  const roleLayout = roleSpecific && typeof roleSpecific === 'object'
    ? normalizeCopyPrintSettings(roleSpecific, role)
    : loadCopyPrintSettings(role);
  if (!sharedSource || typeof sharedSource !== 'object') return roleLayout;
  const sharedLayout = normalizeCopyPrintSettings(sharedSource, allCopies?.customer ? 'customer' : 'rep');
  return applySharedInvoiceDesignerSettings(roleLayout, sharedLayout);
}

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
  customerRecord?: Record<string, unknown>;
  supplierRecord?: Record<string, unknown>;
  companyRecord?: Record<string, unknown>;
  /** Additional entity records keyed by safe source name for universal designer bindings. */
  customEntities?: Record<string, Record<string, unknown>>;
  /**
   * Grouping mode for the dual invoice bundle:
   * - Customer consolidated copy is ALWAYS grouped strictly by product group/category
   *   (`المجموعة`) with exact 4 columns: المجموعة | إجمالي الكمية | الوحدة | إجمالي القيمة.
   *   It never prints individual product rows or unit selling prices.
   * - Representative preparation copy remains fully detailed in its 7 agreed columns.
   */
  groupBy?: 'group' | 'department' | 'company';
  /** @deprecated Disabled by approved customer-invoice specification (no per-company pricing override). */
  companyPriceOverrides?: Record<string, number>;
  /** Optional customer account balances for printing only (never mutates DB balances) */
  previousBalance?: number;
  currentBalance?: number;
  /** Optional last 3 actual selling prices per product for this customer (Rep invoice ONLY — NEVER Customer copy) */
  lastThreePricesByProduct?: Record<string, LastThreePriceEntry[]>;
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
  groupBy: 'group' | 'department';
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
  totalPieces: number;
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
  /** Optional last 3 actual confirmed prices for this customer per product (Rep copy ONLY) */
  lastThreePricesByProduct?: Record<string, LastThreePriceEntry[]>;
  currencyLabel: string;
  customEntities?: Record<string, Record<string, unknown>>;
}

export interface CustomerConsolidatedUnitQty {
  unit: string;
  quantity: number;
}

export interface CustomerConsolidatedRow {
  groupId: string;
  /** Individual product lines retained inside the customer group summary. */
  itemDetails: Array<{ productName: string; quantity: number; unit: string; unitPrice: number; lineTotal: number; discount: number }>;
  groupName: string;
  /** Alias preserved for callers reading departmentId/departmentName */
  departmentId: string;
  departmentName: string;
  grossTotal: number;
  lineDiscountTotal: number;
  allocatedInvoiceDiscount: number;
  allocatedTax: number;
  netTotal: number;
  /**
   * Separate quantities per unit — NEVER sums mismatched units into one number.
   * Individual product names, quantities, units, unit prices, line totals and discounts are retained in itemDetails.
   */
  unitQuantities: CustomerConsolidatedUnitQty[];
  hasMixedUnits: boolean;
  /** Populated ONLY when every item in the group uses the exact same unit. */
  totalQtyDisplay?: number;
  displayUnit?: string;
}

export interface CustomerConsolidatedInvoice {
  kind: 'customer_consolidated';
  groupBy: 'group';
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
  itemsCount: number;
  totalPieces: number;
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
  notes?: string;
  isReprint?: boolean;
  reconciliationDelta: number;
  isReconciled: boolean;
  currencyLabel: string;
  customEntities?: Record<string, Record<string, unknown>>;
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
  // Prefer immutable invoice-time product details; live catalog is only a legacy fallback.
  const snapshot = item.productSnapshot || {};
  const classification = [snapshot.class1 || snapshot.flavor, snapshot.class2, snapshot.color, snapshot.size]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .join(' / ') || [prod?.class1?.trim(), prod?.class2?.trim(), prod?.color?.trim(), prod?.size?.trim()]
      .filter(Boolean)
      .join(' / ');
  const brand = String(snapshot.brand || prod?.brand || '').trim();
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

function resolveCustomerGroupBucket(
  item: InvoiceItem,
  productMap: Map<string, Product>,
  groupMap: Map<string, ProductGroup>,
  categoryMap: Map<string, ProductCategory>,
  lang: 'ar' | 'en'
): { groupId: string; groupName: string } {
  const prod = productMap.get(item.productId);
  const cat =
    (item.categoryId ? categoryMap.get(item.categoryId) : undefined) ||
    (prod?.categoryId ? categoryMap.get(prod.categoryId) : undefined);
  const grp =
    (item.groupId ? groupMap.get(item.groupId) : undefined) ||
    (prod?.groupId ? groupMap.get(prod.groupId) : undefined) ||
    (cat?.groupId ? groupMap.get(cat.groupId) : undefined);

  // Level 2 category (المجموعة, e.g. بسكويت / عصائر / شبسي / فلامنكو) is the primary customer-facing group.
  // Falls back cleanly to product_groups (القسم الرئيسي) when no category is assigned.
  const resolvedGroupName = (
    cat?.name ||
    item.categoryName ||
    prod?.category ||
    grp?.name ||
    item.groupName ||
    prod?.groupName ||
    ''
  ).trim();
  const fallbackLabel = lang === 'en' ? 'Ungrouped' : 'مجموعة غير محددة';
  const groupName = resolvedGroupName || fallbackLabel;
  const groupId =
    cat?.id ||
    item.categoryId ||
    prod?.categoryId ||
    grp?.id ||
    item.groupId ||
    prod?.groupId ||
    (resolvedGroupName ? `grp:${resolvedGroupName.toLowerCase()}` : 'grp:ungrouped');

  return { groupId, groupName };
}

/**
 * Pure builder producing BOTH linked documents from ONE single sales invoice:
 * 1) repInvoice (Representative Preparation Invoice) — full item details (name, flavor, brand, unit, qty, price, total).
 * 2) customerInvoice (Customer Consolidated Invoice) — strictly grouped by product group (المجموعة)
 *    with four columns only: group, total quantity, unit, and total group value.
 *    Individual product names and unit prices are not rendered on the customer copy.
 */
export function buildDualInvoiceDocuments(
  invoice: Invoice,
  context: DualInvoiceBuildContext = {}
): DualInvoiceBundle {
  const lang: 'ar' | 'en' = context.lang === 'en' ? 'en' : 'ar';
  const currencyLabel = context.currencyLabel || (lang === 'en' ? 'EGP' : 'ج.م');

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

  // Preserve department display order according to productGroups.sortOrder (used for rep invoice)
  const groupOrderMap = new Map<string, number>();
  (context.productGroups || []).forEach((g, idx) => {
    groupOrderMap.set(g.id, Number.isFinite(Number(g.sortOrder)) ? Number(g.sortOrder) : idx);
  });

  // 1) Rep preparation sections (detailed items grouped by department)
  const sectionMap = new Map<string, RepPrepDepartmentSection>();
  // 2) Customer consolidated aggregation (strictly by المجموعة)
  const custGroupAggMap = new Map<
    string,
    {
      groupId: string;
      groupName: string;
      grossTotal: number;
      lineDiscountTotal: number;
      lineNetTotal: number;
      itemDetails: Array<{ productName: string; quantity: number; unit: string; unitPrice: number; lineTotal: number; discount: number }>;
      unitQtyMap: Map<string, number>;
    }
  >();

  let sumLineGross = 0;
  let sumLineDiscounts = 0;
  let sumLineNet = 0;

  for (const item of invoice.items || []) {
    const tax = resolveItemTaxonomy(item, productMap, groupMap, categoryMap, lang);
    const custBucket = resolveCustomerGroupBucket(item, productMap, groupMap, categoryMap, lang);

    const unitKey = String(item.unit || '').trim() || (lang === 'en' ? 'unit' : 'وحدة');
    const qty = Number(item.quantity || 0);
    const unitPrice = round2(item.unitPrice);
    const lineDiscount = round2(item.discount || 0);
    const lineGross = round2(item.isFreeGift ? 0 : qty * unitPrice);
    const lineNet = round2(
      item.total !== undefined && item.total !== null
        ? Number(item.total)
        : Math.max(0, lineGross - lineDiscount)
    );
    const returnedQty = returnedMap.get(`${item.productId}::${String(item.unit || '').trim()}`) || 0;

    sumLineGross = round2(sumLineGross + lineGross);
    sumLineDiscounts = round2(sumLineDiscounts + lineDiscount);
    sumLineNet = round2(sumLineNet + lineNet);

    const repRow: RepPrepItemRow = {
      productId: item.productId,
      // App-originated invoice lines may omit the denormalized name while retaining a valid productId.
      // Resolve the current catalog name as a safe fallback so the rep preparation copy never prints a blank item.
      productName: String(item.productName || productMap.get(item.productId)?.name || (lang === 'en' ? 'Unnamed item' : 'صنف بدون اسم')),
      productCode: tax.code,
      barcode: tax.barcode,
      image: tax.image,
      brand: tax.brand,
      departmentId: tax.departmentId,
      departmentName: tax.departmentName,
      groupName: tax.groupName || custBucket.groupName,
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

    let section = sectionMap.get(tax.departmentId);
    if (!section) {
      section = {
        departmentId: tax.departmentId,
        departmentName: tax.departmentName,
        items: [],
        departmentSubtotal: 0,
      };
      sectionMap.set(tax.departmentId, section);
    }
    section.items.push(repRow);
    section.departmentSubtotal = round2(section.departmentSubtotal + lineNet);

    let agg = custGroupAggMap.get(custBucket.groupId);
    if (!agg) {
      agg = {
        groupId: custBucket.groupId,
        groupName: custBucket.groupName,
        grossTotal: 0,
        lineDiscountTotal: 0,
        lineNetTotal: 0,
        itemDetails: [],
        unitQtyMap: new Map<string, number>(),
      };
      custGroupAggMap.set(custBucket.groupId, agg);
    }
    agg.grossTotal = round2(agg.grossTotal + lineGross);
    agg.lineDiscountTotal = round2(agg.lineDiscountTotal + lineDiscount);
    agg.lineNetTotal = round2(agg.lineNetTotal + lineNet);
    agg.itemDetails.push({
      productName: String(item.productName || productMap.get(item.productId)?.name || (lang === 'en' ? 'Unnamed item' : 'صنف بدون اسم')),
      quantity: qty,
      unit: unitKey,
      unitPrice,
      lineTotal: lineNet,
      discount: lineDiscount,
    });
    agg.unitQtyMap.set(unitKey, round2((agg.unitQtyMap.get(unitKey) || 0) + qty));
  }

  const sortByDeptOrder = (a: { departmentId: string; departmentName: string }, b: { departmentId: string; departmentName: string }) => {
    const oa = groupOrderMap.has(a.departmentId) ? groupOrderMap.get(a.departmentId)! : 999999;
    const ob = groupOrderMap.has(b.departmentId) ? groupOrderMap.get(b.departmentId)! : 999999;
    if (oa !== ob) return oa - ob;
    return a.departmentName.localeCompare(b.departmentName, 'ar');
  };

  const sections = Array.from(sectionMap.values()).sort(sortByDeptOrder);
  const orderedAggs = Array.from(custGroupAggMap.values()).sort((a, b) =>
    a.groupName.localeCompare(b.groupName, 'ar')
  );

  const invoiceDiscountTotal = round2(invoice.discountTotal || 0);
  const invoiceTaxTotal = round2(invoice.taxTotal || 0);
  const lineDiscountDelta = Math.max(0, round2(invoiceDiscountTotal - sumLineDiscounts));

  const invoiceSubtotal = round2(invoice.subtotal !== undefined ? invoice.subtotal : sumLineGross);
  const invoiceGrandTotal = round2(invoice.grandTotal);
  const invoicePaid = round2(invoice.paidAmount || 0);
  const invoiceRemaining =
    invoice.paidAmount !== undefined
      ? Math.max(0, round2(invoiceGrandTotal - invoicePaid))
      : Math.max(0, round2(invoice.remainingAmount || 0));

  // Proportional exact allocation of invoice-level discount delta & tax & rounding adjustments
  const weights = orderedAggs.map((a) => (a.lineNetTotal > 0 ? a.lineNetTotal : Math.max(0, a.grossTotal)));
  const allocatedInvDiscounts = allocateAmountByWeights(lineDiscountDelta, weights);
  const allocatedTaxes = allocateAmountByWeights(invoiceTaxTotal, weights);

  const preAdjustNetSum = round2(
    orderedAggs.reduce(
      (acc, a, idx) => acc + a.lineNetTotal - allocatedInvDiscounts[idx] + allocatedTaxes[idx],
      0
    )
  );
  const adjustmentDelta = round2(invoiceGrandTotal - preAdjustNetSum);
  const allocatedAdjustments = allocateAmountByWeights(adjustmentDelta, weights);

  const customerRows: CustomerConsolidatedRow[] = orderedAggs.map((agg, idx) => {
    const unitQuantities: CustomerConsolidatedUnitQty[] = Array.from(agg.unitQtyMap.entries()).map(
      ([unit, quantity]) => ({ unit, quantity })
    );
    const hasMixedUnits = unitQuantities.length > 1;
    const netTotal = round2(
      agg.lineNetTotal - allocatedInvDiscounts[idx] + allocatedTaxes[idx] + allocatedAdjustments[idx]
    );

    // STRICT RULE: Only show a single combined quantity when every item shares the EXACT same unit.
    // Mixed/incompatible units are kept separate per unit — never merged into one misleading number.
    const totalQtyDisplay = !hasMixedUnits && unitQuantities.length === 1 ? unitQuantities[0].quantity : undefined;
    const displayUnit = !hasMixedUnits && unitQuantities.length === 1 ? unitQuantities[0].unit : undefined;

    return {
      groupId: agg.groupId,
      groupName: agg.groupName,
      itemDetails: agg.itemDetails,
      departmentId: agg.groupId,
      departmentName: agg.groupName,
      grossTotal: agg.grossTotal,
      lineDiscountTotal: agg.lineDiscountTotal,
      allocatedInvoiceDiscount: allocatedInvDiscounts[idx],
      allocatedTax: allocatedTaxes[idx],
      netTotal,
      unitQuantities,
      hasMixedUnits,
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
    notes: invoice.notes || undefined,
    isReprint: Boolean(context.isReprint),
    currencyLabel,
    customEntities: {
      ...(context.customEntities || {}),
      customers: context.customerRecord || { name: invoice.customerName || '', phone: context.customerPhone || invoice.customerPhone || '', address: context.customerAddress || '' },
      suppliers: context.supplierRecord || { id: invoice.supplierId || '', name: invoice.supplierName || '' },
      invoices: invoice as unknown as Record<string, unknown>,
      representatives: (repObj || {}) as unknown as Record<string, unknown>,
      warehouses: (warehouseObj || {}) as unknown as Record<string, unknown>,
      company: context.companyRecord || {},
    },
  };

  const itemsCount = (invoice.items || []).length;
  const totalPieces = computeInvoiceTotalPieces(invoice.items);

  return {
    repInvoice: {
      kind: 'rep_preparation',
      groupBy: 'department',
      ...commonHeader,
      representativePhone: repObj?.phone || undefined,
      sections,
      itemsCount,
      totalPieces,
      notes: invoice.notes || undefined,
    },
    customerInvoice: {
      kind: 'customer_consolidated',
      groupBy: 'group',
      ...commonHeader,
      rows: customerRows,
      itemsCount,
      totalPieces,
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
  paperWidthMm?: number;
  printableWidthMm?: number;
  bottomFeedMm?: number;
  fontScale?: number;
  printSettings?: Partial<InvoiceCopyPrintSettings>;
  copyRole?: 'customer' | 'rep';
}

function basePrintCss(
  dir: 'rtl' | 'ltr',
  format: DualPrintFormat,
  opts: ThermalLayoutCssOptions = {}
): string {
  const isThermal = format === 'thermal80' || format === 'thermal58';
  const defaultPaperMm = format === 'thermal58' ? 58 : 80;
  const paperMm = isThermal
    ? Math.max(20, Math.min(420, Number(opts.paperWidthMm || defaultPaperMm)))
    : 210;
  const defaultInnerMm = format === 'thermal58' ? 48 : 72; // XP-Q805K / XP-Q808K: 72mm / 576 dots @ 203 DPI
  const innerMm = isThermal
    ? Math.max(20, Math.min(paperMm, Number(opts.printableWidthMm || defaultInnerMm)))
    : 210;
  const sideMarginMm = isThermal ? Math.max(0, Math.round(((paperMm - innerMm) / 2) * 10) / 10) : 10;
  const hasCustomSettings = Boolean(opts.printSettings);
  const ps = opts.printSettings
    ? normalizeCopyPrintSettings(opts.printSettings, opts.copyRole || 'customer')
    : null;
  const mTop = ps ? ps.marginTopMm : isThermal ? 1.5 : 10;
  const mBottom = ps ? ps.marginBottomMm : isThermal ? Math.max(0, Math.min(50, Number(opts.bottomFeedMm ?? 8))) : 10;
  const mRight = ps ? ps.marginRightMm : isThermal ? sideMarginMm : 10;
  const mLeft = ps ? ps.marginLeftMm : isThermal ? sideMarginMm : 10;
  const bottomFeedMm = isThermal ? Math.max(0, Math.min(50, Number(opts.bottomFeedMm ?? mBottom ?? 8))) : 0;
  const fontScale = Number.isFinite(Number(opts.fontScale))
    ? Math.max(0.6, Math.min(2.0, Number(opts.fontScale)))
    : 1;
  // The native Windows/Android bridges define thermal roll width and dynamic height.
  // A CSS descriptor such as "80mm auto" is invalid and can trigger Chromium's A4 fallback.
  const pageSize = isThermal ? 'auto' : 'A4';
  // No thermal page margin: drivers often report only the 72mm printable width as the
  // page, and extra side margins then push the left edge of an RTL receipt off paper.
  // On a wider page the body centres itself with margin: 0 auto.
  const pageMargin = isThermal
    ? '0mm'
    : `${mTop}mm ${mRight}mm ${mBottom}mm ${mLeft}mm`;
  const maxSafeThermalInnerSide = isThermal ? Math.max(0, (innerMm - 32) / 2) : mRight;
  const innerPadRightMm = isThermal ? Math.min(hasCustomSettings ? mRight : 0.5, maxSafeThermalInnerSide) : mRight;
  const innerPadLeftMm = isThermal ? Math.min(hasCustomSettings ? mLeft : 0.5, maxSafeThermalInnerSide) : mLeft;
  const innerPadTopMm = isThermal ? (hasCustomSettings ? mTop : 1.5) : mTop;
  const innerPadBottomMm = isThermal ? Math.max(bottomFeedMm, hasCustomSettings ? mBottom : 0) : mBottom;
  const bodyWidth = isThermal ? `${innerMm}mm` : '100%';
  const basePx = ps ? ps.fontSizePx : format === 'thermal58' ? 8.5 : format === 'thermal80' ? 9.5 : 11;
  const fontSize = `${Math.round(basePx * fontScale * 10) / 10}px`;
  const headerFontPx = ps ? Math.round(ps.headerFontSizePx * fontScale * 10) / 10 : isThermal ? 13 : 18;
  const metaFontPx = ps ? Math.round(ps.metaFontSizePx * fontScale * 10) / 10 : Math.max(7.5, Math.round(basePx * 0.9 * fontScale * 10) / 10);
  const totalsFontPx = ps ? Math.round(ps.totalsFontSizePx * fontScale * 10) / 10 : Math.max(8, Math.round(basePx * 0.98 * fontScale * 10) / 10);
  const logoMaxH = ps ? ps.logoSizePx : isThermal ? 32 : 48;
  const rowPadV = ps ? Math.max(2, Math.round((ps.rowHeightPx - basePx) / 2)) : isThermal ? 3 : 5;
  const cellPadH = ps ? ps.columnGapPx : isThermal ? 2 : 5;
  const sectionGap = ps ? ps.spacingPx : 8;
  const tableToTotalsGap = ps ? ps.tableToTotalsSpacingPx : sectionGap;
  const lineHeight = ps ? ps.lineHeight : 1.4;
  const textAlign = ps ? ps.textAlign : dir === 'ltr' ? 'left' : 'right';
  const numberAlign = ps ? ps.numberAlign : 'center';
  // Never allow a no-wrap preference to push invoice text outside the physical paper.
  const wrapRule = 'white-space: normal; word-break: break-word; overflow-wrap: anywhere;';

  const resolvedFontFamily = ps?.fontFamily
    ? sanitizeDesignerFontFamily(ps.fontFamily)
    : INVOICE_DESIGNER_FONT_FAMILIES[0].value;

  return `
    @page { size: ${pageSize}; margin: ${pageMargin}; }
    * { box-sizing: border-box; font-family: ${resolvedFontFamily}; }
    html, body { margin: 0; padding: 0; height: auto !important; overflow: visible !important; background: #fff; color: #000; color-scheme: light; direction: ${dir}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { width: ${bodyWidth}; max-width: 100%; margin: 0 auto; padding: ${isThermal ? `${innerPadTopMm}mm ${innerPadRightMm}mm ${innerPadBottomMm}mm ${innerPadLeftMm}mm` : `${hasCustomSettings ? `${mTop}mm ${mRight}mm ${mBottom}mm ${mLeft}mm` : '6px'}`}; font-size: ${fontSize}; line-height: ${lineHeight}; }
    .doc-header { transform: translate(${(isThermal ? 0 : (ps?.sectionOffsets?.header?.x || 0))}px, ${ps?.sectionOffsets?.header?.y || 0}px); display: flex; justify-content: space-between; align-items: center; gap: ${sectionGap}px; border-bottom: 2px solid #001868; padding-bottom: 5px; margin-bottom: ${sectionGap}px; ${isThermal ? 'flex-direction: column; text-align: center; border-bottom-color: #000;' : ''} }
    .brand-block { display: flex; align-items: center; gap: ${sectionGap}px; ${isThermal ? 'flex-direction: column; justify-content: center; gap: 2px;' : ''} }
    .brand-logo { max-height: ${logoMaxH}px; max-width: ${Math.round(logoMaxH * 2.6)}px; object-fit: contain; }
    ${ps?.logoPosition === 'left' || ps?.logoPosition === 'right' ? `.brand-block { flex-direction: row; direction: ${ps.logoPosition === 'left' ? 'ltr' : 'rtl'}; justify-content: center; align-self: stretch; gap: 6px; } .brand-block > div { direction: ${dir}; flex: 1; min-width: 0; } .brand-logo { max-width: 45%; flex-shrink: 0; }` : ps?.logoPosition === 'top' ? '.brand-block { flex-direction: column; justify-content: center; }' : ''}
    ${toCssText(logoNudgeStyle(ps)) ? `.brand-logo { ${toCssText(logoNudgeStyle(ps))} }` : ''}
    .brand-name { margin: 0; font-size: ${headerFontPx}px; font-weight: 900; color: #001868; }
    .brand-sub { margin: 1px 0 0; font-size: ${Math.max(7.5, Math.round(metaFontPx * 0.92 * 10) / 10)}px; color: #334155; }
    .doc-badge { background: #EEF3FA; border: 1.5px solid #001868; border-radius: 5px; padding: ${isThermal ? '3px 7px' : '6px 12px'}; text-align: center; min-width: ${isThermal ? 'auto' : '170px'}; }
    .doc-badge .doc-kind { display: block; font-weight: 900; color: #001868; font-size: ${Math.max(8.5, Math.round(headerFontPx * 0.72 * 10) / 10)}px; }
    .doc-badge .doc-num { display: block; font-family: monospace; font-weight: 900; color: #C80000; font-size: ${Math.max(9.5, Math.round(headerFontPx * 0.82 * 10) / 10)}px; margin-top: 1px; direction: ltr; }
    .status-banner { text-align: center; font-weight: 900; padding: 5px 8px; border-radius: 5px; margin-bottom: ${sectionGap}px; font-size: ${isThermal ? '9px' : '11.5px'}; }
    .status-banner.cancelled { background: #fef2f2; border: 2px solid #dc2626; color: #991b1b; }
    .status-banner.draft { background: #fffbeb; border: 1.5px dashed #d97706; color: #92400e; }
    .meta-grid { transform: translate(${(isThermal ? 0 : (ps?.sectionOffsets?.meta?.x || 0))}px, ${ps?.sectionOffsets?.meta?.y || 0}px); display: grid; grid-template-columns: ${isThermal ? '1fr' : 'repeat(3, 1fr)'}; gap: ${isThermal ? '2px' : '5px 10px'}; background: #f8fafc; border: 1px solid #94a3b8; border-radius: 4px; padding: ${isThermal ? '5px' : '7px 10px'}; margin-bottom: ${sectionGap}px; font-size: ${metaFontPx}px; }
    .meta-item { display: flex; gap: 4px; flex-wrap: wrap; }
    .meta-pair { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 12px; grid-column: 1 / -1; min-width: 0; }
    .meta-pair.meta-pair-compact { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); align-items: baseline; gap: 4px 10px; }
    .meta-pair.meta-pair-compact .meta-item { min-width: 0; align-items: baseline; }
    .meta-pair.meta-pair-compact .meta-item strong { min-width: 0; overflow-wrap: anywhere; }
    @media (max-width: 260px) { .meta-pair.meta-pair-compact { grid-template-columns: minmax(0, 1fr); } }
    .meta-label { color: #475569; font-weight: 700; }
    .dept-section { margin-bottom: ${Math.max(4, Math.round(sectionGap * 0.75))}px; }
    .dept-title { background: #EEF3FA; border: 1px solid #94a3b8; border-${dir === 'ltr' ? 'left' : 'right'}: 3px solid #001868; padding: 3px 6px; font-weight: 900; color: #001868; font-size: ${Math.max(8, Math.round(basePx * 1.02 * fontScale * 10) / 10)}px; display: flex; justify-content: space-between; page-break-after: avoid; break-after: avoid; }
    table.invoice-table { transform: translate(${(isThermal ? 0 : (ps?.sectionOffsets?.table?.x || 0))}px, ${ps?.sectionOffsets?.table?.y || 0}px); width: 100%; max-width: 100%; min-width: 100%; margin-left: 0; margin-right: 0; border-collapse: collapse; table-layout: fixed; direction: rtl; margin-bottom: ${Math.max(4, Math.round(sectionGap * 0.5))}px; border: 1.5px solid #001868; }
    .invoice-table { direction: rtl; unicode-bidi: isolate; }
    ${toCssText(tableBoxStyle(ps)) ? `table.invoice-table { ${toCssText(tableBoxStyle(ps))} }` : ''}
    .invoice-table thead { display: table-header-group !important; }
    .invoice-table tbody { display: table-row-group !important; }
    .invoice-table tr { display: table-row !important; page-break-inside: avoid; break-inside: avoid; }
    .invoice-table th, .invoice-table td { overflow: visible; }
    table.invoice-table th, table.invoice-table td { min-width: 0; max-width: 100%; }
     table.invoice-table th { background: #001868; color: #fff; padding: ${rowPadV}px ${cellPadH}px; border: 1px solid #001868; text-align: ${textAlign}; font-size: ${Math.max(6.8, Math.round(basePx * (isThermal ? 0.86 : 0.88) * fontScale * 10) / 10)}px; font-weight: 800; line-height: 1.3; ${wrapRule} }
    table.invoice-table td { padding: ${rowPadV}px ${cellPadH}px; border: 1px solid #94a3b8; text-align: ${textAlign}; vertical-align: middle; font-size: ${fontSize}; line-height: ${lineHeight}; ${ps ? `min-height: ${ps.rowHeightPx}px;` : ''} ${wrapRule} }
    table.invoice-table tbody tr:nth-child(even) td { background: #f8fafc; }
    .customer-item-detail { margin-top: 2px; font-size: 0.92em; font-weight: 600; line-height: 1.25; overflow-wrap: anywhere; }
    .customer-item-detail span { display: inline-block; margin-inline-start: 3px; font-weight: 700; white-space: normal; }
    .num { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; text-align: ${numberAlign} !important; direction: ltr; unicode-bidi: isolate; white-space: nowrap; word-break: keep-all; overflow-wrap: normal; }
    ${isThermal ? '.total-row .num { white-space: normal !important; word-break: break-word !important; overflow-wrap: anywhere !important; }' : '.total-row .num, .dept-title .num { white-space: nowrap !important; word-break: keep-all !important; }'}
    table.invoice-table td.num, table.invoice-table th.num { ${isThermal ? 'padding-left: 1.5px; padding-right: 1.5px; white-space: normal; overflow-wrap: anywhere;' : 'white-space: nowrap; word-break: keep-all; overflow-wrap: normal;'} }
    table.invoice-table td.num { ${isThermal ? `font-size: ${Math.max(6.8, Math.round(basePx * 0.88 * fontScale * 10) / 10)}px;` : ''} }
    /* Thermal invoices retain the normal horizontal table layout and visible column headers. */

    .prod-cell { display: flex; align-items: center; gap: 5px; }
    .prod-thumb { width: 24px; height: 24px; object-fit: contain; border: 1px solid #e2e8f0; border-radius: 3px; background: #fff; flex-shrink: 0; }
    .sub-detail { display: block; font-size: ${Math.max(6.5, Math.round(basePx * 0.82 * fontScale * 10) / 10)}px; color: #475569; margin-top: 1px; }
    .gift-badge { display: inline-block; background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; font-size: 7.5px; font-weight: 800; padding: 0 3px; border-radius: 3px; margin-top: 1px; }
    .ret-badge { display: inline-block; background: #fef2f2; color: #991b1b; border: 1px solid #fecaca; font-size: 7.5px; font-weight: 800; padding: 0 3px; border-radius: 3px; margin-top: 1px; }
    .summary-wrap { transform: translate(${(isThermal ? 0 : (ps?.sectionOffsets?.totals?.x || 0))}px, ${ps?.sectionOffsets?.totals?.y || 0}px); display: flex; justify-content: space-between; align-items: flex-start; gap: ${sectionGap}px; margin-top: ${tableToTotalsGap}px; page-break-inside: avoid; break-inside: avoid; ${isThermal ? 'flex-direction: column;' : ''} }
    .notes-box { flex: 1; background: #f8fafc; border: 1px solid #94a3b8; border-radius: 4px; padding: 6px; font-size: ${metaFontPx}px; width: ${isThermal ? '100%' : 'auto'}; }
    .totals-box { width: ${isThermal ? '100%' : '290px'}; background: #f8fafc; border: 1.5px solid #001868; border-radius: 4px; padding: ${isThermal ? '5px 7px' : '7px 10px'}; }
    .total-row { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; padding: 3px 0; border-bottom: 1px dashed #cbd5e1; font-size: ${totalsFontPx}px; }
    .total-row > span:first-child { flex: 1; min-width: 0; }
    .total-row:last-child { border-bottom: 0; }
    .total-row.grand { font-size: ${Math.round(totalsFontPx * 1.15 * 10) / 10}px; font-weight: 900; color: #001868; border-top: 1.5px solid #001868; border-bottom: 1px solid #94a3b8; margin-top: 2px; padding-top: 4px; padding-bottom: 4px; }
    .total-row.paid { color: #047857; font-weight: 800; }
    .total-row.rem { color: #b91c1c; font-weight: 800; }
    .total-row.balance { background: #EEF3FA; padding: 3px 5px; border-radius: 3px; font-weight: 900; color: #001868; border-bottom: 0; margin-top: 2px; }
    .doc-footer { transform: translate(${(isThermal ? 0 : (ps?.sectionOffsets?.footer?.x || 0))}px, ${ps?.sectionOffsets?.footer?.y || 0}px); margin-top: ${Math.max(6, sectionGap)}px; padding-top: 5px; border-top: 1px solid #94a3b8; display: flex; justify-content: space-between; gap: 6px; font-size: ${Math.max(6.8, Math.round(metaFontPx * 0.88 * 10) / 10)}px; color: #475569; page-break-inside: avoid; break-inside: avoid; }
    .sigs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; text-align: center; margin-top: 22px; font-size: 10.5px; page-break-inside: avoid; break-inside: avoid; }
    .sig-line { border-top: 1px solid #64748b; margin-top: 24px; padding-top: 3px; color: #475569; }
    .reprint-tag { display: inline-block; border: 1px dashed #000; padding: 1px 6px; font-size: 9px; font-weight: 900; margin-bottom: 4px; }
    .cut-safe-space { height: ${bottomFeedMm}mm; width: 100%; }
    @media print {
      html, body { height: auto !important; overflow: visible !important; background: #fff !important; color: #000 !important; }
      body { width: ${bodyWidth} !important; max-width: 100% !important; margin: 0 auto !important; padding: ${isThermal ? `${innerPadTopMm}mm ${innerPadRightMm}mm ${innerPadBottomMm}mm ${innerPadLeftMm}mm` : '0'} !important; }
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
  options: { format?: DualPrintFormat; lang?: 'ar' | 'en'; paperWidthMm?: number; printableWidthMm?: number; bottomFeedMm?: number; fontScale?: number; printSettings?: Partial<InvoiceCopyPrintSettings> } = {}
): string {
  const lang: 'ar' | 'en' = options.lang === 'en' ? 'en' : 'ar';
  const dir: 'rtl' | 'ltr' = lang === 'en' ? 'ltr' : 'rtl';
  const centralThermal = settings?.extraSettings?.thermalPrinter;
  const centralTpl = settings?.extraSettings?.invoiceTemplate;
  const rawFormat = options.format || settings?.defaultPrintMode;
  const format: DualPrintFormat =
    rawFormat === 'a4' || rawFormat === 'thermal58' || rawFormat === 'thermal80' ? rawFormat : 'thermal80';
  const isThermal = format !== 'a4';
  const rawRepPs = options.printSettings || resolveEffectiveCopyPrintSettings('rep', settings);
  const repPs = rawRepPs ? resolveCopyPrintSettingsForFormat(rawRepPs, 'rep', format) : null;
  const resolvedCssOpts: ThermalLayoutCssOptions = {
    paperWidthMm: options.paperWidthMm ?? centralThermal?.paperWidthMm,
    printableWidthMm: options.printableWidthMm ?? centralThermal?.printableWidthMm,
    bottomFeedMm: options.bottomFeedMm ?? centralThermal?.bottomFeedMm,
    fontScale: options.fontScale ?? centralThermal?.fontScale,
    printSettings: repPs || undefined,
    copyRole: 'rep',
  };
  const repCols = repPs ? repPs.columnWidthsPct : DEFAULT_REP_PRINT_SETTINGS.columnWidthsPct;
  const repColOrder = repPs?.columnOrder && repPs.columnOrder.length === 7 ? repPs.columnOrder : [0, 1, 2, 3, 4, 5, 6];
  const repHiddenSet = new Set(repPs?.hiddenColumns || []);
  const activeRepColIndices = repColOrder.filter((i) => !repHiddenSet.has(i));
  const safeRepColIndices = activeRepColIndices.length > 0 ? activeRepColIndices : [0, 1, 2, 3, 4, 5, 6];
  const repVisibleWeightSum = safeRepColIndices.reduce((s, i) => s + (repCols[i] || 10), 0) || 100;
  const repScaledWidth = (i: number) => Math.round(((repCols[i] || 10) / repVisibleWeightSum) * 1000) / 10;
  const showTotalPieces = repPs ? repPs.showTotalPieces !== false : true;
  const showCompanyName = centralTpl?.showCompanyName !== false && !repPs?.hiddenFields?.includes('companyName');
  const showCompanyAddress = centralTpl?.showCompanyAddress !== false && !repPs?.hiddenFields?.includes('companyAddress');
  const showCompanyPhones = centralTpl?.showCompanyPhones !== false && !repPs?.hiddenFields?.includes('companyPhones');
  const companyName = resolveDisplayCompanyName(settings?.companyName, lang);
  const companyPhones = showCompanyPhones ? [settings?.phone1, settings?.phone2].filter(Boolean).join(' / ') : '';
  const companyExtraLine = [
    settings?.commercialRegistration ? `${lang === 'en' ? 'CR' : 'س.ت'}: ${settings.commercialRegistration}` : '',
    settings?.taxNumber ? `${lang === 'en' ? 'Tax ID' : 'ب.ض'}: ${settings.taxNumber}` : '',
    settings?.branchNumber ? `${lang === 'en' ? 'Branch' : 'فرع'}: ${settings.branchNumber}` : '',
  ].filter(Boolean).join(' · ');
  const resolvedFooterText = (
    centralTpl?.footerText ||
    settings?.invoiceNotes ||
    (lang === 'en' ? 'TEJARTY STORE — Internal Copy (1/2)' : 'تجارتي ستور — نسخة المندوب التفصيلية (1/2)')
  );
  const logoSrc = getLogoSrc(settings);
  const printedAt = new Date().toLocaleString(lang === 'en' ? 'en-US' : 'ar-EG');
  const pieceWord = lang === 'en' ? 'pcs' : 'قطعة';
  const resolvedTotalPieces = Number.isFinite(Number(doc.totalPieces))
    ? Number(doc.totalPieces)
    : computeInvoiceTotalPieces(doc.sections.flatMap((s) => s.items));

  const repHeaderLabels = [
    { label: lang === 'en' ? '#' : 'م', isNum: true },
    { label: lang === 'en' ? 'Item' : 'الصنف', isNum: false },
    { label: lang === 'en' ? 'Flavor' : 'النكهة', isNum: false },
    { label: lang === 'en' ? 'Qty' : 'الكمية', isNum: true },
    { label: lang === 'en' ? 'Unit' : 'الوحدة', isNum: false },
    { label: lang === 'en' ? 'Unit Price' : 'سعر الوحدة', isNum: true },
    { label: lang === 'en' ? 'Total' : 'الإجمالي', isNum: true },
  ];

  let globalRowIndex = 0;
  const sectionsHtml = doc.sections
    .map((sec) => {
      const rowsHtml = sec.items
        .map((it) => {
          globalRowIndex += 1;
          const badges = [
            it.isFreeGift ? `<span class="gift-badge">${escapeHtml(it.notes || (lang === 'en' ? 'Gift' : 'هدية'))}</span>` : '',
            it.returnedQty > 0
              ? `<span class="ret-badge">${escapeHtml(lang === 'en' ? `Returned: ${it.returnedQty} ${it.unit}` : `مرتجع: ${it.returnedQty} ${it.unit}`)}</span>`
              : '',
          ].filter(Boolean).join(' ');

          const typeFlavor = it.classification || it.brand || '—';
          const a4Meta = !isThermal
            ? [
                it.brand && it.classification ? `${lang === 'en' ? 'Brand' : 'الشركة'}: ${it.brand}` : '',
                it.productCode ? `${lang === 'en' ? 'Code' : 'كود'}: ${it.productCode}` : '',
                it.barcode ? `${lang === 'en' ? 'Barcode' : 'باركود'}: ${it.barcode}` : '',
              ].filter(Boolean).join(' | ')
            : '';

          const cells = [
            `<td class="num row-index-cell">${globalRowIndex}</td>`,
            `<td class="product-name-cell">${!isThermal && it.image
              ? `<div class="prod-cell"><img class="prod-thumb" src="${escapeHtml(it.image)}" alt="" onerror="this.style.display='none'" /><div><strong>${escapeHtml(it.productName)}</strong>${a4Meta ? `<span class="sub-detail">${escapeHtml(a4Meta)}</span>` : ''}${badges}</div></div>`
              : `<strong>${escapeHtml(it.productName)}</strong>${a4Meta ? `<span class="sub-detail">${escapeHtml(a4Meta)}</span>` : ''}${badges}`}</td>`,
            `<td>${escapeHtml(typeFlavor)}</td>`,
            `<td class="num"><strong>${escapeHtml(it.quantity)}</strong></td>`,
            `<td>${escapeHtml(it.unit)}</td>`,
            `<td class="num">${it.unitPrice.toFixed(2)}</td>`,
            `<td class="num"><strong>${it.total.toFixed(2)}</strong></td>`,
          ];

          return `<tr>${safeRepColIndices.map((i) => cells[i].replace('<td', `<td data-label="${escapeHtml(repHeaderLabels[i].label)}"`)).join('')}</tr>`;
        })
        .join('');

      const tableHeader = `<tr>${safeRepColIndices
        .map((i) => {
          const meta = repHeaderLabels[i];
          return `<th${meta.isNum ? ' class="num"' : ''} style="width:${repScaledWidth(i)}%;">${escapeHtml(repPs?.columnLabels?.[i] || meta.label)}</th>`;
        })
        .join('')}</tr>`;

      return `
        <div class="dept-section">
          <div class="dept-title">
            <span>${lang === 'en' ? 'Department:' : 'القسم:'} ${escapeHtml(sec.departmentName)}</span>
            <span class="num">${sec.departmentSubtotal.toFixed(2)} ${escapeHtml(doc.currencyLabel)}</span>
          </div>
          <table class="invoice-table rep-invoice-table">
            <thead>${tableHeader}</thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>`;
    })
    .join('');

  const dataCtx = buildDesignerDataContext(
    { ...doc, totalPieces: resolvedTotalPieces },
    { companyName, companyPhones, companyAddress: settings?.address },
    lang
  );
  const designerAlign = repPs?.textAlign || (dir === 'ltr' ? 'left' : 'right');
  const elsHeader = renderDesignerElementsHtml(repPs?.customElements, designerAlign, dataCtx, 'header');
  const elsMeta = renderDesignerElementsHtml(repPs?.customElements, designerAlign, dataCtx, 'meta');
  const elsAfterTable = renderDesignerElementsHtml(repPs?.customElements, designerAlign, dataCtx, 'after_table');
  const elsTotals = renderDesignerElementsHtml(repPs?.customElements, designerAlign, dataCtx, 'totals');
  const elsFooter = renderDesignerElementsHtml(repPs?.customElements, designerAlign, dataCtx, 'footer');
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(lang === 'en' ? 'Representative Preparation Invoice' : 'فاتورة تحضير المندوب')} - ${escapeHtml(doc.invoiceNumber)}</title>
  <style>${basePrintCss(dir, format, resolvedCssOpts)}</style>
</head>
<body>
  ${buildStatusBannerHtml(doc.status, lang)}
  ${doc.isReprint ? `<div style="text-align:center;"><span class="reprint-tag">${escapeHtml(lang === 'en' ? 'REPRINT COPY' : 'نسخة معادة الطباعة')}</span></div>` : ''}
  ${elsHeader}
  <div class="doc-header">
    <div class="brand-block">
      ${logoSrc ? `<img class="brand-logo" src="${escapeHtml(logoSrc)}" alt="${escapeHtml(COMPANY_NAME_EN)}" onerror="this.style.display='none'" />` : ''}
      <div>
        ${showCompanyName ? `<h1 class="brand-name">${escapeHtml(companyName)}</h1>` : ''}
        ${settings?.companySubtitle ? `<p class="brand-sub">${escapeHtml(settings.companySubtitle)}</p>` : ''}
        ${companyPhones ? `<p class="brand-sub" dir="ltr">${escapeHtml(companyPhones)}</p>` : ''}
        ${showCompanyAddress && settings?.address ? `<p class="brand-sub">${escapeHtml(settings.address)}</p>` : ''}
        ${companyExtraLine ? `<p class="brand-sub">${escapeHtml(companyExtraLine)}</p>` : ''}
      </div>
    </div>
    <div class="doc-badge">
      <span class="doc-kind">${escapeHtml(lang === 'en' ? '1. Rep Detailed Invoice' : '1. فاتورة المندوب التفصيلية')}</span>
      ${!repPs?.hiddenFields?.includes('invoiceNumber') ? `<span class="doc-num" data-field="invoiceNumber">${escapeHtml(doc.invoiceNumber)}</span>` : ''}
    </div>
  </div>

  <div class="meta-grid">
    <div class="meta-pair meta-pair-compact">
      ${!repPs?.hiddenFields?.includes('invoiceDate') ? `<div class="meta-item" data-field="invoiceDate"><span class="meta-label">${lang === 'en' ? 'Date:' : 'التاريخ:'}</span> <strong>${escapeHtml(doc.date)}</strong></div>` : ''}
      ${doc.issueTime && !repPs?.hiddenFields?.includes('invoiceTime') ? `<div class="meta-item" data-field="invoiceTime"><span class="meta-label">${lang === 'en' ? 'Time:' : 'الوقت:'}</span> <strong>${escapeHtml(doc.issueTime)}</strong></div>` : ''}
    </div>
    <div class="meta-pair meta-pair-compact">
      ${!repPs?.hiddenFields?.includes('customerName') ? `<div class="meta-item" data-field="customerName"><span class="meta-label">${lang === 'en' ? 'Customer:' : 'العميل:'}</span> <strong>${escapeHtml(doc.customerName)}</strong></div>` : ''}
      ${doc.customerPhone && !repPs?.hiddenFields?.includes('customerPhone') ? `<div class="meta-item" data-field="customerPhone"><span class="meta-label">${lang === 'en' ? 'Phone:' : 'هاتف العميل:'}</span> <strong dir="ltr">${escapeHtml(doc.customerPhone)}</strong></div>` : ''}
    </div>
    ${doc.customerAddress && !repPs?.hiddenFields?.includes('customerAddress') ? `<div class="meta-item" data-field="customerAddress"><span class="meta-label">${lang === 'en' ? 'Address:' : 'العنوان:'}</span> <strong>${escapeHtml(doc.customerAddress)}</strong></div>` : ''}
    ${doc.representativeName && !repPs?.hiddenFields?.includes('repName') ? `<div class="meta-item" data-field="repName"><span class="meta-label">${lang === 'en' ? 'Rep:' : 'المندوب:'}</span> <strong>${escapeHtml(doc.representativeName)}</strong></div>` : ''}
    ${doc.issuedBy && !repPs?.hiddenFields?.includes('issuedBy') ? `<div class="meta-item" data-field="issuedBy"><span class="meta-label">${lang === 'en' ? 'User:' : 'المستخدم:'}</span> <strong>${escapeHtml(doc.issuedBy)}</strong></div>` : ''}
    ${doc.warehouseName && !repPs?.hiddenFields?.includes('warehouseName') ? `<div class="meta-item" data-field="warehouseName"><span class="meta-label">${lang === 'en' ? 'Warehouse:' : 'المخزن:'}</span> <strong>${escapeHtml(doc.warehouseName)}</strong></div>` : ''}
    ${!repPs?.hiddenFields?.includes('statusLabel') ? `<div class="meta-item" data-field="statusLabel"><span class="meta-label">${lang === 'en' ? 'Status:' : 'الحالة:'}</span> <strong>${escapeHtml(doc.statusLabel)}</strong></div>` : ''}
    ${!repPs?.hiddenFields?.includes('paymentTypeLabel') ? `<div class="meta-item" data-field="paymentTypeLabel"><span class="meta-label">${lang === 'en' ? 'Payment:' : 'الدفع:'}</span> <strong>${escapeHtml(doc.paymentTypeLabel)}</strong></div>` : ''}
    ${!repPs?.hiddenFields?.includes('itemsCount') ? `<div class="meta-item" data-field="itemsCount"><span class="meta-label">${lang === 'en' ? 'Items Count:' : 'عدد الأصناف:'}</span> <strong>${escapeHtml(doc.itemsCount)}</strong></div>` : ''}
    <!-- Invoice-wide total pieces is shown once in the totals box below, matching the customer copy. -->
  </div>
  ${elsMeta}

  ${sectionsHtml}
  ${elsAfterTable}

  ${(() => {
    const fin = computeInvoicePrintFinancials(doc);
    const cur = escapeHtml(doc.currencyLabel);
    return `<div class="summary-wrap">
    ${doc.notes && !repPs?.hiddenFields?.includes('notes') ? `<div class="notes-box" data-field="notes"><strong>${lang === 'en' ? 'Notes:' : 'ملاحظات التجهيز:'}</strong> ${escapeHtml(doc.notes)}</div>` : '<div></div>'}
    <div class="totals-box">
      ${showTotalPieces && !repPs?.hiddenFields?.includes('totalPieces') ? `<div class="total-row" data-field="totalPieces"><span>${lang === 'en' ? 'Total Pieces' : 'إجمالي عدد القطع'}</span><strong class="num">${escapeHtml(formatTotalPiecesValue(resolvedTotalPieces))} ${pieceWord}</strong></div>` : ''}
      ${!repPs?.hiddenFields?.includes('subtotal') ? `<div class="total-row" data-field="subtotal"><span>${lang === 'en' ? 'Subtotal' : 'إجمالي الفاتورة'}</span><strong class="num">${formatPositivePrintAmount(fin.subtotal)} ${cur}</strong></div>` : ''}
      ${fin.showManualDiscount && !repPs?.hiddenFields?.includes('discountTotal') ? `<div class="total-row" data-field="discountTotal"><span>${lang === 'en' ? 'Manual Discount' : 'الخصم اليدوي'}</span><strong class="num">${formatPositivePrintAmount(fin.discountTotal)} ${cur}</strong></div>` : ''}
      ${fin.showTax ? `<div class="total-row"><span>${lang === 'en' ? 'Tax' : 'الضريبة'}</span><strong class="num">${formatPositivePrintAmount(fin.taxTotal)} ${cur}</strong></div>` : ''}
      ${!repPs?.hiddenFields?.includes('grandTotal') ? `<div class="total-row grand" data-field="grandTotal"><span>${lang === 'en' ? 'Net Invoice Total' : 'صافي الفاتورة'}</span><span class="num">${formatPositivePrintAmount(fin.netTotal)} ${cur}</span></div>` : ''}
      ${!repPs?.hiddenFields?.includes('paidAmount') ? `<div class="total-row paid" data-field="paidAmount"><span>${lang === 'en' ? 'Paid' : 'المدفوع'}</span><span class="num">${formatPositivePrintAmount(fin.paidAmount)} ${cur}</span></div>` : ''}
      ${fin.showPreviousBalance && !repPs?.hiddenFields?.includes('previousBalance') ? `<div class="total-row" data-field="previousBalance"><span>${getCustomerBalanceKindLabel(fin.previousBalance, lang, 'previous')}</span><strong class="num">${formatPositivePrintAmount(fin.previousBalance ?? 0)} ${cur}</strong></div>` : ''}
      ${fin.showRemainingAmount && !repPs?.hiddenFields?.includes('remainingAmount') ? `<div class="total-row rem" data-field="remainingAmount"><span>${lang === 'en' ? 'Remaining from Invoice' : 'المتبقي من الفاتورة'}</span><span class="num">${formatPositivePrintAmount(fin.remainingAmount)} ${cur}</span></div>` : ''}
      ${fin.showCurrentBalance && !repPs?.hiddenFields?.includes('currentBalance') ? `<div class="total-row balance" data-field="currentBalance"><span>${getCustomerBalanceKindLabel(fin.currentBalance, lang, 'current')}</span><strong class="num">${formatPositivePrintAmount(fin.currentBalance ?? 0)} ${cur}</strong></div>` : ''}
    </div>
  </div>`;
  })()}

  ${elsTotals}

  ${!isThermal ? `
    <div class="sigs">
      <div>${lang === 'en' ? 'Warehouse Picker' : 'أمين المخزن / المجهّز'}<div class="sig-line">${lang === 'en' ? 'Signature' : 'التوقيع'}</div></div>
      <div>${lang === 'en' ? 'Representative' : 'المندوب المستلم'}<div class="sig-line">${lang === 'en' ? 'Signature' : 'التوقيع'}</div></div>
      <div>${lang === 'en' ? 'Review / Audit' : 'مراجعة الحسابات'}<div class="sig-line">${lang === 'en' ? 'Signature' : 'التوقيع'}</div></div>
    </div>` : ''}

  ${elsFooter}
  <div class="doc-footer">
    <span>${escapeHtml(resolvedFooterText)}</span>
    <span>${escapeHtml(printedAt)}</span>
  </div>
  ${isThermal ? '<div class="cut-safe-space"></div>' : ''}
</body>
</html>`;
}

/**
 * Generates an independent printable HTML document for the Customer Consolidated Invoice.
 * Customer-facing layout: grouped strictly by المجموعة (Group/Category) with EXACT 4 columns:
 *   المجموعة | إجمالي الكمية | الوحدة | إجمالي القيمة
 * The customer copy renders group totals only; individual item names and prices remain private to the rep preparation copy.
 * Mixed group units stay separately labelled and are never merged into a misleading group quantity.
 */
export function buildCustomerConsolidatedHtml(
  doc: CustomerConsolidatedInvoice,
  settings?: Partial<SystemSettings> | null,
  options: { format?: DualPrintFormat; lang?: 'ar' | 'en'; paperWidthMm?: number; printableWidthMm?: number; bottomFeedMm?: number; fontScale?: number; printSettings?: Partial<InvoiceCopyPrintSettings> } = {}
): string {
  const lang: 'ar' | 'en' = options.lang === 'en' ? 'en' : 'ar';
  const dir: 'rtl' | 'ltr' = lang === 'en' ? 'ltr' : 'rtl';
  const centralThermal = settings?.extraSettings?.thermalPrinter;
  const centralTpl = settings?.extraSettings?.invoiceTemplate;
  const rawFormat = options.format || settings?.defaultPrintMode;
  const format: DualPrintFormat =
    rawFormat === 'a4' || rawFormat === 'thermal58' || rawFormat === 'thermal80' ? rawFormat : 'thermal80';
  const isThermal = format !== 'a4';
  const rawCustPs = options.printSettings || resolveEffectiveCopyPrintSettings('customer', settings);
  const custPs = rawCustPs ? resolveCopyPrintSettingsForFormat(rawCustPs, 'customer', format) : null;
  const resolvedCssOpts: ThermalLayoutCssOptions = {
    paperWidthMm: options.paperWidthMm ?? centralThermal?.paperWidthMm,
    printableWidthMm: options.printableWidthMm ?? centralThermal?.printableWidthMm,
    bottomFeedMm: options.bottomFeedMm ?? centralThermal?.bottomFeedMm,
    fontScale: options.fontScale ?? centralThermal?.fontScale,
    printSettings: custPs || undefined,
    copyRole: 'customer',
  };
  const custCols = custPs
    ? custPs.columnWidthsPct
    : DEFAULT_CUSTOMER_PRINT_SETTINGS.columnWidthsPct;
  const custColOrder = custPs?.columnOrder && custPs.columnOrder.length === 4 ? custPs.columnOrder : [0, 1, 2, 3];
  // The customer copy is a fixed four-column business document. User print
  // preferences may reorder/resize the columns, but may not hide any of them.
  const safeCustColIndices = custColOrder;
  const custVisibleWeightSum = safeCustColIndices.reduce((s, i) => s + (custCols[i] || 25), 0) || 100;
  const custScaledWidth = (i: number) => Math.round(((custCols[i] || 25) / custVisibleWeightSum) * 1000) / 10;
  const showTotalPiecesSetting = custPs ? custPs.showTotalPieces !== false : true;
  // Total pieces is the sum of all invoice line quantities, regardless of unit labels.
  // Unit incompatibility only affects each group's quantity/unit display; it must
  // never suppress the invoice-wide piece count on the customer copy.
  const showCustomerTotalPieces = showTotalPiecesSetting;
  const pieceWord = lang === 'en' ? 'pcs' : 'قطعة';
  const resolvedTotalPieces = Number.isFinite(Number(doc.totalPieces))
    ? Number(doc.totalPieces)
    : computeInvoiceTotalPieces(
        doc.rows.flatMap((r) => (r.unitQuantities || []).map((uq) => ({ quantity: uq.quantity })))
      );

  const showCompanyName = centralTpl?.showCompanyName !== false && !custPs?.hiddenFields?.includes('companyName');
  const showCompanyAddress = centralTpl?.showCompanyAddress !== false && !custPs?.hiddenFields?.includes('companyAddress');
  const showCompanyPhones = centralTpl?.showCompanyPhones !== false && !custPs?.hiddenFields?.includes('companyPhones');
  const companyName = resolveDisplayCompanyName(settings?.companyName, lang);
  const companyPhones = showCompanyPhones ? [settings?.phone1, settings?.phone2].filter(Boolean).join(' / ') : '';
  const companyExtraLine = [
    settings?.commercialRegistration ? `${lang === 'en' ? 'CR' : 'س.ت'}: ${settings.commercialRegistration}` : '',
    settings?.taxNumber ? `${lang === 'en' ? 'Tax ID' : 'ب.ض'}: ${settings.taxNumber}` : '',
    settings?.branchNumber ? `${lang === 'en' ? 'Branch' : 'فرع'}: ${settings.branchNumber}` : '',
  ].filter(Boolean).join(' · ');
  const resolvedFooterText = (
    centralTpl?.footerText ||
    settings?.invoiceNotes ||
    (lang === 'en' ? 'Thank you for choosing TEJARTY STORE' : 'شكراً لتعاملكم مع تجارتي ستور')
  );
  const logoSrc = getLogoSrc(settings);
  const printedAt = new Date().toLocaleString(lang === 'en' ? 'en-US' : 'ar-EG');
  const fin = computeInvoicePrintFinancials(doc);
  const cur = escapeHtml(doc.currencyLabel);

  const custHeaderLabels = [
    { label: lang === 'en' ? 'Group' : 'المجموعة', isNum: false },
    { label: lang === 'en' ? 'Total Qty' : 'إجمالي الكمية', isNum: true },
    { label: lang === 'en' ? 'Unit' : 'الوحدة', isNum: false },
    { label: lang === 'en' ? 'Total Value' : 'إجمالي القيمة', isNum: true },
  ];

  const rowsHtml = doc.rows
    .map((row) => {
      const displayLabel = row.groupName || row.departmentName;
      const units = row.unitQuantities || [];
      const qtyCell =
        !row.hasMixedUnits && row.totalQtyDisplay !== undefined
          ? `<strong>${escapeHtml(row.totalQtyDisplay)}</strong>`
          : units.map((uq) => `<div><strong>${escapeHtml(uq.quantity)}</strong></div>`).join('');
      const unitCell =
        !row.hasMixedUnits && row.displayUnit
          ? `${escapeHtml(row.displayUnit)}`
          : units.map((uq) => `<div>${escapeHtml(uq.unit)}</div>`).join('');

      // Customer copy intentionally keeps individual item identities and prices private;
      // the representative preparation copy contains the complete item-level breakdown.
      const itemDetailsHtml = '';
      const cells = [
        `<td class="group-name-cell"><strong>${escapeHtml(displayLabel)}</strong>${itemDetailsHtml}</td>`,
        `<td class="num">${qtyCell}</td>`,
        `<td>${unitCell}</td>`,
        `<td class="num"><strong>${row.netTotal.toFixed(2)} ${cur}</strong></td>`,
      ];

      return `<tr>${safeCustColIndices.map((i) => cells[i].replace('<td', `<td data-label="${escapeHtml(custHeaderLabels[i].label)}"`)).join('')}</tr>`;
    })
    .join('');

  const dataCtx = buildDesignerDataContext(
    { ...doc, totalPieces: resolvedTotalPieces },
    { companyName, companyPhones, companyAddress: settings?.address },
    lang
  );
  const designerAlign = custPs?.textAlign || (dir === 'ltr' ? 'left' : 'right');
  const elsHeader = renderDesignerElementsHtml(custPs?.customElements, designerAlign, dataCtx, 'header');
  const elsMeta = renderDesignerElementsHtml(custPs?.customElements, designerAlign, dataCtx, 'meta');
  const elsAfterTable = renderDesignerElementsHtml(custPs?.customElements, designerAlign, dataCtx, 'after_table');
  const elsTotals = renderDesignerElementsHtml(custPs?.customElements, designerAlign, dataCtx, 'totals');
  const elsFooter = renderDesignerElementsHtml(custPs?.customElements, designerAlign, dataCtx, 'footer');

  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(lang === 'en' ? 'Customer Consolidated Invoice' : 'فاتورة العميل المجمعة')} - ${escapeHtml(doc.invoiceNumber)}</title>
  <style>${basePrintCss(dir, format, resolvedCssOpts)}</style>
</head>
<body>
  ${buildStatusBannerHtml(doc.status, lang)}
  ${doc.isReprint ? `<div style="text-align:center;"><span class="reprint-tag">${escapeHtml(lang === 'en' ? 'REPRINT COPY' : 'نسخة معادة الطباعة')}</span></div>` : ''}
  ${elsHeader}
  <div class="doc-header">
    <div class="brand-block">
      ${logoSrc ? `<img class="brand-logo" src="${escapeHtml(logoSrc)}" alt="${escapeHtml(COMPANY_NAME_EN)}" onerror="this.style.display='none'" />` : ''}
      <div>
        ${showCompanyName ? `<h1 class="brand-name">${escapeHtml(companyName)}</h1>` : ''}
        ${settings?.companySubtitle ? `<p class="brand-sub">${escapeHtml(settings.companySubtitle)}</p>` : ''}
        ${companyPhones ? `<p class="brand-sub" dir="ltr">${escapeHtml(companyPhones)}</p>` : ''}
        ${showCompanyAddress && settings?.address ? `<p class="brand-sub">${escapeHtml(settings.address)}</p>` : ''}
        ${companyExtraLine ? `<p class="brand-sub">${escapeHtml(companyExtraLine)}</p>` : ''}
      </div>
    </div>
    <div class="doc-badge">
      <span class="doc-kind">${escapeHtml(lang === 'en' ? 'Customer Invoice' : 'فاتورة مبيعات العميل')}</span>
      ${!custPs?.hiddenFields?.includes('invoiceNumber') ? `<span class="doc-num" data-field="invoiceNumber">${escapeHtml(doc.invoiceNumber)}</span>` : ''}
    </div>
  </div>

  <div class="meta-grid">
    <div class="meta-pair meta-pair-compact">
      ${!custPs?.hiddenFields?.includes('customerName') ? `<div class="meta-item" data-field="customerName"><span class="meta-label">${lang === 'en' ? 'Customer:' : 'العميل:'}</span> <strong>${escapeHtml(doc.customerName)}</strong></div>` : ''}
      ${doc.customerPhone && !custPs?.hiddenFields?.includes('customerPhone') ? `<div class="meta-item" data-field="customerPhone"><span class="meta-label">${lang === 'en' ? 'Phone:' : 'الهاتف:'}</span> <strong dir="ltr">${escapeHtml(doc.customerPhone)}</strong></div>` : ''}
    </div>
     ${doc.customerAddress && !custPs?.hiddenFields?.includes('customerAddress') ? `<div class="meta-item" data-field="customerAddress"><span class="meta-label">${lang === 'en' ? 'Address:' : 'العنوان:'}</span> <strong>${escapeHtml(doc.customerAddress)}</strong></div>` : ''}
    <div class="meta-pair meta-pair-compact">
      ${!custPs?.hiddenFields?.includes('invoiceDate') ? `<div class="meta-item" data-field="invoiceDate"><span class="meta-label">${lang === 'en' ? 'Date:' : 'التاريخ:'}</span> <strong>${escapeHtml(doc.date)}</strong></div>` : ''}
      ${doc.issueTime && !custPs?.hiddenFields?.includes('invoiceTime') ? `<div class="meta-item" data-field="invoiceTime"><span class="meta-label">${lang === 'en' ? 'Time:' : 'الوقت:'}</span> <strong>${escapeHtml(doc.issueTime)}</strong></div>` : ''}
    </div>
    ${!custPs?.hiddenFields?.includes('paymentTypeLabel') ? `<div class="meta-item" data-field="paymentTypeLabel"><span class="meta-label">${lang === 'en' ? 'Payment:' : 'الدفع:'}</span> <strong>${escapeHtml(doc.paymentTypeLabel)}</strong></div>` : ''}
    ${!custPs?.hiddenFields?.includes('itemsCount') ? `<div class="meta-item" data-field="itemsCount"><span class="meta-label">${lang === 'en' ? 'Items Count:' : 'عدد الأصناف:'}</span> <strong>${escapeHtml(doc.itemsCount)}</strong></div>` : ''}
     ${!custPs?.hiddenFields?.includes('statusLabel') ? `<div class="meta-item" data-field="statusLabel"><span class="meta-label">${lang === 'en' ? 'Status:' : 'الحالة:'}</span> <strong>${escapeHtml(doc.statusLabel)}</strong></div>` : ''}
    ${doc.representativeName && !custPs?.hiddenFields?.includes('repName') ? `<div class="meta-item" data-field="repName"><span class="meta-label">${lang === 'en' ? 'Rep:' : 'المندوب:'}</span> <strong>${escapeHtml(doc.representativeName)}</strong></div>` : ''}
    ${doc.issuedBy && !custPs?.hiddenFields?.includes('issuedBy') ? `<div class="meta-item" data-field="issuedBy"><span class="meta-label">${lang === 'en' ? 'User:' : 'المستخدم:'}</span> <strong>${escapeHtml(doc.issuedBy)}</strong></div>` : ''}
    ${doc.warehouseName && !custPs?.hiddenFields?.includes('warehouseName') ? `<div class="meta-item" data-field="warehouseName"><span class="meta-label">${lang === 'en' ? 'Warehouse:' : 'المخزن:'}</span> <strong>${escapeHtml(doc.warehouseName)}</strong></div>` : ''}
  </div>
  ${elsMeta}

  <table class="invoice-table customer-invoice-table">
    <thead>
      <tr>
        ${safeCustColIndices
          .map((i) => {
            const meta = custHeaderLabels[i];
            return `<th${meta.isNum ? ' class="num"' : ''} style="width:${custScaledWidth(i)}%;">${escapeHtml(custPs?.columnLabels?.[i] || meta.label)}</th>`;
          })
          .join('')}
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>
  ${elsAfterTable}

  <div class="summary-wrap">
    ${doc.notes && !custPs?.hiddenFields?.includes('notes') ? `<div class="notes-box" data-field="notes"><strong>${lang === 'en' ? 'Notes:' : 'ملاحظات:'}</strong> ${escapeHtml(doc.notes)}</div>` : '<div></div>'}
    <div class="totals-box">
      ${showCustomerTotalPieces && !custPs?.hiddenFields?.includes('totalPieces') ? `<div class="total-row" data-field="totalPieces"><span>${lang === 'en' ? 'Total Pieces' : 'إجمالي عدد القطع'}</span><strong class="num">${escapeHtml(formatTotalPiecesValue(resolvedTotalPieces))} ${pieceWord}</strong></div>` : ''}
      ${!custPs?.hiddenFields?.includes('subtotal') ? `<div class="total-row" data-field="subtotal"><span>${lang === 'en' ? 'Subtotal' : 'إجمالي الفاتورة'}</span><strong class="num">${formatPositivePrintAmount(fin.subtotal)} ${cur}</strong></div>` : ''}
      ${fin.showManualDiscount && !custPs?.hiddenFields?.includes('discountTotal') ? `<div class="total-row" data-field="discountTotal"><span>${lang === 'en' ? 'Manual Discount' : 'الخصم اليدوي'}</span><strong class="num">${formatPositivePrintAmount(fin.discountTotal)} ${cur}</strong></div>` : ''}
      ${fin.showTax ? `<div class="total-row"><span>${lang === 'en' ? 'Tax' : 'الضريبة'}</span><strong class="num">${formatPositivePrintAmount(fin.taxTotal)} ${cur}</strong></div>` : ''}
      ${!custPs?.hiddenFields?.includes('grandTotal') ? `<div class="total-row grand" data-field="grandTotal"><span>${lang === 'en' ? 'Net Invoice Total' : 'صافي الفاتورة'}</span><span class="num">${formatPositivePrintAmount(fin.netTotal)} ${cur}</span></div>` : ''}
      ${!custPs?.hiddenFields?.includes('paidAmount') ? `<div class="total-row paid" data-field="paidAmount"><span>${lang === 'en' ? 'Paid' : 'المدفوع'}</span><span class="num">${formatPositivePrintAmount(fin.paidAmount)} ${cur}</span></div>` : ''}
      ${fin.showPreviousBalance && !custPs?.hiddenFields?.includes('previousBalance') ? `<div class="total-row" data-field="previousBalance"><span>${getCustomerBalanceKindLabel(fin.previousBalance, lang, 'previous')}</span><strong class="num">${formatPositivePrintAmount(fin.previousBalance ?? 0)} ${cur}</strong></div>` : ''}
      ${fin.showRemainingAmount && !custPs?.hiddenFields?.includes('remainingAmount') ? `<div class="total-row rem" data-field="remainingAmount"><span>${lang === 'en' ? 'Remaining from Invoice' : 'المتبقي من الفاتورة'}</span><span class="num">${formatPositivePrintAmount(fin.remainingAmount)} ${cur}</span></div>` : ''}
      ${fin.showCurrentBalance && !custPs?.hiddenFields?.includes('currentBalance') ? `<div class="total-row balance" data-field="currentBalance"><span>${getCustomerBalanceKindLabel(fin.currentBalance, lang, 'current')}</span><strong class="num">${formatPositivePrintAmount(fin.currentBalance ?? 0)} ${cur}</strong></div>` : ''}
    </div>
  </div>

  ${elsTotals}
  ${elsFooter}

  <div class="doc-footer">
    <span>${escapeHtml(resolvedFooterText)}</span>
    <span>${escapeHtml(printedAt)}</span>
  </div>
  ${isThermal ? '<div class="cut-safe-space"></div>' : ''}
</body>
</html>`;
}
