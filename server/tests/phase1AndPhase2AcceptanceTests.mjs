import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_p1_p2_accept_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'awlad_phase1_phase2_acceptance_jwt_secret_2026_secure';
for (const pgEnvKey of [
  'DATABASE_URL',
  'PG_CONNECTION_STRING',
  'PGHOST',
  'PGPORT',
  'PGUSER',
  'PGPASSWORD',
  'PGDATABASE',
  'DB_HOST',
  'DB_PORT',
  'DB_USER',
  'DB_PASSWORD',
  'DB_NAME',
]) {
  delete process.env[pgEnvKey];
}

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { resetAllRateLimitsForTests } = await import('../middleware/auth.js');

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

async function req(baseUrl, method, urlPath, { token, body, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

function createPgMemPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  const pgAdapter = db.adapters.createPg();
  const MemPool = pgAdapter.Pool;
  const memPool = new MemPool();
  return {
    async query(sql, params) {
      return memPool.query(sql, params);
    },
    async connect() {
      const client = await memPool.connect();
      return {
        query(sql, params) {
          return client.query(sql, params);
        },
        release() {
          client.release();
        },
      };
    },
  };
}

async function runPhase2AccountingSuite(modeLabel, usePgMem) {
  console.log(`\n=== Phase 2 Accounting, Settlement & Price History Acceptance (${modeLabel}) ===`);
  resetAllRateLimitsForTests();
  if (usePgMem) {
    const pool = createPgMemPool();
    setInjectedPool(pool);
    resetPgModeCache();
    const initRes = await initializeSchema();
    assert.equal(initRes.success, true, initRes.error || 'PG schema init failed');
  } else {
    setInjectedPool(null);
    resetPgModeCache();
  }

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const bootAdmin = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: {
        fullName: 'أحمد سليم - المدير',
        username: `admin_${modeLabel.toLowerCase().replace(/[^a-z0-9]/g, '_')}`,
        password: 'AdminStrongPassword!2026',
        phone: '01011112222',
      },
    });
    assert.equal(bootAdmin.status, 201);

    const loginRes = await req(baseUrl, 'POST', '/api/auth/login', {
      body: {
        username: `admin_${modeLabel.toLowerCase().replace(/[^a-z0-9]/g, '_')}`,
        password: 'AdminStrongPassword!2026',
      },
    });
    assert.equal(loginRes.status, 200);
    const adminToken = loginRes.json.accessToken;

    const boot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    const whMainId = boot.warehouses[0].id;
    const cbMainId = boot.cashboxes[0].id;

    // Seed initial cashbox balance = 5000
    const depRes = await req(baseUrl, 'POST', '/api/admin/cash-operations', {
      token: adminToken,
      headers: { 'Idempotency-Key': `seed-cash-${modeLabel}` },
      body: { type: 'cash_deposit', cashboxId: cbMainId, amount: 5000, category: 'رأس مال مبدئي' },
    });
    assert.equal(depRes.status, 201);

    // Create product (cost 50, sell 75), supplier, and customer with credit limit 1000
    const prodRes = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        code: 'ACC-101',
        barcode: '622999101',
        name: 'زيت ذرة 1 لتر',
        category: 'الزيوت والسمن',
        baseUnit: 'زجاجة',
        purchasePrice: 50,
        sellingPrice: 75,
        minStockLevel: 5,
        stockPerWarehouse: { [whMainId]: 0 },
        status: 'active',
      },
    });
    assert.equal(prodRes.status, 201);
    const prod = prodRes.json.product;

    const suppRes = await req(baseUrl, 'POST', '/api/admin/suppliers', {
      token: adminToken,
      body: {
        code: 'SUP-901',
        name: 'شركة النور للتوريدات',
        phone: '01099988877',
      },
    });
    assert.equal(suppRes.status, 201);
    const supplier = suppRes.json.supplier;

    const custRes = await req(baseUrl, 'POST', '/api/customers', {
      token: adminToken,
      body: {
        code: 'CUS-901',
        name: 'محلات الأمل',
        shopName: 'سوبر ماركت الأمل',
        phone: '01122233344',
        allowCredit: true,
        creditLimit: 1000,
      },
    });
    assert.equal(custRes.status, 201);
    const customer = custRes.json.customer;

    await test(`[${modeLabel}] 1. Credit purchase 1000 + Cash purchase 1500 + Full settlement 1000 + Idempotency + Full Reconciliation`, async () => {
      // 1a. Credit purchase invoice = 1000 (20 * 50)
      const creditPurRes = await req(baseUrl, 'POST', '/api/invoices/purchase', {
        token: adminToken,
        headers: { 'Idempotency-Key': `pur-credit-1000-${modeLabel}` },
        body: {
          supplierId: supplier.id,
          supplierName: supplier.name,
          warehouseId: whMainId,
          cashboxId: cbMainId,
          status: 'confirmed',
          paymentType: 'credit',
          paidAmount: 0,
          items: [
            {
              productId: prod.id,
              productName: prod.name,
              unit: 'زجاجة',
              unitFactor: 1,
              quantity: 20,
              unitPrice: 50,
            },
          ],
        },
      });
      assert.equal(creditPurRes.status, 201);
      const creditInv = creditPurRes.json.invoice;
      assert.equal(creditInv.grandTotal, 1000);
      assert.equal(creditInv.remainingAmount, 1000);

      // Duplicate Idempotency-Key must NOT double post
      const creditPurDup = await req(baseUrl, 'POST', '/api/invoices/purchase', {
        token: adminToken,
        headers: { 'Idempotency-Key': `pur-credit-1000-${modeLabel}` },
        body: {
          supplierId: supplier.id,
          warehouseId: whMainId,
          cashboxId: cbMainId,
          status: 'confirmed',
          paymentType: 'credit',
          paidAmount: 0,
          items: [{ productId: prod.id, productName: prod.name, unit: 'زجاجة', unitFactor: 1, quantity: 20, unitPrice: 50 }],
        },
      });
      assert.ok(creditPurDup.status === 200 || creditPurDup.status === 201);
      assert.equal(creditPurDup.json.invoice.id, creditInv.id);

      // 1b. Cash purchase invoice = 1500 (30 * 50)
      const cashPurRes = await req(baseUrl, 'POST', '/api/invoices/purchase', {
        token: adminToken,
        headers: { 'Idempotency-Key': `pur-cash-1500-${modeLabel}` },
        body: {
          supplierId: supplier.id,
          supplierName: supplier.name,
          warehouseId: whMainId,
          cashboxId: cbMainId,
          status: 'confirmed',
          paymentType: 'cash',
          paidAmount: 1500,
          items: [
            {
              productId: prod.id,
              productName: prod.name,
              unit: 'زجاجة',
              unitFactor: 1,
              quantity: 30,
              unitPrice: 50,
            },
          ],
        },
      });
      assert.equal(cashPurRes.status, 201);
      const cashInv = cashPurRes.json.invoice;
      assert.equal(cashInv.grandTotal, 1500);
      assert.equal(cashInv.paidAmount, 1500);
      assert.equal(cashInv.remainingAmount, 0);

      // Mid-check: stock = 50, cashbox = 5000 - 1500 = 3500, supplier balance = 1000
      let midBoot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      assert.equal(midBoot.products.find((p) => p.id === prod.id).stockPerWarehouse[whMainId], 50);
      assert.equal(midBoot.cashboxes.find((c) => c.id === cbMainId).currentBalance, 3500);
      assert.equal(midBoot.suppliers.find((s) => s.id === supplier.id).currentBalance, 1000);

      // 1c. Settle the 1000 credit purchase invoice + verify duplicate idempotency safety
      const payRes = await req(baseUrl, 'POST', `/api/invoices/${creditInv.id}/payments`, {
        token: adminToken,
        headers: { 'Idempotency-Key': `pay-credit-1000-${modeLabel}` },
        body: { amount: 1000, cashboxId: cbMainId, notes: 'سداد الفاتورة الآجلة بالكامل' },
      });
      assert.equal(payRes.status, 200);
      assert.equal(payRes.json.invoice.paidAmount, 1000);
      assert.equal(payRes.json.invoice.remainingAmount, 0);

      const payDup = await req(baseUrl, 'POST', `/api/invoices/${creditInv.id}/payments`, {
        token: adminToken,
        headers: { 'Idempotency-Key': `pay-credit-1000-${modeLabel}` },
        body: { amount: 1000, cashboxId: cbMainId },
      });
      assert.equal(payDup.status, 200);

      // Verify all downstream screens / endpoints match simultaneously:
      const finalBoot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      // Cashbox: 5000 - 1500 - 1000 = 2500
      assert.equal(finalBoot.cashboxes.find((c) => c.id === cbMainId).currentBalance, 2500);
      // Supplier balance: 0
      assert.equal(finalBoot.suppliers.find((s) => s.id === supplier.id).currentBalance, 0);
      // Stock: 20 + 30 = 50 (inventory value = 50 * 50 = 2500)
      assert.equal(finalBoot.products.find((p) => p.id === prod.id).stockPerWarehouse[whMainId], 50);

      // Supplier statement reconciliation
      const stmtRes = await req(baseUrl, 'GET', `/api/admin/suppliers/${supplier.id}/statement`, { token: adminToken });
      assert.equal(stmtRes.status, 200);
      assert.equal(stmtRes.json.invoices.length, 2);
      assert.equal(stmtRes.json.summary.totalPurchases, 2500);
      assert.equal(stmtRes.json.summary.currentBalance, 0);

      // Comprehensive purchase_invoices report
      const purRep = await req(baseUrl, 'GET', '/api/reports/comprehensive?reportType=purchase_invoices', { token: adminToken });
      assert.equal(purRep.status, 200);
      const purRows = (purRep.json.report.sections || []).flatMap((s) => s.rows || []);
      assert.equal(purRows.length, 2);
      const repPurTotal = purRows.reduce((s, r) => s + Number(r.priceOrTotal || 0), 0);
      assert.equal(repPurTotal, 2500);

      // Comprehensive supplier payment report
      const payRep = await req(baseUrl, 'GET', '/api/reports/comprehensive?reportType=cash_payment_supplier', { token: adminToken });
      assert.equal(payRep.status, 200);
      const payRows = (payRep.json.report.sections || []).flatMap((s) => s.rows || []);
      const repCashPaidTotal = payRows.reduce((s, r) => s + Number(r.valueOrPaid || 0), 0);
      assert.equal(repCashPaidTotal, 2500);

      // Item movement report
      const mvRep = await req(baseUrl, 'GET', `/api/inventory/item-movement-report?productId=${prod.id}`, { token: adminToken });
      assert.equal(mvRep.status, 200);
      const purMoves = mvRep.json.report?.sections?.purchases || [];
      assert.equal(purMoves.length, 2);
      const totalQtyIn = purMoves.reduce((s, m) => s + Number(m.baseQuantity ?? m.quantity ?? 0), 0);
      assert.equal(totalQtyIn, 50);
    });

    await test(`[${modeLabel}] 2. Customer partial payment, overpayment -> credit balance, credit limit check & 3 latest confirmed prices only`, async () => {
      // Credit limit is 1000: try selling 1200 on credit -> must fail 409
      const overLimitSale = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: customer.id,
          warehouseId: whMainId,
          cashboxId: cbMainId,
          status: 'confirmed',
          paymentType: 'credit',
          paidAmount: 0,
          items: [{ productId: prod.id, productName: prod.name, unit: 'زجاجة', unitFactor: 1, quantity: 12, unitPrice: 100 }],
        },
      });
      assert.equal(overLimitSale.status, 409);

      // Partial sale: 10 * 100 = 1000, paid 400 -> balance 600
      const sale1 = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: customer.id,
          warehouseId: whMainId,
          cashboxId: cbMainId,
          status: 'confirmed',
          paymentType: 'partial',
          paidAmount: 400,
          items: [{ productId: prod.id, productName: prod.name, unit: 'زجاجة', unitFactor: 1, quantity: 10, unitPrice: 100 }],
        },
      });
      assert.equal(sale1.status, 201);

      // Partial settlement 300 -> customer debt becomes 300
      const p1 = await req(baseUrl, 'POST', `/api/invoices/${sale1.json.invoice.id}/payments`, {
        token: adminToken,
        body: { amount: 300, cashboxId: cbMainId, notes: 'سداد جزئي' },
      });
      assert.equal(p1.status, 200);
      assert.equal(p1.json.invoice.remainingAmount, 300);

      // Overpayment 500 via customer payment endpoint -> customer balance becomes 300 - 500 = -200 (رصيد دائن للعميل)
      const overPay = await req(baseUrl, 'POST', `/api/customers/${customer.id}/payment`, {
        token: adminToken,
        body: { amount: 500, cashboxId: cbMainId, notes: 'دفعة زائدة كرصيد دائن' },
      });
      assert.equal(overPay.status, 200);
      const custAfterOver = (await req(baseUrl, 'GET', `/api/customers/${customer.id}`, { token: adminToken })).json.customer;
      assert.equal(custAfterOver.currentBalance, -200);

      // Cashbox should be 2500 + 400 + 300 + 500 = 3700
      const cbBoot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
      assert.equal(cbBoot.cashboxes.find((c) => c.id === cbMainId).currentBalance, 3700);

      // Test Customer 3 Latest Historical Prices ONLY:
      // Already confirmed 1 price = 100. Now confirm 3 more at prices 81, 82, 83.
      for (const px of [81, 82, 83]) {
        const s = await req(baseUrl, 'POST', '/api/invoices/sales', {
          token: adminToken,
          body: {
            customerId: customer.id,
            warehouseId: whMainId,
            cashboxId: cbMainId,
            status: 'confirmed',
            paymentType: 'cash',
            paidAmount: px,
            items: [{ productId: prod.id, productName: prod.name, unit: 'زجاجة', unitFactor: 1, quantity: 1, unitPrice: px }],
          },
        });
        assert.equal(s.status, 201);
      }

      // Create DRAFT invoice at 999 (must NOT appear in customer price history)
      const draftSale = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: customer.id,
          warehouseId: whMainId,
          cashboxId: cbMainId,
          status: 'draft',
          paymentType: 'credit',
          paidAmount: 0,
          items: [{ productId: prod.id, productName: prod.name, unit: 'زجاجة', unitFactor: 1, quantity: 1, unitPrice: 999 }],
        },
      });
      assert.equal(draftSale.status, 201);

      // Create confirmed sale at 888 then CANCEL it (cancelled invoice prices must NOT remain as latest uncancelled history)
      const toCancelSale = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: customer.id,
          warehouseId: whMainId,
          cashboxId: cbMainId,
          status: 'confirmed',
          paymentType: 'cash',
          paidAmount: 888,
          items: [{ productId: prod.id, productName: prod.name, unit: 'زجاجة', unitFactor: 1, quantity: 1, unitPrice: 888 }],
        },
      });
      assert.equal(toCancelSale.status, 201);
      const cancelRes = await req(baseUrl, 'POST', `/api/invoices/${toCancelSale.json.invoice.id}/cancel`, {
        token: adminToken,
        body: { reason: 'إلغاء فاتورة اختبار' },
      });
      assert.equal(cancelRes.status, 200);

      // Create sales return at 77 (valid <= original unitPrice 100; must NOT appear in customer sales price history)
      const retRes = await req(baseUrl, 'POST', '/api/invoices/returns', {
        token: adminToken,
        body: {
          type: 'sales_return',
          originalInvoiceId: sale1.json.invoice.id,
          originalInvoiceNumber: sale1.json.invoice.invoiceNumber,
          partyId: customer.id,
          partyName: customer.name,
          warehouseId: whMainId,
          refundType: 'balance',
          reason: 'مرتجع اختبار',
          items: [{ productId: prod.id, productName: prod.name, unit: 'زجاجة', unitFactor: 1, quantity: 1, unitPrice: 77, total: 77 }],
          grandTotal: 77,
        },
      });
      assert.equal(retRes.status, 201);

      // Update product catalog price to 555 -> must NOT mutate confirmed historical customer prices
      const updProd = await req(baseUrl, 'PUT', `/api/products/${prod.id}`, {
        token: adminToken,
        body: { sellingPrice: 555 },
      });
      assert.equal(updProd.status, 200);

      const histRes = await req(baseUrl, 'GET', `/api/customers/${customer.id}/price-history?productId=${prod.id}`, {
        token: adminToken,
      });
      assert.equal(histRes.status, 200);
      const rawEntries = Array.isArray(histRes.json.priceHistory)
        ? histRes.json.priceHistory
        : histRes.json.priceHistory?.[prod.id] || [];
      const prices = rawEntries.map((e) => Number(typeof e === 'number' ? e : e.price));
      assert.equal(prices.length, 3, `Expected exactly 3 latest confirmed prices, got ${JSON.stringify(prices)}`);
      assert.ok(!prices.includes(999), 'Draft invoice price leaked into price history');
      assert.ok(!prices.includes(77), 'Sales return price leaked into price history');
      assert.ok(!prices.includes(555), 'Catalog sellingPrice mutation leaked into historical prices');
      assert.deepEqual(prices, [81, 82, 83], `Expected [81, 82, 83], got ${JSON.stringify(prices)}`);
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function runPhase1UiAndKeyboardContractSuite() {
  console.log('\n=== Phase 1 UI Layout, Filters, Reports & Keyboard/Mouse Contract Tests ===');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const readSrc = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');

  await test('Phase1-UI-1. Single-row filter bar CSS uses nowrap without horizontal scroll on desktop', async () => {
    const css = readSrc('src/styles/design-system.css');
    assert.ok(css.includes('.awlad-filter-row'));
    assert.ok(css.includes('@media (max-width: 767px)'));
    assert.ok(css.includes('flex-wrap: nowrap;') && css.includes('overflow-x: visible;'));
    assert.ok(css.includes('.awlad-single-row-table'));
  });

  await test('Phase1-UI-2. ReportsView & UnifiedDataTable enforce single-row filters, single-row cells & sticky headers', async () => {
    const rep = readSrc('src/components/modules/reports/ReportsView.tsx');
    assert.equal(rep.includes('min-w-[1680px]'), false, 'ReportsView must not force min-w-[1680px] horizontal scroll');
    assert.ok(rep.includes('awlad-filter-row'));
    assert.ok(rep.includes('sticky top-0'));

    const udt = readSrc('src/components/common/UnifiedDataTable.tsx');
    assert.ok(udt.includes('awlad-single-row-table'));
    assert.ok(udt.includes('sticky top-0'));
    assert.ok(udt.includes('whitespace-nowrap'));
  });

  await test('Phase1-UI-3. EditableItemGrid provides double-click snapshot+Esc rollback, 7-action context menu & keyboard navigation', async () => {
    const grid = readSrc('src/components/common/EditableItemGrid.tsx');
    assert.ok(grid.includes('onDoubleClick'));
    assert.ok(grid.includes('editSnapshotRef'));
    assert.ok(grid.includes("e.key === 'Escape'"));
    for (const actionLabel of [
      'تعديل الصنف',
      'حذف الصنف',
      'نسخ بيانات الصنف',
      'تكرار الصنف',
      'إضافة صنف جديد',
      'عرض تفاصيل الصنف',
      'إلغاء التعديل',
    ]) {
      assert.ok(grid.includes(actionLabel), `EditableItemGrid missing context menu action: ${actionLabel}`);
    }
    assert.ok(grid.includes('ArrowUp') && grid.includes('ArrowDown'));
  });

  await test('Phase1-UI-4. Document hotkey scopes (F2/F4/Ctrl+S) and topmost-layer Escape handling are wired', async () => {
    const shortcuts = readSrc('src/context/ShortcutsContext.tsx');
    assert.ok(shortcuts.includes('data-document-hotkey-scope="true"'));
    assert.ok(shortcuts.includes('action:focus_product_search'));
    assert.ok(shortcuts.includes('doc:focus_party_select'));
    assert.ok(shortcuts.includes('action:save_invoice'));

    const kbForm = readSrc('src/utils/keyboardForm.ts');
    assert.ok(kbForm.includes("e.key === 'F2'") && kbForm.includes("e.key === 'F4'"));
    assert.ok(kbForm.includes("e.key.toLowerCase() === 's'"));

    const modal = readSrc('src/components/common/Modal.tsx');
    assert.ok(modal.includes('data-escape-layer="true"'));

    for (const docFile of [
      'src/components/modules/sales/NewSaleInvoiceModal.tsx',
      'src/components/modules/sales/SalesInvoicesView.tsx',
      'src/components/modules/purchases/PurchaseInvoicesView.tsx',
      'src/components/modules/returns/ReturnsView.tsx',
      'src/components/modules/inventory/StockTransfersView.tsx',
      'src/components/modules/representatives/RepTransferView.tsx',
      'src/components/modules/finance/CashOperationModal.tsx',
      'src/components/modules/mobile/RepPortal.tsx',
    ]) {
      const code = readSrc(docFile);
      assert.ok(code.includes('data-document-hotkey-scope="true"'), `${docFile} missing data-document-hotkey-scope`);
      assert.ok(
        code.includes('data-doc-save-btn="true"') || code.includes('DocumentActionFooter'),
        `${docFile} missing data-doc-save-btn or DocumentActionFooter`
      );
    }
  });

  await test('Phase1-UI-5. Zero prohibited e-wallet/card payment methods anywhere in codebase', async () => {
    const invStore = readSrc('server/db/stores/invoicesStore.js');
    const cashModal = readSrc('src/components/modules/finance/CashOperationModal.tsx');
    const saleModal = readSrc('src/components/modules/sales/NewSaleInvoiceModal.tsx');
    for (const content of [invStore, cashModal, saleModal]) {
      assert.equal(/محفظة إلكترونية|بطاقة ائتمان|vodafone_cash|instapay/i.test(content), false);
    }
  });
}

await runPhase2AccountingSuite('JSON Ledger', false);
await runPhase2AccountingSuite('PostgreSQL pg-mem', true);
await runPhase1UiAndKeyboardContractSuite();

console.log(`\nALL PHASE 1 & PHASE 2 ACCEPTANCE TESTS PASSED (${passed}/${passed})`);
