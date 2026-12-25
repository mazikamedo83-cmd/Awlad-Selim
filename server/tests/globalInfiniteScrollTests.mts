import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { newDb } from 'pg-mem';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_inf_scroll_pg_'));
process.env.TEJARTY_DATA_DIR = TMP_DIR;
process.env.AWLAD_DATA_DIR = TMP_DIR;
process.env.DATABASE_URL = 'postgres://pgmem:local/tejarty_inf_scroll_test';
process.env.TEJARTY_REQUIRE_POSTGRES = 'false';
process.env.AWLAD_REQUIRE_POSTGRES = 'false';

const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { createApiApp } = await import('../app.js');
const { resetAllRateLimitsForTests } = await import('../middleware/auth.js');
const {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  clampPageSize,
  encodeCursor,
  decodeCursor,
  buildKeysetSqlPredicate,
  paginateArrayDeterministically,
} = await import('../utils/pagination.js');

function createPgMemPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  const pgAdapter = db.adapters.createPg();
  const MemPool = pgAdapter.Pool;
  const memPool = new MemPool();
  return {
    async query(sql: string, params?: any[]) {
      return memPool.query(sql, params);
    },
    async connect() {
      const client = await memPool.connect();
      return {
        query(sql: string, params?: any[]) {
          return client.query(sql, params);
        },
        release() {
          client.release();
        },
      };
    },
  };
}

async function req(
  baseUrl: string,
  method: string,
  urlPath: string,
  { token, body }: { token?: string; body?: any } = {}
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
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

console.log('\n=== TEJARTY STORE Global Infinite Scroll (pg-mem + RBAC + Static Audit) ===');

// ---------------------------------------------------------------------------
// 1. Pagination utility unit tests
// ---------------------------------------------------------------------------
assert.equal(DEFAULT_PAGE_SIZE, 30, 'DEFAULT_PAGE_SIZE must be 30');
assert.equal(MAX_PAGE_SIZE, 100, 'MAX_PAGE_SIZE must be 100');
assert.equal(clampPageSize(undefined), 30);
assert.equal(clampPageSize(-5), 30);
assert.equal(clampPageSize(500), 100);
assert.equal(clampPageSize(30), 30);

const cur = encodeCursor({ v: '2026-05-10', id: 'inv-42' });
assert.ok(cur && typeof cur === 'string');
assert.deepEqual(decodeCursor(cur), { v: '2026-05-10', id: 'inv-42' });
assert.equal(decodeCursor('not-valid-base64!!!'), null);
assert.equal(decodeCursor(''), null);

const pred = buildKeysetSqlPredicate({
  sortExpr: 'date',
  idExpr: 'id',
  sortDir: 'desc',
  cursor: { v: '2026-05-10', id: 'inv-42' },
  paramOffset: 1,
});
assert.equal(pred.sql, '(date < $2 OR (date = $2 AND id < $3))');
assert.deepEqual(pred.params, ['2026-05-10', 'inv-42']);

const sampleArr = Array.from({ length: 105 }, (_, i) => ({
  id: `row-${String(i + 1).padStart(3, '0')}`,
  date: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`,
  name: `Record ${i + 1}`,
}));
const seenUnit = new Set<string>();
let unitCursor: string | null = null;
const unitBatchSizes: number[] = [];
for (let step = 0; step < 10; step++) {
  const res = paginateArrayDeterministically({
    entity: 'sample',
    rows: sampleArr,
    limit: 30,
    cursor: (unitCursor ? decodeCursor(unitCursor) : null) as any,
    sortDir: 'desc',
    getSortValue: (x: any) => x.date,
    getId: (x: any) => x.id,
  });
  unitBatchSizes.push(res.items.length);
  for (const it of res.items) {
    assert.ok(!seenUnit.has(it.id), `Duplicate id in unit pagination: ${it.id}`);
    seenUnit.add(it.id);
  }
  if (!res.hasMore) {
    assert.equal(res.nextCursor, null);
    break;
  }
  unitCursor = res.nextCursor;
}
assert.deepEqual(unitBatchSizes, [30, 30, 30, 15]);
assert.equal(seenUnit.size, 105);
console.log('  [PASS] 1. Pagination utility unit tests (30->30->30->15, zero dupes/skips, invalid cursor resilience)');

// ---------------------------------------------------------------------------
// 2. Setup Express + pg-mem with 105+ rows across multiple entities
// ---------------------------------------------------------------------------
resetAllRateLimitsForTests();
const pool = createPgMemPool();
setInjectedPool(pool);
resetPgModeCache();
const initRes = await initializeSchema();
assert.equal(initRes.success, true, initRes.error || 'PG schema init failed');

const app = createApiApp();
const server = http.createServer(app);
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const addr = server.address();
const port = typeof addr === 'object' && addr ? addr.port : 0;
const baseUrl = `http://127.0.0.1:${port}`;

try {
  // Bootstrap admin
  const boot = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
    body: { fullName: 'المدير العام', username: 'admin', password: 'AdminPassword123!' },
  });
  assert.equal(boot.status, 201);
  const adminLogin = await req(baseUrl, 'POST', '/api/auth/login', {
    body: { username: 'admin', password: 'AdminPassword123!' },
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.json.accessToken;

  // Create warehouse + cashbox (if not already seeded by initializeSchema)
  await pool.query(
    `INSERT INTO warehouses (id, name, code, is_default, status) VALUES ($1, $2, $3, TRUE, 'active') ON CONFLICT (id) DO NOTHING`,
    ['wh-main', 'المخزن الرئيسي', 'WH-MAIN']
  );
  await pool.query(
    `INSERT INTO cashboxes (id, name, type, opening_balance, current_balance, is_default) VALUES ($1, $2, 'cashbox', 0, 0, TRUE) ON CONFLICT (id) DO NOTHING`,
    ['cb-main', 'الخزنة الرئيسية']
  );

  // Create users: rep, employee (no perms), customer A, customer B
  const repUserRes = await req(baseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: { fullName: 'مندوب أ', username: 'rep_a', password: 'RepPassword123!', role: 'representative' },
  });
  assert.equal(repUserRes.status, 201);
  const repUserId = repUserRes.json.user.id;

  const empUserRes = await req(baseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: {
      fullName: 'موظف محدود',
      username: 'emp_limited',
      password: 'EmpPassword123!',
      role: 'sales',
      permissions: {
        canViewSales: false,
        canCreateSale: false,
        canManageSales: false,
        canViewPurchases: false,
        canManagePurchases: false,
        canViewReports: false,
        canManageUsers: false,
        canManageCashboxes: false,
        canManageExpenses: false,
        canManageCustomers: false,
        canManageSuppliers: false,
        canManageProducts: false,
      },
    },
  });
  assert.equal(empUserRes.status, 201);

  const custAUserRes = await req(baseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: { fullName: 'عميل أ', username: 'cust_a', password: 'CustPassword123!', role: 'customer' },
  });
  assert.equal(custAUserRes.status, 201);
  const custAUserId = custAUserRes.json.user.id;

  const custBUserRes = await req(baseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: { fullName: 'عميل ب', username: 'cust_b', password: 'CustPassword123!', role: 'customer' },
  });
  assert.equal(custBUserRes.status, 201);
  const custBUserId = custBUserRes.json.user.id;

  // Lookup auto-created rep-a profile (created automatically by createAdminUser)
  const repRow = await pool.query(`SELECT id FROM representatives WHERE user_id = $1 LIMIT 1`, [repUserId]);
  const repAId = repRow.rows[0]?.id || 'rep-a';
  if (!repRow.rows[0]) {
    await pool.query(
      `INSERT INTO representatives (id, code, user_id, name, phone, status) VALUES ($1, $2, $3, $4, $5, 'active')`,
      ['rep-a', 'REP-A', repUserId, 'مندوب أ', '01000000011']
    );
  }
  await pool.query(
    `INSERT INTO representatives (id, code, user_id, name, phone, status) VALUES ($1, $2, NULL, $3, $4, 'active') ON CONFLICT (id) DO NOTHING`,
    ['rep-b', 'REP-B', 'مندوب ب', '01000000012']
  );

  // Lookup auto-created customer profiles for cust_a / cust_b
  const custARow = await pool.query(`SELECT id FROM customers WHERE user_id = $1 LIMIT 1`, [custAUserId]);
  const custBRow = await pool.query(`SELECT id FROM customers WHERE user_id = $1 LIMIT 1`, [custBUserId]);
  const existingCustAId = custARow.rows[0]?.id || null;
  const existingCustBId = custBRow.rows[0]?.id || null;
  const custAId = existingCustAId || 'cust-001';
  const custBId = existingCustBId || 'cust-002';
  if (existingCustAId) {
    await pool.query(`UPDATE customers SET assigned_rep_id = $1, name = $2 WHERE id = $3`, [repAId, 'عميل أ', existingCustAId]);
  }
  if (existingCustBId) {
    await pool.query(`UPDATE customers SET assigned_rep_id = $1, name = $2 WHERE id = $3`, ['rep-b', 'عميل ب', existingCustBId]);
  }
  const preExistingCustomers = (existingCustAId ? 1 : 0) + (existingCustBId ? 1 : 0);

  // Seed enough additional customers so total = 105 (40 assigned to repAId)
  const targetRepAAdditional = Math.max(0, 40 - (existingCustAId ? 1 : 0));
  const totalToInsert = 105 - preExistingCustomers;
  for (let i = 1; i <= totalToInsert; i++) {
    const num = i + preExistingCustomers;
    const pad = String(num).padStart(3, '0');
    const assignedRep = i <= targetRepAAdditional ? repAId : 'rep-b';
    const userId = !existingCustAId && i === 1 ? custAUserId : !existingCustBId && i === 2 ? custBUserId : null;
    const day = new Date(Date.UTC(2026, 0, 1 + (num - 1)));
    await pool.query(
      `INSERT INTO customers (id, code, user_id, assigned_rep_id, name, phone, status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'active', $7)`,
      [
        `cust-${pad}`,
        `C-${pad}`,
        userId,
        assignedRep,
        num === 103 ? 'عميل نادر للبحث ١٠٣' : `عميل رقم ${pad}`,
        `011${String(num).padStart(8, '0')}`,
        day.toISOString(),
      ]
    );
  }

  // Seed 105 products
  for (let i = 1; i <= 105; i++) {
    const pad = String(i).padStart(3, '0');
    const day = new Date(Date.UTC(2026, 0, 1 + (i - 1)));
    await pool.query(
      `INSERT INTO products (id, code, name, category, base_unit, purchase_price, selling_price, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8, $8)`,
      [
        `prod-${pad}`,
        `P-${pad}`,
        i === 103 ? 'صنف مميز للبحث رقم 103' : `صنف رقم ${pad}`,
        i % 2 === 0 ? 'مجموعة أ' : 'مجموعة ب',
        'قطعة',
        50 + i, // confidential purchase price!
        100 + i * 2,
        day.toISOString(),
      ]
    );
  }

  // Seed 105 sales invoices + 35 purchase invoices
  for (let i = 1; i <= 105; i++) {
    const pad = String(i).padStart(3, '0');
    const dateStr = new Date(Date.UTC(2026, 0, 1 + (i - 1))).toISOString().slice(0, 10);
    const createdStr = new Date(Date.UTC(2026, 0, 1 + (i - 1), 10, 0, 0)).toISOString();
    const custId = i <= 25 ? custAId : i <= 50 ? custBId : `cust-${pad}`;
    const repId = i <= 40 ? repAId : 'rep-b';
    await pool.query(
      `INSERT INTO invoices (
         id, invoice_number, type, date, customer_id, customer_name,
         representative_id, representative_name, warehouse_id, warehouse_name,
         subtotal, grand_total, paid_amount, remaining_amount, payment_type, cashbox_id,
         created_by, created_at
       ) VALUES ($1,$2,'sales',$3,$4,$5,$6,$7,'wh-main','المخزن الرئيسي',$8,$8,$8,0,'cash','cb-main','admin',$9)`,
      [
        `sinv-${pad}`,
        i === 103 ? 'INV-SPECIAL-103' : `SINV-${pad}`,
        dateStr,
        custId,
        custId === custAId ? 'عميل أ' : `عميل ${pad}`,
        repId,
        repId === repAId ? 'مندوب أ' : 'مندوب ب',
        100 + i,
        createdStr,
      ]
    );
  }
  for (let i = 1; i <= 35; i++) {
    const pad = String(i).padStart(3, '0');
    const dateStr = new Date(Date.UTC(2026, 1, 1 + (i - 1))).toISOString().slice(0, 10);
    await pool.query(
      `INSERT INTO invoices (
         id, invoice_number, type, date, warehouse_id, warehouse_name,
         subtotal, grand_total, paid_amount, remaining_amount, payment_type, cashbox_id,
         created_by, created_at
       ) VALUES ($1,$2,'purchase',$3,'wh-main','المخزن الرئيسي',$4,$4,$4,0,'cash','cb-main','admin',$5)`,
      [`pinv-${pad}`, `PINV-${pad}`, dateStr, 500 + i, `${dateStr}T09:00:00.000Z`]
    );
  }

  // Seed 45 customer orders (25 for custAId, 20 for custBId)
  for (let i = 1; i <= 45; i++) {
    const pad = String(i).padStart(3, '0');
    const isA = i <= 25;
    const ts = new Date(Date.UTC(2026, 2, 1 + (i - 1))).toISOString();
    await pool.query(
      `INSERT INTO customer_item_orders (
         id, request_number, customer_id, user_id, customer_name, total_amount, status, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,'pending',$7,$7)`,
      [
        `ord-${pad}`,
        `ORD-${pad}`,
        isA ? custAId : custBId,
        isA ? custAUserId : custBUserId,
        isA ? 'عميل أ' : 'عميل ب',
        200 + i,
        ts,
      ]
    );
  }

  // Seed 105 stock movements
  for (let i = 1; i <= 105; i++) {
    const pad = String(i).padStart(3, '0');
    const dateStr = new Date(Date.UTC(2026, 0, 1 + (i - 1))).toISOString().slice(0, 10);
    await pool.query(
      `INSERT INTO stock_movements (
         id, movement_number, date, product_id, product_name, warehouse_id, warehouse_name,
         movement_type, quantity, unit, unit_cost, created_by, created_at
       ) VALUES ($1,$2,$3,'prod-001','صنف رقم 001','wh-main','المخزن الرئيسي','in',5,'قطعة',50,'admin',$4)`,
      [`sm-${pad}`, `SM-${pad}`, dateStr, `${dateStr}T11:00:00.000Z`]
    );
  }

  // Seed 105 financial transactions
  for (let i = 1; i <= 105; i++) {
    const pad = String(i).padStart(3, '0');
    const dateStr = new Date(Date.UTC(2026, 0, 1 + (i - 1))).toISOString().slice(0, 10);
    await pool.query(
      `INSERT INTO financial_transactions (
         id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after, created_by, created_at
       ) VALUES ($1,$2,$3,'sale_receipt',$4,'cb-main','الخزنة الرئيسية',$4,'admin',$5)`,
      [`ft-${pad}`, `FT-${pad}`, dateStr, 100 + i, `${dateStr}T12:00:00.000Z`]
    );
  }

  // Seed 105 audit logs
  for (let i = 1; i <= 105; i++) {
    const pad = String(i).padStart(3, '0');
    const ts = new Date(Date.UTC(2026, 0, 1 + (i - 1), 13, 0, 0)).toISOString();
    await pool.query(
      `INSERT INTO audit_logs (id, timestamp, user_id, user_name, action, module, notes)
       VALUES ($1,$2,$3,'admin',$4,'sales',$5)`,
      [`aud-${pad}`, ts, 'u-admin', i === 103 ? 'SPECIAL_AUDIT_103' : `ACTION_${pad}`, `Note ${pad}`]
    );
  }

  // Login non-admin users
  const repLogin = await req(baseUrl, 'POST', '/api/auth/login', {
    body: { username: 'rep_a', password: 'RepPassword123!' },
  });
  const repToken = repLogin.json.accessToken;

  const empLogin = await req(baseUrl, 'POST', '/api/auth/login', {
    body: { username: 'emp_limited', password: 'EmpPassword123!' },
  });
  const empToken = empLogin.json.accessToken;

  const custALogin = await req(baseUrl, 'POST', '/api/auth/login', {
    body: { username: 'cust_a', password: 'CustPassword123!' },
  });
  const custAToken = custALogin.json.accessToken;

  // -------------------------------------------------------------------------
  // 3. Unauthenticated request blocked with 401
  // -------------------------------------------------------------------------
  const unauth = await req(baseUrl, 'GET', '/api/records/sales_invoices');
  assert.equal(unauth.status, 401, 'Unauthenticated /api/records must return 401');
  console.log('  [PASS] 2. Unauthenticated /api/records/sales_invoices blocked (401)');

  // -------------------------------------------------------------------------
  // 4. Cursor pagination 30 -> 30 -> 30 -> 15 on 5 entities (zero dupes/skips)
  // -------------------------------------------------------------------------
  async function walkAllBatches(entity: string, token: string, extraQuery = '') {
    const all: any[] = [];
    const seen = new Set<string>();
    const sizes: number[] = [];
    let cursor: string | null = null;
    let totalReported = 0;

    for (let i = 0; i < 10; i++) {
      const qs = new URLSearchParams();
      if (cursor) qs.set('cursor', cursor);
      if (extraQuery) {
        const extra = new URLSearchParams(extraQuery);
        extra.forEach((v, k) => qs.set(k, v));
      }
      const qStr = qs.toString() ? `?${qs.toString()}` : '';
      const t0 = performance.now();
      const res = await req(baseUrl, 'GET', `/api/records/${entity}${qStr}`, { token });
      const elapsedMs = performance.now() - t0;
      assert.equal(res.status, 200, `${entity} failed: ${res.status} ${JSON.stringify(res.json)}`);
      assert.ok(elapsedMs < 1000, `${entity} batch took too long: ${elapsedMs.toFixed(1)}ms`);
      assert.equal(res.json.ok, true);
      assert.equal(res.json.limit, 30, `Default limit for ${entity} must be 30`);
      totalReported = res.json.total;
      sizes.push(res.json.items.length);
      for (const row of res.json.items) {
        assert.ok(!seen.has(row.id), `Duplicate row id=${row.id} in ${entity}`);
        seen.add(row.id);
        all.push(row);
      }
      if (!res.json.hasMore) {
        assert.equal(res.json.nextCursor, null);
        break;
      }
      assert.ok(res.json.nextCursor, `Expected nextCursor while hasMore=true for ${entity}`);
      cursor = res.json.nextCursor;
    }
    return { all, sizes, totalReported };
  }

  for (const entity of ['sales_invoices', 'customers', 'products', 'stock_movements', 'financial_transactions', 'audit_logs']) {
    const walk = await walkAllBatches(entity, adminToken);
    if (entity === 'audit_logs') {
      const cntRes = await pool.query('SELECT COUNT(*)::int AS cnt FROM audit_logs');
      const actualTotal = Number(cntRes.rows[0].cnt);
      assert.ok(actualTotal >= 105, `audit_logs expected >= 105 rows, got ${actualTotal}`);
      assert.equal(walk.totalReported, actualTotal);
      assert.equal(walk.all.length, actualTotal);
      assert.equal(walk.sizes[0], 30);
      assert.equal(walk.sizes[1], 30);
      assert.equal(walk.sizes[2], 30);
      assert.equal(walk.sizes.reduce((a, b) => a + b, 0), actualTotal);
    } else {
      assert.deepEqual(walk.sizes, [30, 30, 30, 15], `${entity} batch sizes mismatch`);
      assert.equal(walk.totalReported, 105, `${entity} total mismatch`);
      assert.equal(walk.all.length, 105, `${entity} loaded count mismatch`);
    }
  }
  console.log('  [PASS] 3. Cursor pagination 30->30->30->15 verified across 6 PG entities (zero dupes, zero skips, <1s/batch)');

  // -------------------------------------------------------------------------
  // 5. Server-side search finds old record #103 not in first batch
  // -------------------------------------------------------------------------
  const searchInv = await req(baseUrl, 'GET', '/api/records/sales_invoices?search=INV-SPECIAL-103', { token: adminToken });
  assert.equal(searchInv.status, 200);
  assert.equal(searchInv.json.total, 1);
  assert.equal(searchInv.json.items[0].invoiceNumber, 'INV-SPECIAL-103');

  const searchProd = await req(baseUrl, 'GET', '/api/records/products?search=103', { token: adminToken });
  assert.equal(searchProd.status, 200);
  assert.ok(searchProd.json.items.some((p: any) => p.id === 'prod-103'));

  const searchAudit = await req(baseUrl, 'GET', '/api/records/audit_logs?search=SPECIAL_AUDIT_103', { token: adminToken });
  assert.equal(searchAudit.status, 200);
  assert.equal(searchAudit.json.total, 1);
  console.log('  [PASS] 4. Server-side search finds record #103 across full PG database');

  // -------------------------------------------------------------------------
  // 6. Server-side date range filter & sorting (asc vs desc)
  // -------------------------------------------------------------------------
  const dateFilter = await req(
    baseUrl,
    'GET',
    '/api/records/sales_invoices?dateFrom=2026-01-10&dateTo=2026-01-20',
    { token: adminToken }
  );
  assert.equal(dateFilter.status, 200);
  assert.equal(dateFilter.json.total, 11);
  for (const row of dateFilter.json.items) {
    assert.ok(row.date >= '2026-01-10' && row.date <= '2026-01-20');
  }

  const ascWalk = await walkAllBatches('sales_invoices', adminToken, 'sortBy=date&sortDir=asc');
  assert.equal(ascWalk.all.length, 105);
  assert.ok(ascWalk.all[0].date <= ascWalk.all[ascWalk.all.length - 1].date);
  for (let i = 1; i < ascWalk.all.length; i++) {
    assert.ok(ascWalk.all[i - 1].date <= ascWalk.all[i].date, 'ASC sort order broken across cursor boundary');
  }
  console.log('  [PASS] 5. Server-side date range filter & ASC/DESC sorting verified across cursor boundaries');

  // -------------------------------------------------------------------------
  // 7. Strict RBAC & isolation (customer, representative, limited employee)
  // -------------------------------------------------------------------------
  const custInvoices = await req(baseUrl, 'GET', '/api/records/sales_invoices', { token: custAToken });
  assert.equal(custInvoices.status, 200);
  assert.equal(custInvoices.json.total, 25, 'Customer A must see ONLY own 25 sales invoices');
  assert.ok(custInvoices.json.items.every((r: any) => r.customerId === custAId));

  const custOrders = await req(baseUrl, 'GET', '/api/records/customer_orders', { token: custAToken });
  assert.equal(custOrders.status, 200);
  assert.equal(custOrders.json.total, 25, 'Customer A must see ONLY own 25 orders');

  const custProds = await req(baseUrl, 'GET', '/api/records/products', { token: custAToken });
  assert.equal(custProds.status, 200);
  assert.equal(custProds.json.items.length, 30);
  assert.ok(custProds.json.items.every((p: any) => p.purchasePrice === undefined), 'Customer must NOT see purchasePrice');

  for (const blocked of ['audit_logs', 'purchase_invoices', 'financial_transactions', 'customers', 'users']) {
    const r = await req(baseUrl, 'GET', `/api/records/${blocked}`, { token: custAToken });
    assert.equal(r.status, 403, `Customer must receive 403 on ${blocked}`);
  }

  const repCustomers = await walkAllBatches('customers', repToken);
  assert.equal(repCustomers.totalReported, 40, 'Rep A must see ONLY assigned 40 customers');
  assert.deepEqual(repCustomers.sizes, [30, 10]);

  const repProds = await req(baseUrl, 'GET', '/api/records/products', { token: repToken });
  assert.equal(repProds.status, 200);
  assert.ok(repProds.json.items.every((p: any) => p.purchasePrice === undefined), 'Rep must NOT see purchasePrice');

  for (const blocked of ['audit_logs', 'users', 'financial_transactions']) {
    const r = await req(baseUrl, 'GET', `/api/records/${blocked}`, { token: repToken });
    assert.equal(r.status, 403, `Representative must receive 403 on ${blocked}`);
  }

  for (const blocked of ['sales_invoices', 'audit_logs', 'financial_transactions', 'users']) {
    const r = await req(baseUrl, 'GET', `/api/records/${blocked}`, { token: empToken });
    assert.equal(r.status, 403, `Limited employee must receive 403 on ${blocked}`);
  }

  const entitiesCust = await req(baseUrl, 'GET', '/api/records', { token: custAToken });
  assert.equal(entitiesCust.status, 200);
  assert.ok(!entitiesCust.json.entities.includes('audit_logs'));
  assert.ok(!entitiesCust.json.entities.includes('users'));
  console.log('  [PASS] 6. Strict RBAC isolation & cost redaction verified (admin, rep, employee, customer)');

  // -------------------------------------------------------------------------
  // 8. Static source checks (defaults = 30, no manual pagination buttons)
  // -------------------------------------------------------------------------
  const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

  const hookSrc = read('src/hooks/useInfiniteDataList.ts');
  assert.match(hookSrc, /DEFAULT_INFINITE_BATCH_SIZE\s*=\s*30/);

  const sentinelSrc = read('src/components/common/InfiniteScrollSentinel.tsx');
  assert.ok(!sentinelSrc.includes('الصفحة التالية'), 'Sentinel must not have Next Page button');
  assert.ok(!sentinelSrc.includes('الصفحة السابقة'), 'Sentinel must not have Prev Page button');
  assert.ok(!sentinelSrc.includes('عرض المزيد'), 'Sentinel must not have Load More button');

  const tableSrc = read('src/components/common/UnifiedDataTable.tsx');
  assert.match(tableSrc, /defaultPageSize\s*=\s*DEFAULT_INFINITE_BATCH_SIZE/);
  assert.ok(tableSrc.includes('serverHasMore'), 'UnifiedDataTable must support server-side infinite scroll');

  const reportsSrc = read('src/components/modules/reports/ReportsView.tsx');
  assert.match(reportsSrc, /REPORT_BATCH_SIZE\s*=\s*30/);

  const repPortalSrc = read('src/components/modules/mobile/RepPortal.tsx');
  assert.match(repPortalSrc, /REP_REPORT_BATCH_SIZE\s*=\s*30/);

  for (const wrappedFile of [
    'src/components/modules/treasury/TreasuryHubView.tsx',
    'src/components/modules/sync/SendReceiveView.tsx',
    'src/components/modules/representatives/TransferOrderLedgerModal.tsx',
    'src/components/modules/representatives/UnifiedRepStatementView.tsx',
    'src/components/modules/customers/SalesRoutesModal.tsx',
    'src/components/modules/customers/CustomerActivationRequestsModal.tsx',
    'src/components/modules/mobile/CustomerPortal.tsx',
    'src/components/modules/mobile/CustomerPaymentPlanScreen.tsx',
    'src/components/modules/reports/StoreAnalyticsPanel.tsx',
    'src/components/modules/cheques/ScheduledCollectionPanel.tsx',
  ]) {
    const src = read(wrappedFile);
    assert.ok(
      src.includes('InfiniteScrollSection') || src.includes('useCursorEndpointPagination'),
      `${wrappedFile} must use InfiniteScrollSection or useCursorEndpointPagination`
    );
  }

  console.log('  [PASS] 7. Static audit verified (batchSize=30, zero manual pagination controls, all modules wrapped)');
  console.log('\nALL GLOBAL INFINITE SCROLL TESTS PASSED!\n');
} finally {
  server.close();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
}
