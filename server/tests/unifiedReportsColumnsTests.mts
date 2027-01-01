import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const reportsStorePath = path.resolve(process.cwd(), 'server/db/stores/reportsStore.js');
const reportsStore = fs.readFileSync(reportsStorePath, 'utf8');
assert.ok(reportsStore.length < 400_000, 'reportsStore must not accumulate superseded duplicate report implementations');
for (const declaration of [
  'function buildBranchResolvers(data)',
  'function parseUnifiedPartyFilter(filters = {})',
  'function normalizeMovementTypeFilter(rawMovement)',
  'async function tryGetSqlPaginatedReportPg(filters, actor, reportType, page, pageSize)',
  'export async function getComprehensiveReport(filters = {}, actor)',
  'function makeSection(key, title, theme, isInvoiceLayout, rows, options = {})',
  'function buildProductLifecycleHistory(productId, data, resolvers, filterOpts = {})',
  'function buildProductsPnlAnalysis(data, filterOpts = {})',
  'export async function getSourceDocumentForReport(docType, docId, actor)',
  'export async function getRepDetailedReport(filters = {}, actor)',
]) {
  assert.equal(reportsStore.split(declaration).length - 1, 1, `Expected one reportsStore declaration: ${declaration}`);
}

const reportsPath = path.resolve(process.cwd(), 'src/components/modules/reports/ReportsView.tsx');
const src = fs.readFileSync(reportsPath, 'utf8');

const EXPECTED_HEADERS_AR = [
  'المستند',
  'الصنف',
  'المجموعة',
  'العميل / المورد',
  'نوع الحركة',
  'الكمية',
  'المرتجع',
  'الصافي',
  'الوحدة',
  'السعر',
  'القيمة',
  'الحركة / المتبقي',
  'الموظف',
  'المندوب',
  'المخزن',
  'اسم المستخدم',
  'اليومية',
  'التاريخ الفعلي',
  'التاريخ',
  'الربح',
  'الباركود',
  'ID',
  'رقم الفاتورة / الإيصال',
  'الفرع',
  'الخزنة',
  'طريقة الدفع',
  'ملاحظات',
  'نسبة الربح من التكلفة',
  'هامش الربح',
  'الخصم',
  'تكلفة الوحدة',
  'إجمالي التكلفة',
  'المدفوع',
  'المتبقي',
  'حالة السداد',
  'حالة المستند',
  'نسبة الخصم',
  'سعر سابق 1',
  'سعر سابق 2',
  'سعر سابق 3',
];

// Extract TABLE_COLUMNS array entries
const tableColsMatch = src.match(/const TABLE_COLUMNS:[\s\S]*?=\s*\[([\s\S]*?)\];/);
assert.ok(tableColsMatch, 'TABLE_COLUMNS definition not found in ReportsView.tsx');
assert.equal((src.match(/export const ReportsView:/g) || []).length, 1, 'ReportsView must have exactly one exported implementation');

const labels = [...tableColsMatch[1].matchAll(/label:\s*'([^']+)'/g)].map((m) => m[1]);
assert.equal(labels.length, 40, `Expected exactly 40 columns, found ${labels.length}: ${labels.join(', ')}`);
assert.deepEqual(labels, EXPECTED_HEADERS_AR, `Column order mismatch:\nActual:   ${labels.join(' | ')}\nExpected: ${EXPECTED_HEADERS_AR.join(' | ')}`);

// Single unified table with natural horizontal scroll (no forced min-w-[1680px])
assert.equal(src.includes('min-w-[1680px]'), false, 'Forced min-w-[1680px] must not exist');
assert.ok(src.includes('overflow-x-auto'), 'Horizontal scroll container overflow-x-auto must exist');
assert.ok(src.includes('visibleColumns.length * 76'), 'Detailed reports must size the horizontal table to its visible column count instead of squeezing 35+ columns into the viewport');
assert.ok(src.includes("tableLayout: 'fixed'"), 'Detailed report columns must use natural sizing with horizontal scrolling');
assert.ok(src.includes('maxWidth: 130'), 'Long report text must wrap inside capped columns without stretching the whole table');
const ordersSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/modules/orders/CustomerRepOrdersView.tsx'), 'utf8');
assert.ok(src.includes("label: 'الصنف'"), 'Product name must be a separate report column');
assert.ok(src.includes("label: 'المجموعة'"), 'Product group must be a separate report column');
assert.ok(src.includes("productName: t(r.productName"), 'Excel/PDF row mapping must include product name');
assert.ok(src.includes("groupName: t(r.groupName"), 'Excel/PDF row mapping must include product group');
assert.ok(src.includes("paymentMethod: formatReportPaymentMethod(r.paymentMethod)"), 'PDF export must include payment method');
assert.ok(src.includes("label: 'العميل / المورد'"), 'Customer/supplier identity must be a separate report column');
assert.ok(src.includes("label: 'نوع الحركة'"), 'Movement type must be a separate report column');
assert.ok(src.includes("label: 'المندوب'"), 'Representative must be a report column');
assert.ok(src.includes("label: 'المخزن'"), 'Warehouse must be a report column');
assert.ok(src.includes("label: 'اسم المستخدم'"), 'Username must be a report column');
assert.ok(src.includes("label: 'هامش الربح'"), 'Profit margin must be distinct from profit-on-cost percentage');
assert.ok(src.includes("c.key !== 'profitMarginPercent'"), 'Profit margin must remain hidden from representative reports');


// Footer exact 4 labels
for (const footerLabel of ['ربح التقرير', 'مرحّل من الأمس', 'رصيد التقرير', 'رصيد اليوم']) {
  assert.ok(src.includes(footerLabel), `Missing required footer label: ${footerLabel}`);
}


assert.ok(src.includes("label: 'تكلفة الوحدة'"), 'Unit cost must be a separate report column');
assert.ok(src.includes("r.costValue !== undefined && (r.baseQuantity || r.quantity)"), 'Unit cost must stay blank when the source cost is unavailable');
assert.ok(src.includes("label: 'إجمالي التكلفة'"), 'Total cost must be a separate report column');
assert.ok(src.includes("label: 'حالة السداد'"), 'Payment status must be a separate report column');
assert.ok(src.includes("label: 'حالة المستند'"), 'Document status must be a separate report column');
assert.ok(src.includes("label: 'نسبة الخصم'"), 'Discount rate must be a separate report column');
assert.ok(src.includes("label: 'المرتجع'"), 'Returned quantity must be a separate report column');
assert.ok(src.includes("label: 'الصافي'"), 'Net quantity must be a separate report column');
assert.ok(src.includes("returnedQuantity: r.returnedQuantity === undefined ? '-' : fmtNum(r.returnedQuantity)"), 'Export mapping must preserve returned quantity');
assert.ok(src.includes("netQuantity: r.netQuantity === undefined ? '-' : fmtNum(r.netQuantity)"), 'Export mapping must preserve net quantity');
const quantityCellAt = src.indexOf('{fmtNum(r.quantity)}');
const returnedCellAt = src.lastIndexOf('r.returnedQuantity === undefined');
const netCellAt = src.lastIndexOf('r.netQuantity === undefined');
const unitCellAt = src.indexOf("r.unit ? t(r.unit)");
assert.ok(quantityCellAt >= 0 && quantityCellAt < returnedCellAt && returnedCellAt < netCellAt && netCellAt < unitCellAt, 'Visible table cells must follow the same quantity/returned/net/unit header order');

assert.ok(src.includes("c.key !== 'unitCost' && c.key !== 'totalCost'"), 'Representatives must not receive unit or total cost columns');
assert.ok(src.includes("!isRepRole && <>"), 'Cost cells must be omitted from representative table rows');

assert.ok(ordersSrc.includes("minWidth: '125px'"), 'Customer/shop column must retain readable width');
assert.ok(ordersSrc.includes("minWidth: '104px'"), 'Order actions column must retain readable width');

assert.ok(fs.readFileSync(path.resolve(process.cwd(), 'src/styles/design-system.css'), 'utf8').includes('padding: 3px 5px'), 'Record tables must use compact cell padding');
assert.ok(fs.readFileSync(path.resolve(process.cwd(), 'src/styles/design-system.css'), 'utf8').includes('white-space: normal !important'), 'Long record values must wrap instead of expanding rows and columns');
console.log('ALL COMPACT UNIFIED REPORT COLUMN WIDTH & SCROLL TESTS PASSED!');
