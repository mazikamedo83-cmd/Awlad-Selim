import assert from 'node:assert/strict';
import { newDb } from 'pg-mem';
import { redactInvoiceForCustomer } from '../utils/errors.js';
import { computeOfferFeasibility } from '../db/stores/marketingStore.js';
import {
  ensureEmployeeCashboxJson,
  ensureRepCustodyCashboxJson,
  getLegacyInTransitReview,
  IN_TRANSIT_ACCOUNT_ID,
} from '../db/stores/treasuryStore.js';
import { setInjectedPool, initializeSchema } from '../db/postgres.js';
import { resetPgModeCache } from '../db/stores/mode.js';
import { ACTIVE_ORDER_RESERVATION_STATUSES, computeReservedQtyByProductJsonTx } from '../utils/stockAvailabilityGuard.js';

console.log('=== Comprehensive Gap Closure Targeted Tests ===');

// --- Req 3: Customer invoice API redaction ---
{
  const sampleInvoice = {
    id: 'inv-test-1',
    invoiceNumber: 'INV-1001',
    type: 'sales',
    saleChannel: 'wholesale',
    date: '2026-12-23',
    customerId: 'cust-1',
    customerName: 'سوبر ماركت النور',
    representativeId: 'rep-1',
    representativeName: 'أحمد مندوب',
    paymentType: 'credit',
    status: 'confirmed',
    cashboxId: 'cb-secret',
    cashboxName: 'خزينة سرية',
    notes: 'ملاحظة داخلية',
    subtotal: 250,
    discountTotal: 10,
    taxTotal: 0,
    grandTotal: 240,
    paidAmount: 100,
    remainingAmount: 140,
    items: [
      {
        productId: 'p1',
        productName: 'شيبسي جبنة متبلة',
        categoryId: 'cat-chips',
        categoryName: 'شيبسي',
        unit: 'كرتونة',
        quantity: 2,
        unitPrice: 50,
        purchasePriceAtTime: 40,
        discount: 0,
        total: 100,
      },
      {
        productId: 'p2',
        productName: 'شيبسي شطة وليمون',
        categoryId: 'cat-chips',
        categoryName: 'شيبسي',
        unit: 'كرتونة',
        quantity: 1,
        unitPrice: 50,
        purchasePriceAtTime: 38,
        discount: 0,
        total: 50,
      },
      {
        productId: 'p3',
        productName: 'عصير تفاح صغير',
        categoryId: 'cat-juice',
        categoryName: 'عصائر',
        unit: 'باكت',
        quantity: 3,
        unitPrice: 20,
        purchasePriceAtTime: 15,
        discount: 0,
        total: 60,
      },
      {
        productId: 'p4',
        productName: 'عصير تفاح عائلي',
        categoryId: 'cat-juice',
        categoryName: 'عصائر',
        unit: 'كرتونة',
        quantity: 1,
        unitPrice: 40,
        purchasePriceAtTime: 30,
        discount: 0,
        total: 40,
      },
    ],
  };

  const redacted = redactInvoiceForCustomer(sampleInvoice, { allowPriceView: true });
  const rawJson = JSON.stringify(redacted);

  assert.equal(redacted.customerCopyMode, 'consolidated_groups');
  assert.deepEqual(redacted.items, [], 'Must NOT expose individual items');
  assert.ok(!rawJson.includes('شيبسي جبنة متبلة'), 'Must strip flavor/product name');
  assert.ok(!rawJson.includes('شطة وليمون'), 'Must strip flavor/product name');
  assert.ok(!rawJson.includes('cb-secret'), 'Must strip internal cashboxId');
  assert.ok(!rawJson.includes('ملاحظة داخلية'), 'Must strip internal notes');
  assert.ok(!rawJson.includes('purchasePrice'), 'Must strip cost');
  assert.ok(!rawJson.includes('unitPrice'), 'Must strip unitPrice');
  assert.equal(redacted.consolidatedGroups.length, 2);

  const chips = redacted.consolidatedGroups.find((g) => g.groupId === 'cat-chips');
  assert.equal(chips.hasMixedUnits, false);
  assert.equal(chips.totalQuantity, 3);
  assert.equal(chips.unit, 'كرتونة');

  const juice = redacted.consolidatedGroups.find((g) => g.groupId === 'cat-juice');
  assert.equal(juice.hasMixedUnits, true, 'Mixed units MUST NOT be summed');
  assert.equal(juice.totalQuantity, undefined);
  assert.equal(juice.unitQuantities.length, 2);

  const sumGroupValues = Math.round(redacted.consolidatedGroups.reduce((s, g) => s + g.totalValue, 0) * 100) / 100;
  assert.equal(sumGroupValues, 240, 'Allocated group totals must reconcile exactly to grandTotal');

  const hiddenPrices = redactInvoiceForCustomer(sampleInvoice, { allowPriceView: false });
  assert.equal(hiddenPrices.grandTotal, 0);
  assert.ok(hiddenPrices.consolidatedGroups.every((g) => g.totalValue === 0));
  console.log('  [PASS] Req 3: Customer invoice API redaction (4-col groups, no mixed-unit sum, exact reconciliation)');
}

// --- Req 4: Multi-item offer feasibility calculator (does NOT mutate catalog prices) ---
{
  const catalog = [
    { id: 'p-a', name: 'بسكويت', baseUnit: 'كرتونة', purchasePrice: 80, sellingPrice: 100, units: [] },
    { id: 'p-b', name: 'عصير', baseUnit: 'باكت', purchasePrice: 30, sellingPrice: 50, units: [] },
  ];
  const offer = {
    discountType: 'none',
    bundleItems: [
      { productId: 'p-a', unit: 'كرتونة', quantity: 2, offerUnitPrice: 90 },
      { productId: 'p-b', unit: 'باكت', quantity: 1, offerUnitPrice: 40 },
    ],
  };
  const res = computeOfferFeasibility(offer, catalog);
  assert.equal(res.totalCost, 190);
  assert.equal(res.totalRegularPrice, 250);
  assert.equal(res.totalOfferPrice, 220);
  assert.equal(res.customerSavings, 30);
  assert.equal(res.expectedProfit, 30);
  assert.equal(res.isLossMaking, false);
  assert.equal(catalog[0].sellingPrice, 100, 'Catalog selling price must NEVER mutate');
  assert.equal(catalog[1].sellingPrice, 50, 'Catalog selling price must NEVER mutate');

  const lossOffer = {
    discountType: 'fixed_price',
    offerPrice: 150,
    bundleItems: offer.bundleItems.map(({ offerUnitPrice: _offerUnitPrice, ...item }) => item),
  };
  const lossRes = computeOfferFeasibility(lossOffer, catalog);
  assert.equal(lossRes.expectedProfit, -40);
  assert.equal(lossRes.isLossMaking, true);
  console.log('  [PASS] Req 4: Offer feasibility (cost, savings, profit, margin %, loss warning, price preserved)');
}

// --- Req 5: Auto 1:1 personal cashboxes for employees & reps (idempotent reactivate) ---
{
  const emp = { id: 'emp-42', name: 'محمود أحمد', status: 'active', userId: 'u-emp-42' };
  const rep = { id: 'rep-77', name: 'كريم مندوب', status: 'active', userId: 'u-rep-77' };
  const db = { cashboxes: [], employees: [emp], representatives: [rep] };
  const cb1 = ensureEmployeeCashboxJson(db, emp.id);
  const cb2 = ensureEmployeeCashboxJson(db, emp.id);
  assert.equal(cb1.id, cb2.id, 'Must be strictly 1:1 idempotent');
  assert.equal(cb1.subtype, 'employee_cashbox');
  assert.equal(db.cashboxes.length, 1);
  // Suspend then reactivate — must reuse same cashbox without duplicating
  cb1.status = 'suspended';
  cb1.balance = 1250;
  const cb3 = ensureEmployeeCashboxJson(db, emp.id);
  assert.equal(cb3.id, cb1.id);
  assert.equal(cb3.status, 'active');
  assert.equal(cb3.balance, 1250);
  assert.equal(db.cashboxes.length, 1);

  const r1 = ensureRepCustodyCashboxJson(db, rep.id);
  const r2 = ensureRepCustodyCashboxJson(db, rep.id);
  assert.equal(r1.id, r2.id);
  assert.equal(r1.subtype, 'rep_cashbox');
  assert.equal(db.cashboxes.length, 2);
  console.log('  [PASS] Req 5: 1:1 personal employee & rep cashboxes (idempotent reactivate preserves balance)');
}

// --- Req 6: Legacy cb-in-transit review API works against an initialized PostgreSQL test database ---
{
  const mem = newDb({ autoCreateForeignKeyIndices: true });
  const PgPool = mem.adapters.createPg().Pool;
  const pool = new PgPool();
  try {
    setInjectedPool(pool);
    resetPgModeCache();
    const initialized = await initializeSchema();
    assert.equal(initialized.success, true, initialized.error || 'PostgreSQL test schema initialization failed');

    const review = await getLegacyInTransitReview({ role: 'admin', permissions: { canManageAccounts: true } });
    assert.equal(review.retired, true);
    assert.equal(typeof review.currentBalance, 'number');
    assert.equal(typeof review.hasHistoricalEntries, 'boolean');
    assert.ok(Array.isArray(review.pendingLegacyTransfers));
    console.log('  [PASS] Req 6: Legacy in-transit review helper works read-only on PostgreSQL');
  } finally {
    setInjectedPool(null);
    resetPgModeCache();
    await pool.end();
  }
}

// --- Req 8: Stock reservation lifecycle (approved reserves, cancelled/rejected releases, invoiced releases reservation) ---
{
  assert.ok(ACTIVE_ORDER_RESERVATION_STATUSES.includes('approved'));
  assert.ok(!ACTIVE_ORDER_RESERVATION_STATUSES.includes('rejected'));
  assert.ok(!ACTIVE_ORDER_RESERVATION_STATUSES.includes('cancelled'));
  assert.ok(!ACTIVE_ORDER_RESERVATION_STATUSES.includes('invoiced'));

  const mockDb = {
    customerItemOrders: [
      { id: 'o-app', status: 'approved', invoiceId: null, items: [{ productId: 'p1', quantity: 5, unitFactor: 2 }] },
      { id: 'o-rej', status: 'rejected', invoiceId: null, items: [{ productId: 'p1', quantity: 9, unitFactor: 1 }] },
      { id: 'o-can', status: 'cancelled', invoiceId: null, items: [{ productId: 'p1', quantity: 7, unitFactor: 1 }] },
      { id: 'o-inv', status: 'invoiced', invoiceId: 'inv-1', items: [{ productId: 'p1', quantity: 4, unitFactor: 1 }] },
    ],
    invoices: [],
  };
  const reserved = computeReservedQtyByProductJsonTx(mockDb, ['p1']);
  assert.equal(reserved.get('p1'), 10, 'Only approved un-invoiced order should reserve stock (5 * 2 = 10)');
  console.log('  [PASS] Req 8: Stock reservation reserves on approved, releases on reject/cancel/invoiced');
}

console.log('ALL 5 COMPREHENSIVE GAP CLOSURE TEST GROUPS PASSED');
