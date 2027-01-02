import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  buildDualInvoiceDocuments,
  buildRepPreparationHtml,
  buildCustomerConsolidatedHtml,
  normalizeCopyPrintSettings,
  DEFAULT_REP_PRINT_SETTINGS,
  DEFAULT_CUSTOMER_PRINT_SETTINGS,
} from '../../src/utils/dualInvoicePrint.ts';
import type { Invoice } from '../../src/types/index.ts';

// ───────────────────────────────────────────────────────────────────────────
// 1. Setup isolated temporary TEJARTY_DATA_DIR BEFORE importing server stores
// ───────────────────────────────────────────────────────────────────────────
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty-master-tests-'));
process.env.TEJARTY_DATA_DIR = tempDir;
process.env.AWLAD_DATA_DIR = tempDir;
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
delete process.env.USE_POSTGRES;
delete process.env.DB_MODE;

const { newDb } = await import('pg-mem');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const MemPool = newDb({ autoCreateForeignKeyIndices: true }).adapters.createPg().Pool;
const memPool = new MemPool();
const pgPool = {
  query: (sql: string, params?: any[]) => memPool.query(sql, params),
  async connect() {
    const client = await memPool.connect();
    return { query: (sql: string, params?: any[]) => client.query(sql, params), release: () => client.release() };
  },
  async end() { await memPool.end(); },
};
setInjectedPool(pgPool);
resetPgModeCache();
const schemaResult = await initializeSchema();
if (!schemaResult?.success) throw new Error('masterImplementation PostgreSQL schema initialization failed: ' + JSON.stringify(schemaResult));

try {
  const { getPool } = await import('../db/postgres.js');
  const {
    splitInstallmentAmounts,
    computeInstallmentDueDates,
    setCustomerScheduledCollectionEnabled,
    createPaymentPlan,
    updatePaymentPlanItem,
    recordScheduledPayment,
    listPaymentPlans,
    getMyPaymentPlans,
  } = await import('../db/stores/paymentPlansStore.js');

  console.log('▶ 1) Last 3 prices are hidden by default on BOTH print copies...');
  const sampleInvoice = {
    id: 'inv-test-1',
    invoiceNumber: 'INV-TEST-1001',
    date: '2026-12-20',
    createdAt: '2026-12-20T10:30:00Z',
    customerId: 'cust-1',
    customerName: 'سوبر ماركت النور',
    warehouseId: 'wh-1',
    warehouseName: 'المخزن الرئيسي',
    paymentType: 'credit',
    paymentStatus: 'partial',
    status: 'confirmed',
    subtotal: 250,
    discount: 10,
    discountTotal: 10,
    taxAmount: 0,
    total: 240,
    paidAmount: 40,
    remainingAmount: 200,
    previousBalance: 1000,
    currentBalance: 1200,
    notes: 'اختبار الطباعة',
    items: [
      {
        productId: 'p-1',
        productName: 'شيبسي عائلي طماطم',
        brand: 'شيبسي',
        category: 'سناكس',
        quantity: 2,
        unit: 'كرتونة',
        unitPrice: 125,
        discount: 10,
        total: 240,
      },
    ],
  } as unknown as Invoice;

  const bundle = buildDualInvoiceDocuments(sampleInvoice, {
    currencyLabel: 'ج.م',
    customerPhone: '01000000000',
    customerAddress: 'شارع الجمهورية',
    lastThreePricesByProduct: {
      'p-1': [
        { date: '2026-12-01', invoiceNumber: 'INV-OLD-1', unitPrice: 120, quantity: 2, unit: 'كرتونة' },
        { date: '2026-12-05', invoiceNumber: 'INV-OLD-2', unitPrice: 122, quantity: 3, unit: 'كرتونة' },
        { date: '2026-12-10', invoiceNumber: 'INV-OLD-3', unitPrice: 124, quantity: 1, unit: 'كرتونة' },
      ],
    },
  });

  const repHtml = buildRepPreparationHtml(bundle.repInvoice, { companyName: 'تجارتي ستور' }, { format: 'thermal80' });
  const customerHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, { companyName: 'تجارتي ستور' }, { format: 'thermal80' });

  assert.ok(!repHtml.includes('آخر 3 أسعار فعلية للعميل'), 'repHtml must NOT contain last 3 prices heading');
  assert.ok(!repHtml.includes('price-hist-box'), 'repHtml must NOT contain price-hist-box CSS/markup');
  assert.ok(!repHtml.includes('INV-OLD-1'), 'repHtml must NOT leak historical invoice price rows');
  assert.ok(!customerHtml.includes('آخر 3 أسعار فعلية للعميل'), 'customerHtml must NOT contain last 3 prices heading');
  assert.ok(!customerHtml.includes('INV-OLD-1'), 'customerHtml must NOT leak historical invoice price rows');

  const lastPricesBarPath = path.resolve(process.cwd(), 'src/components/common/CustomerLastPricesBar.tsx');
  assert.ok(fs.existsSync(lastPricesBarPath), 'CustomerLastPricesBar.tsx must remain intact for invoice entry screens');
  console.log('  ✓ PASS: Last 3 prices removed from print while kept in invoice entry UI');

  console.log('▶ 2) Thermal XP-Q805K wrapping & dynamic height + custom designer elements sanitization...');
  const customSettings = normalizeCopyPrintSettings(
    {
      ...DEFAULT_REP_PRINT_SETTINGS,
      customElements: [
        {
          id: 'el-txt-1',
          type: 'text',
          text: 'شكراً لتعاملكم مع <script>alert(1)</script> تجارتي ستور',
          visible: true,
          widthPct: 100,
          fontSizePx: 12,
          bold: true,
          color: '#0B224C',
          align: 'center',
        },
        {
          id: 'el-note-1',
          type: 'box',
          text: 'ملاحظة: البضاعة المباعة ترد خلال 3 أيام',
          visible: true,
          widthPct: 95,
          fontSizePx: 10,
          bold: false,
          color: '#334155',
          align: 'right',
        },
        {
          id: 'el-div-1',
          type: 'divider',
          visible: true,
          widthPct: 100,
          heightPx: 2,
          color: '#E8B838',
        },
        {
          id: 'el-bad-img',
          type: 'image',
          imageUrl: 'javascript:alert(1)',
          visible: true,
          widthPct: 50,
          heightPx: 60,
        },
        {
          id: 'el-svg-img',
          type: 'image',
          imageUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
          visible: true,
          widthPct: 50,
          heightPx: 60,
        },
        {
          id: 'el-good-img',
          type: 'image',
          imageUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          visible: true,
          widthPct: 40,
          heightPx: 40,
        },
      ],
    },
    'rep'
  );

  assert.equal(customSettings.customElements?.length, 6, 'Should preserve all custom element entries');
  const badImg = customSettings.customElements?.find((e) => e.id === 'el-bad-img');
  const svgImg = customSettings.customElements?.find((e) => e.id === 'el-svg-img');
  const goodImg = customSettings.customElements?.find((e) => e.id === 'el-good-img');
  assert.equal(badImg?.imageUrl, '', 'javascript: image URL must be stripped');
  assert.equal(svgImg?.imageUrl, '', 'data:image/svg+xml image URL must be stripped');
  assert.ok(goodImg?.imageUrl?.startsWith('data:image/png;base64,'), 'Valid PNG base64 image must be kept');

  const repThermalHtml = buildRepPreparationHtml(
    bundle.repInvoice,
    { companyName: 'تجارتي ستور' },
    { format: 'thermal80', printSettings: customSettings }
  );
  const custThermalHtml = buildCustomerConsolidatedHtml(
    bundle.customerInvoice,
    { companyName: 'تجارتي ستور' },
    {
      format: 'thermal80',
      printSettings: {
        ...DEFAULT_CUSTOMER_PRINT_SETTINGS,
        customElements: customSettings.customElements,
      },
    }
  );

  // XP-Q805K printable width and wrapping guards
  assert.ok(repThermalHtml.includes('72mm'), 'thermal80 must target 72mm printable width');
  assert.ok(
    repThermalHtml.includes('overflow-wrap:anywhere') || repThermalHtml.includes('overflow-wrap: anywhere'),
    'thermal80 must allow long text/number wrapping'
  );
  assert.ok(!repThermalHtml.includes('<script>alert(1)</script>'), 'Custom text element must escape HTML tags');
  assert.ok(repThermalHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'Escaped text must appear safely');
  assert.ok(repThermalHtml.includes('شكراً لتعاملكم'), 'Custom text must appear in repHtml');
  assert.ok(custThermalHtml.includes('شكراً لتعاملكم'), 'Custom text must appear in customerHtml');
  assert.ok(custThermalHtml.includes('ملاحظة: البضاعة المباعة'), 'Custom note box must appear in customerHtml');
  assert.ok(custThermalHtml.includes('data:image/png;base64,'), 'Safe PNG element must render in customerHtml');
  assert.ok(!custThermalHtml.includes('javascript:alert'), 'Unsafe URL must never render');
  console.log('  ✓ PASS: XP-Q805K CSS wrapping, XSS escaping, and custom designer elements verified');

  console.log('▶ 3) CustomerStorefrontHome category & group image rendering check...');
  const storefrontSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/modules/mobile/CustomerStorefrontHome.tsx'),
    'utf8'
  );
  assert.ok(storefrontSrc.includes('cacheKind="group"'), 'Home must render productGroups with cacheKind="group"');
  assert.ok(
    storefrontSrc.includes('cacheKind="category"') || storefrontSrc.includes("cacheKind={isDisplay ? 'display' : 'category'}"),
    'Home must render category image tiles'
  );
  console.log('  ✓ PASS: CustomerStorefrontHome renders both group and category images');

  console.log('▶ 4) Scheduled Collection pure math (exact piaster rounding & dates)...');
  const split3 = splitInstallmentAmounts(100, 3);
  assert.equal(split3.length, 3);
  const sum3 = Number(split3.reduce((a: number, b: number) => a + b, 0).toFixed(2));
  assert.equal(sum3, 100, `splitInstallmentAmounts(100, 3) sum must be 100.00, got ${sum3}`);
  assert.deepEqual(split3, [33.34, 33.33, 33.33]);

  const weeklyDates = computeInstallmentDueDates('2026-12-01', 4, 'weekly');
  assert.deepEqual(weeklyDates, ['2026-12-01', '2026-12-08', '2026-12-15', '2026-12-22']);
  const customDates = computeInstallmentDueDates('2026-12-01', 3, 'custom_days', 5);
  assert.deepEqual(customDates, ['2026-12-01', '2026-12-06', '2026-12-11']);
  console.log('  ✓ PASS: Piaster-exact splits and date calculations verified');

  console.log('▶ 5) Scheduled Collection end-to-end store tests (RBAC, zero double debt, rep cashbox isolation, audit trail)...');
  const adminActor = { id: 'usr-admin', username: 'admin', fullName: 'المدير العام', role: 'admin' };
  const repActor = { id: 'usr-rep-1', username: 'rep1', fullName: 'أحمد المندوب', role: 'representative' };
  const custActorA = { id: 'usr-cust-1', username: 'cust1', fullName: 'محل الأمل', role: 'customer' };
  const custActorB = { id: 'usr-cust-2', username: 'cust2', fullName: 'محل البركة', role: 'customer' };

  const pool = getPool();
  await pool.query(`INSERT INTO users (id, full_name, username, password_hash, role, is_active) VALUES
    ('usr-admin','المدير العام','admin','test-hash','admin',TRUE),
    ('usr-rep-1','أحمد المندوب','rep1','test-hash','representative',TRUE),
    ('usr-cust-1','محل الأمل','cust1','test-hash','customer',TRUE),
    ('usr-cust-2','محل البركة','cust2','test-hash','customer',TRUE)`);
  await pool.query(`INSERT INTO representatives (id, user_id, name, status) VALUES ('rep-1','usr-rep-1','أحمد المندوب','active')`);
  await pool.query(`INSERT INTO customers (id, code, name, user_id, current_balance, scheduled_collection_enabled) VALUES
    ('cust-1','CUST-1','محل الأمل','usr-cust-1',4000,FALSE),
    ('cust-2','CUST-2','محل البركة','usr-cust-2',1500,TRUE)`);
  await pool.query(`INSERT INTO cashboxes (id, name, type, subtype, status, opening_balance, current_balance, is_default, is_primary)
    VALUES ('cb-main','الدرج','cashbox','main_cashbox','active',500,500,TRUE,TRUE)`);
  const readSnapshot = async () => {
    const [customers, cashboxes, transactions] = await Promise.all([
      pool.query('SELECT id, current_balance, scheduled_collection_enabled FROM customers ORDER BY id'),
      pool.query('SELECT id, representative_id, subtype, current_balance FROM cashboxes ORDER BY id'),
      pool.query('SELECT id FROM financial_transactions ORDER BY created_at, id'),
    ]);
    return { customers: customers.rows, cashboxes: cashboxes.rows, financialTransactions: transactions.rows };
  };

  // 5a) Rep & Customer CANNOT toggle scheduled collection
  await assert.rejects(
    () => setCustomerScheduledCollectionEnabled({ customerId: 'cust-1', enabled: true }, repActor),
    (err: any) => (err?.status ?? err?.statusCode) === 403
  );
  await assert.rejects(
    () => setCustomerScheduledCollectionEnabled({ customerId: 'cust-1', enabled: true }, custActorA),
    (err: any) => (err?.status ?? err?.statusCode) === 403
  );

  // 5b) Creating plan fails if customer flag is false and enableForCustomer is not set
  await assert.rejects(
    () =>
      createPaymentPlan(
        {
          customerId: 'cust-1',
          totalAmount: 4000,
          numberOfInstallments: 4,
          intervalType: 'weekly',
          startDate: '2026-12-20',
        },
        adminActor
      ),
    (err: any) => (err?.status ?? err?.statusCode) === 400
  );

  // 5c) Admin enables & creates plan — customer currentBalance MUST stay 4000 (no double debt!)
  const plan = await createPaymentPlan(
    {
      customerId: 'cust-1',
      totalAmount: 4000,
      numberOfInstallments: 4,
      intervalType: 'weekly',
      startDate: '2026-12-20',
      enableForCustomer: true,
    },
    adminActor
  );
  assert.equal(plan.items.length, 4);
  assert.equal(plan.totalAmount, 4000);
  assert.equal(plan.remainingAmount, 4000);

  let snap = await readSnapshot();
  assert.equal(
    Number(snap.customers.find((c: any) => c.id === 'cust-1').current_balance),
    4000,
    'Creating payment plan must NEVER increase customer currentBalance'
  );
  assert.equal(snap.customers.find((c: any) => c.id === 'cust-1').scheduled_collection_enabled, true);

  // 5d) Customer A sees own plan; Customer B gets 0 plans & 403 on cross-customer query
  const myA = await getMyPaymentPlans(custActorA, 'cust-1');
  assert.equal(myA.plans.length, 1);
  const myB = await getMyPaymentPlans(custActorB, 'cust-2');
  assert.equal(myB.plans.length, 0);
  await assert.rejects(
    () => listPaymentPlans({ customerId: 'cust-1' }, custActorB),
    (err: any) => (err?.status ?? err?.statusCode) === 403
  );

  // 5e) Customer CANNOT self-pay
  await assert.rejects(
    () =>
      recordScheduledPayment(
        { scheduleId: plan.id, itemId: plan.items[0].id, amount: 1000, cashboxId: 'cb-main' },
        custActorA
      ),
    (err: any) => (err?.status ?? err?.statusCode) === 403
  );

  // 5f) Rep CANNOT collect into main drawer directly (403 FORBIDDEN_CASHBOX)
  await assert.rejects(
    () =>
      recordScheduledPayment(
        { scheduleId: plan.id, itemId: plan.items[0].id, amount: 400, cashboxId: 'cb-main' },
        repActor
      ),
    (err: any) => (err?.status ?? err?.statusCode) === 403
  );

  // 5g) Rep collects partial payment (400) -> forced into rep personal cashbox
  const partialRes = await recordScheduledPayment(
    { scheduleId: plan.id, itemId: plan.items[0].id, amount: 400, cashboxId: '', notes: 'تحصيل جزئي من المندوب' },
    repActor
  );
  assert.equal(partialRes.schedule.items[0].status, 'partial');
  assert.equal(partialRes.schedule.items[0].paidAmount, 400);
  assert.equal(partialRes.schedule.items[0].remainingAmount, 600);
  assert.ok(partialRes.receipt.transactionNumber.startsWith('RCP-'));

  snap = await readSnapshot();
  const repCashbox = snap.cashboxes.find((c: any) => c.representative_id === 'rep-1' && c.subtype === 'rep_cashbox');
  assert.ok(repCashbox, 'Rep personal cashbox must be auto-created/resolved');
  assert.equal(Number(repCashbox.current_balance), 400);
  assert.equal(Number(snap.cashboxes.find((c: any) => c.id === 'cb-main').current_balance), 500, 'Main drawer unchanged');
  assert.equal(Number(snap.customers.find((c: any) => c.id === 'cust-1').current_balance), 3600, 'Customer balance reduced once by 400');
  assert.equal(snap.financialTransactions.length, 1);

  // 5h) Admin CANNOT reduce item amount below already paid amount (400)
  await assert.rejects(
    () =>
      updatePaymentPlanItem(
        { scheduleId: plan.id, itemId: plan.items[0].id, amount: 300, dueDate: undefined, reason: 'خطأ' },
        adminActor
      ),
    (err: any) => (err?.status ?? err?.statusCode) === 400
  );

  // 5i) Admin edits item due date with audit log entry
  const edited = await updatePaymentPlanItem(
    { scheduleId: plan.id, itemId: plan.items[0].id, amount: undefined, dueDate: '2026-12-25', reason: 'تأجيل باتفاق مع العميل' },
    adminActor
  );
  assert.equal(edited.items[0].dueDate, '2026-12-25');
  assert.ok(
    edited.auditLog.some((e: any) => e.action === 'item_edited' && e.reason === 'تأجيل باتفاق مع العميل'),
    'Edit must append auditLog entry'
  );

  // 5j) Admin collects remaining 600 into main drawer -> item becomes paid, linked receipts = 2
  const fullRes = await recordScheduledPayment(
    { scheduleId: plan.id, itemId: plan.items[0].id, amount: 600, cashboxId: 'cb-main', notes: 'استكمال الدفعة الأولى' },
    adminActor
  );
  assert.equal(fullRes.schedule.items[0].status, 'paid');
  assert.equal(fullRes.schedule.items[0].payments.length, 2);
  snap = await readSnapshot();
  assert.equal(Number(snap.customers.find((c: any) => c.id === 'cust-1').current_balance), 3000, 'Customer balance reduced exactly once per payment');
  assert.equal(Number(snap.cashboxes.find((c: any) => c.id === 'cb-main').current_balance), 1100);
  assert.equal(snap.financialTransactions.length, 2);

  console.log('  ✓ PASS: Scheduled collection RBAC, piaster accuracy, cashbox isolation, receipt linkage, and audit log verified');
  console.log('\n✅ ALL masterImplementationTests PASSED\n');
} finally {
  await pgPool.end();
  fs.rmSync(tempDir, { recursive: true, force: true });
}
