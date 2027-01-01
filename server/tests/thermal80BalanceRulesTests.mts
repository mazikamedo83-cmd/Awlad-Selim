import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildCustomerConsolidatedHtml,
  buildDualInvoiceDocuments,
  buildRepPreparationHtml,
  computeInvoicePrintFinancials,
  DEFAULT_CUSTOMER_PRINT_SETTINGS,
  DEFAULT_REP_PRINT_SETTINGS,
  normalizeCopyPrintSettings,
} from '../../src/utils/dualInvoicePrint.ts';
import type { Invoice, Product, ProductCategory, ProductGroup, SystemSettings } from '../../src/types/index.ts';

const root = process.cwd();
let passed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

const settings: Partial<SystemSettings> = {
  companyName: 'تجارتي ستور',
  phone1: '01000000001',
  address: 'القاهرة - مدينة نصر',
  currency: 'ج.م',
  defaultPrintMode: 'thermal80',
  invoiceNotes: 'شكراً لتعاملكم مع تجارتي ستور',
};

const groups: ProductGroup[] = [
  { id: 'grp-food', name: 'مواد غذائية', status: 'active', isActive: true, createdAt: '2026-01-01' } as ProductGroup,
];

const categories: ProductCategory[] = [
  { id: 'cat-biscuit', name: 'بسكويت', groupId: 'grp-food', status: 'active', isActive: true, createdAt: '2026-01-01' } as ProductCategory,
  { id: 'cat-juice', name: 'عصائر', groupId: 'grp-food', status: 'active', isActive: true, createdAt: '2026-01-01' } as ProductCategory,
  { id: 'cat-chips', name: 'شيبسي ومقرمشات', groupId: 'grp-food', status: 'active', isActive: true, createdAt: '2026-01-01' } as ProductCategory,
];

const products: Product[] = [
  {
    id: 'p-bis-1',
    name: 'بسكويت كريمة شوكولاتة فاخرة عائلي 24 عبوة',
    brand: 'المصريين',
    class1: 'شوكولاتة',
    groupId: 'grp-food',
    groupName: 'مواد غذائية',
    categoryId: 'cat-biscuit',
    categoryName: 'بسكويت',
    baseUnit: 'كرتونة',
    units: [],
    purchasePrice: 80,
    sellingPrice: 120.5,
    isActive: true,
    createdAt: '2026-01-01',
  } as unknown as Product,
  {
    id: 'p-bis-2',
    name: 'بسكويت سادة بالزبدة الطبيعية عبوة توفير',
    brand: 'المصريين',
    class1: 'زبدة',
    groupId: 'grp-food',
    groupName: 'مواد غذائية',
    categoryId: 'cat-biscuit',
    categoryName: 'بسكويت',
    baseUnit: 'كرتونة',
    units: [],
    purchasePrice: 60,
    sellingPrice: 95.25,
    isActive: true,
    createdAt: '2026-01-01',
  } as unknown as Product,
  {
    id: 'p-jui-1',
    name: 'عصير مانجو طبيعي 100% تترباك 1 لتر بدون سكر مضاف',
    brand: 'النيل',
    class1: 'مانجو',
    groupId: 'grp-food',
    groupName: 'مواد غذائية',
    categoryId: 'cat-juice',
    categoryName: 'عصائر',
    baseUnit: 'باكت',
    units: [],
    purchasePrice: 140,
    sellingPrice: 185.75,
    isActive: true,
    createdAt: '2026-01-01',
  } as unknown as Product,
];

function makeInvoice(overrides: Partial<Invoice>): Invoice {
  return {
    id: 'inv-acc-1',
    invoiceNumber: 'INV-80-001',
    type: 'sales',
    date: '2026-12-24',
    status: 'confirmed',
    paymentType: 'cash',
    saleChannel: 'wholesale',
    customerId: 'c-1',
    customerName: 'سوبر ماركت الهدى للتجارة',
    createdBy: 'كاشير 1',
    items: [
      {
        productId: 'p-bis-1',
        productName: 'بسكويت كريمة شوكولاتة فاخرة عائلي 24 عبوة',
        barcode: '6221110001',
        unit: 'كرتونة',
        unitFactor: 1,
        quantity: 2,
        unitPrice: 250,
        purchasePriceAtTime: 200,
        discount: 0,
        total: 500,
      },
    ],
    subtotal: 500,
    discountTotal: 0,
    taxTotal: 0,
    grandTotal: 500,
    paidAmount: 500,
    remainingAmount: 0,
    createdAt: '2026-12-24T10:00:00.000Z',
    ...overrides,
  } as Invoice;
}

function assertTotalsOrder(html: string, expectedLabels: string[]) {
  let prevIdx = -1;
  for (const label of expectedLabels) {
    const idx = html.indexOf(`<span>${label}`);
    assert.ok(idx > -1, `Expected totals label "${label}" to be visible`);
    assert.ok(idx > prevIdx, `Totals label "${label}" appeared out of mandatory order`);
    prevIdx = idx;
  }
}

console.log('=== TEJARTY STORE 80mm Thermal & Mandatory Balance Rules Acceptance Suite ===');

// Default 80mm persistence checks across codebase
await test('0. Default 80mm thermal is enforced across all runtime fallbacks and seed files', async () => {
  const dualSvc = fs.readFileSync(path.join(root, 'src/services/dualPrintService.ts'), 'utf8');
  assert.ok(!dualSvc.includes("options.format || 'a4'"), 'dualPrintService must never fall back to A4');
  assert.ok(
    dualSvc.includes("options.format || 'thermal80'") ||
      dualSvc.includes('options.format || repGlobal.format'),
    'dualPrintService must default via centralized print config'
  );
  const globalCfg = fs.readFileSync(path.join(root, 'src/utils/globalPrintConfig.ts'), 'utf8');
  assert.ok(
    globalCfg.includes("return 'thermal80';"),
    'globalPrintConfig normalizeFormat must default to thermal80'
  );

  const wysiwyg = fs.readFileSync(path.join(root, 'src/utils/wysiwygPrint.ts'), 'utf8');
  assert.ok(!wysiwyg.includes("options.format || 'a4'"), 'wysiwygPrint must never fall back to A4');
  assert.ok(wysiwyg.includes("options.format || 'thermal80'"));

  const mainCjs = fs.readFileSync(path.join(root, 'electron/main.cjs'), 'utf8');
  assert.ok(!mainCjs.includes(": 'a4';"), 'electron/main.cjs must default format to thermal80');
  assert.ok(mainCjs.includes(": 'thermal80';"));

  const migrator = fs.readFileSync(path.join(root, 'server/db/migrator.js'), 'utf8');
  assert.ok(!migrator.includes("s.defaultPrintMode || 'a4'"), 'migrator.js must default print mode to thermal80');

  const css = fs.readFileSync(path.join(root, 'src/index.css'), 'utf8');
  assert.ok(css.includes('@page {\n    size: auto;'), 'Default CSS @page must delegate roll dimensions to the native print bridge');
  assert.ok(css.includes('@page a4 {'), 'A4 must be an explicit optional named page');

  const schemaSql = fs.readFileSync(path.join(root, 'server/db/schema.sql'), 'utf8');
  assert.ok(
    schemaSql.includes("default_print_mode VARCHAR(16) NOT NULL DEFAULT 'thermal80'"),
    'schema.sql system_settings.default_print_mode must default to thermal80'
  );

  const authStoreSrc = fs.readFileSync(path.join(root, 'server/db/stores/authStore.js'), 'utf8');
  assert.ok(
    authStoreSrc.includes("'ج.م', 'thermal80'"),
    'authStore bootstrap must seed default_print_mode as thermal80'
  );

  const storageSrc = fs.readFileSync(path.join(root, 'src/services/storage.ts'), 'utf8');
  assert.ok(
    storageSrc.includes("defaultPrintMode: 'thermal80'"),
    'storage.ts default settings must use thermal80'
  );

  // Verify fresh initial JSON database state factory without reading gitignored server/data/database.json
  const { createEmptyDatabaseState } = await import('../db/jsonLedger.js');
  const freshState = createEmptyDatabaseState();
  assert.equal(freshState.settings.defaultPrintMode, 'thermal80');
});

// Case 1: No previous balance, paid in full -> hide previous, remaining, current
await test('Case 1: No previous balance (0) & paid in full -> hide previous, remaining, and current', () => {
  const fin = computeInvoicePrintFinancials({
    subtotal: 500,
    discountTotal: 0,
    grandTotal: 500,
    paidAmount: 500,
    remainingAmount: 0,
    previousBalance: 0,
    currentBalance: 0,
  });
  assert.equal(fin.showManualDiscount, false);
  assert.equal(fin.showPreviousBalance, false);
  assert.equal(fin.showRemainingAmount, false);
  assert.equal(fin.showCurrentBalance, false);

  const bundle = buildDualInvoiceDocuments(makeInvoice({ paidAmount: 500, remainingAmount: 0 }), {
    products,
    productGroups: groups,
    categories,
    previousBalance: 0,
    currentBalance: 0,
    lang: 'ar',
  });
  for (const html of [
    buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'thermal80', lang: 'ar' }),
    buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'thermal80', lang: 'ar' }),
  ]) {
    assertTotalsOrder(html, ['إجمالي الفاتورة', 'صافي الفاتورة', 'المدفوع']);
    assert.ok(!html.includes('<span>الخصم اليدوي</span>'), 'Zero manual discount must be hidden');
    assert.ok(!html.includes('<span>الرصيد السابق</span>'), 'Zero previous balance must be hidden');
    assert.ok(!html.includes('<span>المتبقي من الفاتورة</span>'), 'Zero remaining must be hidden');
    assert.ok(!html.includes('<span>الرصيد الحالي بعد الفاتورة</span>'), 'Zero current balance must be hidden');
  }
});

// Case 2: Previous debt > 0, paid in full -> show previous, hide remaining, show current (>0)
await test('Case 2: Previous debt > 0 & paid in full -> show previous & current, hide remaining', () => {
  const bundle = buildDualInvoiceDocuments(makeInvoice({ subtotal: 550, discountTotal: 50, grandTotal: 500, paidAmount: 500, remainingAmount: 0 }), {
    products,
    productGroups: groups,
    categories,
    previousBalance: 1200,
    currentBalance: 1200,
    lang: 'ar',
  });
  for (const html of [
    buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'thermal80', lang: 'ar' }),
    buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'thermal80', lang: 'ar' }),
  ]) {
    assertTotalsOrder(html, [
      'إجمالي الفاتورة',
      'الخصم اليدوي',
      'صافي الفاتورة',
      'المدفوع',
      'الرصيد السابق',
      'الرصيد الحالي بعد الفاتورة',
    ]);
    assert.ok(html.includes('1200.00'));
    assert.ok(!html.includes('<span>المتبقي من الفاتورة</span>'), 'Paid-in-full remaining must be hidden');
  }
});

// Case 3: No previous balance, unpaid -> hide previous, show remaining (= full invoice), show current
await test('Case 3: No previous balance & unpaid -> hide previous, show remaining (= full invoice) & current', () => {
  const bundle = buildDualInvoiceDocuments(makeInvoice({ paymentType: 'credit', paidAmount: 0, remainingAmount: 0 }), {
    products,
    productGroups: groups,
    categories,
    previousBalance: 0,
    currentBalance: 500,
    lang: 'ar',
  });
  // Verify remaining was derived safely as netTotal - paidAmount = 500 even if remainingAmount was omitted/0
  assert.equal(bundle.repInvoice.remainingAmount, 500);
  for (const html of [
    buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'thermal80', lang: 'ar' }),
    buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'thermal80', lang: 'ar' }),
  ]) {
    assertTotalsOrder(html, [
      'إجمالي الفاتورة',
      'صافي الفاتورة',
      'المدفوع',
      'المتبقي من الفاتورة',
      'الرصيد الحالي بعد الفاتورة',
    ]);
    assert.ok(!html.includes('<span>الرصيد السابق</span>'), 'Zero previous balance must be hidden');
    assert.ok(html.includes('500.00'));
  }
});

// Case 4: Previous debt > 0, partial payment -> show previous, remaining, and current in exact order
await test('Case 4: Previous debt > 0 & partial payment -> show all in exact 1→7 order', () => {
  const bundle = buildDualInvoiceDocuments(
    makeInvoice({
      paymentType: 'partial',
      subtotal: 550,
      discountTotal: 50,
      grandTotal: 500,
      paidAmount: 200,
      remainingAmount: 300,
    }),
    {
      products,
      productGroups: groups,
      categories,
      previousBalance: 1000,
      currentBalance: 1300,
      lang: 'ar',
    }
  );
  for (const html of [
    buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'thermal80', lang: 'ar' }),
    buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'thermal80', lang: 'ar' }),
  ]) {
    assertTotalsOrder(html, [
      'إجمالي الفاتورة',
      'الخصم اليدوي',
      'صافي الفاتورة',
      'المدفوع',
      'الرصيد السابق',
      'المتبقي من الفاتورة',
      'الرصيد الحالي بعد الفاتورة',
    ]);
    assert.ok(html.includes('1000.00'));
    assert.ok(html.includes('300.00'));
    assert.ok(html.includes('1300.00'));
  }
});

// Case 5: Credit balance (< 0 debt) is NEVER displayed as previous debt or current debt
await test('Case 5: Credit balance (< 0) is NEVER treated as debt on previous or current lines', () => {
  // 5a: Customer has -400 credit, buys 300 unpaid -> remaining 300, current -100 (still credit)
  const bundleCredit = buildDualInvoiceDocuments(
    makeInvoice({ grandTotal: 300, subtotal: 300, paidAmount: 0, remainingAmount: 300 }),
    { products, productGroups: groups, categories, previousBalance: -400, currentBalance: -100, lang: 'ar' }
  );
  const custHtml5a = buildCustomerConsolidatedHtml(bundleCredit.customerInvoice, settings, { format: 'thermal80', lang: 'ar' });
  assert.ok(custHtml5a.includes('الرصيد السابق — رصيد دائن للعميل'), 'Credit balance must be labeled as customer credit');
  assert.ok(custHtml5a.includes('<span>المتبقي من الفاتورة</span>'), 'Unpaid invoice remaining must show');
  assert.ok(custHtml5a.includes('الرصيد الحالي بعد الفاتورة — رصيد دائن للعميل'), 'Current credit must be labeled as customer credit');
  assert.ok(!custHtml5a.includes('-400.00'));
  assert.ok(!custHtml5a.includes('-100.00'));

  // 5b: Customer has -400 credit, buys 500 unpaid -> remaining 500, current +100 (now owes 100)
  const bundleFlip = buildDualInvoiceDocuments(
    makeInvoice({ grandTotal: 500, subtotal: 500, paidAmount: 0, remainingAmount: 500 }),
    { products, productGroups: groups, categories, previousBalance: -400, currentBalance: 100, lang: 'ar' }
  );
  const custHtml5b = buildCustomerConsolidatedHtml(bundleFlip.customerInvoice, settings, { format: 'thermal80', lang: 'ar' });
  assert.ok(custHtml5b.includes('الرصيد السابق — رصيد دائن للعميل'), 'Previous credit must be labeled as customer credit');
  assert.ok(custHtml5b.includes('<span>المتبقي من الفاتورة</span>'));
  assert.ok(custHtml5b.includes('الرصيد الحالي بعد الفاتورة — مديونية على العميل'), 'Positive balance after invoice must be labeled as customer debt');
  assert.ok(custHtml5b.includes('100.00'));

  // 5c: DualInvoicePrintModal accounts for appliedAdvanceAmount when deriving previousBalance
  const modalSrc = fs.readFileSync(path.join(root, 'src/components/common/DualInvoicePrintModal.tsx'), 'utf8');
  assert.ok(modalSrc.includes('appliedAdvanceAmount'));
  assert.ok(modalSrc.includes('customerBalanceDelta = round(rem + appliedAdv)'));
});

// Case 6: Long invoice with Arabic names, decimal prices, exact 4-col customer copy, non-breaking decimals
await test('Case 6: Long Arabic 80mm invoice keeps customer copy grouped and full item details on rep copy', () => {
  const longItems = Array.from({ length: 18 }, (_, i) => {
    const p = products[i % products.length];
    const qty = i + 1;
    const price = Number((p.sellingPrice + i * 0.35).toFixed(2));
    return {
      productId: p.id,
      productName: p.name,
      barcode: `62200${String(i).padStart(4, '0')}`,
      unit: p.baseUnit,
      unitFactor: 1,
      quantity: qty,
      unitPrice: price,
      purchasePriceAtTime: p.purchasePrice,
      discount: 0,
      total: Number((qty * price).toFixed(2)),
    };
  });
  const total = Number(longItems.reduce((s, it) => s + it.total, 0).toFixed(2));
  const inv = makeInvoice({
    invoiceNumber: 'INV-LONG-80MM',
    items: longItems,
    subtotal: total,
    grandTotal: total,
    paidAmount: 1000.5,
    remainingAmount: Number((total - 1000.5).toFixed(2)),
    paymentType: 'partial',
  });
  const snapshot = JSON.stringify(inv);
  const bundle = buildDualInvoiceDocuments(inv, {
    products,
    productGroups: groups,
    categories,
    previousBalance: 250.75,
    currentBalance: Number((250.75 + total - 1000.5).toFixed(2)),
    lang: 'ar',
  });
  const repHtml = buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'thermal80', lang: 'ar' });
  const custHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'thermal80', lang: 'ar' });

  // Zero mutation check
  assert.equal(JSON.stringify(inv), snapshot);

  // Customer invoice: EXACT 4 columns (المجموعة | إجمالي الكمية | الوحدة | إجمالي القيمة)
  const custThMatches = custHtml.match(/<th\b[^>]*>.*?<\/th>/g) || [];
  assert.equal(custThMatches.length, 4, `Customer invoice MUST have exactly 4 columns, got ${custThMatches.length}`);
  assert.ok(custHtml.includes('المجموعة'));
  assert.ok(custHtml.includes('إجمالي الكمية'));
  assert.ok(custHtml.includes('الوحدة'));
  assert.ok(custHtml.includes('إجمالي القيمة'));
  assert.ok(!custHtml.includes('بسكويت كريمة شوكولاتة فاخرة عائلي 24 عبوة'), 'Customer copy must keep item identities private inside group totals');
  assert.ok(!custHtml.includes('عصير مانجو طبيعي 100% تترباك 1 لتر بدون سكر مضاف'), 'Customer copy must keep item identities private inside group totals');
  assert.ok(!custHtml.includes('سعر الوحدة') && !custHtml.includes('إجمالي السطر'), 'Customer copy must not expose individual unit prices or line totals');

  // Rep invoice: keeps full details + 7 tuned columns
  assert.equal(DEFAULT_CUSTOMER_PRINT_SETTINGS.columnWidthsPct.length, 4);
  assert.equal(DEFAULT_REP_PRINT_SETTINGS.columnWidthsPct.length, 7);
  assert.ok(repHtml.includes('بسكويت كريمة شوكولاتة فاخرة عائلي 24 عبوة'));
  assert.ok(repHtml.includes('عصير مانجو طبيعي 100% تترباك 1 لتر بدون سكر مضاف'));
  assert.ok(repHtml.includes('شوكولاتة'));
  assert.ok(repHtml.includes('مانجو'));
  assert.ok(repHtml.includes('white-space: normal; word-break: break-word; overflow-wrap: anywhere;'), 'Thermal rep rows must wrap long Arabic names instead of clipping or overflowing');
  assert.ok(repHtml.includes('سعر الوحدة') || repHtml.includes('سعر'), 'Rep copy must retain detailed item pricing');
  assert.ok(repHtml.includes('size: auto'));
  assert.ok(!repHtml.includes('80mm auto'), 'Thermal invoice HTML must not contain an invalid CSS page-size descriptor');
  assert.ok(repHtml.includes('width: 72mm'));

  // Legacy 5-column saved customer layout auto-migrates cleanly to 4 columns
  const migrated = normalizeCopyPrintSettings({ columnWidthsPct: [7, 37, 16, 16, 24] }, 'customer');
  assert.equal(migrated.columnWidthsPct.length, 4);
  const sum = Math.round(migrated.columnWidthsPct.reduce((a, b) => a + b, 0));
  assert.equal(sum, 100);
});

console.log(`\nALL ${passed} THERMAL 80mm & MANDATORY BALANCE RULES ACCEPTANCE TESTS PASSED!`);
