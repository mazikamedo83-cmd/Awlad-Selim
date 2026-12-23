import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const hasPgEnv = Boolean(
  (process.env.DATABASE_URL || process.env.PG_CONNECTION_STRING || process.env.PGHOST || process.env.DB_HOST || '').trim()
);
const isStrictPgRequired = process.env.AWLAD_REQUIRE_POSTGRES === 'true';

if (!hasPgEnv) {
  if (isStrictPgRequired) {
    console.error('[FAIL] AWLAD_REQUIRE_POSTGRES=true but DATABASE_URL / PGHOST is missing.');
    process.exit(1);
  }
  console.log('[SKIP] postgresRealIntegrationTests.mjs skipped (no local PostgreSQL 16/18 connection env configured; pg-mem/JSON Ledger do NOT substitute for live PostgreSQL).');
  process.exit(0);
}

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad_real_pg16_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.AWLAD_REQUIRE_POSTGRES = 'true';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'real_pg16_integration_jwt_secret_key_awlad_selim_2026';
process.env.BOOTSTRAP_ADMIN_SECRET = process.env.BOOTSTRAP_ADMIN_SECRET || 'RealPg16BootstrapSecret!2026';

const {
  initializeSchema,
  getPool,
  closePostgresPool,
  isStrictPostgresMode,
  setInjectedPool,
} = await import('../db/postgres.js');
const {
  autoBackupBeforeMigration,
  verifyPostgreSqlBackupFile,
  restorePostgreSqlBackup,
} = await import('../db/pgBackup.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { createApiApp } = await import('../app.js');
const { loadFullReportDataset } = await import('../db/stores/reportsStore.js');
const { resetAllRateLimitsForTests } = await import('../middleware/auth.js');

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
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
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

console.log('\n=== AWLAD SELIM Real PostgreSQL 16/18 Integration & Transactional Integrity Suite ===');

let server = null;
try {
  assert.equal(isStrictPostgresMode(), true, 'Strict PG mode must be active');
  setInjectedPool(null);
  resetPgModeCache();
  resetAllRateLimitsForTests();

  await test('1. Idempotent PostgreSQL 16 schema initialization & partial unique/composite index verification', async () => {
    const init1 = await initializeSchema();
    assert.equal(init1.success, true, init1.error || 'First initializeSchema failed');
    const init2 = await initializeSchema();
    assert.equal(init2.success, true, init2.error || 'Second initializeSchema failed (idempotency violation)');

    const pool = getPool();
    assert.ok(pool, 'Real PG pool must be initialized');
    const verRes = await pool.query(`SELECT version() AS ver`);
    console.log(`  [INFO] Connected PostgreSQL version: ${verRes.rows[0]?.ver || 'unknown'}`);

    const tablesRes = await pool.query(`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public'
    `);
    const tableNames = new Set(tablesRes.rows.map((r) => r.tablename));
    for (const requiredTable of [
      'users',
      'warehouses',
      'products',
      'customers',
      'suppliers',
      'invoices',
      'invoice_returns',
      'cashboxes',
      'financial_transactions',
      'representatives',
      'customer_item_orders',
      'rep_custody_operations',
      'sync_dispatch_batches',
      'identities',
      'identity_roles',
      'audit_logs',
      'idempotency_keys',
    ]) {
      assert.ok(tableNames.has(requiredTable), `Missing PG table: ${requiredTable}`);
    }

    for (const retiredTable of ['advances_deductions', 'attendance', 'payrolls']) {
      assert.equal(tableNames.has(retiredTable), false, `Retired HR table must not exist on PG 16: ${retiredTable}`);
    }
    assert.ok(tableNames.has('employees'), 'employees table must be preserved');
    assert.ok(tableNames.has('order_advance_payments'), 'customer order_advance_payments must be preserved');

    const empColsRes = await pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'employees'`
    );
    const empCols = new Set(empColsRes.rows.map((r) => r.column_name));
    assert.equal(empCols.has('basic_salary'), false, 'employees.basic_salary must not exist on PG 16');
    assert.equal(empCols.has('user_id'), true, 'employees.user_id 1:1 link column must be preserved');

    const idxRes = await pool.query(`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = 'public'
    `);
    const idxNames = new Set(idxRes.rows.map((r) => r.indexname));
    for (const expectedIdx of [
      'idx_invoices_wh_date',
      'idx_invoices_date_type',
      'idx_invoices_cashbox_date',
      'idx_invoices_number',
      'idx_invoice_returns_party_date',
      'idx_fin_tx_cashbox_date',
      'idx_stock_movements_prod_date',
      'idx_rep_custody_ops_date_prod',
      'idx_users_role_norm_phone',
      'idx_users_role_norm_phone_unique',
      'idx_users_employee_id_unique',
      'idx_employees_user_id_unique',
      'idx_customers_norm_phone',
      'idx_reps_norm_phone',
      'idx_sync_dispatch_sender',
      'idx_sync_dispatch_status',
    ]) {
      assert.ok(idxNames.has(expectedIdx), `Missing expected PG index: ${expectedIdx}`);
    }

    const fkRes = await pool.query(`
      SELECT constraint_name FROM information_schema.table_constraints
      WHERE constraint_type = 'FOREIGN KEY' AND constraint_schema = 'public'
    `);
    const fkNames = new Set(fkRes.rows.map((r) => r.constraint_name));
    assert.ok(fkNames.has('fk_users_employee_id'), 'Missing fk_users_employee_id');
    assert.ok(fkNames.has('fk_employees_user_id'), 'Missing fk_employees_user_id');
  });

  const app = createApiApp();
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  let adminToken = '';
  let adminUserId = '';
  let adminUser = null;
  let repToken = '';
  let repId = '';
  let repVanWhId = '';
  let mainWhId = '';
  let cbMainId = '';
  let supplierId = '';
  let customerId = '';
  let productId = '';

  await test('2. Concurrent bootstrap-admin & concurrent duplicate registration enforce real PG uniqueness', async () => {
    const [b1, b2] = await Promise.all([
      req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
        body: {
          fullName: 'مدير PG الفعلي',
          username: 'pg_real_admin_1',
          password: 'PgAdminPassword!2026',
          phone: '01090000001',
          bootstrapSecret: process.env.BOOTSTRAP_ADMIN_SECRET,
        },
      }),
      req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
        body: {
          fullName: 'مدير PG الفعلي 2',
          username: 'pg_real_admin_2',
          password: 'PgAdminPassword!2026',
          phone: '01090000002',
          bootstrapSecret: process.env.BOOTSTRAP_ADMIN_SECRET,
        },
      }),
    ]);

    const winners = [b1, b2].filter((r) => r.status === 201);
    const losers = [b1, b2].filter((r) => r.status !== 201);
    assert.equal(winners.length, 1, 'Exactly 1 concurrent bootstrap-admin must succeed');
    assert.equal(losers.length, 1, 'Second concurrent bootstrap-admin must be blocked');
    adminUser = winners[0].json.user;
    adminUserId = adminUser.id;

    const loginAdmin = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: adminUser.username, password: 'PgAdminPassword!2026' },
    });
    assert.equal(loginAdmin.status, 200, 'Admin login after bootstrap must succeed');
    adminToken = loginAdmin.json.accessToken;
    assert.ok(adminToken, 'Admin accessToken must be present after login');

    // Concurrent customer registration with identical normalized phone -> max 1 succeeds
    const [reg1, reg2] = await Promise.all([
      req(baseUrl, 'POST', '/api/auth/register', {
        body: {
          role: 'customer',
          fullName: 'عميل سباق 1',
          username: 'pg_race_cust_1',
          phone: '+201055511122',
          password: 'PgCustPassword!2026',
        },
      }),
      req(baseUrl, 'POST', '/api/auth/register', {
        body: {
          role: 'customer',
          fullName: 'عميل سباق 2',
          username: 'pg_race_cust_2',
          phone: '01055511122',
          password: 'PgCustPassword!2026',
        },
      }),
    ]);
    assert.equal([reg1, reg2].filter((r) => r.status === 201).length, 1, 'Only 1 concurrent normalized-phone registration can succeed');
    assert.equal([reg1, reg2].filter((r) => r.status >= 400).length, 1);

    // Representative registration
    const repReg = await req(baseUrl, 'POST', '/api/auth/register', {
      body: {
        role: 'representative',
        fullName: 'مندوب PG الفعلي',
        username: 'pg_rep_1',
        phone: '01080000008',
        password: 'PgRepPassword!2026',
        area: 'مدينة نصر',
      },
    });
    assert.equal(repReg.status, 201);
    repToken = repReg.json.accessToken;
    repId = repReg.json.representativeProfile.id;
    repVanWhId = repReg.json.representativeProfile.warehouseId;
  });

  await test('3. Transactional purchase, sales, payment, return & custody operations preserve real PG ledger & balance_after', async () => {
    const whRes = await req(baseUrl, 'POST', '/api/inventory/warehouses', {
      token: adminToken,
      body: { name: 'المخزن الرئيسي PG', code: 'PG-MAIN', isDefault: true },
    });
    assert.equal(whRes.status, 201);
    mainWhId = whRes.json.warehouse.id;

    const cbRes = await req(baseUrl, 'POST', '/api/admin/cashboxes', {
      token: adminToken,
      body: { name: 'الخزينة الرئيسية PG', type: 'cash', openingBalance: 10000, isDefault: true },
    });
    assert.equal(cbRes.status, 201);
    cbMainId = cbRes.json.cashbox.id;

    const supRes = await req(baseUrl, 'POST', '/api/admin/suppliers', {
      token: adminToken,
      body: { name: 'مورد الدلتا المصري', phone: '01155556666', openingBalance: 0 },
    });
    assert.equal(supRes.status, 201);
    supplierId = supRes.json.supplier.id;

    const custRes = await req(baseUrl, 'POST', '/api/customers', {
      token: adminToken,
      body: { name: 'متجر السلام', phone: '01244445555', openingBalance: 100 },
    });
    assert.equal(custRes.status, 201);
    customerId = custRes.json.customer.id;

    const prodRes = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        name: 'مكرونة قلم مصري 400 جم',
        code: 'EGY-PENNE-400',
        category: 'مكرونات مصرية',
        baseUnit: 'كيس',
        purchasePrice: 10,
        sellingPrice: 15,
        stockPerWarehouse: { [mainWhId]: 100, [repVanWhId]: 40 },
      },
    });
    assert.equal(prodRes.status, 201);
    productId = prodRes.json.product.id;

    // Purchase send + receive
    const purRes = await req(baseUrl, 'POST', '/api/invoices/purchase', {
      token: adminToken,
      body: {
        supplierId,
        warehouseId: mainWhId,
        cashboxId: cbMainId,
        paymentType: 'cash',
        paidAmount: 200,
        status: 'draft',
        items: [{ productId, unit: 'كيس', quantity: 20, unitPrice: 10 }],
      },
    });
    assert.equal(purRes.status, 201);
    assert.equal(
      (await req(baseUrl, 'POST', `/api/invoices/purchase/${purRes.json.invoice.id}/send`, { token: adminToken, body: {} })).status,
      200
    );
    assert.equal(
      (await req(baseUrl, 'POST', `/api/invoices/purchase/${purRes.json.invoice.id}/receive`, {
        token: adminToken,
        body: { warehouseId: mainWhId, cashboxId: cbMainId, confirmNow: true },
      })).status,
      200
    );

    // Cashbox now 10000 - 200 = 9800; mainWh stock = 120
    const saleRes = await req(baseUrl, 'POST', '/api/invoices/sales', {
      token: adminToken,
      body: {
        customerId,
        warehouseId: mainWhId,
        cashboxId: cbMainId,
        paymentType: 'partial',
        paidAmount: 150,
        status: 'confirmed',
        items: [{ productId, unit: 'كيس', quantity: 20, unitPrice: 15 }],
      },
    });
    assert.equal(saleRes.status, 201);
    const saleId = saleRes.json.invoice.id;

    // Customer payment +50
    const payRes = await req(baseUrl, 'POST', `/api/invoices/${saleId}/payments`, {
      token: adminToken,
      body: { amount: 50, cashboxId: cbMainId, paymentMethod: 'cash', date: '2026-11-24' },
    });
    assert.equal(payRes.status, 200);

    // Return 2 items to balance (30 refund)
    const retRes = await req(baseUrl, 'POST', '/api/invoices/returns', {
      token: adminToken,
      body: {
        originalInvoiceId: saleId,
        type: 'sales_return',
        refundType: 'balance',
        warehouseId: mainWhId,
        items: [{ productId, unit: 'كيس', quantity: 2, unitPrice: 15 }],
      },
    });
    assert.equal(retRes.status, 201);

    const boot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    const cb = boot.cashboxes.find((c) => c.id === cbMainId);
    const cust = boot.customers.find((c) => c.id === customerId);
    const prod = boot.products.find((p) => p.id === productId);

    assert.equal(Number(cb.currentBalance), 10000); // 10000 - 200 + 150 + 50
    assert.equal(Number(cust.currentBalance), 170); // 100 + 300 - 150 - 50 - 30
    assert.equal(Number(prod.stockPerWarehouse[mainWhId]), 102); // 100 + 20 - 20 + 2

    for (const tx of boot.financialTransactions) {
      assert.equal(typeof tx.balanceAfter, 'number', `PG tx ${tx.id} must expose numeric balanceAfter`);
    }

    const ds = await loadFullReportDataset(adminUser, { dateFrom: '2026-01-01', dateTo: '2026-12-31' });
    assert.ok(ds.invoices.length >= 2);
  });

  await test('4. REFRESH sync_dispatch_batches works atomically on real PG 16 (chained local IDs, idempotency, zero double-posting)', async () => {
    const batchUuid = `PG-BATCH-${Date.now()}`;
    const sendRes = await req(baseUrl, 'POST', '/api/sync/dispatches', {
      token: repToken,
      body: {
        clientBatchUuid: batchUuid,
        idempotencyKey: batchUuid,
        recipientUserId: adminUserId,
        notes: 'دفعة PG16 الحقيقية',
        operations: [
          {
            operationId: `PG-OP-CUS-${Date.now()}`,
            operationType: 'create_customer',
            entityType: 'customer',
            localId: 'CUS-LOC-PG1',
            summaryAr: 'عميل جديد على PG',
            payload: { localId: 'CUS-LOC-PG1', name: 'متجر الوفاء', shopName: 'الوفاء ماركت', phone: '01177778888' },
          },
          {
            operationId: `PG-OP-INV-${Date.now()}`,
            operationType: 'create_sales_invoice',
            entityType: 'invoice',
            localId: 'INV-LOC-PG1',
            summaryAr: 'فاتورة بيع على PG',
            payload: {
              localId: 'INV-LOC-PG1',
              customerId: 'CUS-LOC-PG1',
              warehouseId: repVanWhId,
              representativeId: repId,
              date: '2026-11-24',
              paymentType: 'partial',
              paidAmount: 30,
              discountTotal: 0,
              items: [{ productId, unit: 'كيس', unitFactor: 1, quantity: 4, unitPrice: 15, discount: 0 }],
            },
          },
          {
            operationId: `PG-OP-PAY-${Date.now()}`,
            operationType: 'record_customer_payment',
            entityType: 'financial',
            summaryAr: 'تحصيل 15 ج.م',
            payload: {
              customerId: 'CUS-LOC-PG1',
              invoiceId: 'INV-LOC-PG1',
              amount: 15,
              paymentMethod: 'cash',
              date: '2026-11-24',
            },
          },
        ],
      },
    });
    assert.equal(sendRes.status, 201);
    const batchId = sendRes.json.batch.id;
    assert.match(sendRes.json.batch.batchNumber, /^DSP-\d{4}-\d{4}$/);

    // Duplicate submission must deduplicate cleanly
    const dupRes = await req(baseUrl, 'POST', '/api/sync/dispatches', {
      token: repToken,
      body: {
        clientBatchUuid: batchUuid,
        idempotencyKey: batchUuid,
        recipientUserId: adminUserId,
        operations: sendRes.json.batch.operationsSnapshot,
      },
    });
    assert.equal(dupRes.status, 200);
    assert.equal(dupRes.json.deduplicated, true);

    const beforeBoot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    const beforeCb = Number(beforeBoot.cashboxes.find((c) => c.id === cbMainId).currentBalance);

    const confRes = await req(baseUrl, 'POST', `/api/sync/dispatches/${batchId}/confirm-receipt`, {
      token: adminToken,
      body: { receiptNotes: 'تمت مراجعة الدفعة على PG16' },
    });
    assert.equal(confRes.status, 200);
    assert.equal(confRes.json.batch.receiptStatus, 'تم الاستلام');

    const afterBoot = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    const afterCb = Number(afterBoot.cashboxes.find((c) => c.id === cbMainId).currentBalance);
    assert.equal(afterCb, beforeCb, 'confirm-receipt on PG16 must not double-post cashbox');

    const newCust = afterBoot.customers.find((c) => c.name === 'متجر الوفاء');
    assert.ok(newCust, 'Chained customer must persist on PG16');
    assert.equal(Number(newCust.currentBalance), 15); // 60 - 30 - 15
  });

  await test('5. Real PostgreSQL 16 enforces 1:1 Employee-User unique/FK constraints and clean null unlink/re-link', async () => {
    const e1 = await req(baseUrl, 'POST', '/api/admin/employees', {
      token: adminToken,
      body: { code: 'PG-EMP-1', name: 'موظف PG1', phone: '01066660001', jobTitle: 'محاسب' },
    });
    assert.equal(e1.status, 201);
    const e2 = await req(baseUrl, 'POST', '/api/admin/employees', {
      token: adminToken,
      body: { code: 'PG-EMP-2', name: 'موظف PG2', phone: '01066660002', jobTitle: 'بائع' },
    });
    assert.equal(e2.status, 201);

    const u1 = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        fullName: 'مستخدم PG1',
        username: 'pg_1to1_u1',
        password: 'PgUserPass!2026',
        role: 'sales',
        linkedEmployeeId: e1.json.employee.id,
      },
    });
    assert.equal(u1.status, 201);

    const dupU = await req(baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        fullName: 'مستخدم مكرر',
        username: 'pg_1to1_dup',
        password: 'PgUserPass!2026',
        role: 'sales',
        linkedEmployeeId: e1.json.employee.id,
      },
    });
    assert.equal(dupU.status, 409);

    const unlinkU = await req(baseUrl, 'PUT', `/api/admin/users/${u1.json.user.id}`, {
      token: adminToken,
      body: { linkedEmployeeId: null },
    });
    assert.equal(unlinkU.status, 200);
    assert.ok(!unlinkU.json.user.employeeId);

    const relinkU = await req(baseUrl, 'PUT', `/api/admin/users/${u1.json.user.id}`, {
      token: adminToken,
      body: { linkedEmployeeId: e2.json.employee.id },
    });
    assert.equal(relinkU.status, 200);
    assert.equal(relinkU.json.user.employeeId, e2.json.employee.id);
  });

  await test('6. Closed/unreachable PostgreSQL in strict mode returns 503 DATABASE_UNAVAILABLE without JSON fallback', async () => {
    await closePostgresPool();
    setInjectedPool({
      async query() {
        throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' });
      },
      async connect() {
        throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' });
      },
    });
    resetPgModeCache();
    const failRes = await req(baseUrl, 'GET', '/api/auth/status');
    assert.equal(failRes.status, 503);
    assert.equal(failRes.json?.code, 'DATABASE_UNAVAILABLE');
  });

  await test('7. Real PostgreSQL 16 v14 legacy Employee<->User migration preserves data, logs conflicts, backfills 1:1 pairs, and runs idempotently', async () => {
    setInjectedPool(null);
    resetPgModeCache();
    const { Pool } = (await import('pg')).default;
    const baseCfgUrl = new URL(process.env.DATABASE_URL || process.env.PG_CONNECTION_STRING);
    const legacyDbName = `awlad_v14_legacy_${Date.now()}`;
    const adminPg = new Pool({ connectionString: baseCfgUrl.toString() });

    let legacyPool = null;
    try {
      await adminPg.query(`CREATE DATABASE "${legacyDbName}"`);
      const legacyUrl = new URL(baseCfgUrl.toString());
      legacyUrl.pathname = `/${legacyDbName}`;
      legacyPool = new Pool({ connectionString: legacyUrl.toString() });

      // Initialize full schema first, then drop v14 indexes/FKs to simulate pre-v14 legacy tables
      const preInit = await initializeSchema(legacyPool);
      assert.equal(preInit.success, true);

      await legacyPool.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS fk_users_employee_id`);
      await legacyPool.query(`ALTER TABLE employees DROP CONSTRAINT IF EXISTS fk_employees_user_id`);
      await legacyPool.query(`DROP INDEX IF EXISTS idx_users_employee_id_unique`);
      await legacyPool.query(`DROP INDEX IF EXISTS idx_employees_user_id_unique`);

      // Seed unambiguous 1:1 asymmetric legacy pairs + duplicate/orphan/empty-string legacy rows
      await legacyPool.query(
        `INSERT INTO employees (id, code, full_name, job_title, hire_date, user_id) VALUES
         ('EMP-LEG-A', 'E-A', 'موظف أ', 'مندوب', '2026-01-01', NULL),
         ('EMP-LEG-B', 'E-B', 'موظف ب', 'مندوب', '2026-01-01', 'USR-LEG-B'),
         ('EMP-LEG-C', 'E-C', 'موظف ج', 'مندوب', '2026-01-01', NULL),
         ('EMP-LEG-E', 'E-E', 'موظف هـ', 'مندوب', '2026-01-01', '')`
      );
      await legacyPool.query(
        `INSERT INTO users (id, full_name, username, password_hash, role, employee_id) VALUES
         ('USR-LEG-A', 'مستخدم أ', 'leg_u_a', 'hash', 'sales', 'EMP-LEG-A'),
         ('USR-LEG-B', 'مستخدم ب', 'leg_u_b', 'hash', 'sales', NULL),
         ('USR-LEG-C1', 'مستخدم ج1', 'leg_u_c1', 'hash', 'sales', 'EMP-LEG-C'),
         ('USR-LEG-C2', 'مستخدم ج2', 'leg_u_c2', 'hash', 'sales', 'EMP-LEG-C'),
         ('USR-LEG-ORP', 'مستخدم يتيم', 'leg_u_orp', 'hash', 'sales', 'EMP-MISSING-999'),
         ('USR-LEG-EMP', 'مستخدم فراغ', 'leg_u_emp', 'hash', 'sales', '')`
      );

      // Run v14 migration inside transaction on real PostgreSQL 16
      const mig1 = await initializeSchema(legacyPool);
      assert.equal(mig1.success, true, mig1.error || 'v14 legacy migration failed');

      // Verify empty strings cleaned, unambiguous 1:1 pairs backfilled, zero records deleted
      const empARes = await legacyPool.query(`SELECT user_id FROM employees WHERE id = 'EMP-LEG-A'`);
      assert.equal(empARes.rows[0].user_id, 'USR-LEG-A');
      const usrBRes = await legacyPool.query(`SELECT employee_id FROM users WHERE id = 'USR-LEG-B'`);
      assert.equal(usrBRes.rows[0].employee_id, 'EMP-LEG-B');
      const empERes = await legacyPool.query(`SELECT user_id FROM employees WHERE id = 'EMP-LEG-E'`);
      assert.equal(empERes.rows[0].user_id, null);
      const usrEmpRes = await legacyPool.query(`SELECT employee_id FROM users WHERE id = 'USR-LEG-EMP'`);
      assert.equal(usrEmpRes.rows[0].employee_id, null);

      const conflictsRes = await legacyPool.query(
        `SELECT identifier_key FROM identity_conflicts WHERE conflict_type = 'employee_user_link_conflict' AND status = 'pending_review'`
      );
      const conflictKeys = new Set(conflictsRes.rows.map((r) => r.identifier_key));
      assert.ok(conflictKeys.has('employee:EMP-LEG-C:multiple_users'));
      assert.ok(conflictKeys.has('user_orphan_employee:EMP-MISSING-999'));

      // Re-run migration idempotently -> zero errors and zero duplicate conflict rows
      const mig2 = await initializeSchema(legacyPool);
      assert.equal(mig2.success, true, mig2.error || 'Idempotent v14 re-run failed');
      const conflictsAfterRerun = await legacyPool.query(
        `SELECT COUNT(*) AS cnt FROM identity_conflicts WHERE identifier_key = 'employee:EMP-LEG-C:multiple_users'`
      );
      assert.equal(Number(conflictsAfterRerun.rows[0].cnt), 1);

      // Resolve legacy duplicate & orphan links non-destructively, then re-run to enforce unique index + FK
      await legacyPool.query(`UPDATE users SET employee_id = NULL WHERE id IN ('USR-LEG-C2', 'USR-LEG-ORP')`);
      const mig3 = await initializeSchema(legacyPool);
      assert.equal(mig3.success, true, mig3.error || 'Post-cleanup v14 migration failed');

      const idxRes = await legacyPool.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname IN ('idx_users_employee_id_unique', 'idx_employees_user_id_unique')`
      );
      assert.equal(idxRes.rows.length, 2, 'Both 1:1 unique indexes must exist after resolving legacy conflicts');
      const fkRes = await legacyPool.query(
        `SELECT constraint_name FROM information_schema.table_constraints WHERE constraint_type = 'FOREIGN KEY' AND table_schema = 'public' AND constraint_name IN ('fk_users_employee_id', 'fk_employees_user_id')`
      );
      assert.equal(fkRes.rows.length, 2, 'Both 1:1 foreign keys must exist after resolving legacy conflicts');
    } finally {
      if (legacyPool) await legacyPool.end().catch(() => {});
      await adminPg.query(`DROP DATABASE IF EXISTS "${legacyDbName}" WITH (FORCE)`).catch(() => {});
      await adminPg.end().catch(() => {});
    }
  });

  await test('8. Real PG 16 pre-upgrade backup blocks migration on backup failure and restores identically into a separate test DB (tables, FKs, indexes, sequences, balances)', async () => {
    const srcPool = getPool();
    assert.ok(srcPool, 'Source PG pool must be active');

    // A. Verify initializeSchema aborts when pre-migration backup fails on real PG 16
    const beforeCounts = await srcPool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM customers) AS customers_cnt,
        (SELECT COUNT(*)::int FROM invoices) AS invoices_cnt,
        (SELECT COALESCE(SUM(current_balance), 0)::numeric(14,2) FROM cashboxes) AS cashboxes_sum
    `);
    const blockedRes = await initializeSchema(srcPool, {
      backupsDir: path.join(tempDataDir, 'blocked-pg-backups'),
      backupRunner: async () => {
        throw new Error('forced real PG pre-migration backup error');
      },
    });
    assert.equal(blockedRes.success, false);
    assert.equal(blockedRes.code, 'DB_PRE_MIGRATION_BACKUP_FAILED');
    assert.equal(blockedRes.failedMigrationStep, 'pre_migration_backup');

    const afterBlockCounts = await srcPool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM customers) AS customers_cnt,
        (SELECT COUNT(*)::int FROM invoices) AS invoices_cnt,
        (SELECT COALESCE(SUM(current_balance), 0)::numeric(14,2) FROM cashboxes) AS cashboxes_sum
    `);
    assert.deepEqual(afterBlockCounts.rows[0], beforeCounts.rows[0]);

    // B. Create verified real PG 16 backup & reject corrupted copy
    const realBackupsDir = path.join(tempDataDir, 'real-pg-backups');
    const preUpgradeSnap = await autoBackupBeforeMigration({
      pool: srcPool,
      backupsDir: realBackupsDir,
      reason: 'real_pg16_pre_upgrade_check',
      requireBackupsDir: true,
    });
    assert.equal(preUpgradeSnap.ok, true);
    assert.equal(preUpgradeSnap.skipped, false);
    assert.ok(fs.existsSync(preUpgradeSnap.snapshotPath));
    const verifiedSnap = verifyPostgreSqlBackupFile(preUpgradeSnap.snapshotPath);
    assert.equal(verifiedSnap.ok, true);

    const corruptPath = path.join(tempDataDir, 'corrupt-pg16-backup.json');
    const parsedSnap = JSON.parse(fs.readFileSync(preUpgradeSnap.snapshotPath, 'utf8'));
    assert.ok(
      Array.isArray(parsedSnap.payload?.tables?.cashboxes) && parsedSnap.payload.tables.cashboxes.length > 0,
      'Backup snapshot must include cashboxes rows for integrity tamper verification'
    );
    const originalBalance = String(parsedSnap.payload.tables.cashboxes[0].current_balance ?? '');
    parsedSnap.payload.tables.cashboxes[0].current_balance =
      originalBalance === '9999999.99' ? '8888888.88' : '9999999.99';
    fs.writeFileSync(corruptPath, JSON.stringify(parsedSnap), 'utf8');
    assert.throws(() => verifyPostgreSqlBackupFile(corruptPath), /SHA-256/);

    // C. Restore snapshot into a completely separate fresh real PostgreSQL 16 database and verify full parity
    const { Pool } = (await import('pg')).default;
    const baseCfgUrl = new URL(process.env.DATABASE_URL || process.env.PG_CONNECTION_STRING);
    const restoreDbName = `awlad_restore_verify_${Date.now()}`;
    const adminPg = new Pool({ connectionString: baseCfgUrl.toString() });
    let restorePool = null;

    try {
      await adminPg.query(`CREATE DATABASE "${restoreDbName}"`);
      const restoreUrl = new URL(baseCfgUrl.toString());
      restoreUrl.pathname = `/${restoreDbName}`;
      restorePool = new Pool({ connectionString: restoreUrl.toString() });

      const initTarget = await initializeSchema(restorePool, { preMigrationBackup: false });
      assert.equal(initTarget.success, true, initTarget.error || 'Target restore DB schema init failed');

      const restoreRes = await restorePostgreSqlBackup({
        pool: restorePool,
        backupPath: preUpgradeSnap.snapshotPath,
        mode: 'clean_restore',
      });
      assert.equal(restoreRes.ok, true);
      assert.equal(restoreRes.restoredRows, preUpgradeSnap.totalRows);

      // Compare tables, FKs, indexes, sequences & financial balances between source and restored DBs
      const metaQuery = `
        SELECT
          (SELECT COUNT(*)::int FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE') AS table_cnt,
          (SELECT COUNT(*)::int FROM information_schema.table_constraints WHERE table_schema = 'public' AND constraint_type = 'FOREIGN KEY') AS fk_cnt,
          (SELECT COUNT(*)::int FROM pg_indexes WHERE schemaname = 'public') AS idx_cnt,
          (SELECT COUNT(*)::int FROM information_schema.sequences WHERE sequence_schema = 'public') AS seq_cnt
      `;
      const [srcMeta, dstMeta] = await Promise.all([srcPool.query(metaQuery), restorePool.query(metaQuery)]);
      assert.deepEqual(dstMeta.rows[0], srcMeta.rows[0], 'Restored DB must match tables, FKs, indexes & sequences');

      const ledgerQuery = `
        SELECT
          (SELECT COUNT(*)::int FROM users) AS users_cnt,
          (SELECT COUNT(*)::int FROM customers) AS cust_cnt,
          (SELECT COUNT(*)::int FROM invoices) AS inv_cnt,
          (SELECT COUNT(*)::int FROM financial_transactions) AS ft_cnt,
          (SELECT COALESCE(SUM(current_balance), 0)::numeric(14,2) FROM cashboxes) AS cb_sum,
          (SELECT COALESCE(SUM(current_balance), 0)::numeric(14,2) FROM customers) AS cust_sum,
          (SELECT COALESCE(SUM(current_balance), 0)::numeric(14,2) FROM suppliers) AS sup_sum,
          (SELECT COALESCE(SUM(grand_total), 0)::numeric(14,2) FROM invoices WHERE COALESCE(status, 'confirmed') <> 'cancelled') AS inv_sum
      `;
      const [srcLedger, dstLedger] = await Promise.all([srcPool.query(ledgerQuery), restorePool.query(ledgerQuery)]);
      assert.deepEqual(dstLedger.rows[0], srcLedger.rows[0], 'Restored DB balances and counts must match source exactly');

      // Verify sequence value continuity (nextval advances past restored sequence last_value)
      const [srcSeqVal, dstSeqVal] = await Promise.all([
        srcPool.query(`SELECT last_value FROM public.seq_sales_invoice_no`),
        restorePool.query(`SELECT last_value FROM public.seq_sales_invoice_no`),
      ]);
      assert.equal(Number(dstSeqVal.rows[0].last_value), Number(srcSeqVal.rows[0].last_value));
    } finally {
      if (restorePool) await restorePool.end().catch(() => {});
      await adminPg.query(`DROP DATABASE IF EXISTS "${restoreDbName}" WITH (FORCE)`).catch(() => {});
      await adminPg.end().catch(() => {});
    }
  });

  await test('9. Full POST /api/orders/:id/stage lifecycle, warehouse transfer & rep custody/cash transfer reconcile on real PG 16', async () => {
    const boot0 = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    const cbBefore = Number(boot0.cashboxes.find((c) => c.id === cbMainId).currentBalance);
    const custBefore = Number(boot0.customers.find((c) => c.id === customerId).currentBalance);

    // 9a. Branch warehouse & multi-item stock transfer (approve + execute)
    const whBranch = await req(baseUrl, 'POST', '/api/inventory/warehouses', {
      token: adminToken,
      body: { name: 'مخزن فرع PG', code: 'PG-BR-2' },
    });
    assert.equal(whBranch.status, 201);
    const branchWhId = whBranch.json.warehouse.id;

    const strRes = await req(baseUrl, 'POST', '/api/stock-transfers', {
      token: adminToken,
      headers: { 'Idempotency-Key': `PG16-STR-${Date.now()}` },
      body: {
        sourceWarehouseId: mainWhId,
        targetWarehouseId: branchWhId,
        items: [{ productId, requestedQty: 10 }],
        reason: 'نقل فعلي على PG 16',
      },
    });
    assert.equal(strRes.status, 201);
    const strId = strRes.json.transfer.id;
    assert.equal((await req(baseUrl, 'POST', `/api/stock-transfers/${strId}/submit`, { token: adminToken })).status, 200);
    assert.equal((await req(baseUrl, 'POST', `/api/stock-transfers/${strId}/approve`, { token: adminToken, body: {} })).status, 200);
    assert.equal((await req(baseUrl, 'POST', `/api/stock-transfers/${strId}/execute`, { token: adminToken })).status, 200);

    // 9b. Rep financial transfer (owner_to_rep -> confirm by rep)
    const repFinRes = await req(baseUrl, 'POST', '/api/inventory/rep-transfers', {
      token: adminToken,
      headers: { 'Idempotency-Key': `PG16-RT-${Date.now()}` },
      body: { direction: 'owner_to_rep', receiverId: repId, amount: 300, cashboxId: cbMainId },
    });
    assert.equal(repFinRes.status, 201);
    assert.equal(
      (await req(baseUrl, 'POST', `/api/inventory/rep-transfers/${repFinRes.json.transfer.id}/confirm`, {
        token: repToken,
        body: { note: 'استلام نقدية PG16' },
      })).status,
      200
    );

    // 9c. Full customer order stage lifecycle: pending -> approved -> preparing -> rep_assigned -> out_for_delivery -> delivered -> invoiced -> collected -> closed
    const ordCreate = await req(baseUrl, 'POST', '/api/orders', {
      token: adminToken,
      body: {
        customerId,
        items: [{ productId, unit: 'كيس', quantity: 4, unitPrice: 15 }],
        notes: 'اختبار مراحل الطلب على PG16',
      },
    });
    assert.equal(ordCreate.status, 201);
    const ordId = ordCreate.json.order.id;

    assert.equal((await req(baseUrl, 'POST', `/api/orders/${ordId}/approve`, { token: adminToken, body: {} })).status, 200);
    assert.equal((await req(baseUrl, 'POST', `/api/orders/${ordId}/stage`, { token: adminToken, body: { status: 'preparing' } })).status, 200);
    assert.equal((await req(baseUrl, 'POST', `/api/orders/${ordId}/stage`, { token: adminToken, body: { status: 'rep_assigned', deliveryRepId: repId } })).status, 200);
    assert.equal((await req(baseUrl, 'POST', `/api/orders/${ordId}/stage`, { token: adminToken, body: { status: 'out_for_delivery', deliveryRepId: repId } })).status, 200);
    assert.equal((await req(baseUrl, 'POST', `/api/orders/${ordId}/stage`, { token: adminToken, body: { status: 'delivered' } })).status, 200);

    const invStage = await req(baseUrl, 'POST', `/api/orders/${ordId}/convert-to-invoice`, {
      token: adminToken,
      body: { warehouseId: mainWhId, paidAtInvoice: 0, paymentType: 'credit' },
    });
    assert.equal(invStage.status, 201);
    assert.equal(invStage.json.order.status, 'invoiced');

    const collectStage = await req(baseUrl, 'POST', `/api/orders/${ordId}/stage`, {
      token: adminToken,
      headers: { 'Idempotency-Key': `PG16-COLLECT-${Date.now()}` },
      body: { status: 'collected', collectedAmount: 60, cashboxId: cbMainId, paymentMethod: 'cash' },
    });
    assert.equal(collectStage.status, 200);
    assert.equal(collectStage.json.order.status, 'collected');

    const closeStage = await req(baseUrl, 'POST', `/api/orders/${ordId}/stage`, {
      token: adminToken,
      body: { status: 'closed', notes: 'إغلاق نهائي على PG16' },
    });
    assert.equal(closeStage.status, 200);
    assert.equal(closeStage.json.order.status, 'closed');

    const bootAfter = (await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken })).json.data;
    const prodAfter = bootAfter.products.find((p) => p.id === productId);
    const cbAfter = Number(bootAfter.cashboxes.find((c) => c.id === cbMainId).currentBalance);
    const custAfter = Number(bootAfter.customers.find((c) => c.id === customerId).currentBalance);

    assert.equal(Number(prodAfter.stockPerWarehouse[branchWhId]), 10);
    assert.equal(Number(prodAfter.stockPerWarehouse[mainWhId]), 88); // 102 - 10 transfer - 4 order
    assert.equal(Number((cbAfter - cbBefore).toFixed(2)), -240); // -300 owner_to_rep + 60 collection
    assert.equal(Number((custAfter - custBefore).toFixed(2)), 0); // +60 invoice - 60 collected
  });

  await test('10. Real PostgreSQL pre-v24 upgrade (missing products.brand_id) preserves live data, adds FK/indexes, and supports full CRUD', async () => {
    const { Pool } = (await import('pg')).default;
    const baseCfgUrl = new URL(process.env.DATABASE_URL || process.env.PG_CONNECTION_STRING);
    const preV24DbName = `awlad_pre_v24_${Date.now()}`;
    const adminPg = new Pool({ connectionString: baseCfgUrl.toString() });

    let upgPool = null;
    try {
      await adminPg.query(`CREATE DATABASE "${preV24DbName}"`);
      const upgUrl = new URL(baseCfgUrl.toString());
      upgUrl.pathname = `/${preV24DbName}`;
      upgPool = new Pool({ connectionString: upgUrl.toString() });

      const fullSql = fs.readFileSync(path.join(process.cwd(), 'server', 'db', 'schema.sql'), 'utf8');
      const v24CutIdx = fullSql.indexOf('-- 58. الشركات والعلامات التجارية');
      const preV24Sql = fullSql
        .slice(0, v24CutIdx)
        .replace(/,\s*brand_id VARCHAR\(64\)/g, '')
        .replace(/,\s*reorder_level NUMERIC\(12, 2\) NOT NULL DEFAULT 0\.00/g, '')
        .replace(/,\s*target_brand_ids JSONB NOT NULL DEFAULT '\[\]'::jsonb/g, '')
        .replace(/ALTER TABLE products ADD COLUMN IF NOT EXISTS brand_id[^\n]*\n/g, '')
        .replace(/ALTER TABLE products ADD COLUMN IF NOT EXISTS reorder_level[^\n]*\n/g, '')
        .replace(/ALTER TABLE marketing_offers ADD COLUMN IF NOT EXISTS target_brand_ids[^\n]*\n/g, '');
      await upgPool.query(preV24Sql);

      await upgPool.query(`INSERT INTO customers (id, code, name, current_balance) VALUES ('PG-PRE-C1', 'PC1', 'عميل حقيقي', 4500.75)`);
      await upgPool.query(`INSERT INTO warehouses (id, code, name) VALUES ('PG-PRE-W1', 'PW1', 'مخزن حقيقي')`);
      await upgPool.query(`INSERT INTO cashboxes (id, name, current_balance) VALUES ('PG-PRE-CB1', 'خزينة حقيقية', 10000.00)`);
      await upgPool.query(`INSERT INTO products (id, code, name, category, base_unit, selling_price) VALUES ('PG-PRE-P1', 'PP1', 'شيبسي قديم', 'مقرمشات', 'كرتونة', 110.00)`);

      const upg1 = await initializeSchema(upgPool, { preMigrationBackup: false });
      assert.equal(upg1.success, true, upg1.error || 'Real PG pre-v24 upgrade failed');
      const upg2 = await initializeSchema(upgPool, { preMigrationBackup: false });
      assert.equal(upg2.success, true, upg2.error || 'Real PG idempotent re-run failed');

      const fkCheck = await upgPool.query(
        `SELECT constraint_name FROM information_schema.table_constraints WHERE table_schema = 'public' AND table_name = 'products' AND constraint_name = 'fk_products_brand_id'`
      );
      assert.equal(fkCheck.rows.length, 1);

      const idxCheck = await upgPool.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'idx_products_brand'`
      );
      assert.equal(idxCheck.rows.length, 1);

      const custRow = await upgPool.query(`SELECT current_balance FROM customers WHERE id = 'PG-PRE-C1'`);
      assert.equal(Number(custRow.rows[0].current_balance), 4500.75);
    } finally {
      if (upgPool) await upgPool.end().catch(() => {});
      await adminPg.query(`DROP DATABASE IF EXISTS "${preV24DbName}" WITH (FORCE)`).catch(() => {});
      await adminPg.end().catch(() => {});
    }
  });

  await test('11. Real PostgreSQL legacy v1 minimal schema upgrade via runDatabaseMigrations (pre-backup, 3x idempotent, restore + re-migrate)', async () => {
    const { Pool } = (await import('pg')).default;
    const { createRequire } = await import('node:module');
    const requireCjs = createRequire(import.meta.url);
    const { runDatabaseMigrations } = requireCjs('../../electron/smartSetup/postgresProvisioner.cjs');
    const { resolveProgramDataPaths } = requireCjs('../../electron/smartSetup/dpapiVault.cjs');

    const baseCfgUrl = new URL(process.env.DATABASE_URL || process.env.PG_CONNECTION_STRING);
    const legacyDbName = `awlad_legacy_v1_${Date.now()}`;
    const restoreDbName = `awlad_legacy_restore_${Date.now()}`;
    const legacyPdRoot = path.join(tempDataDir, `legacy_v1_pd_${Date.now()}`);
    const adminPg = new Pool({ connectionString: baseCfgUrl.toString() });

    let legacyPool = null;
    let restorePool = null;
    try {
      await adminPg.query(`CREATE DATABASE "${legacyDbName}"`);
      const legUrl = new URL(baseCfgUrl.toString());
      legUrl.pathname = `/${legacyDbName}`;
      legacyPool = new Pool({ connectionString: legUrl.toString() });

      // Minimal v1 schema lacking brand_id, brand, reorder_level, customer_group, normalized_phone, and all v12-v24 marketing tables
      await legacyPool.query(`
        CREATE TABLE users (id VARCHAR(64) PRIMARY KEY, username VARCHAR(64) UNIQUE NOT NULL, password_hash TEXT NOT NULL, role VARCHAR(32) NOT NULL, full_name TEXT NOT NULL);
        CREATE TABLE warehouses (id VARCHAR(64) PRIMARY KEY, code VARCHAR(32) UNIQUE NOT NULL, name TEXT NOT NULL);
        CREATE TABLE cashboxes (id VARCHAR(64) PRIMARY KEY, name TEXT NOT NULL, opening_balance NUMERIC(14,2) DEFAULT 0, current_balance NUMERIC(14,2) DEFAULT 0);
        CREATE TABLE customers (id VARCHAR(64) PRIMARY KEY, code VARCHAR(64) UNIQUE NOT NULL, name TEXT NOT NULL, current_balance NUMERIC(14,2) DEFAULT 0);
        CREATE TABLE suppliers (id VARCHAR(64) PRIMARY KEY, code VARCHAR(64) UNIQUE NOT NULL, name TEXT NOT NULL, current_balance NUMERIC(14,2) DEFAULT 0);
        CREATE TABLE products (
          id VARCHAR(64) PRIMARY KEY,
          code VARCHAR(64) UNIQUE NOT NULL,
          name TEXT NOT NULL,
          category TEXT NOT NULL,
          base_unit VARCHAR(32) NOT NULL,
          selling_price NUMERIC(12,2) NOT NULL DEFAULT 0,
          stock_per_warehouse JSONB NOT NULL DEFAULT '{}'::jsonb
        );
        CREATE TABLE invoices (
          id VARCHAR(64) PRIMARY KEY,
          invoice_number VARCHAR(64) UNIQUE NOT NULL,
          type VARCHAR(16) NOT NULL,
          date DATE NOT NULL,
          warehouse_id VARCHAR(64) NOT NULL,
          warehouse_name TEXT NOT NULL,
          customer_id VARCHAR(64),
          payment_type VARCHAR(16) NOT NULL DEFAULT 'cash',
          cashbox_id VARCHAR(64),
          subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
          grand_total NUMERIC(14,2) NOT NULL DEFAULT 0,
          created_by VARCHAR(64) NOT NULL
        );
      `);
      await legacyPool.query(`INSERT INTO users (id, username, password_hash, role, full_name) VALUES ('U-LEGACY-1', 'legacy_admin', 'hash', 'admin', 'مدير قديم')`);
      await legacyPool.query(`INSERT INTO warehouses (id, code, name) VALUES ('W-LEGACY-1', 'WL1', 'مخزن التراث')`);
      await legacyPool.query(`INSERT INTO cashboxes (id, name, opening_balance, current_balance) VALUES ('CB-LEGACY-1', 'خزينة التراث', 12000, 15250.75)`);
      await legacyPool.query(`INSERT INTO customers (id, code, name, current_balance) VALUES ('C-LEGACY-1', 'CL1', 'عميل التراث', 6420.50)`);
      await legacyPool.query(`INSERT INTO suppliers (id, code, name, current_balance) VALUES ('S-LEGACY-1', 'SL1', 'مورد التراث', 3100.25)`);
      await legacyPool.query(`INSERT INTO products (id, code, name, category, base_unit, selling_price, stock_per_warehouse) VALUES ('P-LEGACY-1', 'PL1', 'صنف قديم 1', 'عام', 'قطعة', 145.00, '{"W-LEGACY-1": 88}'::jsonb)`);
      await legacyPool.query(`INSERT INTO invoices (id, invoice_number, type, date, warehouse_id, warehouse_name, customer_id, payment_type, cashbox_id, subtotal, grand_total, created_by) VALUES ('INV-LEGACY-1', 'S-OLD-1', 'sales', '2025-11-10', 'W-LEGACY-1', 'مخزن التراث', 'C-LEGACY-1', 'cash', 'CB-LEGACY-1', 2900, 2900, 'U-LEGACY-1')`);

      const paths = resolveProgramDataPaths({ programDataRoot: legacyPdRoot });
      const resolvedBackupsDir = path.join(paths.containerDir, 'backups');

      // Guard: if pre-migration backup fails, upgrade MUST abort before modifying legacy v1 schema
      await assert.rejects(
        () =>
          runDatabaseMigrations({
            paths,
            appRoot: process.cwd(),
            pool: legacyPool,
            backupRunner: async () => {
              throw new Error('simulated pre-migration backup failure on legacy v1 DB');
            },
          }),
        (err) => {
          assert.equal(err.code, 'DB_PRE_MIGRATION_BACKUP_FAILED');
          assert.equal(err.migrationStep, 'pre_migration_backup');
          return true;
        }
      );
      const schemaMigTableAfterAbort = await legacyPool.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'schema_migrations'`
      );
      assert.equal(schemaMigTableAfterAbort.rows.length, 0, 'Migration must not create schema_migrations when pre-migration backup fails');
      const brandColAfterAbort = await legacyPool.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'brand_id'`
      );
      assert.equal(brandColAfterAbort.rows.length, 0, 'Migration must not alter legacy products table when pre-migration backup fails');

      const mig1 = await runDatabaseMigrations({ paths, appRoot: process.cwd(), pool: legacyPool });
      assert.equal(mig1.ok, true, mig1.error || 'Legacy v1 runDatabaseMigrations failed');
      assert.equal(mig1.backupsDir, resolvedBackupsDir, 'runDatabaseMigrations must use resolvedBackupsDir');
      assert.ok(mig1.preMigrationBackup?.ok && !mig1.preMigrationBackup?.skipped, 'Pre-migration backup must run and succeed for legacy v1 DB with data');

      const returnedSnapshotPath = mig1.preMigrationBackup.snapshotPath;
      assert.ok(returnedSnapshotPath, 'runDatabaseMigrations must return actual pre-migration backup snapshotPath');
      assert.equal(path.dirname(path.resolve(returnedSnapshotPath)), path.resolve(resolvedBackupsDir), 'Pre-migration backup file must reside in resolvedBackupsDir');
      assert.ok(fs.existsSync(returnedSnapshotPath), 'Pre-migration backup file must exist in resolvedBackupsDir before upgrading legacy v1 DB');
      assert.ok(path.basename(returnedSnapshotPath).startsWith('tejarty-pg-backup-') && returnedSnapshotPath.endsWith('.json'), `Unexpected backup filename format: ${path.basename(returnedSnapshotPath)}`);
      const preBackupStat = fs.statSync(returnedSnapshotPath);
      assert.ok(preBackupStat.size > 0, 'Pre-migration backup file must be non-empty');

      const preBackupFiles = fs.existsSync(resolvedBackupsDir)
        ? fs.readdirSync(resolvedBackupsDir).filter((f) => f.includes('tejarty-pg-backup-') || f.includes('awlad-pg-backup-'))
        : [];
      assert.ok(preBackupFiles.length >= 1, 'Pre-migration backup file must exist in resolvedBackupsDir before upgrading legacy v1 DB');

      // Deeply verify backup integrity & actual legacy v1 payload rows
      const verifiedPreBackup = verifyPostgreSqlBackupFile(returnedSnapshotPath);
      assert.equal(verifiedPreBackup.ok, true, 'Pre-migration backup SHA-256 and metadata must verify cleanly');
      assert.equal(verifiedPreBackup.sha256, mig1.preMigrationBackup.verifiedSha256);
      assert.ok(verifiedPreBackup.tableCount >= 7, 'Pre-migration backup must include all legacy v1 tables');
      assert.ok(verifiedPreBackup.totalRows >= 7, 'Pre-migration backup must include all legacy v1 rows');
      const preTables = verifiedPreBackup.envelope.payload.tables;
      assert.ok(preTables.users?.some((r) => r.id === 'U-LEGACY-1'), 'Backup must contain legacy user U-LEGACY-1');
      assert.ok(preTables.warehouses?.some((r) => r.id === 'W-LEGACY-1'), 'Backup must contain legacy warehouse W-LEGACY-1');
      assert.ok(preTables.cashboxes?.some((r) => r.id === 'CB-LEGACY-1' && Number(r.current_balance) === 15250.75), 'Backup must contain legacy cashbox CB-LEGACY-1 balance');
      assert.ok(preTables.customers?.some((r) => r.id === 'C-LEGACY-1' && Number(r.current_balance) === 6420.5), 'Backup must contain legacy customer C-LEGACY-1 balance');
      assert.ok(preTables.suppliers?.some((r) => r.id === 'S-LEGACY-1' && Number(r.current_balance) === 3100.25), 'Backup must contain legacy supplier S-LEGACY-1 balance');
      assert.ok(preTables.products?.some((r) => r.id === 'P-LEGACY-1'), 'Backup must contain legacy product P-LEGACY-1');
      assert.ok(preTables.invoices?.some((r) => r.id === 'INV-LEGACY-1' && Number(r.grand_total) === 2900), 'Backup must contain legacy invoice INV-LEGACY-1');
      assert.equal('brand_id' in (preTables.products?.find((r) => r.id === 'P-LEGACY-1') || {}), false, 'Pre-migration backup must be captured BEFORE adding brand_id to products');

      // Verify fk_products_brand_id enforces integrity after upgrade, then re-run 3x idempotently
      await assert.rejects(
        () => legacyPool.query(`UPDATE products SET brand_id = '   ' WHERE id = 'P-LEGACY-1'`),
        /fk_products_brand_id|23503/
      );
      const mig2 = await initializeSchema(legacyPool, { preMigrationBackup: false });
      const mig3 = await initializeSchema(legacyPool, { preMigrationBackup: false });
      const mig4 = await initializeSchema(legacyPool, { preMigrationBackup: false });
      assert.equal(mig2.success, true, mig2.error);
      assert.equal(mig3.success, true, mig3.error);
      assert.equal(mig4.success, true, mig4.error);

      const nonApplied = await legacyPool.query(`SELECT migration_name, status FROM schema_migrations WHERE status <> 'applied'`);
      assert.equal(nonApplied.rows.length, 0, 'Every migration in schema_migrations must be applied');

      const legProd = await legacyPool.query(`SELECT brand_id, stock_per_warehouse FROM products WHERE id = 'P-LEGACY-1'`);
      assert.equal(legProd.rows[0].brand_id, null, 'Upgraded legacy product brand_id must default cleanly to NULL');
      assert.equal(Number(legProd.rows[0].stock_per_warehouse['W-LEGACY-1']), 88);
      assert.equal(Number((await legacyPool.query(`SELECT current_balance FROM customers WHERE id = 'C-LEGACY-1'`)).rows[0].current_balance), 6420.5);
      assert.equal(Number((await legacyPool.query(`SELECT current_balance FROM suppliers WHERE id = 'S-LEGACY-1'`)).rows[0].current_balance), 3100.25);
      assert.equal(Number((await legacyPool.query(`SELECT grand_total FROM invoices WHERE id = 'INV-LEGACY-1'`)).rows[0].grand_total), 2900);

      // Backup upgraded DB -> restore into clean target DB -> re-run initializeSchema
      const backupSnap = await autoBackupBeforeMigration({
        pool: legacyPool,
        backupsDir: path.join(legacyPdRoot, 'backups'),
        reason: 'post_legacy_upgrade',
        requireBackupsDir: true,
      });
      assert.equal(backupSnap.ok, true);
      assert.equal(verifyPostgreSqlBackupFile(backupSnap.snapshotPath).ok, true);

      await adminPg.query(`CREATE DATABASE "${restoreDbName}"`);
      const restUrl = new URL(baseCfgUrl.toString());
      restUrl.pathname = `/${restoreDbName}`;
      restorePool = new Pool({ connectionString: restUrl.toString() });

      const initTarget = await initializeSchema(restorePool, { preMigrationBackup: false });
      assert.equal(initTarget.success, true, initTarget.error);
      const restoreRes = await restorePostgreSqlBackup({
        pool: restorePool,
        backupPath: backupSnap.snapshotPath,
        mode: 'clean_restore',
      });
      assert.equal(restoreRes.ok, true);
      const postRestoreReMig = await initializeSchema(restorePool, { preMigrationBackup: false });
      assert.equal(postRestoreReMig.success, true, postRestoreReMig.error);
      assert.equal(Number((await restorePool.query(`SELECT current_balance FROM customers WHERE id = 'C-LEGACY-1'`)).rows[0].current_balance), 6420.5);
    } finally {
      if (legacyPool) await legacyPool.end().catch(() => {});
      if (restorePool) await restorePool.end().catch(() => {});
      await adminPg.query(`DROP DATABASE IF EXISTS "${legacyDbName}" WITH (FORCE)`).catch(() => {});
      await adminPg.query(`DROP DATABASE IF EXISTS "${restoreDbName}" WITH (FORCE)`).catch(() => {});
      await adminPg.end().catch(() => {});
    }
  });

  await test('12. Fresh empty DB via least-privilege role + live Brand/Collection/Product API CRUD on real PostgreSQL', async () => {
    const { Pool } = (await import('pg')).default;
    const { createRequire } = await import('node:module');
    const requireCjs = createRequire(import.meta.url);
    const { runDatabaseMigrations } = requireCjs('../../electron/smartSetup/postgresProvisioner.cjs');
    const { resolveProgramDataPaths } = requireCjs('../../electron/smartSetup/dpapiVault.cjs');

    const baseCfgUrl = new URL(process.env.DATABASE_URL || process.env.PG_CONNECTION_STRING);
    const freshDbName = `awlad_fresh_${Date.now()}`;
    const roleName = `awlad_lp_role_${Date.now()}`;
    const freshPdRoot = path.join(tempDataDir, `fresh_pd_${Date.now()}`);
    const adminPg = new Pool({ connectionString: baseCfgUrl.toString() });

    let freshPool = null;
    try {
      await adminPg.query(`CREATE ROLE "${roleName}" WITH LOGIN PASSWORD 'LpRolePass!2026' NOSUPERUSER NOCREATEDB NOCREATEROLE`);
      await adminPg.query(`CREATE DATABASE "${freshDbName}" OWNER "${roleName}"`);

      const freshUrl = new URL(baseCfgUrl.toString());
      freshUrl.pathname = `/${freshDbName}`;
      freshUrl.username = roleName;
      freshUrl.password = 'LpRolePass!2026';
      freshPool = new Pool({ connectionString: freshUrl.toString() });

      const freshMig = await runDatabaseMigrations({
        paths: resolveProgramDataPaths({ programDataRoot: freshPdRoot }),
        appRoot: process.cwd(),
        pool: freshPool,
      });
      assert.equal(freshMig.ok, true, freshMig.error || 'Fresh least-privilege DB migration failed');

      // Live API CRUD on running server using real PG DB
      const brandCreate = await req(baseUrl, 'POST', '/api/marketing/brands', {
        token: adminToken,
        body: { name: 'جهينة', description: 'شركة ألبان وعصائر', isActive: true, sortOrder: 1 },
      });
      assert.equal(brandCreate.status, 201, JSON.stringify(brandCreate.json));
      const brandId = brandCreate.json.brand.id;

      const colCreate = await req(baseUrl, 'POST', '/api/marketing/collections', {
        token: adminToken,
        body: { name: 'الألبان والعصائر', isActive: true, sortOrder: 1 },
      });
      assert.equal(colCreate.status, 201, JSON.stringify(colCreate.json));
      const colId = colCreate.json.collection.id;

      const brandProdCreate = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          name: 'حليب جهينة كامل الدسم 1 لتر',
          code: 'JUH-MILK-1L',
          category: 'ألبان',
          baseUnit: 'عبوة',
          purchasePrice: 38,
          sellingPrice: 46,
          brandId,
          brand: 'جهينة',
          stockPerWarehouse: { [mainWhId]: 65 },
        },
      });
      assert.equal(brandProdCreate.status, 201, JSON.stringify(brandProdCreate.json));
      const brandProdId = brandProdCreate.json.product.id;

      const pgJoinRes = await getPool().query(
        `SELECT p.brand_id, p.brand, b.name AS joined_brand_name
         FROM products p
         JOIN marketing_brands b ON b.id = p.brand_id
         WHERE p.id = $1`,
        [brandProdId]
      );
      assert.equal(pgJoinRes.rows[0]?.brand_id, brandId);
      assert.equal(pgJoinRes.rows[0]?.joined_brand_name, 'جهينة');
      assert.ok(colId);
    } finally {
      if (freshPool) await freshPool.end().catch(() => {});
      await adminPg.query(`DROP DATABASE IF EXISTS "${freshDbName}" WITH (FORCE)`).catch(() => {});
      await adminPg.query(`DROP ROLE IF EXISTS "${roleName}"`).catch(() => {});
      await adminPg.end().catch(() => {});
    }
  });

  await test('11. Real PostgreSQL 16 atomic ROLLBACK on POST /api/orders/:id/stage mid-tx failure leaves order status unchanged & zero orphan history', async () => {
    const rbOrdCreate = await req(baseUrl, 'POST', '/api/orders', {
      token: adminToken,
      body: {
        customerId,
        items: [{ productId, unit: 'قطعة', unitFactor: 1, quantity: 1, unitPrice: 15 }],
        notes: 'اختبار Rollback حقيقي على PG16',
      },
    });
    assert.equal(rbOrdCreate.status, 201, JSON.stringify(rbOrdCreate.json));
    const rbOrdId = rbOrdCreate.json.order.id;

    const beforeRow = (
      await getPool().query('SELECT status FROM customer_item_orders WHERE id = $1', [rbOrdId])
    ).rows[0];
    assert.ok(beforeRow, 'Order must exist in PostgreSQL');
    const statusBefore = beforeRow.status;

    const beforeHistCount = Number(
      (await getPool().query('SELECT COUNT(*)::int AS cnt FROM order_status_history WHERE order_id = $1', [rbOrdId])).rows[0].cnt
    );

    const fnName = 'tejarty_test_fail_order_history_insert';
    const trigName = 'tejarty_test_fail_order_history_trig';
    await getPool().query(`
      CREATE OR REPLACE FUNCTION ${fnName}() RETURNS trigger AS $$
      BEGIN
        IF NEW.order_id = '${rbOrdId.replace(/'/g, "''")}' THEN
          RAISE EXCEPTION 'SIMULATED_PG16_MID_TX_HISTORY_FAILURE';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);
    await getPool().query(`
      DROP TRIGGER IF EXISTS ${trigName} ON order_status_history;
      CREATE TRIGGER ${trigName}
      BEFORE INSERT ON order_status_history
      FOR EACH ROW EXECUTE FUNCTION ${fnName}();
    `);

    try {
      const failedStage = await req(baseUrl, 'POST', `/api/orders/${rbOrdId}/stage`, {
        token: adminToken,
        body: { status: 'under_review', notes: 'يجب أن يتراجع بالكامل' },
      });
      assert.equal(failedStage.status, 500, `Expected 500 on forced mid-tx failure, got ${failedStage.status}`);
      const errText = JSON.stringify(failedStage.json || {});
      assert.ok(!/SIMULATED_PG16_MID_TX_HISTORY_FAILURE|INSERT INTO|SELECT /i.test(errText), 'Raw SQL/DB exception must never leak to HTTP response');

      const afterRow = (
        await getPool().query('SELECT status FROM customer_item_orders WHERE id = $1', [rbOrdId])
      ).rows[0];
      assert.equal(
        afterRow.status,
        statusBefore,
        `Real PG16 ROLLBACK must preserve status "${statusBefore}", got "${afterRow.status}"`
      );

      const afterHistCount = Number(
        (await getPool().query('SELECT COUNT(*)::int AS cnt FROM order_status_history WHERE order_id = $1', [rbOrdId])).rows[0].cnt
      );
      assert.equal(afterHistCount, beforeHistCount, 'Real PG16 ROLLBACK must leave zero orphan order_status_history rows');
    } finally {
      await getPool().query(`DROP TRIGGER IF EXISTS ${trigName} ON order_status_history`).catch(() => {});
      await getPool().query(`DROP FUNCTION IF EXISTS ${fnName}()`).catch(() => {});
    }
  });

  await test('12. Real PostgreSQL 16/18 unified rep assignment, transfer linking, conflict guards (409), idempotency & rep visibility', async () => {
    const trCreate = await req(baseUrl, 'POST', '/api/inventory/rep-item-transfers', {
      token: adminToken,
      body: {
        representativeId: repId,
        sourceWarehouseId: mainWhId,
        targetWarehouseId: repVanWhId,
        items: [{ productId, unit: 'قطعة', quantity: 1 }],
        notes: 'أمر تحويل لاختبار الربط على PostgreSQL',
      },
    });
    assert.ok([200, 201].includes(trCreate.status), JSON.stringify(trCreate.json));
    const trObj = trCreate.json.transfer || trCreate.json.request || trCreate.json;
    assert.ok(trObj?.id, 'Transfer order must have an id');

    const ordCreate = await req(baseUrl, 'POST', '/api/orders', {
      token: adminToken,
      body: {
        customerId,
        items: [{ productId, unit: 'قطعة', unitFactor: 1, quantity: 1, unitPrice: 20 }],
        notes: 'طلب عميل لاختبار إسناد المندوب على PostgreSQL',
      },
    });
    assert.equal(ordCreate.status, 201, JSON.stringify(ordCreate.json));
    const ordId = ordCreate.json.order.id;

    // Create a second rep to verify mismatch conflict (409)
    const rep2Create = await req(baseUrl, 'POST', '/api/representatives', {
      token: adminToken,
      body: {
        name: 'مندوب ثاني اختبار تعارض',
        phone: `010${Math.floor(10000000 + Math.random() * 89999999)}`,
        commissionRate: 0,
      },
    });
    assert.ok([200, 201].includes(rep2Create.status), JSON.stringify(rep2Create.json));
    const rep2Id = (rep2Create.json.representative || rep2Create.json).id;

    // Mismatched rep + transfer must fail 409
    const badAssign = await req(baseUrl, 'POST', `/api/orders/${ordId}/assign-rep`, {
      token: adminToken,
      body: { repId: rep2Id, linkedRepTransferId: trObj.id },
    });
    assert.equal(badAssign.status, 409, `Expected 409 on rep/transfer mismatch, got ${badAssign.status}`);
    assert.equal(badAssign.json?.code, 'REP_TRANSFER_REP_MISMATCH');

    // Valid assign + bidirectional link
    const okAssign = await req(baseUrl, 'POST', `/api/orders/${ordId}/assign-rep`, {
      token: adminToken,
      body: { repId, linkedRepTransferId: trObj.id, notes: 'إسناد وربط متزامن' },
    });
    assert.equal(okAssign.status, 200, JSON.stringify(okAssign.json));
    assert.equal(okAssign.json.order.linkedRepTransferId, trObj.id);
    assert.equal(okAssign.json.order.deliveryRepId, repId);
    const ver1 = Number(okAssign.json.order.version || 1);

    // Idempotent retry must NOT bump version or duplicate history
    const histBefore = Number(
      (await getPool().query('SELECT COUNT(*)::int AS cnt FROM order_status_history WHERE order_id = $1', [ordId])).rows[0].cnt
    );
    const retryAssign = await req(baseUrl, 'POST', `/api/orders/${ordId}/assign-rep`, {
      token: adminToken,
      body: { repId, linkedRepTransferId: trObj.id },
    });
    assert.equal(retryAssign.status, 200, JSON.stringify(retryAssign.json));
    assert.equal(Number(retryAssign.json.order.version || 1), ver1);
    const histAfter = Number(
      (await getPool().query('SELECT COUNT(*)::int AS cnt FROM order_status_history WHERE order_id = $1', [ordId])).rows[0].cnt
    );
    assert.equal(histAfter, histBefore);

    // Changing rep without resolving linked transfer must fail 409
    const conflictReassign = await req(baseUrl, 'POST', `/api/orders/${ordId}/assign-rep`, {
      token: adminToken,
      body: { repId: rep2Id },
    });
    assert.equal(conflictReassign.status, 409, `Expected 409 on linked order rep change, got ${conflictReassign.status}`);
    assert.equal(conflictReassign.json?.code, 'ORDER_REP_TRANSFER_CONFLICT');

    // Rep sees the assigned order via repToken
    const repOrders = await req(baseUrl, 'GET', '/api/orders', { token: repToken });
    assert.equal(repOrders.status, 200, JSON.stringify(repOrders.json));
    assert.ok((repOrders.json.orders || []).some((o) => o.id === ordId), 'Assigned order must appear in rep order list');

    // Transfer row in PostgreSQL must carry reverse link
    const trRow = (
      await getPool().query('SELECT linked_customer_order_id FROM rep_item_transfers WHERE id = $1', [trObj.id])
    ).rows[0];
    assert.equal(trRow?.linked_customer_order_id, ordId);
  });

  await test('13. Real PostgreSQL 16/18 transfer order ledger & unified rep statement endpoints', async () => {
    const trList = await req(baseUrl, 'GET', '/api/inventory/rep-item-transfers', { token: adminToken });
    assert.equal(trList.status, 200, JSON.stringify(trList.json));
    const firstTr = (trList.json.transfers || trList.json.requests || [])[0];
    assert.ok(firstTr?.id, 'At least one transfer order must exist');

    const ledgerRes = await req(baseUrl, 'GET', `/api/inventory/rep-item-transfers/${firstTr.id}/ledger`, { token: adminToken });
    assert.equal(ledgerRes.status, 200, JSON.stringify(ledgerRes.json));
    assert.equal(ledgerRes.json.ledger?.transfer?.id, firstTr.id);

    const stmtRes = await req(baseUrl, 'GET', `/api/treasury/custody/unified-statement?representativeId=${encodeURIComponent(repId)}`, {
      token: adminToken,
    });
    assert.equal(stmtRes.status, 200, JSON.stringify(stmtRes.json));
    assert.ok(stmtRes.json.statement?.representative?.id === repId);
  });

  await test('14. Real PostgreSQL 16/18 cash sales return uses type sales_return_refund (never expense) & matches credit note balances', async () => {
    const invCreate = await req(baseUrl, 'POST', '/api/invoices', {
      token: adminToken,
      body: {
        type: 'sales',
        customerId,
        warehouseId: mainWhId,
        cashboxId: cbMainId,
        paidAmount: 200,
        paymentMethod: 'cash',
        items: [{ productId, unit: 'قطعة', unitFactor: 1, quantity: 2, unitPrice: 100, sellingPrice: 100 }],
        notes: 'فاتورة لاختبار تصنيف رد المرتجع النقدي على PostgreSQL',
      },
    });
    assert.ok([200, 201].includes(invCreate.status), JSON.stringify(invCreate.json));
    const inv = invCreate.json.invoice;

    const cbBeforeCash = Number((await getPool().query('SELECT current_balance FROM cashboxes WHERE id = $1', [cbMainId])).rows[0].current_balance);
    const custBeforeCash = Number((await getPool().query('SELECT current_balance FROM customers WHERE id = $1', [customerId])).rows[0].current_balance);

    // Cash refund of 1 unit (100)
    const cashRet = await req(baseUrl, 'POST', '/api/invoices/returns', {
      token: adminToken,
      body: {
        type: 'sales_return',
        originalInvoiceId: inv.id,
        warehouseId: mainWhId,
        cashboxId: cbMainId,
        refundType: 'cash',
        reason: 'اختبار تصنيف رد نقدي PG',
        items: [{ productId, unit: 'قطعة', unitFactor: 1, quantity: 1, unitPrice: 100 }],
      },
    });
    assert.ok([200, 201].includes(cashRet.status), JSON.stringify(cashRet.json));
    const cashRetId = cashRet.json.invoiceReturn.id;

    const cbAfterCash = Number((await getPool().query('SELECT current_balance FROM cashboxes WHERE id = $1', [cbMainId])).rows[0].current_balance);
    const custAfterCash = Number((await getPool().query('SELECT current_balance FROM customers WHERE id = $1', [customerId])).rows[0].current_balance);
    assert.equal(cbAfterCash, cbBeforeCash - 100, 'Cash return must decrease cashbox by 100');
    assert.equal(custAfterCash, custBeforeCash, 'Cash return must not alter customer balance');

    const ftRow = (
      await getPool().query(
        `SELECT type, related_doc_type, amount FROM financial_transactions WHERE related_doc_id = $1 AND related_doc_type = 'sales_return'`,
        [cashRetId]
      )
    ).rows[0];
    assert.ok(ftRow, 'Cash sales return must write a financial_transactions row');
    assert.equal(ftRow.type, 'sales_return_refund', 'Cash sales return refund must have type sales_return_refund, NOT expense');

    // Credit note (balance) return of 1 unit (100)
    const balRet = await req(baseUrl, 'POST', '/api/invoices/returns', {
      token: adminToken,
      body: {
        type: 'sales_return',
        originalInvoiceId: inv.id,
        warehouseId: mainWhId,
        refundType: 'balance',
        reason: 'اختبار إشعار دائن PG',
        items: [{ productId, unit: 'قطعة', unitFactor: 1, quantity: 1, unitPrice: 100 }],
      },
    });
    assert.ok([200, 201].includes(balRet.status), JSON.stringify(balRet.json));
    const cbAfterBal = Number((await getPool().query('SELECT current_balance FROM cashboxes WHERE id = $1', [cbMainId])).rows[0].current_balance);
    const custAfterBal = Number((await getPool().query('SELECT current_balance FROM customers WHERE id = $1', [customerId])).rows[0].current_balance);
    assert.equal(cbAfterBal, cbAfterCash, 'Credit note return must not touch cashbox');
    assert.equal(custAfterBal, custAfterCash - 100, 'Credit note return must credit customer balance by 100');

    // Confirm operating expenses table has zero entries from sales return
    const reportData = await loadFullReportDataset(adminUser);
    assert.ok(
      !(reportData.expenseIncomes || []).some((e) => String(e.category || '').includes('مرتجع مبيعات')),
      'Operating expenses must never contain sales return refunds'
    );
  });

  console.log(`\n[SUCCESS] Real PostgreSQL integration suite passed (${passed} checks).\n`);
} finally {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  setInjectedPool(null);
  await closePostgresPool().catch(() => {});
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
