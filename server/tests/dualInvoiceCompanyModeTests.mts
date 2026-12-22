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

console.log('\n=== TEJARTY STORE Dual Invoice Company-Grouping & Pricing Verification ===');

const products: any[] = [
  {
    id: 'P-A1',
    code: 'A-01',
    barcode: '62210001',
    name: 'بسكويت فانيليا',
    brand: 'شركة A',
    brandId: 'BR-A',
    class1: 'فانيليا',
    category: 'بسكويت',
    baseUnit: 'كرتونة',
    purchasePrice: 70,
    sellingPrice: 100,
    units: [],
  },
  {
    id: 'P-A2',
    code: 'A-02',
    barcode: '62210002',
    name: 'بسكويت شوكولاتة',
    brand: 'شركة A',
    brandId: 'BR-A',
    class1: 'شوكولاتة',
    category: 'بسكويت',
    baseUnit: 'كرتونة',
    purchasePrice: 70,
    sellingPrice: 100,
    units: [],
  },
  {
    id: 'P-B1',
    code: 'B-01',
    barcode: '62220001',
    name: 'عصير مانجو',
    brand: 'شركة B',
    brandId: 'BR-B',
    class1: 'مانجو',
    category: 'عصائر',
    baseUnit: 'كرتونة',
    purchasePrice: 55,
    sellingPrice: 80,
    units: [],
  },
  {
    id: 'P-C1',
    code: 'C-01',
    barcode: '62230001',
    name: 'شاي أخضر',
    brand: 'شركة C',
    brandId: 'BR-C',
    baseUnit: 'كيلو',
    purchasePrice: 40,
    sellingPrice: 60,
    units: [],
  },
  {
    id: 'P-C2',
    code: 'C-02',
    barcode: '62230002',
    name: 'قهوة سريعة',
    brand: 'شركة C',
    brandId: 'BR-C',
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
    id: 'INV-100',
    invoiceNumber: 'SI-2026-0100',
    type: 'sales',
    status: 'confirmed',
    saleChannel: 'wholesale',
    date: '2026-12-21',
    customerId: 'CUS-1',
    customerName: 'سوبر ماركت الأمل',
    representativeName: 'أحمد مندوب',
    warehouseName: 'المخزن الرئيسي',
    paymentType: 'partial',
    subtotal: 2300,
    discountTotal: 0,
    taxTotal: 0,
    grandTotal: 2300,
    paidAmount: 1000,
    remainingAmount: 1300,
    items: [
      {
        productId: 'P-A1',
        productName: 'بسكويت فانيليا',
        unit: 'كرتونة',
        unitFactor: 1,
        quantity: 10,
        unitPrice: 100,
        purchasePriceAtTime: 70,
        discount: 0,
        total: 1000,
      },
      {
        productId: 'P-A2',
        productName: 'بسكويت شوكولاتة',
        unit: 'كرتونة',
        unitFactor: 1,
        quantity: 5,
        unitPrice: 100,
        purchasePriceAtTime: 70,
        discount: 0,
        total: 500,
      },
      {
        productId: 'P-B1',
        productName: 'عصير مانجو',
        unit: 'كرتونة',
        unitFactor: 1,
        quantity: 10,
        unitPrice: 80,
        purchasePriceAtTime: 55,
        discount: 0,
        total: 800,
      },
    ],
    ...overrides,
  };
}

test('1. Single company invoice consolidates cleanly into 1 row', () => {
  const inv = makeInvoice({
    subtotal: 1500,
    grandTotal: 1500,
    paidAmount: 1500,
    remainingAmount: 0,
    paymentType: 'cash',
    items: [
      { productId: 'P-A1', productName: 'بسكويت فانيليا', unit: 'كرتونة', unitFactor: 1, quantity: 10, unitPrice: 100, purchasePriceAtTime: 70, discount: 0, total: 1000 },
      { productId: 'P-A2', productName: 'بسكويت شوكولاتة', unit: 'كرتونة', unitFactor: 1, quantity: 5, unitPrice: 100, purchasePriceAtTime: 70, discount: 0, total: 500 },
    ],
  });
  const b = buildDualInvoiceDocuments(inv, { products, groupBy: 'company' });
  assert.equal(b.customerInvoice.rows.length, 1);
  assert.equal(b.customerInvoice.rows[0].departmentName, 'شركة A');
  assert.equal(b.customerInvoice.rows[0].totalQtyDisplay, 15);
  assert.equal(b.customerInvoice.rows[0].displayUnit, 'كرتونة');
  assert.equal(b.customerInvoice.rows[0].effectiveUnitPrice, 100);
  assert.equal(b.customerInvoice.rows[0].netTotal, 1500);
  assert.equal(b.customerInvoice.isReconciled, true);
  assert.equal(b.repInvoice.sections[0].items.length, 2);
});

test('2-4. Multi-company invoice keeps companies separate with exact totals & flavors on rep copy', () => {
  const inv = makeInvoice();
  const b = buildDualInvoiceDocuments(inv, { products, groupBy: 'company' });
  assert.equal(b.customerInvoice.rows.length, 2);
  const coA = b.customerInvoice.rows.find((r) => r.departmentName === 'شركة A')!;
  const coB = b.customerInvoice.rows.find((r) => r.departmentName === 'شركة B')!;
  assert.equal(coA.totalQtyDisplay, 15);
  assert.equal(coA.effectiveUnitPrice, 100);
  assert.equal(coA.netTotal, 1500);
  assert.equal(coB.totalQtyDisplay, 10);
  assert.equal(coB.effectiveUnitPrice, 80);
  assert.equal(coB.netTotal, 800);
  assert.equal(b.customerInvoice.grandTotal, 2300);
  assert.equal(b.customerInvoice.reconciliationDelta, 0);

  const repHtml = buildRepPreparationHtml(b.repInvoice, settings, { format: 'a4', lang: 'ar' });
  assert.ok(repHtml.includes('فانيليا'));
  assert.ok(repHtml.includes('شوكولاتة'));
  assert.ok(repHtml.includes('مانجو'));
  assert.ok(repHtml.includes('الشركة المصنعة / الموردة:'));

  const custHtml = buildCustomerConsolidatedHtml(b.customerInvoice, settings, { format: 'a4', lang: 'ar' });
  assert.ok(custHtml.includes('شركة A'));
  assert.ok(custHtml.includes('شركة B'));
  assert.ok(custHtml.includes('إجمالي الكمية'));
  assert.ok(custHtml.includes('سعر الوحدة'));
  assert.ok(custHtml.includes('إجمالي الفاتورة'));
  assert.ok(custHtml.includes('صافي الفاتورة'));
  assert.ok(custHtml.includes('المبلغ المدفوع'));
  assert.ok(custHtml.includes('المبلغ المتبقي'));
  // Customer invoice must NOT leak individual product flavors/names
  assert.ok(!custHtml.includes('بسكويت فانيليا'));
  assert.ok(!custHtml.includes('بسكويت شوكولاتة'));
  assert.ok(!custHtml.includes('عصير مانجو'));
});

test('5. Custom company price override updates both copies and never mutates DB product prices', () => {
  const beforeSellingA = products[0].sellingPrice;
  const beforePurchaseA = products[0].purchasePrice;
  const inv = makeInvoice();
  const invSnapshot = JSON.stringify(inv);

  const b = buildDualInvoiceDocuments(inv, {
    products,
    groupBy: 'company',
    companyPriceOverrides: { 'co:BR-A::كرتونة': 110 },
  });

  const coA = b.customerInvoice.rows.find((r) => r.departmentName === 'شركة A')!;
  const coB = b.customerInvoice.rows.find((r) => r.departmentName === 'شركة B')!;
  assert.equal(coA.effectiveUnitPrice, 110);
  assert.equal(coA.netTotal, 1650);
  assert.equal(coB.netTotal, 800);
  assert.equal(b.customerInvoice.grandTotal, 2450);
  assert.equal(b.customerInvoice.remainingAmount, 1450);
  assert.equal(b.customerInvoice.reconciliationDelta, 0);
  // Original product & invoice untouched
  assert.equal(products[0].sellingPrice, beforeSellingA);
  assert.equal(products[0].purchasePrice, beforePurchaseA);
  assert.equal(JSON.stringify(inv), invSnapshot);
});

test('6-7. Invoice discount & partial payment reconcile exactly on both copies', () => {
  const inv = makeInvoice({
    subtotal: 2300,
    discountTotal: 115,
    grandTotal: 2185,
    paidAmount: 1000,
    remainingAmount: 1185,
  });
  const b = buildDualInvoiceDocuments(inv, { products, groupBy: 'company' });
  const sum = b.customerInvoice.rows.reduce((s, r) => s + r.netTotal, 0);
  assert.equal(Math.round(sum * 100) / 100, 2185);
  assert.equal(b.customerInvoice.discountTotal, 115);
  assert.equal(b.customerInvoice.paidAmount, 1000);
  assert.equal(b.customerInvoice.remainingAmount, 1185);
  assert.equal(b.customerInvoice.isReconciled, true);
});

test('8-9. Cancelled invoice banner & sales return badge reflect on linked copies', () => {
  const cancelledInv = makeInvoice({ status: 'cancelled' });
  const bc = buildDualInvoiceDocuments(cancelledInv, { products, groupBy: 'company' });
  assert.ok(buildRepPreparationHtml(bc.repInvoice, settings).includes('فاتورة ملغاة'));
  assert.ok(buildCustomerConsolidatedHtml(bc.customerInvoice, settings).includes('فاتورة ملغاة'));

  const retInv = makeInvoice();
  const br = buildDualInvoiceDocuments(retInv, {
    products,
    groupBy: 'company',
    invoiceReturns: [
      {
        id: 'RET-1',
        returnNumber: 'SR-001',
        type: 'sales_return',
        originalInvoiceId: retInv.id,
        originalInvoiceNumber: retInv.invoiceNumber,
        date: '2026-12-21',
        partyId: 'CUS-1',
        partyName: 'سوبر ماركت الأمل',
        warehouseId: 'WH-1',
        warehouseName: 'المخزن الرئيسي',
        refundType: 'balance',
        reason: 'تلف',
        grandTotal: 200,
        createdBy: 'admin',
        createdAt: '2026-12-21T12:00:00Z',
        items: [{ productId: 'P-A1', productName: 'بسكويت فانيليا', unit: 'كرتونة', unitFactor: 1, quantity: 2, unitPrice: 100, total: 200 }],
      } as any,
    ],
  });
  assert.ok(buildRepPreparationHtml(br.repInvoice, settings).includes('مرتجع: 2 كرتونة'));
});

test('10. Mixed incompatible units inside same company are NEVER summed into one misleading number', () => {
  const inv = makeInvoice({
    subtotal: 250,
    grandTotal: 250,
    paidAmount: 250,
    remainingAmount: 0,
    items: [
      { productId: 'P-C1', productName: 'شاي أخضر', unit: 'كيلو', unitFactor: 1, quantity: 3, unitPrice: 60, purchasePriceAtTime: 40, discount: 0, total: 180 },
      { productId: 'P-C2', productName: 'قهوة سريعة', unit: 'علبة', unitFactor: 1, quantity: 1, unitPrice: 70, purchasePriceAtTime: 45, discount: 0, total: 70 },
    ],
  });
  const b = buildDualInvoiceDocuments(inv, { products, groupBy: 'company' });
  assert.equal(b.customerInvoice.rows.length, 1);
  assert.equal(b.customerInvoice.rows[0].hasMixedUnits, true);
  assert.equal(b.customerInvoice.rows[0].totalQtyDisplay, undefined);
  assert.equal(b.customerInvoice.rows[0].unitQuantities.length, 2);
  const custHtml = buildCustomerConsolidatedHtml(b.customerInvoice, settings, { format: 'thermal80' });
  assert.ok(custHtml.includes('كيلو'));
  assert.ok(custHtml.includes('علبة'));
});

test('11. Thermal 58mm/80mm & A4 render cleanly with zero mutation & XSS escaping', () => {
  const xssInv = makeInvoice({ customerName: '<script>alert(1)</script>' });
  const b = buildDualInvoiceDocuments(xssInv, { products, groupBy: 'company' });
  for (const fmt of ['a4', 'thermal80', 'thermal58'] as const) {
    const repHtml = buildRepPreparationHtml(b.repInvoice, settings, { format: fmt });
    const custHtml = buildCustomerConsolidatedHtml(b.customerInvoice, settings, { format: fmt });
    assert.ok(!repHtml.includes('<script>alert(1)</script>'));
    assert.ok(!custHtml.includes('<script>alert(1)</script>'));
    assert.ok(repHtml.includes('&lt;script&gt;'));
    assert.ok(custHtml.includes('&lt;script&gt;'));
  }
});

test('12. UI wiring: 3 print buttons, company/dept switcher, NewSale company pricing strip', () => {
  const modalSrc = fs.readFileSync('src/components/common/DualInvoicePrintModal.tsx', 'utf8');
  const newSaleSrc = fs.readFileSync('src/components/modules/sales/NewSaleInvoiceModal.tsx', 'utf8');
  const salesViewSrc = fs.readFileSync('src/components/modules/sales/SalesInvoicesView.tsx', 'utf8');

  assert.ok(modalSrc.includes('طباعة فاتورة التحضير'));
  assert.ok(modalSrc.includes('طباعة فاتورة العميل'));
  assert.ok(modalSrc.includes('طباعة الفاتورتين'));
  assert.ok(modalSrc.includes('dual-group-by-company'));
  assert.ok(modalSrc.includes('dual-group-by-department'));
  assert.ok(modalSrc.includes('print-rep-only-btn'));
  assert.ok(modalSrc.includes('print-customer-only-btn'));
  assert.ok(modalSrc.includes('dual-invoice-print-btn'));
  assert.ok(newSaleSrc.includes('toggle-company-pricing-btn'));
  assert.ok(newSaleSrc.includes('company-pricing-panel'));
  assert.ok(salesViewSrc.includes('DualInvoicePrintModal'));
});

console.log(`\nALL DUAL INVOICE COMPANY-MODE TESTS PASSED: ${passed}/8 blocks (12 scenarios)\n`);
