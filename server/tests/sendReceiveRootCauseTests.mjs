import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

// Isolate data directory & force clean PG test mode via injected pg-mem pool
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_send_receive_rc_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'tejarty_root_cause_test_secret_2026';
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
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { errorMiddleware } = await import('../middleware/auth.js');
const { classifyAndLogSyncError } = await import('../db/stores/syncDispatchStore.js');
const { AppError } = await import('../utils/errors.js');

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

  let faultHook = null;

  const wrapQuery = (target, getTxHandlers) => async (sql, params) => {
    const normalized = typeof sql === 'string' ? sql.trim().toUpperCase().replace(/;+$/, '') : '';
    if (typeof faultHook === 'function') {
      const override = faultHook(String(sql || ''), params);
      if (override === 'throw' || override instanceof Error) {
        throw override instanceof Error ? override : new Error('Injected fault');
      }
      if (override && typeof override.then === 'function') {
        return override;
      }
    }
    const tx = getTxHandlers ? getTxHandlers() : null;
    if (tx && normalized === 'BEGIN') {
      tx.begin();
      return target.query(sql, params);
    }
    if (tx && normalized === 'COMMIT') {
      const res = await target.query(sql, params);
      tx.commit();
      return res;
    }
    if (tx && normalized === 'ROLLBACK') {
      const res = await target.query(sql, params);
      tx.rollback();
      return res;
    }
    return target.query(sql, params);
  };

  return {
    setFaultHook(fn) {
      faultHook = fn;
    },
    clearFaultHook() {
      faultHook = null;
    },
    query: wrapQuery(memPool, null),
    async connect() {
      const client = await memPool.connect();
      let txBackup = null;
      const txHandlers = {
        begin() {
          txBackup = db.backup();
        },
        commit() {
          txBackup = null;
        },
        rollback() {
          if (txBackup) {
            txBackup.restore();
            txBackup = null;
          }
        },
      };
      return {
        query: wrapQuery(client, () => txHandlers),
        release() {
          txBackup = null;
          client.release();
        },
      };
    },
  };
}

function captureConsoleError() {
  const logs = [];
  const orig = console.error;
  console.error = (...args) => {
    logs.push(args);
  };
  return {
    logs,
    restore() {
      console.error = orig;
    },
  };
}

console.log('\n=== TEJARTY Send/Receive Root-Cause Regression Suite (pg-mem) ===');

// ---------------------------------------------------------------------------
// 1. Unit tests for classifyAndLogSyncError & global errorMiddleware
// ---------------------------------------------------------------------------
await test('1. classifyAndLogSyncError maps PG codes safely, preserves AppError errorRef, never leaks secrets', async () => {
  const cap = captureConsoleError();
  try {
    const dup = classifyAndLogSyncError({
      err: Object.assign(new Error('duplicate key value violates unique constraint password=supersecret'), { code: '23505', constraint: 'idx_test' }),
      route: 'POST /api/sync/dispatches',
      stage: 'persist_dispatch_batch',
      recordId: 'BAT-1',
    });
    assert.equal(dup.code, 'CONFLICT_DUPLICATE');
    assert.ok(dup.errorRef?.startsWith('ERR-'));
    assert.ok(!dup.error.includes('password'));
    assert.ok(!dup.error.includes('duplicate key'));

    const fk = classifyAndLogSyncError({ err: Object.assign(new Error('fk'), { code: '23503' }), route: 'r', stage: 's' });
    assert.equal(fk.code, 'REFERENCE_CONFLICT');

    const chk = classifyAndLogSyncError({ err: Object.assign(new Error('chk'), { code: '23514' }), route: 'r', stage: 's' });
    assert.equal(chk.code, 'CONSTRAINT_VALIDATION_ERROR');

    const len = classifyAndLogSyncError({ err: Object.assign(new Error('too long'), { code: '22001' }), route: 'r', stage: 's' });
    assert.equal(len.code, 'INVALID_INPUT');

    const ser = classifyAndLogSyncError({ err: Object.assign(new Error('deadlock'), { code: '40P01' }), route: 'r', stage: 's' });
    assert.equal(ser.code, 'CONCURRENT_CONFLICT');

    const appErr = new AppError(500, 'تعذر حفظ دفعة الإرسال', 'DISPATCH_BATCH_SAVE_FAILED', { errorRef: 'ERR-TEST-REF' });
    const mappedApp = classifyAndLogSyncError({ err: appErr, route: 'r', stage: 's' });
    assert.equal(mappedApp.code, 'DISPATCH_BATCH_SAVE_FAILED');
    assert.equal(mappedApp.errorRef, 'ERR-TEST-REF');
    assert.equal(mappedApp.error, 'تعذر حفظ دفعة الإرسال');

    const unk = classifyAndLogSyncError({
      err: new Error('SELECT * FROM users WHERE password_hash = $1 -- boom'),
      route: 'POST /api/sync/push',
      stage: 'apply',
      fallbackMessage: 'تعذر تنفيذ العملية على السيرفر',
      fallbackCode: 'SYNC_OP_FAILED',
    });
    assert.equal(unk.code, 'SYNC_OP_FAILED');
    assert.ok(unk.error.includes(unk.errorRef));
    assert.ok(!unk.error.includes('SELECT'));
    assert.ok(!unk.error.includes('password_hash'));
  } finally {
    cap.restore();
  }
});

await test('2. errorMiddleware logs SCHEMA_MISMATCH (42703) / TX_ABORTED (25P02) & req.params.batchId safely', async () => {
  const cap = captureConsoleError();
  try {
    const makeMockRes = () => {
      const state = { statusCode: 200, body: null };
      return {
        state,
        status(c) {
          state.statusCode = c;
          return this;
        },
        json(b) {
          state.body = b;
          return this;
        },
      };
    };

    const res42703 = makeMockRes();
    errorMiddleware(
      Object.assign(new Error('column "received_device_id" does not exist'), { code: '42703' }),
      { method: 'POST', originalUrl: '/api/sync/dispatches/BATCH-99/confirm-receipt', params: { batchId: 'BATCH-99' }, body: {} },
      res42703,
      () => {}
    );
    assert.equal(res42703.state.statusCode, 500);
    assert.equal(res42703.state.body.code, 'INTERNAL_ERROR');
    assert.equal(res42703.state.body.error, 'حدث خطأ داخلي في الخادم');
    assert.ok(res42703.state.body.errorRef?.startsWith('ERR-'));
    assert.ok(!res42703.state.body.error.includes('received_device_id'));

    const logged1 = cap.logs[0]?.[1];
    assert.equal(logged1?.errorCategory, 'SCHEMA_MISMATCH');
    assert.equal(logged1?.recordId, 'BATCH-99');
    assert.equal(logged1?.stage, 'express_global_error_handler');

    const res25P02 = makeMockRes();
    errorMiddleware(
      Object.assign(new Error('current transaction is aborted'), { code: '25P02' }),
      { method: 'POST', originalUrl: '/api/sync/dispatches', params: {}, body: { clientBatchUuid: 'CB-UUID-77' } },
      res25P02,
      () => {}
    );
    const logged2 = cap.logs[1]?.[1];
    assert.equal(logged2?.errorCategory, 'TX_ABORTED');
    assert.equal(logged2?.recordId, 'CB-UUID-77');
  } finally {
    cap.restore();
  }
});

// ---------------------------------------------------------------------------
// 2. Schema drift upgrade test (missing 3 columns + lagging seq_sync_dispatch_no)
// ---------------------------------------------------------------------------
await test('3. initializeSchema upgrades legacy sync_dispatch_batches missing 3 columns and repairs seq_sync_dispatch_no lag', async () => {
  const pool = createPgMemPool();
  // Create a minimal legacy sync_dispatch_batches table lacking received_device_id, discrepancy_details, rejection_reason
  await pool.query(`
    CREATE TABLE sync_dispatch_batches (
      id VARCHAR(64) PRIMARY KEY,
      batch_number VARCHAR(48) UNIQUE NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(`
    INSERT INTO sync_dispatch_batches (id, batch_number) VALUES ('legacy-1', 'DSP-000042');
  `);

  setInjectedPool(pool);
  resetPgModeCache();
  await initializeSchema();

  const colRes = await pool.query(`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_name = 'sync_dispatch_batches'
  `);
  const cols = new Set(colRes.rows.map((r) => String(r.column_name).toLowerCase()));
  assert.ok(cols.has('received_device_id'), 'received_device_id must be added on upgrade');
  assert.ok(cols.has('discrepancy_details'), 'discrepancy_details must be added on upgrade');
  assert.ok(cols.has('rejection_reason'), 'rejection_reason must be added on upgrade');

  // Verify sequence exists and yields > 42
  const seqRes = await pool.query(`SELECT nextval('seq_sync_dispatch_no') AS n`);
  assert.ok(Number(seqRes.rows[0].n) > 42, `Expected seq_sync_dispatch_no > 42, got ${seqRes.rows[0].n}`);
});

// ---------------------------------------------------------------------------
// 3. Full HTTP + pg-mem integration suite
// ---------------------------------------------------------------------------
const mainPool = createPgMemPool();
setInjectedPool(mainPool);
resetPgModeCache();
await initializeSchema();

const app = createApiApp();
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;

try {
  let adminToken = '';
  let adminUserId = '';
  let repToken = '';
  let repUserId = '';
  let repProfile = null;
  let customerToken = '';
  let mainWhId = '';
  let cashboxId = '';
  let product1 = null;
  let customer1 = null;

  await test('4. Bootstrap admin, rep, customer user, product, stock, and cashbox', async () => {
    const bootAdmin = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: {
        fullName: 'طارق المدير',
        username: 'rc_admin',
        password: 'AdminPassword!2026',
        phone: '01010000101',
      },
    });
    assert.equal(bootAdmin.status, 201);
    adminUserId = bootAdmin.json.user.id;

    const loginAdmin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'rc_admin', password: 'AdminPassword!2026' },
    });
    assert.equal(loginAdmin.status, 200);
    adminToken = loginAdmin.json.accessToken;

    const boot = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
    assert.equal(boot.status, 200);
    mainWhId = boot.json.data.warehouses[0].id;
    cashboxId = boot.json.data.cashboxes[0].id;

    const dep = await req(baseUrl, 'POST', '/api/admin/cash-operations', {
      token: adminToken,
      body: {
        type: 'cash_deposit',
        cashboxId,
        amount: 20000,
        category: 'تغذية اختبارية',
        notes: 'رصيد اختباري',
      },
    });
    assert.ok([200, 201].includes(dep.status));

    const uRep = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        fullName: 'مندوب الاختبار',
        username: 'rc_rep',
        password: 'RepPassword!2026',
        phone: '01020000102',
        role: 'representative',
        jobTitle: 'مندوب مبيعات',
        permissions: {
          canView: true,
          canAdd: true,
          canEdit: true,
          canManageSales: true,
          canCreatePurchase: true,
          canManageTransfers: true,
          canSend: true,
          canReceive: true,
        },
      },
    });
    assert.equal(uRep.status, 201);
    repUserId = uRep.json.user.id;

    const rProf = await req(baseUrl, 'POST', '/api/admin/representatives', {
      token: adminToken,
      body: {
        userId: repUserId,
        name: 'مندوب الاختبار',
        phone: '01020000102',
        vehicleNumber: 'أ ب ج 111',
        openingBalance: 0,
      },
    });
    assert.equal(rProf.status, 201);
    repProfile = rProf.json.representative;
    const bootAfterRep = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
    const fullRep = bootAfterRep.json.data.representatives.find((r) => r.id === repProfile.id);
    if (fullRep?.warehouseId) repProfile.warehouseId = fullRep.warehouseId;
    if (!repProfile.warehouseId) {
      const van = bootAfterRep.json.data.warehouses.find((w) => w.type === 'van' || w.representativeId === repProfile.id);
      repProfile.warehouseId = van?.id || '';
    }

    const loginRep = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'rc_rep', password: 'RepPassword!2026' },
    });
    assert.equal(loginRep.status, 200);
    repToken = loginRep.json.accessToken;

    const custRes = await req(baseUrl, 'POST', '/api/customers', {
      token: adminToken,
      body: {
        code: 'CUST-RC-1',
        name: 'محل النور التجاري',
        phone: '01055554444',
        address: 'القاهرة',
        openingBalance: 0,
        allowedRepIds: [repProfile.id],
      },
    });
    assert.equal(custRes.status, 201, `customer create failed: ${custRes.status} ${JSON.stringify(custRes.json)}`);
    customer1 = custRes.json.customer;

    const custUser = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        fullName: 'عميل بوابة',
        username: 'rc_customer',
        password: 'CustPassword!2026',
        phone: '01055554444',
        role: 'customer',
        linkedEntityType: 'customer',
        linkedEntityId: customer1.id,
      },
    });
    assert.equal(custUser.status, 201, JSON.stringify(custUser.json));
    const loginCust = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'rc_customer', password: 'CustPassword!2026' },
    });
    assert.equal(loginCust.status, 200);
    customerToken = loginCust.json.accessToken;

    const prodRes = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        name: 'صنف اختبار رئيسي',
        code: 'RC-PROD-1',
        category: 'أصناف اختبار',
        baseUnit: 'كرتونة',
        sellingPrice: 100,
        purchasePrice: 70,
        stockPerWarehouse: { [mainWhId]: 50 },
      },
    });
    assert.equal(prodRes.status, 201, `product create failed: ${prodRes.status} ${JSON.stringify(prodRes.json)}`);
    product1 = prodRes.json.product;
  });

  await test('5. Unauthorized customer blocked & incomplete dispatch payload returns 400 (not 500)', async () => {
    const r1 = await req(baseUrl, 'POST', '/api/sync/dispatches', {
      token: customerToken,
      body: { recipientUserId: adminUserId, operations: [] },
    });
    assert.equal(r1.status, 403);

    const r2 = await req(baseUrl, 'POST', '/api/sync/receive-confirm', {
      token: customerToken,
      body: {},
    });
    assert.equal(r2.status, 403);

    const r3 = await req(baseUrl, 'POST', '/api/inventory/rep-transfers', {
      token: customerToken,
      body: {},
    });
    assert.equal(r3.status, 403);

    const badPayload = await req(baseUrl, 'POST', '/api/sync/dispatches', {
      token: repToken,
      body: { recipientUserId: adminUserId, operations: [] },
    });
    assert.equal(badPayload.status, 400);
  });

  await test('6. >128-char clientBatchUuid/idempotencyKey returns clean 400 (no PG 22001), >64-char deviceId works', async () => {
    const tooLong = 'x'.repeat(160);
    const badKey = await req(baseUrl, 'POST', '/api/sync/dispatches', {
      token: repToken,
      body: {
        clientBatchUuid: tooLong,
        idempotencyKey: 'ok-key-1',
        recipientUserId: adminUserId,
        operations: [{ operationId: 'op-bad-len', operationType: 'create_customer', entityType: 'customer', payload: { name: 'A', phone: '0100' } }],
      },
    });
    assert.equal(badKey.status, 400);

    const longDeviceId = 'DEV-' + 'D'.repeat(120);
    const okLongDev = await req(baseUrl, 'POST', '/api/sync/dispatches', {
      token: repToken,
      body: {
        clientBatchUuid: 'cb-long-dev-1',
        idempotencyKey: 'idem-long-dev-1',
        deviceId: longDeviceId,
        recipientUserId: adminUserId,
        title: 'دفعة اختبار طول الجهاز',
        operations: [
          {
            operationId: 'op-long-dev-1',
            operationType: 'create_customer',
            entityType: 'customer',
            payload: { name: 'عميل جهاز طويل', phone: '01077770001', address: 'الجيزة' },
          },
        ],
      },
    });
    assert.equal(okLongDev.status, 201, JSON.stringify(okLongDev.json));
    assert.ok(okLongDev.json.batch.deviceId.length <= 64);

    // Confirm with >64-char receivedDeviceId
    const conf = await req(baseUrl, 'POST', `/api/sync/dispatches/${okLongDev.json.batch.id}/confirm-receipt`, {
      token: adminToken,
      body: { receivedDeviceId: 'RDEV-' + 'R'.repeat(120), notes: 'تأكيد جهاز طويل' },
    });
    assert.equal(conf.status, 200, JSON.stringify(conf.json));
    assert.ok(conf.json.batch.receivedDeviceId.length <= 64);
  });

  await test('7. Concurrent duplicate dispatches serialize cleanly into 1 batch (no 23505)', async () => {
    const payload = {
      clientBatchUuid: 'cb-concurrent-dup-1',
      idempotencyKey: 'idem-concurrent-dup-1',
      recipientUserId: adminUserId,
      title: 'دفعة تزامن مكررة',
      operations: [
        {
          operationId: 'op-conc-dup-1',
          operationType: 'create_customer',
          entityType: 'customer',
          payload: { name: 'عميل تزامن', phone: '01077770002', address: 'طنطا' },
        },
      ],
    };
    const [a, b] = await Promise.all([
      req(baseUrl, 'POST', '/api/sync/dispatches', { token: repToken, body: payload }),
      req(baseUrl, 'POST', '/api/sync/dispatches', { token: repToken, body: payload }),
    ]);
    assert.ok([200, 201].includes(a.status), `a status=${a.status}`);
    assert.ok([200, 201].includes(b.status), `b status=${b.status}`);
    assert.equal(a.json.batch.id, b.json.batch.id, 'Both concurrent sends must resolve to the same batch');
    const dedupFlags = [Boolean(a.json.deduplicated), Boolean(b.json.deduplicated)];
    assert.ok(dedupFlags.includes(true), 'One of the concurrent duplicates must be deduplicated');
  });

  await test('8. Transient 23505 on batch_number retries automatically and succeeds', async () => {
    let injectedOnce = false;
    mainPool.setFaultHook((sql) => {
      if (!injectedOnce && /INSERT INTO sync_dispatch_batches/i.test(sql)) {
        injectedOnce = true;
        return Object.assign(new Error('duplicate key value violates unique constraint "sync_dispatch_batches_batch_number_key"'), {
          code: '23505',
          constraint: 'sync_dispatch_batches_batch_number_key',
        });
      }
      return null;
    });
    try {
      const r = await req(baseUrl, 'POST', '/api/sync/dispatches', {
        token: repToken,
        body: {
          clientBatchUuid: 'cb-batchno-retry-1',
          idempotencyKey: 'idem-batchno-retry-1',
          recipientUserId: adminUserId,
          title: 'دفعة إعادة محاولة رقم الدفعة',
          operations: [
            {
              operationId: 'op-batchno-retry-1',
              operationType: 'create_customer',
              entityType: 'customer',
              payload: { name: 'عميل إعادة المحاولة', phone: '01077770003', address: 'المنصورة' },
            },
          ],
        },
      });
      assert.equal(r.status, 201, JSON.stringify(r.json));
      assert.equal(injectedOnce, true);
    } finally {
      mainPool.clearFaultHook();
    }
  });

  await test('9. Non-constraint DB failure while saving dispatch batch returns 500 with DISPATCH_BATCH_SAVE_FAILED & errorRef (no SQL leak)', async () => {
    const cap = captureConsoleError();
    mainPool.setFaultHook((sql) => {
      if (/INSERT INTO sync_dispatch_batches/i.test(sql)) {
        return new Error('SELECT secret_token FROM internal_table -- disk full');
      }
      return null;
    });
    try {
      const r = await req(baseUrl, 'POST', '/api/sync/dispatches', {
        token: repToken,
        body: {
          clientBatchUuid: 'cb-save-fail-1',
          idempotencyKey: 'idem-save-fail-1',
          recipientUserId: adminUserId,
          title: 'دفعة فشل حفظ',
          operations: [
            {
              operationId: 'op-save-fail-1',
              operationType: 'create_customer',
              entityType: 'customer',
              payload: { name: 'عميل فشل حفظ', phone: '01077770004', address: 'أسيوط' },
            },
          ],
        },
      });
      assert.equal(r.status, 500, JSON.stringify(r.json));
      assert.equal(r.json.code, 'DISPATCH_BATCH_SAVE_FAILED');
      assert.ok(r.json.details?.errorRef || r.json.error.includes('ERR-'), JSON.stringify(r.json));
      assert.ok(!r.json.error.includes('secret_token'));
      assert.ok(!r.json.error.includes('internal_table'));
      assert.ok(cap.logs.some((args) => String(args[0]).includes('[DispatchBatch Error]')));
    } finally {
      mainPool.clearFaultHook();
      cap.restore();
    }
  });

  await test('10. Concurrent confirm-receipt deduplicates cleanly & fail-receipt cannot flip confirmed batch', async () => {
    const createRes = await req(baseUrl, 'POST', '/api/sync/dispatches', {
      token: repToken,
      body: {
        clientBatchUuid: 'cb-conc-confirm-1',
        idempotencyKey: 'idem-conc-confirm-1',
        recipientUserId: adminUserId,
        title: 'دفعة تأكيد متزامن',
        operations: [
          {
            operationId: 'op-conc-confirm-1',
            operationType: 'create_customer',
            entityType: 'customer',
            payload: { name: 'عميل تأكيد متزامن', phone: '01077770005', address: 'بنها' },
          },
        ],
      },
    });
    assert.equal(createRes.status, 201);
    const batchId = createRes.json.batch.id;

    const [c1, c2] = await Promise.all([
      req(baseUrl, 'POST', `/api/sync/dispatches/${batchId}/confirm-receipt`, {
        token: adminToken,
        body: { notes: 'تأكيد 1' },
      }),
      req(baseUrl, 'POST', `/api/sync/dispatches/${batchId}/confirm-receipt`, {
        token: adminToken,
        body: { notes: 'تأكيد 2' },
      }),
    ]);
    assert.equal(c1.status, 200);
    assert.equal(c2.status, 200);
    assert.equal(c1.json.batch.receivedAt, c2.json.batch.receivedAt, 'received_at must never be overwritten');
    assert.ok([Boolean(c1.json.deduplicated), Boolean(c2.json.deduplicated)].includes(true));

    // Re-confirm via unified receive-confirm must NOT double count confirmedBatchesCount
    const unified = await req(baseUrl, 'POST', '/api/sync/receive-confirm', {
      token: adminToken,
      body: { confirmBatchIds: [batchId], idempotencyKey: 'uni-reconfirm-batch-1' },
    });
    assert.equal(unified.status, 200);
    assert.equal(unified.json.summary.dispatchBatchesCount, 0);

    // Attempt to mark confirmed batch as failed -> must reject (409)
    const failAfterConfirm = await req(baseUrl, 'POST', `/api/sync/dispatches/${batchId}/fail-receipt`, {
      token: adminToken,
      body: { reason: 'محاولة قلب حالة دفعة مؤكدة' },
    });
    assert.equal(failAfterConfirm.status, 409, JSON.stringify(failAfterConfirm.json));
  });

  await test('11. >128-char idempotencyKey on rep-transfers & rep-item-transfers works without PG 22001', async () => {
    const longCashKey = 'cash-idem-' + 'C'.repeat(160);
    const cashRes = await req(baseUrl, 'POST', '/api/inventory/rep-transfers', {
      token: adminToken,
      headers: { 'Idempotency-Key': longCashKey },
      body: {
        direction: 'owner_to_rep',
        senderId: 'OWNER',
        senderName: 'الخزينة الرئيسية',
        receiverId: repProfile.id,
        receiverName: repProfile.name,
        amount: 500,
        cashboxId,
        notes: 'تحويل نقدي بمفتاح طويل',
      },
    });
    assert.ok([200, 201].includes(cashRes.status), JSON.stringify(cashRes.json));

    const longCustodyKey = 'custody-idem-' + 'K'.repeat(160);
    const custodyRes = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
      token: adminToken,
      headers: { 'Idempotency-Key': longCustodyKey },
      body: {
        transferMode: 'custody_dispatch',
        autoDispatch: true,
        representativeId: repProfile.id,
        representativeName: repProfile.name,
        sourceWarehouseId: mainWhId,
        sourceWarehouseName: 'المخزن الرئيسي',
        targetWarehouseId: repProfile.warehouseId,
        targetWarehouseName: 'سيارة المندوب',
        items: [
          {
            productId: product1.id,
            productName: product1.name,
            unit: product1.baseUnit,
            unitFactor: 1,
            requestedQty: 3,
            approvedQty: 3,
          },
        ],
        notes: 'عهدة بمفتاح طويل',
      },
    });
    assert.ok([200, 201].includes(custodyRes.status), JSON.stringify(custodyRes.json));

    // Confirm cash transfer manually twice -> no duplicate balance change
    const tId = cashRes.json.transfer?.id || cashRes.json.id;
    const confCash1 = await req(baseUrl, 'POST', `/api/inventory/rep-transfers/${tId}/confirm`, {
      token: repToken,
      body: { confirmationNotes: 'استلام أول' },
    });
    assert.equal(confCash1.status, 200, JSON.stringify(confCash1.json));
    const confCash2 = await req(baseUrl, 'POST', `/api/inventory/rep-transfers/${tId}/confirm`, {
      token: repToken,
      body: { confirmationNotes: 'استلام مكرر' },
    });
    assert.ok([200, 409].includes(confCash2.status));
    const repBalRes = await getPool().query(`SELECT current_balance FROM representatives WHERE id = $1`, [repProfile.id]);
    assert.equal(Number(repBalRes.rows[0].current_balance), 500, 'Representative balance must not double');
  });

  await test('12. Unified receive-confirm does NOT fake non-ALREADY_RECEIVED 409 errors as succeededItems', async () => {
    const custodyCreate2 = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
      token: adminToken,
      headers: { 'Idempotency-Key': 'custody-409-real-check-2' },
      body: {
        transferMode: 'custody_dispatch',
        autoDispatch: true,
        representativeId: repProfile.id,
        representativeName: repProfile.name,
        sourceWarehouseId: mainWhId,
        sourceWarehouseName: 'المخزن الرئيسي',
        targetWarehouseId: repProfile.warehouseId,
        targetWarehouseName: 'سيارة المندوب',
        items: [
          {
            productId: product1.id,
            productName: product1.name,
            unit: product1.baseUnit,
            unitFactor: 1,
            requestedQty: 2,
            approvedQty: 2,
          },
        ],
        notes: 'عهدة اختبار فشل 409 حقيقي',
      },
    });
    assert.ok([200, 201].includes(custodyCreate2.status), JSON.stringify(custodyCreate2.json));
    const custodyId2 = custodyCreate2.json.request?.id || custodyCreate2.json.transfer?.id || custodyCreate2.json.id;

    // Trigger a 409 non-ALREADY_RECEIVED during UPDATE of rep_item_transfers
    mainPool.setFaultHook((sql) => {
      if (/UPDATE\s+rep_item_transfers\s+SET/i.test(sql)) {
        return new AppError(409, 'تم رفض هذا التحويل مسبقًا ولا يمكن استلامه', 'TRANSFER_ALREADY_REJECTED');
      }
      return null;
    });
    try {
      const uni = await req(baseUrl, 'POST', '/api/sync/receive-confirm', {
        token: repToken,
        body: { confirmCustodyIds: [custodyId2], idempotencyKey: 'uni-409-check-2' },
      });
      assert.equal(uni.status, 200);
      assert.equal(uni.json.ok, false, 'Non-ALREADY_RECEIVED 409 must produce ok: false');
      assert.equal(uni.json.allSucceeded, false);
      assert.ok(uni.json.failedItems.some((f) => f.type === 'custody' && f.id === custodyId2), JSON.stringify(uni.json));
      assert.ok(!uni.json.succeededItems.some((s) => s.type === 'custody' && s.id === custodyId2), 'Must NEVER fake 409 as succeeded');
    } finally {
      mainPool.clearFaultHook();
    }
  });

  await test('13. Unified receive-confirm survives post-commit bootstrap read failure without returning 500', async () => {
    const cap = captureConsoleError();
    const createRes = await req(baseUrl, 'POST', '/api/sync/dispatches', {
      token: repToken,
      body: {
        clientBatchUuid: 'cb-bootstrap-fail-1',
        idempotencyKey: 'idem-bootstrap-fail-1',
        recipientUserId: adminUserId,
        title: 'دفعة فشل تحديث بعد التأكيد',
        operations: [
          {
            operationId: 'op-bootstrap-fail-1',
            operationType: 'create_customer',
            entityType: 'customer',
            payload: { name: 'عميل تحديث لاحق', phone: '01077770006', address: 'السويس' },
          },
        ],
      },
    });
    assert.equal(createRes.status, 201);
    const batchId = createRes.json.batch.id;

    let failBootstrap = false;
    mainPool.setFaultHook((sql) => {
      if (failBootstrap && /FROM\s+customers\b/i.test(sql)) {
        return new Error('SELECT password_hash FROM secret_table -- simulated read blip');
      }
      return null;
    });
    try {
      // Trigger failure only right after confirmDispatchBatchReceipt updates batch status
      const origQuery = mainPool.query;
      let confirmedYet = false;
      mainPool.setFaultHook((sql) => {
        if (/UPDATE\s+sync_dispatch_batches\s+SET/i.test(sql)) {
          confirmedYet = true;
          return null;
        }
        if (confirmedYet && /FROM\s+customers\b/i.test(sql)) {
          return new Error('SELECT password_hash FROM secret_table -- simulated read blip');
        }
        return null;
      });
      void origQuery;
      void failBootstrap;

      const uni = await req(baseUrl, 'POST', '/api/sync/receive-confirm', {
        token: adminToken,
        body: { confirmBatchIds: [batchId], idempotencyKey: 'uni-boot-fail-1' },
      });
      assert.equal(uni.status, 200, JSON.stringify(uni.json));
      assert.equal(uni.json.ok, true);
      assert.ok(uni.json.succeededItems.some((s) => s.type === 'dispatch_batch' && s.id === batchId));
      assert.equal(uni.json.bootstrap, null);
      assert.ok(uni.json.bootstrapWarning && uni.json.bootstrapWarning.includes('ERR-'), uni.json.bootstrapWarning);
      assert.ok(!uni.json.bootstrapWarning.includes('secret_table'));
    } finally {
      mainPool.clearFaultHook();
      cap.restore();
    }
  });

  await test('14. POST /api/sync/push & /api/sync/send sanitize unexpected PG errors and attach errorRef', async () => {
    const cap = captureConsoleError();
    mainPool.setFaultHook((sql) => {
      if (/INSERT\s+INTO\s+customers\b/i.test(sql)) {
        return new Error('relation "customers" secret_password=abcde syntax error');
      }
      return null;
    });
    try {
      const pushRes = await req(baseUrl, 'POST', '/api/sync/push', {
        token: repToken,
        body: {
          operations: [
            {
              operationId: 'op-push-sanitize-1',
              operationType: 'create_customer',
              entityType: 'customer',
              payload: { name: 'عميل خطأ خام', phone: '01088881111' },
            },
          ],
        },
      });
      assert.equal(pushRes.status, 200);
      const rPush = pushRes.json.results[0];
      assert.equal(rPush.status, 'failed');
      assert.ok(rPush.errorRef?.startsWith('ERR-'), JSON.stringify(rPush));
      assert.ok(!rPush.error.includes('secret_password'));
      assert.ok(!rPush.error.includes('syntax error'));

      const sendRes = await req(baseUrl, 'POST', '/api/sync/send', {
        token: repToken,
        body: {
          operations: [
            {
              operationId: 'op-send-sanitize-1',
              operationType: 'create_customer',
              entityType: 'customer',
              payload: { name: 'عميل خطأ خام إرسال', phone: '01088882222' },
            },
          ],
        },
      });
      assert.equal(sendRes.status, 200);
      const rSend = sendRes.json.results[0];
      assert.equal(rSend.status, 'failed');
      assert.ok(rSend.errorRef?.startsWith('ERR-'), JSON.stringify(rSend));
      assert.ok(!rSend.error.includes('secret_password'));
      assert.ok(!rSend.error.includes('syntax error'));
    } finally {
      mainPool.clearFaultHook();
      cap.restore();
    }
  });

  await test('15. POST /api/orders/:id/stage rolls back atomically on forced mid-tx failure (no partial status/history)', async () => {
    const orderId = 'ORD-RC-TEST-001';
    const now = new Date().toISOString();
    await getPool().query(
      `INSERT INTO customer_item_orders (id, request_number, customer_id, customer_name, customer_phone, total_amount, advance_paid_amount, remaining_amount, status, delivery_rep_id, delivery_rep_name, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,0,$6,'under_review',$7,$8,$9,$9)`,
      [orderId, 'COR-99001', customer1.id, customer1.name, customer1.phone, 100, repProfile.id, repProfile.name, now]
    );
    await getPool().query(
      `INSERT INTO customer_item_order_items (id, order_id, product_id, product_code, product_name, unit, unit_factor, quantity, reference_unit_price)
       VALUES ($1,$2,$3,'RC-PROD-1','صنف اختبار رئيسي','كرتونة',1,1,100)`,
      ['OITM-RC-1', orderId, product1.id]
    );

    const cap = captureConsoleError();
    const txTrace = [];
    const origConnect = mainPool.connect.bind(mainPool);
    mainPool.connect = async () => {
      const c = await origConnect();
      const origQ = c.query.bind(c);
      return {
        async query(sql, params) {
          const s = String(sql || '').trim().replace(/\s+/g, ' ').slice(0, 80);
          txTrace.push(s);
          return origQ(sql, params);
        },
        release() {
          c.release();
        },
      };
    };
    mainPool.setFaultHook((sql) => {
      if (/INSERT\s+INTO\s+order_status_history\b/i.test(sql)) {
        return new Error('Simulated order_status_history write failure');
      }
      return null;
    });
    try {
      const stageFail = await req(baseUrl, 'POST', `/api/orders/${orderId}/stage`, {
        token: adminToken,
        body: { stage: 'approved', note: 'اختبار تراجع المعاملة' },
      });
      assert.equal(stageFail.status, 500, JSON.stringify(stageFail.json));
      assert.ok(stageFail.json.errorRef?.startsWith('ERR-'));
      assert.equal(stageFail.json.error, 'حدث خطأ داخلي في الخادم');

      // Verify exact atomic transaction lifecycle on PostgreSQL client: BEGIN -> UPDATE -> failed INSERT -> ROLLBACK (never COMMIT)
      const beginIdx = txTrace.findIndex((s) => /^BEGIN$/i.test(s));
      const updateIdx = txTrace.findIndex((s) => /^UPDATE customer_item_orders/i.test(s));
      const histIdx = txTrace.findIndex((s) => /^INSERT INTO order_status_history/i.test(s));
      const rollbackIdx = txTrace.findIndex((s) => /^ROLLBACK$/i.test(s));
      const hasCommit = txTrace.some((s) => /^COMMIT$/i.test(s));

      assert.ok(beginIdx >= 0, `Expected BEGIN in tx trace: ${JSON.stringify(txTrace)}`);
      assert.ok(updateIdx > beginIdx, `Expected UPDATE after BEGIN in tx trace: ${JSON.stringify(txTrace)}`);
      assert.ok(histIdx > updateIdx, `Expected history INSERT after UPDATE in tx trace: ${JSON.stringify(txTrace)}`);
      assert.ok(rollbackIdx > histIdx, `Expected ROLLBACK after failed INSERT in tx trace: ${JSON.stringify(txTrace)}`);
      assert.equal(hasCommit, false, `COMMIT must NEVER run when mid-tx query fails: ${JSON.stringify(txTrace)}`);

      const histCheck = await getPool().query(`SELECT COUNT(*)::int AS cnt FROM order_status_history WHERE order_id = $1`, [orderId]);
      assert.equal(Number(histCheck.rows[0].cnt), 0, 'No orphan order_status_history row should persist');
    } finally {
      mainPool.connect = origConnect;
      mainPool.clearFaultHook();
      cap.restore();
    }
  });
} finally {
  server.close();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}

console.log(`\nALL ${passed} ROOT-CAUSE TESTS PASSED\n`);
