import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildRecentMovements,
  getAllowedMovementFilters,
  type DashboardMovementFilter,
} from '../../src/utils/recentTransactions.ts';
import type { Cashbox, Invoice, InvoiceReturn, StockMovement } from '../../src/types/index.ts';

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    throw err;
  }
}

console.log('\n=== Dashboard Redesign, 10 Shortcuts, Dark-Navy Sidebar & 6-Filter Latest Invoices Tests ===');

const rootDir = process.cwd();
const readSrc = (relPath: string) =>
  fs.readFileSync(path.join(rootDir, relPath), 'utf8').replace(/\r\n/g, '\n');

const sampleCashboxes: Cashbox[] = [
  { id: 'cb-1', name: 'الخزينة الرئيسية', type: 'cashbox', currentBalance: 5000, isDefault: true },
];

const baseInvoices: Invoice[] = [
  {
    id: 'inv-sale-1',
    invoiceNumber: 'INV-S-1001',
    type: 'sales',
    date: '2026-12-01',
    customerId: 'c-1',
    customerName: 'سوبر ماركت النور',
    warehouseId: 'wh-1',
    warehouseName: 'المخزن الرئيسي',
    items: [],
    subtotal: 1200,
    discountTotal: 50,
    taxTotal: 0,
    grandTotal: 1150,
    paidAmount: 1150,
    remainingAmount: 0,
    paymentType: 'cash',
    paymentMethod: 'cash',
    cashboxId: 'cb-1',
    status: 'confirmed',
    createdBy: 'مدير النظام',
    createdAt: '2026-12-01T10:00:00.000Z',
  },
  {
    id: 'inv-pur-1',
    invoiceNumber: 'INV-P-2001',
    type: 'purchase',
    date: '2026-12-01',
    supplierId: 's-1',
    supplierName: 'شركة التوريدات المتحدة',
    warehouseId: 'wh-1',
    warehouseName: 'المخزن الرئيسي',
    items: [],
    subtotal: 3000,
    discountTotal: 0,
    taxTotal: 0,
    grandTotal: 3000,
    paidAmount: 1500,
    remainingAmount: 1500,
    paymentType: 'partial',
    paymentMethod: 'cash',
    cashboxId: 'cb-1',
    status: 'confirmed',
    createdBy: 'مدير النظام',
    createdAt: '2026-12-01T11:00:00.000Z',
  },
  {
    id: 'inv-quote-1',
    invoiceNumber: 'QT-9001',
    type: 'quote',
    date: '2026-12-01',
    customerName: 'عميل عرض سعر',
    warehouseId: 'wh-1',
    warehouseName: 'المخزن الرئيسي',
    items: [],
    subtotal: 500,
    discountTotal: 0,
    taxTotal: 0,
    grandTotal: 500,
    paidAmount: 0,
    remainingAmount: 500,
    paymentType: 'credit',
    paymentMethod: 'cash',
    cashboxId: 'cb-1',
    status: 'draft',
    createdBy: 'مدير النظام',
    createdAt: '2026-12-01T12:00:00.000Z',
  },
];

const baseReturns: InvoiceReturn[] = [
  {
    id: 'ret-sale-1',
    returnNumber: 'RET-S-301',
    type: 'sales_return',
    originalInvoiceId: 'inv-sale-1',
    originalInvoiceNumber: 'INV-S-1001',
    date: '2026-12-01',
    partyId: 'c-1',
    partyName: 'سوبر ماركت النور',
    warehouseId: 'wh-1',
    warehouseName: 'المخزن الرئيسي',
    items: [],
    grandTotal: 250,
    refundType: 'cash',
    cashboxId: 'cb-1',
    reason: 'تلف تغليف',
    createdBy: 'مدير النظام',
    createdAt: '2026-12-01T13:00:00.000Z',
  },
  {
    id: 'ret-pur-1',
    returnNumber: 'RET-P-401',
    type: 'purchase_return',
    originalInvoiceId: 'inv-pur-1',
    originalInvoiceNumber: 'INV-P-2001',
    date: '2026-12-01',
    partyId: 's-1',
    partyName: 'شركة التوريدات المتحدة',
    warehouseId: 'wh-1',
    warehouseName: 'المخزن الرئيسي',
    items: [],
    grandTotal: 400,
    refundType: 'balance',
    reason: 'مرتجع للمورد',
    createdBy: 'مدير النظام',
    createdAt: '2026-12-01T14:00:00.000Z',
  },
];

const baseMovements: StockMovement[] = [
  {
    id: 'sm-dmg-1',
    date: '2026-12-01',
    type: 'damaged',
    productId: 'p-1',
    productName: 'شيبسي عائلي 50جم',
    warehouseId: 'wh-1',
    warehouseName: 'المخزن الرئيسي',
    quantity: 4,
    unitCost: 25,
    referenceNumber: 'DMG-101',
    notes: 'تالف تخزين',
    createdBy: 'مدير النظام',
    createdAt: '2026-12-01T15:00:00.000Z',
  },
  {
    id: 'sm-sale-ignored',
    date: '2026-12-01',
    type: 'sale',
    productId: 'p-1',
    productName: 'شيبسي عائلي 50جم',
    warehouseId: 'wh-1',
    warehouseName: 'المخزن الرئيسي',
    quantity: 2,
    unitCost: 25,
    createdBy: 'مدير النظام',
    createdAt: '2026-12-01T16:00:00.000Z',
  },
];

const fullPerms = {
  canViewSales: true,
  canViewPurchases: true,
  canViewDamaged: true,
};

test('1. buildRecentMovements returns all 5 permitted movement types in newest-first order and excludes quotes & non-damaged stock movements', () => {
  const allRows = buildRecentMovements({
    invoices: baseInvoices,
    invoiceReturns: baseReturns,
    stockMovements: baseMovements,
    cashboxes: sampleCashboxes,
    filter: 'all',
    permissions: fullPerms,
  });

  assert.equal(allRows.length, 5, 'Should include 1 sales + 1 purchase + 1 sales_return + 1 purchase_return + 1 damaged');
  assert.deepEqual(
    allRows.map((r) => r.kind),
    ['damaged', 'purchase_return', 'sales_return', 'purchase', 'sales'],
    'Rows must be sorted newest-first without quotes or non-damaged movements'
  );
  assert.equal(allRows[0].grandTotal, 100, 'Damaged total value must equal qty * unitCost');
});

test('2. Each of the 5 specific filters returns strictly its own document type without mixing', () => {
  const expectedByFilter: Record<Exclude<DashboardMovementFilter, 'all'>, { kind: string; doc: string }> = {
    sales: { kind: 'sales', doc: 'INV-S-1001' },
    sales_return: { kind: 'sales_return', doc: 'RET-S-301' },
    purchase: { kind: 'purchase', doc: 'INV-P-2001' },
    purchase_return: { kind: 'purchase_return', doc: 'RET-P-401' },
    damaged: { kind: 'damaged', doc: 'DMG-101' },
  };

  for (const [filterKey, expected] of Object.entries(expectedByFilter)) {
    const rows = buildRecentMovements({
      invoices: baseInvoices,
      invoiceReturns: baseReturns,
      stockMovements: baseMovements,
      cashboxes: sampleCashboxes,
      filter: filterKey as DashboardMovementFilter,
      permissions: fullPerms,
    });
    assert.equal(rows.length, 1, `Filter ${filterKey} must return strictly 1 row`);
    assert.equal(rows[0].kind, expected.kind, `Filter ${filterKey} leaked wrong kind`);
    assert.equal(rows[0].docNumber, expected.doc, `Filter ${filterKey} returned wrong document`);
  }
});

test('3. Newly created sales, purchase, sales return, purchase return, and damaged records appear immediately at top of All & matching filter', () => {
  const newSale: Invoice = {
    ...baseInvoices[0],
    id: 'inv-sale-new',
    invoiceNumber: 'INV-S-9999',
    date: '2026-12-02',
    createdAt: '2026-12-02T09:00:00.000Z',
  };
  const newPurchase: Invoice = {
    ...baseInvoices[1],
    id: 'inv-pur-new',
    invoiceNumber: 'INV-P-9999',
    date: '2026-12-02',
    createdAt: '2026-12-02T09:05:00.000Z',
  };
  const newSalesReturn: InvoiceReturn = {
    ...baseReturns[0],
    id: 'ret-sale-new',
    returnNumber: 'RET-S-9999',
    date: '2026-12-02',
    createdAt: '2026-12-02T09:10:00.000Z',
  };
  const newPurchaseReturn: InvoiceReturn = {
    ...baseReturns[1],
    id: 'ret-pur-new',
    returnNumber: 'RET-P-9999',
    date: '2026-12-02',
    createdAt: '2026-12-02T09:15:00.000Z',
  };
  const newDamaged: StockMovement = {
    ...baseMovements[0],
    id: 'sm-dmg-new',
    referenceNumber: 'DMG-9999',
    date: '2026-12-02',
    createdAt: '2026-12-02T09:20:00.000Z',
  };

  const invoicesWithNew = [...baseInvoices, newSale, newPurchase];
  const returnsWithNew = [...baseReturns, newSalesReturn, newPurchaseReturn];
  const movementsWithNew = [...baseMovements, newDamaged];

  const all = buildRecentMovements({
    invoices: invoicesWithNew,
    invoiceReturns: returnsWithNew,
    stockMovements: movementsWithNew,
    filter: 'all',
    permissions: fullPerms,
  });
  assert.equal(all.length, 10);
  assert.equal(all[0].docNumber, 'DMG-9999');

  const checkTop = (filter: DashboardMovementFilter, expectedDoc: string) => {
    const list = buildRecentMovements({
      invoices: invoicesWithNew,
      invoiceReturns: returnsWithNew,
      stockMovements: movementsWithNew,
      filter,
      permissions: fullPerms,
    });
    assert.equal(list.length, 2);
    assert.equal(list[0].docNumber, expectedDoc, `New record ${expectedDoc} must appear first in ${filter}`);
  };

  checkTop('sales', 'INV-S-9999');
  checkTop('purchase', 'INV-P-9999');
  checkTop('sales_return', 'RET-S-9999');
  checkTop('purchase_return', 'RET-P-9999');
  checkTop('damaged', 'DMG-9999');
});

test('4. Deduplication prevents duplicate keys within same kind while preserving distinct kinds', () => {
  const dupInvoices = [...baseInvoices, { ...baseInvoices[0] }];
  const rows = buildRecentMovements({
    invoices: dupInvoices,
    invoiceReturns: baseReturns,
    stockMovements: baseMovements,
    filter: 'sales',
    permissions: fullPerms,
  });
  assert.equal(rows.length, 1);
});

test('5. RBAC permissions strictly filter both visible filter buttons and table rows', () => {
  const salesOnlyPerms = { canViewSales: true, canViewPurchases: false, canViewDamaged: false };
  assert.deepEqual(getAllowedMovementFilters(salesOnlyPerms), ['all', 'sales', 'sales_return']);
  const salesRows = buildRecentMovements({
    invoices: baseInvoices,
    invoiceReturns: baseReturns,
    stockMovements: baseMovements,
    filter: 'all',
    permissions: salesOnlyPerms,
  });
  assert.deepEqual(
    salesRows.map((r) => r.kind),
    ['sales_return', 'sales']
  );

  const inventoryOnlyPerms = { canViewSales: false, canViewPurchases: false, canViewDamaged: true };
  assert.deepEqual(getAllowedMovementFilters(inventoryOnlyPerms), ['all', 'damaged']);
  const dmgRows = buildRecentMovements({
    invoices: baseInvoices,
    invoiceReturns: baseReturns,
    stockMovements: baseMovements,
    filter: 'all',
    permissions: inventoryOnlyPerms,
  });
  assert.deepEqual(dmgRows.map((r) => r.kind), ['damaged']);

  const nonePerms = { canViewSales: false, canViewPurchases: false, canViewDamaged: false };
  assert.deepEqual(getAllowedMovementFilters(nonePerms), []);
  assert.equal(
    buildRecentMovements({
      invoices: baseInvoices,
      invoiceReturns: baseReturns,
      stockMovements: baseMovements,
      filter: 'all',
      permissions: nonePerms,
    }).length,
    0
  );
});

test('6. Sidebar preserves dark-navy Brand Store aesthetic, all 11 sections, and open/close toggles', () => {
  const sidebar = readSrc('src/components/layout/Sidebar.tsx');
  assert.ok(sidebar.includes('bg-[#001868]'), 'Sidebar must use dark navy #001868 background');
  assert.ok(sidebar.includes('/tejarty-store-logo.png'), 'Sidebar must display official app logo at top');
  assert.ok(sidebar.includes('data-testid="sidebar-close-btn"'), 'Sidebar must preserve close button');
  assert.ok(sidebar.includes('bg-[#002888]') && sidebar.includes('bg-[#0038A0]'), 'Sidebar must highlight active row with calm royal blue');
  for (const sec of [
    "'sales'",
    "'purchases'",
    "'inventory'",
    "'finance'",
    "'cheques-inst'",
    "'representatives'",
    "'employees'",
    "'reports'",
    "'management'",
    "'marketing'",
    "'settings'",
  ]) {
    assert.ok(sidebar.includes(sec), `Sidebar missing section ${sec}`);
  }
});

test('7. DashboardView includes all 10 quick shortcuts, all 6 filter tabs, real DataContext sources, and untouched accounting indicators', () => {
  const dashboard = readSrc('src/components/modules/dashboard/DashboardView.tsx');
  assert.ok(dashboard.includes('data-testid="dashboard-quick-shortcuts"'), 'Missing top shortcuts strip');
  for (const id of [
    'cash_deposit',
    'cash_withdrawal',
    'new_supplier',
    'new_customer',
    'damaged_stock',
    'stock_transfer',
    'purchase_return',
    'purchase_invoice',
    'sales_return',
    'sales_invoice',
  ]) {
    assert.ok(dashboard.includes(`id: '${id}'`), `Dashboard missing shortcut ${id}`);
  }

  assert.ok(dashboard.includes('data-testid="dashboard-invoices-filters"'), 'Missing 6-button invoices filter bar');
  for (const filterKey of ['all', 'sales', 'sales_return', 'purchase', 'purchase_return', 'damaged']) {
    assert.ok(
      dashboard.includes(`key: '${filterKey}'`),
      `Dashboard missing latest-invoices filter tab ${filterKey}`
    );
  }

  for (const balId of [
    'balance-value-sales',
    'balance-value-purchases',
    'balance-value-cashboxes',
    'balance-value-inventory',
    'balance-value-customerDebts',
    'balance-value-supplierDebts',
    'balance-value-expenses',
    'balance-value-income',
    'balance-value-profits',
  ]) {
    assert.ok(dashboard.includes(`data-testid="${balId}"`), `Accounting indicator ${balId} must remain intact`);
  }
  assert.equal(dashboard.includes('حركة المبيعات والمشتريات (آخر 7 أيام)'), false, 'The sales/purchases chart must be removed from the main dashboard');
  assert.equal(dashboard.includes('data-testid="balance-value-chart"'), false, 'The removed chart must not leave a hidden placeholder');

  const mobileShell = readSrc('src/components/modules/mobile/StaffMobileShell.tsx');
  for (const sectionKey of ['sales', 'purchases', 'parties', 'inventory', 'operations', 'cashboxes']) {
    assert.ok(mobileShell.includes(`key: '${sectionKey}'`), `Mobile dashboard missing grouped section ${sectionKey}`);
  }
  assert.ok(mobileShell.includes("label: t('العملاء والموردون والمناديب'"), 'Customers, suppliers and reps must be grouped together');
  assert.ok(mobileShell.includes("key: 'reps'"), 'Representatives shortcut must be available on Android home');
  assert.ok(mobileShell.includes('mobile-dashboard-section-'), 'Mobile dashboard must render grouped section headers');
  assert.equal(mobileShell.includes('إعدادات السيرفر'), false, 'Manual server settings must be removed from the Android app header');

  const desktopHeader = readSrc('src/components/layout/Header.tsx');
  assert.equal(desktopHeader.includes('إعدادات السيرفر'), false, 'Manual server settings must be removed from the desktop app header');

  assert.ok(dashboard.includes('invoiceReturns'), 'Dashboard must read real invoiceReturns from DataContext');
  assert.ok(dashboard.includes('stockMovements'), 'Dashboard must read real stockMovements from DataContext');
  assert.ok(dashboard.includes('onRowClick={(row) => setSelectedMovement(row)}'), 'Dashboard must open document details on row click');
});

console.log(`\n[Dashboard Redesign & Filter Tests] ${passed} checks passed.\n`);
