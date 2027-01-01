import { getPool } from '../postgres.js';
import { readJsonDatabase } from '../jsonLedger.js';
import { AppError, round2, round3, todayIso, buildPgInPredicate } from '../../utils/errors.js';
import { isPgMode, isoDateOnly, isoTimestamp } from './mode.js';

function normalizeBrandKey(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ـ/g, '')
    .replace(/\s+/g, ' ');
}

function addDaysYmd(ymd, deltaDays) {
  const clean = String(ymd || '').split('T')[0];
  const d = clean ? new Date(`${clean}T00:00:00Z`) : new Date();
  if (Number.isNaN(d.getTime())) return todayIso();
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

function diffDaysInclusive(fromYmd, toYmd) {
  const a = new Date(`${String(fromYmd).split('T')[0]}T00:00:00Z`);
  const b = new Date(`${String(toYmd).split('T')[0]}T00:00:00Z`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 1;
  const ms = b.getTime() - a.getTime();
  return Math.max(1, Math.round(ms / 86400000) + 1);
}

function matchesDateRange(dateStr, fromYmd, toYmd) {
  const clean = dateStr ? String(dateStr).split('T')[0] : '';
  if (!clean) return false;
  if (fromYmd && clean < fromYmd) return false;
  if (toYmd && clean > toYmd) return false;
  return true;
}

function resolveAnalyticsDateWindows(filters = {}) {
  const allTime =
    filters.allTime === true ||
    filters.allTime === 'true' ||
    filters.period === 'all_time' ||
    filters.dateFrom === 'all';

  if (allTime) {
    return {
      allTime: true,
      dateFrom: null,
      dateTo: null,
      prevFrom: null,
      prevTo: null,
      hasComparisonPeriod: false,
      spanDays: null,
    };
  }

  const rawFrom = filters.dateFrom ? String(filters.dateFrom).split('T')[0] : '';
  const rawTo = filters.dateTo ? String(filters.dateTo).split('T')[0] : '';
  const today = todayIso();

  let dateFrom;
  let dateTo;
  if (rawFrom && rawTo) {
    dateFrom = rawFrom <= rawTo ? rawFrom : rawTo;
    dateTo = rawFrom <= rawTo ? rawTo : rawFrom;
  } else if (rawFrom && !rawTo) {
    dateFrom = rawFrom;
    dateTo = today >= rawFrom ? today : rawFrom;
  } else if (!rawFrom && rawTo) {
    dateTo = rawTo;
    dateFrom = addDaysYmd(rawTo, -29);
  } else {
    dateTo = today;
    dateFrom = addDaysYmd(today, -29);
  }

  const spanDays = diffDaysInclusive(dateFrom, dateTo);
  const prevTo = addDaysYmd(dateFrom, -1);
  const prevFrom = addDaysYmd(prevTo, -(spanDays - 1));

  return {
    allTime: false,
    dateFrom,
    dateTo,
    prevFrom,
    prevTo,
    hasComparisonPeriod: true,
    spanDays,
  };
}

function buildCollectionHierarchy(collections = [], collectionProducts = [], activeProductSet = null) {
  const colById = new Map();
  const childrenByParent = new Map();
  for (const c of collections) {
    if (!c || c.isActive === false) continue;
    colById.set(c.id, c);
    if (c.parentId) {
      const arr = childrenByParent.get(c.parentId) || [];
      arr.push(c.id);
      childrenByParent.set(c.parentId, arr);
    }
  }

  const directByCol = new Map();
  for (const cp of collectionProducts) {
    if (!cp?.collectionId || !cp?.productId) continue;
    if (!colById.has(cp.collectionId)) continue;
    if (activeProductSet && !activeProductSet.has(cp.productId)) continue;
    let set = directByCol.get(cp.collectionId);
    if (!set) {
      set = new Set();
      directByCol.set(cp.collectionId, set);
    }
    set.add(cp.productId);
  }

  const recursiveCache = new Map();
  const getRecursiveProducts = (colId, stack = new Set()) => {
    if (recursiveCache.has(colId)) return recursiveCache.get(colId);
    if (stack.has(colId)) return new Set();
    stack.add(colId);
    const merged = new Set(directByCol.get(colId) || []);
    for (const childId of childrenByParent.get(colId) || []) {
      for (const pid of getRecursiveProducts(childId, stack)) {
        merged.add(pid);
      }
    }
    stack.delete(colId);
    recursiveCache.set(colId, merged);
    return merged;
  };

  for (const cid of colById.keys()) {
    getRecursiveProducts(cid);
  }

  return { colById, recursiveByCol: recursiveCache };
}

async function loadAnalyticsRawDataset({ minDate = null, maxDate = null } = {}) {
  if (!(await isPgMode())) {
    throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  }
  if (await isPgMode()) {
    const pool = getPool();
    const invClauses = ["type = 'sales'", "status = 'confirmed'"];
    const invParams = [];
    if (minDate) {
      invParams.push(minDate);
      invClauses.push(`date >= $${invParams.length}`);
    }
    if (maxDate) {
      invParams.push(maxDate);
      invClauses.push(`date <= $${invParams.length}`);
    }
    const invWhere = `WHERE ${invClauses.join(' AND ')}`;

    const retClauses = ["type = 'sales_return'"];
    const retParams = [];
    if (minDate) {
      retParams.push(minDate);
      retClauses.push(`date >= $${retParams.length}`);
    }
    if (maxDate) {
      retParams.push(maxDate);
      retClauses.push(`date <= $${retParams.length}`);
    }
    const retWhere = `WHERE ${retClauses.join(' AND ')}`;

    const [
      prodRes,
      invRes,
      retRes,
      colRes,
      colProdRes,
      brandRes,
      offerRes,
      redempRes,
      custRes,
    ] = await Promise.all([
      pool.query(
        'SELECT id, code, name, category, category_id, brand_id, brand, base_unit, purchase_price, selling_price, wholesale_selling_price, retail_selling_price, stock_per_warehouse, status, created_at FROM products ORDER BY created_at DESC'
      ),
      pool.query(`SELECT * FROM invoices ${invWhere} ORDER BY date DESC, created_at DESC`, invParams),
      pool.query(`SELECT * FROM invoice_returns ${retWhere} ORDER BY date DESC, created_at DESC`, retParams),
      pool.query('SELECT * FROM marketing_collections ORDER BY sort_order ASC, created_at ASC'),
      pool.query('SELECT * FROM marketing_collection_products ORDER BY sort_order ASC, created_at ASC'),
      pool.query('SELECT * FROM marketing_brands ORDER BY sort_order ASC, created_at ASC'),
      pool.query('SELECT * FROM marketing_offers ORDER BY sort_order ASC, created_at DESC'),
      pool.query('SELECT * FROM offer_redemptions ORDER BY created_at DESC').catch(() => ({ rows: [] })),
      pool.query('SELECT id, name FROM customers').catch(() => ({ rows: [] })),
    ]);
    const custNameMap = new Map(custRes.rows.map((c) => [c.id, c.name || '']));

    const invIds = invRes.rows.map((r) => r.id);
    const retIds = retRes.rows.map((r) => r.id);
    const origInvIdsNeeded = Array.from(
      new Set(
        retRes.rows
          .map((r) => r.original_invoice_id)
          .filter((oid) => oid && !invIds.includes(oid))
      )
    );

    const [invItemRows, retItemRows, extraOrigInvRows, extraOrigItemRows] = await Promise.all([
      invIds.length > 0
        ? (() => {
            const p = [];
            const pred = buildPgInPredicate('invoice_id', invIds, p);
            return pool.query(`SELECT * FROM invoice_items WHERE ${pred}`, p).then((r) => r.rows);
          })()
        : Promise.resolve([]),
      retIds.length > 0
        ? (() => {
            const p = [];
            const pred = buildPgInPredicate('return_id', retIds, p);
            return pool.query(`SELECT * FROM invoice_return_items WHERE ${pred}`, p).then((r) => r.rows);
          })()
        : Promise.resolve([]),
      origInvIdsNeeded.length > 0
        ? (() => {
            const p = [];
            const pred = buildPgInPredicate('id', origInvIdsNeeded, p);
            return pool.query(`SELECT id, sale_channel FROM invoices WHERE ${pred}`, p).then((r) => r.rows);
          })()
        : Promise.resolve([]),
      origInvIdsNeeded.length > 0
        ? (() => {
            const p = [];
            const pred = buildPgInPredicate('invoice_id', origInvIdsNeeded, p);
            return pool
              .query(`SELECT invoice_id, product_id, purchase_price_at_time FROM invoice_items WHERE ${pred}`, p)
              .then((r) => r.rows);
          })()
        : Promise.resolve([]),
    ]);

    const itemsByInv = new Map();
    for (const it of invItemRows) {
      const list = itemsByInv.get(it.invoice_id) || [];
      list.push({
        productId: it.product_id,
        productName: it.product_name,
        unit: it.unit,
        unitFactor: Number(it.unit_factor || 1),
        quantity: Number(it.quantity || 0),
        unitPrice: Number(it.unit_price || 0),
        regularUnitPrice:
          it.regular_unit_price !== null && it.regular_unit_price !== undefined
            ? Number(it.regular_unit_price)
            : Number(it.unit_price || 0),
        purchasePriceAtTime: Number(it.purchase_price_at_time || 0),
        discount: Number(it.discount || 0),
        offerDiscount: Number(it.offer_discount || 0),
        appliedOfferId: it.applied_offer_id || undefined,
        isFreeGift: Boolean(it.is_free_gift),
        giftSourceOfferId: it.gift_source_offer_id || undefined,
        total: Number(it.total || 0),
      });
      itemsByInv.set(it.invoice_id, list);
    }

    const retItemsByRet = new Map();
    for (const it of retItemRows) {
      const list = retItemsByRet.get(it.return_id) || [];
      list.push({
        productId: it.product_id,
        productName: it.product_name,
        unit: it.unit,
        unitFactor: Number(it.unit_factor || 1),
        quantity: Number(it.quantity || 0),
        unitPrice: Number(it.unit_price || 0),
        total: Number(it.total || 0),
      });
      retItemsByRet.set(it.return_id, list);
    }

    const extraOrigInvMap = new Map();
    for (const r of extraOrigInvRows) {
      extraOrigInvMap.set(r.id, {
        id: r.id,
        saleChannel: r.sale_channel === 'retail' ? 'retail' : 'wholesale',
        items: [],
      });
    }
    for (const it of extraOrigItemRows) {
      const invObj = extraOrigInvMap.get(it.invoice_id);
      if (invObj) {
        invObj.items.push({
          productId: it.product_id,
          purchasePriceAtTime: Number(it.purchase_price_at_time || 0),
        });
      }
    }

    return {
      products: prodRes.rows.map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        category: p.category || '',
        categoryId: p.category_id || undefined,
        brandId: p.brand_id || undefined,
        brand: p.brand || '',
        baseUnit: p.base_unit || 'قطعة',
        purchasePrice: Number(p.purchase_price || 0),
        sellingPrice: Number(p.selling_price || 0),
        wholesaleSellingPrice:
          p.wholesale_selling_price !== null && p.wholesale_selling_price !== undefined
            ? Number(p.wholesale_selling_price)
            : Number(p.selling_price || 0),
        retailSellingPrice:
          p.retail_selling_price !== null && p.retail_selling_price !== undefined
            ? Number(p.retail_selling_price)
            : Number(p.selling_price || 0),
        stockPerWarehouse: p.stock_per_warehouse || {},
        status: p.status || 'active',
        createdAt: isoTimestamp(p.created_at),
      })),
      invoices: invRes.rows.map((r) => ({
        id: r.id,
        invoiceNumber: r.invoice_number,
        type: r.type,
        status: r.status,
        date: isoDateOnly(r.date),
        saleChannel: r.sale_channel === 'retail' ? 'retail' : 'wholesale',
        customerId: r.customer_id || undefined,
        customerName: r.customer_name || (r.customer_id ? custNameMap.get(r.customer_id) || '' : ''),
        representativeId: r.representative_id || undefined,
        representativeName: r.representative_name || '',
        subtotal: Number(r.subtotal || 0),
        discountTotal: Number(r.discount_total || 0),
        taxTotal: Number(r.tax_total || 0),
        grandTotal: Number(r.grand_total || 0),
        offerDiscountTotal: Number(r.offer_discount_total || 0),
        cartOfferId: r.cart_offer_id || undefined,
        cartOfferDiscount: Number(r.cart_offer_discount || 0),
        appliedOfferIds: Array.isArray(r.applied_offer_ids) ? r.applied_offer_ids : [],
        appliedOffersSnapshot: Array.isArray(r.applied_offers_snapshot) ? r.applied_offers_snapshot : [],
        createdAt: isoTimestamp(r.created_at),
        items: itemsByInv.get(r.id) || [],
      })),
      invoiceReturns: retRes.rows.map((r) => ({
        id: r.id,
        returnNumber: r.return_number,
        type: r.type,
        originalInvoiceId: r.original_invoice_id || undefined,
        date: isoDateOnly(r.date),
        grandTotal: Number(r.grand_total || 0),
        createdAt: isoTimestamp(r.created_at),
        items: retItemsByRet.get(r.id) || [],
      })),
      extraOrigInvMap,
      collections: colRes.rows.map((c) => ({
        id: c.id,
        parentId: c.parent_id || null,
        name: c.name,
        imageUrl: c.image_url || '',
        isActive: c.is_active !== false,
        sortOrder: Number(c.sort_order || 0),
      })),
      collectionProducts: colProdRes.rows.map((cp) => ({
        collectionId: cp.collection_id,
        productId: cp.product_id,
      })),
      brands: brandRes.rows.map((b) => ({
        id: b.id,
        name: b.name,
        normalizedName: b.normalized_name || normalizeBrandKey(b.name),
        logoUrl: b.logo_url || '',
        isActive: b.is_active !== false,
        sortOrder: Number(b.sort_order || 0),
      })),
      offers: offerRes.rows.map((o) => ({
        id: o.id,
        title: o.title,
        internalName: o.internal_name || '',
        offerType: o.offer_type || 'single_product',
        discountType: o.discount_type || 'none',
        discountValue: Number(o.discount_value || 0),
        offerPrice: o.offer_price !== null && o.offer_price !== undefined ? Number(o.offer_price) : null,
        saleChannel: o.sale_channel || 'both',
        status: o.status || (o.is_active === false ? 'paused' : o.is_published === false ? 'draft' : 'published'),
        isActive: o.is_active !== false,
        isPublished: o.is_published !== false,
        usageCount: Number(o.usage_count || 0),
        maxTotalUses: o.max_total_uses !== null && o.max_total_uses !== undefined ? Number(o.max_total_uses) : null,
        startsAt: o.starts_at ? isoTimestamp(o.starts_at) : null,
        endsAt: o.ends_at ? isoTimestamp(o.ends_at) : null,
        createdAt: isoTimestamp(o.created_at),
      })),
      offerRedemptions: redempRes.rows.map((r) => ({
        id: r.id,
        offerId: r.offer_id,
        customerId: r.customer_id || undefined,
        customerName: r.customer_id ? custNameMap.get(r.customer_id) || '' : '',
        orderId: r.order_id || undefined,
        invoiceId: r.invoice_id || undefined,
        status: r.status || 'reserved',
        saleChannel: r.sale_channel === 'retail' ? 'retail' : 'wholesale',
        discountAmount: Number(r.discount_amount || 0),
        freeGiftCost: Number(r.free_gift_cost || 0),
        createdAt: isoTimestamp(r.created_at),
      })),
    };
  }

  // JSON Ledger Mode (100% feature parity)
  const db = readJsonDatabase();
  const invoices = (db.invoices || [])
    .filter((i) => i && i.type === 'sales' && i.status === 'confirmed')
    .filter((i) => (!minDate && !maxDate) || matchesDateRange(i.date, minDate, maxDate));
  const invoiceReturns = (db.invoiceReturns || [])
    .filter((r) => r && r.type === 'sales_return')
    .filter((r) => (!minDate && !maxDate) || matchesDateRange(r.date, minDate, maxDate));

  const extraOrigInvMap = new Map();
  const inPeriodInvIds = new Set(invoices.map((i) => i.id));
  for (const r of invoiceReturns) {
    if (r.originalInvoiceId && !inPeriodInvIds.has(r.originalInvoiceId)) {
      const orig = (db.invoices || []).find((i) => i.id === r.originalInvoiceId);
      if (orig) extraOrigInvMap.set(orig.id, orig);
    }
  }

  const jsonCustNameMap = new Map((db.customers || []).map((c) => [c.id, c.name || '']));
  return {
    products: (db.products || []).map((p) => ({
      ...p,
      purchasePrice: Number(p.purchasePrice || 0),
      sellingPrice: Number(p.sellingPrice || 0),
      wholesaleSellingPrice: Number(p.wholesaleSellingPrice ?? p.sellingPrice ?? 0),
      retailSellingPrice: Number(p.retailSellingPrice ?? p.sellingPrice ?? 0),
      stockPerWarehouse: p.stockPerWarehouse || {},
    })),
    invoices: invoices.map((i) => ({
      ...i,
      customerId: i.customerId || undefined,
      customerName: i.customerName || (i.customerId ? jsonCustNameMap.get(i.customerId) || '' : ''),
      representativeId: i.representativeId || undefined,
      representativeName: i.representativeName || '',
    })),
    invoiceReturns,
    extraOrigInvMap,
    collections: db.marketingCollections || [],
    collectionProducts: db.marketingCollectionProducts || [],
    brands: (db.marketingBrands || []).map((b) => ({
      ...b,
      normalizedName: b.normalizedName || normalizeBrandKey(b.name),
    })),
    offers: db.marketingOffers || [],
    offerRedemptions: (db.offerRedemptions || []).map((r) => ({
      ...r,
      customerName: r.customerName || (r.customerId ? jsonCustNameMap.get(r.customerId) || '' : ''),
    })),
  };
}

function createEmptyChannelMetrics() {
  return {
    confirmedInvoicesCount: 0,
    returnsCount: 0,
    paidUnits: 0,
    paidBaseQty: 0,
    freeGiftUnits: 0,
    freeGiftBaseQty: 0,
    returnedBaseQty: 0,
    netPaidBaseQty: 0,
    netTotalBaseQty: 0,
    grossSalesBeforeDiscounts: 0,
    itemOfferDiscounts: 0,
    cartOfferDiscounts: 0,
    manualDiscounts: 0,
    totalDiscounts: 0,
    taxTotal: 0,
    returnsTotal: 0,
    netRevenue: 0,
    paidCogs: 0,
    freeGiftCost: 0,
    returnedCogs: 0,
    netCogs: 0,
    grossProfit: 0,
    netProfit: 0,
    profitMarginPct: 0,
    averageOrderValue: 0,
  };
}

function finalizeChannelMetrics(m) {
  m.paidUnits = round3(m.paidUnits);
  m.paidBaseQty = round3(m.paidBaseQty);
  m.freeGiftUnits = round3(m.freeGiftUnits);
  m.freeGiftBaseQty = round3(m.freeGiftBaseQty);
  m.returnedBaseQty = round3(m.returnedBaseQty);
  m.netPaidBaseQty = round3(m.paidBaseQty - m.returnedBaseQty);
  m.netTotalBaseQty = round3(m.paidBaseQty + m.freeGiftBaseQty - m.returnedBaseQty);

  m.grossSalesBeforeDiscounts = round2(m.grossSalesBeforeDiscounts);
  m.itemOfferDiscounts = round2(m.itemOfferDiscounts);
  m.cartOfferDiscounts = round2(m.cartOfferDiscounts);
  m.manualDiscounts = round2(m.manualDiscounts);
  m.totalDiscounts = round2(m.totalDiscounts);
  m.taxTotal = round2(m.taxTotal);
  m.returnsTotal = round2(m.returnsTotal);

  m.paidCogs = round2(m.paidCogs);
  m.freeGiftCost = round2(m.freeGiftCost);
  m.returnedCogs = round2(m.returnedCogs);
  m.netCogs = round2(Math.max(0, m.paidCogs + m.freeGiftCost - m.returnedCogs));

  m.netRevenue = round2(m.netRevenue);
  m.grossProfit = round2(m.netRevenue - round2(Math.max(0, m.paidCogs - m.returnedCogs)));
  m.netProfit = round2(m.netRevenue - m.netCogs);
  m.profitMarginPct = m.netRevenue > 0 ? round2((m.netProfit / m.netRevenue) * 100) : 0;
  m.averageOrderValue =
    m.confirmedInvoicesCount > 0 ? round2(m.netRevenue / m.confirmedInvoicesCount) : 0;
  return m;
}

function aggregateWindowData({
  invoices = [],
  invoiceReturns = [],
  productMap,
  invoiceLookupMap,
  dateFrom = null,
  dateTo = null,
  allowedProductIds = null,
  saleChannelFilter = 'all',
  offerMap = new Map(),
  offerRedemptions = [],
}) {
  const channelStats = {
    wholesale: createEmptyChannelMetrics(),
    retail: createEmptyChannelMetrics(),
    combined: createEmptyChannelMetrics(),
  };

  // productId -> stats (following saleChannelFilter)
  const prodStats = new Map();
  const ensureProdStat = (pid, fallbackName = '') => {
    let s = prodStats.get(pid);
    if (!s) {
      const prod = productMap.get(pid);
      s = {
        productId: pid,
        productCode: prod?.code || '',
        productName: prod?.name || fallbackName || pid,
        category: prod?.category || '',
        brandId: prod?.brandId || undefined,
        brandName: prod?.brand || '',
        baseUnit: prod?.baseUnit || 'قطعة',
        paidBaseQty: 0,
        freeGiftBaseQty: 0,
        returnedBaseQty: 0,
        netPaidBaseQty: 0,
        netTotalBaseQty: 0,
        grossRevenue: 0,
        itemOfferDiscount: 0,
        allocatedCartAndInvDiscount: 0,
        returnedRevenue: 0,
        netRevenue: 0,
        paidCogs: 0,
        freeGiftCost: 0,
        returnedCogs: 0,
        netCogs: 0,
        netProfit: 0,
        wholesaleNetBaseQty: 0,
        retailNetBaseQty: 0,
        wholesaleNetRevenue: 0,
        retailNetRevenue: 0,
        invoiceIds: new Set(),
        soldBaseByInvId: new Map(),
        returnedBaseByInvId: new Map(),
      };
      prodStats.set(pid, s);
    }
    return s;
  };

  // Offer stats map (pre-seeded for every existing offer)
  const offerStats = new Map();
  const ensureOfferStat = (offerId) => {
    let o = offerStats.get(offerId);
    if (!o) {
      const def = offerMap.get(offerId);
      o = {
        offerId,
        title: def?.title || offerId,
        internalName: def?.internalName || '',
        offerType: def?.offerType || 'single_product',
        discountType: def?.discountType || 'none',
        saleChannel: def?.saleChannel || 'both',
        status: def?.status || 'published',
        isActive: def?.isActive !== false,
        isPublished: def?.isPublished !== false,
        startsAt: def?.startsAt || null,
        endsAt: def?.endsAt || null,
        maxTotalUses: def?.maxTotalUses ?? null,
        storedUsageCount: Number(def?.usageCount || 0),
        reservedRedemptionsCount: 0,
        appliedRedemptionsCount: 0,
        cancelledRedemptionsCount: 0,
        uniqueCustomers: new Set(),
        invoicedCount: 0,
        wholesaleInvoicedCount: 0,
        retailInvoicedCount: 0,
        invoiceIds: new Set(),
        revenueDriven: 0,
        invoiceTotalRevenue: 0,
        discountGiven: 0,
        freeGiftUnits: 0,
        freeGiftBaseUnits: 0,
        freeGiftCost: 0,
        freeGiftRetailValue: 0,
        cogsOnOfferLines: 0,
        returnsCountOnOfferInvoices: 0,
        returnsTotalOnOfferInvoices: 0,
        returnedCogsOnOfferInvoices: 0,
        itemsMap: new Map(),
        customersMap: new Map(),
        repsMap: new Map(),
        invoiceRecordsMap: new Map(),
      };
      offerStats.set(offerId, o);
    }
    return o;
  };
  for (const oid of offerMap.keys()) {
    ensureOfferStat(oid);
  }

  // Track invoice -> offer IDs for return attribution
  const offersUsedByInvoiceId = new Map();

  for (const inv of invoices) {
    if (inv.type !== 'sales' || inv.status !== 'confirmed') continue;
    if ((dateFrom || dateTo) && !matchesDateRange(inv.date, dateFrom, dateTo)) continue;

    const invChannel = inv.saleChannel === 'retail' ? 'retail' : 'wholesale';
    const matchesChannel = saleChannelFilter === 'all' || invChannel === saleChannelFilter;
    const allItems = Array.isArray(inv.items) ? inv.items : [];
    const items = allowedProductIds
      ? allItems.filter((it) => allowedProductIds.has(it.productId))
      : allItems;
    if (items.length === 0) continue;

    // Proportional ratio if product scope is filtered by collection/brand
    const allPaidNetSum = allItems
      .filter((it) => !it.isFreeGift)
      .reduce(
        (s, it) =>
          s + round2(it.total ?? Math.max(0, Number(it.unitPrice || 0) * Number(it.quantity || 0) - Number(it.discount || 0))),
        0
      );
    const filteredPaidNetSum = items
      .filter((it) => !it.isFreeGift)
      .reduce(
        (s, it) =>
          s + round2(it.total ?? Math.max(0, Number(it.unitPrice || 0) * Number(it.quantity || 0) - Number(it.discount || 0))),
        0
      );
    const scopeRatio =
      !allowedProductIds || allPaidNetSum <= 0
        ? 1
        : Math.min(1, Math.max(0, filteredPaidNetSum / allPaidNetSum));

    const extraInvDiscFull = Math.max(0, round2(allPaidNetSum - Number(inv.grandTotal || 0)));
    const scopedExtraInvDisc = round2(extraInvDiscFull * scopeRatio);
    const scopedCartOfferDisc = round2(Number(inv.cartOfferDiscount || 0) * scopeRatio);
    const scopedTax = round2(Number(inv.taxTotal || 0) * scopeRatio);
    const scopedNetInvRevenue = allowedProductIds
      ? round2(filteredPaidNetSum - scopedExtraInvDisc + scopedTax)
      : round2(Number(inv.grandTotal || 0));

    let invRegularPaidSum = 0;
    let invItemOfferDiscSum = 0;
    let invManualDiscSum = 0;
    let invPaidUnits = 0;
    let invPaidBaseQty = 0;
    let invGiftUnits = 0;
    let invGiftBaseQty = 0;
    let invPaidCogs = 0;
    let invGiftCost = 0;

    // Track per-offer discount already credited on item rows in this invoice
    const creditedOfferDiscountInInv = new Map();
    const touchedOffersInInv = new Set();

    for (const it of items) {
      const prod = productMap.get(it.productId);
      const qty = Number(it.quantity || 0);
      const uf = Math.max(0.001, Number(it.unitFactor || 1));
      const baseQty = round3(qty * uf);
      const costPerBase =
        Number(it.purchasePriceAtTime || 0) > 0
          ? Number(it.purchasePriceAtTime)
          : Number(prod?.purchasePrice || 0);
      const lineCogs = round2(costPerBase * baseQty);

      if (it.isFreeGift) {
        invGiftUnits = round3(invGiftUnits + qty);
        invGiftBaseQty = round3(invGiftBaseQty + baseQty);
        invGiftCost = round2(invGiftCost + lineCogs);

        if (matchesChannel) {
          const ps = ensureProdStat(it.productId, it.productName);
          ps.freeGiftBaseQty = round3(ps.freeGiftBaseQty + baseQty);
          ps.freeGiftCost = round2(ps.freeGiftCost + lineCogs);
          ps.invoiceIds.add(inv.id);
          ps.soldBaseByInvId.set(inv.id, round3((ps.soldBaseByInvId.get(inv.id) || 0) + baseQty));
          if (invChannel === 'retail') ps.retailNetBaseQty = round3(ps.retailNetBaseQty + baseQty);
          else ps.wholesaleNetBaseQty = round3(ps.wholesaleNetBaseQty + baseQty);

          const giftOfferId = it.giftSourceOfferId || it.appliedOfferId;
          if (giftOfferId) {
            touchedOffersInInv.add(giftOfferId);
            const os = ensureOfferStat(giftOfferId);
            const retailUnitGift = Number(
              it.regularUnitPrice ||
                (invChannel === 'retail'
                  ? prod?.retailSellingPrice ?? prod?.sellingPrice
                  : prod?.wholesaleSellingPrice ?? prod?.sellingPrice) ||
                0
            );
            const giftRetailVal = round2(retailUnitGift * qty);
            os.freeGiftUnits = round3(os.freeGiftUnits + qty);
            os.freeGiftBaseUnits = round3(os.freeGiftBaseUnits + baseQty);
            os.freeGiftCost = round2(os.freeGiftCost + lineCogs);
            os.freeGiftRetailValue = round2(os.freeGiftRetailValue + giftRetailVal);
            const itemKey = `${it.productId}::${String(it.unit || prod?.baseUnit || 'قطعة')}`;
            const curItem = os.itemsMap.get(itemKey) || {
              productId: it.productId,
              productName: it.productName || prod?.name || '',
              unit: String(it.unit || prod?.baseUnit || 'قطعة'),
              paidQty: 0,
              freeGiftQty: 0,
              revenue: 0,
              cost: 0,
              savings: 0,
            };
            curItem.freeGiftQty = round3(curItem.freeGiftQty + qty);
            curItem.cost = round2(curItem.cost + lineCogs);
            curItem.savings = round2(curItem.savings + giftRetailVal);
            os.itemsMap.set(itemKey, curItem);
          }
        }
        continue;
      }

      const unitPrice = round2(it.unitPrice || 0);
      const regularUnitPrice =
        it.regularUnitPrice !== undefined && it.regularUnitPrice !== null
          ? round2(it.regularUnitPrice)
          : unitPrice;
      const lineNetBeforeCart = round2(
        it.total ?? Math.max(0, unitPrice * qty - Number(it.discount || 0))
      );
      const lineRegularTotal = round2(Math.max(regularUnitPrice, unitPrice) * qty);
      const explicitOfferDisc = round2(Number(it.offerDiscount || 0));
      const impliedOfferDisc =
        explicitOfferDisc > 0
          ? explicitOfferDisc
          : lineRegularTotal > lineNetBeforeCart + 0.009
          ? round2(lineRegularTotal - lineNetBeforeCart)
          : 0;
      const manualLineDisc =
        explicitOfferDisc > 0 ? 0 : round2(Number(it.discount || 0));

      const shareExtraDisc =
        filteredPaidNetSum > 0 && scopedExtraInvDisc > 0
          ? round2((lineNetBeforeCart / filteredPaidNetSum) * scopedExtraInvDisc)
          : 0;
      const netLineFinal = round2(lineNetBeforeCart - shareExtraDisc);

      invRegularPaidSum = round2(invRegularPaidSum + lineRegularTotal);
      invItemOfferDiscSum = round2(invItemOfferDiscSum + impliedOfferDisc);
      invManualDiscSum = round2(invManualDiscSum + manualLineDisc);
      invPaidUnits = round3(invPaidUnits + qty);
      invPaidBaseQty = round3(invPaidBaseQty + baseQty);
      invPaidCogs = round2(invPaidCogs + lineCogs);

      if (matchesChannel) {
        const ps = ensureProdStat(it.productId, it.productName);
        ps.paidBaseQty = round3(ps.paidBaseQty + baseQty);
        ps.grossRevenue = round2(ps.grossRevenue + lineRegularTotal);
        ps.itemOfferDiscount = round2(ps.itemOfferDiscount + impliedOfferDisc);
        ps.allocatedCartAndInvDiscount = round2(ps.allocatedCartAndInvDiscount + shareExtraDisc + manualLineDisc);
        ps.netRevenue = round2(ps.netRevenue + netLineFinal);
        ps.paidCogs = round2(ps.paidCogs + lineCogs);
        ps.invoiceIds.add(inv.id);
        ps.soldBaseByInvId.set(inv.id, round3((ps.soldBaseByInvId.get(inv.id) || 0) + baseQty));
        if (invChannel === 'retail') {
          ps.retailNetBaseQty = round3(ps.retailNetBaseQty + baseQty);
          ps.retailNetRevenue = round2(ps.retailNetRevenue + netLineFinal);
        } else {
          ps.wholesaleNetBaseQty = round3(ps.wholesaleNetBaseQty + baseQty);
          ps.wholesaleNetRevenue = round2(ps.wholesaleNetRevenue + netLineFinal);
        }

        if (it.appliedOfferId) {
          touchedOffersInInv.add(it.appliedOfferId);
          const os = ensureOfferStat(it.appliedOfferId);
          os.revenueDriven = round2(os.revenueDriven + netLineFinal);
          os.discountGiven = round2(os.discountGiven + impliedOfferDisc);
          os.cogsOnOfferLines = round2(os.cogsOnOfferLines + lineCogs);
          creditedOfferDiscountInInv.set(
            it.appliedOfferId,
            round2((creditedOfferDiscountInInv.get(it.appliedOfferId) || 0) + impliedOfferDisc)
          );
          const itemKey = `${it.productId}::${String(it.unit || prod?.baseUnit || 'قطعة')}`;
          const curItem = os.itemsMap.get(itemKey) || {
            productId: it.productId,
            productName: it.productName || prod?.name || '',
            unit: String(it.unit || prod?.baseUnit || 'قطعة'),
            paidQty: 0,
            freeGiftQty: 0,
            revenue: 0,
            cost: 0,
            savings: 0,
          };
          curItem.paidQty = round3(curItem.paidQty + qty);
          curItem.revenue = round2(curItem.revenue + netLineFinal);
          curItem.cost = round2(curItem.cost + lineCogs);
          curItem.savings = round2(curItem.savings + impliedOfferDisc);
          os.itemsMap.set(itemKey, curItem);
        }
      }
    }

    const extraManualDisc = round2(Math.max(0, scopedExtraInvDisc - scopedCartOfferDisc));
    const totalInvManualDisc = round2(invManualDiscSum + extraManualDisc);
    const totalInvDiscounts = round2(invItemOfferDiscSum + scopedCartOfferDisc + totalInvManualDisc);

    // Record channel metrics for both the specific channel and combined
    for (const targetBucket of [channelStats[invChannel], channelStats.combined]) {
      targetBucket.confirmedInvoicesCount += 1;
      targetBucket.paidUnits = round3(targetBucket.paidUnits + invPaidUnits);
      targetBucket.paidBaseQty = round3(targetBucket.paidBaseQty + invPaidBaseQty);
      targetBucket.freeGiftUnits = round3(targetBucket.freeGiftUnits + invGiftUnits);
      targetBucket.freeGiftBaseQty = round3(targetBucket.freeGiftBaseQty + invGiftBaseQty);
      targetBucket.grossSalesBeforeDiscounts = round2(
        targetBucket.grossSalesBeforeDiscounts + invRegularPaidSum
      );
      targetBucket.itemOfferDiscounts = round2(targetBucket.itemOfferDiscounts + invItemOfferDiscSum);
      targetBucket.cartOfferDiscounts = round2(targetBucket.cartOfferDiscounts + scopedCartOfferDisc);
      targetBucket.manualDiscounts = round2(targetBucket.manualDiscounts + totalInvManualDisc);
      targetBucket.totalDiscounts = round2(targetBucket.totalDiscounts + totalInvDiscounts);
      targetBucket.taxTotal = round2(targetBucket.taxTotal + scopedTax);
      targetBucket.netRevenue = round2(targetBucket.netRevenue + scopedNetInvRevenue);
      targetBucket.paidCogs = round2(targetBucket.paidCogs + invPaidCogs);
      targetBucket.freeGiftCost = round2(targetBucket.freeGiftCost + invGiftCost);
    }

    if (matchesChannel) {
      const cartSnapEntries = (inv.appliedOffersSnapshot || []).filter(
        (s) => s?.offerId && s?.offerType === 'cart_total'
      );
      if (cartSnapEntries.length > 0) {
        const snapCartTotal = cartSnapEntries.reduce((s, e) => s + Number(e.discountAmount || 0), 0);
        for (const snap of cartSnapEntries) {
          const oid = String(snap.offerId).trim();
          touchedOffersInInv.add(oid);
          const os = ensureOfferStat(oid);
          const shareRev =
            cartSnapEntries.length === 1
              ? scopedNetInvRevenue
              : snapCartTotal > 0
              ? round2((scopedNetInvRevenue * Number(snap.discountAmount || 0)) / cartSnapEntries.reduce((s, e) => s + Number(e.discountAmount || 0), 0))
              : round2(scopedNetInvRevenue / cartSnapEntries.length);
          const discAmt = round2(Number(snap.discountAmount || 0) * scopeRatio);
          os.revenueDriven = round2(os.revenueDriven + shareRev);
          os.discountGiven = round2(os.discountGiven + discAmt);
          creditedOfferDiscountInInv.set(
            oid,
            round2((creditedOfferDiscountInInv.get(oid) || 0) + discAmt)
          );
        }
      } else if (inv.cartOfferId) {
        touchedOffersInInv.add(inv.cartOfferId);
        const os = ensureOfferStat(inv.cartOfferId);
        os.revenueDriven = round2(os.revenueDriven + scopedNetInvRevenue);
        os.discountGiven = round2(os.discountGiven + scopedCartOfferDisc);
        creditedOfferDiscountInInv.set(
          inv.cartOfferId,
          round2((creditedOfferDiscountInInv.get(inv.cartOfferId) || 0) + scopedCartOfferDisc)
        );
      }

      for (const snap of inv.appliedOffersSnapshot || []) {
        const oid = String(snap?.offerId || '').trim();
        if (!oid) continue;
        touchedOffersInInv.add(oid);
        const os = ensureOfferStat(oid);
        if (!creditedOfferDiscountInInv.has(oid) && Number(snap.discountAmount || 0) > 0) {
          const dAmt = round2(Number(snap.discountAmount || 0) * scopeRatio);
          os.discountGiven = round2(os.discountGiven + dAmt);
          creditedOfferDiscountInInv.set(oid, dAmt);
        }
      }

      for (const oid of inv.appliedOfferIds || []) {
        if (oid) touchedOffersInInv.add(oid);
      }

      const invCogsTotal = round2(invPaidCogs + invGiftCost);
      const cartOfferIdsInInv = new Set();
      if (cartSnapEntries.length > 0) {
        for (const s of cartSnapEntries) cartOfferIdsInInv.add(String(s.offerId).trim());
      } else if (inv.cartOfferId) {
        cartOfferIdsInInv.add(String(inv.cartOfferId).trim());
      }

      for (const oid of touchedOffersInInv) {
        const os = ensureOfferStat(oid);
        // For cart-level or free-gift (buy_x_get_y) offers without paid-line appliedOfferId attribution,
        // match paid revenue and paid COGS cleanly so profit is never overstated or zeroed out.
        const hasPaidLineAttribution = items.some(
          (it) => !it.isFreeGift && it.appliedOfferId === oid
        );
        const hasGiftLineAttribution = items.some(
          (it) => it.isFreeGift && (it.giftSourceOfferId === oid || it.appliedOfferId === oid)
        );
        if (!hasPaidLineAttribution && (cartOfferIdsInInv.has(oid) || hasGiftLineAttribution)) {
          os.cogsOnOfferLines = round2(os.cogsOnOfferLines + invPaidCogs);
          if (!cartOfferIdsInInv.has(oid) && hasGiftLineAttribution) {
            os.revenueDriven = round2(os.revenueDriven + scopedNetInvRevenue);
          }
        }

        if (!os.invoiceIds.has(inv.id)) {
          os.invoiceIds.add(inv.id);
          os.invoicedCount += 1;
          if (invChannel === 'retail') os.retailInvoicedCount += 1;
          else os.wholesaleInvoicedCount += 1;
          os.invoiceTotalRevenue = round2(os.invoiceTotalRevenue + scopedNetInvRevenue);

          const custKey = inv.customerId || inv.customerName || 'walkin';
          const custName = inv.customerName || 'عميل نقدي';
          if (inv.customerId) os.uniqueCustomers.add(inv.customerId);
          const curCust = os.customersMap.get(custKey) || {
            customerId: inv.customerId || '',
            customerName: custName,
            invoicesCount: 0,
            totalRevenue: 0,
            savings: 0,
          };
          curCust.invoicesCount += 1;
          curCust.totalRevenue = round2(curCust.totalRevenue + scopedNetInvRevenue);
          curCust.savings = round2(curCust.savings + (creditedOfferDiscountInInv.get(oid) || 0));
          os.customersMap.set(custKey, curCust);

          const repKey = inv.representativeId || inv.representativeName || 'direct';
          const repName = inv.representativeName || 'بيع مباشر';
          const curRep = os.repsMap.get(repKey) || {
            representativeId: inv.representativeId || '',
            representativeName: repName,
            invoicesCount: 0,
            totalRevenue: 0,
          };
          curRep.invoicesCount += 1;
          curRep.totalRevenue = round2(curRep.totalRevenue + scopedNetInvRevenue);
          os.repsMap.set(repKey, curRep);

          os.invoiceRecordsMap.set(inv.id, {
            invoiceId: inv.id,
            invoiceNumber: inv.invoiceNumber || inv.id,
            date: inv.date,
            saleChannel: invChannel,
            customerId: inv.customerId || '',
            customerName: custName,
            representativeId: inv.representativeId || '',
            representativeName: repName,
            offerDiscount: round2(creditedOfferDiscountInInv.get(oid) || 0),
            invoiceTotal: scopedNetInvRevenue,
            invoiceCost: invCogsTotal,
            returnsTotal: 0,
          });
        }
      }
      if (touchedOffersInInv.size > 0) {
        offersUsedByInvoiceId.set(inv.id, Array.from(touchedOffersInInv));
      }
    }
  }

  // Subtract approved/recorded sales_returns in the period
  for (const ret of invoiceReturns) {
    if (ret.type !== 'sales_return') continue;
    if ((dateFrom || dateTo) && !matchesDateRange(ret.date, dateFrom, dateTo)) continue;

    const origInv = ret.originalInvoiceId ? invoiceLookupMap.get(ret.originalInvoiceId) : null;
    const retChannel = origInv?.saleChannel === 'retail' ? 'retail' : 'wholesale';
    const matchesChannel = saleChannelFilter === 'all' || retChannel === saleChannelFilter;

    const allRetItems = Array.isArray(ret.items) ? ret.items : [];
    const retItems = allowedProductIds
      ? allRetItems.filter((it) => allowedProductIds.has(it.productId))
      : allRetItems;
    if (retItems.length === 0) continue;

    let retBaseQtySum = 0;
    let retCogsSum = 0;
    let retItemsTotal = 0;

    for (const it of retItems) {
      const prod = productMap.get(it.productId);
      const qty = Number(it.quantity || 0);
      const uf = Math.max(0.001, Number(it.unitFactor || 1));
      const baseQty = round3(qty * uf);
      const lineTotal = round2(it.total ?? Number(it.unitPrice || 0) * qty);
      const origItem = origInv?.items?.find((x) => x.productId === it.productId);
      const costPerBase =
        Number(origItem?.purchasePriceAtTime || 0) > 0
          ? Number(origItem.purchasePriceAtTime)
          : Number(prod?.purchasePrice || 0);
      const lineCost = round2(costPerBase * baseQty);

      retBaseQtySum = round3(retBaseQtySum + baseQty);
      retCogsSum = round2(retCogsSum + lineCost);
      retItemsTotal = round2(retItemsTotal + lineTotal);

      if (matchesChannel) {
        const ps = ensureProdStat(it.productId, it.productName);
        ps.returnedBaseQty = round3(ps.returnedBaseQty + baseQty);
        ps.returnedRevenue = round2(ps.returnedRevenue + lineTotal);
        ps.returnedCogs = round2(ps.returnedCogs + lineCost);
        if (ret.originalInvoiceId) {
          ps.returnedBaseByInvId.set(
            ret.originalInvoiceId,
            round3((ps.returnedBaseByInvId.get(ret.originalInvoiceId) || 0) + baseQty)
          );
        }
        if (retChannel === 'retail') {
          ps.retailNetBaseQty = round3(ps.retailNetBaseQty - baseQty);
          ps.retailNetRevenue = round2(ps.retailNetRevenue - lineTotal);
        } else {
          ps.wholesaleNetBaseQty = round3(ps.wholesaleNetBaseQty - baseQty);
          ps.wholesaleNetRevenue = round2(ps.wholesaleNetRevenue - lineTotal);
        }
      }
    }

    const retValToDeduct = allowedProductIds ? retItemsTotal : round2(Number(ret.grandTotal || retItemsTotal));
    for (const targetBucket of [channelStats[retChannel], channelStats.combined]) {
      targetBucket.returnsCount += 1;
      targetBucket.returnedBaseQty = round3(targetBucket.returnedBaseQty + retBaseQtySum);
      targetBucket.returnsTotal = round2(targetBucket.returnsTotal + retValToDeduct);
      targetBucket.netRevenue = round2(targetBucket.netRevenue - retValToDeduct);
      targetBucket.returnedCogs = round2(targetBucket.returnedCogs + retCogsSum);
    }

    if (matchesChannel && ret.originalInvoiceId && offersUsedByInvoiceId.has(ret.originalInvoiceId)) {
      for (const oid of offersUsedByInvoiceId.get(ret.originalInvoiceId)) {
        const os = ensureOfferStat(oid);
        os.returnsCountOnOfferInvoices += 1;
        os.returnsTotalOnOfferInvoices = round2(os.returnsTotalOnOfferInvoices + retValToDeduct);
        os.returnedCogsOnOfferInvoices = round2(os.returnedCogsOnOfferInvoices + retCogsSum);
        const rec = os.invoiceRecordsMap.get(ret.originalInvoiceId);
        if (rec) {
          rec.returnsTotal = round2(rec.returnsTotal + retValToDeduct);
        }
      }
    }
  }

  // Merge offer_redemptions lifecycle stats (period + channel scoped where applicable)
  for (const r of offerRedemptions) {
    if (!r?.offerId) continue;
    if ((dateFrom || dateTo) && r.createdAt && !matchesDateRange(isoDateOnly(r.createdAt), dateFrom, dateTo)) {
      continue;
    }
    const rChan = r.saleChannel === 'retail' ? 'retail' : 'wholesale';
    if (saleChannelFilter !== 'all' && rChan !== saleChannelFilter) continue;
    const os = ensureOfferStat(r.offerId);
    if (r.status === 'reserved') os.reservedRedemptionsCount += 1;
    else if (r.status === 'applied') os.appliedRedemptionsCount += 1;
    else if (r.status === 'cancelled') os.cancelledRedemptionsCount += 1;
    if (r.customerId && (r.status === 'reserved' || r.status === 'applied')) {
      os.uniqueCustomers.add(r.customerId);
      if (!os.customersMap.has(r.customerId)) {
        os.customersMap.set(r.customerId, {
          customerId: r.customerId,
          customerName: r.customerName || r.customerId,
          invoicesCount: 0,
          totalRevenue: 0,
          savings: 0,
        });
      }
    }
  }

  // Finalize product stats
  for (const ps of prodStats.values()) {
    ps.netPaidBaseQty = round3(ps.paidBaseQty - ps.returnedBaseQty);
    ps.netTotalBaseQty = round3(ps.paidBaseQty + ps.freeGiftBaseQty - ps.returnedBaseQty);
    ps.netRevenue = round2(ps.netRevenue - ps.returnedRevenue);
    ps.netCogs = round2(Math.max(0, ps.paidCogs + ps.freeGiftCost - ps.returnedCogs));
    ps.netProfit = round2(ps.netRevenue - ps.netCogs);

    let netInvoiceCount = 0;
    for (const invId of ps.invoiceIds) {
      const soldB = Number(ps.soldBaseByInvId.get(invId) || 0);
      const retB = Number(ps.returnedBaseByInvId.get(invId) || 0);
      if (soldB - retB > 0.0001) {
        netInvoiceCount += 1;
      }
    }
    ps.confirmedInvoiceCount = ps.invoiceIds.size;
    ps.netInvoiceCount = netInvoiceCount;
  }

  finalizeChannelMetrics(channelStats.wholesale);
  finalizeChannelMetrics(channelStats.retail);
  finalizeChannelMetrics(channelStats.combined);

  return {
    channelStats,
    prodStats,
    offerStats,
  };
}

function buildPublicProductRankRow(ps, prod) {
  return {
    productId: ps.productId,
    productCode: ps.productCode || prod?.code || '',
    productName: ps.productName || prod?.name || '',
    category: ps.category || prod?.category || '',
    brandId: ps.brandId || prod?.brandId || undefined,
    brandName: ps.brandName || prod?.brand || '',
    baseUnit: ps.baseUnit || prod?.baseUnit || 'قطعة',
    paidBaseQty: ps.paidBaseQty,
    freeGiftBaseQty: ps.freeGiftBaseQty,
    returnedBaseQty: ps.returnedBaseQty,
    netSoldBaseQty: ps.netPaidBaseQty,
    netTotalBaseQty: ps.netTotalBaseQty,
    confirmedInvoiceCount: ps.confirmedInvoiceCount,
    netInvoiceCount: ps.netInvoiceCount,
    grossRevenue: ps.grossRevenue,
    itemOfferDiscount: ps.itemOfferDiscount,
    netRevenue: ps.netRevenue,
    netCogs: ps.netCogs,
    freeGiftCost: ps.freeGiftCost,
    netProfit: ps.netProfit,
    profitMarginPct: ps.netRevenue > 0 ? round2((ps.netProfit / ps.netRevenue) * 100) : 0,
    wholesaleNetBaseQty: round3(ps.wholesaleNetBaseQty),
    retailNetBaseQty: round3(ps.retailNetBaseQty),
    wholesaleNetRevenue: round2(ps.wholesaleNetRevenue),
    retailNetRevenue: round2(ps.retailNetRevenue),
  };
}

function redactAnalyticsForViewer(payload, canViewProfit) {
  if (canViewProfit) return payload;
  const redactMetric = (m) => {
    if (!m) return m;
    const copy = { ...m };
    delete copy.paidCogs;
    delete copy.freeGiftCost;
    delete copy.returnedCogs;
    delete copy.netCogs;
    delete copy.grossProfit;
    delete copy.netProfit;
    delete copy.profitMarginPct;
    return copy;
  };
  const redactProdRow = (r) => {
    const copy = { ...r };
    delete copy.netCogs;
    delete copy.freeGiftCost;
    delete copy.netProfit;
    delete copy.profitMarginPct;
    return copy;
  };
  return {
    ...payload,
    canViewFinancialProfit: false,
    summary: redactMetric(payload.summary),
    channelBreakdown: {
      wholesale: redactMetric(payload.channelBreakdown.wholesale),
      retail: redactMetric(payload.channelBreakdown.retail),
      combined: redactMetric(payload.channelBreakdown.combined),
    },
    bestSellers: (payload.bestSellers || []).map(redactProdRow),
    mostRequested: (payload.mostRequested || []).map(redactProdRow),
    fastestGrowing: (payload.fastestGrowing || []).map(redactProdRow),
    bestSellersByCollection: (payload.bestSellersByCollection || []).map((c) => ({
      ...c,
      topProducts: (c.topProducts || []).map(redactProdRow),
    })),
    bestSellersByBrand: (payload.bestSellersByBrand || []).map((b) => ({
      ...b,
      topProducts: (b.topProducts || []).map(redactProdRow),
    })),
    newArrivals: (payload.newArrivals || []).map(redactProdRow),
    offerPerformance: (payload.offerPerformance || []).map((o) => {
      const copy = { ...o };
      delete copy.freeGiftCost;
      delete copy.cogsOnOfferLines;
      delete copy.returnedCogsOnOfferInvoices;
      delete copy.totalCost;
      delete copy.actualProfit;
      delete copy.profitMarginPct;
      delete copy.totalPromoCost;
      if (Array.isArray(copy.itemsSold)) {
        copy.itemsSold = copy.itemsSold.map((it) => {
          const ic = { ...it };
          delete ic.cost;
          return ic;
        });
      }
      if (Array.isArray(copy.invoices)) {
        copy.invoices = copy.invoices.map((inv) => {
          const iv = { ...inv };
          delete iv.invoiceCost;
          return iv;
        });
      }
      return copy;
    }),
  };
}

export async function getStoreAnalytics(filters = {}, actor = null) {
  const saleChannel =
    filters.saleChannel === 'wholesale' || filters.saleChannel === 'retail'
      ? filters.saleChannel
      : 'all';
  const collectionId =
    filters.collectionId && filters.collectionId !== 'all' ? String(filters.collectionId).trim() : null;
  const brandId =
    filters.brandId && filters.brandId !== 'all' ? String(filters.brandId).trim() : null;
  const limit = Math.min(50, Math.max(1, Number(filters.limit || 12)));

  const windows = resolveAnalyticsDateWindows(filters);
  const queryMinDate = windows.allTime
    ? null
    : windows.hasComparisonPeriod
    ? windows.prevFrom
    : windows.dateFrom;
  const queryMaxDate = windows.allTime ? null : windows.dateTo;

  const raw = await loadAnalyticsRawDataset({
    minDate: queryMinDate,
    maxDate: queryMaxDate,
  });

  const productMap = new Map(raw.products.map((p) => [p.id, p]));
  const activeProductIds = new Set(
    raw.products.filter((p) => p.status === 'active').map((p) => p.id)
  );
  const { colById, recursiveByCol } = buildCollectionHierarchy(
    raw.collections,
    raw.collectionProducts,
    null
  );
  const brandMap = new Map(raw.brands.map((b) => [b.id, b]));
  const offerMap = new Map(raw.offers.map((o) => [o.id, o]));

  const invoiceLookupMap = new Map(raw.extraOrigInvMap || []);
  for (const inv of raw.invoices) {
    invoiceLookupMap.set(inv.id, inv);
  }

  // Optional collection / brand filtering of product universe
  let allowedProductIds = null;
  if (collectionId && colById.has(collectionId)) {
    allowedProductIds = new Set(recursiveByCol.get(collectionId) || []);
  }
  if (brandId) {
    const brandObj = brandMap.get(brandId);
    const brandNorm = brandObj ? brandObj.normalizedName || normalizeBrandKey(brandObj.name) : '';
    const brandSet = new Set();
    for (const p of raw.products) {
      const pNorm = normalizeBrandKey(p.brand);
      if (p.brandId === brandId || (brandNorm && pNorm === brandNorm)) {
        brandSet.add(p.id);
      }
    }
    if (allowedProductIds) {
      allowedProductIds = new Set(Array.from(allowedProductIds).filter((pid) => brandSet.has(pid)));
    } else {
      allowedProductIds = brandSet;
    }
  }

  const currentAgg = aggregateWindowData({
    invoices: raw.invoices,
    invoiceReturns: raw.invoiceReturns,
    productMap,
    invoiceLookupMap,
    dateFrom: windows.dateFrom,
    dateTo: windows.dateTo,
    allowedProductIds,
    saleChannelFilter: saleChannel,
    offerMap,
    offerRedemptions: raw.offerRedemptions,
  });

  const previousAgg = windows.hasComparisonPeriod
    ? aggregateWindowData({
        invoices: raw.invoices,
        invoiceReturns: raw.invoiceReturns,
        productMap,
        invoiceLookupMap,
        dateFrom: windows.prevFrom,
        dateTo: windows.prevTo,
        allowedProductIds,
        saleChannelFilter: saleChannel,
        offerMap,
        offerRedemptions: [],
      })
    : null;

  const activeFilterSummary =
    saleChannel === 'all'
      ? currentAgg.channelStats.combined
      : currentAgg.channelStats[saleChannel];

  // 1. Best sellers by net quantity after approved returns
  const bestSellers = Array.from(currentAgg.prodStats.values())
    .filter((ps) => ps.netTotalBaseQty > 0)
    .sort((a, b) => {
      if (b.netPaidBaseQty !== a.netPaidBaseQty) return b.netPaidBaseQty - a.netPaidBaseQty;
      if (b.netTotalBaseQty !== a.netTotalBaseQty) return b.netTotalBaseQty - a.netTotalBaseQty;
      return b.netRevenue - a.netRevenue;
    })
    .slice(0, limit)
    .map((ps) => buildPublicProductRankRow(ps, productMap.get(ps.productId)));

  // 2. Most requested by distinct confirmed invoices (where net qty > 0)
  const mostRequested = Array.from(currentAgg.prodStats.values())
    .filter((ps) => ps.netInvoiceCount > 0)
    .sort((a, b) => {
      if (b.netInvoiceCount !== a.netInvoiceCount) return b.netInvoiceCount - a.netInvoiceCount;
      if (b.netTotalBaseQty !== a.netTotalBaseQty) return b.netTotalBaseQty - a.netTotalBaseQty;
      return b.netRevenue - a.netRevenue;
    })
    .slice(0, limit)
    .map((ps) => buildPublicProductRankRow(ps, productMap.get(ps.productId)));

  // 3. Fastest growing compared to previous equal-length period (honest real delta only)
  const fastestGrowing = [];
  if (windows.hasComparisonPeriod && previousAgg) {
    for (const ps of currentAgg.prodStats.values()) {
      const curQty = ps.netPaidBaseQty > 0 ? ps.netPaidBaseQty : ps.netTotalBaseQty;
      if (curQty <= 0) continue;
      const prevPs = previousAgg.prodStats.get(ps.productId);
      const prevQty = prevPs ? Math.max(0, prevPs.netPaidBaseQty > 0 ? prevPs.netPaidBaseQty : prevPs.netTotalBaseQty) : 0;
      const deltaQty = round3(curQty - prevQty);
      if (deltaQty <= 0) continue;

      const curRev = ps.netRevenue;
      const prevRev = prevPs ? prevPs.netRevenue : 0;
      const growthPercent =
        prevQty > 0 ? round2(((curQty - prevQty) / prevQty) * 100) : null;

      fastestGrowing.push({
        ...buildPublicProductRankRow(ps, productMap.get(ps.productId)),
        previousNetSoldBaseQty: round3(prevQty),
        previousNetRevenue: round2(prevRev),
        growthDeltaQty: deltaQty,
        growthDeltaRevenue: round2(curRev - prevRev),
        growthPercent,
        isNewGrowthInPeriod: prevQty === 0,
      });
    }
    fastestGrowing.sort((a, b) => {
      // Prioritize items with an actual measurable prior baseline & positive growth% first, then new growth delta
      const aHasBase = a.growthPercent !== null ? 1 : 0;
      const bHasBase = b.growthPercent !== null ? 1 : 0;
      if (bHasBase !== aHasBase) return bHasBase - aHasBase;
      if (a.growthPercent !== null && b.growthPercent !== null && b.growthPercent !== a.growthPercent) {
        return b.growthPercent - a.growthPercent;
      }
      if (b.growthDeltaQty !== a.growthDeltaQty) return b.growthDeltaQty - a.growthDeltaQty;
      return b.growthDeltaRevenue - a.growthDeltaRevenue;
    });
  }
  const fastestGrowingTop = fastestGrowing.slice(0, limit);

  // 4A. Best sellers per marketing collection
  const bestSellersByCollection = [];
  for (const col of raw.collections) {
    if (!col || col.isActive === false) continue;
    if (collectionId && col.id !== collectionId) continue;
    const pidSet = recursiveByCol.get(col.id) || new Set();
    const ranked = [];
    let colNetQty = 0;
    let colNetRev = 0;
    for (const pid of pidSet) {
      const ps = currentAgg.prodStats.get(pid);
      if (!ps || ps.netTotalBaseQty <= 0) continue;
      colNetQty = round3(colNetQty + ps.netTotalBaseQty);
      colNetRev = round2(colNetRev + ps.netRevenue);
      ranked.push(buildPublicProductRankRow(ps, productMap.get(pid)));
    }
    if (ranked.length === 0) continue;
    ranked.sort((a, b) => b.netSoldBaseQty - a.netSoldBaseQty || b.netRevenue - a.netRevenue);
    bestSellersByCollection.push({
      collectionId: col.id,
      collectionName: col.name,
      imageUrl: col.imageUrl || '',
      totalNetBaseQty: colNetQty,
      totalNetRevenue: colNetRev,
      productsWithSalesCount: ranked.length,
      topProducts: ranked.slice(0, 5),
    });
  }
  bestSellersByCollection.sort((a, b) => b.totalNetRevenue - a.totalNetRevenue || b.totalNetBaseQty - a.totalNetBaseQty);

  // 4B. Best sellers per brand / company
  const brandNormToMeta = new Map();
  for (const b of raw.brands) {
    if (b.isActive === false) continue;
    brandNormToMeta.set(b.normalizedName || normalizeBrandKey(b.name), b);
  }
  const prodStatsByBrandKey = new Map();
  for (const ps of currentAgg.prodStats.values()) {
    if (ps.netTotalBaseQty <= 0) continue;
    const prod = productMap.get(ps.productId);
    const linkedBrand = prod?.brandId ? brandMap.get(prod.brandId) : null;
    const rawBrandName = linkedBrand?.name || prod?.brand || ps.brandName || '';
    const normKey = linkedBrand
      ? linkedBrand.id
      : rawBrandName
      ? `name:${normalizeBrandKey(rawBrandName)}`
      : '';
    if (!normKey) continue;
    if (brandId && linkedBrand?.id !== brandId) {
      const targetBrand = brandMap.get(brandId);
      const targetNorm = targetBrand ? normalizeBrandKey(targetBrand.name) : '';
      if (!targetNorm || normalizeBrandKey(rawBrandName) !== targetNorm) continue;
    }
    let entry = prodStatsByBrandKey.get(normKey);
    if (!entry) {
      const matchedBrand = linkedBrand || brandNormToMeta.get(normalizeBrandKey(rawBrandName)) || null;
      entry = {
        brandId: matchedBrand?.id || normKey,
        brandName: matchedBrand?.name || rawBrandName,
        logoUrl: matchedBrand?.logoUrl || '',
        totalNetBaseQty: 0,
        totalNetRevenue: 0,
        rows: [],
      };
      prodStatsByBrandKey.set(normKey, entry);
    }
    entry.totalNetBaseQty = round3(entry.totalNetBaseQty + ps.netTotalBaseQty);
    entry.totalNetRevenue = round2(entry.totalNetRevenue + ps.netRevenue);
    entry.rows.push(buildPublicProductRankRow(ps, prod));
  }
  const bestSellersByBrand = Array.from(prodStatsByBrandKey.values())
    .map((entry) => {
      entry.rows.sort((a, b) => b.netSoldBaseQty - a.netSoldBaseQty || b.netRevenue - a.netRevenue);
      return {
        brandId: entry.brandId,
        brandName: entry.brandName,
        logoUrl: entry.logoUrl,
        totalNetBaseQty: entry.totalNetBaseQty,
        totalNetRevenue: entry.totalNetRevenue,
        productsWithSalesCount: entry.rows.length,
        topProducts: entry.rows.slice(0, 5),
      };
    })
    .sort((a, b) => b.totalNetRevenue - a.totalNetRevenue || b.totalNetBaseQty - a.totalNetBaseQty);

  // 5. New Arrivals (real active products ordered by createdAt DESC with real sales stats)
  const newArrivals = raw.products
    .filter((p) => p.status === 'active' && (!allowedProductIds || allowedProductIds.has(p.id)))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, limit)
    .map((p) => {
      const ps = currentAgg.prodStats.get(p.id);
      const totalStock = round3(
        Object.values(p.stockPerWarehouse || {}).reduce((s, v) => s + Math.max(0, Number(v || 0)), 0)
      );
      const baseRow = ps
        ? buildPublicProductRankRow(ps, p)
        : {
            productId: p.id,
            productCode: p.code || '',
            productName: p.name,
            category: p.category || '',
            brandId: p.brandId || undefined,
            brandName: p.brand || '',
            baseUnit: p.baseUnit || 'قطعة',
            paidBaseQty: 0,
            freeGiftBaseQty: 0,
            returnedBaseQty: 0,
            netSoldBaseQty: 0,
            netTotalBaseQty: 0,
            confirmedInvoiceCount: 0,
            netInvoiceCount: 0,
            grossRevenue: 0,
            itemOfferDiscount: 0,
            netRevenue: 0,
            netCogs: 0,
            freeGiftCost: 0,
            netProfit: 0,
            profitMarginPct: 0,
            wholesaleNetBaseQty: 0,
            retailNetBaseQty: 0,
            wholesaleNetRevenue: 0,
            retailNetRevenue: 0,
          };
      return {
        ...baseRow,
        createdAt: p.createdAt,
        totalStock,
        wholesalePrice: Number(p.wholesaleSellingPrice ?? p.sellingPrice ?? 0),
        retailPrice: Number(p.retailSellingPrice ?? p.sellingPrice ?? 0),
      };
    });

  // 6. Offer performance reports (real redemptions + confirmed invoice usage + items + cost/profit + savings + customers/reps/invoices + validity)
  const nowMs = Date.now();
  const resolveOfferValidityStatus = (o) => {
    if (o.status === 'paused' || o.isActive === false) return 'paused';
    if (o.status === 'draft' || o.isPublished === false) return 'draft';
    if (o.endsAt) {
      const endMs = new Date(o.endsAt).getTime();
      if (Number.isFinite(endMs) && endMs < nowMs) return 'expired';
    }
    if (o.startsAt) {
      const startMs = new Date(o.startsAt).getTime();
      if (Number.isFinite(startMs) && startMs > nowMs) return 'upcoming';
    }
    return 'active';
  };

  const offerPerformance = Array.from(currentAgg.offerStats.values())
    .filter((o) => {
      if (saleChannel !== 'all' && o.saleChannel !== 'both' && o.saleChannel !== saleChannel) {
        return o.invoicedCount > 0 || o.appliedRedemptionsCount > 0 || o.reservedRedemptionsCount > 0;
      }
      return true;
    })
    .map((o) => {
      const netRevenueOnOffer = round2(Math.max(0, o.revenueDriven - o.returnsTotalOnOfferInvoices));
      const totalOfferCost = round2(
        Math.max(0, o.cogsOnOfferLines + o.freeGiftCost - o.returnedCogsOnOfferInvoices)
      );
      const actualProfit = round2(netRevenueOnOffer - totalOfferCost);
      const profitMarginPct =
        netRevenueOnOffer > 0 ? round2((actualProfit / netRevenueOnOffer) * 100) : 0;
      const customerSavings = round2(o.discountGiven + o.freeGiftRetailValue);
      const itemsSold = Array.from(o.itemsMap.values()).sort((a, b) => b.revenue - a.revenue);
      const customers = Array.from(o.customersMap.values()).sort((a, b) => b.totalRevenue - a.totalRevenue);
      const representatives = Array.from(o.repsMap.values()).sort((a, b) => b.totalRevenue - a.totalRevenue);
      const invoices = Array.from(o.invoiceRecordsMap.values()).sort((a, b) =>
        String(b.date || '').localeCompare(String(a.date || ''))
      );
      return {
        offerId: o.offerId,
        title: o.title,
        internalName: o.internalName,
        offerType: o.offerType,
        discountType: o.discountType,
        saleChannel: o.saleChannel,
        status: o.status,
        validityStatus: resolveOfferValidityStatus(o),
        startsAt: o.startsAt,
        endsAt: o.endsAt,
        maxTotalUses: o.maxTotalUses,
        storedUsageCount: o.storedUsageCount,
        usageCount: Math.max(o.storedUsageCount, o.invoicedCount, o.appliedRedemptionsCount),
        reservedRedemptionsCount: o.reservedRedemptionsCount,
        appliedRedemptionsCount: o.appliedRedemptionsCount,
        cancelledRedemptionsCount: o.cancelledRedemptionsCount,
        uniqueCustomersCount: o.uniqueCustomers.size,
        invoicedCount: o.invoicedCount,
        wholesaleInvoicedCount: o.wholesaleInvoicedCount,
        retailInvoicedCount: o.retailInvoicedCount,
        revenueDriven: round2(o.revenueDriven),
        netRevenueOnOffer,
        invoiceTotalRevenue: round2(o.invoiceTotalRevenue),
        discountGiven: round2(o.discountGiven),
        customerSavings,
        freeGiftUnits: round3(o.freeGiftUnits),
        freeGiftBaseUnits: round3(o.freeGiftBaseUnits),
        freeGiftCost: round2(o.freeGiftCost),
        freeGiftRetailValue: round2(o.freeGiftRetailValue),
        cogsOnOfferLines: round2(o.cogsOnOfferLines),
        returnedCogsOnOfferInvoices: round2(o.returnedCogsOnOfferInvoices),
        totalCost: totalOfferCost,
        actualProfit,
        profitMarginPct,
        totalPromoCost: round2(o.discountGiven + o.freeGiftCost),
        returnsCountOnOfferInvoices: o.returnsCountOnOfferInvoices,
        returnsTotalOnOfferInvoices: round2(o.returnsTotalOnOfferInvoices),
        itemsSold,
        customers,
        representatives,
        invoices,
      };
    })
    .sort((a, b) => {
      if (b.invoicedCount !== a.invoicedCount) return b.invoicedCount - a.invoicedCount;
      if (b.discountGiven !== a.discountGiven) return b.discountGiven - a.discountGiven;
      return b.appliedRedemptionsCount - a.appliedRedemptionsCount;
    });

  const hasData =
    activeFilterSummary.confirmedInvoicesCount > 0 ||
    activeFilterSummary.returnsCount > 0;

  const canViewProfit =
    !actor ||
    actor.role === 'admin' ||
    (actor.role !== 'representative' && Boolean(actor.permissions?.canViewReports));

  const payload = {
    generatedAt: new Date().toISOString(),
    hasData,
    canViewFinancialProfit: canViewProfit,
    filters: {
      allTime: windows.allTime,
      dateFrom: windows.dateFrom,
      dateTo: windows.dateTo,
      prevFrom: windows.prevFrom,
      prevTo: windows.prevTo,
      hasComparisonPeriod: windows.hasComparisonPeriod,
      spanDays: windows.spanDays,
      saleChannel,
      collectionId: collectionId || 'all',
      brandId: brandId || 'all',
      limit,
    },
    summary: activeFilterSummary,
    channelBreakdown: {
      wholesale: currentAgg.channelStats.wholesale,
      retail: currentAgg.channelStats.retail,
      combined: currentAgg.channelStats.combined,
    },
    bestSellers,
    mostRequested,
    fastestGrowing: fastestGrowingTop,
    bestSellersByCollection,
    bestSellersByBrand,
    newArrivals,
    offerPerformance,
    // Public-safe catalog ranking IDs for storefront synchronization (never contains profit/COGS)
    publicCatalogIds: {
      bestSellerProductIds: bestSellers
        .filter((x) => activeProductIds.has(x.productId))
        .map((x) => x.productId),
      mostRequestedProductIds: mostRequested
        .filter((x) => activeProductIds.has(x.productId))
        .map((x) => x.productId),
      fastestGrowingProductIds: fastestGrowingTop
        .filter((x) => activeProductIds.has(x.productId))
        .map((x) => x.productId),
    },
  };

  return redactAnalyticsForViewer(payload, canViewProfit);
}

export async function getOffersReport(filters = {}, actor = null) {
  const analytics = await getStoreAnalytics(filters, actor);
  const offerIdFilter = filters.offerId && filters.offerId !== 'all' ? String(filters.offerId).trim() : '';
  const statusFilter = filters.status && filters.status !== 'all' ? String(filters.status).trim() : '';

  let offers = Array.isArray(analytics.offerPerformance) ? analytics.offerPerformance : [];
  if (offerIdFilter) offers = offers.filter((o) => o.offerId === offerIdFilter);
  if (statusFilter) offers = offers.filter((o) => o.validityStatus === statusFilter || o.status === statusFilter);

  const canViewFinancialProfit = Boolean(analytics.canViewFinancialProfit);
  const sum = (fn) => offers.reduce((acc, o) => acc + Number(fn(o) || 0), 0);

  const summary = {
    totalOffers: offers.length,
    activeOffers: offers.filter((o) => o.validityStatus === 'active').length,
    totalUses: sum((o) => o.usageCount),
    totalInvoicesCount: sum((o) => o.invoicedCount),
    totalRevenue: round2(sum((o) => o.revenueDriven)),
    totalNetRevenue: round2(sum((o) => o.netRevenueOnOffer)),
    totalDiscounts: round2(sum((o) => o.discountGiven)),
    totalCustomerSavings: round2(sum((o) => o.customerSavings)),
    totalFreeGiftUnits: round3(sum((o) => o.freeGiftUnits)),
    totalReturnsOnOffers: round2(sum((o) => o.returnsTotalOnOfferInvoices)),
    ...(canViewFinancialProfit
      ? {
          totalCost: round2(sum((o) => o.totalCost)),
          totalFreeGiftCost: round2(sum((o) => o.freeGiftCost)),
          totalActualProfit: round2(sum((o) => o.actualProfit)),
        }
      : {}),
  };

  return {
    generatedAt: analytics.generatedAt,
    hasData: offers.some((o) => o.invoicedCount > 0 || o.appliedRedemptionsCount > 0),
    canViewFinancialProfit,
    filters: {
      ...analytics.filters,
      offerId: offerIdFilter || 'all',
      status: statusFilter || 'all',
    },
    summary,
    offers,
  };
}

export async function getPublicStorefrontRankingsSnapshot({ hiddenProductIds = [] } = {}) {
  const hiddenSet = new Set(Array.isArray(hiddenProductIds) ? hiddenProductIds : []);
  const analytics = await getStoreAnalytics({ allTime: true, limit: 20 }, { role: 'admin' });
  const filterVisible = (ids = []) => ids.filter((pid) => !hiddenSet.has(pid)).slice(0, 12);

  // Also compute a rolling 30-day window for fastest growing
  const growthAnalytics = await getStoreAnalytics({ allTime: false, limit: 15 }, { role: 'admin' });

  return {
    bestSellerProductIds: filterVisible(analytics.publicCatalogIds?.bestSellerProductIds || []),
    mostRequestedProductIds: filterVisible(analytics.publicCatalogIds?.mostRequestedProductIds || []),
    fastestGrowingProductIds: filterVisible(growthAnalytics.publicCatalogIds?.fastestGrowingProductIds || []),
  };
}
