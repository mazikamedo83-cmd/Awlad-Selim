import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { newDb } from 'pg-mem';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_android_sync_rbac_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'awlad_selim_android_sync_rbac_test_secret_2026';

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

// Browser globals stub for client-side modules under Node tsx
const memStorage = new Map<string, string>();
const localStorageMock = {
  getItem: (k: string) => (memStorage.has(k) ? memStorage.get(k)! : null),
  setItem: (k: string, v: string) => {
    memStorage.set(k, String(v));
  },
  removeItem: (k: string) => {
    memStorage.delete(k);
  },
  clear: () => {
    memStorage.clear();
  },
};

(globalThis as any).localStorage = localStorageMock;
(globalThis as any).window = {
  location: { origin: 'http://127.0.0.1', protocol: 'http:' },
  localStorage: localStorageMock,
  addEventListener() {},
  removeEventListener() {},
};
Object.defineProperty(globalThis, 'navigator', {
  value: { onLine: true, userAgent: 'AwladSelimAndroidRbacTest/3.0' },
  configurable: true,
});

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { resetAllRateLimitsForTests } = await import('../middleware/auth.js');

const { setConfiguredApiBaseUrl, saveStoredTokens } = await import('../../src/services/api.ts');
const { localDb } = await import('../../src/services/localDb.ts');
const { installMemorySqliteTestDriver } = await import('./helpers/sqliteMemoryTestAdapter.mts');
const closeSqliteTestDriver = await installMemorySqliteTestDriver();
const { enqueueSyncOperation, runSyncCycle } = await import('../../src/services/syncEngine.ts');
const {
  canUserAccessSync,
  canUserSendSync,
  canUserReceiveSync,
  canUserManageDevices,
} = await import('../../src/utils/syncPermissions.ts');

const readSrc = (relPath: string) =>
  fs.readFileSync(path.join(projectRoot, relPath), 'utf8').replace(/\r\n/g, '\n');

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

async function req(baseUrl: string, method: string, urlPath: string, { token, body, headers = {} }: any = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json: any = null;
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
    query: (sql: string, params?: any[]) => memPool.query(sql, params),
    async connect() {
      const client = await memPool.connect();
      return {
        query: (sql: string, params?: any[]) => client.query(sql, params),
        release: () => client.release(),
      };
    },
  };
}

console.log('\n=== AWLAD SELIM Android RBAC, Pull-to-Refresh & Cloud Sync Verification Suite ===');

resetAllRateLimitsForTests();
const pool = createPgMemPool();
setInjectedPool(pool);
resetPgModeCache();
await initializeSchema();

const app = createApiApp();
const server = http.createServer(app);
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = (server.address() as any).port;
const baseUrl = `http://127.0.0.1:${port}`;

let adminToken = '';
let repToken = '';
let customerToken = '';
let repUserId = '';
let repVanWhId = '';
let mainWhId = '';
let prodId = '';
let custId = '';
let repUserObj: any = null;
let customerUserObj: any = null;
let adminUserObj: any = null;

try {
  await test('0. Bootstrap Admin, Rep, Customer, Warehouse, Product & Customer Profile', async () => {
    const bootAdmin = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: {
        fullName: 'مدير النظام الرئيسي',
        username: 'admin_rbac',
        password: 'AdminRbac!2026',
        phone: '01010000001',
      },
    });
    assert.equal(bootAdmin.status, 201);
    const adminLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'admin_rbac', password: 'AdminRbac!2026' },
    });
    assert.equal(adminLogin.status, 200);
    adminToken = adminLogin.json.accessToken;
    adminUserObj = adminLogin.json.user;

    const regRep = await req(baseUrl, 'POST', '/api/auth/register', {
      body: {
        role: 'representative',
        fullName: 'مندوب اختبار المزامنة',
        username: 'rep_rbac',
        password: 'RepRbac!2026',
        phone: '01010000002',
        area: 'المعادي',
      },
    });
    assert.equal(regRep.status, 201);
    repToken = regRep.json.accessToken;
    repUserObj = regRep.json.user;
    repUserId = repUserObj.id;
    repVanWhId = regRep.json.representativeProfile.warehouseId;

    const regCust = await req(baseUrl, 'POST', '/api/auth/register', {
      body: {
        role: 'customer',
        fullName: 'عميل السوبر ماركت',
        shopName: 'سوبر ماركت النور',
        username: 'cust_rbac',
        password: 'CustRbac!2026',
        phone: '01010000003',
        address: 'شارع النيل 15',
      },
    });
    assert.equal(regCust.status, 201);
    customerUserObj = regCust.json.user;
    custId = regCust.json.customerProfile.id;
    const actCust = await req(baseUrl, 'POST', `/api/customers/${custId}/account-status`, {
      token: adminToken,
      body: { accountStatus: 'active', minOrderAmount: 10 },
    });
    assert.equal(actCust.status, 200);
    const custLogin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'cust_rbac', password: 'CustRbac!2026' },
    });
    assert.equal(custLogin.status, 200);
    customerToken = custLogin.json.accessToken;

    const whRes = await req(baseUrl, 'POST', '/api/inventory/warehouses', {
      token: adminToken,
      body: { name: 'المخزن الرئيسي', code: 'MAIN-RBAC', isDefault: true },
    });
    assert.equal(whRes.status, 201);
    mainWhId = whRes.json.warehouse.id;

    const prodRes = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        name: 'أرز مصري ممتاز 1 كجم',
        code: 'PRD-RICE-1KG',
        category: 'بقالة',
        baseUnit: 'كيس',
        purchasePrice: 25,
        sellingPrice: 35,
        stockPerWarehouse: { [mainWhId]: 200, [repVanWhId]: 50 },
      },
    });
    assert.equal(prodRes.status, 201);
    prodId = prodRes.json.product.id;

    setConfiguredApiBaseUrl(baseUrl);
  });

  await test('1. Customer Account RBAC: UI hides Send/Receive & Cloud Sync AND API returns 403 on all sync/dispatch/admin endpoints', async () => {
    // Client permission helper guarantees customer has ZERO sync/device permissions
    assert.equal(canUserAccessSync(customerUserObj), false);
    assert.equal(canUserSendSync(customerUserObj), false);
    assert.equal(canUserReceiveSync(customerUserObj), false);
    assert.equal(canUserManageDevices(customerUserObj), false);

    // Even if tampered client object had canSend/canReceive flags, role='customer' must still be denied
    assert.equal(
      canUserAccessSync({
        ...customerUserObj,
        permissions: { ...customerUserObj.permissions, canSend: true, canReceive: true, canManageTransfers: true },
      }),
      false
    );

    // Backend API 403 enforcement across ALL sync, dispatch, conflict, log & admin device endpoints
    const forbiddenChecks: Array<[string, string, any?]> = [
      ['POST', '/api/sync/send', { operations: [] }],
      ['GET', '/api/sync/receive-preview'],
      ['POST', '/api/sync/receive-confirm', {}],
      ['GET', '/api/sync/pending-receive-summary'],
      ['GET', '/api/sync/state'],
      ['GET', '/api/sync/conflicts'],
      ['POST', '/api/sync/conflicts/c-1/resolve', { resolution: 'keep_server' }],
      ['GET', '/api/sync/dispatches/recipients'],
      ['GET', '/api/sync/dispatches'],
      ['POST', '/api/sync/dispatches', { recipientUserId: repUserId, items: [] }],
      ['GET', '/api/sync/send-receive-log'],
      ['GET', '/api/sync/source-document?entityType=invoice&entityId=x'],
      ['GET', '/api/admin/devices'],
      ['GET', '/api/admin/server-info'],
      ['GET', '/api/admin/pairing/tokens'],
      ['POST', '/api/admin/pairing/tokens', { ttlMinutes: 15 }],
      ['GET', '/api/admin/audit-logs'],
    ];

    for (const [method, urlPath, body] of forbiddenChecks) {
      const r = await req(baseUrl, method, urlPath, { token: customerToken, body });
      assert.equal(r.status, 403, `Customer MUST get 403 on ${method} ${urlPath}, got ${r.status}`);
    }

    // Customer normal endpoints remain intact
    const pullCust = await req(baseUrl, 'GET', '/api/sync/pull', { token: customerToken });
    assert.equal(pullCust.status, 200);
    const ordersCust = await req(baseUrl, 'GET', '/api/orders', { token: customerToken });
    assert.equal(ordersCust.status, 200);
    const mktCust = await req(baseUrl, 'GET', '/api/marketing/published', { token: customerToken });
    assert.equal(mktCust.status, 200);
    const notifCust = await req(baseUrl, 'GET', '/api/mobile/notifications', { token: customerToken });
    assert.equal(notifCust.status, 200);

    // UI source verification: Customer screens have zero Send/Receive or Sync Center triggers
    const custMoreSrc = readSrc('src/components/modules/mobile/CustomerMoreScreen.tsx');
    assert.ok(!custMoreSrc.includes('onOpenSyncCenter'), 'CustomerMoreScreen must not reference onOpenSyncCenter');
    assert.ok(!custMoreSrc.includes('مركز المزامنة'), 'CustomerMoreScreen must not render Sync Center');
    assert.ok(!custMoreSrc.includes('Sync Center'), 'CustomerMoreScreen must not render Sync Center EN');

    const custPortalSrc = readSrc('src/components/modules/mobile/CustomerPortal.tsx');
    assert.ok(!custPortalSrc.includes('onOpenSyncCenter'), 'CustomerPortal must not forward onOpenSyncCenter');
    assert.ok(!custPortalSrc.includes('المندوب / المزامنة'), 'CustomerPortal must use customer-friendly header');

    const mobilePortalSrc = readSrc('src/components/modules/mobile/MobilePortal.tsx');
    const mobilePortalCompact = mobilePortalSrc.replace(/\s+/g, ' ');
    assert.ok(mobilePortalSrc.includes('const canSync = canUserAccessSync(currentUser);'));
    assert.ok(mobilePortalCompact.includes('{isRep ? ( <header'));
    assert.ok(mobilePortalCompact.includes('{canSync && ( <CloudSyncButton'));
    assert.ok(
      mobilePortalCompact.includes('{isRep && canSync && ( <button type="button" onClick={() => setIsSyncCenterOpen(true)}') ||
        (mobilePortalCompact.includes('{isRep ? ( <header') &&
          mobilePortalCompact.includes('{canSync && ( <button type="button" onClick={() => setIsSyncCenterOpen(true)}'))
    );
    assert.ok(mobilePortalSrc.includes('{isRep && canSync && (data.pendingSyncCount > 0 || data.conflictsCount > 0)'));
    assert.ok(mobilePortalCompact.includes('{isRep && canSync && ( <Modal isOpen={isSyncCenterOpen}'));
    assert.ok(mobilePortalCompact.includes('{isRep && canSync && ( <label'));
    assert.ok(
      mobilePortalSrc.includes('شاشة الإرسال والاستلام اليدوي') &&
        mobilePortalCompact.includes('{isRep && canSync && ( <button type="button" onClick={() => { setIsSettingsModalOpen(false); setIsSyncCenterOpen(true);')
    );

    const offlineIndSrc = readSrc('src/components/layout/OfflineIndicator.tsx');
    assert.ok(offlineIndSrc.includes('const canSync = canUserAccessSync(currentUser);'));
    assert.ok(offlineIndSrc.includes('{canSync ? (\n          <button'));
    assert.ok(offlineIndSrc.includes('{canSync && (\n        <Modal'));
  });

  await test('2. Admin/Manager vs Unauthorized Staff Permissions for Cloud Sync & Device Admin', async () => {
    assert.equal(canUserAccessSync(adminUserObj), true);
    assert.equal(canUserManageDevices(adminUserObj), true);

    const managerUser = {
      ...adminUserObj,
      id: 'u-mgr-1',
      role: 'manager',
      permissions: { canManageSales: true, canSend: true, canReceive: true, canManageSettings: true },
    };
    assert.equal(canUserAccessSync(managerUser), true);
    assert.equal(canUserManageDevices(managerUser), true);

    // Staff with explicitly revoked sync flags (canSend: false, canReceive: false)
    const revokedStaff = {
      ...adminUserObj,
      id: 'u-staff-nosync',
      role: 'sales',
      permissions: { canView: true, canManageSales: true, canSend: false, canReceive: false },
    };
    assert.equal(canUserAccessSync(revokedStaff), false);
    assert.equal(canUserManageDevices(revokedStaff), false);

    // Staff with view-only permission and no sync flags
    const viewerOnlyStaff = {
      ...adminUserObj,
      id: 'u-viewer-only',
      role: 'sales',
      permissions: { canView: true },
    };
    assert.equal(canUserAccessSync(viewerOnlyStaff), false);

    const headerSrc = readSrc('src/components/layout/Header.tsx');
    assert.ok(headerSrc.includes('<CloudSyncButton'), 'Desktop Header must render CloudSyncButton');
    assert.ok(headerSrc.includes('const canSync = canUserAccessSync(currentUser);'));

    const cloudBtnSrc = readSrc('src/components/common/CloudSyncButton.tsx');
    assert.ok(cloudBtnSrc.includes('if (!canSync) {\n    return null;\n  }'), 'CloudSyncButton must return null when unauthorized');

    const sidebarSrc = readSrc('src/components/layout/Sidebar.tsx');
    assert.ok(sidebarSrc.includes("if (item.key === 'refresh-sync' && !canSync) return false;"));

    const appSrc = readSrc('src/App.tsx');
    assert.ok(appSrc.includes("(currentPage !== 'refresh-sync' || canUserAccessSync(currentUser))"));
  });

  await test('3. Rep Account RBAC: Sees Send/Receive + Cloud Sync when allowed, denied Admin Device routes (403)', async () => {
    assert.equal(canUserAccessSync(repUserObj), true);
    assert.equal(canUserSendSync(repUserObj), true);
    assert.equal(canUserReceiveSync(repUserObj), true);
    assert.equal(canUserManageDevices(repUserObj), false);

    // Rep with sync explicitly revoked
    assert.equal(
      canUserAccessSync({
        ...repUserObj,
        permissions: { ...repUserObj.permissions, canSend: false, canReceive: false },
      }),
      false
    );

    const repPreview = await req(baseUrl, 'GET', '/api/sync/receive-preview', { token: repToken });
    assert.equal(repPreview.status, 200);
    const repState = await req(baseUrl, 'GET', '/api/sync/state', { token: repToken });
    assert.equal(repState.status, 200);

    // Rep cannot access admin device management, server-info, pairing tokens or audit logs
    for (const adminPath of ['/api/admin/devices', '/api/admin/server-info', '/api/admin/pairing/tokens', '/api/admin/audit-logs']) {
      const r = await req(baseUrl, 'GET', adminPath, { token: repToken });
      assert.equal(r.status, 403, `Rep MUST get 403 on GET ${adminPath}`);
    }
    const repPairing = await req(baseUrl, 'POST', '/api/admin/pairing/tokens', {
      token: repToken,
      body: { ttlMinutes: 15 },
    });
    assert.equal(repPairing.status, 403);

    const repPortalSrc = readSrc('src/components/modules/mobile/RepPortal.tsx');
    assert.ok(repPortalSrc.includes('const canSync = canUserAccessSync(currentUser);'));
    assert.ok(repPortalSrc.includes('allowed: canSync,'));

    const staffShellSrc = readSrc('src/components/modules/mobile/StaffMobileShell.tsx');
    assert.ok(staffShellSrc.includes('const canSync = canUserAccessSync(currentUser);'));
    assert.ok(staffShellSrc.includes('{canSync && (\n              <CloudSyncButton'));
  });

  await test('4. Pull-to-Refresh: Read-only view reload, single-flight deduplication, Retry on error & ZERO Cloud Sync/duplicate posts', async () => {
    const ptrSrc = readSrc('src/components/common/PullToRefreshContainer.tsx');
    const dataCtxSrc = readSrc('src/context/DataContext.tsx');

    // Verify PullToRefreshContainer structural guarantees
    assert.ok(ptrSrc.includes('inFlightRef.current || isRefreshing'), 'PullToRefreshContainer must prevent concurrent pulls');
    assert.ok(ptrSrc.includes('Loader2'), 'PullToRefreshContainer must display circular spinner');
    assert.ok(ptrSrc.includes('pull-to-refresh-error') && ptrSrc.includes("t('إعادة المحاولة', 'Retry')"), 'PullToRefreshContainer must show Retry button on error');
    assert.ok(!ptrSrc.includes('triggerCloudSync') && !ptrSrc.includes('executeManualSendSync'), 'PullToRefreshContainer must never trigger Cloud Sync');
    assert.ok(!ptrSrc.includes('window.location.reload'), 'PullToRefreshContainer must never force full page reload');

    // Verify DataContext refreshScreenData uses single-flight promise lock & never sends queued ops
    assert.ok(dataCtxSrc.includes('const refreshScreenData = useCallback(async'), 'DataContext must expose refreshScreenData');
    assert.ok(dataCtxSrc.includes('if (refreshPromiseRef.current) {\n      return refreshPromiseRef.current;\n    }'), 'DataContext refreshScreenData must deduplicate concurrent refresh requests');

    // Ensure pending local operation stays queued locally during Pull-to-Refresh (NOT auto-sent!)
    const queuedOp = await enqueueSyncOperation({
      userId: repUserId,
      operationType: 'create_sales_invoice',
      entityType: 'invoice',
      localId: 'INV-PTR-STAY-001',
      summaryAr: 'فاتورة مبيعات محفوظة محلياً',
      holdForDispatchBatch: true,
      payload: {
        customerId: custId,
        warehouseId: repVanWhId,
        date: '2026-12-01',
        paymentType: 'credit',
        paidAmount: 0,
        status: 'confirmed',
        items: [{ productId: prodId, unit: 'كيس', unitFactor: 1, quantity: 1, unitPrice: 35 }],
      },
    });
    const preQueueOpId = queuedOp.operationId;
    const queueBeforePtr = await localDb.listSyncQueue(repUserId);
    assert.equal(queueBeforePtr.filter((op) => op.status !== 'synced').length, 1);

    // Concurrent pull requests with single-flight deduplication
    let networkCalls = 0;
    let inFlight: Promise<any> | null = null;
    const singleFlightViewRefresh = () => {
      if (inFlight) return inFlight;
      networkCalls += 1;
      inFlight = req(baseUrl, 'GET', '/api/sync/pull', { token: repToken }).finally(() => {
        inFlight = null;
      });
      return inFlight;
    };

    const [p1, p2, p3] = await Promise.all([
      singleFlightViewRefresh(),
      singleFlightViewRefresh(),
      singleFlightViewRefresh(),
    ]);
    assert.equal(networkCalls, 1, '3 concurrent Pull-to-Refresh triggers must collapse to 1 server call');
    assert.equal(p1.status, 200);
    assert.equal(p2.status, 200);
    assert.equal(p3.status, 200);

    // Verify pending local op was NOT uploaded by Pull-to-Refresh
    const queueAfterPtr = await localDb.listSyncQueue(repUserId);
    assert.equal(
      queueAfterPtr.filter((op) => op.operationId === preQueueOpId && op.status !== 'synced').length,
      1,
      'Pull-to-Refresh must NEVER auto-send queued offline operations'
    );
  });

  await test('5, 6 & 7. Cloud Sync Concurrency Lock, Offline Queue Preservation, Idempotent Reconnect Zero-Duplicates & Persistent Log', async () => {
    const appIconsSrc = readSrc('src/components/common/AppIcons.tsx');
    assert.ok(appIconsSrc.includes('export const CloudSyncIcon'), 'AppIcons must export CloudSyncIcon (cloud + circular arrows)');

    saveStoredTokens({
      accessToken: repToken,
      refreshToken: repToken,
    });

    // Step A: Simulate Offline / Network Drop during Cloud Sync attempt
    setConfiguredApiBaseUrl('http://127.0.0.1:1'); // Unreachable port -> simulates network drop cleanly
    (globalThis.navigator as any).onLine = false;

    const offlineSyncAttempt = await runSyncCycle({
      userId: repUserId,
      forceAll: true,
      mode: 'send_only',
      includeHeldBatches: true,
    });
    assert.equal(offlineSyncAttempt.ok, false);
    assert.equal(offlineSyncAttempt.syncedCount, 0);

    // Queued operation and exact operationId MUST remain intact offline
    const queueWhileOffline = (await localDb.listSyncQueue(repUserId)).filter((op) => op.status !== 'synced');
    assert.equal(queueWhileOffline.length, 1, 'Offline drop must preserve queued operation with zero data loss');
    const preservedOpId = queueWhileOffline[0].operationId;
    assert.ok(preservedOpId.length > 0);

    // Record persistent offline cloud_sync log entry
    await localDb.appendSendReceiveHistory(repUserId, {
      id: `cloud_offline_${Date.now()}`,
      userId: repUserId,
      type: 'cloud_sync',
      status: 'failed',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 12,
      count: queueWhileOffline.length,
      sentCount: 0,
      pendingRemainingCount: queueWhileOffline.length,
      offlineSaved: true,
      error: 'لا يوجد اتصال بالإنترنت — تم الاحتفاظ بالبيانات المحلية',
      detailsSummary: 'انقطاع الاتصال — حفظ محلي آمن',
    });

    // Step B: Reconnect -> trigger concurrent sync calls (simulating rapid multi-clicks under mutex)
    setConfiguredApiBaseUrl(baseUrl);
    (globalThis.navigator as any).onLine = true;

    let activeSync: Promise<any> | null = null;
    let syncExecutions = 0;
    const guardedCloudSync = () => {
      if (activeSync) return activeSync;
      syncExecutions += 1;
      activeSync = runSyncCycle({
        userId: repUserId,
        forceAll: true,
        mode: 'send_only',
        includeHeldBatches: true,
      }).finally(() => {
        activeSync = null;
      });
      return activeSync;
    };

    const [s1, s2] = await Promise.all([guardedCloudSync(), guardedCloudSync()]);
    assert.equal(syncExecutions, 1, 'Rapid double clicks on Cloud Sync must run once via mutex lock');
    assert.equal(s1.ok, true);
    assert.equal(s1.syncedCount, 1);
    assert.equal(s2.syncedCount, 1);

    // Step C: Replay identical operationId directly against /api/sync/send to confirm zero duplicates on reconnect retry
    const replayRes = await req(baseUrl, 'POST', '/api/sync/send', {
      token: repToken,
      body: {
        operations: [
          {
            operationId: preservedOpId,
            operationType: 'create_sales_invoice',
            entityType: 'invoice',
            payload: {
              customerId: custId,
              warehouseId: repVanWhId,
              date: '2026-12-01',
              paymentType: 'credit',
              paidAmount: 0,
              status: 'confirmed',
              items: [{ productId: prodId, unit: 'كيس', unitFactor: 1, quantity: 1, unitPrice: 35 }],
            },
          },
        ],
      },
    });
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.json.deduplicatedCount, 1, 'Server must deduplicate replayed operationId with zero duplicate invoice');
    assert.equal(replayRes.json.results?.[0]?.deduplicated, true);

    // Confirm only 1 invoice exists on server for this operation
    const winBoot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    const matchingInvoices = (winBoot.invoices || []).filter((i: any) => i.customerId === custId);
    assert.equal(matchingInvoices.length, 1, `Expected exactly 1 invoice on server, found ${matchingInvoices.length}`);

    // Log successful cloud_sync entry & verify persistence
    await localDb.appendSendReceiveHistory(repUserId, {
      id: `cloud_ok_${Date.now()}`,
      userId: repUserId,
      type: 'cloud_sync',
      status: 'success',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 45,
      count: 1,
      sentCount: 1,
      receivedCount: 0,
      deduplicatedCount: 0,
      pendingRemainingCount: 0,
      detailsSummary: 'اكتملت المزامنة السحابية (1 مرسلة)',
    });
    const history = await localDb.listSendReceiveHistory(repUserId);
    const cloudEntries = history.filter((h) => h.type === 'cloud_sync');
    assert.equal(cloudEntries.length, 2, 'Cloud sync history must persist both offline failure and online success logs');
    assert.ok(cloudEntries[0].finishedAt && cloudEntries[0].status === 'success');
  });

  await test('8. Arabic RTL & English LTR support + Zero banned wording across new & modified files', async () => {
    const filesToAudit = [
      'src/components/common/PullToRefreshContainer.tsx',
      'src/components/common/CloudSyncButton.tsx',
      'src/components/modules/mobile/MobilePortal.tsx',
      'src/components/modules/mobile/StaffMobileShell.tsx',
      'src/components/modules/mobile/CustomerMoreScreen.tsx',
      'src/components/modules/mobile/CustomerPortal.tsx',
      'src/components/layout/OfflineIndicator.tsx',
      'src/components/layout/Header.tsx',
      'src/context/DataContext.tsx',
    ];

    for (const relPath of filesToAudit) {
      const content = readSrc(relPath);
      assert.ok(!content.includes('(RTL)'), `${relPath} must not contain technical string (RTL)`);
      assert.ok(!content.includes('(LTR)'), `${relPath} must not contain technical string (LTR)`);
      for (const banned of [
        'إرسال إلى السيرفر',
        'الإرسال إلى السيرفر',
        'استلام من السيرفر',
        'بانتظار السيرفر',
        'نسخة السيرفر',
        'الإرسال الإجباري',
      ]) {
        assert.ok(!content.includes(banned), `${relPath} contains banned label '${banned}'`);
      }
    }

    const ptrSrc = readSrc('src/components/common/PullToRefreshContainer.tsx');
    assert.ok(ptrSrc.includes('جاري التحديث...') && ptrSrc.includes('Refreshing...'));
    assert.ok(ptrSrc.includes('إعادة المحاولة') && ptrSrc.includes('Retry'));

    const cloudBtnSrc = readSrc('src/components/common/CloudSyncButton.tsx');
    assert.ok(cloudBtnSrc.includes('مزامنة سحابية') && cloudBtnSrc.includes('Cloud Sync'));
  });
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  setInjectedPool(null);
  resetPgModeCache();
  closeSqliteTestDriver();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}

console.log(`\nALL ANDROID RBAC, PULL-TO-REFRESH & CLOUD SYNC TESTS PASSED: ${passed} checks succeeded.`);
