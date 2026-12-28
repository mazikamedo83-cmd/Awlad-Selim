import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newDb } from 'pg-mem';
import {
  initializeSchema,
  CORE_REQUIRED_TABLES,
  CORE_REQUIRED_COLUMNS,
} from '../db/postgres.js';
import {
  autoBackupBeforeMigration,
  verifyPostgreSqlBackupFile,
  restorePostgreSqlBackup,
} from '../db/pgBackup.js';

const require = createRequire(import.meta.url);
const { runDatabaseMigrations } = require('../../electron/smartSetup/postgresProvisioner.cjs');
const { runSmartSetupOrchestration } = require('../../electron/smartSetup/orchestrator.cjs');
const { resolveProgramDataPaths } = require('../../electron/smartSetup/dpapiVault.cjs');

console.log('=== Shared PostgreSQL Schema & Migration Verification (Fresh + Idempotent + Upgrade + Backup + Failure) ===');

// 1. Fresh Install + 3x Repeated Idempotent Re-runs
{
  const mem = newDb({ autoCreateForeignKeyIndices: true });
  const pool = new (mem.adapters.createPg().Pool)();

  const freshRes = await initializeSchema(pool);
  assert.equal(freshRes.success, true, `Fresh install failed: ${freshRes.error}`);
  assert.ok(freshRes.verifiedTableCount >= CORE_REQUIRED_TABLES.length);

  const migRes = await pool.query(`SELECT migration_name, status FROM schema_migrations`);
  assert.ok(migRes.rows.length >= 10);
  assert.equal(migRes.rows.every((r) => r.status === 'applied'), true);

  for (let i = 1; i <= 3; i += 1) {
    const rerunRes = await initializeSchema(pool);
    assert.equal(rerunRes.success, true, `Idempotent re-run #${i} failed: ${rerunRes.error}`);
    const badRows = await pool.query(`SELECT migration_name FROM schema_migrations WHERE status <> 'applied'`);
    assert.equal(badRows.rows.length, 0, `Re-run #${i} left unapplied steps`);
  }
  console.log('  [PASS] 1. Fresh install & 3x idempotent re-runs verified across all required tables and ledger steps');
}

// 2. Pre-v24 Legacy Database Upgrade (missing products.brand_id, marketing_brands, marketing_section_brands)
{
  const schemaSql = fs.readFileSync(path.join(process.cwd(), 'server', 'db', 'schema.sql'), 'utf8');
  const v24CutIdx = schemaSql.indexOf('-- 58. الشركات والعلامات التجارية');
  assert.ok(v24CutIdx > 0, 'schema.sql must contain section 58 marker');

  const preV24Sql = schemaSql
    .slice(0, v24CutIdx)
    .replace(/,\s*brand_id VARCHAR\(64\)/g, '')
    .replace(/,\s*reorder_level NUMERIC\(12, 2\) NOT NULL DEFAULT 0\.00/g, '')
    .replace(/,\s*target_brand_ids JSONB NOT NULL DEFAULT '\[\]'::jsonb/g, '')
    .replace(/ALTER TABLE products ADD COLUMN IF NOT EXISTS brand_id[^\n]*\n/g, '')
    .replace(/ALTER TABLE products ADD COLUMN IF NOT EXISTS reorder_level[^\n]*\n/g, '')
    .replace(/ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS target_brand_ids[^\n]*\n/g, '')
    // Simulate a database whose base schema predates the transfer-linkage columns.
    .replace(/,\s*linked_rep_transfer_id VARCHAR\(64\)/g, '')
    .replace(/,\s*linked_rep_transfer_number VARCHAR\(64\)/g, '')
    .replace(/ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS linked_rep_transfer_id[^\n]*\n/g, '')
    .replace(/ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS linked_rep_transfer_number[^\n]*\n/g, '')
    .replace(/CREATE INDEX IF NOT EXISTS idx_financial_transactions_linked_rep_transfer[\s\S]*?;\n/g, '')
    .replace(/DO \$\$[\s\S]*?\$\$;/g, '');

  const upgMem = newDb({ autoCreateForeignKeyIndices: true });
  const upgPool = new (upgMem.adapters.createPg().Pool)();
  await upgPool.query(preV24Sql);

  await upgPool.query(
    `INSERT INTO customers (id, code, name, current_balance) VALUES ('CUST-MIG-1', 'CM1', 'عميل ما قبل الترقية', 4200.50)`
  );
  await upgPool.query(`INSERT INTO warehouses (id, code, name) VALUES ('WH-MIG-1', 'WM1', 'مخزن الترقية')`);
  await upgPool.query(`INSERT INTO cashboxes (id, name, current_balance) VALUES ('CB-MIG-1', 'خزينة الترقية', 5000.00)`);
  await upgPool.query(`INSERT INTO financial_transactions
    (id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after, created_by)
    VALUES ('FT-MIG-1', 'FT-MIG-1', '2026-02-01', 'receipt', 25, 'CB-MIG-1', 'خزينة الترقية', 5025, 'admin')`);
  await upgPool.query(
    `INSERT INTO products (id, code, name, category, base_unit, purchase_price, selling_price, stock_per_warehouse) VALUES ('PRD-MIG-1', 'PM1', 'منتج قبل الترقية', 'مقرمشات', 'كرتونة', 72.00, 90.00, '{"WH-MIG-1": 14.5}'::jsonb)`
  );
  await upgPool.query(
    `INSERT INTO invoices (id, invoice_number, type, date, warehouse_id, warehouse_name, customer_id, payment_type, cashbox_id, subtotal, grand_total, created_by)
     VALUES ('INV-MIG-1', 'SM-100', 'sales', '2026-02-01', 'WH-MIG-1', 'مخزن الترقية', 'CUST-MIG-1', 'cash', 'CB-MIG-1', 900, 900, 'admin')`
  );

  const beforeBrandCol = await upgPool.query(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'products' AND column_name = 'brand_id'`
  );
  assert.equal(beforeBrandCol.rows.length, 0, 'Pre-v24 DB must initially omit products.brand_id');

  const upgRes = await initializeSchema(upgPool);
  assert.equal(upgRes.success, true, `Pre-v24 upgrade failed: ${upgRes.error}`);

  const colsRes = await upgPool.query(
    `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema()`
  );
  const colsMap = new Map();
  for (const r of colsRes.rows) {
    if (!colsMap.has(r.table_name)) colsMap.set(r.table_name, new Set());
    colsMap.get(r.table_name).add(r.column_name);
  }
  for (const [tbl, reqCols] of Object.entries(CORE_REQUIRED_COLUMNS)) {
    const present = colsMap.get(tbl) || new Set();
    for (const col of reqCols) {
      assert.ok(present.has(col), `Missing upgraded column ${tbl}.${col}`);
    }
  }

  const preservedCust = await upgPool.query(`SELECT current_balance FROM customers WHERE id = 'CUST-MIG-1'`);
  assert.equal(Number(preservedCust.rows[0]?.current_balance), 4200.5);
  const preservedProd = await upgPool.query(`SELECT purchase_price, selling_price, stock_per_warehouse FROM products WHERE id = 'PRD-MIG-1'`);
  assert.equal(Number(preservedProd.rows[0]?.purchase_price), 72);
  assert.equal(Number(preservedProd.rows[0]?.selling_price), 90);
  assert.equal(Number(preservedProd.rows[0]?.stock_per_warehouse?.['WH-MIG-1']), 14.5);
  const preservedInv = await upgPool.query(`SELECT grand_total FROM invoices WHERE id = 'INV-MIG-1'`);
  assert.equal(Number(preservedInv.rows[0]?.grand_total), 900);
  const preservedFinancial = await upgPool.query(`SELECT amount, linked_rep_transfer_id, linked_rep_transfer_number FROM financial_transactions WHERE id = 'FT-MIG-1'`);
  assert.equal(Number(preservedFinancial.rows[0]?.amount), 25);
  assert.equal(preservedFinancial.rows[0]?.linked_rep_transfer_id, null);
  assert.equal(preservedFinancial.rows[0]?.linked_rep_transfer_number, null);
  await upgPool.query(`UPDATE financial_transactions SET linked_rep_transfer_id = 'TR-MIG-1', linked_rep_transfer_number = 'TR-001' WHERE id = 'FT-MIG-1'`);
  const linkedFinancial = await upgPool.query(`SELECT linked_rep_transfer_id, linked_rep_transfer_number FROM financial_transactions WHERE id = 'FT-MIG-1'`);
  assert.equal(linkedFinancial.rows[0]?.linked_rep_transfer_id, 'TR-MIG-1');
  assert.equal(linkedFinancial.rows[0]?.linked_rep_transfer_number, 'TR-001');

  await upgPool.query(`INSERT INTO suppliers (id, code, name) VALUES ('SUP-M1', 'SM-1', 'شركة التوريد')`);
  await upgPool.query(`INSERT INTO marketing_collections (id, name, slug, is_active) VALUES ('COL-M1', 'قسم الشيبسي', 'chips', TRUE)`);
  await upgPool.query(`INSERT INTO marketing_brands (id, name, normalized_name, is_active) VALUES ('BRD-M1', 'تايجر', 'تايجر', TRUE)`);
  await upgPool.query(`INSERT INTO marketing_section_brands (id, collection_id, brand_id, sort_order, is_active) VALUES ('MSB-M1', 'COL-M1', 'BRD-M1', 1, TRUE)`);
  await upgPool.query(
    `INSERT INTO products (id, code, name, category, base_unit, selling_price, brand_id, brand) VALUES ('PRD-M1', 'PM-2', 'تايجر شطة وليمون', 'مقرمشات', 'كرتونة', 120, 'BRD-M1', 'تايجر')`
  );
  await assert.rejects(
    () => upgPool.query(`INSERT INTO products (id, code, name, category, base_unit, brand_id) VALUES ('PRD-BAD', 'PB-1', 'منتج يتيم', 'عام', 'قطعة', 'MISSING-BRAND')`),
    /fk_products_brand_id|foreign key/i
  );

  for (let i = 1; i <= 3; i += 1) {
    const rerunAfterData = await initializeSchema(upgPool);
    assert.equal(rerunAfterData.success, true, `Post-upgrade re-run #${i} failed`);
  }
  console.log('  [PASS] 2. Pre-v24 upgrade (missing brand_id), data preservation, sections/brands FK & 3x re-runs verified');
}

// 3. Partial / broken v24 schema upgrade + mixed/orphan brand_id data preservation
{
  const partMem = newDb({ autoCreateForeignKeyIndices: true });
  const partPool = new (partMem.adapters.createPg().Pool)();

  // Legacy minimal schema where products has NO brand_id, marketing_brands has NO normalized_name/sort_order/is_active/created_at,
  // marketing_section_brands has NO brand_id/created_at, and products already has a stale pre-existing row
  await partPool.query(`
    CREATE TABLE customers (
      id VARCHAR(64) PRIMARY KEY,
      code VARCHAR(64) UNIQUE NOT NULL,
      name TEXT NOT NULL,
      current_balance NUMERIC(12, 2) NOT NULL DEFAULT 0.00
    );
    CREATE TABLE warehouses (
      id VARCHAR(64) PRIMARY KEY,
      code VARCHAR(64) UNIQUE NOT NULL,
      name TEXT NOT NULL
    );
    CREATE TABLE cashboxes (
      id VARCHAR(64) PRIMARY KEY,
      name TEXT NOT NULL,
      current_balance NUMERIC(12, 2) NOT NULL DEFAULT 0.00
    );
    CREATE TABLE products (
      id VARCHAR(64) PRIMARY KEY,
      code VARCHAR(64) UNIQUE NOT NULL,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      base_unit TEXT NOT NULL,
      purchase_price NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
      selling_price NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
      stock_per_warehouse JSONB NOT NULL DEFAULT '{}'::jsonb
    );
    CREATE TABLE marketing_collections (
      id VARCHAR(64) PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT TRUE
    );
    CREATE TABLE marketing_brands (
      id VARCHAR(64) PRIMARY KEY,
      name TEXT NOT NULL
    );
    CREATE TABLE marketing_section_brands (
      id VARCHAR(64) PRIMARY KEY,
      collection_id VARCHAR(64) NOT NULL
    );
  `);

  await partPool.query(`INSERT INTO customers (id, code, name, current_balance) VALUES ('CUST-P1', 'CP1', 'عميل جزئي', 1250.75)`);
  await partPool.query(`INSERT INTO marketing_brands (id, name) VALUES ('BRD-KEEP', 'أولاد سليم')`);
  await partPool.query(`INSERT INTO products (id, code, name, category, base_unit, purchase_price, selling_price, stock_per_warehouse) VALUES ('PRD-PART-1', 'PP1', 'صنف قديم محفوظ', 'مقرمشات', 'كرتونة', 60.00, 75.50, '{"WH-1": 22}'::jsonb)`);

  const partInitRes = await initializeSchema(partPool);
  assert.equal(partInitRes.success, true, `Partial schema upgrade failed: ${partInitRes.error}`);

  // Verify marketing_brands.normalized_name was backfilled cleanly without touching name
  const brdCheck = await partPool.query(`SELECT name, normalized_name FROM marketing_brands WHERE id = 'BRD-KEEP'`);
  assert.equal(brdCheck.rows[0]?.name, 'أولاد سليم');
  assert.ok(String(brdCheck.rows[0]?.normalized_name || '').trim().length > 0, 'normalized_name must be backfilled');

  // Verify existing product preserved & add edge-case rows with '', '   ', NULL, 'BRD-KEEP', and 'BRD-ORPHAN'
  await partPool.query(`ALTER TABLE products DROP CONSTRAINT IF EXISTS fk_products_brand_id`);
  await partPool.query(`INSERT INTO products (id, code, name, category, base_unit, selling_price, stock_per_warehouse, brand_id) VALUES ('PRD-EMPTY', 'PE1', 'صنف فارغ', 'عام', 'قطعة', 10, '{"WH-1": 5}'::jsonb, '')`);
  await partPool.query(`INSERT INTO products (id, code, name, category, base_unit, selling_price, stock_per_warehouse, brand_id) VALUES ('PRD-SPACE', 'PS1', 'صنف مسافات', 'عام', 'قطعة', 12, '{"WH-1": 6}'::jsonb, '   ')`);
  await partPool.query(`INSERT INTO products (id, code, name, category, base_unit, selling_price, stock_per_warehouse, brand_id) VALUES ('PRD-VALID', 'PV1', 'صنف مرتبط', 'عام', 'قطعة', 15, '{"WH-1": 7}'::jsonb, 'BRD-KEEP')`);
  await partPool.query(`INSERT INTO products (id, code, name, category, base_unit, selling_price, stock_per_warehouse, brand_id) VALUES ('PRD-ORPHAN', 'PO1', 'صنف قديم بمرجع غير موجود', 'عام', 'قطعة', 20, '{"WH-1": 8}'::jsonb, 'BRD-OLD-ORPHAN')`);

  // Force re-run of 01_base_schema_sql & 09b_v24 by resetting schema_migrations status on test fixture only to simulate fresh migration over legacy data
  await partPool.query(`UPDATE schema_migrations SET checksum = 'recheck' WHERE migration_name IN ('01_base_schema_sql', '09b_v24_brands_availability_notifications')`);
  const orphanUpgRes = await initializeSchema(partPool);
  assert.equal(orphanUpgRes.success, true, `Upgrade with blank & orphan brand_id must not fail: ${orphanUpgRes.error}`);

  const rowsCheck = await partPool.query(`SELECT id, purchase_price, selling_price, stock_per_warehouse, brand_id FROM products ORDER BY id`);
  const byId = new Map(rowsCheck.rows.map((r) => [r.id, r]));
  assert.equal(Number(byId.get('PRD-PART-1')?.purchase_price), 60);
  assert.equal(Number(byId.get('PRD-PART-1')?.selling_price), 75.5);
  assert.equal(Number(byId.get('PRD-PART-1')?.stock_per_warehouse?.['WH-1']), 22);
  assert.equal(byId.get('PRD-EMPTY')?.brand_id, null);
  assert.equal(byId.get('PRD-SPACE')?.brand_id, null);
  assert.equal(byId.get('PRD-VALID')?.brand_id, 'BRD-KEEP');
  assert.equal(byId.get('PRD-ORPHAN')?.brand_id, 'BRD-OLD-ORPHAN', 'Existing orphan brand_id row must be preserved untouched');
  console.log('  [PASS] 3. Partial schema upgrade & blank/valid/orphan brand_id data preservation verified');
}

// 4. Pre-migration backup, verification, restore parity, and migration over restored snapshot
{
  const backupSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad-mig-backup-'));
  try {
    const srcMem = newDb({ autoCreateForeignKeyIndices: true });
    const srcPool = new (srcMem.adapters.createPg().Pool)();
    await srcPool.query(`
      CREATE TABLE customers (id VARCHAR(64) PRIMARY KEY, code VARCHAR(64) UNIQUE NOT NULL, name TEXT NOT NULL, current_balance NUMERIC(12, 2) NOT NULL DEFAULT 0.00);
      CREATE TABLE warehouses (id VARCHAR(64) PRIMARY KEY, code VARCHAR(64) UNIQUE NOT NULL, name TEXT NOT NULL);
      CREATE TABLE cashboxes (id VARCHAR(64) PRIMARY KEY, name TEXT NOT NULL, current_balance NUMERIC(12, 2) NOT NULL DEFAULT 0.00);
      CREATE TABLE products (id VARCHAR(64) PRIMARY KEY, code VARCHAR(64) UNIQUE NOT NULL, name TEXT NOT NULL, category TEXT NOT NULL, base_unit TEXT NOT NULL, selling_price NUMERIC(14, 2) NOT NULL DEFAULT 0.00, stock_per_warehouse JSONB NOT NULL DEFAULT '{}'::jsonb);
    `);
    await srcPool.query(`INSERT INTO customers (id, code, name, current_balance) VALUES ('C-BK-1', 'CB1', 'عميل النسخة الاحتياطية', 6400.25)`);
    await srcPool.query(`INSERT INTO products (id, code, name, category, base_unit, selling_price, stock_per_warehouse) VALUES ('P-BK-1', 'PB1', 'صنف النسخة الاحتياطية', 'عام', 'كرتونة', 140.00, '{"WH-1": 30}'::jsonb)`);

    const backupRes = await autoBackupBeforeMigration({
      pool: srcPool,
      backupsDir: backupSandbox,
      reason: 'test_pre_migration',
      requireBackupsDir: true,
    });
    assert.equal(backupRes.ok, true);
    assert.equal(backupRes.skipped, false);
    assert.ok(fs.existsSync(backupRes.snapshotPath));
    const verified = verifyPostgreSqlBackupFile(backupRes.snapshotPath);
    assert.equal(verified.ok, true);
    assert.equal(verified.totalRows, 2);

    // Restore into a fresh upgraded target DB and verify restored data + idempotent migration
    const dstMem = newDb({ autoCreateForeignKeyIndices: true });
    const dstPool = new (dstMem.adapters.createPg().Pool)();
    const dstInit = await initializeSchema(dstPool);
    assert.equal(dstInit.success, true);

    const restoreRes = await restorePostgreSqlBackup({
      pool: dstPool,
      backupPath: backupRes.snapshotPath,
      mode: 'preserve_upsert',
    });
    assert.equal(restoreRes.ok, true);
    assert.equal(restoreRes.restoredRows, 2);

    const dstMigAfterRestore = await initializeSchema(dstPool);
    assert.equal(dstMigAfterRestore.success, true);

    const restCust = await dstPool.query(`SELECT current_balance FROM customers WHERE id = 'C-BK-1'`);
    const restProd = await dstPool.query(`SELECT selling_price, stock_per_warehouse FROM products WHERE id = 'P-BK-1'`);
    assert.equal(Number(restCust.rows[0]?.current_balance), 6400.25);
    assert.equal(Number(restProd.rows[0]?.selling_price), 140);
    assert.equal(Number(restProd.rows[0]?.stock_per_warehouse?.['WH-1']), 30);
    console.log('  [PASS] 4. Pre-migration backup, SHA-256 verification, restore parity, and post-restore migration verified');
  } finally {
    fs.rmSync(backupSandbox, { recursive: true, force: true });
  }
}

// 5. Simulated migration failure via runDatabaseMigrations & orchestrator + LTR UI token isolation check
{
  const failSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad-mig-fail-'));
  try {
    const diagMem = newDb({ autoCreateForeignKeyIndices: true });
    const diagPool = new (diagMem.adapters.createPg().Pool)();
    const origQuery = diagPool.query.bind(diagPool);
    diagPool.query = async (sqlText, params) => {
      if (typeof sqlText === 'string' && sqlText.includes('CREATE INDEX IF NOT EXISTS idx_products_brand ON products(brand_id)')) {
        const err = new Error('column "brand_id" does not exist');
        err.code = '42703';
        throw err;
      }
      return origQuery(sqlText, params);
    };

    const pdPaths = resolveProgramDataPaths({ programDataRoot: failSandbox });
    let capturedErr = null;
    try {
      await runDatabaseMigrations({
        paths: pdPaths,
        appRoot: process.cwd(),
        pool: diagPool,
        backupRunner: async () => ({ ok: true, skipped: true }),
      });
    } catch (err) {
      capturedErr = err;
    }
    assert.ok(capturedErr, 'runDatabaseMigrations must throw when a SQL migration fails');
    assert.equal(capturedErr.migrationStep, '01_base_schema_sql');
    assert.equal(capturedErr.failedTable, 'products');
    assert.equal(capturedErr.failedColumn, 'brand_id');

    const orchRes = await runSmartSetupOrchestration({
      installDir: path.join(failSandbox, 'InstallDir'),
      programDataRoot: path.join(failSandbox, 'PD'),
      skipWindowsCommands: true,
      handlers: {
        checkSystemRequirements: async () => ({ ok: true, isAdmin: true, freeMb: 10000 }),
        detectPostgreSQL: async () => ({ installed: true, version: '18.6', port: 5432 }),
        downloadPostgreSQLIfNeeded: async () => ({ skipped: true }),
        installPostgreSQLSilently: async () => ({ skipped: true, serviceName: 'postgresql-x64-18', port: 5432 }),
        provisionDatabaseAndRole: async () => ({ ok: true, preservedExisting: true, pgDatabase: 'awlad_selim', pgUser: 'awlad_selim_app' }),
        runDatabaseMigrations: async () => {
          throw capturedErr;
        },
      },
    });
    assert.equal(orchRes.ok, false);
    assert.equal(orchRes.failedStageId, 'db_migrate');
    assert.equal(orchRes.failedMigrationStep, '01_base_schema_sql');
    assert.equal(orchRes.state.failedTable, 'products');
    assert.equal(orchRes.state.failedColumn, 'brand_id');
    assert.equal(orchRes.state.stages.find((s) => s.id === 'finish')?.status, 'pending');

    const setupUiHtml = fs.readFileSync(path.join(process.cwd(), 'electron', 'smartSetup', 'setupUi.html'), 'utf8');
    assert.ok(setupUiHtml.includes('appendTextWithLtrTokens'), 'setupUi.html must isolate bracketed step IDs inside LTR <bdi>');
    assert.ok(setupUiHtml.includes("stepBdi.dir = 'ltr'"), 'setupUi.html must render failedMigrationStep in LTR <bdi>');
    console.log('  [PASS] 5. Migration failure propagation, installer stage blocking, and LTR <bdi> UI safety verified');
  } finally {
    fs.rmSync(failSandbox, { recursive: true, force: true });
  }
}

console.log('ALL SHARED POSTGRES SCHEMA MIGRATION TESTS PASSED (5/5)!');
