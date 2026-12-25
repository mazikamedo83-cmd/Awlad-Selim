import { Router } from 'express';
import {
  getComprehensiveReport,
  getSourceDocumentForReport,
  getRepDetailedReport,
} from '../db/stores/reportsStore.js';
import { getStoreAnalytics } from '../db/stores/storeAnalyticsStore.js';
import {
  requireAuth,
  requireStaff,
  asyncHandler,
} from '../middleware/auth.js';
import { getCustomerById, getRepresentativeByUserId } from '../db/stores/catalogStore.js';
import { getRepRouteScope, canRepAccessCustomerByRoute } from '../db/stores/routesStore.js';
import {
  DEFAULT_PAGE_SIZE,
  parsePaginationQuery,
  paginateArrayDeterministically,
} from '../utils/pagination.js';

const router = Router();

router.use(requireAuth, requireStaff);

function checkReportsAccess(req, res) {
  const u = req.auth.user;
  if (u.role !== 'admin' && u.permissions?.canViewReports !== true) {
    res.status(403).json({
      ok: false,
      code: 'FORBIDDEN',
      error: 'ليس لديك صلاحية عرض التقارير الشاملة',
    });
    return false;
  }
  return true;
}

function checkRepSupplierFilterAccess(req, res) {
  const u = req.auth.user;
  if (u.role !== 'representative') return true;
  if (u.permissions?.canCreatePurchase || u.permissions?.canManagePurchases) return true;
  const q = req.query || {};
  const pk = String(q.partyKey || q.partyFilter || '').trim();
  const sid = typeof q.supplierId === 'string' ? q.supplierId.trim() : '';
  if (pk.startsWith('supplier:') || (sid && sid !== 'all')) {
    res.status(403).json({
      ok: false,
      code: 'FORBIDDEN_SUPPLIER_REPORT',
      error: 'ليس لديك صلاحية الاستعلام عن تقارير الموردين',
    });
    return false;
  }
  return true;
}

async function checkRepCustomerRouteReportAccess(req, res) {
  const u = req.auth.user;
  if (u.role !== 'representative') return true;
  const q = req.query || {};
  const pk = String(q.partyKey || q.partyFilter || '').trim();
  const rawCustId = typeof q.customerId === 'string' && q.customerId !== 'all' ? q.customerId.trim() : '';
  const targetCustomerId = rawCustId || (pk.startsWith('customer:') ? pk.slice('customer:'.length).trim() : '');
  if (!targetCustomerId) return true;
  const cust = await getCustomerById(targetCustomerId);
  if (!cust) return true;
  const rep = req.auth.representativeProfile || (await getRepresentativeByUserId(u.id));
  const scope = await getRepRouteScope(rep);
  if (!canRepAccessCustomerByRoute(cust, scope)) {
    res.status(403).json({
      ok: false,
      code: 'FORBIDDEN_CUSTOMER_ROUTE',
      error: 'غير مصرح لك بعرض تقارير عميل خارج خط السير المسند إليك',
    });
    return false;
  }
  return true;
}

router.get(
  '/rep-summary',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    if (u.role !== 'representative' && u.role !== 'admin' && u.permissions?.canViewReports !== true) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN',
        error: 'ليس لديك صلاحية عرض تقارير المناديب',
      });
    }
    if (!checkRepSupplierFilterAccess(req, res)) return;
    if (!(await checkRepCustomerRouteReportAccess(req, res))) return;
    const q = req.query || {};
    const report = await getRepDetailedReport(
      {
        dateFrom: typeof q.dateFrom === 'string' ? q.dateFrom : undefined,
        dateTo: typeof q.dateTo === 'string' ? q.dateTo : undefined,
        partyKey: typeof q.partyKey === 'string' ? q.partyKey : (typeof q.partyFilter === 'string' ? q.partyFilter : undefined),
        partyFilter: typeof q.partyFilter === 'string' ? q.partyFilter : undefined,
        customerId: typeof q.customerId === 'string' ? q.customerId : undefined,
        supplierId: typeof q.supplierId === 'string' ? q.supplierId : undefined,
        productId: typeof q.productId === 'string' ? q.productId : undefined,
        representativeId:
          u.role === 'representative'
            ? undefined
            : typeof q.representativeId === 'string'
            ? q.representativeId
            : undefined,
        invoiceNumber: typeof q.invoiceNumber === 'string' ? q.invoiceNumber : undefined,
        opType: typeof q.opType === 'string' ? q.opType : undefined,
        paymentStatus: typeof q.paymentStatus === 'string' ? q.paymentStatus : undefined,
        invoiceStatus: typeof q.invoiceStatus === 'string' ? q.invoiceStatus : undefined,
        search: typeof q.search === 'string' ? q.search : undefined,
        page: q.page !== undefined ? Number(q.page) : undefined,
        pageSize: q.pageSize !== undefined ? Number(q.pageSize) : undefined,
      },
      u
    );
    res.json({ ok: true, report });
  })
);

router.get(
  '/comprehensive',
  asyncHandler(async (req, res) => {
    if (!checkReportsAccess(req, res)) return;
    if (!checkRepSupplierFilterAccess(req, res)) return;
    if (!(await checkRepCustomerRouteReportAccess(req, res))) return;
    const q = req.query || {};
    const report = await getComprehensiveReport(
      {
        reportType: typeof q.reportType === 'string' ? q.reportType : 'all',
        movementType: typeof q.movementType === 'string' ? q.movementType : undefined,
        saleChannel: typeof q.saleChannel === 'string' ? q.saleChannel : undefined,
        dateFrom: typeof q.dateFrom === 'string' ? q.dateFrom : undefined,
        dateTo: typeof q.dateTo === 'string' ? q.dateTo : undefined,
        branchId: typeof q.branchId === 'string' ? q.branchId : undefined,
        warehouseId: typeof q.warehouseId === 'string' ? q.warehouseId : undefined,
        cashboxId: typeof q.cashboxId === 'string' ? q.cashboxId : undefined,
        productId: typeof q.productId === 'string' ? q.productId : undefined,
        productSearch: typeof q.productSearch === 'string' ? q.productSearch : undefined,
        barcode: typeof q.barcode === 'string' ? q.barcode : undefined,
        class1: typeof q.class1 === 'string' ? q.class1 : undefined,
        class2: typeof q.class2 === 'string' ? q.class2 : undefined,
        partyKey: typeof q.partyKey === 'string' ? q.partyKey : (typeof q.partyFilter === 'string' ? q.partyFilter : undefined),
        partyFilter: typeof q.partyFilter === 'string' ? q.partyFilter : undefined,
        customerId: typeof q.customerId === 'string' ? q.customerId : undefined,
        supplierId: typeof q.supplierId === 'string' ? q.supplierId : undefined,
        employeeId: typeof q.employeeId === 'string' ? q.employeeId : undefined,
        userId: typeof q.userId === 'string' ? q.userId : undefined,
        userName: typeof q.userName === 'string' ? q.userName : undefined,
        representativeId: typeof q.representativeId === 'string' ? q.representativeId : undefined,
        invoiceNumber: typeof q.invoiceNumber === 'string' ? q.invoiceNumber : undefined,
        recordId: typeof q.recordId === 'string' ? q.recordId : undefined,
        search: typeof q.search === 'string' ? q.search : undefined,
        page: q.page !== undefined ? Number(q.page) : undefined,
        pageSize: q.pageSize !== undefined ? Number(q.pageSize) : undefined,
      },
      req.auth.user
    );
    res.json({ ok: true, report });
  })
);

router.get(
  '/source-document',
  asyncHandler(async (req, res) => {
    if (!checkReportsAccess(req, res)) return;
    const docType = typeof req.query.docType === 'string' ? req.query.docType : '';
    const docId = typeof req.query.docId === 'string' ? req.query.docId : '';
    if (!docId) {
      return res.status(400).json({ ok: false, code: 'MISSING_DOC_ID', error: 'معرف المستند مطلوب' });
    }
    const result = await getSourceDocumentForReport(docType, docId, req.auth.user);
    if (!result) {
      return res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'تعذر العثور على المستند الأصلي' });
    }
    res.json({ ok: true, ...result });
  })
);

router.get(
  '/store-analytics',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    const allowed =
      u.role === 'admin' ||
      u.permissions?.canViewReports === true ||
      u.permissions?.canManageMarketing === true;
    if (!allowed) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN',
        error: 'ليس لديك صلاحية عرض تحليلات المتجر والعروض',
      });
    }
    const q = req.query || {};
    const analytics = await getStoreAnalytics(
      {
        dateFrom: typeof q.dateFrom === 'string' ? q.dateFrom : undefined,
        dateTo: typeof q.dateTo === 'string' ? q.dateTo : undefined,
        allTime: q.allTime === 'true' || q.period === 'all_time',
        period: typeof q.period === 'string' ? q.period : undefined,
        saleChannel: typeof q.saleChannel === 'string' ? q.saleChannel : 'all',
        collectionId: typeof q.collectionId === 'string' ? q.collectionId : undefined,
        brandId: typeof q.brandId === 'string' ? q.brandId : undefined,
        limit: q.limit !== undefined ? Number(q.limit) : undefined,
      },
      u
    );
    res.json({ ok: true, analytics });
  })
);

function redactReportCostFields(row) {
  if (!row || typeof row !== 'object') return row;
  const copy = { ...row };
  delete copy.purchasePrice;
  delete copy.costPrice;
  delete copy.unitCost;
  delete copy.cogs;
  delete copy.profit;
  delete copy.margin;
  delete copy.grossProfit;
  delete copy.netProfit;
  delete copy.totalCost;
  delete copy.freeGiftCost;
  delete copy.actualProfit;
  delete copy.totalLoss;
  delete copy.currentStockValue;
  return copy;
}

router.get(
  '/item-movement/page',
  asyncHandler(async (req, res) => {
    if (!checkReportsAccess(req, res)) return;
    if (!checkRepSupplierFilterAccess(req, res)) return;
    if (!(await checkRepCustomerRouteReportAccess(req, res))) return;

    const u = req.auth.user;
    const isAdminOrCost =
      u.role === 'admin' ||
      u.permissions?.canViewFinancialReports === true ||
      u.permissions?.canViewCosts === true ||
      u.permissions?.canViewReports === true;
    const hideCosts = u.role === 'representative' || !isAdminOrCost;

    const q = req.query || {};
    const section = String(q.section || 'timeline').trim();
    const allowedSections = new Set([
      'timeline',
      'lossTransactions',
      'portfolio',
      'purchases',
      'sales',
      'salesReturns',
      'purchaseReturns',
      'transfers',
    ]);
    if (!allowedSections.has(section)) {
      return res.status(400).json({
        ok: false,
        code: 'INVALID_SECTION',
        error: 'قسم التقرير المطلوب غير صالح',
      });
    }

    const parsed = parsePaginationQuery(q, { defaultLimit: DEFAULT_PAGE_SIZE });
    const report = await getComprehensiveReport(
      {
        reportType: typeof q.reportType === 'string' ? q.reportType : 'all',
        movementType: typeof q.movementType === 'string' ? q.movementType : undefined,
        saleChannel: typeof q.saleChannel === 'string' ? q.saleChannel : undefined,
        dateFrom: parsed.dateFrom || (typeof q.dateFrom === 'string' ? q.dateFrom : undefined),
        dateTo: parsed.dateTo || (typeof q.dateTo === 'string' ? q.dateTo : undefined),
        branchId: typeof q.branchId === 'string' ? q.branchId : undefined,
        warehouseId: typeof q.warehouseId === 'string' ? q.warehouseId : undefined,
        cashboxId: typeof q.cashboxId === 'string' ? q.cashboxId : undefined,
        productId: typeof q.productId === 'string' ? q.productId : undefined,
        productSearch: typeof q.productSearch === 'string' ? q.productSearch : undefined,
        barcode: typeof q.barcode === 'string' ? q.barcode : undefined,
        customerId: typeof q.customerId === 'string' ? q.customerId : undefined,
        supplierId: typeof q.supplierId === 'string' ? q.supplierId : undefined,
        representativeId: typeof q.representativeId === 'string' ? q.representativeId : undefined,
        invoiceNumber: typeof q.invoiceNumber === 'string' ? q.invoiceNumber : undefined,
      },
      u
    );

    let rawRows = [];
    let getSortValue = (r) => r?.actualDateTime || r?.date || r?.createdAt || r?.productName || '';
    let getId = (r) => String(r?.id ?? r?.productId ?? r?.code ?? '');
    let totals = report.summary || {};

    if (section === 'timeline') {
      rawRows = Array.isArray(report.itemLifecycle?.timeline) ? report.itemLifecycle.timeline : [];
      totals = {
        ...(report.itemLifecycle?.summary || {}),
        totalEvents: rawRows.length,
      };
      getSortValue = (r) => r?.actualDateTime || r?.date || r?.id || '';
    } else if (section === 'lossTransactions') {
      const selectedItem =
        report.itemPnl?.selectedItem ||
        (typeof q.productId === 'string' && q.productId
          ? (report.itemPnl?.items || []).find((it) => it.productId === q.productId)
          : null);
      rawRows = selectedItem
        ? Array.isArray(selectedItem.lossTransactions) ? selectedItem.lossTransactions : []
        : (report.itemPnl?.items || []).flatMap((it) =>
            (it.lossTransactions || []).map((lt) => ({ ...lt, productId: it.productId, productName: it.productName }))
          );
      totals = {
        totalLoss: selectedItem
          ? Number(selectedItem.totalLoss || 0)
          : Number(report.itemPnl?.portfolioTotals?.totalLoss || 0),
        count: rawRows.length,
      };
      getSortValue = (r) => r?.actualDateTime || r?.date || r?.id || '';
    } else if (section === 'portfolio') {
      rawRows = Array.isArray(report.itemPnl?.items) ? report.itemPnl.items : [];
      totals = report.itemPnl?.portfolioTotals || {};
      getSortValue = (r) =>
        parsed.sortBy === 'netProfit'
          ? Number(r?.netProfit || 0)
          : parsed.sortBy === 'netSalesValue'
          ? Number(r?.netSalesValue || 0)
          : String(r?.productName || r?.code || '');
      getId = (r) => String(r?.productId ?? r?.id ?? r?.code ?? '');
    } else {
      const sectionKeyMap = {
        purchases: 'purchases',
        sales: 'sales',
        salesReturns: 'sales_returns',
        purchaseReturns: 'purchase_returns',
        transfers: 'transfers',
      };
      const targetKey = sectionKeyMap[section];
      const matched = (report.sections || []).find((s) => s.key === targetKey);
      rawRows = Array.isArray(matched?.rows) ? matched.rows : [];
      totals = report.summary || {};
      getSortValue = (r) => r?.date || r?.createdAt || r?.docNumber || r?.id || '';
    }

    if (parsed.search) {
      const needle = parsed.search.toLowerCase();
      rawRows = rawRows.filter((r) => {
        try {
          return JSON.stringify(r).toLowerCase().includes(needle);
        } catch {
          return false;
        }
      });
    }

    const finalRows = hideCosts ? rawRows.map(redactReportCostFields) : rawRows;
    const pageResult = paginateArrayDeterministically({
      entity: `item_movement_${section}`,
      rows: finalRows,
      limit: parsed.limit,
      page: parsed.page,
      cursor: parsed.cursor,
      sortDir: parsed.sortDir,
      getSortValue,
      getId,
    });

    res.json({
      ...pageResult,
      section,
      totals: hideCosts ? redactReportCostFields(totals) : totals,
      summary: hideCosts ? redactReportCostFields(report.summary || {}) : (report.summary || {}),
    });
  })
);

router.get(
  '/store-analytics/offers',
  asyncHandler(async (req, res) => {
    const u = req.auth.user;
    const allowed =
      u.role === 'admin' ||
      u.permissions?.canViewReports === true ||
      u.permissions?.canManageMarketing === true;
    if (!allowed) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN',
        error: 'ليس لديك صلاحية عرض تحليلات المتجر والعروض',
      });
    }
    const q = req.query || {};
    const parsed = parsePaginationQuery(q, { defaultLimit: DEFAULT_PAGE_SIZE });
    const validityStatus = typeof q.validityStatus === 'string' && q.validityStatus !== 'all'
      ? q.validityStatus.trim()
      : '';

    const analytics = await getStoreAnalytics(
      {
        dateFrom: parsed.dateFrom || (typeof q.dateFrom === 'string' ? q.dateFrom : undefined),
        dateTo: parsed.dateTo || (typeof q.dateTo === 'string' ? q.dateTo : undefined),
        allTime: q.allTime === 'true' || q.period === 'all_time',
        period: typeof q.period === 'string' ? q.period : undefined,
        saleChannel: typeof q.saleChannel === 'string' ? q.saleChannel : 'all',
        collectionId: typeof q.collectionId === 'string' ? q.collectionId : undefined,
        brandId: typeof q.brandId === 'string' ? q.brandId : undefined,
        limit: 1000,
      },
      u
    );

    let offers = Array.isArray(analytics.offerPerformance) ? analytics.offerPerformance : [];
    if (validityStatus) {
      offers = offers.filter((o) => o.validityStatus === validityStatus || o.status === validityStatus);
    }
    if (parsed.search) {
      const needle = parsed.search.toLowerCase();
      offers = offers.filter((o) =>
        `${o.title || ''} ${o.internalName || ''} ${o.badgeText || ''} ${o.offerType || ''} ${o.validityStatus || ''}`
          .toLowerCase()
          .includes(needle)
      );
    }

    const canViewProfit = Boolean(analytics.canViewFinancialProfit);
    const totalRevenue = offers.reduce((s, o) => s + Number(o.revenueDriven || 0), 0);
    const totalDiscounts = offers.reduce((s, o) => s + Number(o.discountGiven || 0), 0);
    const totalUses = offers.reduce((s, o) => s + Number(o.usageCount || 0), 0);
    const summary = {
      totalOffers: offers.length,
      activeOffers: offers.filter((o) => o.validityStatus === 'active').length,
      totalUses,
      totalRevenue: Number(totalRevenue.toFixed(2)),
      totalDiscounts: Number(totalDiscounts.toFixed(2)),
      ...(canViewProfit
        ? {
            totalActualProfit: Number(
              offers.reduce((s, o) => s + Number(o.actualProfit || 0), 0).toFixed(2)
            ),
          }
        : {}),
    };

    const pageResult = paginateArrayDeterministically({
      entity: 'store_analytics_offers',
      rows: offers,
      limit: parsed.limit,
      page: parsed.page,
      cursor: parsed.cursor,
      sortDir: parsed.sortDir,
      getSortValue: (o) =>
        parsed.sortBy === 'usageCount'
          ? Number(o.usageCount || 0)
          : parsed.sortBy === 'discountGiven'
          ? Number(o.discountGiven || 0)
          : Number(o.revenueDriven || 0),
      getId: (o) => String(o?.offerId ?? o?.id ?? ''),
    });

    res.json({
      ...pageResult,
      summary,
      canViewFinancialProfit: canViewProfit,
      kpis: analytics.kpis || analytics.summary || null,
    });
  })
);

export default router;
