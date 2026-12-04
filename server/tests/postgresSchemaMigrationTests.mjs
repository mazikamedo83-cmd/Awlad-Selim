import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { newDb } from 'pg-mem';
import {
  initializeSchema,
  CORE_REQUIRED_TABLES,
  CORE_REQUIRED_COLUMNS,
} from '../db/postgres.js';

console.log('=== Shared PostgreSQL Schema & Migration Verification (Fresh + Idempotent + Upgrade) ===');

// 1. Fresh Install: creates all required tables, columns, and applied schema_migrations ledger
{
  const mem = newDb({ autoCreateForeignKeyIndices: true });
  const pool = new (mem.adapters.createPg().Pool)();

  const freshRes = await initializeSchema(pool);
  assert.equal(freshRes.success, true, `Fresh install failed: ${freshRes.error}`);
  assert.ok(freshRes.verifiedTableCount >= CORE_REQUIRED_TABLES.length);

  const migRes = await pool.query(`SELECT migration_name, status FROM schema_migrations`);
  assert.ok(migRes.rows.length >= 10);
  assert.equal(migRes.rows.every((r) => r.status === 'applied'), true);

  // Re-run idempotently
  const rerunRes = await initializeSchema(pool);
  assert.equal(rerunRes.success, true, `Idempotent re-run failed: ${rerunRes.error}`);
  console.log('  [PASS] 1. Fresh install & idempotent re-run verified across all required tables and ledger steps');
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
    .replace(/DO \$\$[\s\S]*?\$\$;/g, '');

  const upgMem = newDb({ autoCreateForeignKeyIndices: true });
  const upgPool = new (upgMem.adapters.createPg().Pool)();
  await upgPool.query(preV24Sql);

  await upgPool.query(
    `INSERT INTO customers (id, code, name, current_balance) VALUES ('CUST-MIG-1', 'CM1', 'عميل ما قبل الترقية', 4200.50)`
  );
  await upgPool.query(`INSERT INTO warehouses (id, code, name) VALUES ('WH-MIG-1', 'WM1', 'مخزن الترقية')`);
  await upgPool.query(`INSERT INTO cashboxes (id, name, current_balance) VALUES ('CB-MIG-1', 'خزينة الترقية', 5000.00)`);
  await upgPool.query(
    `INSERT INTO products (id, code, name, category, base_unit, selling_price) VALUES ('PRD-MIG-1', 'PM1', 'منتج قبل الترقية', 'مقرمشات', 'كرتونة', 90.00)`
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

  // Verify required columns and preserved records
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
  const preservedInv = await upgPool.query(`SELECT grand_total FROM invoices WHERE id = 'INV-MIG-1'`);
  assert.equal(Number(preservedInv.rows[0]?.grand_total), 900);

  // Verify Companies/Sections/Brands/Products relational CRUD + FK integrity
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

  const rerunAfterData = await initializeSchema(upgPool);
  assert.equal(rerunAfterData.success, true);
  console.log('  [PASS] 2. Pre-v24 upgrade (missing brand_id), data preservation, sections/brands FK & idempotent re-run verified');
}

// 3. Failed step tracking, exact table/column diagnostics, and safe recovery on retry
{
  const failMem = newDb({ autoCreateForeignKeyIndices: true });
  const failPool = new (failMem.adapters.createPg().Pool)();

  const failRes = await initializeSchema(failPool, {
    beforeStep: async (stepName) => {
      if (stepName === '09b_v24_brands_availability_notifications') {
        throw new Error('simulated v24 failure on products.brand_id');
      }
    },
  });
  assert.equal(failRes.success, false);
  assert.equal(failRes.failedMigrationStep, '09b_v24_brands_availability_notifications');

  const retryRes = await initializeSchema(failPool);
  assert.equal(retryRes.success, true, `Recovery retry failed: ${retryRes.error}`);
  const badSteps = await failPool.query(`SELECT migration_name FROM schema_migrations WHERE status <> 'applied'`);
  assert.equal(badSteps.rows.length, 0);
  console.log('  [PASS] 3. Migration failure tracking & safe clean retry verified');
}

console.log('ALL SHARED POSTGRES SCHEMA MIGRATION TESTS PASSED (3/3)!');
