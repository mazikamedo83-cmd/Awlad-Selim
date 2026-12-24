import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_sr_audit_fixes_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'tejarty_sr_audit_fixes_secret_2026';
for (const k of [
  'DATABASE_URL', 'PG_CONNECTION_STRING', 'PGHOST', 'PGPORT', 'PGUSER',
  'PGPASSWORD', 'PGDATABASE', 'DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME',
]) {
  delete process.env[k];
}

const { setInjectedPool, initializeSchema, getPool } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { errorMiddleware } = await import('../middleware/auth.js');
const { classifyAndLogSyncError } = await import('../db/stores/syncDispatchStore.js');
const { recordAuditLog } = await import('../db/stores/authStore.js');
const { deleteMarketingCollection } = await import('../db/stores/marketingStore.js');
const { createRepItemTransfer, updateRepItemTransferStatus } = await import('../db/stores/inventoryAdminStore.js');
const { readJsonDatabase, writeJsonDatabase } = await import('../db/jsonLedger.js');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(err);
  }
}

function createPgMemPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  const pgAdapter = db.adapters.createPg();
  const MemPool = pgAdapter.Pool;
  const memPool = new MemPool();
  const wrapQuery = (target) => async (sql, params) => {
    const normalized = typeof sql === 'string' ? sql.trim().toUpperCase().replace(/;+$/, '') : '';
    if (normalized === 'SELECT PG_ADVISORY_LOCK(739104218)') return { rows: [{ pg_advisory_lock: '' }], rowCount: 1 };
    if (normalized === 'SELECT PG_ADVISORY_UNLOCK(739104218)') return { rows: [{ pg_advisory_unlock: true }], rowCount: 1 };
    if (normalized === 'SELECT PG_IS_IN_RECOVERY() AS IN_RECOVERY') return { rows: [{ in_recovery: false }], rowCount: 1 };
    if (normalized.startsWith('SET LOCAL ')) return { rows: [], rowCount: 0 };
    return target.query(sql, params);
  };
  const origConnect = memPool.connect.bind(memPool);
  return {
    query: wrapQuery(memPool),
    connect: async () => {
      const client = await origConnect();
      const origQuery = client.query.bind(client);
      const wrapped = wrapQuery({ query: origQuery });
      client.query = (sql, params) => wrapped(sql, params);
      return client;
    },
    end: () => memPool.end(),
  };
}

console.log('=== Send/Receive/Transfer Forensic Audit Fixes Tests ===');

await test('classifyAndLogSyncError classifies 42703 as SCHEMA_MISMATCH and 25P02 as TX_ABORTED with sanitized metadata', async () => {
  const logs = [];
  const origErr = console.error;
  console.error = (...args) => logs.push(args);
  try {
    const schemaErr = Object.assign(new Error('column "foo" does not exist postgres://admin:SUPERSECRET@db:5432/app'), {
      code: '42703',
      schema: 'public',
      table: 'rep_item_transfers',
      column: 'foo',
      hint: 'Perhaps you meant bar',
      routine: 'errorMissingColumn',
    });
    const out1 = classifyAndLogSyncError({
      err: schemaErr,
      route: '/api/sync/send',
      stage: 'insert_batch',
      user: { id: 'u1', role: 'admin' },
      recordId: 'BAT-1',
    });
    assert.equal(out1.code, 'SCHEMA_MISMATCH');
    assert.ok(out1.errorRef && out1.errorRef.startsWith('ERR-'));
    assert.equal(out1.error.includes('SUPERSECRET'), false);

    const txErr = Object.assign(new Error('current transaction is aborted, commands ignored'), {
      code: '25P02',
      routine: 'exec_simple_query',
    });
    const out2 = classifyAndLogSyncError({
      err: txErr,
      route: '/api/sync/receive-confirm',
      stage: 'confirm',
      user: { id: 'u1', role: 'admin' },
    });
    assert.equal(out2.code, 'TX_ABORTED');
    assert.ok(out2.errorRef && out2.errorRef.startsWith('ERR-'));

    const logged1 = logs.find((l) => l[0] === '[Sync Operation Error]:' && l[1]?.code === '42703')?.[1];
    assert.ok(logged1);
    assert.equal(logged1.errorCategory, 'SCHEMA_MISMATCH');
    assert.equal(logged1.table, 'rep_item_transfers');
    assert.equal(logged1.column, 'foo');
    assert.equal(logged1.schema, 'public');
    assert.equal(logged1.routine, 'errorMissingColumn');
    assert.equal(String(logged1.message).includes('SUPERSECRET'), false);

    const logged2 = logs.find((l) => l[0] === '[Sync Operation Error]:' && l[1]?.code === '25P02')?.[1];
    assert.ok(logged2);
    assert.equal(logged2.errorCategory, 'TX_ABORTED');
  } finally {
    console.error = origErr;
  }
});

await test('errorMiddleware logs sanitized PG schema/table/column/hint/routine and never leaks secrets to client', async () => {
  const logs = [];
  const origErr = console.error;
  console.error = (...args) => logs.push(args);
  try {
    let statusCode = null;
    let body = null;
    const req = {
      method: 'POST',
      originalUrl: '/api/orders/ORD-MX3S3CPH-FA4351/stage',
      baseUrl: '/api/orders',
      path: '/ORD-MX3S3CPH-FA4351/stage',
      params: { id: 'ORD-MX3S3CPH-FA4351' },
      body: { stage: 'delivered' },
      auth: { user: { id: 'u-admin', role: 'admin' } },
    };
    const res = {
      headersSent: false,
      status(code) { statusCode = code; return this; },
      json(payload) { body = payload; return this; },
    };
    const err = Object.assign(new Error('column "missing_col" does not exist password=TOPSECRET'), {
      code: '42703',
      schema: 'public',
      table: 'customer_item_orders',
      column: 'missing_col',
      hint: 'Check migration',
      routine: 'transformColumnRef',
      detail: 'secret value password=TOPSECRET',
    });
    errorMiddleware(err, req, res, () => {});
    assert.equal(statusCode, 500);
    assert.equal(body.code, 'INTERNAL_ERROR');
    assert.ok(body.errorRef && body.errorRef.startsWith('ERR-'));
    assert.equal(body.error, 'حدث خطأ داخلي في الخادم');
    assert.equal(JSON.stringify(body).includes('TOPSECRET'), false);
    assert.equal(JSON.stringify(body).includes('missing_col'), false);

    const logged = logs[0]?.[1];
    assert.ok(logged);
    assert.equal(logged.errorCategory, 'SCHEMA_MISMATCH');
    assert.equal(logged.table, 'customer_item_orders');
    assert.equal(logged.column, 'missing_col');
    assert.equal(logged.schema, 'public');
    assert.equal(logged.routine, 'transformColumnRef');
    assert.equal(String(logged.message).includes('TOPSECRET'), false);
    assert.equal(String(logged.detail || '').includes('TOPSECRET'), false);
  } finally {
    console.error = origErr;
  }
});

await test('JSON mode blocks skipping executed -> received on rep_item_transfers transferMode="transfer"', async () => {
  setInjectedPool(null);
  resetPgModeCache();
  const db = await readJsonDatabase();
  db.warehouses = [
    { id: 'wh-src', name: 'المخزن الرئيسي', code: 'MAIN', isDefault: true, isActive: true, type: 'main' },
    { id: 'wh-van', name: 'مخزن سيارة المندوب', code: 'VAN-1', isDefault: false, isActive: true, type: 'van', representativeId: 'rep-1' },
  ];
  db.representatives = [
    { id: 'rep-1', name: 'مندوب تجريبي', warehouseId: 'wh-van', isActive: true, phone: '01000000001' },
  ];
  db.products = [
    {
      id: 'prod-1',
      name: 'صنف تجريبي',
      code: 'SKU-1',
      baseUnit: 'قطعة',
      purchasePrice: 50,
      salePrice: 100,
      stockPerWarehouse: { 'wh-src': 20, 'wh-van': 0 },
      isActive: true,
    },
  ];
  db.repItemTransfers = [];
  await writeJsonDatabase(db);

  const adminActor = { id: 'admin-1', name: 'المدير', role: 'admin', permissions: { canManageTransfers: true } };
  const created = await createRepItemTransfer(
    {
      representativeId: 'rep-1',
      transferMode: 'transfer',
      sourceWarehouseId: 'wh-src',
      targetWarehouseId: 'wh-van',
      items: [{ productId: 'prod-1', unit: 'قطعة', requestedQty: 5 }],
      notes: 'تحويل تجريبي',
    },
    adminActor
  );
  assert.equal(created.status, 'pending');

  await assert.rejects(
    () => updateRepItemTransferStatus(created.id, { status: 'received', notes: 'محاولة تخطي التنفيذ' }, adminActor),
    (err) => err?.status === 409 && err?.code === 'TRANSFER_NOT_EXECUTED_YET'
  );

  // Stock must remain completely untouched after blocked stage skip
  const afterBlocked = await readJsonDatabase();
  const prodAfterBlocked = afterBlocked.products.find((p) => p.id === 'prod-1');
  assert.equal(prodAfterBlocked.stockPerWarehouse['wh-src'], 20);
  assert.equal(prodAfterBlocked.stockPerWarehouse['wh-van'], 0);

  // Proper two-stage execution -> manual receive succeeds with exact math
  const executed = await updateRepItemTransferStatus(created.id, { status: 'executed', notes: 'تنفيذ الصرف' }, adminActor);
  assert.equal(executed.status, 'executed');
  const afterExec = await readJsonDatabase();
  const prodAfterExec = afterExec.products.find((p) => p.id === 'prod-1');
  const trAfterExec = afterExec.repItemTransfers.find((r) => r.id === created.id);
  assert.equal(prodAfterExec.stockPerWarehouse['wh-src'], 15, 'Source must deduct 5 on execute');
  assert.equal(prodAfterExec.stockPerWarehouse['wh-van'], 0, 'Van must remain 0 before manual receipt');
  assert.ok(trAfterExec.dispatchedBy && trAfterExec.dispatchedAt, 'JSON execute must set dispatchedBy/dispatchedAt');

  const received = await updateRepItemTransferStatus(
    created.id,
    {
      status: 'received',
      notes: 'استلام يدوي',
      receivedItems: [{ productId: 'prod-1', unit: 'قطعة', actualQty: 5 }],
    },
    adminActor
  );
  assert.equal(received.status, 'received');
  const afterRecv = await readJsonDatabase();
  const prodAfterRecv = afterRecv.products.find((p) => p.id === 'prod-1');
  assert.equal(prodAfterRecv.stockPerWarehouse['wh-src'], 15);
  assert.equal(prodAfterRecv.stockPerWarehouse['wh-van'], 5, 'Van must receive 5 only after manual receipt');
  const jsonMvs = afterRecv.stockMovements.filter((m) => m.referenceId === created.id);
  assert.equal(jsonMvs.length, 2, 'Standard transfer must record strictly 2 stock movements (out + in)');
});

await test('PG mode: transferMode="transfer" blocks stage-skip, acting_role >32 chars is clamped, and deleteMarketingCollection avoids 25P02 fallback', async () => {
  const pool = createPgMemPool();
  setInjectedPool(pool);
  resetPgModeCache();
  await initializeSchema();

  const p = getPool();
  const now = new Date().toISOString();

  await p.query(
    `INSERT INTO warehouses (id, name, code, is_default, status, created_at)
     VALUES ($1,$2,$3,true,'active',$4), ($5,$6,$7,false,'active',$4)`,
    ['wh-src-pg', 'المخزن الرئيسي PG', 'MAINPG', now, 'wh-van-pg', 'سيارة مندوب PG', 'VANPG']
  );
  await p.query(
    `INSERT INTO representatives (id, name, phone, warehouse_id, status, created_at)
     VALUES ($1,$2,$3,$4,'active',$5)`,
    ['rep-pg-1', 'مندوب PG', '01011112222', 'wh-van-pg', now]
  );
  await p.query(
    `INSERT INTO products (id, name, code, category, base_unit, purchase_price, selling_price, stock_per_warehouse, status, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'active',$9,$9)`,
    ['prod-pg-1', 'صنف PG', 'PG-SKU-1', 'عام', 'قطعة', 40, 80, JSON.stringify({ 'wh-src-pg': 15, 'wh-van-pg': 0 }), now]
  );

  const longRole = 'super_custom_enterprise_operations_manager_role_exceeding_32_chars';
  const adminActor = { id: 'admin-pg', name: 'أدمن PG', role: 'admin', permissions: { canManageTransfers: true } };

  // 1) acting_role > 32 chars in recordAuditLog succeeds and stores <= 32 chars
  await recordAuditLog({
    userId: 'admin-pg',
    userName: 'أدمن PG',
    actingRole: longRole,
    action: 'اختبار طول الدور',
    module: 'اختبار',
    recordId: 'TEST-ROLE-1',
  });
  const auditRes = await p.query(`SELECT acting_role FROM audit_logs WHERE record_id = $1 LIMIT 1`, ['TEST-ROLE-1']);
  assert.ok(auditRes.rows[0]?.acting_role);
  assert.ok(auditRes.rows[0].acting_role.length <= 32);

  // 2) rep_item_transfers transferMode='transfer' blocks pending -> received
  const created = await createRepItemTransfer(
    {
      representativeId: 'rep-pg-1',
      transferMode: 'transfer',
      sourceWarehouseId: 'wh-src-pg',
      targetWarehouseId: 'wh-van-pg',
      items: [{ productId: 'prod-pg-1', unit: 'قطعة', requestedQty: 4 }],
      notes: 'تحويل PG',
    },
    adminActor
  );
  assert.equal(created.status, 'pending');

  await assert.rejects(
    () => updateRepItemTransferStatus(created.id, { status: 'received', notes: 'محاولة تخطي PG' }, adminActor),
    (err) => err?.status === 409 && err?.code === 'TRANSFER_NOT_EXECUTED_YET'
  );

  // Confirm execution succeeds with $1::text CASE WHEN cast and sets dispatched_by/dispatched_at without crediting van
  const execRes = await updateRepItemTransferStatus(created.id, { status: 'executed', notes: 'صرف PG' }, adminActor);
  assert.equal(execRes.status, 'executed');
  const pgTrExec = (await p.query(`SELECT dispatched_by, dispatched_at FROM rep_item_transfers WHERE id = $1`, [created.id])).rows[0];
  assert.ok(pgTrExec?.dispatched_by && pgTrExec?.dispatched_at, 'PG execute must populate dispatched_by/dispatched_at for transfer mode');
  const pgProdExec = (await p.query(`SELECT stock_per_warehouse FROM products WHERE id = 'prod-pg-1'`)).rows[0];
  const pgStockExec = typeof pgProdExec.stock_per_warehouse === 'string' ? JSON.parse(pgProdExec.stock_per_warehouse) : pgProdExec.stock_per_warehouse;
  assert.equal(Number(pgStockExec['wh-src-pg']), 11, 'PG source must deduct 4 on execute');
  assert.equal(Number(pgStockExec['wh-van-pg']), 0, 'PG van must remain 0 before manual receipt');

  const rcvRes = await updateRepItemTransferStatus(
    created.id,
    {
      status: 'received',
      notes: 'استلام يدوي PG',
      receivedItems: [{ productId: 'prod-pg-1', unit: 'قطعة', actualQty: 4 }],
    },
    adminActor
  );
  assert.equal(rcvRes.status, 'received');
  const pgProdRecv = (await p.query(`SELECT stock_per_warehouse FROM products WHERE id = 'prod-pg-1'`)).rows[0];
  const pgStockRecv = typeof pgProdRecv.stock_per_warehouse === 'string' ? JSON.parse(pgProdRecv.stock_per_warehouse) : pgProdRecv.stock_per_warehouse;
  assert.equal(Number(pgStockRecv['wh-van-pg']), 4, 'PG van must receive 4 only after manual receipt');
  const pgMvCnt = Number((await p.query(`SELECT COUNT(*)::int AS cnt FROM stock_movements WHERE related_doc_id = $1`, [created.id])).rows[0].cnt);
  assert.equal(pgMvCnt, 2, 'PG standard transfer must record strictly 2 stock movements (out + in)');

  // 3) deleteMarketingCollection deletes linked banners via buildPgInPredicate (zero ANY($1::text[]) .catch())
  await p.query(
    `INSERT INTO marketing_collections (id, name, slug, is_active, created_at, updated_at)
     VALUES ($1,$2,$3,true,$4,$4)`,
    ['col-del-1', 'قسم للحذف', 'col-del-1', now]
  );
  await p.query(
    `INSERT INTO marketing_banners (id, title, target_type, target_id, is_active, created_at, updated_at)
     VALUES ($1,$2,'collection',$3,true,$4,$4)`,
    ['ban-del-1', 'بنر مرتبط', 'col-del-1', now]
  );
  await deleteMarketingCollection('col-del-1', { force: true });
  const banAfter = await p.query(`SELECT COUNT(*)::int AS cnt FROM marketing_banners WHERE id = $1`, ['ban-del-1']);
  assert.equal(Number(banAfter.rows[0]?.cnt || 0), 0);

  await pool.end();
  setInjectedPool(null);
});

try {
  fs.rmSync(tempDataDir, { recursive: true, force: true });
} catch {}

console.log(`Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
