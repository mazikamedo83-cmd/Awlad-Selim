import { getPool, withTransaction } from '../postgres.js';
import {
  withJsonTransaction,
  nextJsonSequence,
  readJsonDatabase,
} from '../jsonLedger.js';
import { generateServerId } from '../../utils/crypto.js';
import { AppError, nowIso, todayIso, round2, round3, getUnitSellingPrice, getUnitFactor, canViewCashboxBalances, sanitizeInvoiceForRepresentative, buildPgInPredicate } from '../../utils/errors.js';
import {
  buildScopedIdemKey,
  findPgIdempotency,
  savePgIdempotency,
  findJsonIdempotency,
  saveJsonIdempotency,
} from '../../utils/idempotency.js';
import { isPgMode, mapPgOrderRow, mapPgCustomerRow, isoDateOnly, isoTimestamp } from './mode.js';
import { recordAuditLog } from './authStore.js';
import { emitCentralNotification } from '../../utils/notificationService.js';
import {
  createInvoiceInsidePgTx,
  createInvoiceInsideJsonTx,
  addInvoicePaymentPgTx,
  addInvoicePaymentJsonTx,
} from './invoicesStore.js';
import {
  getRepresentativeByUserId,
  getSystemSettingsSafe,
} from './catalogStore.js';
import { getRepRouteScope, canRepAccessCustomerByRoute } from './routesStore.js';
import {
  getPublishedStorefront,
  resolveActiveStorefrontPromo,
} from './storefrontStore.js';
import {
  getRawPublishedMarketingData,
  buildMarketingLookup,
  evaluateCartPricingAndOffers,
  loadOfferUsageStatsPgTx,
  loadOfferUsageStatsJson,
  syncOrderOfferRedemptionsPgTx,
  syncOrderOfferRedemptionsJsonTx,
  updateOfferRedemptionsForOrderStatusPgTx,
  updateOfferRedemptionsForOrderStatusJsonTx,
} from './marketingStore.js';
import {
  resolveActorIdentityPgTx,
  resolveActorIdentityJsonTx,
} from '../identityManager.js';
import {
  withInventoryLock,
  aggregateRequestedBaseQtyByProduct,
  validateSalesAvailabilityPgTx,
  validateSalesAvailabilityJsonTx,
} from '../../utils/stockAvailabilityGuard.js';
import {
  assertCustomerOrderMeetsMinimumPgTx,
  assertCustomerOrderMeetsMinimumJsonTx,
} from './minOrderStore.js';

function collectOrderLockProductIds(baseProductIds = [], marketingLookup = null) {
  const set = new Set((Array.isArray(baseProductIds) ? baseProductIds : []).filter(Boolean));
  for (const off of marketingLookup?.offers || []) {
    if (!off || off.isActive === false || off.isPublished === false) continue;
    for (const bi of off.bundleItems || []) {
      if (bi?.productId) set.add(bi.productId);
    }
    for (const pid of off.targetProductIds || []) {
      if (pid) set.add(pid);
    }
  }
  return Array.from(set);
}

async function loadOrderCandidateProductsPgTx(client, candidateProductIds = []) {
  const cleanIds = Array.from(new Set((candidateProductIds || []).filter(Boolean)));
  const productsById = new Map();
  if (cleanIds.length === 0) return productsById;
  const pParams = [];
  const pPred = buildPgInPredicate('id', cleanIds, pParams);
  const uParams = [];
  const uPred = buildPgInPredicate('product_id', cleanIds, uParams);
  const [pRes, uRes] = await Promise.all([
    client.query(`SELECT * FROM products WHERE ${pPred}`, pParams),
    client.query(`SELECT * FROM product_units WHERE ${uPred}`, uParams),
  ]);
  const unitsByProd = new Map();
  for (const u of uRes.rows) {
    const list = unitsByProd.get(u.product_id) || [];
    list.push({
      name: u.name,
      conversionFactor: Number(u.conversion_factor || 1),
      purchasePrice: Number(u.purchase_price || 0),
      sellingPrice: Number(u.selling_price || 0),
      wholesaleSellingPrice:
        u.wholesale_selling_price !== null && u.wholesale_selling_price !== undefined
          ? Number(u.wholesale_selling_price)
          : undefined,
      retailSellingPrice:
        u.retail_selling_price !== null && u.retail_selling_price !== undefined
          ? Number(u.retail_selling_price)
          : undefined,
    });
    unitsByProd.set(u.product_id, list);
  }
  for (const prod of pRes.rows) {
    productsById.set(prod.id, {
      id: prod.id,
      code: prod.code,
      name: prod.name,
      status: prod.status,
      brandId: prod.brand_id || undefined,
      baseUnit: prod.base_unit,
      purchasePrice: Number(prod.purchase_price || 0),
      sellingPrice: Number(prod.selling_price || 0),
      wholesaleSellingPrice:
        prod.wholesale_selling_price !== null && prod.wholesale_selling_price !== undefined
          ? Number(prod.wholesale_selling_price)
          : undefined,
      retailSellingPrice:
        prod.retail_selling_price !== null && prod.retail_selling_price !== undefined
          ? Number(prod.retail_selling_price)
          : undefined,
      wholesaleTiers: Array.isArray(prod.wholesale_tiers) ? prod.wholesale_tiers : [],
      units: unitsByProd.get(prod.id) || [],
    });
  }
  return productsById;
}

function normalizeStatusFilter(rawStatus) {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (!s || s === 'all') return '';
  if (s === 'new') return 'pending';
  return s;
}

function sanitizeAdvancePaymentForViewer(adv, viewer = null) {
  if (!adv) return adv;
  if (canViewCashboxBalances(viewer)) return adv;
  const { cashboxId: _cid, cashbox_id: _cidSnake, cashboxName: _cn, cashbox_name: _cnSnake, ...safe } = adv;
  return safe;
}

export function resolveCustomerDisplayOrderMeta(rawStatus, hasInvoice = false) {
  const s = String(rawStatus || 'pending').trim().toLowerCase();
  if (s === 'rejected') {
    return { customerDisplayStatus: 'rejected', customerDisplayLabel: 'تم رفض الطلب' };
  }
  if (s === 'cancelled' || s === 'canceled') {
    return { customerDisplayStatus: 'cancelled', customerDisplayLabel: 'تم إلغاء الطلب' };
  }
  if (s === 'delivery_failed') {
    return { customerDisplayStatus: 'delivery_failed', customerDisplayLabel: 'تعذر تسليم الطلب' };
  }
  if (
    hasInvoice ||
    ['invoice_approved', 'converted', 'invoiced', 'preparing', 'ready_for_delivery', 'rep_assigned', 'out_for_delivery', 'delivered', 'collected', 'closed', 'completed'].includes(s)
  ) {
    return { customerDisplayStatus: 'invoice_approved', customerDisplayLabel: 'تم اعتماد الفاتورة' };
  }
  if (['approved', 'reviewed', 'confirmed'].includes(s)) {
    return { customerDisplayStatus: 'reviewed', customerDisplayLabel: 'تمت المراجعة' };
  }
  return { customerDisplayStatus: 'pending_review', customerDisplayLabel: 'طلبك قيد المراجعة' };
}

export function attachCustomerDisplayOrderMeta(ord) {
  if (!ord || typeof ord !== 'object') return ord;
  const meta = resolveCustomerDisplayOrderMeta(ord.status, Boolean(ord.invoiceId));
  return { ...ord, ...meta };
}

function sanitizeCustomerVisibleOrder(order) {
  if (!order || typeof order !== 'object') return order;
  const safeOrder = { ...order };
  for (const key of [
    'salesRouteId', 'salesRouteName', 'sales_route_id', 'sales_route_name',
    'routeId', 'routeName', 'route_id', 'route_name',
    'routeAssignmentStatus', 'route_assignment_status', 'proposedRouteId', 'proposed_route_id',
    'representativeId', 'representativeName', 'representativePhone',
    'representative_id', 'representative_name', 'representative_phone', 'representative',
    'deliveryRepId', 'deliveryRepName', 'deliveryRepPhone',
    'delivery_rep_id', 'delivery_rep_name', 'delivery_rep_phone',
    'assignedRepId', 'assignedRepName', 'assignedRepPhone', 'assignedRep',
    'assigned_rep_id', 'assigned_rep_name', 'assigned_rep_phone',
    'driverName', 'driverPhone', 'driver_name', 'driver_phone',
    'assignedByName', 'assigned_by_name', 'approvedByName', 'approved_by_name',
    'reviewedBy', 'reviewed_by', 'reviewedByName', 'reviewed_by_name',
    'linkedRepTransferId', 'linkedRepTransferNumber',
    'linked_rep_transfer_id', 'linked_rep_transfer_number',
    'deliveryNotes', 'delivery_notes', 'deliveryNotesInternal', 'delivery_notes_internal',
    'deliveryProof', 'delivery_proof', 'deliveryRecipientName', 'delivery_recipient_name',
    'internalNotes', 'internal_notes', 'rejectionReason', 'rejection_reason',
    'submittedByName',
  ]) delete safeOrder[key];

  const statusHistory = Array.isArray(order.statusHistory) ? order.statusHistory : [];
  const paymentsHistory = Array.isArray(order.paymentsHistory) ? order.paymentsHistory : [];
  return {
    ...safeOrder,
    submittedByName: '',
    statusHistory: statusHistory.map((event) => ({
      id: event?.id,
      fromStatus: event?.fromStatus || null,
      toStatus: event?.toStatus,
      changedByName: '',
      reason: event?.toStatus === 'rejected'
        ? 'تم رفض الطلب من الإدارة'
        : event?.toStatus === 'cancelled'
          ? 'تم إلغاء الطلب'
          : undefined,
      changedAt: event?.changedAt,
    })),
    paymentsHistory: paymentsHistory.map((payment) => {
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
    }),
  };
}

function enrichOrderCollection(orders, invoiceMap = new Map(), advPaymentsMap = new Map(), viewer = null) {
  const hideCashboxMeta = Boolean(viewer && !canViewCashboxBalances(viewer));
  return (orders || []).map((ord) => {
    const items = (ord.items || []).map(({ productImage: _ignoredImg, ...it }) => ({
      ...it,
    }));
    const computedTotal = items.reduce(
      (sum, it) => sum + Number(it.unitPrice || 0) * Number(it.quantity || 0),
      0
    );
    const hasOfferMetadata =
      Number(ord.cartOfferDiscount || 0) > 0 || Number(ord.offerDiscountTotal || 0) > 0;
    const totalAmount =
      Number(ord.totalAmount || 0) > 0 || hasOfferMetadata
        ? round2(ord.totalAmount || 0)
        : round2(computedTotal);
    const advancePaidAmount = round2(ord.advancePaidAmount || 0);
    const linkedInv = ord.invoiceId ? invoiceMap.get(ord.invoiceId) : null;
    const advList = advPaymentsMap.get(ord.id) || [];

    const invoiceTotal = linkedInv ? round2(linkedInv.grandTotal || totalAmount) : totalAmount;
    const invoicePaidAmount = linkedInv
      ? round2(linkedInv.paidAmount || 0)
      : round2(Math.max(advancePaidAmount, Number(ord.collectedAmount || 0)));
    const invoiceRemainingAmount = linkedInv
      ? round2(linkedInv.remainingAmount ?? Math.max(0, invoiceTotal - invoicePaidAmount))
      : Math.max(0, round2(invoiceTotal - invoicePaidAmount));
    const paymentStatus =
      invoiceTotal > 0 && invoiceRemainingAmount <= 0.009
        ? 'paid'
        : invoicePaidAmount > 0.009
        ? 'partial'
        : 'unpaid';

    const paymentsHistory = [
      ...advList.map((a) => ({
        id: a.id,
        type: 'advance',
        paymentNumber: a.paymentNumber || a.payment_number,
        amount: round2(a.amount || 0),
        date: String(a.date || '').split('T')[0],
        paymentMethod: a.paymentMethod || a.payment_method || 'cash',
        cashboxName: hideCashboxMeta ? '' : (a.cashboxName || a.cashbox_name || ''),
        notes: a.notes || 'دفعة مقدمة على الطلب',
        createdBy: a.createdBy || a.created_by || '',
        createdAt: a.createdAt || a.created_at || '',
      })),
      ...((linkedInv?.payments || []).map((p) => ({
        id: p.id,
        type: 'invoice_payment',
        paymentNumber: p.invoiceNumber || linkedInv.invoiceNumber,
        amount: round2(p.amount || 0),
        date: String(p.date || '').split('T')[0],
        paymentMethod: p.paymentMethod || 'cash',
        cashboxName: hideCashboxMeta ? '' : (p.cashboxName || ''),
        notes: p.notes || 'دفعة مسجلة على الفاتورة',
        createdBy: p.createdBy || '',
        createdAt: p.createdAt || '',
      }))),
    ].sort((a, b) => String(a.createdAt || a.date || '').localeCompare(String(b.createdAt || b.date || '')));

    const remainingAmount = linkedInv
      ? invoiceRemainingAmount
      : Math.max(0, round2(totalAmount - advancePaidAmount));
    const requesterType =
      ord.requesterType || (ord.representativeId ? 'representative' : 'customer');
    const submittedByName =
      ord.submittedByName || ord.representativeName || ord.customerName || '';
    const displayMeta = resolveCustomerDisplayOrderMeta(ord.status, Boolean(ord.invoiceId));
    return {
      ...ord,
      customerDisplayStatus: displayMeta.customerDisplayStatus,
      customerDisplayLabel: displayMeta.customerDisplayLabel,
      requesterType,
      submittedByName,
      totalAmount,
      advancePaidAmount,
      collectedAmount: round2(ord.collectedAmount || 0),
      remainingAmount,
      invoiceTotal,
      invoicePaidAmount,
      invoiceRemainingAmount,
      paymentStatus,
      paymentsHistory,
      items,
    };
  });
}

function matchesOrderFilters(ord, filters = {}) {
  const cleanStatus = normalizeStatusFilter(filters.status);
  if (cleanStatus && ord.status !== cleanStatus) return false;

  if (filters.requesterType && filters.requesterType !== 'all') {
    const type = ord.requesterType || (ord.representativeId ? 'representative' : 'customer');
    if (type !== filters.requesterType) return false;
  }

  const createdDay = String(ord.createdAt || '').slice(0, 10);
  if (filters.dateFrom && createdDay && createdDay < filters.dateFrom) return false;
  if (filters.dateTo && createdDay && createdDay > filters.dateTo) return false;

  if (filters.search && String(filters.search).trim()) {
    const q = String(filters.search).trim().toLowerCase();
    const haystack = [
      ord.requestNumber,
      ord.customerName,
      ord.shopName,
      ord.submittedByName,
      ord.representativeName,
      ord.customerPhone,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (!haystack.includes(q)) return false;
  }

  return true;
}

export async function listOrders(authContext, filters = {}) {
  const actor = authContext.user;
  const isCustomer = actor.role === 'customer';
  const isRep = actor.role === 'representative';
  const isSalesManager = actor.role === 'admin' || Boolean(actor.permissions?.canManageSales);

  if (!isCustomer && !isRep && !isSalesManager) {
    return [];
  }

  const targetCustomerId = isCustomer ? authContext.customerProfile?.id || null : filters.customerId || null;
  if (isCustomer && !targetCustomerId) {
    return [];
  }

  let rep = null;
  let repRouteScope = null;
  if (isRep) {
    rep = authContext.representativeProfile || (await getRepresentativeByUserId(actor.id));
    if (!rep) return [];
    repRouteScope = await getRepRouteScope(rep);
  }

  const cleanStatus = normalizeStatusFilter(filters.status);

  if (await isPgMode()) {
    const pool = getPool();
    const params = [];
    const clauses = [];
    if (targetCustomerId) {
      params.push(targetCustomerId);
      clauses.push(`customer_id = $${params.length}`);
    }
    if (isRep) {
      params.push(actor.id);
      const userParam = `$${params.length}`;
      params.push(rep.id);
      const repParam = `$${params.length}`;
      clauses.push(`(user_id = ${userParam} OR representative_id = ${repParam} OR delivery_rep_id = ${repParam})`);
      if (repRouteScope?.active) {
        const routeIds = Array.from(repRouteScope.allowedRouteIds || []);
        if (routeIds.length === 0) return [];
        const routeParams = routeIds.map((rid) => {
          params.push(String(rid));
          import { getPool, withTransaction } from '../postgres.js';
import {
  withJsonTransaction,
  nextJsonSequence,
  readJsonDatabase,
} from '../jsonLedger.js';
import { generateServerId } from '../../utils/crypto.js';
import { AppError, nowIso, todayIso, round2, round3, getUnitSellingPrice, getUnitFactor, canViewCashboxBalances, sanitizeInvoiceForRepresentative, buildPgInPredicate } from '../../utils/errors.js';
import {
  buildScopedIdemKey,
  findPgIdempotency,
  savePgIdempotency,
  findJsonIdempotency,
  saveJsonIdempotency,
} from '../../utils/idempotency.js';
import { isPgMode, mapPgOrderRow, mapPgCustomerRow, isoDateOnly, isoTimestamp } from './mode.js';
import { recordAuditLog } from './authStore.js';
import { emitCentralNotification } from '../../utils/notificationService.js';
import {
  createInvoiceInsidePgTx,
  createInvoiceInsideJsonTx,
  addInvoicePaymentPgTx,
  addInvoicePaymentJsonTx,
} from './invoicesStore.js';
import {
  getRepresentativeByUserId,
  getSystemSettingsSafe,
} from './catalogStore.js';
import { getRepRouteScope, canRepAccessCustomerByRoute } from './routesStore.js';
import {
  getPublishedStorefront,
  resolveActiveStorefrontPromo,
} from './storefrontStore.js';
import {
  getRawPublishedMarketingData,
  buildMarketingLookup,
  evaluateCartPricingAndOffers,
  loadOfferUsageStatsPgTx,
  loadOfferUsageStatsJson,
  syncOrderOfferRedemptionsPgTx,
  syncOrderOfferRedemptionsJsonTx,
  updateOfferRedemptionsForOrderStatusPgTx,
  updateOfferRedemptionsForOrderStatusJsonTx,
} from './marketingStore.js';
import {
  resolveActorIdentityPgTx,
  resolveActorIdentityJsonTx,
} from '../identityManager.js';
import {
  withInventoryLock,
  aggregateRequestedBaseQtyByProduct,
  validateSalesAvailabilityPgTx,
  validateSalesAvailabilityJsonTx,
} from '../../utils/stockAvailabilityGuard.js';
import {
  assertCustomerOrderMeetsMinimumPgTx,
  assertCustomerOrderMeetsMinimumJsonTx,
} from './minOrderStore.js';

function collectOrderLockProductIds(baseProductIds = [], marketingLookup = null) {
  const set = new Set((Array.isArray(baseProductIds) ? baseProductIds : []).filter(Boolean));
  for (const off of marketingLookup?.offers || []) {
    if (!off || off.isActive === false || off.isPublished === false) continue;
    for (const bi of off.bundleItems || []) {
      if (bi?.productId) set.add(bi.productId);
    }
    for (const pid of off.targetProductIds || []) {
      if (pid) set.add(pid);
    }
  }
  return Array.from(set);
}

async function loadOrderCandidateProductsPgTx(client, candidateProductIds = []) {
  const cleanIds = Array.from(new Set((candidateProductIds || []).filter(Boolean)));
  const productsById = new Map();
  if (cleanIds.length === 0) return productsById;
  const pParams = [];
  const pPred = buildPgInPredicate('id', cleanIds, pParams);
  const uParams = [];
  const uPred = buildPgInPredicate('product_id', cleanIds, uParams);
  const [pRes, uRes] = await Promise.all([
    client.query(`SELECT * FROM products WHERE ${pPred}`, pParams),
    client.query(`SELECT * FROM product_units WHERE ${uPred}`, uParams),
  ]);
  const unitsByProd = new Map();
  for (const u of uRes.rows) {
    const list = unitsByProd.get(u.product_id) || [];
    list.push({
      name: u.name,
      conversionFactor: Number(u.conversion_factor || 1),
      purchasePrice: Number(u.purchase_price || 0),
      sellingPrice: Number(u.selling_price || 0),
      wholesaleSellingPrice:
        u.wholesale_selling_price !== null && u.wholesale_selling_price !== undefined
          ? Number(u.wholesale_selling_price)
          : undefined,
      retailSellingPrice:
        u.retail_selling_price !== null && u.retail_selling_price !== undefined
          ? Number(u.retail_selling_price)
          : undefined,
    });
    unitsByProd.set(u.product_id, list);
  }
  for (const prod of pRes.rows) {
    productsById.set(prod.id, {
      id: prod.id,
      code: prod.code,
      name: prod.name,
      status: prod.status,
      brandId: prod.brand_id || undefined,
      baseUnit: prod.base_unit,
      purchasePrice: Number(prod.purchase_price || 0),
      sellingPrice: Number(prod.selling_price || 0),
      wholesaleSellingPrice:
        prod.wholesale_selling_price !== null && prod.wholesale_selling_price !== undefined
          ? Number(prod.wholesale_selling_price)
          : undefined,
      retailSellingPrice:
        prod.retail_selling_price !== null && prod.retail_selling_price !== undefined
          ? Number(prod.retail_selling_price)
          : undefined,
      wholesaleTiers: Array.isArray(prod.wholesale_tiers) ? prod.wholesale_tiers : [],
      units: unitsByProd.get(prod.id) || [],
    });
  }
  return productsById;
}

function normalizeStatusFilter(rawStatus) {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (!s || s === 'all') return '';
  if (s === 'new') return 'pending';
  return s;
}

function sanitizeAdvancePaymentForViewer(adv, viewer = null) {
  if (!adv) return adv;
  if (canViewCashboxBalances(viewer)) return adv;
  const { cashboxId: _cid, cashbox_id: _cidSnake, cashboxName: _cn, cashbox_name: _cnSnake, ...safe } = adv;
  return safe;
}

export function resolveCustomerDisplayOrderMeta(rawStatus, hasInvoice = false) {
  const s = String(rawStatus || 'pending').trim().toLowerCase();
  if (s === 'rejected') {
    return { customerDisplayStatus: 'rejected', customerDisplayLabel: 'تم رفض الطلب' };
  }
  if (s === 'cancelled' || s === 'canceled') {
    return { customerDisplayStatus: 'cancelled', customerDisplayLabel: 'تم إلغاء الطلب' };
  }
  if (s === 'delivery_failed') {
    return { customerDisplayStatus: 'delivery_failed', customerDisplayLabel: 'تعذر تسليم الطلب' };
  }
  if (
    hasInvoice ||
    ['invoice_approved', 'converted', 'invoiced', 'preparing', 'ready_for_delivery', 'rep_assigned', 'out_for_delivery', 'delivered', 'collected', 'closed', 'completed'].includes(s)
  ) {
    return { customerDisplayStatus: 'invoice_approved', customerDisplayLabel: 'تم اعتماد الفاتورة' };
  }
  if (['approved', 'reviewed', 'confirmed'].includes(s)) {
    return { customerDisplayStatus: 'reviewed', customerDisplayLabel: 'تمت المراجعة' };
  }
  return { customerDisplayStatus: 'pending_review', customerDisplayLabel: 'طلبك قيد المراجعة' };
}

export function attachCustomerDisplayOrderMeta(ord) {
  if (!ord || typeof ord !== 'object') return ord;
  const meta = resolveCustomerDisplayOrderMeta(ord.status, Boolean(ord.invoiceId));
  return { ...ord, ...meta };
}

function sanitizeCustomerVisibleOrder(order) {
  if (!order || typeof order !== 'object') return order;
  const safeOrder = { ...order };
  for (const key of [
    'salesRouteId', 'salesRouteName', 'sales_route_id', 'sales_route_name',
    'routeId', 'routeName', 'route_id', 'route_name',
    'routeAssignmentStatus', 'route_assignment_status', 'proposedRouteId', 'proposed_route_id',
    'representativeId', 'representativeName', 'representativePhone',
    'representative_id', 'representative_name', 'representative_phone', 'representative',
    'deliveryRepId', 'deliveryRepName', 'deliveryRepPhone',
    'delivery_rep_id', 'delivery_rep_name', 'delivery_rep_phone',
    'assignedRepId', 'assignedRepName', 'assignedRepPhone', 'assignedRep',
    'assigned_rep_id', 'assigned_rep_name', 'assigned_rep_phone',
    'driverName', 'driverPhone', 'driver_name', 'driver_phone',
    'assignedByName', 'assigned_by_name', 'approvedByName', 'approved_by_name',
    'reviewedBy', 'reviewed_by', 'reviewedByName', 'reviewed_by_name',
    'linkedRepTransferId', 'linkedRepTransferNumber',
    'linked_rep_transfer_id', 'linked_rep_transfer_number',
    'deliveryNotes', 'delivery_notes', 'deliveryNotesInternal', 'delivery_notes_internal',
    'deliveryProof', 'delivery_proof', 'deliveryRecipientName', 'delivery_recipient_name',
    'internalNotes', 'internal_notes', 'rejectionReason', 'rejection_reason',
    'submittedByName',
  ]) delete safeOrder[key];

  const statusHistory = Array.isArray(order.statusHistory) ? order.statusHistory : [];
  const paymentsHistory = Array.isArray(order.paymentsHistory) ? order.paymentsHistory : [];
  return {
    ...safeOrder,
    submittedByName: '',
    statusHistory: statusHistory.map((event) => ({
      id: event?.id,
      fromStatus: event?.fromStatus || null,
      toStatus: event?.toStatus,
      changedByName: '',
      reason: event?.toStatus === 'rejected'
        ? 'تم رفض الطلب من الإدارة'
        : event?.toStatus === 'cancelled'
          ? 'تم إلغاء الطلب'
          : undefined,
      changedAt: event?.changedAt,
    })),
    paymentsHistory: paymentsHistory.map((payment) => {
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
    }),
  };
}

function enrichOrderCollection(orders, invoiceMap = new Map(), advPaymentsMap = new Map(), viewer = null) {
  const hideCashboxMeta = Boolean(viewer && !canViewCashboxBalances(viewer));
  return (orders || []).map((ord) => {
    const items = (ord.items || []).map(({ productImage: _ignoredImg, ...it }) => ({
      ...it,
    }));
    const computedTotal = items.reduce(
      (sum, it) => sum + Number(it.unitPrice || 0) * Number(it.quantity || 0),
      0
    );
    const hasOfferMetadata =
      Number(ord.cartOfferDiscount || 0) > 0 || Number(ord.offerDiscountTotal || 0) > 0;
    const totalAmount =
      Number(ord.totalAmount || 0) > 0 || hasOfferMetadata
        ? round2(ord.totalAmount || 0)
        : round2(computedTotal);
    const advancePaidAmount = round2(ord.advancePaidAmount || 0);
    const linkedInv = ord.invoiceId ? invoiceMap.get(ord.invoiceId) : null;
    const advList = advPaymentsMap.get(ord.id) || [];

    const invoiceTotal = linkedInv ? round2(linkedInv.grandTotal || totalAmount) : totalAmount;
    const invoicePaidAmount = linkedInv
      ? round2(linkedInv.paidAmount || 0)
      : round2(Math.max(advancePaidAmount, Number(ord.collectedAmount || 0)));
    const invoiceRemainingAmount = linkedInv
      ? round2(linkedInv.remainingAmount ?? Math.max(0, invoiceTotal - invoicePaidAmount))
      : Math.max(0, round2(invoiceTotal - invoicePaidAmount));
    const paymentStatus =
      invoiceTotal > 0 && invoiceRemainingAmount <= 0.009
        ? 'paid'
        : invoicePaidAmount > 0.009
        ? 'partial'
        : 'unpaid';

    const paymentsHistory = [
      ...advList.map((a) => ({
        id: a.id,
        type: 'advance',
        paymentNumber: a.paymentNumber || a.payment_number,
        amount: round2(a.amount || 0),
        date: String(a.date || '').split('T')[0],
        paymentMethod: a.paymentMethod || a.payment_method || 'cash',
        cashboxName: hideCashboxMeta ? '' : (a.cashboxName || a.cashbox_name || ''),
        notes: a.notes || 'دفعة مقدمة على الطلب',
        createdBy: a.createdBy || a.created_by || '',
        createdAt: a.createdAt || a.created_at || '',
      })),
      ...((linkedInv?.payments || []).map((p) => ({
        id: p.id,
        type: 'invoice_payment',
        paymentNumber: p.invoiceNumber || linkedInv.invoiceNumber,
        amount: round2(p.amount || 0),
        date: String(p.date || '').split('T')[0],
        paymentMethod: p.paymentMethod || 'cash',
        cashboxName: hideCashboxMeta ? '' : (p.cashboxName || ''),
        notes: p.notes || 'دفعة مسجلة على الفاتورة',
        createdBy: p.createdBy || '',
        createdAt: p.createdAt || '',
      }))),
    ].sort((a, b) => String(a.createdAt || a.date || '').localeCompare(String(b.createdAt || b.date || '')));

    const remainingAmount = linkedInv
      ? invoiceRemainingAmount
      : Math.max(0, round2(totalAmount - advancePaidAmount));
    const requesterType =
      ord.requesterType || (ord.representativeId ? 'representative' : 'customer');
    const submittedByName =
      ord.submittedByName || ord.representativeName || ord.customerName || '';
    const displayMeta = resolveCustomerDisplayOrderMeta(ord.status, Boolean(ord.invoiceId));
    return {
      ...ord,
      customerDisplayStatus: displayMeta.customerDisplayStatus,
      customerDisplayLabel: displayMeta.customerDisplayLabel,
      requesterType,
      submittedByName,
      totalAmount,
      advancePaidAmount,
      collectedAmount: round2(ord.collectedAmount || 0),
      remainingAmount,
      invoiceTotal,
      invoicePaidAmount,
      invoiceRemainingAmount,
      paymentStatus,
      paymentsHistory,
      items,
    };
  });
}

function matchesOrderFilters(ord, filters = {}) {
  const cleanStatus = normalizeStatusFilter(filters.status);
  if (cleanStatus && ord.status !== cleanStatus) return false;

  if (filters.requesterType && filters.requesterType !== 'all') {
    const type = ord.requesterType || (ord.representativeId ? 'representative' : 'customer');
    if (type !== filters.requesterType) return false;
  }

  const createdDay = String(ord.createdAt || '').slice(0, 10);
  if (filters.dateFrom && createdDay && createdDay < filters.dateFrom) return false;
  if (filters.dateTo && createdDay && createdDay > filters.dateTo) return false;

  if (filters.search && String(filters.search).trim()) {
    const q = String(filters.search).trim().toLowerCase();
    const haystack = [
      ord.requestNumber,
      ord.customerName,
      ord.shopName,
      ord.submittedByName,
      ord.representativeName,
      ord.customerPhone,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (!haystack.includes(q)) return false;
  }

  return true;
}

export async function listOrders(authContext, filters = {}) {
  const actor = authContext.user;
  const isCustomer = actor.role === 'customer';
  const isRep = actor.role === 'representative';
  const isSalesManager = actor.role === 'admin' || Boolean(actor.permissions?.canManageSales);

  if (!isCustomer && !isRep && !isSalesManager) {
    return [];
  }

  const targetCustomerId = isCustomer ? authContext.customerProfile?.id || null : filters.customerId || null;
  if (isCustomer && !targetCustomerId) {
    return [];
  }

  let rep = null;
  let repRouteScope = null;
  if (isRep) {
    rep = authContext.representativeProfile || (await getRepresentativeByUserId(actor.id));
    if (!rep) return [];
    repRouteScope = await getRepRouteScope(rep);
  }

  const cleanStatus = normalizeStatusFilter(filters.status);

  if (await isPgMode()) {
    const pool = getPool();
    const params = [];
    const clauses = [];
    if (targetCustomerId) {
      params.push(targetCustomerId);
      clauses.push(`customer_id = $${params.length}`);
    }
    if (isRep) {
      params.push(actor.id);
      const userParam = `$${params.length}`;
      params.push(rep.id);
      const repParam = `$${params.length}`;
      clauses.push(`(user_id = ${userParam} OR representative_id = ${repParam} OR delivery_rep_id = ${repParam})`);
      if (repRouteScope?.active) {
        const routeIds = Array.from(repRouteScope.allowedRouteIds || []);
        if (routeIds.length === 0) return [];
        const routeParams = routeIds.map((rid) => {
          params.push(String(rid));
          return `$${params.length}`;
        });
        clauses.push(
          `customer_id IN (SELECT id FROM customers WHERE sales_route_id IN (${routeParams.join(',')}) AND account_status = 'active')`
        );
      } else {
        // With no configured routes, reps may only see customers not assigned to an orphaned/legacy route.
        clauses.push(`customer_id IN (SELECT id FROM customers WHERE sales_route_id IS NULL OR BTRIM(sales_route_id) = '')`);
      }
    }
    if (cleanStatus) {
      params.push(cleanStatus);
      clauses.push(`status = $${params.length}`);
    }
    if (filters.requesterType && filters.requesterType !== 'all') {
      params.push(filters.requesterType);
      clauses.push(`requester_type = $${params.length}`);
    }
    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const ordRes = await pool.query(`SELECT * FROM customer_item_orders ${whereSql} ORDER BY created_at DESC`, params);
    if (ordRes.rows.length === 0) return [];

    const ordIds = ordRes.rows.map((r) => r.id);
    const invIds = Array.from(new Set(ordRes.rows.map((r) => r.invoice_id).filter(Boolean)));
    const ordItemsParams = [];
    const ordItemsPred = buildPgInPredicate('order_id', ordIds, ordItemsParams);
    const ordHistParams = [];
    const ordHistPred = buildPgInPredicate('order_id', ordIds, ordHistParams);
    const ordAdvParams = [];
    const ordAdvPred = buildPgInPredicate('order_id', ordIds, ordAdvParams);
    const invParams = [];
    const invPred = invIds.length ? buildPgInPredicate('id', invIds, invParams) : '';
    const invPayParams = [];
    const invPayPred = invIds.length ? buildPgInPredicate('invoice_id', invIds, invPayParams) : '';

    const [itemsRes, histRes, prodImgRes, advPayRes, invRes, invPayRes] = await Promise.all([
      pool.query(`SELECT * FROM customer_item_order_items WHERE ${ordItemsPred}`, ordItemsParams),
      pool.query(
        `SELECT * FROM order_status_history WHERE ${ordHistPred} ORDER BY changed_at ASC`,
        ordHistParams
      ),
      Promise.resolve({ rows: [] }),
      pool.query(`SELECT * FROM order_advance_payments WHERE ${ordAdvPred} ORDER BY created_at ASC`, ordAdvParams),
      invIds.length
        ? pool.query(`SELECT id, invoice_number, grand_total, paid_amount, remaining_amount FROM invoices WHERE ${invPred}`, invParams)
        : Promise.resolve({ rows: [] }),
      invIds.length
        ? pool.query(`SELECT * FROM invoice_payments WHERE ${invPayPred} ORDER BY created_at ASC`, invPayParams)
        : Promise.resolve({ rows: [] }),
    ]);

    const invPaymentsMap = new Map();
    for (const p of invPayRes.rows) {
      const l = invPaymentsMap.get(p.invoice_id) || [];
      l.push({
        id: p.id,
        invoiceNumber: p.invoice_number,
        amount: Number(p.amount || 0),
        date: isoDateOnly(p.date),
        paymentMethod: p.payment_method,
        cashboxName: p.cashbox_name,
        notes: p.notes || '',
        createdBy: p.created_by,
        createdAt: isoTimestamp(p.created_at),
      });
      invPaymentsMap.set(p.invoice_id, l);
    }

    const invoiceMap = new Map();
    for (const inv of invRes.rows) {
      invoiceMap.set(inv.id, {
        id: inv.id,
        invoiceNumber: inv.invoice_number,
        grandTotal: Number(inv.grand_total || 0),
        paidAmount: Number(inv.paid_amount || 0),
        remainingAmount: Number(inv.remaining_amount || 0),
        payments: invPaymentsMap.get(inv.id) || [],
      });
    }

    const advPaymentsMap = new Map();
    for (const a of advPayRes.rows) {
      const l = advPaymentsMap.get(a.order_id) || [];
      l.push({
        ...a,
        date: isoDateOnly(a.date),
        createdAt: isoTimestamp(a.created_at),
      });
      advPaymentsMap.set(a.order_id, l);
    }

    const itemsMap = new Map();
    for (const it of itemsRes.rows) {
      const list = itemsMap.get(it.order_id) || [];
      list.push(it);
      itemsMap.set(it.order_id, list);
    }
    const histMap = new Map();
    for (const h of histRes.rows) {
      const list = histMap.get(h.order_id) || [];
      list.push(h);
      histMap.set(h.order_id, list);
    }

    const list = enrichOrderCollection(
      ordRes.rows.map((r) => mapPgOrderRow(r, itemsMap.get(r.id) || [], histMap.get(r.id) || [])),
      invoiceMap,
      advPaymentsMap,
      actor
    );
    const filtered = list.filter((o) => matchesOrderFilters(o, filters));
    return isCustomer ? filtered.map(sanitizeCustomerVisibleOrder) : filtered;
  }

  const db = readJsonDatabase();
  const invoiceMap = new Map((db.invoices || []).map((inv) => [inv.id, inv]));
  const advPaymentsMap = new Map();
  for (const a of db.orderAdvancePayments || []) {
    const l = advPaymentsMap.get(a.orderId) || [];
    l.push(a);
    advPaymentsMap.set(a.orderId, l);
  }

  const scoped = (db.customerItemOrders || [])
    .filter((o) => {
      if (targetCustomerId && o.customerId !== targetCustomerId) return false;
      if (isRep) {
        const ownedByRepUser =
          o.userId === actor.id ||
          (rep && (o.representativeId === rep.id || o.deliveryRepId === rep.id));
        if (!ownedByRepUser) return false;
        const cust = (db.customers || []).find((c) => c.id === o.customerId);
        if (!canRepAccessCustomerByRoute(
          { salesRouteId: cust?.salesRouteId || cust?.sales_route_id || null, accountStatus: cust?.accountStatus || cust?.account_status || cust?.status },
          repRouteScope
        )) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

  const filtered = enrichOrderCollection(scoped, invoiceMap, advPaymentsMap, actor).filter((o) =>
    matchesOrderFilters(o, filters)
  );
  return isCustomer ? filtered.map(sanitizeCustomerVisibleOrder) : filtered;
}

export async function getOrderById(orderId, authContext) {
  const actor = authContext.user;
  const isCustomer = actor.role === 'customer';
  const isRep = actor.role === 'representative';
  const isSalesManager = actor.role === 'admin' || Boolean(actor.permissions?.canManageSales);

  if (!isCustomer && !isRep && !isSalesManager) {
    throw new AppError(403, 'غير مصرح لك بالوصول إلى طلبات العملاء والمندوبين', 'FORBIDDEN_ORDER_ACCESS');
  }

  if (await isPgMode()) {
    const pool = getPool();
    const ordRes = await pool.query(`SELECT * FROM customer_item_orders WHERE id = $1 LIMIT 1`, [orderId]);
    const row = ordRes.rows[0];
    if (!row) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');

    if (isCustomer && row.customer_id !== authContext.customerProfile?.id) {
      throw new AppError(403, 'غير مصرح لك بعرض طلبات عميل آخر', 'FORBIDDEN_ORDER_ACCESS');
    }
    if (isRep) {
      const rep = authContext.representativeProfile || (await getRepresentativeByUserId(actor.id));
      const ownedByRep =
        row.user_id === actor.id ||
        (rep && (row.representative_id === rep.id || row.delivery_rep_id === rep.id));
      if (!ownedByRep) {
        throw new AppError(403, 'غير مصرح لك بعرض طلبات غير مخصصة لك', 'FORBIDDEN_ORDER_ACCESS');
      }
      const scope = await getRepRouteScope(rep);
      const custRes = await pool.query(
        'SELECT sales_route_id, account_status FROM customers WHERE id = $1 LIMIT 1',
        [row.customer_id]
      );
      const customerRow = custRes.rows[0];
      if (!canRepAccessCustomerByRoute(
        { salesRouteId: customerRow?.sales_route_id || null, accountStatus: customerRow?.account_status },
        scope
      )) {
        throw new AppError(403, 'هذا الطلب خارج خط السير المخصص لك', 'FORBIDDEN_CUSTOMER_ROUTE');
      }
    }

    const [itemsRes, histRes, _prodImgUnused, advPayRes, invRes, invPayRes] = await Promise.all([
      pool.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]),
      pool.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]),
      Promise.resolve({ rows: [] }),
      pool.query(`SELECT * FROM order_advance_payments WHERE order_id = $1 ORDER BY created_at ASC`, [orderId]),
      row.invoice_id
        ? pool.query(`SELECT id, invoice_number, grand_total, paid_amount, remaining_amount FROM invoices WHERE id = $1`, [row.invoice_id])
        : Promise.resolve({ rows: [] }),
      row.invoice_id
        ? pool.query(`SELECT * FROM invoice_payments WHERE invoice_id = $1 ORDER BY created_at ASC`, [row.invoice_id])
        : Promise.resolve({ rows: [] }),
    ]);
    const invoiceMap = new Map();
    if (invRes.rows[0]) {
      const inv = invRes.rows[0];
      invoiceMap.set(inv.id, {
        id: inv.id,
        invoiceNumber: inv.invoice_number,
        grandTotal: Number(inv.grand_total || 0),
        paidAmount: Number(inv.paid_amount || 0),
        remainingAmount: Number(inv.remaining_amount || 0),
        payments: invPayRes.rows.map((p) => ({
          id: p.id,
          invoiceNumber: p.invoice_number,
          amount: Number(p.amount || 0),
          date: isoDateOnly(p.date),
          paymentMethod: p.payment_method,
          cashboxName: p.cashbox_name,
          notes: p.notes || '',
          createdBy: p.created_by,
          createdAt: isoTimestamp(p.created_at),
        })),
      });
    }
    const advPaymentsMap = new Map();
    advPaymentsMap.set(
      orderId,
      advPayRes.rows.map((a) => ({ ...a, date: isoDateOnly(a.date), createdAt: isoTimestamp(a.created_at) }))
    );
    const detailedOrder = enrichOrderCollection(
      [mapPgOrderRow(row, itemsRes.rows, histRes.rows)],
      invoiceMap,
      advPaymentsMap,
      actor
    )[0];
    return isCustomer ? sanitizeCustomerVisibleOrder(detailedOrder) : detailedOrder;
  }

  const db = readJsonDatabase();
  const order = db.customerItemOrders.find((o) => o.id === orderId);
  if (!order) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
  if (isCustomer && order.customerId !== authContext.customerProfile?.id) {
    throw new AppError(403, 'غير مصرح لك بعرض طلبات عميل آخر', 'FORBIDDEN_ORDER_ACCESS');
  }
  if (isRep) {
    const rep = authContext.representativeProfile || (await getRepresentativeByUserId(actor.id));
    const ownedByRep =
      order.userId === actor.id ||
      (rep && (order.representativeId === rep.id || order.deliveryRepId === rep.id));
    if (!ownedByRep) {
      throw new AppError(403, 'غير مصرح لك بعرض طلبات غير مخصصة لك', 'FORBIDDEN_ORDER_ACCESS');
    }
    const scope = await getRepRouteScope(rep);
    const cust = (db.customers || []).find((c) => c.id === order.customerId);
    if (!canRepAccessCustomerByRoute(
      { salesRouteId: cust?.salesRouteId || cust?.sales_route_id || null, accountStatus: cust?.status || cust?.accountStatus },
      scope
    )) {
      throw new AppError(403, 'هذا الطلب خارج خط السير المخصص لك', 'FORBIDDEN_CUSTOMER_ROUTE');
    }
  }
  const invoiceMap = new Map((db.invoices || []).map((inv) => [inv.id, inv]));
  const advPaymentsMap = new Map([
    [orderId, (db.orderAdvancePayments || []).filter((a) => a.orderId === orderId)],
  ]);
  const detailedOrder = enrichOrderCollection([order], invoiceMap, advPaymentsMap, actor)[0];
  return isCustomer ? sanitizeCustomerVisibleOrder(detailedOrder) : detailedOrder;
}

export async function createCustomerOrder(payload, authContext) {
  const actor = authContext.user;
  const isCustomer = actor.role === 'customer';
  const isRep = actor.role === 'representative';
  const settings = await getSystemSettingsSafe();

  if (isCustomer && settings.mobileConfig?.enableCustomerApp === false) {
    throw new AppError(403, 'استقبال طلبات العملاء من تطبيق الموبايل متوقف حاليًا من إعدادات الإدارة', 'CUSTOMER_APP_DISABLED');
  }
  if (isRep && settings.mobileConfig?.enableRepApp === false) {
    throw new AppError(403, 'بوابة المندوبين من تطبيق الموبايل متوقفة حاليًا من إعدادات الإدارة', 'REP_APP_DISABLED');
  }

  const requesterType = isCustomer ? 'customer' : isRep ? 'representative' : 'staff';

  // Strictly determine authoritative customerId — NEVER trust client customerId for customer accounts
  const targetCustomerId = isCustomer ? authContext.customerProfile?.id : payload.customerId;
  if (!targetCustomerId) {
    throw new AppError(
      400,
      isCustomer
        ? 'حسابك غير مربوط بملف عميل في الدليل بعد. يرجى التواصل مع الإدارة لإتمام الربط.'
        : 'يرجى تحديد العميل المطلوب إنشاء الطلب له',
      'CUSTOMER_PROFILE_REQUIRED'
    );
  }

  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  if (rawItems.length === 0) {
    throw new AppError(400, 'يجب إضافة صنف واحد على الأقل إلى السلة', 'EMPTY_ORDER_ITEMS');
  }

  const idempotencyKey = payload.idempotencyKey ? String(payload.idempotencyKey).trim().slice(0, 128) : null;
  const now = nowIso();
  const orderId = generateServerId('ORD');
  const lockProductIds = rawItems.map((i) => i?.productId).filter(Boolean);
  const [publishedStorefront, rawMarketing] = await Promise.all([
    getPublishedStorefront(),
    getRawPublishedMarketingData(),
  ]);
  const publishedMarketingLookup = buildMarketingLookup(rawMarketing);
  const allLockProductIds = collectOrderLockProductIds(lockProductIds, publishedMarketingLookup);

  if (await isPgMode()) {
    const result = await withInventoryLock(allLockProductIds, () => withTransaction(async (client) => {
      if (idempotencyKey) {
        const dup = await client.query(`SELECT * FROM customer_item_orders WHERE idempotency_key = $1 LIMIT 1`, [idempotencyKey]);
        if (dup.rows[0]) {
          const existingOrder = dup.rows[0];
          if (
            existingOrder.user_id !== actor.id ||
            existingOrder.customer_id !== targetCustomerId
          ) {
            throw new AppError(409, 'مفتاح منع التكرار مستخدم بالفعل لطلب آخر', 'IDEMPOTENCY_KEY_CONFLICT');
          }
          if (isRep) {
            const repProfile = authContext.representativeProfile || (await getRepresentativeByUserId(actor.id));
            if (!repProfile) throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
            await assertRepCustomerRouteAccessPgTx(client, existingOrder.customer_id, repProfile);
          }
          const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [existingOrder.id]);
          const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [existingOrder.id]);
          return { order: mapPgOrderRow(existingOrder, itemsRes.rows, histRes.rows), deduplicated: true };
        }
      }

      const custRes = await client.query(`SELECT * FROM customers WHERE id = $1 LIMIT 1`, [targetCustomerId]);
      const cust = custRes.rows[0];
      if (!cust) throw new AppError(404, 'ملف العميل غير موجود', 'CUSTOMER_NOT_FOUND');
      if (cust.status === 'blocked') throw new AppError(403, 'حساب العميل موقوف حاليًا ولا يمكنه إرسال طلبات', 'CUSTOMER_BLOCKED');
      if (isCustomer) {
        const accStatus = String(cust.account_status || 'active');
        if (accStatus === 'pending_activation' || accStatus === 'pending_review') {
          throw new AppError(403, 'حسابك بانتظار تفعيل الإدارة. يرجى التواصل مع خدمة العملاء لتفعيل الحساب قبل إرسال طلبات الشراء.', 'ACCOUNT_PENDING_ACTIVATION');
        }
        if (accStatus === 'rejected') {
          throw new AppError(403, 'تم رفض تفعيل حسابك. يرجى التواصل مع خدمة العملاء.', 'ACCOUNT_REJECTED');
        }
        if (accStatus === 'suspended') {
          throw new AppError(403, 'حسابك موقوف حاليًا ولا يمكنه إرسال طلبات شراء.', 'ACCOUNT_SUSPENDED');
        }
      }

      let repProfile = null;
      if (isRep) {
        repProfile = authContext.representativeProfile || (await client.query('SELECT id, name FROM representatives WHERE user_id = $1 LIMIT 1', [actor.id])).rows[0];
        if (!repProfile) {
          throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
        }
        await assertRepCustomerRouteAccessPgTx(client, cust.id, repProfile);
      }

      const customerPriceCtx = {
        id: cust.id,
        customerGroup: cust.customer_group || '',
        governorate: cust.governorate || '',
        area: cust.area || '',
        defaultSaleChannel: cust.default_sale_channel || 'wholesale',
        priceHistory: cust.price_history && typeof cust.price_history === 'object' ? cust.price_history : {},
      };

      const productsById = await loadOrderCandidateProductsPgTx(client, allLockProductIds);
      const candidateOfferIds = (publishedMarketingLookup.offers || []).map((o) => o.id).filter(Boolean);
      const cappedOfferIds = (publishedMarketingLookup.offers || [])
        .filter((o) => o && (o.maxTotalUses !== null && o.maxTotalUses !== undefined || o.maxUsesPerCustomer !== null && o.maxUsesPerCustomer !== undefined))
        .map((o) => o.id)
        .filter(Boolean);
      if (cappedOfferIds.length > 0) {
        const lockOffParams = [];
        const lockOffPred = buildPgInPredicate('id', cappedOfferIds, lockOffParams);
        await client.query(`SELECT id FROM marketing_offers WHERE ${lockOffPred} FOR UPDATE`, lockOffParams);
      }
      const usageStats = await loadOfferUsageStatsPgTx(client, candidateOfferIds, cust.id);

      const pricingEval = evaluateCartPricingAndOffers({
        items: rawItems,
        customerId: cust.id,
        customer: customerPriceCtx,
        saleChannel: payload.saleChannel || null,
        productsById,
        marketingLookup: publishedMarketingLookup,
        publishedStorefront,
        usageStats,
      });

      const resolvedItems = pricingEval.allItems.map((it) => ({
        id: generateServerId('OITM'),
        productId: it.productId,
        productCode: it.productCode || '',
        productName: it.productName || '',
        unit: it.unit,
        unitFactor: Number(it.unitFactor || 1),
        quantity: Number(it.quantity),
        unitPrice: round2(it.unitPrice || 0),
        regularUnitPrice: round2(it.regularUnitPrice ?? it.unitPrice ?? 0),
        offerDiscount: round2(it.offerDiscount || 0),
        appliedOfferId: it.appliedOfferId || undefined,
        isFreeGift: Boolean(it.isFreeGift),
        giftSourceOfferId: it.giftSourceOfferId || undefined,
      }));

      await validateSalesAvailabilityPgTx(client, {
        requestedBaseByProd: aggregateRequestedBaseQtyByProduct(resolvedItems),
        mode: 'order',
      });

      const totalAmount = pricingEval.grandTotal;
      await assertCustomerOrderMeetsMinimumPgTx(client, cust.id, totalAmount, { requesterType });

      const seqRes = await client.query(`SELECT nextval('seq_customer_order_no') AS n`);
      const seqNum = Number(seqRes.rows[0]?.n || 1);
      const requestNumber = `COR-${String(seqNum).padStart(5, '0')}`;

      const customerPhone = String(payload.customerPhone || cust.phone || '').trim();
      const shopName = String(payload.shopName || cust.shop_name || '').trim();
      const deliveryAddress = String(payload.deliveryAddress || cust.address || cust.shop_address || '').trim();
      const geoCoordinates = String(payload.geoCoordinates || cust.geo_coordinates || cust.map_location || '').trim();
      const sourcePlatform = String(payload.sourcePlatform || 'web').slice(0, 24);
      const originDeviceId = payload.originDeviceId ? String(payload.originDeviceId).slice(0, 64) : null;

      const ordActorCtx = await resolveActorIdentityPgTx(client, actor);
      let snapshotRouteId = cust.sales_route_id || null;
      let snapshotRouteName = '';
      if (snapshotRouteId) {
        const srRes = await client.query(`SELECT name FROM sales_routes WHERE id = $1 LIMIT 1`, [snapshotRouteId]);
        snapshotRouteName = srRes.rows[0]?.name || '';
      }
      await client.query(
        `INSERT INTO customer_item_orders (
          id, request_number, customer_id, user_id, requester_type, submitted_by_name,
          representative_id, representative_name, customer_name, customer_phone, shop_name,
          delivery_address, geo_coordinates, sales_route_id, sales_route_name, total_amount, advance_paid_amount, remaining_amount,
          sale_channel, subtotal_before_discount, offer_discount_total, cart_offer_id, cart_offer_discount, applied_offer_ids, applied_offers_snapshot,
          status, source_platform, origin_device_id, sync_status, notes, idempotency_key,
          actor_identity_id, actor_employee_id, acting_role, created_at, updated_at
        )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,0,$16,$17,$18,$19,$20,$21,$22,$23,'pending',$24,$25,'synced',$26,$27,$28,$29,$30,$31,$31)`,
        [
          orderId,
          requestNumber,
          cust.id,
          actor.id,
          requesterType,
          actor.fullName,
          repProfile?.id || null,
          repProfile?.name || '',
          cust.name,
          customerPhone,
          shopName,
          deliveryAddress,
          geoCoordinates,
          snapshotRouteId,
          snapshotRouteName,
          totalAmount,
          pricingEval.saleChannel,
          pricingEval.subtotalBeforeDiscount,
          pricingEval.offerDiscountTotal,
          pricingEval.cartOfferId || null,
          pricingEval.cartOfferDiscount,
          JSON.stringify(pricingEval.appliedOfferIds || []),
          JSON.stringify(pricingEval.appliedOffersSnapshot || []),
          sourcePlatform,
          originDeviceId,
          String(payload.notes || '').trim(),
          idempotencyKey,
          ordActorCtx.actorIdentityId || null,
          ordActorCtx.actorEmployeeId || null,
          ordActorCtx.actingRole || actor.role || null,
          now,
        ]
      );

      for (const it of resolvedItems) {
        await client.query(
          `INSERT INTO customer_item_order_items (
            id, order_id, product_id, product_code, product_name, product_image,
            unit, unit_factor, quantity, reference_unit_price,
            regular_unit_price, offer_discount, applied_offer_id, is_free_gift, gift_source_offer_id
          )
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            it.id,
            orderId,
            it.productId,
            it.productCode,
            it.productName,
            null,
            it.unit,
            it.unitFactor,
            it.quantity,
            it.unitPrice,
            it.regularUnitPrice,
            it.offerDiscount,
            it.appliedOfferId || null,
            Boolean(it.isFreeGift),
            it.giftSourceOfferId || null,
          ]
        );
      }

      if (pricingEval.appliedOffersSnapshot.length > 0) {
        await syncOrderOfferRedemptionsPgTx(client, {
          orderId,
          customerId: cust.id,
          appliedOffersSnapshot: pricingEval.appliedOffersSnapshot,
          status: 'reserved',
          now,
        });
      }

      const histId = generateServerId('OSH');
      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,NULL,'pending',$3,$4,$5,$6)`,
        [
          histId,
          orderId,
          actor.id,
          actor.fullName,
          isRep ? `إنشاء طلب جديد من المندوب (${repProfile?.name || actor.fullName})` : 'إنشاء طلب جديد من العميل',
          now,
        ]
      );

      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
      const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
      const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
      return { order: mapPgOrderRow(ordRes.rows[0], itemsRes.rows, histRes.rows), deduplicated: false };
    }));

    if (!result.deduplicated) {
      await recordAuditLog({
        userId: actor.id,
        userName: actor.fullName,
        action: `إرسال طلب ${isRep ? 'مندوب' : 'عميل'} جديد (${result.order.requestNumber})`,
        module: 'طلبات العملاء والمندوبين',
        recordId: result.order.id,
      });
      await emitCentralNotification({
        recipientRole: 'admin',
        type: 'new_customer_order',
        severity: 'info',
        title: `طلب شراء جديد (${result.order.requestNumber})`,
        body: `من: ${result.order.customerName || actor.fullName} — الإجمالي: ${result.order.totalAmount}`,
        entityType: 'order',
        entityId: result.order.id,
        actionRoute: 'orders',
        dedupKey: `ord-new-admin-${result.order.id}`,
        metadata: { orderId: result.order.id, requestNumber: result.order.requestNumber, customerId: result.order.customerId },
        alsoAdminNotification: true,
      }).catch(() => {});
      if (result.order.customerId) {
        await emitCentralNotification({
          recipientRole: 'customer',
          recipientUserId: isCustomer ? actor.id : result.order.userId || null,
          recipientCustomerId: result.order.customerId,
          type: 'order_received',
          severity: 'success',
          title: `تم استلام طلبك (${result.order.requestNumber})`,
          body: 'طلبك الآن قيد المراجعة من الإدارة وسنبلغك فور تحديث حالته.',
          entityType: 'order',
          entityId: result.order.id,
          actionRoute: 'orders',
          dedupKey: `ord-recv-cust-${result.order.id}`,
          metadata: { orderId: result.order.id, status: 'pending' },
        }).catch(() => {});
      }
    }
    return isCustomer ? { ...result, order: sanitizeCustomerVisibleOrder(result.order) } : result;
  }

  // JSON Ledger fallback
  const result = await withInventoryLock(allLockProductIds, () => withJsonTransaction(async (db) => {
    if (idempotencyKey) {
      const existing = db.customerItemOrders.find((o) => o.idempotencyKey === idempotencyKey);
      if (existing) {
        if (
          existing.userId !== actor.id ||
          existing.customerId !== targetCustomerId
        ) {
          throw new AppError(409, 'مفتاح منع التكرار مستخدم بالفعل لطلب آخر', 'IDEMPOTENCY_KEY_CONFLICT');
        }
        if (isRep) {
          const repProfile = authContext.representativeProfile || (db.representatives || []).find((r) => r.userId === actor.id);
          if (!repProfile) throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
          assertRepCustomerRouteAccessJsonTx(
            db,
            (db.customers || []).find((customer) => customer.id === existing.customerId),
            repProfile
          );
        }
        return { order: existing, deduplicated: true };
      }
    }

    const cust = db.customers.find((c) => c.id === targetCustomerId);
    if (!cust) throw new AppError(404, 'ملف العميل غير موجود', 'CUSTOMER_NOT_FOUND');
    if (cust.status === 'blocked') throw new AppError(403, 'حساب العميل موقوف حاليًا ولا يمكنه إرسال طلبات', 'CUSTOMER_BLOCKED');
    if (isCustomer) {
      const accStatus = String(cust.accountStatus || 'active');
      if (accStatus === 'pending_activation' || accStatus === 'pending_review') {
        throw new AppError(403, 'حسابك بانتظار تفعيل الإدارة. يرجى التواصل مع خدمة العملاء لتفعيل الحساب قبل إرسال طلبات الشراء.', 'ACCOUNT_PENDING_ACTIVATION');
      }
      if (accStatus === 'rejected') {
        throw new AppError(403, 'تم رفض تفعيل حسابك. يرجى التواصل مع خدمة العملاء.', 'ACCOUNT_REJECTED');
      }
      if (accStatus === 'suspended') {
        throw new AppError(403, 'حسابك موقوف حاليًا ولا يمكنه إرسال طلبات شراء.', 'ACCOUNT_SUSPENDED');
      }
    }

    let repProfile = null;
    if (isRep) {
      repProfile = authContext.representativeProfile || (db.representatives || []).find((r) => r.userId === actor.id);
      if (!repProfile) {
        throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
      }
      assertRepCustomerRouteAccessJsonTx(db, cust, repProfile);
    }

    const productsById = new Map((db.products || []).map((p) => [p.id, p]));
    const candidateOfferIds = (publishedMarketingLookup.offers || []).map((o) => o.id).filter(Boolean);
    const usageStats = loadOfferUsageStatsJson(db, candidateOfferIds, cust.id);

    const pricingEval = evaluateCartPricingAndOffers({
      items: rawItems,
      customerId: cust.id,
      customer: cust,
      saleChannel: payload.saleChannel || null,
      productsById,
      marketingLookup: publishedMarketingLookup,
      publishedStorefront,
      usageStats,
    });

    const resolvedItems = pricingEval.allItems.map((it) => ({
      productId: it.productId,
      productCode: it.productCode || '',
      productName: it.productName || '',
      unit: it.unit,
      unitFactor: Number(it.unitFactor || 1),
      quantity: Number(it.quantity),
      unitPrice: round2(it.unitPrice || 0),
      regularUnitPrice: round2(it.regularUnitPrice ?? it.unitPrice ?? 0),
      offerDiscount: round2(it.offerDiscount || 0),
      appliedOfferId: it.appliedOfferId || undefined,
      isFreeGift: Boolean(it.isFreeGift),
      giftSourceOfferId: it.giftSourceOfferId || undefined,
    }));

    validateSalesAvailabilityJsonTx(db, {
      requestedBaseByProd: aggregateRequestedBaseQtyByProduct(resolvedItems),
      mode: 'order',
    });

    const totalAmount = pricingEval.grandTotal;
    assertCustomerOrderMeetsMinimumJsonTx(db, cust.id, totalAmount, { requesterType });

    const seqNum = nextJsonSequence(db, 'customerOrderNo', db.customerItemOrders, 'requestNumber', /(\d+)$/);
    const requestNumber = `COR-${String(seqNum).padStart(5, '0')}`;

    const ordActorCtxJson = resolveActorIdentityJsonTx(db, actor);
    const snapshotRouteIdJson = cust.salesRouteId || undefined;
    const snapshotRouteNameJson = snapshotRouteIdJson
      ? ((db.salesRoutes || []).find((r) => r && r.id === snapshotRouteIdJson)?.name || undefined)
      : undefined;
    const newOrder = {
      id: orderId,
      requestNumber,
      customerId: cust.id,
      userId: actor.id,
      requesterType,
      submittedByName: actor.fullName,
      representativeId: repProfile?.id || undefined,
      representativeName: repProfile?.name || undefined,
      customerName: cust.name,
      customerPhone: String(payload.customerPhone || cust.phone || '').trim(),
      shopName: String(payload.shopName || cust.shopName || '').trim(),
      deliveryAddress: String(payload.deliveryAddress || cust.address || '').trim(),
      geoCoordinates: String(payload.geoCoordinates || cust.geoCoordinates || '').trim(),
      salesRouteId: snapshotRouteIdJson,
      salesRouteName: snapshotRouteNameJson,
      saleChannel: pricingEval.saleChannel,
      subtotalBeforeDiscount: pricingEval.subtotalBeforeDiscount,
      offerDiscountTotal: pricingEval.offerDiscountTotal,
      cartOfferId: pricingEval.cartOfferId || undefined,
      cartOfferDiscount: pricingEval.cartOfferDiscount,
      appliedOfferIds: pricingEval.appliedOfferIds || [],
      appliedOffersSnapshot: pricingEval.appliedOffersSnapshot || [],
      totalAmount,
      advancePaidAmount: 0,
      remainingAmount: totalAmount,
      collectedAmount: 0,
      items: resolvedItems,
      status: 'pending',
      sourcePlatform: String(payload.sourcePlatform || 'web').slice(0, 24),
      originDeviceId: payload.originDeviceId || undefined,
      syncStatus: 'synced',
      version: 1,
      notes: String(payload.notes || '').trim(),
      idempotencyKey: idempotencyKey || undefined,
      actorIdentityId: ordActorCtxJson.actorIdentityId,
      actorEmployeeId: ordActorCtxJson.actorEmployeeId,
      actingRole: ordActorCtxJson.actingRole,
      statusHistory: [
        {
          id: generateServerId('OSH'),
          fromStatus: null,
          toStatus: 'pending',
          changedByName: actor.fullName,
          reason: isRep ? `إنشاء طلب جديد من المندوب (${repProfile?.name || actor.fullName})` : 'إنشاء طلب جديد من العميل',
          changedAt: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };

    db.customerItemOrders.unshift(newOrder);
    if (pricingEval.appliedOffersSnapshot.length > 0) {
      syncOrderOfferRedemptionsJsonTx(db, {
        orderId,
        customerId: cust.id,
        appliedOffersSnapshot: pricingEval.appliedOffersSnapshot,
        status: 'reserved',
        now,
      });
    }
    return { order: newOrder, deduplicated: false };
  }));

  if (!result.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `إرسال طلب ${isRep ? 'مندوب' : 'عميل'} جديد (${result.order.requestNumber})`,
      module: 'طلبات العملاء والمندوبين',
      recordId: result.order.id,
    });
    await emitCentralNotification({
      recipientRole: 'admin',
      type: 'new_customer_order',
      severity: 'info',
      title: `طلب شراء جديد (${result.order.requestNumber})`,
      body: `من: ${result.order.customerName || actor.fullName} — الإجمالي: ${result.order.totalAmount}`,
      entityType: 'order',
      entityId: result.order.id,
      actionRoute: 'orders',
      dedupKey: `ord-new-admin-${result.order.id}`,
      metadata: { orderId: result.order.id, requestNumber: result.order.requestNumber, customerId: result.order.customerId },
      alsoAdminNotification: true,
    }).catch(() => {});
    if (result.order.customerId) {
      await emitCentralNotification({
        recipientRole: 'customer',
        recipientUserId: isCustomer ? actor.id : result.order.userId || null,
        recipientCustomerId: result.order.customerId,
        type: 'order_received',
        severity: 'success',
        title: `تم استلام طلبك (${result.order.requestNumber})`,
        body: 'طلبك الآن قيد المراجعة من الإدارة وسنبلغك فور تحديث حالته.',
        entityType: 'order',
        entityId: result.order.id,
        actionRoute: 'orders',
        dedupKey: `ord-recv-cust-${result.order.id}`,
        metadata: { orderId: result.order.id, status: 'pending' },
      }).catch(() => {});
    }
  }
  return isCustomer ? { ...result, order: sanitizeCustomerVisibleOrder(result.order) } : result;
}

function buildRepRouteScopeFromJson(db, repProfile) {
  const allRoutes = Array.isArray(db.salesRoutes) ? db.salesRoutes : [];
  if (allRoutes.length === 0) return { active: false, allowedRouteIds: new Set() };
  return {
    active: true,
    allowedRouteIds: new Set(
      allRoutes
        .filter((route) => route.status === 'active' && route.representativeId === repProfile?.id)
        .map((route) => route.id)
    ),
  };
}

function assertRepCustomerRouteAccess(customer, scope) {
  if (!canRepAccessCustomerByRoute(
    {
      salesRouteId: customer?.salesRouteId || customer?.sales_route_id || null,
      accountStatus: customer?.accountStatus || customer?.account_status || customer?.status || 'active',
    },
    scope
  )) {
    throw new AppError(403, 'لا يمكنك الوصول إلى عميل خارج خط السير المخصص لك', 'FORBIDDEN_CUSTOMER_ROUTE');
  }
}

async function assertRepCustomerRouteAccessPgTx(client, customerId, repProfile) {
  // Use the transaction's client rather than pool.query so a pool size of 1 cannot deadlock.
  const routesResult = await client.query('SELECT id, representative_id, status FROM sales_routes');
  const routes = routesResult.rows || [];
  const scope = routes.length === 0
    ? { active: false, allowedRouteIds: new Set() }
    : {
        active: true,
        allowedRouteIds: new Set(
          routes
            .filter((route) => route.status === 'active' && route.representative_id === repProfile?.id)
            .map((route) => route.id)
        ),
      };
  const result = await client.query(
    'SELECT sales_route_id, account_status FROM customers WHERE id = $1 LIMIT 1',
    [customerId]
  );
  assertRepCustomerRouteAccess(result.rows[0], scope);
}

function assertRepCustomerRouteAccessJsonTx(db, customer, repProfile) {
  assertRepCustomerRouteAccess(customer, buildRepRouteScopeFromJson(db, repProfile));
}

function assertPendingOrderOwnership(ord, authContext) {
  const actor = authContext.user;
  if (actor.role === 'customer') {
    const custId = authContext.customerProfile?.id;
    if (!custId || ord.customerId !== custId) {
      throw new AppError(403, 'غير مصرح لك بالوصول إلى طلب لا يخص حسابك', 'FORBIDDEN_ORDER_ACCESS');
    }
  } else if (actor.role === 'representative') {
    const repId = authContext.representativeProfile?.id;
    const isOwner = ord.userId === actor.id || (repId && ord.representativeId === repId);
    if (!isOwner) {
      throw new AppError(403, 'غير مصرح لك بتعديل أو إلغاء طلب لا يخصك', 'FORBIDDEN_ORDER_ACCESS');
    }
  } else if (actor.role !== 'admin' && !actor.permissions?.canManageSales) {
    throw new AppError(403, 'ليس لديك صلاحية تعديل هذا الطلب', 'FORBIDDEN');
  }
  if (ord.status !== 'pending') {
    throw new AppError(
      409,
      'لا يمكن تعديل أو إلغاء الطلب بعد بدء مراجعته أو اعتماده من الإدارة',
      'ORDER_ALREADY_PROCESSED'
    );
  }
}

export async function updateOwnPendingOrder(orderId, payload = {}, authContext) {
  const actor = authContext.user;
  const now = nowIso();
  const hasItems = payload.items !== undefined;
  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  if (hasItems && rawItems.length === 0) {
    throw new AppError(400, 'يجب إضافة صنف واحد على الأقل إلى الطلب', 'EMPTY_ORDER_ITEMS');
  }

  const lockUpdatePids = hasItems ? rawItems.map((i) => i?.productId).filter(Boolean) : [];
  const [updPublishedStorefront, rawUpdMarketing] = hasItems
    ? await Promise.all([getPublishedStorefront(), getRawPublishedMarketingData()])
    : [null, null];
  const updPublishedMarketingLookup = rawUpdMarketing ? buildMarketingLookup(rawUpdMarketing) : null;
  const allLockUpdatePids = hasItems ? collectOrderLockProductIds(lockUpdatePids, updPublishedMarketingLookup) : [];

  if (await isPgMode()) {
    const order = await withInventoryLock(allLockUpdatePids, () => withTransaction(async (client) => {
      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [orderId]);
      const row = ordRes.rows[0];
      if (!row) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
      assertPendingOrderOwnership(mapPgOrderRow(row, [], []), authContext);
      if (actor.role === 'representative') {
        const repProfile = authContext.representativeProfile || (await client.query('SELECT id, name FROM representatives WHERE user_id = $1 LIMIT 1', [actor.id])).rows[0];
        if (!repProfile) throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
        await assertRepCustomerRouteAccessPgTx(client, row.customer_id, repProfile);
      }
      if (actor.role === 'customer') {
        const custAccRes = await client.query(`SELECT account_status FROM customers WHERE id = $1 LIMIT 1`, [row.customer_id]);
        const accStatus = String(custAccRes.rows[0]?.account_status || 'active');
        if (accStatus === 'pending_activation' || accStatus === 'pending_review') {
          throw new AppError(403, 'حسابك بانتظار تفعيل الإدارة. لا يمكن تعديل أو تأكيد طلبات الشراء قبل التفعيل.', 'ACCOUNT_PENDING_ACTIVATION');
        }
        if (accStatus === 'rejected') {
          throw new AppError(403, 'تم رفض تفعيل حسابك. يرجى التواصل مع خدمة العملاء.', 'ACCOUNT_REJECTED');
        }
        if (accStatus === 'suspended') {
          throw new AppError(403, 'حسابك موقوف حاليًا.', 'ACCOUNT_SUSPENDED');
        }
      }

      let nextTotalAmount = Number(row.total_amount || 0);
      let nextSaleChannel = payload.saleChannel || row.sale_channel || 'wholesale';
      let nextSubtotalBeforeDiscount = Number(row.subtotal_before_discount || nextTotalAmount);
      let nextOfferDiscountTotal = Number(row.offer_discount_total || 0);
      let nextCartOfferId = row.cart_offer_id || null;
      let nextCartOfferDiscount = Number(row.cart_offer_discount || 0);
      let nextAppliedOfferIds = Array.isArray(row.applied_offer_ids) ? row.applied_offer_ids : [];
      let nextAppliedOffersSnapshot = Array.isArray(row.applied_offers_snapshot) ? row.applied_offers_snapshot : [];

      if (hasItems) {
        const custRowRes = await client.query(
          `SELECT id, price_history, customer_group, governorate, area, default_sale_channel FROM customers WHERE id = $1 LIMIT 1`,
          [row.customer_id]
        );
        const custRow = custRowRes.rows[0];
        const customerPriceCtx = custRow
          ? {
              id: custRow.id,
              customerGroup: custRow.customer_group || '',
              governorate: custRow.governorate || '',
              area: custRow.area || '',
              defaultSaleChannel: custRow.default_sale_channel || 'wholesale',
              priceHistory: custRow.price_history && typeof custRow.price_history === 'object' ? custRow.price_history : {},
            }
          : null;

        const productsById = await loadOrderCandidateProductsPgTx(client, allLockUpdatePids);
        const candidateOfferIds = (updPublishedMarketingLookup?.offers || []).map((o) => o.id).filter(Boolean);
        const cappedOfferIds = (updPublishedMarketingLookup?.offers || [])
          .filter((o) => o && (o.maxTotalUses !== null && o.maxTotalUses !== undefined || o.maxUsesPerCustomer !== null && o.maxUsesPerCustomer !== undefined))
          .map((o) => o.id)
          .filter(Boolean);
        if (cappedOfferIds.length > 0) {
          const lockOffParams = [];
          const lockOffPred = buildPgInPredicate('id', cappedOfferIds, lockOffParams);
          await client.query(`SELECT id FROM marketing_offers WHERE ${lockOffPred} FOR UPDATE`, lockOffParams);
        }
        const usageStats = await loadOfferUsageStatsPgTx(client, candidateOfferIds, row.customer_id, { excludeOrderId: orderId });

        const pricingEval = evaluateCartPricingAndOffers({
          items: rawItems,
          customerId: row.customer_id,
          customer: customerPriceCtx,
          saleChannel: payload.saleChannel || row.sale_channel || null,
          productsById,
          marketingLookup: updPublishedMarketingLookup,
          publishedStorefront: updPublishedStorefront,
          usageStats,
        });

        const resolvedItems = pricingEval.allItems.map((it) => ({
          id: generateServerId('OITM'),
          productId: it.productId,
          productCode: it.productCode || '',
          productName: it.productName || '',
          unit: it.unit,
          unitFactor: Number(it.unitFactor || 1),
          quantity: Number(it.quantity),
          unitPrice: round2(it.unitPrice || 0),
          regularUnitPrice: round2(it.regularUnitPrice ?? it.unitPrice ?? 0),
          offerDiscount: round2(it.offerDiscount || 0),
          appliedOfferId: it.appliedOfferId || undefined,
          isFreeGift: Boolean(it.isFreeGift),
          giftSourceOfferId: it.giftSourceOfferId || undefined,
        }));

        await validateSalesAvailabilityPgTx(client, {
          requestedBaseByProd: aggregateRequestedBaseQtyByProduct(resolvedItems),
          mode: 'order',
          excludeOrderId: orderId,
        });

        nextTotalAmount = pricingEval.grandTotal;
        await assertCustomerOrderMeetsMinimumPgTx(client, row.customer_id, nextTotalAmount, {
          requesterType: actor.role === 'customer' ? 'customer' : (row.requester_type || 'staff'),
        });
        nextSaleChannel = pricingEval.saleChannel;
        nextSubtotalBeforeDiscount = pricingEval.subtotalBeforeDiscount;
        nextOfferDiscountTotal = pricingEval.offerDiscountTotal;
        nextCartOfferId = pricingEval.cartOfferId || null;
        nextCartOfferDiscount = pricingEval.cartOfferDiscount;
        nextAppliedOfferIds = pricingEval.appliedOfferIds || [];
        nextAppliedOffersSnapshot = pricingEval.appliedOffersSnapshot || [];

        await client.query(`DELETE FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
        for (const it of resolvedItems) {
          await client.query(
            `INSERT INTO customer_item_order_items (
              id, order_id, product_id, product_code, product_name, product_image,
              unit, unit_factor, quantity, reference_unit_price,
              regular_unit_price, offer_discount, applied_offer_id, is_free_gift, gift_source_offer_id
            )
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
            [
              it.id,
              orderId,
              it.productId,
              it.productCode,
              it.productName,
              null,
              it.unit,
              it.unitFactor,
              it.quantity,
              it.unitPrice,
              it.regularUnitPrice,
              it.offerDiscount,
              it.appliedOfferId || null,
              Boolean(it.isFreeGift),
              it.giftSourceOfferId || null,
            ]
          );
        }
        await syncOrderOfferRedemptionsPgTx(client, {
          orderId,
          customerId: row.customer_id,
          appliedOffersSnapshot: nextAppliedOffersSnapshot,
          status: 'reserved',
          now,
        });
      }

      const advancePaid = round2(row.advance_paid_amount || 0);
      const nextRemaining = Math.max(0, round2(nextTotalAmount - advancePaid));
      await client.query(
        `UPDATE customer_item_orders SET
          customer_phone = $1, shop_name = $2, delivery_address = $3, geo_coordinates = $4,
          notes = $5, total_amount = $6, remaining_amount = $7,
          sale_channel = $8, subtotal_before_discount = $9, offer_discount_total = $10,
          cart_offer_id = $11, cart_offer_discount = $12, applied_offer_ids = $13, applied_offers_snapshot = $14,
          version = COALESCE(version, 1) + 1, updated_at = $15
         WHERE id = $16`,
        [
          payload.customerPhone !== undefined ? String(payload.customerPhone || '').trim() : (row.customer_phone || ''),
          payload.shopName !== undefined ? String(payload.shopName || '').trim() : (row.shop_name || ''),
          payload.deliveryAddress !== undefined ? String(payload.deliveryAddress || '').trim() : (row.delivery_address || ''),
          payload.geoCoordinates !== undefined ? String(payload.geoCoordinates || '').trim() : (row.geo_coordinates || ''),
          payload.notes !== undefined ? String(payload.notes || '').trim() : (row.notes || ''),
          nextTotalAmount,
          nextRemaining,
          nextSaleChannel,
          nextSubtotalBeforeDiscount,
          nextOfferDiscountTotal,
          nextCartOfferId,
          nextCartOfferDiscount,
          JSON.stringify(nextAppliedOfferIds),
          JSON.stringify(nextAppliedOffersSnapshot),
          now,
          orderId,
        ]
      );
      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,'pending','pending',$3,$4,$5,$6)`,
        [generateServerId('OSH'), orderId, actor.id, actor.fullName, 'تعديل تفاصيل الطلب قبل المراجعة', now]
      );

      const updated = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
      const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
      const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
      return mapPgOrderRow(updated.rows[0], itemsRes.rows, histRes.rows);
    }));

    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `تعديل تفاصيل الطلب المعلق (${order.requestNumber})`,
      module: 'طلبات العملاء والمندوبين',
      recordId: orderId,
    });
    return getOrderById(orderId, authContext);
  }

  const order = await withInventoryLock(allLockUpdatePids, () => withJsonTransaction(async (db) => {
    const ord = db.customerItemOrders.find((o) => o.id === orderId);
    if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
    assertPendingOrderOwnership(ord, authContext);
    if (actor.role === 'representative') {
      const repProfile = authContext.representativeProfile || (db.representatives || []).find((r) => r.userId === actor.id);
      if (!repProfile) throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
      assertRepCustomerRouteAccessJsonTx(db, (db.customers || []).find((c) => c.id === ord.customerId), repProfile);
    }
    if (actor.role === 'customer') {
      const custAcc = db.customers.find((c) => c.id === ord.customerId);
      const accStatus = String(custAcc?.accountStatus || 'active');
      if (accStatus === 'pending_activation' || accStatus === 'pending_review') {
        throw new AppError(403, 'حسابك بانتظار تفعيل الإدارة. لا يمكن تعديل أو تأكيد طلبات الشراء قبل التفعيل.', 'ACCOUNT_PENDING_ACTIVATION');
      }
      if (accStatus === 'rejected') {
        throw new AppError(403, 'تم رفض تفعيل حسابك. يرجى التواصل مع خدمة العملاء.', 'ACCOUNT_REJECTED');
      }
      if (accStatus === 'suspended') {
        throw new AppError(403, 'حسابك موقوف حاليًا.', 'ACCOUNT_SUSPENDED');
      }
    }

    if (hasItems) {
      const cust = db.customers.find((c) => c.id === ord.customerId) || null;
      const productsById = new Map((db.products || []).map((p) => [p.id, p]));
      const candidateOfferIds = (updPublishedMarketingLookup?.offers || []).map((o) => o.id).filter(Boolean);
      const usageStats = loadOfferUsageStatsJson(db, candidateOfferIds, ord.customerId, { excludeOrderId: orderId });

      const pricingEval = evaluateCartPricingAndOffers({
        items: rawItems,
        customerId: ord.customerId,
        customer: cust,
        saleChannel: payload.saleChannel || ord.saleChannel || null,
        productsById,
        marketingLookup: updPublishedMarketingLookup,
        publishedStorefront: updPublishedStorefront,
        usageStats,
      });

      const resolvedItems = pricingEval.allItems.map((it) => ({
        productId: it.productId,
        productCode: it.productCode || '',
        productName: it.productName || '',
        unit: it.unit,
        unitFactor: Number(it.unitFactor || 1),
        quantity: Number(it.quantity),
        unitPrice: round2(it.unitPrice || 0),
        regularUnitPrice: round2(it.regularUnitPrice ?? it.unitPrice ?? 0),
        offerDiscount: round2(it.offerDiscount || 0),
        appliedOfferId: it.appliedOfferId || undefined,
        isFreeGift: Boolean(it.isFreeGift),
        giftSourceOfferId: it.giftSourceOfferId || undefined,
      }));

      validateSalesAvailabilityJsonTx(db, {
        requestedBaseByProd: aggregateRequestedBaseQtyByProduct(resolvedItems),
        mode: 'order',
        excludeOrderId: orderId,
      });
      ord.items = resolvedItems;
      ord.saleChannel = pricingEval.saleChannel;
      ord.subtotalBeforeDiscount = pricingEval.subtotalBeforeDiscount;
      ord.offerDiscountTotal = pricingEval.offerDiscountTotal;
      ord.cartOfferId = pricingEval.cartOfferId || undefined;
      ord.cartOfferDiscount = pricingEval.cartOfferDiscount;
      ord.appliedOfferIds = pricingEval.appliedOfferIds || [];
      ord.appliedOffersSnapshot = pricingEval.appliedOffersSnapshot || [];
      ord.totalAmount = pricingEval.grandTotal;
      assertCustomerOrderMeetsMinimumJsonTx(db, ord.customerId, ord.totalAmount, {
        requesterType: actor.role === 'customer' ? 'customer' : (ord.requesterType || 'staff'),
      });
      ord.remainingAmount = Math.max(0, round2(ord.totalAmount - Number(ord.advancePaidAmount || 0)));

      syncOrderOfferRedemptionsJsonTx(db, {
        orderId,
        customerId: ord.customerId,
        appliedOffersSnapshot: ord.appliedOffersSnapshot,
        status: 'reserved',
        now,
      });
    }

    if (payload.customerPhone !== undefined) ord.customerPhone = String(payload.customerPhone || '').trim();
    if (payload.shopName !== undefined) ord.shopName = String(payload.shopName || '').trim();
    if (payload.deliveryAddress !== undefined) ord.deliveryAddress = String(payload.deliveryAddress || '').trim();
    if (payload.geoCoordinates !== undefined) ord.geoCoordinates = String(payload.geoCoordinates || '').trim();
    if (payload.notes !== undefined) ord.notes = String(payload.notes || '').trim();
    ord.version = Number(ord.version || 1) + 1;
    ord.updatedAt = now;
    ord.statusHistory = ord.statusHistory || [];
    ord.statusHistory.push({
      id: generateServerId('OSH'),
      fromStatus: 'pending',
      toStatus: 'pending',
      changedByName: actor.fullName,
      reason: 'تعديل تفاصيل الطلب قبل المراجعة',
      changedAt: now,
    });
    return ord;
  }));

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `تعديل تفاصيل الطلب المعلق (${order.requestNumber})`,
    module: 'طلبات العملاء والمندوبين',
    recordId: orderId,
  });
  return getOrderById(orderId, authContext);
}

export async function cancelOwnPendingOrder(orderId, { reason = '' } = {}, authContext) {
  const actor = authContext.user;
  const isStaffCanceller = actor.role === 'admin' || Boolean(actor.permissions?.canManageSales);
  const now = nowIso();
  const cleanReason =
    String(reason || '').trim() ||
    (isStaffCanceller ? 'إلغاء الطلب بواسطة الإدارة' : 'إلغاء الطلب بواسطة العميل قبل المراجعة');
  const BLOCKED_STAFF_CANCEL_STATUSES = new Set(['invoiced', 'delivered', 'collected', 'closed', 'rejected', 'cancelled']);

  if (await isPgMode()) {
    const order = await withTransaction(async (client) => {
      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [orderId]);
      const row = ordRes.rows[0];
      if (!row) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
      const ordMapped = mapPgOrderRow(row, [], []);
      if (actor.role === 'customer' || actor.role === 'representative') {
        assertPendingOrderOwnership(ordMapped, authContext);
        if (actor.role === 'representative') {
          const repProfile = authContext.representativeProfile || (await client.query('SELECT id, name FROM representatives WHERE user_id = $1 LIMIT 1', [actor.id])).rows[0];
          if (!repProfile) throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
          await assertRepCustomerRouteAccessPgTx(client, row.customer_id, repProfile);
        }
      } else if (!isStaffCanceller) {
        throw new AppError(403, 'ليس لديك صلاحية إلغاء هذا الطلب', 'FORBIDDEN');
      } else if (BLOCKED_STAFF_CANCEL_STATUSES.has(row.status) || row.invoice_id) {
        throw new AppError(
          409,
          row.invoice_id || row.status === 'invoiced'
            ? 'لا يمكن إلغاء طلب مرتبط بفاتورة مبيعات؛ يجب إلغاء الفاتورة أو عمل مرتجع مبيعات'
            : `لا يمكن إلغاء طلب في مرحلة (${row.status})`,
          'ORDER_ALREADY_PROCESSED'
        );
      }

      const prevStatus = row.status;
      await client.query(
        `UPDATE order_advance_payments SET status = 'credited' WHERE order_id = $1 AND status = 'active'`,
        [orderId]
      );
      await client.query(
        `UPDATE customer_item_orders SET status = 'cancelled', rejection_reason = $1, version = COALESCE(version, 1) + 1, updated_at = $2 WHERE id = $3`,
        [cleanReason, now, orderId]
      );
      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,$3,'cancelled',$4,$5,$6,$7)`,
        [generateServerId('OSH'), orderId, prevStatus, actor.id, actor.fullName, cleanReason, now]
      );
      await updateOfferRedemptionsForOrderStatusPgTx(client, orderId, 'cancelled', { now });
      const updated = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
      return mapPgOrderRow(updated.rows[0], [], []);
    });

    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `إلغاء الطلب (${order.requestNumber})`,
      module: 'طلبات العملاء والمندوبين',
      recordId: orderId,
      notes: cleanReason,
    });
    return getOrderById(orderId, authContext);
  }

  const order = await withJsonTransaction(async (db) => {
    const ord = db.customerItemOrders.find((o) => o.id === orderId);
    if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
    if (actor.role === 'customer' || actor.role === 'representative') {
      assertPendingOrderOwnership(ord, authContext);
      if (actor.role === 'representative') {
        const repProfile = authContext.representativeProfile || (db.representatives || []).find((r) => r.userId === actor.id);
        if (!repProfile) throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
        assertRepCustomerRouteAccessJsonTx(db, (db.customers || []).find((c) => c.id === ord.customerId), repProfile);
      }
    } else if (!isStaffCanceller) {
      throw new AppError(403, 'ليس لديك صلاحية إلغاء هذا الطلب', 'FORBIDDEN');
    } else if (BLOCKED_STAFF_CANCEL_STATUSES.has(ord.status) || ord.invoiceId) {
      throw new AppError(
        409,
        ord.invoiceId || ord.status === 'invoiced'
          ? 'لا يمكن إلغاء طلب مرتبط بفاتورة مبيعات؛ يجب إلغاء الفاتورة أو عمل مرتجع مبيعات'
          : `لا يمكن إلغاء طلب في مرحلة (${ord.status})`,
        'ORDER_ALREADY_PROCESSED'
      );
    }

    const prevStatus = ord.status;
    for (const adv of db.orderAdvancePayments || []) {
      if (adv.orderId === orderId && adv.status === 'active') {
        adv.status = 'credited';
      }
    }
    ord.status = 'cancelled';
    ord.rejectionReason = cleanReason;
    ord.version = Number(ord.version || 1) + 1;
    ord.updatedAt = now;
    ord.statusHistory = ord.statusHistory || [];
    ord.statusHistory.push({
      id: generateServerId('OSH'),
      fromStatus: prevStatus,
      toStatus: 'cancelled',
      changedByName: actor.fullName,
      reason: cleanReason,
      changedAt: now,
    });
    updateOfferRedemptionsForOrderStatusJsonTx(db, orderId, 'cancelled', { now });
    return ord;
  });

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `إلغاء الطلب (${order.requestNumber})`,
    module: 'طلبات العملاء والمندوبين',
    recordId: orderId,
    notes: cleanReason,
  });
  return getOrderById(orderId, authContext);
}

export async function reviewCustomerOrder(orderId, { notes = '' } = {}, actor) {
  const now = nowIso();
  if (await isPgMode()) {
    const order = await withTransaction(async (client) => {
      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [orderId]);
      const row = ordRes.rows[0];
      if (!row) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
      if (row.status === 'under_review') {
        throw new AppError(409, 'الطلب قيد المراجعة بالفعل (منع التكرار)', 'ORDER_ALREADY_UNDER_REVIEW');
      }
      if (row.status !== 'pending') {
        throw new AppError(409, `لا يمكن تحويل طلب بحالة (${row.status}) إلى قيد المراجعة`, 'INVALID_ORDER_TRANSITION');
      }

      await client.query(
        `UPDATE customer_item_orders SET status = 'under_review', reviewed_by = $1, reviewed_by_user_id = $2, reviewed_at = $3, updated_at = $3 WHERE id = $4`,
        [actor.fullName, actor.id, now, orderId]
      );
      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,'pending','under_review',$3,$4,$5,$6)`,
        [generateServerId('OSH'), orderId, actor.id, actor.fullName, notes || 'بدء مراجعة الطلب من الإدارة', now]
      );

      const updated = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
      const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
      const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
      return mapPgOrderRow(updated.rows[0], itemsRes.rows, histRes.rows);
    });

    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `تحويل الطلب (${order.requestNumber}) إلى قيد المراجعة`,
      module: 'طلبات العملاء والمندوبين',
      recordId: orderId,
    });
    if (order.customerId) {
      await emitCentralNotification({
        recipientRole: 'customer',
        recipientUserId: order.requesterType === 'customer' ? order.userId || null : null,
        recipientCustomerId: order.customerId,
        type: 'order_status_updated',
        severity: 'info',
        title: `طلبك قيد المراجعة (${order.requestNumber})`,
        body: notes || 'بدأت الإدارة بمراجعة طلبك وستصلك النتيجة قريباً.',
        entityType: 'order',
        entityId: order.id,
        actionRoute: 'orders',
        dedupKey: `ord-rev-${order.id}`,
        metadata: { orderId: order.id, status: 'under_review' },
      }).catch(() => {});
    }
    return order;
  }

  const order = await withJsonTransaction(async (db) => {
    const ord = db.customerItemOrders.find((o) => o.id === orderId);
    if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
    if (ord.status === 'under_review') throw new AppError(409, 'الطلب قيد المراجعة بالفعل', 'ORDER_ALREADY_UNDER_REVIEW');
    if (ord.status !== 'pending') throw new AppError(409, `لا يمكن تحويل طلب بحالة (${ord.status}) إلى قيد المراجعة`, 'INVALID_ORDER_TRANSITION');

    ord.status = 'under_review';
    ord.reviewedBy = actor.fullName;
    ord.reviewedAt = now;
    ord.updatedAt = now;
    ord.statusHistory = ord.statusHistory || [];
    ord.statusHistory.push({
      id: generateServerId('OSH'),
      fromStatus: 'pending',
      toStatus: 'under_review',
      changedByName: actor.fullName,
      reason: notes || 'بدء مراجعة الطلب من الإدارة',
      changedAt: now,
    });
    return ord;
  });

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `تحويل الطلب (${order.requestNumber}) إلى قيد المراجعة`,
    module: 'طلبات العملاء والمندوبين',
    recordId: orderId,
  });
  if (order.customerId) {
    await emitCentralNotification({
      recipientRole: 'customer',
      recipientUserId: order.requesterType === 'customer' ? order.userId || null : null,
      recipientCustomerId: order.customerId,
      type: 'order_status_updated',
      severity: 'info',
      title: `طلبك قيد المراجعة (${order.requestNumber})`,
      body: notes || 'بدأت الإدارة بمراجعة طلبك وستصلك النتيجة قريباً.',
      entityType: 'order',
      entityId: order.id,
      actionRoute: 'orders',
      dedupKey: `ord-rev-${order.id}`,
      metadata: { orderId: order.id, status: 'under_review' },
    }).catch(() => {});
  }
  return order;
}

export async function approveCustomerOrder(orderId, { notes = '' } = {}, actor) {
  const now = nowIso();
  let lockPids = [];
  if (await isPgMode()) {
    const preItems = (await getPool().query(`SELECT product_id FROM customer_item_order_items WHERE order_id = $1`, [orderId])).rows;
    lockPids = preItems.map((r) => r.product_id).filter(Boolean);
    const order = await withInventoryLock(lockPids, () => withTransaction(async (client) => {
      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [orderId]);
      const row = ordRes.rows[0];
      if (!row) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
      if (row.status === 'approved') {
        throw new AppError(409, 'تمت الموافقة على هذا الطلب مسبقًا (منع الاعتماد المكرر)', 'ORDER_ALREADY_APPROVED');
      }
      if (row.status !== 'pending' && row.status !== 'under_review') {
        throw new AppError(409, `لا يمكن قبول طلب بحالة (${row.status})`, 'INVALID_ORDER_TRANSITION');
      }

      const preItemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
      await validateSalesAvailabilityPgTx(client, {
        requestedBaseByProd: aggregateRequestedBaseQtyByProduct(
          preItemsRes.rows.map((it) => ({
            productId: it.product_id,
            productName: it.product_name,
            quantity: Number(it.quantity),
            unitFactor: Number(it.unit_factor || 1),
          }))
        ),
        mode: 'order',
        excludeOrderId: orderId,
      });

      const prevStatus = row.status;
      await client.query(
        `UPDATE customer_item_orders SET status = 'approved', reviewed_by = $1, reviewed_by_user_id = $2, reviewed_at = $3, updated_at = $3 WHERE id = $4`,
        [actor.fullName, actor.id, now, orderId]
      );
      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,$3,'approved',$4,$5,$6,$7)`,
        [generateServerId('OSH'), orderId, prevStatus, actor.id, actor.fullName, notes || 'قبول الطلب من الإدارة (متاح لاستكمال إجراءات الفوترة)', now]
      );

      const updated = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
      const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
      const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
      return mapPgOrderRow(updated.rows[0], itemsRes.rows, histRes.rows);
    }));

    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `قبول الطلب (${order.requestNumber})`,
      module: 'طلبات العملاء والمندوبين',
      recordId: orderId,
    });
    if (order.customerId) {
      await emitCentralNotification({
        recipientRole: 'customer',
        recipientUserId: order.requesterType === 'customer' ? order.userId || null : null,
        recipientCustomerId: order.customerId,
        type: 'order_approved',
        severity: 'success',
        title: `تم قبول طلبك (${order.requestNumber})`,
        body: notes || 'وافقت الإدارة على طلبك وجارٍ استكمال إجراءات التجهيز والفوترة.',
        entityType: 'order',
        entityId: order.id,
        actionRoute: 'orders',
        dedupKey: `ord-app-${order.id}`,
        metadata: { orderId: order.id, status: 'approved' },
      }).catch(() => {});
    }
    return order;
  }

  const snap = readJsonDatabase();
  const preOrd = (snap.customerItemOrders || []).find((o) => o.id === orderId);
  lockPids = (preOrd?.items || []).map((it) => it?.productId).filter(Boolean);

  const order = await withInventoryLock(lockPids, () => withJsonTransaction(async (db) => {
    const ord = db.customerItemOrders.find((o) => o.id === orderId);
    if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
    if (ord.status === 'approved') throw new AppError(409, 'تمت الموافقة على هذا الطلب مسبقًا (منع الاعتماد المكرر)', 'ORDER_ALREADY_APPROVED');
    if (ord.status !== 'pending' && ord.status !== 'under_review') {
      throw new AppError(409, `لا يمكن قبول طلب بحالة (${ord.status})`, 'INVALID_ORDER_TRANSITION');
    }

    validateSalesAvailabilityJsonTx(db, {
      requestedBaseByProd: aggregateRequestedBaseQtyByProduct(ord.items || []),
      mode: 'order',
      excludeOrderId: orderId,
    });

    const prevStatus = ord.status;
    ord.status = 'approved';
    ord.reviewedBy = actor.fullName;
    ord.reviewedAt = now;
    ord.updatedAt = now;
    ord.statusHistory = ord.statusHistory || [];
    ord.statusHistory.push({
      id: generateServerId('OSH'),
      fromStatus: prevStatus,
      toStatus: 'approved',
      changedByName: actor.fullName,
      reason: notes || 'قبول الطلب من الإدارة (متاح لاستكمال إجراءات الفوترة)',
      changedAt: now,
    });
    return ord;
  }));

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `قبول الطلب (${order.requestNumber})`,
    module: 'طلبات العملاء والمندوبين',
    recordId: orderId,
  });
  if (order.customerId) {
    await emitCentralNotification({
      recipientRole: 'customer',
      recipientUserId: order.requesterType === 'customer' ? order.userId || null : null,
      recipientCustomerId: order.customerId,
      type: 'order_approved',
      severity: 'success',
      title: `تم قبول طلبك (${order.requestNumber})`,
      body: notes || 'وافقت الإدارة على طلبك وجارٍ استكمال إجراءات التجهيز والفوترة.',
      entityType: 'order',
      entityId: order.id,
      actionRoute: 'orders',
      dedupKey: `ord-app-${order.id}`,
      metadata: { orderId: order.id, status: 'approved' },
    }).catch(() => {});
  }
  return order;
}

export async function rejectCustomerOrder(orderId, { reason }, actor) {
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) {
    throw new AppError(400, 'يجب إدخال سبب واضح لرفض الطلب', 'REJECTION_REASON_REQUIRED');
  }
  const now = nowIso();

  if (await isPgMode()) {
    const order = await withTransaction(async (client) => {
      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [orderId]);
      const row = ordRes.rows[0];
      if (!row) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
      if (row.status === 'invoiced') throw new AppError(409, 'لا يمكن رفض طلب تم تحويله لفاتورة مبيعات بالفعل', 'ORDER_ALREADY_INVOICED');
      if (row.status === 'rejected') throw new AppError(409, 'الطلب مرفوض بالفعل', 'ORDER_ALREADY_REJECTED');

      const prevStatus = row.status;
      await client.query(
        `UPDATE customer_item_orders SET status = 'rejected', rejection_reason = $1, reviewed_by = $2, reviewed_by_user_id = $3, reviewed_at = $4, updated_at = $4 WHERE id = $5`,
        [cleanReason, actor.fullName, actor.id, now, orderId]
      );
      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,$3,'rejected',$4,$5,$6,$7)`,
        [generateServerId('OSH'), orderId, prevStatus, actor.id, actor.fullName, cleanReason, now]
      );
      await updateOfferRedemptionsForOrderStatusPgTx(client, orderId, 'cancelled', { now });

      const updated = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
      const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
      const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
      return mapPgOrderRow(updated.rows[0], itemsRes.rows, histRes.rows);
    });

    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `رفض الطلب (${order.requestNumber})`,
      module: 'طلبات العملاء والمندوبين',
      recordId: orderId,
      notes: cleanReason,
    });
    if (order.customerId) {
      await emitCentralNotification({
        recipientRole: 'customer',
        recipientUserId: order.requesterType === 'customer' ? order.userId || null : null,
        recipientCustomerId: order.customerId,
        type: 'order_rejected',
        severity: 'warning',
        title: `تم رفض الطلب (${order.requestNumber})`,
        body: `السبب: ${cleanReason}`,
        entityType: 'order',
        entityId: order.id,
        actionRoute: 'orders',
        dedupKey: `ord-rej-${order.id}`,
        metadata: { orderId: order.id, status: 'rejected', reason: cleanReason },
      }).catch(() => {});
    }
    return order;
  }

  const order = await withJsonTransaction(async (db) => {
    const ord = db.customerItemOrders.find((o) => o.id === orderId);
    if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
    if (ord.status === 'invoiced') throw new AppError(409, 'لا يمكن رفض طلب تم تحويله لفاتورة بالفعل', 'ORDER_ALREADY_INVOICED');
    if (ord.status === 'rejected') throw new AppError(409, 'الطلب مرفوض بالفعل', 'ORDER_ALREADY_REJECTED');

    const prevStatus = ord.status;
    ord.status = 'rejected';
    ord.rejectionReason = cleanReason;
    ord.reviewedBy = actor.fullName;
    ord.reviewedAt = now;
    ord.updatedAt = now;
    ord.statusHistory = ord.statusHistory || [];
    ord.statusHistory.push({
      id: generateServerId('OSH'),
      fromStatus: prevStatus,
      toStatus: 'rejected',
      changedByName: actor.fullName,
      reason: cleanReason,
      changedAt: now,
    });
    updateOfferRedemptionsForOrderStatusJsonTx(db, orderId, 'cancelled', { now });
    return ord;
  });

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `رفض الطلب (${order.requestNumber})`,
    module: 'طلبات العملاء والمندوبين',
    recordId: orderId,
    notes: cleanReason,
  });
  if (order.customerId) {
    await emitCentralNotification({
      recipientRole: 'customer',
      recipientUserId: order.requesterType === 'customer' ? order.userId || null : null,
      recipientCustomerId: order.customerId,
      type: 'order_rejected',
      severity: 'warning',
      title: `تم رفض الطلب (${order.requestNumber})`,
      body: `السبب: ${cleanReason}`,
      entityType: 'order',
      entityId: order.id,
      actionRoute: 'orders',
      dedupKey: `ord-rej-${order.id}`,
      metadata: { orderId: order.id, status: 'rejected', reason: cleanReason },
    }).catch(() => {});
  }
  return order;
}

export async function assignOrderDeliveryRep(
  orderId,
  { repId, notes = '', linkedRepTransferId = '', linkedRepTransferNumber = '' } = {},
  actor
) {
  if (!repId) throw new AppError(400, 'يرجى تحديد المندوب المسؤول عن تسليم الطلب', 'REP_REQUIRED');
  const requestedTransferRef = String(linkedRepTransferId || linkedRepTransferNumber || '').trim().slice(0, 64);
  const now = nowIso();
  const actorName = actor?.fullName || actor?.username || 'النظام';

  if (await isPgMode()) {
    let didChange = false;
    let linkedTransferNumberOut = '';
    const order = await withTransaction(async (client) => {
      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [orderId]);
      const row = ordRes.rows[0];
      if (!row) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
      if (['rejected', 'cancelled', 'closed'].includes(row.status)) {
        throw new AppError(409, `لا يمكن تعيين مندوب لطلب بحالة (${row.status})`, 'INVALID_ORDER_TRANSITION');
      }

      const repRes = await client.query(`SELECT id, name, status FROM representatives WHERE id = $1 LIMIT 1`, [repId]);
      const rep = repRes.rows[0];
      if (!rep) throw new AppError(404, 'المندوب المحدد غير موجود', 'REP_NOT_FOUND');
      if (rep.status && rep.status !== 'active') throw new AppError(409, 'حساب المندوب غير نشط حالياً', 'REP_INACTIVE');

      const existingLinkId = String(row.linked_rep_transfer_id || '').trim();
      let targetTransfer = null;

      if (requestedTransferRef) {
        const trRes = await client.query(
          `SELECT * FROM rep_item_transfers WHERE id = $1 OR request_number = $1 FOR UPDATE`,
          [requestedTransferRef]
        );
        targetTransfer = trRes.rows[0] || null;
        if (!targetTransfer) {
          throw new AppError(404, 'أمر التحويل غير موجود', 'TRANSFER_ORDER_NOT_FOUND');
        }
        if (['rejected', 'cancelled'].includes(targetTransfer.status)) {
          throw new AppError(409, 'لا يمكن ربط الطلب بأمر تحويل مرفوض أو ملغى', 'TRANSFER_CLOSED');
        }
        if (targetTransfer.representative_id && targetTransfer.representative_id !== rep.id) {
          throw new AppError(
            409,
            `أمر التحويل (${targetTransfer.request_number}) مخصص للمندوب (${targetTransfer.representative_name || targetTransfer.representative_id}) وليس (${rep.name})`,
            'REP_TRANSFER_REP_MISMATCH'
          );
        }
        if (targetTransfer.linked_customer_order_id && targetTransfer.linked_customer_order_id !== orderId) {
          throw new AppError(
            409,
            `أمر التحويل مربوط بالفعل بطلب عميل آخر (${targetTransfer.linked_customer_order_number || targetTransfer.linked_customer_order_id})`,
            'TRANSFER_ALREADY_LINKED_TO_ORDER'
          );
        }
        if (existingLinkId && existingLinkId !== targetTransfer.id) {
          throw new AppError(
            409,
            `الطلب مربوط بالفعل بأمر تحويل آخر (${row.linked_rep_transfer_number || existingLinkId})`,
            'ORDER_ALREADY_LINKED_TO_TRANSFER'
          );
        }
      } else if (existingLinkId) {
        const trRes = await client.query(
          `SELECT id, request_number, representative_id, representative_name FROM rep_item_transfers WHERE id = $1 LIMIT 1`,
          [existingLinkId]
        );
        const existingTr = trRes.rows[0] || null;
        if (existingTr && existingTr.representative_id && existingTr.representative_id !== rep.id) {
          throw new AppError(
            409,
            `الطلب مربوط بأمر التحويل (${existingTr.request_number}) الخاص بالمندوب (${existingTr.representative_name || existingTr.representative_id})؛ لا يمكن إسناده لمندوب آخر دون معالجة الارتباط`,
            'ORDER_REP_TRANSFER_CONFLICT'
          );
        }
      }

      const prevStatus = row.status;
      const nextStatus = ['invoiced', 'ready_for_delivery', 'out_for_delivery', 'delivered', 'collected'].includes(prevStatus) ? prevStatus : 'rep_assigned';
      const needsLinkUpdate = Boolean(
        targetTransfer && (existingLinkId !== targetTransfer.id || targetTransfer.linked_customer_order_id !== orderId)
      );
      const needsInvoiceBackfill = Boolean(
        targetTransfer && row.invoice_id && !targetTransfer.invoice_id
      );
      const isSameAssignment =
        row.delivery_rep_id === rep.id &&
        nextStatus === prevStatus &&
        !needsLinkUpdate &&
        !needsInvoiceBackfill;

      if (isSameAssignment) {
        const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
        const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
        return mapPgOrderRow(row, itemsRes.rows, histRes.rows);
      }

      didChange = true;
      const nextLinkId = targetTransfer ? targetTransfer.id : (row.linked_rep_transfer_id || null);
      const nextLinkNum = targetTransfer ? targetTransfer.request_number : (row.linked_rep_transfer_number || null);
      linkedTransferNumberOut = targetTransfer ? targetTransfer.request_number : '';

      await client.query(
        `UPDATE customer_item_orders
         SET delivery_rep_id = $1,
             delivery_rep_name = $2,
             status = $3,
             linked_rep_transfer_id = $4,
             linked_rep_transfer_number = $5,
             version = COALESCE(version, 1) + 1,
             updated_at = $6
         WHERE id = $7`,
        [rep.id, rep.name, nextStatus, nextLinkId, nextLinkNum, now, orderId]
      );

      if (targetTransfer) {
        await client.query(
          `UPDATE rep_item_transfers
           SET linked_customer_order_id = $1,
               linked_customer_order_number = $2
           WHERE id = $3`,
          [orderId, row.request_number, targetTransfer.id]
        );
        if (row.invoice_id) {
          await client.query(
            `UPDATE invoices
             SET linked_rep_transfer_id = COALESCE(linked_rep_transfer_id, $1),
                 linked_rep_transfer_number = CASE WHEN COALESCE(linked_rep_transfer_number, '') = '' THEN $2 ELSE linked_rep_transfer_number END,
                 updated_at = $3
             WHERE id = $4`,
            [targetTransfer.id, targetTransfer.request_number, now, row.invoice_id]
          );
          if (!targetTransfer.invoice_id) {
            await client.query(
              `UPDATE rep_item_transfers SET invoice_id = $1, invoice_number = $2 WHERE id = $3`,
              [row.invoice_id, row.invoice_number || '', targetTransfer.id]
            );
          }
        }
      }

      const historyReason = notes || (
        targetTransfer
          ? `تعيين المندوب (${rep.name}) وربط الطلب بأمر التحويل (${targetTransfer.request_number})`
          : `تعيين المندوب (${rep.name}) لتنفيذ التسليم`
      );
      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [generateServerId('OSH'), orderId, prevStatus, nextStatus, actor.id, actorName, historyReason, now]
      );

      const updated = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
      const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
      const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
      return mapPgOrderRow(updated.rows[0], itemsRes.rows, histRes.rows);
    });

    if (didChange) {
      await recordAuditLog({
        userId: actor.id,
        userName: actorName,
        action: linkedTransferNumberOut
          ? `تعيين المندوب (${order.deliveryRepName}) للطلب (${order.requestNumber}) وربطه بأمر التحويل (${linkedTransferNumberOut})`
          : `تعيين المندوب (${order.deliveryRepName}) للطلب (${order.requestNumber})`,
        module: 'طلبات العملاء والمندوبين',
        recordId: orderId,
      });
    }
    return order;
  }

  let didChangeJson = false;
  let linkedTransferNumberJson = '';
  const order = await withJsonTransaction(async (db) => {
    const ord = db.customerItemOrders.find((o) => o.id === orderId);
    if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
    if (['rejected', 'cancelled', 'closed'].includes(ord.status)) {
      throw new AppError(409, `لا يمكن تعيين مندوب لطلب بحالة (${ord.status})`, 'INVALID_ORDER_TRANSITION');
    }
    const rep = (db.representatives || []).find((r) => r.id === repId);
    if (!rep) throw new AppError(404, 'المندوب المحدد غير موجود', 'REP_NOT_FOUND');
    if (rep.status && rep.status !== 'active') throw new AppError(409, 'حساب المندوب غير نشط حالياً', 'REP_INACTIVE');

    const transfersList = Array.isArray(db.repItemTransfers) ? db.repItemTransfers : [];
    const existingLinkId = String(ord.linkedRepTransferId || '').trim();
    let targetTransfer = null;

    if (requestedTransferRef) {
      targetTransfer = transfersList.find((r) => r.id === requestedTransferRef || r.requestNumber === requestedTransferRef) || null;
      if (!targetTransfer) {
        throw new AppError(404, 'أمر التحويل غير موجود', 'TRANSFER_ORDER_NOT_FOUND');
      }
      if (['rejected', 'cancelled'].includes(targetTransfer.status)) {
        throw new AppError(409, 'لا يمكن ربط الطلب بأمر تحويل مرفوض أو ملغى', 'TRANSFER_CLOSED');
      }
      if (targetTransfer.representativeId && targetTransfer.representativeId !== rep.id) {
        throw new AppError(
          409,
          `أمر التحويل (${targetTransfer.requestNumber}) مخصص للمندوب (${targetTransfer.representativeName || targetTransfer.representativeId}) وليس (${rep.name})`,
          'REP_TRANSFER_REP_MISMATCH'
        );
      }
      if (targetTransfer.linkedCustomerOrderId && targetTransfer.linkedCustomerOrderId !== orderId) {
        throw new AppError(
          409,
          `أمر التحويل مربوط بالفعل بطلب عميل آخر (${targetTransfer.linkedCustomerOrderNumber || targetTransfer.linkedCustomerOrderId})`,
          'TRANSFER_ALREADY_LINKED_TO_ORDER'
        );
      }
      if (existingLinkId && existingLinkId !== targetTransfer.id) {
        throw new AppError(
          409,
          `الطلب مربوط بالفعل بأمر تحويل آخر (${ord.linkedRepTransferNumber || existingLinkId})`,
          'ORDER_ALREADY_LINKED_TO_TRANSFER'
        );
      }
    } else if (existingLinkId) {
      const existingTr = transfersList.find((r) => r.id === existingLinkId) || null;
      if (existingTr && existingTr.representativeId && existingTr.representativeId !== rep.id) {
        throw new AppError(
          409,
          `الطلب مربوط بأمر التحويل (${existingTr.requestNumber}) الخاص بالمندوب (${existingTr.representativeName || existingTr.representativeId})؛ لا يمكن إسناده لمندوب آخر دون معالجة الارتباط`,
          'ORDER_REP_TRANSFER_CONFLICT'
        );
      }
    }

    const prevStatus = ord.status;
    const nextStatus = ['invoiced', 'ready_for_delivery', 'out_for_delivery', 'delivered', 'collected'].includes(prevStatus) ? prevStatus : 'rep_assigned';
    const needsLinkUpdate = Boolean(
      targetTransfer && (existingLinkId !== targetTransfer.id || targetTransfer.linkedCustomerOrderId !== orderId)
    );
    const needsInvoiceBackfill = Boolean(
      targetTransfer && ord.invoiceId && !targetTransfer.invoiceId
    );
    const isSameAssignment =
      ord.deliveryRepId === rep.id &&
      nextStatus === prevStatus &&
      !needsLinkUpdate &&
      !needsInvoiceBackfill;

    if (isSameAssignment) {
      return ord;
    }

    didChangeJson = true;
    ord.deliveryRepId = rep.id;
    ord.deliveryRepName = rep.name;
    ord.status = nextStatus;
    if (targetTransfer) {
      ord.linkedRepTransferId = targetTransfer.id;
      ord.linkedRepTransferNumber = targetTransfer.requestNumber;
      targetTransfer.linkedCustomerOrderId = ord.id;
      targetTransfer.linkedCustomerOrderNumber = ord.requestNumber;
      linkedTransferNumberJson = targetTransfer.requestNumber;
      if (ord.invoiceId) {
        const inv = (db.invoices || []).find((i) => i.id === ord.invoiceId);
        if (inv) {
          if (!inv.linkedRepTransferId) inv.linkedRepTransferId = targetTransfer.id;
          if (!inv.linkedRepTransferNumber) inv.linkedRepTransferNumber = targetTransfer.requestNumber;
          inv.updatedAt = now;
        }
        if (!targetTransfer.invoiceId) {
          targetTransfer.invoiceId = ord.invoiceId;
          targetTransfer.invoiceNumber = ord.invoiceNumber || inv?.invoiceNumber || '';
        }
      }
    }
    ord.version = Number(ord.version || 1) + 1;
    ord.updatedAt = now;
    ord.statusHistory = ord.statusHistory || [];
    ord.statusHistory.push({
      id: generateServerId('OSH'),
      fromStatus: prevStatus,
      toStatus: nextStatus,
      changedByName: actorName,
      reason: notes || (
        targetTransfer
          ? `تعيين المندوب (${rep.name}) وربط الطلب بأمر التحويل (${targetTransfer.requestNumber})`
          : `تعيين المندوب (${rep.name}) لتنفيذ التسليم`
      ),
      changedAt: now,
    });
    return ord;
  });

  if (didChangeJson) {
    await recordAuditLog({
      userId: actor.id,
      userName: actorName,
      action: linkedTransferNumberJson
        ? `تعيين المندوب (${order.deliveryRepName}) للطلب (${order.requestNumber}) وربطه بأمر التحويل (${linkedTransferNumberJson})`
        : `تعيين المندوب (${order.deliveryRepName}) للطلب (${order.requestNumber})`,
      module: 'طلبات العملاء والمندوبين',
      recordId: orderId,
    });
  }
  return order;
}

export async function recordOrderAdvancePaymentPgTx(client, orderId, payload, actor, idempotencyKey = '') {
  const rawAmount = Number(payload?.amount);
  const amount = Number.isFinite(rawAmount) ? round2(rawAmount) : NaN;
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError(400, 'مبلغ الدفعة المقدمة يجب أن يكون رقماً صالحاً أكبر من الصفر', 'INVALID_AMOUNT');
  }
  const actorName = String(actor?.fullName || actor?.username || 'مستخدم النظام').trim();
  const actorCreatedBy = actorName.slice(0, 64);
  const rawCleanIdem = idempotencyKey ? String(idempotencyKey).trim() : '';
  const cleanIdem = rawCleanIdem
    ? `${actor?.id ? String(actor.id).slice(0, 24) : 'anon'}:${rawCleanIdem}`.slice(0, 128)
    : null;
  if (cleanIdem) {
    const dupAdv = await client.query(
      `SELECT * FROM order_advance_payments WHERE idempotency_key = $1 OR idempotency_key = $2 LIMIT 1`,
      [cleanIdem, rawCleanIdem.slice(0, 128)]
    );
    if (dupAdv.rows[0]) {
      const a = dupAdv.rows[0];
      if (a.created_by_user_id !== actor?.id || a.order_id !== orderId) {
        throw new AppError(409, 'مفتاح منع التكرار مستخدم بالفعل لدفعة أخرى', 'IDEMPOTENCY_KEY_CONFLICT');
      }
      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [a.order_id]);
      const existingOrder = ordRes.rows[0];
      if (!existingOrder) throw new AppError(404, 'الطلب المرتبط بالدفعة غير موجود', 'ORDER_NOT_FOUND');
      if (actor?.role === 'representative') {
        const repRes = await client.query('SELECT id FROM representatives WHERE user_id = $1 LIMIT 1', [actor.id]);
        const repProfile = repRes.rows[0];
        if (!repProfile) throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
        const ownsOrder = existingOrder.delivery_rep_id === repProfile.id ||
          existingOrder.representative_id === repProfile.id || existingOrder.user_id === actor.id;
        if (!ownsOrder) throw new AppError(403, 'غير مصرح لك بالوصول إلى هذه الدفعة', 'FORBIDDEN_ORDER_ACCESS');
        await assertRepCustomerRouteAccessPgTx(client, existingOrder.customer_id, repProfile);
      }
      const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [a.order_id]);
      const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [a.order_id]);
      return {
        deduplicated: true,
        advancePayment: {
          id: a.id,
          paymentNumber: a.payment_number,
          orderId: a.order_id,
          customerId: a.customer_id,
          cashboxId: a.cashbox_id,
          cashboxName: a.cashbox_name,
          paymentMethod: a.payment_method,
          amount: Number(a.amount || 0),
          date: isoDateOnly(a.date),
          notes: a.notes || '',
          status: a.status,
          createdByUserId: a.created_by_user_id || undefined,
          createdBy: a.created_by || '',
          createdAt: isoTimestamp(a.created_at),
        },
        order: mapPgOrderRow(ordRes.rows[0], itemsRes.rows, histRes.rows),
      };
    }
  }

  const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [orderId]);
  const ord = ordRes.rows[0];
  if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
  if (['rejected', 'cancelled', 'invoiced'].includes(ord.status)) {
    throw new AppError(409, `لا يمكن تسجيل دفعة مقدمة على طلب بحالة (${ord.status})`, 'INVALID_ORDER_STATUS_FOR_ADVANCE');
  }
  if (actor?.role === 'representative') {
    const repRes = await client.query(`SELECT id, name FROM representatives WHERE user_id = $1 LIMIT 1`, [actor.id]);
    const repProfile = repRes.rows[0];
    if (!repProfile) {
      throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
    }
    const isOwner =
      ord.delivery_rep_id === repProfile.id ||
      ord.representative_id === repProfile.id ||
      ord.user_id === actor.id;
    if (!isOwner) {
      throw new AppError(403, 'غير مصرح لك بتسجيل دفعة مقدمة على طلب لا يخصك', 'FORBIDDEN_ORDER_ACCESS');
    }
    await assertRepCustomerRouteAccessPgTx(client, ord.customer_id, repProfile);
  }

  const custRes = await client.query(`SELECT * FROM customers WHERE id = $1 FOR UPDATE`, [ord.customer_id]);
  if (!custRes.rows[0]) throw new AppError(404, 'العميل غير موجود', 'CUSTOMER_NOT_FOUND');
  const cust = custRes.rows[0];

  const hasTreasuryPriv =
    actor?.role === 'admin' ||
    Boolean(actor?.permissions?.canManageCashboxes || actor?.permissions?.canManageAccounts);
  const defCbRes = await client.query(
    `SELECT id FROM cashboxes
     WHERE COALESCE(is_archived, FALSE) = FALSE
       AND COALESCE(status, 'active') = 'active'
       AND id <> 'cb-in-transit'
       AND COALESCE(subtype, 'main_cashbox') NOT IN ('in_transit', 'rep_cashbox', 'employee_cashbox')
     ORDER BY COALESCE(is_primary, FALSE) DESC, COALESCE(is_default, FALSE) DESC, created_at ASC, id ASC
     LIMIT 1`
  );
  const defaultCbId = defCbRes.rows[0]?.id;
  const reqCashboxId = payload.cashboxId ? String(payload.cashboxId).trim() : '';
  if (
    reqCashboxId &&
    actor?.role !== 'representative' &&
    !hasTreasuryPriv &&
    defaultCbId &&
    reqCashboxId !== defaultCbId
  ) {
    throw new AppError(
      403,
      'اختيار خزينة مخصصة للدفعة المقدمة مخصص للإدارة ومسؤولي الخزائن والحسابات فقط',
      'FORBIDDEN_TREASURY_PERMISSION'
    );
  }
  const cashboxId = actor?.role === 'representative' || !reqCashboxId ? defaultCbId : reqCashboxId;
  if (!cashboxId) throw new AppError(400, 'لا توجد خزينة متاحة', 'CASHBOX_REQUIRED');
  const cbRes = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [cashboxId]);
  if (!cbRes.rows[0]) throw new AppError(404, 'الخزينة المحددة غير موجودة', 'CASHBOX_NOT_FOUND');
  const cb = cbRes.rows[0];

  const ordTotal = round2(ord.total_amount || 0);
  const prevAdvance = round2(ord.advance_paid_amount || 0);
  const remOrder = ordTotal > 0 ? round2(Math.max(0, ordTotal - prevAdvance)) : 0;
  if (ordTotal > 0 && remOrder <= 0.01) {
    throw new AppError(409, 'تم سداد قيمة هذا الطلب بالكامل مسبقاً', 'ORDER_ALREADY_PAID');
  }
  const orderApplied = ordTotal > 0 ? round2(Math.min(amount, remOrder)) : amount;
  const overpaymentSurplus = ordTotal > 0 && amount > remOrder + 0.01 ? round2(amount - orderApplied) : 0;
  const nextAdvance = round2(prevAdvance + orderApplied);

  const now = nowIso();
  const payDate = payload.date || todayIso();
  const cleanMethod = ['cash', 'bank', 'cheque'].includes(payload.paymentMethod) ? payload.paymentMethod : 'cash';
  const seqRes = await client.query(`SELECT nextval('seq_order_advance_no') AS n`);
  const paymentNumber = `ADV-${String(Number(seqRes.rows[0]?.n || 1)).padStart(5, '0')}`;
  const advId = generateServerId('OAD');

  const prevCbBalance = round2(Number(cb.current_balance || 0));
  const afterAppliedCbBalance = round2(prevCbBalance + orderApplied);
  const nextCbBalance = round2(prevCbBalance + amount);
  const nextCustBalance = round2(Number(cust.current_balance || 0) - amount);
  const nextOrdRemaining = Math.max(0, round2(ordTotal - nextAdvance));

  await client.query(`UPDATE cashboxes SET current_balance = $1 WHERE id = $2`, [nextCbBalance, cb.id]);
  await client.query(`UPDATE customers SET current_balance = $1, updated_at = $2 WHERE id = $3`, [nextCustBalance, now, cust.id]);
  await client.query(
    `UPDATE customer_item_orders SET advance_paid_amount = $1, remaining_amount = $2, version = COALESCE(version, 1) + 1, updated_at = $3 WHERE id = $4`,
    [nextAdvance, nextOrdRemaining, now, orderId]
  );

  const advLink = {
    id: ord.linked_rep_transfer_id || null,
    number: ord.linked_rep_transfer_number || null,
  };
  const advActorCtx = await resolveActorIdentityPgTx(client, actor);
  await client.query(
    `INSERT INTO order_advance_payments (id, payment_number, order_id, customer_id, cashbox_id, cashbox_name, payment_method, amount, date, notes, status, linked_rep_transfer_id, linked_rep_transfer_number, idempotency_key, origin_device_id, created_by_user_id, created_by, actor_identity_id, actor_employee_id, acting_role, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'active',$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
    [
      advId,
      paymentNumber,
      orderId,
      cust.id,
      cb.id,
      cb.name,
      cleanMethod,
      orderApplied,
      payDate,
      payload.notes || `دفعة مقدمة على الطلب رقم ${ord.request_number}`,
      advLink.id,
      advLink.number,
      cleanIdem,
      payload.originDeviceId ? String(payload.originDeviceId).trim().slice(0, 64) : null,
      actor?.id || null,
      actorCreatedBy,
      advActorCtx.actorIdentityId || null,
      advActorCtx.actorEmployeeId || null,
      (advActorCtx.actingRole || actor?.role) ? String(advActorCtx.actingRole || actor?.role).slice(0, 32) : null,
      now,
    ]
  );

  const ftSeq1 = await client.query(`SELECT nextval('seq_fin_tx_no') AS n`);
  const ftNum = `TRX-${String(Number(ftSeq1.rows[0]?.n || 1)).padStart(6, '0')}`;
  await client.query(
    `INSERT INTO financial_transactions (id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after, category, related_entity_type, related_entity_id, related_entity_name, related_doc_type, related_doc_id, related_doc_number, linked_rep_transfer_id, linked_rep_transfer_number, description, notes, created_by_user_id, created_by, actor_identity_id, actor_employee_id, acting_role, created_at)
     VALUES ($1,$2,$3,'customer_payment',$4,$5,$6,$7,'دفعة مقدمة على طلب','customer',$8,$9,'order_advance',$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
    [
      generateServerId('FT'),
      ftNum,
      payDate,
      orderApplied,
      cb.id,
      cb.name,
      afterAppliedCbBalance,
      cust.id,
      cust.name,
      orderId,
      ord.request_number,
      advLink.id,
      advLink.number,
      `دفعة مقدمة على الطلب رقم ${ord.request_number} (رصيد دائن قبل الفوترة)`,
      payload.notes || '',
      actor?.id || null,
      actorCreatedBy,
      advActorCtx.actorIdentityId || null,
      advActorCtx.actorEmployeeId || null,
      (advActorCtx.actingRole || actor?.role) ? String(advActorCtx.actingRole || actor?.role).slice(0, 32) : null,
      now,
    ]
  );

  if (overpaymentSurplus > 0.009) {
    const ftSeq2 = await client.query(`SELECT nextval('seq_fin_tx_no') AS n`);
    const surplusFtNum = `TRX-${String(Number(ftSeq2.rows[0]?.n || 1)).padStart(6, '0')}`;
    await client.query(
      `INSERT INTO financial_transactions (id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after, category, related_entity_type, related_entity_id, related_entity_name, related_doc_type, related_doc_id, related_doc_number, description, notes, created_by_user_id, created_by, actor_identity_id, actor_employee_id, acting_role, created_at)
       VALUES ($1,$2,$3,'customer_payment',$4,$5,$6,$7,'رصيد دائن للعميل (زيادة تحصيل)','customer',$8,$9,'customer_credit',$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
      [
        generateServerId('FT'),
        surplusFtNum,
        payDate,
        overpaymentSurplus,
        cb.id,
        cb.name,
        nextCbBalance,
        cust.id,
        cust.name,
        orderId,
        ord.request_number,
        `إضافة زيادة التحصيل عن الطلب رقم ${ord.request_number} إلى رصيد العميل الدائن (${cb.name})`,
        payload.notes || '',
        actor?.id || null,
        actorCreatedBy,
        advActorCtx.actorIdentityId || null,
        advActorCtx.actorEmployeeId || null,
        (advActorCtx.actingRole || actor?.role) ? String(advActorCtx.actingRole || actor?.role).slice(0, 32) : null,
        now,
      ]
    );
  }

  const updatedOrd = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
  const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
  const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
  return {
    deduplicated: false,
    overpaymentSurplus,
    customerCreditAdded: overpaymentSurplus,
    advancePayment: {
      id: advId,
      paymentNumber,
      orderId,
      customerId: cust.id,
      cashboxId: cb.id,
      cashboxName: cb.name,
      paymentMethod: cleanMethod,
      amount: orderApplied,
      date: payDate,
      notes: payload.notes || '',
      status: 'active',
      createdByUserId: actor?.id || null,
      createdBy: actorCreatedBy,
      createdAt: now,
    },
    order: mapPgOrderRow(updatedOrd.rows[0], itemsRes.rows, histRes.rows),
    customerBalance: nextCustBalance,
    cashboxBalance: nextCbBalance,
  };
}

export function recordOrderAdvancePaymentJsonTx(db, orderId, payload, actor, idempotencyKey = '') {
  const rawAmount = Number(payload?.amount);
  const amount = Number.isFinite(rawAmount) ? round2(rawAmount) : NaN;
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError(400, 'مبلغ الدفعة المقدمة يجب أن يكون رقماً صالحاً أكبر من الصفر', 'INVALID_AMOUNT');
  }
  const actorName = String(actor?.fullName || actor?.username || 'مستخدم النظام').trim();
  const actorCreatedBy = actorName.slice(0, 64);
  const rawCleanIdem = idempotencyKey ? String(idempotencyKey).trim() : '';
  const cleanIdem = rawCleanIdem
    ? `${actor?.id ? String(actor.id).slice(0, 24) : 'anon'}:${rawCleanIdem}`.slice(0, 128)
    : null;
  db.orderAdvancePayments = db.orderAdvancePayments || [];
  if (cleanIdem) {
    const dupAdv = db.orderAdvancePayments.find((a) => a.idempotencyKey === cleanIdem || a.idempotencyKey === rawCleanIdem);
    if (dupAdv) {
      if (dupAdv.createdByUserId !== actor?.id || dupAdv.orderId !== orderId) {
        throw new AppError(409, 'مفتاح منع التكرار مستخدم بالفعل لدفعة أخرى', 'IDEMPOTENCY_KEY_CONFLICT');
      }
      const existingOrd = db.customerItemOrders.find((o) => o.id === dupAdv.orderId);
      if (!existingOrd) throw new AppError(404, 'الطلب المرتبط بالدفعة غير موجود', 'ORDER_NOT_FOUND');
      if (actor?.role === 'representative') {
        const repProfile = (db.representatives || []).find((r) => r.userId === actor.id);
        if (!repProfile) throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
        const ownsOrder = existingOrd.deliveryRepId === repProfile.id ||
          existingOrd.representativeId === repProfile.id || existingOrd.userId === actor.id;
        if (!ownsOrder) throw new AppError(403, 'غير مصرح لك بالوصول إلى هذه الدفعة', 'FORBIDDEN_ORDER_ACCESS');
        assertRepCustomerRouteAccessJsonTx(
          db,
          (db.customers || []).find((customer) => customer.id === existingOrd.customerId),
          repProfile
        );
      }
      return { deduplicated: true, advancePayment: dupAdv, order: existingOrd };
    }
  }

  const ord = db.customerItemOrders.find((o) => o.id === orderId);
  if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
  if (['rejected', 'cancelled', 'invoiced'].includes(ord.status)) {
    throw new AppError(409, `لا يمكن تسجيل دفعة مقدمة على طلب بحالة (${ord.status})`, 'INVALID_ORDER_STATUS_FOR_ADVANCE');
  }
  let repProfile = null;
  if (actor?.role === 'representative') {
    repProfile = (db.representatives || []).find((r) => r.userId === actor.id);
    if (!repProfile) {
      throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
    }
    const isOwner =
      ord.deliveryRepId === repProfile.id ||
      ord.representativeId === repProfile.id ||
      ord.userId === actor.id;
    if (!isOwner) {
      throw new AppError(403, 'غير مصرح لك بتسجيل دفعة مقدمة على طلب لا يخصك', 'FORBIDDEN_ORDER_ACCESS');
    }
  }
  const cust = db.customers.find((c) => c.id === ord.customerId);
  if (!cust) throw new AppError(404, 'العميل غير موجود', 'CUSTOMER_NOT_FOUND');
  if (repProfile) assertRepCustomerRouteAccessJsonTx(db, cust, repProfile);
  const hasTreasuryPriv =
    actor?.role === 'admin' ||
    Boolean(actor?.permissions?.canManageCashboxes || actor?.permissions?.canManageAccounts);
  const activeCbs = (db.cashboxes || []).filter(
    (c) =>
      !c.isArchived &&
      (c.status || 'active') === 'active' &&
      c.id !== 'cb-in-transit' &&
      !['in_transit', 'rep_cashbox', 'employee_cashbox'].includes(String(c.subtype || '').toLowerCase())
  );
  const defaultCb = activeCbs.find((c) => c.isPrimary) || activeCbs.find((c) => c.isDefault) || activeCbs[0] || null;
  const reqCashboxId = payload.cashboxId ? String(payload.cashboxId).trim() : '';
  if (
    reqCashboxId &&
    actor?.role !== 'representative' &&
    !hasTreasuryPriv &&
    defaultCb &&
    reqCashboxId !== defaultCb.id
  ) {
    throw new AppError(
      403,
      'اختيار خزينة مخصصة للدفعة المقدمة مخصص للإدارة ومسؤولي الخزائن والحسابات فقط',
      'FORBIDDEN_TREASURY_PERMISSION'
    );
  }
  const cb =
    actor?.role !== 'representative' && reqCashboxId
      ? (db.cashboxes || []).find((c) => c.id === reqCashboxId)
      : defaultCb;
  if (!cb) throw new AppError(reqCashboxId ? 404 : 400, reqCashboxId ? 'الخزينة المحددة غير موجودة' : 'لا توجد خزينة متاحة', reqCashboxId ? 'CASHBOX_NOT_FOUND' : 'CASHBOX_REQUIRED');

  const ordTotal = round2(ord.totalAmount || 0);
  const prevAdvance = round2(ord.advancePaidAmount || 0);
  const remOrder = ordTotal > 0 ? round2(Math.max(0, ordTotal - prevAdvance)) : 0;
  if (ordTotal > 0 && remOrder <= 0.01) {
    throw new AppError(409, 'تم سداد قيمة هذا الطلب بالكامل مسبقاً', 'ORDER_ALREADY_PAID');
  }
  const orderApplied = ordTotal > 0 ? round2(Math.min(amount, remOrder)) : amount;
  const overpaymentSurplus = ordTotal > 0 && amount > remOrder + 0.01 ? round2(amount - orderApplied) : 0;
  const nextAdvance = round2(prevAdvance + orderApplied);

  const now = nowIso();
  const payDate = payload.date || todayIso();
  const cleanMethod = ['cash', 'bank', 'cheque'].includes(payload.paymentMethod) ? payload.paymentMethod : 'cash';
  const seqNum = nextJsonSequence(db, 'orderAdvanceNo', db.orderAdvancePayments, 'paymentNumber', /(\d+)$/);
  const paymentNumber = `ADV-${String(seqNum).padStart(5, '0')}`;
  const advId = generateServerId('OAD');

  const prevCbBalance = round2(Number(cb.currentBalance || 0));
  const afterAppliedCbBalance = round2(prevCbBalance + orderApplied);
  cb.currentBalance = round2(prevCbBalance + amount);
  cust.currentBalance = round2(Number(cust.currentBalance || 0) - amount);
  cust.updatedAt = now;
  ord.advancePaidAmount = nextAdvance;
  ord.remainingAmount = Math.max(0, round2(ordTotal - nextAdvance));
  ord.version = Number(ord.version || 1) + 1;
  ord.updatedAt = now;

  const advLinkJson = {
    id: ord.linkedRepTransferId || null,
    number: ord.linkedRepTransferNumber || null,
  };
  const actorCtx = resolveActorIdentityJsonTx(db, actor);
  const advObj = {
    id: advId,
    paymentNumber,
    orderId: ord.id,
    customerId: cust.id,
    cashboxId: cb.id,
    cashboxName: cb.name,
    paymentMethod: cleanMethod,
    amount: orderApplied,
    date: payDate,
    notes: payload.notes || `دفعة مقدمة على الطلب رقم ${ord.requestNumber}`,
    status: 'active',
    ...(advLinkJson.id ? { linkedRepTransferId: advLinkJson.id, linkedRepTransferNumber: advLinkJson.number || undefined } : {}),
    idempotencyKey: cleanIdem || undefined,
    originDeviceId: payload.originDeviceId || undefined,
    createdByUserId: actor?.id,
    createdBy: actorCreatedBy,
    actorIdentityId: actorCtx.actorIdentityId || undefined,
    actorEmployeeId: actorCtx.actorEmployeeId || undefined,
    actingRole: actorCtx.actingRole || actor?.role || undefined,
    createdAt: now,
  };
  db.orderAdvancePayments.unshift(advObj);

  const finSeq1 = nextJsonSequence(db, 'finTxNo', db.financialTransactions, 'transactionNumber', /^TRX-(\d+)$/i);
  db.financialTransactions.unshift({
    id: generateServerId('FT'),
    transactionNumber: `TRX-${String(finSeq1).padStart(6, '0')}`,
    date: payDate,
    type: 'customer_payment',
    cashboxId: cb.id,
    cashboxName: cb.name,
    balanceAfter: afterAppliedCbBalance,
    amount: orderApplied,
    category: 'دفعة مقدمة على طلب',
    relatedDocType: 'order_advance',
    relatedDocId: ord.id,
    relatedDocNumber: ord.requestNumber,
    ...(advLinkJson.id ? { linkedRepTransferId: advLinkJson.id, linkedRepTransferNumber: advLinkJson.number || undefined } : {}),
    relatedEntityId: cust.id,
    partyId: cust.id,
    partyName: cust.name,
    description: `دفعة مقدمة على الطلب رقم ${ord.requestNumber} (رصيد دائن قبل الفوترة)`,
    notes: payload.notes || '',
    createdByUserId: actor?.id,
    createdBy: actorCreatedBy,
    actorIdentityId: actorCtx.actorIdentityId || undefined,
    actorEmployeeId: actorCtx.actorEmployeeId || undefined,
    actingRole: actorCtx.actingRole || actor?.role || undefined,
    createdAt: now,
  });

  if (overpaymentSurplus > 0.009) {
    const finSeq2 = nextJsonSequence(db, 'finTxNo', db.financialTransactions, 'transactionNumber', /^TRX-(\d+)$/i);
    db.financialTransactions.unshift({
      id: generateServerId('FT'),
      transactionNumber: `TRX-${String(finSeq2).padStart(6, '0')}`,
      date: payDate,
      type: 'customer_payment',
      cashboxId: cb.id,
      cashboxName: cb.name,
      balanceAfter: cb.currentBalance,
      amount: overpaymentSurplus,
      category: 'رصيد دائن للعميل (زيادة تحصيل)',
      relatedDocType: 'customer_credit',
      relatedDocId: ord.id,
      relatedDocNumber: ord.requestNumber,
      relatedEntityId: cust.id,
      partyId: cust.id,
      partyName: cust.name,
      description: `إضافة زيادة التحصيل عن الطلب رقم ${ord.requestNumber} إلى رصيد العميل الدائن (${cb.name})`,
      notes: payload.notes || '',
      createdByUserId: actor?.id,
      createdBy: actorCreatedBy,
      actorIdentityId: actorCtx.actorIdentityId || undefined,
      actorEmployeeId: actorCtx.actorEmployeeId || undefined,
      actingRole: actorCtx.actingRole || actor?.role || undefined,
      createdAt: now,
    });
  }

  return {
    deduplicated: false,
    overpaymentSurplus,
    customerCreditAdded: overpaymentSurplus,
    advancePayment: advObj,
    order: ord,
    customerBalance: cust.currentBalance,
    cashboxBalance: cb.currentBalance,
  };
}

const orderMutationQueues = new Map();
async function withOrderLock(orderId, fn) {
  const key = String(orderId || '__default__');
  const prev = orderMutationQueues.get(key) || Promise.resolve();
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  const chained = prev.then(() => gate);
  orderMutationQueues.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (orderMutationQueues.get(key) === chained) {
      orderMutationQueues.delete(key);
    }
  }
}

export async function recordOrderAdvancePayment(orderId, payload, actor, idempotencyKey = '') {
  return withOrderLock(orderId, async () => {
    const endpoint = `POST /api/orders/${orderId}/advance-payment`;
    const scopedIdem = buildScopedIdemKey(endpoint, actor, idempotencyKey);

    const out = (await isPgMode())
      ? await withTransaction(async (client) => {
          const dup = await findPgIdempotency(client, scopedIdem);
          if (dup) return { ...dup, deduplicated: true };
          const res = await recordOrderAdvancePaymentPgTx(client, orderId, payload, actor, idempotencyKey);
          await savePgIdempotency(client, scopedIdem, actor, endpoint, res);
          return res;
        })
      : await withJsonTransaction(async (db) => {
          const dup = findJsonIdempotency(scopedIdem);
          if (dup) return { ...dup, deduplicated: true };
          const res = recordOrderAdvancePaymentJsonTx(db, orderId, payload, actor, idempotencyKey);
          saveJsonIdempotency(scopedIdem, res);
          return res;
        });

    if (!out.deduplicated) {
      await recordAuditLog({
        userId: actor.id,
        userName: actor.fullName,
        action: `تسجيل دفعة مقدمة (${payload.amount}) على الطلب (${out.order?.requestNumber || orderId})`,
        module: 'المالية',
        recordId: orderId,
      });
    }
    if (!canViewCashboxBalances(actor)) {
      const sanitized = { ...out };
      delete sanitized.cashboxBalance;
      if (sanitized.advancePayment) {
        sanitized.advancePayment = sanitizeAdvancePaymentForViewer(sanitized.advancePayment, actor);
      }
      return sanitized;
    }
    return out;
  });
}

export async function updateOrderDeliveryStatus(orderId, payload, authContext) {
  return withOrderLock(orderId, async () => {
  const actor = authContext.user;
  const targetStatus = String(payload.status || '').trim();
  if (!['out_for_delivery', 'delivered', 'delivery_failed'].includes(targetStatus)) {
    throw new AppError(400, 'حالة التوصيل غير صالحة', 'INVALID_DELIVERY_STATUS');
  }
  const deliveryRecipientName = String(payload.deliveryRecipientName || '').trim().slice(0, 120);
  const deliveryFailureReason = String(payload.deliveryFailureReason || '').trim();
  if (targetStatus === 'delivery_failed' && deliveryFailureReason.length < 3) {
    throw new AppError(400, 'يجب تسجيل سبب تعذر التسليم قبل حفظ الحالة', 'DELIVERY_FAILURE_REASON_REQUIRED');
  }
  if (targetStatus === 'delivery_failed' && Number(payload.collectedAmount || 0) > 0) {
    throw new AppError(400, 'لا يمكن تسجيل تحصيل عند تعذر التسليم', 'DELIVERY_FAILURE_CANNOT_COLLECT');
  }
  const isRep = actor.role === 'representative';
  const rep = isRep ? authContext.representativeProfile || (await getRepresentativeByUserId(actor.id)) : null;
  if (isRep && !rep) {
    throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
  }
  const now = nowIso();
  const collectedAmount = round2(Math.max(0, Number(payload.collectedAmount || 0)));
  if (collectedAmount > 0 && String(payload.paymentMethod || 'cash') !== 'cash') {
    throw new AppError(400, 'تحصيل طلبات التوصيل يكون نقدياً عند الاستلام فقط', 'DELIVERY_CASH_ONLY');
  }
  const rawProof = payload.deliveryProof ? String(payload.deliveryProof).trim() : '';
  let deliveryProof = undefined;
  let deliveryNotes = String(payload.deliveryNotes || '').trim();
  if (rawProof) {
    const isValidImageRef =
      /^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(rawProof) ||
      /^https?:\/\/\S+$/i.test(rawProof);
    if (isValidImageRef && rawProof.length <= 2_500_000) {
      deliveryProof = rawProof;
    } else {
      const proofWarn = '[تم استبعاد مرفق صورة التسليم لتلف الصيغة أو تجاوز الحجم المسموح مع حفظ التسليم والتحصيل بأمان]';
      deliveryNotes = deliveryNotes ? `${deliveryNotes} ${proofWarn}` : proofWarn;
    }
  }
  const endpoint = `POST /api/orders/${orderId}/delivery-status`;
  const idempotencyKey = payload.idempotencyKey ? String(payload.idempotencyKey).trim() : '';
  const scopedIdem = idempotencyKey ? buildScopedIdemKey(endpoint, actor, idempotencyKey) : '';

  if (await isPgMode()) {
    const out = await withTransaction(async (client) => {
      if (scopedIdem) {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup?.order) return { ...dup, deduplicated: true };
      }

      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [orderId]);
      const row = ordRes.rows[0];
      if (!row) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
const DELIVERY_ALLOWED_SOURCE_STATUSES = new Set([
        'approved',
        'rep_assigned',
        'preparing',
        'ready_for_delivery',
        'out_for_delivery',
        'invoiced',
        'delivered',
        'delivery_failed',
      ]);
      if (!DELIVERY_ALLOWED_SOURCE_STATUSES.has(row.status)) {
        throw new AppError(409, `لا يمكن تحديث التوصيل لطلب بحالة (${row.status})`, 'INVALID_ORDER_TRANSITION');
      }
      if (isRep && targetStatus === 'out_for_delivery') {
        throw new AppError(403, 'تسجيل خروج الطلب للتوصيل من صلاحيات الإدارة فقط', 'FORBIDDEN_DISPATCH_BY_REP');
      }
      if (targetStatus === 'out_for_delivery' && !['preparing', 'ready_for_delivery', 'out_for_delivery'].includes(String(row.status || ''))) {
        throw new AppError(409, 'لا يمكن إخراج الطلب للتوصيل قبل تأكيد اكتمال التجهيز من الإدارة', 'ORDER_NOT_READY_FOR_DELIVERY');
      }
      if (targetStatus === 'delivered' && !['out_for_delivery', 'delivered'].includes(String(row.status || ''))) {
        throw new AppError(409, 'لا يمكن تأكيد التسليم قبل تسجيل خروج الطلب للتوصيل', 'ORDER_NOT_OUT_FOR_DELIVERY');
      }
      if (targetStatus === 'delivery_failed' && !['out_for_delivery', 'delivery_failed'].includes(String(row.status || ''))) {
        throw new AppError(409, 'لا يمكن تسجيل تعذر التسليم قبل خروج الطلب للتوصيل', 'ORDER_NOT_OUT_FOR_DELIVERY');
      }
      if (isRep) {
        const allowed = row.delivery_rep_id === rep.id || row.representative_id === rep.id;
        if (!allowed) throw new AppError(403, 'غير مصرح لك بتحديث حالة تسليم طلب لم يتم تعيينك له', 'FORBIDDEN_ORDER_ACCESS');
        const routeScope = await getRepRouteScope(rep);
        const customerRoute = await client.query(
          'SELECT sales_route_id, status FROM customers WHERE id = $1 LIMIT 1',
          [row.customer_id]
        );
        const customerRow = customerRoute.rows[0];
        if (!canRepAccessCustomerByRoute(
          { salesRouteId: customerRow?.sales_route_id || null, accountStatus: customerRow?.status },
          routeScope
        )) {
          throw new AppError(403, 'هذا الطلب خارج خط السير المخصص لك', 'FORBIDDEN_CUSTOMER_ROUTE');
        }
      }

      let advanceResult = null;
      let invoiceResult = null;
      if (collectedAmount > 0) {
        if (row.invoice_id) {
          invoiceResult = await addInvoicePaymentPgTx(
            client,
            row.invoice_id,
            {
              amount: collectedAmount,
              cashboxId: payload.cashboxId,
              paymentMethod: 'cash',
              date: payload.date || todayIso(),
              notes: deliveryNotes || `تحصيل مندوب عند تسليم الطلب رقم ${row.request_number}`,
            },
            actor,
            idempotencyKey ? `${idempotencyKey}-invpay` : '',
            { skipAuditLog: true }
          );
        } else {
          advanceResult = await recordOrderAdvancePaymentPgTx(
            client,
            orderId,
            {
              amount: collectedAmount,
              cashboxId: payload.cashboxId,
              paymentMethod: payload.paymentMethod || 'cash',
              date: payload.date || todayIso(),
              notes: deliveryNotes || `تحصيل مندوب عند تسليم الطلب رقم ${row.request_number}`,
              originDeviceId: payload.originDeviceId,
            },
            actor,
            idempotencyKey ? `${idempotencyKey}-adv` : ''
          );
        }
      }

      const freshOrd = (await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId])).rows[0];
      const prevStatus = row.status;
      const nextCollected = invoiceResult
        ? round2(invoiceResult.invoice.paidAmount)
        : advanceResult
        ? round2(Number(freshOrd.advance_paid_amount || 0))
        : round2(Number(freshOrd.collected_amount || 0) + collectedAmount);
      const nextRemaining = invoiceResult
        ? round2(invoiceResult.invoice.remainingAmount)
        : Math.max(0, round2(Number(freshOrd.total_amount || 0) - Number(freshOrd.advance_paid_amount || 0)));

      const actorName = String(actor?.fullName || actor?.username || 'مستخدم النظام').trim();
      const nextDeliveryRepId = freshOrd.delivery_rep_id || rep?.id || null;
      const nextDeliveryRepName = String(freshOrd.delivery_rep_name || '').trim() || rep?.name || '';
      const nextDeliveredAt = targetStatus === 'delivered' ? (freshOrd.delivered_at || now) : (freshOrd.delivered_at || null);
      const nextDeliveryNotes = deliveryFailureReason ? `تعذر التسليم: ${deliveryFailureReason}` : (deliveryNotes || freshOrd.delivery_notes || '');
      const nextDeliveryProof = deliveryProof || freshOrd.delivery_proof || null;
      const nextDeliveryRecipientName = targetStatus === 'delivered' ? deliveryRecipientName : (freshOrd.delivery_recipient_name || '');

      await client.query(
        `UPDATE customer_item_orders
         SET status = $1,
             delivery_rep_id = $2,
             delivery_rep_name = $3,
             delivered_at = $4,
             delivery_notes = $5,
             delivery_proof = $6,
             delivery_recipient_name = $7,
             collected_amount = $8,
             remaining_amount = $9,
             version = COALESCE(version, 1) + 1,
             updated_at = $10
         WHERE id = $11`,
        [
          targetStatus,
          nextDeliveryRepId,
          nextDeliveryRepName,
          nextDeliveredAt,
          nextDeliveryNotes,
          nextDeliveryProof,
          nextDeliveryRecipientName,
          nextCollected,
          nextRemaining,
          now,
          orderId,
        ]
      );

      const reasonText =
        deliveryNotes ||
        (targetStatus === 'delivered'
          ? `تم تسليم الطلب للعميل${collectedAmount > 0 ? ` مع تحصيل ${collectedAmount}` : ''}`
          : targetStatus === 'delivery_failed' ? `تعذر التسليم: ${deliveryFailureReason}` : 'بدء توصيل الطلب للعميل');

      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          generateServerId('OSH'),
          orderId,
          prevStatus,
          targetStatus,
          actor?.id || null,
          actorName,
          reasonText,
          now,
        ]
      );

      await recordAuditLog({
        userId: actor?.id || null,
        userName: actorName,
        action: `تحديث حالة توصيل الطلب (${row.request_number}) إلى ${targetStatus}`,
        module: 'طلبات العملاء والمندوبين',
        recordId: orderId,
        notes: reasonText,
        client,
      });

      const updatedOrd = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
      const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
      const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
      const payloadOut = {
        order: mapPgOrderRow(updatedOrd.rows[0], itemsRes.rows, histRes.rows),
        invoice: invoiceResult?.invoice || null,
        advancePayment: advanceResult?.advancePayment || null,
      };
      if (scopedIdem) {
        await savePgIdempotency(client, scopedIdem, actor, endpoint, payloadOut);
      }
      return { deduplicated: false, ...payloadOut };
    });
    return { order: out.order, invoice: out.invoice || null, advancePayment: out.advancePayment || null };
  }

  const out = await withJsonTransaction(async (db) => {
    if (scopedIdem) {
      const dup = findJsonIdempotency(scopedIdem);
      if (dup?.order) return { ...dup, deduplicated: true };
    }

    const ord = db.customerItemOrders.find((o) => o.id === orderId);
    if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
    const DELIVERY_ALLOWED_SOURCE_STATUSES_JSON = new Set([
      'approved',
      'rep_assigned',
      'preparing',
      'ready_for_delivery',
      'out_for_delivery',
      'invoiced',
      'delivered',
      'delivery_failed',
    ]);
    if (!DELIVERY_ALLOWED_SOURCE_STATUSES_JSON.has(ord.status)) {
      throw new AppError(409, `لا يمكن تحديث التوصيل لطلب بحالة (${ord.status})`, 'INVALID_ORDER_TRANSITION');
    }
    if (isRep && targetStatus === 'out_for_delivery') {
      throw new AppError(403, 'تسجيل خروج الطلب للتوصيل من صلاحيات الإدارة فقط', 'FORBIDDEN_DISPATCH_BY_REP');
    }
    if (targetStatus === 'out_for_delivery' && !['preparing', 'ready_for_delivery', 'out_for_delivery'].includes(String(ord.status || ''))) {
      throw new AppError(409, 'لا يمكن إخراج الطلب للتوصيل قبل تأكيد اكتمال التجهيز من الإدارة', 'ORDER_NOT_READY_FOR_DELIVERY');
    }
    if (targetStatus === 'delivered' && !['out_for_delivery', 'delivered'].includes(String(ord.status || ''))) {
      throw new AppError(409, 'لا يمكن تأكيد التسليم قبل تسجيل خروج الطلب للتوصيل', 'ORDER_NOT_OUT_FOR_DELIVERY');
    }
    if (targetStatus === 'delivery_failed' && !['out_for_delivery', 'delivery_failed'].includes(String(ord.status || ''))) {
      throw new AppError(409, 'لا يمكن تسجيل تعذر التسليم قبل خروج الطلب للتوصيل', 'ORDER_NOT_OUT_FOR_DELIVERY');
    }
    if (isRep) {
      const allowed = ord.deliveryRepId === rep.id || ord.representativeId === rep.id;
      if (!allowed) throw new AppError(403, 'غير مصرح لك بتحديث حالة تسليم طلب لم يتم تعيينك له', 'FORBIDDEN_ORDER_ACCESS');
      const routeScope = await getRepRouteScope(rep);
      const customer = (db.customers || []).find((item) => item.id === ord.customerId);
      if (!canRepAccessCustomerByRoute(
        { salesRouteId: customer?.salesRouteId || customer?.sales_route_id || null, accountStatus: customer?.accountStatus || customer?.account_status || customer?.status },
        routeScope
      )) {
        throw new AppError(403, 'هذا الطلب خارج خط السير المخصص لك', 'FORBIDDEN_CUSTOMER_ROUTE');
      }
    }

    let advanceResult = null;
    let invoiceResult = null;
    if (collectedAmount > 0) {
      if (ord.invoiceId) {
        invoiceResult = addInvoicePaymentJsonTx(
          db,
          ord.invoiceId,
          {
            amount: collectedAmount,
            cashboxId: payload.cashboxId,
            paymentMethod: payload.paymentMethod || 'cash',
            date: payload.date || todayIso(),
            notes: deliveryNotes || `تحصيل مندوب عند تسليم الطلب رقم ${ord.requestNumber}`,
          },
          actor,
          idempotencyKey ? `${idempotencyKey}-invpay` : ''
        );
      } else {
        advanceResult = recordOrderAdvancePaymentJsonTx(
          db,
          orderId,
          {
            amount: collectedAmount,
            cashboxId: payload.cashboxId,
            paymentMethod: payload.paymentMethod || 'cash',
            date: payload.date || todayIso(),
            notes: deliveryNotes || `تحصيل مندوب عند تسليم الطلب رقم ${ord.requestNumber}`,
            originDeviceId: payload.originDeviceId,
          },
          actor,
          idempotencyKey ? `${idempotencyKey}-adv` : ''
        );
      }
    }

    const prevStatus = ord.status;
    ord.status = targetStatus;
    if (!ord.deliveryRepId && rep) {
      ord.deliveryRepId = rep.id;
      ord.deliveryRepName = rep.name;
    }
    if (targetStatus === 'delivered') {
      if (!ord.deliveredAt) ord.deliveredAt = now;
      ord.deliveryRecipientName = deliveryRecipientName || undefined;
    }
    if (deliveryFailureReason) ord.deliveryNotes = `تعذر التسليم: ${deliveryFailureReason}`;
    else if (deliveryNotes) ord.deliveryNotes = deliveryNotes;
    if (deliveryProof) ord.deliveryProof = deliveryProof;
    if (invoiceResult) {
      ord.collectedAmount = round2(invoiceResult.invoice.paidAmount);
      ord.remainingAmount = round2(invoiceResult.invoice.remainingAmount);
    } else {
      ord.collectedAmount = advanceResult
        ? round2(Number(ord.advancePaidAmount || 0))
        : round2(Number(ord.collectedAmount || 0) + collectedAmount);
      ord.remainingAmount = Math.max(0, round2(Number(ord.totalAmount || 0) - Number(ord.advancePaidAmount || 0)));
    }
    ord.version = Number(ord.version || 1) + 1;
    ord.updatedAt = now;
    ord.statusHistory = ord.statusHistory || [];
    ord.statusHistory.push({
      id: generateServerId('OSH'),
      fromStatus: prevStatus,
      toStatus: targetStatus,
      changedByName: actor.fullName,
      reason: deliveryNotes || (targetStatus === 'delivered' ? `تم تسليم الطلب للعميل${collectedAmount > 0 ? ` مع تحصيل ${collectedAmount}` : ''}` : targetStatus === 'delivery_failed' ? `تعذر التسليم: ${deliveryFailureReason}` : 'بدء توصيل الطلب للعميل'),
      changedAt: now,
    });

    const payloadOut = {
      order: ord,
      invoice: invoiceResult?.invoice || null,
      advancePayment: advanceResult?.advancePayment || null,
    };
    if (scopedIdem) {
      saveJsonIdempotency(scopedIdem, payloadOut);
    }
    return { deduplicated: false, ...payloadOut };
  });

  if (!out.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `تحديث حالة توصيل الطلب (${out.order.requestNumber}) إلى ${targetStatus}`,
      module: 'طلبات العملاء والمندوبين',
      recordId: orderId,
    });
    if (out.order?.customerId) {
      const notificationByStatus = {
        out_for_delivery: {
          title: `طلبك خرج للتوصيل (${out.order.requestNumber})`,
          body: 'تم تجهيز طلبك وتسليمه لفريق التوصيل.',
          severity: 'info',
        },
        delivered: {
          title: `تم تسليم طلبك (${out.order.requestNumber})`,
          body: collectedAmount > 0 ? 'تم تسجيل التسليم والتحصيل النقدي الفعلي.' : 'تم تسجيل تسليم الطلب بنجاح.',
          severity: 'success',
        },
        delivery_failed: {
          title: `تعذر تسليم الطلب (${out.order.requestNumber})`,
          body: 'تعذر إتمام التسليم. ستراجع الإدارة الحالة وتحدد الخطوة التالية.',
          severity: 'warning',
        },
      };
      const notice = notificationByStatus[targetStatus];
      if (notice) {
        await emitCentralNotification({
          recipientRole: 'customer',
          recipientUserId: out.order.requesterType === 'customer' ? out.order.userId || null : null,
          recipientCustomerId: out.order.customerId,
          type: 'order_status_updated',
          severity: notice.severity,
          title: notice.title,
          body: notice.body,
          entityType: 'order',
          entityId: out.order.id,
          actionRoute: 'orders',
          dedupKey: `ord-delivery-${out.order.id}-${targetStatus}-${out.order.version || now}`,
          metadata: { orderId: out.order.id, status: targetStatus },
        }).catch(() => {});
      }
    }
  }
  return { deduplicated: Boolean(out.deduplicated), order: out.order, invoice: out.invoice || null, advancePayment: out.advancePayment || null };
  });
}

const CONVERTIBLE_ORDER_STATUSES = new Set(['approved', 'preparing', 'ready_for_delivery', 'rep_assigned', 'out_for_delivery', 'delivered']);

export async function convertOrderToInvoice(orderId, invoicePayload = {}, actor, idempotencyKey = '') {
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بتحويل الطلبات إلى فواتير', 'FORBIDDEN');
  }
  if (actor.role !== 'admin' && !actor.permissions?.canManageSales) {
    throw new AppError(403, 'ليس لديك صلاحية تحويل الطلبات إلى فواتير مبيعات', 'FORBIDDEN_PERMISSION');
  }
  const safePayload = invoicePayload && typeof invoicePayload === 'object' ? { ...invoicePayload } : {};
  delete safePayload.createdBy;
  delete safePayload.createdByUserId;
  delete safePayload.sentBy;
  delete safePayload.sentByUserId;
  delete safePayload.approvedBy;
  delete safePayload.approvedByUserId;
  delete safePayload.reviewStatus;
  delete safePayload.dispatchStatus;
  delete safePayload.linkedCustomerOrderId;
  delete safePayload.linkedRepTransferId;
  delete safePayload.linkedRepTransferNumber;

  const repActor = actor?.role === 'representative' ? await getRepresentativeByUserId(actor.id) : null;
  if (actor?.role === 'representative' && !repActor) {
    throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
  }
  const hasTreasuryPriv =
    actor.role === 'admin' ||
    Boolean(actor.permissions?.canManageCashboxes || actor.permissions?.canManageAccounts);

  if (
    !repActor &&
    !hasTreasuryPriv &&
    (Boolean(safePayload.cashboxId && String(safePayload.cashboxId).trim()) ||
      Number(safePayload.paidAtInvoice || 0) > 0 ||
      Number(safePayload.paidAmount || 0) > 0 ||
      safePayload.paymentType === 'cash')
  ) {
    throw new AppError(
      403,
      'اختيار الخزينة أو تحصيل النقدية عند تحويل الطلب إلى فاتورة مخصص للإدارة ومسؤولي الخزائن والحسابات فقط',
      'FORBIDDEN_TREASURY_PERMISSION'
    );
  }

  const now = nowIso();
  const endpoint = `POST /api/orders/${orderId}/convert-to-invoice`;
  const scopedIdem = buildScopedIdemKey(endpoint, actor, idempotencyKey);

  let convLockPids = (Array.isArray(safePayload.items) ? safePayload.items : []).map((it) => it?.productId).filter(Boolean);
  if (await isPgMode()) {
    const ordItemRows = (await getPool().query(`SELECT product_id FROM customer_item_order_items WHERE order_id = $1`, [orderId])).rows;
    convLockPids = [...convLockPids, ...ordItemRows.map((r) => r.product_id).filter(Boolean)];
  } else {
    const snap = readJsonDatabase();
    const preOrd = (snap.customerItemOrders || []).find((o) => o.id === orderId);
    convLockPids = [...convLockPids, ...(preOrd?.items || []).map((it) => it?.productId).filter(Boolean)];
  }

  if (await isPgMode()) {
    const result = await withInventoryLock(convLockPids, () => withTransaction(async (client) => {
      const dup = await findPgIdempotency(client, scopedIdem);
      if (dup?.invoice && dup?.order) return { ...dup, deduplicated: true };

      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [orderId]);
      const ord = ordRes.rows[0];
      if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
      if (repActor) {
        const isOwner =
          ord.delivery_rep_id === repActor.id ||
          ord.representative_id === repActor.id ||
          ord.user_id === actor.id;
        if (!isOwner) {
          throw new AppError(403, 'غير مصرح للمندوب بتحويل طلب لا يخصه إلى فاتورة', 'FORBIDDEN_ORDER_ACCESS');
        }
      }
      if (ord.status === 'invoiced' || ord.invoice_id) {
        throw new AppError(409, `تم تحويل هذا الطلب إلى فاتورة مسبقًا (${ord.invoice_number || ord.invoice_id})`, 'ORDER_ALREADY_INVOICED');
      }
      if (!CONVERTIBLE_ORDER_STATUSES.has(ord.status)) {
        throw new AppError(409, 'يجب الموافقة على الطلب أولاً قبل تحويله إلى فاتورة مبيعات', 'ORDER_NOT_APPROVED');
      }

      const reqCustId =
        safePayload.customerId !== undefined && safePayload.customerId !== null && String(safePayload.customerId).trim() !== ''
          ? String(safePayload.customerId).trim()
          : null;
      const reqCustName =
        safePayload.customerName !== undefined && safePayload.customerName !== null && String(safePayload.customerName).trim() !== ''
          ? String(safePayload.customerName).trim()
          : null;
      const isCustomerOverride =
        (reqCustId && reqCustId !== String(ord.customer_id || '').trim()) ||
        (!reqCustId && reqCustName && reqCustName !== String(ord.customer_name || '').trim());
      if (isCustomerOverride && actor?.role !== 'admin') {
        throw new AppError(
          403,
          'لا يمكن تغيير العميل المرتبط بالطلب عند تحويله إلى فاتورة؛ الصلاحية للإدارة فقط',
          'FORBIDDEN_ORDER_CUSTOMER_OVERRIDE'
        );
      }

      const advRes = await client.query(
        `SELECT * FROM order_advance_payments WHERE order_id = $1 AND status = 'active' FOR UPDATE`,
        [orderId]
      );
      const activeAdvanceSum = round2(advRes.rows.reduce((s, r) => s + Number(r.amount || 0), 0));

      const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
      const orderItems = itemsRes.rows;

      const mappedOrderItems = orderItems.map((it) => {
        const qty = Number(it.quantity);
        const unitPrice = Number(it.reference_unit_price || 0);
        const regularUnitPrice =
          it.regular_unit_price !== null && it.regular_unit_price !== undefined
            ? Number(it.regular_unit_price)
            : unitPrice;
        const offerDiscount = Number(it.offer_discount || 0);
        const isFreeGift = Boolean(it.is_free_gift);
        const targetNet =
          !isFreeGift && offerDiscount > 0
            ? round2(Math.max(0, regularUnitPrice * qty - offerDiscount))
            : round2(unitPrice * qty);
        const nominalNet = round2(unitPrice * qty);
        const roundingDiscount = !isFreeGift && nominalNet > targetNet ? round2(nominalNet - targetNet) : 0;
        return {
          productId: it.product_id,
          productName: it.product_name,
          unit: it.unit,
          unitFactor: Number(it.unit_factor || 1),
          quantity: qty,
          unitPrice,
          regularUnitPrice,
          offerDiscount,
          appliedOfferId: it.applied_offer_id || undefined,
          isFreeGift,
          giftSourceOfferId: it.gift_source_offer_id || undefined,
          discount: roundingDiscount,
        };
      });
      const usingCustomItems = !repActor && Array.isArray(safePayload.items) && safePayload.items.length > 0;
      const itemsForInvoice = usingCustomItems ? safePayload.items : mappedOrderItems;
      const orderCartDiscount = usingCustomItems ? 0 : round2(Number(ord.cart_offer_discount || 0));
      const orderItemDiscounts = usingCustomItems
        ? 0
        : round2(mappedOrderItems.reduce((s, it) => s + Number(it.discount || 0), 0));

      const paidAtInvoice =
        activeAdvanceSum > 0
          ? round2(Math.max(0, Number(safePayload.paidAtInvoice ?? safePayload.paidAmount ?? 0)))
          : undefined;

      let targetRepId = repActor ? repActor.id : (ord.delivery_rep_id || ord.representative_id || undefined);
      let targetRepName = repActor ? repActor.name : (ord.delivery_rep_name || ord.representative_name || undefined);
      let repChangeAudit = '';
      if (!repActor) {
        const reqRepId =
          safePayload.representativeId !== undefined && safePayload.representativeId !== null
            ? String(safePayload.representativeId).trim()
            : '';
        const reqRepName =
          safePayload.representativeName !== undefined && safePayload.representativeName !== null
            ? String(safePayload.representativeName).trim()
            : '';
        const baseRepId = String(ord.delivery_rep_id || ord.representative_id || '').trim();
        const baseRepName = String(ord.delivery_rep_name || ord.representative_name || '').trim();
        const isRepOverride =
          (reqRepId !== '' && reqRepId !== baseRepId) ||
          (reqRepId === '' && reqRepName !== '' && reqRepName !== baseRepName);
        if (isRepOverride && actor.role !== 'admin' && !actor.permissions?.canManageReps) {
          throw new AppError(
            403,
            'لا يمكن تغيير أو تعيين المندوب المرتبط بالطلب عند تحويله إلى فاتورة؛ الصلاحية للإدارة أو مسؤول المناديب فقط',
            'FORBIDDEN_ORDER_REP_OVERRIDE'
          );
        }
        if (reqRepId !== '') {
          const repRow = (await client.query(`SELECT id, name FROM representatives WHERE id = $1 LIMIT 1`, [reqRepId])).rows[0];
          if (!repRow) throw new AppError(404, 'المندوب المستهدف غير موجود', 'REPRESENTATIVE_NOT_FOUND');
          targetRepId = repRow.id;
          targetRepName = repRow.name;
        } else if (isRepOverride && reqRepName !== '') {
          const repRow = (await client.query(`SELECT id, name FROM representatives WHERE name = $1 LIMIT 1`, [reqRepName])).rows[0];
          if (!repRow) throw new AppError(404, 'المندوب المستهدف غير موجود', 'REPRESENTATIVE_NOT_FOUND');
          targetRepId = repRow.id;
          targetRepName = repRow.name;
        }
        if (isRepOverride) {
          repChangeAudit = ` — تعديل المندوب من (${baseRepName || baseRepId || 'بدون مندوب'}) إلى (${targetRepName || targetRepId})`;
        }
      }

      const invoice = await createInvoiceInsidePgTx(
        client,
        'sales',
        {
          ...safePayload,
          customerId: ord.customer_id,
          customerName: ord.customer_name,
          representativeId: targetRepId,
          representativeName: targetRepName,
          cashboxId: repActor || !hasTreasuryPriv ? undefined : safePayload.cashboxId,
          saleChannel: ord.sale_channel || safePayload.saleChannel || 'wholesale',
          offerDiscountTotal: usingCustomItems ? 0 : round2(Number(ord.offer_discount_total || 0)),
          cartOfferId: usingCustomItems ? undefined : (ord.cart_offer_id || undefined),
          cartOfferDiscount: orderCartDiscount,
          appliedOfferIds: usingCustomItems ? [] : (Array.isArray(ord.applied_offer_ids) ? ord.applied_offer_ids : []),
          appliedOffersSnapshot: usingCustomItems ? [] : (Array.isArray(ord.applied_offers_snapshot) ? ord.applied_offers_snapshot : []),
          discountTotal: repActor ? round2(orderCartDiscount + orderItemDiscounts) : safePayload.discountTotal,
          taxTotal: repActor ? 0 : safePayload.taxTotal,
          items: itemsForInvoice,
          appliedAdvanceAmount: activeAdvanceSum,
          paidAtInvoice,
          linkedCustomerOrderId: ord.id,
          linkedRepTransferId: ord.linked_rep_transfer_id || undefined,
          linkedRepTransferNumber: ord.linked_rep_transfer_number || undefined,
          notes: safePayload.notes || `فاتورة محولة من الطلب رقم ${ord.request_number}`,
        },
        actor
      );

      if (ord.linked_rep_transfer_id) {
        await client.query(
          `UPDATE rep_item_transfers SET invoice_id = COALESCE(invoice_id, $1), invoice_number = CASE WHEN COALESCE(invoice_number, '') = '' THEN $2 ELSE invoice_number END, linked_customer_order_id = COALESCE(linked_customer_order_id, $3), linked_customer_order_number = CASE WHEN COALESCE(linked_customer_order_number, '') = '' THEN $4 ELSE linked_customer_order_number END WHERE id = $5`,
          [invoice.id, invoice.invoiceNumber, ord.id, ord.request_number, ord.linked_rep_transfer_id]
        );
      }

      if (activeAdvanceSum > 0 && invoice.status === 'confirmed') {
        await client.query(
          `UPDATE order_advance_payments SET status = 'applied', applied_invoice_id = $1 WHERE order_id = $2 AND status = 'active'`,
          [invoice.id, orderId]
        );
      }

      await updateOfferRedemptionsForOrderStatusPgTx(
        client,
        orderId,
        invoice.status === 'confirmed' ? 'applied' : 'reserved',
        { invoiceId: invoice.id, now }
      );

      const prevStatus = ord.status;
      await client.query(
        `UPDATE customer_item_orders SET status = 'invoiced', invoice_id = $1, invoice_number = $2, reviewed_by = COALESCE(reviewed_by, $3), reviewed_by_user_id = COALESCE(reviewed_by_user_id, $4), reviewed_at = COALESCE(reviewed_at, $5), version = COALESCE(version, 1) + 1, updated_at = $5 WHERE id = $6`,
        [invoice.id, invoice.invoiceNumber, actor.fullName, actor.id, now, orderId]
      );
      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,$3,'invoiced',$4,$5,$6,$7)`,
        [generateServerId('OSH'), orderId, prevStatus, actor.id, actor.fullName, `تحويل الطلب إلى فاتورة مبيعات رقم ${invoice.invoiceNumber} (${invoice.status === 'draft' ? 'مسودة' : 'معتمدة'})${repChangeAudit}`, now]
      );

      const updated = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
      const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
      const payloadOut = { order: mapPgOrderRow(updated.rows[0], orderItems, histRes.rows), invoice };
      await savePgIdempotency(client, scopedIdem, actor, endpoint, payloadOut);
      return { deduplicated: false, ...payloadOut, _repChangeAudit: repChangeAudit };
    }));

    if (!result.deduplicated) {
      await recordAuditLog({
        userId: actor.id,
        userName: actor.fullName,
        action: `تحويل الطلب (${result.order.requestNumber}) إلى فاتورة (${result.invoice.invoiceNumber})${result._repChangeAudit || ''}`,
        module: 'طلبات العملاء والمندوبين',
        recordId: orderId,
      });
    }
    const cleanResult = { deduplicated: result.deduplicated, order: result.order, invoice: result.invoice };
    return actor?.role === 'representative'
      ? { ...cleanResult, invoice: sanitizeInvoiceForRepresentative(cleanResult.invoice) }
      : cleanResult;
  }

  // JSON Ledger fallback
  const result = await withInventoryLock(convLockPids, () => withJsonTransaction(async (db) => {
    const dup = findJsonIdempotency(scopedIdem);
    if (dup?.invoice && dup?.order) return { ...dup, deduplicated: true };

    const ord = db.customerItemOrders.find((o) => o.id === orderId);
    if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
    if (repActor) {
      const isOwner =
        ord.deliveryRepId === repActor.id ||
        ord.representativeId === repActor.id ||
        ord.userId === actor.id;
      if (!isOwner) {
        throw new AppError(403, 'غير مصرح للمندوب بتحويل طلب لا يخصه إلى فاتورة', 'FORBIDDEN_ORDER_ACCESS');
      }
    }
    if (ord.status === 'invoiced' || ord.invoiceId) {
      throw new AppError(409, `تم تحويل هذا الطلب إلى فاتورة مسبقًا (${ord.invoiceNumber || ord.invoiceId})`, 'ORDER_ALREADY_INVOICED');
    }
    if (!CONVERTIBLE_ORDER_STATUSES.has(ord.status)) {
      throw new AppError(409, 'يجب الموافقة على الطلب أولاً قبل تحويله إلى فاتورة مبيعات', 'ORDER_NOT_APPROVED');
    }

    const reqCustId =
      safePayload.customerId !== undefined && safePayload.customerId !== null && String(safePayload.customerId).trim() !== ''
        ? String(safePayload.customerId).trim()
        : null;
    const reqCustName =
      safePayload.customerName !== undefined && safePayload.customerName !== null && String(safePayload.customerName).trim() !== ''
        ? String(safePayload.customerName).trim()
        : null;
    const isCustomerOverride =
      (reqCustId && reqCustId !== String(ord.customerId || '').trim()) ||
      (!reqCustId && reqCustName && reqCustName !== String(ord.customerName || '').trim());
    if (isCustomerOverride && actor?.role !== 'admin') {
      throw new AppError(
        403,
        'لا يمكن تغيير العميل المرتبط بالطلب عند تحويله إلى فاتورة؛ الصلاحية للإدارة فقط',
        'FORBIDDEN_ORDER_CUSTOMER_OVERRIDE'
      );
    }

    const activeAdvances = (db.orderAdvancePayments || []).filter((a) => a.orderId === orderId && a.status === 'active');
    const activeAdvanceSum = round2(activeAdvances.reduce((s, a) => s + Number(a.amount || 0), 0));

    const mappedOrderItems = (ord.items || []).map((it) => {
      const qty = Number(it.quantity);
      const unitPrice = Number(it.unitPrice || 0);
      const regularUnitPrice =
        it.regularUnitPrice !== null && it.regularUnitPrice !== undefined
          ? Number(it.regularUnitPrice)
          : unitPrice;
      const offerDiscount = Number(it.offerDiscount || 0);
      const isFreeGift = Boolean(it.isFreeGift);
      const targetNet =
        !isFreeGift && offerDiscount > 0
          ? round2(Math.max(0, regularUnitPrice * qty - offerDiscount))
          : round2(unitPrice * qty);
      const nominalNet = round2(unitPrice * qty);
      const roundingDiscount = !isFreeGift && nominalNet > targetNet ? round2(nominalNet - targetNet) : 0;
      return {
        productId: it.productId,
        productName: it.productName,
        unit: it.unit,
        unitFactor: Number(it.unitFactor || 1),
        quantity: qty,
        unitPrice,
        regularUnitPrice,
        offerDiscount,
        appliedOfferId: it.appliedOfferId || undefined,
        isFreeGift,
        giftSourceOfferId: it.giftSourceOfferId || undefined,
        discount: roundingDiscount,
      };
    });
    const usingCustomItems = !repActor && Array.isArray(safePayload.items) && safePayload.items.length > 0;
    const itemsForInvoice = usingCustomItems ? safePayload.items : mappedOrderItems;
    const orderCartDiscount = usingCustomItems ? 0 : round2(Number(ord.cartOfferDiscount || 0));
    const orderItemDiscounts = usingCustomItems
      ? 0
      : round2(mappedOrderItems.reduce((s, it) => s + Number(it.discount || 0), 0));

    const paidAtInvoice =
      activeAdvanceSum > 0
        ? round2(Math.max(0, Number(safePayload.paidAtInvoice ?? safePayload.paidAmount ?? 0)))
        : undefined;

    let targetRepId = repActor ? repActor.id : (ord.deliveryRepId || ord.representativeId || undefined);
    let targetRepName = repActor ? repActor.name : (ord.deliveryRepName || ord.representativeName || undefined);
    let repChangeAudit = '';
    if (!repActor) {
      const reqRepId =
        safePayload.representativeId !== undefined && safePayload.representativeId !== null
          ? String(safePayload.representativeId).trim()
          : '';
      const reqRepName =
        safePayload.representativeName !== undefined && safePayload.representativeName !== null
          ? String(safePayload.representativeName).trim()
          : '';
      const baseRepId = String(ord.deliveryRepId || ord.representativeId || '').trim();
      const baseRepName = String(ord.deliveryRepName || ord.representativeName || '').trim();
      const isRepOverride =
        (reqRepId !== '' && reqRepId !== baseRepId) ||
        (reqRepId === '' && reqRepName !== '' && reqRepName !== baseRepName);
      if (isRepOverride && actor.role !== 'admin' && !actor.permissions?.canManageReps) {
        throw new AppError(
          403,
          'لا يمكن تغيير أو تعيين المندوب المرتبط بالطلب عند تحويله إلى فاتورة؛ الصلاحية للإدارة أو مسؤول المناديب فقط',
          'FORBIDDEN_ORDER_REP_OVERRIDE'
        );
      }
      if (reqRepId !== '') {
        const repRow = (db.representatives || []).find((r) => r.id === reqRepId);
        if (!repRow) throw new AppError(404, 'المندوب المستهدف غير موجود', 'REPRESENTATIVE_NOT_FOUND');
        targetRepId = repRow.id;
        targetRepName = repRow.name;
      } else if (isRepOverride && reqRepName !== '') {
        const repRow = (db.representatives || []).find((r) => r.name === reqRepName);
        if (!repRow) throw new AppError(404, 'المندوب المستهدف غير موجود', 'REPRESENTATIVE_NOT_FOUND');
        targetRepId = repRow.id;
        targetRepName = repRow.name;
      }
      if (isRepOverride) {
        repChangeAudit = ` — تعديل المندوب من (${baseRepName || baseRepId || 'بدون مندوب'}) إلى (${targetRepName || targetRepId})`;
      }
    }

    const invoice = createInvoiceInsideJsonTx(
      db,
      'sales',
      {
        ...safePayload,
        customerId: ord.customerId,
        customerName: ord.customerName,
        representativeId: targetRepId,
        representativeName: targetRepName,
        cashboxId: repActor || !hasTreasuryPriv ? undefined : safePayload.cashboxId,
        saleChannel: ord.saleChannel || safePayload.saleChannel || 'wholesale',
        offerDiscountTotal: usingCustomItems ? 0 : round2(Number(ord.offerDiscountTotal || 0)),
        cartOfferId: usingCustomItems ? undefined : (ord.cartOfferId || undefined),
        cartOfferDiscount: orderCartDiscount,
        appliedOfferIds: usingCustomItems ? [] : (Array.isArray(ord.appliedOfferIds) ? ord.appliedOfferIds : []),
        appliedOffersSnapshot: usingCustomItems ? [] : (Array.isArray(ord.appliedOffersSnapshot) ? ord.appliedOffersSnapshot : []),
        discountTotal: repActor ? round2(orderCartDiscount + orderItemDiscounts) : safePayload.discountTotal,
        taxTotal: repActor ? 0 : safePayload.taxTotal,
        items: itemsForInvoice,
        appliedAdvanceAmount: activeAdvanceSum,
        paidAtInvoice,
        linkedCustomerOrderId: ord.id,
        linkedRepTransferId: ord.linkedRepTransferId || undefined,
        linkedRepTransferNumber: ord.linkedRepTransferNumber || undefined,
        notes: safePayload.notes || `فاتورة محولة من الطلب رقم ${ord.requestNumber}`,
      },
      actor
    );

    if (ord.linkedRepTransferId) {
      const rit = (db.repItemTransfers || []).find((x) => x.id === ord.linkedRepTransferId);
      if (rit) {
        if (!rit.invoiceId) rit.invoiceId = invoice.id;
        if (!rit.invoiceNumber) rit.invoiceNumber = invoice.invoiceNumber;
        if (!rit.linkedCustomerOrderId) rit.linkedCustomerOrderId = ord.id;
        if (!rit.linkedCustomerOrderNumber) rit.linkedCustomerOrderNumber = ord.requestNumber;
      }
    }

    if (activeAdvanceSum > 0 && invoice.status === 'confirmed') {
      for (const adv of activeAdvances) {
        adv.status = 'applied';
        adv.appliedInvoiceId = invoice.id;
      }
    }

    updateOfferRedemptionsForOrderStatusJsonTx(
      db,
      orderId,
      invoice.status === 'confirmed' ? 'applied' : 'reserved',
      { invoiceId: invoice.id, now }
    );

    const prevStatus = ord.status;
    ord.status = 'invoiced';
    ord.invoiceId = invoice.id;
    ord.invoiceNumber = invoice.invoiceNumber;
    ord.version = Number(ord.version || 1) + 1;
    ord.updatedAt = now;
    ord.statusHistory = ord.statusHistory || [];
    ord.statusHistory.push({
      id: generateServerId('OSH'),
      fromStatus: prevStatus,
      toStatus: 'invoiced',
      changedByName: actor.fullName,
      reason: `تحويل الطلب إلى فاتورة مبيعات رقم ${invoice.invoiceNumber} (${invoice.status === 'draft' ? 'مسودة' : 'معتمدة'})${repChangeAudit}`,
      changedAt: now,
    });
    const payloadOut = { order: ord, invoice };
    saveJsonIdempotency(scopedIdem, payloadOut);
    return { deduplicated: false, ...payloadOut, _repChangeAudit: repChangeAudit };
  }));

  if (!result.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `تحويل الطلب (${result.order.requestNumber}) إلى فاتورة (${result.invoice.invoiceNumber})${result._repChangeAudit || ''}`,
      module: 'طلبات العملاء والمندوبين',
      recordId: orderId,
    });
  }
  const cleanResult = { deduplicated: result.deduplicated, order: result.order, invoice: result.invoice };
  return actor?.role === 'representative'
    ? { ...cleanResult, invoice: sanitizeInvoiceForRepresentative(cleanResult.invoice) }
    : cleanResult;
}

const ORDER_SOURCE_STATUS_ALIASES = {
  '': 'pending',
  new: 'pending',
  pending: 'pending',
  'جديد': 'pending',
  'طلب جديد': 'pending',
  under_review: 'under_review',
  reviewed: 'under_review',
  in_review: 'under_review',
  'قيد المراجعة': 'under_review',
  needs_review: 'needs_review',
  'يحتاج مراجعة': 'needs_review',
  approved: 'approved',
  confirmed: 'approved',
  'معتمد': 'approved',
  'مقبول': 'approved',
  invoiced: 'invoiced',
  'تمت الفوترة': 'invoiced',
  'تم ربطه بفاتورة': 'invoiced',
  preparing: 'preparing',
  ready_for_delivery: 'ready_for_delivery',
  'جاهز للتوصيل': 'ready_for_delivery',
  'تم تجهيز الطلب': 'ready_for_delivery',
  'جاري التجهيز': 'preparing',
  'قيد التجهيز': 'preparing',
  rep_assigned: 'rep_assigned',
  'مُسند لمندوب': 'rep_assigned',
  'مسند لمندوب': 'rep_assigned',
  'تم تعيين المندوب': 'rep_assigned',
  out_for_delivery: 'out_for_delivery',
  'out-for-delivery': 'out_for_delivery',
  'out for delivery': 'out_for_delivery',
  'خرج مع المندوب': 'out_for_delivery',
  'خرج للتوصيل': 'out_for_delivery',
  'خروج للتوصيل': 'out_for_delivery',
  'جاري التوصيل': 'out_for_delivery',
  'في الطريق': 'out_for_delivery',
  delivered: 'delivered',
  'تم التسليم': 'delivered',
  not_collected: 'delivered',
  uncollected: 'delivered',
  'لم يتم التحصيل': 'delivered',
  collected: 'collected',
  partially_collected: 'collected',
  partial_collected: 'collected',
  'تم التحصيل': 'collected',
  'تحصيل جزئي': 'collected',
  closed: 'closed',
  'مغلق': 'closed',
  rejected: 'rejected',
  'مرفوض': 'rejected',
  cancelled: 'cancelled',
  canceled: 'cancelled',
  'ملغي': 'cancelled',
};

const TARGET_STAGE_ALIASES = {
  under_review: { targetStage: 'under_review', isUncollectedMarker: false },
  in_review: { targetStage: 'under_review', isUncollectedMarker: false },
  'قيد المراجعة': { targetStage: 'under_review', isUncollectedMarker: false },
  approved: { targetStage: 'approved', isUncollectedMarker: false },
  'معتمد': { targetStage: 'approved', isUncollectedMarker: false },
  'مقبول': { targetStage: 'approved', isUncollectedMarker: false },
  preparing: { targetStage: 'preparing', isUncollectedMarker: false },
  ready_for_delivery: { targetStage: 'ready_for_delivery', isUncollectedMarker: false },
  'جاهز للتوصيل': { targetStage: 'ready_for_delivery', isUncollectedMarker: false },
  'تم تجهيز الطلب': { targetStage: 'ready_for_delivery', isUncollectedMarker: false },
  'جاري التجهيز': { targetStage: 'preparing', isUncollectedMarker: false },
  'قيد التجهيز': { targetStage: 'preparing', isUncollectedMarker: false },
  'بدء التجهيز': { targetStage: 'preparing', isUncollectedMarker: false },
  rep_assigned: { targetStage: 'rep_assigned', isUncollectedMarker: false },
  'مُسند لمندوب': { targetStage: 'rep_assigned', isUncollectedMarker: false },
  'مسند لمندوب': { targetStage: 'rep_assigned', isUncollectedMarker: false },
  'تم تعيين المندوب': { targetStage: 'rep_assigned', isUncollectedMarker: false },
  out_for_delivery: { targetStage: 'out_for_delivery', isUncollectedMarker: false },
  'out-for-delivery': { targetStage: 'out_for_delivery', isUncollectedMarker: false },
  'out for delivery': { targetStage: 'out_for_delivery', isUncollectedMarker: false },
  'خرج مع المندوب': { targetStage: 'out_for_delivery', isUncollectedMarker: false },
  'خرج للتوصيل': { targetStage: 'out_for_delivery', isUncollectedMarker: false },
  'خروج للتوصيل': { targetStage: 'out_for_delivery', isUncollectedMarker: false },
  'جاري التوصيل': { targetStage: 'out_for_delivery', isUncollectedMarker: false },
  'في الطريق': { targetStage: 'out_for_delivery', isUncollectedMarker: false },
  delivered: { targetStage: 'delivered', isUncollectedMarker: false },
  'تم التسليم': { targetStage: 'delivered', isUncollectedMarker: false },
  collected: { targetStage: 'collected', isUncollectedMarker: false },
  partially_collected: { targetStage: 'collected', isUncollectedMarker: false },
  partial_collected: { targetStage: 'collected', isUncollectedMarker: false },
  partial: { targetStage: 'collected', isUncollectedMarker: false },
  'تم التحصيل': { targetStage: 'collected', isUncollectedMarker: false },
  'تحصيل جزئي': { targetStage: 'collected', isUncollectedMarker: false },
  not_collected: { targetStage: 'delivered', isUncollectedMarker: true },
  uncollected: { targetStage: 'delivered', isUncollectedMarker: true },
  'لم يتم التحصيل': { targetStage: 'delivered', isUncollectedMarker: true },
  closed: { targetStage: 'closed', isUncollectedMarker: false },
  'مغلق': { targetStage: 'closed', isUncollectedMarker: false },
  'إغلاق الطلب': { targetStage: 'closed', isUncollectedMarker: false },
  cancelled: { targetStage: 'cancelled', isUncollectedMarker: false },
  canceled: { targetStage: 'cancelled', isUncollectedMarker: false },
  'ملغي': { targetStage: 'cancelled', isUncollectedMarker: false },
  'إلغاء': { targetStage: 'cancelled', isUncollectedMarker: false },
};

function normalizeStageSourceStatus(rawStatus) {
  const s = String(rawStatus ?? '').trim().toLowerCase();
  return ORDER_SOURCE_STATUS_ALIASES[s] || s;
}

function normalizeTargetStage(rawStage) {
  if (typeof rawStage !== 'string') {
    throw new AppError(400, 'المرحلة المحددة لدورة حياة الطلب غير صالحة', 'INVALID_ORDER_STAGE');
  }
  const clean = rawStage.trim().toLowerCase();
  const mapped = TARGET_STAGE_ALIASES[clean];
  if (!mapped) {
    throw new AppError(400, 'المرحلة المحددة لدورة حياة الطلب غير صالحة', 'INVALID_ORDER_STAGE');
  }
  return mapped;
}

const ORDER_STAGE_TRANSITIONS = {
  pending: new Set(['under_review', 'approved', 'preparing', 'rep_assigned', 'cancelled']),
  under_review: new Set(['approved', 'preparing', 'rep_assigned', 'cancelled']),
  needs_review: new Set(['under_review', 'approved', 'preparing', 'rep_assigned', 'cancelled']),
  reviewed: new Set(['approved', 'preparing', 'rep_assigned', 'cancelled']),
  approved: new Set(['preparing', 'rep_assigned', 'cancelled']),
  // Admin may dispatch an already-assigned, prepared order directly; reps still cannot dispatch.
  rep_assigned: new Set(['preparing', 'out_for_delivery', 'cancelled']),
  invoiced: new Set(['preparing', 'rep_assigned', 'collected']),
  preparing: new Set(['rep_assigned', 'out_for_delivery', 'cancelled']),
  // Legacy ready_for_delivery remains readable for existing records.
  ready_for_delivery: new Set(['out_for_delivery', 'cancelled']),
  delivery_failed: new Set(['out_for_delivery', 'cancelled']),
  out_for_delivery: new Set(['delivered', 'cancelled']),
  delivered: new Set(['collected', 'closed']),
  collected: new Set(['collected', 'closed']),
};

function parseValidatedCollectedAmount(rawValue) {
  if (rawValue === undefined || rawValue === null || rawValue === '') {
    return 0;
  }
  if (typeof rawValue === 'boolean' || typeof rawValue === 'object') {
    throw new AppError(400, 'قيمة مبلغ التحصيل غير صالحة', 'INVALID_AMOUNT');
  }
  const num = Number(rawValue);
  if (!Number.isFinite(num) || num < 0 || num > 1_000_000_000) {
    throw new AppError(400, 'مبلغ التحصيل يجب أن يكون رقماً موجباً أو صفراً ضمن النطاق المسموح', 'INVALID_AMOUNT');
  }
  return round2(num);
}

function parseValidatedPaymentDate(rawDate) {
  if (rawDate === undefined || rawDate === null || rawDate === '') {
    return todayIso();
  }
  if (typeof rawDate !== 'string') {
    throw new AppError(400, 'صيغة تاريخ التحصيل غير صالحة (المطلوب YYYY-MM-DD)', 'INVALID_DATE');
  }
  const clean = rawDate.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate.trim())) {
    throw new AppError(400, 'صيغة تاريخ التحصيل غير صالحة (المطلوب YYYY-MM-DD)', 'INVALID_DATE');
  }
  const parsed = new Date(`${clean}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== clean) {
    throw new AppError(400, 'تاريخ التحصيل المحدد غير صحيح', 'INVALID_DATE');
  }
  return clean;
}

function parseValidatedPaymentMethod(rawMethod) {
  if (rawMethod === undefined || rawMethod === null || rawMethod === '') {
    return 'cash';
  }
  if (typeof rawMethod !== 'string') {
    throw new AppError(400, 'طريقة الدفع غير صالحة', 'INVALID_PAYMENT_METHOD');
  }
  const clean = rawMethod.trim().toLowerCase();
  if (clean === 'cash' || clean === 'نقدي') return 'cash';
  if (clean === 'bank' || clean === 'تحويل بنكي') return 'bank';
  if (clean === 'cheque' || clean === 'شيك') return 'cheque';
  throw new AppError(400, 'طريقة الدفع غير مدعومة (المسموح: cash أو bank أو cheque)', 'INVALID_PAYMENT_METHOD');
}

function parseOptionalStringField(rawValue, code, errorMessage, maxLength = 2000) {
  if (rawValue === undefined || rawValue === null) {
    return '';
  }
  if (typeof rawValue !== 'string') {
    throw new AppError(400, errorMessage, code);
  }
  return rawValue.trim().slice(0, maxLength);
}

export async function advanceOrderStage(orderId, payload = {}, authContext = {}) {
  if (typeof orderId !== 'string' || !orderId.trim() || orderId.trim().length > 64) {
    throw new AppError(400, 'معرف الطلب غير صالح', 'INVALID_ORDER_ID');
  }
  const cleanOrderId = orderId.trim();
  return withOrderLock(cleanOrderId, async () => {
    const actor = authContext?.user;
    if (!actor || !actor.id) {
      throw new AppError(401, 'مطلوب تسجيل الدخول أولاً', 'UNAUTHORIZED');
    }
    if (
      payload !== undefined &&
      payload !== null &&
      (typeof payload !== 'object' || Array.isArray(payload))
    ) {
      throw new AppError(400, 'تنسيق بيانات الطلب غير صالح', 'INVALID_REQUEST_BODY');
    }
    const safePayload = payload && typeof payload === 'object' ? payload : {};
    const rawStageInput = safePayload.stage !== undefined ? safePayload.stage : safePayload.status;
    const { targetStage, isUncollectedMarker } = normalizeTargetStage(rawStageInput);

    const isRep = actor.role === 'representative';
    const rep = isRep ? authContext.representativeProfile || (await getRepresentativeByUserId(actor.id)) : null;
    if (isRep) {
      if (!rep) {
        throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
      }
      if (!['out_for_delivery', 'delivered', 'collected'].includes(targetStage)) {
        throw new AppError(403, 'صلاحية المندوب تقتصر على التوصيل والتسليم والتحصيل فقط', 'FORBIDDEN_STAGE_BY_REP');
      }
    } else if (actor.role !== 'admin' && !actor.permissions?.canManageSales && !actor.permissions?.canManageAccounts && !actor.permissions?.canApprove) {
      throw new AppError(403, 'غير مصرح لك بتحديث مراحل الطلب', 'FORBIDDEN_ORDER_ACCESS');
    }

    const collectedAmount = parseValidatedCollectedAmount(safePayload.collectedAmount);
    if (isUncollectedMarker && collectedAmount > 0) {
      throw new AppError(400, 'لا يمكن تسجيل مبلغ تحصيل موجب مع مرحلة لم يتم التحصيل', 'INVALID_AMOUNT');
    }
    if (
      collectedAmount > 0 &&
      !isRep &&
      actor.role !== 'admin' &&
      !actor.permissions?.canManageSales &&
      !actor.permissions?.canManageAccounts &&
      !actor.permissions?.canManageCashboxes
    ) {
      throw new AppError(403, 'ليس لديك صلاحية تسجيل تحصيلات مالية على الطلبات', 'FORBIDDEN_PAYMENT_COLLECTION');
    }

    const paymentDate = collectedAmount > 0 ? parseValidatedPaymentDate(safePayload.date) : todayIso();
    const paymentMethod = collectedAmount > 0 ? parseValidatedPaymentMethod(safePayload.paymentMethod) : 'cash';
    const cashboxIdInput = parseOptionalStringField(safePayload.cashboxId, 'INVALID_CASHBOX_ID', 'معرّف الخزينة غير صالح', 64);
    const deliveryRepIdInput = parseOptionalStringField(safePayload.deliveryRepId, 'INVALID_REPRESENTATIVE_ID', 'معرّف المندوب غير صالح', 64);
    const linkedTransferRefInput =
      parseOptionalStringField(safePayload.linkedRepTransferId, 'INVALID_TRANSFER_ID', 'معرّف أمر التحويل غير صالح', 64) ||
      parseOptionalStringField(safePayload.linkedRepTransferNumber, 'INVALID_TRANSFER_NUMBER', 'رقم أمر التحويل غير صالح', 64);
    const originDeviceIdInput = parseOptionalStringField(safePayload.originDeviceId, 'INVALID_DEVICE_ID', 'معرّف الجهاز غير صالح', 64);
    const notesRaw =
      safePayload.notes !== undefined
        ? safePayload.notes
        : safePayload.deliveryNotes !== undefined
        ? safePayload.deliveryNotes
        : safePayload.reason;
    const notes = parseOptionalStringField(notesRaw, 'INVALID_NOTES', 'صيغة الملاحظات غير صالحة', 2000);
    const idempotencyKey = parseOptionalStringField(safePayload.idempotencyKey, 'INVALID_IDEMPOTENCY_KEY', 'مفتاح منع التكرار غير صالح', 128);
    const endpoint = `POST /api/orders/${cleanOrderId}/stage`;
    const scopedIdem = idempotencyKey ? buildScopedIdemKey(endpoint, actor, idempotencyKey) : '';
    const actorName = String(actor.fullName || actor.username || '').trim() || 'مستخدم النظام';
    const now = nowIso();

    const stageLabelMap = {
      under_review: 'بدء مراجعة الطلب',
      approved: 'اعتماد الطلب',
      preparing: 'بدء تجهيز الطلب',
      ready_for_delivery: 'تأكيد اكتمال تجهيز الطلب وجاهزيته للتوصيل',
      rep_assigned: 'إسناد الطلب للمندوب',
      out_for_delivery: 'الطلب خرج للتوصيل',
      delivered: isUncollectedMarker ? 'تم التسليم — لم يتم التحصيل' : 'تم تسليم الطلب للعميل',
      collected: collectedAmount > 0 ? `تم تسجيل تحصيل بمبلغ ${collectedAmount}` : 'تم تأكيد مرحلة التحصيل',
      closed: 'تم إغلاق الطلب واستكمال كافة المراحل',
      cancelled: 'تم إلغاء الطلب وفق الصلاحيات',
    };
    if (targetStage === 'cancelled') {
      if (actor.role !== 'admin' && !actor.permissions?.canManageSales) {
        throw new AppError(403, 'ليس لديك صلاحية إلغاء الطلب', 'FORBIDDEN_ORDER_CANCEL');
      }
      if (collectedAmount > 0) {
        throw new AppError(400, 'لا يمكن تسجيل مبلغ تحصيل مع إلغاء الطلب', 'INVALID_AMOUNT');
      }
    }
    const reasonText = notes || stageLabelMap[targetStage] || `تحديث مرحلة الطلب إلى ${targetStage}`;

    if (await isPgMode()) {
      const out = await withTransaction(async (client) => {
        if (scopedIdem) {
          const dup = await findPgIdempotency(client, scopedIdem);
          if (dup?.order) return { ...dup, deduplicated: true };
        }

        const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [cleanOrderId]);
        const row = ordRes.rows[0];
        if (!row) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');

        if (isRep) {
          const allowed = row.delivery_rep_id === rep.id || row.representative_id === rep.id || row.user_id === actor.id;
          if (!allowed) throw new AppError(403, 'غير مصرح لك بتحديث حالة أو تحصيل طلب غير مخصص لك', 'FORBIDDEN_ORDER_ACCESS');
          await assertRepCustomerRouteAccessPgTx(client, row.customer_id, rep);
        }
        // Authorization must win over lifecycle conflicts: reps never dispatch, and
        // staff without representative-management permission cannot reassign delivery.
        if (isRep && targetStage === 'out_for_delivery') {
          throw new AppError(403, 'تسجيل خروج الطلب للتوصيل من صلاحيات الإدارة فقط', 'FORBIDDEN_DISPATCH_BY_REP');
        }
        if (!isRep && deliveryRepIdInput) {
          const currentOrderRepId = String(row.delivery_rep_id || row.representative_id || '').trim();
          if (deliveryRepIdInput !== currentOrderRepId && actor.role !== 'admin' && !actor.permissions?.canManageReps) {
            throw new AppError(403, 'لا يمكن تغيير أو تعيين مندوب التوصيل بدون صلاحية الإدارة أو مسؤول المناديب', 'FORBIDDEN_ORDER_REP_OVERRIDE');
          }
        }
        const currentStatus = normalizeStageSourceStatus(row.status);
        if (['rejected', 'cancelled', 'closed'].includes(currentStatus)) {
          throw new AppError(409, `لا يمكن تعديل مرحلة طلب بحالة (${row.status})`, 'INVALID_ORDER_TRANSITION');
        }
        const allowedNext = ORDER_STAGE_TRANSITIONS[currentStatus];
        const allowSameUncollected = isUncollectedMarker && currentStatus === 'delivered';
        const allowRepReassign =
          currentStatus === 'rep_assigned' &&
          targetStage === 'rep_assigned' &&
          (Boolean(deliveryRepIdInput) || Boolean(linkedTransferRefInput));
        if (!allowSameUncollected && !allowRepReassign && (!allowedNext || !allowedNext.has(targetStage))) {
          throw new AppError(
            409,
            `لا يمكن الانتقال مباشرة من مرحلة (${row.status || currentStatus}) إلى (${targetStage})`,
            'INVALID_ORDER_TRANSITION'
          );
        }

        if (isRep && targetStage === 'out_for_delivery') {
          throw new AppError(403, 'تسجيل خروج الطلب للتوصيل من صلاحيات الإدارة فقط', 'FORBIDDEN_DISPATCH_BY_REP');
        }
        if (targetStage === 'cancelled' && (row.invoice_id || currentStatus === 'invoiced')) {
          throw new AppError(
            409,
            'لا يمكن إلغاء طلب مرتبط بفاتورة مبيعات؛ يجب إلغاء الفاتورة أو عمل مرتجع مبيعات',
            'ORDER_ALREADY_INVOICED'
          );
        }
        if (targetStage === 'rep_assigned' && !deliveryRepIdInput && !row.delivery_rep_id && !row.representative_id) {
          throw new AppError(400, 'يرجى تحديد المندوب المسؤول عند الإسناد للمندوب', 'REP_REQUIRED');
        }


        let explicitDeliveryRepRequested = false;
        let resolvedDeliveryRepId = rep?.id || null;
        let resolvedDeliveryRepName = rep?.name || '';
        if (!isRep && deliveryRepIdInput) {
          const currentOrderRepId = String(row.delivery_rep_id || row.representative_id || '').trim();
          if (deliveryRepIdInput !== currentOrderRepId && actor.role !== 'admin' && !actor.permissions?.canManageReps) {
            throw new AppError(
              403,
              'لا يمكن تغيير أو تعيين مندوب التوصيل من خلال تحديث المرحلة بدون صلاحية الإدارة أو مسؤول المناديب',
              'FORBIDDEN_ORDER_REP_OVERRIDE'
            );
          }
          const repRow = (await client.query(`SELECT id, name, status FROM representatives WHERE id = $1 LIMIT 1`, [deliveryRepIdInput])).rows[0];
          if (!repRow) throw new AppError(404, 'المندوب المحدد للتوصيل غير موجود', 'REPRESENTATIVE_NOT_FOUND');
          if (repRow.status && repRow.status !== 'active') throw new AppError(409, 'حساب المندوب غير نشط حالياً', 'REP_INACTIVE');
          resolvedDeliveryRepId = repRow.id;
          resolvedDeliveryRepName = repRow.name;
          explicitDeliveryRepRequested = true;
        }

        const pgExistingLinkId = String(row.linked_rep_transfer_id || '').trim();
        let pgTargetTransfer = null;
        const pgEffectiveRepId = explicitDeliveryRepRequested
          ? resolvedDeliveryRepId
          : (row.delivery_rep_id || resolvedDeliveryRepId || null);
        if (linkedTransferRefInput) {
          const trRes = await client.query(
            `SELECT * FROM rep_item_transfers WHERE id = $1 OR request_number = $1 FOR UPDATE`,
            [linkedTransferRefInput]
          );
          pgTargetTransfer = trRes.rows[0] || null;
          if (!pgTargetTransfer) throw new AppError(404, 'أمر التحويل غير موجود', 'TRANSFER_ORDER_NOT_FOUND');
          if (['rejected', 'cancelled'].includes(pgTargetTransfer.status)) {
            throw new AppError(409, 'لا يمكن ربط الطلب بأمر تحويل مرفوض أو ملغى', 'TRANSFER_CLOSED');
          }
          if (pgEffectiveRepId && pgTargetTransfer.representative_id && pgTargetTransfer.representative_id !== pgEffectiveRepId) {
            throw new AppError(
              409,
              `أمر التحويل (${pgTargetTransfer.request_number}) مخصص للمندوب (${pgTargetTransfer.representative_name || pgTargetTransfer.representative_id}) ولا يتطابق مع المندوب المحدد`,
              'REP_TRANSFER_REP_MISMATCH'
            );
          }
          if (pgTargetTransfer.linked_customer_order_id && pgTargetTransfer.linked_customer_order_id !== cleanOrderId) {
            throw new AppError(
              409,
              `أمر التحويل مربوط بالفعل بطلب عميل آخر (${pgTargetTransfer.linked_customer_order_number || pgTargetTransfer.linked_customer_order_id})`,
              'TRANSFER_ALREADY_LINKED_TO_ORDER'
            );
          }
          if (pgExistingLinkId && pgExistingLinkId !== pgTargetTransfer.id) {
            throw new AppError(
              409,
              `الطلب مربوط بالفعل بأمر تحويل آخر (${row.linked_rep_transfer_number || pgExistingLinkId})`,
              'ORDER_ALREADY_LINKED_TO_TRANSFER'
            );
          }
          if (!explicitDeliveryRepRequested && !row.delivery_rep_id && pgTargetTransfer.representative_id) {
            resolvedDeliveryRepId = pgTargetTransfer.representative_id;
            resolvedDeliveryRepName = pgTargetTransfer.representative_name || '';
            explicitDeliveryRepRequested = true;
          }
        } else if (pgExistingLinkId && explicitDeliveryRepRequested) {
          const existingTr = (await client.query(
            `SELECT id, request_number, representative_id, representative_name FROM rep_item_transfers WHERE id = $1 LIMIT 1`,
            [pgExistingLinkId]
          )).rows[0] || null;
          if (existingTr && existingTr.representative_id && existingTr.representative_id !== resolvedDeliveryRepId) {
            throw new AppError(
              409,
              `الطلب مربوط بأمر التحويل (${existingTr.request_number}) الخاص بالمندوب (${existingTr.representative_name || existingTr.representative_id})؛ لا يمكن إسناده لمندوب آخر دون معالجة الارتباط`,
              'ORDER_REP_TRANSFER_CONFLICT'
            );
          }
        }

        if (targetStage === 'approved') {
          const preItemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [cleanOrderId]);
          await validateSalesAvailabilityPgTx(client, {
            requestedBaseByProd: aggregateRequestedBaseQtyByProduct(
              preItemsRes.rows.map((it) => ({
                productId: it.product_id,
                productName: it.product_name,
                quantity: Number(it.quantity),
                unitFactor: Number(it.unit_factor || 1),
              }))
            ),
            mode: 'order',
            excludeOrderId: cleanOrderId,
          });
        }

        if (targetStage === 'cancelled') {
          await client.query(
            `UPDATE order_advance_payments SET status = 'credited' WHERE order_id = $1 AND status = 'active'`,
            [cleanOrderId]
          );
          await updateOfferRedemptionsForOrderStatusPgTx(client, cleanOrderId, 'cancelled', { now });
        }

        let updatedInvoice = null;
        let advancePayment = null;
        let overpaymentSurplus = 0;
        let customerCreditAdded = 0;

        if (collectedAmount > 0) {
          if (row.invoice_id) {
            const payRes = await addInvoicePaymentPgTx(
              client,
              row.invoice_id,
              {
                amount: collectedAmount,
                cashboxId: cashboxIdInput || undefined,
                paymentMethod,
                date: paymentDate,
                notes: notes || `تحصيل على الطلب رقم ${row.request_number || row.id}`,
              },
              actor,
              idempotencyKey ? `${idempotencyKey}-invpay` : '',
              { skipAuditLog: true }
            );
            updatedInvoice = payRes.invoice;
            overpaymentSurplus = round2(payRes.overpaymentSurplus || 0);
            customerCreditAdded = round2(payRes.customerCreditAdded || 0);
          } else {
            const advRes = await recordOrderAdvancePaymentPgTx(
              client,
              cleanOrderId,
              {
                amount: collectedAmount,
                cashboxId: cashboxIdInput || undefined,
                paymentMethod,
                date: paymentDate,
                notes: reasonText,
                originDeviceId: originDeviceIdInput || undefined,
              },
              actor,
              idempotencyKey ? `${idempotencyKey}-adv` : ''
            );
            advancePayment = advRes?.advancePayment || null;
            overpaymentSurplus = round2(advRes?.overpaymentSurplus || 0);
            customerCreditAdded = round2(advRes?.customerCreditAdded || 0);
          }
        }

        const freshOrd = (await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [cleanOrderId])).rows[0] || row;
        const linkedInvSnap =
          !updatedInvoice && row.invoice_id
            ? (await client.query(`SELECT paid_amount, remaining_amount FROM invoices WHERE id = $1 LIMIT 1`, [row.invoice_id])).rows[0] || null
            : null;
        const nextCollected = updatedInvoice
          ? round2(updatedInvoice.paidAmount)
          : linkedInvSnap
          ? round2(linkedInvSnap.paid_amount || 0)
          : advancePayment
          ? round2(Number(freshOrd.advance_paid_amount || 0))
          : round2(Number(freshOrd.collected_amount || 0) + (row.invoice_id ? 0 : collectedAmount));
        const nextRemaining = updatedInvoice
          ? round2(updatedInvoice.remainingAmount)
          : linkedInvSnap
          ? round2(linkedInvSnap.remaining_amount || 0)
          : Math.max(0, round2(Number(freshOrd.total_amount || 0) - Number(freshOrd.advance_paid_amount || 0)));

        const nextDeliveredAt = targetStage === 'delivered'
          ? (freshOrd.delivered_at || now)
          : (freshOrd.delivered_at || null);
        const nextDeliveryRepId = explicitDeliveryRepRequested
          ? resolvedDeliveryRepId
          : (freshOrd.delivery_rep_id || resolvedDeliveryRepId || null);
        const nextDeliveryRepName = explicitDeliveryRepRequested
          ? resolvedDeliveryRepName
          : (String(freshOrd.delivery_rep_name || '').trim() || resolvedDeliveryRepName || '');
        const nextDeliveryNotes = notes || (isUncollectedMarker ? 'لم يتم التحصيل' : (freshOrd.delivery_notes || ''));
        const nextReviewedBy =
          ['under_review', 'approved'].includes(targetStage)
            ? (freshOrd.reviewed_by || actorName.slice(0, 64))
            : freshOrd.reviewed_by || null;
        const nextReviewedByUserId =
          ['under_review', 'approved'].includes(targetStage)
            ? (freshOrd.reviewed_by_user_id || actor.id)
            : freshOrd.reviewed_by_user_id || null;
        const nextReviewedAt =
          ['under_review', 'approved'].includes(targetStage)
            ? (freshOrd.reviewed_at || now)
            : freshOrd.reviewed_at || null;

        const nextRejectionReason = targetStage === 'cancelled' ? reasonText : (freshOrd.rejection_reason ?? null);
        const nextLinkedTransferId = pgTargetTransfer ? pgTargetTransfer.id : (freshOrd.linked_rep_transfer_id || null);
        const nextLinkedTransferNum = pgTargetTransfer ? pgTargetTransfer.request_number : (freshOrd.linked_rep_transfer_number || null);
        await client.query(
          `UPDATE customer_item_orders
           SET status = $1,
               delivered_at = $2,
               delivery_rep_id = $3,
               delivery_rep_name = $4,
               delivery_notes = $5,
               collected_amount = $6,
               remaining_amount = $7,
               reviewed_by = $8,
               reviewed_by_user_id = $9,
               reviewed_at = $10,
               rejection_reason = $11,
               linked_rep_transfer_id = $12,
               linked_rep_transfer_number = $13,
               version = COALESCE(version, 1) + 1,
               updated_at = $14
           WHERE id = $15`,
          [
            targetStage,
            nextDeliveredAt,
            nextDeliveryRepId,
            nextDeliveryRepName,
            nextDeliveryNotes,
            nextCollected,
            nextRemaining,
            nextReviewedBy,
            nextReviewedByUserId,
            nextReviewedAt,
            nextRejectionReason,
            nextLinkedTransferId,
            nextLinkedTransferNum,
            now,
            cleanOrderId,
          ]
        );
        if (pgTargetTransfer) {
          await client.query(
            `UPDATE rep_item_transfers
             SET linked_customer_order_id = $1,
                 linked_customer_order_number = $2
             WHERE id = $3`,
            [cleanOrderId, freshOrd.request_number, pgTargetTransfer.id]
          );
          if (freshOrd.invoice_id) {
            await client.query(
              `UPDATE invoices
               SET linked_rep_transfer_id = COALESCE(linked_rep_transfer_id, $1),
                   linked_rep_transfer_number = CASE WHEN COALESCE(linked_rep_transfer_number, '') = '' THEN $2 ELSE linked_rep_transfer_number END,
                   updated_at = $3
               WHERE id = $4`,
              [pgTargetTransfer.id, pgTargetTransfer.request_number, now, freshOrd.invoice_id]
            );
            if (!pgTargetTransfer.invoice_id) {
              await client.query(
                `UPDATE rep_item_transfers SET invoice_id = $1, invoice_number = $2 WHERE id = $3`,
                [freshOrd.invoice_id, freshOrd.invoice_number || '', pgTargetTransfer.id]
              );
            }
          }
        }

        const safeFromStatus = row.status ? String(row.status).slice(0, 24) : null;
        await client.query(
          `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [generateServerId('OSH'), cleanOrderId, safeFromStatus, targetStage, actor.id, actorName, reasonText, now]
        );

        const reqLabel = row.request_number || row.id;
        await recordAuditLog({
          userId: actor.id,
          userName: actorName,
          action: `تحديث مرحلة الطلب (${reqLabel}) من ${row.status || currentStatus} إلى ${targetStage}`,
          module: 'طلبات العملاء والمندوبين',
          recordId: cleanOrderId,
          oldValues: {
            status: row.status || currentStatus,
            collectedAmount: round2(row.collected_amount || 0),
            remainingAmount: round2(row.remaining_amount || 0),
            deliveryRepId: row.delivery_rep_id || null,
          },
          newValues: {
            status: targetStage,
            collectedAmount: nextCollected,
            remainingAmount: nextRemaining,
            deliveryRepId: nextDeliveryRepId,
            updatedAt: now,
          },
          notes: reasonText,
          client,
        });

        const updatedOrd = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [cleanOrderId]);
        if (!updatedOrd.rows[0]) {
          throw new AppError(404, 'الطلب غير موجود بعد التحديث', 'ORDER_NOT_FOUND');
        }
        const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [cleanOrderId]);
        const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [cleanOrderId]);
        const advPayRes = await client.query(`SELECT * FROM order_advance_payments WHERE order_id = $1 ORDER BY created_at ASC`, [cleanOrderId]);
        const invRes = row.invoice_id
          ? await client.query(`SELECT id, invoice_number, grand_total, paid_amount, remaining_amount FROM invoices WHERE id = $1`, [row.invoice_id])
          : { rows: [] };
        const invPayRes = row.invoice_id && invRes.rows[0]
          ? await client.query(`SELECT * FROM invoice_payments WHERE invoice_id = $1 ORDER BY created_at ASC`, [row.invoice_id])
          : { rows: [] };

        const invoiceMap = new Map();
        if (invRes.rows[0]) {
          const invRow = invRes.rows[0];
          invoiceMap.set(invRow.id, {
            id: invRow.id,
            invoiceNumber: invRow.invoice_number,
            grandTotal: Number(invRow.grand_total || 0),
            paidAmount: Number(invRow.paid_amount || 0),
            remainingAmount: Number(invRow.remaining_amount || 0),
            payments: invPayRes.rows.map((p) => ({
              id: p.id,
              invoiceNumber: p.invoice_number,
              amount: Number(p.amount || 0),
              date: isoDateOnly(p.date),
              paymentMethod: p.payment_method,
              cashboxName: p.cashbox_name,
              notes: p.notes || '',
              createdBy: p.created_by,
              createdAt: isoTimestamp(p.created_at),
            })),
          });
        }
        const advPaymentsMap = new Map();
        advPaymentsMap.set(
          cleanOrderId,
          advPayRes.rows.map((a) => ({ ...a, date: isoDateOnly(a.date), createdAt: isoTimestamp(a.created_at) }))
        );
        const enrichedOrder = enrichOrderCollection(
          [mapPgOrderRow(updatedOrd.rows[0], itemsRes.rows, histRes.rows)],
          invoiceMap,
          advPaymentsMap,
          actor
        )[0];

        const payloadOut = {
          order: enrichedOrder,
          invoice: updatedInvoice,
          advancePayment,
          overpaymentSurplus,
          customerCreditAdded,
        };
        if (scopedIdem) {
          await savePgIdempotency(client, scopedIdem, actor, endpoint, payloadOut);
        }
        return { deduplicated: false, ...payloadOut };
      });

      return {
        deduplicated: Boolean(out.deduplicated),
        order: out.order,
        invoice: actor?.role === 'representative' && out.invoice ? sanitizeInvoiceForRepresentative(out.invoice) : out.invoice,
        advancePayment: sanitizeAdvancePaymentForViewer(out.advancePayment, actor),
        overpaymentSurplus: round2(out.overpaymentSurplus || 0),
        customerCreditAdded: round2(out.customerCreditAdded || 0),
      };
    }

    // JSON Ledger mode
    const out = await withJsonTransaction(async (db) => {
      if (scopedIdem) {
        const dup = findJsonIdempotency(scopedIdem);
        if (dup?.order) return { ...dup, deduplicated: true };
      }

      const ordersList = Array.isArray(db.customerItemOrders) ? db.customerItemOrders : (db.customerItemOrders = []);
      const ord = ordersList.find((o) => o && o.id === cleanOrderId);
      if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');

      if (isRep) {
        const allowed = ord.deliveryRepId === rep.id || ord.representativeId === rep.id || ord.userId === actor.id;
        if (!allowed) throw new AppError(403, 'غير مصرح لك بتحديث حالة أو تحصيل طلب غير مخصص لك', 'FORBIDDEN_ORDER_ACCESS');
        assertRepCustomerRouteAccessJsonTx(db, (db.customers || []).find((customer) => customer.id === ord.customerId), rep);
      }
      // Keep authorization deterministic in the JSON ledger path as well.
      if (isRep && targetStage === 'out_for_delivery') {
        throw new AppError(403, 'تسجيل خروج الطلب للتوصيل من صلاحيات الإدارة فقط', 'FORBIDDEN_DISPATCH_BY_REP');
      }
      if (!isRep && deliveryRepIdInput) {
        const currentOrderRepId = String(ord.deliveryRepId || ord.representativeId || '').trim();
        if (deliveryRepIdInput !== currentOrderRepId && actor.role !== 'admin' && !actor.permissions?.canManageReps) {
          throw new AppError(403, 'لا يمكن تغيير أو تعيين مندوب التوصيل بدون صلاحية الإدارة أو مسؤول المناديب', 'FORBIDDEN_ORDER_REP_OVERRIDE');
        }
      }
      const currentStatus = normalizeStageSourceStatus(ord.status);
      if (['rejected', 'cancelled', 'closed'].includes(currentStatus)) {
        throw new AppError(409, `لا يمكن تعديل مرحلة طلب بحالة (${ord.status})`, 'INVALID_ORDER_TRANSITION');
      }
      const allowedNext = ORDER_STAGE_TRANSITIONS[currentStatus];
      const allowSameUncollected = isUncollectedMarker && currentStatus === 'delivered';
      const allowRepReassign =
        currentStatus === 'rep_assigned' &&
        targetStage === 'rep_assigned' &&
        (Boolean(deliveryRepIdInput) || Boolean(linkedTransferRefInput));
      if (!allowSameUncollected && !allowRepReassign && (!allowedNext || !allowedNext.has(targetStage))) {
        throw new AppError(
          409,
          `لا يمكن الانتقال مباشرة من مرحلة (${ord.status || currentStatus}) إلى (${targetStage})`,
          'INVALID_ORDER_TRANSITION'
        );
      }

      if (isRep && targetStage === 'out_for_delivery') {
      throw new AppError(403, 'تسجيل خروج الطلب للتوصيل من صلاحيات الإدارة فقط', 'FORBIDDEN_DISPATCH_BY_REP');
    }
    if (targetStage === 'cancelled' && (ord.invoiceId || currentStatus === 'invoiced')) {
        throw new AppError(
          409,
          'لا يمكن إلغاء طلب مرتبط بفاتورة مبيعات؛ يجب إلغاء الفاتورة أو عمل مرتجع مبيعات',
          'ORDER_ALREADY_INVOICED'
        );
      }
      if (targetStage === 'rep_assigned' && !deliveryRepIdInput && !ord.deliveryRepId && !ord.representativeId) {
        throw new AppError(400, 'يرجى تحديد المندوب المسؤول عند الإسناد للمندوب', 'REP_REQUIRED');
      }


      let explicitDeliveryRepRequested = false;
      let resolvedDeliveryRepId = rep?.id || null;
      let resolvedDeliveryRepName = rep?.name || '';
      if (!isRep && deliveryRepIdInput) {
        const currentOrderRepId = String(ord.deliveryRepId || ord.representativeId || '').trim();
        if (deliveryRepIdInput !== currentOrderRepId && actor.role !== 'admin' && !actor.permissions?.canManageReps) {
          throw new AppError(
            403,
            'لا يمكن تغيير أو تعيين مندوب التوصيل من خلال تحديث المرحلة بدون صلاحية الإدارة أو مسؤول المناديب',
            'FORBIDDEN_ORDER_REP_OVERRIDE'
          );
        }
        const repRow = (db.representatives || []).find((r) => r.id === deliveryRepIdInput);
        if (!repRow) throw new AppError(404, 'المندوب المحدد للتوصيل غير موجود', 'REPRESENTATIVE_NOT_FOUND');
        if (repRow.status && repRow.status !== 'active') throw new AppError(409, 'حساب المندوب غير نشط حالياً', 'REP_INACTIVE');
        resolvedDeliveryRepId = repRow.id;
        resolvedDeliveryRepName = repRow.name;
        explicitDeliveryRepRequested = true;
      }

      const jsonTransfersList = Array.isArray(db.repItemTransfers) ? db.repItemTransfers : [];
      const jsonExistingLinkId = String(ord.linkedRepTransferId || '').trim();
      let jsonTargetTransfer = null;
      const jsonEffectiveRepId = explicitDeliveryRepRequested
        ? resolvedDeliveryRepId
        : (ord.deliveryRepId || resolvedDeliveryRepId || null);
      if (linkedTransferRefInput) {
        jsonTargetTransfer = jsonTransfersList.find((r) => r.id === linkedTransferRefInput || r.requestNumber === linkedTransferRefInput) || null;
        if (!jsonTargetTransfer) throw new AppError(404, 'أمر التحويل غير موجود', 'TRANSFER_ORDER_NOT_FOUND');
        if (['rejected', 'cancelled'].includes(jsonTargetTransfer.status)) {
          throw new AppError(409, 'لا يمكن ربط الطلب بأمر تحويل مرفوض أو ملغى', 'TRANSFER_CLOSED');
        }
        if (jsonEffectiveRepId && jsonTargetTransfer.representativeId && jsonTargetTransfer.representativeId !== jsonEffectiveRepId) {
          throw new AppError(
            409,
            `أمر التحويل (${jsonTargetTransfer.requestNumber}) مخصص للمندوب (${jsonTargetTransfer.representativeName || jsonTargetTransfer.representativeId}) ولا يتطابق مع المندوب المحدد`,
            'REP_TRANSFER_REP_MISMATCH'
          );
        }
        if (jsonTargetTransfer.linkedCustomerOrderId && jsonTargetTransfer.linkedCustomerOrderId !== cleanOrderId) {
          throw new AppError(
            409,
            `أمر التحويل مربوط بالفعل بطلب عميل آخر (${jsonTargetTransfer.linkedCustomerOrderNumber || jsonTargetTransfer.linkedCustomerOrderId})`,
            'TRANSFER_ALREADY_LINKED_TO_ORDER'
          );
        }
        if (jsonExistingLinkId && jsonExistingLinkId !== jsonTargetTransfer.id) {
          throw new AppError(
            409,
            `الطلب مربوط بالفعل بأمر تحويل آخر (${ord.linkedRepTransferNumber || jsonExistingLinkId})`,
            'ORDER_ALREADY_LINKED_TO_TRANSFER'
          );
        }
        if (!explicitDeliveryRepRequested && !ord.deliveryRepId && jsonTargetTransfer.representativeId) {
          resolvedDeliveryRepId = jsonTargetTransfer.representativeId;
          resolvedDeliveryRepName = jsonTargetTransfer.representativeName || '';
          explicitDeliveryRepRequested = true;
        }
      } else if (jsonExistingLinkId && explicitDeliveryRepRequested) {
        const existingTr = jsonTransfersList.find((r) => r.id === jsonExistingLinkId) || null;
        if (existingTr && existingTr.representativeId && existingTr.representativeId !== resolvedDeliveryRepId) {
          throw new AppError(
            409,
            `الطلب مربوط بأمر التحويل (${existingTr.requestNumber}) الخاص بالمندوب (${existingTr.representativeName || existingTr.representativeId})؛ لا يمكن إسناده لمندوب آخر دون معالجة الارتباط`,
            'ORDER_REP_TRANSFER_CONFLICT'
          );
        }
      }

      if (targetStage === 'approved') {
        validateSalesAvailabilityJsonTx(db, {
          requestedBaseByProd: aggregateRequestedBaseQtyByProduct(ord.items || []),
          mode: 'order',
          excludeOrderId: cleanOrderId,
        });
      }

      if (targetStage === 'cancelled') {
        for (const adv of db.orderAdvancePayments || []) {
          if (adv.orderId === cleanOrderId && adv.status === 'active') {
            adv.status = 'credited';
          }
        }
        ord.rejectionReason = reasonText;
        updateOfferRedemptionsForOrderStatusJsonTx(db, cleanOrderId, 'cancelled', { now });
      }

      const oldSnapshot = {
        status: ord.status || currentStatus,
        collectedAmount: round2(ord.collectedAmount || 0),
        remainingAmount: round2(ord.remainingAmount || 0),
        deliveryRepId: ord.deliveryRepId || null,
      };

      let updatedInvoice = null;
      let advancePayment = null;
      let overpaymentSurplus = 0;
      let customerCreditAdded = 0;

      if (collectedAmount > 0) {
        if (ord.invoiceId) {
          const payRes = addInvoicePaymentJsonTx(
            db,
            ord.invoiceId,
            {
              amount: collectedAmount,
              cashboxId: cashboxIdInput || undefined,
              paymentMethod,
              date: paymentDate,
              notes: notes || `تحصيل على الطلب رقم ${ord.requestNumber || ord.id}`,
            },
            actor,
            idempotencyKey ? `${idempotencyKey}-invpay` : ''
          );
          updatedInvoice = payRes.invoice;
          overpaymentSurplus = round2(payRes.overpaymentSurplus || 0);
          customerCreditAdded = round2(payRes.customerCreditAdded || 0);
        } else {
          const advRes = recordOrderAdvancePaymentJsonTx(
            db,
            cleanOrderId,
            {
              amount: collectedAmount,
              cashboxId: cashboxIdInput || undefined,
              paymentMethod,
              date: paymentDate,
              notes: reasonText,
              originDeviceId: originDeviceIdInput || undefined,
            },
            actor,
            idempotencyKey ? `${idempotencyKey}-adv` : ''
          );
          advancePayment = advRes?.advancePayment || null;
          overpaymentSurplus = round2(advRes?.overpaymentSurplus || 0);
          customerCreditAdded = round2(advRes?.customerCreditAdded || 0);
        }
      }

      const prevStatus = ord.status || currentStatus;
      ord.status = targetStage;
      if (!Array.isArray(ord.items)) ord.items = [];
      if (targetStage === 'delivered' && !ord.deliveredAt) ord.deliveredAt = now;
      if (['under_review', 'approved'].includes(targetStage)) {
        if (!ord.reviewedBy) ord.reviewedBy = actorName;
        if (!ord.reviewedAt) ord.reviewedAt = now;
      }
      if (explicitDeliveryRepRequested) {
        ord.deliveryRepId = resolvedDeliveryRepId;
        ord.deliveryRepName = resolvedDeliveryRepName;
      } else if (!ord.deliveryRepId && resolvedDeliveryRepId) {
        ord.deliveryRepId = resolvedDeliveryRepId;
        ord.deliveryRepName = resolvedDeliveryRepName;
      }
      if (jsonTargetTransfer) {
        ord.linkedRepTransferId = jsonTargetTransfer.id;
        ord.linkedRepTransferNumber = jsonTargetTransfer.requestNumber;
        jsonTargetTransfer.linkedCustomerOrderId = ord.id;
        jsonTargetTransfer.linkedCustomerOrderNumber = ord.requestNumber;
        if (ord.invoiceId) {
          const inv = (db.invoices || []).find((i) => i.id === ord.invoiceId);
          if (inv) {
            if (!inv.linkedRepTransferId) inv.linkedRepTransferId = jsonTargetTransfer.id;
            if (!inv.linkedRepTransferNumber) inv.linkedRepTransferNumber = jsonTargetTransfer.requestNumber;
            inv.updatedAt = now;
          }
          if (!jsonTargetTransfer.invoiceId) {
            jsonTargetTransfer.invoiceId = ord.invoiceId;
            jsonTargetTransfer.invoiceNumber = ord.invoiceNumber || inv?.invoiceNumber || '';
          }
        }
      }
      if (notes) ord.deliveryNotes = notes;
      else if (isUncollectedMarker && !ord.deliveryNotes) ord.deliveryNotes = 'لم يتم التحصيل';

      const linkedInvSnap = !updatedInvoice && ord.invoiceId
        ? (db.invoices || []).find((inv) => inv.id === ord.invoiceId) || null
        : null;
      if (updatedInvoice) {
        ord.collectedAmount = round2(updatedInvoice.paidAmount);
        ord.remainingAmount = round2(updatedInvoice.remainingAmount);
      } else if (linkedInvSnap) {
        ord.collectedAmount = round2(linkedInvSnap.paidAmount || 0);
        ord.remainingAmount = round2(linkedInvSnap.remainingAmount ?? Math.max(0, Number(linkedInvSnap.grandTotal || 0) - Number(linkedInvSnap.paidAmount || 0)));
      } else {
        ord.collectedAmount = advancePayment
          ? round2(Number(ord.advancePaidAmount || 0))
          : round2(Number(ord.collectedAmount || 0) + collectedAmount);
        ord.remainingAmount = Math.max(0, round2(Number(ord.totalAmount || 0) - Number(ord.advancePaidAmount || 0)));
      }
      ord.version = Number(ord.version || 1) + 1;
      ord.updatedAt = now;
      ord.statusHistory = Array.isArray(ord.statusHistory) ? ord.statusHistory : [];
      ord.statusHistory.push({
        id: generateServerId('OSH'),
        fromStatus: prevStatus,
        toStatus: targetStage,
        changedByName: actorName,
        reason: reasonText,
        changedAt: now,
      });

      const invoiceMap = new Map((db.invoices || []).map((inv) => [inv.id, inv]));
      const advPaymentsMap = new Map();
      advPaymentsMap.set(
        cleanOrderId,
        (db.orderAdvancePayments || []).filter((a) => a.orderId === cleanOrderId)
      );
      const enrichedOrder = enrichOrderCollection([ord], invoiceMap, advPaymentsMap, actor)[0];

      const payloadOut = {
        order: enrichedOrder,
        invoice: updatedInvoice,
        advancePayment,
        overpaymentSurplus,
        customerCreditAdded,
      };
      return { deduplicated: false, oldSnapshot, ...payloadOut };
    });

    if (!out.deduplicated) {
      if (scopedIdem) {
        saveJsonIdempotency(scopedIdem, {
          order: out.order,
          invoice: out.invoice,
          advancePayment: out.advancePayment,
          overpaymentSurplus: out.overpaymentSurplus,
          customerCreditAdded: out.customerCreditAdded,
        });
      }
      await recordAuditLog({
        userId: actor.id,
        userName: actorName,
        action: `تحديث مرحلة الطلب (${out.order.requestNumber || cleanOrderId}) من ${out.oldSnapshot?.status || ''} إلى ${targetStage}`,
        module: 'طلبات العملاء والمندوبين',
        recordId: cleanOrderId,
        oldValues: out.oldSnapshot || null,
        newValues: {
          status: targetStage,
          collectedAmount: round2(out.order.collectedAmount || 0),
          remainingAmount: round2(out.order.remainingAmount || 0),
          deliveryRepId: out.order.deliveryRepId || null,
          updatedAt: now,
        },
        notes: reasonText,
      });
    }

    return {
      deduplicated: Boolean(out.deduplicated),
      order: out.order,
      invoice: actor?.role === 'representative' && out.invoice ? sanitizeInvoiceForRepresentative(out.invoice) : out.invoice,
      advancePayment: sanitizeAdvancePaymentForViewer(out.advancePayment, actor),
      overpaymentSurplus: round2(out.overpaymentSurplus || 0),
      customerCreditAdded: round2(out.customerCreditAdded || 0),
    };
  });
}

    const ordIds = ordRes.rows.map((r) => r.id);
    const invIds = Array.from(new Set(ordRes.rows.map((r) => r.invoice_id).filter(Boolean)));
    const ordItemsParams = [];
    const ordItemsPred = buildPgInPredicate('order_id', ordIds, ordItemsParams);
    const ordHistParams = [];
    const ordHistPred = buildPgInPredicate('order_id', ordIds, ordHistParams);
    const ordAdvParams = [];
    const ordAdvPred = buildPgInPredicate('order_id', ordIds, ordAdvParams);
    const invParams = [];
    const invPred = invIds.length ? buildPgInPredicate('id', invIds, invParams) : '';
    const invPayParams = [];
    const invPayPred = invIds.length ? buildPgInPredicate('invoice_id', invIds, invPayParams) : '';

    const [itemsRes, histRes, prodImgRes, advPayRes, invRes, invPayRes] = await Promise.all([
      pool.query(`SELECT * FROM customer_item_order_items WHERE ${ordItemsPred}`, ordItemsParams),
      pool.query(
        `SELECT * FROM order_status_history WHERE ${ordHistPred} ORDER BY changed_at ASC`,
        ordHistParams
      ),
      Promise.resolve({ rows: [] }),
      pool.query(`SELECT * FROM order_advance_payments WHERE ${ordAdvPred} ORDER BY created_at ASC`, ordAdvParams),
      invIds.length
        ? pool.query(`SELECT id, invoice_number, grand_total, paid_amount, remaining_amount FROM invoices WHERE ${invPred}`, invParams)
        : Promise.resolve({ rows: [] }),
      invIds.length
        ? pool.query(`SELECT * FROM invoice_payments WHERE ${invPayPred} ORDER BY created_at ASC`, invPayParams)
        : Promise.resolve({ rows: [] }),
    ]);

    const invPaymentsMap = new Map();
    for (const p of invPayRes.rows) {
      const l = invPaymentsMap.get(p.invoice_id) || [];
      l.push({
        id: p.id,
        invoiceNumber: p.invoice_number,
        amount: Number(p.amount || 0),
        date: isoDateOnly(p.date),
        paymentMethod: p.payment_method,
        cashboxName: p.cashbox_name,
        notes: p.notes || '',
        createdBy: p.created_by,
        createdAt: isoTimestamp(p.created_at),
      });
      invPaymentsMap.set(p.invoice_id, l);
    }

    const invoiceMap = new Map();
    for (const inv of invRes.rows) {
      invoiceMap.set(inv.id, {
        id: inv.id,
        invoiceNumber: inv.invoice_number,
        grandTotal: Number(inv.grand_total || 0),
        paidAmount: Number(inv.paid_amount || 0),
        remainingAmount: Number(inv.remaining_amount || 0),
        payments: invPaymentsMap.get(inv.id) || [],
      });
    }

    const advPaymentsMap = new Map();
    for (const a of advPayRes.rows) {
      const l = advPaymentsMap.get(a.order_id) || [];
      l.push({
        ...a,
        date: isoDateOnly(a.date),
        createdAt: isoTimestamp(a.created_at),
      });
      advPaymentsMap.set(a.order_id, l);
    }

    const itemsMap = new Map();
    for (const it of itemsRes.rows) {
      const list = itemsMap.get(it.order_id) || [];
      list.push(it);
      itemsMap.set(it.order_id, list);
    }
    const histMap = new Map();
    for (const h of histRes.rows) {
      const list = histMap.get(h.order_id) || [];
      list.push(h);
      histMap.set(h.order_id, list);
    }

    const list = enrichOrderCollection(
      ordRes.rows.map((r) => mapPgOrderRow(r, itemsMap.get(r.id) || [], histMap.get(r.id) || [])),
      invoiceMap,
      advPaymentsMap,
      actor
    );
    const filtered = list.filter((o) => matchesOrderFilters(o, filters));
    return isCustomer ? filtered.map(sanitizeCustomerVisibleOrder) : filtered;
  }

  const db = readJsonDatabase();
  const invoiceMap = new Map((db.invoices || []).map((inv) => [inv.id, inv]));
  const advPaymentsMap = new Map();
  for (const a of db.orderAdvancePayments || []) {
    const l = advPaymentsMap.get(a.orderId) || [];
    l.push(a);
    advPaymentsMap.set(a.orderId, l);
  }

  const scoped = (db.customerItemOrders || [])
    .filter((o) => {
      if (targetCustomerId && o.customerId !== targetCustomerId) return false;
      if (isRep) {
        const ownedByRepUser =
          o.userId === actor.id ||
          (rep && (o.representativeId === rep.id || o.deliveryRepId === rep.id));
        if (!ownedByRepUser) return false;
        const cust = (db.customers || []).find((c) => c.id === o.customerId);
        if (!canRepAccessCustomerByRoute(
          { salesRouteId: cust?.salesRouteId || cust?.sales_route_id || null, accountStatus: cust?.accountStatus || cust?.account_status || cust?.status },
          repRouteScope
        )) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

  const filtered = enrichOrderCollection(scoped, invoiceMap, advPaymentsMap, actor).filter((o) =>
    matchesOrderFilters(o, filters)
  );
  return isCustomer ? filtered.map(sanitizeCustomerVisibleOrder) : filtered;
}

export async function getOrderById(orderId, authContext) {
  const actor = authContext.user;
  const isCustomer = actor.role === 'customer';
  const isRep = actor.role === 'representative';
  const isSalesManager = actor.role === 'admin' || Boolean(actor.permissions?.canManageSales);

  if (!isCustomer && !isRep && !isSalesManager) {
    throw new AppError(403, 'غير مصرح لك بالوصول إلى طلبات العملاء والمندوبين', 'FORBIDDEN_ORDER_ACCESS');
  }

  if (await isPgMode()) {
    const pool = getPool();
    const ordRes = await pool.query(`SELECT * FROM customer_item_orders WHERE id = $1 LIMIT 1`, [orderId]);
    const row = ordRes.rows[0];
    if (!row) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');

    if (isCustomer && row.customer_id !== authContext.customerProfile?.id) {
      throw new AppError(403, 'غير مصرح لك بعرض طلبات عميل آخر', 'FORBIDDEN_ORDER_ACCESS');
    }
    if (isRep) {
      const rep = authContext.representativeProfile || (await getRepresentativeByUserId(actor.id));
      const ownedByRep =
        row.user_id === actor.id ||
        (rep && (row.representative_id === rep.id || row.delivery_rep_id === rep.id));
      if (!ownedByRep) {
        throw new AppError(403, 'غير مصرح لك بعرض طلبات غير مخصصة لك', 'FORBIDDEN_ORDER_ACCESS');
      }
      const scope = await getRepRouteScope(rep);
      const custRes = await pool.query(
        'SELECT sales_route_id, account_status FROM customers WHERE id = $1 LIMIT 1',
        [row.customer_id]
      );
      const customerRow = custRes.rows[0];
      if (!canRepAccessCustomerByRoute(
        { salesRouteId: customerRow?.sales_route_id || null, accountStatus: customerRow?.account_status },
        scope
      )) {
        throw new AppError(403, 'هذا الطلب خارج خط السير المخصص لك', 'FORBIDDEN_CUSTOMER_ROUTE');
      }
    }

    const [itemsRes, histRes, _prodImgUnused, advPayRes, invRes, invPayRes] = await Promise.all([
      pool.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]),
      pool.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]),
      Promise.resolve({ rows: [] }),
      pool.query(`SELECT * FROM order_advance_payments WHERE order_id = $1 ORDER BY created_at ASC`, [orderId]),
      row.invoice_id
        ? pool.query(`SELECT id, invoice_number, grand_total, paid_amount, remaining_amount FROM invoices WHERE id = $1`, [row.invoice_id])
        : Promise.resolve({ rows: [] }),
      row.invoice_id
        ? pool.query(`SELECT * FROM invoice_payments WHERE invoice_id = $1 ORDER BY created_at ASC`, [row.invoice_id])
        : Promise.resolve({ rows: [] }),
    ]);
    const invoiceMap = new Map();
    if (invRes.rows[0]) {
      const inv = invRes.rows[0];
      invoiceMap.set(inv.id, {
        id: inv.id,
        invoiceNumber: inv.invoice_number,
        grandTotal: Number(inv.grand_total || 0),
        paidAmount: Number(inv.paid_amount || 0),
        remainingAmount: Number(inv.remaining_amount || 0),
        payments: invPayRes.rows.map((p) => ({
          id: p.id,
          invoiceNumber: p.invoice_number,
          amount: Number(p.amount || 0),
          date: isoDateOnly(p.date),
          paymentMethod: p.payment_method,
          cashboxName: p.cashbox_name,
          notes: p.notes || '',
          createdBy: p.created_by,
          createdAt: isoTimestamp(p.created_at),
        })),
      });
    }
    const advPaymentsMap = new Map();
    advPaymentsMap.set(
      orderId,
      advPayRes.rows.map((a) => ({ ...a, date: isoDateOnly(a.date), createdAt: isoTimestamp(a.created_at) }))
    );
    const detailedOrder = enrichOrderCollection(
      [mapPgOrderRow(row, itemsRes.rows, histRes.rows)],
      invoiceMap,
      advPaymentsMap,
      actor
    )[0];
    return isCustomer ? sanitizeCustomerVisibleOrder(detailedOrder) : detailedOrder;
  }

  const db = readJsonDatabase();
  const order = db.customerItemOrders.find((o) => o.id === orderId);
  if (!order) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
  if (isCustomer && order.customerId !== authContext.customerProfile?.id) {
    throw new AppError(403, 'غير مصرح لك بعرض طلبات عميل آخر', 'FORBIDDEN_ORDER_ACCESS');
  }
  if (isRep) {
    const rep = authContext.representativeProfile || (await getRepresentativeByUserId(actor.id));
    const ownedByRep =
      order.userId === actor.id ||
      (rep && (order.representativeId === rep.id || order.deliveryRepId === rep.id));
    if (!ownedByRep) {
      throw new AppError(403, 'غير مصرح لك بعرض طلبات غير مخصصة لك', 'FORBIDDEN_ORDER_ACCESS');
    }
    const scope = await getRepRouteScope(rep);
    const cust = (db.customers || []).find((c) => c.id === order.customerId);
    if (!canRepAccessCustomerByRoute(
      { salesRouteId: cust?.salesRouteId || cust?.sales_route_id || null, accountStatus: cust?.status || cust?.accountStatus },
      scope
    )) {
      throw new AppError(403, 'هذا الطلب خارج خط السير المخصص لك', 'FORBIDDEN_CUSTOMER_ROUTE');
    }
  }
  const invoiceMap = new Map((db.invoices || []).map((inv) => [inv.id, inv]));
  const advPaymentsMap = new Map([
    [orderId, (db.orderAdvancePayments || []).filter((a) => a.orderId === orderId)],
  ]);
  const detailedOrder = enrichOrderCollection([order], invoiceMap, advPaymentsMap, actor)[0];
  return isCustomer ? sanitizeCustomerVisibleOrder(detailedOrder) : detailedOrder;
}

export async function createCustomerOrder(payload, authContext) {
  const actor = authContext.user;
  const isCustomer = actor.role === 'customer';
  const isRep = actor.role === 'representative';
  const settings = await getSystemSettingsSafe();

  if (isCustomer && settings.mobileConfig?.enableCustomerApp === false) {
    throw new AppError(403, 'استقبال طلبات العملاء من تطبيق الموبايل متوقف حاليًا من إعدادات الإدارة', 'CUSTOMER_APP_DISABLED');
  }
  if (isRep && settings.mobileConfig?.enableRepApp === false) {
    throw new AppError(403, 'بوابة المندوبين من تطبيق الموبايل متوقفة حاليًا من إعدادات الإدارة', 'REP_APP_DISABLED');
  }

  const requesterType = isCustomer ? 'customer' : isRep ? 'representative' : 'staff';

  // Strictly determine authoritative customerId — NEVER trust client customerId for customer accounts
  const targetCustomerId = isCustomer ? authContext.customerProfile?.id : payload.customerId;
  if (!targetCustomerId) {
    throw new AppError(
      400,
      isCustomer
        ? 'حسابك غير مربوط بملف عميل في الدليل بعد. يرجى التواصل مع الإدارة لإتمام الربط.'
        : 'يرجى تحديد العميل المطلوب إنشاء الطلب له',
      'CUSTOMER_PROFILE_REQUIRED'
    );
  }

  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  if (rawItems.length === 0) {
    throw new AppError(400, 'يجب إضافة صنف واحد على الأقل إلى السلة', 'EMPTY_ORDER_ITEMS');
  }

  const idempotencyKey = payload.idempotencyKey ? String(payload.idempotencyKey).trim().slice(0, 128) : null;
  const now = nowIso();
  const orderId = generateServerId('ORD');
  const lockProductIds = rawItems.map((i) => i?.productId).filter(Boolean);
  const [publishedStorefront, rawMarketing] = await Promise.all([
    getPublishedStorefront(),
    getRawPublishedMarketingData(),
  ]);
  const publishedMarketingLookup = buildMarketingLookup(rawMarketing);
  const allLockProductIds = collectOrderLockProductIds(lockProductIds, publishedMarketingLookup);

  if (await isPgMode()) {
    const result = await withInventoryLock(allLockProductIds, () => withTransaction(async (client) => {
      if (idempotencyKey) {
        const dup = await client.query(`SELECT * FROM customer_item_orders WHERE idempotency_key = $1 LIMIT 1`, [idempotencyKey]);
        if (dup.rows[0]) {
          const existingOrder = dup.rows[0];
          if (
            existingOrder.user_id !== actor.id ||
            existingOrder.customer_id !== targetCustomerId
          ) {
            throw new AppError(409, 'مفتاح منع التكرار مستخدم بالفعل لطلب آخر', 'IDEMPOTENCY_KEY_CONFLICT');
          }
          if (isRep) {
            const repProfile = authContext.representativeProfile || (await getRepresentativeByUserId(actor.id));
            if (!repProfile) throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
            await assertRepCustomerRouteAccessPgTx(client, existingOrder.customer_id, repProfile);
          }
          const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [existingOrder.id]);
          const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [existingOrder.id]);
          return { order: mapPgOrderRow(existingOrder, itemsRes.rows, histRes.rows), deduplicated: true };
        }
      }

      const custRes = await client.query(`SELECT * FROM customers WHERE id = $1 LIMIT 1`, [targetCustomerId]);
      const cust = custRes.rows[0];
      if (!cust) throw new AppError(404, 'ملف العميل غير موجود', 'CUSTOMER_NOT_FOUND');
      if (cust.status === 'blocked') throw new AppError(403, 'حساب العميل موقوف حاليًا ولا يمكنه إرسال طلبات', 'CUSTOMER_BLOCKED');
      if (isCustomer) {
        const accStatus = String(cust.account_status || 'active');
        if (accStatus === 'pending_activation' || accStatus === 'pending_review') {
          throw new AppError(403, 'حسابك بانتظار تفعيل الإدارة. يرجى التواصل مع خدمة العملاء لتفعيل الحساب قبل إرسال طلبات الشراء.', 'ACCOUNT_PENDING_ACTIVATION');
        }
        if (accStatus === 'rejected') {
          throw new AppError(403, 'تم رفض تفعيل حسابك. يرجى التواصل مع خدمة العملاء.', 'ACCOUNT_REJECTED');
        }
        if (accStatus === 'suspended') {
          throw new AppError(403, 'حسابك موقوف حاليًا ولا يمكنه إرسال طلبات شراء.', 'ACCOUNT_SUSPENDED');
        }
      }

      let repProfile = null;
      if (isRep) {
        repProfile = authContext.representativeProfile || (await client.query('SELECT id, name FROM representatives WHERE user_id = $1 LIMIT 1', [actor.id])).rows[0];
        if (!repProfile) {
          throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
        }
        await assertRepCustomerRouteAccessPgTx(client, cust.id, repProfile);
      }

      const customerPriceCtx = {
        id: cust.id,
        customerGroup: cust.customer_group || '',
        governorate: cust.governorate || '',
        area: cust.area || '',
        defaultSaleChannel: cust.default_sale_channel || 'wholesale',
        priceHistory: cust.price_history && typeof cust.price_history === 'object' ? cust.price_history : {},
      };

      const productsById = await loadOrderCandidateProductsPgTx(client, allLockProductIds);
      const candidateOfferIds = (publishedMarketingLookup.offers || []).map((o) => o.id).filter(Boolean);
      const cappedOfferIds = (publishedMarketingLookup.offers || [])
        .filter((o) => o && (o.maxTotalUses !== null && o.maxTotalUses !== undefined || o.maxUsesPerCustomer !== null && o.maxUsesPerCustomer !== undefined))
        .map((o) => o.id)
        .filter(Boolean);
      if (cappedOfferIds.length > 0) {
        const lockOffParams = [];
        const lockOffPred = buildPgInPredicate('id', cappedOfferIds, lockOffParams);
        await client.query(`SELECT id FROM marketing_offers WHERE ${lockOffPred} FOR UPDATE`, lockOffParams);
      }
      const usageStats = await loadOfferUsageStatsPgTx(client, candidateOfferIds, cust.id);

      const pricingEval = evaluateCartPricingAndOffers({
        items: rawItems,
        customerId: cust.id,
        customer: customerPriceCtx,
        saleChannel: payload.saleChannel || null,
        productsById,
        marketingLookup: publishedMarketingLookup,
        publishedStorefront,
        usageStats,
      });

      const resolvedItems = pricingEval.allItems.map((it) => ({
        id: generateServerId('OITM'),
        productId: it.productId,
        productCode: it.productCode || '',
        productName: it.productName || '',
        unit: it.unit,
        unitFactor: Number(it.unitFactor || 1),
        quantity: Number(it.quantity),
        unitPrice: round2(it.unitPrice || 0),
        regularUnitPrice: round2(it.regularUnitPrice ?? it.unitPrice ?? 0),
        offerDiscount: round2(it.offerDiscount || 0),
        appliedOfferId: it.appliedOfferId || undefined,
        isFreeGift: Boolean(it.isFreeGift),
        giftSourceOfferId: it.giftSourceOfferId || undefined,
      }));

      await validateSalesAvailabilityPgTx(client, {
        requestedBaseByProd: aggregateRequestedBaseQtyByProduct(resolvedItems),
        mode: 'order',
      });

      const totalAmount = pricingEval.grandTotal;
      await assertCustomerOrderMeetsMinimumPgTx(client, cust.id, totalAmount, { requesterType });

      const seqRes = await client.query(`SELECT nextval('seq_customer_order_no') AS n`);
      const seqNum = Number(seqRes.rows[0]?.n || 1);
      const requestNumber = `COR-${String(seqNum).padStart(5, '0')}`;

      const customerPhone = String(payload.customerPhone || cust.phone || '').trim();
      const shopName = String(payload.shopName || cust.shop_name || '').trim();
      const deliveryAddress = String(payload.deliveryAddress || cust.address || cust.shop_address || '').trim();
      const geoCoordinates = String(payload.geoCoordinates || cust.geo_coordinates || cust.map_location || '').trim();
      const sourcePlatform = String(payload.sourcePlatform || 'web').slice(0, 24);
      const originDeviceId = payload.originDeviceId ? String(payload.originDeviceId).slice(0, 64) : null;

      const ordActorCtx = await resolveActorIdentityPgTx(client, actor);
      let snapshotRouteId = cust.sales_route_id || null;
      let snapshotRouteName = '';
      if (snapshotRouteId) {
        const srRes = await client.query(`SELECT name FROM sales_routes WHERE id = $1 LIMIT 1`, [snapshotRouteId]);
        snapshotRouteName = srRes.rows[0]?.name || '';
      }
      await client.query(
        `INSERT INTO customer_item_orders (
          id, request_number, customer_id, user_id, requester_type, submitted_by_name,
          representative_id, representative_name, customer_name, customer_phone, shop_name,
          delivery_address, geo_coordinates, sales_route_id, sales_route_name, total_amount, advance_paid_amount, remaining_amount,
          sale_channel, subtotal_before_discount, offer_discount_total, cart_offer_id, cart_offer_discount, applied_offer_ids, applied_offers_snapshot,
          status, source_platform, origin_device_id, sync_status, notes, idempotency_key,
          actor_identity_id, actor_employee_id, acting_role, created_at, updated_at
        )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,0,$16,$17,$18,$19,$20,$21,$22,$23,'pending',$24,$25,'synced',$26,$27,$28,$29,$30,$31,$31)`,
        [
          orderId,
          requestNumber,
          cust.id,
          actor.id,
          requesterType,
          actor.fullName,
          repProfile?.id || null,
          repProfile?.name || '',
          cust.name,
          customerPhone,
          shopName,
          deliveryAddress,
          geoCoordinates,
          snapshotRouteId,
          snapshotRouteName,
          totalAmount,
          pricingEval.saleChannel,
          pricingEval.subtotalBeforeDiscount,
          pricingEval.offerDiscountTotal,
          pricingEval.cartOfferId || null,
          pricingEval.cartOfferDiscount,
          JSON.stringify(pricingEval.appliedOfferIds || []),
          JSON.stringify(pricingEval.appliedOffersSnapshot || []),
          sourcePlatform,
          originDeviceId,
          String(payload.notes || '').trim(),
          idempotencyKey,
          ordActorCtx.actorIdentityId || null,
          ordActorCtx.actorEmployeeId || null,
          ordActorCtx.actingRole || actor.role || null,
          now,
        ]
      );

      for (const it of resolvedItems) {
        await client.query(
          `INSERT INTO customer_item_order_items (
            id, order_id, product_id, product_code, product_name, product_image,
            unit, unit_factor, quantity, reference_unit_price,
            regular_unit_price, offer_discount, applied_offer_id, is_free_gift, gift_source_offer_id
          )
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            it.id,
            orderId,
            it.productId,
            it.productCode,
            it.productName,
            null,
            it.unit,
            it.unitFactor,
            it.quantity,
            it.unitPrice,
            it.regularUnitPrice,
            it.offerDiscount,
            it.appliedOfferId || null,
            Boolean(it.isFreeGift),
            it.giftSourceOfferId || null,
          ]
        );
      }

      if (pricingEval.appliedOffersSnapshot.length > 0) {
        await syncOrderOfferRedemptionsPgTx(client, {
          orderId,
          customerId: cust.id,
          appliedOffersSnapshot: pricingEval.appliedOffersSnapshot,
          status: 'reserved',
          now,
        });
      }

      const histId = generateServerId('OSH');
      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,NULL,'pending',$3,$4,$5,$6)`,
        [
          histId,
          orderId,
          actor.id,
          actor.fullName,
          isRep ? `إنشاء طلب جديد من المندوب (${repProfile?.name || actor.fullName})` : 'إنشاء طلب جديد من العميل',
          now,
        ]
      );

      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
      const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
      const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
      return { order: mapPgOrderRow(ordRes.rows[0], itemsRes.rows, histRes.rows), deduplicated: false };
    }));

    if (!result.deduplicated) {
      await recordAuditLog({
        userId: actor.id,
        userName: actor.fullName,
        action: `إرسال طلب ${isRep ? 'مندوب' : 'عميل'} جديد (${result.order.requestNumber})`,
        module: 'طلبات العملاء والمندوبين',
        recordId: result.order.id,
      });
      await emitCentralNotification({
        recipientRole: 'admin',
        type: 'new_customer_order',
        severity: 'info',
        title: `طلب شراء جديد (${result.order.requestNumber})`,
        body: `من: ${result.order.customerName || actor.fullName} — الإجمالي: ${result.order.totalAmount}`,
        entityType: 'order',
        entityId: result.order.id,
        actionRoute: 'orders',
        dedupKey: `ord-new-admin-${result.order.id}`,
        metadata: { orderId: result.order.id, requestNumber: result.order.requestNumber, customerId: result.order.customerId },
        alsoAdminNotification: true,
      }).catch(() => {});
      if (result.order.customerId) {
        await emitCentralNotification({
          recipientRole: 'customer',
          recipientUserId: isCustomer ? actor.id : result.order.userId || null,
          recipientCustomerId: result.order.customerId,
          type: 'order_received',
          severity: 'success',
          title: `تم استلام طلبك (${result.order.requestNumber})`,
          body: 'طلبك الآن قيد المراجعة من الإدارة وسنبلغك فور تحديث حالته.',
          entityType: 'order',
          entityId: result.order.id,
          actionRoute: 'orders',
          dedupKey: `ord-recv-cust-${result.order.id}`,
          metadata: { orderId: result.order.id, status: 'pending' },
        }).catch(() => {});
      }
    }
    return isCustomer ? { ...result, order: sanitizeCustomerVisibleOrder(result.order) } : result;
  }

  // JSON Ledger fallback
  const result = await withInventoryLock(allLockProductIds, () => withJsonTransaction(async (db) => {
    if (idempotencyKey) {
      const existing = db.customerItemOrders.find((o) => o.idempotencyKey === idempotencyKey);
      if (existing) {
        if (
          existing.userId !== actor.id ||
          existing.customerId !== targetCustomerId
        ) {
          throw new AppError(409, 'مفتاح منع التكرار مستخدم بالفعل لطلب آخر', 'IDEMPOTENCY_KEY_CONFLICT');
        }
        if (isRep) {
          const repProfile = authContext.representativeProfile || (db.representatives || []).find((r) => r.userId === actor.id);
          if (!repProfile) throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
          assertRepCustomerRouteAccessJsonTx(
            db,
            (db.customers || []).find((customer) => customer.id === existing.customerId),
            repProfile
          );
        }
        return { order: existing, deduplicated: true };
      }
    }

    const cust = db.customers.find((c) => c.id === targetCustomerId);
    if (!cust) throw new AppError(404, 'ملف العميل غير موجود', 'CUSTOMER_NOT_FOUND');
    if (cust.status === 'blocked') throw new AppError(403, 'حساب العميل موقوف حاليًا ولا يمكنه إرسال طلبات', 'CUSTOMER_BLOCKED');
    if (isCustomer) {
      const accStatus = String(cust.accountStatus || 'active');
      if (accStatus === 'pending_activation' || accStatus === 'pending_review') {
        throw new AppError(403, 'حسابك بانتظار تفعيل الإدارة. يرجى التواصل مع خدمة العملاء لتفعيل الحساب قبل إرسال طلبات الشراء.', 'ACCOUNT_PENDING_ACTIVATION');
      }
      if (accStatus === 'rejected') {
        throw new AppError(403, 'تم رفض تفعيل حسابك. يرجى التواصل مع خدمة العملاء.', 'ACCOUNT_REJECTED');
      }
      if (accStatus === 'suspended') {
        throw new AppError(403, 'حسابك موقوف حاليًا ولا يمكنه إرسال طلبات شراء.', 'ACCOUNT_SUSPENDED');
      }
    }

    let repProfile = null;
    if (isRep) {
      repProfile = authContext.representativeProfile || (db.representatives || []).find((r) => r.userId === actor.id);
      if (!repProfile) {
        throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
      }
      assertRepCustomerRouteAccessJsonTx(db, cust, repProfile);
    }

    const productsById = new Map((db.products || []).map((p) => [p.id, p]));
    const candidateOfferIds = (publishedMarketingLookup.offers || []).map((o) => o.id).filter(Boolean);
    const usageStats = loadOfferUsageStatsJson(db, candidateOfferIds, cust.id);

    const pricingEval = evaluateCartPricingAndOffers({
      items: rawItems,
      customerId: cust.id,
      customer: cust,
      saleChannel: payload.saleChannel || null,
      productsById,
      marketingLookup: publishedMarketingLookup,
      publishedStorefront,
      usageStats,
    });

    const resolvedItems = pricingEval.allItems.map((it) => ({
      productId: it.productId,
      productCode: it.productCode || '',
      productName: it.productName || '',
      unit: it.unit,
      unitFactor: Number(it.unitFactor || 1),
      quantity: Number(it.quantity),
      unitPrice: round2(it.unitPrice || 0),
      regularUnitPrice: round2(it.regularUnitPrice ?? it.unitPrice ?? 0),
      offerDiscount: round2(it.offerDiscount || 0),
      appliedOfferId: it.appliedOfferId || undefined,
      isFreeGift: Boolean(it.isFreeGift),
      giftSourceOfferId: it.giftSourceOfferId || undefined,
    }));

    validateSalesAvailabilityJsonTx(db, {
      requestedBaseByProd: aggregateRequestedBaseQtyByProduct(resolvedItems),
      mode: 'order',
    });

    const totalAmount = pricingEval.grandTotal;
    assertCustomerOrderMeetsMinimumJsonTx(db, cust.id, totalAmount, { requesterType });

    const seqNum = nextJsonSequence(db, 'customerOrderNo', db.customerItemOrders, 'requestNumber', /(\d+)$/);
    const requestNumber = `COR-${String(seqNum).padStart(5, '0')}`;

    const ordActorCtxJson = resolveActorIdentityJsonTx(db, actor);
    const snapshotRouteIdJson = cust.salesRouteId || undefined;
    const snapshotRouteNameJson = snapshotRouteIdJson
      ? ((db.salesRoutes || []).find((r) => r && r.id === snapshotRouteIdJson)?.name || undefined)
      : undefined;
    const newOrder = {
      id: orderId,
      requestNumber,
      customerId: cust.id,
      userId: actor.id,
      requesterType,
      submittedByName: actor.fullName,
      representativeId: repProfile?.id || undefined,
      representativeName: repProfile?.name || undefined,
      customerName: cust.name,
      customerPhone: String(payload.customerPhone || cust.phone || '').trim(),
      shopName: String(payload.shopName || cust.shopName || '').trim(),
      deliveryAddress: String(payload.deliveryAddress || cust.address || '').trim(),
      geoCoordinates: String(payload.geoCoordinates || cust.geoCoordinates || '').trim(),
      salesRouteId: snapshotRouteIdJson,
      salesRouteName: snapshotRouteNameJson,
      saleChannel: pricingEval.saleChannel,
      subtotalBeforeDiscount: pricingEval.subtotalBeforeDiscount,
      offerDiscountTotal: pricingEval.offerDiscountTotal,
      cartOfferId: pricingEval.cartOfferId || undefined,
      cartOfferDiscount: pricingEval.cartOfferDiscount,
      appliedOfferIds: pricingEval.appliedOfferIds || [],
      appliedOffersSnapshot: pricingEval.appliedOffersSnapshot || [],
      totalAmount,
      advancePaidAmount: 0,
      remainingAmount: totalAmount,
      collectedAmount: 0,
      items: resolvedItems,
      status: 'pending',
      sourcePlatform: String(payload.sourcePlatform || 'web').slice(0, 24),
      originDeviceId: payload.originDeviceId || undefined,
      syncStatus: 'synced',
      version: 1,
      notes: String(payload.notes || '').trim(),
      idempotencyKey: idempotencyKey || undefined,
      actorIdentityId: ordActorCtxJson.actorIdentityId,
      actorEmployeeId: ordActorCtxJson.actorEmployeeId,
      actingRole: ordActorCtxJson.actingRole,
      statusHistory: [
        {
          id: generateServerId('OSH'),
          fromStatus: null,
          toStatus: 'pending',
          changedByName: actor.fullName,
          reason: isRep ? `إنشاء طلب جديد من المندوب (${repProfile?.name || actor.fullName})` : 'إنشاء طلب جديد من العميل',
          changedAt: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };

    db.customerItemOrders.unshift(newOrder);
    if (pricingEval.appliedOffersSnapshot.length > 0) {
      syncOrderOfferRedemptionsJsonTx(db, {
        orderId,
        customerId: cust.id,
        appliedOffersSnapshot: pricingEval.appliedOffersSnapshot,
        status: 'reserved',
        now,
      });
    }
    return { order: newOrder, deduplicated: false };
  }));

  if (!result.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `إرسال طلب ${isRep ? 'مندوب' : 'عميل'} جديد (${result.order.requestNumber})`,
      module: 'طلبات العملاء والمندوبين',
      recordId: result.order.id,
    });
    await emitCentralNotification({
      recipientRole: 'admin',
      type: 'new_customer_order',
      severity: 'info',
      title: `طلب شراء جديد (${result.order.requestNumber})`,
      body: `من: ${result.order.customerName || actor.fullName} — الإجمالي: ${result.order.totalAmount}`,
      entityType: 'order',
      entityId: result.order.id,
      actionRoute: 'orders',
      dedupKey: `ord-new-admin-${result.order.id}`,
      metadata: { orderId: result.order.id, requestNumber: result.order.requestNumber, customerId: result.order.customerId },
      alsoAdminNotification: true,
    }).catch(() => {});
    if (result.order.customerId) {
      await emitCentralNotification({
        recipientRole: 'customer',
        recipientUserId: isCustomer ? actor.id : result.order.userId || null,
        recipientCustomerId: result.order.customerId,
        type: 'order_received',
        severity: 'success',
        title: `تم استلام طلبك (${result.order.requestNumber})`,
        body: 'طلبك الآن قيد المراجعة من الإدارة وسنبلغك فور تحديث حالته.',
        entityType: 'order',
        entityId: result.order.id,
        actionRoute: 'orders',
        dedupKey: `ord-recv-cust-${result.order.id}`,
        metadata: { orderId: result.order.id, status: 'pending' },
      }).catch(() => {});
    }
  }
  return isCustomer ? { ...result, order: sanitizeCustomerVisibleOrder(result.order) } : result;
}

function buildRepRouteScopeFromJson(db, repProfile) {
  const allRoutes = Array.isArray(db.salesRoutes) ? db.salesRoutes : [];
  if (allRoutes.length === 0) return { active: false, allowedRouteIds: new Set() };
  return {
    active: true,
    allowedRouteIds: new Set(
      allRoutes
        .filter((route) => route.status === 'active' && route.representativeId === repProfile?.id)
        .map((route) => route.id)
    ),
  };
}

function assertRepCustomerRouteAccess(customer, scope) {
  if (!canRepAccessCustomerByRoute(
    {
      salesRouteId: customer?.salesRouteId || customer?.sales_route_id || null,
      accountStatus: customer?.accountStatus || customer?.account_status || customer?.status || 'active',
    },
    scope
  )) {
    throw new AppError(403, 'لا يمكنك الوصول إلى عميل خارج خط السير المخصص لك', 'FORBIDDEN_CUSTOMER_ROUTE');
  }
}

async function assertRepCustomerRouteAccessPgTx(client, customerId, repProfile) {
  // Use the transaction's client rather than pool.query so a pool size of 1 cannot deadlock.
  const routesResult = await client.query('SELECT id, representative_id, status FROM sales_routes');
  const routes = routesResult.rows || [];
  const scope = routes.length === 0
    ? { active: false, allowedRouteIds: new Set() }
    : {
        active: true,
        allowedRouteIds: new Set(
          routes
            .filter((route) => route.status === 'active' && route.representative_id === repProfile?.id)
            .map((route) => route.id)
        ),
      };
  const result = await client.query(
    'SELECT sales_route_id, account_status FROM customers WHERE id = $1 LIMIT 1',
    [customerId]
  );
  assertRepCustomerRouteAccess(result.rows[0], scope);
}

function assertRepCustomerRouteAccessJsonTx(db, customer, repProfile) {
  assertRepCustomerRouteAccess(customer, buildRepRouteScopeFromJson(db, repProfile));
}

function assertPendingOrderOwnership(ord, authContext) {
  const actor = authContext.user;
  if (actor.role === 'customer') {
    const custId = authContext.customerProfile?.id;
    if (!custId || ord.customerId !== custId) {
      throw new AppError(403, 'غير مصرح لك بالوصول إلى طلب لا يخص حسابك', 'FORBIDDEN_ORDER_ACCESS');
    }
  } else if (actor.role === 'representative') {
    const repId = authContext.representativeProfile?.id;
    const isOwner = ord.userId === actor.id || (repId && ord.representativeId === repId);
    if (!isOwner) {
      throw new AppError(403, 'غير مصرح لك بتعديل أو إلغاء طلب لا يخصك', 'FORBIDDEN_ORDER_ACCESS');
    }
  } else if (actor.role !== 'admin' && !actor.permissions?.canManageSales) {
    throw new AppError(403, 'ليس لديك صلاحية تعديل هذا الطلب', 'FORBIDDEN');
  }
  if (ord.status !== 'pending') {
    throw new AppError(
      409,
      'لا يمكن تعديل أو إلغاء الطلب بعد بدء مراجعته أو اعتماده من الإدارة',
      'ORDER_ALREADY_PROCESSED'
    );
  }
}

export async function updateOwnPendingOrder(orderId, payload = {}, authContext) {
  const actor = authContext.user;
  const now = nowIso();
  const hasItems = payload.items !== undefined;
  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  if (hasItems && rawItems.length === 0) {
    throw new AppError(400, 'يجب إضافة صنف واحد على الأقل إلى الطلب', 'EMPTY_ORDER_ITEMS');
  }

  const lockUpdatePids = hasItems ? rawItems.map((i) => i?.productId).filter(Boolean) : [];
  const [updPublishedStorefront, rawUpdMarketing] = hasItems
    ? await Promise.all([getPublishedStorefront(), getRawPublishedMarketingData()])
    : [null, null];
  const updPublishedMarketingLookup = rawUpdMarketing ? buildMarketingLookup(rawUpdMarketing) : null;
  const allLockUpdatePids = hasItems ? collectOrderLockProductIds(lockUpdatePids, updPublishedMarketingLookup) : [];

  if (await isPgMode()) {
    const order = await withInventoryLock(allLockUpdatePids, () => withTransaction(async (client) => {
      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [orderId]);
      const row = ordRes.rows[0];
      if (!row) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
      assertPendingOrderOwnership(mapPgOrderRow(row, [], []), authContext);
      if (actor.role === 'representative') {
        const repProfile = authContext.representativeProfile || (await client.query('SELECT id, name FROM representatives WHERE user_id = $1 LIMIT 1', [actor.id])).rows[0];
        if (!repProfile) throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
        await assertRepCustomerRouteAccessPgTx(client, row.customer_id, repProfile);
      }
      if (actor.role === 'customer') {
        const custAccRes = await client.query(`SELECT account_status FROM customers WHERE id = $1 LIMIT 1`, [row.customer_id]);
        const accStatus = String(custAccRes.rows[0]?.account_status || 'active');
        if (accStatus === 'pending_activation' || accStatus === 'pending_review') {
          throw new AppError(403, 'حسابك بانتظار تفعيل الإدارة. لا يمكن تعديل أو تأكيد طلبات الشراء قبل التفعيل.', 'ACCOUNT_PENDING_ACTIVATION');
        }
        if (accStatus === 'rejected') {
          throw new AppError(403, 'تم رفض تفعيل حسابك. يرجى التواصل مع خدمة العملاء.', 'ACCOUNT_REJECTED');
        }
        if (accStatus === 'suspended') {
          throw new AppError(403, 'حسابك موقوف حاليًا.', 'ACCOUNT_SUSPENDED');
        }
      }

      let nextTotalAmount = Number(row.total_amount || 0);
      let nextSaleChannel = payload.saleChannel || row.sale_channel || 'wholesale';
      let nextSubtotalBeforeDiscount = Number(row.subtotal_before_discount || nextTotalAmount);
      let nextOfferDiscountTotal = Number(row.offer_discount_total || 0);
      let nextCartOfferId = row.cart_offer_id || null;
      let nextCartOfferDiscount = Number(row.cart_offer_discount || 0);
      let nextAppliedOfferIds = Array.isArray(row.applied_offer_ids) ? row.applied_offer_ids : [];
      let nextAppliedOffersSnapshot = Array.isArray(row.applied_offers_snapshot) ? row.applied_offers_snapshot : [];

      if (hasItems) {
        const custRowRes = await client.query(
          `SELECT id, price_history, customer_group, governorate, area, default_sale_channel FROM customers WHERE id = $1 LIMIT 1`,
          [row.customer_id]
        );
        const custRow = custRowRes.rows[0];
        const customerPriceCtx = custRow
          ? {
              id: custRow.id,
              customerGroup: custRow.customer_group || '',
              governorate: custRow.governorate || '',
              area: custRow.area || '',
              defaultSaleChannel: custRow.default_sale_channel || 'wholesale',
              priceHistory: custRow.price_history && typeof custRow.price_history === 'object' ? custRow.price_history : {},
            }
          : null;

        const productsById = await loadOrderCandidateProductsPgTx(client, allLockUpdatePids);
        const candidateOfferIds = (updPublishedMarketingLookup?.offers || []).map((o) => o.id).filter(Boolean);
        const cappedOfferIds = (updPublishedMarketingLookup?.offers || [])
          .filter((o) => o && (o.maxTotalUses !== null && o.maxTotalUses !== undefined || o.maxUsesPerCustomer !== null && o.maxUsesPerCustomer !== undefined))
          .map((o) => o.id)
          .filter(Boolean);
        if (cappedOfferIds.length > 0) {
          const lockOffParams = [];
          const lockOffPred = buildPgInPredicate('id', cappedOfferIds, lockOffParams);
          await client.query(`SELECT id FROM marketing_offers WHERE ${lockOffPred} FOR UPDATE`, lockOffParams);
        }
        const usageStats = await loadOfferUsageStatsPgTx(client, candidateOfferIds, row.customer_id, { excludeOrderId: orderId });

        const pricingEval = evaluateCartPricingAndOffers({
          items: rawItems,
          customerId: row.customer_id,
          customer: customerPriceCtx,
          saleChannel: payload.saleChannel || row.sale_channel || null,
          productsById,
          marketingLookup: updPublishedMarketingLookup,
          publishedStorefront: updPublishedStorefront,
          usageStats,
        });

        const resolvedItems = pricingEval.allItems.map((it) => ({
          id: generateServerId('OITM'),
          productId: it.productId,
          productCode: it.productCode || '',
          productName: it.productName || '',
          unit: it.unit,
          unitFactor: Number(it.unitFactor || 1),
          quantity: Number(it.quantity),
          unitPrice: round2(it.unitPrice || 0),
          regularUnitPrice: round2(it.regularUnitPrice ?? it.unitPrice ?? 0),
          offerDiscount: round2(it.offerDiscount || 0),
          appliedOfferId: it.appliedOfferId || undefined,
          isFreeGift: Boolean(it.isFreeGift),
          giftSourceOfferId: it.giftSourceOfferId || undefined,
        }));

        await validateSalesAvailabilityPgTx(client, {
          requestedBaseByProd: aggregateRequestedBaseQtyByProduct(resolvedItems),
          mode: 'order',
          excludeOrderId: orderId,
        });

        nextTotalAmount = pricingEval.grandTotal;
        await assertCustomerOrderMeetsMinimumPgTx(client, row.customer_id, nextTotalAmount, {
          requesterType: actor.role === 'customer' ? 'customer' : (row.requester_type || 'staff'),
        });
        nextSaleChannel = pricingEval.saleChannel;
        nextSubtotalBeforeDiscount = pricingEval.subtotalBeforeDiscount;
        nextOfferDiscountTotal = pricingEval.offerDiscountTotal;
        nextCartOfferId = pricingEval.cartOfferId || null;
        nextCartOfferDiscount = pricingEval.cartOfferDiscount;
        nextAppliedOfferIds = pricingEval.appliedOfferIds || [];
        nextAppliedOffersSnapshot = pricingEval.appliedOffersSnapshot || [];

        await client.query(`DELETE FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
        for (const it of resolvedItems) {
          await client.query(
            `INSERT INTO customer_item_order_items (
              id, order_id, product_id, product_code, product_name, product_image,
              unit, unit_factor, quantity, reference_unit_price,
              regular_unit_price, offer_discount, applied_offer_id, is_free_gift, gift_source_offer_id
            )
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
            [
              it.id,
              orderId,
              it.productId,
              it.productCode,
              it.productName,
              null,
              it.unit,
              it.unitFactor,
              it.quantity,
              it.unitPrice,
              it.regularUnitPrice,
              it.offerDiscount,
              it.appliedOfferId || null,
              Boolean(it.isFreeGift),
              it.giftSourceOfferId || null,
            ]
          );
        }
        await syncOrderOfferRedemptionsPgTx(client, {
          orderId,
          customerId: row.customer_id,
          appliedOffersSnapshot: nextAppliedOffersSnapshot,
          status: 'reserved',
          now,
        });
      }

      const advancePaid = round2(row.advance_paid_amount || 0);
      const nextRemaining = Math.max(0, round2(nextTotalAmount - advancePaid));
      await client.query(
        `UPDATE customer_item_orders SET
          customer_phone = $1, shop_name = $2, delivery_address = $3, geo_coordinates = $4,
          notes = $5, total_amount = $6, remaining_amount = $7,
          sale_channel = $8, subtotal_before_discount = $9, offer_discount_total = $10,
          cart_offer_id = $11, cart_offer_discount = $12, applied_offer_ids = $13, applied_offers_snapshot = $14,
          version = COALESCE(version, 1) + 1, updated_at = $15
         WHERE id = $16`,
        [
          payload.customerPhone !== undefined ? String(payload.customerPhone || '').trim() : (row.customer_phone || ''),
          payload.shopName !== undefined ? String(payload.shopName || '').trim() : (row.shop_name || ''),
          payload.deliveryAddress !== undefined ? String(payload.deliveryAddress || '').trim() : (row.delivery_address || ''),
          payload.geoCoordinates !== undefined ? String(payload.geoCoordinates || '').trim() : (row.geo_coordinates || ''),
          payload.notes !== undefined ? String(payload.notes || '').trim() : (row.notes || ''),
          nextTotalAmount,
          nextRemaining,
          nextSaleChannel,
          nextSubtotalBeforeDiscount,
          nextOfferDiscountTotal,
          nextCartOfferId,
          nextCartOfferDiscount,
          JSON.stringify(nextAppliedOfferIds),
          JSON.stringify(nextAppliedOffersSnapshot),
          now,
          orderId,
        ]
      );
      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,'pending','pending',$3,$4,$5,$6)`,
        [generateServerId('OSH'), orderId, actor.id, actor.fullName, 'تعديل تفاصيل الطلب قبل المراجعة', now]
      );

      const updated = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
      const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
      const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
      return mapPgOrderRow(updated.rows[0], itemsRes.rows, histRes.rows);
    }));

    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `تعديل تفاصيل الطلب المعلق (${order.requestNumber})`,
      module: 'طلبات العملاء والمندوبين',
      recordId: orderId,
    });
    return getOrderById(orderId, authContext);
  }

  const order = await withInventoryLock(allLockUpdatePids, () => withJsonTransaction(async (db) => {
    const ord = db.customerItemOrders.find((o) => o.id === orderId);
    if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
    assertPendingOrderOwnership(ord, authContext);
    if (actor.role === 'representative') {
      const repProfile = authContext.representativeProfile || (db.representatives || []).find((r) => r.userId === actor.id);
      if (!repProfile) throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
      assertRepCustomerRouteAccessJsonTx(db, (db.customers || []).find((c) => c.id === ord.customerId), repProfile);
    }
    if (actor.role === 'customer') {
      const custAcc = db.customers.find((c) => c.id === ord.customerId);
      const accStatus = String(custAcc?.accountStatus || 'active');
      if (accStatus === 'pending_activation' || accStatus === 'pending_review') {
        throw new AppError(403, 'حسابك بانتظار تفعيل الإدارة. لا يمكن تعديل أو تأكيد طلبات الشراء قبل التفعيل.', 'ACCOUNT_PENDING_ACTIVATION');
      }
      if (accStatus === 'rejected') {
        throw new AppError(403, 'تم رفض تفعيل حسابك. يرجى التواصل مع خدمة العملاء.', 'ACCOUNT_REJECTED');
      }
      if (accStatus === 'suspended') {
        throw new AppError(403, 'حسابك موقوف حاليًا.', 'ACCOUNT_SUSPENDED');
      }
    }

    if (hasItems) {
      const cust = db.customers.find((c) => c.id === ord.customerId) || null;
      const productsById = new Map((db.products || []).map((p) => [p.id, p]));
      const candidateOfferIds = (updPublishedMarketingLookup?.offers || []).map((o) => o.id).filter(Boolean);
      const usageStats = loadOfferUsageStatsJson(db, candidateOfferIds, ord.customerId, { excludeOrderId: orderId });

      const pricingEval = evaluateCartPricingAndOffers({
        items: rawItems,
        customerId: ord.customerId,
        customer: cust,
        saleChannel: payload.saleChannel || ord.saleChannel || null,
        productsById,
        marketingLookup: updPublishedMarketingLookup,
        publishedStorefront: updPublishedStorefront,
        usageStats,
      });

      const resolvedItems = pricingEval.allItems.map((it) => ({
        productId: it.productId,
        productCode: it.productCode || '',
        productName: it.productName || '',
        unit: it.unit,
        unitFactor: Number(it.unitFactor || 1),
        quantity: Number(it.quantity),
        unitPrice: round2(it.unitPrice || 0),
        regularUnitPrice: round2(it.regularUnitPrice ?? it.unitPrice ?? 0),
        offerDiscount: round2(it.offerDiscount || 0),
        appliedOfferId: it.appliedOfferId || undefined,
        isFreeGift: Boolean(it.isFreeGift),
        giftSourceOfferId: it.giftSourceOfferId || undefined,
      }));

      validateSalesAvailabilityJsonTx(db, {
        requestedBaseByProd: aggregateRequestedBaseQtyByProduct(resolvedItems),
        mode: 'order',
        excludeOrderId: orderId,
      });
      ord.items = resolvedItems;
      ord.saleChannel = pricingEval.saleChannel;
      ord.subtotalBeforeDiscount = pricingEval.subtotalBeforeDiscount;
      ord.offerDiscountTotal = pricingEval.offerDiscountTotal;
      ord.cartOfferId = pricingEval.cartOfferId || undefined;
      ord.cartOfferDiscount = pricingEval.cartOfferDiscount;
      ord.appliedOfferIds = pricingEval.appliedOfferIds || [];
      ord.appliedOffersSnapshot = pricingEval.appliedOffersSnapshot || [];
      ord.totalAmount = pricingEval.grandTotal;
      assertCustomerOrderMeetsMinimumJsonTx(db, ord.customerId, ord.totalAmount, {
        requesterType: actor.role === 'customer' ? 'customer' : (ord.requesterType || 'staff'),
      });
      ord.remainingAmount = Math.max(0, round2(ord.totalAmount - Number(ord.advancePaidAmount || 0)));

      syncOrderOfferRedemptionsJsonTx(db, {
        orderId,
        customerId: ord.customerId,
        appliedOffersSnapshot: ord.appliedOffersSnapshot,
        status: 'reserved',
        now,
      });
    }

    if (payload.customerPhone !== undefined) ord.customerPhone = String(payload.customerPhone || '').trim();
    if (payload.shopName !== undefined) ord.shopName = String(payload.shopName || '').trim();
    if (payload.deliveryAddress !== undefined) ord.deliveryAddress = String(payload.deliveryAddress || '').trim();
    if (payload.geoCoordinates !== undefined) ord.geoCoordinates = String(payload.geoCoordinates || '').trim();
    if (payload.notes !== undefined) ord.notes = String(payload.notes || '').trim();
    ord.version = Number(ord.version || 1) + 1;
    ord.updatedAt = now;
    ord.statusHistory = ord.statusHistory || [];
    ord.statusHistory.push({
      id: generateServerId('OSH'),
      fromStatus: 'pending',
      toStatus: 'pending',
      changedByName: actor.fullName,
      reason: 'تعديل تفاصيل الطلب قبل المراجعة',
      changedAt: now,
    });
    return ord;
  }));

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `تعديل تفاصيل الطلب المعلق (${order.requestNumber})`,
    module: 'طلبات العملاء والمندوبين',
    recordId: orderId,
  });
  return getOrderById(orderId, authContext);
}

export async function cancelOwnPendingOrder(orderId, { reason = '' } = {}, authContext) {
  const actor = authContext.user;
  const isStaffCanceller = actor.role === 'admin' || Boolean(actor.permissions?.canManageSales);
  const now = nowIso();
  const cleanReason =
    String(reason || '').trim() ||
    (isStaffCanceller ? 'إلغاء الطلب بواسطة الإدارة' : 'إلغاء الطلب بواسطة العميل قبل المراجعة');
  const BLOCKED_STAFF_CANCEL_STATUSES = new Set(['invoiced', 'delivered', 'collected', 'closed', 'rejected', 'cancelled']);

  if (await isPgMode()) {
    const order = await withTransaction(async (client) => {
      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [orderId]);
      const row = ordRes.rows[0];
      if (!row) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
      const ordMapped = mapPgOrderRow(row, [], []);
      if (actor.role === 'customer' || actor.role === 'representative') {
        assertPendingOrderOwnership(ordMapped, authContext);
        if (actor.role === 'representative') {
          const repProfile = authContext.representativeProfile || (await client.query('SELECT id, name FROM representatives WHERE user_id = $1 LIMIT 1', [actor.id])).rows[0];
          if (!repProfile) throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
          await assertRepCustomerRouteAccessPgTx(client, row.customer_id, repProfile);
        }
      } else if (!isStaffCanceller) {
        throw new AppError(403, 'ليس لديك صلاحية إلغاء هذا الطلب', 'FORBIDDEN');
      } else if (BLOCKED_STAFF_CANCEL_STATUSES.has(row.status) || row.invoice_id) {
        throw new AppError(
          409,
          row.invoice_id || row.status === 'invoiced'
            ? 'لا يمكن إلغاء طلب مرتبط بفاتورة مبيعات؛ يجب إلغاء الفاتورة أو عمل مرتجع مبيعات'
            : `لا يمكن إلغاء طلب في مرحلة (${row.status})`,
          'ORDER_ALREADY_PROCESSED'
        );
      }

      const prevStatus = row.status;
      await client.query(
        `UPDATE order_advance_payments SET status = 'credited' WHERE order_id = $1 AND status = 'active'`,
        [orderId]
      );
      await client.query(
        `UPDATE customer_item_orders SET status = 'cancelled', rejection_reason = $1, version = COALESCE(version, 1) + 1, updated_at = $2 WHERE id = $3`,
        [cleanReason, now, orderId]
      );
      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,$3,'cancelled',$4,$5,$6,$7)`,
        [generateServerId('OSH'), orderId, prevStatus, actor.id, actor.fullName, cleanReason, now]
      );
      await updateOfferRedemptionsForOrderStatusPgTx(client, orderId, 'cancelled', { now });
      const updated = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
      return mapPgOrderRow(updated.rows[0], [], []);
    });

    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `إلغاء الطلب (${order.requestNumber})`,
      module: 'طلبات العملاء والمندوبين',
      recordId: orderId,
      notes: cleanReason,
    });
    return getOrderById(orderId, authContext);
  }

  const order = await withJsonTransaction(async (db) => {
    const ord = db.customerItemOrders.find((o) => o.id === orderId);
    if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
    if (actor.role === 'customer' || actor.role === 'representative') {
      assertPendingOrderOwnership(ord, authContext);
      if (actor.role === 'representative') {
        const repProfile = authContext.representativeProfile || (db.representatives || []).find((r) => r.userId === actor.id);
        if (!repProfile) throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
        assertRepCustomerRouteAccessJsonTx(db, (db.customers || []).find((c) => c.id === ord.customerId), repProfile);
      }
    } else if (!isStaffCanceller) {
      throw new AppError(403, 'ليس لديك صلاحية إلغاء هذا الطلب', 'FORBIDDEN');
    } else if (BLOCKED_STAFF_CANCEL_STATUSES.has(ord.status) || ord.invoiceId) {
      throw new AppError(
        409,
        ord.invoiceId || ord.status === 'invoiced'
          ? 'لا يمكن إلغاء طلب مرتبط بفاتورة مبيعات؛ يجب إلغاء الفاتورة أو عمل مرتجع مبيعات'
          : `لا يمكن إلغاء طلب في مرحلة (${ord.status})`,
        'ORDER_ALREADY_PROCESSED'
      );
    }

    const prevStatus = ord.status;
    for (const adv of db.orderAdvancePayments || []) {
      if (adv.orderId === orderId && adv.status === 'active') {
        adv.status = 'credited';
      }
    }
    ord.status = 'cancelled';
    ord.rejectionReason = cleanReason;
    ord.version = Number(ord.version || 1) + 1;
    ord.updatedAt = now;
    ord.statusHistory = ord.statusHistory || [];
    ord.statusHistory.push({
      id: generateServerId('OSH'),
      fromStatus: prevStatus,
      toStatus: 'cancelled',
      changedByName: actor.fullName,
      reason: cleanReason,
      changedAt: now,
    });
    updateOfferRedemptionsForOrderStatusJsonTx(db, orderId, 'cancelled', { now });
    return ord;
  });

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `إلغاء الطلب (${order.requestNumber})`,
    module: 'طلبات العملاء والمندوبين',
    recordId: orderId,
    notes: cleanReason,
  });
  return getOrderById(orderId, authContext);
}

export async function reviewCustomerOrder(orderId, { notes = '' } = {}, actor) {
  const now = nowIso();
  if (await isPgMode()) {
    const order = await withTransaction(async (client) => {
      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [orderId]);
      const row = ordRes.rows[0];
      if (!row) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
      if (row.status === 'under_review') {
        throw new AppError(409, 'الطلب قيد المراجعة بالفعل (منع التكرار)', 'ORDER_ALREADY_UNDER_REVIEW');
      }
      if (row.status !== 'pending') {
        throw new AppError(409, `لا يمكن تحويل طلب بحالة (${row.status}) إلى قيد المراجعة`, 'INVALID_ORDER_TRANSITION');
      }

      await client.query(
        `UPDATE customer_item_orders SET status = 'under_review', reviewed_by = $1, reviewed_by_user_id = $2, reviewed_at = $3, updated_at = $3 WHERE id = $4`,
        [actor.fullName, actor.id, now, orderId]
      );
      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,'pending','under_review',$3,$4,$5,$6)`,
        [generateServerId('OSH'), orderId, actor.id, actor.fullName, notes || 'بدء مراجعة الطلب من الإدارة', now]
      );

      const updated = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
      const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
      const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
      return mapPgOrderRow(updated.rows[0], itemsRes.rows, histRes.rows);
    });

    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `تحويل الطلب (${order.requestNumber}) إلى قيد المراجعة`,
      module: 'طلبات العملاء والمندوبين',
      recordId: orderId,
    });
    if (order.customerId) {
      await emitCentralNotification({
        recipientRole: 'customer',
        recipientUserId: order.requesterType === 'customer' ? order.userId || null : null,
        recipientCustomerId: order.customerId,
        type: 'order_status_updated',
        severity: 'info',
        title: `طلبك قيد المراجعة (${order.requestNumber})`,
        body: notes || 'بدأت الإدارة بمراجعة طلبك وستصلك النتيجة قريباً.',
        entityType: 'order',
        entityId: order.id,
        actionRoute: 'orders',
        dedupKey: `ord-rev-${order.id}`,
        metadata: { orderId: order.id, status: 'under_review' },
      }).catch(() => {});
    }
    return order;
  }

  const order = await withJsonTransaction(async (db) => {
    const ord = db.customerItemOrders.find((o) => o.id === orderId);
    if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
    if (ord.status === 'under_review') throw new AppError(409, 'الطلب قيد المراجعة بالفعل', 'ORDER_ALREADY_UNDER_REVIEW');
    if (ord.status !== 'pending') throw new AppError(409, `لا يمكن تحويل طلب بحالة (${ord.status}) إلى قيد المراجعة`, 'INVALID_ORDER_TRANSITION');

    ord.status = 'under_review';
    ord.reviewedBy = actor.fullName;
    ord.reviewedAt = now;
    ord.updatedAt = now;
    ord.statusHistory = ord.statusHistory || [];
    ord.statusHistory.push({
      id: generateServerId('OSH'),
      fromStatus: 'pending',
      toStatus: 'under_review',
      changedByName: actor.fullName,
      reason: notes || 'بدء مراجعة الطلب من الإدارة',
      changedAt: now,
    });
    return ord;
  });

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `تحويل الطلب (${order.requestNumber}) إلى قيد المراجعة`,
    module: 'طلبات العملاء والمندوبين',
    recordId: orderId,
  });
  if (order.customerId) {
    await emitCentralNotification({
      recipientRole: 'customer',
      recipientUserId: order.requesterType === 'customer' ? order.userId || null : null,
      recipientCustomerId: order.customerId,
      type: 'order_status_updated',
      severity: 'info',
      title: `طلبك قيد المراجعة (${order.requestNumber})`,
      body: notes || 'بدأت الإدارة بمراجعة طلبك وستصلك النتيجة قريباً.',
      entityType: 'order',
      entityId: order.id,
      actionRoute: 'orders',
      dedupKey: `ord-rev-${order.id}`,
      metadata: { orderId: order.id, status: 'under_review' },
    }).catch(() => {});
  }
  return order;
}

export async function approveCustomerOrder(orderId, { notes = '' } = {}, actor) {
  const now = nowIso();
  let lockPids = [];
  if (await isPgMode()) {
    const preItems = (await getPool().query(`SELECT product_id FROM customer_item_order_items WHERE order_id = $1`, [orderId])).rows;
    lockPids = preItems.map((r) => r.product_id).filter(Boolean);
    const order = await withInventoryLock(lockPids, () => withTransaction(async (client) => {
      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [orderId]);
      const row = ordRes.rows[0];
      if (!row) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
      if (row.status === 'approved') {
        throw new AppError(409, 'تمت الموافقة على هذا الطلب مسبقًا (منع الاعتماد المكرر)', 'ORDER_ALREADY_APPROVED');
      }
      if (row.status !== 'pending' && row.status !== 'under_review') {
        throw new AppError(409, `لا يمكن قبول طلب بحالة (${row.status})`, 'INVALID_ORDER_TRANSITION');
      }

      const preItemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
      await validateSalesAvailabilityPgTx(client, {
        requestedBaseByProd: aggregateRequestedBaseQtyByProduct(
          preItemsRes.rows.map((it) => ({
            productId: it.product_id,
            productName: it.product_name,
            quantity: Number(it.quantity),
            unitFactor: Number(it.unit_factor || 1),
          }))
        ),
        mode: 'order',
        excludeOrderId: orderId,
      });

      const prevStatus = row.status;
      await client.query(
        `UPDATE customer_item_orders SET status = 'approved', reviewed_by = $1, reviewed_by_user_id = $2, reviewed_at = $3, updated_at = $3 WHERE id = $4`,
        [actor.fullName, actor.id, now, orderId]
      );
      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,$3,'approved',$4,$5,$6,$7)`,
        [generateServerId('OSH'), orderId, prevStatus, actor.id, actor.fullName, notes || 'قبول الطلب من الإدارة (متاح لاستكمال إجراءات الفوترة)', now]
      );

      const updated = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
      const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
      const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
      return mapPgOrderRow(updated.rows[0], itemsRes.rows, histRes.rows);
    }));

    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `قبول الطلب (${order.requestNumber})`,
      module: 'طلبات العملاء والمندوبين',
      recordId: orderId,
    });
    if (order.customerId) {
      await emitCentralNotification({
        recipientRole: 'customer',
        recipientUserId: order.requesterType === 'customer' ? order.userId || null : null,
        recipientCustomerId: order.customerId,
        type: 'order_approved',
        severity: 'success',
        title: `تم قبول طلبك (${order.requestNumber})`,
        body: notes || 'وافقت الإدارة على طلبك وجارٍ استكمال إجراءات التجهيز والفوترة.',
        entityType: 'order',
        entityId: order.id,
        actionRoute: 'orders',
        dedupKey: `ord-app-${order.id}`,
        metadata: { orderId: order.id, status: 'approved' },
      }).catch(() => {});
    }
    return order;
  }

  const snap = readJsonDatabase();
  const preOrd = (snap.customerItemOrders || []).find((o) => o.id === orderId);
  lockPids = (preOrd?.items || []).map((it) => it?.productId).filter(Boolean);

  const order = await withInventoryLock(lockPids, () => withJsonTransaction(async (db) => {
    const ord = db.customerItemOrders.find((o) => o.id === orderId);
    if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
    if (ord.status === 'approved') throw new AppError(409, 'تمت الموافقة على هذا الطلب مسبقًا (منع الاعتماد المكرر)', 'ORDER_ALREADY_APPROVED');
    if (ord.status !== 'pending' && ord.status !== 'under_review') {
      throw new AppError(409, `لا يمكن قبول طلب بحالة (${ord.status})`, 'INVALID_ORDER_TRANSITION');
    }

    validateSalesAvailabilityJsonTx(db, {
      requestedBaseByProd: aggregateRequestedBaseQtyByProduct(ord.items || []),
      mode: 'order',
      excludeOrderId: orderId,
    });

    const prevStatus = ord.status;
    ord.status = 'approved';
    ord.reviewedBy = actor.fullName;
    ord.reviewedAt = now;
    ord.updatedAt = now;
    ord.statusHistory = ord.statusHistory || [];
    ord.statusHistory.push({
      id: generateServerId('OSH'),
      fromStatus: prevStatus,
      toStatus: 'approved',
      changedByName: actor.fullName,
      reason: notes || 'قبول الطلب من الإدارة (متاح لاستكمال إجراءات الفوترة)',
      changedAt: now,
    });
    return ord;
  }));

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `قبول الطلب (${order.requestNumber})`,
    module: 'طلبات العملاء والمندوبين',
    recordId: orderId,
  });
  if (order.customerId) {
    await emitCentralNotification({
      recipientRole: 'customer',
      recipientUserId: order.requesterType === 'customer' ? order.userId || null : null,
      recipientCustomerId: order.customerId,
      type: 'order_approved',
      severity: 'success',
      title: `تم قبول طلبك (${order.requestNumber})`,
      body: notes || 'وافقت الإدارة على طلبك وجارٍ استكمال إجراءات التجهيز والفوترة.',
      entityType: 'order',
      entityId: order.id,
      actionRoute: 'orders',
      dedupKey: `ord-app-${order.id}`,
      metadata: { orderId: order.id, status: 'approved' },
    }).catch(() => {});
  }
  return order;
}

export async function rejectCustomerOrder(orderId, { reason }, actor) {
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) {
    throw new AppError(400, 'يجب إدخال سبب واضح لرفض الطلب', 'REJECTION_REASON_REQUIRED');
  }
  const now = nowIso();

  if (await isPgMode()) {
    const order = await withTransaction(async (client) => {
      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [orderId]);
      const row = ordRes.rows[0];
      if (!row) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
      if (row.status === 'invoiced') throw new AppError(409, 'لا يمكن رفض طلب تم تحويله لفاتورة مبيعات بالفعل', 'ORDER_ALREADY_INVOICED');
      if (row.status === 'rejected') throw new AppError(409, 'الطلب مرفوض بالفعل', 'ORDER_ALREADY_REJECTED');

      const prevStatus = row.status;
      await client.query(
        `UPDATE customer_item_orders SET status = 'rejected', rejection_reason = $1, reviewed_by = $2, reviewed_by_user_id = $3, reviewed_at = $4, updated_at = $4 WHERE id = $5`,
        [cleanReason, actor.fullName, actor.id, now, orderId]
      );
      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,$3,'rejected',$4,$5,$6,$7)`,
        [generateServerId('OSH'), orderId, prevStatus, actor.id, actor.fullName, cleanReason, now]
      );
      await updateOfferRedemptionsForOrderStatusPgTx(client, orderId, 'cancelled', { now });

      const updated = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
      const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
      const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
      return mapPgOrderRow(updated.rows[0], itemsRes.rows, histRes.rows);
    });

    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `رفض الطلب (${order.requestNumber})`,
      module: 'طلبات العملاء والمندوبين',
      recordId: orderId,
      notes: cleanReason,
    });
    if (order.customerId) {
      await emitCentralNotification({
        recipientRole: 'customer',
        recipientUserId: order.requesterType === 'customer' ? order.userId || null : null,
        recipientCustomerId: order.customerId,
        type: 'order_rejected',
        severity: 'warning',
        title: `تم رفض الطلب (${order.requestNumber})`,
        body: `السبب: ${cleanReason}`,
        entityType: 'order',
        entityId: order.id,
        actionRoute: 'orders',
        dedupKey: `ord-rej-${order.id}`,
        metadata: { orderId: order.id, status: 'rejected', reason: cleanReason },
      }).catch(() => {});
    }
    return order;
  }

  const order = await withJsonTransaction(async (db) => {
    const ord = db.customerItemOrders.find((o) => o.id === orderId);
    if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
    if (ord.status === 'invoiced') throw new AppError(409, 'لا يمكن رفض طلب تم تحويله لفاتورة بالفعل', 'ORDER_ALREADY_INVOICED');
    if (ord.status === 'rejected') throw new AppError(409, 'الطلب مرفوض بالفعل', 'ORDER_ALREADY_REJECTED');

    const prevStatus = ord.status;
    ord.status = 'rejected';
    ord.rejectionReason = cleanReason;
    ord.reviewedBy = actor.fullName;
    ord.reviewedAt = now;
    ord.updatedAt = now;
    ord.statusHistory = ord.statusHistory || [];
    ord.statusHistory.push({
      id: generateServerId('OSH'),
      fromStatus: prevStatus,
      toStatus: 'rejected',
      changedByName: actor.fullName,
      reason: cleanReason,
      changedAt: now,
    });
    updateOfferRedemptionsForOrderStatusJsonTx(db, orderId, 'cancelled', { now });
    return ord;
  });

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `رفض الطلب (${order.requestNumber})`,
    module: 'طلبات العملاء والمندوبين',
    recordId: orderId,
    notes: cleanReason,
  });
  if (order.customerId) {
    await emitCentralNotification({
      recipientRole: 'customer',
      recipientUserId: order.requesterType === 'customer' ? order.userId || null : null,
      recipientCustomerId: order.customerId,
      type: 'order_rejected',
      severity: 'warning',
      title: `تم رفض الطلب (${order.requestNumber})`,
      body: `السبب: ${cleanReason}`,
      entityType: 'order',
      entityId: order.id,
      actionRoute: 'orders',
      dedupKey: `ord-rej-${order.id}`,
      metadata: { orderId: order.id, status: 'rejected', reason: cleanReason },
    }).catch(() => {});
  }
  return order;
}

export async function assignOrderDeliveryRep(
  orderId,
  { repId, notes = '', linkedRepTransferId = '', linkedRepTransferNumber = '' } = {},
  actor
) {
  if (!repId) throw new AppError(400, 'يرجى تحديد المندوب المسؤول عن تسليم الطلب', 'REP_REQUIRED');
  const requestedTransferRef = String(linkedRepTransferId || linkedRepTransferNumber || '').trim().slice(0, 64);
  const now = nowIso();
  const actorName = actor?.fullName || actor?.username || 'النظام';

  if (await isPgMode()) {
    let didChange = false;
    let linkedTransferNumberOut = '';
    const order = await withTransaction(async (client) => {
      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [orderId]);
      const row = ordRes.rows[0];
      if (!row) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
      if (['rejected', 'cancelled', 'closed'].includes(row.status)) {
        throw new AppError(409, `لا يمكن تعيين مندوب لطلب بحالة (${row.status})`, 'INVALID_ORDER_TRANSITION');
      }

      const repRes = await client.query(`SELECT id, name, status FROM representatives WHERE id = $1 LIMIT 1`, [repId]);
      const rep = repRes.rows[0];
      if (!rep) throw new AppError(404, 'المندوب المحدد غير موجود', 'REP_NOT_FOUND');
      if (rep.status && rep.status !== 'active') throw new AppError(409, 'حساب المندوب غير نشط حالياً', 'REP_INACTIVE');

      const existingLinkId = String(row.linked_rep_transfer_id || '').trim();
      let targetTransfer = null;

      if (requestedTransferRef) {
        const trRes = await client.query(
          `SELECT * FROM rep_item_transfers WHERE id = $1 OR request_number = $1 FOR UPDATE`,
          [requestedTransferRef]
        );
        targetTransfer = trRes.rows[0] || null;
        if (!targetTransfer) {
          throw new AppError(404, 'أمر التحويل غير موجود', 'TRANSFER_ORDER_NOT_FOUND');
        }
        if (['rejected', 'cancelled'].includes(targetTransfer.status)) {
          throw new AppError(409, 'لا يمكن ربط الطلب بأمر تحويل مرفوض أو ملغى', 'TRANSFER_CLOSED');
        }
        if (targetTransfer.representative_id && targetTransfer.representative_id !== rep.id) {
          throw new AppError(
            409,
            `أمر التحويل (${targetTransfer.request_number}) مخصص للمندوب (${targetTransfer.representative_name || targetTransfer.representative_id}) وليس (${rep.name})`,
            'REP_TRANSFER_REP_MISMATCH'
          );
        }
        if (targetTransfer.linked_customer_order_id && targetTransfer.linked_customer_order_id !== orderId) {
          throw new AppError(
            409,
            `أمر التحويل مربوط بالفعل بطلب عميل آخر (${targetTransfer.linked_customer_order_number || targetTransfer.linked_customer_order_id})`,
            'TRANSFER_ALREADY_LINKED_TO_ORDER'
          );
        }
        if (existingLinkId && existingLinkId !== targetTransfer.id) {
          throw new AppError(
            409,
            `الطلب مربوط بالفعل بأمر تحويل آخر (${row.linked_rep_transfer_number || existingLinkId})`,
            'ORDER_ALREADY_LINKED_TO_TRANSFER'
          );
        }
      } else if (existingLinkId) {
        const trRes = await client.query(
          `SELECT id, request_number, representative_id, representative_name FROM rep_item_transfers WHERE id = $1 LIMIT 1`,
          [existingLinkId]
        );
        const existingTr = trRes.rows[0] || null;
        if (existingTr && existingTr.representative_id && existingTr.representative_id !== rep.id) {
          throw new AppError(
            409,
            `الطلب مربوط بأمر التحويل (${existingTr.request_number}) الخاص بالمندوب (${existingTr.representative_name || existingTr.representative_id})؛ لا يمكن إسناده لمندوب آخر دون معالجة الارتباط`,
            'ORDER_REP_TRANSFER_CONFLICT'
          );
        }
      }

      const prevStatus = row.status;
      const nextStatus = ['invoiced', 'ready_for_delivery', 'out_for_delivery', 'delivered', 'collected'].includes(prevStatus) ? prevStatus : 'rep_assigned';
      const needsLinkUpdate = Boolean(
        targetTransfer && (existingLinkId !== targetTransfer.id || targetTransfer.linked_customer_order_id !== orderId)
      );
      const needsInvoiceBackfill = Boolean(
        targetTransfer && row.invoice_id && !targetTransfer.invoice_id
      );
      const isSameAssignment =
        row.delivery_rep_id === rep.id &&
        nextStatus === prevStatus &&
        !needsLinkUpdate &&
        !needsInvoiceBackfill;

      if (isSameAssignment) {
        const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
        const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
        return mapPgOrderRow(row, itemsRes.rows, histRes.rows);
      }

      didChange = true;
      const nextLinkId = targetTransfer ? targetTransfer.id : (row.linked_rep_transfer_id || null);
      const nextLinkNum = targetTransfer ? targetTransfer.request_number : (row.linked_rep_transfer_number || null);
      linkedTransferNumberOut = targetTransfer ? targetTransfer.request_number : '';

      await client.query(
        `UPDATE customer_item_orders
         SET delivery_rep_id = $1,
             delivery_rep_name = $2,
             status = $3,
             linked_rep_transfer_id = $4,
             linked_rep_transfer_number = $5,
             version = COALESCE(version, 1) + 1,
             updated_at = $6
         WHERE id = $7`,
        [rep.id, rep.name, nextStatus, nextLinkId, nextLinkNum, now, orderId]
      );

      if (targetTransfer) {
        await client.query(
          `UPDATE rep_item_transfers
           SET linked_customer_order_id = $1,
               linked_customer_order_number = $2
           WHERE id = $3`,
          [orderId, row.request_number, targetTransfer.id]
        );
        if (row.invoice_id) {
          await client.query(
            `UPDATE invoices
             SET linked_rep_transfer_id = COALESCE(linked_rep_transfer_id, $1),
                 linked_rep_transfer_number = CASE WHEN COALESCE(linked_rep_transfer_number, '') = '' THEN $2 ELSE linked_rep_transfer_number END,
                 updated_at = $3
             WHERE id = $4`,
            [targetTransfer.id, targetTransfer.request_number, now, row.invoice_id]
          );
          if (!targetTransfer.invoice_id) {
            await client.query(
              `UPDATE rep_item_transfers SET invoice_id = $1, invoice_number = $2 WHERE id = $3`,
              [row.invoice_id, row.invoice_number || '', targetTransfer.id]
            );
          }
        }
      }

      const historyReason = notes || (
        targetTransfer
          ? `تعيين المندوب (${rep.name}) وربط الطلب بأمر التحويل (${targetTransfer.request_number})`
          : `تعيين المندوب (${rep.name}) لتنفيذ التسليم`
      );
      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [generateServerId('OSH'), orderId, prevStatus, nextStatus, actor.id, actorName, historyReason, now]
      );

      const updated = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
      const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
      const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
      return mapPgOrderRow(updated.rows[0], itemsRes.rows, histRes.rows);
    });

    if (didChange) {
      await recordAuditLog({
        userId: actor.id,
        userName: actorName,
        action: linkedTransferNumberOut
          ? `تعيين المندوب (${order.deliveryRepName}) للطلب (${order.requestNumber}) وربطه بأمر التحويل (${linkedTransferNumberOut})`
          : `تعيين المندوب (${order.deliveryRepName}) للطلب (${order.requestNumber})`,
        module: 'طلبات العملاء والمندوبين',
        recordId: orderId,
      });
    }
    return order;
  }

  let didChangeJson = false;
  let linkedTransferNumberJson = '';
  const order = await withJsonTransaction(async (db) => {
    const ord = db.customerItemOrders.find((o) => o.id === orderId);
    if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
    if (['rejected', 'cancelled', 'closed'].includes(ord.status)) {
      throw new AppError(409, `لا يمكن تعيين مندوب لطلب بحالة (${ord.status})`, 'INVALID_ORDER_TRANSITION');
    }
    const rep = (db.representatives || []).find((r) => r.id === repId);
    if (!rep) throw new AppError(404, 'المندوب المحدد غير موجود', 'REP_NOT_FOUND');
    if (rep.status && rep.status !== 'active') throw new AppError(409, 'حساب المندوب غير نشط حالياً', 'REP_INACTIVE');

    const transfersList = Array.isArray(db.repItemTransfers) ? db.repItemTransfers : [];
    const existingLinkId = String(ord.linkedRepTransferId || '').trim();
    let targetTransfer = null;

    if (requestedTransferRef) {
      targetTransfer = transfersList.find((r) => r.id === requestedTransferRef || r.requestNumber === requestedTransferRef) || null;
      if (!targetTransfer) {
        throw new AppError(404, 'أمر التحويل غير موجود', 'TRANSFER_ORDER_NOT_FOUND');
      }
      if (['rejected', 'cancelled'].includes(targetTransfer.status)) {
        throw new AppError(409, 'لا يمكن ربط الطلب بأمر تحويل مرفوض أو ملغى', 'TRANSFER_CLOSED');
      }
      if (targetTransfer.representativeId && targetTransfer.representativeId !== rep.id) {
        throw new AppError(
          409,
          `أمر التحويل (${targetTransfer.requestNumber}) مخصص للمندوب (${targetTransfer.representativeName || targetTransfer.representativeId}) وليس (${rep.name})`,
          'REP_TRANSFER_REP_MISMATCH'
        );
      }
      if (targetTransfer.linkedCustomerOrderId && targetTransfer.linkedCustomerOrderId !== orderId) {
        throw new AppError(
          409,
          `أمر التحويل مربوط بالفعل بطلب عميل آخر (${targetTransfer.linkedCustomerOrderNumber || targetTransfer.linkedCustomerOrderId})`,
          'TRANSFER_ALREADY_LINKED_TO_ORDER'
        );
      }
      if (existingLinkId && existingLinkId !== targetTransfer.id) {
        throw new AppError(
          409,
          `الطلب مربوط بالفعل بأمر تحويل آخر (${ord.linkedRepTransferNumber || existingLinkId})`,
          'ORDER_ALREADY_LINKED_TO_TRANSFER'
        );
      }
    } else if (existingLinkId) {
      const existingTr = transfersList.find((r) => r.id === existingLinkId) || null;
      if (existingTr && existingTr.representativeId && existingTr.representativeId !== rep.id) {
        throw new AppError(
          409,
          `الطلب مربوط بأمر التحويل (${existingTr.requestNumber}) الخاص بالمندوب (${existingTr.representativeName || existingTr.representativeId})؛ لا يمكن إسناده لمندوب آخر دون معالجة الارتباط`,
          'ORDER_REP_TRANSFER_CONFLICT'
        );
      }
    }

    const prevStatus = ord.status;
    const nextStatus = ['invoiced', 'ready_for_delivery', 'out_for_delivery', 'delivered', 'collected'].includes(prevStatus) ? prevStatus : 'rep_assigned';
    const needsLinkUpdate = Boolean(
      targetTransfer && (existingLinkId !== targetTransfer.id || targetTransfer.linkedCustomerOrderId !== orderId)
    );
    const needsInvoiceBackfill = Boolean(
      targetTransfer && ord.invoiceId && !targetTransfer.invoiceId
    );
    const isSameAssignment =
      ord.deliveryRepId === rep.id &&
      nextStatus === prevStatus &&
      !needsLinkUpdate &&
      !needsInvoiceBackfill;

    if (isSameAssignment) {
      return ord;
    }

    didChangeJson = true;
    ord.deliveryRepId = rep.id;
    ord.deliveryRepName = rep.name;
    ord.status = nextStatus;
    if (targetTransfer) {
      ord.linkedRepTransferId = targetTransfer.id;
      ord.linkedRepTransferNumber = targetTransfer.requestNumber;
      targetTransfer.linkedCustomerOrderId = ord.id;
      targetTransfer.linkedCustomerOrderNumber = ord.requestNumber;
      linkedTransferNumberJson = targetTransfer.requestNumber;
      if (ord.invoiceId) {
        const inv = (db.invoices || []).find((i) => i.id === ord.invoiceId);
        if (inv) {
          if (!inv.linkedRepTransferId) inv.linkedRepTransferId = targetTransfer.id;
          if (!inv.linkedRepTransferNumber) inv.linkedRepTransferNumber = targetTransfer.requestNumber;
          inv.updatedAt = now;
        }
        if (!targetTransfer.invoiceId) {
          targetTransfer.invoiceId = ord.invoiceId;
          targetTransfer.invoiceNumber = ord.invoiceNumber || inv?.invoiceNumber || '';
        }
      }
    }
    ord.version = Number(ord.version || 1) + 1;
    ord.updatedAt = now;
    ord.statusHistory = ord.statusHistory || [];
    ord.statusHistory.push({
      id: generateServerId('OSH'),
      fromStatus: prevStatus,
      toStatus: nextStatus,
      changedByName: actorName,
      reason: notes || (
        targetTransfer
          ? `تعيين المندوب (${rep.name}) وربط الطلب بأمر التحويل (${targetTransfer.requestNumber})`
          : `تعيين المندوب (${rep.name}) لتنفيذ التسليم`
      ),
      changedAt: now,
    });
    return ord;
  });

  if (didChangeJson) {
    await recordAuditLog({
      userId: actor.id,
      userName: actorName,
      action: linkedTransferNumberJson
        ? `تعيين المندوب (${order.deliveryRepName}) للطلب (${order.requestNumber}) وربطه بأمر التحويل (${linkedTransferNumberJson})`
        : `تعيين المندوب (${order.deliveryRepName}) للطلب (${order.requestNumber})`,
      module: 'طلبات العملاء والمندوبين',
      recordId: orderId,
    });
  }
  return order;
}

export async function recordOrderAdvancePaymentPgTx(client, orderId, payload, actor, idempotencyKey = '') {
  const rawAmount = Number(payload?.amount);
  const amount = Number.isFinite(rawAmount) ? round2(rawAmount) : NaN;
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError(400, 'مبلغ الدفعة المقدمة يجب أن يكون رقماً صالحاً أكبر من الصفر', 'INVALID_AMOUNT');
  }
  const actorName = String(actor?.fullName || actor?.username || 'مستخدم النظام').trim();
  const actorCreatedBy = actorName.slice(0, 64);
  const rawCleanIdem = idempotencyKey ? String(idempotencyKey).trim() : '';
  const cleanIdem = rawCleanIdem
    ? `${actor?.id ? String(actor.id).slice(0, 24) : 'anon'}:${rawCleanIdem}`.slice(0, 128)
    : null;
  if (cleanIdem) {
    const dupAdv = await client.query(
      `SELECT * FROM order_advance_payments WHERE idempotency_key = $1 OR idempotency_key = $2 LIMIT 1`,
      [cleanIdem, rawCleanIdem.slice(0, 128)]
    );
    if (dupAdv.rows[0]) {
      const a = dupAdv.rows[0];
      if (a.created_by_user_id !== actor?.id || a.order_id !== orderId) {
        throw new AppError(409, 'مفتاح منع التكرار مستخدم بالفعل لدفعة أخرى', 'IDEMPOTENCY_KEY_CONFLICT');
      }
      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [a.order_id]);
      const existingOrder = ordRes.rows[0];
      if (!existingOrder) throw new AppError(404, 'الطلب المرتبط بالدفعة غير موجود', 'ORDER_NOT_FOUND');
      if (actor?.role === 'representative') {
        const repRes = await client.query('SELECT id FROM representatives WHERE user_id = $1 LIMIT 1', [actor.id]);
        const repProfile = repRes.rows[0];
        if (!repProfile) throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
        const ownsOrder = existingOrder.delivery_rep_id === repProfile.id ||
          existingOrder.representative_id === repProfile.id || existingOrder.user_id === actor.id;
        if (!ownsOrder) throw new AppError(403, 'غير مصرح لك بالوصول إلى هذه الدفعة', 'FORBIDDEN_ORDER_ACCESS');
        await assertRepCustomerRouteAccessPgTx(client, existingOrder.customer_id, repProfile);
      }
      const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [a.order_id]);
      const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [a.order_id]);
      return {
        deduplicated: true,
        advancePayment: {
          id: a.id,
          paymentNumber: a.payment_number,
          orderId: a.order_id,
          customerId: a.customer_id,
          cashboxId: a.cashbox_id,
          cashboxName: a.cashbox_name,
          paymentMethod: a.payment_method,
          amount: Number(a.amount || 0),
          date: isoDateOnly(a.date),
          notes: a.notes || '',
          status: a.status,
          createdByUserId: a.created_by_user_id || undefined,
          createdBy: a.created_by || '',
          createdAt: isoTimestamp(a.created_at),
        },
        order: mapPgOrderRow(ordRes.rows[0], itemsRes.rows, histRes.rows),
      };
    }
  }

  const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [orderId]);
  const ord = ordRes.rows[0];
  if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
  if (['rejected', 'cancelled', 'invoiced'].includes(ord.status)) {
    throw new AppError(409, `لا يمكن تسجيل دفعة مقدمة على طلب بحالة (${ord.status})`, 'INVALID_ORDER_STATUS_FOR_ADVANCE');
  }
  if (actor?.role === 'representative') {
    const repRes = await client.query(`SELECT id, name FROM representatives WHERE user_id = $1 LIMIT 1`, [actor.id]);
    const repProfile = repRes.rows[0];
    if (!repProfile) {
      throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
    }
    const isOwner =
      ord.delivery_rep_id === repProfile.id ||
      ord.representative_id === repProfile.id ||
      ord.user_id === actor.id;
    if (!isOwner) {
      throw new AppError(403, 'غير مصرح لك بتسجيل دفعة مقدمة على طلب لا يخصك', 'FORBIDDEN_ORDER_ACCESS');
    }
    await assertRepCustomerRouteAccessPgTx(client, ord.customer_id, repProfile);
  }

  const custRes = await client.query(`SELECT * FROM customers WHERE id = $1 FOR UPDATE`, [ord.customer_id]);
  if (!custRes.rows[0]) throw new AppError(404, 'العميل غير موجود', 'CUSTOMER_NOT_FOUND');
  const cust = custRes.rows[0];

  const hasTreasuryPriv =
    actor?.role === 'admin' ||
    Boolean(actor?.permissions?.canManageCashboxes || actor?.permissions?.canManageAccounts);
  const defCbRes = await client.query(
    `SELECT id FROM cashboxes
     WHERE COALESCE(is_archived, FALSE) = FALSE
       AND COALESCE(status, 'active') = 'active'
       AND id <> 'cb-in-transit'
       AND COALESCE(subtype, 'main_cashbox') NOT IN ('in_transit', 'rep_cashbox', 'employee_cashbox')
     ORDER BY COALESCE(is_primary, FALSE) DESC, COALESCE(is_default, FALSE) DESC, created_at ASC, id ASC
     LIMIT 1`
  );
  const defaultCbId = defCbRes.rows[0]?.id;
  const reqCashboxId = payload.cashboxId ? String(payload.cashboxId).trim() : '';
  if (
    reqCashboxId &&
    actor?.role !== 'representative' &&
    !hasTreasuryPriv &&
    defaultCbId &&
    reqCashboxId !== defaultCbId
  ) {
    throw new AppError(
      403,
      'اختيار خزينة مخصصة للدفعة المقدمة مخصص للإدارة ومسؤولي الخزائن والحسابات فقط',
      'FORBIDDEN_TREASURY_PERMISSION'
    );
  }
  const cashboxId = actor?.role === 'representative' || !reqCashboxId ? defaultCbId : reqCashboxId;
  if (!cashboxId) throw new AppError(400, 'لا توجد خزينة متاحة', 'CASHBOX_REQUIRED');
  const cbRes = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [cashboxId]);
  if (!cbRes.rows[0]) throw new AppError(404, 'الخزينة المحددة غير موجودة', 'CASHBOX_NOT_FOUND');
  const cb = cbRes.rows[0];

  const ordTotal = round2(ord.total_amount || 0);
  const prevAdvance = round2(ord.advance_paid_amount || 0);
  const remOrder = ordTotal > 0 ? round2(Math.max(0, ordTotal - prevAdvance)) : 0;
  if (ordTotal > 0 && remOrder <= 0.01) {
    throw new AppError(409, 'تم سداد قيمة هذا الطلب بالكامل مسبقاً', 'ORDER_ALREADY_PAID');
  }
  const orderApplied = ordTotal > 0 ? round2(Math.min(amount, remOrder)) : amount;
  const overpaymentSurplus = ordTotal > 0 && amount > remOrder + 0.01 ? round2(amount - orderApplied) : 0;
  const nextAdvance = round2(prevAdvance + orderApplied);

  const now = nowIso();
  const payDate = payload.date || todayIso();
  const cleanMethod = ['cash', 'bank', 'cheque'].includes(payload.paymentMethod) ? payload.paymentMethod : 'cash';
  const seqRes = await client.query(`SELECT nextval('seq_order_advance_no') AS n`);
  const paymentNumber = `ADV-${String(Number(seqRes.rows[0]?.n || 1)).padStart(5, '0')}`;
  const advId = generateServerId('OAD');

  const prevCbBalance = round2(Number(cb.current_balance || 0));
  const afterAppliedCbBalance = round2(prevCbBalance + orderApplied);
  const nextCbBalance = round2(prevCbBalance + amount);
  const nextCustBalance = round2(Number(cust.current_balance || 0) - amount);
  const nextOrdRemaining = Math.max(0, round2(ordTotal - nextAdvance));

  await client.query(`UPDATE cashboxes SET current_balance = $1 WHERE id = $2`, [nextCbBalance, cb.id]);
  await client.query(`UPDATE customers SET current_balance = $1, updated_at = $2 WHERE id = $3`, [nextCustBalance, now, cust.id]);
  await client.query(
    `UPDATE customer_item_orders SET advance_paid_amount = $1, remaining_amount = $2, version = COALESCE(version, 1) + 1, updated_at = $3 WHERE id = $4`,
    [nextAdvance, nextOrdRemaining, now, orderId]
  );

  const advLink = {
    id: ord.linked_rep_transfer_id || null,
    number: ord.linked_rep_transfer_number || null,
  };
  const advActorCtx = await resolveActorIdentityPgTx(client, actor);
  await client.query(
    `INSERT INTO order_advance_payments (id, payment_number, order_id, customer_id, cashbox_id, cashbox_name, payment_method, amount, date, notes, status, linked_rep_transfer_id, linked_rep_transfer_number, idempotency_key, origin_device_id, created_by_user_id, created_by, actor_identity_id, actor_employee_id, acting_role, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'active',$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
    [
      advId,
      paymentNumber,
      orderId,
      cust.id,
      cb.id,
      cb.name,
      cleanMethod,
      orderApplied,
      payDate,
      payload.notes || `دفعة مقدمة على الطلب رقم ${ord.request_number}`,
      advLink.id,
      advLink.number,
      cleanIdem,
      payload.originDeviceId ? String(payload.originDeviceId).trim().slice(0, 64) : null,
      actor?.id || null,
      actorCreatedBy,
      advActorCtx.actorIdentityId || null,
      advActorCtx.actorEmployeeId || null,
      (advActorCtx.actingRole || actor?.role) ? String(advActorCtx.actingRole || actor?.role).slice(0, 32) : null,
      now,
    ]
  );

  const ftSeq1 = await client.query(`SELECT nextval('seq_fin_tx_no') AS n`);
  const ftNum = `TRX-${String(Number(ftSeq1.rows[0]?.n || 1)).padStart(6, '0')}`;
  await client.query(
    `INSERT INTO financial_transactions (id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after, category, related_entity_type, related_entity_id, related_entity_name, related_doc_type, related_doc_id, related_doc_number, linked_rep_transfer_id, linked_rep_transfer_number, description, notes, created_by_user_id, created_by, actor_identity_id, actor_employee_id, acting_role, created_at)
     VALUES ($1,$2,$3,'customer_payment',$4,$5,$6,$7,'دفعة مقدمة على طلب','customer',$8,$9,'order_advance',$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
    [
      generateServerId('FT'),
      ftNum,
      payDate,
      orderApplied,
      cb.id,
      cb.name,
      afterAppliedCbBalance,
      cust.id,
      cust.name,
      orderId,
      ord.request_number,
      advLink.id,
      advLink.number,
      `دفعة مقدمة على الطلب رقم ${ord.request_number} (رصيد دائن قبل الفوترة)`,
      payload.notes || '',
      actor?.id || null,
      actorCreatedBy,
      advActorCtx.actorIdentityId || null,
      advActorCtx.actorEmployeeId || null,
      (advActorCtx.actingRole || actor?.role) ? String(advActorCtx.actingRole || actor?.role).slice(0, 32) : null,
      now,
    ]
  );

  if (overpaymentSurplus > 0.009) {
    const ftSeq2 = await client.query(`SELECT nextval('seq_fin_tx_no') AS n`);
    const surplusFtNum = `TRX-${String(Number(ftSeq2.rows[0]?.n || 1)).padStart(6, '0')}`;
    await client.query(
      `INSERT INTO financial_transactions (id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after, category, related_entity_type, related_entity_id, related_entity_name, related_doc_type, related_doc_id, related_doc_number, description, notes, created_by_user_id, created_by, actor_identity_id, actor_employee_id, acting_role, created_at)
       VALUES ($1,$2,$3,'customer_payment',$4,$5,$6,$7,'رصيد دائن للعميل (زيادة تحصيل)','customer',$8,$9,'customer_credit',$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
      [
        generateServerId('FT'),
        surplusFtNum,
        payDate,
        overpaymentSurplus,
        cb.id,
        cb.name,
        nextCbBalance,
        cust.id,
        cust.name,
        orderId,
        ord.request_number,
        `إضافة زيادة التحصيل عن الطلب رقم ${ord.request_number} إلى رصيد العميل الدائن (${cb.name})`,
        payload.notes || '',
        actor?.id || null,
        actorCreatedBy,
        advActorCtx.actorIdentityId || null,
        advActorCtx.actorEmployeeId || null,
        (advActorCtx.actingRole || actor?.role) ? String(advActorCtx.actingRole || actor?.role).slice(0, 32) : null,
        now,
      ]
    );
  }

  const updatedOrd = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
  const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
  const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
  return {
    deduplicated: false,
    overpaymentSurplus,
    customerCreditAdded: overpaymentSurplus,
    advancePayment: {
      id: advId,
      paymentNumber,
      orderId,
      customerId: cust.id,
      cashboxId: cb.id,
      cashboxName: cb.name,
      paymentMethod: cleanMethod,
      amount: orderApplied,
      date: payDate,
      notes: payload.notes || '',
      status: 'active',
      createdByUserId: actor?.id || null,
      createdBy: actorCreatedBy,
      createdAt: now,
    },
    order: mapPgOrderRow(updatedOrd.rows[0], itemsRes.rows, histRes.rows),
    customerBalance: nextCustBalance,
    cashboxBalance: nextCbBalance,
  };
}

export function recordOrderAdvancePaymentJsonTx(db, orderId, payload, actor, idempotencyKey = '') {
  const rawAmount = Number(payload?.amount);
  const amount = Number.isFinite(rawAmount) ? round2(rawAmount) : NaN;
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError(400, 'مبلغ الدفعة المقدمة يجب أن يكون رقماً صالحاً أكبر من الصفر', 'INVALID_AMOUNT');
  }
  const actorName = String(actor?.fullName || actor?.username || 'مستخدم النظام').trim();
  const actorCreatedBy = actorName.slice(0, 64);
  const rawCleanIdem = idempotencyKey ? String(idempotencyKey).trim() : '';
  const cleanIdem = rawCleanIdem
    ? `${actor?.id ? String(actor.id).slice(0, 24) : 'anon'}:${rawCleanIdem}`.slice(0, 128)
    : null;
  db.orderAdvancePayments = db.orderAdvancePayments || [];
  if (cleanIdem) {
    const dupAdv = db.orderAdvancePayments.find((a) => a.idempotencyKey === cleanIdem || a.idempotencyKey === rawCleanIdem);
    if (dupAdv) {
      if (dupAdv.createdByUserId !== actor?.id || dupAdv.orderId !== orderId) {
        throw new AppError(409, 'مفتاح منع التكرار مستخدم بالفعل لدفعة أخرى', 'IDEMPOTENCY_KEY_CONFLICT');
      }
      const existingOrd = db.customerItemOrders.find((o) => o.id === dupAdv.orderId);
      if (!existingOrd) throw new AppError(404, 'الطلب المرتبط بالدفعة غير موجود', 'ORDER_NOT_FOUND');
      if (actor?.role === 'representative') {
        const repProfile = (db.representatives || []).find((r) => r.userId === actor.id);
        if (!repProfile) throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
        const ownsOrder = existingOrd.deliveryRepId === repProfile.id ||
          existingOrd.representativeId === repProfile.id || existingOrd.userId === actor.id;
        if (!ownsOrder) throw new AppError(403, 'غير مصرح لك بالوصول إلى هذه الدفعة', 'FORBIDDEN_ORDER_ACCESS');
        assertRepCustomerRouteAccessJsonTx(
          db,
          (db.customers || []).find((customer) => customer.id === existingOrd.customerId),
          repProfile
        );
      }
      return { deduplicated: true, advancePayment: dupAdv, order: existingOrd };
    }
  }

  const ord = db.customerItemOrders.find((o) => o.id === orderId);
  if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
  if (['rejected', 'cancelled', 'invoiced'].includes(ord.status)) {
    throw new AppError(409, `لا يمكن تسجيل دفعة مقدمة على طلب بحالة (${ord.status})`, 'INVALID_ORDER_STATUS_FOR_ADVANCE');
  }
  let repProfile = null;
  if (actor?.role === 'representative') {
    repProfile = (db.representatives || []).find((r) => r.userId === actor.id);
    if (!repProfile) {
      throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
    }
    const isOwner =
      ord.deliveryRepId === repProfile.id ||
      ord.representativeId === repProfile.id ||
      ord.userId === actor.id;
    if (!isOwner) {
      throw new AppError(403, 'غير مصرح لك بتسجيل دفعة مقدمة على طلب لا يخصك', 'FORBIDDEN_ORDER_ACCESS');
    }
  }
  const cust = db.customers.find((c) => c.id === ord.customerId);
  if (!cust) throw new AppError(404, 'العميل غير موجود', 'CUSTOMER_NOT_FOUND');
  if (repProfile) assertRepCustomerRouteAccessJsonTx(db, cust, repProfile);
  const hasTreasuryPriv =
    actor?.role === 'admin' ||
    Boolean(actor?.permissions?.canManageCashboxes || actor?.permissions?.canManageAccounts);
  const activeCbs = (db.cashboxes || []).filter(
    (c) =>
      !c.isArchived &&
      (c.status || 'active') === 'active' &&
      c.id !== 'cb-in-transit' &&
      !['in_transit', 'rep_cashbox', 'employee_cashbox'].includes(String(c.subtype || '').toLowerCase())
  );
  const defaultCb = activeCbs.find((c) => c.isPrimary) || activeCbs.find((c) => c.isDefault) || activeCbs[0] || null;
  const reqCashboxId = payload.cashboxId ? String(payload.cashboxId).trim() : '';
  if (
    reqCashboxId &&
    actor?.role !== 'representative' &&
    !hasTreasuryPriv &&
    defaultCb &&
    reqCashboxId !== defaultCb.id
  ) {
    throw new AppError(
      403,
      'اختيار خزينة مخصصة للدفعة المقدمة مخصص للإدارة ومسؤولي الخزائن والحسابات فقط',
      'FORBIDDEN_TREASURY_PERMISSION'
    );
  }
  const cb =
    actor?.role !== 'representative' && reqCashboxId
      ? (db.cashboxes || []).find((c) => c.id === reqCashboxId)
      : defaultCb;
  if (!cb) throw new AppError(reqCashboxId ? 404 : 400, reqCashboxId ? 'الخزينة المحددة غير موجودة' : 'لا توجد خزينة متاحة', reqCashboxId ? 'CASHBOX_NOT_FOUND' : 'CASHBOX_REQUIRED');

  const ordTotal = round2(ord.totalAmount || 0);
  const prevAdvance = round2(ord.advancePaidAmount || 0);
  const remOrder = ordTotal > 0 ? round2(Math.max(0, ordTotal - prevAdvance)) : 0;
  if (ordTotal > 0 && remOrder <= 0.01) {
    throw new AppError(409, 'تم سداد قيمة هذا الطلب بالكامل مسبقاً', 'ORDER_ALREADY_PAID');
  }
  const orderApplied = ordTotal > 0 ? round2(Math.min(amount, remOrder)) : amount;
  const overpaymentSurplus = ordTotal > 0 && amount > remOrder + 0.01 ? round2(amount - orderApplied) : 0;
  const nextAdvance = round2(prevAdvance + orderApplied);

  const now = nowIso();
  const payDate = payload.date || todayIso();
  const cleanMethod = ['cash', 'bank', 'cheque'].includes(payload.paymentMethod) ? payload.paymentMethod : 'cash';
  const seqNum = nextJsonSequence(db, 'orderAdvanceNo', db.orderAdvancePayments, 'paymentNumber', /(\d+)$/);
  const paymentNumber = `ADV-${String(seqNum).padStart(5, '0')}`;
  const advId = generateServerId('OAD');

  const prevCbBalance = round2(Number(cb.currentBalance || 0));
  const afterAppliedCbBalance = round2(prevCbBalance + orderApplied);
  cb.currentBalance = round2(prevCbBalance + amount);
  cust.currentBalance = round2(Number(cust.currentBalance || 0) - amount);
  cust.updatedAt = now;
  ord.advancePaidAmount = nextAdvance;
  ord.remainingAmount = Math.max(0, round2(ordTotal - nextAdvance));
  ord.version = Number(ord.version || 1) + 1;
  ord.updatedAt = now;

  const advLinkJson = {
    id: ord.linkedRepTransferId || null,
    number: ord.linkedRepTransferNumber || null,
  };
  const actorCtx = resolveActorIdentityJsonTx(db, actor);
  const advObj = {
    id: advId,
    paymentNumber,
    orderId: ord.id,
    customerId: cust.id,
    cashboxId: cb.id,
    cashboxName: cb.name,
    paymentMethod: cleanMethod,
    amount: orderApplied,
    date: payDate,
    notes: payload.notes || `دفعة مقدمة على الطلب رقم ${ord.requestNumber}`,
    status: 'active',
    ...(advLinkJson.id ? { linkedRepTransferId: advLinkJson.id, linkedRepTransferNumber: advLinkJson.number || undefined } : {}),
    idempotencyKey: cleanIdem || undefined,
    originDeviceId: payload.originDeviceId || undefined,
    createdByUserId: actor?.id,
    createdBy: actorCreatedBy,
    actorIdentityId: actorCtx.actorIdentityId || undefined,
    actorEmployeeId: actorCtx.actorEmployeeId || undefined,
    actingRole: actorCtx.actingRole || actor?.role || undefined,
    createdAt: now,
  };
  db.orderAdvancePayments.unshift(advObj);

  const finSeq1 = nextJsonSequence(db, 'finTxNo', db.financialTransactions, 'transactionNumber', /^TRX-(\d+)$/i);
  db.financialTransactions.unshift({
    id: generateServerId('FT'),
    transactionNumber: `TRX-${String(finSeq1).padStart(6, '0')}`,
    date: payDate,
    type: 'customer_payment',
    cashboxId: cb.id,
    cashboxName: cb.name,
    balanceAfter: afterAppliedCbBalance,
    amount: orderApplied,
    category: 'دفعة مقدمة على طلب',
    relatedDocType: 'order_advance',
    relatedDocId: ord.id,
    relatedDocNumber: ord.requestNumber,
    ...(advLinkJson.id ? { linkedRepTransferId: advLinkJson.id, linkedRepTransferNumber: advLinkJson.number || undefined } : {}),
    relatedEntityId: cust.id,
    partyId: cust.id,
    partyName: cust.name,
    description: `دفعة مقدمة على الطلب رقم ${ord.requestNumber} (رصيد دائن قبل الفوترة)`,
    notes: payload.notes || '',
    createdByUserId: actor?.id,
    createdBy: actorCreatedBy,
    actorIdentityId: actorCtx.actorIdentityId || undefined,
    actorEmployeeId: actorCtx.actorEmployeeId || undefined,
    actingRole: actorCtx.actingRole || actor?.role || undefined,
    createdAt: now,
  });

  if (overpaymentSurplus > 0.009) {
    const finSeq2 = nextJsonSequence(db, 'finTxNo', db.financialTransactions, 'transactionNumber', /^TRX-(\d+)$/i);
    db.financialTransactions.unshift({
      id: generateServerId('FT'),
      transactionNumber: `TRX-${String(finSeq2).padStart(6, '0')}`,
      date: payDate,
      type: 'customer_payment',
      cashboxId: cb.id,
      cashboxName: cb.name,
      balanceAfter: cb.currentBalance,
      amount: overpaymentSurplus,
      category: 'رصيد دائن للعميل (زيادة تحصيل)',
      relatedDocType: 'customer_credit',
      relatedDocId: ord.id,
      relatedDocNumber: ord.requestNumber,
      relatedEntityId: cust.id,
      partyId: cust.id,
      partyName: cust.name,
      description: `إضافة زيادة التحصيل عن الطلب رقم ${ord.requestNumber} إلى رصيد العميل الدائن (${cb.name})`,
      notes: payload.notes || '',
      createdByUserId: actor?.id,
      createdBy: actorCreatedBy,
      actorIdentityId: actorCtx.actorIdentityId || undefined,
      actorEmployeeId: actorCtx.actorEmployeeId || undefined,
      actingRole: actorCtx.actingRole || actor?.role || undefined,
      createdAt: now,
    });
  }

  return {
    deduplicated: false,
    overpaymentSurplus,
    customerCreditAdded: overpaymentSurplus,
    advancePayment: advObj,
    order: ord,
    customerBalance: cust.currentBalance,
    cashboxBalance: cb.currentBalance,
  };
}

const orderMutationQueues = new Map();
async function withOrderLock(orderId, fn) {
  const key = String(orderId || '__default__');
  const prev = orderMutationQueues.get(key) || Promise.resolve();
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  const chained = prev.then(() => gate);
  orderMutationQueues.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (orderMutationQueues.get(key) === chained) {
      orderMutationQueues.delete(key);
    }
  }
}

export async function recordOrderAdvancePayment(orderId, payload, actor, idempotencyKey = '') {
  return withOrderLock(orderId, async () => {
    const endpoint = `POST /api/orders/${orderId}/advance-payment`;
    const scopedIdem = buildScopedIdemKey(endpoint, actor, idempotencyKey);

    const out = (await isPgMode())
      ? await withTransaction(async (client) => {
          const dup = await findPgIdempotency(client, scopedIdem);
          if (dup) return { ...dup, deduplicated: true };
          const res = await recordOrderAdvancePaymentPgTx(client, orderId, payload, actor, idempotencyKey);
          await savePgIdempotency(client, scopedIdem, actor, endpoint, res);
          return res;
        })
      : await withJsonTransaction(async (db) => {
          const dup = findJsonIdempotency(scopedIdem);
          if (dup) return { ...dup, deduplicated: true };
          const res = recordOrderAdvancePaymentJsonTx(db, orderId, payload, actor, idempotencyKey);
          saveJsonIdempotency(scopedIdem, res);
          return res;
        });

    if (!out.deduplicated) {
      await recordAuditLog({
        userId: actor.id,
        userName: actor.fullName,
        action: `تسجيل دفعة مقدمة (${payload.amount}) على الطلب (${out.order?.requestNumber || orderId})`,
        module: 'المالية',
        recordId: orderId,
      });
    }
    if (!canViewCashboxBalances(actor)) {
      const sanitized = { ...out };
      delete sanitized.cashboxBalance;
      if (sanitized.advancePayment) {
        sanitized.advancePayment = sanitizeAdvancePaymentForViewer(sanitized.advancePayment, actor);
      }
      return sanitized;
    }
    return out;
  });
}

export async function updateOrderDeliveryStatus(orderId, payload, authContext) {
  return withOrderLock(orderId, async () => {
  const actor = authContext.user;
  const targetStatus = String(payload.status || '').trim();
  if (!['out_for_delivery', 'delivered', 'delivery_failed'].includes(targetStatus)) {
    throw new AppError(400, 'حالة التوصيل غير صالحة', 'INVALID_DELIVERY_STATUS');
  }
  const deliveryRecipientName = String(payload.deliveryRecipientName || '').trim().slice(0, 120);
  const deliveryFailureReason = String(payload.deliveryFailureReason || '').trim();
  if (targetStatus === 'delivery_failed' && deliveryFailureReason.length < 3) {
    throw new AppError(400, 'يجب تسجيل سبب تعذر التسليم قبل حفظ الحالة', 'DELIVERY_FAILURE_REASON_REQUIRED');
  }
  if (targetStatus === 'delivery_failed' && Number(payload.collectedAmount || 0) > 0) {
    throw new AppError(400, 'لا يمكن تسجيل تحصيل عند تعذر التسليم', 'DELIVERY_FAILURE_CANNOT_COLLECT');
  }
  const isRep = actor.role === 'representative';
  const rep = isRep ? authContext.representativeProfile || (await getRepresentativeByUserId(actor.id)) : null;
  if (isRep && !rep) {
    throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
  }
  const now = nowIso();
  const collectedAmount = round2(Math.max(0, Number(payload.collectedAmount || 0)));
  if (collectedAmount > 0 && String(payload.paymentMethod || 'cash') !== 'cash') {
    throw new AppError(400, 'تحصيل طلبات التوصيل يكون نقدياً عند الاستلام فقط', 'DELIVERY_CASH_ONLY');
  }
  const rawProof = payload.deliveryProof ? String(payload.deliveryProof).trim() : '';
  let deliveryProof = undefined;
  let deliveryNotes = String(payload.deliveryNotes || '').trim();
  if (rawProof) {
    const isValidImageRef =
      /^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(rawProof) ||
      /^https?:\/\/\S+$/i.test(rawProof);
    if (isValidImageRef && rawProof.length <= 2_500_000) {
      deliveryProof = rawProof;
    } else {
      const proofWarn = '[تم استبعاد مرفق صورة التسليم لتلف الصيغة أو تجاوز الحجم المسموح مع حفظ التسليم والتحصيل بأمان]';
      deliveryNotes = deliveryNotes ? `${deliveryNotes} ${proofWarn}` : proofWarn;
    }
  }
  const endpoint = `POST /api/orders/${orderId}/delivery-status`;
  const idempotencyKey = payload.idempotencyKey ? String(payload.idempotencyKey).trim() : '';
  const scopedIdem = idempotencyKey ? buildScopedIdemKey(endpoint, actor, idempotencyKey) : '';

  if (await isPgMode()) {
    const out = await withTransaction(async (client) => {
      if (scopedIdem) {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup?.order) return { ...dup, deduplicated: true };
      }

      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [orderId]);
      const row = ordRes.rows[0];
      if (!row) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
const DELIVERY_ALLOWED_SOURCE_STATUSES = new Set([
        'approved',
        'rep_assigned',
        'preparing',
        'ready_for_delivery',
        'out_for_delivery',
        'invoiced',
        'delivered',
        'delivery_failed',
      ]);
      if (!DELIVERY_ALLOWED_SOURCE_STATUSES.has(row.status)) {
        throw new AppError(409, `لا يمكن تحديث التوصيل لطلب بحالة (${row.status})`, 'INVALID_ORDER_TRANSITION');
      }
      if (isRep && targetStatus === 'out_for_delivery') {
        throw new AppError(403, 'تسجيل خروج الطلب للتوصيل من صلاحيات الإدارة فقط', 'FORBIDDEN_DISPATCH_BY_REP');
      }
      if (targetStatus === 'out_for_delivery' && !['preparing', 'ready_for_delivery', 'out_for_delivery'].includes(String(row.status || ''))) {
        throw new AppError(409, 'لا يمكن إخراج الطلب للتوصيل قبل تأكيد اكتمال التجهيز من الإدارة', 'ORDER_NOT_READY_FOR_DELIVERY');
      }
      if (targetStatus === 'delivered' && !['out_for_delivery', 'delivered'].includes(String(row.status || ''))) {
        throw new AppError(409, 'لا يمكن تأكيد التسليم قبل تسجيل خروج الطلب للتوصيل', 'ORDER_NOT_OUT_FOR_DELIVERY');
      }
      if (targetStatus === 'delivery_failed' && !['out_for_delivery', 'delivery_failed'].includes(String(row.status || ''))) {
        throw new AppError(409, 'لا يمكن تسجيل تعذر التسليم قبل خروج الطلب للتوصيل', 'ORDER_NOT_OUT_FOR_DELIVERY');
      }
      if (isRep) {
        const allowed = row.delivery_rep_id === rep.id || row.representative_id === rep.id;
        if (!allowed) throw new AppError(403, 'غير مصرح لك بتحديث حالة تسليم طلب لم يتم تعيينك له', 'FORBIDDEN_ORDER_ACCESS');
        const routeScope = await getRepRouteScope(rep);
        const customerRoute = await client.query(
          'SELECT sales_route_id, status FROM customers WHERE id = $1 LIMIT 1',
          [row.customer_id]
        );
        const customerRow = customerRoute.rows[0];
        if (!canRepAccessCustomerByRoute(
          { salesRouteId: customerRow?.sales_route_id || null, accountStatus: customerRow?.status },
          routeScope
        )) {
          throw new AppError(403, 'هذا الطلب خارج خط السير المخصص لك', 'FORBIDDEN_CUSTOMER_ROUTE');
        }
      }

      let advanceResult = null;
      let invoiceResult = null;
      if (collectedAmount > 0) {
        if (row.invoice_id) {
          invoiceResult = await addInvoicePaymentPgTx(
            client,
            row.invoice_id,
            {
              amount: collectedAmount,
              cashboxId: payload.cashboxId,
              paymentMethod: 'cash',
              date: payload.date || todayIso(),
              notes: deliveryNotes || `تحصيل مندوب عند تسليم الطلب رقم ${row.request_number}`,
            },
            actor,
            idempotencyKey ? `${idempotencyKey}-invpay` : '',
            { skipAuditLog: true }
          );
        } else {
          advanceResult = await recordOrderAdvancePaymentPgTx(
            client,
            orderId,
            {
              amount: collectedAmount,
              cashboxId: payload.cashboxId,
              paymentMethod: payload.paymentMethod || 'cash',
              date: payload.date || todayIso(),
              notes: deliveryNotes || `تحصيل مندوب عند تسليم الطلب رقم ${row.request_number}`,
              originDeviceId: payload.originDeviceId,
            },
            actor,
            idempotencyKey ? `${idempotencyKey}-adv` : ''
          );
        }
      }

      const freshOrd = (await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId])).rows[0];
      const prevStatus = row.status;
      const nextCollected = invoiceResult
        ? round2(invoiceResult.invoice.paidAmount)
        : advanceResult
        ? round2(Number(freshOrd.advance_paid_amount || 0))
        : round2(Number(freshOrd.collected_amount || 0) + collectedAmount);
      const nextRemaining = invoiceResult
        ? round2(invoiceResult.invoice.remainingAmount)
        : Math.max(0, round2(Number(freshOrd.total_amount || 0) - Number(freshOrd.advance_paid_amount || 0)));

      const actorName = String(actor?.fullName || actor?.username || 'مستخدم النظام').trim();
      const nextDeliveryRepId = freshOrd.delivery_rep_id || rep?.id || null;
      const nextDeliveryRepName = String(freshOrd.delivery_rep_name || '').trim() || rep?.name || '';
      const nextDeliveredAt = targetStatus === 'delivered' ? (freshOrd.delivered_at || now) : (freshOrd.delivered_at || null);
      const nextDeliveryNotes = deliveryFailureReason ? `تعذر التسليم: ${deliveryFailureReason}` : (deliveryNotes || freshOrd.delivery_notes || '');
      const nextDeliveryProof = deliveryProof || freshOrd.delivery_proof || null;
      const nextDeliveryRecipientName = targetStatus === 'delivered' ? deliveryRecipientName : (freshOrd.delivery_recipient_name || '');

      await client.query(
        `UPDATE customer_item_orders
         SET status = $1,
             delivery_rep_id = $2,
             delivery_rep_name = $3,
             delivered_at = $4,
             delivery_notes = $5,
             delivery_proof = $6,
             delivery_recipient_name = $7,
             collected_amount = $8,
             remaining_amount = $9,
             version = COALESCE(version, 1) + 1,
             updated_at = $10
         WHERE id = $11`,
        [
          targetStatus,
          nextDeliveryRepId,
          nextDeliveryRepName,
          nextDeliveredAt,
          nextDeliveryNotes,
          nextDeliveryProof,
          nextDeliveryRecipientName,
          nextCollected,
          nextRemaining,
          now,
          orderId,
        ]
      );

      const reasonText =
        deliveryNotes ||
        (targetStatus === 'delivered'
          ? `تم تسليم الطلب للعميل${collectedAmount > 0 ? ` مع تحصيل ${collectedAmount}` : ''}`
          : targetStatus === 'delivery_failed' ? `تعذر التسليم: ${deliveryFailureReason}` : 'بدء توصيل الطلب للعميل');

      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          generateServerId('OSH'),
          orderId,
          prevStatus,
          targetStatus,
          actor?.id || null,
          actorName,
          reasonText,
          now,
        ]
      );

      await recordAuditLog({
        userId: actor?.id || null,
        userName: actorName,
        action: `تحديث حالة توصيل الطلب (${row.request_number}) إلى ${targetStatus}`,
        module: 'طلبات العملاء والمندوبين',
        recordId: orderId,
        notes: reasonText,
        client,
      });

      const updatedOrd = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
      const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
      const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
      const payloadOut = {
        order: mapPgOrderRow(updatedOrd.rows[0], itemsRes.rows, histRes.rows),
        invoice: invoiceResult?.invoice || null,
        advancePayment: advanceResult?.advancePayment || null,
      };
      if (scopedIdem) {
        await savePgIdempotency(client, scopedIdem, actor, endpoint, payloadOut);
      }
      return { deduplicated: false, ...payloadOut };
    });
    return { order: out.order, invoice: out.invoice || null, advancePayment: out.advancePayment || null };
  }

  const out = await withJsonTransaction(async (db) => {
    if (scopedIdem) {
      const dup = findJsonIdempotency(scopedIdem);
      if (dup?.order) return { ...dup, deduplicated: true };
    }

    const ord = db.customerItemOrders.find((o) => o.id === orderId);
    if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
    const DELIVERY_ALLOWED_SOURCE_STATUSES_JSON = new Set([
      'approved',
      'rep_assigned',
      'preparing',
      'ready_for_delivery',
      'out_for_delivery',
      'invoiced',
      'delivered',
      'delivery_failed',
    ]);
    if (!DELIVERY_ALLOWED_SOURCE_STATUSES_JSON.has(ord.status)) {
      throw new AppError(409, `لا يمكن تحديث التوصيل لطلب بحالة (${ord.status})`, 'INVALID_ORDER_TRANSITION');
    }
    if (isRep && targetStatus === 'out_for_delivery') {
      throw new AppError(403, 'تسجيل خروج الطلب للتوصيل من صلاحيات الإدارة فقط', 'FORBIDDEN_DISPATCH_BY_REP');
    }
    if (targetStatus === 'out_for_delivery' && !['preparing', 'ready_for_delivery', 'out_for_delivery'].includes(String(ord.status || ''))) {
      throw new AppError(409, 'لا يمكن إخراج الطلب للتوصيل قبل تأكيد اكتمال التجهيز من الإدارة', 'ORDER_NOT_READY_FOR_DELIVERY');
    }
    if (targetStatus === 'delivered' && !['out_for_delivery', 'delivered'].includes(String(ord.status || ''))) {
      throw new AppError(409, 'لا يمكن تأكيد التسليم قبل تسجيل خروج الطلب للتوصيل', 'ORDER_NOT_OUT_FOR_DELIVERY');
    }
    if (targetStatus === 'delivery_failed' && !['out_for_delivery', 'delivery_failed'].includes(String(ord.status || ''))) {
      throw new AppError(409, 'لا يمكن تسجيل تعذر التسليم قبل خروج الطلب للتوصيل', 'ORDER_NOT_OUT_FOR_DELIVERY');
    }
    if (isRep) {
      const allowed = ord.deliveryRepId === rep.id || ord.representativeId === rep.id;
      if (!allowed) throw new AppError(403, 'غير مصرح لك بتحديث حالة تسليم طلب لم يتم تعيينك له', 'FORBIDDEN_ORDER_ACCESS');
      const routeScope = await getRepRouteScope(rep);
      const customer = (db.customers || []).find((item) => item.id === ord.customerId);
      if (!canRepAccessCustomerByRoute(
        { salesRouteId: customer?.salesRouteId || customer?.sales_route_id || null, accountStatus: customer?.accountStatus || customer?.account_status || customer?.status },
        routeScope
      )) {
        throw new AppError(403, 'هذا الطلب خارج خط السير المخصص لك', 'FORBIDDEN_CUSTOMER_ROUTE');
      }
    }

    let advanceResult = null;
    let invoiceResult = null;
    if (collectedAmount > 0) {
      if (ord.invoiceId) {
        invoiceResult = addInvoicePaymentJsonTx(
          db,
          ord.invoiceId,
          {
            amount: collectedAmount,
            cashboxId: payload.cashboxId,
            paymentMethod: payload.paymentMethod || 'cash',
            date: payload.date || todayIso(),
            notes: deliveryNotes || `تحصيل مندوب عند تسليم الطلب رقم ${ord.requestNumber}`,
          },
          actor,
          idempotencyKey ? `${idempotencyKey}-invpay` : ''
        );
      } else {
        advanceResult = recordOrderAdvancePaymentJsonTx(
          db,
          orderId,
          {
            amount: collectedAmount,
            cashboxId: payload.cashboxId,
            paymentMethod: payload.paymentMethod || 'cash',
            date: payload.date || todayIso(),
            notes: deliveryNotes || `تحصيل مندوب عند تسليم الطلب رقم ${ord.requestNumber}`,
            originDeviceId: payload.originDeviceId,
          },
          actor,
          idempotencyKey ? `${idempotencyKey}-adv` : ''
        );
      }
    }

    const prevStatus = ord.status;
    ord.status = targetStatus;
    if (!ord.deliveryRepId && rep) {
      ord.deliveryRepId = rep.id;
      ord.deliveryRepName = rep.name;
    }
    if (targetStatus === 'delivered') {
      if (!ord.deliveredAt) ord.deliveredAt = now;
      ord.deliveryRecipientName = deliveryRecipientName || undefined;
    }
    if (deliveryFailureReason) ord.deliveryNotes = `تعذر التسليم: ${deliveryFailureReason}`;
    else if (deliveryNotes) ord.deliveryNotes = deliveryNotes;
    if (deliveryProof) ord.deliveryProof = deliveryProof;
    if (invoiceResult) {
      ord.collectedAmount = round2(invoiceResult.invoice.paidAmount);
      ord.remainingAmount = round2(invoiceResult.invoice.remainingAmount);
    } else {
      ord.collectedAmount = advanceResult
        ? round2(Number(ord.advancePaidAmount || 0))
        : round2(Number(ord.collectedAmount || 0) + collectedAmount);
      ord.remainingAmount = Math.max(0, round2(Number(ord.totalAmount || 0) - Number(ord.advancePaidAmount || 0)));
    }
    ord.version = Number(ord.version || 1) + 1;
    ord.updatedAt = now;
    ord.statusHistory = ord.statusHistory || [];
    ord.statusHistory.push({
      id: generateServerId('OSH'),
      fromStatus: prevStatus,
      toStatus: targetStatus,
      changedByName: actor.fullName,
      reason: deliveryNotes || (targetStatus === 'delivered' ? `تم تسليم الطلب للعميل${collectedAmount > 0 ? ` مع تحصيل ${collectedAmount}` : ''}` : targetStatus === 'delivery_failed' ? `تعذر التسليم: ${deliveryFailureReason}` : 'بدء توصيل الطلب للعميل'),
      changedAt: now,
    });

    const payloadOut = {
      order: ord,
      invoice: invoiceResult?.invoice || null,
      advancePayment: advanceResult?.advancePayment || null,
    };
    if (scopedIdem) {
      saveJsonIdempotency(scopedIdem, payloadOut);
    }
    return { deduplicated: false, ...payloadOut };
  });

  if (!out.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `تحديث حالة توصيل الطلب (${out.order.requestNumber}) إلى ${targetStatus}`,
      module: 'طلبات العملاء والمندوبين',
      recordId: orderId,
    });
    if (out.order?.customerId) {
      const notificationByStatus = {
        out_for_delivery: {
          title: `طلبك خرج للتوصيل (${out.order.requestNumber})`,
          body: 'تم تجهيز طلبك وتسليمه لفريق التوصيل.',
          severity: 'info',
        },
        delivered: {
          title: `تم تسليم طلبك (${out.order.requestNumber})`,
          body: collectedAmount > 0 ? 'تم تسجيل التسليم والتحصيل النقدي الفعلي.' : 'تم تسجيل تسليم الطلب بنجاح.',
          severity: 'success',
        },
        delivery_failed: {
          title: `تعذر تسليم الطلب (${out.order.requestNumber})`,
          body: 'تعذر إتمام التسليم. ستراجع الإدارة الحالة وتحدد الخطوة التالية.',
          severity: 'warning',
        },
      };
      const notice = notificationByStatus[targetStatus];
      if (notice) {
        await emitCentralNotification({
          recipientRole: 'customer',
          recipientUserId: out.order.requesterType === 'customer' ? out.order.userId || null : null,
          recipientCustomerId: out.order.customerId,
          type: 'order_status_updated',
          severity: notice.severity,
          title: notice.title,
          body: notice.body,
          entityType: 'order',
          entityId: out.order.id,
          actionRoute: 'orders',
          dedupKey: `ord-delivery-${out.order.id}-${targetStatus}-${out.order.version || now}`,
          metadata: { orderId: out.order.id, status: targetStatus },
        }).catch(() => {});
      }
    }
  }
  return { deduplicated: Boolean(out.deduplicated), order: out.order, invoice: out.invoice || null, advancePayment: out.advancePayment || null };
  });
}

const CONVERTIBLE_ORDER_STATUSES = new Set(['approved', 'preparing', 'ready_for_delivery', 'rep_assigned', 'out_for_delivery', 'delivered']);

export async function convertOrderToInvoice(orderId, invoicePayload = {}, actor, idempotencyKey = '') {
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بتحويل الطلبات إلى فواتير', 'FORBIDDEN');
  }
  if (actor.role !== 'admin' && !actor.permissions?.canManageSales) {
    throw new AppError(403, 'ليس لديك صلاحية تحويل الطلبات إلى فواتير مبيعات', 'FORBIDDEN_PERMISSION');
  }
  const safePayload = invoicePayload && typeof invoicePayload === 'object' ? { ...invoicePayload } : {};
  delete safePayload.createdBy;
  delete safePayload.createdByUserId;
  delete safePayload.sentBy;
  delete safePayload.sentByUserId;
  delete safePayload.approvedBy;
  delete safePayload.approvedByUserId;
  delete safePayload.reviewStatus;
  delete safePayload.dispatchStatus;
  delete safePayload.linkedCustomerOrderId;
  delete safePayload.linkedRepTransferId;
  delete safePayload.linkedRepTransferNumber;

  const repActor = actor?.role === 'representative' ? await getRepresentativeByUserId(actor.id) : null;
  if (actor?.role === 'representative' && !repActor) {
    throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
  }
  const hasTreasuryPriv =
    actor.role === 'admin' ||
    Boolean(actor.permissions?.canManageCashboxes || actor.permissions?.canManageAccounts);

  if (
    !repActor &&
    !hasTreasuryPriv &&
    (Boolean(safePayload.cashboxId && String(safePayload.cashboxId).trim()) ||
      Number(safePayload.paidAtInvoice || 0) > 0 ||
      Number(safePayload.paidAmount || 0) > 0 ||
      safePayload.paymentType === 'cash')
  ) {
    throw new AppError(
      403,
      'اختيار الخزينة أو تحصيل النقدية عند تحويل الطلب إلى فاتورة مخصص للإدارة ومسؤولي الخزائن والحسابات فقط',
      'FORBIDDEN_TREASURY_PERMISSION'
    );
  }

  const now = nowIso();
  const endpoint = `POST /api/orders/${orderId}/convert-to-invoice`;
  const scopedIdem = buildScopedIdemKey(endpoint, actor, idempotencyKey);

  let convLockPids = (Array.isArray(safePayload.items) ? safePayload.items : []).map((it) => it?.productId).filter(Boolean);
  if (await isPgMode()) {
    const ordItemRows = (await getPool().query(`SELECT product_id FROM customer_item_order_items WHERE order_id = $1`, [orderId])).rows;
    convLockPids = [...convLockPids, ...ordItemRows.map((r) => r.product_id).filter(Boolean)];
  } else {
    const snap = readJsonDatabase();
    const preOrd = (snap.customerItemOrders || []).find((o) => o.id === orderId);
    convLockPids = [...convLockPids, ...(preOrd?.items || []).map((it) => it?.productId).filter(Boolean)];
  }

  if (await isPgMode()) {
    const result = await withInventoryLock(convLockPids, () => withTransaction(async (client) => {
      const dup = await findPgIdempotency(client, scopedIdem);
      if (dup?.invoice && dup?.order) return { ...dup, deduplicated: true };

      const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [orderId]);
      const ord = ordRes.rows[0];
      if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
      if (repActor) {
        const isOwner =
          ord.delivery_rep_id === repActor.id ||
          ord.representative_id === repActor.id ||
          ord.user_id === actor.id;
        if (!isOwner) {
          throw new AppError(403, 'غير مصرح للمندوب بتحويل طلب لا يخصه إلى فاتورة', 'FORBIDDEN_ORDER_ACCESS');
        }
      }
      if (ord.status === 'invoiced' || ord.invoice_id) {
        throw new AppError(409, `تم تحويل هذا الطلب إلى فاتورة مسبقًا (${ord.invoice_number || ord.invoice_id})`, 'ORDER_ALREADY_INVOICED');
      }
      if (!CONVERTIBLE_ORDER_STATUSES.has(ord.status)) {
        throw new AppError(409, 'يجب الموافقة على الطلب أولاً قبل تحويله إلى فاتورة مبيعات', 'ORDER_NOT_APPROVED');
      }

      const reqCustId =
        safePayload.customerId !== undefined && safePayload.customerId !== null && String(safePayload.customerId).trim() !== ''
          ? String(safePayload.customerId).trim()
          : null;
      const reqCustName =
        safePayload.customerName !== undefined && safePayload.customerName !== null && String(safePayload.customerName).trim() !== ''
          ? String(safePayload.customerName).trim()
          : null;
      const isCustomerOverride =
        (reqCustId && reqCustId !== String(ord.customer_id || '').trim()) ||
        (!reqCustId && reqCustName && reqCustName !== String(ord.customer_name || '').trim());
      if (isCustomerOverride && actor?.role !== 'admin') {
        throw new AppError(
          403,
          'لا يمكن تغيير العميل المرتبط بالطلب عند تحويله إلى فاتورة؛ الصلاحية للإدارة فقط',
          'FORBIDDEN_ORDER_CUSTOMER_OVERRIDE'
        );
      }

      const advRes = await client.query(
        `SELECT * FROM order_advance_payments WHERE order_id = $1 AND status = 'active' FOR UPDATE`,
        [orderId]
      );
      const activeAdvanceSum = round2(advRes.rows.reduce((s, r) => s + Number(r.amount || 0), 0));

      const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [orderId]);
      const orderItems = itemsRes.rows;

      const mappedOrderItems = orderItems.map((it) => {
        const qty = Number(it.quantity);
        const unitPrice = Number(it.reference_unit_price || 0);
        const regularUnitPrice =
          it.regular_unit_price !== null && it.regular_unit_price !== undefined
            ? Number(it.regular_unit_price)
            : unitPrice;
        const offerDiscount = Number(it.offer_discount || 0);
        const isFreeGift = Boolean(it.is_free_gift);
        const targetNet =
          !isFreeGift && offerDiscount > 0
            ? round2(Math.max(0, regularUnitPrice * qty - offerDiscount))
            : round2(unitPrice * qty);
        const nominalNet = round2(unitPrice * qty);
        const roundingDiscount = !isFreeGift && nominalNet > targetNet ? round2(nominalNet - targetNet) : 0;
        return {
          productId: it.product_id,
          productName: it.product_name,
          unit: it.unit,
          unitFactor: Number(it.unit_factor || 1),
          quantity: qty,
          unitPrice,
          regularUnitPrice,
          offerDiscount,
          appliedOfferId: it.applied_offer_id || undefined,
          isFreeGift,
          giftSourceOfferId: it.gift_source_offer_id || undefined,
          discount: roundingDiscount,
        };
      });
      const usingCustomItems = !repActor && Array.isArray(safePayload.items) && safePayload.items.length > 0;
      const itemsForInvoice = usingCustomItems ? safePayload.items : mappedOrderItems;
      const orderCartDiscount = usingCustomItems ? 0 : round2(Number(ord.cart_offer_discount || 0));
      const orderItemDiscounts = usingCustomItems
        ? 0
        : round2(mappedOrderItems.reduce((s, it) => s + Number(it.discount || 0), 0));

      const paidAtInvoice =
        activeAdvanceSum > 0
          ? round2(Math.max(0, Number(safePayload.paidAtInvoice ?? safePayload.paidAmount ?? 0)))
          : undefined;

      let targetRepId = repActor ? repActor.id : (ord.delivery_rep_id || ord.representative_id || undefined);
      let targetRepName = repActor ? repActor.name : (ord.delivery_rep_name || ord.representative_name || undefined);
      let repChangeAudit = '';
      if (!repActor) {
        const reqRepId =
          safePayload.representativeId !== undefined && safePayload.representativeId !== null
            ? String(safePayload.representativeId).trim()
            : '';
        const reqRepName =
          safePayload.representativeName !== undefined && safePayload.representativeName !== null
            ? String(safePayload.representativeName).trim()
            : '';
        const baseRepId = String(ord.delivery_rep_id || ord.representative_id || '').trim();
        const baseRepName = String(ord.delivery_rep_name || ord.representative_name || '').trim();
        const isRepOverride =
          (reqRepId !== '' && reqRepId !== baseRepId) ||
          (reqRepId === '' && reqRepName !== '' && reqRepName !== baseRepName);
        if (isRepOverride && actor.role !== 'admin' && !actor.permissions?.canManageReps) {
          throw new AppError(
            403,
            'لا يمكن تغيير أو تعيين المندوب المرتبط بالطلب عند تحويله إلى فاتورة؛ الصلاحية للإدارة أو مسؤول المناديب فقط',
            'FORBIDDEN_ORDER_REP_OVERRIDE'
          );
        }
        if (reqRepId !== '') {
          const repRow = (await client.query(`SELECT id, name FROM representatives WHERE id = $1 LIMIT 1`, [reqRepId])).rows[0];
          if (!repRow) throw new AppError(404, 'المندوب المستهدف غير موجود', 'REPRESENTATIVE_NOT_FOUND');
          targetRepId = repRow.id;
          targetRepName = repRow.name;
        } else if (isRepOverride && reqRepName !== '') {
          const repRow = (await client.query(`SELECT id, name FROM representatives WHERE name = $1 LIMIT 1`, [reqRepName])).rows[0];
          if (!repRow) throw new AppError(404, 'المندوب المستهدف غير موجود', 'REPRESENTATIVE_NOT_FOUND');
          targetRepId = repRow.id;
          targetRepName = repRow.name;
        }
        if (isRepOverride) {
          repChangeAudit = ` — تعديل المندوب من (${baseRepName || baseRepId || 'بدون مندوب'}) إلى (${targetRepName || targetRepId})`;
        }
      }

      const invoice = await createInvoiceInsidePgTx(
        client,
        'sales',
        {
          ...safePayload,
          customerId: ord.customer_id,
          customerName: ord.customer_name,
          representativeId: targetRepId,
          representativeName: targetRepName,
          cashboxId: repActor || !hasTreasuryPriv ? undefined : safePayload.cashboxId,
          saleChannel: ord.sale_channel || safePayload.saleChannel || 'wholesale',
          offerDiscountTotal: usingCustomItems ? 0 : round2(Number(ord.offer_discount_total || 0)),
          cartOfferId: usingCustomItems ? undefined : (ord.cart_offer_id || undefined),
          cartOfferDiscount: orderCartDiscount,
          appliedOfferIds: usingCustomItems ? [] : (Array.isArray(ord.applied_offer_ids) ? ord.applied_offer_ids : []),
          appliedOffersSnapshot: usingCustomItems ? [] : (Array.isArray(ord.applied_offers_snapshot) ? ord.applied_offers_snapshot : []),
          discountTotal: repActor ? round2(orderCartDiscount + orderItemDiscounts) : safePayload.discountTotal,
          taxTotal: repActor ? 0 : safePayload.taxTotal,
          items: itemsForInvoice,
          appliedAdvanceAmount: activeAdvanceSum,
          paidAtInvoice,
          linkedCustomerOrderId: ord.id,
          linkedRepTransferId: ord.linked_rep_transfer_id || undefined,
          linkedRepTransferNumber: ord.linked_rep_transfer_number || undefined,
          notes: safePayload.notes || `فاتورة محولة من الطلب رقم ${ord.request_number}`,
        },
        actor
      );

      if (ord.linked_rep_transfer_id) {
        await client.query(
          `UPDATE rep_item_transfers SET invoice_id = COALESCE(invoice_id, $1), invoice_number = CASE WHEN COALESCE(invoice_number, '') = '' THEN $2 ELSE invoice_number END, linked_customer_order_id = COALESCE(linked_customer_order_id, $3), linked_customer_order_number = CASE WHEN COALESCE(linked_customer_order_number, '') = '' THEN $4 ELSE linked_customer_order_number END WHERE id = $5`,
          [invoice.id, invoice.invoiceNumber, ord.id, ord.request_number, ord.linked_rep_transfer_id]
        );
      }

      if (activeAdvanceSum > 0 && invoice.status === 'confirmed') {
        await client.query(
          `UPDATE order_advance_payments SET status = 'applied', applied_invoice_id = $1 WHERE order_id = $2 AND status = 'active'`,
          [invoice.id, orderId]
        );
      }

      await updateOfferRedemptionsForOrderStatusPgTx(
        client,
        orderId,
        invoice.status === 'confirmed' ? 'applied' : 'reserved',
        { invoiceId: invoice.id, now }
      );

      const prevStatus = ord.status;
      await client.query(
        `UPDATE customer_item_orders SET status = 'invoiced', invoice_id = $1, invoice_number = $2, reviewed_by = COALESCE(reviewed_by, $3), reviewed_by_user_id = COALESCE(reviewed_by_user_id, $4), reviewed_at = COALESCE(reviewed_at, $5), version = COALESCE(version, 1) + 1, updated_at = $5 WHERE id = $6`,
        [invoice.id, invoice.invoiceNumber, actor.fullName, actor.id, now, orderId]
      );
      await client.query(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,$3,'invoiced',$4,$5,$6,$7)`,
        [generateServerId('OSH'), orderId, prevStatus, actor.id, actor.fullName, `تحويل الطلب إلى فاتورة مبيعات رقم ${invoice.invoiceNumber} (${invoice.status === 'draft' ? 'مسودة' : 'معتمدة'})${repChangeAudit}`, now]
      );

      const updated = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [orderId]);
      const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [orderId]);
      const payloadOut = { order: mapPgOrderRow(updated.rows[0], orderItems, histRes.rows), invoice };
      await savePgIdempotency(client, scopedIdem, actor, endpoint, payloadOut);
      return { deduplicated: false, ...payloadOut, _repChangeAudit: repChangeAudit };
    }));

    if (!result.deduplicated) {
      await recordAuditLog({
        userId: actor.id,
        userName: actor.fullName,
        action: `تحويل الطلب (${result.order.requestNumber}) إلى فاتورة (${result.invoice.invoiceNumber})${result._repChangeAudit || ''}`,
        module: 'طلبات العملاء والمندوبين',
        recordId: orderId,
      });
    }
    const cleanResult = { deduplicated: result.deduplicated, order: result.order, invoice: result.invoice };
    return actor?.role === 'representative'
      ? { ...cleanResult, invoice: sanitizeInvoiceForRepresentative(cleanResult.invoice) }
      : cleanResult;
  }

  // JSON Ledger fallback
  const result = await withInventoryLock(convLockPids, () => withJsonTransaction(async (db) => {
    const dup = findJsonIdempotency(scopedIdem);
    if (dup?.invoice && dup?.order) return { ...dup, deduplicated: true };

    const ord = db.customerItemOrders.find((o) => o.id === orderId);
    if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');
    if (repActor) {
      const isOwner =
        ord.deliveryRepId === repActor.id ||
        ord.representativeId === repActor.id ||
        ord.userId === actor.id;
      if (!isOwner) {
        throw new AppError(403, 'غير مصرح للمندوب بتحويل طلب لا يخصه إلى فاتورة', 'FORBIDDEN_ORDER_ACCESS');
      }
    }
    if (ord.status === 'invoiced' || ord.invoiceId) {
      throw new AppError(409, `تم تحويل هذا الطلب إلى فاتورة مسبقًا (${ord.invoiceNumber || ord.invoiceId})`, 'ORDER_ALREADY_INVOICED');
    }
    if (!CONVERTIBLE_ORDER_STATUSES.has(ord.status)) {
      throw new AppError(409, 'يجب الموافقة على الطلب أولاً قبل تحويله إلى فاتورة مبيعات', 'ORDER_NOT_APPROVED');
    }

    const reqCustId =
      safePayload.customerId !== undefined && safePayload.customerId !== null && String(safePayload.customerId).trim() !== ''
        ? String(safePayload.customerId).trim()
        : null;
    const reqCustName =
      safePayload.customerName !== undefined && safePayload.customerName !== null && String(safePayload.customerName).trim() !== ''
        ? String(safePayload.customerName).trim()
        : null;
    const isCustomerOverride =
      (reqCustId && reqCustId !== String(ord.customerId || '').trim()) ||
      (!reqCustId && reqCustName && reqCustName !== String(ord.customerName || '').trim());
    if (isCustomerOverride && actor?.role !== 'admin') {
      throw new AppError(
        403,
        'لا يمكن تغيير العميل المرتبط بالطلب عند تحويله إلى فاتورة؛ الصلاحية للإدارة فقط',
        'FORBIDDEN_ORDER_CUSTOMER_OVERRIDE'
      );
    }

    const activeAdvances = (db.orderAdvancePayments || []).filter((a) => a.orderId === orderId && a.status === 'active');
    const activeAdvanceSum = round2(activeAdvances.reduce((s, a) => s + Number(a.amount || 0), 0));

    const mappedOrderItems = (ord.items || []).map((it) => {
      const qty = Number(it.quantity);
      const unitPrice = Number(it.unitPrice || 0);
      const regularUnitPrice =
        it.regularUnitPrice !== null && it.regularUnitPrice !== undefined
          ? Number(it.regularUnitPrice)
          : unitPrice;
      const offerDiscount = Number(it.offerDiscount || 0);
      const isFreeGift = Boolean(it.isFreeGift);
      const targetNet =
        !isFreeGift && offerDiscount > 0
          ? round2(Math.max(0, regularUnitPrice * qty - offerDiscount))
          : round2(unitPrice * qty);
      const nominalNet = round2(unitPrice * qty);
      const roundingDiscount = !isFreeGift && nominalNet > targetNet ? round2(nominalNet - targetNet) : 0;
      return {
        productId: it.productId,
        productName: it.productName,
        unit: it.unit,
        unitFactor: Number(it.unitFactor || 1),
        quantity: qty,
        unitPrice,
        regularUnitPrice,
        offerDiscount,
        appliedOfferId: it.appliedOfferId || undefined,
        isFreeGift,
        giftSourceOfferId: it.giftSourceOfferId || undefined,
        discount: roundingDiscount,
      };
    });
    const usingCustomItems = !repActor && Array.isArray(safePayload.items) && safePayload.items.length > 0;
    const itemsForInvoice = usingCustomItems ? safePayload.items : mappedOrderItems;
    const orderCartDiscount = usingCustomItems ? 0 : round2(Number(ord.cartOfferDiscount || 0));
    const orderItemDiscounts = usingCustomItems
      ? 0
      : round2(mappedOrderItems.reduce((s, it) => s + Number(it.discount || 0), 0));

    const paidAtInvoice =
      activeAdvanceSum > 0
        ? round2(Math.max(0, Number(safePayload.paidAtInvoice ?? safePayload.paidAmount ?? 0)))
        : undefined;

    let targetRepId = repActor ? repActor.id : (ord.deliveryRepId || ord.representativeId || undefined);
    let targetRepName = repActor ? repActor.name : (ord.deliveryRepName || ord.representativeName || undefined);
    let repChangeAudit = '';
    if (!repActor) {
      const reqRepId =
        safePayload.representativeId !== undefined && safePayload.representativeId !== null
          ? String(safePayload.representativeId).trim()
          : '';
      const reqRepName =
        safePayload.representativeName !== undefined && safePayload.representativeName !== null
          ? String(safePayload.representativeName).trim()
          : '';
      const baseRepId = String(ord.deliveryRepId || ord.representativeId || '').trim();
      const baseRepName = String(ord.deliveryRepName || ord.representativeName || '').trim();
      const isRepOverride =
        (reqRepId !== '' && reqRepId !== baseRepId) ||
        (reqRepId === '' && reqRepName !== '' && reqRepName !== baseRepName);
      if (isRepOverride && actor.role !== 'admin' && !actor.permissions?.canManageReps) {
        throw new AppError(
          403,
          'لا يمكن تغيير أو تعيين المندوب المرتبط بالطلب عند تحويله إلى فاتورة؛ الصلاحية للإدارة أو مسؤول المناديب فقط',
          'FORBIDDEN_ORDER_REP_OVERRIDE'
        );
      }
      if (reqRepId !== '') {
        const repRow = (db.representatives || []).find((r) => r.id === reqRepId);
        if (!repRow) throw new AppError(404, 'المندوب المستهدف غير موجود', 'REPRESENTATIVE_NOT_FOUND');
        targetRepId = repRow.id;
        targetRepName = repRow.name;
      } else if (isRepOverride && reqRepName !== '') {
        const repRow = (db.representatives || []).find((r) => r.name === reqRepName);
        if (!repRow) throw new AppError(404, 'المندوب المستهدف غير موجود', 'REPRESENTATIVE_NOT_FOUND');
        targetRepId = repRow.id;
        targetRepName = repRow.name;
      }
      if (isRepOverride) {
        repChangeAudit = ` — تعديل المندوب من (${baseRepName || baseRepId || 'بدون مندوب'}) إلى (${targetRepName || targetRepId})`;
      }
    }

    const invoice = createInvoiceInsideJsonTx(
      db,
      'sales',
      {
        ...safePayload,
        customerId: ord.customerId,
        customerName: ord.customerName,
        representativeId: targetRepId,
        representativeName: targetRepName,
        cashboxId: repActor || !hasTreasuryPriv ? undefined : safePayload.cashboxId,
        saleChannel: ord.saleChannel || safePayload.saleChannel || 'wholesale',
        offerDiscountTotal: usingCustomItems ? 0 : round2(Number(ord.offerDiscountTotal || 0)),
        cartOfferId: usingCustomItems ? undefined : (ord.cartOfferId || undefined),
        cartOfferDiscount: orderCartDiscount,
        appliedOfferIds: usingCustomItems ? [] : (Array.isArray(ord.appliedOfferIds) ? ord.appliedOfferIds : []),
        appliedOffersSnapshot: usingCustomItems ? [] : (Array.isArray(ord.appliedOffersSnapshot) ? ord.appliedOffersSnapshot : []),
        discountTotal: repActor ? round2(orderCartDiscount + orderItemDiscounts) : safePayload.discountTotal,
        taxTotal: repActor ? 0 : safePayload.taxTotal,
        items: itemsForInvoice,
        appliedAdvanceAmount: activeAdvanceSum,
        paidAtInvoice,
        linkedCustomerOrderId: ord.id,
        linkedRepTransferId: ord.linkedRepTransferId || undefined,
        linkedRepTransferNumber: ord.linkedRepTransferNumber || undefined,
        notes: safePayload.notes || `فاتورة محولة من الطلب رقم ${ord.requestNumber}`,
      },
      actor
    );

    if (ord.linkedRepTransferId) {
      const rit = (db.repItemTransfers || []).find((x) => x.id === ord.linkedRepTransferId);
      if (rit) {
        if (!rit.invoiceId) rit.invoiceId = invoice.id;
        if (!rit.invoiceNumber) rit.invoiceNumber = invoice.invoiceNumber;
        if (!rit.linkedCustomerOrderId) rit.linkedCustomerOrderId = ord.id;
        if (!rit.linkedCustomerOrderNumber) rit.linkedCustomerOrderNumber = ord.requestNumber;
      }
    }

    if (activeAdvanceSum > 0 && invoice.status === 'confirmed') {
      for (const adv of activeAdvances) {
        adv.status = 'applied';
        adv.appliedInvoiceId = invoice.id;
      }
    }

    updateOfferRedemptionsForOrderStatusJsonTx(
      db,
      orderId,
      invoice.status === 'confirmed' ? 'applied' : 'reserved',
      { invoiceId: invoice.id, now }
    );

    const prevStatus = ord.status;
    ord.status = 'invoiced';
    ord.invoiceId = invoice.id;
    ord.invoiceNumber = invoice.invoiceNumber;
    ord.version = Number(ord.version || 1) + 1;
    ord.updatedAt = now;
    ord.statusHistory = ord.statusHistory || [];
    ord.statusHistory.push({
      id: generateServerId('OSH'),
      fromStatus: prevStatus,
      toStatus: 'invoiced',
      changedByName: actor.fullName,
      reason: `تحويل الطلب إلى فاتورة مبيعات رقم ${invoice.invoiceNumber} (${invoice.status === 'draft' ? 'مسودة' : 'معتمدة'})${repChangeAudit}`,
      changedAt: now,
    });
    const payloadOut = { order: ord, invoice };
    saveJsonIdempotency(scopedIdem, payloadOut);
    return { deduplicated: false, ...payloadOut, _repChangeAudit: repChangeAudit };
  }));

  if (!result.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `تحويل الطلب (${result.order.requestNumber}) إلى فاتورة (${result.invoice.invoiceNumber})${result._repChangeAudit || ''}`,
      module: 'طلبات العملاء والمندوبين',
      recordId: orderId,
    });
  }
  const cleanResult = { deduplicated: result.deduplicated, order: result.order, invoice: result.invoice };
  return actor?.role === 'representative'
    ? { ...cleanResult, invoice: sanitizeInvoiceForRepresentative(cleanResult.invoice) }
    : cleanResult;
}

const ORDER_SOURCE_STATUS_ALIASES = {
  '': 'pending',
  new: 'pending',
  pending: 'pending',
  'جديد': 'pending',
  'طلب جديد': 'pending',
  under_review: 'under_review',
  reviewed: 'under_review',
  in_review: 'under_review',
  'قيد المراجعة': 'under_review',
  needs_review: 'needs_review',
  'يحتاج مراجعة': 'needs_review',
  approved: 'approved',
  confirmed: 'approved',
  'معتمد': 'approved',
  'مقبول': 'approved',
  invoiced: 'invoiced',
  'تمت الفوترة': 'invoiced',
  'تم ربطه بفاتورة': 'invoiced',
  preparing: 'preparing',
  ready_for_delivery: 'ready_for_delivery',
  'جاهز للتوصيل': 'ready_for_delivery',
  'تم تجهيز الطلب': 'ready_for_delivery',
  'جاري التجهيز': 'preparing',
  'قيد التجهيز': 'preparing',
  rep_assigned: 'rep_assigned',
  'مُسند لمندوب': 'rep_assigned',
  'مسند لمندوب': 'rep_assigned',
  'تم تعيين المندوب': 'rep_assigned',
  out_for_delivery: 'out_for_delivery',
  'out-for-delivery': 'out_for_delivery',
  'out for delivery': 'out_for_delivery',
  'خرج مع المندوب': 'out_for_delivery',
  'خرج للتوصيل': 'out_for_delivery',
  'خروج للتوصيل': 'out_for_delivery',
  'جاري التوصيل': 'out_for_delivery',
  'في الطريق': 'out_for_delivery',
  delivered: 'delivered',
  'تم التسليم': 'delivered',
  not_collected: 'delivered',
  uncollected: 'delivered',
  'لم يتم التحصيل': 'delivered',
  collected: 'collected',
  partially_collected: 'collected',
  partial_collected: 'collected',
  'تم التحصيل': 'collected',
  'تحصيل جزئي': 'collected',
  closed: 'closed',
  'مغلق': 'closed',
  rejected: 'rejected',
  'مرفوض': 'rejected',
  cancelled: 'cancelled',
  canceled: 'cancelled',
  'ملغي': 'cancelled',
};

const TARGET_STAGE_ALIASES = {
  under_review: { targetStage: 'under_review', isUncollectedMarker: false },
  in_review: { targetStage: 'under_review', isUncollectedMarker: false },
  'قيد المراجعة': { targetStage: 'under_review', isUncollectedMarker: false },
  approved: { targetStage: 'approved', isUncollectedMarker: false },
  'معتمد': { targetStage: 'approved', isUncollectedMarker: false },
  'مقبول': { targetStage: 'approved', isUncollectedMarker: false },
  preparing: { targetStage: 'preparing', isUncollectedMarker: false },
  ready_for_delivery: { targetStage: 'ready_for_delivery', isUncollectedMarker: false },
  'جاهز للتوصيل': { targetStage: 'ready_for_delivery', isUncollectedMarker: false },
  'تم تجهيز الطلب': { targetStage: 'ready_for_delivery', isUncollectedMarker: false },
  'جاري التجهيز': { targetStage: 'preparing', isUncollectedMarker: false },
  'قيد التجهيز': { targetStage: 'preparing', isUncollectedMarker: false },
  'بدء التجهيز': { targetStage: 'preparing', isUncollectedMarker: false },
  rep_assigned: { targetStage: 'rep_assigned', isUncollectedMarker: false },
  'مُسند لمندوب': { targetStage: 'rep_assigned', isUncollectedMarker: false },
  'مسند لمندوب': { targetStage: 'rep_assigned', isUncollectedMarker: false },
  'تم تعيين المندوب': { targetStage: 'rep_assigned', isUncollectedMarker: false },
  out_for_delivery: { targetStage: 'out_for_delivery', isUncollectedMarker: false },
  'out-for-delivery': { targetStage: 'out_for_delivery', isUncollectedMarker: false },
  'out for delivery': { targetStage: 'out_for_delivery', isUncollectedMarker: false },
  'خرج مع المندوب': { targetStage: 'out_for_delivery', isUncollectedMarker: false },
  'خرج للتوصيل': { targetStage: 'out_for_delivery', isUncollectedMarker: false },
  'خروج للتوصيل': { targetStage: 'out_for_delivery', isUncollectedMarker: false },
  'جاري التوصيل': { targetStage: 'out_for_delivery', isUncollectedMarker: false },
  'في الطريق': { targetStage: 'out_for_delivery', isUncollectedMarker: false },
  delivered: { targetStage: 'delivered', isUncollectedMarker: false },
  'تم التسليم': { targetStage: 'delivered', isUncollectedMarker: false },
  collected: { targetStage: 'collected', isUncollectedMarker: false },
  partially_collected: { targetStage: 'collected', isUncollectedMarker: false },
  partial_collected: { targetStage: 'collected', isUncollectedMarker: false },
  partial: { targetStage: 'collected', isUncollectedMarker: false },
  'تم التحصيل': { targetStage: 'collected', isUncollectedMarker: false },
  'تحصيل جزئي': { targetStage: 'collected', isUncollectedMarker: false },
  not_collected: { targetStage: 'delivered', isUncollectedMarker: true },
  uncollected: { targetStage: 'delivered', isUncollectedMarker: true },
  'لم يتم التحصيل': { targetStage: 'delivered', isUncollectedMarker: true },
  closed: { targetStage: 'closed', isUncollectedMarker: false },
  'مغلق': { targetStage: 'closed', isUncollectedMarker: false },
  'إغلاق الطلب': { targetStage: 'closed', isUncollectedMarker: false },
  cancelled: { targetStage: 'cancelled', isUncollectedMarker: false },
  canceled: { targetStage: 'cancelled', isUncollectedMarker: false },
  'ملغي': { targetStage: 'cancelled', isUncollectedMarker: false },
  'إلغاء': { targetStage: 'cancelled', isUncollectedMarker: false },
};

function normalizeStageSourceStatus(rawStatus) {
  const s = String(rawStatus ?? '').trim().toLowerCase();
  return ORDER_SOURCE_STATUS_ALIASES[s] || s;
}

function normalizeTargetStage(rawStage) {
  if (typeof rawStage !== 'string') {
    throw new AppError(400, 'المرحلة المحددة لدورة حياة الطلب غير صالحة', 'INVALID_ORDER_STAGE');
  }
  const clean = rawStage.trim().toLowerCase();
  const mapped = TARGET_STAGE_ALIASES[clean];
  if (!mapped) {
    throw new AppError(400, 'المرحلة المحددة لدورة حياة الطلب غير صالحة', 'INVALID_ORDER_STAGE');
  }
  return mapped;
}

const ORDER_STAGE_TRANSITIONS = {
  pending: new Set(['under_review', 'approved', 'preparing', 'rep_assigned', 'cancelled']),
  under_review: new Set(['approved', 'preparing', 'rep_assigned', 'cancelled']),
  needs_review: new Set(['under_review', 'approved', 'preparing', 'rep_assigned', 'cancelled']),
  reviewed: new Set(['approved', 'preparing', 'rep_assigned', 'cancelled']),
  approved: new Set(['preparing', 'rep_assigned', 'cancelled']),
  // Admin may dispatch an already-assigned, prepared order directly; reps still cannot dispatch.
  rep_assigned: new Set(['preparing', 'out_for_delivery', 'cancelled']),
  invoiced: new Set(['preparing', 'rep_assigned', 'collected']),
  preparing: new Set(['rep_assigned', 'out_for_delivery', 'cancelled']),
  // Legacy ready_for_delivery remains readable for existing records.
  ready_for_delivery: new Set(['out_for_delivery', 'cancelled']),
  delivery_failed: new Set(['out_for_delivery', 'cancelled']),
  out_for_delivery: new Set(['delivered', 'cancelled']),
  delivered: new Set(['collected', 'closed']),
  collected: new Set(['collected', 'closed']),
};

function parseValidatedCollectedAmount(rawValue) {
  if (rawValue === undefined || rawValue === null || rawValue === '') {
    return 0;
  }
  if (typeof rawValue === 'boolean' || typeof rawValue === 'object') {
    throw new AppError(400, 'قيمة مبلغ التحصيل غير صالحة', 'INVALID_AMOUNT');
  }
  const num = Number(rawValue);
  if (!Number.isFinite(num) || num < 0 || num > 1_000_000_000) {
    throw new AppError(400, 'مبلغ التحصيل يجب أن يكون رقماً موجباً أو صفراً ضمن النطاق المسموح', 'INVALID_AMOUNT');
  }
  return round2(num);
}

function parseValidatedPaymentDate(rawDate) {
  if (rawDate === undefined || rawDate === null || rawDate === '') {
    return todayIso();
  }
  if (typeof rawDate !== 'string') {
    throw new AppError(400, 'صيغة تاريخ التحصيل غير صالحة (المطلوب YYYY-MM-DD)', 'INVALID_DATE');
  }
  const clean = rawDate.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate.trim())) {
    throw new AppError(400, 'صيغة تاريخ التحصيل غير صالحة (المطلوب YYYY-MM-DD)', 'INVALID_DATE');
  }
  const parsed = new Date(`${clean}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== clean) {
    throw new AppError(400, 'تاريخ التحصيل المحدد غير صحيح', 'INVALID_DATE');
  }
  return clean;
}

function parseValidatedPaymentMethod(rawMethod) {
  if (rawMethod === undefined || rawMethod === null || rawMethod === '') {
    return 'cash';
  }
  if (typeof rawMethod !== 'string') {
    throw new AppError(400, 'طريقة الدفع غير صالحة', 'INVALID_PAYMENT_METHOD');
  }
  const clean = rawMethod.trim().toLowerCase();
  if (clean === 'cash' || clean === 'نقدي') return 'cash';
  if (clean === 'bank' || clean === 'تحويل بنكي') return 'bank';
  if (clean === 'cheque' || clean === 'شيك') return 'cheque';
  throw new AppError(400, 'طريقة الدفع غير مدعومة (المسموح: cash أو bank أو cheque)', 'INVALID_PAYMENT_METHOD');
}

function parseOptionalStringField(rawValue, code, errorMessage, maxLength = 2000) {
  if (rawValue === undefined || rawValue === null) {
    return '';
  }
  if (typeof rawValue !== 'string') {
    throw new AppError(400, errorMessage, code);
  }
  return rawValue.trim().slice(0, maxLength);
}

export async function advanceOrderStage(orderId, payload = {}, authContext = {}) {
  if (typeof orderId !== 'string' || !orderId.trim() || orderId.trim().length > 64) {
    throw new AppError(400, 'معرف الطلب غير صالح', 'INVALID_ORDER_ID');
  }
  const cleanOrderId = orderId.trim();
  return withOrderLock(cleanOrderId, async () => {
    const actor = authContext?.user;
    if (!actor || !actor.id) {
      throw new AppError(401, 'مطلوب تسجيل الدخول أولاً', 'UNAUTHORIZED');
    }
    if (
      payload !== undefined &&
      payload !== null &&
      (typeof payload !== 'object' || Array.isArray(payload))
    ) {
      throw new AppError(400, 'تنسيق بيانات الطلب غير صالح', 'INVALID_REQUEST_BODY');
    }
    const safePayload = payload && typeof payload === 'object' ? payload : {};
    const rawStageInput = safePayload.stage !== undefined ? safePayload.stage : safePayload.status;
    const { targetStage, isUncollectedMarker } = normalizeTargetStage(rawStageInput);

    const isRep = actor.role === 'representative';
    const rep = isRep ? authContext.representativeProfile || (await getRepresentativeByUserId(actor.id)) : null;
    if (isRep) {
      if (!rep) {
        throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
      }
      if (!['out_for_delivery', 'delivered', 'collected'].includes(targetStage)) {
        throw new AppError(403, 'صلاحية المندوب تقتصر على التوصيل والتسليم والتحصيل فقط', 'FORBIDDEN_STAGE_BY_REP');
      }
    } else if (actor.role !== 'admin' && !actor.permissions?.canManageSales && !actor.permissions?.canManageAccounts && !actor.permissions?.canApprove) {
      throw new AppError(403, 'غير مصرح لك بتحديث مراحل الطلب', 'FORBIDDEN_ORDER_ACCESS');
    }

    const collectedAmount = parseValidatedCollectedAmount(safePayload.collectedAmount);
    if (isUncollectedMarker && collectedAmount > 0) {
      throw new AppError(400, 'لا يمكن تسجيل مبلغ تحصيل موجب مع مرحلة لم يتم التحصيل', 'INVALID_AMOUNT');
    }
    if (
      collectedAmount > 0 &&
      !isRep &&
      actor.role !== 'admin' &&
      !actor.permissions?.canManageSales &&
      !actor.permissions?.canManageAccounts &&
      !actor.permissions?.canManageCashboxes
    ) {
      throw new AppError(403, 'ليس لديك صلاحية تسجيل تحصيلات مالية على الطلبات', 'FORBIDDEN_PAYMENT_COLLECTION');
    }

    const paymentDate = collectedAmount > 0 ? parseValidatedPaymentDate(safePayload.date) : todayIso();
    const paymentMethod = collectedAmount > 0 ? parseValidatedPaymentMethod(safePayload.paymentMethod) : 'cash';
    const cashboxIdInput = parseOptionalStringField(safePayload.cashboxId, 'INVALID_CASHBOX_ID', 'معرّف الخزينة غير صالح', 64);
    const deliveryRepIdInput = parseOptionalStringField(safePayload.deliveryRepId, 'INVALID_REPRESENTATIVE_ID', 'معرّف المندوب غير صالح', 64);
    const linkedTransferRefInput =
      parseOptionalStringField(safePayload.linkedRepTransferId, 'INVALID_TRANSFER_ID', 'معرّف أمر التحويل غير صالح', 64) ||
      parseOptionalStringField(safePayload.linkedRepTransferNumber, 'INVALID_TRANSFER_NUMBER', 'رقم أمر التحويل غير صالح', 64);
    const originDeviceIdInput = parseOptionalStringField(safePayload.originDeviceId, 'INVALID_DEVICE_ID', 'معرّف الجهاز غير صالح', 64);
    const notesRaw =
      safePayload.notes !== undefined
        ? safePayload.notes
        : safePayload.deliveryNotes !== undefined
        ? safePayload.deliveryNotes
        : safePayload.reason;
    const notes = parseOptionalStringField(notesRaw, 'INVALID_NOTES', 'صيغة الملاحظات غير صالحة', 2000);
    const idempotencyKey = parseOptionalStringField(safePayload.idempotencyKey, 'INVALID_IDEMPOTENCY_KEY', 'مفتاح منع التكرار غير صالح', 128);
    const endpoint = `POST /api/orders/${cleanOrderId}/stage`;
    const scopedIdem = idempotencyKey ? buildScopedIdemKey(endpoint, actor, idempotencyKey) : '';
    const actorName = String(actor.fullName || actor.username || '').trim() || 'مستخدم النظام';
    const now = nowIso();

    const stageLabelMap = {
      under_review: 'بدء مراجعة الطلب',
      approved: 'اعتماد الطلب',
      preparing: 'بدء تجهيز الطلب',
      ready_for_delivery: 'تأكيد اكتمال تجهيز الطلب وجاهزيته للتوصيل',
      rep_assigned: 'إسناد الطلب للمندوب',
      out_for_delivery: 'الطلب خرج للتوصيل',
      delivered: isUncollectedMarker ? 'تم التسليم — لم يتم التحصيل' : 'تم تسليم الطلب للعميل',
      collected: collectedAmount > 0 ? `تم تسجيل تحصيل بمبلغ ${collectedAmount}` : 'تم تأكيد مرحلة التحصيل',
      closed: 'تم إغلاق الطلب واستكمال كافة المراحل',
      cancelled: 'تم إلغاء الطلب وفق الصلاحيات',
    };
    if (targetStage === 'cancelled') {
      if (actor.role !== 'admin' && !actor.permissions?.canManageSales) {
        throw new AppError(403, 'ليس لديك صلاحية إلغاء الطلب', 'FORBIDDEN_ORDER_CANCEL');
      }
      if (collectedAmount > 0) {
        throw new AppError(400, 'لا يمكن تسجيل مبلغ تحصيل مع إلغاء الطلب', 'INVALID_AMOUNT');
      }
    }
    const reasonText = notes || stageLabelMap[targetStage] || `تحديث مرحلة الطلب إلى ${targetStage}`;

    if (await isPgMode()) {
      const out = await withTransaction(async (client) => {
        if (scopedIdem) {
          const dup = await findPgIdempotency(client, scopedIdem);
          if (dup?.order) return { ...dup, deduplicated: true };
        }

        const ordRes = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1 FOR UPDATE`, [cleanOrderId]);
        const row = ordRes.rows[0];
        if (!row) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');

        if (isRep) {
          const allowed = row.delivery_rep_id === rep.id || row.representative_id === rep.id || row.user_id === actor.id;
          if (!allowed) throw new AppError(403, 'غير مصرح لك بتحديث حالة أو تحصيل طلب غير مخصص لك', 'FORBIDDEN_ORDER_ACCESS');
          await assertRepCustomerRouteAccessPgTx(client, row.customer_id, rep);
        }
        // Authorization must win over lifecycle conflicts: reps never dispatch, and
        // staff without representative-management permission cannot reassign delivery.
        if (isRep && targetStage === 'out_for_delivery') {
          throw new AppError(403, 'تسجيل خروج الطلب للتوصيل من صلاحيات الإدارة فقط', 'FORBIDDEN_DISPATCH_BY_REP');
        }
        if (!isRep && deliveryRepIdInput) {
          const currentOrderRepId = String(row.delivery_rep_id || row.representative_id || '').trim();
          if (deliveryRepIdInput !== currentOrderRepId && actor.role !== 'admin' && !actor.permissions?.canManageReps) {
            throw new AppError(403, 'لا يمكن تغيير أو تعيين مندوب التوصيل بدون صلاحية الإدارة أو مسؤول المناديب', 'FORBIDDEN_ORDER_REP_OVERRIDE');
          }
        }
        const currentStatus = normalizeStageSourceStatus(row.status);
        if (['rejected', 'cancelled', 'closed'].includes(currentStatus)) {
          throw new AppError(409, `لا يمكن تعديل مرحلة طلب بحالة (${row.status})`, 'INVALID_ORDER_TRANSITION');
        }
        const allowedNext = ORDER_STAGE_TRANSITIONS[currentStatus];
        const allowSameUncollected = isUncollectedMarker && currentStatus === 'delivered';
        const allowRepReassign =
          currentStatus === 'rep_assigned' &&
          targetStage === 'rep_assigned' &&
          (Boolean(deliveryRepIdInput) || Boolean(linkedTransferRefInput));
        if (!allowSameUncollected && !allowRepReassign && (!allowedNext || !allowedNext.has(targetStage))) {
          throw new AppError(
            409,
            `لا يمكن الانتقال مباشرة من مرحلة (${row.status || currentStatus}) إلى (${targetStage})`,
            'INVALID_ORDER_TRANSITION'
          );
        }

        if (isRep && targetStage === 'out_for_delivery') {
          throw new AppError(403, 'تسجيل خروج الطلب للتوصيل من صلاحيات الإدارة فقط', 'FORBIDDEN_DISPATCH_BY_REP');
        }
        if (targetStage === 'cancelled' && (row.invoice_id || currentStatus === 'invoiced')) {
          throw new AppError(
            409,
            'لا يمكن إلغاء طلب مرتبط بفاتورة مبيعات؛ يجب إلغاء الفاتورة أو عمل مرتجع مبيعات',
            'ORDER_ALREADY_INVOICED'
          );
        }
        if (targetStage === 'rep_assigned' && !deliveryRepIdInput && !row.delivery_rep_id && !row.representative_id) {
          throw new AppError(400, 'يرجى تحديد المندوب المسؤول عند الإسناد للمندوب', 'REP_REQUIRED');
        }


        let explicitDeliveryRepRequested = false;
        let resolvedDeliveryRepId = rep?.id || null;
        let resolvedDeliveryRepName = rep?.name || '';
        if (!isRep && deliveryRepIdInput) {
          const currentOrderRepId = String(row.delivery_rep_id || row.representative_id || '').trim();
          if (deliveryRepIdInput !== currentOrderRepId && actor.role !== 'admin' && !actor.permissions?.canManageReps) {
            throw new AppError(
              403,
              'لا يمكن تغيير أو تعيين مندوب التوصيل من خلال تحديث المرحلة بدون صلاحية الإدارة أو مسؤول المناديب',
              'FORBIDDEN_ORDER_REP_OVERRIDE'
            );
          }
          const repRow = (await client.query(`SELECT id, name, status FROM representatives WHERE id = $1 LIMIT 1`, [deliveryRepIdInput])).rows[0];
          if (!repRow) throw new AppError(404, 'المندوب المحدد للتوصيل غير موجود', 'REPRESENTATIVE_NOT_FOUND');
          if (repRow.status && repRow.status !== 'active') throw new AppError(409, 'حساب المندوب غير نشط حالياً', 'REP_INACTIVE');
          resolvedDeliveryRepId = repRow.id;
          resolvedDeliveryRepName = repRow.name;
          explicitDeliveryRepRequested = true;
        }

        const pgExistingLinkId = String(row.linked_rep_transfer_id || '').trim();
        let pgTargetTransfer = null;
        const pgEffectiveRepId = explicitDeliveryRepRequested
          ? resolvedDeliveryRepId
          : (row.delivery_rep_id || resolvedDeliveryRepId || null);
        if (linkedTransferRefInput) {
          const trRes = await client.query(
            `SELECT * FROM rep_item_transfers WHERE id = $1 OR request_number = $1 FOR UPDATE`,
            [linkedTransferRefInput]
          );
          pgTargetTransfer = trRes.rows[0] || null;
          if (!pgTargetTransfer) throw new AppError(404, 'أمر التحويل غير موجود', 'TRANSFER_ORDER_NOT_FOUND');
          if (['rejected', 'cancelled'].includes(pgTargetTransfer.status)) {
            throw new AppError(409, 'لا يمكن ربط الطلب بأمر تحويل مرفوض أو ملغى', 'TRANSFER_CLOSED');
          }
          if (pgEffectiveRepId && pgTargetTransfer.representative_id && pgTargetTransfer.representative_id !== pgEffectiveRepId) {
            throw new AppError(
              409,
              `أمر التحويل (${pgTargetTransfer.request_number}) مخصص للمندوب (${pgTargetTransfer.representative_name || pgTargetTransfer.representative_id}) ولا يتطابق مع المندوب المحدد`,
              'REP_TRANSFER_REP_MISMATCH'
            );
          }
          if (pgTargetTransfer.linked_customer_order_id && pgTargetTransfer.linked_customer_order_id !== cleanOrderId) {
            throw new AppError(
              409,
              `أمر التحويل مربوط بالفعل بطلب عميل آخر (${pgTargetTransfer.linked_customer_order_number || pgTargetTransfer.linked_customer_order_id})`,
              'TRANSFER_ALREADY_LINKED_TO_ORDER'
            );
          }
          if (pgExistingLinkId && pgExistingLinkId !== pgTargetTransfer.id) {
            throw new AppError(
              409,
              `الطلب مربوط بالفعل بأمر تحويل آخر (${row.linked_rep_transfer_number || pgExistingLinkId})`,
              'ORDER_ALREADY_LINKED_TO_TRANSFER'
            );
          }
          if (!explicitDeliveryRepRequested && !row.delivery_rep_id && pgTargetTransfer.representative_id) {
            resolvedDeliveryRepId = pgTargetTransfer.representative_id;
            resolvedDeliveryRepName = pgTargetTransfer.representative_name || '';
            explicitDeliveryRepRequested = true;
          }
        } else if (pgExistingLinkId && explicitDeliveryRepRequested) {
          const existingTr = (await client.query(
            `SELECT id, request_number, representative_id, representative_name FROM rep_item_transfers WHERE id = $1 LIMIT 1`,
            [pgExistingLinkId]
          )).rows[0] || null;
          if (existingTr && existingTr.representative_id && existingTr.representative_id !== resolvedDeliveryRepId) {
            throw new AppError(
              409,
              `الطلب مربوط بأمر التحويل (${existingTr.request_number}) الخاص بالمندوب (${existingTr.representative_name || existingTr.representative_id})؛ لا يمكن إسناده لمندوب آخر دون معالجة الارتباط`,
              'ORDER_REP_TRANSFER_CONFLICT'
            );
          }
        }

        if (targetStage === 'approved') {
          const preItemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [cleanOrderId]);
          await validateSalesAvailabilityPgTx(client, {
            requestedBaseByProd: aggregateRequestedBaseQtyByProduct(
              preItemsRes.rows.map((it) => ({
                productId: it.product_id,
                productName: it.product_name,
                quantity: Number(it.quantity),
                unitFactor: Number(it.unit_factor || 1),
              }))
            ),
            mode: 'order',
            excludeOrderId: cleanOrderId,
          });
        }

        if (targetStage === 'cancelled') {
          await client.query(
            `UPDATE order_advance_payments SET status = 'credited' WHERE order_id = $1 AND status = 'active'`,
            [cleanOrderId]
          );
          await updateOfferRedemptionsForOrderStatusPgTx(client, cleanOrderId, 'cancelled', { now });
        }

        let updatedInvoice = null;
        let advancePayment = null;
        let overpaymentSurplus = 0;
        let customerCreditAdded = 0;

        if (collectedAmount > 0) {
          if (row.invoice_id) {
            const payRes = await addInvoicePaymentPgTx(
              client,
              row.invoice_id,
              {
                amount: collectedAmount,
                cashboxId: cashboxIdInput || undefined,
                paymentMethod,
                date: paymentDate,
                notes: notes || `تحصيل على الطلب رقم ${row.request_number || row.id}`,
              },
              actor,
              idempotencyKey ? `${idempotencyKey}-invpay` : '',
              { skipAuditLog: true }
            );
            updatedInvoice = payRes.invoice;
            overpaymentSurplus = round2(payRes.overpaymentSurplus || 0);
            customerCreditAdded = round2(payRes.customerCreditAdded || 0);
          } else {
            const advRes = await recordOrderAdvancePaymentPgTx(
              client,
              cleanOrderId,
              {
                amount: collectedAmount,
                cashboxId: cashboxIdInput || undefined,
                paymentMethod,
                date: paymentDate,
                notes: reasonText,
                originDeviceId: originDeviceIdInput || undefined,
              },
              actor,
              idempotencyKey ? `${idempotencyKey}-adv` : ''
            );
            advancePayment = advRes?.advancePayment || null;
            overpaymentSurplus = round2(advRes?.overpaymentSurplus || 0);
            customerCreditAdded = round2(advRes?.customerCreditAdded || 0);
          }
        }

        const freshOrd = (await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [cleanOrderId])).rows[0] || row;
        const linkedInvSnap =
          !updatedInvoice && row.invoice_id
            ? (await client.query(`SELECT paid_amount, remaining_amount FROM invoices WHERE id = $1 LIMIT 1`, [row.invoice_id])).rows[0] || null
            : null;
        const nextCollected = updatedInvoice
          ? round2(updatedInvoice.paidAmount)
          : linkedInvSnap
          ? round2(linkedInvSnap.paid_amount || 0)
          : advancePayment
          ? round2(Number(freshOrd.advance_paid_amount || 0))
          : round2(Number(freshOrd.collected_amount || 0) + (row.invoice_id ? 0 : collectedAmount));
        const nextRemaining = updatedInvoice
          ? round2(updatedInvoice.remainingAmount)
          : linkedInvSnap
          ? round2(linkedInvSnap.remaining_amount || 0)
          : Math.max(0, round2(Number(freshOrd.total_amount || 0) - Number(freshOrd.advance_paid_amount || 0)));

        const nextDeliveredAt = targetStage === 'delivered'
          ? (freshOrd.delivered_at || now)
          : (freshOrd.delivered_at || null);
        const nextDeliveryRepId = explicitDeliveryRepRequested
          ? resolvedDeliveryRepId
          : (freshOrd.delivery_rep_id || resolvedDeliveryRepId || null);
        const nextDeliveryRepName = explicitDeliveryRepRequested
          ? resolvedDeliveryRepName
          : (String(freshOrd.delivery_rep_name || '').trim() || resolvedDeliveryRepName || '');
        const nextDeliveryNotes = notes || (isUncollectedMarker ? 'لم يتم التحصيل' : (freshOrd.delivery_notes || ''));
        const nextReviewedBy =
          ['under_review', 'approved'].includes(targetStage)
            ? (freshOrd.reviewed_by || actorName.slice(0, 64))
            : freshOrd.reviewed_by || null;
        const nextReviewedByUserId =
          ['under_review', 'approved'].includes(targetStage)
            ? (freshOrd.reviewed_by_user_id || actor.id)
            : freshOrd.reviewed_by_user_id || null;
        const nextReviewedAt =
          ['under_review', 'approved'].includes(targetStage)
            ? (freshOrd.reviewed_at || now)
            : freshOrd.reviewed_at || null;

        const nextRejectionReason = targetStage === 'cancelled' ? reasonText : (freshOrd.rejection_reason ?? null);
        const nextLinkedTransferId = pgTargetTransfer ? pgTargetTransfer.id : (freshOrd.linked_rep_transfer_id || null);
        const nextLinkedTransferNum = pgTargetTransfer ? pgTargetTransfer.request_number : (freshOrd.linked_rep_transfer_number || null);
        await client.query(
          `UPDATE customer_item_orders
           SET status = $1,
               delivered_at = $2,
               delivery_rep_id = $3,
               delivery_rep_name = $4,
               delivery_notes = $5,
               collected_amount = $6,
               remaining_amount = $7,
               reviewed_by = $8,
               reviewed_by_user_id = $9,
               reviewed_at = $10,
               rejection_reason = $11,
               linked_rep_transfer_id = $12,
               linked_rep_transfer_number = $13,
               version = COALESCE(version, 1) + 1,
               updated_at = $14
           WHERE id = $15`,
          [
            targetStage,
            nextDeliveredAt,
            nextDeliveryRepId,
            nextDeliveryRepName,
            nextDeliveryNotes,
            nextCollected,
            nextRemaining,
            nextReviewedBy,
            nextReviewedByUserId,
            nextReviewedAt,
            nextRejectionReason,
            nextLinkedTransferId,
            nextLinkedTransferNum,
            now,
            cleanOrderId,
          ]
        );
        if (pgTargetTransfer) {
          await client.query(
            `UPDATE rep_item_transfers
             SET linked_customer_order_id = $1,
                 linked_customer_order_number = $2
             WHERE id = $3`,
            [cleanOrderId, freshOrd.request_number, pgTargetTransfer.id]
          );
          if (freshOrd.invoice_id) {
            await client.query(
              `UPDATE invoices
               SET linked_rep_transfer_id = COALESCE(linked_rep_transfer_id, $1),
                   linked_rep_transfer_number = CASE WHEN COALESCE(linked_rep_transfer_number, '') = '' THEN $2 ELSE linked_rep_transfer_number END,
                   updated_at = $3
               WHERE id = $4`,
              [pgTargetTransfer.id, pgTargetTransfer.request_number, now, freshOrd.invoice_id]
            );
            if (!pgTargetTransfer.invoice_id) {
              await client.query(
                `UPDATE rep_item_transfers SET invoice_id = $1, invoice_number = $2 WHERE id = $3`,
                [freshOrd.invoice_id, freshOrd.invoice_number || '', pgTargetTransfer.id]
              );
            }
          }
        }

        const safeFromStatus = row.status ? String(row.status).slice(0, 24) : null;
        await client.query(
          `INSERT INTO order_status_history (id, order_id, from_status, to_status, changed_by_user_id, changed_by_name, reason, changed_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [generateServerId('OSH'), cleanOrderId, safeFromStatus, targetStage, actor.id, actorName, reasonText, now]
        );

        const reqLabel = row.request_number || row.id;
        await recordAuditLog({
          userId: actor.id,
          userName: actorName,
          action: `تحديث مرحلة الطلب (${reqLabel}) من ${row.status || currentStatus} إلى ${targetStage}`,
          module: 'طلبات العملاء والمندوبين',
          recordId: cleanOrderId,
          oldValues: {
            status: row.status || currentStatus,
            collectedAmount: round2(row.collected_amount || 0),
            remainingAmount: round2(row.remaining_amount || 0),
            deliveryRepId: row.delivery_rep_id || null,
          },
          newValues: {
            status: targetStage,
            collectedAmount: nextCollected,
            remainingAmount: nextRemaining,
            deliveryRepId: nextDeliveryRepId,
            updatedAt: now,
          },
          notes: reasonText,
          client,
        });

        const updatedOrd = await client.query(`SELECT * FROM customer_item_orders WHERE id = $1`, [cleanOrderId]);
        if (!updatedOrd.rows[0]) {
          throw new AppError(404, 'الطلب غير موجود بعد التحديث', 'ORDER_NOT_FOUND');
        }
        const itemsRes = await client.query(`SELECT * FROM customer_item_order_items WHERE order_id = $1`, [cleanOrderId]);
        const histRes = await client.query(`SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY changed_at ASC`, [cleanOrderId]);
        const advPayRes = await client.query(`SELECT * FROM order_advance_payments WHERE order_id = $1 ORDER BY created_at ASC`, [cleanOrderId]);
        const invRes = row.invoice_id
          ? await client.query(`SELECT id, invoice_number, grand_total, paid_amount, remaining_amount FROM invoices WHERE id = $1`, [row.invoice_id])
          : { rows: [] };
        const invPayRes = row.invoice_id && invRes.rows[0]
          ? await client.query(`SELECT * FROM invoice_payments WHERE invoice_id = $1 ORDER BY created_at ASC`, [row.invoice_id])
          : { rows: [] };

        const invoiceMap = new Map();
        if (invRes.rows[0]) {
          const invRow = invRes.rows[0];
          invoiceMap.set(invRow.id, {
            id: invRow.id,
            invoiceNumber: invRow.invoice_number,
            grandTotal: Number(invRow.grand_total || 0),
            paidAmount: Number(invRow.paid_amount || 0),
            remainingAmount: Number(invRow.remaining_amount || 0),
            payments: invPayRes.rows.map((p) => ({
              id: p.id,
              invoiceNumber: p.invoice_number,
              amount: Number(p.amount || 0),
              date: isoDateOnly(p.date),
              paymentMethod: p.payment_method,
              cashboxName: p.cashbox_name,
              notes: p.notes || '',
              createdBy: p.created_by,
              createdAt: isoTimestamp(p.created_at),
            })),
          });
        }
        const advPaymentsMap = new Map();
        advPaymentsMap.set(
          cleanOrderId,
          advPayRes.rows.map((a) => ({ ...a, date: isoDateOnly(a.date), createdAt: isoTimestamp(a.created_at) }))
        );
        const enrichedOrder = enrichOrderCollection(
          [mapPgOrderRow(updatedOrd.rows[0], itemsRes.rows, histRes.rows)],
          invoiceMap,
          advPaymentsMap,
          actor
        )[0];

        const payloadOut = {
          order: enrichedOrder,
          invoice: updatedInvoice,
          advancePayment,
          overpaymentSurplus,
          customerCreditAdded,
        };
        if (scopedIdem) {
          await savePgIdempotency(client, scopedIdem, actor, endpoint, payloadOut);
        }
        return { deduplicated: false, ...payloadOut };
      });

      return {
        deduplicated: Boolean(out.deduplicated),
        order: out.order,
        invoice: actor?.role === 'representative' && out.invoice ? sanitizeInvoiceForRepresentative(out.invoice) : out.invoice,
        advancePayment: sanitizeAdvancePaymentForViewer(out.advancePayment, actor),
        overpaymentSurplus: round2(out.overpaymentSurplus || 0),
        customerCreditAdded: round2(out.customerCreditAdded || 0),
      };
    }

    // JSON Ledger mode
    const out = await withJsonTransaction(async (db) => {
      if (scopedIdem) {
        const dup = findJsonIdempotency(scopedIdem);
        if (dup?.order) return { ...dup, deduplicated: true };
      }

      const ordersList = Array.isArray(db.customerItemOrders) ? db.customerItemOrders : (db.customerItemOrders = []);
      const ord = ordersList.find((o) => o && o.id === cleanOrderId);
      if (!ord) throw new AppError(404, 'الطلب غير موجود', 'ORDER_NOT_FOUND');

      if (isRep) {
        const allowed = ord.deliveryRepId === rep.id || ord.representativeId === rep.id || ord.userId === actor.id;
        if (!allowed) throw new AppError(403, 'غير مصرح لك بتحديث حالة أو تحصيل طلب غير مخصص لك', 'FORBIDDEN_ORDER_ACCESS');
        assertRepCustomerRouteAccessJsonTx(db, (db.customers || []).find((customer) => customer.id === ord.customerId), rep);
      }
      // Keep authorization deterministic in the JSON ledger path as well.
      if (isRep && targetStage === 'out_for_delivery') {
        throw new AppError(403, 'تسجيل خروج الطلب للتوصيل من صلاحيات الإدارة فقط', 'FORBIDDEN_DISPATCH_BY_REP');
      }
      if (!isRep && deliveryRepIdInput) {
        const currentOrderRepId = String(ord.deliveryRepId || ord.representativeId || '').trim();
        if (deliveryRepIdInput !== currentOrderRepId && actor.role !== 'admin' && !actor.permissions?.canManageReps) {
          throw new AppError(403, 'لا يمكن تغيير أو تعيين مندوب التوصيل بدون صلاحية الإدارة أو مسؤول المناديب', 'FORBIDDEN_ORDER_REP_OVERRIDE');
        }
      }
      const currentStatus = normalizeStageSourceStatus(ord.status);
      if (['rejected', 'cancelled', 'closed'].includes(currentStatus)) {
        throw new AppError(409, `لا يمكن تعديل مرحلة طلب بحالة (${ord.status})`, 'INVALID_ORDER_TRANSITION');
      }
      const allowedNext = ORDER_STAGE_TRANSITIONS[currentStatus];
      const allowSameUncollected = isUncollectedMarker && currentStatus === 'delivered';
      const allowRepReassign =
        currentStatus === 'rep_assigned' &&
        targetStage === 'rep_assigned' &&
        (Boolean(deliveryRepIdInput) || Boolean(linkedTransferRefInput));
      if (!allowSameUncollected && !allowRepReassign && (!allowedNext || !allowedNext.has(targetStage))) {
        throw new AppError(
          409,
          `لا يمكن الانتقال مباشرة من مرحلة (${ord.status || currentStatus}) إلى (${targetStage})`,
          'INVALID_ORDER_TRANSITION'
        );
      }

      if (isRep && targetStage === 'out_for_delivery') {
      throw new AppError(403, 'تسجيل خروج الطلب للتوصيل من صلاحيات الإدارة فقط', 'FORBIDDEN_DISPATCH_BY_REP');
    }
    if (targetStage === 'cancelled' && (ord.invoiceId || currentStatus === 'invoiced')) {
        throw new AppError(
          409,
          'لا يمكن إلغاء طلب مرتبط بفاتورة مبيعات؛ يجب إلغاء الفاتورة أو عمل مرتجع مبيعات',
          'ORDER_ALREADY_INVOICED'
        );
      }
      if (targetStage === 'rep_assigned' && !deliveryRepIdInput && !ord.deliveryRepId && !ord.representativeId) {
        throw new AppError(400, 'يرجى تحديد المندوب المسؤول عند الإسناد للمندوب', 'REP_REQUIRED');
      }


      let explicitDeliveryRepRequested = false;
      let resolvedDeliveryRepId = rep?.id || null;
      let resolvedDeliveryRepName = rep?.name || '';
      if (!isRep && deliveryRepIdInput) {
        const currentOrderRepId = String(ord.deliveryRepId || ord.representativeId || '').trim();
        if (deliveryRepIdInput !== currentOrderRepId && actor.role !== 'admin' && !actor.permissions?.canManageReps) {
          throw new AppError(
            403,
            'لا يمكن تغيير أو تعيين مندوب التوصيل من خلال تحديث المرحلة بدون صلاحية الإدارة أو مسؤول المناديب',
            'FORBIDDEN_ORDER_REP_OVERRIDE'
          );
        }
        const repRow = (db.representatives || []).find((r) => r.id === deliveryRepIdInput);
        if (!repRow) throw new AppError(404, 'المندوب المحدد للتوصيل غير موجود', 'REPRESENTATIVE_NOT_FOUND');
        if (repRow.status && repRow.status !== 'active') throw new AppError(409, 'حساب المندوب غير نشط حالياً', 'REP_INACTIVE');
        resolvedDeliveryRepId = repRow.id;
        resolvedDeliveryRepName = repRow.name;
        explicitDeliveryRepRequested = true;
      }

      const jsonTransfersList = Array.isArray(db.repItemTransfers) ? db.repItemTransfers : [];
      const jsonExistingLinkId = String(ord.linkedRepTransferId || '').trim();
      let jsonTargetTransfer = null;
      const jsonEffectiveRepId = explicitDeliveryRepRequested
        ? resolvedDeliveryRepId
        : (ord.deliveryRepId || resolvedDeliveryRepId || null);
      if (linkedTransferRefInput) {
        jsonTargetTransfer = jsonTransfersList.find((r) => r.id === linkedTransferRefInput || r.requestNumber === linkedTransferRefInput) || null;
        if (!jsonTargetTransfer) throw new AppError(404, 'أمر التحويل غير موجود', 'TRANSFER_ORDER_NOT_FOUND');
        if (['rejected', 'cancelled'].includes(jsonTargetTransfer.status)) {
          throw new AppError(409, 'لا يمكن ربط الطلب بأمر تحويل مرفوض أو ملغى', 'TRANSFER_CLOSED');
        }
        if (jsonEffectiveRepId && jsonTargetTransfer.representativeId && jsonTargetTransfer.representativeId !== jsonEffectiveRepId) {
          throw new AppError(
            409,
            `أمر التحويل (${jsonTargetTransfer.requestNumber}) مخصص للمندوب (${jsonTargetTransfer.representativeName || jsonTargetTransfer.representativeId}) ولا يتطابق مع المندوب المحدد`,
            'REP_TRANSFER_REP_MISMATCH'
          );
        }
        if (jsonTargetTransfer.linkedCustomerOrderId && jsonTargetTransfer.linkedCustomerOrderId !== cleanOrderId) {
          throw new AppError(
            409,
            `أمر التحويل مربوط بالفعل بطلب عميل آخر (${jsonTargetTransfer.linkedCustomerOrderNumber || jsonTargetTransfer.linkedCustomerOrderId})`,
            'TRANSFER_ALREADY_LINKED_TO_ORDER'
          );
        }
        if (jsonExistingLinkId && jsonExistingLinkId !== jsonTargetTransfer.id) {
          throw new AppError(
            409,
            `الطلب مربوط بالفعل بأمر تحويل آخر (${ord.linkedRepTransferNumber || jsonExistingLinkId})`,
            'ORDER_ALREADY_LINKED_TO_TRANSFER'
          );
        }
        if (!explicitDeliveryRepRequested && !ord.deliveryRepId && jsonTargetTransfer.representativeId) {
          resolvedDeliveryRepId = jsonTargetTransfer.representativeId;
          resolvedDeliveryRepName = jsonTargetTransfer.representativeName || '';
          explicitDeliveryRepRequested = true;
        }
      } else if (jsonExistingLinkId && explicitDeliveryRepRequested) {
        const existingTr = jsonTransfersList.find((r) => r.id === jsonExistingLinkId) || null;
        if (existingTr && existingTr.representativeId && existingTr.representativeId !== resolvedDeliveryRepId) {
          throw new AppError(
            409,
            `الطلب مربوط بأمر التحويل (${existingTr.requestNumber}) الخاص بالمندوب (${existingTr.representativeName || existingTr.representativeId})؛ لا يمكن إسناده لمندوب آخر دون معالجة الارتباط`,
            'ORDER_REP_TRANSFER_CONFLICT'
          );
        }
      }

      if (targetStage === 'approved') {
        validateSalesAvailabilityJsonTx(db, {
          requestedBaseByProd: aggregateRequestedBaseQtyByProduct(ord.items || []),
          mode: 'order',
          excludeOrderId: cleanOrderId,
        });
      }

      if (targetStage === 'cancelled') {
        for (const adv of db.orderAdvancePayments || []) {
          if (adv.orderId === cleanOrderId && adv.status === 'active') {
            adv.status = 'credited';
          }
        }
        ord.rejectionReason = reasonText;
        updateOfferRedemptionsForOrderStatusJsonTx(db, cleanOrderId, 'cancelled', { now });
      }

      const oldSnapshot = {
        status: ord.status || currentStatus,
        collectedAmount: round2(ord.collectedAmount || 0),
        remainingAmount: round2(ord.remainingAmount || 0),
        deliveryRepId: ord.deliveryRepId || null,
      };

      let updatedInvoice = null;
      let advancePayment = null;
      let overpaymentSurplus = 0;
      let customerCreditAdded = 0;

      if (collectedAmount > 0) {
        if (ord.invoiceId) {
          const payRes = addInvoicePaymentJsonTx(
            db,
            ord.invoiceId,
            {
              amount: collectedAmount,
              cashboxId: cashboxIdInput || undefined,
              paymentMethod,
              date: paymentDate,
              notes: notes || `تحصيل على الطلب رقم ${ord.requestNumber || ord.id}`,
            },
            actor,
            idempotencyKey ? `${idempotencyKey}-invpay` : ''
          );
          updatedInvoice = payRes.invoice;
          overpaymentSurplus = round2(payRes.overpaymentSurplus || 0);
          customerCreditAdded = round2(payRes.customerCreditAdded || 0);
        } else {
          const advRes = recordOrderAdvancePaymentJsonTx(
            db,
            cleanOrderId,
            {
              amount: collectedAmount,
              cashboxId: cashboxIdInput || undefined,
              paymentMethod,
              date: paymentDate,
              notes: reasonText,
              originDeviceId: originDeviceIdInput || undefined,
            },
            actor,
            idempotencyKey ? `${idempotencyKey}-adv` : ''
          );
          advancePayment = advRes?.advancePayment || null;
          overpaymentSurplus = round2(advRes?.overpaymentSurplus || 0);
          customerCreditAdded = round2(advRes?.customerCreditAdded || 0);
        }
      }

      const prevStatus = ord.status || currentStatus;
      ord.status = targetStage;
      if (!Array.isArray(ord.items)) ord.items = [];
      if (targetStage === 'delivered' && !ord.deliveredAt) ord.deliveredAt = now;
      if (['under_review', 'approved'].includes(targetStage)) {
        if (!ord.reviewedBy) ord.reviewedBy = actorName;
        if (!ord.reviewedAt) ord.reviewedAt = now;
      }
      if (explicitDeliveryRepRequested) {
        ord.deliveryRepId = resolvedDeliveryRepId;
        ord.deliveryRepName = resolvedDeliveryRepName;
      } else if (!ord.deliveryRepId && resolvedDeliveryRepId) {
        ord.deliveryRepId = resolvedDeliveryRepId;
        ord.deliveryRepName = resolvedDeliveryRepName;
      }
      if (jsonTargetTransfer) {
        ord.linkedRepTransferId = jsonTargetTransfer.id;
        ord.linkedRepTransferNumber = jsonTargetTransfer.requestNumber;
        jsonTargetTransfer.linkedCustomerOrderId = ord.id;
        jsonTargetTransfer.linkedCustomerOrderNumber = ord.requestNumber;
        if (ord.invoiceId) {
          const inv = (db.invoices || []).find((i) => i.id === ord.invoiceId);
          if (inv) {
            if (!inv.linkedRepTransferId) inv.linkedRepTransferId = jsonTargetTransfer.id;
            if (!inv.linkedRepTransferNumber) inv.linkedRepTransferNumber = jsonTargetTransfer.requestNumber;
            inv.updatedAt = now;
          }
          if (!jsonTargetTransfer.invoiceId) {
            jsonTargetTransfer.invoiceId = ord.invoiceId;
            jsonTargetTransfer.invoiceNumber = ord.invoiceNumber || inv?.invoiceNumber || '';
          }
        }
      }
      if (notes) ord.deliveryNotes = notes;
      else if (isUncollectedMarker && !ord.deliveryNotes) ord.deliveryNotes = 'لم يتم التحصيل';

      const linkedInvSnap = !updatedInvoice && ord.invoiceId
        ? (db.invoices || []).find((inv) => inv.id === ord.invoiceId) || null
        : null;
      if (updatedInvoice) {
        ord.collectedAmount = round2(updatedInvoice.paidAmount);
        ord.remainingAmount = round2(updatedInvoice.remainingAmount);
      } else if (linkedInvSnap) {
        ord.collectedAmount = round2(linkedInvSnap.paidAmount || 0);
        ord.remainingAmount = round2(linkedInvSnap.remainingAmount ?? Math.max(0, Number(linkedInvSnap.grandTotal || 0) - Number(linkedInvSnap.paidAmount || 0)));
      } else {
        ord.collectedAmount = advancePayment
          ? round2(Number(ord.advancePaidAmount || 0))
          : round2(Number(ord.collectedAmount || 0) + collectedAmount);
        ord.remainingAmount = Math.max(0, round2(Number(ord.totalAmount || 0) - Number(ord.advancePaidAmount || 0)));
      }
      ord.version = Number(ord.version || 1) + 1;
      ord.updatedAt = now;
      ord.statusHistory = Array.isArray(ord.statusHistory) ? ord.statusHistory : [];
      ord.statusHistory.push({
        id: generateServerId('OSH'),
        fromStatus: prevStatus,
        toStatus: targetStage,
        changedByName: actorName,
        reason: reasonText,
        changedAt: now,
      });

      const invoiceMap = new Map((db.invoices || []).map((inv) => [inv.id, inv]));
      const advPaymentsMap = new Map();
      advPaymentsMap.set(
        cleanOrderId,
        (db.orderAdvancePayments || []).filter((a) => a.orderId === cleanOrderId)
      );
      const enrichedOrder = enrichOrderCollection([ord], invoiceMap, advPaymentsMap, actor)[0];

      const payloadOut = {
        order: enrichedOrder,
        invoice: updatedInvoice,
        advancePayment,
        overpaymentSurplus,
        customerCreditAdded,
      };
      return { deduplicated: false, oldSnapshot, ...payloadOut };
    });

    if (!out.deduplicated) {
      if (scopedIdem) {
        saveJsonIdempotency(scopedIdem, {
          order: out.order,
          invoice: out.invoice,
          advancePayment: out.advancePayment,
          overpaymentSurplus: out.overpaymentSurplus,
          customerCreditAdded: out.customerCreditAdded,
        });
      }
      await recordAuditLog({
        userId: actor.id,
        userName: actorName,
        action: `تحديث مرحلة الطلب (${out.order.requestNumber || cleanOrderId}) من ${out.oldSnapshot?.status || ''} إلى ${targetStage}`,
        module: 'طلبات العملاء والمندوبين',
        recordId: cleanOrderId,
        oldValues: out.oldSnapshot || null,
        newValues: {
          status: targetStage,
          collectedAmount: round2(out.order.collectedAmount || 0),
          remainingAmount: round2(out.order.remainingAmount || 0),
          deliveryRepId: out.order.deliveryRepId || null,
          updatedAt: now,
        },
        notes: reasonText,
      });
    }

    return {
      deduplicated: Boolean(out.deduplicated),
      order: out.order,
      invoice: actor?.role === 'representative' && out.invoice ? sanitizeInvoiceForRepresentative(out.invoice) : out.invoice,
      advancePayment: sanitizeAdvancePaymentForViewer(out.advancePayment, actor),
      overpaymentSurplus: round2(out.overpaymentSurplus || 0),
      customerCreditAdded: round2(out.customerCreditAdded || 0),
    };
  });
}

