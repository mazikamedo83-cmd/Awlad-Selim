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

export default router;
