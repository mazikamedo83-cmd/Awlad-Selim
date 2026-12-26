import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

import {
  AUTO_SYNC_INTERVAL_MS,
  AUTO_SYNC_FOREGROUND_MIN_GAP_MS,
  MANUAL_DISPATCH_HANDOFF_OPS,
  AUTO_DELTA_BLOCKED_FINANCIAL_AND_STOCK_OPS,
  isManualDispatchOperation,
  isAutoDeltaPushBlocked,
  isIncomingRecordStale,
  resolveAutoSyncDisplayState,
} from '../../src/services/autoSyncPolicy.ts';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_act_autosync30_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'activation_and_autosync_30s_test_secret_2026';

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
const { setInjectedPool, initializeSchema, getPool } = await import('../db/postgres.js');
const { resetPgModeCache, isPgMode } = await import('../db/stores/mode.js');
const { readJsonDatabase, writeJsonDatabase } = await import('../db/jsonLedger.js');

// Valid 1x1 PNG pixel
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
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

async function req(
  baseUrl: string,
  method: string,
  urlPath: string,
  { token, body, headers = {} }: { token?: string; body?: unknown; headers?: Record<string, string> } = {}
) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json, headers: res.headers };
}

function createPgMemPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  const pgAdapter = db.adapters.createPg();
  const MemPool = pgAdapter.Pool;
  const memPool = new MemPool();
  return {
    async query(sql: string, params?: unknown[]) {
      return memPool.query(sql, params);
    },
    async connect() {
      const client = await memPool.connect();
      return {
        query(sql: string, params?: unknown[]) {
          return client.query(sql, params);
        },
        release() {
          client.release();
        },
      };
    },
  };
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runPolicyUnitTests() {
  console.log('\n=== Client Policy Unit Tests (autoSyncPolicy.ts) ===');

  await test('[Unit] Background polling is fixed at 10 seconds for technical-only sync', () => {
    assert.equal(AUTO_SYNC_INTERVAL_MS, 10_000);
    assert.equal(AUTO_SYNC_FOREGROUND_MIN_GAP_MS, 10_000);
  });

  await test('[Unit] isAutoDeltaPushBlocked strictly blocks invoices, collections, treasury, custody, and stock-transfer ops', () => {
    const blockedSamples = [
      'create_sales_invoice',
      'create_purchase_invoice',
      'send_purchase_invoice',
      'add_invoice_payment',
      'record_customer_payment',
      'record_order_advance',
      'execute_cash_operation',
      'treasury_transfer',
      'create_treasury_transfer',
      'rep_custody_expense',
      'rep_custody_settlement',
      'custody_adjustment',
      'adjust_stock',
      'transfer_stock',
      'stock_transfer_execute',
      'create_rep_transfer',
      'confirm_rep_transfer',
      'confirm_custody_receipt',
    ];
    for (const opType of blockedSamples) {
      assert.equal(
        isAutoDeltaPushBlocked({ operationType: opType, payload: {} }, 'representative'),
        true,
        `Expected ${opType} to be blocked from automatic delta push`
      );
      assert.equal(
        isAutoDeltaPushBlocked({ operationType: opType, payload: {} }, 'admin'),
        true,
        `Expected ${opType} (admin) to be blocked from automatic delta push`
      );
    }
    assert.ok(AUTO_DELTA_BLOCKED_FINANCIAL_AND_STOCK_OPS.size >= 25);
    // Safe catalog/profile/request sync ops remain allowed
    assert.equal(isAutoDeltaPushBlocked({ operationType: 'update_product', payload: {} }, 'admin'), false);
    assert.equal(isAutoDeltaPushBlocked({ operationType: 'update_customer', payload: {} }, 'representative'), false);
    assert.equal(isAutoDeltaPushBlocked({ operationType: 'create_availability_request', payload: {} }, 'customer'), false);
  });

  await test('[Unit] isManualDispatchOperation excludes all manual handoff/dispatch/custody ops', () => {
    for (const opType of MANUAL_DISPATCH_HANDOFF_OPS) {
      assert.equal(
        isManualDispatchOperation({ operationType: opType, payload: {} }, 'representative'),
        true,
        `Expected ${opType} to be excluded from auto-sync`
      );
      assert.equal(
        isManualDispatchOperation({ operationType: opType, payload: {} }, 'admin'),
        true,
        `Expected ${opType} (admin) to be excluded from auto-sync`
      );
    }

    assert.equal(
      isManualDispatchOperation({ operationType: 'create_sales_invoice', holdForDispatchBatch: true }),
      true
    );
    assert.equal(
      isManualDispatchOperation({ operationType: 'create_sales_invoice', dispatchBatchId: 'BATCH-1' }),
      true
    );
    assert.equal(
      isManualDispatchOperation({ operationType: 'create_sales_invoice', payload: { clientBatchUuid: 'uuid-1' } }),
      true
    );
    assert.equal(
      isManualDispatchOperation({ operationType: 'create_sales_invoice', dispatchStage: 'جاهزة للإرسال' }),
      true
    );
    assert.equal(
      isManualDispatchOperation({ operationType: 'create_sales_invoice', dispatchStage: 'محفوظة محليًا' }),
      true
    );

    for (const transferOp of [
      'stock_transfer_create',
      'stock_transfer_submit',
      'stock_transfer_approve',
      'stock_transfer_execute',
    ]) {
      assert.equal(
        isManualDispatchOperation({ operationType: transferOp, payload: { sourceRepId: 'REP-1' } }),
        true
      );
      assert.equal(
        isManualDispatchOperation({ operationType: transferOp, payload: { targetRepId: 'REP-2' } }),
        true
      );
      // Branch-to-branch stock transfer without rep is allowed in general policy check
      assert.equal(
        isManualDispatchOperation({ operationType: transferOp, payload: { sourceWarehouseId: 'W1', targetWarehouseId: 'W2' } }),
        false
      );
    }

    assert.equal(
      isManualDispatchOperation({ operationType: 'send_purchase_invoice', payload: {} }, 'representative'),
      true
    );
    assert.equal(
      isManualDispatchOperation({ operationType: 'send_purchase_invoice', payload: { dispatchStatus: 'sent' } }, 'admin'),
      true
    );

    // Normal general sync operations remain eligible
    assert.equal(
      isManualDispatchOperation({ operationType: 'create_availability_request', payload: { productId: 'P1' } }, 'customer'),
      false
    );
    assert.equal(
      isManualDispatchOperation({ operationType: 'create_customer_order', payload: {} }, 'customer'),
      false
    );
  });

  await test('[Unit] isIncomingRecordStale prevents older delta records from overwriting newer data', () => {
    assert.equal(
      isIncomingRecordStale(
        { id: 'P1', version: 5, updatedAt: '2026-12-01T10:00:00.000Z' },
        { id: 'P1', version: 4, updatedAt: '2026-12-01T12:00:00.000Z' }
      ),
      true,
      'Lower version must be treated as stale even with newer timestamp'
    );
    assert.equal(
      isIncomingRecordStale(
        { id: 'P1', version: 5, updatedAt: '2026-12-01T10:00:00.000Z' },
        { id: 'P1', version: 6, updatedAt: '2026-12-01T09:00:00.000Z' }
      ),
      false,
      'Higher version must win'
    );
    assert.equal(
      isIncomingRecordStale(
        { id: 'P1', updatedAt: '2026-12-01T10:00:00.000Z' },
        { id: 'P1', updatedAt: '2026-12-01T09:59:59.000Z' }
      ),
      true,
      'Older updatedAt must be treated as stale when version is absent'
    );
    assert.equal(
      isIncomingRecordStale(
        { id: 'P1', version: 2, updatedAt: '2026-12-01T10:00:00.000Z' },
        { id: 'P1', version: 2, updatedAt: '2026-12-01T10:05:00.000Z' }
      ),
      false,
      'Newer updatedAt with equal version must apply'
    );
  });

  await test('[Unit] resolveAutoSyncDisplayState covers all 5 indicator states', () => {
    assert.equal(
      resolveAutoSyncDisplayState({ isOnline: false, isSyncing: false, hasError: false, pendingCount: 0 }),
      'offline'
    );
    assert.equal(
      resolveAutoSyncDisplayState({ isOnline: false, isSyncing: true, hasError: true, pendingCount: 3 }),
      'offline'
    );
    assert.equal(
      resolveAutoSyncDisplayState({ isOnline: true, isSyncing: true, hasError: false, pendingCount: 2 }),
      'syncing'
    );
    assert.equal(
      resolveAutoSyncDisplayState({ isOnline: true, isSyncing: false, hasError: true, pendingCount: 1 }),
      'failed'
    );
    assert.equal(
      resolveAutoSyncDisplayState({ isOnline: true, isSyncing: false, hasError: false, pendingCount: 4 }),
      'pending'
    );
    assert.equal(
      resolveAutoSyncDisplayState({ isOnline: true, isSyncing: false, hasError: false, pendingCount: 0 }),
      'synced'
    );
  });
}

async function runModeSuite(label: string) {
  console.log(`\n=== ${label} ===`);
  const usePg = await isPgMode();
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    let adminToken = '';
    let whId = '';
    let groupId = '';
    let catId = '';
    let prodId = '';
    let custUserId = '';
    let custId = '';
    let custToken = '';
    let repToken = '';
    let baselineServerTime = '';
    let baselineMarketingVer = 0;

    await test(`[${label}] 1. Setup admin, warehouse, rep, taxonomy & product with real images`, async () => {
      const boot = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
        body: { fullName: 'مدير المتجر', username: 'sync30_admin', password: 'AdminStrongPassword!99' },
      });
      assert.equal(boot.status, 201, JSON.stringify(boot.json));

      const loginAdmin = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'sync30_admin', password: 'AdminStrongPassword!99' },
      });
      assert.equal(loginAdmin.status, 200);
      adminToken = loginAdmin.json.accessToken;

      // Explicitly omit allowCustomerPriceView to verify default-true behavior
      if (usePg) {
        const cur = await getPool().query(`SELECT id, extra_settings FROM system_settings LIMIT 1`);
        if (cur.rows[0]?.id) {
          const nextExtra = { ...(cur.rows[0].extra_settings || {}) };
          if (nextExtra.mobileConfig) {
            delete nextExtra.mobileConfig.allowCustomerPriceView;
          }
          await getPool().query(`UPDATE system_settings SET extra_settings = $1 WHERE id = $2`, [
            JSON.stringify(nextExtra),
            cur.rows[0].id,
          ]);
        }
      } else {
        const db = readJsonDatabase();
        if (db.settings?.mobileConfig) {
          delete db.settings.mobileConfig.allowCustomerPriceView;
        }
        writeJsonDatabase(db);
      }

      const wh = await req(baseUrl, 'POST', '/api/inventory/warehouses', {
        token: adminToken,
        body: { name: 'المخزن الرئيسي', code: 'WH-S30', isDefault: true },
      });
      assert.equal(wh.status, 201, JSON.stringify(wh.json));
      whId = wh.json.warehouse.id;

      // Create representative user for manual dispatch guard tests
      const repCreate = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          fullName: 'مندوب اختبار',
          username: 'sync30_rep',
          password: 'RepStrongPassword!99',
          role: 'representative',
          phone: '01299887766',
        },
      });
      assert.ok([200, 201].includes(repCreate.status), JSON.stringify(repCreate.json));
      const repLogin = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'sync30_rep', password: 'RepStrongPassword!99' },
      });
      assert.equal(repLogin.status, 200, JSON.stringify(repLogin.json));
      repToken = repLogin.json.accessToken;

      const grp = await req(baseUrl, 'POST', '/api/products/groups', {
        token: adminToken,
        body: {
          name: 'مواد غذائية',
          image: TINY_PNG_DATA_URL,
          isActive: true,
        },
      });
      assert.equal(grp.status, 201, JSON.stringify(grp.json));
      groupId = grp.json.group?.id || grp.json.productGroup?.id;
      assert.ok(groupId, 'Group ID must be returned');

      const cat = await req(baseUrl, 'POST', '/api/products/categories', {
        token: adminToken,
        body: {
          name: 'زيوت الطعام',
          groupId,
          image: TINY_PNG_DATA_URL,
          isActive: true,
        },
      });
      assert.equal(cat.status, 201, JSON.stringify(cat.json));
      catId = cat.json.category?.id;
      assert.ok(catId, 'Category ID must be returned');

      const prod = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          name: 'زيت عباد الشمس 1 لتر',
          code: 'OIL-1L',
          barcode: '622000999001',
          groupId,
          categoryId: catId,
          category: 'زيوت الطعام',
          baseUnit: 'كرتونة',
          purchasePrice: 110,
          sellingPrice: 155,
          wholesaleSellingPrice: 145,
          retailSellingPrice: 165,
          wholesaleVisible: true,
          retailVisible: true,
          image: TINY_PNG_DATA_URL,
          description: 'زيت نباتي نقي ممتاز',
          stockPerWarehouse: { [whId]: 40 },
        },
      });
      assert.equal(prod.status, 201, JSON.stringify(prod.json));
      prodId = prod.json.product.id;
      assert.ok(prodId);
    });

    await test(`[${label}] 2. New customer registers -> pending_activation, blocked before activation`, async () => {
      const reg = await req(baseUrl, 'POST', '/api/auth/register', {
        body: {
          role: 'customer',
          fullName: 'عميل تجربة التفعيل',
          phone: '01055443322',
          username: 'cust_s30',
          password: 'CustomerPassword!123',
          shopName: 'متجر الأمل',
          address: 'القاهرة',
        },
      });
      assert.equal(reg.status, 201, JSON.stringify(reg.json));
      assert.equal(reg.json.pendingActivation, true);
      assert.equal(reg.json.accountStatus, 'pending_activation');
      assert.equal(reg.json.accessToken, null);
      custUserId = reg.json.user.id;
      custId = reg.json.customerProfile.id;

      const blockedLogin = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'cust_s30', password: 'CustomerPassword!123' },
      });
      assert.equal(blockedLogin.status, 403);
      assert.equal(blockedLogin.json.code, 'ACCOUNT_PENDING_ACTIVATION');
    });

    await test(`[${label}] 3. Admin activates customer -> DB customer.account_status=active AND user.is_active=true`, async () => {
      const act = await req(baseUrl, 'POST', `/api/customers/${encodeURIComponent(custId)}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'active', minOrderAmount: 100 },
      });
      assert.equal(act.status, 200, JSON.stringify(act.json));
      assert.equal(act.json.ok, true);
      assert.equal(act.json.customer?.accountStatus, 'active');
      assert.equal(act.json.userActive, true, 'Response must confirm linked user account is active');

      if (usePg) {
        const uRow = await getPool().query(`SELECT is_active FROM users WHERE id = $1`, [custUserId]);
        assert.equal(uRow.rows[0]?.is_active, true);
        const cRow = await getPool().query(`SELECT account_status FROM customers WHERE id = $1`, [custId]);
        assert.equal(cRow.rows[0]?.account_status, 'active');
      } else {
        const db = readJsonDatabase();
        assert.equal(db.users.find((u: any) => u.id === custUserId)?.isActive, true);
        assert.equal(db.customers.find((c: any) => c.id === custId)?.accountStatus, 'active');
      }
    });

    await test(`[${label}] 4. Activated customer sees full storefront (groups, categories, products, prices, images) via sync/pull & products`, async () => {
      const login = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'cust_s30', password: 'CustomerPassword!123' },
      });
      assert.equal(login.status, 200, JSON.stringify(login.json));
      custToken = login.json.accessToken;
      assert.ok(custToken);

      const pull = await req(baseUrl, 'GET', '/api/sync/pull', { token: custToken });
      assert.equal(pull.status, 200, JSON.stringify(pull.json));
      assert.equal(pull.json.ok, true);
      assert.equal(pull.json.scope, 'customer');
      assert.equal(pull.json.delta, false);
      assert.ok(pull.json.serverTime);
      assert.ok(Array.isArray(pull.json.productGroups) && pull.json.productGroups.some((g: any) => g.id === groupId));
      assert.ok(Array.isArray(pull.json.categories) && pull.json.categories.some((c: any) => c.id === catId));
      assert.ok(Array.isArray(pull.json.products) && pull.json.products.length >= 1);

      const pulledProd = pull.json.products.find((p: any) => p.id === prodId);
      assert.ok(pulledProd, 'Activated customer must receive the product');
      assert.equal(pulledProd.name, 'زيت عباد الشمس 1 لتر');
      assert.ok(Number(pulledProd.sellingPrice) > 0, 'Product price must be visible by default when allowCustomerPriceView is omitted');
      assert.ok(pulledProd.imageUrl || pulledProd.image, 'Product must include image reference');
      assert.ok(pull.json.publishedStorefront !== undefined);
      assert.ok(pull.json.publishedMarketing !== undefined);

      baselineServerTime = pull.json.serverTime;
      baselineMarketingVer = Number(pull.json.publishedMarketing?.version || 0);

      const prodRes = await req(baseUrl, 'GET', '/api/products', { token: custToken });
      assert.equal(prodRes.status, 200);
      const listedProd = prodRes.json.products.find((p: any) => p.id === prodId);
      assert.ok(listedProd);
      assert.ok(Number(listedProd.sellingPrice) > 0, '/api/products must show price by default when allowCustomerPriceView is omitted');
    });

    await test(`[${label}] 5. Product, group & category image endpoints work via ?token=... (Windows/Android <img>)`, async () => {
      const prodImg = await fetch(`${baseUrl}/api/products/${encodeURIComponent(prodId)}/image?token=${encodeURIComponent(custToken)}`);
      assert.equal(prodImg.status, 200, `Product image failed with ${prodImg.status}`);
      assert.match(prodImg.headers.get('content-type') || '', /^image\/png/i);

      const grpImg = await fetch(`${baseUrl}/api/products/groups/${encodeURIComponent(groupId)}/image?token=${encodeURIComponent(custToken)}`);
      assert.equal(grpImg.status, 200, `Group image failed with ${grpImg.status}`);
      assert.match(grpImg.headers.get('content-type') || '', /^image\/png/i);

      const catImg = await fetch(`${baseUrl}/api/products/categories/${encodeURIComponent(catId)}/image?token=${encodeURIComponent(custToken)}`);
      assert.equal(catImg.status, 200, `Category image failed with ${catImg.status}`);
      assert.match(catImg.headers.get('content-type') || '', /^image\/png/i);
    });

    await test(`[${label}] 6. Delta sync (?since=...&marketingVersion=...) returns only modified records and skips unchanged marketing`, async () => {
      // Wait briefly so updatedAt timestamp strictly advances past baselineServerTime
      await sleep(30);
      const upd = await req(baseUrl, 'PUT', `/api/products/${encodeURIComponent(prodId)}`, {
        token: adminToken,
        body: { name: 'زيت عباد الشمس 1 لتر (محدث)', sellingPrice: 170 },
      });
      assert.equal(upd.status, 200, JSON.stringify(upd.json));

      const deltaUrl = `/api/sync/pull?since=${encodeURIComponent(baselineServerTime)}&marketingVersion=${baselineMarketingVer}`;
      const deltaPull = await req(baseUrl, 'GET', deltaUrl, { token: custToken });
      assert.equal(deltaPull.status, 200, JSON.stringify(deltaPull.json));
      assert.equal(deltaPull.json.delta, true);
      assert.equal(deltaPull.json.products.length, 1, 'Delta pull must return only updated product');
      assert.equal(deltaPull.json.products[0].id, prodId);
      assert.equal(deltaPull.json.products[0].name, 'زيت عباد الشمس 1 لتر (محدث)');
      if (baselineMarketingVer > 0) {
        assert.equal(deltaPull.json.publishedMarketing?.notModified, true);
      }

      // Immediately pulling again with new serverTime returns 0 changed products
      const emptyDelta = await req(
        baseUrl,
        'GET',
        `/api/sync/pull?since=${encodeURIComponent(deltaPull.json.serverTime)}&marketingVersion=${baselineMarketingVer}`,
        { token: custToken }
      );
      assert.equal(emptyDelta.status, 200);
      assert.equal(emptyDelta.json.delta, true);
      assert.equal(emptyDelta.json.products.length, 0, 'Unchanged delta pull must return 0 products');
    });

    await test(`[${label}] 7. Idempotent retry of general sync push op creates no duplicates`, async () => {
      const oosProd = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          name: 'صنف غير متوفر للتجربة',
          code: `OOS-${usePg ? 'PG' : 'JS'}-${Date.now()}`,
          category: 'زيوت الطعام',
          groupId,
          categoryId: catId,
          baseUnit: 'كرتونة',
          purchasePrice: 50,
          sellingPrice: 80,
          wholesaleVisible: true,
          retailVisible: true,
          stockPerWarehouse: { [whId]: 0 },
        },
      });
      assert.equal(oosProd.status, 201, JSON.stringify(oosProd.json));
      const oosProdId = oosProd.json.product.id;

      const opId = `IDEMP-AVAIL-${usePg ? 'PG' : 'JS'}-${Date.now()}`;
      const pushBody = {
        operations: [
          {
            operationId: opId,
            operationType: 'create_availability_request',
            deviceId: 'DEV-CUST-1',
            payload: {
              productId: oosProdId,
              productName: 'صنف غير متوفر للتجربة',
              requestedQty: 5,
              notes: 'طلب توفير اختباري',
            },
          },
        ],
      };

      const first = await req(baseUrl, 'POST', '/api/sync/push', { token: custToken, body: pushBody });
      assert.equal(first.status, 200, JSON.stringify(first.json));
      assert.equal(first.json.results?.[0]?.status, 'synced', JSON.stringify(first.json));

      const second = await req(baseUrl, 'POST', '/api/sync/push', { token: custToken, body: pushBody });
      assert.equal(second.status, 200, JSON.stringify(second.json));
      assert.equal(second.json.results?.[0]?.deduplicated, true, JSON.stringify(second.json));
    });

    await test(`[${label}] 8. Server strictly blocks ALL manual dispatch/transfer/custody ops on automatic POST /api/sync/push`, async () => {
      const blockedOps = [
        ...[...MANUAL_DISPATCH_HANDOFF_OPS].map((opType, idx) => ({
          operationId: `BLK-HO-${idx}-${usePg ? 'PG' : 'JS'}`,
          operationType: opType,
          holdForDispatchBatch: false, // Spoofed false — server must still block!
          payload: {},
        })),
        {
          operationId: `BLK-HOLD-${usePg ? 'PG' : 'JS'}`,
          operationType: 'create_sales_invoice',
          holdForDispatchBatch: true,
          payload: {},
        },
        {
          operationId: `BLK-BATCH-${usePg ? 'PG' : 'JS'}`,
          operationType: 'create_sales_invoice',
          dispatchBatchId: 'BATCH-MANUAL-99',
          payload: {},
        },
        {
          operationId: `BLK-UUID-${usePg ? 'PG' : 'JS'}`,
          operationType: 'create_sales_invoice',
          payload: { clientBatchUuid: 'batch-uuid-99' },
        },
        {
          operationId: `BLK-STAGE-${usePg ? 'PG' : 'JS'}`,
          operationType: 'create_sales_invoice',
          dispatchStage: 'جاهزة للإرسال',
          payload: {},
        },
        {
          operationId: `BLK-REP-TRF-${usePg ? 'PG' : 'JS'}`,
          operationType: 'stock_transfer_create',
          payload: { sourceRepId: 'REP-TEST-1', targetWarehouseId: whId },
        },
        {
          operationId: `BLK-REP-PUR-${usePg ? 'PG' : 'JS'}`,
          operationType: 'send_purchase_invoice',
          payload: { dispatchStatus: 'sent' },
        },
      ];

      const pushRes = await req(baseUrl, 'POST', '/api/sync/push', {
        token: repToken,
        body: { operations: blockedOps },
      });
      assert.equal(pushRes.status, 200, JSON.stringify(pushRes.json));
      assert.equal(pushRes.json.results.length, blockedOps.length);

      for (const result of pushRes.json.results) {
        assert.notEqual(result.status, 'synced', `Manual dispatch op ${result.operationId} MUST NOT be auto-synced`);
        assert.ok(
          result.code === 'MANUAL_DISPATCH_REQUIRED' || result.code === 'MANUAL_DISPATCH_BATCH_BOUND',
          `Expected MANUAL_DISPATCH_REQUIRED for ${result.operationId}, got ${JSON.stringify(result)}`
        );
      }
    });

    await test(`[${label}] 9. Admin->Rep delta sync propagates product price updates while leaving cashboxes, custody & invoices untouched`, async () => {
      const repBasePull = await req(baseUrl, 'GET', '/api/sync/pull', { token: repToken });
      assert.equal(repBasePull.status, 200, JSON.stringify(repBasePull.json));
      const repSince = repBasePull.json.serverTime;
      const beforeInvoicesCount = Array.isArray(repBasePull.json.invoices) ? repBasePull.json.invoices.length : 0;
      const beforeRepBalance = Number(repBasePull.json.representativeProfile?.currentBalance || 0);
      const beforeCashboxBalances = (repBasePull.json.cashboxes || []).map((c: any) => ({
        id: c.id,
        balance: Number(c.currentBalance || 0),
      }));

      await sleep(30);
      const adminUpd = await req(baseUrl, 'PUT', `/api/products/${encodeURIComponent(prodId)}`, {
        token: adminToken,
        body: { name: 'زيت عباد الشمس 1 لتر (سعر المندوب 10ث)', sellingPrice: 185 },
      });
      assert.equal(adminUpd.status, 200, JSON.stringify(adminUpd.json));

      const repDelta = await req(baseUrl, 'GET', `/api/sync/pull?since=${encodeURIComponent(repSince)}`, {
        token: repToken,
      });
      assert.equal(repDelta.status, 200, JSON.stringify(repDelta.json));
      assert.equal(repDelta.json.delta, true);
      assert.ok(
        Array.isArray(repDelta.json.products) && repDelta.json.products.some((p: any) => p.id === prodId && Number(p.sellingPrice) === 185),
        'Rep delta sync must receive updated product price from admin'
      );
      assert.equal(Number(repDelta.json.representativeProfile?.currentBalance || 0), beforeRepBalance);
      assert.equal((repDelta.json.invoices || []).length, 0, 'Unchanged invoices must not reappear or duplicate in delta pull');
      for (const prevCb of beforeCashboxBalances) {
        const afterCb = (repDelta.json.cashboxes || []).find((c: any) => c.id === prevCb.id);
        if (afterCb) {
          assert.equal(Number(afterCb.currentBalance || 0), prevCb.balance, 'Cashbox balance must remain unchanged after delta sync');
        }
      }

      // Subsequent unchanged delta returns 0 modified products and preserves invoice count
      const repEmptyDelta = await req(
        baseUrl,
        'GET',
        `/api/sync/pull?since=${encodeURIComponent(repDelta.json.serverTime)}`,
        { token: repToken }
      );
      assert.equal(repEmptyDelta.status, 200);
      assert.equal(repEmptyDelta.json.products.length, 0);
      assert.equal((repEmptyDelta.json.invoices || []).length, 0);
      assert.equal(beforeInvoicesCount, (await req(baseUrl, 'GET', '/api/sync/pull', { token: repToken })).json.invoices.length);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

try {
  await runPolicyUnitTests();

  // JSON Mode
  setInjectedPool(null);
  resetPgModeCache();
  await runModeSuite('JSON Mode');

  // PostgreSQL (pg-mem) Mode
  const memPool = createPgMemPool();
  setInjectedPool(memPool);
  resetPgModeCache();
  await initializeSchema();
  await runModeSuite('PostgreSQL (pg-mem) Mode');

  console.log(`\nALL ${passed} ACTIVATION & 10S DELTA AUTO-SYNC TESTS PASSED.`);
} finally {
  setInjectedPool(null);
  resetPgModeCache();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
