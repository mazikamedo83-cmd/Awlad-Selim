import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newDb } from 'pg-mem';

// 1. Setup isolated temporary TEJARTY_DATA_DIR BEFORE importing server stores
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty-universal-ops-'));
process.env.TEJARTY_DATA_DIR = tempDir;
process.env.AWLAD_DATA_DIR = tempDir;
process.env.NODE_ENV = 'test';
delete process.env.USE_POSTGRES;
delete process.env.DB_MODE;
process.env.DATABASE_URL = '';

import {
  DEFAULT_CUSTOMER_PRINT_SETTINGS,
  DEFAULT_REP_PRINT_SETTINGS,
  buildCustomerConsolidatedHtml,
  buildDualInvoiceDocuments,
  buildRepPreparationHtml,
  computeInvoiceTotalPieces,
  formatTotalPiecesValue,
  normalizeCopyPrintSettings,
  resolveCopyPrintSettingsForFormat,
  type InvoiceCopyPrintSettings,
} from '../../src/utils/dualInvoicePrint';

const company = {
  companyName: 'تجارتي ستور',
  companyAddress: 'القاهرة - مدينة نصر',
  companyPhones: '01000000001',
  currency: 'ج.م',
  showCompanyName: true,
  showCompanyAddress: true,
  showCompanyPhones: true,
} as any;

const actor = {
  id: 'emp-admin',
  identityId: 'emp-admin',
  employeeId: 'emp-admin',
  username: 'admin',
  fullName: 'المدير العام',
  name: 'المدير العام',
  role: 'admin',
};

const baseProducts = [
  { id: 'p1', name: 'شاي أخضر', groupId: 'g1', groupName: 'مشروبات', categoryName: 'شاي', unit: 'قطعة' },
  { id: 'p2', name: 'شاي أحمر', groupId: 'g1', groupName: 'مشروبات', categoryName: 'شاي', unit: 'قطعة' },
  { id: 'p3', name: 'قهوة عربية', groupId: 'g1', groupName: 'مشروبات', categoryName: 'قهوة', unit: 'قطعة' },
  { id: 'p4', name: 'عصير مانجو', groupId: 'g1', groupName: 'مشروبات', categoryName: 'عصائر', unit: 'قطعة' },
  { id: 'p5', name: 'مياه معدنية', groupId: 'g1', groupName: 'مشروبات', categoryName: 'مياه', unit: 'قطعة' },
];

const uniformInvoice = {
  id: 'inv-pieces-23',
  invoiceNumber: 'INV-2026-0023',
  date: '2026-12-25',
  customerId: 'c1',
  customerName: 'عميل التجزئة الممتاز',
  representativeName: 'أحمد مندوب',
  paymentType: 'partial',
  saleChannel: 'wholesale',
  subtotal: 230,
  discountTotal: 0,
  taxTotal: 0,
  total: 230,
  paidAmount: 100,
  remainingAmount: 130,
  notes: 'تسليم صباحاً',
  items: [
    { id: 'i1', productId: 'p1', productName: 'شاي أخضر', quantity: 8, unit: 'قطعة', unitPrice: 10, total: 80, groupName: 'مشروبات' },
    { id: 'i2', productId: 'p2', productName: 'شاي أحمر', quantity: 1, unit: 'قطعة', unitPrice: 10, total: 10, groupName: 'مشروبات' },
    { id: 'i3', productId: 'p3', productName: 'قهوة عربية', quantity: 7, unit: 'قطعة', unitPrice: 10, total: 70, groupName: 'مشروبات' },
    { id: 'i4', productId: 'p4', productName: 'عصير مانجو', quantity: 5, unit: 'قطعة', unitPrice: 10, total: 50, groupName: 'مشروبات' },
    { id: 'i5', productId: 'p5', productName: 'مياه معدنية', quantity: 2, unit: 'قطعة', unitPrice: 10, total: 20, groupName: 'مشروبات' },
  ],
} as any;

async function run() {
  console.log('=== Universal Independent Operations & Advanced Invoice Designer Tests ===');

  // 1. Total pieces pure computation (8+1+7+5+2 = 23, decimals, cancelled excluded)
  assert.equal(computeInvoiceTotalPieces(uniformInvoice.items), 23);
  assert.equal(formatTotalPiecesValue(23), '23');
  assert.equal(
    computeInvoiceTotalPieces([
      { quantity: 1.5, cancelled: false },
      { quantity: 2.25 },
      { quantity: 99, cancelled: true },
      { quantity: 50, status: 'cancelled' },
    ]),
    3.75
  );
  assert.equal(formatTotalPiecesValue(3.75), '3.75');
  console.log('  [PASS] 1. Total pieces computation (8+1+7+5+2=23, decimals 3.75, excludes cancelled)');

  // 2. Dual invoice build carries totalPieces & itemsCount on both copies
  const bundle = buildDualInvoiceDocuments(uniformInvoice, {
    products: baseProducts as any,
    customerPhone: '01012345678',
    customerAddress: 'شارع النيل - الزقازيق',
    customerRecord: { id: 'c1', name: 'عميل التجزئة الممتاز', phone: '01012345678', address: 'شارع النيل - الزقازيق' },
    previousBalance: 200,
    currentBalance: 330,
    lastThreePricesByProduct: {
      p1: [{ date: '2026-12-20', unitPrice: 9.5, quantity: 4, unit: 'قطعة', invoiceNumber: 'INV-OLD-1' }],
    },
  });
  assert.equal(bundle.repInvoice.totalPieces, 23);
  assert.equal(bundle.repInvoice.itemsCount, 5);
  assert.equal(bundle.customerInvoice.totalPieces, 23);
  assert.equal(bundle.customerInvoice.itemsCount, 5);
  console.log('  [PASS] 2. buildDualInvoiceDocuments populates totalPieces=23 and itemsCount=5 on both copies');

  // 3. Default HTML shows إجمالي عدد القطع on BOTH Rep and Customer copies for uniform units
  const defaultRepHtml = buildRepPreparationHtml(bundle.repInvoice, company, { format: 'thermal80', lang: 'ar' });
  const defaultCustHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, company, { format: 'thermal80', lang: 'ar' });
  assert.ok(defaultRepHtml.includes('إجمالي عدد القطع') && defaultRepHtml.includes('23'), 'Rep copy must show total pieces 23');
  assert.ok(defaultCustHtml.includes('إجمالي عدد القطع') && defaultCustHtml.includes('23'), 'Customer copy must show total pieces 23 for uniform units');
  // Opt-out hides total pieces row
  const hiddenPiecesRepHtml = buildRepPreparationHtml(bundle.repInvoice, company, {
    format: 'thermal80',
    lang: 'ar',
    printSettings: { ...DEFAULT_REP_PRINT_SETTINGS, showTotalPieces: false },
  });
  assert.ok(!hiddenPiecesRepHtml.includes('data-total-pieces="true"'), 'showTotalPieces=false hides the built-in row');
  console.log('  [PASS] 3. Rep & Customer HTML render إجمالي عدد القطع=23 and respect showTotalPieces toggle');

  // 4. Mixed units safeguard on Customer copy (never falsely sums 3 قطعة + 50 متر = 53)
  const mixedBundle = buildDualInvoiceDocuments(
    {
      ...uniformInvoice,
      id: 'inv-mixed',
      items: [
        { id: 'm1', productId: 'p1', productName: 'صنف أ', quantity: 3, unit: 'قطعة', unitPrice: 10, total: 30, groupName: 'مجموعة 1' },
        { id: 'm2', productId: 'p2', productName: 'صنف ب', quantity: 50, unit: 'متر', unitPrice: 2, total: 100, groupName: 'مجموعة 1' },
      ],
      subtotal: 130,
      total: 130,
      paidAmount: 130,
      remainingAmount: 0,
    } as any,
    { products: baseProducts as any }
  );
  const mixedCustHtml = buildCustomerConsolidatedHtml(mixedBundle.customerInvoice, company, { format: 'thermal80', lang: 'ar' });
  assert.ok(!mixedCustHtml.includes('>53<') && !mixedCustHtml.includes(' 53 '), 'Customer copy must never sum mixed units into 53');
  console.log('  [PASS] 4. Mixed units (قطعة + متر) never falsely sum into 53 on Customer copy');

  // 5. showLastThreePrices is OFF by default and strictly Rep-only when explicitly opted in
  assert.ok(!defaultRepHtml.includes('INV-OLD-1'), 'Last 3 prices must be OFF by default on Rep copy');
  assert.ok(!defaultCustHtml.includes('INV-OLD-1'), 'Last 3 prices must be OFF by default on Customer copy');
  const optInRepHtml = buildRepPreparationHtml(bundle.repInvoice, company, {
    format: 'thermal80',
    lang: 'ar',
    printSettings: { ...DEFAULT_REP_PRINT_SETTINGS, showLastThreePrices: true },
  });
  const forcedCustHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, company, {
    format: 'thermal80',
    lang: 'ar',
    printSettings: { ...DEFAULT_CUSTOMER_PRINT_SETTINGS, showLastThreePrices: true },
  });
  assert.ok(!optInRepHtml.includes('INV-OLD-1'), 'Historical customer prices must never be embedded in printable invoices');
  assert.ok(!forcedCustHtml.includes('INV-OLD-1'), 'Customer copy never leaks last 3 prices even if a legacy flag is forced');
  console.log('  [PASS] 5. Last 3 customer prices remain private to invoice editing and never enter either printable copy');

  // 6. Advanced designer elements: data-source binding, placements, styling, offsets, and XSS escaping
  const customDesignerSettings: InvoiceCopyPrintSettings = normalizeCopyPrintSettings(
    {
      ...DEFAULT_REP_PRINT_SETTINGS,
      fontFamily: "'Tahoma', 'Segoe UI', Arial, sans-serif",
      columnOrder: [1, 0, 3, 2, 4, 5, 6],
      hiddenColumns: [2], // hide Type/Flavor
      customElements: [
        {
          id: 'el-hdr',
          type: 'text',
          text: 'شعار علوي مخصص',
          placement: 'header',
          align: 'center',
          fontSizePx: 12,
          bold: true,
          color: '#001868',
          bgColor: '#eef2ff',
          borderWidthPx: 1,
          paddingPx: 4,
          marginTopPx: 4,
          offsetXPx: 6,
          offsetYPx: -2,
          widthPct: 90,
          heightPx: 26,
          visible: true,
        },
        {
          id: 'el-field',
          type: 'field',
          label: 'عدد القطع المربوط',
          dataSource: 'totalPieces',
          placement: 'totals',
          align: 'right',
          fontSizePx: 11,
          bold: true,
          color: '#0B224C',
          visible: true,
        },
        {
          id: 'el-xss',
          type: 'text',
          text: '<script>alert("xss")</script>',
          label: '<img src=x onerror=alert(1)>',
          placement: 'footer',
          fontFamily: 'BadFont;background:url(javascript:alert(1))',
          color: 'javascript:alert(1)',
          visible: true,
        },
      ],
    },
    'rep'
  );
  const designerHtml = buildRepPreparationHtml(bundle.repInvoice, company, {
    format: 'a4',
    lang: 'ar',
    printSettings: customDesignerSettings,
  });
  assert.ok(designerHtml.includes("'Tahoma', 'Segoe UI', Arial, sans-serif"), 'Custom font family applied');
  assert.ok(designerHtml.includes('شعار علوي مخصص'), 'Header slot text rendered');
  assert.ok(designerHtml.includes('عدد القطع المربوط') && designerHtml.includes('23 قطعة'), 'Data-bound totalPieces field rendered live value');
  assert.ok(designerHtml.includes('translate(6px, -2px)'), 'Offset X/Y transform applied');
  assert.ok(designerHtml.includes('background:#eef2ff'), 'Background color applied');
  assert.ok(designerHtml.includes('border:1px solid'), 'Border width applied');
  assert.ok(!designerHtml.includes('<script>alert("xss")</script>'), 'XSS script tag must be escaped');
  assert.ok(designerHtml.includes('&lt;script&gt;'), 'Escaped HTML entity present');
  assert.ok(!designerHtml.includes('javascript:alert(1)'), 'Malicious CSS color/font stripped');
  assert.ok(!/<th[^>]*>النوع\/النكهة<\/th>/.test(designerHtml), 'Hidden column 2 is excluded from table header');
  const firstIdx = designerHtml.search(/<th[^>]*>الصنف<\/th>/);
  const secondIdx = designerHtml.search(/<th[^>]*>م<\/th>/);
  assert.ok(firstIdx > -1 && secondIdx > -1 && firstIdx < secondIdx, 'columnOrder reordered headers cleanly');
  assert.ok(
    designerHtml.indexOf('شعار علوي مخصص') < designerHtml.indexOf('<table'),
    'Header placement renders before table'
  );
  assert.ok(
    designerHtml.indexOf('عدد القطع المربوط') > designerHtml.indexOf('</table>'),
    'Totals placement renders after table'
  );
  console.log('  [PASS] 6. Designer binding, placement slots, styling, offset X/Y, column reorder/hide, XSS escaping');

  // 7. Per-paper-size layout overrides (a4, thermal80, thermal58) without mutating base
  const withOverrides: InvoiceCopyPrintSettings = normalizeCopyPrintSettings(
    {
      ...DEFAULT_CUSTOMER_PRINT_SETTINGS,
      fontSizePx: 10,
      paperLayouts: {
        a4: { ...DEFAULT_CUSTOMER_PRINT_SETTINGS, fontSizePx: 14, marginTopMm: 12 },
        thermal58: { ...DEFAULT_CUSTOMER_PRINT_SETTINGS, fontSizePx: 8, marginTopMm: 2 },
      },
    },
    'customer'
  );
  assert.equal(resolveCopyPrintSettingsForFormat(withOverrides, 'customer', 'thermal80').fontSizePx, 10);
  assert.equal(resolveCopyPrintSettingsForFormat(withOverrides, 'customer', 'a4').fontSizePx, 14);
  assert.equal(resolveCopyPrintSettingsForFormat(withOverrides, 'customer', 'thermal58').fontSizePx, 8);
  assert.equal(withOverrides.fontSizePx, 10, 'Base setting remains unmutated');
  console.log('  [PASS] 7. Per-paper-size layout overrides (a4=14px, 80mm=10px base, 58mm=8px)');

  // 8. Legacy config normalization handles empty/partial object cleanly
  const legacyNorm = normalizeCopyPrintSettings({}, 'customer');
  assert.equal(legacyNorm.columnWidthsPct.length, 4);
  assert.equal(legacyNorm.columnOrder?.length, 4);
  assert.equal(legacyNorm.showTotalPieces, true);
  assert.equal(legacyNorm.showLastThreePrices, false);
  const allHiddenGuard = normalizeCopyPrintSettings({ hiddenColumns: [0, 1, 2, 3] }, 'customer');
  assert.ok((allHiddenGuard.hiddenColumns?.length ?? 0) < 4, 'At least 1 column always stays visible');
  console.log('  [PASS] 8. Legacy config normalization & minimum 1 visible column guard');

  // 8b. Built-in section offsets are sanitized, retained, and applied to generated print CSS.
  const positionedSettings = normalizeCopyPrintSettings({
    ...DEFAULT_CUSTOMER_PRINT_SETTINGS,
    sectionOffsets: {
      header: { x: 18, y: -12 },
      meta: { x: -24, y: 30 },
      table: { x: 36, y: 42 },
      totals: { x: -18, y: 54 },
      footer: { x: 12, y: -24 },
    },
  }, 'customer');
  assert.deepEqual(positionedSettings.sectionOffsets?.table, { x: 36, y: 42 });
  const positionedHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, company, {
    format: 'a4', lang: 'ar', printSettings: positionedSettings,
  });
  assert.ok(positionedHtml.includes('transform: translate(18px, -12px)'), 'Header offset must reach print CSS');
  assert.ok(positionedHtml.includes('transform: translate(-24px, 30px)'), 'Meta offset must reach print CSS');
  assert.ok(positionedHtml.includes('transform: translate(36px, 42px)'), 'Items table offset must reach print CSS');
  assert.ok(positionedHtml.includes('transform: translate(-18px, 54px)'), 'Totals offset must reach print CSS');
  assert.ok(positionedHtml.includes('transform: translate(12px, -24px)'), 'Footer offset must reach print CSS');
  const clampedSectionOffsets = normalizeCopyPrintSettings({
    ...DEFAULT_CUSTOMER_PRINT_SETTINGS,
    sectionOffsets: { table: { x: 999, y: -999 } },
  }, 'customer');
  assert.deepEqual(clampedSectionOffsets.sectionOffsets?.table, { x: 120, y: -180 });
  console.log('  [PASS] 8b. Built-in invoice section positions persist, clamp safely, and reach print CSS');

  // 8c. Core customer fields can be hidden independently without deleting customer records.
  const hiddenCustomerFields = normalizeCopyPrintSettings({
    ...DEFAULT_CUSTOMER_PRINT_SETTINGS,
    hiddenFields: ['customerName', 'customerPhone', 'invoiceDate', 'invoiceNumber', 'repName', 'saleChannelLabel', 'paymentTypeLabel'],
  }, 'customer');
  assert.deepEqual(hiddenCustomerFields.hiddenFields, ['customerName', 'customerPhone', 'invoiceDate', 'invoiceNumber', 'repName', 'saleChannelLabel', 'paymentTypeLabel']);
  const hiddenCustomerHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, company, {
    format: 'a4', lang: 'ar', printSettings: hiddenCustomerFields,
  });
  assert.ok(!hiddenCustomerHtml.includes('data-field="customerName"'), 'Hidden customer name must not print');
  assert.ok(!hiddenCustomerHtml.includes('data-field="customerPhone"'), 'Hidden customer phone must not print');
  assert.ok(!hiddenCustomerHtml.includes('data-field="invoiceDate"'), 'Hidden invoice date must not print');
  assert.ok(!hiddenCustomerHtml.includes('data-field="invoiceNumber"'), 'Hidden invoice number must not print');
  assert.ok(!hiddenCustomerHtml.includes('data-field="repName"'), 'Hidden representative name must not print');
  assert.ok(!hiddenCustomerHtml.includes('data-field="saleChannelLabel"'), 'Hidden sale channel must not print');
  assert.ok(!hiddenCustomerHtml.includes('data-field="paymentTypeLabel"'), 'Hidden payment method must not print');
  console.log('  [PASS] 8c. Customer name, phone, and invoice date visibility are independently configurable');

  // 8d. A newly added custom field can bind directly to the live customer record context.
  const customerBoundFieldSettings = normalizeCopyPrintSettings({
    ...DEFAULT_CUSTOMER_PRINT_SETTINGS,
    customElements: [{
      id: 'customer-record-name',
      type: 'field',
      label: 'العميل المرتبط',
      dataSource: 'customerName',
      placement: 'meta',
      visible: true,
    }],
  }, 'customer');
  const customerBoundFieldHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, company, {
    format: 'a4', lang: 'ar', printSettings: customerBoundFieldSettings,
  });
  assert.ok(customerBoundFieldHtml.includes('العميل المرتبط: عميل التجزئة الممتاز'), 'Custom field must resolve the selected customer record value');
  console.log('  [PASS] 8d. Custom invoice field resolves its selected customer data binding');

  // 8e. Customer record fields (name/phone/address) resolve from the invoice's selected customer.
  const customerRecordBindingSettings = normalizeCopyPrintSettings({
    ...DEFAULT_CUSTOMER_PRINT_SETTINGS,
    customElements: [
      { id: 'bind-name', type: 'field', label: 'اسم السجل', dataSource: 'customerName', placement: 'meta', visible: true },
      { id: 'bind-phone', type: 'field', label: 'هاتف السجل', dataSource: 'customerPhone', placement: 'meta', visible: true },
      { id: 'bind-address', type: 'field', label: 'عنوان السجل', dataSource: 'customerAddress', placement: 'meta', visible: true },
    ],
  }, 'customer');
  const customerRecordBindingHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, company, {
    format: 'a4', lang: 'ar', printSettings: customerRecordBindingSettings,
  });
  assert.ok(customerRecordBindingHtml.includes('اسم السجل: عميل التجزئة الممتاز'), 'Customer name binding uses the selected customer record');
  assert.ok(customerRecordBindingHtml.includes('هاتف السجل: 01012345678'), 'Customer phone binding uses the selected customer record');
  assert.ok(customerRecordBindingHtml.includes('عنوان السجل: شارع النيل - الزقازيق'), 'Customer address binding uses the selected customer record');
  console.log('  [PASS] 8e. Customer name, phone and address bindings resolve from the selected customer');

  // 8f. Column headings are editable and hidden totals/notes/address are omitted from actual print HTML.
  const customizedRepSettings = normalizeCopyPrintSettings({
    ...DEFAULT_REP_PRINT_SETTINGS,
    columnLabels: ['تسلسل', 'اسم الصنف الجديد', 'التصنيف', 'عدد العبوات', 'وحدة البيع', 'سعر العبوة', 'قيمة السطر'],
    hiddenFields: ['customerAddress', 'subtotal', 'paidAmount', 'notes', 'warehouseName'],
  }, 'rep');
  const customizedRepHtml = buildRepPreparationHtml(bundle.repInvoice, company, {
    format: 'a4', lang: 'ar', printSettings: customizedRepSettings,
  });
  assert.ok(customizedRepHtml.includes('اسم الصنف الجديد'), 'Custom table heading is printed');
  assert.ok(!customizedRepHtml.includes('data-field="subtotal"'), 'Hidden subtotal is omitted');
  assert.ok(!customizedRepHtml.includes('data-field="paidAmount"'), 'Hidden paid amount is omitted');
  assert.ok(!customizedRepHtml.includes('data-field="customerAddress"'), 'Hidden customer address is omitted');
  assert.ok(!customizedRepHtml.includes('data-field="notes"'), 'Hidden invoice notes are omitted');
  assert.ok(!customizedRepHtml.includes('data-field="warehouseName"'), 'Hidden warehouse is omitted');
  const customizedCustomerSettings = normalizeCopyPrintSettings({
    ...DEFAULT_CUSTOMER_PRINT_SETTINGS,
    columnLabels: ['اسم المجموعة', 'الكمية الإجمالية', 'وحدة الصنف', 'القيمة النهائية'],
    hiddenFields: ['grandTotal', 'previousBalance', 'remainingAmount', 'currentBalance'],
  }, 'customer');
  const customizedCustomerHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, company, {
    format: 'a4', lang: 'ar', printSettings: customizedCustomerSettings,
  });
  assert.ok(customizedCustomerHtml.includes('اسم المجموعة'), 'Customer column heading is editable');
  assert.ok(!customizedCustomerHtml.includes('data-field="grandTotal"'), 'Hidden customer grand total is omitted');
  assert.ok(!customizedCustomerHtml.includes('data-field="previousBalance"'), 'Hidden previous balance is omitted');
  assert.ok(!customizedCustomerHtml.includes('data-field="remainingAmount"'), 'Hidden remaining amount is omitted');
  assert.ok(!customizedCustomerHtml.includes('data-field="currentBalance"'), 'Hidden current balance is omitted');
  console.log('  [PASS] 8f. Custom column labels and per-copy field visibility reach generated print HTML');

  // 9. Backend runtime tests on isolated temp store (independent operations & audit trail)
  const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
  const { resetPgModeCache } = await import('../db/stores/mode.js');
  const MemPool = newDb({ autoCreateForeignKeyIndices: true }).adapters.createPg().Pool;
  const memPool = new MemPool();
  const pgPool = {
    query: (sql: string, params?: any[]) => memPool.query(sql, params),
    async connect() { const client = await memPool.connect(); return { query: (sql: string, params?: any[]) => client.query(sql, params), release: () => client.release() }; },
    async end() { await memPool.end(); },
  };
  setInjectedPool(pgPool);
  resetPgModeCache();
  const schemaResult = await initializeSchema();
  assert.equal(schemaResult?.success, true, schemaResult?.error || 'Universal ops PostgreSQL schema initialization failed');
  const { createCustomer, createProduct } = await import('../db/stores/catalogStore.js');
  const { createSalesInvoice, addInvoicePayment } = await import('../db/stores/invoicesStore.js');
  const { adjustStock, addExpenseOrIncome, createSupplier, updateSupplier, updateSystemSettings } = await import('../db/stores/inventoryAdminStore.js');

  await pgPool.query(`INSERT INTO warehouses (id, name, code, is_default, status) VALUES ('wh-1','المخزن الرئيسي','WH-1',TRUE,'active')`);
  await pgPool.query(`INSERT INTO cashboxes (id, name, type, opening_balance, current_balance, is_default) VALUES ('cb-main','الخزينة الرئيسية','cashbox',10000,10000,TRUE)`);
  const whId = 'wh-1';

  // 9a. Multi-collections (60 + 20 + 20 = 100) -> 3 independent receipts
  const cust = await createCustomer({ name: 'عميل التحصيلات المتعددة', phone: '01099990001' }, actor);
  const prod = await createProduct({
    name: 'صنف اختبار المخزون',
    code: 'TEST-118',
    purchasePrice: 5,
    sellingPrice: 10,
    minStockLevel: 0,
  }, actor);
  await adjustStock({ productId: prod.id, warehouseId: whId, newQuantity: 100, reason: 'رصيد افتتاحي' }, actor);

  const inv = await createSalesInvoice({
    customerId: cust.id,
    warehouseId: whId,
    paymentType: 'credit',
    paidAmount: 0,
    items: [{ productId: prod.id, productName: prod.name, quantity: 10, unitPrice: 10, unit: 'قطعة' }],
  }, actor, 'idem-inv-100');

  assert.equal(Number(inv.grandTotal), 100);
  await addInvoicePayment(inv.id, { amount: 60, paymentMethod: 'cash', cashboxId: 'cb-main', notes: 'تحصيل 1' }, actor, 'idem-pay-60');
  await addInvoicePayment(inv.id, { amount: 20, paymentMethod: 'cash', cashboxId: 'cb-main', notes: 'تحصيل 2' }, actor, 'idem-pay-20a');
  await addInvoicePayment(inv.id, { amount: 20, paymentMethod: 'cash', cashboxId: 'cb-main', notes: 'تحصيل 3' }, actor, 'idem-pay-20b');
  // Idempotent replay MUST NOT create a 4th receipt
  await addInvoicePayment(inv.id, { amount: 20, paymentMethod: 'cash', cashboxId: 'cb-main', notes: 'تحصيل 3 مكرر' }, actor, 'idem-pay-20b');

  const invRow = (await pgPool.query('SELECT paid_amount, remaining_amount FROM invoices WHERE id = $1', [inv.id])).rows[0];
  const invPays = await pgPool.query('SELECT id FROM invoice_payments WHERE invoice_id = $1', [inv.id]);
  assert.equal(Number(invRow.paid_amount), 100, 'Total paid across 3 collections must be 100');
  assert.equal(Number(invRow.remaining_amount), 0, 'Remaining balance must be 0');
  assert.equal(invPays.rows.length, 3, 'Exactly 3 independent receipts (idempotent replay deduplicated)');
  console.log('  [PASS] 9a. Independent collections (60+20+20=100) + idempotent replay guard');

  // 9b. Stock adjustments (+20, -10, +5, +3) from 100 -> 118
  const stockProd = await createProduct({
    name: 'صنف تسلسل الحركة',
    code: 'STK-118',
    purchasePrice: 1,
    sellingPrice: 2,
    minStockLevel: 0,
  }, actor);
  await adjustStock({ productId: stockProd.id, warehouseId: whId, newQuantity: 100, reason: 'رصيد افتتاحي' }, actor);
  await adjustStock({ productId: stockProd.id, warehouseId: whId, newQuantity: 120, reason: '+20 توريد' }, actor);
  await adjustStock({ productId: stockProd.id, warehouseId: whId, newQuantity: 110, reason: '-10 تلف' }, actor);
  await adjustStock({ productId: stockProd.id, warehouseId: whId, newQuantity: 115, reason: '+5 مرتجع' }, actor);
  await adjustStock({ productId: stockProd.id, warehouseId: whId, newQuantity: 118, reason: '+3 جرد' }, actor);
  const stockRow = (await pgPool.query('SELECT stock_per_warehouse FROM products WHERE id = $1', [stockProd.id])).rows[0];
  const stockJson = typeof stockRow.stock_per_warehouse === 'string' ? JSON.parse(stockRow.stock_per_warehouse) : stockRow.stock_per_warehouse;
  const whBal = Number(stockJson?.[whId] ?? 0);
  const stockMovements = await pgPool.query('SELECT id FROM stock_movements WHERE product_id = $1', [stockProd.id]);
  assert.equal(whBal, 118, `Final stock balance must be 118, got ${whBal}`);
  assert.ok(stockMovements.rows.length >= 4, `Expected >= 4 independent stock movements, got ${stockMovements.rows.length}`);
  console.log(`  [PASS] 9b. Stock sequence 100+20-10+5+3=118 with ${stockMovements.rows.length} independent movements`);

  // 9c. Three independent same-day expenses
  await addExpenseOrIncome({ type: 'expense', category: 'مواصلات', amount: 50, description: 'مصروف 1', date: '2026-12-25', cashboxId: 'cb-main' }, actor);
  await addExpenseOrIncome({ type: 'expense', category: 'مواصلات', amount: 75, description: 'مصروف 2', date: '2026-12-25', cashboxId: 'cb-main' }, actor);
  await addExpenseOrIncome({ type: 'expense', category: 'كهرباء', amount: 125, description: 'مصروف 3', date: '2026-12-25', cashboxId: 'cb-main' }, actor);
  const dayExpenses = await pgPool.query(`SELECT id FROM expenses_incomes WHERE description LIKE 'مصروف %'`);
  assert.equal(dayExpenses.rows.length, 3, `3 same-day expenses must be stored independently, got ${dayExpenses.rows.length}`);
  console.log('  [PASS] 9c. 3 independent same-day expenses recorded separately');

  // 9d. Audit trail oldValues & newValues for supplier and system settings updates
  const sup = await createSupplier({ name: 'مورد أصلي', phone: '01100001111' }, actor);
  await updateSupplier(sup.id, { name: 'مورد محدث', phone: '01100002222' }, actor);
  await updateSystemSettings({ companyName: 'تجارتي ستور الجديدة', defaultPrintMode: 'thermal80' }, actor);

  const auditRows = await pgPool.query(`SELECT record_id, old_values, new_values FROM audit_logs WHERE record_id = $1 OR record_id = 'default' ORDER BY timestamp DESC`, [sup.id]);
  const supLog = auditRows.rows.find((l: any) => l.record_id === sup.id && l.new_values?.name === 'مورد محدث');
  const setLog = auditRows.rows.find((l: any) => l.record_id === 'default' && l.new_values?.companyName === 'تجارتي ستور الجديدة');
  assert.ok(supLog && supLog.old_values?.name === 'مورد أصلي', 'Supplier audit log must record oldValues & newValues');
  assert.ok(setLog && setLog.old_values && setLog.new_values?.companyName === 'تجارتي ستور الجديدة', 'Settings audit log must record oldValues & newValues');
  console.log('  [PASS] 9d. Audit trail records oldValues & newValues on supplier & settings updates');

  // 10. Static verification that PostgreSQL transaction paths also log oldValues/newValues
  const invoicesSrc = fs.readFileSync('server/db/stores/invoicesStore.js', 'utf8');
  const catalogSrc = fs.readFileSync('server/db/stores/catalogStore.js', 'utf8');
  const invAdminSrc = fs.readFileSync('server/db/stores/inventoryAdminStore.js', 'utf8');
  assert.ok(invoicesSrc.includes('overpaymentSurplus') && invoicesSrc.includes('oldValues:'), 'invoicesStore PG payment audit includes oldValues/newValues');
  assert.ok(catalogSrc.includes('oldCustomerSnapshot') && catalogSrc.includes('oldProductSnapshot'), 'catalogStore PG customer/product updates capture old snapshots');
  assert.ok(invAdminSrc.includes('buildSettingsAuditSnapshot') && invAdminSrc.includes('oldSupplierSnapshot'), 'inventoryAdminStore PG settings/supplier updates capture old snapshots');
  console.log('  [PASS] 10. PostgreSQL audit trail oldValues/newValues verified in store source');

  await pgPool.end();
  console.log('\nALL 10/10 UNIVERSAL OPS & ADVANCED DESIGNER TEST GROUPS PASSED!');
}

try {
  await run();
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
