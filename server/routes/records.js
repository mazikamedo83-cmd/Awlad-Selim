import { Router } from 'express';
import { getPool } from '../db/postgres.js';
import { isPgMode, mapPgCustomerRow, mapPgProductRow, mapPgSupplierRow, mapPgUserRow, mapPgOrderRow, mapPgInvoiceRow, isoDateOnly, isoTimestamp } from '../db/stores/mode.js';
import { requireAuth, asyncHandler } from '../middleware/auth.js';
import { hasGranularPermission } from '../utils/permissions.js';
import { getRepRouteScope } from '../db/stores/routesStore.js';
import { getRepresentativeByUserId, getCustomerByUserId } from '../db/stores/catalogStore.js';
import { readJsonDatabase, readJsonAuditLogs } from '../db/jsonLedger.js';
import {
  DEFAULT_PAGE_SIZE,
  parsePaginationQuery,
  buildKeysetSqlPredicate,
  buildPaginatedResponse,
  encodeCursor,
  normalizeCursorSortValue,
  paginateArrayDeterministically,
} from '../utils/pagination.js';

const router = Router();
router.use(requireAuth);

// ---------------------------------------------------------------------------
// Strict RBAC helpers
// ---------------------------------------------------------------------------
function hasAnyPerm(user, perms = []) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'customer') return false;
  return perms.some((k) => {
    if (user.permissions?.[k] === true) return true;
    return hasGranularPermission(user, k);
  });
}

function redactCostFieldsDeep(row) {
  if (!row || typeof row !== 'object') return row;
  const copy = { ...row };
  delete copy.purchasePrice;
  delete copy.purchase_price;
  delete copy.purchasePriceAtTime;
  delete copy.purchase_price_at_time;
  delete copy.unitCost;
  delete copy.unit_cost;
  delete copy.costPrice;
  delete copy.cost_price;
  delete copy.cost;
  delete copy.purchaseCost;
  delete copy.purchase_cost;
  delete copy.profit;
  delete copy.profitAmount;
  delete copy.profit_amount;
  delete copy.grossProfit;
  delete copy.gross_profit;
  delete copy.margin;
  delete copy.profitMargin;
  delete copy.profit_margin;
  if (Array.isArray(copy.units)) {
    copy.units = copy.units.map((u) => {
      if (!u || typeof u !== 'object') return u;
      const uc = { ...u };
      delete uc.purchasePrice;
      delete uc.purchase_price;
      return uc;
    });
  }
  if (Array.isArray(copy.items)) {
    copy.items = copy.items.map((it) => {
      if (!it || typeof it !== 'object') return it;
      const ic = { ...it };
      delete ic.purchasePrice;
      delete ic.purchase_price;
      delete ic.purchasePriceAtTime;
      delete ic.purchase_price_at_time;
      return ic;
    });
  }
  return copy;
}

function sanitizeCustomerOrderForResponse(row) {
  if (!row || typeof row !== 'object') return row;
  const safe = { ...row };
  for (const key of [
    'representativeId', 'representative_id', 'representativeName', 'representative_name', 'representativePhone', 'representative_phone', 'representative',
    'deliveryRepId', 'delivery_rep_id', 'deliveryRepName', 'delivery_rep_name', 'deliveryRepPhone', 'delivery_rep_phone',
    'driverName', 'driver_name', 'driverPhone', 'driver_phone', 'assignedRepPhone', 'assigned_rep_phone', 'assignedByName', 'assigned_by_name', 'approvedByName', 'approved_by_name',
    'salesRouteId', 'sales_route_id', 'salesRouteName', 'sales_route_name',
    'routeId', 'route_id', 'routeName', 'route_name',
    'assignedRepId', 'assigned_rep_id', 'assignedRepName', 'assigned_rep_name',
    'internalNotes', 'internal_notes', 'deliveryNotesInternal', 'delivery_notes_internal',
    'deliveryProof', 'delivery_proof', 'deliveryRecipientName', 'delivery_recipient_name',
    'submittedByName', 'submitted_by_name', 'reviewedBy', 'reviewed_by', 'reviewedByName', 'reviewed_by_name',
    'linkedRepTransferId', 'linked_rep_transfer_id', 'linkedRepTransferNumber', 'linked_rep_transfer_number',
    'rejectionReason', 'rejection_reason',
  ]) delete safe[key];
  safe.submittedByName = '';
  safe.reviewedBy = '';
  if (Array.isArray(safe.statusHistory)) {
    safe.statusHistory = safe.statusHistory.map((entry) => {
      if (!entry || typeof entry !== 'object') return entry;
      const toStatus = entry.toStatus || entry.to_status;
      return {
        id: entry.id,
        fromStatus: entry.fromStatus || entry.from_status || null,
        toStatus,
        changedByName: '',
        reason: toStatus === 'rejected' ? 'تم رفض الطلب من الإدارة' : toStatus === 'cancelled' ? 'تم إلغاء الطلب' : undefined,
        changedAt: entry.changedAt || entry.changed_at,
      };
    });
  }
  if (Array.isArray(safe.paymentsHistory)) {
    safe.paymentsHistory = safe.paymentsHistory.map((payment) => {
      const safePayment = { ...(payment || {}) };
      for (const key of [
        'cashboxId', 'cashbox_id', 'cashboxName', 'cashbox_name',
        'createdByUserId', 'created_by_user_id', 'createdBy', 'created_by',
        'linkedRepTransferId', 'linkedRepTransferNumber',
        'relatedDocType', 'relatedDocId', 'relatedDocNumber',
        'related_doc_type', 'related_doc_id', 'related_doc_number',
      ]) delete safePayment[key];
      return {
        ...safePayment,
        cashboxName: '',
        createdBy: '',
        notes: payment?.type === 'advance' ? 'دفعة مسجلة على الطلب' : 'دفعة مسجلة على الفاتورة',
      };
    });
  }
  return safe;
}

function sanitizeCustomerInvoiceForResponse(row) {
  if (!row || typeof row !== 'object') return row;
  const safe = { ...row };
  for (const key of [
    'representativeId', 'representative_id', 'representativeName', 'representative_name', 'representativePhone', 'representative_phone', 'representative',
    'salesRouteId', 'sales_route_id', 'salesRouteName', 'sales_route_name', 'routeId', 'route_id', 'routeName', 'route_name',
    'assignedRepId', 'assignedRepName', 'assignedRepPhone', 'assignedRep',
    'deliveryRepId', 'deliveryRepName', 'deliveryRepPhone', 'driverName', 'driverPhone',
    'createdByUserId', 'created_by_user_id', 'createdBy', 'created_by', 'issuedBy', 'issued_by',
    'approvedBy', 'approvedByName', 'reviewedBy', 'reviewedByName',
    'internalNotes', 'internal_notes', 'deliveryNotes', 'delivery_notes', 'deliveryProof', 'delivery_proof',
    'deliveryRecipientName', 'delivery_recipient_name',
    'linkedRepTransferId', 'linkedRepTransferNumber', 'linked_rep_transfer_id', 'linked_rep_transfer_number',
  ]) delete safe[key];
  if (Array.isArray(safe.payments)) {
    safe.payments = safe.payments.map((payment) => {
      const safePayment = { ...(payment || {}) };
      for (const key of [
        'cashboxId', 'cashbox_id', 'cashboxName', 'cashbox_name',
        'createdByUserId', 'created_by_user_id', 'createdBy', 'created_by',
        'linkedRepTransferId', 'linkedRepTransferNumber',
        'relatedDocType', 'relatedDocId', 'relatedDocNumber',
        'related_doc_type', 'related_doc_id', 'related_doc_number',
      ]) delete safePayment[key];
      return { ...safePayment, cashboxName: '', createdBy: '', notes: '' };
    });
  }
  return safe;
}

function safeUserDto(row) {
  const mapped = mapPgUserRow(row);
  if (!mapped) return null;
  delete mapped.passwordHash;
  delete mapped.passwordAlgo;
  return mapped;
}

const NUMERIC_ROW_KEYS = new Set([
  'amount', 'balanceAfter', 'balanceBefore', 'currentBalance', 'initialBalance',
  'totalAmount', 'remainingAmount', 'paidAmount', 'requestedQty', 'stockAtRequest',
  'minStockAtRequest', 'quantity', 'availableInVanQty', 'shortageQty', 'approvedQty',
  'executedQty', 'receivedQty', 'systemQty', 'actualQty', 'varianceQty',
  'liveQtyAtApproval', 'unitFactor', 'availableQtySnapshot', 'netSettlementAmount',
  'attachedCashAmount', 'varianceAmount', 'expectedBalance', 'countedBalance',
  'grandTotal', 'unitPrice', 'total', 'actualReceivedQty', 'rejectedQty',
  'remainingCustodyQty', 'totalRecords', 'migratedRecords', 'failedRecords',
  'usedCount',
]);

function mapSimpleRow(r) {
  if (!r || typeof r !== 'object') return r;
  const out = {};
  for (const [k, v] of Object.entries(r)) {
    const camel = k.replace(/_([a-z])/g, (_, ch) => ch.toUpperCase());
    if (v instanceof Date) {
      out[camel] = isoTimestamp(v);
    } else if (NUMERIC_ROW_KEYS.has(camel) && v !== null && v !== undefined && v !== '') {
      const n = Number(v);
      out[camel] = Number.isFinite(n) ? n : v;
    } else {
      out[camel] = v;
    }
  }
  if (r.date) out.date = isoDateOnly(r.date);
  return out;
}

function mapExpenseIncomeRow(r) {
  const mapped = mapSimpleRow(r);
  if (mapped && !mapped.recordNumber && mapped.voucherNumber) {
    mapped.recordNumber = mapped.voucherNumber;
  }
  return mapped;
}

function enrichInstallmentItem(item, refDate = new Date().toISOString().slice(0, 10)) {
  const amount = Number(Number(item?.amount || 0).toFixed(2));
  const paidAmount = Number(Math.max(0, Number(item?.paidAmount || 0)).toFixed(2));
  const remainingAmount = Number(Math.max(0, amount - paidAmount).toFixed(2));
  let status = 'pending';
  if (paidAmount >= amount - 0.005 && amount > 0) {
    status = 'paid';
  } else if (paidAmount > 0.005) {
    status = 'partial';
  } else if (item?.dueDate && String(item.dueDate).slice(0, 10) < refDate) {
    status = 'overdue';
  }
  return {
    ...item,
    amount,
    paidAmount,
    remainingAmount,
    status,
    payments: Array.isArray(item?.payments) ? item.payments : [],
  };
}

function mapInstallmentScheduleRow(r, isPg = true) {
  if (!r || typeof r !== 'object') return r;
  const rawItems = isPg ? (r.installments_data || r.items || []) : (r.items || r.installmentsData || []);
  const items = (Array.isArray(rawItems) ? rawItems : []).map((it) => enrichInstallmentItem(it));
  const totalAmount = Number(Number(isPg ? (r.total_amount ?? r.totalAmount ?? 0) : (r.totalAmount ?? 0)).toFixed(2));
  const paidAmount = Number(items.reduce((acc, it) => acc + Number(it.paidAmount || 0), 0).toFixed(2));
  const remainingAmount = Number(Math.max(0, totalAmount - paidAmount).toFixed(2));
  const allPaid = items.length > 0 && remainingAmount <= 0.005;
  const rawStart = isPg ? (r.start_date ?? r.startDate) : r.startDate;
  return {
    id: r.id,
    scheduleNumber: isPg ? (r.schedule_number ?? r.scheduleNumber ?? '') : (r.scheduleNumber || ''),
    customerId: isPg ? (r.customer_id ?? r.customerId ?? '') : (r.customerId || ''),
    customerName: isPg ? (r.customer_name ?? r.customerName ?? '') : (r.customerName || ''),
    invoiceId: (isPg ? (r.invoice_id ?? r.invoiceId) : r.invoiceId) || undefined,
    invoiceNumber: (isPg ? (r.invoice_number ?? r.invoiceNumber) : r.invoiceNumber) || '',
    totalAmount,
    paidAmount,
    remainingAmount,
    numberOfInstallments: Number((isPg ? (r.number_of_installments ?? r.numberOfInstallments) : r.numberOfInstallments) || items.length || 1),
    intervalType: (isPg ? (r.interval_type ?? r.intervalType) : r.intervalType) || 'weekly',
    intervalDays: Number((isPg ? (r.interval_days ?? r.intervalDays) : r.intervalDays) || 7),
    startDate: rawStart ? String(rawStart instanceof Date ? rawStart.toISOString() : rawStart).slice(0, 10) : (items[0]?.dueDate || ''),
    status: allPaid ? 'completed' : (r.status || 'active'),
    items,
    auditLog: Array.isArray(isPg ? (r.audit_log ?? r.auditLog) : r.auditLog) ? (isPg ? (r.audit_log ?? r.auditLog) : r.auditLog) : [],
    notes: r.notes || '',
    createdBy: (isPg ? (r.created_by ?? r.createdBy) : r.createdBy) || '',
    createdAt: isPg ? isoTimestamp(r.created_at) : (r.createdAt || ''),
    updatedAt: isPg ? isoTimestamp(r.updated_at || r.created_at) : (r.updatedAt || r.createdAt || ''),
  };
}

async function hydrateChildItemsBatch(pool, items, table, fkCol, orderCol = 'id') {
  if (!Array.isArray(items) || items.length === 0) return items;
  const ids = items.map((it) => it?.id).filter(Boolean);
  if (ids.length === 0) return items;
  const placeholders = ids.map((_, idx) => `$${idx + 1}`).join(', ');
  const res = await pool.query(
    `SELECT * FROM ${table} WHERE ${fkCol} IN (${placeholders}) ORDER BY ${orderCol} ASC`,
    ids
  );
  const byParent = new Map();
  for (const row of res.rows || []) {
    const mapped = mapSimpleRow(row);
    const parentId = row[fkCol];
    if (!byParent.has(parentId)) byParent.set(parentId, []);
    byParent.get(parentId).push(mapped);
  }
  return items.map((item) => ({
    ...item,
    items: byParent.get(item.id) || (Array.isArray(item.items) ? item.items : []),
  }));
}

function mapPgInvoiceHeaderOnly(r) {
  return mapPgInvoiceRow(r, [], []);
}

function mapPgOrderHeaderOnly(r) {
  return mapPgOrderRow(r, [], []);
}

function mapPgEmployeeRow(r) {
  return {
    id: r.id,
    code: r.code,
    fullName: r.full_name,
    jobTitle: r.job_title,
    department: r.department || '',
    phone: r.phone || '',
    nationalId: r.national_id || '',
    address: r.address || '',
    hireDate: isoDateOnly(r.hire_date),
    status: r.status || 'active',
    notes: r.notes || '',
    createdAt: isoTimestamp(r.created_at),
  };
}

function mapPgRepresentativeRow(r) {
  return {
    id: r.id,
    code: r.code || '',
    userId: r.user_id || undefined,
    name: r.name,
    phone: r.phone || '',
    vehicleNumber: r.vehicle_number || '',
    address: r.address || '',
    openingBalance: Number(r.opening_balance || 0),
    currentBalance: Number(r.current_balance || 0),
    cashBalance: Number(r.cash_balance || 0),
    goodsBalance: Number(r.goods_balance || 0),
    commissionRate: Number(r.commission_rate || 0),
    warehouseId: r.warehouse_id || undefined,
    notes: r.notes || '',
    status: r.status || 'active',
    createdAt: isoTimestamp(r.created_at),
  };
}

// ---------------------------------------------------------------------------
// Allowlisted Entity Registry (ONLY these exact tables/columns can be queried)
// ---------------------------------------------------------------------------
const ENTITY_REGISTRY = Object.freeze({
  sales_invoices: {
    table: 'invoices',
    baseWhere: `type = 'sales'`,
    dateCol: 'date',
    idCol: 'id',
    defaultSort: 'date',
    sortCols: {
      date: { sql: 'date', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
      grandTotal: { sql: 'grand_total', numeric: true },
      invoiceNumber: { sql: 'invoice_number', numeric: false },
    },
    searchCols: ['invoice_number', 'customer_name', 'representative_name', 'notes'],
    filterCols: {
      status: 'status',
      paymentType: 'payment_type',
      warehouseId: 'warehouse_id',
      customerId: 'customer_id',
      representativeId: 'representative_id',
      cashboxId: 'cashbox_id',
    },
    jsonKey: 'invoices',
    jsonFilter: (r) => r.type === 'sales',
    mapRow: mapPgInvoiceHeaderOnly,
    authorize: ({ user }) => {
      if (user.role === 'admin' || user.role === 'representative' || user.role === 'customer') return true;
      return hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canViewReports']);
    },
    scopeSql: async ({ user, customer, rep, addParam }) => {
      if (user.role === 'customer') {
        if (!customer?.id) return '1 = 0';
        return `customer_id = ${addParam(customer.id)} AND status = 'confirmed'`;
      }
      if (user.role === 'representative') {
        if (!rep?.id) return `created_by_user_id = ${addParam(user.id)}`;
        const p1 = addParam(rep.id);
        const p2 = addParam(user.id);
        return `(representative_id = ${p1} OR created_by_user_id = ${p2})`;
      }
      return '';
    },
    redactFor: (user) => user.role === 'representative' || user.role === 'customer',
  },

  purchase_invoices: {
    table: 'invoices',
    baseWhere: `type = 'purchase'`,
    dateCol: 'date',
    idCol: 'id',
    defaultSort: 'date',
    sortCols: {
      date: { sql: 'date', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
      grandTotal: { sql: 'grand_total', numeric: true },
      invoiceNumber: { sql: 'invoice_number', numeric: false },
    },
    searchCols: ['invoice_number', 'supplier_name', 'representative_name', 'notes'],
    filterCols: {
      status: 'status',
      paymentType: 'payment_type',
      warehouseId: 'warehouse_id',
      supplierId: 'supplier_id',
      representativeId: 'representative_id',
      cashboxId: 'cashbox_id',
    },
    jsonKey: 'invoices',
    jsonFilter: (r) => r.type === 'purchase',
    mapRow: mapPgInvoiceHeaderOnly,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative') {
        return user.permissions?.canCreatePurchase === true || user.permissions?.canManagePurchases === true;
      }
      return hasAnyPerm(user, ['canManagePurchases', 'canCreatePurchase', 'canView', 'canViewReports']);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.id) return `created_by_user_id = ${addParam(user.id)}`;
        const p1 = addParam(rep.id);
        const p2 = addParam(user.id);
        return `(representative_id = ${p1} OR created_by_user_id = ${p2})`;
      }
      return '';
    },
  },

  deleted_invoices: {
    table: 'invoices',
    baseWhere: `status = 'cancelled'`,
    dateCol: 'date',
    idCol: 'id',
    defaultSort: 'updated_at',
    sortCols: {
      updated_at: { sql: 'updated_at', numeric: false },
      date: { sql: 'date', numeric: false },
      grandTotal: { sql: 'grand_total', numeric: true },
      invoiceNumber: { sql: 'invoice_number', numeric: false },
    },
    searchCols: ['invoice_number', 'customer_name', 'supplier_name', 'cancel_reason'],
    filterCols: { type: 'type', warehouseId: 'warehouse_id' },
    jsonKey: 'invoices',
    jsonFilter: (r) => r.status === 'cancelled',
    mapRow: mapPgInvoiceHeaderOnly,
    authorize: ({ user }) => user.role === 'admin' || hasAnyPerm(user, ['canViewDeletedInvoices']),
  },

  invoice_returns: {
    table: 'invoice_returns',
    dateCol: 'date',
    idCol: 'id',
    defaultSort: 'date',
    sortCols: {
      date: { sql: 'date', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
      grandTotal: { sql: 'grand_total', numeric: true },
      returnNumber: { sql: 'return_number', numeric: false },
    },
    searchCols: ['return_number', 'original_invoice_number', 'party_name', 'reason', 'notes'],
    filterCols: { type: 'type', warehouseId: 'warehouse_id', partyId: 'party_id' },
    jsonKey: 'invoiceReturns',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'customer' || user.role === 'representative') return true;
      return hasAnyPerm(user, ['canView', 'canManageSales', 'canManagePurchases', 'canViewReports']);
    },
    scopeSql: async ({ user, customer, addParam }) => {
      if (user.role === 'customer') {
        if (!customer?.id) return '1 = 0';
        return `type = 'sales_return' AND party_id = ${addParam(customer.id)}`;
      }
      if (user.role === 'representative') {
        return `created_by_user_id = ${addParam(user.id)}`;
      }
      return '';
    },
  },

  customer_orders: {
    table: 'customer_item_orders',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      updatedAt: { sql: 'updated_at', numeric: false },
      totalAmount: { sql: 'total_amount', numeric: true },
      requestNumber: { sql: 'request_number', numeric: false },
    },
    searchCols: ['request_number', 'customer_name', 'customer_phone', 'shop_name', 'representative_name', 'notes'],
    filterCols: {
      status: 'status',
      customerId: 'customer_id',
      representativeId: 'representative_id',
      deliveryRepId: 'delivery_rep_id',
      requesterType: 'requester_type',
    },
    jsonKey: 'customerItemOrders',
    mapRow: mapPgOrderHeaderOnly,
    authorize: ({ user }) => {
      if (user.role === 'admin' || user.role === 'customer' || user.role === 'representative') return true;
      return hasAnyPerm(user, ['canViewOrders', 'canView', 'canManageSales', 'canApprove']);
    },
    scopeSql: async ({ user, customer, rep, addParam }) => {
      if (user.role === 'customer') {
        if (!customer?.id) return '1 = 0';
        return `customer_id = ${addParam(customer.id)}`;
      }
      if (user.role === 'representative') {
        if (!rep?.id) return `user_id = ${addParam(user.id)}`;
        const p1 = addParam(rep.id);
        const p2 = addParam(rep.id);
        const p3 = addParam(user.id);
        return `(representative_id = ${p1} OR delivery_rep_id = ${p2} OR user_id = ${p3})`;
      }
      return '';
    },
  },

  customers: {
    table: 'customers',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'name',
    sortCols: {
      name: { sql: 'name', numeric: false },
      code: { sql: 'code', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
      currentBalance: { sql: 'current_balance', numeric: true },
    },
    searchCols: ['name', 'code', 'phone', 'secondary_phone', 'shop_name', 'address', 'area', 'city'],
    filterCols: {
      status: 'status',
      accountStatus: 'account_status',
      assignedRepId: 'assigned_rep_id',
      customerGroup: 'customer_group',
    },
    jsonKey: 'customers',
    mapRow: mapPgCustomerRow,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative') return true;
      return hasAnyPerm(user, ['canViewCustomers', 'canView', 'canManageSales', 'canManageAccounts', 'canManageReps']);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.id) return '1 = 0';
        const scope = await getRepRouteScope(rep);
        const repParam = addParam(rep.id);
        if (scope?.routeIds && scope.routeIds.length > 0) {
          const placeholders = scope.routeIds.map((rid) => addParam(rid)).join(', ');
          return `(assigned_rep_id = ${repParam} OR sales_route_id IN (${placeholders}))`;
        }
        return `assigned_rep_id = ${repParam}`;
      }
      return '';
    },
  },

  suppliers: {
    table: 'suppliers',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'name',
    sortCols: {
      name: { sql: 'name', numeric: false },
      code: { sql: 'code', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
      currentBalance: { sql: 'current_balance', numeric: true },
    },
    searchCols: ['name', 'code', 'company_name', 'phone', 'address', 'area'],
    filterCols: { status: 'status' },
    jsonKey: 'suppliers',
    mapRow: mapPgSupplierRow,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative') {
        return user.permissions?.canCreatePurchase === true || user.permissions?.canManagePurchases === true;
      }
      return hasAnyPerm(user, ['canViewSuppliers', 'canView', 'canManagePurchases', 'canCreatePurchase', 'canManageAccounts']);
    },
  },

  products: {
    table: 'products',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'name',
    sortCols: {
      name: { sql: 'name', numeric: false },
      code: { sql: 'code', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
      sellingPrice: { sql: 'selling_price', numeric: true },
    },
    searchCols: ['name', 'code', 'barcode', 'category', 'group_name', 'brand'],
    filterCols: {
      status: 'status',
      category: 'category',
      categoryId: 'category_id',
      groupId: 'group_id',
      brandId: 'brand_id',
    },
    jsonKey: 'products',
    mapRow: (r) => mapPgProductRow(r, []),
    authorize: () => true,
    scopeSql: async ({ user }) => {
      if (user.role === 'customer') {
        return `status = 'active'`;
      }
      return '';
    },
    redactFor: (user) => user.role === 'customer' || user.role === 'representative',
  },

  product_groups: {
    table: 'product_groups',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'sortOrder',
    sortCols: {
      sortOrder: { sql: 'sort_order', numeric: true },
      name: { sql: 'name', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
    },
    searchCols: ['name', 'description'],
    filterCols: { status: 'status' },
    jsonKey: 'productGroups',
    mapRow: mapSimpleRow,
    authorize: () => true,
  },

  categories: {
    table: 'product_categories',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'sortOrder',
    sortCols: {
      sortOrder: { sql: 'sort_order', numeric: true },
      name: { sql: 'name', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
    },
    searchCols: ['name', 'group_name', 'description'],
    filterCols: { status: 'status', groupId: 'group_id' },
    jsonKey: 'categories',
    mapRow: mapSimpleRow,
    authorize: () => true,
  },

  product_units: {
    table: 'product_units_catalog',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'name',
    sortCols: {
      name: { sql: 'name', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
    },
    searchCols: ['name', 'short_code', 'notes'],
    filterCols: { status: 'status' },
    jsonKey: 'productUnitsCatalog',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => user.role !== 'customer',
  },

  warehouses: {
    table: 'warehouses',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'name',
    sortCols: {
      name: { sql: 'name', numeric: false },
      code: { sql: 'code', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
    },
    searchCols: ['name', 'code', 'location', 'manager_name'],
    filterCols: { status: 'status' },
    jsonKey: 'warehouses',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => user.role !== 'customer',
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.warehouseId) return '1 = 0';
        return `id = ${addParam(rep.warehouseId)}`;
      }
      return '';
    },
  },

  employees: {
    table: 'employees',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'fullName',
    sortCols: {
      fullName: { sql: 'full_name', numeric: false },
      code: { sql: 'code', numeric: false },
      hireDate: { sql: 'hire_date', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
    },
    searchCols: ['full_name', 'code', 'job_title', 'department', 'phone'],
    filterCols: { status: 'status', department: 'department' },
    jsonKey: 'employees',
    mapRow: mapPgEmployeeRow,
    authorize: ({ user }) => user.role === 'admin' || hasAnyPerm(user, ['canManageEmployees', 'canManageUsers']),
  },

  representatives: {
    table: 'representatives',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'name',
    sortCols: {
      name: { sql: 'name', numeric: false },
      code: { sql: 'code', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
      currentBalance: { sql: 'current_balance', numeric: true },
    },
    searchCols: ['name', 'code', 'phone', 'vehicle_number', 'address'],
    filterCols: { status: 'status', warehouseId: 'warehouse_id' },
    jsonKey: 'representatives',
    mapRow: mapPgRepresentativeRow,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative') return true;
      return hasAnyPerm(user, ['canManageReps', 'canView', 'canManageSales', 'canManageAccounts']);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.id) return '1 = 0';
        return `id = ${addParam(rep.id)}`;
      }
      return '';
    },
  },

  users: {
    table: 'users',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      fullName: { sql: 'full_name', numeric: false },
      username: { sql: 'username', numeric: false },
    },
    searchCols: ['full_name', 'username', 'phone', 'job_title', 'department'],
    filterCols: { role: 'role' },
    jsonKey: 'users',
    mapRow: safeUserDto,
    authorize: ({ user }) => user.role === 'admin' || hasAnyPerm(user, ['canManageUsers']),
  },

  stock_movements: {
    table: 'stock_movements',
    dateCol: 'date',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      date: { sql: 'date', numeric: false },
      quantity: { sql: 'quantity', numeric: true },
    },
    searchCols: ['movement_number', 'product_name', 'warehouse_name', 'related_doc_number', 'notes'],
    filterCols: {
      warehouseId: 'warehouse_id',
      productId: 'product_id',
      movementType: 'movement_type',
    },
    jsonKey: 'stockMovements',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative') return true;
      return hasAnyPerm(user, ['canViewInventoryData', 'canManageInventory', 'canManageWarehouses', 'canViewReports']);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.warehouseId) return '1 = 0';
        const p1 = addParam(rep.warehouseId);
        const p2 = addParam(rep.warehouseId);
        return `(warehouse_id = ${p1} OR target_warehouse_id = ${p2})`;
      }
      return '';
    },
    redactFor: (user) => user.role === 'representative',
  },

  stock_counts: {
    table: 'stock_counts',
    dateCol: 'date',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      date: { sql: 'date', numeric: false },
      countNumber: { sql: 'count_number', numeric: false },
    },
    searchCols: ['count_number', 'warehouse_name', 'counter_name', 'notes'],
    filterCols: { status: 'status', warehouseId: 'warehouse_id' },
    jsonKey: 'stockCounts',
    mapRow: mapSimpleRow,
    authorize: ({ user }) =>
      user.role !== 'customer' && hasAnyPerm(user, ['canManageInventory', 'canCreateStockCount', 'canApproveStockCount', 'canManageWarehouses']),
  },

  stock_transfers: {
    table: 'stock_transfer_requests',
    dateCol: 'date',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      date: { sql: 'date', numeric: false },
      transferNumber: { sql: 'transfer_number', numeric: false },
    },
    searchCols: ['transfer_number', 'source_warehouse_name', 'target_warehouse_name', 'reason', 'notes'],
    filterCols: {
      status: 'status',
      sourceWarehouseId: 'source_warehouse_id',
      targetWarehouseId: 'target_warehouse_id',
      transferType: 'transfer_type',
    },
    jsonKey: 'stockTransferRequests',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative') return true;
      return hasAnyPerm(user, ['canManageWarehouses', 'canManageTransfers', 'canCreateStockTransfer', 'canApproveStockTransfer', 'canExecuteStockTransfer']);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.warehouseId) return `created_by_user_id = ${addParam(user.id)}`;
        const p1 = addParam(rep.warehouseId);
        const p2 = addParam(rep.warehouseId);
        const p3 = addParam(user.id);
        return `(source_warehouse_id = ${p1} OR target_warehouse_id = ${p2} OR created_by_user_id = ${p3})`;
      }
      return '';
    },
  },

  rep_item_transfers: {
    table: 'rep_item_transfers',
    dateCol: 'date',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      date: { sql: 'date', numeric: false },
      requestNumber: { sql: 'request_number', numeric: false },
    },
    searchCols: ['request_number', 'representative_name', 'invoice_number', 'source_warehouse_name', 'target_warehouse_name', 'notes'],
    filterCols: { status: 'status', representativeId: 'representative_id', transferMode: 'transfer_mode' },
    jsonKey: 'repItemTransfers',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative') return true;
      return hasAnyPerm(user, ['canManageTransfers', 'canManageReps', 'canManageWarehouses', 'canApproveRepCustody']);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.id) return '1 = 0';
        const p1 = addParam(rep.id);
        const p2 = addParam(rep.id);
        return `(representative_id = ${p1} OR sender_representative_id = ${p2})`;
      }
      return '';
    },
  },

  cashboxes: {
    table: 'cashboxes',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'name',
    sortCols: {
      name: { sql: 'name', numeric: false },
      currentBalance: { sql: 'current_balance', numeric: true },
      createdAt: { sql: 'created_at', numeric: false },
    },
    searchCols: ['name'],
    filterCols: { type: 'type' },
    jsonKey: 'cashboxes',
    mapRow: mapSimpleRow,
    authorize: ({ user }) =>
      user.role !== 'customer' && hasAnyPerm(user, ['canManageCashboxes', 'canViewCashboxes', 'canViewAllCashboxes', 'canManageAccounts']),
  },

  financial_transactions: {
    table: 'financial_transactions',
    dateCol: 'date',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      date: { sql: 'date', numeric: false },
      amount: { sql: 'amount', numeric: true },
    },
    searchCols: ['transaction_number', 'cashbox_name', 'related_entity_name', 'related_doc_number', 'description', 'notes', 'category'],
    filterCols: {
      type: 'type',
      cashboxId: 'cashbox_id',
      category: 'category',
      relatedEntityType: 'related_entity_type',
      relatedEntityId: 'related_entity_id',
    },
    jsonKey: 'financialTransactions',
    mapRow: mapSimpleRow,
    authorize: ({ user }) =>
      user.role !== 'customer' && hasAnyPerm(user, ['canManageCashboxes', 'canManageAccounts', 'canViewReports', 'canViewTreasuryReports']),
  },

  expense_incomes: {
    table: 'expenses_incomes',
    dateCol: 'date',
    idCol: 'id',
    defaultSort: 'date',
    sortCols: {
      date: { sql: 'date', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
      amount: { sql: 'amount', numeric: true },
    },
    searchCols: ['voucher_number', 'category', 'cashbox_name', 'recipient_or_payer', 'notes'],
    filterCols: { type: 'type', cashboxId: 'cashbox_id', category: 'category' },
    jsonKey: 'expensesIncomes',
    mapRow: mapExpenseIncomeRow,
    authorize: ({ user }) =>
      user.role !== 'customer' && hasAnyPerm(user, ['canManageCashboxes', 'canManageAccounts', 'canViewExpenses', 'canViewReports']),
  },

  treasury_transfers: {
    table: 'treasury_transfers',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      transferNumber: { sql: 'transfer_number', numeric: false },
    },
    searchCols: ['transfer_number'],
    filterCols: { transferType: 'transfer_type', sourceCashboxId: 'source_cashbox_id' },
    jsonKey: 'treasuryTransfers',
    mapRow: mapSimpleRow,
    authorize: ({ user }) =>
      user.role !== 'customer' && hasAnyPerm(user, ['canManageCashboxes', 'canViewTreasuryReports', 'canCreateTreasuryTransfer', 'canApproveTreasuryTransfer']),
  },

  treasury_ledger: {
    table: 'treasury_ledger_entries',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      entryNumber: { sql: 'entry_number', numeric: false },
    },
    searchCols: ['entry_number', 'cashbox_name', 'related_doc_number', 'entry_type'],
    filterCols: { cashboxId: 'cashbox_id', entryType: 'entry_type' },
    jsonKey: 'treasuryLedgerEntries',
    mapRow: mapSimpleRow,
    authorize: ({ user }) =>
      user.role !== 'customer' && hasAnyPerm(user, ['canManageCashboxes', 'canViewTreasuryReports', 'canViewReports']),
  },

  treasury_reconciliations: {
    table: 'treasury_reconciliations',
    dateCol: 'reconciliation_date',
    idCol: 'id',
    defaultSort: 'reconciliationDate',
    sortCols: {
      reconciliationDate: { sql: 'reconciliation_date', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
    },
    searchCols: ['reconciliation_number', 'cashbox_name', 'counted_by_name', 'notes'],
    filterCols: { cashboxId: 'cashbox_id', status: 'status', varianceType: 'variance_type' },
    jsonKey: 'treasuryReconciliations',
    mapRow: mapSimpleRow,
    authorize: ({ user }) =>
      user.role !== 'customer' && hasAnyPerm(user, ['canManageCashboxes', 'canViewTreasuryReports']),
  },

  cheques: {
    table: 'cheques',
    dateCol: 'due_date',
    idCol: 'id',
    defaultSort: 'dueDate',
    sortCols: {
      dueDate: { sql: 'due_date', numeric: false },
      issueDate: { sql: 'issue_date', numeric: false },
      amount: { sql: 'amount', numeric: true },
      createdAt: { sql: 'created_at', numeric: false },
    },
    searchCols: ['cheque_number', 'bank_name', 'party_name', 'notes'],
    filterCols: { status: 'status', type: 'type', partyType: 'party_type' },
    jsonKey: 'cheques',
    mapRow: mapSimpleRow,
    authorize: ({ user }) =>
      user.role !== 'customer' && hasAnyPerm(user, ['canManageCashboxes', 'canManageAccounts', 'canViewReports']),
  },

  installments: {
    table: 'installments',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      totalAmount: { sql: 'total_amount', numeric: true },
      remainingAmount: { sql: 'remaining_amount', numeric: true },
    },
    searchCols: ['schedule_number', 'customer_name', 'invoice_number', 'notes'],
    filterCols: { status: 'status', customerId: 'customer_id' },
    jsonKey: 'installments',
    mapRow: (r) => mapInstallmentScheduleRow(r, true),
    authorize: ({ user }) => {
      if (user.role === 'customer' || user.role === 'admin') return true;
      return hasAnyPerm(user, ['canManageAccounts', 'canManageCashboxes', 'canViewReports', 'canViewDebts']);
    },
    scopeSql: async ({ user, customer, addParam }) => {
      if (user.role === 'customer') {
        if (!customer?.id) return '1 = 0';
        return `customer_id = ${addParam(customer.id)}`;
      }
      return '';
    },
  },

  rep_transfers: {
    table: 'rep_transfers',
    dateCol: 'date',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      date: { sql: 'date', numeric: false },
      amount: { sql: 'amount', numeric: true },
    },
    searchCols: ['transfer_number', 'representative_name', 'sender_name', 'receiver_name', 'notes'],
    filterCols: { status: 'status', representativeId: 'representative_id', type: 'type' },
    jsonKey: 'repTransfers',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative') return true;
      return hasAnyPerm(user, ['canManageTransfers', 'canManageReps', 'canManageCashboxes', 'canManageAccounts']);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.id) return '1 = 0';
        const p1 = addParam(rep.id);
        const p2 = addParam(rep.id);
        const p3 = addParam(rep.id);
        return `(representative_id = ${p1} OR sender_id = ${p2} OR receiver_id = ${p3})`;
      }
      return '';
    },
  },

  rep_custody_operations: {
    table: 'rep_custody_operations',
    dateCol: 'date',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      date: { sql: 'date', numeric: false },
      quantity: { sql: 'quantity', numeric: true },
    },
    searchCols: ['operation_number', 'representative_name', 'product_name', 'customer_name', 'invoice_number', 'notes'],
    filterCols: { representativeId: 'representative_id', operationType: 'operation_type', status: 'status' },
    jsonKey: 'repCustodyOperations',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative') return true;
      return hasAnyPerm(user, ['canManageReps', 'canViewRepCustody', 'canApproveRepCustody', 'canManageWarehouses']);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.id) return '1 = 0';
        return `representative_id = ${addParam(rep.id)}`;
      }
      return '';
    },
  },

  rep_custody_expenses: {
    table: 'rep_custody_expenses',
    dateCol: 'expense_date',
    idCol: 'id',
    defaultSort: 'expenseDate',
    sortCols: {
      expenseDate: { sql: 'expense_date', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
      amount: { sql: 'amount', numeric: true },
    },
    searchCols: ['expense_number', 'representative_name', 'category', 'description'],
    filterCols: { representativeId: 'representative_id', status: 'status' },
    jsonKey: 'repCustodyExpenses',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative') return true;
      return hasAnyPerm(user, ['canManageCashboxes', 'canApproveCustodyExpense', 'canManageReps']);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.id) return '1 = 0';
        return `representative_id = ${addParam(rep.id)}`;
      }
      return '';
    },
  },

  rep_custody_settlements: {
    table: 'rep_custody_settlements',
    dateCol: 'settlement_date',
    idCol: 'id',
    defaultSort: 'settlementDate',
    sortCols: {
      settlementDate: { sql: 'settlement_date', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
      amount: { sql: 'amount', numeric: true },
    },
    searchCols: ['settlement_number', 'representative_name', 'related_doc_number'],
    filterCols: { representativeId: 'representative_id', settlementType: 'settlement_type' },
    jsonKey: 'repCustodySettlements',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative') return true;
      return hasAnyPerm(user, ['canManageCashboxes', 'canApproveCustodySettlement', 'canManageReps']);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.id) return '1 = 0';
        return `representative_id = ${addParam(rep.id)}`;
      }
      return '';
    },
  },

  rep_settlement_batches: {
    table: 'rep_settlement_batches',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      batchNumber: { sql: 'batch_number', numeric: false },
    },
    searchCols: ['batch_number', 'representative_name', 'transfer_order_number', 'sender_name'],
    filterCols: { representativeId: 'representative_id', lifecycleStatus: 'lifecycle_status' },
    jsonKey: 'repSettlementBatches',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative') return true;
      return hasAnyPerm(user, ['canManageReps', 'canApproveRepCustody', 'canManageCashboxes', 'canManageTransfers']);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.id) return '1 = 0';
        return `representative_id = ${addParam(rep.id)}`;
      }
      return '';
    },
  },

  personal_accounts: {
    table: 'owner_accounts',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      ownerName: { sql: 'owner_name', numeric: false },
      currentBalance: { sql: 'current_balance', numeric: true },
    },
    searchCols: ['owner_name', 'account_name', 'description', 'notes'],
    filterCols: { status: 'status' },
    jsonKey: 'ownerAccounts',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => user.role === 'admin' || hasAnyPerm(user, ['canViewPersonalAccounts']),
  },

  personal_transactions: {
    table: 'owner_transactions',
    dateCol: 'date',
    idCol: 'id',
    defaultSort: 'date',
    sortCols: {
      date: { sql: 'date', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
      amount: { sql: 'amount', numeric: true },
    },
    searchCols: ['tx_number', 'account_name', 'owner_name', 'notes', 'reason'],
    filterCols: { accountId: 'account_id', type: 'type', status: 'status' },
    jsonKey: 'ownerTransactions',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => user.role === 'admin' || hasAnyPerm(user, ['canViewPersonalAccounts']),
  },

  audit_logs: {
    table: 'audit_logs',
    dateCol: 'timestamp',
    idCol: 'id',
    defaultSort: 'timestamp',
    sortCols: {
      timestamp: { sql: 'timestamp', numeric: false },
      module: { sql: 'module', numeric: false },
    },
    searchCols: ['user_name', 'action', 'module', 'record_id', 'notes'],
    filterCols: { module: 'module', userId: 'user_id' },
    jsonKey: '__audit_logs__',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => user.role === 'admin',
  },

  sync_conflicts: {
    table: 'sync_conflicts',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
    },
    searchCols: ['operation_id', 'operation_type', 'entity_type', 'user_name', 'conflict_reason'],
    filterCols: { status: 'status', entityType: 'entity_type' },
    jsonKey: 'syncConflicts',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => user.role !== 'customer',
    scopeSql: async ({ user, addParam }) => {
      if (user.role === 'admin') return '';
      return `user_id = ${addParam(user.id)}`;
    },
  },

  sync_dispatch_batches: {
    table: 'sync_dispatch_batches',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      batchNumber: { sql: 'batch_number', numeric: false },
    },
    searchCols: ['batch_number', 'sender_name', 'recipient_name', 'representative_name'],
    filterCols: { sendStatus: 'send_status', receiptStatus: 'receipt_status', representativeId: 'representative_id' },
    jsonKey: 'syncDispatchBatches',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => user.role !== 'customer',
    scopeSql: async ({ user, addParam }) => {
      if (user.role === 'admin') return '';
      const p1 = addParam(user.id);
      const p2 = addParam(user.id);
      return `(sender_user_id = ${p1} OR recipient_user_id = ${p2})`;
    },
  },

  notifications: {
    table: 'user_notifications',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
    },
    searchCols: ['title', 'body', 'type'],
    filterCols: { type: 'type' },
    jsonKey: 'userNotifications',
    mapRow: mapSimpleRow,
    authorize: () => true,
    scopeSql: async ({ user, customer, addParam }) => {
      if (user.role === 'admin') return '';
      if (user.role === 'customer' && customer?.id) {
        const p1 = addParam(user.id);
        const p2 = addParam(customer.id);
        return `(recipient_user_id = ${p1} OR recipient_customer_id = ${p2})`;
      }
      return `recipient_user_id = ${addParam(user.id)}`;
    },
  },

  admin_notifications: {
    table: 'admin_notifications',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
    },
    searchCols: ['title', 'message', 'type'],
    filterCols: { type: 'type' },
    jsonKey: 'adminNotifications',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => user.role === 'admin' || hasAnyPerm(user, ['canManageSettings', 'canManageInventory', 'canApprove']),
  },

  availability_requests: {
    table: 'stock_availability_requests',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      requestNumber: { sql: 'request_number', numeric: false },
    },
    searchCols: ['request_number', 'customer_name', 'customer_phone', 'product_name', 'product_code', 'notes'],
    filterCols: { status: 'status', productId: 'product_id', customerId: 'customer_id' },
    jsonKey: 'stockAvailabilityRequests',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'customer' || user.role === 'admin') return true;
      return hasAnyPerm(user, ['canManageInventory', 'canView', 'canManageSales']);
    },
    scopeSql: async ({ user, customer, addParam }) => {
      if (user.role === 'customer') {
        if (!customer?.id) return '1 = 0';
        return `customer_id = ${addParam(customer.id)}`;
      }
      return '';
    },
  },

  marketing_offers: {
    table: 'marketing_offers',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      title: { sql: 'title', numeric: false },
    },
    searchCols: ['title', 'internal_name', 'description', 'badge_text'],
    filterCols: { status: 'status', offerType: 'offer_type', collectionId: 'collection_id' },
    jsonKey: 'marketingOffers',
    mapRow: mapSimpleRow,
    authorize: () => true,
    scopeSql: async ({ user }) => {
      if (user.role === 'customer') return `status = 'published'`;
      return '';
    },
  },

  marketing_collections: {
    table: 'marketing_collections',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'sortOrder',
    sortCols: {
      sortOrder: { sql: 'sort_order', numeric: true },
      name: { sql: 'name', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
    },
    searchCols: ['name', 'description'],
    filterCols: {},
    jsonKey: 'marketingCollections',
    mapRow: mapSimpleRow,
    authorize: () => true,
    scopeSql: async ({ user }) => user.role === 'customer' ? `is_active = TRUE` : '',
  },

  marketing_brands: {
    table: 'marketing_brands',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'sortOrder',
    sortCols: {
      sortOrder: { sql: 'sort_order', numeric: true },
      name: { sql: 'name', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
    },
    searchCols: ['name', 'description'],
    filterCols: {},
    jsonKey: 'marketingBrands',
    mapRow: mapSimpleRow,
    authorize: () => true,
    scopeSql: async ({ user }) => user.role === 'customer' ? `is_active = TRUE` : '',
  },

  marketing_banners: {
    table: 'marketing_banners',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'sortOrder',
    sortCols: {
      sortOrder: { sql: 'sort_order', numeric: true },
      createdAt: { sql: 'created_at', numeric: false },
    },
    searchCols: ['title', 'subtitle', 'target_label'],
    filterCols: {},
    jsonKey: 'marketingBanners',
    mapRow: mapSimpleRow,
    authorize: () => true,
    scopeSql: async ({ user }) => user.role === 'customer' ? `is_active = TRUE AND (starts_at IS NULL OR starts_at <= NOW()) AND (ends_at IS NULL OR ends_at >= NOW())` : '',
  },

  import_batches: {
    table: 'import_batches',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
    },
    searchCols: ['file_name', 'sheet_name', 'source_program', 'entity_type'],
    filterCols: { entityType: 'entity_type', status: 'status' },
    jsonKey: 'importBatches',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => user.role === 'admin' || hasAnyPerm(user, ['canImportCustomers', 'canImportSuppliers', 'canImportProducts', 'canManageSettings']),
  },

  sales_routes: {
    table: 'sales_routes',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'name',
    sortCols: {
      name: { sql: 'name', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
    },
    searchCols: ['name', 'description', 'representative_name'],
    filterCols: { status: 'status', representativeId: 'representative_id' },
    jsonKey: 'salesRoutes',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative') return true;
      return hasAnyPerm(user, ['canViewRoutes', 'canManageReps', 'canView']);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.id) return '1 = 0';
        return `representative_id = ${addParam(rep.id)}`;
      }
      return '';
    },
  },

  customer_contact_requests: {
    table: 'customer_contact_requests',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: { createdAt: { sql: 'created_at', numeric: false } },
    searchCols: ['customer_name', 'customer_phone', 'message'],
    filterCols: { status: 'status', customerId: 'customer_id' },
    jsonKey: 'customerContactRequests',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => user.role === 'admin' || hasAnyPerm(user, ['canManageUsers', 'canActivateCustomerAccount']),
  },

  customer_activation_logs: {
    table: 'customer_activation_logs',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: { createdAt: { sql: 'created_at', numeric: false } },
    searchCols: ['action', 'actor_name', 'reason'],
    filterCols: { action: 'action', customerId: 'customer_id' },
    jsonKey: 'customerActivationLogs',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => user.role === 'admin' || hasAnyPerm(user, ['canManageUsers', 'canActivateCustomerAccount']),
  },

  paired_devices: {
    table: 'paired_devices',
    dateCol: 'paired_at',
    idCol: 'device_id',
    defaultSort: 'pairedAt',
    sortCols: {
      pairedAt: { sql: 'paired_at', numeric: false },
      lastSeenAt: { sql: 'last_seen_at', numeric: false },
    },
    searchCols: ['device_name', 'linked_user_name', 'ip_address', 'device_type'],
    filterCols: { status: 'status', deviceType: 'device_type' },
    jsonKey: 'pairedDevices',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => user.role === 'admin' || hasAnyPerm(user, ['canManageSettings']),
  },

  quotes: {
    table: 'invoices',
    baseWhere: `type = 'quote'`,
    dateCol: 'date',
    idCol: 'id',
    defaultSort: 'date',
    sortCols: {
      date: { sql: 'date', numeric: false },
      createdAt: { sql: 'created_at', numeric: false },
      grandTotal: { sql: 'grand_total', numeric: true },
      invoiceNumber: { sql: 'invoice_number', numeric: false },
    },
    searchCols: ['invoice_number', 'customer_name', 'representative_name', 'notes'],
    filterCols: {
      status: 'status',
      customerId: 'customer_id',
      representativeId: 'representative_id',
      warehouseId: 'warehouse_id',
    },
    jsonKey: 'invoices',
    jsonFilter: (r) => r.type === 'quote',
    mapRow: mapPgInvoiceHeaderOnly,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative') return true;
      return hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canViewReports']);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.id) return `created_by_user_id = ${addParam(user.id)}`;
        const p1 = addParam(rep.id);
        const p2 = addParam(user.id);
        return `(representative_id = ${p1} OR created_by_user_id = ${p2})`;
      }
      return '';
    },
    redactFor: (user) => user.role === 'representative',
  },

  sales_return_requests: {
    table: 'sales_return_requests',
    dateCol: 'date',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      date: { sql: 'date', numeric: false },
      grandTotal: { sql: 'grand_total', numeric: true },
      requestNumber: { sql: 'request_number', numeric: false },
    },
    searchCols: ['request_number', 'original_invoice_number', 'customer_name', 'representative_name', 'reason', 'notes'],
    filterCols: {
      status: 'status',
      customerId: 'customer_id',
      representativeId: 'representative_id',
      warehouseId: 'warehouse_id',
    },
    jsonKey: 'salesReturnRequests',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative') return true;
      return hasAnyPerm(user, ['canView', 'canManageSales', 'canApprove', 'canViewReports']);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.id) return `requested_by_user_id = ${addParam(user.id)}`;
        const p1 = addParam(rep.id);
        const p2 = addParam(user.id);
        return `(representative_id = ${p1} OR requested_by_user_id = ${p2})`;
      }
      return '';
    },
  },

  purchase_return_requests: {
    table: 'purchase_return_requests',
    dateCol: 'date',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      date: { sql: 'date', numeric: false },
      grandTotal: { sql: 'grand_total', numeric: true },
      requestNumber: { sql: 'request_number', numeric: false },
    },
    searchCols: ['request_number', 'original_invoice_number', 'supplier_name', 'representative_name', 'reason', 'notes'],
    filterCols: {
      status: 'status',
      supplierId: 'supplier_id',
      representativeId: 'representative_id',
      warehouseId: 'warehouse_id',
    },
    jsonKey: 'purchaseReturnRequests',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative') return true;
      return hasAnyPerm(user, ['canView', 'canManagePurchases', 'canApprove', 'canViewReports']);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.id) return `requested_by_user_id = ${addParam(user.id)}`;
        const p1 = addParam(rep.id);
        const p2 = addParam(user.id);
        return `(representative_id = ${p1} OR requested_by_user_id = ${p2})`;
      }
      return '';
    },
  },

  rep_custody_return_requests: {
    table: 'rep_custody_return_requests',
    dateCol: 'date',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      date: { sql: 'date', numeric: false },
      requestNumber: { sql: 'request_number', numeric: false },
    },
    searchCols: ['request_number', 'representative_name', 'van_warehouse_name', 'target_warehouse_name', 'notes'],
    filterCols: {
      status: 'status',
      representativeId: 'representative_id',
      vanWarehouseId: 'van_warehouse_id',
      targetWarehouseId: 'target_warehouse_id',
    },
    jsonKey: 'repCustodyReturnRequests',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative') return true;
      return hasAnyPerm(user, ['canManageWarehouses', 'canManageTransfers', 'canManageReps', 'canApproveRepCustody']);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.id) return `requested_by_user_id = ${addParam(user.id)}`;
        const p1 = addParam(rep.id);
        const p2 = addParam(user.id);
        return `(representative_id = ${p1} OR requested_by_user_id = ${p2})`;
      }
      return '';
    },
  },

  identities: {
    table: 'identities',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      fullName: { sql: 'full_name', numeric: false },
    },
    searchCols: ['full_name', 'primary_phone', 'normalized_phone', 'national_id', 'commercial_reg', 'notes'],
    filterCols: { status: 'status', identityType: 'identity_type' },
    jsonKey: 'identities',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => user.role === 'admin' || hasAnyPerm(user, ['canManageUsers']),
  },

  pairing_tokens: {
    table: 'pairing_tokens',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      expiresAt: { sql: 'expires_at', numeric: false },
    },
    searchCols: ['token_preview', 'created_by_name', 'target_user_name', 'target_role', 'notes'],
    filterCols: { targetRole: 'target_role', targetDeviceType: 'target_device_type' },
    jsonKey: 'pairingTokens',
    mapRow: (r) => {
      const mapped = mapSimpleRow(r);
      if (mapped) delete mapped.tokenHash;
      return mapped;
    },
    authorize: ({ user }) => user.role === 'admin' || hasAnyPerm(user, ['canManageSettings']),
  },

  migration_logs: {
    table: 'migration_logs',
    dateCol: 'timestamp',
    idCol: 'id',
    defaultSort: 'timestamp',
    sortCols: {
      timestamp: { sql: 'timestamp', numeric: false },
      version: { sql: 'version', numeric: false },
    },
    searchCols: ['version', 'action', 'source', 'destination', 'executed_by', 'notes'],
    filterCols: { status: 'status' },
    jsonKey: 'migrationLogs',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => user.role === 'admin' || hasAnyPerm(user, ['canManageSettings']),
  },

  invoice_items: {
    table: 'invoice_items',
    dateCol: null,
    idCol: 'id',
    defaultSort: 'id',
    sortCols: {
      // Invoice line IDs use the stable suffix `-ITM-N`; numeric sorting keeps 10 after 9.
      id: { sql: "CASE WHEN id ~ '-ITM-[0-9]+
      quantity: { sql: 'quantity', numeric: true },
      unitPrice: { sql: 'unit_price', numeric: true },
      total: { sql: 'total', numeric: true },
    },
    searchCols: ['product_name', 'barcode', 'group_name', 'category_name', 'unit'],
    filterCols: {
      invoiceId: 'invoice_id',
      productId: 'product_id',
      categoryId: 'category_id',
      groupId: 'group_id',
    },
    jsonKey: '__invoice_items__',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'admin' || user.role === 'representative' || user.role === 'customer') return true;
      return hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canManagePurchases', 'canCreatePurchase', 'canViewReports', 'canManageTransfers']);
    },
    scopeSql: async ({ user, customer, rep, addParam }) => {
      if (user.role === 'customer') {
        if (!customer?.id) return '1 = 0';
        const cid = addParam(customer.id);
        return `invoice_id IN (SELECT inv.id FROM invoices inv WHERE inv.type = 'sales' AND inv.status = 'confirmed' AND inv.customer_id = ${cid})`;
      }
      if (user.role === 'representative') {
        const canPurchase = user.permissions?.canCreatePurchase === true || user.permissions?.canManagePurchases === true;
        const typeFilter = canPurchase ? `inv.type IN ('sales', 'purchase', 'quote')` : `inv.type IN ('sales', 'quote')`;
        if (!rep?.id) {
          const uid = addParam(user.id);
          return `invoice_id IN (SELECT inv.id FROM invoices inv WHERE ${typeFilter} AND inv.created_by_user_id = ${uid})`;
        }
        const p1 = addParam(rep.id);
        const p2 = addParam(user.id);
        return `invoice_id IN (SELECT inv.id FROM invoices inv WHERE ${typeFilter} AND (inv.representative_id = ${p1} OR inv.created_by_user_id = ${p2}))`;
      }
      if (user.role !== 'admin') {
        const canSales = hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canViewReports', 'canManageTransfers']);
        const canPurchase = hasAnyPerm(user, ['canManagePurchases', 'canCreatePurchase', 'canView', 'canViewReports']);
        if (!canSales && canPurchase) {
          return `invoice_id IN (SELECT inv.id FROM invoices inv WHERE inv.type = 'purchase')`;
        }
        if (canSales && !canPurchase) {
          return `invoice_id IN (SELECT inv.id FROM invoices inv WHERE inv.type IN ('sales', 'quote'))`;
        }
      }
      return '';
    },
    redactFor: (user) => user.role === 'representative' || user.role === 'customer',
  },

  stock_count_items: {
    table: 'stock_count_items',
    dateCol: null,
    idCol: 'id',
    defaultSort: 'id',
    sortCols: {
      id: { sql: 'id', numeric: false },
      productName: { sql: 'product_name', numeric: false },
      systemQty: { sql: 'system_qty', numeric: true },
      actualQty: { sql: 'actual_qty', numeric: true },
      varianceQty: { sql: 'variance_qty', numeric: true },
    },
    searchCols: ['product_name', 'product_code', 'product_barcode', 'unit', 'reason'],
    filterCols: {
      countId: 'count_id',
      varianceType: 'variance_type',
      productId: 'product_id',
    },
    jsonKey: '__stock_count_items__',
    mapRow: mapSimpleRow,
    authorize: ({ user }) =>
      user.role !== 'customer' &&
      hasAnyPerm(user, ['canManageInventory', 'canCreateStockCount', 'canApproveStockCount', 'canManageWarehouses']),
  },

  rep_custody_ledger: {
    table: 'rep_custody_ledger',
    dateCol: 'entry_date',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      entryDate: { sql: 'entry_date', numeric: false },
      entryNumber: { sql: 'entry_number', numeric: false },
      amount: { sql: 'amount', numeric: true },
    },
    searchCols: [
      'entry_number',
      'representative_name',
      'related_invoice_number',
      'related_customer_name',
      'related_transfer_number',
      'notes',
    ],
    filterCols: {
      representativeId: 'representative_id',
      custodyCashboxId: 'custody_cashbox_id',
      entryType: 'entry_type',
      direction: 'direction',
      status: 'status',
      relatedTransferId: 'related_transfer_id',
    },
    jsonKey: 'repCustodyLedger',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative' || user.role === 'admin') return true;
      return hasAnyPerm(user, [
        'canManageCashboxes',
        'canManageAccounts',
        'canManageReps',
        'canViewTreasuryReports',
        'canViewReports',
        'canViewRepCustody',
      ]);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.id) return '1 = 0';
        return `representative_id = ${addParam(rep.id)}`;
      }
      return '';
    },
  },

  sync_operation_logs: {
    table: 'sync_operation_logs',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      operationId: { sql: 'operation_id', numeric: false },
      status: { sql: 'status', numeric: false },
    },
    searchCols: ['operation_id', 'operation_type', 'entity_type', 'entity_id', 'status', 'device_id', 'user_id'],
    filterCols: {
      status: 'status',
      operationType: 'operation_type',
      entityType: 'entity_type',
      userId: 'user_id',
    },
    jsonKey: 'syncOperationLogs',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => user.role === 'admin',
  },
});

// ---------------------------------------------------------------------------
// List registered entities (metadata only)
// ---------------------------------------------------------------------------
router.get('/', (req, res) => {
  const user = req.auth.user;
  const available = Object.entries(ENTITY_REGISTRY)
    .filter(([, def]) => def.authorize({ user }))
    .map(([name]) => name);
  res.json({ ok: true, defaultPageSize: DEFAULT_PAGE_SIZE, entities: available });
});

// ---------------------------------------------------------------------------
// Unified Cursor-Paginated Endpoint: GET /api/records/:entity
// ---------------------------------------------------------------------------
router.get(
  '/:entity',
  asyncHandler(async (req, res) => {
    const entity = String(req.params.entity || '').trim();
    const def = ENTITY_REGISTRY[entity];
    if (!def) {
      return res.status(404).json({
        ok: false,
        code: 'UNKNOWN_ENTITY',
        error: 'نوع السجل المطلوب غير معروف',
      });
    }

    const user = req.auth.user;
    if (!def.authorize({ user })) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN',
        error: 'ليس لديك صلاحية عرض هذه السجلات',
      });
    }

    const customer =
      req.auth.customerProfile || (user.role === 'customer' ? await getCustomerByUserId(user.id) : null);
    const rep =
      req.auth.representativeProfile ||
      (user.role === 'representative' ? await getRepresentativeByUserId(user.id) : null);

    const parsed = parsePaginationQuery(req.query, { defaultLimit: DEFAULT_PAGE_SIZE });
    const sortKey = def.sortCols[parsed.sortBy] ? parsed.sortBy : def.defaultSort;
    const sortSpec = def.sortCols[sortKey] || Object.values(def.sortCols)[0];
    const shouldRedact = typeof def.redactFor === 'function' ? def.redactFor(user) : false;

    const usingPg = await isPgMode();

    // Explicit ownership checks when querying child details by parent document ID
    if (entity === 'rep_custody_ledger' && user.role === 'representative') {
      const requestedRepId = typeof req.query?.representativeId === 'string' ? req.query.representativeId.trim() : '';
      if (requestedRepId && requestedRepId !== 'all' && (!rep?.id || requestedRepId !== rep.id)) {
        return res.status(403).json({
          ok: false,
          code: 'FORBIDDEN_CROSS_REP',
          error: 'غير مصرح لك بعرض دفتر عهدة مندوب آخر',
        });
      }
    }

    if (entity === 'invoice_items' && typeof req.query?.invoiceId === 'string' && req.query.invoiceId.trim() && req.query.invoiceId.trim() !== 'all') {
      const targetInvoiceId = req.query.invoiceId.trim().slice(0, 128);
      if (user.role !== 'admin') {
        let invRow = null;
        if (usingPg) {
          const checkRes = await getPool().query(
            `SELECT id, type, status, customer_id, representative_id, created_by_user_id FROM invoices WHERE id = $1 LIMIT 1`,
            [targetInvoiceId]
          );
          invRow = checkRes.rows[0]
            ? {
                id: checkRes.rows[0].id,
                type: checkRes.rows[0].type,
                status: checkRes.rows[0].status,
                customerId: checkRes.rows[0].customer_id,
                representativeId: checkRes.rows[0].representative_id,
                createdByUserId: checkRes.rows[0].created_by_user_id,
              }
            : null;
        } else {
          const dbCheck = readJsonDatabase();
          invRow = (dbCheck?.invoices || []).find((i) => i.id === targetInvoiceId) || null;
        }
        if (invRow) {
          if (user.role === 'customer') {
            if (!customer?.id || invRow.type !== 'sales' || invRow.status !== 'confirmed' || invRow.customerId !== customer.id) {
              return res.status(403).json({
                ok: false,
                code: 'FORBIDDEN_INVOICE_DETAILS',
                error: 'غير مصرح لك بعرض بنود هذه الفاتورة',
              });
            }
          } else if (user.role === 'representative') {
            const canPurchase = user.permissions?.canCreatePurchase === true || user.permissions?.canManagePurchases === true;
            const allowedType = invRow.type === 'sales' || invRow.type === 'quote' || (canPurchase && invRow.type === 'purchase');
            const isOwn = (rep?.id && invRow.representativeId === rep.id) || invRow.createdByUserId === user.id;
            if (!allowedType || !isOwn) {
              return res.status(403).json({
                ok: false,
                code: 'FORBIDDEN_INVOICE_DETAILS',
                error: 'غير مصرح لك بعرض بنود هذه الفاتورة',
              });
            }
          } else {
            const canSales = hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canViewReports', 'canManageTransfers']);
            const canPurchase = hasAnyPerm(user, ['canManagePurchases', 'canCreatePurchase', 'canView', 'canViewReports']);
            if ((invRow.type === 'purchase' && !canPurchase) || (invRow.type !== 'purchase' && !canSales)) {
              return res.status(403).json({
                ok: false,
                code: 'FORBIDDEN_INVOICE_DETAILS',
                error: 'ليس لديك صلاحية عرض بنود هذا النوع من الفواتير',
              });
            }
          }
        }
      }
    }

    if (usingPg) {
      const pool = getPool();
      const params = [];
      const addParam = (val) => {
        params.push(val);
        return `$${params.length}`;
      };

      const whereClauses = [];
      if (def.baseWhere) whereClauses.push(`(${def.baseWhere})`);

      if (typeof def.scopeSql === 'function') {
        const scoped = await def.scopeSql({ user, customer, rep, addParam });
        if (scoped) whereClauses.push(`(${scoped})`);
      }

      // Allowlisted exact-match filters
      if (def.filterCols) {
        for (const [queryParam, colSql] of Object.entries(def.filterCols)) {
          const rawVal = req.query?.[queryParam];
          if (typeof rawVal === 'string' && rawVal.trim() && rawVal.trim() !== 'all') {
            whereClauses.push(`${colSql} = ${addParam(rawVal.trim().slice(0, 128))}`);
          }
        }
      }

      // Date range filters
      if (parsed.dateFrom && def.dateCol) {
        whereClauses.push(`${def.dateCol} >= ${addParam(parsed.dateFrom)}`);
      }
      if (parsed.dateTo && def.dateCol) {
        const toVal = def.dateCol === 'created_at' || def.dateCol === 'timestamp' || def.dateCol === 'paired_at'
          ? `${parsed.dateTo}T23:59:59.999Z`
          : parsed.dateTo;
        whereClauses.push(`${def.dateCol} <= ${addParam(toVal)}`);
      }

      // Full-database server-side search across allowlisted columns
      if (parsed.search && Array.isArray(def.searchCols) && def.searchCols.length > 0) {
        const pLike = addParam(`%${parsed.search.toLowerCase()}%`);
        const orParts = def.searchCols.map((col) => `LOWER(COALESCE(CAST(${col} AS TEXT), '')) LIKE ${pLike}`);
        whereClauses.push(`(${orParts.join(' OR ')})`);
      }

      const baseWhereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
      const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM ${def.table} ${baseWhereSql}`, params);
      const total = Number(countRes.rows[0]?.total || 0);

      // Apply keyset cursor predicate on a copy of params
      const dataParams = [...params];
      const dataWhereClauses = [...whereClauses];
      if (parsed.cursor) {
        const keyset = buildKeysetSqlPredicate({
          sortExpr: sortSpec.sql,
          idExpr: def.idCol,
          sortDir: parsed.sortDir,
          cursor: parsed.cursor,
          paramOffset: dataParams.length,
          isNumericSort: Boolean(sortSpec.numeric),
        });
        if (keyset.sql) {
          dataWhereClauses.push(keyset.sql);
          dataParams.push(...keyset.params);
        }
      }

      const dataWhereSql = dataWhereClauses.length > 0 ? `WHERE ${dataWhereClauses.join(' AND ')}` : '';
      const dirSql = parsed.sortDir === 'asc' ? 'ASC' : 'DESC';
      const limitPlusOneIdx = dataParams.length + 1;
      dataParams.push(parsed.limit + 1);

      let offsetSql = '';
      if (!parsed.cursor && parsed.page > 1) {
        const offsetIdx = dataParams.length + 1;
        dataParams.push((parsed.page - 1) * parsed.limit);
        offsetSql = ` OFFSET $${offsetIdx}`;
      }

      const sql = `SELECT * FROM ${def.table} ${dataWhereSql} ORDER BY ${sortSpec.sql} ${dirSql}, ${def.idCol} ${dirSql} LIMIT $${limitPlusOneIdx}${offsetSql}`;
      const rowsRes = await pool.query(sql, dataParams);
      const hasMore = rowsRes.rows.length > parsed.limit;
      const pageRows = hasMore ? rowsRes.rows.slice(0, parsed.limit) : rowsRes.rows;

      let items = pageRows.map((r) => {
        let mapped = def.mapRow(r);
        if (user.role === 'customer' && (entity === 'customer_orders' || entity === 'customer_item_orders')) {
          mapped = sanitizeCustomerOrderForResponse(mapped);
        } else if (user.role === 'customer' && entity === 'sales_invoices') {
          mapped = sanitizeCustomerInvoiceForResponse(mapped);
        }
        return shouldRedact ? redactCostFieldsDeep(mapped) : mapped;
      });

      if (entity === 'sales_invoices') {
        // Invoice headers are intentionally mapped without child rows above for paging;
        // hydrate the real persisted invoice_items here so customer-app invoices retain
        // product, quantity, unit and price details instead of appearing as totals only.
        items = await hydrateChildItemsBatch(
          pool,
          items,
          'invoice_items',
          'invoice_id',
          "CASE WHEN id ~ '-ITM-[0-9]+$' THEN substring(id from '-ITM-([0-9]+)$')::bigint ELSE NULL END, id"
        );
      } else if (entity === 'stock_counts') {
        items = await hydrateChildItemsBatch(pool, items, 'stock_count_items', 'count_id');
      } else if (entity === 'stock_transfers') {
        items = await hydrateChildItemsBatch(pool, items, 'stock_transfer_request_items', 'transfer_id');
      } else if (entity === 'rep_item_transfers') {
        items = await hydrateChildItemsBatch(pool, items, 'rep_item_transfer_items', 'transfer_id');
      } else if (entity === 'sales_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'sales_return_request_items', 'request_id');
      } else if (entity === 'purchase_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'purchase_return_request_items', 'request_id');
      } else if (entity === 'rep_custody_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'rep_custody_return_request_items', 'request_id');
      }

      // Child rows are hydrated after the initial header mapping; apply the same
      // recursive cost-field redaction to the completed invoice tree so customer
      // responses never receive purchase-cost metadata from invoice_items.
      if (shouldRedact) {
        items = items.map((item) => redactCostFieldsDeep(item));
      }

      const lastRaw = pageRows[pageRows.length - 1];
      const nextCursor =
        hasMore && lastRaw
          ? encodeCursor({
              v: normalizeCursorSortValue(lastRaw[sortSpec.sql]),
              id: lastRaw[def.idCol],
            })
          : null;

      return res.json(
        buildPaginatedResponse({
          entity,
          items,
          total,
          limit: parsed.limit,
          hasMore,
          nextCursor,
          page: parsed.page,
        })
      );
    }

    // Non-strict local JSON fallback (dev/tests without PostgreSQL)
    const db = readJsonDatabase();
    let list;
    if (def.jsonKey === '__audit_logs__') {
      list = readJsonAuditLogs();
    } else if (def.jsonKey === '__invoice_items__') {
      const allInvoices = Array.isArray(db?.invoices) ? db.invoices : [];
      const allowedInvoices = allInvoices.filter((inv) => {
        if (!inv) return false;
        if (user.role === 'admin') return true;
        if (user.role === 'customer') {
          return Boolean(customer?.id) && inv.type === 'sales' && inv.status === 'confirmed' && inv.customerId === customer.id;
        }
        if (user.role === 'representative') {
          const canPurchase = user.permissions?.canCreatePurchase === true || user.permissions?.canManagePurchases === true;
          const allowedType = inv.type === 'sales' || inv.type === 'quote' || (canPurchase && inv.type === 'purchase');
          const isOwn = (rep?.id && inv.representativeId === rep.id) || inv.createdByUserId === user.id;
          return allowedType && isOwn;
        }
        const canSales = hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canViewReports', 'canManageTransfers']);
        const canPurchase = hasAnyPerm(user, ['canManagePurchases', 'canCreatePurchase', 'canView', 'canViewReports']);
        return inv.type === 'purchase' ? canPurchase : canSales;
      });
      list = [];
      for (const inv of allowedInvoices) {
        for (const it of Array.isArray(inv.items) ? inv.items : []) {
          list.push({
            ...it,
            invoiceId: it.invoiceId || inv.id,
          });
        }
      }
    } else if (def.jsonKey === '__stock_count_items__') {
      const allCounts = Array.isArray(db?.stockCounts) ? db.stockCounts : [];
      list = [];
      for (const sc of allCounts) {
        for (const it of Array.isArray(sc?.items) ? sc.items : []) {
          list.push({
            ...it,
            countId: it.countId || sc.id,
          });
        }
      }
    } else {
      list = Array.isArray(db?.[def.jsonKey]) ? [...db[def.jsonKey]] : [];
    }

    if (typeof def.jsonFilter === 'function') {
      list = list.filter(def.jsonFilter);
    }

    // Strict RBAC scoping for JSON fallback (mirrors PostgreSQL scopeSql)
    if (user.role === 'customer') {
      if (entity === 'sales_invoices') {
        list = customer?.id
          ? list.filter((r) => r.customerId === customer.id && r.status === 'confirmed')
          : [];
      } else if (entity === 'customer_orders' || entity === 'installments' || entity === 'availability_requests') {
        list = customer?.id ? list.filter((r) => r.customerId === customer.id) : [];
      } else if (entity === 'invoice_returns') {
        list = customer?.id ? list.filter((r) => r.type === 'sales_return' && r.partyId === customer.id) : [];
      } else if (entity === 'products') {
        list = list.filter((r) => r.status !== 'inactive');
      } else if (entity === 'marketing_offers') {
        list = list.filter((r) => r.status === 'published' && r.isActive !== false);
      } else if (entity === 'marketing_collections' || entity === 'marketing_brands' || entity === 'marketing_section_brands') {
        list = list.filter((r) => r.isActive !== false);
      } else if (entity === 'marketing_banners') {
        const now = Date.now();
        list = list.filter((r) => r.isActive !== false && (!r.startsAt || new Date(r.startsAt).getTime() <= now) && (!r.endsAt || new Date(r.endsAt).getTime() >= now));
      } else if (entity === 'notifications') {
        list = list.filter(
          (r) =>
            r.recipientUserId === user.id ||
            (customer?.id && r.recipientCustomerId === customer.id)
        );
      }
    } else if (user.role === 'representative') {
      if (entity === 'sales_invoices' || entity === 'purchase_invoices' || entity === 'quotes') {
        list = list.filter((r) => (rep?.id && r.representativeId === rep.id) || r.createdByUserId === user.id);
      } else if (entity === 'customer_orders') {
        list = list.filter(
          (r) =>
            (rep?.id && (r.representativeId === rep.id || r.deliveryRepId === rep.id)) ||
            r.userId === user.id
        );
      } else if (entity === 'invoice_returns') {
        list = list.filter((r) => r.createdByUserId === user.id);
      } else if (entity === 'sales_return_requests' || entity === 'purchase_return_requests' || entity === 'rep_custody_return_requests') {
        list = list.filter((r) => (rep?.id && r.representativeId === rep.id) || r.requestedByUserId === user.id);
      } else if (entity === 'customers') {
        list = rep?.id ? list.filter((r) => r.assignedRepId === rep.id) : [];
      } else if (entity === 'representatives') {
        list = rep?.id ? list.filter((r) => r.id === rep.id) : [];
      } else if (entity === 'warehouses') {
        list = rep?.warehouseId ? list.filter((r) => r.id === rep.warehouseId) : [];
      } else if (entity === 'stock_movements') {
        list = rep?.warehouseId
          ? list.filter((r) => r.warehouseId === rep.warehouseId || r.targetWarehouseId === rep.warehouseId)
          : [];
      } else if (entity === 'stock_transfers') {
        list = list.filter(
          (r) =>
            (rep?.warehouseId && (r.sourceWarehouseId === rep.warehouseId || r.targetWarehouseId === rep.warehouseId)) ||
            r.createdByUserId === user.id
        );
      } else if (entity === 'sales_routes') {
        list = rep?.id ? list.filter((r) => r.representativeId === rep.id) : [];
      } else if (
        entity === 'rep_transfers' ||
        entity === 'rep_item_transfers' ||
        entity === 'rep_custody_operations' ||
        entity === 'rep_custody_expenses' ||
        entity === 'rep_custody_settlements' ||
        entity === 'rep_settlement_batches' ||
        entity === 'rep_custody_ledger'
      ) {
        list = rep?.id
          ? list.filter((r) => r.representativeId === rep.id || r.senderId === rep.id || r.receiverId === rep.id)
          : [];
      } else if (entity === 'notifications') {
        list = list.filter((r) => r.recipientUserId === user.id);
      } else if (entity === 'sync_conflicts') {
        list = list.filter((r) => r.userId === user.id);
      } else if (entity === 'sync_dispatch_batches') {
        list = list.filter((r) => r.senderUserId === user.id || r.recipientUserId === user.id);
      }
    } else if (user.role !== 'admin') {
      if (entity === 'notifications') {
        list = list.filter((r) => r.recipientUserId === user.id);
      } else if (entity === 'sync_conflicts') {
        list = list.filter((r) => r.userId === user.id);
      } else if (entity === 'sync_dispatch_batches') {
        list = list.filter((r) => r.senderUserId === user.id || r.recipientUserId === user.id);
      }
    }

    if (parsed.dateFrom) {
      list = list.filter((r) => String(r.date || r.createdAt || r.timestamp || '').slice(0, 10) >= parsed.dateFrom);
    }
    if (parsed.dateTo) {
      list = list.filter((r) => String(r.date || r.createdAt || r.timestamp || '').slice(0, 10) <= parsed.dateTo);
    }
    if (def.filterCols) {
      for (const queryParam of Object.keys(def.filterCols)) {
        const rawVal = req.query?.[queryParam];
        if (typeof rawVal === 'string' && rawVal.trim() && rawVal.trim() !== 'all') {
          list = list.filter((r) => String(r?.[queryParam] ?? '') === rawVal.trim());
        }
      }
    }
    if (parsed.search) {
      const q = parsed.search.toLowerCase();
      list = list.filter((r) => {
        try {
          return JSON.stringify(r).toLowerCase().includes(q);
        } catch {
          return false;
        }
      });
    }

    const mappedItems = list.map((item) => {
      if (entity === 'installments') {
        return mapInstallmentScheduleRow(item, false);
      }
      if (user.role === 'customer' && (entity === 'customer_orders' || entity === 'customer_item_orders')) {
        return sanitizeCustomerOrderForResponse(item);
      }
      if (user.role === 'customer' && entity === 'sales_invoices') {
        return redactCostFieldsDeep(sanitizeCustomerInvoiceForResponse(item));
      }
      const copy = { ...item };
      if (entity === 'users') {
        delete copy.passwordHash;
        delete copy.passwordAlgo;
      }
      if (entity === 'pairing_tokens') {
        delete copy.tokenHash;
      }
      return shouldRedact ? redactCostFieldsDeep(copy) : copy;
    });

    const sortFieldCamel = sortKey;
    const result = paginateArrayDeterministically({
      entity,
      rows: mappedItems,
      limit: parsed.limit,
      page: parsed.page,
      cursor: parsed.cursor,
      sortDir: parsed.sortDir,
      getSortValue: (r) => r?.[sortFieldCamel] ?? r?.date ?? r?.createdAt ?? r?.timestamp ?? '',
      getId: (r) => String(r?.id ?? r?.deviceId ?? ''),
    });

    return res.json(result);
  })
);

export default router;
 THEN substring(id from '-ITM-([0-9]+)
      } else if (entity === 'stock_counts') {
        items = await hydrateChildItemsBatch(pool, items, 'stock_count_items', 'count_id');
      } else if (entity === 'stock_transfers') {
        items = await hydrateChildItemsBatch(pool, items, 'stock_transfer_request_items', 'transfer_id');
      } else if (entity === 'rep_item_transfers') {
        items = await hydrateChildItemsBatch(pool, items, 'rep_item_transfer_items', 'transfer_id');
      } else if (entity === 'sales_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'sales_return_request_items', 'request_id');
      } else if (entity === 'purchase_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'purchase_return_request_items', 'request_id');
      } else if (entity === 'rep_custody_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'rep_custody_return_request_items', 'request_id');
      }

      // Child rows are hydrated after the initial header mapping; apply the same
      // recursive cost-field redaction to the completed invoice tree so customer
      // responses never receive purchase-cost metadata from invoice_items.
      if (shouldRedact) {
        items = items.map((item) => redactCostFieldsDeep(item));
      }

      const lastRaw = pageRows[pageRows.length - 1];
      const nextCursor =
        hasMore && lastRaw
          ? encodeCursor({
              v: normalizeCursorSortValue(lastRaw[sortSpec.sql]),
              id: lastRaw[def.idCol],
            })
          : null;

      return res.json(
        buildPaginatedResponse({
          entity,
          items,
          total,
          limit: parsed.limit,
          hasMore,
          nextCursor,
          page: parsed.page,
        })
      );
    }

    // Non-strict local JSON fallback (dev/tests without PostgreSQL)
    const db = readJsonDatabase();
    let list;
    if (def.jsonKey === '__audit_logs__') {
      list = readJsonAuditLogs();
    } else if (def.jsonKey === '__invoice_items__') {
      const allInvoices = Array.isArray(db?.invoices) ? db.invoices : [];
      const allowedInvoices = allInvoices.filter((inv) => {
        if (!inv) return false;
        if (user.role === 'admin') return true;
        if (user.role === 'customer') {
          return Boolean(customer?.id) && inv.type === 'sales' && inv.status === 'confirmed' && inv.customerId === customer.id;
        }
        if (user.role === 'representative') {
          const canPurchase = user.permissions?.canCreatePurchase === true || user.permissions?.canManagePurchases === true;
          const allowedType = inv.type === 'sales' || inv.type === 'quote' || (canPurchase && inv.type === 'purchase');
          const isOwn = (rep?.id && inv.representativeId === rep.id) || inv.createdByUserId === user.id;
          return allowedType && isOwn;
        }
        const canSales = hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canViewReports', 'canManageTransfers']);
        const canPurchase = hasAnyPerm(user, ['canManagePurchases', 'canCreatePurchase', 'canView', 'canViewReports']);
        return inv.type === 'purchase' ? canPurchase : canSales;
      });
      list = [];
      for (const inv of allowedInvoices) {
        for (const it of Array.isArray(inv.items) ? inv.items : []) {
          list.push({
            ...it,
            invoiceId: it.invoiceId || inv.id,
          });
        }
      }
    } else if (def.jsonKey === '__stock_count_items__') {
      const allCounts = Array.isArray(db?.stockCounts) ? db.stockCounts : [];
      list = [];
      for (const sc of allCounts) {
        for (const it of Array.isArray(sc?.items) ? sc.items : []) {
          list.push({
            ...it,
            countId: it.countId || sc.id,
          });
        }
      }
    } else {
      list = Array.isArray(db?.[def.jsonKey]) ? [...db[def.jsonKey]] : [];
    }

    if (typeof def.jsonFilter === 'function') {
      list = list.filter(def.jsonFilter);
    }

    // Strict RBAC scoping for JSON fallback (mirrors PostgreSQL scopeSql)
    if (user.role === 'customer') {
      if (entity === 'sales_invoices') {
        list = customer?.id
          ? list.filter((r) => r.customerId === customer.id && r.status === 'confirmed')
          : [];
      } else if (entity === 'customer_orders' || entity === 'installments' || entity === 'availability_requests') {
        list = customer?.id ? list.filter((r) => r.customerId === customer.id) : [];
      } else if (entity === 'invoice_returns') {
        list = customer?.id ? list.filter((r) => r.type === 'sales_return' && r.partyId === customer.id) : [];
      } else if (entity === 'products') {
        list = list.filter((r) => r.status !== 'inactive');
      } else if (entity === 'marketing_offers') {
        list = list.filter((r) => r.status === 'published' && r.isActive !== false);
      } else if (entity === 'marketing_collections' || entity === 'marketing_brands' || entity === 'marketing_section_brands') {
        list = list.filter((r) => r.isActive !== false);
      } else if (entity === 'marketing_banners') {
        const now = Date.now();
        list = list.filter((r) => r.isActive !== false && (!r.startsAt || new Date(r.startsAt).getTime() <= now) && (!r.endsAt || new Date(r.endsAt).getTime() >= now));
      } else if (entity === 'notifications') {
        list = list.filter(
          (r) =>
            r.recipientUserId === user.id ||
            (customer?.id && r.recipientCustomerId === customer.id)
        );
      }
    } else if (user.role === 'representative') {
      if (entity === 'sales_invoices' || entity === 'purchase_invoices' || entity === 'quotes') {
        list = list.filter((r) => (rep?.id && r.representativeId === rep.id) || r.createdByUserId === user.id);
      } else if (entity === 'customer_orders') {
        list = list.filter(
          (r) =>
            (rep?.id && (r.representativeId === rep.id || r.deliveryRepId === rep.id)) ||
            r.userId === user.id
        );
      } else if (entity === 'invoice_returns') {
        list = list.filter((r) => r.createdByUserId === user.id);
      } else if (entity === 'sales_return_requests' || entity === 'purchase_return_requests' || entity === 'rep_custody_return_requests') {
        list = list.filter((r) => (rep?.id && r.representativeId === rep.id) || r.requestedByUserId === user.id);
      } else if (entity === 'customers') {
        list = rep?.id ? list.filter((r) => r.assignedRepId === rep.id) : [];
      } else if (entity === 'representatives') {
        list = rep?.id ? list.filter((r) => r.id === rep.id) : [];
      } else if (entity === 'warehouses') {
        list = rep?.warehouseId ? list.filter((r) => r.id === rep.warehouseId) : [];
      } else if (entity === 'stock_movements') {
        list = rep?.warehouseId
          ? list.filter((r) => r.warehouseId === rep.warehouseId || r.targetWarehouseId === rep.warehouseId)
          : [];
      } else if (entity === 'stock_transfers') {
        list = list.filter(
          (r) =>
            (rep?.warehouseId && (r.sourceWarehouseId === rep.warehouseId || r.targetWarehouseId === rep.warehouseId)) ||
            r.createdByUserId === user.id
        );
      } else if (entity === 'sales_routes') {
        list = rep?.id ? list.filter((r) => r.representativeId === rep.id) : [];
      } else if (
        entity === 'rep_transfers' ||
        entity === 'rep_item_transfers' ||
        entity === 'rep_custody_operations' ||
        entity === 'rep_custody_expenses' ||
        entity === 'rep_custody_settlements' ||
        entity === 'rep_settlement_batches' ||
        entity === 'rep_custody_ledger'
      ) {
        list = rep?.id
          ? list.filter((r) => r.representativeId === rep.id || r.senderId === rep.id || r.receiverId === rep.id)
          : [];
      } else if (entity === 'notifications') {
        list = list.filter((r) => r.recipientUserId === user.id);
      } else if (entity === 'sync_conflicts') {
        list = list.filter((r) => r.userId === user.id);
      } else if (entity === 'sync_dispatch_batches') {
        list = list.filter((r) => r.senderUserId === user.id || r.recipientUserId === user.id);
      }
    } else if (user.role !== 'admin') {
      if (entity === 'notifications') {
        list = list.filter((r) => r.recipientUserId === user.id);
      } else if (entity === 'sync_conflicts') {
        list = list.filter((r) => r.userId === user.id);
      } else if (entity === 'sync_dispatch_batches') {
        list = list.filter((r) => r.senderUserId === user.id || r.recipientUserId === user.id);
      }
    }

    if (parsed.dateFrom) {
      list = list.filter((r) => String(r.date || r.createdAt || r.timestamp || '').slice(0, 10) >= parsed.dateFrom);
    }
    if (parsed.dateTo) {
      list = list.filter((r) => String(r.date || r.createdAt || r.timestamp || '').slice(0, 10) <= parsed.dateTo);
    }
    if (def.filterCols) {
      for (const queryParam of Object.keys(def.filterCols)) {
        const rawVal = req.query?.[queryParam];
        if (typeof rawVal === 'string' && rawVal.trim() && rawVal.trim() !== 'all') {
          list = list.filter((r) => String(r?.[queryParam] ?? '') === rawVal.trim());
        }
      }
    }
    if (parsed.search) {
      const q = parsed.search.toLowerCase();
      list = list.filter((r) => {
        try {
          return JSON.stringify(r).toLowerCase().includes(q);
        } catch {
          return false;
        }
      });
    }

    const mappedItems = list.map((item) => {
      if (entity === 'installments') {
        return mapInstallmentScheduleRow(item, false);
      }
      if (user.role === 'customer' && (entity === 'customer_orders' || entity === 'customer_item_orders')) {
        return sanitizeCustomerOrderForResponse(item);
      }
      if (user.role === 'customer' && entity === 'sales_invoices') {
        return redactCostFieldsDeep(sanitizeCustomerInvoiceForResponse(item));
      }
      const copy = { ...item };
      if (entity === 'users') {
        delete copy.passwordHash;
        delete copy.passwordAlgo;
      }
      if (entity === 'pairing_tokens') {
        delete copy.tokenHash;
      }
      return shouldRedact ? redactCostFieldsDeep(copy) : copy;
    });

    const sortFieldCamel = sortKey;
    const result = paginateArrayDeterministically({
      entity,
      rows: mappedItems,
      limit: parsed.limit,
      page: parsed.page,
      cursor: parsed.cursor,
      sortDir: parsed.sortDir,
      getSortValue: (r) => r?.[sortFieldCamel] ?? r?.date ?? r?.createdAt ?? r?.timestamp ?? '',
      getId: (r) => String(r?.id ?? r?.deviceId ?? ''),
    });

    return res.json(result);
  })
);

export default router;
)::bigint ELSE NULL END, id"
        );
      } else if (entity === 'stock_counts') {
        items = await hydrateChildItemsBatch(pool, items, 'stock_count_items', 'count_id');
      } else if (entity === 'stock_transfers') {
        items = await hydrateChildItemsBatch(pool, items, 'stock_transfer_request_items', 'transfer_id');
      } else if (entity === 'rep_item_transfers') {
        items = await hydrateChildItemsBatch(pool, items, 'rep_item_transfer_items', 'transfer_id');
      } else if (entity === 'sales_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'sales_return_request_items', 'request_id');
      } else if (entity === 'purchase_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'purchase_return_request_items', 'request_id');
      } else if (entity === 'rep_custody_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'rep_custody_return_request_items', 'request_id');
      }

      // Child rows are hydrated after the initial header mapping; apply the same
      // recursive cost-field redaction to the completed invoice tree so customer
      // responses never receive purchase-cost metadata from invoice_items.
      if (shouldRedact) {
        items = items.map((item) => redactCostFieldsDeep(item));
      }

      const lastRaw = pageRows[pageRows.length - 1];
      const nextCursor =
        hasMore && lastRaw
          ? encodeCursor({
              v: normalizeCursorSortValue(lastRaw[sortSpec.sql]),
              id: lastRaw[def.idCol],
            })
          : null;

      return res.json(
        buildPaginatedResponse({
          entity,
          items,
          total,
          limit: parsed.limit,
          hasMore,
          nextCursor,
          page: parsed.page,
        })
      );
    }

    // Non-strict local JSON fallback (dev/tests without PostgreSQL)
    const db = readJsonDatabase();
    let list;
    if (def.jsonKey === '__audit_logs__') {
      list = readJsonAuditLogs();
    } else if (def.jsonKey === '__invoice_items__') {
      const allInvoices = Array.isArray(db?.invoices) ? db.invoices : [];
      const allowedInvoices = allInvoices.filter((inv) => {
        if (!inv) return false;
        if (user.role === 'admin') return true;
        if (user.role === 'customer') {
          return Boolean(customer?.id) && inv.type === 'sales' && inv.status === 'confirmed' && inv.customerId === customer.id;
        }
        if (user.role === 'representative') {
          const canPurchase = user.permissions?.canCreatePurchase === true || user.permissions?.canManagePurchases === true;
          const allowedType = inv.type === 'sales' || inv.type === 'quote' || (canPurchase && inv.type === 'purchase');
          const isOwn = (rep?.id && inv.representativeId === rep.id) || inv.createdByUserId === user.id;
          return allowedType && isOwn;
        }
        const canSales = hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canViewReports', 'canManageTransfers']);
        const canPurchase = hasAnyPerm(user, ['canManagePurchases', 'canCreatePurchase', 'canView', 'canViewReports']);
        return inv.type === 'purchase' ? canPurchase : canSales;
      });
      list = [];
      for (const inv of allowedInvoices) {
        for (const it of Array.isArray(inv.items) ? inv.items : []) {
          list.push({
            ...it,
            invoiceId: it.invoiceId || inv.id,
          });
        }
      }
    } else if (def.jsonKey === '__stock_count_items__') {
      const allCounts = Array.isArray(db?.stockCounts) ? db.stockCounts : [];
      list = [];
      for (const sc of allCounts) {
        for (const it of Array.isArray(sc?.items) ? sc.items : []) {
          list.push({
            ...it,
            countId: it.countId || sc.id,
          });
        }
      }
    } else {
      list = Array.isArray(db?.[def.jsonKey]) ? [...db[def.jsonKey]] : [];
    }

    if (typeof def.jsonFilter === 'function') {
      list = list.filter(def.jsonFilter);
    }

    // Strict RBAC scoping for JSON fallback (mirrors PostgreSQL scopeSql)
    if (user.role === 'customer') {
      if (entity === 'sales_invoices') {
        list = customer?.id
          ? list.filter((r) => r.customerId === customer.id && r.status === 'confirmed')
          : [];
      } else if (entity === 'customer_orders' || entity === 'installments' || entity === 'availability_requests') {
        list = customer?.id ? list.filter((r) => r.customerId === customer.id) : [];
      } else if (entity === 'invoice_returns') {
        list = customer?.id ? list.filter((r) => r.type === 'sales_return' && r.partyId === customer.id) : [];
      } else if (entity === 'products') {
        list = list.filter((r) => r.status !== 'inactive');
      } else if (entity === 'marketing_offers') {
        list = list.filter((r) => r.status === 'published' && r.isActive !== false);
      } else if (entity === 'marketing_collections' || entity === 'marketing_brands' || entity === 'marketing_section_brands') {
        list = list.filter((r) => r.isActive !== false);
      } else if (entity === 'marketing_banners') {
        const now = Date.now();
        list = list.filter((r) => r.isActive !== false && (!r.startsAt || new Date(r.startsAt).getTime() <= now) && (!r.endsAt || new Date(r.endsAt).getTime() >= now));
      } else if (entity === 'notifications') {
        list = list.filter(
          (r) =>
            r.recipientUserId === user.id ||
            (customer?.id && r.recipientCustomerId === customer.id)
        );
      }
    } else if (user.role === 'representative') {
      if (entity === 'sales_invoices' || entity === 'purchase_invoices' || entity === 'quotes') {
        list = list.filter((r) => (rep?.id && r.representativeId === rep.id) || r.createdByUserId === user.id);
      } else if (entity === 'customer_orders') {
        list = list.filter(
          (r) =>
            (rep?.id && (r.representativeId === rep.id || r.deliveryRepId === rep.id)) ||
            r.userId === user.id
        );
      } else if (entity === 'invoice_returns') {
        list = list.filter((r) => r.createdByUserId === user.id);
      } else if (entity === 'sales_return_requests' || entity === 'purchase_return_requests' || entity === 'rep_custody_return_requests') {
        list = list.filter((r) => (rep?.id && r.representativeId === rep.id) || r.requestedByUserId === user.id);
      } else if (entity === 'customers') {
        list = rep?.id ? list.filter((r) => r.assignedRepId === rep.id) : [];
      } else if (entity === 'representatives') {
        list = rep?.id ? list.filter((r) => r.id === rep.id) : [];
      } else if (entity === 'warehouses') {
        list = rep?.warehouseId ? list.filter((r) => r.id === rep.warehouseId) : [];
      } else if (entity === 'stock_movements') {
        list = rep?.warehouseId
          ? list.filter((r) => r.warehouseId === rep.warehouseId || r.targetWarehouseId === rep.warehouseId)
          : [];
      } else if (entity === 'stock_transfers') {
        list = list.filter(
          (r) =>
            (rep?.warehouseId && (r.sourceWarehouseId === rep.warehouseId || r.targetWarehouseId === rep.warehouseId)) ||
            r.createdByUserId === user.id
        );
      } else if (entity === 'sales_routes') {
        list = rep?.id ? list.filter((r) => r.representativeId === rep.id) : [];
      } else if (
        entity === 'rep_transfers' ||
        entity === 'rep_item_transfers' ||
        entity === 'rep_custody_operations' ||
        entity === 'rep_custody_expenses' ||
        entity === 'rep_custody_settlements' ||
        entity === 'rep_settlement_batches' ||
        entity === 'rep_custody_ledger'
      ) {
        list = rep?.id
          ? list.filter((r) => r.representativeId === rep.id || r.senderId === rep.id || r.receiverId === rep.id)
          : [];
      } else if (entity === 'notifications') {
        list = list.filter((r) => r.recipientUserId === user.id);
      } else if (entity === 'sync_conflicts') {
        list = list.filter((r) => r.userId === user.id);
      } else if (entity === 'sync_dispatch_batches') {
        list = list.filter((r) => r.senderUserId === user.id || r.recipientUserId === user.id);
      }
    } else if (user.role !== 'admin') {
      if (entity === 'notifications') {
        list = list.filter((r) => r.recipientUserId === user.id);
      } else if (entity === 'sync_conflicts') {
        list = list.filter((r) => r.userId === user.id);
      } else if (entity === 'sync_dispatch_batches') {
        list = list.filter((r) => r.senderUserId === user.id || r.recipientUserId === user.id);
      }
    }

    if (parsed.dateFrom) {
      list = list.filter((r) => String(r.date || r.createdAt || r.timestamp || '').slice(0, 10) >= parsed.dateFrom);
    }
    if (parsed.dateTo) {
      list = list.filter((r) => String(r.date || r.createdAt || r.timestamp || '').slice(0, 10) <= parsed.dateTo);
    }
    if (def.filterCols) {
      for (const queryParam of Object.keys(def.filterCols)) {
        const rawVal = req.query?.[queryParam];
        if (typeof rawVal === 'string' && rawVal.trim() && rawVal.trim() !== 'all') {
          list = list.filter((r) => String(r?.[queryParam] ?? '') === rawVal.trim());
        }
      }
    }
    if (parsed.search) {
      const q = parsed.search.toLowerCase();
      list = list.filter((r) => {
        try {
          return JSON.stringify(r).toLowerCase().includes(q);
        } catch {
          return false;
        }
      });
    }

    const mappedItems = list.map((item) => {
      if (entity === 'installments') {
        return mapInstallmentScheduleRow(item, false);
      }
      if (user.role === 'customer' && (entity === 'customer_orders' || entity === 'customer_item_orders')) {
        return sanitizeCustomerOrderForResponse(item);
      }
      if (user.role === 'customer' && entity === 'sales_invoices') {
        return redactCostFieldsDeep(sanitizeCustomerInvoiceForResponse(item));
      }
      const copy = { ...item };
      if (entity === 'users') {
        delete copy.passwordHash;
        delete copy.passwordAlgo;
      }
      if (entity === 'pairing_tokens') {
        delete copy.tokenHash;
      }
      return shouldRedact ? redactCostFieldsDeep(copy) : copy;
    });

    const sortFieldCamel = sortKey;
    const result = paginateArrayDeterministically({
      entity,
      rows: mappedItems,
      limit: parsed.limit,
      page: parsed.page,
      cursor: parsed.cursor,
      sortDir: parsed.sortDir,
      getSortValue: (r) => r?.[sortFieldCamel] ?? r?.date ?? r?.createdAt ?? r?.timestamp ?? '',
      getId: (r) => String(r?.id ?? r?.deviceId ?? ''),
    });

    return res.json(result);
  })
);

export default router;
 THEN substring(id from '-ITM-([0-9]+)
      quantity: { sql: 'quantity', numeric: true },
      unitPrice: { sql: 'unit_price', numeric: true },
      total: { sql: 'total', numeric: true },
    },
    searchCols: ['product_name', 'barcode', 'group_name', 'category_name', 'unit'],
    filterCols: {
      invoiceId: 'invoice_id',
      productId: 'product_id',
      categoryId: 'category_id',
      groupId: 'group_id',
    },
    jsonKey: '__invoice_items__',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'admin' || user.role === 'representative' || user.role === 'customer') return true;
      return hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canManagePurchases', 'canCreatePurchase', 'canViewReports', 'canManageTransfers']);
    },
    scopeSql: async ({ user, customer, rep, addParam }) => {
      if (user.role === 'customer') {
        if (!customer?.id) return '1 = 0';
        const cid = addParam(customer.id);
        return `invoice_id IN (SELECT inv.id FROM invoices inv WHERE inv.type = 'sales' AND inv.status = 'confirmed' AND inv.customer_id = ${cid})`;
      }
      if (user.role === 'representative') {
        const canPurchase = user.permissions?.canCreatePurchase === true || user.permissions?.canManagePurchases === true;
        const typeFilter = canPurchase ? `inv.type IN ('sales', 'purchase', 'quote')` : `inv.type IN ('sales', 'quote')`;
        if (!rep?.id) {
          const uid = addParam(user.id);
          return `invoice_id IN (SELECT inv.id FROM invoices inv WHERE ${typeFilter} AND inv.created_by_user_id = ${uid})`;
        }
        const p1 = addParam(rep.id);
        const p2 = addParam(user.id);
        return `invoice_id IN (SELECT inv.id FROM invoices inv WHERE ${typeFilter} AND (inv.representative_id = ${p1} OR inv.created_by_user_id = ${p2}))`;
      }
      if (user.role !== 'admin') {
        const canSales = hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canViewReports', 'canManageTransfers']);
        const canPurchase = hasAnyPerm(user, ['canManagePurchases', 'canCreatePurchase', 'canView', 'canViewReports']);
        if (!canSales && canPurchase) {
          return `invoice_id IN (SELECT inv.id FROM invoices inv WHERE inv.type = 'purchase')`;
        }
        if (canSales && !canPurchase) {
          return `invoice_id IN (SELECT inv.id FROM invoices inv WHERE inv.type IN ('sales', 'quote'))`;
        }
      }
      return '';
    },
    redactFor: (user) => user.role === 'representative' || user.role === 'customer',
  },

  stock_count_items: {
    table: 'stock_count_items',
    dateCol: null,
    idCol: 'id',
    defaultSort: 'id',
    sortCols: {
      id: { sql: 'id', numeric: false },
      productName: { sql: 'product_name', numeric: false },
      systemQty: { sql: 'system_qty', numeric: true },
      actualQty: { sql: 'actual_qty', numeric: true },
      varianceQty: { sql: 'variance_qty', numeric: true },
    },
    searchCols: ['product_name', 'product_code', 'product_barcode', 'unit', 'reason'],
    filterCols: {
      countId: 'count_id',
      varianceType: 'variance_type',
      productId: 'product_id',
    },
    jsonKey: '__stock_count_items__',
    mapRow: mapSimpleRow,
    authorize: ({ user }) =>
      user.role !== 'customer' &&
      hasAnyPerm(user, ['canManageInventory', 'canCreateStockCount', 'canApproveStockCount', 'canManageWarehouses']),
  },

  rep_custody_ledger: {
    table: 'rep_custody_ledger',
    dateCol: 'entry_date',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      entryDate: { sql: 'entry_date', numeric: false },
      entryNumber: { sql: 'entry_number', numeric: false },
      amount: { sql: 'amount', numeric: true },
    },
    searchCols: [
      'entry_number',
      'representative_name',
      'related_invoice_number',
      'related_customer_name',
      'related_transfer_number',
      'notes',
    ],
    filterCols: {
      representativeId: 'representative_id',
      custodyCashboxId: 'custody_cashbox_id',
      entryType: 'entry_type',
      direction: 'direction',
      status: 'status',
      relatedTransferId: 'related_transfer_id',
    },
    jsonKey: 'repCustodyLedger',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative' || user.role === 'admin') return true;
      return hasAnyPerm(user, [
        'canManageCashboxes',
        'canManageAccounts',
        'canManageReps',
        'canViewTreasuryReports',
        'canViewReports',
        'canViewRepCustody',
      ]);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.id) return '1 = 0';
        return `representative_id = ${addParam(rep.id)}`;
      }
      return '';
    },
  },

  sync_operation_logs: {
    table: 'sync_operation_logs',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      operationId: { sql: 'operation_id', numeric: false },
      status: { sql: 'status', numeric: false },
    },
    searchCols: ['operation_id', 'operation_type', 'entity_type', 'entity_id', 'status', 'device_id', 'user_id'],
    filterCols: {
      status: 'status',
      operationType: 'operation_type',
      entityType: 'entity_type',
      userId: 'user_id',
    },
    jsonKey: 'syncOperationLogs',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => user.role === 'admin',
  },
});

// ---------------------------------------------------------------------------
// List registered entities (metadata only)
// ---------------------------------------------------------------------------
router.get('/', (req, res) => {
  const user = req.auth.user;
  const available = Object.entries(ENTITY_REGISTRY)
    .filter(([, def]) => def.authorize({ user }))
    .map(([name]) => name);
  res.json({ ok: true, defaultPageSize: DEFAULT_PAGE_SIZE, entities: available });
});

// ---------------------------------------------------------------------------
// Unified Cursor-Paginated Endpoint: GET /api/records/:entity
// ---------------------------------------------------------------------------
router.get(
  '/:entity',
  asyncHandler(async (req, res) => {
    const entity = String(req.params.entity || '').trim();
    const def = ENTITY_REGISTRY[entity];
    if (!def) {
      return res.status(404).json({
        ok: false,
        code: 'UNKNOWN_ENTITY',
        error: 'نوع السجل المطلوب غير معروف',
      });
    }

    const user = req.auth.user;
    if (!def.authorize({ user })) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN',
        error: 'ليس لديك صلاحية عرض هذه السجلات',
      });
    }

    const customer =
      req.auth.customerProfile || (user.role === 'customer' ? await getCustomerByUserId(user.id) : null);
    const rep =
      req.auth.representativeProfile ||
      (user.role === 'representative' ? await getRepresentativeByUserId(user.id) : null);

    const parsed = parsePaginationQuery(req.query, { defaultLimit: DEFAULT_PAGE_SIZE });
    const sortKey = def.sortCols[parsed.sortBy] ? parsed.sortBy : def.defaultSort;
    const sortSpec = def.sortCols[sortKey] || Object.values(def.sortCols)[0];
    const shouldRedact = typeof def.redactFor === 'function' ? def.redactFor(user) : false;

    const usingPg = await isPgMode();

    // Explicit ownership checks when querying child details by parent document ID
    if (entity === 'rep_custody_ledger' && user.role === 'representative') {
      const requestedRepId = typeof req.query?.representativeId === 'string' ? req.query.representativeId.trim() : '';
      if (requestedRepId && requestedRepId !== 'all' && (!rep?.id || requestedRepId !== rep.id)) {
        return res.status(403).json({
          ok: false,
          code: 'FORBIDDEN_CROSS_REP',
          error: 'غير مصرح لك بعرض دفتر عهدة مندوب آخر',
        });
      }
    }

    if (entity === 'invoice_items' && typeof req.query?.invoiceId === 'string' && req.query.invoiceId.trim() && req.query.invoiceId.trim() !== 'all') {
      const targetInvoiceId = req.query.invoiceId.trim().slice(0, 128);
      if (user.role !== 'admin') {
        let invRow = null;
        if (usingPg) {
          const checkRes = await getPool().query(
            `SELECT id, type, status, customer_id, representative_id, created_by_user_id FROM invoices WHERE id = $1 LIMIT 1`,
            [targetInvoiceId]
          );
          invRow = checkRes.rows[0]
            ? {
                id: checkRes.rows[0].id,
                type: checkRes.rows[0].type,
                status: checkRes.rows[0].status,
                customerId: checkRes.rows[0].customer_id,
                representativeId: checkRes.rows[0].representative_id,
                createdByUserId: checkRes.rows[0].created_by_user_id,
              }
            : null;
        } else {
          const dbCheck = readJsonDatabase();
          invRow = (dbCheck?.invoices || []).find((i) => i.id === targetInvoiceId) || null;
        }
        if (invRow) {
          if (user.role === 'customer') {
            if (!customer?.id || invRow.type !== 'sales' || invRow.status !== 'confirmed' || invRow.customerId !== customer.id) {
              return res.status(403).json({
                ok: false,
                code: 'FORBIDDEN_INVOICE_DETAILS',
                error: 'غير مصرح لك بعرض بنود هذه الفاتورة',
              });
            }
          } else if (user.role === 'representative') {
            const canPurchase = user.permissions?.canCreatePurchase === true || user.permissions?.canManagePurchases === true;
            const allowedType = invRow.type === 'sales' || invRow.type === 'quote' || (canPurchase && invRow.type === 'purchase');
            const isOwn = (rep?.id && invRow.representativeId === rep.id) || invRow.createdByUserId === user.id;
            if (!allowedType || !isOwn) {
              return res.status(403).json({
                ok: false,
                code: 'FORBIDDEN_INVOICE_DETAILS',
                error: 'غير مصرح لك بعرض بنود هذه الفاتورة',
              });
            }
          } else {
            const canSales = hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canViewReports', 'canManageTransfers']);
            const canPurchase = hasAnyPerm(user, ['canManagePurchases', 'canCreatePurchase', 'canView', 'canViewReports']);
            if ((invRow.type === 'purchase' && !canPurchase) || (invRow.type !== 'purchase' && !canSales)) {
              return res.status(403).json({
                ok: false,
                code: 'FORBIDDEN_INVOICE_DETAILS',
                error: 'ليس لديك صلاحية عرض بنود هذا النوع من الفواتير',
              });
            }
          }
        }
      }
    }

    if (usingPg) {
      const pool = getPool();
      const params = [];
      const addParam = (val) => {
        params.push(val);
        return `$${params.length}`;
      };

      const whereClauses = [];
      if (def.baseWhere) whereClauses.push(`(${def.baseWhere})`);

      if (typeof def.scopeSql === 'function') {
        const scoped = await def.scopeSql({ user, customer, rep, addParam });
        if (scoped) whereClauses.push(`(${scoped})`);
      }

      // Allowlisted exact-match filters
      if (def.filterCols) {
        for (const [queryParam, colSql] of Object.entries(def.filterCols)) {
          const rawVal = req.query?.[queryParam];
          if (typeof rawVal === 'string' && rawVal.trim() && rawVal.trim() !== 'all') {
            whereClauses.push(`${colSql} = ${addParam(rawVal.trim().slice(0, 128))}`);
          }
        }
      }

      // Date range filters
      if (parsed.dateFrom && def.dateCol) {
        whereClauses.push(`${def.dateCol} >= ${addParam(parsed.dateFrom)}`);
      }
      if (parsed.dateTo && def.dateCol) {
        const toVal = def.dateCol === 'created_at' || def.dateCol === 'timestamp' || def.dateCol === 'paired_at'
          ? `${parsed.dateTo}T23:59:59.999Z`
          : parsed.dateTo;
        whereClauses.push(`${def.dateCol} <= ${addParam(toVal)}`);
      }

      // Full-database server-side search across allowlisted columns
      if (parsed.search && Array.isArray(def.searchCols) && def.searchCols.length > 0) {
        const pLike = addParam(`%${parsed.search.toLowerCase()}%`);
        const orParts = def.searchCols.map((col) => `LOWER(COALESCE(CAST(${col} AS TEXT), '')) LIKE ${pLike}`);
        whereClauses.push(`(${orParts.join(' OR ')})`);
      }

      const baseWhereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
      const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM ${def.table} ${baseWhereSql}`, params);
      const total = Number(countRes.rows[0]?.total || 0);

      // Apply keyset cursor predicate on a copy of params
      const dataParams = [...params];
      const dataWhereClauses = [...whereClauses];
      if (parsed.cursor) {
        const keyset = buildKeysetSqlPredicate({
          sortExpr: sortSpec.sql,
          idExpr: def.idCol,
          sortDir: parsed.sortDir,
          cursor: parsed.cursor,
          paramOffset: dataParams.length,
          isNumericSort: Boolean(sortSpec.numeric),
        });
        if (keyset.sql) {
          dataWhereClauses.push(keyset.sql);
          dataParams.push(...keyset.params);
        }
      }

      const dataWhereSql = dataWhereClauses.length > 0 ? `WHERE ${dataWhereClauses.join(' AND ')}` : '';
      const dirSql = parsed.sortDir === 'asc' ? 'ASC' : 'DESC';
      const limitPlusOneIdx = dataParams.length + 1;
      dataParams.push(parsed.limit + 1);

      let offsetSql = '';
      if (!parsed.cursor && parsed.page > 1) {
        const offsetIdx = dataParams.length + 1;
        dataParams.push((parsed.page - 1) * parsed.limit);
        offsetSql = ` OFFSET $${offsetIdx}`;
      }

      const sql = `SELECT * FROM ${def.table} ${dataWhereSql} ORDER BY ${sortSpec.sql} ${dirSql}, ${def.idCol} ${dirSql} LIMIT $${limitPlusOneIdx}${offsetSql}`;
      const rowsRes = await pool.query(sql, dataParams);
      const hasMore = rowsRes.rows.length > parsed.limit;
      const pageRows = hasMore ? rowsRes.rows.slice(0, parsed.limit) : rowsRes.rows;

      let items = pageRows.map((r) => {
        let mapped = def.mapRow(r);
        if (user.role === 'customer' && (entity === 'customer_orders' || entity === 'customer_item_orders')) {
          mapped = sanitizeCustomerOrderForResponse(mapped);
        } else if (user.role === 'customer' && entity === 'sales_invoices') {
          mapped = sanitizeCustomerInvoiceForResponse(mapped);
        }
        return shouldRedact ? redactCostFieldsDeep(mapped) : mapped;
      });

      if (entity === 'sales_invoices') {
        // Invoice headers are intentionally mapped without child rows above for paging;
        // hydrate the real persisted invoice_items here so customer-app invoices retain
        // product, quantity, unit and price details instead of appearing as totals only.
        items = await hydrateChildItemsBatch(
          pool,
          items,
          'invoice_items',
          'invoice_id',
          "CASE WHEN id ~ '-ITM-[0-9]+$' THEN substring(id from '-ITM-([0-9]+)$')::bigint ELSE NULL END, id"
        );
      } else if (entity === 'stock_counts') {
        items = await hydrateChildItemsBatch(pool, items, 'stock_count_items', 'count_id');
      } else if (entity === 'stock_transfers') {
        items = await hydrateChildItemsBatch(pool, items, 'stock_transfer_request_items', 'transfer_id');
      } else if (entity === 'rep_item_transfers') {
        items = await hydrateChildItemsBatch(pool, items, 'rep_item_transfer_items', 'transfer_id');
      } else if (entity === 'sales_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'sales_return_request_items', 'request_id');
      } else if (entity === 'purchase_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'purchase_return_request_items', 'request_id');
      } else if (entity === 'rep_custody_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'rep_custody_return_request_items', 'request_id');
      }

      // Child rows are hydrated after the initial header mapping; apply the same
      // recursive cost-field redaction to the completed invoice tree so customer
      // responses never receive purchase-cost metadata from invoice_items.
      if (shouldRedact) {
        items = items.map((item) => redactCostFieldsDeep(item));
      }

      const lastRaw = pageRows[pageRows.length - 1];
      const nextCursor =
        hasMore && lastRaw
          ? encodeCursor({
              v: normalizeCursorSortValue(lastRaw[sortSpec.sql]),
              id: lastRaw[def.idCol],
            })
          : null;

      return res.json(
        buildPaginatedResponse({
          entity,
          items,
          total,
          limit: parsed.limit,
          hasMore,
          nextCursor,
          page: parsed.page,
        })
      );
    }

    // Non-strict local JSON fallback (dev/tests without PostgreSQL)
    const db = readJsonDatabase();
    let list;
    if (def.jsonKey === '__audit_logs__') {
      list = readJsonAuditLogs();
    } else if (def.jsonKey === '__invoice_items__') {
      const allInvoices = Array.isArray(db?.invoices) ? db.invoices : [];
      const allowedInvoices = allInvoices.filter((inv) => {
        if (!inv) return false;
        if (user.role === 'admin') return true;
        if (user.role === 'customer') {
          return Boolean(customer?.id) && inv.type === 'sales' && inv.status === 'confirmed' && inv.customerId === customer.id;
        }
        if (user.role === 'representative') {
          const canPurchase = user.permissions?.canCreatePurchase === true || user.permissions?.canManagePurchases === true;
          const allowedType = inv.type === 'sales' || inv.type === 'quote' || (canPurchase && inv.type === 'purchase');
          const isOwn = (rep?.id && inv.representativeId === rep.id) || inv.createdByUserId === user.id;
          return allowedType && isOwn;
        }
        const canSales = hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canViewReports', 'canManageTransfers']);
        const canPurchase = hasAnyPerm(user, ['canManagePurchases', 'canCreatePurchase', 'canView', 'canViewReports']);
        return inv.type === 'purchase' ? canPurchase : canSales;
      });
      list = [];
      for (const inv of allowedInvoices) {
        for (const it of Array.isArray(inv.items) ? inv.items : []) {
          list.push({
            ...it,
            invoiceId: it.invoiceId || inv.id,
          });
        }
      }
    } else if (def.jsonKey === '__stock_count_items__') {
      const allCounts = Array.isArray(db?.stockCounts) ? db.stockCounts : [];
      list = [];
      for (const sc of allCounts) {
        for (const it of Array.isArray(sc?.items) ? sc.items : []) {
          list.push({
            ...it,
            countId: it.countId || sc.id,
          });
        }
      }
    } else {
      list = Array.isArray(db?.[def.jsonKey]) ? [...db[def.jsonKey]] : [];
    }

    if (typeof def.jsonFilter === 'function') {
      list = list.filter(def.jsonFilter);
    }

    // Strict RBAC scoping for JSON fallback (mirrors PostgreSQL scopeSql)
    if (user.role === 'customer') {
      if (entity === 'sales_invoices') {
        list = customer?.id
          ? list.filter((r) => r.customerId === customer.id && r.status === 'confirmed')
          : [];
      } else if (entity === 'customer_orders' || entity === 'installments' || entity === 'availability_requests') {
        list = customer?.id ? list.filter((r) => r.customerId === customer.id) : [];
      } else if (entity === 'invoice_returns') {
        list = customer?.id ? list.filter((r) => r.type === 'sales_return' && r.partyId === customer.id) : [];
      } else if (entity === 'products') {
        list = list.filter((r) => r.status !== 'inactive');
      } else if (entity === 'marketing_offers') {
        list = list.filter((r) => r.status === 'published' && r.isActive !== false);
      } else if (entity === 'marketing_collections' || entity === 'marketing_brands' || entity === 'marketing_section_brands') {
        list = list.filter((r) => r.isActive !== false);
      } else if (entity === 'marketing_banners') {
        const now = Date.now();
        list = list.filter((r) => r.isActive !== false && (!r.startsAt || new Date(r.startsAt).getTime() <= now) && (!r.endsAt || new Date(r.endsAt).getTime() >= now));
      } else if (entity === 'notifications') {
        list = list.filter(
          (r) =>
            r.recipientUserId === user.id ||
            (customer?.id && r.recipientCustomerId === customer.id)
        );
      }
    } else if (user.role === 'representative') {
      if (entity === 'sales_invoices' || entity === 'purchase_invoices' || entity === 'quotes') {
        list = list.filter((r) => (rep?.id && r.representativeId === rep.id) || r.createdByUserId === user.id);
      } else if (entity === 'customer_orders') {
        list = list.filter(
          (r) =>
            (rep?.id && (r.representativeId === rep.id || r.deliveryRepId === rep.id)) ||
            r.userId === user.id
        );
      } else if (entity === 'invoice_returns') {
        list = list.filter((r) => r.createdByUserId === user.id);
      } else if (entity === 'sales_return_requests' || entity === 'purchase_return_requests' || entity === 'rep_custody_return_requests') {
        list = list.filter((r) => (rep?.id && r.representativeId === rep.id) || r.requestedByUserId === user.id);
      } else if (entity === 'customers') {
        list = rep?.id ? list.filter((r) => r.assignedRepId === rep.id) : [];
      } else if (entity === 'representatives') {
        list = rep?.id ? list.filter((r) => r.id === rep.id) : [];
      } else if (entity === 'warehouses') {
        list = rep?.warehouseId ? list.filter((r) => r.id === rep.warehouseId) : [];
      } else if (entity === 'stock_movements') {
        list = rep?.warehouseId
          ? list.filter((r) => r.warehouseId === rep.warehouseId || r.targetWarehouseId === rep.warehouseId)
          : [];
      } else if (entity === 'stock_transfers') {
        list = list.filter(
          (r) =>
            (rep?.warehouseId && (r.sourceWarehouseId === rep.warehouseId || r.targetWarehouseId === rep.warehouseId)) ||
            r.createdByUserId === user.id
        );
      } else if (entity === 'sales_routes') {
        list = rep?.id ? list.filter((r) => r.representativeId === rep.id) : [];
      } else if (
        entity === 'rep_transfers' ||
        entity === 'rep_item_transfers' ||
        entity === 'rep_custody_operations' ||
        entity === 'rep_custody_expenses' ||
        entity === 'rep_custody_settlements' ||
        entity === 'rep_settlement_batches' ||
        entity === 'rep_custody_ledger'
      ) {
        list = rep?.id
          ? list.filter((r) => r.representativeId === rep.id || r.senderId === rep.id || r.receiverId === rep.id)
          : [];
      } else if (entity === 'notifications') {
        list = list.filter((r) => r.recipientUserId === user.id);
      } else if (entity === 'sync_conflicts') {
        list = list.filter((r) => r.userId === user.id);
      } else if (entity === 'sync_dispatch_batches') {
        list = list.filter((r) => r.senderUserId === user.id || r.recipientUserId === user.id);
      }
    } else if (user.role !== 'admin') {
      if (entity === 'notifications') {
        list = list.filter((r) => r.recipientUserId === user.id);
      } else if (entity === 'sync_conflicts') {
        list = list.filter((r) => r.userId === user.id);
      } else if (entity === 'sync_dispatch_batches') {
        list = list.filter((r) => r.senderUserId === user.id || r.recipientUserId === user.id);
      }
    }

    if (parsed.dateFrom) {
      list = list.filter((r) => String(r.date || r.createdAt || r.timestamp || '').slice(0, 10) >= parsed.dateFrom);
    }
    if (parsed.dateTo) {
      list = list.filter((r) => String(r.date || r.createdAt || r.timestamp || '').slice(0, 10) <= parsed.dateTo);
    }
    if (def.filterCols) {
      for (const queryParam of Object.keys(def.filterCols)) {
        const rawVal = req.query?.[queryParam];
        if (typeof rawVal === 'string' && rawVal.trim() && rawVal.trim() !== 'all') {
          list = list.filter((r) => String(r?.[queryParam] ?? '') === rawVal.trim());
        }
      }
    }
    if (parsed.search) {
      const q = parsed.search.toLowerCase();
      list = list.filter((r) => {
        try {
          return JSON.stringify(r).toLowerCase().includes(q);
        } catch {
          return false;
        }
      });
    }

    const mappedItems = list.map((item) => {
      if (entity === 'installments') {
        return mapInstallmentScheduleRow(item, false);
      }
      if (user.role === 'customer' && (entity === 'customer_orders' || entity === 'customer_item_orders')) {
        return sanitizeCustomerOrderForResponse(item);
      }
      if (user.role === 'customer' && entity === 'sales_invoices') {
        return redactCostFieldsDeep(sanitizeCustomerInvoiceForResponse(item));
      }
      const copy = { ...item };
      if (entity === 'users') {
        delete copy.passwordHash;
        delete copy.passwordAlgo;
      }
      if (entity === 'pairing_tokens') {
        delete copy.tokenHash;
      }
      return shouldRedact ? redactCostFieldsDeep(copy) : copy;
    });

    const sortFieldCamel = sortKey;
    const result = paginateArrayDeterministically({
      entity,
      rows: mappedItems,
      limit: parsed.limit,
      page: parsed.page,
      cursor: parsed.cursor,
      sortDir: parsed.sortDir,
      getSortValue: (r) => r?.[sortFieldCamel] ?? r?.date ?? r?.createdAt ?? r?.timestamp ?? '',
      getId: (r) => String(r?.id ?? r?.deviceId ?? ''),
    });

    return res.json(result);
  })
);

export default router;
 THEN substring(id from '-ITM-([0-9]+)
      } else if (entity === 'stock_counts') {
        items = await hydrateChildItemsBatch(pool, items, 'stock_count_items', 'count_id');
      } else if (entity === 'stock_transfers') {
        items = await hydrateChildItemsBatch(pool, items, 'stock_transfer_request_items', 'transfer_id');
      } else if (entity === 'rep_item_transfers') {
        items = await hydrateChildItemsBatch(pool, items, 'rep_item_transfer_items', 'transfer_id');
      } else if (entity === 'sales_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'sales_return_request_items', 'request_id');
      } else if (entity === 'purchase_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'purchase_return_request_items', 'request_id');
      } else if (entity === 'rep_custody_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'rep_custody_return_request_items', 'request_id');
      }

      // Child rows are hydrated after the initial header mapping; apply the same
      // recursive cost-field redaction to the completed invoice tree so customer
      // responses never receive purchase-cost metadata from invoice_items.
      if (shouldRedact) {
        items = items.map((item) => redactCostFieldsDeep(item));
      }

      const lastRaw = pageRows[pageRows.length - 1];
      const nextCursor =
        hasMore && lastRaw
          ? encodeCursor({
              v: normalizeCursorSortValue(lastRaw[sortSpec.sql]),
              id: lastRaw[def.idCol],
            })
          : null;

      return res.json(
        buildPaginatedResponse({
          entity,
          items,
          total,
          limit: parsed.limit,
          hasMore,
          nextCursor,
          page: parsed.page,
        })
      );
    }

    // Non-strict local JSON fallback (dev/tests without PostgreSQL)
    const db = readJsonDatabase();
    let list;
    if (def.jsonKey === '__audit_logs__') {
      list = readJsonAuditLogs();
    } else if (def.jsonKey === '__invoice_items__') {
      const allInvoices = Array.isArray(db?.invoices) ? db.invoices : [];
      const allowedInvoices = allInvoices.filter((inv) => {
        if (!inv) return false;
        if (user.role === 'admin') return true;
        if (user.role === 'customer') {
          return Boolean(customer?.id) && inv.type === 'sales' && inv.status === 'confirmed' && inv.customerId === customer.id;
        }
        if (user.role === 'representative') {
          const canPurchase = user.permissions?.canCreatePurchase === true || user.permissions?.canManagePurchases === true;
          const allowedType = inv.type === 'sales' || inv.type === 'quote' || (canPurchase && inv.type === 'purchase');
          const isOwn = (rep?.id && inv.representativeId === rep.id) || inv.createdByUserId === user.id;
          return allowedType && isOwn;
        }
        const canSales = hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canViewReports', 'canManageTransfers']);
        const canPurchase = hasAnyPerm(user, ['canManagePurchases', 'canCreatePurchase', 'canView', 'canViewReports']);
        return inv.type === 'purchase' ? canPurchase : canSales;
      });
      list = [];
      for (const inv of allowedInvoices) {
        for (const it of Array.isArray(inv.items) ? inv.items : []) {
          list.push({
            ...it,
            invoiceId: it.invoiceId || inv.id,
          });
        }
      }
    } else if (def.jsonKey === '__stock_count_items__') {
      const allCounts = Array.isArray(db?.stockCounts) ? db.stockCounts : [];
      list = [];
      for (const sc of allCounts) {
        for (const it of Array.isArray(sc?.items) ? sc.items : []) {
          list.push({
            ...it,
            countId: it.countId || sc.id,
          });
        }
      }
    } else {
      list = Array.isArray(db?.[def.jsonKey]) ? [...db[def.jsonKey]] : [];
    }

    if (typeof def.jsonFilter === 'function') {
      list = list.filter(def.jsonFilter);
    }

    // Strict RBAC scoping for JSON fallback (mirrors PostgreSQL scopeSql)
    if (user.role === 'customer') {
      if (entity === 'sales_invoices') {
        list = customer?.id
          ? list.filter((r) => r.customerId === customer.id && r.status === 'confirmed')
          : [];
      } else if (entity === 'customer_orders' || entity === 'installments' || entity === 'availability_requests') {
        list = customer?.id ? list.filter((r) => r.customerId === customer.id) : [];
      } else if (entity === 'invoice_returns') {
        list = customer?.id ? list.filter((r) => r.type === 'sales_return' && r.partyId === customer.id) : [];
      } else if (entity === 'products') {
        list = list.filter((r) => r.status !== 'inactive');
      } else if (entity === 'marketing_offers') {
        list = list.filter((r) => r.status === 'published' && r.isActive !== false);
      } else if (entity === 'marketing_collections' || entity === 'marketing_brands' || entity === 'marketing_section_brands') {
        list = list.filter((r) => r.isActive !== false);
      } else if (entity === 'marketing_banners') {
        const now = Date.now();
        list = list.filter((r) => r.isActive !== false && (!r.startsAt || new Date(r.startsAt).getTime() <= now) && (!r.endsAt || new Date(r.endsAt).getTime() >= now));
      } else if (entity === 'notifications') {
        list = list.filter(
          (r) =>
            r.recipientUserId === user.id ||
            (customer?.id && r.recipientCustomerId === customer.id)
        );
      }
    } else if (user.role === 'representative') {
      if (entity === 'sales_invoices' || entity === 'purchase_invoices' || entity === 'quotes') {
        list = list.filter((r) => (rep?.id && r.representativeId === rep.id) || r.createdByUserId === user.id);
      } else if (entity === 'customer_orders') {
        list = list.filter(
          (r) =>
            (rep?.id && (r.representativeId === rep.id || r.deliveryRepId === rep.id)) ||
            r.userId === user.id
        );
      } else if (entity === 'invoice_returns') {
        list = list.filter((r) => r.createdByUserId === user.id);
      } else if (entity === 'sales_return_requests' || entity === 'purchase_return_requests' || entity === 'rep_custody_return_requests') {
        list = list.filter((r) => (rep?.id && r.representativeId === rep.id) || r.requestedByUserId === user.id);
      } else if (entity === 'customers') {
        list = rep?.id ? list.filter((r) => r.assignedRepId === rep.id) : [];
      } else if (entity === 'representatives') {
        list = rep?.id ? list.filter((r) => r.id === rep.id) : [];
      } else if (entity === 'warehouses') {
        list = rep?.warehouseId ? list.filter((r) => r.id === rep.warehouseId) : [];
      } else if (entity === 'stock_movements') {
        list = rep?.warehouseId
          ? list.filter((r) => r.warehouseId === rep.warehouseId || r.targetWarehouseId === rep.warehouseId)
          : [];
      } else if (entity === 'stock_transfers') {
        list = list.filter(
          (r) =>
            (rep?.warehouseId && (r.sourceWarehouseId === rep.warehouseId || r.targetWarehouseId === rep.warehouseId)) ||
            r.createdByUserId === user.id
        );
      } else if (entity === 'sales_routes') {
        list = rep?.id ? list.filter((r) => r.representativeId === rep.id) : [];
      } else if (
        entity === 'rep_transfers' ||
        entity === 'rep_item_transfers' ||
        entity === 'rep_custody_operations' ||
        entity === 'rep_custody_expenses' ||
        entity === 'rep_custody_settlements' ||
        entity === 'rep_settlement_batches' ||
        entity === 'rep_custody_ledger'
      ) {
        list = rep?.id
          ? list.filter((r) => r.representativeId === rep.id || r.senderId === rep.id || r.receiverId === rep.id)
          : [];
      } else if (entity === 'notifications') {
        list = list.filter((r) => r.recipientUserId === user.id);
      } else if (entity === 'sync_conflicts') {
        list = list.filter((r) => r.userId === user.id);
      } else if (entity === 'sync_dispatch_batches') {
        list = list.filter((r) => r.senderUserId === user.id || r.recipientUserId === user.id);
      }
    } else if (user.role !== 'admin') {
      if (entity === 'notifications') {
        list = list.filter((r) => r.recipientUserId === user.id);
      } else if (entity === 'sync_conflicts') {
        list = list.filter((r) => r.userId === user.id);
      } else if (entity === 'sync_dispatch_batches') {
        list = list.filter((r) => r.senderUserId === user.id || r.recipientUserId === user.id);
      }
    }

    if (parsed.dateFrom) {
      list = list.filter((r) => String(r.date || r.createdAt || r.timestamp || '').slice(0, 10) >= parsed.dateFrom);
    }
    if (parsed.dateTo) {
      list = list.filter((r) => String(r.date || r.createdAt || r.timestamp || '').slice(0, 10) <= parsed.dateTo);
    }
    if (def.filterCols) {
      for (const queryParam of Object.keys(def.filterCols)) {
        const rawVal = req.query?.[queryParam];
        if (typeof rawVal === 'string' && rawVal.trim() && rawVal.trim() !== 'all') {
          list = list.filter((r) => String(r?.[queryParam] ?? '') === rawVal.trim());
        }
      }
    }
    if (parsed.search) {
      const q = parsed.search.toLowerCase();
      list = list.filter((r) => {
        try {
          return JSON.stringify(r).toLowerCase().includes(q);
        } catch {
          return false;
        }
      });
    }

    const mappedItems = list.map((item) => {
      if (entity === 'installments') {
        return mapInstallmentScheduleRow(item, false);
      }
      if (user.role === 'customer' && (entity === 'customer_orders' || entity === 'customer_item_orders')) {
        return sanitizeCustomerOrderForResponse(item);
      }
      if (user.role === 'customer' && entity === 'sales_invoices') {
        return redactCostFieldsDeep(sanitizeCustomerInvoiceForResponse(item));
      }
      const copy = { ...item };
      if (entity === 'users') {
        delete copy.passwordHash;
        delete copy.passwordAlgo;
      }
      if (entity === 'pairing_tokens') {
        delete copy.tokenHash;
      }
      return shouldRedact ? redactCostFieldsDeep(copy) : copy;
    });

    const sortFieldCamel = sortKey;
    const result = paginateArrayDeterministically({
      entity,
      rows: mappedItems,
      limit: parsed.limit,
      page: parsed.page,
      cursor: parsed.cursor,
      sortDir: parsed.sortDir,
      getSortValue: (r) => r?.[sortFieldCamel] ?? r?.date ?? r?.createdAt ?? r?.timestamp ?? '',
      getId: (r) => String(r?.id ?? r?.deviceId ?? ''),
    });

    return res.json(result);
  })
);

export default router;
)::bigint ELSE NULL END, id"
        );
      } else if (entity === 'stock_counts') {
        items = await hydrateChildItemsBatch(pool, items, 'stock_count_items', 'count_id');
      } else if (entity === 'stock_transfers') {
        items = await hydrateChildItemsBatch(pool, items, 'stock_transfer_request_items', 'transfer_id');
      } else if (entity === 'rep_item_transfers') {
        items = await hydrateChildItemsBatch(pool, items, 'rep_item_transfer_items', 'transfer_id');
      } else if (entity === 'sales_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'sales_return_request_items', 'request_id');
      } else if (entity === 'purchase_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'purchase_return_request_items', 'request_id');
      } else if (entity === 'rep_custody_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'rep_custody_return_request_items', 'request_id');
      }

      // Child rows are hydrated after the initial header mapping; apply the same
      // recursive cost-field redaction to the completed invoice tree so customer
      // responses never receive purchase-cost metadata from invoice_items.
      if (shouldRedact) {
        items = items.map((item) => redactCostFieldsDeep(item));
      }

      const lastRaw = pageRows[pageRows.length - 1];
      const nextCursor =
        hasMore && lastRaw
          ? encodeCursor({
              v: normalizeCursorSortValue(lastRaw[sortSpec.sql]),
              id: lastRaw[def.idCol],
            })
          : null;

      return res.json(
        buildPaginatedResponse({
          entity,
          items,
          total,
          limit: parsed.limit,
          hasMore,
          nextCursor,
          page: parsed.page,
        })
      );
    }

    // Non-strict local JSON fallback (dev/tests without PostgreSQL)
    const db = readJsonDatabase();
    let list;
    if (def.jsonKey === '__audit_logs__') {
      list = readJsonAuditLogs();
    } else if (def.jsonKey === '__invoice_items__') {
      const allInvoices = Array.isArray(db?.invoices) ? db.invoices : [];
      const allowedInvoices = allInvoices.filter((inv) => {
        if (!inv) return false;
        if (user.role === 'admin') return true;
        if (user.role === 'customer') {
          return Boolean(customer?.id) && inv.type === 'sales' && inv.status === 'confirmed' && inv.customerId === customer.id;
        }
        if (user.role === 'representative') {
          const canPurchase = user.permissions?.canCreatePurchase === true || user.permissions?.canManagePurchases === true;
          const allowedType = inv.type === 'sales' || inv.type === 'quote' || (canPurchase && inv.type === 'purchase');
          const isOwn = (rep?.id && inv.representativeId === rep.id) || inv.createdByUserId === user.id;
          return allowedType && isOwn;
        }
        const canSales = hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canViewReports', 'canManageTransfers']);
        const canPurchase = hasAnyPerm(user, ['canManagePurchases', 'canCreatePurchase', 'canView', 'canViewReports']);
        return inv.type === 'purchase' ? canPurchase : canSales;
      });
      list = [];
      for (const inv of allowedInvoices) {
        for (const it of Array.isArray(inv.items) ? inv.items : []) {
          list.push({
            ...it,
            invoiceId: it.invoiceId || inv.id,
          });
        }
      }
    } else if (def.jsonKey === '__stock_count_items__') {
      const allCounts = Array.isArray(db?.stockCounts) ? db.stockCounts : [];
      list = [];
      for (const sc of allCounts) {
        for (const it of Array.isArray(sc?.items) ? sc.items : []) {
          list.push({
            ...it,
            countId: it.countId || sc.id,
          });
        }
      }
    } else {
      list = Array.isArray(db?.[def.jsonKey]) ? [...db[def.jsonKey]] : [];
    }

    if (typeof def.jsonFilter === 'function') {
      list = list.filter(def.jsonFilter);
    }

    // Strict RBAC scoping for JSON fallback (mirrors PostgreSQL scopeSql)
    if (user.role === 'customer') {
      if (entity === 'sales_invoices') {
        list = customer?.id
          ? list.filter((r) => r.customerId === customer.id && r.status === 'confirmed')
          : [];
      } else if (entity === 'customer_orders' || entity === 'installments' || entity === 'availability_requests') {
        list = customer?.id ? list.filter((r) => r.customerId === customer.id) : [];
      } else if (entity === 'invoice_returns') {
        list = customer?.id ? list.filter((r) => r.type === 'sales_return' && r.partyId === customer.id) : [];
      } else if (entity === 'products') {
        list = list.filter((r) => r.status !== 'inactive');
      } else if (entity === 'marketing_offers') {
        list = list.filter((r) => r.status === 'published' && r.isActive !== false);
      } else if (entity === 'marketing_collections' || entity === 'marketing_brands' || entity === 'marketing_section_brands') {
        list = list.filter((r) => r.isActive !== false);
      } else if (entity === 'marketing_banners') {
        const now = Date.now();
        list = list.filter((r) => r.isActive !== false && (!r.startsAt || new Date(r.startsAt).getTime() <= now) && (!r.endsAt || new Date(r.endsAt).getTime() >= now));
      } else if (entity === 'notifications') {
        list = list.filter(
          (r) =>
            r.recipientUserId === user.id ||
            (customer?.id && r.recipientCustomerId === customer.id)
        );
      }
    } else if (user.role === 'representative') {
      if (entity === 'sales_invoices' || entity === 'purchase_invoices' || entity === 'quotes') {
        list = list.filter((r) => (rep?.id && r.representativeId === rep.id) || r.createdByUserId === user.id);
      } else if (entity === 'customer_orders') {
        list = list.filter(
          (r) =>
            (rep?.id && (r.representativeId === rep.id || r.deliveryRepId === rep.id)) ||
            r.userId === user.id
        );
      } else if (entity === 'invoice_returns') {
        list = list.filter((r) => r.createdByUserId === user.id);
      } else if (entity === 'sales_return_requests' || entity === 'purchase_return_requests' || entity === 'rep_custody_return_requests') {
        list = list.filter((r) => (rep?.id && r.representativeId === rep.id) || r.requestedByUserId === user.id);
      } else if (entity === 'customers') {
        list = rep?.id ? list.filter((r) => r.assignedRepId === rep.id) : [];
      } else if (entity === 'representatives') {
        list = rep?.id ? list.filter((r) => r.id === rep.id) : [];
      } else if (entity === 'warehouses') {
        list = rep?.warehouseId ? list.filter((r) => r.id === rep.warehouseId) : [];
      } else if (entity === 'stock_movements') {
        list = rep?.warehouseId
          ? list.filter((r) => r.warehouseId === rep.warehouseId || r.targetWarehouseId === rep.warehouseId)
          : [];
      } else if (entity === 'stock_transfers') {
        list = list.filter(
          (r) =>
            (rep?.warehouseId && (r.sourceWarehouseId === rep.warehouseId || r.targetWarehouseId === rep.warehouseId)) ||
            r.createdByUserId === user.id
        );
      } else if (entity === 'sales_routes') {
        list = rep?.id ? list.filter((r) => r.representativeId === rep.id) : [];
      } else if (
        entity === 'rep_transfers' ||
        entity === 'rep_item_transfers' ||
        entity === 'rep_custody_operations' ||
        entity === 'rep_custody_expenses' ||
        entity === 'rep_custody_settlements' ||
        entity === 'rep_settlement_batches' ||
        entity === 'rep_custody_ledger'
      ) {
        list = rep?.id
          ? list.filter((r) => r.representativeId === rep.id || r.senderId === rep.id || r.receiverId === rep.id)
          : [];
      } else if (entity === 'notifications') {
        list = list.filter((r) => r.recipientUserId === user.id);
      } else if (entity === 'sync_conflicts') {
        list = list.filter((r) => r.userId === user.id);
      } else if (entity === 'sync_dispatch_batches') {
        list = list.filter((r) => r.senderUserId === user.id || r.recipientUserId === user.id);
      }
    } else if (user.role !== 'admin') {
      if (entity === 'notifications') {
        list = list.filter((r) => r.recipientUserId === user.id);
      } else if (entity === 'sync_conflicts') {
        list = list.filter((r) => r.userId === user.id);
      } else if (entity === 'sync_dispatch_batches') {
        list = list.filter((r) => r.senderUserId === user.id || r.recipientUserId === user.id);
      }
    }

    if (parsed.dateFrom) {
      list = list.filter((r) => String(r.date || r.createdAt || r.timestamp || '').slice(0, 10) >= parsed.dateFrom);
    }
    if (parsed.dateTo) {
      list = list.filter((r) => String(r.date || r.createdAt || r.timestamp || '').slice(0, 10) <= parsed.dateTo);
    }
    if (def.filterCols) {
      for (const queryParam of Object.keys(def.filterCols)) {
        const rawVal = req.query?.[queryParam];
        if (typeof rawVal === 'string' && rawVal.trim() && rawVal.trim() !== 'all') {
          list = list.filter((r) => String(r?.[queryParam] ?? '') === rawVal.trim());
        }
      }
    }
    if (parsed.search) {
      const q = parsed.search.toLowerCase();
      list = list.filter((r) => {
        try {
          return JSON.stringify(r).toLowerCase().includes(q);
        } catch {
          return false;
        }
      });
    }

    const mappedItems = list.map((item) => {
      if (entity === 'installments') {
        return mapInstallmentScheduleRow(item, false);
      }
      if (user.role === 'customer' && (entity === 'customer_orders' || entity === 'customer_item_orders')) {
        return sanitizeCustomerOrderForResponse(item);
      }
      if (user.role === 'customer' && entity === 'sales_invoices') {
        return redactCostFieldsDeep(sanitizeCustomerInvoiceForResponse(item));
      }
      const copy = { ...item };
      if (entity === 'users') {
        delete copy.passwordHash;
        delete copy.passwordAlgo;
      }
      if (entity === 'pairing_tokens') {
        delete copy.tokenHash;
      }
      return shouldRedact ? redactCostFieldsDeep(copy) : copy;
    });

    const sortFieldCamel = sortKey;
    const result = paginateArrayDeterministically({
      entity,
      rows: mappedItems,
      limit: parsed.limit,
      page: parsed.page,
      cursor: parsed.cursor,
      sortDir: parsed.sortDir,
      getSortValue: (r) => r?.[sortFieldCamel] ?? r?.date ?? r?.createdAt ?? r?.timestamp ?? '',
      getId: (r) => String(r?.id ?? r?.deviceId ?? ''),
    });

    return res.json(result);
  })
);

export default router;
)::bigint ELSE NULL END", numeric: true },
      productName: { sql: 'product_name', numeric: false },
      quantity: { sql: 'quantity', numeric: true },
      unitPrice: { sql: 'unit_price', numeric: true },
      total: { sql: 'total', numeric: true },
    },
    searchCols: ['product_name', 'barcode', 'group_name', 'category_name', 'unit'],
    filterCols: {
      invoiceId: 'invoice_id',
      productId: 'product_id',
      categoryId: 'category_id',
      groupId: 'group_id',
    },
    jsonKey: '__invoice_items__',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'admin' || user.role === 'representative' || user.role === 'customer') return true;
      return hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canManagePurchases', 'canCreatePurchase', 'canViewReports', 'canManageTransfers']);
    },
    scopeSql: async ({ user, customer, rep, addParam }) => {
      if (user.role === 'customer') {
        if (!customer?.id) return '1 = 0';
        const cid = addParam(customer.id);
        return `invoice_id IN (SELECT inv.id FROM invoices inv WHERE inv.type = 'sales' AND inv.status = 'confirmed' AND inv.customer_id = ${cid})`;
      }
      if (user.role === 'representative') {
        const canPurchase = user.permissions?.canCreatePurchase === true || user.permissions?.canManagePurchases === true;
        const typeFilter = canPurchase ? `inv.type IN ('sales', 'purchase', 'quote')` : `inv.type IN ('sales', 'quote')`;
        if (!rep?.id) {
          const uid = addParam(user.id);
          return `invoice_id IN (SELECT inv.id FROM invoices inv WHERE ${typeFilter} AND inv.created_by_user_id = ${uid})`;
        }
        const p1 = addParam(rep.id);
        const p2 = addParam(user.id);
        return `invoice_id IN (SELECT inv.id FROM invoices inv WHERE ${typeFilter} AND (inv.representative_id = ${p1} OR inv.created_by_user_id = ${p2}))`;
      }
      if (user.role !== 'admin') {
        const canSales = hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canViewReports', 'canManageTransfers']);
        const canPurchase = hasAnyPerm(user, ['canManagePurchases', 'canCreatePurchase', 'canView', 'canViewReports']);
        if (!canSales && canPurchase) {
          return `invoice_id IN (SELECT inv.id FROM invoices inv WHERE inv.type = 'purchase')`;
        }
        if (canSales && !canPurchase) {
          return `invoice_id IN (SELECT inv.id FROM invoices inv WHERE inv.type IN ('sales', 'quote'))`;
        }
      }
      return '';
    },
    redactFor: (user) => user.role === 'representative' || user.role === 'customer',
  },

  stock_count_items: {
    table: 'stock_count_items',
    dateCol: null,
    idCol: 'id',
    defaultSort: 'id',
    sortCols: {
      id: { sql: 'id', numeric: false },
      productName: { sql: 'product_name', numeric: false },
      systemQty: { sql: 'system_qty', numeric: true },
      actualQty: { sql: 'actual_qty', numeric: true },
      varianceQty: { sql: 'variance_qty', numeric: true },
    },
    searchCols: ['product_name', 'product_code', 'product_barcode', 'unit', 'reason'],
    filterCols: {
      countId: 'count_id',
      varianceType: 'variance_type',
      productId: 'product_id',
    },
    jsonKey: '__stock_count_items__',
    mapRow: mapSimpleRow,
    authorize: ({ user }) =>
      user.role !== 'customer' &&
      hasAnyPerm(user, ['canManageInventory', 'canCreateStockCount', 'canApproveStockCount', 'canManageWarehouses']),
  },

  rep_custody_ledger: {
    table: 'rep_custody_ledger',
    dateCol: 'entry_date',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      entryDate: { sql: 'entry_date', numeric: false },
      entryNumber: { sql: 'entry_number', numeric: false },
      amount: { sql: 'amount', numeric: true },
    },
    searchCols: [
      'entry_number',
      'representative_name',
      'related_invoice_number',
      'related_customer_name',
      'related_transfer_number',
      'notes',
    ],
    filterCols: {
      representativeId: 'representative_id',
      custodyCashboxId: 'custody_cashbox_id',
      entryType: 'entry_type',
      direction: 'direction',
      status: 'status',
      relatedTransferId: 'related_transfer_id',
    },
    jsonKey: 'repCustodyLedger',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => {
      if (user.role === 'customer') return false;
      if (user.role === 'representative' || user.role === 'admin') return true;
      return hasAnyPerm(user, [
        'canManageCashboxes',
        'canManageAccounts',
        'canManageReps',
        'canViewTreasuryReports',
        'canViewReports',
        'canViewRepCustody',
      ]);
    },
    scopeSql: async ({ user, rep, addParam }) => {
      if (user.role === 'representative') {
        if (!rep?.id) return '1 = 0';
        return `representative_id = ${addParam(rep.id)}`;
      }
      return '';
    },
  },

  sync_operation_logs: {
    table: 'sync_operation_logs',
    dateCol: 'created_at',
    idCol: 'id',
    defaultSort: 'createdAt',
    sortCols: {
      createdAt: { sql: 'created_at', numeric: false },
      operationId: { sql: 'operation_id', numeric: false },
      status: { sql: 'status', numeric: false },
    },
    searchCols: ['operation_id', 'operation_type', 'entity_type', 'entity_id', 'status', 'device_id', 'user_id'],
    filterCols: {
      status: 'status',
      operationType: 'operation_type',
      entityType: 'entity_type',
      userId: 'user_id',
    },
    jsonKey: 'syncOperationLogs',
    mapRow: mapSimpleRow,
    authorize: ({ user }) => user.role === 'admin',
  },
});

// ---------------------------------------------------------------------------
// List registered entities (metadata only)
// ---------------------------------------------------------------------------
router.get('/', (req, res) => {
  const user = req.auth.user;
  const available = Object.entries(ENTITY_REGISTRY)
    .filter(([, def]) => def.authorize({ user }))
    .map(([name]) => name);
  res.json({ ok: true, defaultPageSize: DEFAULT_PAGE_SIZE, entities: available });
});

// ---------------------------------------------------------------------------
// Unified Cursor-Paginated Endpoint: GET /api/records/:entity
// ---------------------------------------------------------------------------
router.get(
  '/:entity',
  asyncHandler(async (req, res) => {
    const entity = String(req.params.entity || '').trim();
    const def = ENTITY_REGISTRY[entity];
    if (!def) {
      return res.status(404).json({
        ok: false,
        code: 'UNKNOWN_ENTITY',
        error: 'نوع السجل المطلوب غير معروف',
      });
    }

    const user = req.auth.user;
    if (!def.authorize({ user })) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN',
        error: 'ليس لديك صلاحية عرض هذه السجلات',
      });
    }

    const customer =
      req.auth.customerProfile || (user.role === 'customer' ? await getCustomerByUserId(user.id) : null);
    const rep =
      req.auth.representativeProfile ||
      (user.role === 'representative' ? await getRepresentativeByUserId(user.id) : null);

    const parsed = parsePaginationQuery(req.query, { defaultLimit: DEFAULT_PAGE_SIZE });
    const sortKey = def.sortCols[parsed.sortBy] ? parsed.sortBy : def.defaultSort;
    const sortSpec = def.sortCols[sortKey] || Object.values(def.sortCols)[0];
    const shouldRedact = typeof def.redactFor === 'function' ? def.redactFor(user) : false;

    const usingPg = await isPgMode();

    // Explicit ownership checks when querying child details by parent document ID
    if (entity === 'rep_custody_ledger' && user.role === 'representative') {
      const requestedRepId = typeof req.query?.representativeId === 'string' ? req.query.representativeId.trim() : '';
      if (requestedRepId && requestedRepId !== 'all' && (!rep?.id || requestedRepId !== rep.id)) {
        return res.status(403).json({
          ok: false,
          code: 'FORBIDDEN_CROSS_REP',
          error: 'غير مصرح لك بعرض دفتر عهدة مندوب آخر',
        });
      }
    }

    if (entity === 'invoice_items' && typeof req.query?.invoiceId === 'string' && req.query.invoiceId.trim() && req.query.invoiceId.trim() !== 'all') {
      const targetInvoiceId = req.query.invoiceId.trim().slice(0, 128);
      if (user.role !== 'admin') {
        let invRow = null;
        if (usingPg) {
          const checkRes = await getPool().query(
            `SELECT id, type, status, customer_id, representative_id, created_by_user_id FROM invoices WHERE id = $1 LIMIT 1`,
            [targetInvoiceId]
          );
          invRow = checkRes.rows[0]
            ? {
                id: checkRes.rows[0].id,
                type: checkRes.rows[0].type,
                status: checkRes.rows[0].status,
                customerId: checkRes.rows[0].customer_id,
                representativeId: checkRes.rows[0].representative_id,
                createdByUserId: checkRes.rows[0].created_by_user_id,
              }
            : null;
        } else {
          const dbCheck = readJsonDatabase();
          invRow = (dbCheck?.invoices || []).find((i) => i.id === targetInvoiceId) || null;
        }
        if (invRow) {
          if (user.role === 'customer') {
            if (!customer?.id || invRow.type !== 'sales' || invRow.status !== 'confirmed' || invRow.customerId !== customer.id) {
              return res.status(403).json({
                ok: false,
                code: 'FORBIDDEN_INVOICE_DETAILS',
                error: 'غير مصرح لك بعرض بنود هذه الفاتورة',
              });
            }
          } else if (user.role === 'representative') {
            const canPurchase = user.permissions?.canCreatePurchase === true || user.permissions?.canManagePurchases === true;
            const allowedType = invRow.type === 'sales' || invRow.type === 'quote' || (canPurchase && invRow.type === 'purchase');
            const isOwn = (rep?.id && invRow.representativeId === rep.id) || invRow.createdByUserId === user.id;
            if (!allowedType || !isOwn) {
              return res.status(403).json({
                ok: false,
                code: 'FORBIDDEN_INVOICE_DETAILS',
                error: 'غير مصرح لك بعرض بنود هذه الفاتورة',
              });
            }
          } else {
            const canSales = hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canViewReports', 'canManageTransfers']);
            const canPurchase = hasAnyPerm(user, ['canManagePurchases', 'canCreatePurchase', 'canView', 'canViewReports']);
            if ((invRow.type === 'purchase' && !canPurchase) || (invRow.type !== 'purchase' && !canSales)) {
              return res.status(403).json({
                ok: false,
                code: 'FORBIDDEN_INVOICE_DETAILS',
                error: 'ليس لديك صلاحية عرض بنود هذا النوع من الفواتير',
              });
            }
          }
        }
      }
    }

    if (usingPg) {
      const pool = getPool();
      const params = [];
      const addParam = (val) => {
        params.push(val);
        return `$${params.length}`;
      };

      const whereClauses = [];
      if (def.baseWhere) whereClauses.push(`(${def.baseWhere})`);

      if (typeof def.scopeSql === 'function') {
        const scoped = await def.scopeSql({ user, customer, rep, addParam });
        if (scoped) whereClauses.push(`(${scoped})`);
      }

      // Allowlisted exact-match filters
      if (def.filterCols) {
        for (const [queryParam, colSql] of Object.entries(def.filterCols)) {
          const rawVal = req.query?.[queryParam];
          if (typeof rawVal === 'string' && rawVal.trim() && rawVal.trim() !== 'all') {
            whereClauses.push(`${colSql} = ${addParam(rawVal.trim().slice(0, 128))}`);
          }
        }
      }

      // Date range filters
      if (parsed.dateFrom && def.dateCol) {
        whereClauses.push(`${def.dateCol} >= ${addParam(parsed.dateFrom)}`);
      }
      if (parsed.dateTo && def.dateCol) {
        const toVal = def.dateCol === 'created_at' || def.dateCol === 'timestamp' || def.dateCol === 'paired_at'
          ? `${parsed.dateTo}T23:59:59.999Z`
          : parsed.dateTo;
        whereClauses.push(`${def.dateCol} <= ${addParam(toVal)}`);
      }

      // Full-database server-side search across allowlisted columns
      if (parsed.search && Array.isArray(def.searchCols) && def.searchCols.length > 0) {
        const pLike = addParam(`%${parsed.search.toLowerCase()}%`);
        const orParts = def.searchCols.map((col) => `LOWER(COALESCE(CAST(${col} AS TEXT), '')) LIKE ${pLike}`);
        whereClauses.push(`(${orParts.join(' OR ')})`);
      }

      const baseWhereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
      const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM ${def.table} ${baseWhereSql}`, params);
      const total = Number(countRes.rows[0]?.total || 0);

      // Apply keyset cursor predicate on a copy of params
      const dataParams = [...params];
      const dataWhereClauses = [...whereClauses];
      if (parsed.cursor) {
        const keyset = buildKeysetSqlPredicate({
          sortExpr: sortSpec.sql,
          idExpr: def.idCol,
          sortDir: parsed.sortDir,
          cursor: parsed.cursor,
          paramOffset: dataParams.length,
          isNumericSort: Boolean(sortSpec.numeric),
        });
        if (keyset.sql) {
          dataWhereClauses.push(keyset.sql);
          dataParams.push(...keyset.params);
        }
      }

      const dataWhereSql = dataWhereClauses.length > 0 ? `WHERE ${dataWhereClauses.join(' AND ')}` : '';
      const dirSql = parsed.sortDir === 'asc' ? 'ASC' : 'DESC';
      const limitPlusOneIdx = dataParams.length + 1;
      dataParams.push(parsed.limit + 1);

      let offsetSql = '';
      if (!parsed.cursor && parsed.page > 1) {
        const offsetIdx = dataParams.length + 1;
        dataParams.push((parsed.page - 1) * parsed.limit);
        offsetSql = ` OFFSET $${offsetIdx}`;
      }

      const sql = `SELECT * FROM ${def.table} ${dataWhereSql} ORDER BY ${sortSpec.sql} ${dirSql}, ${def.idCol} ${dirSql} LIMIT $${limitPlusOneIdx}${offsetSql}`;
      const rowsRes = await pool.query(sql, dataParams);
      const hasMore = rowsRes.rows.length > parsed.limit;
      const pageRows = hasMore ? rowsRes.rows.slice(0, parsed.limit) : rowsRes.rows;

      let items = pageRows.map((r) => {
        let mapped = def.mapRow(r);
        if (user.role === 'customer' && (entity === 'customer_orders' || entity === 'customer_item_orders')) {
          mapped = sanitizeCustomerOrderForResponse(mapped);
        } else if (user.role === 'customer' && entity === 'sales_invoices') {
          mapped = sanitizeCustomerInvoiceForResponse(mapped);
        }
        return shouldRedact ? redactCostFieldsDeep(mapped) : mapped;
      });

      if (entity === 'sales_invoices') {
        // Invoice headers are intentionally mapped without child rows above for paging;
        // hydrate the real persisted invoice_items here so customer-app invoices retain
        // product, quantity, unit and price details instead of appearing as totals only.
        items = await hydrateChildItemsBatch(
          pool,
          items,
          'invoice_items',
          'invoice_id',
          "CASE WHEN id ~ '-ITM-[0-9]+$' THEN substring(id from '-ITM-([0-9]+)$')::bigint ELSE NULL END, id"
        );
      } else if (entity === 'stock_counts') {
        items = await hydrateChildItemsBatch(pool, items, 'stock_count_items', 'count_id');
      } else if (entity === 'stock_transfers') {
        items = await hydrateChildItemsBatch(pool, items, 'stock_transfer_request_items', 'transfer_id');
      } else if (entity === 'rep_item_transfers') {
        items = await hydrateChildItemsBatch(pool, items, 'rep_item_transfer_items', 'transfer_id');
      } else if (entity === 'sales_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'sales_return_request_items', 'request_id');
      } else if (entity === 'purchase_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'purchase_return_request_items', 'request_id');
      } else if (entity === 'rep_custody_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'rep_custody_return_request_items', 'request_id');
      }

      // Child rows are hydrated after the initial header mapping; apply the same
      // recursive cost-field redaction to the completed invoice tree so customer
      // responses never receive purchase-cost metadata from invoice_items.
      if (shouldRedact) {
        items = items.map((item) => redactCostFieldsDeep(item));
      }

      const lastRaw = pageRows[pageRows.length - 1];
      const nextCursor =
        hasMore && lastRaw
          ? encodeCursor({
              v: normalizeCursorSortValue(lastRaw[sortSpec.sql]),
              id: lastRaw[def.idCol],
            })
          : null;

      return res.json(
        buildPaginatedResponse({
          entity,
          items,
          total,
          limit: parsed.limit,
          hasMore,
          nextCursor,
          page: parsed.page,
        })
      );
    }

    // Non-strict local JSON fallback (dev/tests without PostgreSQL)
    const db = readJsonDatabase();
    let list;
    if (def.jsonKey === '__audit_logs__') {
      list = readJsonAuditLogs();
    } else if (def.jsonKey === '__invoice_items__') {
      const allInvoices = Array.isArray(db?.invoices) ? db.invoices : [];
      const allowedInvoices = allInvoices.filter((inv) => {
        if (!inv) return false;
        if (user.role === 'admin') return true;
        if (user.role === 'customer') {
          return Boolean(customer?.id) && inv.type === 'sales' && inv.status === 'confirmed' && inv.customerId === customer.id;
        }
        if (user.role === 'representative') {
          const canPurchase = user.permissions?.canCreatePurchase === true || user.permissions?.canManagePurchases === true;
          const allowedType = inv.type === 'sales' || inv.type === 'quote' || (canPurchase && inv.type === 'purchase');
          const isOwn = (rep?.id && inv.representativeId === rep.id) || inv.createdByUserId === user.id;
          return allowedType && isOwn;
        }
        const canSales = hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canViewReports', 'canManageTransfers']);
        const canPurchase = hasAnyPerm(user, ['canManagePurchases', 'canCreatePurchase', 'canView', 'canViewReports']);
        return inv.type === 'purchase' ? canPurchase : canSales;
      });
      list = [];
      for (const inv of allowedInvoices) {
        for (const it of Array.isArray(inv.items) ? inv.items : []) {
          list.push({
            ...it,
            invoiceId: it.invoiceId || inv.id,
          });
        }
      }
    } else if (def.jsonKey === '__stock_count_items__') {
      const allCounts = Array.isArray(db?.stockCounts) ? db.stockCounts : [];
      list = [];
      for (const sc of allCounts) {
        for (const it of Array.isArray(sc?.items) ? sc.items : []) {
          list.push({
            ...it,
            countId: it.countId || sc.id,
          });
        }
      }
    } else {
      list = Array.isArray(db?.[def.jsonKey]) ? [...db[def.jsonKey]] : [];
    }

    if (typeof def.jsonFilter === 'function') {
      list = list.filter(def.jsonFilter);
    }

    // Strict RBAC scoping for JSON fallback (mirrors PostgreSQL scopeSql)
    if (user.role === 'customer') {
      if (entity === 'sales_invoices') {
        list = customer?.id
          ? list.filter((r) => r.customerId === customer.id && r.status === 'confirmed')
          : [];
      } else if (entity === 'customer_orders' || entity === 'installments' || entity === 'availability_requests') {
        list = customer?.id ? list.filter((r) => r.customerId === customer.id) : [];
      } else if (entity === 'invoice_returns') {
        list = customer?.id ? list.filter((r) => r.type === 'sales_return' && r.partyId === customer.id) : [];
      } else if (entity === 'products') {
        list = list.filter((r) => r.status !== 'inactive');
      } else if (entity === 'marketing_offers') {
        list = list.filter((r) => r.status === 'published' && r.isActive !== false);
      } else if (entity === 'marketing_collections' || entity === 'marketing_brands' || entity === 'marketing_section_brands') {
        list = list.filter((r) => r.isActive !== false);
      } else if (entity === 'marketing_banners') {
        const now = Date.now();
        list = list.filter((r) => r.isActive !== false && (!r.startsAt || new Date(r.startsAt).getTime() <= now) && (!r.endsAt || new Date(r.endsAt).getTime() >= now));
      } else if (entity === 'notifications') {
        list = list.filter(
          (r) =>
            r.recipientUserId === user.id ||
            (customer?.id && r.recipientCustomerId === customer.id)
        );
      }
    } else if (user.role === 'representative') {
      if (entity === 'sales_invoices' || entity === 'purchase_invoices' || entity === 'quotes') {
        list = list.filter((r) => (rep?.id && r.representativeId === rep.id) || r.createdByUserId === user.id);
      } else if (entity === 'customer_orders') {
        list = list.filter(
          (r) =>
            (rep?.id && (r.representativeId === rep.id || r.deliveryRepId === rep.id)) ||
            r.userId === user.id
        );
      } else if (entity === 'invoice_returns') {
        list = list.filter((r) => r.createdByUserId === user.id);
      } else if (entity === 'sales_return_requests' || entity === 'purchase_return_requests' || entity === 'rep_custody_return_requests') {
        list = list.filter((r) => (rep?.id && r.representativeId === rep.id) || r.requestedByUserId === user.id);
      } else if (entity === 'customers') {
        list = rep?.id ? list.filter((r) => r.assignedRepId === rep.id) : [];
      } else if (entity === 'representatives') {
        list = rep?.id ? list.filter((r) => r.id === rep.id) : [];
      } else if (entity === 'warehouses') {
        list = rep?.warehouseId ? list.filter((r) => r.id === rep.warehouseId) : [];
      } else if (entity === 'stock_movements') {
        list = rep?.warehouseId
          ? list.filter((r) => r.warehouseId === rep.warehouseId || r.targetWarehouseId === rep.warehouseId)
          : [];
      } else if (entity === 'stock_transfers') {
        list = list.filter(
          (r) =>
            (rep?.warehouseId && (r.sourceWarehouseId === rep.warehouseId || r.targetWarehouseId === rep.warehouseId)) ||
            r.createdByUserId === user.id
        );
      } else if (entity === 'sales_routes') {
        list = rep?.id ? list.filter((r) => r.representativeId === rep.id) : [];
      } else if (
        entity === 'rep_transfers' ||
        entity === 'rep_item_transfers' ||
        entity === 'rep_custody_operations' ||
        entity === 'rep_custody_expenses' ||
        entity === 'rep_custody_settlements' ||
        entity === 'rep_settlement_batches' ||
        entity === 'rep_custody_ledger'
      ) {
        list = rep?.id
          ? list.filter((r) => r.representativeId === rep.id || r.senderId === rep.id || r.receiverId === rep.id)
          : [];
      } else if (entity === 'notifications') {
        list = list.filter((r) => r.recipientUserId === user.id);
      } else if (entity === 'sync_conflicts') {
        list = list.filter((r) => r.userId === user.id);
      } else if (entity === 'sync_dispatch_batches') {
        list = list.filter((r) => r.senderUserId === user.id || r.recipientUserId === user.id);
      }
    } else if (user.role !== 'admin') {
      if (entity === 'notifications') {
        list = list.filter((r) => r.recipientUserId === user.id);
      } else if (entity === 'sync_conflicts') {
        list = list.filter((r) => r.userId === user.id);
      } else if (entity === 'sync_dispatch_batches') {
        list = list.filter((r) => r.senderUserId === user.id || r.recipientUserId === user.id);
      }
    }

    if (parsed.dateFrom) {
      list = list.filter((r) => String(r.date || r.createdAt || r.timestamp || '').slice(0, 10) >= parsed.dateFrom);
    }
    if (parsed.dateTo) {
      list = list.filter((r) => String(r.date || r.createdAt || r.timestamp || '').slice(0, 10) <= parsed.dateTo);
    }
    if (def.filterCols) {
      for (const queryParam of Object.keys(def.filterCols)) {
        const rawVal = req.query?.[queryParam];
        if (typeof rawVal === 'string' && rawVal.trim() && rawVal.trim() !== 'all') {
          list = list.filter((r) => String(r?.[queryParam] ?? '') === rawVal.trim());
        }
      }
    }
    if (parsed.search) {
      const q = parsed.search.toLowerCase();
      list = list.filter((r) => {
        try {
          return JSON.stringify(r).toLowerCase().includes(q);
        } catch {
          return false;
        }
      });
    }

    const mappedItems = list.map((item) => {
      if (entity === 'installments') {
        return mapInstallmentScheduleRow(item, false);
      }
      if (user.role === 'customer' && (entity === 'customer_orders' || entity === 'customer_item_orders')) {
        return sanitizeCustomerOrderForResponse(item);
      }
      if (user.role === 'customer' && entity === 'sales_invoices') {
        return redactCostFieldsDeep(sanitizeCustomerInvoiceForResponse(item));
      }
      const copy = { ...item };
      if (entity === 'users') {
        delete copy.passwordHash;
        delete copy.passwordAlgo;
      }
      if (entity === 'pairing_tokens') {
        delete copy.tokenHash;
      }
      return shouldRedact ? redactCostFieldsDeep(copy) : copy;
    });

    const sortFieldCamel = sortKey;
    const result = paginateArrayDeterministically({
      entity,
      rows: mappedItems,
      limit: parsed.limit,
      page: parsed.page,
      cursor: parsed.cursor,
      sortDir: parsed.sortDir,
      getSortValue: (r) => r?.[sortFieldCamel] ?? r?.date ?? r?.createdAt ?? r?.timestamp ?? '',
      getId: (r) => String(r?.id ?? r?.deviceId ?? ''),
    });

    return res.json(result);
  })
);

export default router;
 THEN substring(id from '-ITM-([0-9]+)
      } else if (entity === 'stock_counts') {
        items = await hydrateChildItemsBatch(pool, items, 'stock_count_items', 'count_id');
      } else if (entity === 'stock_transfers') {
        items = await hydrateChildItemsBatch(pool, items, 'stock_transfer_request_items', 'transfer_id');
      } else if (entity === 'rep_item_transfers') {
        items = await hydrateChildItemsBatch(pool, items, 'rep_item_transfer_items', 'transfer_id');
      } else if (entity === 'sales_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'sales_return_request_items', 'request_id');
      } else if (entity === 'purchase_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'purchase_return_request_items', 'request_id');
      } else if (entity === 'rep_custody_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'rep_custody_return_request_items', 'request_id');
      }

      // Child rows are hydrated after the initial header mapping; apply the same
      // recursive cost-field redaction to the completed invoice tree so customer
      // responses never receive purchase-cost metadata from invoice_items.
      if (shouldRedact) {
        items = items.map((item) => redactCostFieldsDeep(item));
      }

      const lastRaw = pageRows[pageRows.length - 1];
      const nextCursor =
        hasMore && lastRaw
          ? encodeCursor({
              v: normalizeCursorSortValue(lastRaw[sortSpec.sql]),
              id: lastRaw[def.idCol],
            })
          : null;

      return res.json(
        buildPaginatedResponse({
          entity,
          items,
          total,
          limit: parsed.limit,
          hasMore,
          nextCursor,
          page: parsed.page,
        })
      );
    }

    // Non-strict local JSON fallback (dev/tests without PostgreSQL)
    const db = readJsonDatabase();
    let list;
    if (def.jsonKey === '__audit_logs__') {
      list = readJsonAuditLogs();
    } else if (def.jsonKey === '__invoice_items__') {
      const allInvoices = Array.isArray(db?.invoices) ? db.invoices : [];
      const allowedInvoices = allInvoices.filter((inv) => {
        if (!inv) return false;
        if (user.role === 'admin') return true;
        if (user.role === 'customer') {
          return Boolean(customer?.id) && inv.type === 'sales' && inv.status === 'confirmed' && inv.customerId === customer.id;
        }
        if (user.role === 'representative') {
          const canPurchase = user.permissions?.canCreatePurchase === true || user.permissions?.canManagePurchases === true;
          const allowedType = inv.type === 'sales' || inv.type === 'quote' || (canPurchase && inv.type === 'purchase');
          const isOwn = (rep?.id && inv.representativeId === rep.id) || inv.createdByUserId === user.id;
          return allowedType && isOwn;
        }
        const canSales = hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canViewReports', 'canManageTransfers']);
        const canPurchase = hasAnyPerm(user, ['canManagePurchases', 'canCreatePurchase', 'canView', 'canViewReports']);
        return inv.type === 'purchase' ? canPurchase : canSales;
      });
      list = [];
      for (const inv of allowedInvoices) {
        for (const it of Array.isArray(inv.items) ? inv.items : []) {
          list.push({
            ...it,
            invoiceId: it.invoiceId || inv.id,
          });
        }
      }
    } else if (def.jsonKey === '__stock_count_items__') {
      const allCounts = Array.isArray(db?.stockCounts) ? db.stockCounts : [];
      list = [];
      for (const sc of allCounts) {
        for (const it of Array.isArray(sc?.items) ? sc.items : []) {
          list.push({
            ...it,
            countId: it.countId || sc.id,
          });
        }
      }
    } else {
      list = Array.isArray(db?.[def.jsonKey]) ? [...db[def.jsonKey]] : [];
    }

    if (typeof def.jsonFilter === 'function') {
      list = list.filter(def.jsonFilter);
    }

    // Strict RBAC scoping for JSON fallback (mirrors PostgreSQL scopeSql)
    if (user.role === 'customer') {
      if (entity === 'sales_invoices') {
        list = customer?.id
          ? list.filter((r) => r.customerId === customer.id && r.status === 'confirmed')
          : [];
      } else if (entity === 'customer_orders' || entity === 'installments' || entity === 'availability_requests') {
        list = customer?.id ? list.filter((r) => r.customerId === customer.id) : [];
      } else if (entity === 'invoice_returns') {
        list = customer?.id ? list.filter((r) => r.type === 'sales_return' && r.partyId === customer.id) : [];
      } else if (entity === 'products') {
        list = list.filter((r) => r.status !== 'inactive');
      } else if (entity === 'marketing_offers') {
        list = list.filter((r) => r.status === 'published' && r.isActive !== false);
      } else if (entity === 'marketing_collections' || entity === 'marketing_brands' || entity === 'marketing_section_brands') {
        list = list.filter((r) => r.isActive !== false);
      } else if (entity === 'marketing_banners') {
        const now = Date.now();
        list = list.filter((r) => r.isActive !== false && (!r.startsAt || new Date(r.startsAt).getTime() <= now) && (!r.endsAt || new Date(r.endsAt).getTime() >= now));
      } else if (entity === 'notifications') {
        list = list.filter(
          (r) =>
            r.recipientUserId === user.id ||
            (customer?.id && r.recipientCustomerId === customer.id)
        );
      }
    } else if (user.role === 'representative') {
      if (entity === 'sales_invoices' || entity === 'purchase_invoices' || entity === 'quotes') {
        list = list.filter((r) => (rep?.id && r.representativeId === rep.id) || r.createdByUserId === user.id);
      } else if (entity === 'customer_orders') {
        list = list.filter(
          (r) =>
            (rep?.id && (r.representativeId === rep.id || r.deliveryRepId === rep.id)) ||
            r.userId === user.id
        );
      } else if (entity === 'invoice_returns') {
        list = list.filter((r) => r.createdByUserId === user.id);
      } else if (entity === 'sales_return_requests' || entity === 'purchase_return_requests' || entity === 'rep_custody_return_requests') {
        list = list.filter((r) => (rep?.id && r.representativeId === rep.id) || r.requestedByUserId === user.id);
      } else if (entity === 'customers') {
        list = rep?.id ? list.filter((r) => r.assignedRepId === rep.id) : [];
      } else if (entity === 'representatives') {
        list = rep?.id ? list.filter((r) => r.id === rep.id) : [];
      } else if (entity === 'warehouses') {
        list = rep?.warehouseId ? list.filter((r) => r.id === rep.warehouseId) : [];
      } else if (entity === 'stock_movements') {
        list = rep?.warehouseId
          ? list.filter((r) => r.warehouseId === rep.warehouseId || r.targetWarehouseId === rep.warehouseId)
          : [];
      } else if (entity === 'stock_transfers') {
        list = list.filter(
          (r) =>
            (rep?.warehouseId && (r.sourceWarehouseId === rep.warehouseId || r.targetWarehouseId === rep.warehouseId)) ||
            r.createdByUserId === user.id
        );
      } else if (entity === 'sales_routes') {
        list = rep?.id ? list.filter((r) => r.representativeId === rep.id) : [];
      } else if (
        entity === 'rep_transfers' ||
        entity === 'rep_item_transfers' ||
        entity === 'rep_custody_operations' ||
        entity === 'rep_custody_expenses' ||
        entity === 'rep_custody_settlements' ||
        entity === 'rep_settlement_batches' ||
        entity === 'rep_custody_ledger'
      ) {
        list = rep?.id
          ? list.filter((r) => r.representativeId === rep.id || r.senderId === rep.id || r.receiverId === rep.id)
          : [];
      } else if (entity === 'notifications') {
        list = list.filter((r) => r.recipientUserId === user.id);
      } else if (entity === 'sync_conflicts') {
        list = list.filter((r) => r.userId === user.id);
      } else if (entity === 'sync_dispatch_batches') {
        list = list.filter((r) => r.senderUserId === user.id || r.recipientUserId === user.id);
      }
    } else if (user.role !== 'admin') {
      if (entity === 'notifications') {
        list = list.filter((r) => r.recipientUserId === user.id);
      } else if (entity === 'sync_conflicts') {
        list = list.filter((r) => r.userId === user.id);
      } else if (entity === 'sync_dispatch_batches') {
        list = list.filter((r) => r.senderUserId === user.id || r.recipientUserId === user.id);
      }
    }

    if (parsed.dateFrom) {
      list = list.filter((r) => String(r.date || r.createdAt || r.timestamp || '').slice(0, 10) >= parsed.dateFrom);
    }
    if (parsed.dateTo) {
      list = list.filter((r) => String(r.date || r.createdAt || r.timestamp || '').slice(0, 10) <= parsed.dateTo);
    }
    if (def.filterCols) {
      for (const queryParam of Object.keys(def.filterCols)) {
        const rawVal = req.query?.[queryParam];
        if (typeof rawVal === 'string' && rawVal.trim() && rawVal.trim() !== 'all') {
          list = list.filter((r) => String(r?.[queryParam] ?? '') === rawVal.trim());
        }
      }
    }
    if (parsed.search) {
      const q = parsed.search.toLowerCase();
      list = list.filter((r) => {
        try {
          return JSON.stringify(r).toLowerCase().includes(q);
        } catch {
          return false;
        }
      });
    }

    const mappedItems = list.map((item) => {
      if (entity === 'installments') {
        return mapInstallmentScheduleRow(item, false);
      }
      if (user.role === 'customer' && (entity === 'customer_orders' || entity === 'customer_item_orders')) {
        return sanitizeCustomerOrderForResponse(item);
      }
      if (user.role === 'customer' && entity === 'sales_invoices') {
        return redactCostFieldsDeep(sanitizeCustomerInvoiceForResponse(item));
      }
      const copy = { ...item };
      if (entity === 'users') {
        delete copy.passwordHash;
        delete copy.passwordAlgo;
      }
      if (entity === 'pairing_tokens') {
        delete copy.tokenHash;
      }
      return shouldRedact ? redactCostFieldsDeep(copy) : copy;
    });

    const sortFieldCamel = sortKey;
    const result = paginateArrayDeterministically({
      entity,
      rows: mappedItems,
      limit: parsed.limit,
      page: parsed.page,
      cursor: parsed.cursor,
      sortDir: parsed.sortDir,
      getSortValue: (r) => r?.[sortFieldCamel] ?? r?.date ?? r?.createdAt ?? r?.timestamp ?? '',
      getId: (r) => String(r?.id ?? r?.deviceId ?? ''),
    });

    return res.json(result);
  })
);

export default router;
)::bigint ELSE NULL END, id"
        );
      } else if (entity === 'stock_counts') {
        items = await hydrateChildItemsBatch(pool, items, 'stock_count_items', 'count_id');
      } else if (entity === 'stock_transfers') {
        items = await hydrateChildItemsBatch(pool, items, 'stock_transfer_request_items', 'transfer_id');
      } else if (entity === 'rep_item_transfers') {
        items = await hydrateChildItemsBatch(pool, items, 'rep_item_transfer_items', 'transfer_id');
      } else if (entity === 'sales_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'sales_return_request_items', 'request_id');
      } else if (entity === 'purchase_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'purchase_return_request_items', 'request_id');
      } else if (entity === 'rep_custody_return_requests') {
        items = await hydrateChildItemsBatch(pool, items, 'rep_custody_return_request_items', 'request_id');
      }

      // Child rows are hydrated after the initial header mapping; apply the same
      // recursive cost-field redaction to the completed invoice tree so customer
      // responses never receive purchase-cost metadata from invoice_items.
      if (shouldRedact) {
        items = items.map((item) => redactCostFieldsDeep(item));
      }

      const lastRaw = pageRows[pageRows.length - 1];
      const nextCursor =
        hasMore && lastRaw
          ? encodeCursor({
              v: normalizeCursorSortValue(lastRaw[sortSpec.sql]),
              id: lastRaw[def.idCol],
            })
          : null;

      return res.json(
        buildPaginatedResponse({
          entity,
          items,
          total,
          limit: parsed.limit,
          hasMore,
          nextCursor,
          page: parsed.page,
        })
      );
    }

    // Non-strict local JSON fallback (dev/tests without PostgreSQL)
    const db = readJsonDatabase();
    let list;
    if (def.jsonKey === '__audit_logs__') {
      list = readJsonAuditLogs();
    } else if (def.jsonKey === '__invoice_items__') {
      const allInvoices = Array.isArray(db?.invoices) ? db.invoices : [];
      const allowedInvoices = allInvoices.filter((inv) => {
        if (!inv) return false;
        if (user.role === 'admin') return true;
        if (user.role === 'customer') {
          return Boolean(customer?.id) && inv.type === 'sales' && inv.status === 'confirmed' && inv.customerId === customer.id;
        }
        if (user.role === 'representative') {
          const canPurchase = user.permissions?.canCreatePurchase === true || user.permissions?.canManagePurchases === true;
          const allowedType = inv.type === 'sales' || inv.type === 'quote' || (canPurchase && inv.type === 'purchase');
          const isOwn = (rep?.id && inv.representativeId === rep.id) || inv.createdByUserId === user.id;
          return allowedType && isOwn;
        }
        const canSales = hasAnyPerm(user, ['canViewInvoices', 'canView', 'canManageSales', 'canViewReports', 'canManageTransfers']);
        const canPurchase = hasAnyPerm(user, ['canManagePurchases', 'canCreatePurchase', 'canView', 'canViewReports']);
        return inv.type === 'purchase' ? canPurchase : canSales;
      });
      list = [];
      for (const inv of allowedInvoices) {
        for (const it of Array.isArray(inv.items) ? inv.items : []) {
          list.push({
            ...it,
            invoiceId: it.invoiceId || inv.id,
          });
        }
      }
    } else if (def.jsonKey === '__stock_count_items__') {
      const allCounts = Array.isArray(db?.stockCounts) ? db.stockCounts : [];
      list = [];
      for (const sc of allCounts) {
        for (const it of Array.isArray(sc?.items) ? sc.items : []) {
          list.push({
            ...it,
            countId: it.countId || sc.id,
          });
        }
      }
    } else {
      list = Array.isArray(db?.[def.jsonKey]) ? [...db[def.jsonKey]] : [];
    }

    if (typeof def.jsonFilter === 'function') {
      list = list.filter(def.jsonFilter);
    }

    // Strict RBAC scoping for JSON fallback (mirrors PostgreSQL scopeSql)
    if (user.role === 'customer') {
      if (entity === 'sales_invoices') {
        list = customer?.id
          ? list.filter((r) => r.customerId === customer.id && r.status === 'confirmed')
          : [];
      } else if (entity === 'customer_orders' || entity === 'installments' || entity === 'availability_requests') {
        list = customer?.id ? list.filter((r) => r.customerId === customer.id) : [];
      } else if (entity === 'invoice_returns') {
        list = customer?.id ? list.filter((r) => r.type === 'sales_return' && r.partyId === customer.id) : [];
      } else if (entity === 'products') {
        list = list.filter((r) => r.status !== 'inactive');
      } else if (entity === 'marketing_offers') {
        list = list.filter((r) => r.status === 'published' && r.isActive !== false);
      } else if (entity === 'marketing_collections' || entity === 'marketing_brands' || entity === 'marketing_section_brands') {
        list = list.filter((r) => r.isActive !== false);
      } else if (entity === 'marketing_banners') {
        const now = Date.now();
        list = list.filter((r) => r.isActive !== false && (!r.startsAt || new Date(r.startsAt).getTime() <= now) && (!r.endsAt || new Date(r.endsAt).getTime() >= now));
      } else if (entity === 'notifications') {
        list = list.filter(
          (r) =>
            r.recipientUserId === user.id ||
            (customer?.id && r.recipientCustomerId === customer.id)
        );
      }
    } else if (user.role === 'representative') {
      if (entity === 'sales_invoices' || entity === 'purchase_invoices' || entity === 'quotes') {
        list = list.filter((r) => (rep?.id && r.representativeId === rep.id) || r.createdByUserId === user.id);
      } else if (entity === 'customer_orders') {
        list = list.filter(
          (r) =>
            (rep?.id && (r.representativeId === rep.id || r.deliveryRepId === rep.id)) ||
            r.userId === user.id
        );
      } else if (entity === 'invoice_returns') {
        list = list.filter((r) => r.createdByUserId === user.id);
      } else if (entity === 'sales_return_requests' || entity === 'purchase_return_requests' || entity === 'rep_custody_return_requests') {
        list = list.filter((r) => (rep?.id && r.representativeId === rep.id) || r.requestedByUserId === user.id);
      } else if (entity === 'customers') {
        list = rep?.id ? list.filter((r) => r.assignedRepId === rep.id) : [];
      } else if (entity === 'representatives') {
        list = rep?.id ? list.filter((r) => r.id === rep.id) : [];
      } else if (entity === 'warehouses') {
        list = rep?.warehouseId ? list.filter((r) => r.id === rep.warehouseId) : [];
      } else if (entity === 'stock_movements') {
        list = rep?.warehouseId
          ? list.filter((r) => r.warehouseId === rep.warehouseId || r.targetWarehouseId === rep.warehouseId)
          : [];
      } else if (entity === 'stock_transfers') {
        list = list.filter(
          (r) =>
            (rep?.warehouseId && (r.sourceWarehouseId === rep.warehouseId || r.targetWarehouseId === rep.warehouseId)) ||
            r.createdByUserId === user.id
        );
      } else if (entity === 'sales_routes') {
        list = rep?.id ? list.filter((r) => r.representativeId === rep.id) : [];
      } else if (
        entity === 'rep_transfers' ||
        entity === 'rep_item_transfers' ||
        entity === 'rep_custody_operations' ||
        entity === 'rep_custody_expenses' ||
        entity === 'rep_custody_settlements' ||
        entity === 'rep_settlement_batches' ||
        entity === 'rep_custody_ledger'
      ) {
        list = rep?.id
          ? list.filter((r) => r.representativeId === rep.id || r.senderId === rep.id || r.receiverId === rep.id)
          : [];
      } else if (entity === 'notifications') {
        list = list.filter((r) => r.recipientUserId === user.id);
      } else if (entity === 'sync_conflicts') {
        list = list.filter((r) => r.userId === user.id);
      } else if (entity === 'sync_dispatch_batches') {
        list = list.filter((r) => r.senderUserId === user.id || r.recipientUserId === user.id);
      }
    } else if (user.role !== 'admin') {
      if (entity === 'notifications') {
        list = list.filter((r) => r.recipientUserId === user.id);
      } else if (entity === 'sync_conflicts') {
        list = list.filter((r) => r.userId === user.id);
      } else if (entity === 'sync_dispatch_batches') {
        list = list.filter((r) => r.senderUserId === user.id || r.recipientUserId === user.id);
      }
    }

    if (parsed.dateFrom) {
      list = list.filter((r) => String(r.date || r.createdAt || r.timestamp || '').slice(0, 10) >= parsed.dateFrom);
    }
    if (parsed.dateTo) {
      list = list.filter((r) => String(r.date || r.createdAt || r.timestamp || '').slice(0, 10) <= parsed.dateTo);
    }
    if (def.filterCols) {
      for (const queryParam of Object.keys(def.filterCols)) {
        const rawVal = req.query?.[queryParam];
        if (typeof rawVal === 'string' && rawVal.trim() && rawVal.trim() !== 'all') {
          list = list.filter((r) => String(r?.[queryParam] ?? '') === rawVal.trim());
        }
      }
    }
    if (parsed.search) {
      const q = parsed.search.toLowerCase();
      list = list.filter((r) => {
        try {
          return JSON.stringify(r).toLowerCase().includes(q);
        } catch {
          return false;
        }
      });
    }

    const mappedItems = list.map((item) => {
      if (entity === 'installments') {
        return mapInstallmentScheduleRow(item, false);
      }
      if (user.role === 'customer' && (entity === 'customer_orders' || entity === 'customer_item_orders')) {
        return sanitizeCustomerOrderForResponse(item);
      }
      if (user.role === 'customer' && entity === 'sales_invoices') {
        return redactCostFieldsDeep(sanitizeCustomerInvoiceForResponse(item));
      }
      const copy = { ...item };
      if (entity === 'users') {
        delete copy.passwordHash;
        delete copy.passwordAlgo;
      }
      if (entity === 'pairing_tokens') {
        delete copy.tokenHash;
      }
      return shouldRedact ? redactCostFieldsDeep(copy) : copy;
    });

    const sortFieldCamel = sortKey;
    const result = paginateArrayDeterministically({
      entity,
      rows: mappedItems,
      limit: parsed.limit,
      page: parsed.page,
      cursor: parsed.cursor,
      sortDir: parsed.sortDir,
      getSortValue: (r) => r?.[sortFieldCamel] ?? r?.date ?? r?.createdAt ?? r?.timestamp ?? '',
      getId: (r) => String(r?.id ?? r?.deviceId ?? ''),
    });

    return res.json(result);
  })
);

export default router;
