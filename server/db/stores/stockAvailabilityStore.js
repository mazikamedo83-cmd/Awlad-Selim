import { getPool, withTransaction } from '../postgres.js';
import { readJsonDatabase, withJsonTransaction, nextJsonSequence } from '../jsonLedger.js';
import { generateServerId } from '../../utils/crypto.js';
import {
  AppError,
  nowIso,
  round2,
  round3,
  computeProductSellableQty,
  isRepVanWarehouse,
  buildPgInPredicate,
} from '../../utils/errors.js';
import { isPgMode, isoTimestamp, mapPgProductRow } from './mode.js';
import { recordAuditLog } from './authStore.js';
import { broadcastRealtimeEvent } from '../../realtime/hub.js';

export const VALID_AVAILABILITY_REQUEST_STATUSES = new Set([
  'new',
  'waiting_restock',
  'back_in_stock',
  'reviewed',
  'customer_notified',
  'closed',
  'cancelled',
]);

export const OPEN_AVAILABILITY_STATUSES = new Set(['new', 'waiting_restock']);

export function emitBackInStockEvents(transitionResult, actor = null) {
  if (!transitionResult) return;
  const updatedRequests = Array.isArray(transitionResult.updatedRequests) ? transitionResult.updatedRequests : [];
  const createdNotifications = Array.isArray(transitionResult.createdNotifications)
    ? transitionResult.createdNotifications
    : [];

  if (createdNotifications.length > 0) {
    broadcastRealtimeEvent({
      type: 'data_changed',
      entity: 'admin_notifications',
      method: 'POST',
      path: '/api/admin/notifications',
      actorUserId: String(actor?.id || ''),
    });
  }

  if (updatedRequests.length > 0) {
    const customerIds = Array.from(new Set(updatedRequests.map((r) => r.customerId).filter(Boolean)));
    broadcastRealtimeEvent({
      type: 'data_changed',
      entity: 'availability_requests',
      method: 'PATCH',
      path: '/api/storefront/availability-requests',
      actorUserId: String(actor?.id || ''),
    });
    for (const cid of customerIds) {
      broadcastRealtimeEvent({
        type: 'data_changed',
        entity: 'availability_requests',
        method: 'PATCH',
        path: '/api/storefront/availability-requests',
        actorUserId: String(actor?.id || ''),
        targetCustomerId: cid,
      });
    }
  }
}

export function mapPgAvailabilityRequestRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    requestNumber: r.request_number,
    customerId: r.customer_id,
    customerName: r.customer_name || '',
    customerPhone: r.customer_phone || '',
    userId: r.user_id || undefined,
    productId: r.product_id,
    productCode: r.product_code || '',
    productName: r.product_name || '',
    productUnit: r.product_unit || '',
    requestedQty: Number(r.requested_qty || 1),
    notes: r.notes || '',
    stockAtRequest: Number(r.stock_at_request || 0),
    minStockAtRequest: Number(r.min_stock_at_request || 0),
    status: r.status || 'new',
    statusHistory: Array.isArray(r.status_history) ? r.status_history : [],
    becameAvailableAt: r.became_available_at ? isoTimestamp(r.became_available_at) : undefined,
    reviewedByUserId: r.reviewed_by_user_id || undefined,
    reviewedByName: r.reviewed_by_name || undefined,
    reviewedAt: r.reviewed_at ? isoTimestamp(r.reviewed_at) : undefined,
    notifiedCustomerAt: r.notified_customer_at ? isoTimestamp(r.notified_customer_at) : undefined,
    closedAt: r.closed_at ? isoTimestamp(r.closed_at) : undefined,
    idempotencyKey: r.idempotency_key || undefined,
    originDeviceId: r.origin_device_id || undefined,
    createdAt: isoTimestamp(r.created_at),
    updatedAt: r.updated_at ? isoTimestamp(r.updated_at) : isoTimestamp(r.created_at),
  };
}

export function mapPgAdminNotificationRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    type: r.type || 'product_back_in_stock',
    title: r.title || '',
    message: r.message || '',
    entityType: r.entity_type || undefined,
    entityId: r.entity_id || undefined,
    dedupKey: r.dedup_key || undefined,
    metadata: r.metadata && typeof r.metadata === 'object' ? r.metadata : {},
    isRead: Boolean(r.is_read),
    readByUserId: r.read_by_user_id || undefined,
    readAt: r.read_at ? isoTimestamp(r.read_at) : undefined,
    createdAt: isoTimestamp(r.created_at),
    updatedAt: r.updated_at ? isoTimestamp(r.updated_at) : isoTimestamp(r.created_at),
  };
}

function enrichAvailabilityRequestWithProduct(reqItem, product, warehouses) {
  if (!reqItem) return reqItem;
  if (!product) {
    return {
      ...reqItem,
      currentSellableQty: 0,
      currentMinStockLevel: Number(reqItem.minStockAtRequest || 0),
      isCurrentlyAvailable: false,
    };
  }
  const sellableQty = computeProductSellableQty(product, warehouses);
  const minStockLevel = Number(product.minStockLevel || 0);
  return {
    ...reqItem,
    currentSellableQty: sellableQty,
    currentMinStockLevel: minStockLevel,
    isCurrentlyAvailable: sellableQty > minStockLevel,
  };
}

function buildProductSummaries(enrichedRequests, productsMap, warehouses) {
  const grouped = new Map();
  for (const r of enrichedRequests) {
    const pid = r.productId;
    if (!grouped.has(pid)) {
      const p = productsMap.get(pid);
      const currentSellableQty = p ? computeProductSellableQty(p, warehouses) : 0;
      const minStockLevel = p ? Number(p.minStockLevel || 0) : Number(r.minStockAtRequest || 0);
      grouped.set(pid, {
        productId: pid,
        productCode: p?.code || r.productCode || '',
        productName: p?.name || r.productName || '',
        productUnit: p?.baseUnit || r.productUnit || '',
        currentSellableQty,
        minStockLevel,
        isCurrentlyAvailable: currentSellableQty > minStockLevel,
        waitingCustomersSet: new Set(),
        openRequestsCount: 0,
        backInStockCount: 0,
        totalRequestedQty: 0,
        latestRequestAt: r.createdAt,
      });
    }
    const bucket = grouped.get(pid);
    if (!['closed', 'cancelled'].includes(r.status)) {
      bucket.waitingCustomersSet.add(r.customerId);
      bucket.openRequestsCount += 1;
      bucket.totalRequestedQty = round3(bucket.totalRequestedQty + Number(r.requestedQty || 1));
    }
    if (r.status === 'back_in_stock') {
      bucket.backInStockCount += 1;
    }
    if (!bucket.latestRequestAt || r.createdAt > bucket.latestRequestAt) {
      bucket.latestRequestAt = r.createdAt;
    }
  }

  return Array.from(grouped.values())
    .map(({ waitingCustomersSet, ...rest }) => ({
      ...rest,
      waitingCustomersCount: waitingCustomersSet.size,
    }))
    .sort((a, b) => {
      if (b.backInStockCount !== a.backInStockCount) return b.backInStockCount - a.backInStockCount;
      if (b.waitingCustomersCount !== a.waitingCustomersCount) return b.waitingCustomersCount - a.waitingCustomersCount;
      return String(b.latestRequestAt || '').localeCompare(String(a.latestRequestAt || ''));
    });
}

function canStaffViewAvailabilityRequests(actor) {
  if (!actor) return false;
  if (actor.role === 'admin' || actor.role === 'manager') return true;
  if (actor.role === 'customer' || actor.role === 'representative') return false;
  const p = actor.permissions || {};
  return Boolean(
    p.canManageInventory ||
      p.canManageSales ||
      p.canManagePurchases ||
      p.canViewReports ||
      p.canManageMarketing ||
      p.canApprove
  );
}

/**
 * Evaluate all affected productIds inside an active PostgreSQL transaction.
 * If any product now has sellableQty > minStockLevel AND open requests ('new' | 'waiting_restock'),
 * transitions those open requests to 'back_in_stock' and inserts ONE deduplicated admin_notification.
 */
export async function evaluateBackInStockTransitionsPgTx(
  client,
  { productIds = [], triggerSource = 'stock_increase', triggerDocId = '', triggerDocNumber = '', actor = null } = {}
) {
  const cleanIds = Array.from(new Set((Array.isArray(productIds) ? productIds : []).filter(Boolean)));
  if (cleanIds.length === 0) {
    return { updatedRequests: [], createdNotifications: [] };
  }

  const whRes = await client.query(`SELECT * FROM warehouses`);
  const warehouses = whRes.rows.map((w) => ({
    id: w.id,
    name: w.name,
    code: w.code,
    location: w.location || '',
    status: w.status || 'active',
  }));

  const prodParams = [];
  const prodWhereSql = buildPgInPredicate('id', cleanIds, prodParams);
  const prodRes = await client.query(`SELECT * FROM products WHERE ${prodWhereSql}`, prodParams);
  if (prodRes.rows.length === 0) {
    return { updatedRequests: [], createdNotifications: [] };
  }

  const reqParams = [];
  const reqWhereSql = buildPgInPredicate('product_id', cleanIds, reqParams);
  const openReqRes = await client.query(
    `SELECT * FROM stock_availability_requests
     WHERE ${reqWhereSql}
       AND status IN ('new', 'waiting_restock')
     ORDER BY created_at ASC`,
    reqParams
  );
  if (openReqRes.rows.length === 0) {
    return { updatedRequests: [], createdNotifications: [] };
  }

  const brandIds = Array.from(new Set(prodRes.rows.map((p) => p.brand_id).filter(Boolean)));
  const brandNameById = new Map();
  if (brandIds.length > 0) {
    const bParams = [];
    const bPred = buildPgInPredicate('id', brandIds, bParams);
    const bRes = await client.query(`SELECT id, name FROM marketing_brands WHERE ${bPred}`, bParams);
    for (const b of bRes.rows) {
      brandNameById.set(b.id, b.name || '');
    }
  }

  const sectionByProductId = new Map();
  {
    const secParams = [];
    const secPred = buildPgInPredicate('mcp.product_id', cleanIds, secParams);
    const secRes = await client.query(
      `SELECT mcp.product_id, mc.name AS section_name
       FROM marketing_collection_products mcp
       JOIN marketing_collections mc ON mc.id = mcp.collection_id
       WHERE ${secPred}
       ORDER BY mcp.sort_order ASC, mcp.created_at ASC`,
      secParams
    );
    for (const s of secRes.rows) {
      if (!sectionByProductId.has(s.product_id) && s.section_name) {
        sectionByProductId.set(s.product_id, s.section_name);
      }
    }
  }

  const reqCustIds = Array.from(new Set(openReqRes.rows.map((r) => r.customer_id).filter(Boolean)));
  const customerById = new Map();
  if (reqCustIds.length > 0) {
    const cParams = [];
    const cPred = buildPgInPredicate('id', reqCustIds, cParams);
    const cRes = await client.query(
      `SELECT id, code, name, phone, shop_name FROM customers WHERE ${cPred}`,
      cParams
    );
    for (const c of cRes.rows) {
      customerById.set(c.id, c);
    }
  }

  const reqsByProduct = new Map();
  for (const row of openReqRes.rows) {
    if (!reqsByProduct.has(row.product_id)) reqsByProduct.set(row.product_id, []);
    reqsByProduct.get(row.product_id).push(row);
  }

  const now = nowIso();
  const updatedRequests = [];
  const createdNotifications = [];

  for (const prodRow of prodRes.rows) {
    const product = mapPgProductRow(prodRow, []);
    if (!product || product.status !== 'active') continue;
    const sellableQty = computeProductSellableQty(product, warehouses);
    const minStock = Number(product.minStockLevel || 0);
    if (!(sellableQty > minStock)) continue;

    const waitingRows = reqsByProduct.get(product.id) || [];
    if (waitingRows.length === 0) continue;

    const transitionedRows = [];
    const transitionedIds = [];

    for (const reqRow of waitingRows) {
      const currentHistory = Array.isArray(reqRow.status_history) ? reqRow.status_history : [];
      const nextHistory = [
        ...currentHistory,
        {
          status: 'back_in_stock',
          byUserId: actor?.id || undefined,
          byName: actor?.fullName || 'النظام الآلي للمخزون',
          notes: `توفر الصنف بالمخزون المتاح (${sellableQty} ${product.baseUnit || ''})${
            triggerDocNumber ? ` - مستند ${triggerDocNumber}` : ''
          }`.trim(),
          at: now,
        },
      ];

      const updRes = await client.query(
        `UPDATE stock_availability_requests
         SET status = 'back_in_stock',
             status_history = $1::jsonb,
             became_available_at = COALESCE(became_available_at, $2::timestamptz),
             updated_at = $2::timestamptz
         WHERE id = $3 AND status IN ('new', 'waiting_restock')
         RETURNING *`,
        [JSON.stringify(nextHistory), now, reqRow.id]
      );
      if (updRes.rows[0]) {
        const mapped = mapPgAvailabilityRequestRow(updRes.rows[0]);
        updatedRequests.push(mapped);
        transitionedRows.push(mapped);
        transitionedIds.push(mapped.id);
      }
    }

    if (transitionedIds.length === 0) continue;

    // Fetch ALL open/waiting back_in_stock requests for this product so totalRequestedQty reflects total demand across all customers
    const allOpenProdRes = await client.query(
      `SELECT * FROM stock_availability_requests
       WHERE product_id = $1 AND status IN ('new', 'waiting_restock', 'back_in_stock')
       ORDER BY created_at ASC`,
      [product.id]
    );
    const allOpenRows = allOpenProdRes.rows.map(mapPgAvailabilityRequestRow);
    const missingCustIds = Array.from(
      new Set(allOpenRows.map((r) => r.customerId).filter((cid) => cid && !customerById.has(cid)))
    );
    if (missingCustIds.length > 0) {
      const mcParams = [];
      const mcPred = buildPgInPredicate('id', missingCustIds, mcParams);
      const mcRes = await client.query(
        `SELECT id, code, name, phone, shop_name FROM customers WHERE ${mcPred}`,
        mcParams
      );
      for (const c of mcRes.rows) {
        customerById.set(c.id, c);
      }
    }

    const totalRequestedQty = round3(
      allOpenRows.reduce((sum, r) => sum + Number(r.requestedQty || 1), 0)
    );
    const requestDetails = (allOpenRows.length > 0 ? allOpenRows : transitionedRows).map((r) => {
      const cust = customerById.get(r.customerId);
      const resolvedPhone = r.customerPhone || cust?.phone || '';
      const resolvedName = r.customerName || cust?.name || '';
      return {
        requestId: r.id,
        requestNumber: r.requestNumber,
        customerId: r.customerId,
        customerName: resolvedName,
        customerPhone: resolvedPhone,
        customerCode: cust?.code || '',
        requestedQty: round3(Number(r.requestedQty || 1)),
        requestDate: r.createdAt,
        status: 'في انتظار معالجة المسؤول',
        rawStatus: r.status,
      };
    });

    const primaryDetail =
      requestDetails.find((d) => transitionedIds.includes(d.requestId)) || requestDetails[0];
    const customerNames = Array.from(
      new Set(requestDetails.map((d) => d.customerName).filter(Boolean))
    );
    const resolvedBrand =
      String(product.brand || '').trim() ||
      (product.brandId ? String(brandNameById.get(product.brandId) || '').trim() : '');
    const resolvedSection =
      String(sectionByProductId.get(product.id) || '').trim() ||
      String(product.category || product.groupName || '').trim();
    const resolvedCategory = String(product.category || resolvedSection || '').trim();

    const dedupSeed = triggerDocId
      ? `doc:${triggerDocId}`
      : `reqs:${transitionedIds.slice().sort().join(',').slice(0, 60)}`;
    const dedupKey = `back_in_stock:${product.id}:${dedupSeed}`;

    const existingNotifRes = await client.query(
      `SELECT id FROM admin_notifications WHERE dedup_key = $1 LIMIT 1`,
      [dedupKey]
    );
    if (existingNotifRes.rows.length > 0) continue;

    const notifId = generateServerId('NTF');
    const unitLabel = product.baseUnit || 'وحدة';
    const requestStatusText = 'في انتظار معالجة المسؤول';
    const title = `المنتج أصبح متوفرًا في المخزن: ${product.name}`;
    const customerSummaryLine =
      requestDetails.length === 1
        ? `العميل: ${primaryDetail?.customerName || 'عميل'}${primaryDetail?.customerPhone ? ` (${primaryDetail.customerPhone})` : ''}`
        : `العملاء (${customerNames.length}): ${requestDetails
            .map((d) => `${d.customerName} (${d.requestedQty})`)
            .join('، ')}`;
    const message = [
      `المنتج أصبح متوفرًا في المخزن`,
      `الصنف: ${product.name}${resolvedBrand ? ` · الشركة: ${resolvedBrand}` : ''}${resolvedCategory ? ` · القسم: ${resolvedCategory}` : ''}`,
      customerSummaryLine,
      `الكمية المطلوبة من العميل: ${primaryDetail?.requestedQty ?? totalRequestedQty} ${unitLabel}`,
      `إجمالي طلبات العملاء لهذا الصنف: ${totalRequestedQty} ${unitLabel}`,
      `المتاح حاليًا: ${sellableQty} ${unitLabel}`,
      `الحالة: ${requestStatusText}`,
    ].join('\n');

    const metadata = {
      productId: product.id,
      productName: product.name,
      productCode: product.code || '',
      productUnit: unitLabel,
      brand: resolvedBrand,
      category: resolvedCategory,
      section: resolvedSection,
      customerId: primaryDetail?.customerId || '',
      customerName: primaryDetail?.customerName || customerNames[0] || '',
      customerPhone: primaryDetail?.customerPhone || '',
      customerCode: primaryDetail?.customerCode || '',
      requestedQty: Number(primaryDetail?.requestedQty ?? totalRequestedQty),
      totalRequestedQty,
      availableQty: sellableQty,
      minStockLevel: minStock,
      requestDate: primaryDetail?.requestDate || now,
      requestStatus: requestStatusText,
      waitingCount: customerNames.length || requestDetails.length,
      requestsCount: requestDetails.length,
      requestIds: requestDetails.map((d) => d.requestId),
      transitionedRequestIds: transitionedIds,
      customerNames,
      requests: requestDetails,
      triggerSource,
      triggerDocId: triggerDocId || undefined,
      triggerDocNumber: triggerDocNumber || undefined,
    };

    const insNotifRes = await client.query(
      `INSERT INTO admin_notifications (
         id, type, title, message, entity_type, entity_id, dedup_key, metadata, is_read, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, FALSE, $9::timestamptz, $9::timestamptz)
       RETURNING *`,
      [
        notifId,
        'product_back_in_stock',
        title,
        message,
        'stock_availability_request',
        product.id,
        dedupKey,
        JSON.stringify(metadata),
        now,
      ]
    );
    if (insNotifRes.rows[0]) {
      createdNotifications.push(mapPgAdminNotificationRow(insNotifRes.rows[0]));
    }
  }

  return { updatedRequests, createdNotifications };
}

/**
 * JSON Ledger parity helper for automatic back-in-stock detection inside withJsonTransaction.
 */
export function evaluateBackInStockTransitionsJsonTx(
  db,
  { productIds = [], triggerSource = 'stock_increase', triggerDocId = '', triggerDocNumber = '', actor = null } = {}
) {
  const cleanIds = Array.from(new Set((Array.isArray(productIds) ? productIds : []).filter(Boolean)));
  if (cleanIds.length === 0) {
    return { updatedRequests: [], createdNotifications: [] };
  }
  if (!Array.isArray(db.stockAvailabilityRequests)) db.stockAvailabilityRequests = [];
  if (!Array.isArray(db.adminNotifications)) db.adminNotifications = [];

  const warehouses = Array.isArray(db.warehouses) ? db.warehouses : [];
  const customers = Array.isArray(db.customers) ? db.customers : [];
  const marketingBrands = Array.isArray(db.marketingBrands) ? db.marketingBrands : [];
  const marketingCollections = Array.isArray(db.marketingCollections) ? db.marketingCollections : [];
  const customerById = new Map(customers.map((c) => [c.id, c]));
  const brandNameById = new Map(marketingBrands.map((b) => [b.id, b.name || '']));

  const now = nowIso();
  const updatedRequests = [];
  const createdNotifications = [];

  for (const pid of cleanIds) {
    const product = (db.products || []).find((p) => p.id === pid);
    if (!product || product.status !== 'active') continue;

    const sellableQty = computeProductSellableQty(product, warehouses);
    const minStock = Number(product.minStockLevel || 0);
    if (!(sellableQty > minStock)) continue;

    const waitingReqs = db.stockAvailabilityRequests.filter(
      (r) => r.productId === pid && OPEN_AVAILABILITY_STATUSES.has(r.status)
    );
    if (waitingReqs.length === 0) continue;

    const transitionedIds = [];

    for (const reqItem of waitingReqs) {
      reqItem.status = 'back_in_stock';
      reqItem.becameAvailableAt = reqItem.becameAvailableAt || now;
      reqItem.updatedAt = now;
      reqItem.statusHistory = Array.isArray(reqItem.statusHistory) ? reqItem.statusHistory : [];
      reqItem.statusHistory.push({
        status: 'back_in_stock',
        byUserId: actor?.id || undefined,
        byName: actor?.fullName || 'النظام الآلي للمخزون',
        notes: `توفر الصنف بالمخزون المتاح (${sellableQty} ${product.baseUnit || ''})${
          triggerDocNumber ? ` - مستند ${triggerDocNumber}` : ''
        }`.trim(),
        at: now,
      });
      updatedRequests.push({ ...reqItem });
      transitionedIds.push(reqItem.id);
    }

    if (transitionedIds.length === 0) continue;

    const allOpenReqs = db.stockAvailabilityRequests
      .filter((r) => r.productId === pid && ['new', 'waiting_restock', 'back_in_stock'].includes(r.status))
      .slice()
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    const totalRequestedQty = round3(
      allOpenReqs.reduce((sum, r) => sum + Number(r.requestedQty || 1), 0)
    );

    const requestDetails = (allOpenReqs.length > 0 ? allOpenReqs : updatedRequests.filter((r) => r.productId === pid)).map((r) => {
      const cust = customerById.get(r.customerId);
      return {
        requestId: r.id,
        requestNumber: r.requestNumber,
        customerId: r.customerId,
        customerName: r.customerName || cust?.name || '',
        customerPhone: r.customerPhone || cust?.phone || '',
        customerCode: cust?.code || '',
        requestedQty: round3(Number(r.requestedQty || 1)),
        requestDate: r.createdAt,
        status: 'في انتظار معالجة المسؤول',
        rawStatus: r.status,
      };
    });

    const primaryDetail =
      requestDetails.find((d) => transitionedIds.includes(d.requestId)) || requestDetails[0];
    const customerNames = Array.from(
      new Set(requestDetails.map((d) => d.customerName).filter(Boolean))
    );
    const resolvedBrand =
      String(product.brand || '').trim() ||
      (product.brandId ? String(brandNameById.get(product.brandId) || '').trim() : '');
    const matchedCol = marketingCollections.find(
      (c) => Array.isArray(c.productIds) && c.productIds.includes(product.id)
    );
    const resolvedSection =
      String(matchedCol?.name || '').trim() ||
      String(product.category || product.groupName || '').trim();
    const resolvedCategory = String(product.category || resolvedSection || '').trim();

    const dedupSeed = triggerDocId
      ? `doc:${triggerDocId}`
      : `reqs:${transitionedIds.slice().sort().join(',').slice(0, 60)}`;
    const dedupKey = `back_in_stock:${product.id}:${dedupSeed}`;

    const duplicate = db.adminNotifications.some((n) => n.dedupKey === dedupKey);
    if (duplicate) continue;

    const unitLabel = product.baseUnit || 'وحدة';
    const requestStatusText = 'في انتظار معالجة المسؤول';
    const title = `المنتج أصبح متوفرًا في المخزن: ${product.name}`;
    const customerSummaryLine =
      requestDetails.length === 1
        ? `العميل: ${primaryDetail?.customerName || 'عميل'}${primaryDetail?.customerPhone ? ` (${primaryDetail.customerPhone})` : ''}`
        : `العملاء (${customerNames.length}): ${requestDetails
            .map((d) => `${d.customerName} (${d.requestedQty})`)
            .join('، ')}`;
    const message = [
      `المنتج أصبح متوفرًا في المخزن`,
      `الصنف: ${product.name}${resolvedBrand ? ` · الشركة: ${resolvedBrand}` : ''}${resolvedCategory ? ` · القسم: ${resolvedCategory}` : ''}`,
      customerSummaryLine,
      `الكمية المطلوبة من العميل: ${primaryDetail?.requestedQty ?? totalRequestedQty} ${unitLabel}`,
      `إجمالي طلبات العملاء لهذا الصنف: ${totalRequestedQty} ${unitLabel}`,
      `المتاح حاليًا: ${sellableQty} ${unitLabel}`,
      `الحالة: ${requestStatusText}`,
    ].join('\n');

    const notif = {
      id: generateServerId('NTF'),
      type: 'product_back_in_stock',
      title,
      message,
      entityType: 'stock_availability_request',
      entityId: product.id,
      dedupKey,
      metadata: {
        productId: product.id,
        productName: product.name,
        productCode: product.code || '',
        productUnit: unitLabel,
        brand: resolvedBrand,
        category: resolvedCategory,
        section: resolvedSection,
        customerId: primaryDetail?.customerId || '',
        customerName: primaryDetail?.customerName || customerNames[0] || '',
        customerPhone: primaryDetail?.customerPhone || '',
        customerCode: primaryDetail?.customerCode || '',
        requestedQty: Number(primaryDetail?.requestedQty ?? totalRequestedQty),
        totalRequestedQty,
        availableQty: sellableQty,
        minStockLevel: minStock,
        requestDate: primaryDetail?.requestDate || now,
        requestStatus: requestStatusText,
        waitingCount: customerNames.length || requestDetails.length,
        requestsCount: requestDetails.length,
        requestIds: requestDetails.map((d) => d.requestId),
        transitionedRequestIds: transitionedIds,
        customerNames,
        requests: requestDetails,
        triggerSource,
        triggerDocId: triggerDocId || undefined,
        triggerDocNumber: triggerDocNumber || undefined,
      },
      isRead: false,
      createdAt: now,
      updatedAt: now,
    };
    db.adminNotifications.unshift(notif);
    createdNotifications.push(notif);
  }

  return { updatedRequests, createdNotifications };
}

export async function createAvailabilityRequest(input = {}, authContext = {}) {
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  const actor = authContext.user || authContext;
  if (!actor) {
    throw new AppError(401, 'يجب تسجيل الدخول لتقديم طلب توفير الصنف', 'AUTH_REQUIRED');
  }
  const customerProfile = authContext.customerProfile || null;
  const customerId =
    actor.role === 'customer'
      ? String(customerProfile?.id || '')
      : String(input.customerId || customerProfile?.id || '').trim();

  if (!customerId) {
    throw new AppError(400, 'تعذر تحديد حساب العميل المرتبط بالطلب', 'CUSTOMER_PROFILE_REQUIRED');
  }

  const productId = String(input.productId || '').trim();
  if (!productId) {
    throw new AppError(400, 'يرجى تحديد الصنف المطلوب توفيره', 'PRODUCT_REQUIRED');
  }

  const requestedQty = round3(Math.max(0.001, Number(input.requestedQty ?? input.quantity ?? 1) || 1));
  const notes = String(input.notes || '').trim().slice(0, 500);
  const idempotencyKey = input.idempotencyKey ? String(input.idempotencyKey).trim().slice(0, 120) : '';
  const originDeviceId = input.originDeviceId ? String(input.originDeviceId).trim().slice(0, 64) : '';

  if (await isPgMode()) {
    const out = await withTransaction(async (client) => {
      if (idempotencyKey) {
        const existingIdem = await client.query(
          `SELECT * FROM stock_availability_requests WHERE idempotency_key = $1 LIMIT 1`,
          [idempotencyKey]
        );
        if (existingIdem.rows[0]) {
          return { request: mapPgAvailabilityRequestRow(existingIdem.rows[0]), deduplicated: true };
        }
      }

      const custRes = await client.query(`SELECT * FROM customers WHERE id = $1 LIMIT 1`, [customerId]);
      const customer = custRes.rows[0];
      if (!customer) {
        throw new AppError(404, 'العميل غير موجود', 'CUSTOMER_NOT_FOUND');
      }

      const prodRes = await client.query(`SELECT * FROM products WHERE id = $1 LIMIT 1`, [productId]);
      const prodRow = prodRes.rows[0];
      if (!prodRow || String(prodRow.status || 'active') !== 'active') {
        throw new AppError(404, 'الصنف غير موجود أو غير نشط', 'PRODUCT_NOT_FOUND');
      }
      const product = mapPgProductRow(prodRow, []);

      const whRes = await client.query(`SELECT * FROM warehouses`);
      const warehouses = whRes.rows.map((w) => ({
        id: w.id,
        name: w.name,
        code: w.code,
        location: w.location || '',
        status: w.status || 'active',
      }));

      const sellableQty = computeProductSellableQty(product, warehouses);
      const minStockLevel = Number(product.minStockLevel || 0);
      if (sellableQty > minStockLevel) {
        throw new AppError(
          400,
          'الصنف متوفر حاليًا بالمخزون ويمكنك إضافته للسلة مباشرة',
          'PRODUCT_ALREADY_IN_STOCK'
        );
      }

      // Check existing open request for the same customer + product to prevent duplicate spam
      const openExistingRes = await client.query(
        `SELECT * FROM stock_availability_requests
         WHERE customer_id = $1 AND product_id = $2 AND status IN ('new', 'waiting_restock', 'back_in_stock')
         ORDER BY created_at DESC LIMIT 1`,
        [customer.id, product.id]
      );
      if (openExistingRes.rows[0]) {
        const cur = openExistingRes.rows[0];
        const nextQty = round3(Math.max(Number(cur.requested_qty || 1), requestedQty));
        const mergedNotes = notes || cur.notes || '';
        const now = nowIso();
        const upd = await client.query(
          `UPDATE stock_availability_requests
           SET requested_qty = $1, notes = $2, updated_at = $3::timestamptz
           WHERE id = $4
           RETURNING *`,
          [nextQty, mergedNotes, now, cur.id]
        );
        return { request: mapPgAvailabilityRequestRow(upd.rows[0]), deduplicated: true };
      }

      const seqRes = await client.query(`SELECT nextval('seq_stock_availability_req_no') AS n`);
      const seq = Number(seqRes.rows[0]?.n || 1);
      const requestNumber = `REQ-AVL-${String(seq).padStart(5, '0')}`;
      const id = generateServerId('AVR');
      const now = nowIso();
      const history = [
        {
          status: 'new',
          byUserId: actor.id,
          byName: actor.fullName || customer.name || 'عميل',
          notes: notes || 'طلب توفير صنف غير متوفر من المتجر',
          at: now,
        },
      ];

      const ins = await client.query(
        `INSERT INTO stock_availability_requests (
           id, request_number, customer_id, customer_name, customer_phone, user_id,
           product_id, product_code, product_name, product_unit, requested_qty, notes,
           stock_at_request, min_stock_at_request, status, status_history,
           idempotency_key, origin_device_id, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10, $11, $12,
           $13, $14, 'new', $15::jsonb,
           $16, $17, $18::timestamptz, $18::timestamptz
         )
         RETURNING *`,
        [
          id,
          requestNumber,
          customer.id,
          customer.shop_name ? `${customer.name} (${customer.shop_name})` : customer.name,
          customer.phone || '',
          actor.id,
          product.id,
          product.code || '',
          product.name,
          product.baseUnit || '',
          requestedQty,
          notes,
          sellableQty,
          minStockLevel,
          JSON.stringify(history),
          idempotencyKey || null,
          originDeviceId || null,
          now,
        ]
      );
      return { request: mapPgAvailabilityRequestRow(ins.rows[0]), deduplicated: false };
    });

    await recordAuditLog({
      actor,
      action: 'CREATE_AVAILABILITY_REQUEST',
      module: 'storefront',
      entityId: out.request.id,
      newValues: {
        requestNumber: out.request.requestNumber,
        productId: out.request.productId,
        requestedQty: out.request.requestedQty,
        deduplicated: out.deduplicated,
      },
      notes: `طلب توفير الصنف ${out.request.productName}`,
    });
    return out;
  }

  const out = await withJsonTransaction((db) => {
    if (!Array.isArray(db.stockAvailabilityRequests)) db.stockAvailabilityRequests = [];
    if (idempotencyKey) {
      const existingIdem = db.stockAvailabilityRequests.find((r) => r.idempotencyKey === idempotencyKey);
      if (existingIdem) {
        return { request: { ...existingIdem }, deduplicated: true };
      }
    }

    const customer = (db.customers || []).find((c) => c.id === customerId);
    if (!customer) {
      throw new AppError(404, 'العميل غير موجود', 'CUSTOMER_NOT_FOUND');
    }
    const product = (db.products || []).find((p) => p.id === productId);
    if (!product || String(product.status || 'active') !== 'active') {
      throw new AppError(404, 'الصنف غير موجود أو غير نشط', 'PRODUCT_NOT_FOUND');
    }
    const warehouses = Array.isArray(db.warehouses) ? db.warehouses : [];
    const sellableQty = computeProductSellableQty(product, warehouses);
    const minStockLevel = Number(product.minStockLevel || 0);
    if (sellableQty > minStockLevel) {
      throw new AppError(
        400,
        'الصنف متوفر حاليًا بالمخزون ويمكنك إضافته للسلة مباشرة',
        'PRODUCT_ALREADY_IN_STOCK'
      );
    }

    const openExisting = db.stockAvailabilityRequests.find(
      (r) =>
        r.customerId === customer.id &&
        r.productId === product.id &&
        ['new', 'waiting_restock', 'back_in_stock'].includes(r.status)
    );
    if (openExisting) {
      openExisting.requestedQty = round3(Math.max(Number(openExisting.requestedQty || 1), requestedQty));
      if (notes) openExisting.notes = notes;
      openExisting.updatedAt = nowIso();
      return { request: { ...openExisting }, deduplicated: true };
    }

    const seq = nextJsonSequence(db, 'stockAvailabilityReqNo', db.stockAvailabilityRequests, 'requestNumber', /(\d+)$/);
    const requestNumber = `REQ-AVL-${String(seq).padStart(5, '0')}`;
    const now = nowIso();
    const record = {
      id: generateServerId('AVR'),
      requestNumber,
      customerId: customer.id,
      customerName: customer.shopName ? `${customer.name} (${customer.shopName})` : customer.name,
      customerPhone: customer.phone || '',
      userId: actor.id,
      productId: product.id,
      productCode: product.code || '',
      productName: product.name,
      productUnit: product.baseUnit || '',
      requestedQty,
      notes,
      stockAtRequest: sellableQty,
      minStockAtRequest: minStockLevel,
      status: 'new',
      statusHistory: [
        {
          status: 'new',
          byUserId: actor.id,
          byName: actor.fullName || customer.name || 'عميل',
          notes: notes || 'طلب توفير صنف غير متوفر من المتجر',
          at: now,
        },
      ],
      idempotencyKey: idempotencyKey || undefined,
      originDeviceId: originDeviceId || undefined,
      createdAt: now,
      updatedAt: now,
    };
    db.stockAvailabilityRequests.unshift(record);
    return { request: { ...record }, deduplicated: false };
  });

  await recordAuditLog({
    actor,
    action: 'CREATE_AVAILABILITY_REQUEST',
    module: 'storefront',
    entityId: out.request.id,
    newValues: {
      requestNumber: out.request.requestNumber,
      productId: out.request.productId,
      requestedQty: out.request.requestedQty,
      deduplicated: out.deduplicated,
    },
    notes: `طلب توفير الصنف ${out.request.productName}`,
  });
  return out;
}

export async function listAvailabilityRequests(authContext = {}, filters = {}) {
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  const actor = authContext.user || authContext;
  if (!actor) {
    throw new AppError(401, 'يجب تسجيل الدخول', 'AUTH_REQUIRED');
  }
  const isCustomer = actor.role === 'customer';
  if (!isCustomer && !canStaffViewAvailabilityRequests(actor)) {
    throw new AppError(403, 'لا تملك صلاحية عرض طلبات توفير الأصناف', 'FORBIDDEN');
  }

  const statusFilter = String(filters.status || '').trim();
  const productIdFilter = String(filters.productId || '').trim();
  const search = String(filters.search || '').trim().toLowerCase();

  let requests = [];
  let warehouses = [];
  const productsMap = new Map();

  if (await isPgMode()) {
    const pool = getPool();
    const whRes = await pool.query(`SELECT * FROM warehouses`);
    warehouses = whRes.rows.map((w) => ({
      id: w.id,
      name: w.name,
      code: w.code,
      location: w.location || '',
      status: w.status || 'active',
    }));

    const params = [];
    const clauses = [];
    if (isCustomer) {
      const custId = authContext.customerProfile?.id;
      if (!custId) {
        return { requests: [], groupedByProduct: [], unreadCount: 0 };
      }
      params.push(custId);
      clauses.push(`customer_id = $${params.length}`);
    }
    if (statusFilter && statusFilter !== 'all') {
      params.push(statusFilter);
      clauses.push(`status = $${params.length}`);
    }
    if (productIdFilter) {
      params.push(productIdFilter);
      clauses.push(`product_id = $${params.length}`);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const reqRes = await pool.query(
      `SELECT * FROM stock_availability_requests ${whereSql} ORDER BY created_at DESC`,
      params
    );
    requests = reqRes.rows.map(mapPgAvailabilityRequestRow);

    const pRes = await pool.query(`SELECT * FROM products`);
    for (const r of pRes.rows) {
      const mapped = mapPgProductRow(r, []);
      productsMap.set(mapped.id, mapped);
    }
  } else {
    const db = readJsonDatabase();
    warehouses = Array.isArray(db.warehouses) ? db.warehouses : [];
    for (const p of db.products || []) {
      productsMap.set(p.id, p);
    }
    const custId = authContext.customerProfile?.id;
    if (isCustomer && !custId) {
      return { requests: [], groupedByProduct: [], unreadCount: 0 };
    }
    requests = (db.stockAvailabilityRequests || [])
      .filter((r) => {
        if (isCustomer && r.customerId !== custId) return false;
        if (statusFilter && statusFilter !== 'all' && r.status !== statusFilter) return false;
        if (productIdFilter && r.productId !== productIdFilter) return false;
        return true;
      })
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }

  let enriched = requests.map((r) => {
    const item = enrichAvailabilityRequestWithProduct(r, productsMap.get(r.productId), warehouses);
    if (isCustomer) {
      // Strip internal thresholds for customer role
      return {
        ...item,
        minStockAtRequest: undefined,
        currentMinStockLevel: undefined,
      };
    }
    return item;
  });

  if (search) {
    enriched = enriched.filter(
      (r) =>
        String(r.requestNumber || '').toLowerCase().includes(search) ||
        String(r.productName || '').toLowerCase().includes(search) ||
        String(r.productCode || '').toLowerCase().includes(search) ||
        String(r.customerName || '').toLowerCase().includes(search) ||
        String(r.customerPhone || '').toLowerCase().includes(search)
    );
  }

  const groupedByProduct = isCustomer ? [] : buildProductSummaries(enriched, productsMap, warehouses);
  const openCount = enriched.filter((r) => ['new', 'waiting_restock', 'back_in_stock'].includes(r.status)).length;
  return {
    requests: enriched,
    groupedByProduct,
    openCount,
  };
}

export async function updateAvailabilityRequestStatus(requestId, payload = {}, actor = null) {
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (!actor || !canStaffViewAvailabilityRequests(actor)) {
    throw new AppError(403, 'لا تملك صلاحية تحديث حالة طلبات توفير الأصناف', 'FORBIDDEN');
  }
  const cleanId = String(requestId || '').trim();
  const nextStatus = String(payload.status || '').trim();
  const notes = String(payload.notes || '').trim().slice(0, 500);
  if (!VALID_AVAILABILITY_REQUEST_STATUSES.has(nextStatus)) {
    throw new AppError(400, 'حالة الطلب غير صالحة', 'INVALID_STATUS');
  }

  const now = nowIso();

  if (await isPgMode()) {
    const updated = await withTransaction(async (client) => {
      const curRes = await client.query(
        `SELECT * FROM stock_availability_requests WHERE id = $1 LIMIT 1`,
        [cleanId]
      );
      const cur = curRes.rows[0];
      if (!cur) {
        throw new AppError(404, 'طلب التوفير غير موجود', 'AVAILABILITY_REQUEST_NOT_FOUND');
      }
      const history = Array.isArray(cur.status_history) ? cur.status_history : [];
      history.push({
        status: nextStatus,
        byUserId: actor.id,
        byName: actor.fullName || actor.username || '',
        notes: notes || '',
        at: now,
      });

      const reviewedByUserId =
        ['reviewed', 'customer_notified', 'closed'].includes(nextStatus) ? actor.id : cur.reviewed_by_user_id;
      const reviewedByName =
        ['reviewed', 'customer_notified', 'closed'].includes(nextStatus)
          ? actor.fullName || actor.username || ''
          : cur.reviewed_by_name;
      const reviewedAt =
        nextStatus === 'reviewed' && !cur.reviewed_at ? now : cur.reviewed_at ? isoTimestamp(cur.reviewed_at) : null;
      const notifiedAt =
        nextStatus === 'customer_notified' && !cur.notified_customer_at
          ? now
          : cur.notified_customer_at
          ? isoTimestamp(cur.notified_customer_at)
          : null;
      const closedAt =
        nextStatus === 'closed' && !cur.closed_at ? now : cur.closed_at ? isoTimestamp(cur.closed_at) : null;
      const becameAvailableAt =
        nextStatus === 'back_in_stock' && !cur.became_available_at
          ? now
          : cur.became_available_at
          ? isoTimestamp(cur.became_available_at)
          : null;

      const updRes = await client.query(
        `UPDATE stock_availability_requests
         SET status = $1,
             status_history = $2::jsonb,
             became_available_at = $3::timestamptz,
             reviewed_by_user_id = $4,
             reviewed_by_name = $5,
             reviewed_at = $6::timestamptz,
             notified_customer_at = $7::timestamptz,
             closed_at = $8::timestamptz,
             updated_at = $9::timestamptz
         WHERE id = $10
         RETURNING *`,
        [
          nextStatus,
          JSON.stringify(history),
          becameAvailableAt,
          reviewedByUserId || null,
          reviewedByName || '',
          reviewedAt,
          notifiedAt,
          closedAt,
          now,
          cleanId,
        ]
      );
      return mapPgAvailabilityRequestRow(updRes.rows[0]);
    });

    await recordAuditLog({
      actor,
      action: 'UPDATE_AVAILABILITY_REQUEST_STATUS',
      module: 'storefront',
      entityId: updated.id,
      newValues: { status: nextStatus, notes },
      notes: `تحديث حالة طلب توفير الصنف ${updated.requestNumber} إلى ${nextStatus}`,
    });
    return updated;
  }

  const updated = await withJsonTransaction((db) => {
    if (!Array.isArray(db.stockAvailabilityRequests)) db.stockAvailabilityRequests = [];
    const cur = db.stockAvailabilityRequests.find((r) => r.id === cleanId);
    if (!cur) {
      throw new AppError(404, 'طلب التوفير غير موجود', 'AVAILABILITY_REQUEST_NOT_FOUND');
    }
    cur.status = nextStatus;
    cur.updatedAt = now;
    cur.statusHistory = Array.isArray(cur.statusHistory) ? cur.statusHistory : [];
    cur.statusHistory.push({
      status: nextStatus,
      byUserId: actor.id,
      byName: actor.fullName || actor.username || '',
      notes: notes || '',
      at: now,
    });
    if (['reviewed', 'customer_notified', 'closed'].includes(nextStatus)) {
      cur.reviewedByUserId = actor.id;
      cur.reviewedByName = actor.fullName || actor.username || '';
    }
    if (nextStatus === 'reviewed' && !cur.reviewedAt) cur.reviewedAt = now;
    if (nextStatus === 'customer_notified' && !cur.notifiedCustomerAt) cur.notifiedCustomerAt = now;
    if (nextStatus === 'closed' && !cur.closedAt) cur.closedAt = now;
    if (nextStatus === 'back_in_stock' && !cur.becameAvailableAt) cur.becameAvailableAt = now;
    return { ...cur };
  });

  await recordAuditLog({
    actor,
    action: 'UPDATE_AVAILABILITY_REQUEST_STATUS',
    module: 'storefront',
    entityId: updated.id,
    newValues: { status: nextStatus, notes },
    notes: `تحديث حالة طلب توفير الصنف ${updated.requestNumber} إلى ${nextStatus}`,
  });
  return updated;
}

export async function listAdminNotifications(actor = null, filters = {}) {
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (!actor || actor.role === 'customer' || actor.role === 'representative') {
    throw new AppError(403, 'لا تملك صلاحية عرض إشعارات الإدارة', 'FORBIDDEN');
  }
  const unreadOnly = filters.unreadOnly === true || filters.unreadOnly === 'true';
  const limit = Math.max(1, Math.min(200, Number(filters.limit || 100)));

  if (await isPgMode()) {
    const pool = getPool();
    const whereSql = unreadOnly ? `WHERE is_read = FALSE` : '';
    const rowsRes = await pool.query(
      `SELECT * FROM admin_notifications ${whereSql} ORDER BY created_at DESC LIMIT $1`,
      [limit]
    );
    const cntRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM admin_notifications WHERE is_read = FALSE`
    );
    return {
      notifications: rowsRes.rows.map(mapPgAdminNotificationRow),
      unreadCount: Number(cntRes.rows[0]?.cnt || 0),
    };
  }

  const db = readJsonDatabase();
  const all = Array.isArray(db.adminNotifications) ? db.adminNotifications : [];
  const sorted = all
    .slice()
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const filtered = unreadOnly ? sorted.filter((n) => !n.isRead) : sorted;
  return {
    notifications: filtered.slice(0, limit),
    unreadCount: all.filter((n) => !n.isRead).length,
  };
}

export async function markAdminNotificationRead(notificationId, actor = null) {
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (!actor || actor.role === 'customer' || actor.role === 'representative') {
    throw new AppError(403, 'لا تملك صلاحية تحديث إشعارات الإدارة', 'FORBIDDEN');
  }
  const cleanId = String(notificationId || '').trim();
  const now = nowIso();

  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(
      `UPDATE admin_notifications
       SET is_read = TRUE, read_by_user_id = $1, read_at = COALESCE(read_at, $2::timestamptz), updated_at = $2::timestamptz
       WHERE id = $3
       RETURNING *`,
      [actor.id, now, cleanId]
    );
    if (!res.rows[0]) {
      throw new AppError(404, 'الإشعار غير موجود', 'NOTIFICATION_NOT_FOUND');
    }
    return mapPgAdminNotificationRow(res.rows[0]);
  }

  return await withJsonTransaction((db) => {
    if (!Array.isArray(db.adminNotifications)) db.adminNotifications = [];
    const item = db.adminNotifications.find((n) => n.id === cleanId);
    if (!item) {
      throw new AppError(404, 'الإشعار غير موجود', 'NOTIFICATION_NOT_FOUND');
    }
    item.isRead = true;
    item.readByUserId = actor.id;
    item.readAt = item.readAt || now;
    item.updatedAt = now;
    return { ...item };
  });
}

export async function markAllAdminNotificationsRead(actor = null) {
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (!actor || actor.role === 'customer' || actor.role === 'representative') {
    throw new AppError(403, 'لا تملك صلاحية تحديث إشعارات الإدارة', 'FORBIDDEN');
  }
  const now = nowIso();

  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(
      `UPDATE admin_notifications
       SET is_read = TRUE, read_by_user_id = $1, read_at = COALESCE(read_at, $2::timestamptz), updated_at = $2::timestamptz
       WHERE is_read = FALSE`,
      [actor.id, now]
    );
    return { ok: true, updatedCount: Number(res.rowCount || 0) };
  }

  return await withJsonTransaction((db) => {
    if (!Array.isArray(db.adminNotifications)) db.adminNotifications = [];
    let count = 0;
    for (const item of db.adminNotifications) {
      if (!item.isRead) {
        item.isRead = true;
        item.readByUserId = actor.id;
        item.readAt = item.readAt || now;
        item.updatedAt = now;
        count++;
      }
    }
    return { ok: true, updatedCount: count };
  });
}

export { isRepVanWarehouse, computeProductSellableQty };
