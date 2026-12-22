import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { newDb } from 'pg-mem';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_sales_ind_pg_'));
process.env.TEJARTY_DATA_DIR = TMP_DIR;
process.env.AWLAD_DATA_DIR = TMP_DIR;
process.env.DATABASE_URL = 'postgres://pgmem:local/tejarty_test';
process.env.TEJARTY_REQUIRE_POSTGRES = 'false';
process.env.AWLAD_REQUIRE_POSTGRES = 'false';

const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { createApiApp } = await import('../app.js');
const { resetAllRateLimitsForTests } = await import('../middleware/auth.js');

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

async function req(baseUrl, method, urlPath, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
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

console.log('\n=== TEJARTY STORE Sales Indicators PostgreSQL (pg-mem) HTTP & RBAC Tests ===');

resetAllRateLimitsForTests();
const pool = createPgMemPool();
setInjectedPool(pool);
resetPgModeCache();
const initRes = await initializeSchema();
assert.equal(initRes.success, true, initRes.error || 'PG schema init failed');

const app = createApiApp();
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;

try {
  // 1. Bootstrap admin
  const boot = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
    body: { fullName: 'المدير العام', username: 'admin', password: 'AdminPassword123!' },
  });
  assert.equal(boot.status, 201);

  const adminLogin = await req(baseUrl, 'POST', '/api/auth/login', {
    body: { username: 'admin', password: 'AdminPassword123!' },
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.json.accessToken;

  // 2. Create manager WITH canManageSettings=true
  const createMgr = await req(baseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: {
      fullName: 'مدير تشغيل',
      username: 'manager1',
      password: 'ManagerPassword123!',
      role: 'manager',
      permissions: { canManageSettings: true, canViewReports: true },
    },
  });
  assert.equal(createMgr.status, 201);

  const mgrLogin = await req(baseUrl, 'POST', '/api/auth/login', {
    body: { username: 'manager1', password: 'ManagerPassword123!' },
  });
  assert.equal(mgrLogin.status, 200);
  const mgrToken = mgrLogin.json.accessToken;

  // 3. Default bootstrap returns auto/auto
  const initBoot = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
  assert.equal(initBoot.status, 200);
  assert.deepEqual(initBoot.json.data.settings.extraSettings.salesIndicators, {
    retailMode: 'auto',
    combinedMode: 'auto',
  });
  console.log('  [PASS] 1. Default PG bootstrap returns { retailMode: "auto", combinedMode: "auto" }');

  // 4. Manager (even with canManageSettings) blocked from PUT /api/admin/settings/sales-indicators
  const mgrForbidden = await req(baseUrl, 'PUT', '/api/admin/settings/sales-indicators', {
    token: mgrToken,
    body: { retailMode: 'show', combinedMode: 'show' },
  });
  assert.equal(mgrForbidden.status, 403);
  console.log('  [PASS] 2. Non-admin manager with canManageSettings blocked with 403 on dedicated route');

  // 5. Admin saves manual hide in PostgreSQL
  const adminSave = await req(baseUrl, 'PUT', '/api/admin/settings/sales-indicators', {
    token: adminToken,
    body: { retailMode: 'hide', combinedMode: 'hide' },
  });
  assert.equal(adminSave.status, 200);
  assert.equal(adminSave.json.salesIndicators.retailMode, 'hide');
  assert.equal(adminSave.json.salesIndicators.combinedMode, 'hide');
  console.log('  [PASS] 3. Admin saves manual hide settings to PostgreSQL system_settings.extra_settings');

  // 6. Manager spoof attempt via generic PUT /api/admin/settings cannot overwrite salesIndicators
  const spoof = await req(baseUrl, 'PUT', '/api/admin/settings', {
    token: mgrToken,
    body: {
      companyName: 'TEJARTY STORE',
      extraSettings: { salesIndicators: { retailMode: 'show', combinedMode: 'show' } },
    },
  });
  assert.equal(spoof.status, 200);

  // 7. Both admin & manager bootstrap read persisted hide/hide
  const mgrBoot = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: mgrToken });
  assert.equal(mgrBoot.status, 200);
  assert.equal(mgrBoot.json.data.settings.extraSettings.salesIndicators.retailMode, 'hide');
  assert.equal(mgrBoot.json.data.settings.extraSettings.salesIndicators.combinedMode, 'hide');
  console.log('  [PASS] 4. Generic PUT /api/admin/settings ignores non-admin salesIndicators override & manager sees approved values');

  // 8. Invalid mode rejected with 400
  const invalid = await req(baseUrl, 'PUT', '/api/admin/settings/sales-indicators', {
    token: adminToken,
    body: { retailMode: 'invalid_value' },
  });
  assert.equal(invalid.status, 400);
  console.log('  [PASS] 5. Invalid visibility mode rejected with 400');

  // 9. Admin resets back to auto
  const reset = await req(baseUrl, 'PUT', '/api/admin/settings/sales-indicators', {
    token: adminToken,
    body: { retailMode: 'auto', combinedMode: 'auto' },
  });
  assert.equal(reset.status, 200);
  assert.equal(reset.json.salesIndicators.retailMode, 'auto');
  assert.equal(reset.json.salesIndicators.combinedMode, 'auto');
  const afterReset = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: mgrToken });
  assert.equal(afterReset.json.data.settings.extraSettings.salesIndicators.retailMode, 'auto');
  assert.equal(afterReset.json.data.settings.extraSettings.salesIndicators.combinedMode, 'auto');
  console.log('  [PASS] 6. Admin reset to auto persists in PostgreSQL and propagates to all users');

  console.log('\nALL PG HTTP SALES INDICATORS TESTS PASSED: 6/6\n');
} finally {
  server.close();
  setInjectedPool(null);
  resetPgModeCache();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
}
