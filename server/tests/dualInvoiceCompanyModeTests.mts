import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildCustomerConsolidatedHtml,
  buildDualInvoiceDocuments,
  buildRepPreparationHtml,
} from '../../src/utils/dualInvoicePrint';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

console.log('\n=== TEJARTY STORE Dual Invoice Group-Only Policy & Zero-Leakage Verification ===');

const products: any[] = [
  {
    id: 'P-F1',
    code: 'F-01',
    barcode: '62210001',
    name: 'فلامنكو حار',
    brand: 'شركة تايجر',
    brandId: 'BR-TIGER',
    class1: 'حار',
    category: 'فلامنكو',
    baseUnit: 'كرتونة',
    purchasePrice: 7,
    sellingPrice: 10,
    units: [],
  },
  {
    id: 'P-F2',
    code: 'F-02',
    barcode: '62210002',
    name: 'فلامنكو جبنة',
    brand: 'شركة تايجر',
    brandId: 'BR-TIGER',
    class1: 'جبنة',
    category: 'فلامنكو',
    baseUnit: 'كرتونة',
    purchasePrice: 7,
    sellingPrice: 10,
    units: [],
  },
  {
    id: 'P-C1',
    code: 'C-01',
    barcode: '62220001',
    name: 'شبسي ملح',
    brand: 'شركة شبسي',
    brandId: 'BR-CHIPSY',
    class1: 'ملح',
    category: 'شبسي',
    baseUnit: 'كرتونة',
    purchasePrice: 3.5,
    sellingPrice: 5,
    units: [],
  },
  {
    id: 'P-M1',
    code: 'M-01',
    barcode: '62230001',
    name: 'شاي أخضر بالنعناع',
    brand: 'شركة الشاي',
    brandId: 'BR-TEA',
    category: 'مشروبات ساخنة',
    baseUnit: 'كيلو',
    purchasePrice: 40,
    sellingPrice: 60,
    units: [],
  },
  {
    id: 'P-M2',
    code: 'M-02',
    barcode: '62230002',
    name: 'قهوة سريعة الذوبان',
    brand: 'شركة الشاي',
    brandId: 'BR-TEA',
    category: 'مشروبات ساخنة',
    baseUnit: 'علبة',
    purchasePrice: 45,
    sellingPrice: 70,
    units: [],
  },
];

const settings: any = {
  companyName: 'TEJARTY STORE',
  currency: 'ج.م',
  phone1: '01000000000',
  invoiceNotes: 'شكراً لتعاملكم معنا',
  extraSettings: { invoiceTemplate: { showLogo: false } },
};

function makeInvoice(overrides: Record<string, any> = {}): any {
  return {
    id: 'INV-GRP-100',
    invoiceNumber: 'SI-2026-0100',
    type: 'sales',
    status: 'confirmed',
    saleChannel: 'wholesale',
    date: '2026-12-22',
    customerId: 'CUS-1',
    customerName: 'سوبر ماركت الأمل',
    representativeName: 'أحمد مندوب',
    warehouseName: 'المخزن الرئيسي',
    paymentType: 'partial',
    subtotal: 150,
    discountTotal: 0,
    taxTotal: 0,
    grandTotal: 150,
    paidAmount: 100,
    remainingAmount: 50,
    items: [
      {
        productId: 'P-F1',
        productName: 'فلامنكو حار',
        unit: 'كرتونة',
        unitFactor: 1,
        quantity: 6,
        unitPrice: 10,
        purchasePriceAtTime: 7,
        discount: 0,
        total: 60,
      },
      {
        productId: 'P-F2',
        productName: 'فلامنكو جبنة',
        unit: 'كرتونة',
        unitFactor: 1,
        quantity: 4,
        unitPrice: 10,
        purchasePriceAtTime: 7,
        discount: 0,
        total: 40,
      },
      {
        productId: 'P-C1',
        productName: 'شبسي ملح',
        unit: 'كرتونة',
        unitFactor: 1,
        quantity: 10,
        unitPrice: 5,
        purchasePriceAtTime: 3.5,
        discount: 0,
        total: 50,
      },
    ],
    ...overrides,
  };
}

test('1. Groups strictly by product group (المجموعة), ignoring legacy company mode flag', () => {
  const inv = makeInvoice();
  const b = buildDualInvoiceDocuments(inv, { products, groupBy: 'company' });
  assert.equal(b.customerInvoice.groupBy, 'group');
  assert.equal(b.customerInvoice.rows.length, 2);

  const flamenco = b.customerInvoice.rows.find((r) => r.groupName === 'فلامنكو')!;
  const chipsy = b.customerInvoice.rows.find((r) => r.groupName === 'شبسي')!;
  assert.ok(flamenco && chipsy);
  assert.equal(flamenco.totalQtyDisplay, 10);
  assert.equal(flamenco.displayUnit, 'كرتونة');
  assert.equal(flamenco.netTotal, 100);
  assert.equal(chipsy.totalQtyDisplay, 10);
  assert.equal(chipsy.displayUnit, 'كرتونة');
  assert.equal(chipsy.netTotal, 50);
  assert.equal('effectiveUnitPrice' in flamenco, false, 'Must NEVER expose effectiveUnitPrice on customer row');
  assert.equal('unitPrice' in flamenco.unitQuantities[0], false, 'Must NEVER expose unitPrice in unitQuantities');
  assert.equal(b.customerInvoice.isReconciled, true);
});

test('2. Customer invoice HTML has exact 5 columns and zero leakage across A4, 80mm, 58mm', () => {
  const inv = makeInvoice();
  const b = buildDualInvoiceDocuments(inv, { products, groupBy: 'company', companyPriceOverrides: { 'co:BR-TIGER::كرتونة': 99 } });

  // Override must be ignored — totals match original single invoice exactly
  assert.equal(b.customerInvoice.grandTotal, 150);

  for (const fmt of ['a4', 'thermal80', 'thermal58'] as const) {
    const custHtml = buildCustomerConsolidatedHtml(b.customerInvoice, settings, { format: fmt, lang: 'ar' });
    // Exact 5 table headers: م | المجموعة | إجمالي الكمية | الوحدة | إجمالي القيمة
    const thMatches = custHtml.match(/<th\b[^>]*>.*?<\/th>/g) || [];
    assert.equal(thMatches.length, 5, `${fmt}: Customer invoice must have EXACTLY 5 columns`);
    assert.ok(custHtml.includes('>م<') || custHtml.includes('م</th>'));
    assert.ok(custHtml.includes('المجموعة'));
    assert.ok(custHtml.includes('إجمالي الكمية'));
    assert.ok(custHtml.includes('الوحدة'));
    assert.ok(custHtml.includes('إجمالي القيمة'));
    assert.ok(!custHtml.includes('الضريبة المضافة') && !custHtml.includes('قيمة الضريبة'), `${fmt}: must not include automatic tax row`);

    // Zero leakage of company mode, unit prices, item names, or flavors
    assert.ok(!custHtml.includes('سعر الوحدة'), `${fmt}: must not include unit price column`);
    assert.ok(!custHtml.includes('شركة تايجر'), `${fmt}: must not leak brand/company name`);
    assert.ok(!custHtml.includes('شركة شبسي'), `${fmt}: must not leak brand/company name`);
    assert.ok(!custHtml.includes('فلامنكو حار'), `${fmt}: must not leak item name`);
    assert.ok(!custHtml.includes('فلامنكو جبنة'), `${fmt}: must not leak item name`);
    assert.ok(!custHtml.includes('شبسي ملح'), `${fmt}: must not leak item name`);
    assert.ok(!custHtml.includes('حار'), `${fmt}: must not leak flavor`);
    assert.ok(!custHtml.includes('جبنة'), `${fmt}: must not leak flavor`);
    assert.ok(!custHtml.includes('ملح'), `${fmt}: must not leak flavor`);
  }

  // Rep invoice MUST remain fully detailed
  const repHtml = buildRepPreparationHtml(b.repInvoice, settings, { format: 'a4', lang: 'ar' });
  assert.ok(repHtml.includes('فلامنكو حار'));
  assert.ok(repHtml.includes('فلامنكو جبنة'));
  assert.ok(repHtml.includes('شبسي ملح'));
  assert.ok(repHtml.includes('شركة تايجر'));
  assert.ok(repHtml.includes('10.00'));
});

test('3. Invoice discount & partial payment reconcile exactly', () => {
  const inv = makeInvoice({
    subtotal: 150,
    discountTotal: 15,
    grandTotal: 135,
    paidAmount: 100,
    remainingAmount: 35,
  });
  const b = buildDualInvoiceDocuments(inv, { products });
  const sum = b.customerInvoice.rows.reduce((s, r) => s + r.netTotal, 0);
  assert.equal(Math.round(sum * 100) / 100, 135);
  assert.equal(b.customerInvoice.discountTotal, 15);
  assert.equal(b.customerInvoice.paidAmount, 100);
  assert.equal(b.customerInvoice.remainingAmount, 35);
  assert.equal(b.customerInvoice.isReconciled, true);
});

test('4. Cancelled invoice banner & sales return badge reflect on linked copies', () => {
  const cancelledInv = makeInvoice({ status: 'cancelled' });
  const bc = buildDualInvoiceDocuments(cancelledInv, { products });
  assert.ok(buildRepPreparationHtml(bc.repInvoice, settings).includes('فاتورة ملغاة'));
  assert.ok(buildCustomerConsolidatedHtml(bc.customerInvoice, settings).includes('فاتورة ملغاة'));

  const retInv = makeInvoice();
  const br = buildDualInvoiceDocuments(retInv, {
    products,
    invoiceReturns: [
      {
        id: 'RET-1',
        returnNumber: 'SR-001',
        type: 'sales_return',
        originalInvoiceId: retInv.id,
        originalInvoiceNumber: retInv.invoiceNumber,
        date: '2026-12-22',
        partyId: 'CUS-1',
        partyName: 'سوبر ماركت الأمل',
        warehouseId: 'WH-1',
        warehouseName: 'المخزن الرئيسي',
        refundType: 'balance',
        reason: 'تلف',
        grandTotal: 20,
        createdBy: 'admin',
        createdAt: '2026-12-22T12:00:00Z',
        items: [{ productId: 'P-F1', productName: 'فلامنكو حار', unit: 'كرتونة', unitFactor: 1, quantity: 2, unitPrice: 10, total: 20 }],
      } as any,
    ],
  });
  assert.ok(buildRepPreparationHtml(br.repInvoice, settings).includes('مرتجع: 2 كرتونة'));
});

test('5. Mixed incompatible units inside same group are NEVER summed into one misleading number', () => {
  const inv = makeInvoice({
    subtotal: 250,
    grandTotal: 250,
    paidAmount: 250,
    remainingAmount: 0,
    items: [
      { productId: 'P-M1', productName: 'شاي أخضر بالنعناع', unit: 'كيلو', unitFactor: 1, quantity: 3, unitPrice: 60, purchasePriceAtTime: 40, discount: 0, total: 180 },
      { productId: 'P-M2', productName: 'قهوة سريعة الذوبان', unit: 'علبة', unitFactor: 1, quantity: 1, unitPrice: 70, purchasePriceAtTime: 45, discount: 0, total: 70 },
    ],
  });
  const b = buildDualInvoiceDocuments(inv, { products });
  assert.equal(b.customerInvoice.rows.length, 1);
  assert.equal(b.customerInvoice.rows[0].hasMixedUnits, true);
  assert.equal(b.customerInvoice.rows[0].totalQtyDisplay, undefined);
  assert.equal(b.customerInvoice.rows[0].unitQuantities.length, 2);
  const custHtml = buildCustomerConsolidatedHtml(b.customerInvoice, settings, { format: 'thermal80' });
  assert.ok(custHtml.includes('كيلو'));
  assert.ok(custHtml.includes('علبة'));
  assert.ok(!custHtml.includes('<strong>4</strong>'), 'Incompatible 3 kilo + 1 box MUST NOT be summed to 4');
});

test('6. XSS escaping across A4, thermal80, thermal58', () => {
  const xssInv = makeInvoice({ customerName: '<script>alert(1)</script>' });
  const b = buildDualInvoiceDocuments(xssInv, { products });
  for (const fmt of ['a4', 'thermal80', 'thermal58'] as const) {
    const repHtml = buildRepPreparationHtml(b.repInvoice, settings, { format: fmt });
    const custHtml = buildCustomerConsolidatedHtml(b.customerInvoice, settings, { format: fmt });
    assert.ok(!repHtml.includes('<script>alert(1)</script>'));
    assert.ok(!custHtml.includes('<script>alert(1)</script>'));
    assert.ok(repHtml.includes('&lt;script&gt;'));
    assert.ok(custHtml.includes('&lt;script&gt;'));
  }
});

test('7. Modal UI removes company/dept toggle and preserves 3 print actions', () => {
  const modalSrc = fs.readFileSync('src/components/common/DualInvoicePrintModal.tsx', 'utf8');
  const salesViewSrc = fs.readFileSync('src/components/modules/sales/SalesInvoicesView.tsx', 'utf8');

  assert.ok(modalSrc.includes('طباعة فاتورة التحضير'));
  assert.ok(modalSrc.includes('طباعة فاتورة العميل'));
  assert.ok(modalSrc.includes('طباعة الفاتورتين'));
  assert.ok(!modalSrc.includes('dual-group-by-company'), 'Company toggle must be permanently removed');
  assert.ok(!modalSrc.includes('dual-group-by-department'), 'Dept toggle must be permanently removed');
  assert.ok(modalSrc.includes('print-rep-only-btn'));
  assert.ok(modalSrc.includes('print-customer-only-btn'));
  assert.ok(modalSrc.includes('dual-invoice-print-btn'));
  assert.ok(salesViewSrc.includes('DualInvoicePrintModal'));
});

console.log(`\nALL DUAL INVOICE GROUP-ONLY TESTS PASSED: ${passed}/7\n`);
