import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { newDb } from 'pg-mem';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..', '..');
const require = createRequire(import.meta.url);

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_offline_sqlite_suite_'));
const dataDir = path.join(tempRoot, 'server_data');
const sqliteDir = path.join(tempRoot, 'sqlite_userdata');
const backupsDir = path.join(sqliteDir, 'backups');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(sqliteDir, { recursive: true });
fs.mkdirSync(backupsDir, { recursive: true });

process.env.AWLAD_DATA_DIR = dataDir;
process.env.JWT_SECRET = 'awlad_offline_sqlite_sync_test_secret_2026';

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

// Lightweight browser globals stub for client-side modules
const memStorage = new Map<string, string>();
const localStorageMock = {
  get length() { return memStorage.size; },
  key: (index: number) => Array.from(memStorage.keys())[index] ?? null,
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
  value: { onLine: true, userAgent: 'AwladSelimSqliteTest/3.0' },
  configurable: true,
});

const { DatabaseSync } = require('node:sqlite');
const { openLocalSqlite, LATEST_SQLITE_SCHEMA_VERSION } = require('../../electron/localSqlite.cjs');
const { registerCustomSqliteDriver } = await import('../../src/services/sqliteDriver.ts');
const { localDb } = await import('../../src/services/localDb.ts');
const { exportLocalMigrationBundle, importLocalMigrationBundle } = await import('../../src/services/androidMigrationBundle.ts');
const { enqueueSyncOperation, runTechnicalOutboxSync, executeManualSendSync } = await import('../../src/services/syncEngine.ts');
const { setConfiguredApiBaseUrl, saveStoredTokens } = await import('../../src/services/api.ts');
const { getEmptyClientDatabaseState } = await import('../../src/services/storage.ts');

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { resetAllRateLimitsForTests } = await import('../middleware/auth.js');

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

function createAdapterForEngine(engine: any) {
  return {
    engineName: 'custom:sqlite' as const,
    async query(sql: string, params: any[] = []) {
      return engine.query(sql, params);
    },
    async queryOne(sql: string, params: any[] = []) {
      return engine.queryOne(sql, params);
    },
    async execute(sql: string, params: any[] = []) {
      return engine.execute(sql, params);
    },
    async runTransaction(steps: any[]) {
      return engine.runTransaction(steps);
    },
    async kvGet(namespace: string, key: string) {
      return engine.kvGet(namespace, key);
    },
    async kvSet(namespace: string, key: string, value: any) {
      engine.kvSet(namespace, key, value);
    },
    async kvRemove(namespace: string, key: string) {
      engine.kvRemove(namespace, key);
    },
    async writeMedia(mediaKey: string, dataUrl: string) {
      engine.writeMedia(mediaKey, dataUrl);
    },
    async readMedia(mediaKey: string) {
      return engine.readMedia(mediaKey);
    },
    async getDiagnostics() {
      return {
        engine: 'custom:sqlite' as const,
        ...engine.getDiagnostics(),
      };
    },
  };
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

console.log('\n=== AWLAD SELIM Offline-First SQLite Engine, Atomic Outbox & Delta Sync Suite ===');

let engine: any = null;
let server: http.Server | null = null;

try {
  // 1. Real SQLite Engine, WAL, Foreign Keys, Transaction Rollback, Pre-Upgrade Backup
  await test('1. electron/localSqlite.cjs: real SQLite file, WAL + FK, rollback, pre-upgrade backup & persistence', async () => {
    const legacyDbPath = path.join(sqliteDir, 'legacy_upgrade.sqlite');
    const legacyBackupsDir = path.join(tempRoot, 'legacy_backups');

    // Create a pre-existing v0 database with one custom table to confirm backup before migration
    const rawPreDb = new DatabaseSync(legacyDbPath);
    rawPreDb.exec(`CREATE TABLE IF NOT EXISTS pre_existing_notes (id TEXT PRIMARY KEY, body TEXT);`);
    rawPreDb.prepare(`INSERT INTO pre_existing_notes (id, body) VALUES (?, ?)`).run('N-1', 'keep-me');
    rawPreDb.close();

    const upgradedEngine = openLocalSqlite({ dbPath: legacyDbPath, backupsDir: legacyBackupsDir });
    const diag = upgradedEngine.getDiagnostics();
    assert.equal(diag.schemaVersion, LATEST_SQLITE_SCHEMA_VERSION);
    assert.ok(diag.lastMigrationBackupPath && fs.existsSync(diag.lastMigrationBackupPath), 'Pre-upgrade backup file must exist');

    const keptRow = upgradedEngine.queryOne(`SELECT body FROM pre_existing_notes WHERE id = ?`, ['N-1']);
    assert.equal(keptRow?.body, 'keep-me', 'Existing data must survive schema migration');

    const jm = upgradedEngine.queryOne(`PRAGMA journal_mode`);
    assert.equal(String(jm?.journal_mode || '').toLowerCase(), 'wal');
    const fk = upgradedEngine.queryOne(`PRAGMA foreign_keys`);
    assert.equal(Number(fk?.foreign_keys), 1);

    // Transaction rollback guarantee on SQL constraint failure
    assert.throws(() => {
      upgradedEngine.runTransaction([
        {
          kind: 'execute',
          sql: `INSERT INTO meta (key, value_json, updated_at) VALUES (?, ?, ?)`,
          params: ['tx_test_key', '"temp"', '2026-12-01T00:00:00Z'],
        },
        {
          kind: 'execute',
          sql: `INSERT INTO invoice_items (id, invoice_id, product_id) VALUES (?, ?, ?)`,
          params: ['II-FAIL', 'NON_EXISTENT_INVOICE', 'P-1'], // violates FK!
        },
      ]);
    });
    const rolledBackRow = upgradedEngine.queryOne(`SELECT key FROM meta WHERE key = ?`, ['tx_test_key']);
    assert.equal(rolledBackRow, null, 'Failed transaction must roll back earlier insert');
    upgradedEngine.close();

    // Open primary app SQLite database cleanly outside app folder
    const mainDbPath = path.join(sqliteDir, 'awlad_selim.sqlite');
    engine = openLocalSqlite({ dbPath: mainDbPath, backupsDir });
    registerCustomSqliteDriver(createAdapterForEngine(engine));
    const appDiag = await localDb.getLocalSqliteDiagnostics();
    assert.equal(appDiag?.engine, 'node:sqlite');
    assert.equal(appDiag?.dbPath, mainDbPath);
  });

  // 2. Unified sqliteRepository + localDb Atomic Commits, Local SQL Search & Persistence across Reopen
  await test('2. Unified localDb + sqliteRepository: atomic outbox/entity commit, SQL search & persistence across restart', async () => {
    const mainDbPath = path.join(sqliteDir, 'awlad_selim.sqlite');
    const userId = 'USR-SQLITE-LOCAL';

    // Legacy browser data must be copied once, without replacing pre-existing SQLite rows.
    memStorage.set('awlad_selim_ldb_kv:legacy_migration::legacy_key', JSON.stringify({ source: 'indexeddb' }));
    memStorage.set('awlad_selim_ldb_kv:legacy_migration::existing_key', JSON.stringify({ source: 'stale-browser' }));
    memStorage.set('awlad_selim_ldb_media:legacy-media', JSON.stringify('data:image/png;base64,TEVHQUNZ'));
    memStorage.set('awlad_selim_ldb_media:existing-media', JSON.stringify('data:image/png;base64,U1RBTEU='));
    engine.kvSet('legacy_migration', 'existing_key', { source: 'sqlite' });
    engine.writeMedia('existing-media', 'data:image/png;base64,U1FMSVRF');

    const baseState = getEmptyClientDatabaseState();
    await localDb.saveSnapshot({
      userId,
      scope: 'staff',
      serverOrigin: 'http://127.0.0.1',
      cachedAt: '2026-12-01T09:00:00Z',
      user: { id: userId, username: 'local_admin', fullName: 'مدير محلي', role: 'admin', isActive: true, permissions: { all: true } } as any,
      data: { dbState: baseState, customerStatement: null },
    });

    assert.deepEqual(await localDb.getKV('legacy_migration', 'legacy_key'), { source: 'indexeddb' });
    assert.deepEqual(await localDb.getKV('legacy_migration', 'existing_key'), { source: 'sqlite' });
    assert.equal(await localDb.readMedia('legacy-media'), 'data:image/png;base64,TEVHQUNZ');
    assert.equal(await localDb.readMedia('existing-media'), 'data:image/png;base64,U1FMSVRF');

    const prod: any = {
      id: 'LOC-PRD-SQL-1',
      code: 'PRD-SQL-01',
      barcode: '6220001112223',
      name: 'زيت ذرة عافية 1 لتر',
      category: 'زيوت',
      baseUnit: 'زجاجة',
      purchasePrice: 70,
      sellingPrice: 85,
      minStockLevel: 5,
      status: 'active',
      stockPerWarehouse: { 'WH-MAIN': 40 },
      version: 1,
      createdAt: '2026-12-01T09:05:00Z',
      updatedAt: '2026-12-01T09:05:00Z',
    };
    const cust: any = {
      id: 'LOC-CUS-SQL-1',
      code: 'CUS-SQL-01',
      name: 'هايبر ماركت الأمل',
      phone: '01099887766',
      status: 'active',
      openingBalance: 0,
      currentBalance: 170,
      version: 1,
      createdAt: '2026-12-01T09:06:00Z',
      updatedAt: '2026-12-01T09:06:00Z',
    };
    const inv: any = {
      id: 'LOC-INV-SQL-1',
      invoiceNumber: 'SL-LOC-001',
      type: 'sales',
      status: 'confirmed',
      date: '2026-12-01',
      customerId: cust.id,
      customerName: cust.name,
      warehouseId: 'WH-MAIN',
      paymentType: 'credit',
      subtotal: 170,
      discountTotal: 0,
      grandTotal: 170,
      paidAmount: 0,
      remainingAmount: 170,
      items: [
        {
          id: 'ITEM-1',
          productId: prod.id,
          productName: prod.name,
          unit: 'زجاجة',
          unitFactor: 1,
          quantity: 2,
          unitPrice: 85,
          discount: 0,
          total: 170,
        },
      ],
      version: 1,
      createdAt: '2026-12-01T09:10:00Z',
      updatedAt: '2026-12-01T09:10:00Z',
    };
    const op: any = {
      operationId: 'OP-SQLITE-ATOMIC-1',
      userId,
      deviceId: 'DEV-WIN-1',
      operationType: 'create_sales_invoice',
      entityType: 'invoice',
      localId: inv.id,
      summaryAr: 'فاتورة مبيعات محلية',
      payload: inv,
      status: 'pending',
      holdForDispatchBatch: false,
      attempts: 0,
      createdAt: '2026-12-01T09:10:00Z',
      updatedAt: '2026-12-01T09:10:00Z',
    };

    await localDb.commitOfflineAtomic({
      operation: op,
      products: [prod],
      customers: [cust],
      invoices: [inv],
    });

    // A migration bundle from an older device must never replace a newer target row.
    const sourceDbPath = path.join(sqliteDir, 'migration_source.sqlite');
    const sourceEngine = openLocalSqlite({ dbPath: sourceDbPath, backupsDir: path.join(sqliteDir, 'source_backups') });
    const sourceAdapter = createAdapterForEngine(sourceEngine);
    sourceEngine.execute(
      `INSERT INTO products (id, code, barcode, name, category_id, group_id, base_unit, purchase_price, selling_price, min_stock_level, status, stock_json, version, updated_at, deleted_at, sync_status, raw_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      [prod.id, prod.code, prod.barcode, 'اسم قديم من الجهاز السابق', null, null, prod.baseUnit, 70, 85, 5, 'active', JSON.stringify({ 'WH-MAIN': 40 }), 1, '2026-11-01T00:00:00Z', 'synced', JSON.stringify({ ...prod, name: 'اسم قديم من الجهاز السابق' })]
    );
    const exported = await exportLocalMigrationBundle({ driver: sourceAdapter });
    await importLocalMigrationBundle({ driver: createAdapterForEngine(engine), rawJson: exported.json });
    const preservedAfterMigration = await engine.queryOne('SELECT name FROM products WHERE id = ?', [prod.id]);
    assert.equal(preservedAfterMigration?.name, prod.name, 'Migration must preserve newer target product rows on ID conflicts');
    sourceEngine.close();

    const prodHits = await localDb.searchProductsLocal('عافية', { limit: 10 });
    assert.equal(prodHits.length, 1);
    assert.equal(prodHits[0].id, prod.id);

    const custHits = await localDb.searchCustomersLocal('01099887766', { limit: 10 });
    assert.equal(custHits.length, 1);
    assert.equal(custHits[0].currentBalance, 170);

    const invHits = await localDb.queryInvoicesLocal({ customerId: cust.id });
    assert.equal(invHits.length, 1);
    assert.equal(invHits[0].grandTotal, 170);

    // Simulate app close & reopen against same SQLite file
    engine.close();
    engine = openLocalSqlite({ dbPath: mainDbPath, backupsDir });
    registerCustomSqliteDriver(createAdapterForEngine(engine));

    const queueAfterRestart = await localDb.listSyncQueue(userId);
    assert.equal(queueAfterRestart.length, 1);
    assert.equal(queueAfterRestart[0].operationId, 'OP-SQLITE-ATOMIC-1');
    const prodAfterRestart = await localDb.searchProductsLocal('6220001112223', { limit: 10 });
    assert.equal(prodAfterRestart.length, 1);

    // Media writes/reads must obey the configured SQLite backend rather than
    // silently falling back to a stale legacy store after a SQLite failure.
    await localDb.writeMedia('migration-media-test', 'data:image/png;base64,QUJD');
    assert.equal(await localDb.readMedia('migration-media-test'), 'data:image/png;base64,QUJD');

    const healthyAdapter = createAdapterForEngine(engine);
    registerCustomSqliteDriver({
      ...healthyAdapter,
      async writeMedia() { throw new Error('simulated SQLite media write failure'); },
      async readMedia() { throw new Error('simulated SQLite media read failure'); },
    });
    await assert.rejects(
      () => localDb.writeMedia('migration-media-failure', 'data:image/png;base64,REVG'),
      /simulated SQLite media write failure/
    );
    await assert.rejects(
      () => localDb.readMedia('migration-media-test'),
      /simulated SQLite media read failure/
    );
    registerCustomSqliteDriver(healthyAdapter);
  });

  // Boot real Express server + pg-mem PostgreSQL schema
  resetAllRateLimitsForTests();
  const pool = createPgMemPool();
  setInjectedPool(pool);
  resetPgModeCache();
  await initializeSchema();

  const app = createApiApp();
  server = http.createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as any).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  setConfiguredApiBaseUrl(baseUrl);

  let adminToken = '';
  let adminUser: any = null;
  let repToken = '';
  let repUser: any = null;
  let repWhId = '';
  let defaultWhId = '';
  let defaultCbId = '';

  await test('3. Offline CRUD queue -> Automatic FIFO Outbox Sync, Chained LOC-* resolution & Idempotency deduplication', async () => {
    const bootAdmin = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: {
        fullName: 'مدير النظام للاختبار',
        username: 'admin_sqlite_sync',
        password: 'AdminSqlite!2026',
        phone: '01020000001',
      },
    });
    assert.equal(bootAdmin.status, 201);
    const loginRes = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'admin_sqlite_sync', password: 'AdminSqlite!2026' },
    });
    assert.equal(loginRes.status, 200);
    adminToken = loginRes.json.accessToken;
    adminUser = loginRes.json.user;
    saveStoredTokens({ accessToken: adminToken, refreshToken: adminToken });

    const boot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    defaultWhId = boot.warehouses?.[0]?.id;
    defaultCbId = boot.cashboxes?.[0]?.id;
    assert.ok(defaultWhId && defaultCbId);

    // Register a rep to verify manual Send/Receive isolation in test 7
    const regRep = await req(baseUrl, 'POST', '/api/auth/register', {
      body: {
        role: 'representative',
        fullName: 'مندوب اختبار الأوفلاين',
        username: 'rep_sqlite_sync',
        password: 'RepSqlite!2026',
        phone: '01020000002',
        area: 'مدينة نصر',
      },
    });
    assert.equal(regRep.status, 201);
    repToken = regRep.json.accessToken;
    repUser = regRep.json.user;
    repWhId = regRep.json.representativeProfile.warehouseId;

    // Go offline and enqueue a rich chain of offline operations referencing LOC-* IDs
    (globalThis.navigator as any).onLine = false;
    const uId = adminUser.id;
    const t0 = new Date('2026-12-01T10:00:00Z').getTime();
    const ts = (offsetSec: number) => new Date(t0 + offsetSec * 1000).toISOString();

    const opsToEnqueue = [
      {
        operationId: 'OP-CH-1-GRP',
        operationType: 'create_product_group' as const,
        entityType: 'product_group',
        localId: 'LOC-GRP-1',
        summaryAr: 'إنشاء شركة',
        payload: { name: 'شركة المراعي', description: 'ألبان وعصائر' },
      },
      {
        operationId: 'OP-CH-2-CAT',
        operationType: 'create_category' as const,
        entityType: 'category',
        localId: 'LOC-CAT-1',
        summaryAr: 'إنشاء قسم',
        payload: { name: 'ألبان طازجة', groupId: 'LOC-GRP-1', groupName: 'شركة المراعي' },
      },
      {
        operationId: 'OP-CH-3-UNIT',
        operationType: 'create_product_unit' as const,
        entityType: 'product_unit',
        localId: 'LOC-UNT-1',
        summaryAr: 'إنشاء وحدة',
        payload: { name: 'عبوة 1 لتر', shortCode: 'L1' },
      },
      {
        operationId: 'OP-CH-4-WH',
        operationType: 'create_warehouse' as const,
        entityType: 'warehouse',
        localId: 'LOC-WH-1',
        summaryAr: 'إنشاء مخزن فرعي',
        payload: { name: 'مخزن مدينة نصر', location: 'المنطقة الثامنة' },
      },
      {
        operationId: 'OP-CH-5-CB',
        operationType: 'create_cashbox' as const,
        entityType: 'cashbox',
        localId: 'LOC-CB-1',
        summaryAr: 'إنشاء خزينة فرعية',
        payload: { name: 'خزينة المبيعات اليومية', type: 'cash', openingBalance: 1000 },
      },
      {
        operationId: 'OP-CH-6-PRD',
        operationType: 'create_product' as const,
        entityType: 'product',
        localId: 'LOC-PRD-1',
        summaryAr: 'إضافة صنف محلي',
        payload: {
          name: 'حليب المراعي كامل الدسم',
          code: 'ALM-MILK-1',
          groupId: 'LOC-GRP-1',
          categoryId: 'LOC-CAT-1',
          category: 'ألبان طازجة',
          baseUnit: 'عبوة 1 لتر',
          purchasePrice: 30,
          sellingPrice: 40,
          stockPerWarehouse: { [defaultWhId]: 10 },
        },
      },
      {
        operationId: 'OP-CH-7-ADJ',
        operationType: 'adjust_stock' as const,
        entityType: 'product',
        entityId: 'LOC-PRD-1',
        summaryAr: 'تسوية جرد مخزني',
        payload: { productId: 'LOC-PRD-1', warehouseId: defaultWhId, newQuantity: 15, reason: 'جرد محلي' },
      },
      {
        operationId: 'OP-CH-8-SUP',
        operationType: 'create_supplier' as const,
        entityType: 'supplier',
        localId: 'LOC-SUP-1',
        summaryAr: 'إضافة مورد محلي',
        payload: { name: 'مورد الألبان المتحد', phone: '01155554444', openingBalance: 0 },
      },
      {
        operationId: 'OP-CH-9-PUR',
        operationType: 'create_purchase_invoice' as const,
        entityType: 'invoice',
        localId: 'LOC-PUR-1',
        summaryAr: 'فاتورة مشتريات محلية',
        payload: {
          supplierId: 'LOC-SUP-1',
          warehouseId: defaultWhId,
          cashboxId: 'LOC-CB-1',
          date: '2026-12-01',
          paymentType: 'partial',
          paidAmount: 100,
          status: 'confirmed',
          items: [{ productId: 'LOC-PRD-1', unit: 'عبوة 1 لتر', unitFactor: 1, quantity: 5, unitPrice: 30 }],
        },
      },
      {
        operationId: 'OP-CH-10-SUPPAY',
        operationType: 'record_supplier_payment' as const,
        entityType: 'supplier',
        entityId: 'LOC-SUP-1',
        summaryAr: 'سداد مورد',
        payload: { supplierId: 'LOC-SUP-1', amount: 25, cashboxId: 'LOC-CB-1', notes: 'دفعة حساب' },
      },
      {
        operationId: 'OP-CH-11-CUS',
        operationType: 'create_customer' as const,
        entityType: 'customer',
        localId: 'LOC-CUS-1',
        summaryAr: 'إضافة عميل محلي',
        payload: { name: 'أسواق البركة', phone: '01233334444', openingBalance: 0 },
      },
      {
        operationId: 'OP-CH-12-QUOTE',
        operationType: 'create_sales_quote' as const,
        entityType: 'invoice',
        localId: 'LOC-QOT-1',
        summaryAr: 'عرض سعر محلي',
        payload: {
          customerId: 'LOC-CUS-1',
          warehouseId: defaultWhId,
          date: '2026-12-01',
          items: [{ productId: 'LOC-PRD-1', unit: 'عبوة 1 لتر', unitFactor: 1, quantity: 2, unitPrice: 40 }],
        },
      },
      {
        operationId: 'OP-CH-13-CONV',
        operationType: 'convert_quote_to_invoice' as const,
        entityType: 'invoice',
        entityId: 'LOC-QOT-1',
        summaryAr: 'تحويل عرض السعر لفاتورة',
        payload: { quoteId: 'LOC-QOT-1', status: 'draft', paymentType: 'credit', paidAmount: 0 },
      },
      {
        operationId: 'OP-CH-14-CONF',
        operationType: 'confirm_draft_invoice' as const,
        entityType: 'invoice',
        entityId: 'LOC-QOT-1',
        summaryAr: 'اعتماد الفاتورة المحولة',
        payload: { invoiceId: 'LOC-QOT-1', warehouseId: defaultWhId },
      },
    ];

    for (let i = 0; i < opsToEnqueue.length; i += 1) {
      const item = opsToEnqueue[i];
      const queued = await enqueueSyncOperation({
        userId: uId,
        ...item,
      });
      await localDb.putSyncOperation({ ...queued, createdAt: ts(i + 1), updatedAt: ts(i + 1) });
    }

    // Reconnect online and run automatic FIFO technical outbox sync!
    // Technical Sync (/api/sync/push) MUST allow only the 7 non-financial/catalog CRUD ops
    // and strictly block + preserve locally all 7 financial/treasury/stock/invoice ops.
    const expectedTechnicalOpIds = [
      'OP-CH-1-GRP',
      'OP-CH-2-CAT',
      'OP-CH-3-UNIT',
      'OP-CH-4-WH',
      'OP-CH-6-PRD',
      'OP-CH-8-SUP',
      'OP-CH-11-CUS',
    ];
    const expectedBlockedOpIds = [
      'OP-CH-5-CB',
      'OP-CH-7-ADJ',
      'OP-CH-9-PUR',
      'OP-CH-10-SUPPAY',
      'OP-CH-12-QUOTE',
      'OP-CH-13-CONV',
      'OP-CH-14-CONF',
    ];

    (globalThis.navigator as any).onLine = true;
    const syncOutcome = await runTechnicalOutboxSync({ userId: uId, pullDelta: true, hasBaselineSnapshot: false });
    assert.equal(syncOutcome.ok, true, `Expected clean technical outbox sync, got error: ${syncOutcome.error}`);
    assert.equal(syncOutcome.syncedCount, expectedTechnicalOpIds.length, 'Only 7 technical CRUD ops may sync via /api/sync/push');
    assert.equal(syncOutcome.failedCount, 0);
    assert.equal(syncOutcome.conflictCount, 0);
    assert.equal(syncOutcome.pendingRemainingCount, expectedBlockedOpIds.length, 'All 7 blocked financial/stock ops must stay preserved in queue');

    const queueAfterTech = await localDb.listSyncQueue(uId);
    for (const id of expectedTechnicalOpIds) {
      assert.equal(queueAfterTech.find((q) => q.operationId === id)?.status, 'synced', `Technical op ${id} must be synced`);
    }
    for (const id of expectedBlockedOpIds) {
      const blockedItem = queueAfterTech.find((q) => q.operationId === id);
      assert.ok(blockedItem, `Blocked op ${id} must never be dropped from queue`);
      assert.notEqual(blockedItem.status, 'synced', `Financial/stock op ${id} must never sync via /api/sync/push`);
      assert.equal(blockedItem.nextRetryAt, undefined, `Blocked op ${id} must not spin in auto-retry loop`);
    }

    // Attempt to bypass /api/sync/push with spoofed client flags -> MUST still be rejected
    const spoofPush = await req(baseUrl, 'POST', '/api/sync/push', {
      token: adminToken,
      body: {
        mode: 'manual',
        syncChannel: 'manual_send',
        operations: expectedBlockedOpIds.map((id) => {
          const item = queueAfterTech.find((q) => q.operationId === id)!;
          return {
            ...item,
            holdForDispatchBatch: false,
            dispatchStage: undefined,
            isManual: true,
            bypassGuard: true,
          };
        }),
      },
    });
    assert.equal(spoofPush.status, 200);
    for (const resItem of spoofPush.json.results) {
      assert.equal(resItem.status, 'failed', `Spoofed push for ${resItem.operationId} must fail`);
      assert.equal(resItem.code, 'AUTO_TECHNICAL_SYNC_BLOCKED', `Spoofed push for ${resItem.operationId} must hit server guard`);
      assert.equal(resItem.blockedByServerPolicy, true);
    }

    // Now send the 7 preserved financial/treasury/stock/invoice ops through authorized manual Send (/api/sync/send)
    const manualSendOutcome = await executeManualSendSync({ userId: uId });
    assert.equal(manualSendOutcome.ok, true, `Expected clean manual send, got error: ${manualSendOutcome.error}`);
    assert.equal(manualSendOutcome.sentCount, expectedBlockedOpIds.length, 'All 7 financial/stock ops must succeed via manual /api/sync/send');
    assert.equal(manualSendOutcome.failedCount, 0);
    assert.equal(manualSendOutcome.conflictCount, 0);

    // Check PostgreSQL state after technical + manual chained sync:
    // Product stock: adjusted to 15, +5 purchased = 20, -2 quote converted & confirmed = 18!
    const postBoot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    const syncedProd = postBoot.products.find((p: any) => p.code === 'ALM-MILK-1');
    assert.ok(syncedProd, 'Chained product must exist on central server');
    assert.equal(Number(syncedProd.stockPerWarehouse[defaultWhId]), 18);

    const syncedSup = postBoot.suppliers.find((s: any) => s.name === 'مورد الألبان المتحد');
    // Purchase 150 total, 100 paid, 25 supplier payment => balance = 25
    assert.equal(Number(syncedSup.currentBalance), 25);

    const syncedCus = postBoot.customers.find((c: any) => c.name === 'أسواق البركة');
    // Confirmed credit quote-invoice 2 * 40 = 80
    assert.equal(Number(syncedCus.currentBalance), 80);

    const syncedCb = postBoot.cashboxes.find((c: any) => c.name === 'خزينة المبيعات اليومية');
    // 1000 opening - 100 purchase partial - 25 supplier payment = 875
    assert.equal(Number(syncedCb.currentBalance), 875);

    // Replay same financial operationId via /api/sync/push -> must STILL be blocked by server guard
    const pushReplay = await req(baseUrl, 'POST', '/api/sync/push', {
      token: adminToken,
      body: {
        operations: [
          {
            operationId: 'OP-CH-10-SUPPAY',
            operationType: 'record_supplier_payment',
            entityType: 'supplier',
            entityId: syncedSup.id,
            payload: { supplierId: syncedSup.id, amount: 25, cashboxId: syncedCb.id },
          },
        ],
      },
    });
    assert.equal(pushReplay.status, 200);
    assert.equal(pushReplay.json.results?.[0]?.status, 'failed');
    assert.equal(pushReplay.json.results?.[0]?.code, 'AUTO_TECHNICAL_SYNC_BLOCKED');

    // Replay same financial operationId via authorized manual /api/sync/send -> must deduplicate with ZERO double stock/balance
    const replay = await req(baseUrl, 'POST', '/api/sync/send', {
      token: adminToken,
      body: {
        operations: [
          {
            operationId: 'OP-CH-10-SUPPAY',
            operationType: 'record_supplier_payment',
            entityType: 'supplier',
            entityId: syncedSup.id,
            payload: { supplierId: syncedSup.id, amount: 25, cashboxId: syncedCb.id },
          },
        ],
      },
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.results?.[0]?.deduplicated, true);

    const bootAfterReplay = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    assert.equal(Number(bootAfterReplay.suppliers.find((s: any) => s.id === syncedSup.id).currentBalance), 25);
    assert.equal(Number(bootAfterReplay.cashboxes.find((c: any) => c.id === syncedCb.id).currentBalance), 875);
  });

  // 4. Non-blocking failure isolation + dependent op gating + financial guard preservation
  await test('4. Non-blocking queue isolation: failed op & dependent LOC-* skip cleanly while independent ops sync', async () => {
    const uId = adminUser.id;
    const t0 = Date.now();
    const mkTime = (msOffset: number) => new Date(t0 + msOffset).toISOString();

    const failCreator = await enqueueSyncOperation({
      userId: uId,
      operationId: 'OP-FAIL-1',
      operationType: 'delete_product',
      entityType: 'product',
      localId: 'LOC-BROKEN-PRD',
      entityId: 'NON_EXISTENT_PRD_ID',
      summaryAr: 'حذف صنف غير موجود',
      payload: { id: 'NON_EXISTENT_PRD_ID' },
    });
    await localDb.putSyncOperation({ ...failCreator, createdAt: mkTime(10), updatedAt: mkTime(10) });

    const dependentOp = await enqueueSyncOperation({
      userId: uId,
      operationId: 'OP-DEP-BLOCKED-2',
      operationType: 'update_product',
      entityType: 'product',
      entityId: 'LOC-BROKEN-PRD',
      summaryAr: 'تعديل صنف يعتمد على عملية فاشلة',
      payload: { name: 'تعديل معلق' },
    });
    await localDb.putSyncOperation({ ...dependentOp, createdAt: mkTime(20), updatedAt: mkTime(20) });

    const bootT4 = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    const fundedCb = bootT4.cashboxes.find((c: any) => Number(c.currentBalance || 0) >= 50) || bootT4.cashboxes[0];
    const cbBalanceBefore = Number(fundedCb.currentBalance || 0);

    const financialOp = await enqueueSyncOperation({
      userId: uId,
      operationId: 'OP-IND-EXPENSE-3',
      operationType: 'execute_cash_operation',
      entityType: 'expense_income',
      localId: 'LOC-EXP-IND',
      summaryAr: 'مصروف نقل مستقل',
      payload: {
        type: 'expense',
        category: 'نقل',
        amount: 50,
        cashboxId: fundedCb.id,
        date: '2026-12-01',
        notes: 'شحن مستقل',
      },
    });
    await localDb.putSyncOperation({ ...financialOp, createdAt: mkTime(30), updatedAt: mkTime(30) });

    const independentTechOp = await enqueueSyncOperation({
      userId: uId,
      operationId: 'OP-IND-UNIT-4',
      operationType: 'create_product_unit',
      entityType: 'product_unit',
      localId: 'LOC-UNT-IND-4',
      summaryAr: 'وحدة قياس مستقلة',
      payload: { name: 'كرتونة مستقلة 4', shortCode: 'CTN4' },
    });
    await localDb.putSyncOperation({ ...independentTechOp, createdAt: mkTime(40), updatedAt: mkTime(40) });

    const res = await runTechnicalOutboxSync({ userId: uId, forceRetryFailed: true, pullDelta: false });
    const qAfter = await localDb.listSyncQueue(uId);
    const q4Diag = qAfter.find((x) => x.operationId === 'OP-IND-UNIT-4');
    assert.equal(
      res.syncedCount,
      1,
      `Independent technical op MUST succeed despite earlier failure (lastError=${q4Diag?.lastError || res.error || 'none'})`
    );
    assert.equal(res.failedCount, 1);

    const q = await localDb.listSyncQueue(uId);
    const q1 = q.find((x) => x.operationId === 'OP-FAIL-1')!;
    const q2 = q.find((x) => x.operationId === 'OP-DEP-BLOCKED-2')!;
    const q3 = q.find((x) => x.operationId === 'OP-IND-EXPENSE-3')!;
    const q4 = q.find((x) => x.operationId === 'OP-IND-UNIT-4')!;

    assert.equal(q1.status, 'failed');
    assert.ok(typeof q1.nextRetryAt === 'number' && q1.nextRetryAt > Date.now(), 'Failed op must have exponential backoff nextRetryAt');
    assert.equal(q2.status, 'pending', 'Dependent op must remain pending instead of hitting server blindly');
    assert.equal(q3.status, 'pending', 'Financial expense op must be preserved locally for manual send');
    assert.ok(
      String(q3.lastError || '').includes('محظورة عبر المزامنة التقنية'),
      `Financial expense op must record server guard message, got: ${q3.lastError}`
    );
    assert.equal(q3.nextRetryAt, undefined, 'Blocked financial op must not schedule auto-retry');
    assert.equal(q3.holdForDispatchBatch, true);
    assert.equal(q4.status, 'synced', 'Independent technical op must be marked synced');

    // Deliver the held financial expense once via authorized manual /api/sync/send
    const manualExp = await executeManualSendSync({ userId: uId, operationIds: ['OP-IND-EXPENSE-3'] });
    assert.equal(manualExp.ok, true);
    assert.equal(manualExp.sentCount, 1);
    const bootAfterExp = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    assert.equal(
      Number(bootAfterExp.cashboxes.find((c: any) => c.id === fundedCb.id).currentBalance),
      cbBalanceBefore - 50,
      'Manual send must post the expense exactly once'
    );

    // Clean up test ops from queue for next tests
    const qFinal = await localDb.listSyncQueue(uId);
    await localDb.saveSyncQueue(
      uId,
      qFinal.filter((x) => !['OP-FAIL-1', 'OP-DEP-BLOCKED-2'].includes(x.operationId))
    );
  });

  // 5. Optimistic concurrency version conflict + resolution
  await test('5. BaseVersion conflict -> needs_review + sync_conflicts + keep_server/apply_local resolution', async () => {
    const boot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    const targetProd = boot.products.find((p: any) => p.code === 'ALM-MILK-1');
    assert.ok(targetProd);
    const oldVer = Number(targetProd.version || 1);

    // Server side edits product -> bumps version
    const updRes = await req(baseUrl, 'PUT', `/api/products/${targetProd.id}`, {
      token: adminToken,
      body: { sellingPrice: 44 },
    });
    assert.equal(updRes.status, 200);
    assert.equal(Number(updRes.json.product.version), oldVer + 1);

    // Offline client sends stale baseVersion
    const uId = adminUser.id;
    await enqueueSyncOperation({
      userId: uId,
      operationId: 'OP-CONF-PRD-1',
      operationType: 'update_product',
      entityType: 'product',
      entityId: targetProd.id,
      summaryAr: 'تعديل سعر صنف قديم',
      payload: { baseVersion: oldVer, sellingPrice: 42 },
    });

    const out = await runTechnicalOutboxSync({ userId: uId, pullDelta: true, hasBaselineSnapshot: false });
    assert.equal(out.conflictCount >= 1, true);
    const localConflicts = await localDb.listConflicts(uId);
    const cf = localConflicts.find((c) => c.operationId === 'OP-CONF-PRD-1');
    assert.ok(cf && cf.status === 'needs_review', 'Conflict must be stored with needs_review status');

    // Resolve with apply_local -> applies local sellingPrice=42
    const resolveRes = await req(baseUrl, 'POST', `/api/sync/conflicts/${cf.id}/resolve`, {
      token: adminToken,
      body: { action: 'apply_local', resolutionNotes: 'تطبيق السعر المحلي' },
    });
    assert.equal(resolveRes.status, 200);
    assert.equal(resolveRes.json.status, 'resolved_apply_local');

    const postBoot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    const afterResolveProd = postBoot.products.find((p: any) => p.id === targetProd.id);
    assert.equal(Number(afterResolveProd.sellingPrice), 42);
  });

  // 6. Delta Sync GET /api/sync/pull?since=
  await test('6. Delta Sync GET /api/sync/pull?since= returns only modified records', async () => {
    const firstPull = await req(baseUrl, 'GET', '/api/sync/pull', { token: adminToken });
    assert.equal(firstPull.status, 200);
    assert.equal(firstPull.json.delta, false);
    const sinceIso = firstPull.json.serverTime;

    // Wait 15ms so updatedAt strictly succeeds sinceIso, then create 1 new product
    await new Promise((r) => setTimeout(r, 15));
    const newProdRes = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        name: 'عصير جهينة تفاح',
        code: 'JUH-APPLE-1',
        category: 'عصائر',
        baseUnit: 'عبوة',
        purchasePrice: 12,
        sellingPrice: 18,
        stockPerWarehouse: { [defaultWhId]: 50 },
      },
    });
    assert.equal(newProdRes.status, 201);

    const deltaPull = await req(
      baseUrl,
      'GET',
      `/api/sync/pull?since=${encodeURIComponent(sinceIso)}`,
      { token: adminToken }
    );
    assert.equal(deltaPull.status, 200);
    assert.equal(deltaPull.json.delta, true);
    assert.equal(deltaPull.json.products.length, 1, 'Delta pull must only contain the newly modified product');
    assert.equal(deltaPull.json.products[0].code, 'JUH-APPLE-1');
    assert.equal(deltaPull.json.suppliers.length, 0, 'Unmodified collections must be empty in delta pull');
  });

  // 7. Strict manual commercial Send/Receive separation
  await test('7. Strict isolation: runTechnicalOutboxSync NEVER auto-pushes holdForDispatchBatch commercial operations', async () => {
    saveStoredTokens({ accessToken: repToken, refreshToken: repToken });
    const repId = repUser.id;

    // Held commercial op (e.g., Rep manual Send/Receive batch item)
    await enqueueSyncOperation({
      userId: repId,
      operationId: 'OP-HELD-REP-COMMERCIAL-1',
      operationType: 'create_purchase_invoice',
      entityType: 'invoice',
      localId: 'LOC-REP-PUR-HELD',
      summaryAr: 'فاتورة مشتريات مندوب بانتظار الإرسال اليدوي',
      holdForDispatchBatch: true,
      payload: {
        warehouseId: repWhId,
        date: '2026-12-01',
        paymentType: 'credit',
        paidAmount: 0,
        status: 'draft',
        dispatchStatus: 'sent',
        items: [],
      },
    });

    // Non-held technical op
    await enqueueSyncOperation({
      userId: repId,
      operationId: 'OP-TECH-REP-CUST-1',
      operationType: 'create_customer',
      entityType: 'customer',
      localId: 'LOC-REP-CUST-1',
      summaryAr: 'عميل تقني سريع',
      holdForDispatchBatch: false,
      payload: { name: 'عميل المندوب التقني', phone: '01511112222' },
    });

    const out = await runTechnicalOutboxSync({ userId: repId, pullDelta: false });
    assert.equal(out.syncedCount, 1, 'Only non-held technical op must sync automatically');

    const repQueue = await localDb.listSyncQueue(repId);
    const held = repQueue.find((q) => q.operationId === 'OP-HELD-REP-COMMERCIAL-1')!;
    const tech = repQueue.find((q) => q.operationId === 'OP-TECH-REP-CUST-1')!;
    assert.equal(tech.status, 'synced');
    assert.equal(held.status, 'pending', 'Commercial holdForDispatchBatch item MUST remain untouched');
    assert.equal(held.holdForDispatchBatch, true);
  });

  // 8. Electron & Android native SQLite bridge contracts
  await test('8. Electron & Android SQLite bridge contracts + Offline recovery shell verification', () => {
    const preloadSrc = fs.readFileSync(path.join(projectRoot, 'electron', 'preload.cjs'), 'utf8');
    const mainSrc = fs.readFileSync(path.join(projectRoot, 'electron', 'main.cjs'), 'utf8');
    const mainActSrc = fs.readFileSync(
      path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'MainActivity.java'),
      'utf8'
    );
    const pluginSrc = fs.readFileSync(
      path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'LocalSqlitePlugin.java'),
      'utf8'
    );

    for (const marker of ['awlad:sqlite-query', 'awlad:sqlite-run-tx', 'awlad:sqlite-diagnostics', 'sqlite: {']) {
      assert.ok(preloadSrc.includes(marker), `electron/preload.cjs missing '${marker}'`);
    }
    for (const marker of ['awlad:sqlite-query', 'awlad:sqlite-run-tx', 'startOfflineUiShell', 'العمل محليًا دون اتصال (Offline Mode)']) {
      assert.ok(mainSrc.includes(marker), `electron/main.cjs missing '${marker}'`);
    }
    assert.ok(mainActSrc.includes('registerPlugin(LocalSqlitePlugin.class);'), 'MainActivity.java must register LocalSqlitePlugin');
    assert.ok(pluginSrc.includes('@CapacitorPlugin(name = "LocalSqlite")'), 'LocalSqlitePlugin.java must declare Capacitor plugin');
    assert.ok(pluginSrc.includes('enableWriteAheadLogging'), 'LocalSqlitePlugin.java must enable SQLite WAL mode');
    assert.ok(pluginSrc.includes('public void writeMedia(PluginCall call)'), 'LocalSqlitePlugin.java must implement writeMedia');
    assert.ok(pluginSrc.includes('public void readMedia(PluginCall call)'), 'LocalSqlitePlugin.java must implement readMedia');
  });

  // 9. Android media SQLite parity + atomic failure propagation + offline fast-paths + skipPersist contract
  await test('9. SQLite media parity, atomic error propagation & DataContext offline fast-paths', async () => {
    const nativeSrc = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'native.ts'), 'utf8');
    const driverSrc = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteDriver.ts'), 'utf8');
    const dataCtxSrc = fs.readFileSync(path.join(projectRoot, 'src', 'context', 'DataContext.tsx'), 'utf8');

    assert.ok(nativeSrc.includes('writeMedia(') && nativeSrc.includes('readMedia('), 'native.ts LocalSqlitePluginInterface must declare writeMedia/readMedia');
    assert.ok(
      driverSrc.includes("engineName: 'android:sqlite'") && driverSrc.includes('androidPlugin.writeMedia') && driverSrc.includes('androidPlugin.readMedia'),
      'sqliteDriver.ts android:sqlite adapter must wire writeMedia and readMedia'
    );

    // Real SQLite writeMedia / readMedia roundtrip through localDb
    await localDb.writeMedia('test_media_logo_key', 'data:image/png;base64,iVBORw0KGgo=');
    const readBack = await localDb.readMedia('test_media_logo_key');
    assert.equal(readBack, 'data:image/png;base64,iVBORw0KGgo=');

    // commitOfflineAtomic must throw (NOT swallow) real SQLite errors so UI never shows fake offline save
    const brokenUser = 'USR-SQLITE-BROKEN';
    const badDriver = createAdapterForEngine({
      query: (...a: any[]) => engine.query(...a),
      queryOne: (...a: any[]) => engine.queryOne(...a),
      execute: (...a: any[]) => engine.execute(...a),
      runTransaction: () => {
        throw new Error('SQLite disk I/O failure');
      },
      kvGet: (...a: any[]) => engine.kvGet(...a),
      kvSet: (...a: any[]) => engine.kvSet(...a),
      kvRemove: (...a: any[]) => engine.kvRemove(...a),
      writeMedia: (...a: any[]) => engine.writeMedia(...a),
      readMedia: (...a: any[]) => engine.readMedia(...a),
      getDiagnostics: () => engine.getDiagnostics(),
    });
    registerCustomSqliteDriver(badDriver);
    try {
      await assert.rejects(
        () =>
          localDb.commitOfflineAtomic({
            operation: {
              operationId: 'OP-ERR-PROP-1',
              userId: brokenUser,
              deviceId: 'DEV-1',
              operationType: 'create_customer',
              entityType: 'customer',
              summaryAr: 'اختبار رفض الخطأ',
              payload: {},
              status: 'pending',
              holdForDispatchBatch: false,
              attempts: 0,
              createdAt: '2026-12-01T10:00:00Z',
              updatedAt: '2026-12-01T10:00:00Z',
            },
          }),
        /SQLite disk I\/O failure/
      );
    } finally {
      registerCustomSqliteDriver(createAdapterForEngine(engine));
    }

    // Verify DataContext uses skipPersist: sqliteReady + offline fast-paths + manual-only send/receive
    assert.ok(dataCtxSrc.includes('skipPersist: sqliteReady'), 'DataContext.queueOfflineOp must commit outbox + entities in single atomic SQLite transaction');
    assert.ok(dataCtxSrc.includes('subscribeServerReachability'), 'DataContext must immediately react to network drops via subscribeServerReachability');
    for (const marker of [
      'queueLocalOwnProfileUpdate',
      'queueLocalCreateReturn',
      'queueLocalPurchaseReturnReq',
      'queueLocalSalesReturnReq',
      'queueLocalCustodyReceipt',
      'queueLocalCustodyDelivery',
      'queueLocalCustodyReturn',
      'queueLocalCreateOrder',
      'queueLocalDeliveryUpdate',
      'queueLocalAdvanceStage',
      'queueLocalAdvancePayment',
      'queueLocalCreateStockTransfer',
      'queueLocalExecuteStockTransfer',
      'queueLocalToggleFavorite',
    ]) {
      assert.ok(dataCtxSrc.includes(marker), `DataContext.tsx missing offline fast-path helper '${marker}'`);
    }
  });

  // 10. Windows NSIS installer.nsh & clean TEJARTY STORE branding audit
  await test('10. build/installer.nsh markers & TEJARTY STORE official branding across docs and UI', () => {
    const nshPath = path.join(projectRoot, 'build', 'installer.nsh');
    if (fs.existsSync(nshPath)) {
      const nsh = fs.readFileSync(nshPath, 'utf8');
      for (const marker of ['!macro preInit', '!macro customInit', '!macro customInstall', '!macro customUnInstall', 'TEJARTY STORE.exe']) {
        assert.ok(nsh.includes(marker), `build/installer.nsh missing '${marker}'`);
      }
    } else {
      const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
      assert.equal(pkg.build?.nsis?.include, 'build/installer.nsh');
      assert.equal(pkg.build?.nsis?.deleteAppDataOnUninstall, false);
    }
    const settingsSrc = fs.readFileSync(path.join(projectRoot, 'src', 'components', 'modules', 'settings', 'SettingsView.tsx'), 'utf8');
    assert.ok(!settingsSrc.includes('السحابي المستقبلي'), 'SettingsView.tsx must not contain legacy label السحابي المستقبلي');

    for (const docFile of ['WINDOWS_SETUP_GUIDE.md', 'MOBILE_CENTRAL_SERVER_GUIDE.md', 'RELEASE_AND_MIGRATION_GUIDE.md']) {
      const content = fs.readFileSync(path.join(projectRoot, docFile), 'utf8');
      assert.ok(content.includes('TEJARTY STORE'), `${docFile} must reflect official TEJARTY STORE branding`);
      assert.ok(!content.includes('AWLAD-SELIM-Setup-3.0.0.exe'), `${docFile} must use TEJARTY-STORE-Setup-3.0.0.exe`);
      assert.ok(!content.includes('AWLAD-SELIM-3.0.0-Release.apk'), `${docFile} must use TEJARTY-STORE-3.0.0-Release.apk`);
    }
  });
} finally {
  registerCustomSqliteDriver(null);
  if (engine) {
    try {
      engine.close();
    } catch {
      // ignore
    }
  }
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
  }
  setInjectedPool(null);
  resetPgModeCache();
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

console.log(`\nALL OFFLINE-FIRST SQLITE & DELTA SYNC TESTS PASSED (${passed} checks)!`);
