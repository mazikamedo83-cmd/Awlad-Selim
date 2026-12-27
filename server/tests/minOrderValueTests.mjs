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

  await test('1. Default policy is customer-only and leaves customers without overrides unrestricted', async () => {
    const policy = await req(baseUrl, 'GET', '/api/storefront/min-order/me', { token: c1.token });
    assert.equal(policy.status, 200);
    assert.equal(Number(policy.json.policy.effectiveMinAmount), 0);
    assert.equal(policy.json.policy.applies, false);
    assert.equal(policy.json.policy.source, 'not_targeted');

    const adminSettings = await req(baseUrl, 'GET', '/api/storefront/admin/min-order', { token: adminToken });
    assert.equal(Number(adminSettings.json.defaultMinOrderAmount), 0);
    assert.equal(adminSettings.json.isEnabled, true);
    assert.equal(adminSettings.json.scopeMode, 'selected_only');
  });

  await test('2. Customer override enforces order threshold while other customers remain unaffected', async () => {
    const set = await req(baseUrl, 'PUT', `/api/storefront/admin/min-order/customers/${c1.customer.id}`, {
      token: adminToken,
      body: { minOrderAmount: 1500, notes: 'حد خاص للعميل القياسي' },
    });
    assert.equal(set.status, 200, JSON.stringify(set.json));

    const blocked = await req(baseUrl, 'POST', '/api/orders', {
      token: c1.token,
      body: { items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 1499 }] },
    });
    assert.equal(blocked.status, 400);
    assert.equal(blocked.json.code, 'MIN_ORDER_NOT_MET');
    assert.equal(blocked.json.details.minOrderAmount, 1500);
    assert.equal(blocked.json.details.currentOrderTotal, 1499);
    assert.equal(blocked.json.details.remainingAmount, 1);

    const accepted = await req(baseUrl, 'POST', '/api/orders', {
      token: c1.token,
      body: { items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 1500 }] },
    });
    assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
    order1500Id = accepted.json.order.id;

    const unaffected = await req(baseUrl, 'POST', '/api/orders', {
      token: c2.token,
      body: { items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 2 }] },
    });
    assert.equal(unaffected.status, 201, JSON.stringify(unaffected.json));
  });

  await test('3. Custom and bulk customer overrides upsert without duplicate rows', async () => {
    const setC2 = await req(baseUrl, 'PUT', `/api/storefront/admin/min-order/customers/${c2.customer.id}`, {
      token: adminToken,
      body: { minOrderAmount: 2500, notes: 'عميل مخصص' },
    });
    assert.equal(setC2.status, 200, JSON.stringify(setC2.json));
    const policyC2 = await req(baseUrl, 'GET', '/api/storefront/min-order/me', { token: c2.token });
    assert.equal(policyC2.json.policy.effectiveMinAmount, 2500);
    assert.equal(policyC2.json.policy.source, 'customer_override');

    const bulk = await req(baseUrl, 'POST', '/api/storefront/admin/min-order/customers/bulk', {
      token: adminToken,
      body: { customerIds: [c3.customer.id, c4.customer.id, c3.customer.id], minOrderAmount: 2200, notes: 'تطبيق جماعي' },
    });
    assert.equal(bulk.status, 200, JSON.stringify(bulk.json));
    assert.equal(bulk.json.updatedCount, 2);

    const updateC3 = await req(baseUrl, 'PUT', `/api/storefront/admin/min-order/customers/${c3.customer.id}`, {
      token: adminToken,
      body: { minOrderAmount: 2400 },
    });
    assert.equal(updateC3.status, 200);
    const countRow = (await memPool.query(
      'SELECT COUNT(*)::int AS cnt FROM customer_min_order_overrides WHERE customer_id = $1',
      [c3.customer.id]
    )).rows[0];
    assert.equal(Number(countRow.cnt), 1);
    await assert.rejects(
      memPool.query(
        `INSERT INTO customer_min_order_overrides (id, customer_id, min_order_amount) VALUES ('DUP-1', $1, 999)`,
        [c3.customer.id]
      )
    );
  });

  await test('4. Forged client totals cannot bypass customer override and customer policy is identity-scoped', async () => {
    const bypass = await req(baseUrl, 'POST', '/api/orders', {
      token: c2.token,
      body: {
        items: [{ productId: p1.id, unit: 'قطعة', unitFactor: 1, quantity: 1, unitPrice: 99999 }],
        grandTotal: 99999,
        estimatedTotal: 99999,
        minOrderAmount: 0,
        isExempt: true,
      },
    });
    assert.equal(bypass.status, 400);
    assert.equal(bypass.json.code, 'MIN_ORDER_NOT_MET');
    assert.equal(bypass.json.details.currentOrderTotal, 1);
    assert.equal(bypass.json.details.minOrderAmount, 2500);

    const sniff = await req(baseUrl, 'GET', `/api/storefront/min-order/me?customerId=${c3.customer.id}`, { token: c1.token });
    assert.equal(sniff.status, 200);
    assert.equal(sniff.json.policy.effectiveMinAmount, 1500);

    for (const [label, token] of [
      ['customer', c1.token],
      ['representative', repToken],
      ['staff_without_settings', noSettingsToken],
    ]) {
      const get = await req(baseUrl, 'GET', '/api/storefront/admin/min-order', { token });
      assert.equal(get.status, 403, `${label} must not read admin minimum settings`);
      const set = await req(baseUrl, 'PUT', `/api/storefront/admin/min-order/customers/${c1.customer.id}`, {
        token,
        body: { minOrderAmount: 999 },
      });
      assert.equal(set.status, 403, `${label} must not change customer minimum settings`);
    }
  });

  await test('5. Offer discounts are applied before customer minimum validation in preview and submit', async () => {
    const update = await req(baseUrl, 'PUT', `/api/storefront/admin/min-order/customers/${c1.customer.id}`, {
      token: adminToken,
      body: { minOrderAmount: 1800 },
    });
    assert.equal(update.status, 200);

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

    const preview = await req(baseUrl, 'POST', '/api/marketing/preview-cart', {
      token: c1.token,
      body: { items: [{ productId: pOffer.id, unit: 'كرتونة', quantity: 20 }], customerId: c1.customer.id, saleChannel: 'wholesale' },
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.json));
    assert.equal(preview.json.preview.subtotalBeforeDiscount, 2000);
    assert.equal(preview.json.preview.grandTotal, 1600);
    assert.equal(preview.json.preview.minOrderCheck.allowed, false);
    assert.equal(preview.json.preview.minOrderCheck.remainingAmount, 200);

    const blocked = await req(baseUrl, 'POST', '/api/orders', {
      token: c1.token,
      body: { items: [{ productId: pOffer.id, unit: 'كرتونة', quantity: 20 }] },
    });
    assert.equal(blocked.status, 400);
    assert.equal(blocked.json.details.currentOrderTotal, 1600);
    assert.equal(blocked.json.details.remainingAmount, 200);

    const accepted = await req(baseUrl, 'POST', '/api/orders', {
      token: c1.token,
      body: { items: [{ productId: pOffer.id, unit: 'كرتونة', quantity: 23 }] },
    });
    assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
    assert.equal(Number(accepted.json.order.totalAmount), 1840);
  });

  await test('6. Sales invoice threshold uses net amount after manual discount and preserves old invoices', async () => {
    const below = await req(baseUrl, 'POST', '/api/invoices/sales', {
      token: adminToken,
      body: {
        type: 'sales',
        date: '2026-12-22',
        warehouseId: whMainId,
        customerId: c1.customer.id,
        paymentType: 'credit',
        cashboxId: cashboxMainId,
        paidAmount: 0,
        discountTotal: 300,
        items: [{ productId: pOffer.id, unit: 'كرتونة', unitFactor: 1, quantity: 20, unitPrice: 100 }],
      },
    });
    assert.equal(below.status, 400, JSON.stringify(below.json));
    assert.equal(below.json.code, 'MIN_ORDER_NOT_MET');
    assert.equal(below.json.details.currentOrderTotal, 1700);
    assert.equal(below.json.details.remainingAmount, 100);

    const exact = await req(baseUrl, 'POST', '/api/invoices/sales', {
      token: adminToken,
      body: {
        type: 'sales',
        date: '2026-12-22',
        warehouseId: whMainId,
        customerId: c1.customer.id,
        paymentType: 'credit',
        cashboxId: cashboxMainId,
        paidAmount: 0,
        discountTotal: 200,
        items: [{ productId: pOffer.id, unit: 'كرتونة', unitFactor: 1, quantity: 20, unitPrice: 100 }],
      },
    });
    assert.ok([200, 201].includes(exact.status), JSON.stringify(exact.json));
    assert.equal(Number(exact.json.invoice.grandTotal), 1800);

    const oldFetched = (await memPool.query('SELECT grand_total FROM invoices WHERE id = $1', [oldInv.id])).rows[0];
    assert.equal(Number(oldFetched.grand_total), 50);
  });

  await test('7. Global threshold endpoints remain disabled and audit trail keeps customer-only changes', async () => {
    const globalAmount = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
      token: settingsStaffToken,
      body: { defaultMinOrderAmount: 1800 },
    });
    assert.equal(globalAmount.status, 400);
    assert.equal(globalAmount.json.code, 'GLOBAL_MIN_ORDER_DISABLED');

    const globalDisable = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
      token: adminToken,
      body: { isEnabled: false },
    });
    assert.equal(globalDisable.status, 400);
    assert.equal(globalDisable.json.code, 'CUSTOMER_ONLY_MIN_ORDER_POLICY');

    const settings = await req(baseUrl, 'GET', '/api/storefront/admin/min-order', { token: adminToken });
    assert.equal(Number(settings.json.defaultMinOrderAmount), 0);
    assert.equal(settings.json.isEnabled, true);
    assert.equal(settings.json.scopeMode, 'selected_only');
    const logs = settings.json.auditLogs || [];
    assert.ok(logs.some((entry) => entry.action === 'set_override' && entry.newAmount === 1500));
    assert.ok(logs.some((entry) => entry.action === 'bulk_override' && entry.newAmount === 2200));
    assert.ok(logs.some((entry) => entry.action === 'set_override' && entry.newAmount === 1800));
  });

  await test('8. Stock, balances, and database constraints remain consistent', async () => {
    const stockAfter = Number(
      (await memPool.query('SELECT stock_per_warehouse FROM products WHERE id = $1', [p1.id])).rows[0]
        .stock_per_warehouse[whMainId]
    );
    assert.equal(stockAfter, stockBefore - 50, 'Only the pre-existing confirmed invoice should reduce this product stock');

    const customerRow = (await memPool.query(
      'SELECT current_balance FROM customers WHERE id = $1',
      [c1.customer.id]
    )).rows[0];
    assert.equal(Number(customerRow.current_balance), 200 + 50 + 1800);

    const invalidGlobal = await req(baseUrl, 'PUT', '/api/storefront/admin/min-order/global', {
      token: adminToken,
      body: { defaultMinOrderAmount: -50 },
    });
    assert.equal(invalidGlobal.status, 400);
    assert.equal(invalidGlobal.json.code, 'INVALID_MIN_ORDER_AMOUNT');
    await assert.rejects(
      memPool.query("UPDATE store_order_settings SET default_min_order_amount = -1 WHERE id = 'default'")
    );
  });

  console.log(`\nALL ${passed} MINIMUM ORDER VALUE TESTS PASSED!`);
} finally {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
