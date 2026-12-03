import type { Cashbox, Invoice, InvoiceReturn, StockMovement } from '../types';

export type DashboardMovementFilter =
  | 'all'
  | 'sales'
  | 'sales_return'
  | 'purchase'
  | 'purchase_return'
  | 'damaged';

export type UnifiedRecentMovementKind =
  | 'sales'
  | 'sales_return'
  | 'purchase'
  | 'purchase_return'
  | 'damaged';

export interface RecentMovementsPermissions {
  canViewSales: boolean;
  canViewPurchases: boolean;
  canViewDamaged: boolean;
}

export interface UnifiedRecentMovementRow {
  rowKey: string;
  id: string;
  kind: UnifiedRecentMovementKind;
  docNumber: string;
  originalDocNumber?: string;
  partyName: string;
  warehouseName: string;
  cashboxId?: string;
  cashboxName?: string;
  discountAmount: number;
  grandTotal: number;
  paidAmount: number;
  remainingAmount: number;
  quantity?: number;
  unit?: string;
  notes?: string;
  date: string;
  createdAt: string;
  status: 'confirmed' | 'draft' | 'cancelled' | 'recorded';
  targetNavPage:
    | 'sales-invoices'
    | 'purchase-invoices'
    | 'sales-returns'
    | 'purchase-returns'
    | 'stock-movements';
  sourceInvoice?: Invoice;
  sourceReturn?: InvoiceReturn;
  sourceDamaged?: StockMovement;
}

export interface BuildRecentMovementsParams {
  invoices: Invoice[];
  invoiceReturns: InvoiceReturn[];
  stockMovements: StockMovement[];
  cashboxes?: Cashbox[];
  filter: DashboardMovementFilter;
  permissions: RecentMovementsPermissions;
}

function toTimestampScore(createdAt?: string, date?: string): number {
  const createdMs = createdAt ? Date.parse(createdAt) : NaN;
  if (!Number.isNaN(createdMs)) return createdMs;
  const dateMs = date ? Date.parse(date) : NaN;
  if (!Number.isNaN(dateMs)) return dateMs;
  return 0;
}

function roundMoney(value: number): number {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}

export function isMovementKindPermitted(
  kind: UnifiedRecentMovementKind,
  permissions: RecentMovementsPermissions
): boolean {
  switch (kind) {
    case 'sales':
    case 'sales_return':
      return permissions.canViewSales;
    case 'purchase':
    case 'purchase_return':
      return permissions.canViewPurchases;
    case 'damaged':
      return permissions.canViewDamaged;
    default:
      return false;
  }
}

export function getAllowedMovementFilters(
  permissions: RecentMovementsPermissions
): DashboardMovementFilter[] {
  const specific: DashboardMovementFilter[] = [];
  if (permissions.canViewSales) {
    specific.push('sales', 'sales_return');
  }
  if (permissions.canViewPurchases) {
    specific.push('purchase', 'purchase_return');
  }
  if (permissions.canViewDamaged) {
    specific.push('damaged');
  }
  if (specific.length === 0) return [];
  return ['all', ...specific];
}

export function buildRecentMovements({
  invoices,
  invoiceReturns,
  stockMovements,
  cashboxes = [],
  filter,
  permissions,
}: BuildRecentMovementsParams): UnifiedRecentMovementRow[] {
  const cashboxNameById = new Map<string, string>();
  for (const cb of cashboxes || []) {
    if (cb?.id) cashboxNameById.set(cb.id, cb.name);
  }

  const seenKeys = new Set<string>();
  const rows: UnifiedRecentMovementRow[] = [];

  const pushUnique = (row: UnifiedRecentMovementRow) => {
    if (seenKeys.has(row.rowKey)) return;
    if (!isMovementKindPermitted(row.kind, permissions)) return;
    if (filter !== 'all' && row.kind !== filter) return;
    seenKeys.add(row.rowKey);
    rows.push(row);
  };

  // 1. Sales & Purchase Invoices (strictly skip quotes or invalid types)
  for (const inv of invoices || []) {
    if (!inv || (inv.type !== 'sales' && inv.type !== 'purchase')) continue;
    const kind: UnifiedRecentMovementKind = inv.type === 'sales' ? 'sales' : 'purchase';
    const docId = String(inv.id || inv.invoiceNumber || '').trim();
    if (!docId) continue;

    const itemQty = Array.isArray(inv.items)
      ? inv.items.reduce((sum, it) => sum + Number(it.quantity || 0), 0)
      : undefined;

    pushUnique({
      rowKey: `${kind}:${docId}`,
      id: inv.id,
      kind,
      docNumber: inv.invoiceNumber || inv.id,
      partyName:
        kind === 'sales'
          ? inv.customerName || 'نقدي / عام'
          : inv.supplierName || 'مورد عام',
      warehouseName: inv.warehouseName || '',
      cashboxId: inv.cashboxId || undefined,
      cashboxName: inv.cashboxId ? cashboxNameById.get(inv.cashboxId) || '' : undefined,
      discountAmount: roundMoney(Number(inv.discountTotal || 0)),
      grandTotal: roundMoney(Number(inv.grandTotal || 0)),
      paidAmount: roundMoney(Number(inv.paidAmount || 0)),
      remainingAmount: roundMoney(Number(inv.remainingAmount || 0)),
      quantity: itemQty,
      notes: inv.notes || undefined,
      date: (inv.date || '').slice(0, 10),
      createdAt: inv.createdAt || inv.date || '',
      status: inv.status || 'confirmed',
      targetNavPage: kind === 'sales' ? 'sales-invoices' : 'purchase-invoices',
      sourceInvoice: inv,
    });
  }

  // 2. Sales Returns & Purchase Returns (strict separation by ret.type)
  for (const ret of invoiceReturns || []) {
    if (!ret || (ret.type !== 'sales_return' && ret.type !== 'purchase_return')) continue;
    const kind: UnifiedRecentMovementKind =
      ret.type === 'sales_return' ? 'sales_return' : 'purchase_return';
    const docId = String(ret.id || ret.returnNumber || '').trim();
    if (!docId) continue;

    const grandTotal = roundMoney(Number(ret.grandTotal || 0));
    const paidAmount = ret.refundType === 'cash' ? grandTotal : 0;
    const itemQty = Array.isArray(ret.items)
      ? ret.items.reduce((sum, it) => sum + Number(it.quantity || 0), 0)
      : undefined;

    pushUnique({
      rowKey: `${kind}:${docId}`,
      id: ret.id,
      kind,
      docNumber: ret.returnNumber || ret.id,
      originalDocNumber: ret.originalInvoiceNumber || undefined,
      partyName: ret.partyName || (kind === 'sales_return' ? 'عميل' : 'مورد'),
      warehouseName: ret.warehouseName || '',
      cashboxId: ret.cashboxId || undefined,
      cashboxName: ret.cashboxId ? cashboxNameById.get(ret.cashboxId) || '' : undefined,
      discountAmount: 0,
      grandTotal,
      paidAmount,
      remainingAmount: 0,
      quantity: itemQty,
      notes: ret.reason || ret.notes || undefined,
      date: (ret.date || '').slice(0, 10),
      createdAt: ret.createdAt || ret.date || '',
      status: 'confirmed',
      targetNavPage: kind === 'sales_return' ? 'sales-returns' : 'purchase-returns',
      sourceReturn: ret,
    });
  }

  // 3. Damaged Stock Movements (strictly movement.type === 'damaged')
  for (const mv of stockMovements || []) {
    if (!mv || mv.type !== 'damaged') continue;
    const docId = String(mv.id || mv.referenceNumber || '').trim();
    if (!docId) continue;

    const qty = Number(mv.quantity || 0);
    const unitCost = Number(mv.unitCost || 0);
    const lossTotal = roundMoney(qty * unitCost);

    pushUnique({
      rowKey: `damaged:${docId}`,
      id: mv.id,
      kind: 'damaged',
      docNumber: mv.referenceNumber || mv.id,
      partyName: mv.productName || 'صنف تالف',
      warehouseName: mv.warehouseName || '',
      discountAmount: 0,
      grandTotal: lossTotal,
      paidAmount: 0,
      remainingAmount: 0,
      quantity: qty,
      unit: (mv as StockMovement & { unit?: string }).unit || '',
      notes: mv.notes || undefined,
      date: (mv.date || '').slice(0, 10),
      createdAt: mv.createdAt || mv.date || '',
      status: 'recorded',
      targetNavPage: 'stock-movements',
      sourceDamaged: mv,
    });
  }

  rows.sort((a, b) => {
    const timeDiff =
      toTimestampScore(b.createdAt, b.date) - toTimestampScore(a.createdAt, a.date);
    if (timeDiff !== 0) return timeDiff;
    const dateCmp = String(b.date || '').localeCompare(String(a.date || ''));
    if (dateCmp !== 0) return dateCmp;
    const createdCmp = String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    if (createdCmp !== 0) return createdCmp;
    return String(b.docNumber || '').localeCompare(String(a.docNumber || ''));
  });

  return rows;
}
