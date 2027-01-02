import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newDb } from 'pg-mem';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_rpt_channel_'));
process.env.TEJARTY_DATA_DIR = TMP_DIR;
process.env.AWLAD_DATA_DIR = TMP_DIR;
const { setInjectedPool } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { runDataMigration } = await import('../db/migrator.js');
const { getComprehensiveReport } = await import('../db/stores/reportsStore.js');

function createPgMemPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  const MemPool = db.adapters.createPg().Pool;
  const memPool = new MemPool();
  return {
    query: (sql, params) => memPool.query(sql, params),
    async connect() {
      const client = await memPool.connect();
      return { query: (sql, params) => client.query(sql, params), release: () => client.release() };
    },
    async end() { await memPool.end(); },
  };
}

const pgPool = createPgMemPool();
setInjectedPool(pgPool);
resetPgModeCache();

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    throw err;
  }
}

console.log('\n=== TEJARTY STORE Core Accounting Reports Wholesale/Retail Separation Tests ===');

try {
  const seedDb = {
    settings: { companyName: 'TEJARTY STORE', currency: 'ج.م', extraSettings: {} },
    warehouses: [{ id: 'WH-1', name: 'المخزن الرئيسي', code: 'WH1', isDefault: true, status: 'active' }],
    cashboxes: [{ id: 'CB-1', name: 'الخزنة الرئيسية', type: 'cashbox', openingBalance: 0, currentBalance: 0, isDefault: true }],
    categories: [{ id: 'CAT-1', name: 'عام' }],
    products: [
      {
        id: 'P-1',
        code: 'TS-001',
        name: 'صنف مشترك',
        category: 'عام',
        baseUnit: 'قطعة',
        purchasePrice: 50,
        sellingPrice: 100,
        wholesaleSellingPrice: 80,
        retailSellingPrice: 100,
        stockPerWarehouse: { 'WH-1': 100 },
        status: 'active',
      },
    ],
    customers: [
      { id: 'C-W', code: 'CW', name: 'عميل جملة', phone: '0101', currentBalance: 0 },
      { id: 'C-R', code: 'CR', name: 'عميل قطاعي', phone: '0102', currentBalance: 0 },
    ],
    suppliers: [],
    representatives: [{ id: 'REP-1', userId: 'U-REP', name: 'مندوب ١', warehouseId: 'WH-1' }],
    employees: [],
    users: [
      { id: 'U-ADM', fullName: 'مدير النظام', username: 'admin', role: 'admin' },
      { id: 'U-REP', fullName: 'مندوب ١', username: 'rep1', role: 'representative' },
    ],
    invoices: [
      // Confirmed wholesale invoice: 10 pcs * 80 - 20 disc = 780, COGS = 500, Profit = 280
      {
        id: 'INV-W1',
        invoiceNumber: 'SI-W-001',
        type: 'sales',
        status: 'confirmed',
        saleChannel: 'wholesale',
        date: '2026-12-01',
        customerId: 'C-W',
        customerName: 'عميل جملة',
        warehouseId: 'WH-1',
        warehouseName: 'المخزن الرئيسي',
        cashboxId: 'CB-1',
        representativeId: 'REP-1',
        representativeName: 'مندوب ١',
        subtotal: 800,
        discountTotal: 20,
        taxTotal: 0,
        grandTotal: 780,
        paidAmount: 780,
        remainingAmount: 0,
        paymentType: 'cash',
        createdBy: 'مدير النظام',
        createdByUserId: 'U-ADM',
        createdAt: '2026-12-01T10:00:00.000Z',
        items: [
          {
            productId: 'P-1',
            productName: 'صنف مشترك',
            unit: 'قطعة',
            unitFactor: 1,
            quantity: 10,
            unitPrice: 80,
            purchasePriceAtTime: 50,
            discount: 20,
            total: 780,
          },
        ],
      },
      // Confirmed retail invoice: 4 pcs * 100 - 10 disc = 390, COGS = 200, Profit = 190
      {
        id: 'INV-R1',
        invoiceNumber: 'SI-R-001',
        type: 'sales',
        status: 'confirmed',
        saleChannel: 'retail',
        date: '2026-12-01',
        customerId: 'C-R',
        customerName: 'عميل قطاعي',
        warehouseId: 'WH-1',
        warehouseName: 'المخزن الرئيسي',
        cashboxId: 'CB-1',
        representativeId: 'REP-1',
        representativeName: 'مندوب ١',
        subtotal: 400,
        discountTotal: 10,
        taxTotal: 0,
        grandTotal: 390,
        paidAmount: 390,
        remainingAmount: 0,
        paymentType: 'cash',
        createdBy: 'مدير النظام',
        createdByUserId: 'U-ADM',
        createdAt: '2026-12-01T11:00:00.000Z',
        items: [
          {
            productId: 'P-1',
            productName: 'صنف مشترك',
            unit: 'قطعة',
            unitFactor: 1,
            quantity: 4,
            unitPrice: 100,
            purchasePriceAtTime: 50,
            discount: 10,
            total: 390,
          },
        ],
      },
      // Cancelled & draft & quote MUST be excluded from all totals
      {
        id: 'INV-CANC',
        invoiceNumber: 'SI-CANC',
        type: 'sales',
        status: 'cancelled',
        saleChannel: 'wholesale',
        date: '2026-12-01',
        customerId: 'C-W',
        warehouseId: 'WH-1',
        grandTotal: 9999,
        items: [{ productId: 'P-1', unit: 'قطعة', unitFactor: 1, quantity: 99, unitPrice: 101, discount: 0, total: 9999 }],
      },
      {
        id: 'INV-DRAFT',
        invoiceNumber: 'SI-DRAFT',
        type: 'sales',
        status: 'draft',
        saleChannel: 'retail',
        date: '2026-12-01',
        customerId: 'C-R',
        warehouseId: 'WH-1',
        grandTotal: 5000,
        items: [{ productId: 'P-1', unit: 'قطعة', unitFactor: 1, quantity: 50, unitPrice: 100, discount: 0, total: 5000 }],
      },
      {
        id: 'INV-QUOTE',
        invoiceNumber: 'QT-001',
        type: 'quote',
        status: 'confirmed',
        saleChannel: 'retail',
        date: '2026-12-01',
        customerId: 'C-R',
        warehouseId: 'WH-1',
        grandTotal: 3000,
        items: [{ productId: 'P-1', unit: 'قطعة', unitFactor: 1, quantity: 30, unitPrice: 100, discount: 0, total: 3000 }],
      },
    ],
    invoiceReturns: [
      // Return of 2 wholesale pcs @ 80 => 160 total, COGS = 100, profit impact = -60
      {
        id: 'RET-W1',
        returnNumber: 'SR-W-001',
        type: 'sales_return',
        originalInvoiceId: 'INV-W1',
        originalInvoiceNumber: 'SI-W-001',
        date: '2026-12-01',
        partyId: 'C-W',
        partyName: 'عميل جملة',
        warehouseId: 'WH-1',
        warehouseName: 'المخزن الرئيسي',
        cashboxId: 'CB-1',
        grandTotal: 160,
        refundType: 'cash',
        createdBy: 'مدير النظام',
        createdByUserId: 'U-ADM',
        items: [{ productId: 'P-1', productName: 'صنف مشترك', unit: 'قطعة', unitFactor: 1, quantity: 2, unitPrice: 80, total: 160 }],
      },
    ],
    financialTransactions: [],
    stockMovements: [],
    repCustodyOperations: [],
    expenseIncomes: [],
    auditLogs: [],
  };
  const migration = await runDataMigration(seedDb, 'تقارير اختبارية', { targetPool: pgPool });
  assert.equal(migration.success, true, 'PostgreSQL report fixtures must migrate: ' + JSON.stringify(migration.errors || migration));

  const admin = { id: 'U-ADM', role: 'admin', permissions: { canViewReports: true } };
  const rep = { id: 'U-REP', role: 'representative', permissions: { canViewReports: true } };

  await test('1. Exact wholesale + retail === combined with zero double-counting & drafts/cancelled/quotes excluded', async () => {
    const r = await getComprehensiveReport({ reportType: 'all', dateFrom: '2026-12-01', dateTo: '2026-12-01' }, admin);
    const { wholesale, retail, combined } = r.channelBreakdown;

    assert.equal(wholesale.invoicesCount, 1);
    assert.equal(wholesale.returnsCount, 1);
    assert.equal(wholesale.salesTotal, 780);
    assert.equal(wholesale.discounts, 20);
    assert.equal(wholesale.returnsTotal, 160);
    assert.equal(wholesale.netSales, 620);
    assert.equal(wholesale.netCogs, 400);
    assert.equal(wholesale.netProfit, 220);

    assert.equal(retail.invoicesCount, 1);
    assert.equal(retail.returnsCount, 0);
    assert.equal(retail.salesTotal, 390);
    assert.equal(retail.discounts, 10);
    assert.equal(retail.returnsTotal, 0);
    assert.equal(retail.netSales, 390);
    assert.equal(retail.netCogs, 200);
    assert.equal(retail.netProfit, 190);

    assert.equal(combined.invoicesCount, wholesale.invoicesCount + retail.invoicesCount);
    assert.equal(combined.returnsCount, wholesale.returnsCount + retail.returnsCount);
    assert.equal(combined.salesTotal, wholesale.salesTotal + retail.salesTotal);
    assert.equal(combined.discounts, wholesale.discounts + retail.discounts);
    assert.equal(combined.returnsTotal, wholesale.returnsTotal + retail.returnsTotal);
    assert.equal(combined.netSales, wholesale.netSales + retail.netSales);
    assert.equal(combined.netCogs, wholesale.netCogs + retail.netCogs);
    assert.equal(combined.netProfit, wholesale.netProfit + retail.netProfit);
    assert.equal(combined.netSales, r.summary.filteredSalesNet);
  });

  await test('2. Filtering by saleChannel returns strictly matching invoices, items, and returns', async () => {
    const wh = await getComprehensiveReport({ reportType: 'sales_invoices', saleChannel: 'wholesale', dateFrom: '2026-12-01', dateTo: '2026-12-01' }, admin);
    assert.equal(wh.sections[0].rows.length, 1);
    assert.equal(wh.sections[0].rows[0].invoiceNumber, 'SI-W-001');
    assert.equal(wh.sections[0].rows[0].saleChannel, 'wholesale');
    assert.equal(wh.channelBreakdown.retail.netSales, 390, 'Comparison breakdown retains both channels');

    const rt = await getComprehensiveReport({ reportType: 'sales_invoices', saleChannel: 'retail', dateFrom: '2026-12-01', dateTo: '2026-12-01' }, admin);
    assert.equal(rt.sections[0].rows.length, 1);
    assert.equal(rt.sections[0].rows[0].invoiceNumber, 'SI-R-001');
    assert.equal(rt.sections[0].rows[0].saleChannel, 'retail');

    const rtRet = await getComprehensiveReport({ reportType: 'sales_return_invoices', saleChannel: 'retail', dateFrom: '2026-12-01', dateTo: '2026-12-01' }, admin);
    assert.equal(rtRet.sections[0].rows.length, 0, 'Wholesale return must not leak into retail filter');

    const whRet = await getComprehensiveReport({ reportType: 'sales_return_invoices', saleChannel: 'wholesale', dateFrom: '2026-12-01', dateTo: '2026-12-01' }, admin);
    assert.equal(whRet.sections[0].rows.length, 1);
    assert.equal(whRet.sections[0].rows[0].invoiceNumber, 'SR-W-001');
  });

  await test('3. Representative role redacts COGS & profit in channelBreakdown and keeps sales totals', async () => {
    const r = await getComprehensiveReport({ reportType: 'all', dateFrom: '2026-12-01', dateTo: '2026-12-01' }, rep);
    for (const k of ['wholesale', 'retail', 'combined']) {
      assert.equal(r.channelBreakdown[k].salesCogs, 0);
      assert.equal(r.channelBreakdown[k].returnsCogs, 0);
      assert.equal(r.channelBreakdown[k].netCogs, 0);
      assert.equal(r.channelBreakdown[k].netProfit, 0);
      assert.equal(r.channelBreakdown[k].profitMarginPct, 0);
    }
    assert.equal(r.channelBreakdown.combined.netSales, 1010);
  });

  console.log(`\nALL REPORTS CHANNEL SPLIT TESTS PASSED: ${passed}`);
} finally {
  setInjectedPool(null);
  resetPgModeCache();
  await pgPool.end();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
}
