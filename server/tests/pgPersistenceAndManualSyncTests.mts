import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { newDb } from 'pg-mem';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..', '..');

const {
  normalizePgIdentifier,
  readEnvFileIntoEnv,
  readNonSecretRuntimeEnv,
  resolveProgramDataPaths,
} = require(path.join(projectRoot, 'electron', 'smartSetup', 'dpapiVault.cjs'));

import {
  getPostgresConfig,
  initializeSchema,
  setInjectedPool,
  withTransaction,
} from '../db/postgres.js';
import { resetPgModeCache } from '../db/stores/mode.js';
import { startStandaloneServer } from '../index.js';
import { isNetworkFailure, shouldAllowOfflineFallback } from '../../src/context/DataContext.tsx';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad-pg-manual-sync-'));

try {
  console.log('\n=== AWLAD SELIM PG Persistence & Manual Sync Regression Tests ===');

  await test('1. Preserves mixed-case PG identifiers (Awlad_Selim, Awlad_Selim_App) & AppData .env precedence before runtime.env', () => {
    assert.equal(normalizePgIdentifier('Awlad_Selim'), 'Awlad_Selim');
    assert.equal(normalizePgIdentifier('Awlad_Selim_App'), 'Awlad_Selim_App');

    const pdRoot = path.join(tmpDir, 'pd');
    const paths = resolveProgramDataPaths({ programDataRoot: pdRoot });
    fs.mkdirSync(path.dirname(paths.runtimeEnvPath), { recursive: true });
    fs.writeFileSync(
      paths.runtimeEnvPath,
      'PGHOST=127.0.0.1\nPGPORT=5432\nPGDATABASE=awlad_selim\nPGUSER=awlad_selim_app\n',
      'utf8'
    );
    const appDataEnv = path.join(tmpDir, 'appdata.env');
    fs.writeFileSync(
      appDataEnv,
      'PGHOST=127.0.0.1\nPGPORT=5432\nPGDATABASE=Awlad_Selim\nPGUSER=Awlad_Selim_App\nPGPASSWORD=MyPg18Secret!\n',
      'utf8'
    );

    const mockEnv: Record<string, string> = {};
    readEnvFileIntoEnv({ filePath: appDataEnv, env: mockEnv, allowSecrets: true });
    readNonSecretRuntimeEnv({ paths, env: mockEnv });

    assert.equal(mockEnv.PGDATABASE, 'Awlad_Selim');
    assert.equal(mockEnv.PGUSER, 'Awlad_Selim_App');
    assert.equal(mockEnv.PGPASSWORD, 'MyPg18Secret!');

    const prev = {
      PGHOST: process.env.PGHOST,
      PGPORT: process.env.PGPORT,
      PGDATABASE: process.env.PGDATABASE,
      PGUSER: process.env.PGUSER,
      PGPASSWORD: process.env.PGPASSWORD,
      DATABASE_URL: process.env.DATABASE_URL,
    };
    try {
      delete process.env.DATABASE_URL;
      process.env.PGHOST = '127.0.0.1';
      process.env.PGPORT = '5432';
      process.env.PGDATABASE = 'Awlad_Selim';
      process.env.PGUSER = 'Awlad_Selim_App';
      process.env.PGPASSWORD = 'MyPg18Secret!';
      const cfg = getPostgresConfig();
      assert.equal(cfg?.database, 'Awlad_Selim');
      assert.equal(cfg?.user, 'Awlad_Selim_App');
      assert.equal(cfg?.port, 5432);
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  await test('2. withTransaction rolls back atomically on failure leaving zero partial PG rows', async () => {
    const mem = newDb({ autoCreateForeignKeyIndices: true });
    const MemPool = mem.adapters.createPg().Pool;
    const basePool = new MemPool();
    const initRes = await initializeSchema(basePool);
    assert.equal(initRes.success, true, initRes.error);

    let rollbackCalled = false;
    const txPool = {
      query: (...args: any[]) => basePool.query(...args),
      connect: async () => {
        const client = await basePool.connect();
        const origQuery = client.query.bind(client);
        let txBackup: any = null;
        client.query = async (sql: any, params?: any) => {
          const norm = typeof sql === 'string' ? sql.trim().toUpperCase() : '';
          if (norm === 'BEGIN') {
            txBackup = mem.backup();
            return origQuery(sql, params);
          }
          if (norm === 'COMMIT') {
            const res = await origQuery(sql, params);
            txBackup = null;
            return res;
          }
          if (norm === 'ROLLBACK') {
            rollbackCalled = true;
            const res = await origQuery(sql, params);
            if (txBackup) {
              txBackup.restore();
              txBackup = null;
            }
            return res;
          }
          return origQuery(sql, params);
        };
        return client;
      },
      end: () => basePool.end?.(),
    };

    await assert.rejects(
      () =>
        withTransaction(async (client: any) => {
          await client.query(
            `INSERT INTO suppliers (id, code, name, phone, current_balance, status, created_at)
             VALUES ('SUP-ROLLBACK', 'S-RB', 'مورد تجريبي', '01000000000', 0, 'active', $1)`,
            [new Date().toISOString()]
          );
          throw new Error('SIMULATED_MID_TX_FAILURE');
        }, txPool as any),
      /SIMULATED_MID_TX_FAILURE/
    );

    assert.equal(rollbackCalled, true, 'ROLLBACK must be called on transaction error');
    const checkSup = await basePool.query(`SELECT id FROM suppliers WHERE id = 'SUP-ROLLBACK'`);
    assert.equal(checkSup.rows.length, 0, 'Rolled-back transaction must leave zero partial rows in PG');
    await basePool.end();
  });

  await test('3. Strict PG server (pg-mem): bootstrapAdmin -> supplier + confirmed purchase invoice + inline product persist across server restart', async () => {
    const mem = newDb({ autoCreateForeignKeyIndices: true });
    const MemPool = mem.adapters.createPg().Pool;
    const sharedPool = new MemPool();
    setInjectedPool(sharedPool);
    resetPgModeCache();

    const prevEnv = {
      AWLAD_ELECTRON: process.env.AWLAD_ELECTRON,
      AWLAD_IS_PACKAGED: process.env.AWLAD_IS_PACKAGED,
      AWLAD_REQUIRE_POSTGRES: process.env.AWLAD_REQUIRE_POSTGRES,
      NODE_ENV: process.env.NODE_ENV,
      JWT_SECRET: process.env.JWT_SECRET,
      AWLAD_INTERNAL_BOOTSTRAP_TOKEN: process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN,
      AWLAD_DATA_DIR: process.env.AWLAD_DATA_DIR,
    };

    const dataDir = path.join(tmpDir, 'server-data');
    fs.mkdirSync(dataDir, { recursive: true });
    process.env.AWLAD_ELECTRON = 'true';
    process.env.AWLAD_IS_PACKAGED = 'true';
    process.env.AWLAD_REQUIRE_POSTGRES = 'true';
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'TestJwtSecretForRegression_2026_StrongKey';
    process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN = 'test_electron_internal_bootstrap_token_32_chars_min';
    process.env.AWLAD_DATA_DIR = dataDir;

    let srv1: any = null;
    let srv2: any = null;
    try {
      srv1 = await startStandaloneServer({ port: 0, host: '127.0.0.1' });

      // Bootstrap admin with Electron internal token
      const bootRes = await fetch(`${srv1.localUrl}/api/auth/bootstrap-admin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Electron-Bootstrap-Token': process.env.AWLAD_INTERNAL_BOOTSTRAP_TOKEN!,
        },
        body: JSON.stringify({
          companyName: 'مؤسسة أولاد سليم',
          fullName: 'مدير الاختبار',
          username: 'admin_pg_test',
          password: 'AdminPass#2026',
        }),
      });
      assert.equal(bootRes.status, 201, `Expected 201 from bootstrap-admin, got ${bootRes.status}`);

      // Login
      const loginRes = await fetch(`${srv1.localUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin_pg_test', password: 'AdminPass#2026' }),
      });
      const loginJson: any = await loginRes.json();
      assert.equal(loginRes.status, 200);
      assert.ok(loginJson.accessToken);
      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${loginJson.accessToken}`,
      };

      // Create supplier
      const supRes = await fetch(`${srv1.localUrl}/api/admin/suppliers`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          code: 'SUP-900',
          name: 'شركة التوريد المعتمدة',
          phone: '01012345678',
          openingBalance: 0,
        }),
      });
      const supJson: any = await supRes.json();
      assert.equal(supRes.status, 201, JSON.stringify(supJson));
      const supplierId = supJson.supplier.id;

      // Create confirmed purchase invoice with inline new product
      const invRes = await fetch(`${srv1.localUrl}/api/invoices/purchase`, {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Idempotency-Key': 'PUR-REGRESSION-001',
        },
        body: JSON.stringify({
          date: '2026-12-12',
          supplierId,
          supplierName: 'شركة التوريد المعتمدة',
          warehouseId: 'wh-main',
          warehouseName: 'المستودع الرئيسي',
          cashboxId: 'cb-main',
          paymentType: 'credit',
          paidAmount: 0,
          remainingAmount: 500,
          subtotal: 500,
          discountTotal: 0,
          taxTotal: 0,
          grandTotal: 500,
          status: 'confirmed',
          items: [
            {
              productId: '',
              productName: 'شاي سليم ممتاز 250 جم',
              unit: 'كرتونة',
              unitFactor: 1,
              quantity: 10,
              unitPrice: 50,
              total: 500,
              newProduct: {
                name: 'شاي سليم ممتاز 250 جم',
                baseUnit: 'كرتونة',
                purchasePrice: 50,
                sellingPrice: 65,
              },
            },
          ],
        }),
      });
      const invJson: any = await invRes.json();
      assert.equal(invRes.status, 201, JSON.stringify(invJson));
      const createdInvoiceId = invJson.invoice.id;

      // Close server 1 and boot server 2 against same PG pool (restart simulation)
      await srv1.close();
      srv1 = null;

      srv2 = await startStandaloneServer({ port: 0, host: '127.0.0.1' });
      const bootDataRes = await fetch(`${srv2.localUrl}/api/admin/bootstrap`, {
        headers: { Authorization: `Bearer ${loginJson.accessToken}` },
      });
      const bootDataJson: any = await bootDataRes.json();
      assert.equal(bootDataRes.status, 200);
      const foundInv = (bootDataJson.data?.invoices || []).find((i: any) => i.id === createdInvoiceId);
      assert.ok(foundInv, 'Confirmed purchase invoice MUST persist in PG and appear in /api/admin/bootstrap after restart');
      assert.equal(foundInv.type, 'purchase');
      assert.equal(foundInv.status, 'confirmed');
      const foundSup = (bootDataJson.data?.suppliers || []).find((s: any) => s.id === supplierId);
      assert.equal(Number(foundSup?.currentBalance || 0), 500, 'Supplier balance must reflect 500 credit purchase in PG');
      const foundProd = (bootDataJson.data?.products || []).find((p: any) => p.name === 'شاي سليم ممتاز 250 جم');
      assert.equal(Number(foundProd?.stockPerWarehouse?.['wh-main'] || 0), 10, 'Warehouse stock must reflect +10 in PG');
    } finally {
      if (srv1) await srv1.close().catch(() => {});
      if (srv2) await srv2.close().catch(() => {});
      setInjectedPool(null);
      resetPgModeCache();
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  await test('4. Windows Desktop blocks fake offline fallback while mobile preserves offline queue & manual Send/Receive has zero auto-flush', () => {
    const netErr = { status: 0, code: 'NETWORK_ERROR', message: 'Connection failed' };
    assert.equal(isNetworkFailure(netErr), true);

    const prevWindow = (globalThis as any).window;
    try {
      (globalThis as any).window = {
        awladDesktop: { isElectron: true, platform: 'win32' },
        location: { origin: 'http://127.0.0.1:3000' },
      };
      assert.equal(
        shouldAllowOfflineFallback(netErr),
        false,
        'Windows Desktop Electron against local server MUST NOT silently mask failed PG saves as queuedOffline'
      );

      (globalThis as any).window = {
        location: { origin: 'http://192.168.1.50:3000' },
      };
      assert.equal(
        shouldAllowOfflineFallback(netErr),
        true,
        'Mobile/Remote clients should still be able to use offline queue on network outage'
      );
    } finally {
      (globalThis as any).window = prevWindow;
    }

    const dcSrc = fs.readFileSync(path.join(projectRoot, 'src', 'context', 'DataContext.tsx'), 'utf8');
    assert.equal(
      /flushCustomerAvailabilityRequestsRef\.current\??\.\s*\(/.test(dcSrc),
      false,
      'DataContext.tsx MUST NOT contain any automatic flushCustomerAvailabilityRequestsRef background triggers'
    );
    assert.equal(
      /setInterval\([\s\S]{0,200}flushCustomerAvailability/.test(dcSrc),
      false,
      'DataContext.tsx MUST NOT auto-flush on a timer interval'
    );
    assert.equal(
      /setNetworkStatus\(networkDown\s*\?\s*'disconnected'\s*:\s*'error'\)/.test(dcSrc),
      false,
      'refreshScreenData MUST NOT hijack networkStatus into error (تعذر الإرسال والاستلام اليدوي) on non-DB startup refresh errors'
    );

    const batSrc = fs.readFileSync(path.join(projectRoot, 'scripts', 'start-central-server.bat'), 'utf8');
    assert.ok(batSrc.includes('AWLAD_REQUIRE_POSTGRES'), 'start-central-server.bat must set strict PostgreSQL mode');
    assert.ok(batSrc.includes('postgresql-x64-'), 'start-central-server.bat must verify PostgreSQL Windows service');
    assert.equal(batSrc.includes('database.json'), false, 'start-central-server.bat must not gate AppData on legacy database.json');
  });

  console.log(`\nALL PG PERSISTENCE & MANUAL SYNC REGRESSION TESTS PASSED (${passed}/4)!\n`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
