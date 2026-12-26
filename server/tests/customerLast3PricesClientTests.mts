import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  deriveCustomerPriceHistoryFromLocalData,
  mergeServerAndLocalPendingPriceHistory,
  formatCustomerPriceHistoryForDisplay,
  NO_PREVIOUS_PRICES_AR,
} from '../../src/utils/customerPriceHistory.ts';
import type { Customer, Invoice, InvoiceReturn, Product } from '../../src/types/index.ts';

let passed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    throw err;
  }
}

const prodA: Product = {
  id: 'PROD-A',
  code: 'PA-1',
  barcode: '100001',
  name: 'صنف أ',
  category: 'عام',
  baseUnit: 'قطعة',
  purchasePrice: 60,
  sellingPrice: 100,
  units: [{ id: 'U-CARTON', name: 'كرتونة', conversionFactor: 10, sellingPrice: 1000, purchasePrice: 600 }],
  stockPerWarehouse: { 'WH-1': 100 },
  minStockLevel: 5,
  status: 'active',
  createdAt: '2026-10-01T00:00:00.000Z',
};

const cust1: Customer = {
  id: 'CUST-1',
  code: 'C-1',
  name: 'عميل ١',
  phone: '01000000001',
  address: 'القاهرة',
  openingBalance: 0,
  currentBalance: 0,
  status: 'active',
  priceHistory: {},
  createdAt: '2026-10-01T00:00:00.000Z',
};

const cust2: Customer = {
  ...cust1,
  id: 'CUST-2',
  code: 'C-2',
  name: 'عميل ٢',
};

function makeInv(partial: Partial<Invoice> & Pick<Invoice, 'id' | 'invoiceNumber' | 'customerId' | 'date' | 'items'>): Invoice {
  return {
    type: 'sales',
    status: 'confirmed',
    warehouseId: 'WH-1',
    warehouseName: 'الرئيسي',
    cashboxId: 'CASH-1',
    subtotal: 0,
    discountTotal: 0,
    taxTotal: 0,
    grandTotal: 0,
    paidAmount: 0,
    remainingAmount: 0,
    paymentType: 'credit',
    paymentMethod: 'cash',
    createdBy: 'USR-1',
    createdAt: `${partial.date}T12:00:00.000Z`,
    ...partial,
  };
}

test('Client-1: Last 3 actual confirmed operations sorted lowest -> highest unitPrice with date, quantity, unit, invoiceNumber', () => {
  const invoices: Invoice[] = [
    makeInv({
      id: 'INV-1',
      invoiceNumber: 'INV-2026-0001',
      customerId: 'CUST-1',
      date: '2026-11-01',
      items: [{ productId: 'PROD-A', productName: 'صنف أ', barcode: '100001', unit: 'قطعة', unitFactor: 1, quantity: 2, unitPrice: 90, purchasePriceAtTime: 60, discount: 0, total: 180 }],
    }),
    makeInv({
      id: 'INV-2',
      invoiceNumber: 'INV-2026-0002',
      customerId: 'CUST-1',
      date: '2026-11-02',
      items: [{ productId: 'PROD-A', productName: 'صنف أ', barcode: '100001', unit: 'كرتونة', unitFactor: 10, quantity: 1, unitPrice: 950, purchasePriceAtTime: 600, discount: 0, total: 950 }],
    }),
    makeInv({
      id: 'INV-3',
      invoiceNumber: 'INV-2026-0003',
      customerId: 'CUST-1',
      date: '2026-11-03',
      items: [{ productId: 'PROD-A', productName: 'صنف أ', barcode: '100001', unit: 'قطعة', unitFactor: 1, quantity: 5, unitPrice: 97, purchasePriceAtTime: 60, discount: 0, total: 485 }],
    }),
    makeInv({
      id: 'INV-4',
      invoiceNumber: 'INV-2026-0004',
      customerId: 'CUST-1',
      date: '2026-11-04',
      items: [{ productId: 'PROD-A', productName: 'صنف أ', barcode: '100001', unit: 'قطعة', unitFactor: 1, quantity: 7, unitPrice: 99, purchasePriceAtTime: 60, discount: 0, total: 693 }],
    }),
    // Draft & cancelled & quote must be excluded
    makeInv({
      id: 'INV-DRAFT',
      invoiceNumber: 'INV-2026-0005',
      customerId: 'CUST-1',
      date: '2026-11-05',
      status: 'draft',
      items: [{ productId: 'PROD-A', productName: 'صنف أ', barcode: '100001', unit: 'قطعة', unitFactor: 1, quantity: 1, unitPrice: 500, purchasePriceAtTime: 60, discount: 0, total: 500 }],
    }),
    makeInv({
      id: 'INV-CANC',
      invoiceNumber: 'INV-2026-0006',
      customerId: 'CUST-1',
      date: '2026-11-06',
      status: 'cancelled',
      items: [{ productId: 'PROD-A', productName: 'صنف أ', barcode: '100001', unit: 'قطعة', unitFactor: 1, quantity: 1, unitPrice: 800, purchasePriceAtTime: 60, discount: 0, total: 800 }],
    }),
  ];

  const derived = deriveCustomerPriceHistoryFromLocalData({
    customerId: 'CUST-1',
    productId: 'PROD-A',
    invoices,
    invoiceReturns: [],
    customer: cust1,
  });

  // Selecting in base unit 'قطعة' converts 'كرتونة' 950 / 10 = 95, keeping original qty 1 & unit 'كرتونة'
  const display = formatCustomerPriceHistoryForDisplay({
    entries: derived['PROD-A'],
    product: prodA,
    selectedUnitName: 'قطعة',
  });

  assert.deepEqual(
    display.map((e) => ({
      unitPrice: e.unitPrice,
      quantity: e.quantity,
      unit: e.unit,
      date: e.date,
      invoiceNumber: e.invoiceNumber,
    })),
    [
      { unitPrice: 95, quantity: 1, unit: 'كرتونة', date: '2026-11-02', invoiceNumber: 'INV-2026-0002' },
      { unitPrice: 97, quantity: 5, unit: 'قطعة', date: '2026-11-03', invoiceNumber: 'INV-2026-0003' },
      { unitPrice: 99, quantity: 7, unit: 'قطعة', date: '2026-11-04', invoiceNumber: 'INV-2026-0004' },
    ]
  );
});

test('Client-2: Offline queued sales invoice appears immediately in local price history and merges cleanly without duplicates', () => {
  const serverMap = {
    'PROD-A': [
      { invoiceId: 'INV-1', price: 90, quantity: 2, unit: 'قطعة', unitFactor: 1, date: '2026-11-01', invoiceNumber: 'INV-2026-0001' },
      { invoiceId: 'INV-2', price: 94, quantity: 3, unit: 'قطعة', unitFactor: 1, date: '2026-11-02', invoiceNumber: 'INV-2026-0002' },
    ],
  };

  const pendingInv = makeInv({
    id: 'INV-LOC-99',
    invoiceNumber: 'LOC-INV-00099',
    customerId: 'CUST-1',
    date: '2026-11-10',
    syncStatus: 'pending',
    items: [{ productId: 'PROD-A', productName: 'صنف أ', barcode: '100001', unit: 'قطعة', unitFactor: 1, quantity: 6, unitPrice: 105, purchasePriceAtTime: 60, discount: 0, total: 630 }],
  });

  const merged = mergeServerAndLocalPendingPriceHistory({
    serverMap,
    customerId: 'CUST-1',
    productId: 'PROD-A',
    invoices: [pendingInv],
    invoiceReturns: [],
    customer: cust1,
  });

  const display = formatCustomerPriceHistoryForDisplay({
    entries: merged['PROD-A'],
    product: prodA,
    selectedUnitName: 'قطعة',
  });

  assert.deepEqual(
    display.map((e) => ({ unitPrice: e.unitPrice, quantity: e.quantity, invoiceNumber: e.invoiceNumber })),
    [
      { unitPrice: 90, quantity: 2, invoiceNumber: 'INV-2026-0001' },
      { unitPrice: 94, quantity: 3, invoiceNumber: 'INV-2026-0002' },
      { unitPrice: 105, quantity: 6, invoiceNumber: 'LOC-INV-00099' },
    ]
  );

  // Customer 2 isolation & empty state check
  const emptyForCust2 = deriveCustomerPriceHistoryFromLocalData({
    customerId: 'CUST-2',
    productId: 'PROD-A',
    invoices: [pendingInv],
    invoiceReturns: [],
    customer: cust2,
  });
  assert.deepEqual(emptyForCust2['PROD-A'] || [], []);
  assert.equal(NO_PREVIOUS_PRICES_AR, 'لا توجد أسعار بيع سابقة لهذا الصنف لدى هذا العميل');
});

test('Client-3: Full 100% return removes invoice line & Selecting price leaves source invoices immutable', () => {
  const invoices: Invoice[] = [
    makeInv({
      id: 'INV-10',
      invoiceNumber: 'INV-10',
      customerId: 'CUST-1',
      date: '2026-11-01',
      items: [{ productId: 'PROD-A', productName: 'صنف أ', barcode: '100001', unit: 'قطعة', unitFactor: 1, quantity: 4, unitPrice: 88, purchasePriceAtTime: 60, discount: 0, total: 352 }],
    }),
    makeInv({
      id: 'INV-11',
      invoiceNumber: 'INV-11',
      customerId: 'CUST-1',
      date: '2026-11-02',
      items: [{ productId: 'PROD-A', productName: 'صنف أ', barcode: '100001', unit: 'قطعة', unitFactor: 1, quantity: 5, unitPrice: 91, purchasePriceAtTime: 60, discount: 0, total: 455 }],
    }),
  ];
  const snapshotBefore = JSON.stringify(invoices);

  const returns: InvoiceReturn[] = [
    {
      id: 'RET-1',
      returnNumber: 'SR-1',
      type: 'sales_return',
      originalInvoiceId: 'INV-11',
      originalInvoiceNumber: 'INV-11',
      date: '2026-11-03',
      partyId: 'CUST-1',
      partyName: 'عميل ١',
      warehouseId: 'WH-1',
      warehouseName: 'الرئيسي',
      items: [{ productId: 'PROD-A', productName: 'صنف أ', unit: 'قطعة', unitFactor: 1, quantity: 5, unitPrice: 91, total: 455 }],
      grandTotal: 455,
      refundType: 'balance',
      reason: 'مرتجع كامل',
      createdBy: 'Admin',
      createdAt: '2026-11-03T12:00:00.000Z',
    },
  ];

  const derived = deriveCustomerPriceHistoryFromLocalData({
    customerId: 'CUST-1',
    productId: 'PROD-A',
    invoices,
    invoiceReturns: returns,
    customer: cust1,
  });
  const display = formatCustomerPriceHistoryForDisplay({
    entries: derived['PROD-A'],
    product: prodA,
    selectedUnitName: 'قطعة',
  });
  assert.deepEqual(display.map((e) => e.unitPrice), [88]);

  // Simulate user clicking historical price -> only updates form price field, zero mutation on existing invoices
  let currentInputUnitPrice: number | '' = 100;
  currentInputUnitPrice = display[0].unitPrice;
  assert.equal(currentInputUnitPrice, 88);
  assert.equal(JSON.stringify(invoices), snapshotBefore);
});

test('Client-4: All sales UI modules wire CustomerLastPricesBar with exact empty state and zero duplicate copy', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
  const bar = read('src/components/common/CustomerLastPricesBar.tsx');
  const modal = read('src/components/modules/sales/NewSaleInvoiceModal.tsx');
  const rep = read('src/components/modules/mobile/RepPortal.tsx');
  const salesView = read('src/components/modules/sales/SalesInvoicesView.tsx');

  assert.ok(bar.includes('NO_PREVIOUS_PRICES_AR'), 'Bar must use exact NO_PREVIOUS_PRICES_AR constant');
  assert.ok(modal.includes('<CustomerLastPricesBar'), 'NewSaleInvoiceModal must render shared CustomerLastPricesBar');
  assert.ok(modal.includes('onFocusedRowChange'), 'NewSaleInvoiceModal must wire focused row price history for inline grid edits');
  assert.ok(rep.includes('<CustomerLastPricesBar'), 'RepPortal must render shared CustomerLastPricesBar');
  assert.ok(rep.includes('onFocusedRowChange'), 'RepPortal must wire focused row price history for inline grid edits');
  assert.ok(salesView.includes('<CustomerLastPricesBar'), 'SalesInvoicesView edit modal must render shared CustomerLastPricesBar');

  const dataCtx = read('src/context/DataContext.tsx');
  assert.ok(
    !dataCtx.includes('\n              invoiceReturns,\n'),
    'DataContext overlayPendingQueueOnState must pass invoiceReturns: returns (never missing shorthand invoiceReturns)'
  );
});

test('Client-5: Offline 100% sales return clears synced server entry even when no other local entries exist', () => {
  const syncedInv = makeInv({
    id: 'INV-SYNC-1',
    invoiceNumber: 'INV-2026-0100',
    customerId: 'CUST-1',
    date: '2026-11-05',
    syncStatus: 'synced',
    items: [{ productId: 'PROD-A', productName: 'صنف أ', barcode: '100001', unit: 'قطعة', unitFactor: 1, quantity: 3, unitPrice: 112, purchasePriceAtTime: 60, discount: 0, total: 336 }],
  });
  const serverMap = {
    'PROD-A': [
      { invoiceId: 'INV-SYNC-1', price: 112, quantity: 3, unit: 'قطعة', unitFactor: 1, date: '2026-11-05', invoiceNumber: 'INV-2026-0100' },
    ],
  };
  const offlineFullReturn: InvoiceReturn = {
    id: 'RET-LOC-1',
    returnNumber: 'LOC-RET-1',
    type: 'sales_return',
    originalInvoiceId: 'INV-SYNC-1',
    originalInvoiceNumber: 'INV-2026-0100',
    date: '2026-11-06',
    partyId: 'CUST-1',
    partyName: 'عميل ١',
    warehouseId: 'WH-1',
    warehouseName: 'الرئيسي',
    items: [{ productId: 'PROD-A', productName: 'صنف أ', unit: 'قطعة', unitFactor: 1, quantity: 3, unitPrice: 112, total: 336 }],
    grandTotal: 336,
    refundType: 'balance',
    reason: 'مرتجع أوفلاين 100%',
    syncStatus: 'pending',
    createdBy: 'USR-1',
    createdAt: '2026-11-06T10:00:00.000Z',
  };

  const merged = mergeServerAndLocalPendingPriceHistory({
    serverMap,
    customerId: 'CUST-1',
    productId: 'PROD-A',
    invoices: [syncedInv],
    invoiceReturns: [offlineFullReturn],
    customer: cust1,
  });

  assert.deepEqual(merged['PROD-A'] || [], [], '100% offline return must remove previously synced server price entry');
});

test('Client-6: Same-day online + offline operations keep both actual records and display lowest -> highest unitPrice', () => {
  const serverInv = makeInv({
    id: 'INV-SAME-1',
    invoiceNumber: 'INV-2026-0200',
    customerId: 'CUST-1',
    date: '2026-11-12',
    createdAt: '2026-11-12T09:00:00.000Z',
    syncStatus: 'synced',
    items: [{ productId: 'PROD-A', productName: 'صنف أ', barcode: '100001', unit: 'قطعة', unitFactor: 1, quantity: 2, unitPrice: 101, purchasePriceAtTime: 60, discount: 0, total: 202 }],
  });
  const pendingSameDay = makeInv({
    id: 'INV-SAME-2',
    invoiceNumber: 'LOC-INV-00201',
    customerId: 'CUST-1',
    date: '2026-11-12',
    createdAt: '2026-11-12T15:30:00.000Z',
    syncStatus: 'pending',
    items: [{ productId: 'PROD-A', productName: 'صنف أ', barcode: '100001', unit: 'قطعة', unitFactor: 1, quantity: 4, unitPrice: 108, purchasePriceAtTime: 60, discount: 0, total: 432 }],
  });

  const merged = mergeServerAndLocalPendingPriceHistory({
    serverMap: {
      'PROD-A': [
        { invoiceId: 'INV-SAME-1', price: 101, quantity: 2, unit: 'قطعة', unitFactor: 1, date: '2026-11-12', invoiceNumber: 'INV-2026-0200', createdAt: '2026-11-12T09:00:00.000Z' },
      ],
    },
    customerId: 'CUST-1',
    productId: 'PROD-A',
    invoices: [serverInv, pendingSameDay],
    invoiceReturns: [],
    customer: cust1,
  });

  const display = formatCustomerPriceHistoryForDisplay({
    entries: merged['PROD-A'],
    product: prodA,
    selectedUnitName: 'قطعة',
  });
  assert.deepEqual(
    display.map((e) => e.unitPrice),
    [101, 108],
    'Display must sort the 3 most recent actual prices from lowest (101) to highest (108)'
  );
});

test('Client-7: CustomerLastPricesBar displays date, unit price, quantity, unit, and invoice number (no barcode) and excludes quotes/drafts/cancelled', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const bar = fs.readFileSync(path.join(root, 'src/components/common/CustomerLastPricesBar.tsx'), 'utf8');
  assert.ok(bar.includes("t('التاريخ', 'Date')"), 'Must display Date column');
  assert.ok(bar.includes("t('سعر الوحدة', 'Unit Price')"), 'Must display Unit Price column');
  assert.ok(bar.includes("t('الكمية', 'Qty')"), 'Must display Qty column');
  assert.ok(bar.includes("t('الوحدة', 'Unit')"), 'Must display Unit column');
  assert.ok(bar.includes("t('رقم الفاتورة', 'Invoice #')"), 'Must display Invoice # column');
  assert.ok(bar.includes('entry.quantity') && bar.includes('entry.unit') && bar.includes('entry.invoiceNumber'));
  assert.ok(!bar.includes('barcode') && !bar.includes('باركود'), 'Must NOT display barcode');

  const mixedDocs: Invoice[] = [
    makeInv({
      id: 'Q-1',
      invoiceNumber: 'QT-1',
      type: 'quote',
      customerId: 'CUST-1',
      date: '2026-11-20',
      items: [{ productId: 'PROD-A', productName: 'صنف أ', barcode: '100001', unit: 'قطعة', unitFactor: 1, quantity: 9, unitPrice: 77, purchasePriceAtTime: 60, discount: 0, total: 693 }],
    }),
    makeInv({
      id: 'S-1',
      invoiceNumber: 'SI-101',
      customerId: 'CUST-1',
      date: '2026-11-18',
      items: [{ productId: 'PROD-A', productName: 'صنف أ', barcode: '100001', unit: 'كرتونة', unitFactor: 10, quantity: 2, unitPrice: 920, purchasePriceAtTime: 600, discount: 0, total: 1840 }],
    }),
    makeInv({
      id: 'S-2',
      invoiceNumber: 'SI-102',
      customerId: 'CUST-1',
      date: '2026-11-19',
      items: [{ productId: 'PROD-A', productName: 'صنف أ', barcode: '100001', unit: 'قطعة', unitFactor: 1, quantity: 4, unitPrice: 96, purchasePriceAtTime: 60, discount: 0, total: 384 }],
    }),
  ];
  const derived = deriveCustomerPriceHistoryFromLocalData({
    customerId: 'CUST-1',
    productId: 'PROD-A',
    invoices: mixedDocs,
    invoiceReturns: [],
    customer: cust1,
  });
  const display = formatCustomerPriceHistoryForDisplay({
    entries: derived['PROD-A'],
    product: prodA,
    selectedUnitName: 'قطعة',
  });
  assert.deepEqual(
    display.map((e) => ({ price: e.unitPrice, qty: e.quantity, unit: e.unit, inv: e.invoiceNumber })),
    [
      { price: 92, qty: 2, unit: 'كرتونة', inv: 'SI-101' },
      { price: 96, qty: 4, unit: 'قطعة', inv: 'SI-102' },
    ]
  );
});

test('Client-8: invoice price history visibility follows an explicit grant for any employee role', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const saleModal = fs.readFileSync(path.join(root, 'src/components/modules/sales/NewSaleInvoiceModal.tsx'), 'utf8');
  assert.ok(saleModal.includes("currentUser?.role === 'admin' || hasPermission('canViewCustomerPriceHistory')"), 'Admin is automatic; any employee with the explicit granular grant is allowed');
  const priceHistoryPermissionBlock = saleModal.match(/const canViewPriceHistory\s*=([\s\S]*?);/)?.[1] || '';
  assert.doesNotMatch(priceHistoryPermissionBlock, /role\s*===\s*'representative'/, 'Access must not be hard-coded to representative role');
  assert.ok(!saleModal.includes("hasPermission('canViewCustomerPriceHistory') || hasPermission('canView')"), 'Generic view permission must never grant price-history access');
});

console.log(`\nALL CLIENT LAST-3-PRICES HELPERS & UI CONTRACT TESTS PASSED: ${passed}`);
