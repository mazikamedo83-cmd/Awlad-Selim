import {
  AppError,
  round3,
  buildPgInPredicate,
  computeProductSellableQty,
  isRepVanWarehouse,
} from './errors.js';

export const ACTIVE_ORDER_RESERVATION_STATUSES = [
  'pending',
  'under_review',
  'approved',
  'preparing',
  'rep_assigned',
  'out_for_delivery',
  'delivered',
];

const inventoryMutexQueues = new Map();

/**
 * Serializes async inventory checks/mutations across overlapping product IDs
 * in strictly sorted lexicographical order (deadlock-free in both PG/pg-mem and JSON mode).
 */
export async function withInventoryLock(productIds = [], fn) {
  const keys = Array.from(
    new Set(
      (Array.isArray(productIds) ? productIds : [])
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    )
  ).sort();

  if (keys.length === 0) {
    return fn();
  }

  const acquireOne = async (key) => {
    const prev = inventoryMutexQueues.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => gate);
    inventoryMutexQueues.set(key, chained);
    await prev;
    return () => {
      release();
      if (inventoryMutexQueues.get(key) === chained) {
        inventoryMutexQueues.delete(key);
      }
    };
  };

  const releases = [];
  try {
    for (const key of keys) {
      releases.push(await acquireOne(key));
    }
    return await fn();
  } finally {
    for (let i = releases.length - 1; i >= 0; i--) {
      try {
        releases[i]();
      } catch {
        // ignore release error
      }
    }
  }
}

export function aggregateRequestedBaseQtyByProduct(items = []) {
  const map = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    const pid = String(it?.productId || '').trim();
    if (!pid) continue;
    const baseQty = round3(Number(it.quantity || 0) * Math.max(0.001, Number(it.unitFactor || 1)));
    if (baseQty <= 0) continue;
    map.set(pid, round3((map.get(pid) || 0) + baseQty));
  }
  return map;
}

export async function computeReservedQtyByProductPgTx(
  client,
  productIds = [],
  { excludeOrderId = null, excludeInvoiceId = null } = {}
) {
  const reserved = new Map();
  const ids = Array.from(new Set((productIds || []).map((x) => String(x || '').trim()).filter(Boolean)));
  if (ids.length === 0) return reserved;

  const ordParams = [];
  const ordProdPred = buildPgInPredicate('oi.product_id', ids, ordParams);
  const ordStatusPred = buildPgInPredicate('o.status', ACTIVE_ORDER_RESERVATION_STATUSES, ordParams);
  let excludeOrdSql = '';
  if (excludeOrderId) {
    ordParams.push(String(excludeOrderId));
    excludeOrdSql = ` AND o.id <> $${ordParams.length}`;
  }
  const ordRows = (
    await client.query(
      `SELECT oi.product_id, oi.quantity, oi.unit_factor
       FROM customer_item_order_items oi
       JOIN customer_item_orders o ON o.id = oi.order_id
       WHERE ${ordProdPred}
         AND ${ordStatusPred}
         AND (o.invoice_id IS NULL OR o.invoice_id = '')${excludeOrdSql}`,
      ordParams
    )
  ).rows;

  for (const row of ordRows) {
    const pid = row.product_id;
    const baseQty = round3(Number(row.quantity || 0) * Math.max(0.001, Number(row.unit_factor || 1)));
    if (baseQty > 0) {
      reserved.set(pid, round3((reserved.get(pid) || 0) + baseQty));
    }
  }

  const invParams = [];
  const invProdPred = buildPgInPredicate('ii.product_id', ids, invParams);
  let excludeInvSql = '';
  if (excludeInvoiceId) {
    invParams.push(String(excludeInvoiceId));
    excludeInvSql = ` AND inv.id <> $${invParams.length}`;
  }
  const invRows = (
    await client.query(
      `SELECT ii.product_id, ii.quantity, ii.unit_factor
       FROM invoice_items ii
       JOIN invoices inv ON inv.id = ii.invoice_id
       WHERE ${invProdPred}
         AND inv.type = 'sales'
         AND inv.status = 'draft'${excludeInvSql}`,
      invParams
    )
  ).rows;

  for (const row of invRows) {
    const pid = row.product_id;
    const baseQty = round3(Number(row.quantity || 0) * Math.max(0.001, Number(row.unit_factor || 1)));
    if (baseQty > 0) {
      reserved.set(pid, round3((reserved.get(pid) || 0) + baseQty));
    }
  }

  return reserved;
}

export function computeReservedQtyByProductJsonTx(
  db,
  productIds = [],
  { excludeOrderId = null, excludeInvoiceId = null } = {}
) {
  const reserved = new Map();
  const idSet = new Set((productIds || []).map((x) => String(x || '').trim()).filter(Boolean));
  if (idSet.size === 0) return reserved;

  const activeOrderStatuses = new Set(ACTIVE_ORDER_RESERVATION_STATUSES);

  for (const ord of db.customerItemOrders || []) {
    if (!ord) continue;
    if (excludeOrderId && ord.id === excludeOrderId) continue;
    if (!activeOrderStatuses.has(ord.status)) continue;
    if (ord.invoiceId) continue;
    for (const it of ord.items || []) {
      if (!it || !idSet.has(it.productId)) continue;
      const baseQty = round3(Number(it.quantity || 0) * Math.max(0.001, Number(it.unitFactor || 1)));
      if (baseQty > 0) {
        reserved.set(it.productId, round3((reserved.get(it.productId) || 0) + baseQty));
      }
    }
  }

  for (const inv of db.invoices || []) {
    if (!inv) continue;
    if (excludeInvoiceId && inv.id === excludeInvoiceId) continue;
    if (inv.type !== 'sales' || inv.status !== 'draft') continue;
    for (const it of inv.items || []) {
      if (!it || !idSet.has(it.productId)) continue;
      const baseQty = round3(Number(it.quantity || 0) * Math.max(0.001, Number(it.unitFactor || 1)));
      if (baseQty > 0) {
        reserved.set(it.productId, round3((reserved.get(it.productId) || 0) + baseQty));
      }
    }
  }

  return reserved;
}

function validateSalesAvailabilityCore({
  productMap,
  warehouses,
  requestedBaseByProd,
  reservedByProd,
  targetWarehouseId = null,
  mode = 'order',
  invoiceStatus = 'confirmed',
  allowNegative = false,
}) {
  const wh = targetWarehouseId ? (warehouses || []).find((w) => w.id === targetWarehouseId) : null;
  const isVanWh = Boolean(wh && isRepVanWarehouse(wh));
  const sortedPids = Array.from(requestedBaseByProd.keys()).sort();

  for (const pid of sortedPids) {
    const reqBase = round3(requestedBaseByProd.get(pid) || 0);
    if (reqBase <= 0) continue;

    const prod = productMap.get(pid);
    if (!prod) {
      throw new AppError(
        404,
        `الصنف غير موجود (${pid})`,
        mode === 'order' ? 'PRODUCT_UNAVAILABLE' : 'PRODUCT_NOT_FOUND'
      );
    }

    if (String(prod.status || 'active') !== 'active') {
      throw new AppError(
        mode === 'order' ? 409 : 409,
        `الصنف (${prod.name}) غير متاح أو غير نشط حاليًا ولا يمكن ${mode === 'order' ? 'طلبه' : 'بيعه'}`,
        'PRODUCT_UNAVAILABLE',
        { productId: prod.id, productName: prod.name, status: prod.status }
      );
    }

    if (allowNegative) continue;

    const sellableQty = computeProductSellableQty(prod, warehouses);
    const minStockLevel = Number(prod.minStockLevel || 0);
    const reservedOther = round3(reservedByProd.get(pid) || 0);
    const remainingSellable = round3(Math.max(0, sellableQty - reservedOther));

    // Customer orders and all non-van invoices (both draft and confirmed), as well as
    // rep shortage drafts (against rep van), must satisfy storefront availability threshold.
    const mustCheckStorefrontThreshold =
      mode === 'order' ||
      !isVanWh ||
      (mode === 'invoice' && invoiceStatus === 'draft');

    if (mustCheckStorefrontThreshold) {
      if (sellableQty <= 0 || sellableQty <= minStockLevel) {
        throw new AppError(
          409,
          `الصنف (${prod.name}) غير متوفر حاليًا؛ الكمية المتاحة (${sellableQty}) لا تتجاوز الحد الأدنى للمخزون (${minStockLevel})`,
          'PRODUCT_UNAVAILABLE',
          {
            productId: prod.id,
            productName: prod.name,
            availableQty: sellableQty,
            minStockLevel,
          }
        );
      }

      if (reqBase > remainingSellable) {
        throw new AppError(
          409,
          `الكمية المطلوبة من (${prod.name}) (${reqBase}) تتجاوز الكمية المتاحة حاليًا (${remainingSellable})`,
          'INSUFFICIENT_AVAILABLE_STOCK',
          {
            productId: prod.id,
            productName: prod.name,
            availableQty: remainingSellable,
            sellableQty,
            reservedQty: reservedOther,
            requestedQty: reqBase,
            minStockLevel,
          }
        );
      }
    }

    // Confirmed sales invoices also validate physical stock in the target warehouse
    if (mode === 'invoice' && invoiceStatus === 'confirmed' && targetWarehouseId) {
      const whStock = round3(Number(prod.stockPerWarehouse?.[targetWarehouseId] || 0));
      if (isVanWh && whStock <= 0 && (sellableQty <= 0 || sellableQty <= minStockLevel)) {
        throw new AppError(
          409,
          `الصنف (${prod.name}) غير متوفر حاليًا`,
          'PRODUCT_UNAVAILABLE',
          {
            productId: prod.id,
            productName: prod.name,
            availableQty: sellableQty,
            minStockLevel,
          }
        );
      }
      if (whStock < reqBase) {
        throw new AppError(
          409,
          `الرصيد المتاح من (${prod.name}) في ${wh?.name || 'المستودع'} هو ${whStock}، وهو أقل من المطلوب (${reqBase})`,
          'INSUFFICIENT_STOCK',
          {
            productId: prod.id,
            productName: prod.name,
            warehouseId: targetWarehouseId,
            availableQty: whStock,
            requestedQty: reqBase,
          }
        );
      }
    }
  }
}

export async function validateSalesAvailabilityPgTx(
  client,
  {
    items = [],
    requestedBaseByProd = null,
    targetWarehouseId = null,
    mode = 'order',
    invoiceStatus = 'confirmed',
    excludeOrderId = null,
    excludeInvoiceId = null,
    allowNegative = false,
  }
) {
  const reqMap = requestedBaseByProd || aggregateRequestedBaseQtyByProduct(items);
  const productIds = Array.from(reqMap.keys()).sort();
  if (productIds.length === 0) return;

  const prodParams = [];
  const prodPred = buildPgInPredicate('id', productIds, prodParams);
  const prodRows = (
    await client.query(
      `SELECT id, code, name, status, min_stock_level, stock_per_warehouse
       FROM products
       WHERE ${prodPred}
       ORDER BY id
       FOR UPDATE`,
      prodParams
    )
  ).rows;

  const productMap = new Map(
    prodRows.map((r) => [
      r.id,
      {
        id: r.id,
        code: r.code,
        name: r.name,
        status: r.status || 'active',
        minStockLevel: Number(r.min_stock_level || 0),
        stockPerWarehouse: r.stock_per_warehouse && typeof r.stock_per_warehouse === 'object' ? r.stock_per_warehouse : {},
      },
    ])
  );

  const whRows = (await client.query(`SELECT id, code, name, location, status FROM warehouses`)).rows;
  const warehouses = whRows.map((w) => ({
    id: w.id,
    code: w.code || '',
    name: w.name || '',
    location: w.location || '',
    status: w.status || 'active',
  }));

  const reservedByProd = await computeReservedQtyByProductPgTx(client, productIds, {
    excludeOrderId,
    excludeInvoiceId,
  });

  validateSalesAvailabilityCore({
    productMap,
    warehouses,
    requestedBaseByProd: reqMap,
    reservedByProd,
    targetWarehouseId,
    mode,
    invoiceStatus,
    allowNegative,
  });
}

export function validateSalesAvailabilityJsonTx(
  db,
  {
    items = [],
    requestedBaseByProd = null,
    targetWarehouseId = null,
    mode = 'order',
    invoiceStatus = 'confirmed',
    excludeOrderId = null,
    excludeInvoiceId = null,
    allowNegative = false,
  }
) {
  const reqMap = requestedBaseByProd || aggregateRequestedBaseQtyByProduct(items);
  const productIds = Array.from(reqMap.keys()).sort();
  if (productIds.length === 0) return;

  const productMap = new Map(
    (db.products || [])
      .filter((p) => p && reqMap.has(p.id))
      .map((p) => [
        p.id,
        {
          id: p.id,
          code: p.code,
          name: p.name,
          status: p.status || 'active',
          minStockLevel: Number(p.minStockLevel || 0),
          stockPerWarehouse: p.stockPerWarehouse && typeof p.stockPerWarehouse === 'object' ? p.stockPerWarehouse : {},
        },
      ])
  );

  const reservedByProd = computeReservedQtyByProductJsonTx(db, productIds, {
    excludeOrderId,
    excludeInvoiceId,
  });

  validateSalesAvailabilityCore({
    productMap,
    warehouses: db.warehouses || [],
    requestedBaseByProd: reqMap,
    reservedByProd,
    targetWarehouseId,
    mode,
    invoiceStatus,
    allowNegative,
  });
}
