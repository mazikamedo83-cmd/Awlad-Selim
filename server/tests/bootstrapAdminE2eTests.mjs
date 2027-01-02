import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { newDb } from 'pg-mem';

const require = createRequire(import.meta.url);

process.env.NODE_ENV = 'test';
const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_boot_e2e_'));
const dataDir = path.join(sandboxDir, 'data');
fs.mkdirSync(dataDir, { recursive: true });
process.env.AWLAD_DATA_DIR = dataDir;
process.env.JWT_SECRET = 'bootstrap_e2e_jwt_secret_2026_verified_1234567890';

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { resetAllRateLimitsForTests } = await import('../middleware/auth.js');
const { bootstrapAdmin, ensureInstallationId, getAuthStatus } = await import('../db/stores/authStore.js');
const { getLegacyInTransitReview } = await import('../db/stores/treasuryStore.js');
const {
  resolveProgramDataPaths,
  saveProtectedDatabaseConfig,
  readNonSecretRuntimeEnv,
  readDesktopBootstrapTokenFile,
  clearDesktopBootstrapTokenFile,
} = require('../../electron/smartSetup/dpapiVault.cjs');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name}:`, err);
  }
}

function createPgMemPool() {
  const mem = newDb({ autoCreateForeignKeyIndices: true });
  const pgAdapter = mem.adapters.createPg();
  return new pgAdapter.Pool();
}

async function httpReq(baseUrl, method, urlPath, { body, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text, headers: res.headers };
}

function startSocketSimServer(apiApp) {
  const srv = http.createServer((req, res) => {
    const simIp = req.headers['x-test-sim-socket-ip'];
    if (typeof simIp === 'string' && simIp.trim()) {
      delete req.headers['x-test-sim-socket-ip'];
      Object.defineProperty(req.socket, 'remoteAddress', {
        value: simIp.trim(),
        configurable: true,
      });
    }
    apiApp(req, res);
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv)));
}

console.log('\n=== First-Run Super Admin Bootstrap E2E & Concurrency Verification Suite ===');

try {
  // -------------------------------------------------------------------------
  // 1. Empty PostgreSQL DB (pg-mem): Windows Electron Service Attach + Token Handoff
  // -------------------------------------------------------------------------
  await test('1. Windows Production Service Attach (desktop-bootstrap.token) + First Super Admin + Immediate Login', async () => {
    const pdRoot = path.join(sandboxDir, 'pd_win');
    const paths = resolveProgramDataPaths({ programDataRoot: pdRoot });
    const prevEnv = { ...process.env };

    try {
      saveProtectedDatabaseConfig({
        paths,
        pgPassword: 'WinPgSecretPassword#2026',
        jwtSecret: 'WinJwtSecretKey#2026_1234567890',
        internalBootstrapToken: 'win_service_internal_token_2026_32chars_minimum_abc',
        dpapiProtect: (b) => b,
        dpapiUnprotect: (b) => b,
      });

      // Simulate non-elevated asInvoker Electron UI reading config/desktop-bootstrap.token (NOT secrets vault)
      const handoffToken = readDesktopBootstrapTokenFile({ paths });
      assert.equal(handoffToken, 'win_service_internal_token_2026_32chars_minimum_abc');

      const nonSecretEnv = {};
      readNonSecretRuntimeEnv({ paths, env: nonSecretEnv });
      assert.equal(nonSecretEnv.AWLAD_INTERNAL_BOOTSTRAP_TOKEN, undefined);

      process.env.NODE_ENV = 'production';
      process.env.AWLAD_ELECTRON = 'true';
      process.env.AWLAD_IS_PACKAGED = 'true';
      process.env.AWLAD_REQUIRE_POSTGRES = 'true';
      process.env.ALLOW_MOBILE_LAN_HTTP = 'true';
      process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN = handoffToken;
      delete process.env.BOOTSTRAP_ADMIN_SECRET;

      const pool = createPgMemPool();
      setInjectedPool(pool);
      resetPgModeCache();
      await initializeSchema();
      resetAllRateLimitsForTests();

      const srv = await startSocketSimServer(createApiApp());
      const baseUrl = `http://127.0.0.1:${srv.address().port}`;
      try {
        const statusRes = await httpReq(baseUrl, 'GET', '/api/auth/status');
        assert.equal(statusRes.status, 200);
        assert.equal(statusRes.json?.needsAdminSetup, true);
        assert.equal(statusRes.json?.requiresBootstrapSecret, false);

        const bootRes = await httpReq(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
          headers: { 'X-Electron-Bootstrap-Token': handoffToken },
          body: {
            companyName: 'شركة أولاد سليم',
            fullName: 'أحمد سليم',
            username: 'win_super_admin',
            password: 'SuperAdmin#2026',
            phone: '01012345678',
          },
        });
        assert.equal(bootRes.status, 201);
        assert.equal(bootRes.json?.ok, true);
        assert.equal(bootRes.json?.user?.role, 'admin');
        assert.equal(bootRes.json?.user?.permissions?.canManageUsers, true);
        assert.equal(bootRes.text.includes('SuperAdmin#2026'), false);
        assert.equal(bootRes.text.includes('passwordHash'), false);

        // Verify atomic PG state (zero duplicates / full setup)
        const usersCnt = await pool.query('SELECT COUNT(*)::int AS c FROM users');
        const lockCnt = await pool.query('SELECT COUNT(*)::int AS c FROM system_bootstrap_lock');
        const whCnt = await pool.query('SELECT COUNT(*)::int AS c FROM warehouses');
        const cbOpRows = await pool.query(
          `SELECT id, is_default, is_system, subtype, status FROM cashboxes WHERE COALESCE(is_system, FALSE) = FALSE AND id <> 'cb-in-transit'`
        );
        const cbSysRows = await pool.query(
          `SELECT id, is_system FROM cashboxes WHERE id = 'cb-in-transit'`
        );
        const cbAllCnt = await pool.query('SELECT COUNT(*)::int AS c FROM cashboxes');
        const idnCnt = await pool.query('SELECT COUNT(*)::int AS c FROM identities');
        const roleCnt = await pool.query('SELECT COUNT(*)::int AS c FROM identity_roles');
        assert.equal(usersCnt.rows[0].c, 1);
        assert.equal(lockCnt.rows[0].c, 1);
        assert.equal(whCnt.rows[0].c, 1);
        assert.equal(cbOpRows.rows.length, 1, 'Bootstrap must create exactly 1 operational cashbox (cb-main)');
        assert.equal(cbOpRows.rows[0].id, 'cb-main');
        assert.equal(cbOpRows.rows[0].is_default, true);
        assert.equal(cbOpRows.rows[0].is_system, false);
        assert.equal(cbOpRows.rows[0].subtype, 'main_cashbox');
        assert.equal(cbOpRows.rows[0].status, 'active');
        assert.equal(cbSysRows.rows.length, 0, 'Retired cb-in-transit must NOT be created on a fresh database');
        assert.equal(cbAllCnt.rows[0].c, 1, 'Total cashboxes on a fresh database must be strictly cb-main');
        assert.equal(idnCnt.rows[0].c, 1);
        assert.equal(roleCnt.rows[0].c, 1);

        clearDesktopBootstrapTokenFile({ paths });
        assert.equal(fs.existsSync(paths.desktopBootstrapTokenPath), false);

        // Repeat request MUST be rejected
        const repeatRes = await httpReq(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
          headers: { 'X-Electron-Bootstrap-Token': handoffToken },
          body: {
            fullName: 'محاولة مكررة',
            username: 'win_second_admin',
            password: 'SuperAdmin#2026',
          },
        });
        assert.equal(repeatRes.status, 403);
        assert.equal(repeatRes.json?.code, 'ALREADY_BOOTSTRAPPED');

        // Immediate login + /api/auth/me MUST work
        const loginRes = await httpReq(baseUrl, 'POST', '/api/auth/login', {
          body: { username: 'win_super_admin', password: 'SuperAdmin#2026' },
        });
        assert.equal(loginRes.status, 200);
        assert.equal(loginRes.json?.ok, true);
        assert.ok(loginRes.json?.accessToken);
        assert.equal(loginRes.json?.user?.role, 'admin');

        const meRes = await httpReq(baseUrl, 'GET', '/api/auth/me', {
          headers: { Authorization: `Bearer ${loginRes.json.accessToken}` },
        });
        assert.equal(meRes.status, 200);
        assert.equal(meRes.json?.user?.username, 'win_super_admin');
        assert.equal(meRes.json?.user?.permissions?.canManageSettings, true);
      } finally {
        await new Promise((r) => srv.close(r));
        setInjectedPool(null);
      }
    } finally {
      for (const k of Object.keys(process.env)) {
        if (!(k in prevEnv)) delete process.env[k];
      }
      Object.assign(process.env, prevEnv);
      resetPgModeCache();
    }
  });

  // -------------------------------------------------------------------------
  // 2. Android Connected to Windows Production Server over Private LAN
  // -------------------------------------------------------------------------
  await test('2. Android over LAN succeeds on empty DB, blocks public WAN / X-Forwarded-For, blocks repeat, and allows immediate login', async () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'production';
      process.env.AWLAD_ELECTRON = 'true';
      process.env.AWLAD_IS_PACKAGED = 'true';
      process.env.AWLAD_REQUIRE_POSTGRES = 'true';
      process.env.ALLOW_MOBILE_LAN_HTTP = 'true';
      process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN = 'win_server_token_only_on_windows_server_32_chars_min';
      delete process.env.BOOTSTRAP_ADMIN_SECRET;

      const pool = createPgMemPool();
      setInjectedPool(pool);
      resetPgModeCache();
      await initializeSchema();
      resetAllRateLimitsForTests();

      const api = createApiApp();
      api.set('trust proxy', 1);
      const srv = await startSocketSimServer(api);
      const baseUrl = `http://127.0.0.1:${srv.address().port}`;
      try {
        // Public/WAN IP in production MUST fail 403 HTTPS_REQUIRED / BOOTSTRAP_FORBIDDEN
        const wanAttempt = await httpReq(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
          headers: { 'X-Test-Sim-Socket-Ip': '8.8.8.8', Origin: 'https://localhost' },
          body: { fullName: 'مهاجم خارجي', username: 'wan_attacker', password: 'StrongPassword#2026' },
        });
        assert.equal(wanAttempt.status, 403);

        // Spoofed X-Forwarded-For over LAN MUST be blocked (403 BOOTSTRAP_FORBIDDEN)
        const proxiedLanAttempt = await httpReq(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
          headers: {
            'X-Test-Sim-Socket-Ip': '::ffff:192.168.1.50',
            'X-Forwarded-For': '203.0.113.10',
            'X-Forwarded-Proto': 'https',
            Origin: 'https://localhost',
            'X-Requested-With': 'tejarty-store-spa',
          },
          body: { fullName: 'بروكسي مرفوض', username: 'proxy_attacker', password: 'StrongPassword#2026' },
        });
        assert.equal(proxiedLanAttempt.status, 403);
        assert.equal(proxiedLanAttempt.json?.code, 'BOOTSTRAP_FORBIDDEN');

        // Legitimate Android Capacitor client on LAN 192.168.1.50 succeeds (201)
        const androidBoot = await httpReq(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
          headers: {
            'X-Test-Sim-Socket-Ip': '::ffff:192.168.1.50',
            Origin: 'https://localhost',
            'X-Requested-With': 'tejarty-store-spa',
          },
          body: {
            companyName: 'مؤسسة أولاد سليم',
            fullName: 'مدير المتجر أندرويد',
            username: 'android_admin_1',
            password: 'AndroidAdmin#2026',
            phone: '01122334455',
          },
        });
        assert.equal(androidBoot.status, 201);
        assert.equal(androidBoot.json?.ok, true);
        assert.equal(androidBoot.json?.user?.role, 'admin');

        // Repeat from Android or Windows blocked with 403 ALREADY_BOOTSTRAPPED
        const androidRepeat = await httpReq(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
          headers: {
            'X-Test-Sim-Socket-Ip': '::ffff:192.168.1.50',
            Origin: 'https://localhost',
          },
          body: { fullName: 'ثاني', username: 'second_android', password: 'AndroidAdmin#2026' },
        });
        assert.equal(androidRepeat.status, 403);
        assert.equal(androidRepeat.json?.code, 'ALREADY_BOOTSTRAPPED');

        // Immediate login from Android works
        const androidLogin = await httpReq(baseUrl, 'POST', '/api/auth/login', {
          headers: {
            'X-Test-Sim-Socket-Ip': '::ffff:192.168.1.50',
            Origin: 'https://localhost',
          },
          body: { username: 'android_admin_1', password: 'AndroidAdmin#2026' },
        });
        assert.equal(androidLogin.status, 200);
        assert.ok(androidLogin.json?.accessToken);
      } finally {
        await new Promise((r) => srv.close(r));
        setInjectedPool(null);
      }
    } finally {
      for (const k of Object.keys(process.env)) {
        if (!(k in prevEnv)) delete process.env[k];
      }
      Object.assign(process.env, prevEnv);
      resetPgModeCache();
    }
  });

  // -------------------------------------------------------------------------
  // 3. Concurrency Race: Windows + Android simultaneously + Concurrent ensureInstallationId
  // -------------------------------------------------------------------------
  await test('3. Two concurrent HTTP bootstrap requests (Windows + Android) & concurrent ensureInstallationId allow strictly 1 winner', async () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'production';
      process.env.AWLAD_ELECTRON = 'true';
      process.env.ALLOW_MOBILE_LAN_HTTP = 'true';
      process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN = 'race_internal_token_32_chars_long_abcdef123456';
      delete process.env.BOOTSTRAP_ADMIN_SECRET;

      const pool = createPgMemPool();
      setInjectedPool(pool);
      resetPgModeCache();
      await initializeSchema();
      resetAllRateLimitsForTests();

      // Test concurrent ensureInstallationId on fresh empty system_settings
      const instIds = await Promise.all([
        ensureInstallationId(),
        ensureInstallationId(),
        ensureInstallationId(),
      ]);
      assert.equal(new Set(instIds).size, 1, 'Concurrent ensureInstallationId must converge on a single ID');

      const srv = await startSocketSimServer(createApiApp());
      const baseUrl = `http://127.0.0.1:${srv.address().port}`;
      try {
        const [winRes, androidRes] = await Promise.all([
          httpReq(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
            headers: { 'X-Electron-Bootstrap-Token': process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN },
            body: { fullName: 'مدير ويندوز', username: 'win_race_admin', password: 'RacePassword#2026' },
          }),
          httpReq(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
            headers: { 'X-Test-Sim-Socket-Ip': '::ffff:192.168.1.77', Origin: 'https://localhost' },
            body: { fullName: 'مدير أندرويد', username: 'and_race_admin', password: 'RacePassword#2026' },
          }),
        ]);

        const statuses = [winRes.status, androidRes.status].sort((a, b) => a - b);
        assert.deepEqual(statuses, [201, 403], `Expected [201, 403], got ${JSON.stringify(statuses)}`);

        const uCount = await pool.query('SELECT COUNT(*)::int AS c FROM users');
        const lCount = await pool.query('SELECT COUNT(*)::int AS c FROM system_bootstrap_lock');
        assert.equal(uCount.rows[0].c, 1);
        assert.equal(lCount.rows[0].c, 1);
      } finally {
        await new Promise((r) => srv.close(r));
        setInjectedPool(null);
      }
    } finally {
      for (const k of Object.keys(process.env)) {
        if (!(k in prevEnv)) delete process.env[k];
      }
      Object.assign(process.env, prevEnv);
      resetPgModeCache();
    }
  });

  // -------------------------------------------------------------------------
  // 4. Mid-Transaction DB Failure Rolls Back Completely (Zero Partial Records)
  // -------------------------------------------------------------------------
  await test('4. Mid-transaction PG failure rolls back cleanly with zero partial rows and subsequent retry succeeds', async () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'test';
      delete process.env.BOOTSTRAP_ADMIN_SECRET;
      const memDb = newDb({ autoCreateForeignKeyIndices: true });
      const basePool = new (memDb.adapters.createPg().Pool)();

      let activeFailureTarget = null;
      let rollbackCount = 0;
      const wrappedClients = new WeakSet();
      const wrappedPool = {
        query: (...args) => basePool.query(...args),
        connect: async () => {
          const client = await basePool.connect();
          if (wrappedClients.has(client)) {
            return client;
          }
          wrappedClients.add(client);
          const origQuery = client.query.bind(client);
          let txBackup = null;
          client.query = async (sql, params) => {
            const norm = typeof sql === 'string' ? sql.trim().toUpperCase() : '';
            if (norm === 'BEGIN') {
              txBackup = memDb.backup();
              return origQuery(sql, params);
            }
            if (norm === 'COMMIT') {
              const res = await origQuery(sql, params);
              txBackup = null;
              return res;
            }
            if (norm === 'ROLLBACK') {
              rollbackCount += 1;
              const res = await origQuery(sql, params);
              if (txBackup) {
                txBackup.restore();
                txBackup = null;
              }
              return res;
            }
            if (activeFailureTarget && typeof sql === 'string' && sql.includes(activeFailureTarget)) {
              const stage = activeFailureTarget;
              activeFailureTarget = null;
              const simErr = new Error(`simulated failure on ${stage}`);
              simErr.code = 'XX000';
              throw simErr;
            }
            return origQuery(sql, params);
          };
          const origRelease = client.release.bind(client);
          client.release = () => {
            txBackup = null;
            return origRelease();
          };
          return client;
        },
        end: () => basePool.end?.(),
      };

      setInjectedPool(wrappedPool);
      resetPgModeCache();
      await initializeSchema();

      // Fresh initializeSchema() must NOT seed retired cb-in-transit or any extra cashbox
      const preTxTotalCashboxes = (await basePool.query('SELECT COUNT(*)::int AS c FROM cashboxes')).rows[0].c;
      const preTxInTransit = (await basePool.query(`SELECT COUNT(*)::int AS c FROM cashboxes WHERE id = 'cb-in-transit'`)).rows[0].c;
      const preTxEmployees = (await basePool.query('SELECT COUNT(*)::int AS c FROM employees')).rows[0].c;
      assert.equal(preTxInTransit, 0, 'initializeSchema() must NOT seed retired cb-in-transit on a fresh database');
      assert.equal(preTxTotalCashboxes, 0, 'initializeSchema() must leave cashboxes empty until bootstrapAdmin creates cb-main');

      // Reset rollback counter after schema initialization so we measure only bootstrapAdmin() rollbacks
      rollbackCount = 0;

      const failureStages = [
        'INSERT INTO users',
        'INSERT INTO warehouses',
        'INSERT INTO cashboxes',
        'INSERT INTO identities',
        'INSERT INTO identity_roles',
      ];

      for (let i = 0; i < failureStages.length; i++) {
        activeFailureTarget = failureStages[i];
        await assert.rejects(
          () =>
            bootstrapAdmin({
              fullName: 'مدير متعثر',
              username: `rollback_admin_${i}`,
              password: 'StrongPassword#2026',
              accountType: 'general_manager',
            }),
          (err) => err?.code === 'XX000',
          `Expected simulated XX000 failure at stage: ${failureStages[i]}`
        );
        assert.equal(rollbackCount, i + 1, `Transaction ROLLBACK must be invoked on error at ${failureStages[i]}`);

        // Verify FULL rollback — 0 partial bootstrap rows anywhere; pre-tx system seed preserved
        assert.equal((await basePool.query('SELECT COUNT(*)::int AS c FROM users')).rows[0].c, 0);
        assert.equal((await basePool.query('SELECT COUNT(*)::int AS c FROM employees')).rows[0].c, preTxEmployees);
        assert.equal((await basePool.query('SELECT COUNT(*)::int AS c FROM system_bootstrap_lock')).rows[0].c, 0);
        assert.equal((await basePool.query('SELECT COUNT(*)::int AS c FROM warehouses')).rows[0].c, 0);
        assert.equal(
          (await basePool.query(`SELECT COUNT(*)::int AS c FROM cashboxes WHERE COALESCE(is_system, FALSE) = FALSE AND id <> 'cb-in-transit'`)).rows[0].c,
          0
        );
        assert.equal((await basePool.query('SELECT COUNT(*)::int AS c FROM cashboxes')).rows[0].c, preTxTotalCashboxes);
        assert.equal((await basePool.query('SELECT COUNT(*)::int AS c FROM identities')).rows[0].c, 0);
        assert.equal((await basePool.query('SELECT COUNT(*)::int AS c FROM identity_roles')).rows[0].c, 0);
      }

      // Clean retry after transient failures succeeds with complete, non-duplicated bootstrap state
      const okAdmin = await bootstrapAdmin({
        fullName: 'مدير ناجح بعد الاسترداد',
        username: 'recovered_admin',
        password: 'StrongPassword#2026',
        accountType: 'general_manager',
      });
      assert.equal(okAdmin.role, 'admin');
      assert.equal((await basePool.query('SELECT COUNT(*)::int AS c FROM users')).rows[0].c, 1);
      assert.equal((await basePool.query('SELECT COUNT(*)::int AS c FROM system_bootstrap_lock')).rows[0].c, 1);
      assert.equal((await basePool.query('SELECT COUNT(*)::int AS c FROM warehouses')).rows[0].c, 1);
      assert.equal(
        (await basePool.query(`SELECT COUNT(*)::int AS c FROM cashboxes WHERE COALESCE(is_system, FALSE) = FALSE AND id <> 'cb-in-transit'`)).rows[0].c,
        1
      );
      assert.equal((await basePool.query(`SELECT COUNT(*)::int AS c FROM cashboxes WHERE id = 'cb-in-transit'`)).rows[0].c, 0);
      assert.equal((await basePool.query('SELECT COUNT(*)::int AS c FROM cashboxes')).rows[0].c, preTxTotalCashboxes + 1);
      assert.equal((await basePool.query('SELECT COUNT(*)::int AS c FROM identities')).rows[0].c, 1);
      assert.equal((await basePool.query('SELECT COUNT(*)::int AS c FROM identity_roles')).rows[0].c, 1);
      const st = await getAuthStatus();
      assert.equal(st.needsAdminSetup, false);
    } finally {
      setInjectedPool(null);
      for (const k of Object.keys(process.env)) {
        if (!(k in prevEnv)) delete process.env[k];
      }
      Object.assign(process.env, prevEnv);
      resetPgModeCache();
    }
  });

  // -------------------------------------------------------------------------
  // 5. PostgreSQL-only fresh bootstrap + duplicate protection
  // -------------------------------------------------------------------------
  await test('5. PostgreSQL creates exactly one operational admin/cashbox and rejects duplicate bootstrap', async () => {
    const prevEnv = { ...process.env };
    const pool = createPgMemPool();
    try {
      process.env.AWLAD_DATA_DIR = path.join(sandboxDir, 'postgres_bootstrap_only');
      fs.mkdirSync(process.env.AWLAD_DATA_DIR, { recursive: true });
      process.env.NODE_ENV = 'test';
      process.env.AWLAD_REQUIRE_POSTGRES = 'true';
      delete process.env.BOOTSTRAP_ADMIN_SECRET;
      setInjectedPool(pool);
      resetPgModeCache();
      await initializeSchema();

      const admin = await bootstrapAdmin({
        fullName: 'مدير PostgreSQL',
        username: 'pg_admin_single',
        password: 'PgPassword#2026',
        phone: '01099887766',
      });
      assert.equal(admin.role, 'admin');

      const users = await pool.query("SELECT id, username, role FROM users WHERE username = $1", ['pg_admin_single']);
      assert.equal(users.rows.length, 1);
      assert.equal(users.rows[0].role, 'admin');

      const cashboxes = await pool.query("SELECT id, is_default, is_system FROM cashboxes");
      assert.equal(cashboxes.rows.length, 1, 'Fresh PostgreSQL bootstrap must create exactly cb-main');
      assert.equal(cashboxes.rows[0].id, 'cb-main');
      assert.equal(cashboxes.rows[0].is_default, true);
      assert.equal(cashboxes.rows[0].is_system, false);

      await assert.rejects(
        () => bootstrapAdmin({
          fullName: 'مدير مكرر',
          username: 'pg_admin_duplicate',
          password: 'PgPassword#2026',
        }),
        (err) => err?.status === 403 && err?.code === 'ALREADY_BOOTSTRAPPED'
      );
      const after = await pool.query('SELECT COUNT(*)::int AS c FROM users');
      assert.equal(after.rows[0].c, 1, 'Duplicate bootstrap must not create a second admin');
    } finally {
      setInjectedPool(null);
      for (const k of Object.keys(process.env)) {
        if (!(k in prevEnv)) delete process.env[k];
      }
      Object.assign(process.env, prevEnv);
      resetPgModeCache();
    }
  });

  // -------------------------------------------------------------------------
  // 6. Explicit Fresh DB Proof: cb-in-transit NEVER Created + Only cb-main Exists
  // -------------------------------------------------------------------------
  await test('6. Fresh PostgreSQL (pg-mem) initialization creates ONLY cb-main and never seeds cb-in-transit', async () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'test';
      delete process.env.BOOTSTRAP_ADMIN_SECRET;
      const pool = createPgMemPool();
      setInjectedPool(pool);
      resetPgModeCache();

      await initializeSchema();
      const beforeBoot = await pool.query('SELECT id, subtype, status, is_default, is_system FROM cashboxes');
      assert.equal(beforeBoot.rows.length, 0, 'No cashboxes should be auto-seeded before bootstrapAdmin');
      assert.equal(beforeBoot.rows.some((r) => r.id === 'cb-in-transit'), false);

      const admin = await bootstrapAdmin({
        companyName: 'تجارتي ستور',
        fullName: 'المدير الرئيسي',
        username: 'fresh_policy_admin',
        password: 'FreshPolicy#2026',
      });
      assert.equal(admin.role, 'admin');

      const afterBoot = await pool.query(
        'SELECT id, account_code, subtype, status, is_default, is_system FROM cashboxes ORDER BY id'
      );
      assert.equal(afterBoot.rows.length, 1, 'Exactly one cashbox must exist after fresh bootstrap');
      assert.equal(afterBoot.rows[0].id, 'cb-main');
      assert.equal(afterBoot.rows[0].subtype, 'main_cashbox');
      assert.equal(afterBoot.rows[0].status, 'active');
      assert.equal(afterBoot.rows[0].is_default, true);
      assert.equal(afterBoot.rows[0].is_system, false);
      assert.equal(afterBoot.rows.some((r) => r.id === 'cb-in-transit'), false);

      const review = await getLegacyInTransitReview(admin);
      assert.equal(review.exists, false);
      assert.equal(review.retired, true);
      assert.equal(review.currentBalance, 0);
      assert.equal(review.hasHistoricalEntries, false);
    } finally {
      setInjectedPool(null);
      for (const k of Object.keys(process.env)) {
        if (!(k in prevEnv)) delete process.env[k];
      }
      Object.assign(process.env, prevEnv);
      resetPgModeCache();
    }
  });

  // -------------------------------------------------------------------------
  // 7. Historical cb-in-transit Preservation Proof (Read-Only, Balance Intact)
  // -------------------------------------------------------------------------
  await test('7. Existing historical cb-in-transit record & ledger balance are preserved intact across initializeSchema and bootstrapAdmin', async () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'test';
      delete process.env.BOOTSTRAP_ADMIN_SECRET;
      const pool = createPgMemPool();
      setInjectedPool(pool);
      resetPgModeCache();

      // First initialize base schema, then seed a pre-retirement historical cb-in-transit record and ledger entry
      await initializeSchema();
      await pool.query(
        `INSERT INTO cashboxes (id, name, type, account_code, subtype, opening_balance, current_balance, is_default, is_system, status)
         VALUES ('cb-in-transit', 'أموال بالطريق', 'cashbox', 'INTRANSIT-0001', 'in_transit', 1000.00, 1250.50, FALSE, FALSE, 'active')`
      );
      await pool.query(
        `INSERT INTO treasury_ledger_entries (
           id, entry_number, journal_group_id, cashbox_id, cashbox_name, entry_type, debit, credit, balance_after,
           related_doc_type, related_doc_id, related_doc_number, description, entry_date
         ) VALUES (
           'TLE-HIST-1', 'TLG-HIST-0001', 'JRN-HIST-1', 'cb-in-transit', 'أموال بالطريق', 'transfer_in', 1250.50, 0, 1250.50,
           'treasury_transfer', 'TRF-OLD-1', 'TRF-2025-0001', 'رصيد تاريخي قبل إيقاف الحساب', '2025-12-01'
         )`
      );

      // Re-run initializeSchema() as happens on upgrade, then run bootstrapAdmin()
      await initializeSchema();
      const admin = await bootstrapAdmin({
        companyName: 'تجارتي ستور',
        fullName: 'مدير الترقية',
        username: 'upgrade_policy_admin',
        password: 'UpgradePolicy#2026',
      });
      assert.equal(admin.role, 'admin');

      const legacyRes = await pool.query(
        `SELECT id, opening_balance, current_balance, subtype, is_system, status FROM cashboxes WHERE id = 'cb-in-transit'`
      );
      assert.equal(legacyRes.rows.length, 1, 'Historical cb-in-transit row must NOT be deleted');
      assert.equal(Number(legacyRes.rows[0].opening_balance), 1000.0);
      assert.equal(Number(legacyRes.rows[0].current_balance), 1250.5, 'Historical balance must remain untouched');
      assert.equal(legacyRes.rows[0].subtype, 'in_transit', 'Legacy in-transit subtype remains identifiable for audit');
      assert.equal(legacyRes.rows[0].is_system, true, 'Legacy in-transit account remains system-protected');
      assert.equal(legacyRes.rows[0].status, 'suspended', 'Legacy in-transit account is retired from operational use');

      const mainRes = await pool.query(
        `SELECT id, subtype, is_default, is_system, status FROM cashboxes WHERE id = 'cb-main'`
      );
      assert.equal(mainRes.rows.length, 1, 'Main operational cashbox cb-main must still be created');
      assert.equal(mainRes.rows[0].is_default, true);
      assert.equal(mainRes.rows[0].is_system, false);
      assert.equal(mainRes.rows[0].status, 'active');

      const review = await getLegacyInTransitReview(admin);
      assert.equal(review.exists, true);
      assert.equal(review.retired, true);
      assert.equal(review.currentBalance, 1250.5);
      assert.equal(review.hasHistoricalEntries, true);
      assert.equal(review.historicalEntries.length, 1);
      assert.equal(review.historicalEntries[0].entryNumber, 'TLG-HIST-0001');
      assert.equal(review.historicalEntries[0].balanceAfter, 1250.5);
    } finally {
      setInjectedPool(null);
      for (const k of Object.keys(process.env)) {
        if (!(k in prevEnv)) delete process.env[k];
      }
      Object.assign(process.env, prevEnv);
      resetPgModeCache();
    }
  });
} finally {
  setInjectedPool(null);
  resetPgModeCache();
  fs.rmSync(sandboxDir, { recursive: true, force: true });
}

console.log(`\nBootstrap E2E Suite Summary: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
