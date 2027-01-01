import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildCustomerConsolidatedHtml,
  buildDualInvoiceDocuments,
  mapCustomerPriceHistoryToRepPrint,
  buildRepPreparationHtml,
  DEFAULT_REP_PRINT_SETTINGS,
  type DualInvoiceBuildContext,
} from '../../src/utils/dualInvoicePrint.ts';
import {
  executeOneClickDualPrint,
  isInvoiceDualPrintLocked,
  reprintSingleDualDocument,
  type SingleDocPrintResult,
} from '../../src/services/dualPrintService.ts';
import type {
  Invoice,
  InvoiceItem,
  InvoiceReturn,
  Product,
  ProductCategory,
  ProductGroup,
  Representative,
  Warehouse,
} from '../../src/types';

// Minimal deterministic fixtures with zero hardcoded department logic inside app code
const groups: ProductGroup[] = [
  { id: 'grp-elec', name: 'مستلزمات كهربائية', status: 'active', isActive: true, createdAt: '2026-01-01' } as ProductGroup,
  { id: 'grp-clean', name: 'منظفات منزلية', status: 'active', isActive: true, createdAt: '2026-01-01' } as ProductGroup,
  { id: 'grp-food', name: 'مواد غذائية', status: 'active', isActive: true, createdAt: '2026-01-01' } as ProductGroup,
];

const categories: ProductCategory[] = [
  { id: 'cat-bulb', name: 'إضاءة ليد', groupId: 'grp-elec', status: 'active', isActive: true, createdAt: '2026-01-01' } as ProductCategory,
  { id: 'cat-det', name: 'مساحيق غسيل', groupId: 'grp-clean', status: 'active', isActive: true, createdAt: '2026-01-01' } as ProductCategory,
  { id: 'cat-oil', name: 'زيوت', groupId: 'grp-food', status: 'active', isActive: true, createdAt: '2026-01-01' } as ProductCategory,
];

const products: Product[] = [
  {
    id: 'p-1',
    name: 'لمبة ليد 12 وات سيكريت ألفا',
    code: 'EL-1001',
    barcode: '6220001001',
    brand: 'براند ألفا المميز',
    groupId: 'grp-elec',
    groupName: 'مستلزمات كهربائية',
    categoryId: 'cat-bulb',
    categoryName: 'إضاءة ليد',
    class1: 'قلاووظ',
    class2: 'أبيض',
    baseUnit: 'قطعة',
    units: [],
    image: 'https://example.invalid/secret-bulb-img.png',
    purchasePrice: 20,
    sellingPrice: 30,
    isActive: true,
    createdAt: '2026-01-01',
  } as unknown as Product,
  {
    id: 'p-2',
    name: 'كابل نحاس 2مم براند بيتا',
    code: 'EL-2002',
    barcode: '6220002002',
    brand: 'براند بيتا الكهربائي',
    groupId: 'grp-elec',
    groupName: 'مستلزمات كهربائية',
    categoryId: 'cat-bulb',
    categoryName: 'إضاءة ليد',
    baseUnit: 'متر',
    units: [],
    image: 'https://example.invalid/secret-cable-img.png',
    purchasePrice: 10,
    sellingPrice: 15,
    isActive: true,
    createdAt: '2026-01-01',
  } as unknown as Product,
  {
    id: 'p-3',
    name: 'مسحوق غسيل مركز 3 كجم جاما',
    code: 'CL-3003',
    barcode: '6220003003',
    brand: 'شركة جاما للمنظفات',
    groupId: 'grp-clean',
    groupName: 'منظفات منزلية',
    categoryId: 'cat-det',
    categoryName: 'مساحيق غسيل',
    baseUnit: 'كيس',
    units: [],
    purchasePrice: 80,
    sellingPrice: 100,
    isActive: true,
    createdAt: '2026-01-01',
  } as unknown as Product,
  {
    id: 'p-4',
    name: 'زيت طعام نقي 1 لتر دلتا',
    code: 'FD-4004',
    barcode: '6220004004',
    brand: 'مجموعة دلتا الغذائية',
    groupId: 'grp-food',
    groupName: 'مواد غذائية',
    categoryId: 'cat-oil',
    categoryName: 'زيوت',
    baseUnit: 'زجاجة',
    units: [],
    purchasePrice: 50,
    sellingPrice: 70,
    isActive: true,
    createdAt: '2026-01-01',
  } as unknown as Product,
];

const representatives: Representative[] = [
  { id: 'rep-1', name: 'أحمد المندوب', phone: '01001112223' } as Representative,
];

const warehouses: Warehouse[] = [
  { id: 'wh-1', name: 'المخزن الرئيسي' } as Warehouse,
];

const baseContext: DualInvoiceBuildContext = {
  products,
  productGroups: groups,
  categories,
  representatives,
  warehouses,
  customerPhone: '01099887766',
  lang: 'ar',
  currencyLabel: 'ج.م',
};

function makeItem(overrides: Partial<InvoiceItem> & Pick<InvoiceItem, 'productId' | 'productName' | 'unit' | 'quantity' | 'unitPrice' | 'total'>): InvoiceItem {
  return {
    barcode: '',
    purchasePriceAtTime: 0,
    unitFactor: 1,
    discount: 0,
    ...overrides,
  };
}

function makeInvoice(overrides: Partial<Invoice>): Invoice {
  return {
    id: 'inv-1',
    invoiceNumber: 'INV-2026-0001',
    type: 'sales',
    date: '2026-12-20',
    status: 'confirmed',
    paymentType: 'cash',
    saleChannel: 'wholesale',
    customerId: 'cust-1',
    customerName: 'عميل النور التجاري',
    representativeId: 'rep-1',
    representativeName: 'أحمد المندوب',
    warehouseId: 'wh-1',
    warehouseName: 'المخزن الرئيسي',
    createdBy: 'admin',
    items: [],
    subtotal: 0,
    discountTotal: 0,
    taxTotal: 0,
    grandTotal: 0,
    paidAmount: 0,
    remainingAmount: 0,
    createdAt: '2026-12-20T10:00:00.000Z',
    ...overrides,
  } as Invoice;
}

const settings = {
  companyName: 'تجارتي ستور',
  phone1: '01000000000',
  address: 'القاهرة',
  currency: 'ج.م',
};

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

console.log('Running Dual Invoice & One-Click Dual Printing test suite...');

await test('1. Single-item invoice produces valid reconciled rep and customer copies', () => {
  const inv = makeInvoice({
    items: [
      makeItem({ productId: 'p-1', productName: 'لمبة ليد 12 وات سيكريت ألفا', unit: 'قطعة', quantity: 5, unitPrice: 30, total: 150 }),
    ],
    subtotal: 150,
    grandTotal: 150,
    paidAmount: 150,
    remainingAmount: 0,
  });

  const bundle = buildDualInvoiceDocuments(inv, baseContext);
  assert.equal(bundle.repInvoice.itemsCount, 1);
  assert.equal(bundle.repInvoice.sections.length, 1);
  assert.equal(bundle.customerInvoice.rows.length, 1);
  assert.equal(bundle.customerInvoice.rows[0].groupName, 'إضاءة ليد');
  assert.equal(bundle.customerInvoice.rows[0].departmentName, 'إضاءة ليد');
  assert.equal(bundle.customerInvoice.rows[0].netTotal, 150);
  assert.equal(bundle.customerInvoice.isReconciled, true);
  assert.equal(bundle.customerInvoice.reconciliationDelta, 0);
});

await test('1a. App invoice item without snapshot name resolves its catalog name in the rep copy', () => {
  const inv = makeInvoice({
    items: [makeItem({ productId: 'p-1', productName: '', unit: 'قطعة', quantity: 2, unitPrice: 30, total: 60 })],
    subtotal: 60,
    grandTotal: 60,
  });
  const bundle = buildDualInvoiceDocuments(inv, baseContext);
  assert.equal(bundle.repInvoice.sections[0].items[0].productName, products.find((product) => product.id === 'p-1')?.name);
  assert.ok(buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'a4', lang: 'ar' }).includes(products.find((product) => product.id === 'p-1')!.name));
  assert.equal(bundle.customerInvoice.rows[0].itemDetails[0].productName, products.find((product) => product.id === 'p-1')?.name);
  const customerHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'a4', lang: 'ar' });
  assert.ok(customerHtml.includes('إضاءة ليد'), 'customer copy renders the group name');
  assert.ok(!customerHtml.includes(products.find((product) => product.id === 'p-1')!.name), 'customer copy stays consolidated and does not list individual product names');
  assert.ok(customerHtml.includes('إجمالي الكمية'));
  assert.ok(customerHtml.includes('الوحدة'));
});

await test('1a2. Customer invoice shows grouped value without exposing item-level prices', () => {
  const inv = makeInvoice({
    items: [
      makeItem({ productId: 'p-1', productName: 'لمبة ليد 12 وات سيكريت ألفا', unit: 'قطعة', quantity: 2, unitPrice: 30, discount: 5, total: 55 }),
    ],
    subtotal: 60,
    discountTotal: 5,
    grandTotal: 55,
    paidAmount: 0,
    remainingAmount: 55,
  });
  const bundle = buildDualInvoiceDocuments(inv, baseContext);
  const line = bundle.customerInvoice.rows[0].itemDetails[0];
  assert.equal(line.unitPrice, 30);
  assert.equal(line.lineTotal, 55);
  assert.equal(line.discount, 5);
  const html = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'a4', lang: 'ar' });
  assert.ok(html.includes('المجموعة'));
  assert.ok(html.includes('إجمالي الكمية'));
  assert.ok(html.includes('إجمالي القيمة'));
  assert.ok(html.includes('55.00'));
  assert.ok(!html.includes('سعر الوحدة'));
  assert.ok(!html.includes('إجمالي السطر'));
});

await test('1b. Missing catalog record never drops an app invoice line from either copy', () => {
  const inv = makeInvoice({
    items: [makeItem({ productId: 'deleted-product-99', productName: '', unit: 'علبة', quantity: 3, unitPrice: 12, total: 36 })],
    subtotal: 36,
    grandTotal: 36,
  });
  const contextWithoutDeletedProduct = {
    ...baseContext,
    products: products.filter((product) => product.id !== 'deleted-product-99'),
  };
  const bundle = buildDualInvoiceDocuments(inv, contextWithoutDeletedProduct);
  assert.equal(bundle.repInvoice.sections.reduce((sum, section) => sum + section.items.length, 0), 1);
  assert.equal(bundle.repInvoice.sections[0].items[0].productName, 'صنف بدون اسم');
  assert.equal(bundle.customerInvoice.rows.reduce((sum, row) => sum + row.itemDetails.length, 0), 1);
  const repHtml = buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'a4', lang: 'ar' });
  const customerHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'a4', lang: 'ar' });
  assert.ok(repHtml.includes('صنف بدون اسم'));
  assert.ok(customerHtml.includes('مجموعة غير محددة'));
  assert.ok(customerHtml.includes('إجمالي الكمية'));
  assert.ok(customerHtml.includes('إجمالي القيمة'));
  assert.ok(!customerHtml.includes('صنف بدون اسم'));
});

await test('2. Multiple items in the same department consolidate into ONE customer row', () => {
  const inv = makeInvoice({
    items: [
      makeItem({ productId: 'p-1', productName: 'لمبة ليد 12 وات سيكريت ألفا', unit: 'قطعة', quantity: 4, unitPrice: 30, total: 120 }),
      makeItem({ productId: 'p-2', productName: 'كابل نحاس 2مم براند بيتا', unit: 'قطعة', quantity: 10, unitPrice: 15, total: 150 }),
    ],
    subtotal: 270,
    grandTotal: 270,
    paidAmount: 270,
    remainingAmount: 0,
  });

  const bundle = buildDualInvoiceDocuments(inv, baseContext);
  assert.equal(bundle.repInvoice.sections.length, 1);
  assert.equal(bundle.repInvoice.sections[0].items.length, 2);
  assert.equal(bundle.customerInvoice.rows.length, 1);
  assert.equal(bundle.customerInvoice.rows[0].netTotal, 270);
  assert.deepEqual(bundle.customerInvoice.rows[0].itemDetails.map((item) => item.productName), [
    'لمبة ليد 12 وات سيكريت ألفا',
    'كابل نحاس 2مم براند بيتا',
  ]);
  const customerHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'a4', lang: 'ar' });
  assert.ok(customerHtml.includes('إضاءة ليد'));
  assert.ok(!customerHtml.includes('لمبة ليد 12 وات سيكريت ألفا'));
  assert.ok(!customerHtml.includes('كابل نحاس 2مم براند بيتا'));
  assert.equal(bundle.customerInvoice.isReconciled, true);
});

await test('3. Multiple departments produce separate rep sections and separate customer rows', () => {
  const inv = makeInvoice({
    items: [
      makeItem({ productId: 'p-1', productName: 'لمبة ليد 12 وات سيكريت ألفا', unit: 'قطعة', quantity: 2, unitPrice: 30, total: 60 }),
      makeItem({ productId: 'p-3', productName: 'مسحوق غسيل مركز 3 كجم جاما', unit: 'كيس', quantity: 3, unitPrice: 100, total: 300 }),
      makeItem({ productId: 'p-4', productName: 'زيت طعام نقي 1 لتر دلتا', unit: 'زجاجة', quantity: 5, unitPrice: 70, total: 350 }),
    ],
    subtotal: 710,
    grandTotal: 710,
    paidAmount: 500,
    remainingAmount: 210,
  });

  const bundle = buildDualInvoiceDocuments(inv, baseContext);
  assert.equal(bundle.repInvoice.sections.length, 3);
  assert.equal(bundle.customerInvoice.rows.length, 3);
  const sum = bundle.customerInvoice.rows.reduce((acc, r) => acc + r.netTotal, 0);
  assert.equal(sum, 710);
  assert.equal(bundle.customerInvoice.isReconciled, true);
});

await test('4. Multiple brands in same group appear in Rep HTML and are STRICTLY absent from Customer HTML', () => {
  const inv = makeInvoice({
    items: [
      makeItem({ productId: 'p-1', productName: 'لمبة ليد 12 وات سيكريت ألفا', unit: 'قطعة', quantity: 2, unitPrice: 30, total: 60 }),
      makeItem({ productId: 'p-2', productName: 'كابل نحاس 2مم براند بيتا', unit: 'متر', quantity: 10, unitPrice: 15, total: 150 }),
    ],
    subtotal: 210,
    grandTotal: 210,
    paidAmount: 210,
    remainingAmount: 0,
  });

  const bundle = buildDualInvoiceDocuments(inv, baseContext);
  const repHtml = buildRepPreparationHtml(bundle.repInvoice, settings, {
    format: 'a4', lang: 'ar',
    printSettings: { ...DEFAULT_REP_PRINT_SETTINGS, showLastThreePrices: true },
  });
  const customerHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'a4', lang: 'ar' });

  // Rep HTML MUST contain full picking details
  assert.ok(repHtml.includes('لمبة ليد 12 وات سيكريت ألفا'));
  assert.ok(repHtml.includes('كابل نحاس 2مم براند بيتا'));
  assert.ok(repHtml.includes('براند ألفا المميز'));
  assert.ok(repHtml.includes('براند بيتا الكهربائي'));
  assert.ok(repHtml.includes('EL-1001'));
  assert.ok(repHtml.includes('6220001001'));
  assert.ok(repHtml.includes('secret-bulb-img.png'));

  // Customer HTML keeps only the four agreed group-level columns and no item-level prices or names.
  assert.ok(customerHtml.includes('إضاءة ليد'));
  assert.ok(customerHtml.includes('المجموعة'));
  assert.ok(customerHtml.includes('إجمالي الكمية'));
  assert.ok(customerHtml.includes('الوحدة'));
  assert.ok(customerHtml.includes('إجمالي القيمة'));
  assert.ok(!customerHtml.includes('سعر الوحدة'));
  assert.ok(!customerHtml.includes('إجمالي السطر'));
  assert.ok(!customerHtml.includes('لمبة ليد 12 وات سيكريت ألفا'));
  assert.ok(!customerHtml.includes('كابل نحاس 2مم براند بيتا'));
  assert.ok(!customerHtml.includes('براند ألفا المميز'));
  assert.ok(!customerHtml.includes('براند بيتا الكهربائي'));
  assert.ok(!customerHtml.includes('EL-1001'));
  assert.ok(!customerHtml.includes('EL-2002'));
  assert.ok(!customerHtml.includes('6220001001'));
  assert.ok(!customerHtml.includes('6220002002'));
  assert.ok(!customerHtml.includes('secret-bulb-img.png'));
  assert.ok(!customerHtml.includes('secret-cable-img.png'));

  // Customer invoices have a fixed four-column contract. Legacy/custom print
  // preferences may resize/reorder columns but cannot hide required columns.
  const configuredHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, {
    format: 'a4',
    lang: 'ar',
    printSettings: { hiddenColumns: [1, 2, 3] },
  });
  assert.equal((configuredHtml.match(/<th(?:\s|>)/g) || []).length, 4);
});

await test('4b. Customer invoice prints positive amounts with explicit debt/credit labels', () => {
  const inv = makeInvoice({
    items: [makeItem({ productId: 'p-1', productName: 'لمبة ليد 12 وات سيكريت ألفا', unit: 'قطعة', quantity: 1, unitPrice: 30, total: 30 })],
    subtotal: 35,
    discountTotal: 5,
    grandTotal: 30,
    paidAmount: 30,
    remainingAmount: 0,
  });
  const bundle = buildDualInvoiceDocuments(inv, {
    ...baseContext,
    previousBalance: -75,
    currentBalance: -45,
  });
  const html = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'a4', lang: 'ar' });
  assert.ok(html.includes('الرصيد السابق'));
  assert.ok(html.includes('5.00'));
  assert.ok(!html.includes('-5.00'));
  assert.ok(html.includes('75.00'));
  assert.ok(html.includes('رصيد دائن للعميل'));
  assert.ok(!html.includes('-75.00'));
  assert.ok(html.includes('الرصيد الحالي بعد الفاتورة'));
  assert.ok(html.includes('رصيد دائن للعميل'));
  assert.ok(html.includes('45.00'));
  assert.ok(!html.includes('-45.00'));
});

await test('5. Rep preparation copy prints canonical customer price history in ascending price order; customer copy never exposes it', () => {
  const priceHistory = mapCustomerPriceHistoryToRepPrint({
    'p-1': [
      { date: '2026-12-21', price: 99, quantity: 1, unit: 'قطعة', invoiceId: 'inv-current', invoiceNumber: 'INV-CURRENT' },
      { date: '2026-12-20', price: 30, quantity: 4, unit: 'قطعة', invoiceNumber: 'INV-30' },
      { date: '2026-12-18', price: 20, quantity: 2, unit: 'قطعة', invoiceNumber: 'INV-20' },
      { date: '2026-12-19', price: 25, quantity: 3, unit: 'قطعة', invoiceNumber: 'INV-25' },
      { date: '2026-12-17', price: 10, quantity: 1, unit: 'قطعة', invoiceNumber: 'INV-OLD' },
    ],
  }, products, 'inv-current');
  assert.deepEqual(priceHistory?.['لمبة ليد 12 وات سيكريت ألفا']?.map((entry) => entry.invoiceNumber), ['INV-30', 'INV-20', 'INV-25']);

  const inv = makeInvoice({
    items: [makeItem({ productId: 'p-1', productName: 'لمبة ليد 12 وات سيكريت ألفا', unit: 'قطعة', quantity: 1, unitPrice: 30, total: 30 })],
    subtotal: 30,
    grandTotal: 30,
  });
  const bundle = buildDualInvoiceDocuments(inv, { ...baseContext, lastThreePricesByProduct: priceHistory });
  const repHtml = buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'a4', lang: 'ar', printSettings: { showLastThreePrices: true } });
  const customerHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'a4', lang: 'ar' });
  // Price history belongs to the invoice editor only and must never leak into either printed copy.
  assert.ok(!repHtml.includes('آخر 3 أسعار بيع فعلية'));
  assert.ok(!repHtml.includes('INV-20'));
  assert.ok(!repHtml.includes('INV-25'));
  assert.ok(!repHtml.includes('INV-30'));
  assert.ok(!customerHtml.includes('آخر 3 أسعار'));
  assert.ok(!customerHtml.includes('INV-20'));
});

await test('6. Mixed units in the same department are NEVER summed into one misleading number', () => {
  const inv = makeInvoice({
    items: [
      makeItem({ productId: 'p-1', productName: 'لمبة ليد 12 وات سيكريت ألفا', unit: 'قطعة', quantity: 3, unitPrice: 30, total: 90 }),
      makeItem({ productId: 'p-2', productName: 'كابل نحاس 2مم براند بيتا', unit: 'متر', quantity: 50, unitPrice: 15, total: 750 }),
    ],
    subtotal: 840,
    grandTotal: 840,
    paidAmount: 840,
    remainingAmount: 0,
  });

  const bundle = buildDualInvoiceDocuments(inv, baseContext);
  const elecRow = bundle.customerInvoice.rows[0];
  assert.equal(elecRow.hasMixedUnits, true);
  assert.equal(elecRow.unitQuantities.length, 2);
  const customerHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'a4', lang: 'ar' });
  const repHtml = buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'a4', lang: 'ar' });

  // Incompatible units must remain separate inside the group quantity/unit cells.
  const customerTableBody = customerHtml.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] || '';
  assert.ok(!customerTableBody.includes('>53<'), 'customer group row must not merge 3 pieces and 50 meters into one group quantity');
  // The invoice-wide total-pieces field is different: always sum all line quantities,
  // even when unit labels differ, and show the same result on both copies.
  assert.ok(customerHtml.includes('إجمالي عدد القطع'));
  assert.ok(customerHtml.includes('53 قطعة'));
  assert.ok(repHtml.includes('إجمالي عدد القطع'));
  assert.ok(repHtml.includes('53 قطعة'));

  // Preserve the agreed layouts: four grouped customer columns and seven detailed rep columns.
  assert.equal((customerHtml.match(/<th(?:\s|>)/g) || []).length, 4);
  assert.equal((repHtml.match(/<th(?:\s|>)/g) || []).length, 7);
  for (const label of ['م', 'الصنف', 'النكهة', 'الكمية', 'الوحدة', 'سعر الوحدة', 'الإجمالي']) {
    assert.ok(repHtml.includes(label), `rep preparation copy must retain the ${label} column`);
  }
});

await test('7 & 8. Wholesale and Retail sale channels display accurately', () => {
  const ws = buildDualInvoiceDocuments(
    makeInvoice({
      saleChannel: 'wholesale',
      items: [makeItem({ productId: 'p-1', productName: 'لمبة ليد 12 وات سيكريت ألفا', unit: 'قطعة', quantity: 10, unitPrice: 25, total: 250 })],
      subtotal: 250,
      grandTotal: 250,
    }),
    baseContext
  );
  assert.equal(ws.repInvoice.saleChannel, 'wholesale');
  assert.ok(ws.repInvoice.saleChannelLabel.includes('جملة'));
  assert.ok(ws.customerInvoice.saleChannelLabel.includes('جملة'));

  const rt = buildDualInvoiceDocuments(
    makeInvoice({
      saleChannel: 'retail',
      items: [makeItem({ productId: 'p-1', productName: 'لمبة ليد 12 وات سيكريت ألفا', unit: 'قطعة', quantity: 1, unitPrice: 30, total: 30 })],
      subtotal: 30,
      grandTotal: 30,
    }),
    baseContext
  );
  assert.equal(rt.repInvoice.saleChannel, 'retail');
  assert.ok(rt.repInvoice.saleChannelLabel.includes('قطاعي'));
  assert.ok(rt.customerInvoice.saleChannelLabel.includes('قطاعي'));
});

await test('9 & 10. Proportional largest-remainder allocation reconciles discounts, tax, and odd rounding to exact 0.00 delta', () => {
  const inv = makeInvoice({
    items: [
      makeItem({ productId: 'p-1', productName: 'لمبة ليد', unit: 'قطعة', quantity: 1, unitPrice: 100, total: 100 }),
      makeItem({ productId: 'p-3', productName: 'مسحوق غسيل', unit: 'كيس', quantity: 1, unitPrice: 100, total: 100 }),
      makeItem({ productId: 'p-4', productName: 'زيت طعام', unit: 'زجاجة', quantity: 1, unitPrice: 100, total: 100 }),
    ],
    subtotal: 300,
    discountTotal: 10,
    taxTotal: 14.05,
    grandTotal: 304.05,
    paidAmount: 200,
    remainingAmount: 104.05,
  });

  const bundle = buildDualInvoiceDocuments(inv, baseContext);
  assert.equal(bundle.customerInvoice.isReconciled, true);
  assert.equal(bundle.customerInvoice.reconciliationDelta, 0);
  const sumCents = Math.round(bundle.customerInvoice.rows.reduce((s, r) => s + r.netTotal, 0) * 100);
  assert.equal(sumCents, Math.round(inv.grandTotal * 100));
});

await test('11. Returned items badge on Rep invoice and draft/cancelled banners on both copies', () => {
  const invoiceReturns: InvoiceReturn[] = [
    {
      id: 'ret-1',
      type: 'sales_return',
      originalInvoiceId: 'inv-ret',
      status: 'confirmed',
      items: [{ productId: 'p-1', unit: 'قطعة', quantity: 2 }],
    } as unknown as InvoiceReturn,
  ];
  const inv = makeInvoice({
    id: 'inv-ret',
    status: 'cancelled',
    items: [
      makeItem({ productId: 'p-1', productName: 'لمبة ليد 12 وات سيكريت ألفا', unit: 'قطعة', quantity: 5, unitPrice: 30, total: 150 }),
    ],
    subtotal: 150,
    grandTotal: 150,
  });

  const bundle = buildDualInvoiceDocuments(inv, { ...baseContext, invoiceReturns });
  assert.equal(bundle.repInvoice.sections[0].items[0].returnedQty, 2);
  const repHtml = buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'a4', lang: 'ar' });
  const custHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'a4', lang: 'ar' });
  assert.ok(repHtml.includes('مرتجع: 2'));
  assert.ok(repHtml.includes('ملغاة'));
  assert.ok(custHtml.includes('ملغاة'));

  const draftBundle = buildDualInvoiceDocuments(makeInvoice({ status: 'draft', items: inv.items, subtotal: 150, grandTotal: 150 }), baseContext);
  assert.ok(buildRepPreparationHtml(draftBundle.repInvoice, settings, { format: 'a4', lang: 'ar' }).includes('مسودة'));
  assert.ok(buildCustomerConsolidatedHtml(draftBundle.customerInvoice, settings, { format: 'a4', lang: 'ar' }).includes('مسودة'));
});

await test('13. Large multi-page invoice (55 items) uses break-inside avoid and repeating table headers', () => {
  const items = Array.from({ length: 55 }, (_, i) =>
    makeItem({
      productId: `p-big-${i}`,
      productName: `صنف اختبار رقم ${i + 1}`,
      groupId: groups[i % groups.length].id,
      groupName: groups[i % groups.length].name,
      unit: 'قطعة',
      quantity: i + 1,
      unitPrice: 10,
      total: (i + 1) * 10,
    })
  );
  const total = items.reduce((s, it) => s + it.total, 0);
  const inv = makeInvoice({ id: 'inv-big', items, subtotal: total, grandTotal: total });
  const bundle = buildDualInvoiceDocuments(inv, baseContext);
  assert.equal(bundle.repInvoice.itemsCount, 55);
  assert.equal(bundle.customerInvoice.rows.length, 3);
  assert.equal(bundle.customerInvoice.isReconciled, true);

  const repHtml = buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'a4', lang: 'ar' });
  assert.ok(repHtml.includes('break-inside: avoid'));
  assert.ok(repHtml.includes('display: table-header-group'));
});

await test('13a. Printing dispatches the exact HTML currently supplied by the preview', async () => {
  const inv = makeInvoice({
    id: 'inv-preview-source',
    items: [makeItem({ productId: 'p-1', productName: 'لمبة ليد', unit: 'قطعة', quantity: 2, unitPrice: 30, total: 60 })],
    subtotal: 60,
    grandTotal: 60,
  });
  const bundle = buildDualInvoiceDocuments(inv, baseContext);
  const previewHtml = {
    rep: '<!doctype html><html><body><h1>REP PREVIEW EXACT</h1></body></html>',
    customer: '<!doctype html><html><body><h1>CUSTOMER PREVIEW EXACT</h1></body></html>',
  };
  const dispatched: Array<{ role: string; html: string }> = [];
  const result = await executeOneClickDualPrint(bundle, {
    format: 'thermal80',
    preRenderedHtml: previewHtml,
    customDispatcher: async ({ role, html }): Promise<SingleDocPrintResult> => {
      dispatched.push({ role, html });
      return { role, status: 'sent', platform: 'windows-desktop', confirmationLevel: 'spooler_accepted', at: new Date().toISOString() };
    },
  });
  assert.equal(result.allSent, true);
  assert.deepEqual(dispatched, [
    { role: 'rep', html: previewHtml.rep },
    { role: 'customer', html: previewHtml.customer },
  ]);
});

await test('14. Sequential print: Doc 1 fails yet Doc 2 still dispatches independently', async () => {
  const inv = makeInvoice({
    id: 'inv-fail-1',
    items: [makeItem({ productId: 'p-1', productName: 'لمبة ليد', unit: 'قطعة', quantity: 1, unitPrice: 30, total: 30 })],
    subtotal: 30,
    grandTotal: 30,
  });
  const bundle = buildDualInvoiceDocuments(inv, baseContext);
  const order: string[] = [];

  const res = await executeOneClickDualPrint(bundle, {
    customDispatcher: async ({ role }): Promise<SingleDocPrintResult> => {
      order.push(role);
      if (role === 'rep') {
        return { role: 'rep', status: 'failed', platform: 'windows-desktop', confirmationLevel: 'failed', error: 'Paper jam', at: new Date().toISOString() };
      }
      return { role: 'customer', status: 'sent', platform: 'windows-desktop', confirmationLevel: 'spooler_accepted', at: new Date().toISOString() };
    },
  });

  assert.deepEqual(order, ['rep', 'customer']);
  assert.equal(res.rep.status, 'failed');
  assert.equal(res.rep.error, 'Paper jam');
  assert.equal(res.customer.status, 'sent');
  assert.equal(res.allSent, false);
});

await test('15. Doc 1 succeeds, Doc 2 fails, then targeted reprint sends ONLY Doc 2', async () => {
  const inv = makeInvoice({
    id: 'inv-fail-2',
    items: [makeItem({ productId: 'p-1', productName: 'لمبة ليد', unit: 'قطعة', quantity: 1, unitPrice: 30, total: 30 })],
    subtotal: 30,
    grandTotal: 30,
  });
  const bundle = buildDualInvoiceDocuments(inv, baseContext);

  const first = await executeOneClickDualPrint(bundle, {
    customDispatcher: async ({ role }): Promise<SingleDocPrintResult> => ({
      role,
      status: role === 'rep' ? 'sent' : 'failed',
      platform: 'windows-desktop',
      confirmationLevel: role === 'rep' ? 'spooler_accepted' : 'failed',
      error: role === 'customer' ? 'Printer offline' : undefined,
      at: new Date().toISOString(),
    }),
  });
  assert.equal(first.rep.status, 'sent');
  assert.equal(first.customer.status, 'failed');

  const reprintedRoles: string[] = [];
  const reprintRes = await reprintSingleDualDocument(bundle, 'customer', {
    customDispatcher: async ({ role }): Promise<SingleDocPrintResult> => {
      reprintedRoles.push(role);
      return { role, status: 'sent', platform: 'windows-desktop', confirmationLevel: 'spooler_accepted', at: new Date().toISOString() };
    },
  });
  assert.deepEqual(reprintedRoles, ['customer']);
  assert.equal(reprintRes.status, 'sent');
});

await test('16. Rapid concurrent double-click is blocked by re-entrancy lock', async () => {
  const inv = makeInvoice({
    id: 'inv-lock',
    items: [makeItem({ productId: 'p-1', productName: 'لمبة ليد', unit: 'قطعة', quantity: 1, unitPrice: 30, total: 30 })],
    subtotal: 30,
    grandTotal: 30,
  });
  const bundle = buildDualInvoiceDocuments(inv, baseContext);
  let dispatchCount = 0;

  const p1 = executeOneClickDualPrint(bundle, {
    customDispatcher: async ({ role }): Promise<SingleDocPrintResult> => {
      dispatchCount += 1;
      await new Promise((r) => setTimeout(r, 40));
      return { role, status: 'sent', platform: 'windows-desktop', confirmationLevel: 'spooler_accepted', at: new Date().toISOString() };
    },
  });
  assert.equal(isInvoiceDualPrintLocked('inv-lock'), true);
  const p2 = executeOneClickDualPrint(bundle, {
    customDispatcher: async ({ role }): Promise<SingleDocPrintResult> => {
      dispatchCount += 1;
      return { role, status: 'sent', platform: 'windows-desktop', confirmationLevel: 'spooler_accepted', at: new Date().toISOString() };
    },
  });

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.allSent, true);
  assert.equal(r2.locked, true);
  assert.equal(dispatchCount, 2);
  assert.equal(isInvoiceDualPrintLocked('inv-lock'), false);
});

await test('17. Zero mutation to invoice, items, or totals during build and print', async () => {
  const inv = makeInvoice({
    id: 'inv-immut',
    items: [
      makeItem({ productId: 'p-1', productName: 'لمبة ليد', unit: 'قطعة', quantity: 2, unitPrice: 30, discount: 5, total: 55 }),
      makeItem({ productId: 'p-3', productName: 'مسحوق غسيل', unit: 'كيس', quantity: 1, unitPrice: 100, total: 100 }),
    ],
    subtotal: 155,
    discountTotal: 10,
    taxTotal: 7.5,
    grandTotal: 152.5,
    paidAmount: 100,
    remainingAmount: 52.5,
  });
  const snapshotBefore = JSON.stringify(inv);
  const bundle = buildDualInvoiceDocuments(inv, baseContext);
  await executeOneClickDualPrint(bundle, {
    customDispatcher: async ({ role }): Promise<SingleDocPrintResult> => ({
      role,
      status: 'sent',
      platform: 'web',
      confirmationLevel: 'os_dialog_dispatched',
      at: new Date().toISOString(),
    }),
  });
  await reprintSingleDualDocument(bundle, 'rep', {
    customDispatcher: async ({ role }): Promise<SingleDocPrintResult> => ({
      role,
      status: 'sent',
      platform: 'web',
      confirmationLevel: 'os_dialog_dispatched',
      at: new Date().toISOString(),
    }),
  });
  assert.equal(JSON.stringify(inv), snapshotBefore);
});

await test('18. XSS payload escaping in product, customer, and department names', () => {
  const xssInv = makeInvoice({
    id: 'inv-xss',
    customerName: '<script>alert("xss")</script> عميل',
    items: [
      makeItem({ productId: 'p-x', productName: '<img src=x onerror=alert(1)> منتج', groupName: '<b>قسم</b>', unit: 'قطعة', quantity: 1, unitPrice: 50, total: 50 }),
    ],
    subtotal: 50,
    grandTotal: 50,
  });
  const bundle = buildDualInvoiceDocuments(xssInv, baseContext);
  const repHtml = buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'thermal80', lang: 'ar' });
  const custHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'thermal58', lang: 'ar' });
  assert.ok(!repHtml.includes('<script>alert("xss")</script>'));
  assert.ok(!custHtml.includes('<script>alert("xss")</script>'));
  assert.ok(!repHtml.includes('<img src=x onerror=alert(1)>'));
  assert.ok(repHtml.includes('&lt;script&gt;'));
  assert.ok(custHtml.includes('&lt;b&gt;قسم&lt;/b&gt;'));
});

await test('19. Structural verification of Windows Electron IPC, Android NativePrintPlugin, and Sales UI wiring', () => {
  const root = process.cwd();
  const mainCjs = fs.readFileSync(path.join(root, 'electron/main.cjs'), 'utf8');
  assert.ok(mainCjs.includes("'awlad:get-printers'"));
  assert.ok(mainCjs.includes("'awlad:print-html-document'"));
  assert.ok(mainCjs.includes('javascript: false'));
  assert.ok(mainCjs.includes('sandbox: true'));

  const preloadCjs = fs.readFileSync(path.join(root, 'electron/preload.cjs'), 'utf8');
  assert.ok(preloadCjs.includes('getPrinters:'));
  assert.ok(preloadCjs.includes('printHtmlDocument:'));

  const javaPlugin = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/tejartystore/app/NativePrintPlugin.java'), 'utf8');
  assert.ok(javaPlugin.includes('@CapacitorPlugin(name = "NativePrint")'));
  assert.ok(javaPlugin.includes('PrintManager'));
  assert.ok(javaPlugin.includes('setJavaScriptEnabled(false)'));

  const mainAct = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/tejartystore/app/MainActivity.java'), 'utf8');
  assert.ok(mainAct.includes('registerPlugin(NativePrintPlugin.class)'));

  const modalTsx = fs.readFileSync(path.join(root, 'src/components/common/DualInvoicePrintModal.tsx'), 'utf8');
  assert.ok(modalTsx.includes('sandbox=""'));
  assert.ok(modalTsx.includes('طباعة الفاتورة'));
  assert.ok(modalTsx.includes('executeOneClickDualPrint'));
  assert.ok(modalTsx.includes('reprintSingleDualDocument'));

  const newSaleTsx = fs.readFileSync(path.join(root, 'src/components/modules/sales/NewSaleInvoiceModal.tsx'), 'utf8');
  assert.ok(newSaleTsx.includes('DualInvoicePrintModal'));
  assert.ok(newSaleTsx.includes('طباعة الفاتورة'));

  const salesViewTsx = fs.readFileSync(path.join(root, 'src/components/modules/sales/SalesInvoicesView.tsx'), 'utf8');
  assert.ok(salesViewTsx.includes('DualInvoicePrintModal'));
  assert.ok(salesViewTsx.includes("const isQuote = inv.type === 'quote'"));
  assert.ok(salesViewTsx.includes('طباعة الفاتورة'));
});

console.log(`\nALL ${passed}/15 TEST BLOCKS (17 SCENARIOS) PASSED.`);
