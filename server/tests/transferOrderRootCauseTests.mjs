import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_transfer_rc_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'transfer_order_root_cause_test_secret_2026_!#';

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache, isPgMode } = await import('../db/stores/mode.js');
const { readJsonDatabase, writeJsonDatabase } = await import('../db/jsonLedger.js');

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

await test('Settlement goods snapshot retains zero-balance products with opening, transfer-out or adjustment history in PostgreSQL and JSON', async () => {
  const storePath = path.join(process.cwd(), 'server/db/stores/transferSettlementStore.js');
  const source = fs.readFileSync(storePath, 'utf8');
  const expected = '(st && (st.openingQty > 0 || st.receivedQty > 0 || st.purchasedQty > 0 || st.soldQty > 0 || st.inboundReturnQty > 0 || st.outboundReturnQty > 0 || st.transferOutQty > 0 || Math.abs(st.adjustedQty) > 0))';
  assert.equal(source.split(expected).length - 1, 2, 'Both PostgreSQL and JSON goods snapshots must retain all movement-history categories');
});

await test('Pending rep operations are permission-gated and manual batch sending is representative-only', async () => {
  const storePath = path.join(process.cwd(), 'server/db/stores/transferSettlementStore.js');
  const source = fs.readFileSync(storePath, 'utf8');
  assert.ok(source.includes('function canViewRepPendingOperations(user)'), 'Pending summary must have a dedicated view policy');
  assert.ok(source.includes("hasGranularPerm(user, 'canViewRepCustody')") && source.includes("hasGranularPerm(user, 'canViewRepStatement')"), 'Staff summary access must require a relevant read permission');
  assert.ok(source.includes('if (!canViewRepPendingOperations(actor))'), 'Pending summary must enforce the read policy');
  assert.ok(source.includes("actor.role !== 'representative' || !hasGranularPerm(actor, 'canSend')"), 'Only an authorized representative may manually send their pending batch');
});

await test('Settlement batch list and detail endpoints require explicit staff view permission', async () => {
  const storePath = path.join(process.cwd(), 'server/db/stores/transferSettlementStore.js');
  const source = fs.readFileSync(storePath, 'utf8');
  assert.ok(source.includes('function canViewRepSettlementBatches(user)'), 'A dedicated settlement-view authorization policy must exist');
  assert.ok(source.includes("'canManageReps',\n    'canApproveRepCustody',\n    'canManageCashboxes',\n    'canManageTransfers',"), 'Staff access must require a relevant granular permission');
  assert.ok(source.includes('if (!canViewRepSettlementBatches(actor))'), 'Both list and detail reads must enforce the policy');
  assert.ok(source.includes('hasGranularPerm(user, permission)'), 'Permission checks must use the shared granular RBAC resolver');
});

await test('Settlement batch idempotency is scoped to the sending user in PostgreSQL and JSON', async () => {
  const storePath = path.join(process.cwd(), 'server/db/stores/transferSettlementStore.js');
  const source = fs.readFileSync(storePath, 'utf8');
  assert.ok(source.includes('idempotency_key IN ($1, $2) AND sender_user_id = $3'), 'PostgreSQL replay lookup must bind the idempotency key to its sender');
  assert.ok(source.includes('[scopedIdem, cleanIdem, actor.id]'), 'PostgreSQL must support scoped new keys and sender-bound legacy keys');
  assert.ok(source.includes('(b.idempotencyKey === scopedIdem || b.idempotencyKey === cleanIdem) && (b.senderUserId || b.sentByUserId) === actor.id'), 'JSON replay lookup must bind both new and legacy keys to their sender');
  assert.ok(source.includes('idempotencyKey: scopedIdem'), 'new JSON batches must persist a sender-scoped key');
});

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
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

function createPgMemPool({ onQuery } = {}) {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  const pgAdapter = db.adapters.createPg();
  const MemPool = pgAdapter.Pool;
  const memPool = new MemPool();

  const poolWrapper = {
    db,
    memPool,
    failHook: null,
    async query(sql, params) {
      if (typeof onQuery === 'function') onQuery(sql, params);
      if (poolWrapper.failHook) {
        const err = poolWrapper.failHook(sql, params);
        if (err) throw err;
      }
      return memPool.query(sql, params);
    },
    async connect() {
      const client = await memPool.connect();
      let txBackup = null;
      return {
        async query(sql, params) {
          const normalized = typeof sql === 'string' ? sql.trim().toUpperCase() : '';
          if (normalized === 'BEGIN') {
            txBackup = db.backup();
            return client.query(sql, params);
          }
          if (normalized === 'COMMIT') {
            const res = await client.query(sql, params);
            txBackup = null;
            return res;
          }
          if (normalized === 'ROLLBACK') {
            const res = await client.query(sql, params);
            if (txBackup) {
              txBackup.restore();
              txBackup = null;
            }
            return res;
          }
          if (typeof onQuery === 'function') onQuery(sql, params);
          if (poolWrapper.failHook) {
            const err = poolWrapper.failHook(sql, params);
            if (err) throw err;
          }
          return client.query(sql, params);
        },
        release() {
          txBackup = null;
          client.release();
        },
      };
    },
  };
  return poolWrapper;
}

async function getProductStock(baseUrl, token, productId, warehouseId) {
  const res = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token });
  assert.equal(res.status, 200);
  const p = res.json.data.products.find((x) => x.id === productId);
  assert.ok(p, `Product ${productId} must exist`);
  return Number(p.stockPerWarehouse?.[warehouseId] || 0);
}

async function runSuite(label, isPg, pgWrapper = null) {
  console.log(`\n=== ${label} ===`);
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    let adminToken = '';
    let viewerToken = '';
    let warehouseToken = '';
    let repToken = '';
    let whMainId = '';
    let whBranchId = '';
    let repId = '';
    let repVanWhId = '';
    let prodAId = '';
    let prodBId = '';

    await test(`${label} | setup admin, users, warehouses, rep & products`, async () => {
      const setup = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
        body: {
          username: 'rc_admin',
          password: 'StrongPassword#2026!',
          fullName: 'مدير اختبار التحويلات',
          phone: '01011000001',
        },
      });
      assert.equal(setup.status, 201, JSON.stringify(setup.json));
      adminToken = (
        await req(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'rc_admin', password: 'StrongPassword#2026!' },
        })
      ).json.accessToken;

      // Create viewer user (no transfer perms)
      const viewerRes = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          username: 'rc_viewer',
          password: 'StrongPassword#2026!',
          fullName: 'مشاهد فقط',
          phone: '01011000002',
          role: 'warehouse',
          permissions: {
            canView: true,
            canManageInventory: false,
            canCreateStockTransfer: false,
            canApproveStockTransfer: false,
            canExecuteStockTransfer: false,
            canManageTransfers: false,
            canManageReps: false,
          },
        },
      });
      assert.equal(viewerRes.status, 201, JSON.stringify(viewerRes.json));
      const viewerLogin = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'rc_viewer', password: 'StrongPassword#2026!' },
      });
      assert.equal(viewerLogin.status, 200);
      viewerToken = viewerLogin.json.accessToken;

      // Create warehouse user (has canCreateStockTransfer + canExecuteStockTransfer, NOT canManageTransfers)
      const whUserRes = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          username: 'rc_warehouse',
          password: 'StrongPassword#2026!',
          fullName: 'أمين مخزن',
          phone: '01011000003',
          role: 'warehouse',
        },
      });
      assert.equal(whUserRes.status, 201, JSON.stringify(whUserRes.json));
      const whLogin = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'rc_warehouse', password: 'StrongPassword#2026!' },
      });
      assert.equal(whLogin.status, 200);
      warehouseToken = whLogin.json.accessToken;

      // Create representative user & profile
      const repUserRes = await req(baseUrl, 'POST', '/api/admin/users', {
        token: adminToken,
        body: {
          username: 'rc_rep1',
          password: 'StrongPassword#2026!',
          fullName: 'مندوب أول',
          role: 'representative',
          phone: '01011223344',
        },
      });
      assert.equal(repUserRes.status, 201, JSON.stringify(repUserRes.json));
      const repLogin = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: 'rc_rep1', password: 'StrongPassword#2026!' },
      });
      assert.equal(repLogin.status, 200);
      repToken = repLogin.json.accessToken;

      // Create two warehouses
      const w1 = await req(baseUrl, 'POST', '/api/inventory/warehouses', {
        token: adminToken,
        body: { name: 'المخزن الرئيسي اختبار', code: 'RC-WH-1', isDefault: true },
      });
      assert.ok(w1.status === 200 || w1.status === 201, `w1 status ${w1.status}`);
      whMainId = w1.json.warehouse?.id || w1.json.id;

      const w2 = await req(baseUrl, 'POST', '/api/inventory/warehouses', {
        token: adminToken,
        body: { name: 'مخزن الفرع الثاني', code: 'RC-WH-2' },
      });
      assert.ok(w2.status === 200 || w2.status === 201, `w2 status ${w2.status}`);
      whBranchId = w2.json.warehouse?.id || w2.json.id;

      // Fetch rep profile from bootstrap
      const boot = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
      assert.equal(boot.status, 200);
      const repRow = (boot.json.data.representatives || []).find((r) => r.userId === repUserRes.json.user.id || r.username === 'rc_rep1' || r.name === 'مندوب أول');
      if (repRow) {
        repId = repRow.id;
        repVanWhId = repRow.vanWarehouseId || '';
      } else {
        const repCreate = await req(baseUrl, 'POST', '/api/representatives', {
          token: adminToken,
          body: { name: 'مندوب أول', phone: '01011223344', userId: repUserRes.json.user.id },
        });
        assert.ok(repCreate.status === 200 || repCreate.status === 201, `repCreate ${repCreate.status}`);
        repId = repCreate.json.representative?.id || repCreate.json.id;
        repVanWhId = repCreate.json.representative?.vanWarehouseId || '';
      }

      // Create two products with stock in whMainId
      const pA = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          name: 'صنف اختبار أ',
          code: 'RC-PROD-A',
          baseUnit: 'قطعة',
          purchasePrice: 50,
          salePrice: 70,
          stockPerWarehouse: { [whMainId]: 100, [whBranchId]: 0 },
        },
      });
      assert.ok(pA.status === 200 || pA.status === 201, `pA status ${pA.status}`);
      prodAId = pA.json.product?.id || pA.json.id;

      const pB = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          name: 'صنف اختبار ب',
          code: 'RC-PROD-B',
          baseUnit: 'قطعة',
          purchasePrice: 30,
          salePrice: 45,
          stockPerWarehouse: { [whMainId]: 40, [whBranchId]: 5 },
        },
      });
      assert.ok(pB.status === 200 || pB.status === 201, `pB status ${pB.status}`);
      prodBId = pB.json.product?.id || pB.json.id;
    });

    await test(`${label} | 1. Single-item transfer creation (stock_transfers & rep_item_transfers)`, async () => {
      const stRes = await req(baseUrl, 'POST', '/api/stock-transfers', {
        token: warehouseToken,
        headers: { 'Idempotency-Key': `st-single-${label}` },
        body: {
          sourceWarehouseId: whMainId,
          targetWarehouseId: whBranchId,
          notes: 'تحويل صنف واحد',
          items: [{ productId: prodAId, requestedQty: 5, unit: 'قطعة' }],
        },
      });
      assert.equal(stRes.status, 201, JSON.stringify(stRes.json));
      assert.equal(stRes.json.transfer.status, 'draft');
      assert.equal(stRes.json.transfer.items.length, 1);

      const rtRes = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
        token: adminToken,
        headers: { 'Idempotency-Key': `rt-single-${label}` },
        body: {
          representativeId: repId,
          sourceWarehouseId: whMainId,
          transferMode: 'custody_dispatch',
          items: [{ productId: prodAId, requestedQty: 3, unit: 'قطعة' }],
        },
      });
      assert.equal(rtRes.status, 201, JSON.stringify(rtRes.json));
      assert.equal(rtRes.json.request.items.length, 1);
    });

    await test(`${label} | 2. Multi-item transfer creation + 2-stage manual send/receive & reverse`, async () => {
      const srcABefore = await getProductStock(baseUrl, adminToken, prodAId, whMainId);
      const srcBBefore = await getProductStock(baseUrl, adminToken, prodBId, whMainId);

      // Dispatch multi-item transfer to rep (two-stage manual send -> NOT received until receiver confirms)
      const createRes = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
        token: adminToken,
        headers: { 'Idempotency-Key': `rt-multi-${label}` },
        body: {
          representativeId: repId,
          sourceWarehouseId: whMainId,
          transferMode: 'custody_dispatch',
          notes: 'تحويل متعدد الأصناف',
          items: [
            { productId: prodAId, requestedQty: 10, unit: 'قطعة' },
            { productId: prodBId, requestedQty: 6, unit: 'قطعة' },
          ],
        },
      });
      assert.equal(createRes.status, 201, JSON.stringify(createRes.json));
      const transferId = createRes.json.request.id;
      repVanWhId = createRes.json.request.targetWarehouseId || repVanWhId;
      assert.ok(repVanWhId, 'Target van warehouse must be assigned');

      // Before dispatch confirmation (status pending), stock must NOT be deducted yet
      assert.equal(await getProductStock(baseUrl, adminToken, prodAId, whMainId), srcABefore);

      // Manual send / execute dispatch
      const sendRes = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${transferId}/status`, {
        token: adminToken,
        headers: { 'Idempotency-Key': `rt-multi-send-${label}` },
        body: { status: 'executed', notes: 'إرسال يدوي' },
      });
      assert.equal(sendRes.status, 200, JSON.stringify(sendRes.json));
      assert.equal(sendRes.json.request?.status ?? sendRes.json.transfer?.status ?? sendRes.json.status, 'executed');

      // Source deducted, target NOT yet credited (in-transit until receiver confirms!)
      assert.equal(await getProductStock(baseUrl, adminToken, prodAId, whMainId), srcABefore - 10);
      assert.equal(await getProductStock(baseUrl, adminToken, prodBId, whMainId), srcBBefore - 6);
      assert.equal(await getProductStock(baseUrl, adminToken, prodAId, repVanWhId), 0);
      assert.equal(await getProductStock(baseUrl, adminToken, prodBId, repVanWhId), 0);

      // Receiver confirms receipt manually
      const recvRes = await req(baseUrl, 'POST', `/api/inventory/rep-item-transfers/${transferId}/status`, {
        token: repToken,
        headers: { 'Idempotency-Key': `rt-multi-recv-${label}` },
        body: { status: 'received', receivedItems: [{ productId: prodAId, unit: 'قطعة', actualReceivedQty: 10 }, { productId: prodBId, unit: 'قطعة', actualReceivedQty: 6 }], notes: 'تم الاستلام يدوياً' },
      });
      assert.equal(recvRes.status, 200, JSON.stringify(recvRes.json));
      assert.equal(recvRes.json.request?.status ?? recvRes.json.transfer?.status ?? recvRes.json.status, 'received');

      // Now target van has exact stock, source NOT double-deducted
      assert.equal(await getProductStock(baseUrl, adminToken, prodAId, whMainId), srcABefore - 10);
      assert.equal(await getProductStock(baseUrl, adminToken, prodAId, repVanWhId), 10);
      assert.equal(await getProductStock(baseUrl, adminToken, prodBId, repVanWhId), 6);

      // Reverse flow: custody return request -> admin approves (returns stock from van to main warehouse)
      const retCreate = await req(baseUrl, 'POST', '/api/inventory/rep-custody/return-requests', {
        token: repToken,
        headers: { 'Idempotency-Key': `ret-req-${label}` },
        body: {
          targetWarehouseId: whMainId,
          notes: 'مرتجع عهدة اختباري',
          items: [
            { productId: prodAId, quantity: 4, unit: 'قطعة' },
          ],
        },
      });
      assert.equal(retCreate.status, 201, JSON.stringify(retCreate.json));
      const retId = retCreate.json.request.id;

      // Before approval, van still holds 10
      assert.equal(await getProductStock(baseUrl, adminToken, prodAId, repVanWhId), 10);

      const retApprove = await req(baseUrl, 'POST', `/api/inventory/rep-custody/return-requests/${retId}/approve`, {
        token: adminToken,
        headers: { 'Idempotency-Key': `ret-app-${label}` },
        body: { notes: 'اعتماد المرتجع' },
      });
      assert.equal(retApprove.status, 200, JSON.stringify(retApprove.json));
      assert.equal(await getProductStock(baseUrl, adminToken, prodAId, repVanWhId), 6);
      assert.equal(await getProductStock(baseUrl, adminToken, prodAId, whMainId), srcABefore - 6);
    });

    await test(`${label} | 3. Insufficient stock rejected cleanly without modifying stock`, async () => {
      const beforeA = await getProductStock(baseUrl, adminToken, prodAId, whMainId);
      const createRes = await req(baseUrl, 'POST', '/api/stock-transfers', {
        token: adminToken,
        body: {
          sourceWarehouseId: whMainId,
          targetWarehouseId: whBranchId,
          items: [{ productId: prodAId, requestedQty: 99999, unit: 'قطعة' }],
        },
      });
      assert.equal(createRes.status, 201);
      const id = createRes.json.transfer.id;
      const sub = await req(baseUrl, 'POST', `/api/stock-transfers/${id}/submit`, { token: adminToken });
      assert.equal(sub.status, 200);
      const appRes = await req(baseUrl, 'POST', `/api/stock-transfers/${id}/approve`, { token: adminToken, body: {} });
      assert.equal(appRes.status, 200);
      const execRes = await req(baseUrl, 'POST', `/api/stock-transfers/${id}/execute`, { token: adminToken });
      assert.equal(execRes.status, 409, JSON.stringify(execRes.json));
      assert.equal(await getProductStock(baseUrl, adminToken, prodAId, whMainId), beforeA);
    });

    await test(`${label} | 4. Unauthorized users receive 403 (viewer & warehouse on rep-item-transfers)`, async () => {
      const v1 = await req(baseUrl, 'POST', '/api/stock-transfers', {
        token: viewerToken,
        body: {
          sourceWarehouseId: whMainId,
          targetWarehouseId: whBranchId,
          items: [{ productId: prodAId, requestedQty: 1, unit: 'قطعة' }],
        },
      });
      assert.equal(v1.status, 403);

      const v2 = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
        token: viewerToken,
        body: {
          representativeId: repId,
          sourceWarehouseId: whMainId,
          transferMode: 'custody_dispatch',
          items: [{ productId: prodAId, requestedQty: 1, unit: 'قطعة' }],
        },
      });
      assert.equal(v2.status, 403);

      // Warehouse role lacks canManageTransfers / canManageReps -> expected 403 (not 500)
      const whRep = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
        token: warehouseToken,
        body: {
          representativeId: repId,
          sourceWarehouseId: whMainId,
          transferMode: 'custody_dispatch',
          items: [{ productId: prodAId, requestedQty: 1, unit: 'قطعة' }],
        },
      });
      assert.equal(whRep.status, 403);
    });

    await test(`${label} | 5. Idempotency replay & malformed idempotencyKey / productId guards`, async () => {
      const idem = `idem-dedup-rc-${label}`;
      const r1 = await req(baseUrl, 'POST', '/api/stock-transfers', {
        token: adminToken,
        headers: { 'Idempotency-Key': idem },
        body: {
          sourceWarehouseId: whMainId,
          targetWarehouseId: whBranchId,
          items: [{ productId: prodAId, requestedQty: 2, unit: 'قطعة' }],
        },
      });
      assert.equal(r1.status, 201);

      const r2 = await req(baseUrl, 'POST', '/api/stock-transfers', {
        token: adminToken,
        headers: { 'Idempotency-Key': idem },
        body: {
          sourceWarehouseId: whMainId,
          targetWarehouseId: whBranchId,
          items: [{ productId: prodAId, requestedQty: 2, unit: 'قطعة' }],
        },
      });
      assert.equal(r2.status, 200);
      assert.equal(r2.json.deduplicated, true);
      assert.equal(r2.json.transfer.id, r1.json.transfer.id);

      // Non-string idempotencyKey object must NOT collide as "[object Object]" or crash with 500
      const objIdem1 = await req(baseUrl, 'POST', '/api/stock-transfers', {
        token: adminToken,
        body: {
          idempotencyKey: { foo: 'bar' },
          sourceWarehouseId: whMainId,
          targetWarehouseId: whBranchId,
          items: [{ productId: prodAId, requestedQty: 1, unit: 'قطعة' }],
        },
      });
      assert.equal(objIdem1.status, 201, JSON.stringify(objIdem1.json));
      const objIdem2 = await req(baseUrl, 'POST', '/api/stock-transfers', {
        token: adminToken,
        body: {
          idempotencyKey: { baz: 'qux' },
          sourceWarehouseId: whMainId,
          targetWarehouseId: whBranchId,
          items: [{ productId: prodAId, requestedQty: 1, unit: 'قطعة' }],
        },
      });
      assert.equal(objIdem2.status, 201);
      assert.notEqual(objIdem2.json.transfer.id, objIdem1.json.transfer.id);

      // Invalid productId type returns clean 400 (never 500)
      const badProd1 = await req(baseUrl, 'POST', '/api/stock-transfers', {
        token: adminToken,
        body: {
          sourceWarehouseId: whMainId,
          targetWarehouseId: whBranchId,
          items: [{ productId: { bad: 1 }, quantity: 1 }],
        },
      });
      assert.equal(badProd1.status, 400, JSON.stringify(badProd1.json));

      const badProd2 = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
        token: adminToken,
        body: {
          representativeId: repId,
          sourceWarehouseId: whMainId,
          items: [{ productId: '', quantity: 1 }],
        },
      });
      assert.equal(badProd2.status, 400, JSON.stringify(badProd2.json));
    });

    await test(`${label} | 6. Offline queue /api/sync/push replay creates transfer exactly once`, async () => {
      const opId = `OP-RC-SYNC-${label}`;
      const ops = [
        {
          operationId: opId,
          operationType: 'stock_transfer_create',
          payload: {
            sourceWarehouseId: whMainId,
            targetWarehouseId: whBranchId,
            notes: 'تحويل من طابور الأوفلاين',
            items: [{ productId: prodBId, requestedQty: 2, unit: 'قطعة' }],
          },
        },
      ];
      const blockedPush = await req(baseUrl, 'POST', '/api/sync/push', {
        token: adminToken,
        body: { operations: ops },
      });
      assert.equal(blockedPush.status, 200, JSON.stringify(blockedPush.json));
      assert.equal(blockedPush.json.results[0].status, 'failed', JSON.stringify(blockedPush.json.results[0]));
      assert.equal(blockedPush.json.results[0].code, 'AUTO_TECHNICAL_SYNC_BLOCKED');

      const push1 = await req(baseUrl, 'POST', '/api/sync/send', {
        token: adminToken,
        body: { operations: ops },
      });
      assert.equal(push1.status, 200, JSON.stringify(push1.json));
      assert.equal(push1.json.results[0].status, 'synced', JSON.stringify(push1.json.results[0]));

      const listAfter1 = await req(baseUrl, 'GET', '/api/stock-transfers', { token: adminToken });
      const matching1 = listAfter1.json.transfers.filter((t) => t.notes === 'تحويل من طابور الأوفلاين');
      assert.equal(matching1.length, 1);

      // Re-send same operationId via manual /api/sync/send -> zero duplicate transfers
      const push2 = await req(baseUrl, 'POST', '/api/sync/send', {
        token: adminToken,
        body: { operations: ops },
      });
      assert.equal(push2.status, 200);
      assert.equal(push2.json.results[0].deduplicated, true);
      const listAfter2 = await req(baseUrl, 'GET', '/api/stock-transfers', { token: adminToken });
      const matching2 = listAfter2.json.transfers.filter((t) => t.notes === 'تحويل من طابور الأوفلاين');
      assert.equal(matching2.length, 1);
    });

    if (isPg && pgWrapper) {
      await test(`${label} | 7. PG mid-transaction failure rolls back atomically (no partial rows or stock deduction)`, async () => {
        const beforeA = await getProductStock(baseUrl, adminToken, prodAId, whMainId);
        const beforeCountRes = await pgWrapper.memPool.query('SELECT COUNT(*)::int AS c FROM stock_transfer_requests');
        const beforeCount = Number(beforeCountRes.rows[0].c);

        // Inject failure on inserting stock_transfer_request_items
        pgWrapper.failHook = (sql) => {
          if (typeof sql === 'string' && sql.includes('INSERT INTO stock_transfer_request_items')) {
            const err = new Error('SIMULATED_MID_TX_DISCONNECT');
            err.code = '57P01';
            return err;
          }
          return null;
        };

        let failedRes;
        try {
          failedRes = await req(baseUrl, 'POST', '/api/stock-transfers', {
            token: adminToken,
            body: {
              sourceWarehouseId: whMainId,
              targetWarehouseId: whBranchId,
              notes: 'SHOULD_ROLLBACK',
              items: [{ productId: prodAId, requestedQty: 3, unit: 'قطعة' }],
            },
          });
        } finally {
          pgWrapper.failHook = null;
        }
        assert.ok(failedRes.status >= 500, `Expected 5xx on mid-tx error, got ${failedRes.status}`);

        const afterCountRes = await pgWrapper.memPool.query('SELECT COUNT(*)::int AS c FROM stock_transfer_requests');
        assert.equal(Number(afterCountRes.rows[0].c), beforeCount, 'Header row must be rolled back');
        assert.equal(await getProductStock(baseUrl, adminToken, prodAId, whMainId), beforeA, 'Stock must remain untouched');
      });

      await test(`${label} | 8. PG rep_custody_return_requests sequence-lag recovery creates unique request_number`, async () => {
        // Rewind sequence below max existing request_number
        await pgWrapper.memPool.query("SELECT setval('seq_rep_custody_return_req_no', 1, false)");
        const r = await req(baseUrl, 'POST', '/api/inventory/rep-custody/return-requests', {
          token: repToken,
          headers: { 'Idempotency-Key': `ret-seq-lag-${Date.now()}` },
          body: {
            targetWarehouseId: whMainId,
            notes: 'اختبار تعافي تسلسل المرتجعات',
            items: [{ productId: prodAId, quantity: 1, unit: 'قطعة' }],
          },
        });
        assert.equal(r.status, 201, JSON.stringify(r.json));
        assert.ok(r.json.request?.requestNumber, 'Should generate valid requestNumber after sequence recovery');
      });
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function runLegacySchemaRepairTest() {
  console.log('\n=== Legacy Transfer Schema Repair Verification (pg-mem) ===');
  await test('initializeSchema repairs missing transfer columns before completeness verification', async () => {
    const pgWrapper = createPgMemPool();
    setInjectedPool(pgWrapper);
    resetPgModeCache();
    // Pre-create minimal legacy tables missing newer columns
    await pgWrapper.memPool.query(`
      CREATE TABLE rep_item_transfers (
        id VARCHAR(64) PRIMARY KEY,
        request_number VARCHAR(64) NOT NULL,
        date DATE,
        representative_id VARCHAR(64),
        representative_name TEXT,
        source_warehouse_id VARCHAR(64),
        source_warehouse_name TEXT,
        target_warehouse_id VARCHAR(64),
        target_warehouse_name TEXT,
        status VARCHAR(32),
        notes TEXT,
        requested_by TEXT,
        created_by TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE stock_transfer_requests (
        id VARCHAR(64) PRIMARY KEY,
        transfer_number VARCHAR(64) NOT NULL,
        date DATE,
        source_warehouse_id VARCHAR(64),
        source_warehouse_name TEXT,
        target_warehouse_id VARCHAR(64),
        target_warehouse_name TEXT,
        status VARCHAR(32),
        created_by TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    const initResult = await initializeSchema();
    assert.ok(initResult, 'initializeSchema() must succeed without completeness errors on legacy transfer tables');
    // Verify repaired columns exist by querying them directly
    await pgWrapper.memPool.query(
      'SELECT actor_identity_id, actor_employee_id, acting_role, sent_by, sent_at, dispatched_by, dispatched_at, duration_ms, received_by, received_at, confirmed_by_user_id, confirmation_notes FROM rep_item_transfers LIMIT 1'
    );
    await pgWrapper.memPool.query(
      'SELECT transfer_type, reason, notes, rejection_reason, created_by_user_id, submitted_at, approved_by_user_id, approved_by, approved_at, executed_by_user_id, executed_by, executed_at, updated_at, idempotency_key FROM stock_transfer_requests LIMIT 1'
    );
    setInjectedPool(null);
    resetPgModeCache();
  });
}

try {
  // 1. JSON Ledger Mode
  setInjectedPool(null);
  resetPgModeCache();
  assert.equal(await isPgMode(), false);
  const existing = readJsonDatabase();
  if (existing) writeJsonDatabase(existing);
  await runSuite('JSON_LEDGER', false);

  // 2. PG Mode (pg-mem)
  const pgDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_transfer_rc_pg_'));
  process.env.AWLAD_DATA_DIR = pgDataDir;
  const pgWrapper = createPgMemPool();
  setInjectedPool(pgWrapper);
  resetPgModeCache();
  await initializeSchema();
  assert.equal(await isPgMode(), true);
  await runSuite('PG_MEM', true, pgWrapper);
  setInjectedPool(null);
  resetPgModeCache();
  fs.rmSync(pgDataDir, { recursive: true, force: true });

  // 3. Legacy schema repair check
  await runLegacySchemaRepairTest();

  console.log(`\nALL TRANSFER ROOT-CAUSE TESTS PASSED: ${passed}`);
} finally {
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
