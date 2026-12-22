import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_min_order_test_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'test_jwt_secret_key_for_min_order_limits_2026_very_secure';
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
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const contentType = res.headers.get('content-type') || '';
  const json = contentType.includes('application/json') ? await res.json().catch(() => null) : null;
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

const memPool = createPgMemPool();
const initRes = await initializeSchema(memPool);
assert.equal(initRes.success, true, initRes.error || 'PG schema init failed');
setInjectedPool(memPool);
resetPgModeCache();

const app = createApiApp();
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;

try {
  // Bootstrap admin
  const bootAdmin = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
    body: { fullName: 'مدير النظام', username: 'mo_admin', password: 'StrongPassword!2026' },
  });
  assert.ok(bootAdmin.status === 200 || bootAdmin.status === 201);
  const adminToken = (
    await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'mo_admin', password: 'StrongPassword!2026' },
    })
  ).json.accessToken;
  assert.ok(adminToken);

  const bootData = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
  const whMainId = bootData.warehouses[0].id;
  const cashboxMainId = bootData.cashboxes[0].id;

  await req(baseUrl, 'PUT', '/api/admin/settings', {
    token: adminToken,
    body: { mobileConfig: { allowCustomerPriceView: true, enableCustomerApp: true } },
  });

  // Create staff without canManageSettings, staff WITH canManageSettings, and representative
  const noSettingsStaffRes = await req(baseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: {
      fullName: 'موظف مبيعات',
      username: 'mo_staff_noset',
      password: 'StrongPassword!2026',
      role: 'sales',
      permissions: { canManageSales: true, canManageSettings: false },
    },
  });
  assert.ok(noSettingsStaffRes.status === 200 || noSettingsStaffRes.status === 201, JSON.stringify(noSettingsStaffRes.json));
  const noSettingsToken = (
    await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'mo_staff_noset', password: 'StrongPassword!2026' },
    })
  ).json.accessToken;

  const settingsStaffRes = await req(baseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: {
      fullName: 'مدير إعدادات',
      username: 'mo_staff_set',
      password: 'StrongPassword!2026',
      role: 'sales',
      permissions: { canManageSettings: true },
    },
  });
  assert.ok(settingsStaffRes.status === 200 || settingsStaffRes.status === 201, JSON.stringify(settingsStaffRes.json));
  const settingsStaffToken = (
    await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'mo_staff_set', password: 'StrongPassword!2026' },
    })
  ).json.accessToken;

  const repUserRes = await req(baseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: {
      fullName: 'مندوب مبيعات',
      username: 'mo_rep',
      password: 'StrongPassword!2026',
      role: 'representative',
      permissions: { canManageSettings: true },
    },
  });
  assert.ok(repUserRes.status === 200 || repUserRes.status === 201, JSON.stringify(repUserRes.json));
  const repToken = (
    await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'mo_rep', password: 'StrongPassword!2026' },
    })
  ).json.accessToken;

  // Create products priced cleanly for exact total math:
  // pUnit1: 1 EGP/unit (lets us test 1499, 1500, 1800, 2000, 2500 exactly!)
  const p1Res = await req(baseUrl, 'POST', '/api/products', {
    token: adminToken,
    body: {
      code: 'MO-1',
      name: 'صنف اختبار 1 جنيه',
      category: 'عام',
      baseUnit: 'قطعة',
      purchasePrice: 0.5,
      sellingPrice: 1,
      wholesaleSellingPrice: 1,
      retailSellingPrice: 1,
      stockPerWarehouse: { [whMainId]: 50000 },
      status: 'active',
    },
  });
  assert.equal(p1Res.status, 201, JSON.stringify(p1Res.json));
  const p1 = p1Res.json.product;

  // pOffer: 100 EGP/unit (will have a 20% discount -> 80 EGP/unit)
  const pOfferRes = await req(baseUrl, 'POST', '/api/products', {
    token: adminToken,
    body: {
      code: 'MO-2',
      name: 'صنف عرض خصم',
      category: 'عروض',
      baseUnit: 'كرتونة',
      purchasePrice: 50,
      sellingPrice: 100,
      wholesaleSellingPrice: 100,
      retailSellingPrice: 100,
      stockPerWarehouse: { [whMainId]: 1000 },
      status: 'active',
    },
  });
  assert.equal(pOfferRes.status, 201, JSON.stringify(pOfferRes.json));
  const pOffer = pOfferRes.json.product;

  // Helper to create customer + linked customer user token
  async function createCustomerWithUser(code, name, phone, username, password) {
    const cRes = await req(baseUrl, 'POST', '/api/customers', {
      token: adminToken,
      body: {
        code,
        name,
        phone,
        address: 'القاهرة',
        defaultSaleChannel: 'wholesale',
        openingBalance: 200,
        currentBalance: 200,
      },
    });
    assert.equal(cRes.status, 201, JSON.stringify(cRes.json));
    const customer = cRes.json.customer;
    const linkRes = await req(baseUrl, 'POST', `/api/customers/${customer.id}/link-user`, {
      token: adminToken,
      body: { createUser: { username, password } },
    });
    assert.ok(linkRes.status === 200 || linkRes.status === 201, JSON.stringify(linkRes.json));
    const loginRes = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username, password },
    });
    assert.equal(loginRes.status, 200);
    return { customer, token: loginRes.json.accessToken };
  }

  const c1 = await createCustomerWithUser('MOC-1', 'عميل قياسي', '01000000001', 'mo_c1', 'CustPass!1');
  const c2 = await createCustomerWithUser('MOC-2', 'عميل مخصص', '01000000002', 'mo_c2', 'CustPass!2');
  const c3 = await createCustomerWithUser('MOC-3', 'عميل جماعي أ', '01000000003', 'mo_c3', 'CustPass!3');
  const c4 = await createCustomerWithUser('MOC-4', 'عميل جماعي ب', '01000000004', 'mo_c4', 'CustPass!4');

  const stockBefore = Number(
    (await memPool.query(`SELECT stock_per_warehouse FROM products WHERE id = $1`, [p1.id])).rows[0]
      .stock_per_warehouse[whMainId]
  );

  // Create a pre-existing old invoice to prove unaffected
  const oldInvRes = await req(baseUrl, 'POST', '/api/invoices/sales', {
    token: adminToken,
    body: {
      type: 'sales',
      date: '2026-03-10',
      warehouseId: whMainId,
      customerId: c1.customer.id,
      paymentType: 'credit',
      cashboxId: cashboxMainId,
      items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 50, unitPrice: 1 }],
      notes: 'فاتورة قديمة أقل من الحد الأدنى',
    },
  });
  assert.equal(oldInvRes.status, 201, JSON.stringify(oldInvRes.json));
  const oldInv = oldInvRes.json.invoice;

  console.log('\nRunning TEJARTY STORE Minimum Order Value tests (pg-mem + real Express API)...');

  // Test 1: New customer gets default 1500 from DB seed
  await test('1. New customer defaults to 1500 EGP seeded in PostgreSQL', async () => {
    const res = await req(baseUrl, 'GET', '/api/storefront/min-order/me', { token: c1.token });
    assert.equal(res.status, 200);
    assert.equal(res.json.policy.effectiveMinAmount, 1500);
    assert.equal(res.json.policy.defaultMinAmount, 1500);
    assert.equal(res.json.policy.customMinAmount, null);
    assert.equal(res.json.policy.source, 'global_default');
  });

  // Test 2: Order of 1499 rejected with Arabic error & exact remaining amount
  await test('2. Order totaling 1499 EGP is rejected with MIN_ORDER_NOT_MET and Arabic breakdown', async () => {
    const res = await req(baseUrl, 'POST', '/api/orders', {
      token: c1.token,
      body: {
        items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 1499 }],
      },
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.code, 'MIN_ORDER_NOT_MET');
    assert.equal(res.json.details.minOrderAmount, 1500);
    assert.equal(res.json.details.currentOrderTotal, 1499);
    assert.equal(res.json.details.remainingAmount, 1);
    assert.match(res.json.error, /1500/);
    assert.match(res.json.error, /1499/);
    assert.match(res.json.error, /1/);
  });

  // Test 3: Order of 1500 accepted
  let order1500Id = null;
  await test('3. Order totaling 1500 EGP is accepted', async () => {
    const res = await req(baseUrl, 'POST', '/api/orders', {
      token: c1.token,
      body: {
        items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 1500 }],
      },
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    order1500Id = res.json.order.id;
    assert.equal(Number(res.json.order.totalAmount), 1500);
  });

  // Test 4: Order of 2000 accepted
  await test('4. Order totaling 2000 EGP is accepted', async () => {
    const res = await req(baseUrl, 'POST', '/api/orders', {
      token: c1.token,
      body: {
        items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 2000 }],
      },
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(Number(res.json.order.totalAmount), 2000);
  });

  // Test 5 & 6: Custom override 2500 on c2 rejects 2000 and accepts 2500
  await test('5. Custom override 2500 EGP on customer rejects 2000 EGP order', async () => {
    const setRes = await req(baseUrl, 'PUT', `/api/storefront/admin/min-order/customers/${c2.customer.id}`, {
      token: adminToken,
      body: { minOrderAmount: 2500, notes: 'عميل جملة كبير' },
    });
    assert.equal(setRes.status, 200, JSON.stringify(setRes.json));

    // Customer sees custom policy
    const pol = await req(baseUrl, 'GET', '/api/storefront/min-order/me', { token: c2.token });
    assert.equal(pol.json.policy.effectiveMinAmount, 2500);
    assert.equal(pol.json.policy.source, 'customer_override');

    // Other customer c1 is unaffected (still 1500)
    const pol1 = await req(baseUrl, 'GET', '/api/storefront/min-order/me', { token: c1.token });
    assert.equal(pol1.json.policy.effectiveMinAmount, 1500);

    // 2000 rejected for c2
    const rej = await req(baseUrl, 'POST', '/api/orders', {
      token: c2.token,
      body: {
        items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 2000 }],
      },
    });
    assert.equal(rej.status, 400);
    assert.equal(rej.json.code, 'MIN_ORDER_NOT_MET');
    assert.equal(rej.json.details.remainingAmount, 500);
  });

  await test('6. Custom override 2500 EGP on customer accepts 2500 EGP order', async () => {
    const acc = await req(baseUrl, 'POST', '/api/orders', {
      token: c2.token,
      body: {
        items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 2500 }],
      },
    });
    assert.equal(acc.status, 201, JSON.stringify(acc.json));
  });

  // Test 7 & 8: Changing global limit to 1800 affects c1, NOT c2 (override)
  await test('7. Changing global limit to 1800 EGP affects customers without override', async () => {
    const upd = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
      token: settingsStaffToken, // Also proves staff WITH canManageSettings is authorized!
      body: { defaultMinOrderAmount: 1800 },
    });
    assert.equal(upd.status, 200, JSON.stringify(upd.json));
    assert.equal(upd.json.defaultMinOrderAmount, 1800);

    const rej1500 = await req(baseUrl, 'POST', '/api/orders', {
      token: c1.token,
      body: {
        items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 1500 }],
      },
    });
    assert.equal(rej1500.status, 400);
    assert.equal(rej1500.json.details.minOrderAmount, 1800);
    assert.equal(rej1500.json.details.remainingAmount, 300);

    const acc1800 = await req(baseUrl, 'POST', '/api/orders', {
      token: c1.token,
      body: {
        items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 1800 }],
      },
    });
    assert.equal(acc1800.status, 201, JSON.stringify(acc1800.json));
  });

  await test('8. Customers with custom overrides remain unaffected by global limit change', async () => {
    const pol2 = await req(baseUrl, 'GET', '/api/storefront/min-order/me', { token: c2.token });
    assert.equal(pol2.json.policy.effectiveMinAmount, 2500);
    assert.equal(pol2.json.policy.defaultMinAmount, 1800);
    assert.equal(pol2.json.policy.source, 'customer_override');
  });

  // Test 9: Clearing override returns c2 to current global (1800)
  await test('9. Clearing custom override returns customer to current global limit (1800 EGP)', async () => {
    const del = await req(baseUrl, 'DELETE', `/api/storefront/admin/min-order/customers/${c2.customer.id}`, {
      token: adminToken,
    });
    assert.equal(del.status, 200);
    const pol2 = await req(baseUrl, 'GET', '/api/storefront/min-order/me', { token: c2.token });
    assert.equal(pol2.json.policy.effectiveMinAmount, 1800);
    assert.equal(pol2.json.policy.source, 'global_default');

    const acc1800 = await req(baseUrl, 'POST', '/api/orders', {
      token: c2.token,
      body: {
        items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 1800 }],
      },
    });
    assert.equal(acc1800.status, 201, JSON.stringify(acc1800.json));
  });

  // Test 10: Bulk override applied to multiple customers + UNIQUE constraint check
  await test('10. Bulk override updates multiple customers and prevents duplicate override rows', async () => {
    const bulk = await req(baseUrl, 'POST', '/api/storefront/admin/min-order/customers/bulk', {
      token: adminToken,
      body: {
        customerIds: [c3.customer.id, c4.customer.id, c3.customer.id],
        minOrderAmount: 2200,
        notes: 'تطبيق جماعي لمنطقة الدلتا',
      },
    });
    assert.equal(bulk.status, 200, JSON.stringify(bulk.json));
    assert.equal(bulk.json.updatedCount, 2);

    const pol3 = await req(baseUrl, 'GET', '/api/storefront/min-order/me', { token: c3.token });
    const pol4 = await req(baseUrl, 'GET', '/api/storefront/min-order/me', { token: c4.token });
    assert.equal(pol3.json.policy.effectiveMinAmount, 2200);
    assert.equal(pol4.json.policy.effectiveMinAmount, 2200);

    // Updating c3 again must upsert (no duplicate rows in DB)
    const upd3 = await req(baseUrl, 'PUT', `/api/storefront/admin/min-order/customers/${c3.customer.id}`, {
      token: adminToken,
      body: { minOrderAmount: 2400 },
    });
    assert.equal(upd3.status, 200);
    const countRow = (
      await memPool.query(
        `SELECT COUNT(*)::int AS cnt FROM customer_min_order_overrides WHERE customer_id = $1`,
        [c3.customer.id]
      )
    ).rows[0];
    assert.equal(Number(countRow.cnt), 1);

    // Direct duplicate INSERT must fail UNIQUE(customer_id)
    await assert.rejects(
      memPool.query(
        `INSERT INTO customer_min_order_overrides (id, customer_id, min_order_amount) VALUES ('DUP-1', $1, 999)`,
        [c3.customer.id]
      )
    );
  });

  // Test 11: Direct API bypass attempt (forged unitPrice/total/minOrder) & edit-below-minimum rejected + RBAC
  await test('11. Direct API bypass with forged price/total, shrink-edit below minimum, and unauthorized RBAC are rejected', async () => {
    // Forged unitPrice/grandTotal/minOrderAmount must be ignored by server!
    const bypass = await req(baseUrl, 'POST', '/api/orders', {
      token: c1.token,
      body: {
        items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 100, unitPrice: 99999 }],
        grandTotal: 99999,
        estimatedTotal: 99999,
        minOrderAmount: 1,
      },
    });
    assert.equal(bypass.status, 400);
    assert.equal(bypass.json.code, 'MIN_ORDER_NOT_MET');
    assert.equal(bypass.json.details.currentOrderTotal, 100);
    assert.equal(bypass.json.details.minOrderAmount, 1800);

    // Editing own pending order down below minimum must be rejected
    const shrink = await req(baseUrl, 'PUT', `/api/orders/${order1500Id}`, {
      token: c1.token,
      body: {
        items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 500 }],
      },
    });
    assert.equal(shrink.status, 400);
    assert.equal(shrink.json.code, 'MIN_ORDER_NOT_MET');

    // RBAC: customer, representative, and employee without canManageSettings cannot view/edit admin min-order
    for (const [label, tok] of [
      ['customer', c1.token],
      ['representative', repToken],
      ['staff_without_settings', noSettingsToken],
    ]) {
      const rGet = await req(baseUrl, 'GET', '/api/storefront/admin/min-order', { token: tok });
      assert.equal(rGet.status, 403, `${label} should get 403 on GET admin min-order`);
      const rPut = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
        token: tok,
        body: { defaultMinOrderAmount: 1 },
      });
      assert.equal(rPut.status, 403, `${label} should get 403 on PUT global`);
    }

    // Customer trying to query another customer's min-order gets locked to own profile
    const sniff = await req(baseUrl, 'GET', `/api/storefront/min-order/me?customerId=${c3.customer.id}`, {
      token: c1.token,
    });
    assert.equal(sniff.status, 200);
    assert.equal(sniff.json.policy.effectiveMinAmount, 1800); // c1's limit, NOT c3's 2400!
  });

  // Test 12: Discounts applied BEFORE minimum order check + zero shipping fees
  await test('12. Offer discounts reduce order total before minimum order validation (preview matches submit)', async () => {
    // 20% offer on pOffer (100 -> 80 EGP each)
    const offerRes = await req(baseUrl, 'POST', '/api/marketing/offers', {
      token: adminToken,
      body: {
        title: 'خصم 20% لاختبار الحد الأدنى',
        offerType: 'single_product',
        discountType: 'percent',
        discountValue: 20,
        applyToPricing: true,
        saleChannel: 'wholesale',
        targetProductIds: [pOffer.id],
        isActive: true,
        isPublished: true,
        status: 'published',
      },
    });
    assert.equal(offerRes.status, 201, JSON.stringify(offerRes.json));

    // 20 units: 2000 before discount, 1600 AFTER 20% discount < 1800 global minimum!
    const previewRes = await req(baseUrl, 'POST', '/api/marketing/preview-cart', {
      token: c1.token,
      body: {
        items: [{ productId: pOffer.id, unit: 'كرتونة', quantity: 20 }],
        customerId: c1.customer.id,
        saleChannel: 'wholesale',
      },
    });
    assert.equal(previewRes.status, 200, JSON.stringify(previewRes.json));
    assert.equal(previewRes.json.preview.subtotalBeforeDiscount, 2000);
    assert.equal(previewRes.json.preview.grandTotal, 1600);
    assert.equal(previewRes.json.preview.minOrderCheck.allowed, false);
    assert.equal(previewRes.json.preview.minOrderCheck.remainingAmount, 200);

    const submitFail = await req(baseUrl, 'POST', '/api/orders', {
      token: c1.token,
      body: {
        items: [{ productId: pOffer.id, unit: 'كرتونة', quantity: 20 }],
      },
    });
    assert.equal(submitFail.status, 400);
    assert.equal(submitFail.json.code, 'MIN_ORDER_NOT_MET');
    assert.equal(submitFail.json.details.currentOrderTotal, 1600);
    assert.equal(submitFail.json.details.remainingAmount, 200);

    // 23 units: 2300 before discount, 1840 AFTER 20% discount >= 1800 -> ACCEPTED!
    const submitOk = await req(baseUrl, 'POST', '/api/orders', {
      token: c1.token,
      body: {
        items: [{ productId: pOffer.id, unit: 'كرتونة', quantity: 23 }],
      },
    });
    assert.equal(submitOk.status, 201, JSON.stringify(submitOk.json));
    assert.equal(Number(submitOk.json.order.totalAmount), 1840);
  });

  // Test 13: Internal staff sales invoices & old invoices unaffected
  await test('13. Internal staff sales invoices and existing old invoices remain unaffected', async () => {
    const smallStaffInv = await req(baseUrl, 'POST', '/api/invoices/sales', {
      token: adminToken,
      body: {
        type: 'sales',
        date: '2026-03-11',
        warehouseId: whMainId,
        customerId: c1.customer.id,
        paymentType: 'credit',
        cashboxId: cashboxMainId,
        items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 25, unitPrice: 1 }],
        notes: 'فاتورة داخلية صغيرة',
      },
    });
    assert.equal(smallStaffInv.status, 201, JSON.stringify(smallStaffInv.json));
    assert.equal(Number(smallStaffInv.json.invoice.grandTotal), 25);

    const oldFetched = (await memPool.query(`SELECT grand_total FROM invoices WHERE id = $1`, [oldInv.id])).rows[0];
    assert.ok(oldFetched);
    assert.equal(Number(oldFetched.grand_total), 50);
  });

  // Test 14: Inventory, accounts, and audit logs integrity + negative amount CHECK
  await test('14. Inventory, customer balances, audit trail, and DB CHECK constraints stay intact', async () => {
    const stockAfter = Number(
      (await memPool.query(`SELECT stock_per_warehouse FROM products WHERE id = $1`, [p1.id])).rows[0]
        .stock_per_warehouse[whMainId]
    );
    // Only the two confirmed internal invoices (50 + 25 = 75) deducted stock; pending/rejected orders did NOT!
    assert.equal(stockAfter, stockBefore - 75);

    const custRow = (
      await memPool.query(`SELECT current_balance FROM customers WHERE id = $1`, [c1.customer.id])
    ).rows[0];
    // Opening/current 200 + 50 + 25 = 275
    assert.equal(Number(custRow.current_balance), 275);

    // Audit trail contains global, customer_override, bulk_override, and clear_override entries
    const adminSettings = await req(baseUrl, 'GET', '/api/storefront/admin/min-order', { token: adminToken });
    assert.equal(adminSettings.status, 200);
    const logs = adminSettings.json.auditLogs;
    assert.ok(logs.some((l) => l.action === 'set_global' && l.oldAmount === 1500 && l.newAmount === 1800));
    assert.ok(logs.some((l) => l.action === 'set_override' && l.scope === 'customer_override' && l.newAmount === 2500));
    assert.ok(logs.some((l) => l.action === 'set_override' && l.scope === 'bulk_override' && l.newAmount === 2200));
    assert.ok(logs.some((l) => l.action === 'clear_override' && l.oldAmount === 2500 && l.newAmount === null));

    // Negative min amount rejected by API and DB CHECK
    const negRes = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
      token: adminToken,
      body: { defaultMinOrderAmount: -50 },
    });
    assert.equal(negRes.status, 400);
    await assert.rejects(
      memPool.query(`UPDATE store_order_settings SET default_min_order_amount = -1 WHERE id = 'default'`)
    );
  });

  console.log(`\nALL ${passed} MINIMUM ORDER VALUE TESTS PASSED!`);
} finally {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
