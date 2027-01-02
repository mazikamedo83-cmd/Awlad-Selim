import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { newDb } from 'pg-mem';
import { formatCustomerPriceHistoryForDisplay } from '../../src/utils/customerPriceHistory.ts';
import { getCustomerSimplifiedOrderStatus } from '../../src/utils/orderCustomerStatus.ts';
import { EGYPT_GOVERNORATES } from '../../src/utils/egyptLocations.ts';
import { PERMISSION_SECTIONS, resolveEffectiveGranularPermission } from '../../src/utils/permissions.ts';
import type { Product } from '../../src/types/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..', '..');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_upgrade_verify_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'tejarty_upgrade_verify_jwt_secret_2026_x9';
for (const k of [
  'DATABASE_URL', 'PG_CONNECTION_STRING', 'PGHOST', 'PGPORT', 'PGUSER',
  'PGPASSWORD', 'PGDATABASE', 'DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME',
]) {
  delete process.env[k];
}

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { resetAllRateLimitsForTests } = await import('../middleware/auth.js');

function createPgMemPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  const pgAdapter = db.adapters.createPg();
  const memPool = new pgAdapter.Pool();
  return {
    async query(sql: string, params?: any[]) { return memPool.query(sql, params); },
    async connect() {
      const client = await memPool.connect();
      return {
        query(sql: string, params?: any[]) { return client.query(sql, params); },
        release() { return client.release(); },
      };
    },
    async end() { return memPool.end(); },
  };
}

async function req(
  baseUrl: string,
  method: string,
  urlPath: string,
  opts: { token?: string; body?: any; headers?: Record<string, string> } = {}
) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.headers || {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

async function startServer() {
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as any;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

let totalPassed = 0;

async function runCheck(label: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    totalPassed++;
    console.log(`  [PASS] ${label}`);
  } catch (err) {
    console.error(`  [FAIL] ${label}`);
    console.error(err);
    throw err;
  }
}

async function runBackendSuite(modeLabel: string, usePg: boolean) {
  console.log(`\n--- Backend Upgrade Verification Suite [${modeLabel}] ---`);
  resetAllRateLimitsForTests();
  let pool: any = null;
  if (usePg) {
    pool = createPgMemPool();
    setInjectedPool(pool);
    resetPgModeCache();
    await initializeSchema(pool, { skipPreMigrationBackup: true });
  } else {
    setInjectedPool(null);
    resetPgModeCache();
  }

  const { server, baseUrl } = await startServer();
  try {
    let adminToken = '';
    let adminUserId = '';

    await runCheck(`[${modeLabel}] 1. Bootstrap admin & verify Egypt locations endpoint`, async () => {
      const boot = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
        body: {
          username: 'tejarty_admin',
          password: 'AdminPassword#2026',
          fullName: 'مدير النظام',
        },
      });
      assert.equal(boot.status, 201, `bootstrap status: ${JSON.stringify(boot.json)}`);
      adminUserId = boot.json.user.id;
      const adminLogin = await req(baseUrl, 'POST', '/api/auth/login', {
        body: {
          username: 'tejarty_admin',
          password: 'AdminPassword#2026',
        },
      });
      assert.equal(adminLogin.status, 200, `admin login status: ${JSON.stringify(adminLogin.json)}`);
      adminToken = adminLogin.json.accessToken;
      assert.ok(adminToken);

      const minOrdSetup = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
        token: adminToken,
        body: { defaultMinOrderAmount: 0 },
      });
      assert.equal(minOrdSetup.status, 200);

      const locs = await req(baseUrl, 'GET', '/api/auth/egypt-locations');
      assert.equal(locs.status, 200);
      assert.ok(Array.isArray(locs.json.governorates));
      assert.equal(locs.json.governorates.length, 27);
      assert.equal(EGYPT_GOVERNORATES.length, 27);
    });

    let routeWadiId = '';
    let routeZeraaId = '';
    let routeFaroukId = '';
    let rep1Id = '';
    let rep2Id = '';
    let rep1Token = '';
    let rep2Token = '';

    await runCheck(`[${modeLabel}] 2. Create sales routes (وادي النيل, الزراعة, شارع فاروق) & assign reps`, async () => {
      // Create two reps with users
      const rep1User = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          username: 'rep_wadi',
          password: 'RepPassword#2026',
          fullName: 'مندوب وادي النيل',
          role: 'representative',
          permissions: {
            canView: true,
            canAdd: true,
            canEdit: false,
            canDelete: false,
            canManageSales: true,
            canManageAccounts: false,
          },
        },
      });
      assert.equal(rep1User.status, 201, JSON.stringify(rep1User.json));
      const rep2User = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          username: 'rep_zeraa',
          password: 'RepPassword#2026',
          fullName: 'مندوب الزراعة',
          role: 'representative',
          permissions: {
            canView: true,
            canAdd: true,
            canEdit: false,
            canDelete: false,
            canManageSales: true,
            canManageAccounts: false,
          },
        },
      });
      assert.equal(rep2User.status, 201, JSON.stringify(rep2User.json));

      const r1 = await req(baseUrl, 'POST', '/api/admin/representatives', {
        token: adminToken,
        body: {
          name: 'مندوب وادي النيل',
          phone: '01011112221',
          userId: rep1User.json.user.id,
        },
      });
      assert.equal(r1.status, 201, JSON.stringify(r1.json));
      rep1Id = r1.json.representative.id;

      const r2 = await req(baseUrl, 'POST', '/api/admin/representatives', {
        token: adminToken,
        body: {
          name: 'مندوب الزراعة',
          phone: '01011112222',
          userId: rep2User.json.user.id,
        },
      });
      assert.equal(r2.status, 201, JSON.stringify(r2.json));
      rep2Id = r2.json.representative.id;

      const rt1 = await req(baseUrl, 'POST', '/api/sales-routes', {
        token: adminToken,
        body: { name: 'وادي النيل', visibleOnRegistration: true, status: 'active' },
      });
      assert.equal(rt1.status, 201, JSON.stringify(rt1.json));
      routeWadiId = rt1.json.route.id;

      const rt2 = await req(baseUrl, 'POST', '/api/sales-routes', {
        token: adminToken,
        body: { name: 'الزراعة', visibleOnRegistration: true, status: 'active' },
      });
      assert.equal(rt2.status, 201, JSON.stringify(rt2.json));
      routeZeraaId = rt2.json.route.id;

      const rt3 = await req(baseUrl, 'POST', '/api/sales-routes', {
        token: adminToken,
        body: { name: 'شارع فاروق', visibleOnRegistration: false, status: 'active' },
      });
      assert.equal(rt3.status, 201, JSON.stringify(rt3.json));
      routeFaroukId = rt3.json.route.id;

      // Public routes must only expose active + visibleOnRegistration
      const pub = await req(baseUrl, 'GET', '/api/sales-routes/public');
      assert.equal(pub.status, 200);
      const pubIds = pub.json.routes.map((x: any) => x.id);
      assert.ok(pubIds.includes(routeWadiId));
      assert.ok(pubIds.includes(routeZeraaId));
      assert.ok(!pubIds.includes(routeFaroukId), 'Hidden route must not be returned publicly');

      // Assign reps to routes
      const a1 = await req(baseUrl, 'POST', `/api/sales-routes/${routeWadiId}/assign-rep`, {
        token: adminToken,
        body: { representativeId: rep1Id },
      });
      assert.equal(a1.status, 200, JSON.stringify(a1.json));
      const a2 = await req(baseUrl, 'POST', `/api/sales-routes/${routeZeraaId}/assign-rep`, {
        token: adminToken,
        body: { representativeId: rep2Id },
      });
      assert.equal(a2.status, 200, JSON.stringify(a2.json));

      const loginRep1 = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'rep_wadi', password: 'RepPassword#2026' },
      });
      assert.equal(loginRep1.status, 200, JSON.stringify(loginRep1.json));
      rep1Token = loginRep1.json.accessToken;

      const loginRep2 = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'rep_zeraa', password: 'RepPassword#2026' },
      });
      assert.equal(loginRep2.status, 200, JSON.stringify(loginRep2.json));
      rep2Token = loginRep2.json.accessToken;
    });

    let custWadiId = '';
    let custZeraaId = '';
    let custWadiToken = '';

    await runCheck(`[${modeLabel}] 3. Customer self-registration starts pending_activation (no tokens), blocked login until admin approval`, async () => {
      const reg1 = await req(baseUrl, 'POST', '/api/auth/register', {
        body: {
          role: 'customer',
          username: 'cust_wadi_1',
          password: 'CustPassword#2026',
          fullName: 'محل وادي النيل 1',
          phone: '01200001111',
          governorate: 'الشرقية',
          city: 'الزقازيق',
          address: 'شارع وادي النيل',
          proposedRouteId: routeWadiId,
          nationalId: '29501011300123',
        },
      });
      assert.equal(reg1.status, 201, JSON.stringify(reg1.json));
      assert.equal(reg1.json.pendingActivation, true);
      assert.equal(Boolean(reg1.json.accessToken), false, 'Pending customer must NOT receive accessToken');
      assert.equal(Boolean(reg1.json.refreshToken), false, 'Pending customer must NOT receive refreshToken');
      assert.ok(String(reg1.json.message || '').includes('تفعيل حسابك'));
      custWadiId = reg1.json.customerProfile.id;

      // Attempting login before approval must fail with 403 ACCOUNT_PENDING_ACTIVATION
      const blockedLogin = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'cust_wadi_1', password: 'CustPassword#2026' },
      });
      assert.equal(blockedLogin.status, 403, JSON.stringify(blockedLogin.json));
      assert.equal(blockedLogin.json.code, 'ACCOUNT_PENDING_ACTIVATION');

      // Admin activates customer
      const activate = await req(baseUrl, 'POST', `/api/customers/${custWadiId}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'active', minOrderAmount: 100, salesRouteId: routeWadiId, activationNotes: 'تمت الموافقة' },
      });
      assert.equal(activate.status, 200, JSON.stringify(activate.json));
      assert.equal(activate.json.customer.accountStatus, 'active');

      // Now login succeeds
      const okLogin = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'cust_wadi_1', password: 'CustPassword#2026' },
      });
      assert.equal(okLogin.status, 200, JSON.stringify(okLogin.json));
      custWadiToken = okLogin.json.accessToken;
      assert.ok(custWadiToken);

      // Register & activate customer 2 on Zeraa route
      const c2 = await req(baseUrl, 'POST', '/api/customers', {
        token: adminToken,
        body: {
          name: 'محل الزراعة 2',
          phone: '01200002222',
          address: 'شارع الزراعة',
          openingBalance: 20000,
          salesRouteId: routeZeraaId,
          accountStatus: 'active',
        },
      });
      assert.equal(c2.status, 201, JSON.stringify(c2.json));
      custZeraaId = c2.json.customer.id;
    });

    let whId = '';
    let cashboxId = '';
    let prodBothId = '';
    let prodWholesaleOnlyId = '';
    let prodRetailOnlyId = '';

    await runCheck(`[${modeLabel}] 4. Unified products, channel visibility & independent wholesale/retail pricing`, async () => {
      const wCreate = await req(baseUrl, 'POST', '/api/inventory/warehouses', {
        token: adminToken,
        body: { name: 'المخزن الرئيسي', location: 'القاهرة' },
      });
      assert.equal(wCreate.status, 201, JSON.stringify(wCreate.json));
      whId = wCreate.json.warehouse.id;

      const cCreate = await req(baseUrl, 'POST', '/api/admin/cashboxes', {
        token: adminToken,
        body: { name: 'الخزينة الرئيسية', balance: 0 },
      });
      assert.equal(cCreate.status, 201, JSON.stringify(cCreate.json));
      cashboxId = cCreate.json.cashbox.id;

      const pBoth = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          name: 'صنف موحد جملة وتجزئة',
          category: 'عام',
          baseUnit: 'قطعة',
          purchasePrice: 70,
          sellingPrice: 120,
          wholesaleSellingPrice: 100,
          retailSellingPrice: 120,
          showInWholesale: true,
          showInRetail: true,
          stockPerWarehouse: { [whId]: 50 },
        },
      });
      assert.equal(pBoth.status, 201, JSON.stringify(pBoth.json));
      prodBothId = pBoth.json.product.id;

      // Update wholesale price ONLY -> retail must stay 120
      const pUpd = await req(baseUrl, 'PUT', `/api/products/${prodBothId}`, {
        token: adminToken,
        body: { wholesaleSellingPrice: 105 },
      });
      assert.equal(pUpd.status, 200, JSON.stringify(pUpd.json));
      assert.equal(Number(pUpd.json.product.wholesaleSellingPrice), 105);
      assert.equal(Number(pUpd.json.product.retailSellingPrice), 120);

      const pWh = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          name: 'صنف جملة فقط',
          category: 'عام',
          baseUnit: 'كرتونة',
          purchasePrice: 150,
          sellingPrice: 200,
          wholesaleSellingPrice: 200,
          retailSellingPrice: 230,
          showInWholesale: true,
          showInRetail: false,
          stockPerWarehouse: { [whId]: 20 },
        },
      });
      assert.equal(pWh.status, 201, JSON.stringify(pWh.json));
      prodWholesaleOnlyId = pWh.json.product.id;

      const pRt = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          name: 'صنف تجزئة فقط',
          category: 'عام',
          baseUnit: 'قطعة',
          purchasePrice: 30,
          sellingPrice: 50,
          wholesaleSellingPrice: 45,
          retailSellingPrice: 50,
          showInWholesale: false,
          showInRetail: true,
          stockPerWarehouse: { [whId]: 30 },
        },
      });
      assert.equal(pRt.status, 201, JSON.stringify(pRt.json));
      prodRetailOnlyId = pRt.json.product.id;

      // Customer default saleChannel is wholesale -> should NOT see retail-only item
      const custProds = await req(baseUrl, 'GET', '/api/products', { token: custWadiToken });
      assert.equal(custProds.status, 200);
      const custProdIds = custProds.json.products.map((x: any) => x.id);
      assert.ok(custProdIds.includes(prodBothId));
      assert.ok(custProdIds.includes(prodWholesaleOnlyId));
      assert.ok(!custProdIds.includes(prodRetailOnlyId), 'Wholesale customer must not see retail-only product');
    });

    await runCheck(`[${modeLabel}] 5. Strict cross-route rep isolation + route history on transfer`, async () => {
      // Rep 1 (Wadi) CAN view Customer Wadi
      const okGet = await req(baseUrl, 'GET', `/api/customers/${custWadiId}`, { token: rep1Token });
      assert.equal(okGet.status, 200, JSON.stringify(okGet.json));

      // Rep 1 CANNOT view Customer Zeraa (403)
      const denyGet = await req(baseUrl, 'GET', `/api/customers/${custZeraaId}`, { token: rep1Token });
      assert.equal(denyGet.status, 403, `Expected 403 for cross-route customer GET, got ${denyGet.status}`);

      // Rep 1 CANNOT view Customer Zeraa price history (403)
      const denyPrices = await req(baseUrl, 'GET', `/api/customers/${custZeraaId}/price-history`, { token: rep1Token });
      assert.equal(denyPrices.status, 403);

      // Rep 1 CANNOT create sales invoice for Customer Zeraa (403)
      const denyInv = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: rep1Token,
        body: {
          customerId: custZeraaId,
          warehouseId: whId,
          cashboxId,
          paymentType: 'credit',
          items: [{ productId: prodBothId, quantity: 1, unit: 'قطعة', unitFactor: 1, unitPrice: 105 }],
        },
      });
      assert.equal(denyInv.status, 403, `Expected 403 for cross-route invoice POST, got ${denyInv.status}: ${JSON.stringify(denyInv.json)}`);

      // Rep 1 bootstrap & sync/pull must ONLY include Wadi route customers (NOT Zeraa)
      const rep1Boot = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: rep1Token });
      assert.equal(rep1Boot.status, 200);
      const bootCustIds = (rep1Boot.json.data?.customers || rep1Boot.json.customers || []).map((c: any) => c.id);
      assert.ok(bootCustIds.includes(custWadiId), 'Rep 1 bootstrap must include own-route customer');
      assert.ok(!bootCustIds.includes(custZeraaId), 'Rep 1 bootstrap must NOT leak cross-route customer');

      const rep1Pull = await req(baseUrl, 'GET', '/api/sync/pull', { token: rep1Token });
      assert.equal(rep1Pull.status, 200);
      const pullCustIds = (rep1Pull.json.data?.customers || rep1Pull.json.snapshot?.customers || rep1Pull.json.customers || []).map((c: any) => c.id);
      assert.ok(pullCustIds.includes(custWadiId), 'Rep 1 sync/pull must include own-route customer');
      assert.ok(!pullCustIds.includes(custZeraaId), 'Rep 1 sync/pull must NOT leak cross-route customer');

      // Rep 1 CANNOT edit cross-route customer (403), create order (403), or query customer report (403)
      const denyPut = await req(baseUrl, 'PUT', `/api/customers/${custZeraaId}`, {
        token: rep1Token,
        body: { name: 'تعديل غير مصرح' },
      });
      assert.equal(denyPut.status, 403, `Expected 403 for cross-route customer PUT, got ${denyPut.status}`);

      const denyOrd = await req(baseUrl, 'POST', '/api/orders', {
        token: rep1Token,
        body: {
          customerId: custZeraaId,
          items: [{ productId: prodBothId, productName: 'صنف', quantity: 1, unit: 'قطعة', unitFactor: 1, estimatedUnitPrice: 105 }],
        },
      });
      assert.equal(denyOrd.status, 403, `Expected 403 for cross-route order POST, got ${denyOrd.status}`);

      // Rep 1 GET /api/orders with active routes must return 200 (Set vs Array regression check)
      const rep1Orders = await req(baseUrl, 'GET', '/api/orders', { token: rep1Token });
      assert.equal(rep1Orders.status, 200, `Expected 200 for Rep 1 GET /api/orders, got ${rep1Orders.status}`);

      const denyRpt = await req(baseUrl, 'GET', `/api/reports/rep-summary?customerId=${custZeraaId}`, {
        token: rep1Token,
      });
      assert.equal(denyRpt.status, 403, `Expected 403 for cross-route rep-summary report, got ${denyRpt.status}`);

      // Rep 1 offline sync/push for cross-route customer payment & invoice must fail cleanly
      const denyPush = await req(baseUrl, 'POST', '/api/sync/push', {
        token: rep1Token,
        body: {
          deviceId: `rep1-dev-${modeLabel}`,
          operations: [
            {
              operationId: `op-xroute-pay-${modeLabel}`,
              operationType: 'record_customer_payment',
              entityId: custZeraaId,
              payload: { customerId: custZeraaId, amount: 100, paymentMethod: 'cash' },
            },
          ],
        },
      });
      assert.equal(denyPush.status, 200);
      const pushRes0 = (denyPush.json.results || [])[0];
      assert.ok(pushRes0 && pushRes0.status !== 'applied' && pushRes0.status !== 'synced', `Expected rejected sync op for cross-route payment, got ${JSON.stringify(pushRes0)}`);

      // Transfer Customer Zeraa to Farouk route -> log history
      const tr = await req(baseUrl, 'POST', `/api/sales-routes/customers/${custZeraaId}/assign`, {
        token: adminToken,
        body: { routeId: routeFaroukId, reason: 'إعادة توزيع جغرافي' },
      });
      assert.equal(tr.status, 200, JSON.stringify(tr.json));
      assert.equal(tr.json.salesRouteId, routeFaroukId);

      const hist = await req(baseUrl, 'GET', `/api/sales-routes/customers/${custZeraaId}/history`, {
        token: adminToken,
      });
      assert.equal(hist.status, 200);
      assert.ok(hist.json.history.length >= 1);
      assert.equal(hist.json.history[0].toRouteId, routeFaroukId);

      // Rep 2 (Zeraa) now loses access to Customer Zeraa immediately
      const denyRep2 = await req(baseUrl, 'GET', `/api/customers/${custZeraaId}`, { token: rep2Token });
      assert.equal(denyRep2.status, 403);
    });

    await runCheck(`[${modeLabel}] 6. Shared stock deduction across channels & last-3-prices ascending sort`, async () => {
      // Sell 3 invoices to Customer Wadi at prices 115, 95, 108 -> verify shared stock 50 - 6 = 44
      for (const [price, qty] of [[115, 2], [95, 2], [108, 2]]) {
        const inv = await req(baseUrl, 'POST', '/api/invoices/sales', {
          token: adminToken,
          body: {
            customerId: custWadiId,
            warehouseId: whId,
            cashboxId,
            paymentType: 'credit',
            items: [{ productId: prodBothId, quantity: qty, unit: 'قطعة', unitFactor: 1, unitPrice: price }],
          },
        });
        assert.equal(inv.status, 201, JSON.stringify(inv.json));
      }

      const pCheck = await req(baseUrl, 'GET', '/api/products', { token: adminToken });
      assert.equal(pCheck.status, 200);
      const foundProd = (pCheck.json.products || []).find((p: any) => p.id === prodBothId);
      assert.ok(foundProd, 'Product must exist in GET /api/products');
      assert.equal(Number(foundProd.stockPerWarehouse[whId]), 44);

      const ph = await req(baseUrl, 'GET', `/api/customers/${custWadiId}/price-history?productId=${prodBothId}&sort=price_asc`, {
        token: adminToken,
      });
      assert.equal(ph.status, 200, JSON.stringify(ph.json));
      const ascList = ph.json.priceHistorySortedAsc?.[prodBothId] || ph.json.priceHistory?.[prodBothId] || [];
      assert.deepEqual(ascList.map((e: any) => Number(e.price)), [95, 108, 115]);
    });

    await runCheck(`[${modeLabel}] 7. Customer total-debt partial collection & idempotent replay (20000 -> 10000 -> 5000 -> 0)`, async () => {
      // custZeraa started with openingBalance 20000
      const p1 = await req(baseUrl, 'POST', `/api/customers/${custZeraaId}/payment`, {
        token: adminToken,
        headers: { 'idempotency-key': `pay-z-1-${modeLabel}` },
        body: { amount: 10000, cashboxId, paymentMethod: 'cash', notes: 'دفعة أولى' },
      });
      assert.equal(p1.status, 200, JSON.stringify(p1.json));
      assert.equal(Number(p1.json.customer.currentBalance), 10000);

      // Replay exact same idempotency key -> balance MUST stay 10000
      const p1Replay = await req(baseUrl, 'POST', `/api/customers/${custZeraaId}/payment`, {
        token: adminToken,
        headers: { 'idempotency-key': `pay-z-1-${modeLabel}` },
        body: { amount: 10000, cashboxId, paymentMethod: 'cash', notes: 'دفعة أولى' },
      });
      assert.equal(p1Replay.status, 200, JSON.stringify(p1Replay.json));
      assert.equal(Number(p1Replay.json.customer.currentBalance), 10000);

      const p2 = await req(baseUrl, 'POST', `/api/customers/${custZeraaId}/payment`, {
        token: adminToken,
        body: { amount: 5000, cashboxId, paymentMethod: 'cash', notes: 'دفعة ثانية' },
      });
      assert.equal(p2.status, 200);
      assert.equal(Number(p2.json.customer.currentBalance), 5000);

      const p3 = await req(baseUrl, 'POST', `/api/customers/${custZeraaId}/payment`, {
        token: adminToken,
        body: { amount: 5000, cashboxId, paymentMethod: 'cash', notes: 'تصفية المديونية' },
      });
      assert.equal(p3.status, 200);
      assert.equal(Number(p3.json.customer.currentBalance), 0);

      const stmt = await req(baseUrl, 'GET', `/api/customers/${custZeraaId}/statement`, { token: adminToken });
      assert.equal(stmt.status, 200, JSON.stringify(stmt.json));
      assert.equal(Number(stmt.json.statement.summary.currentBalance), 0);
    });

    await runCheck(`[${modeLabel}] 8. Granular RBAC explicit false override, last-admin protection & audit log`, async () => {
      // Create cashier with legacy canManageSales=true BUT explicit granular canCreateInvoice=false
      const emp = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          username: 'emp_no_invoice',
          password: 'EmpPassword#2026',
          fullName: 'موظف مقيد',
          role: 'sales',
          permissions: {
            canView: true,
            canAdd: true,
            canManageSales: true,
            canCreateInvoice: false,
          },
        },
      });
      assert.equal(emp.status, 201, JSON.stringify(emp.json));
      const empLogin = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'emp_no_invoice', password: 'EmpPassword#2026' },
      });
      assert.equal(empLogin.status, 200);

      // Direct API call to POST /api/invoices/sales MUST return 403
      const blocked = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: empLogin.json.accessToken,
        body: {
          customerId: custWadiId,
          warehouseId: whId,
          cashboxId,
          paymentType: 'credit',
          items: [{ productId: prodBothId, quantity: 1, unit: 'قطعة', unitFactor: 1, unitPrice: 105 }],
        },
      });
      assert.equal(blocked.status, 403, `Expected 403 when canCreateInvoice=false, got ${blocked.status}: ${JSON.stringify(blocked.json)}`);

      // Protect last active admin from deactivation
      const tryDeact = await req(baseUrl, 'PUT', `/api/admin/users/${adminUserId}`, {
        token: adminToken,
        body: { isActive: false },
      });
      assert.ok([400, 409].includes(tryDeact.status), JSON.stringify(tryDeact.json));
      assert.ok(['LAST_ADMIN', 'SUPER_ADMIN_PROTECTED'].includes(tryDeact.json.code), `Unexpected code: ${tryDeact.json.code}`);

      // Protect last active admin from role downgrade
      const tryRole = await req(baseUrl, 'PUT', `/api/admin/users/${adminUserId}`, {
        token: adminToken,
        body: { role: 'sales' },
      });
      assert.ok([400, 409].includes(tryRole.status), JSON.stringify(tryRole.json));

      // Update non-admin user -> verify audit log has oldValues & newValues
      const updEmp = await req(baseUrl, 'PUT', `/api/admin/users/${emp.json.user.id}`, {
        token: adminToken,
        body: { permissions: { canView: true, canAdd: true, canManageSales: true, canCreateInvoice: true } },
      });
      assert.equal(updEmp.status, 200, JSON.stringify(updEmp.json));

      const logs = await req(baseUrl, 'GET', '/api/admin/audit-logs', { token: adminToken });
      assert.equal(logs.status, 200);
      const userAudit = (logs.json.logs || logs.json.auditLogs || []).find(
        (l: any) => l.recordId === emp.json.user.id && String(l.action || '').includes('تحديث حساب مستخدم')
      );
      assert.ok(userAudit, `Expected audit log entry for user permission update. Got: ${JSON.stringify((logs.json.logs || logs.json.auditLogs || []).slice(0, 3))}`);
      assert.ok(userAudit.oldValues && userAudit.newValues, 'Audit log must include oldValues and newValues');
    });

    await runCheck(`[${modeLabel}] 9. Order simplified 3-stage customerDisplayStatus/Label`, async () => {
      const ord = await req(baseUrl, 'POST', '/api/orders', {
        token: custWadiToken,
        body: {
          items: [{ productId: prodBothId, productName: 'صنف موحد جملة وتجزئة', quantity: 1, unit: 'قطعة', unitFactor: 1, estimatedUnitPrice: 105 }],
          notes: 'طلب اختباري',
        },
      });
      assert.equal(ord.status, 201, JSON.stringify(ord.json));
      const orderId = ord.json.order.id;
      assert.equal(ord.json.order.customerDisplayStatus, 'pending_review');
      assert.equal(ord.json.order.customerDisplayLabel, 'طلبك قيد المراجعة');

      // Review/approve order -> customer sees تمت المراجعة
      const adv = await req(baseUrl, 'POST', `/api/orders/${orderId}/stage`, {
        token: adminToken,
        body: { status: 'approved' },
      });
      assert.equal(adv.status, 200, JSON.stringify(adv.json));
      assert.equal(adv.json.order.customerDisplayStatus, 'reviewed');
      assert.equal(adv.json.order.customerDisplayLabel, 'تم اعتماد طلبك');

      // Invoiced -> customer sees تم اعتماد الفاتورة
      assert.equal(getCustomerSimplifiedOrderStatus('preparing').labelAr, 'تم اعتماد الفاتورة');
      assert.equal(getCustomerSimplifiedOrderStatus('out_for_delivery').labelAr, 'تم اعتماد الفاتورة');
    });

    await runCheck(`[${modeLabel}] 10. Settings persist customer service phone/whatsapp/message`, async () => {
      const updSet = await req(baseUrl, 'PUT', '/api/admin/settings', {
        token: adminToken,
        body: {
          customerServicePhone: '01099887766',
          customerServiceWhatsapp: '201099887766',
          customerServiceMessage: 'برجاء التواصل لتفعيل حساب تجارتي ستور',
        },
      });
      assert.equal(updSet.status, 200, JSON.stringify(updSet.json));
      assert.equal(updSet.json.settings.customerServicePhone, '01099887766');
      assert.equal(updSet.json.settings.customerServiceWhatsapp, '201099887766');
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (pool) {
      await pool.end();
      setInjectedPool(null);
      resetPgModeCache();
    }
  }
}

async function runStaticAndHelperChecks() {
  console.log('\n--- Static & Helper Checks ---');
  await runCheck('UI helper formatCustomerPriceHistoryForDisplay defaults to price_asc & supports sortMode=newest', () => {
    const product: Product = {
      id: 'P1', code: 'C1', barcode: '123', name: 'Test', category: 'Cat', baseUnit: 'قطعة',
      purchasePrice: 50, sellingPrice: 100, units: [], stockPerWarehouse: {}, minStockLevel: 0,
      status: 'active', createdAt: '2026-01-01',
    };
    const entries = [
      { invoiceId: 'I1', price: 115, quantity: 2, unit: 'قطعة', unitFactor: 1, date: '2026-01-01', invoiceNumber: 'S1' },
      { invoiceId: 'I2', price: 95, quantity: 2, unit: 'قطعة', unitFactor: 1, date: '2026-01-02', invoiceNumber: 'S2' },
      { invoiceId: 'I3', price: 108, quantity: 2, unit: 'قطعة', unitFactor: 1, date: '2026-01-03', invoiceNumber: 'S3' },
    ];
    assert.deepEqual(
      formatCustomerPriceHistoryForDisplay({ entries, product, selectedUnitName: 'قطعة' }).map((e) => e.unitPrice),
      [95, 108, 115]
    );
    assert.deepEqual(
      formatCustomerPriceHistoryForDisplay({ entries, product, selectedUnitName: 'قطعة', sortMode: 'price_asc' }).map((e) => e.unitPrice),
      [95, 108, 115]
    );
    assert.deepEqual(
      formatCustomerPriceHistoryForDisplay({ entries, product, selectedUnitName: 'قطعة', sortMode: 'newest' }).map((e) => e.unitPrice),
      [108, 95, 115]
    );
  });

  await runCheck('Authoritative granular RBAC registry & fallback resolution', () => {
    const expectedSectionIds = [
      'invoices',
      'customers',
      'products',
      'routes_reps',
      'accounts_reports',
      'offers_orders',
      'treasury_custody',
      'system_admin',
    ];
    const actualSectionIds = PERMISSION_SECTIONS.map((s) => s.id);
    assert.deepEqual(actualSectionIds, expectedSectionIds, 'PERMISSION_SECTIONS must match the authoritative 8-section RBAC registry');
    assert.equal(new Set(actualSectionIds).size, actualSectionIds.length, 'Section IDs must be unique');

    const seenKeys = new Set<string>();
    for (const sec of PERMISSION_SECTIONS) {
      assert.ok(sec.items.length > 0, `RBAC section "${sec.id}" must not be empty`);
      for (const item of sec.items) {
        assert.equal(seenKeys.has(item.key), false, `Duplicate RBAC key detected: ${item.key}`);
        seenKeys.add(item.key);
        assert.ok(item.labelAr.trim().length > 0, `Missing Arabic label for RBAC key: ${item.key}`);
        assert.ok(item.labelEn.trim().length > 0, `Missing English label for RBAC key: ${item.key}`);
      }
    }

    const invSec = PERMISSION_SECTIONS.find((s) => s.id === 'invoices')!;
    const createItem = invSec.items.find((i) => i.key === 'canCreateInvoice')!;
    assert.equal(resolveEffectiveGranularPermission({}, createItem), false);
    assert.equal(resolveEffectiveGranularPermission({ canManageSales: true }, createItem), true);
    assert.equal(resolveEffectiveGranularPermission({ canManageSales: true, canCreateInvoice: false }, createItem), false);

    const treasurySec = PERMISSION_SECTIONS.find((s) => s.id === 'treasury_custody')!;
    const cancelTxItem = treasurySec.items.find((i) => i.key === 'canCancelFinancialTx')!;
    assert.deepEqual(cancelTxItem.legacyFallback, [], 'canCancelFinancialTx must have no legacy fallback');
    assert.equal(resolveEffectiveGranularPermission({ canManageCashboxes: true, canApprove: true }, cancelTxItem), false);
    assert.equal(resolveEffectiveGranularPermission({ canCancelFinancialTx: true }, cancelTxItem), true);
  });

  await runCheck('Android applicationId preserved as com.awladselim.erp & print isolation rules present', () => {
    const gradle = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'build.gradle'), 'utf8');
    assert.ok(gradle.includes('com.awladselim.erp'), 'Android applicationId must stay com.awladselim.erp');
    const css = fs.readFileSync(path.join(projectRoot, 'src', 'index.css'), 'utf8');
    assert.ok(css.includes('tejarty-printing-doc'), 'Isolated print CSS class must exist');
    const installer = fs.existsSync(path.join(projectRoot, 'build', 'installer.nsh'));
    assert.equal(installer, true, 'build/installer.nsh must exist');
  });
}

try {
  await runStaticAndHelperChecks();
  // Server persistence is PostgreSQL-only; verify the supported backend.
  await runBackendSuite('PG_MEM', true);
  console.log(`\nALL TEJARTY UPGRADE VERIFICATION TESTS PASSED: ${totalPassed}`);
} finally {
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
