import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

if (!(globalThis as any).localStorage) {
  const mem = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
    setItem: (k: string, v: string) => { mem.set(String(k), String(v)); },
    removeItem: (k: string) => { mem.delete(String(k)); },
    clear: () => { mem.clear(); },
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    get length() { return mem.size; },
  };
}

import {
  AUTO_SYNC_INTERVAL_MS,
  AUTO_SYNC_FOREGROUND_MIN_GAP_MS,
  CASHBOX_DIRECT_EDIT_OPS,
  REPRESENTATIVE_DIRECT_EDIT_OPS,
  WAREHOUSE_DIRECT_EDIT_OPS,
  collectPendingProtectedEntityIds,
  hasPendingSettingsMutation,
  isAutoDeltaPushBlocked,
  mergeRecordsPreservingLocal,
  mergeSettingsPreservingLocal,
} from '../../src/services/autoSyncPolicy.ts';
import { localDb } from '../../src/services/localDb.ts';
import { setConfiguredApiBaseUrl, saveStoredTokens } from '../../src/services/api.ts';
import { runTechnicalOutboxSync } from '../../src/services/syncEngine.ts';
import type { SyncQueueItem } from '../../src/types/index.ts';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_audit_closure_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'audit_closure_security_merge_test_secret_2026';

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
const { resetPgModeCache, isPgMode } = await import('../db/stores/mode.js');
const { readJsonDatabase, writeJsonDatabase } = await import('../db/jsonLedger.js');

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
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

function makeQueueItem(overrides: Partial<SyncQueueItem> & { operationId: string; operationType: SyncQueueItem['operationType'] }): SyncQueueItem {
  const now = new Date().toISOString();
  return {
    userId: 'U-TEST',
    deviceId: 'DEV-TEST',
    entityType: 'test',
    summaryAr: overrides.operationType,
    payload: {},
    status: 'failed',
    attempts: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as SyncQueueItem;
}

async function runGroupC_LocalMergeTests() {
  console.log('\n=== C. Local Merge Protection Tests ===');

  await test('[C1] Newer local cashbox (by version & updatedAt) is NOT overwritten by older server record', () => {
    const localCb = [
      { id: 'CB-1', name: 'الخزنة المحلية الأحدث', type: 'cashbox', currentBalance: 5000, version: 4, updatedAt: '2026-12-25T10:00:00.000Z', isDefault: true },
    ];
    const olderServerCbByVer = [
      { id: 'CB-1', name: 'الخزنة القديمة', type: 'cashbox', currentBalance: 1000, version: 3, updatedAt: '2026-12-25T11:00:00.000Z', isDefault: true },
    ];
    const mergedVer = mergeRecordsPreservingLocal(localCb, olderServerCbByVer, { preserveMissing: true });
    assert.equal(mergedVer[0].name, 'الخزنة المحلية الأحدث');
    assert.equal(mergedVer[0].currentBalance, 5000);

    const localCbTs = [
      { id: 'CB-2', name: 'خزنة محلية بالتوقيت', type: 'cashbox', currentBalance: 2500, updatedAt: '2026-12-25T10:05:00.000Z', isDefault: false },
    ];
    const olderServerCbTs = [
      { id: 'CB-2', name: 'خزنة أقدم', type: 'cashbox', currentBalance: 900, updatedAt: '2026-12-25T10:01:00.000Z', isDefault: false },
    ];
    const mergedTs = mergeRecordsPreservingLocal(localCbTs, olderServerCbTs, { preserveMissing: false });
    assert.equal(mergedTs[0].name, 'خزنة محلية بالتوقيت');
    assert.equal(mergedTs[0].currentBalance, 2500);
  });

  await test('[C2] Newer local warehouse is NOT overwritten by older server record, and pending create_warehouse survives full pull', () => {
    const queue = [
      makeQueueItem({
        operationId: 'OP-WH-CREATE',
        operationType: 'create_warehouse',
        localId: 'WH-LOC-1',
        entityId: 'WH-LOC-1',
        status: 'pending',
      }),
    ];
    const protectedWh = collectPendingProtectedEntityIds(queue, WAREHOUSE_DIRECT_EDIT_OPS);
    const localWh = [
      { id: 'WH-1', name: 'مخزن محلي محدث', code: 'W1', location: 'المنصورة', isDefault: true, version: 5, updatedAt: '2026-12-25T10:10:00.000Z' },
      { id: 'WH-LOC-1', name: 'مخزن جديد محلي', code: 'WLOC', location: 'طنطا', isDefault: false, updatedAt: '2026-12-25T10:12:00.000Z' },
    ];
    const serverWh = [
      { id: 'WH-1', name: 'مخزن قديم من السيرفر', code: 'W1', location: 'القاهرة', isDefault: true, version: 4, updatedAt: '2026-12-25T09:00:00.000Z' },
      { id: 'WH-2', name: 'مخزن جديد من السيرفر', code: 'W2', location: 'الاسكندرية', isDefault: false, version: 1, updatedAt: '2026-12-25T10:15:00.000Z' },
    ];
    const merged = mergeRecordsPreservingLocal(localWh, serverWh, { protectedIds: protectedWh, preserveMissing: false });
    assert.equal(merged.find((w) => w.id === 'WH-1')?.name, 'مخزن محلي محدث');
    assert.equal(merged.find((w) => w.id === 'WH-LOC-1')?.name, 'مخزن جديد محلي');
    assert.equal(merged.find((w) => w.id === 'WH-2')?.name, 'مخزن جديد من السيرفر');
  });

  await test('[C3] Pending representative and settings edits are NOT lost on server pull', () => {
    const queue = [
      {
        operationId: 'OP-REP-EDIT',
        operationType: 'update_representative',
        entityId: 'REP-1',
        status: 'pending',
        payload: { representativeId: 'REP-1', name: 'مندوب معدل محليًا' },
      },
      {
        operationId: 'OP-SETTINGS-EDIT',
        operationType: 'update_settings',
        status: 'pending',
        payload: { companyName: 'شركتي المحلية غير المرسلة' },
      },
      {
        operationId: 'OP-CB-EDIT',
        operationType: 'update_cashbox',
        entityId: 'CB-1',
        status: 'local',
        payload: { cashboxId: 'CB-1', name: 'اسم خزينة معلق' },
      },
    ];
    assert.equal(hasPendingSettingsMutation(queue), true);
    const protectedReps = collectPendingProtectedEntityIds(queue, REPRESENTATIVE_DIRECT_EDIT_OPS);
    const protectedCbs = collectPendingProtectedEntityIds(queue, CASHBOX_DIRECT_EDIT_OPS);

    const localReps = [{ id: 'REP-1', name: 'مندوب معدل محليًا', phone: '010', status: 'active', version: 2, updatedAt: '2026-12-25T09:00:00.000Z' }];
    const serverReps = [{ id: 'REP-1', name: 'اسم سيرفر قديم', phone: '010', status: 'active', version: 9, updatedAt: '2026-12-25T12:00:00.000Z' }];
    const mergedReps = mergeRecordsPreservingLocal(localReps, serverReps, { protectedIds: protectedReps, preserveMissing: true });
    assert.equal(mergedReps[0].name, 'مندوب معدل محليًا');

    const localCbs = [{ id: 'CB-1', name: 'اسم خزينة معلق', type: 'cashbox', isDefault: true, version: 1 }];
    const serverCbs = [{ id: 'CB-1', name: 'خزينة سيرفر', type: 'cashbox', isDefault: true, version: 2 }];
    const mergedCbs = mergeRecordsPreservingLocal(localCbs, serverCbs, { protectedIds: protectedCbs, preserveMissing: true });
    assert.equal(mergedCbs[0].name, 'اسم خزينة معلق');

    const fallback = { companyName: 'افتراضي', currency: 'ج.م' };
    const localSettings = { companyName: 'شركتي المحلية غير المرسلة', currency: 'ج.م', updatedAt: '2026-12-25T10:00:00.000Z' };
    const serverSettings = { companyName: 'اسم من السيرفر', currency: 'USD', updatedAt: '2026-12-25T12:00:00.000Z' };
    const mergedSettings = mergeSettingsPreservingLocal(localSettings, serverSettings, queue, fallback);
    assert.equal(mergedSettings.companyName, 'شركتي المحلية غير المرسلة');
  });

  await test('[C4] Empty server snapshots preserve existing and pending local entities', () => {
    const pending = new Set(['CB-EMPTY', 'WH-EMPTY', 'REP-EMPTY']);
    for (const id of pending) {
      const local = [{ id, name: 'تعديل محلي غير مرسل', version: 2 }];
      const merged = mergeRecordsPreservingLocal(local, [], { protectedIds: new Set([id]), preserveMissing: false });
      assert.equal(merged.length, 1);
      assert.equal(merged[0].name, 'تعديل محلي غير مرسل');
    }
    const noPending = mergeRecordsPreservingLocal(
      [{ id: 'SERVER-REMOVED', name: 'سجل قديم' }],
      [],
      { preserveMissing: false }
    );
    assert.equal(noPending.length, 0, 'Full snapshot may remove records only when no local pending protection applies');
  });

  await test('[C5] Newer server updates flow cleanly when NO pending edit exists', () => {
    const emptyQueue: SyncQueueItem[] = [];
    const localCbs = [{ id: 'CB-1', name: 'قديم', type: 'cashbox', currentBalance: 100, version: 2, updatedAt: '2026-12-25T08:00:00.000Z', isDefault: true }];
    const serverCbs = [{ id: 'CB-1', name: 'محدث من السيرفر', type: 'cashbox', currentBalance: 999, version: 3, updatedAt: '2026-12-25T09:00:00.000Z', isDefault: true }];
    const mergedCbs = mergeRecordsPreservingLocal(localCbs, serverCbs, { preserveMissing: true });
    assert.equal(mergedCbs[0].name, 'محدث من السيرفر');
    assert.equal(mergedCbs[0].currentBalance, 999);

    const localSettings = { companyName: 'قديم', currency: 'ج.م', version: 1, updatedAt: '2026-12-25T08:00:00.000Z' };
    const serverSettings = { companyName: 'جديد من السيرفر', currency: 'ج.م', version: 2, updatedAt: '2026-12-25T09:00:00.000Z' };
    const mergedSettings = mergeSettingsPreservingLocal(localSettings, serverSettings, emptyQueue, localSettings);
    assert.equal(mergedSettings.companyName, 'جديد من السيرفر');
  });
}

async function runGroupD_StaticRegressionTests() {
  console.log('\n=== D. Static & Policy Regression Tests ===');

  await test('[D1] Ten-second background tick is technical-only; manual Send/Receive stays separate', () => {
    const ctx = fs.readFileSync(path.resolve('src/context/DataContext.tsx'), 'utf8');
    assert.ok(ctx.includes('Technical-only background synchronization runs every 10 seconds'));
    assert.ok(ctx.includes('window.setInterval(runTechnicalTick, AUTO_SYNC_INTERVAL_MS)'));
    assert.ok(ctx.includes('skipFinancialAndManualOps: true'));
    assert.ok(ctx.includes("syncChannel: 'technical_delta'"));
    assert.ok(ctx.includes('hasPendingSettingsMutation(currentQueue)'), 'Pending settings edits must be detected before connection profile hydration');
    assert.ok(ctx.includes('hasPendingSettings ? null : pullData.settings?.extraSettings?.connectionConfig'), 'Server connection profiles must not overwrite pending local settings');
    assert.ok(ctx.includes('executeManualSendSync'));
    assert.ok(ctx.includes('executeManualReceiveConfirm'));
    assert.ok(ctx.includes('الإرسال التلقائي ملغى'));
    assert.equal(AUTO_SYNC_INTERVAL_MS, 10_000);
    assert.equal(AUTO_SYNC_FOREGROUND_MIN_GAP_MS, 10_000);
  });

  await test('[D2] SSE remains completely removed from src/, server/, and electron/', () => {
    const forbidden = ['EventSource', '/api/realtime/stream', 'text/event-stream', 'buildRealtimeStreamUrl', 'registerRealtimeClient'];
    const roots = ['src', 'server', 'electron'];
    function walk(dir: string): string[] {
      if (!fs.existsSync(dir)) return [];
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === 'tests' || entry.name === 'node_modules' || entry.name === 'dist') continue;
          out.push(...walk(full));
        } else if (/\.(ts|tsx|js|mjs|cjs|mts)$/.test(entry.name)) {
          out.push(full);
        }
      }
      return out;
    }
    const files = roots.flatMap(walk);
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      for (const token of forbidden) {
        assert.ok(!content.includes(token), `Found forbidden SSE reference "${token}" in ${file}`);
      }
    }
  });
}

async function runModeSuite(label: string) {
  console.log(`\n=== ${label} (A: Retry, B: Server, D: Runtime Regression) ===`);
  const usePg = await isPgMode();
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    let adminToken = '';
    let repToken = '';
    let custToken = '';
    let whId = '';
    let wh2Id = '';
    let prodId = '';
    let custId = '';
    let cashboxId = '';
    let repId = '';
    let adminUserId = '';
    let repUserId = '';

    // Setup admin & entities
    const bootAdmin = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: { fullName: 'مدير التدقيق', username: `adm_${usePg ? 'pg' : 'js'}`, password: 'AdminPassword!2026' },
    });
    assert.ok(bootAdmin.status === 200 || bootAdmin.status === 201, JSON.stringify(bootAdmin.json));
    const loginAdmin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: `adm_${usePg ? 'pg' : 'js'}`, password: 'AdminPassword!2026' },
    });
    assert.equal(loginAdmin.status, 200, JSON.stringify(loginAdmin.json));
    adminToken = loginAdmin.json.accessToken;
    adminUserId = loginAdmin.json.user.id;

    const boot = await req(baseUrl, 'GET', '/api/sync/pull', { token: adminToken });
    assert.equal(boot.status, 200);
    whId = boot.json.warehouses[0].id;
    cashboxId = boot.json.cashboxes.find((c: any) => !c.isArchived && c.status !== 'suspended')?.id || boot.json.cashboxes[0].id;

    const wh2Res = await req(baseUrl, 'POST', '/api/inventory/warehouses', {
      token: adminToken,
      body: { name: 'مخزن فرعي للتدقيق', code: `WH2-${usePg ? 'PG' : 'JS'}`, location: 'المنصورة' },
    });
    assert.ok(wh2Res.status === 200 || wh2Res.status === 201, JSON.stringify(wh2Res.json));
    wh2Id = wh2Res.json.warehouse.id;

    const prodRes = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        name: `صنف تدقيق ${usePg ? 'PG' : 'JS'}`,
        code: `AUD-${usePg ? 'PG' : 'JS'}-1`,
        barcode: `99887766${usePg ? '1' : '2'}`,
        category: 'عام',
        baseUnit: 'قطعة',
        purchasePrice: 50,
        wholesalePrice: 80,
        retailPrice: 100,
        stockPerWarehouse: { [whId]: 100, [wh2Id]: 20 },
      },
    });
    assert.ok(prodRes.status === 200 || prodRes.status === 201, JSON.stringify(prodRes.json));
    prodId = prodRes.json.product.id;

    // Create customer login & activate
    const custReg = await req(baseUrl, 'POST', '/api/auth/register', {
      body: { fullName: `عميل متجر ${usePg ? 'PG' : 'JS'}`, username: `cust_${usePg ? 'pg' : 'js'}`, password: 'CustPassword!2026', phone: `015556667${usePg ? '11' : '22'}`, role: 'customer' },
    });
    assert.ok(custReg.status === 200 || custReg.status === 201, JSON.stringify(custReg.json));
    custId = custReg.json.customerProfile?.id || custReg.json.customer?.id || custReg.json.user?.customerId || '';
    assert.ok(custId, `Expected customerId from register response: ${JSON.stringify(custReg.json)}`);
    const actRes = await req(baseUrl, 'POST', `/api/customers/${encodeURIComponent(custId)}/account-status`, {
      token: adminToken,
      body: { accountStatus: 'active', minOrderAmount: 100 },
    });
    assert.equal(actRes.status, 200, JSON.stringify(actRes.json));
    const custLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: `cust_${usePg ? 'pg' : 'js'}`, password: 'CustPassword!2026' },
    });
    assert.equal(custLogin.status, 200, JSON.stringify(custLogin.json));
    custToken = custLogin.json.accessToken;

    // Create representative user & profile
    const repUserRes = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        fullName: 'مندوب تدقيق',
        username: `rep_${usePg ? 'pg' : 'js'}`,
        password: 'RepPassword!2026',
        role: 'representative',
        phone: `012345678${usePg ? '11' : '22'}`,
      },
    });
    assert.ok(repUserRes.status === 200 || repUserRes.status === 201, JSON.stringify(repUserRes.json));
    repUserId = repUserRes.json.user.id;

    const repLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: `rep_${usePg ? 'pg' : 'js'}`, password: 'RepPassword!2026' },
    });
    assert.equal(repLogin.status, 200, JSON.stringify(repLogin.json));
    repToken = repLogin.json.accessToken;
    const repBoot = await req(baseUrl, 'GET', '/api/sync/pull', { token: repToken });
    repId = repBoot.json.representativeProfile?.id || '';

    // B1, B2, B3: Server rejects financial/stock/manual ops on POST /api/sync/push regardless of syncChannel or spoofing
    await test(`[${label}] B1-B3. Server blocks financial/stock/manual ops on /api/sync/push (technical_delta, retry_technical, and spoofed manual flags)`, async () => {
      const blockedOps = [
        { operationId: `BLK-INV-${usePg ? 'PG' : 'JS'}`, operationType: 'create_sales_invoice', payload: { customerId: custId, warehouseId: whId, items: [{ productId: prodId, quantity: 1, unitPrice: 100 }] } },
        { operationId: `BLK-PAY-${usePg ? 'PG' : 'JS'}`, operationType: 'add_invoice_payment', payload: { invoiceId: 'INV-FAKE', amount: 50, cashboxId } },
        { operationId: `BLK-COL-${usePg ? 'PG' : 'JS'}`, operationType: 'record_customer_payment', payload: { customerId: custId, amount: 50, cashboxId } },
        { operationId: `BLK-CASH-${usePg ? 'PG' : 'JS'}`, operationType: 'execute_cash_operation', payload: { type: 'expense', amount: 25, cashboxId, category: 'test' } },
        { operationId: `BLK-STK-${usePg ? 'PG' : 'JS'}`, operationType: 'transfer_stock', payload: { productId: prodId, fromWarehouseId: whId, toWarehouseId: wh2Id, quantity: 2 } },
        { operationId: `BLK-HO-${usePg ? 'PG' : 'JS'}`, operationType: 'create_rep_transfer', holdForDispatchBatch: false, payload: { direction: 'rep_to_owner', amount: 50, cashboxId } },
      ];

      // 1) Technical Delta Sync
      const resDelta = await req(baseUrl, 'POST', '/api/sync/push', {
        token: adminToken,
        body: { syncChannel: 'technical_delta', operations: blockedOps },
      });
      assert.equal(resDelta.status, 200);
      assert.equal(resDelta.json.syncChannel, 'technical_delta');
      for (const r of resDelta.json.results) {
        assert.equal(r.status, 'failed', `Op ${r.operationId} must fail on technical_delta`);
        assert.equal(r.blockedByServerPolicy, true);
        assert.ok(r.code === 'AUTO_TECHNICAL_SYNC_BLOCKED' || r.code === 'MANUAL_DISPATCH_REQUIRED');
      }

      // 2) Retry Technical Sync
      const resRetry = await req(baseUrl, 'POST', '/api/sync/push', {
        token: adminToken,
        body: { syncChannel: 'retry_technical', operations: blockedOps },
      });
      assert.equal(resRetry.status, 200);
      assert.equal(resRetry.json.syncChannel, 'retry_technical');
      for (const r of resRetry.json.results) {
        assert.equal(r.status, 'failed', `Op ${r.operationId} must fail on retry_technical`);
        assert.equal(r.blockedByServerPolicy, true);
      }

      // 3) Spoofing attempt with mode:'manual', isManual:true, allowFinancial:true, bypassGuard:true, syncChannel:'manual_send', X-Sync-Mode: manual
      const resSpoof = await req(baseUrl, 'POST', '/api/sync/push', {
        token: adminToken,
        headers: { 'X-Sync-Mode': 'manual', 'X-Manual-Sync': 'true' },
        body: {
          syncChannel: 'manual_send',
          mode: 'manual',
          isManual: true,
          manual: true,
          allowFinancial: true,
          bypassGuard: true,
          skipGuard: true,
          includeHeldBatches: true,
          operations: blockedOps.map((o) => ({ ...o, holdForDispatchBatch: false, isManual: true })),
        },
      });
      assert.equal(resSpoof.status, 200);
      assert.equal(resSpoof.json.syncChannel, 'technical_delta', 'Server must never promote /api/sync/push to manual_send');
      for (const r of resSpoof.json.results) {
        assert.equal(r.status, 'failed', `Spoofed op ${r.operationId} must STILL be blocked`);
        assert.equal(r.blockedByServerPolicy, true);
      }
    });

    // B4: Channel mismatch protection on manual endpoints
    await test(`[${label}] B4. Manual endpoints reject technical syncChannel claims with 403 CHANNEL_MISMATCH`, async () => {
      const sendMismatch = await req(baseUrl, 'POST', '/api/sync/send', {
        token: adminToken,
        body: { syncChannel: 'technical_delta', operations: [] },
      });
      assert.equal(sendMismatch.status, 403);
      assert.equal(sendMismatch.json.code, 'CHANNEL_MISMATCH');

      const recMismatch = await req(baseUrl, 'POST', '/api/sync/receive-confirm', {
        token: adminToken,
        body: { syncChannel: 'retry_technical' },
      });
      assert.equal(recMismatch.status, 403);
      assert.equal(recMismatch.json.code, 'CHANNEL_MISMATCH');

      const recRepsMismatch = await req(baseUrl, 'POST', '/api/sync/receive-from-reps/confirm', {
        token: adminToken,
        body: { syncChannel: 'technical_delta' },
      });
      assert.equal(recRepsMismatch.status, 403);
      assert.equal(recRepsMismatch.json.code, 'CHANNEL_MISMATCH');
    });

    // B5 & B6: Manual Send & Manual Receive work cleanly + RBAC + dedup
    let createdInvoiceId = '';
    await test(`[${label}] B5-B6. Manual Send & Receive succeed for authorized staff, block customers, and deduplicate replays`, async () => {
      const custSendDenied = await req(baseUrl, 'POST', '/api/sync/send', {
        token: custToken,
        body: { operations: [] },
      });
      assert.equal(custSendDenied.status, 403);

      const custRecDenied = await req(baseUrl, 'POST', '/api/sync/receive-confirm', {
        token: custToken,
        body: {},
      });
      assert.equal(custRecDenied.status, 403);

      const manualInvOp = {
        operationId: `MAN-INV-${usePg ? 'PG' : 'JS'}-1`,
        operationType: 'create_sales_invoice',
        entityType: 'invoice',
        payload: {
          customerId: custId,
          warehouseId: whId,
          cashboxId,
          date: '2026-12-25',
          paymentType: 'cash',
          paymentMethod: 'cash',
          paidAmount: 100,
          status: 'confirmed',
          items: [{ productId: prodId, quantity: 1, unit: 'قطعة', unitFactor: 1, unitPrice: 100, total: 100 }],
        },
      };

      const send1 = await req(baseUrl, 'POST', '/api/sync/send', {
        token: adminToken,
        body: { operations: [manualInvOp] },
      });
      assert.equal(send1.status, 200, JSON.stringify(send1.json));
      assert.equal(send1.json.results[0].status, 'synced', JSON.stringify(send1.json));
      createdInvoiceId = send1.json.results[0].result?.invoice?.id || send1.json.results[0].result?.id || '';
      assert.ok(createdInvoiceId, 'Manual invoice should be created');

      // Replay exact same operationId -> deduplicated, zero duplicates
      const send2 = await req(baseUrl, 'POST', '/api/sync/send', {
        token: adminToken,
        body: { operations: [manualInvOp] },
      });
      assert.equal(send2.status, 200);
      assert.equal(send2.json.results[0].status, 'synced');
      assert.equal(send2.json.results[0].deduplicated, true);

      const afterPull = await req(baseUrl, 'GET', '/api/sync/pull', { token: adminToken });
      const matchingInvs = (afterPull.json.invoices || []).filter((i: any) => i.id === createdInvoiceId);
      assert.equal(matchingInvs.length, 1, 'Duplicate invoice must never be created');

      const recOk = await req(baseUrl, 'POST', '/api/sync/receive-confirm', {
        token: repToken,
        body: { idempotencyKey: `REC-KEY-${usePg ? 'PG' : 'JS'}-1` },
      });
      assert.equal(recOk.status, 200, JSON.stringify(recOk.json));
      assert.equal(recOk.json.ok, true);
    });

    // A1-A6: Real runTechnicalOutboxSync Retry behavior against the real Express server
    await test(`[${label}] A1-A6. runTechnicalOutboxSync Retry blocks invoice/collection/treasury/stock, keeps them local, and syncs allowed technical op`, async () => {
      setConfiguredApiBaseUrl(baseUrl);
      saveStoredTokens({ accessToken: adminToken, refreshToken: loginAdmin.json.refreshToken || '' });

      const queued: SyncQueueItem[] = [
        makeQueueItem({
          userId: adminUserId,
          operationId: `Q-INV-${usePg ? 'PG' : 'JS'}`,
          operationType: 'create_sales_invoice',
          status: 'failed',
          payload: { customerId: custId, warehouseId: whId, items: [{ productId: prodId, quantity: 1, unitPrice: 100 }] },
        }),
        makeQueueItem({
          userId: adminUserId,
          operationId: `Q-COL-${usePg ? 'PG' : 'JS'}`,
          operationType: 'record_customer_payment',
          status: 'failed',
          payload: { customerId: custId, amount: 40, cashboxId },
        }),
        makeQueueItem({
          userId: adminUserId,
          operationId: `Q-TREAS-${usePg ? 'PG' : 'JS'}`,
          operationType: 'execute_cash_operation',
          status: 'failed',
          payload: { type: 'expense', amount: 15, cashboxId, category: 'test' },
        }),
        makeQueueItem({
          userId: adminUserId,
          operationId: `Q-STK-${usePg ? 'PG' : 'JS'}`,
          operationType: 'transfer_stock',
          status: 'failed',
          payload: { productId: prodId, fromWarehouseId: whId, toWarehouseId: wh2Id, quantity: 2 },
        }),
        makeQueueItem({
          userId: adminUserId,
          operationId: `Q-TECH-${usePg ? 'PG' : 'JS'}`,
          operationType: 'update_product',
          entityType: 'product',
          entityId: prodId,
          status: 'failed',
          payload: { productId: prodId, retailPrice: 105 },
        }),
      ];

      await localDb.saveSyncQueue(adminUserId, queued);
      assert.equal(isAutoDeltaPushBlocked(queued[0], 'admin'), true);
      assert.equal(isAutoDeltaPushBlocked(queued[4], 'admin'), false);

      // Run concurrent retry calls to also verify lock de-duplication (D3)
      const [outcome1, outcome2] = await Promise.all([
        runTechnicalOutboxSync({
          userId: adminUserId,
          userRole: 'admin',
          forceRetryFailed: true,
          pullDelta: true,
          skipFinancialAndManualOps: true,
          syncChannel: 'retry_technical',
        }),
        runTechnicalOutboxSync({
          userId: adminUserId,
          userRole: 'admin',
          forceRetryFailed: true,
          pullDelta: true,
          skipFinancialAndManualOps: true,
          syncChannel: 'retry_technical',
        }),
      ]);
      assert.equal(outcome1, outcome2, 'Concurrent sync calls for the same user must reuse the same lock promise');
      assert.equal(outcome1.pushedCount, 1, 'Only the 1 allowed technical op should be pushed');
      assert.equal(outcome1.syncedCount, 1, 'The 1 allowed technical op should succeed');
      assert.equal(outcome1.blockedSkippedCount, 4, 'All 4 blocked financial/stock ops must be skipped and counted');

      const afterQueue = await localDb.listSyncQueue(adminUserId);
      assert.equal(afterQueue.length, 5, 'No blocked operations may be deleted from local queue');

      for (const blockedId of [
        `Q-INV-${usePg ? 'PG' : 'JS'}`,
        `Q-COL-${usePg ? 'PG' : 'JS'}`,
        `Q-TREAS-${usePg ? 'PG' : 'JS'}`,
        `Q-STK-${usePg ? 'PG' : 'JS'}`,
      ]) {
        const item = afterQueue.find((q) => q.operationId === blockedId);
        assert.ok(item, `Blocked op ${blockedId} must remain in local queue`);
        assert.notEqual(item!.status, 'synced', `Blocked op ${blockedId} must NEVER be marked synced`);
        assert.equal(item!.status, 'failed', `Blocked op ${blockedId} keeps its non-synced status`);
      }

      const techItem = afterQueue.find((q) => q.operationId === `Q-TECH-${usePg ? 'PG' : 'JS'}`);
      assert.equal(techItem?.status, 'synced', 'Allowed technical op must be marked synced');
    });

    // D4 & D5: Delta pull preserves balances/ownership/invoice counts and push dedups allowed technical op
    await test(`[${label}] D4-D5. Delta Pull leaves invoices/cashboxes/rep balance unchanged & technical push deduplicates replay`, async () => {
      const before = await req(baseUrl, 'GET', '/api/sync/pull', { token: adminToken });
      const beforeSince = before.json.serverTime;
      const beforeInvCount = (before.json.invoices || []).length;
      const beforeCbBalances = (before.json.cashboxes || []).map((c: any) => ({ id: c.id, bal: Number(c.currentBalance || 0) }));
      const beforeRepBal = Number((before.json.representatives || []).find((r: any) => r.id === repId)?.currentBalance || 0);

      // Replay allowed op on /api/sync/push
      const techOp = {
        operationId: `Q-TECH-${usePg ? 'PG' : 'JS'}`,
        operationType: 'update_product',
        entityType: 'product',
        entityId: prodId,
        payload: { productId: prodId, retailPrice: 105 },
      };
      const replay = await req(baseUrl, 'POST', '/api/sync/push', {
        token: adminToken,
        body: { syncChannel: 'technical_delta', operations: [techOp] },
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.json.results[0].status, 'synced');
      assert.equal(replay.json.results[0].deduplicated, true);

      const delta = await req(baseUrl, 'GET', `/api/sync/pull?since=${encodeURIComponent(beforeSince)}`, { token: adminToken });
      assert.equal(delta.status, 200);
      assert.equal(delta.json.delta, true);

      const after = await req(baseUrl, 'GET', '/api/sync/pull', { token: adminToken });
      assert.equal((after.json.invoices || []).length, beforeInvCount, 'Delta pull must not create or alter invoices');
      const afterCbBalances = (after.json.cashboxes || []).map((c: any) => ({ id: c.id, bal: Number(c.currentBalance || 0) }));
      assert.deepEqual(afterCbBalances, beforeCbBalances, 'Delta pull must not alter cashbox balances');
      const afterRepBal = Number((after.json.representatives || []).find((r: any) => r.id === repId)?.currentBalance || 0);
      assert.equal(afterRepBal, beforeRepBal, 'Delta pull must not alter rep cash ownership');
      // Verify server exposes updatedAt metadata on cashboxes, warehouses, representatives, settings
      assert.ok(after.json.cashboxes[0]?.updatedAt || !usePg, 'PG cashbox pull should expose updatedAt');
      assert.ok(after.json.warehouses[0]?.updatedAt || !usePg, 'PG warehouse pull should expose updatedAt');
      assert.ok(after.json.settings?.updatedAt || !usePg, 'PG settings pull should expose updatedAt');
    });
  } finally {
    saveStoredTokens(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function main() {
  try {
    await runGroupC_LocalMergeTests();
    await runGroupD_StaticRegressionTests();

    // JSON mode
    setInjectedPool(null);
    resetPgModeCache();
    writeJsonDatabase({ ...readJsonDatabase() });
    await runModeSuite('JSON Mode');

    // PG-mem mode (NOTE: pg-mem is NOT real PostgreSQL 16/18)
    const pool = createPgMemPool();
    setInjectedPool(pool);
    resetPgModeCache();
    await initializeSchema();
    await runModeSuite('PG-mem Mode');

    console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`);
  } finally {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nTEST SUITE FAILED:', err);
  process.exit(1);
});
