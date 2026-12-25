import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { newDb } from 'pg-mem';

const TMP_DIR_PG = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_inf_gap_pg_'));
process.env.TEJARTY_DATA_DIR = TMP_DIR_PG;
process.env.AWLAD_DATA_DIR = TMP_DIR_PG;
process.env.DATABASE_URL = 'postgres://pgmem:local/tejarty_inf_gap_test';
process.env.TEJARTY_REQUIRE_POSTGRES = 'false';
process.env.AWLAD_REQUIRE_POSTGRES = 'false';

const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { createApiApp } = await import('../app.js');
const { resetAllRateLimitsForTests } = await import('../middleware/auth.js');
const { readJsonDatabase, writeJsonDatabase } = await import('../db/jsonLedger.js');
const {
  isLocalPendingRecord,
  mergeServerAndLocalRecords,
} = await import('../../src/hooks/useServerRecordsInfiniteScroll.ts');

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

async function collectAllPages(
  baseUrl: string,
  entity: string,
  token: string,
  extraQs = ''
): Promise<{ ids: string[]; batchSizes: number[]; total: number; items: any[] }> {
  const seen = new Set<string>();
  const ids: string[] = [];
  const items: any[] = [];
  const batchSizes: number[] = [];
  let cursor: string | null = null;
  let total = 0;

  for (let i = 0; i < 20; i++) {
    const q = new URLSearchParams(extraQs);
    if (!q.has('limit')) q.set('limit', '30');
    if (cursor) q.set('cursor', cursor);
    const res = await req(baseUrl, 'GET', `/api/records/${entity}?${q.toString()}`, { token });
    assert.equal(res.status, 200, `Expected 200 for ${entity} page ${i + 1}, got ${res.status}: ${JSON.stringify(res.json)}`);
    assert.equal(res.json.ok, true);
    if (i === 0) total = Number(res.json.total);
    batchSizes.push(res.json.items.length);
    for (const row of res.json.items) {
      const id = String(row.id ?? row.deviceId ?? '');
      assert.ok(id, `Row missing stable id in ${entity}`);
      assert.ok(!seen.has(id), `Duplicate row id ${id} in ${entity}`);
      seen.add(id);
      ids.push(id);
      items.push(row);
    }
    if (!res.json.hasMore) {
      assert.equal(res.json.nextCursor, null, `nextCursor must be null when hasMore=false on ${entity}`);
      break;
    }
    assert.ok(res.json.nextCursor, `nextCursor must be present when hasMore=true on ${entity}`);
    cursor = res.json.nextCursor;
  }
  return { ids, batchSizes, total, items };
}

function hasAnyCostKey(obj: any): boolean {
  if (!obj || typeof obj !== 'object') return false;
  const forbidden = new Set([
    'purchasePrice',
    'purchase_price',
    'purchasePriceAtTime',
    'purchase_price_at_time',
    'unitCost',
    'unit_cost',
    'costPrice',
    'profit',
    'margin',
  ]);
  for (const [k, v] of Object.entries(obj)) {
    if (forbidden.has(k)) return true;
    if (Array.isArray(v)) {
      if (v.some((child) => hasAnyCostKey(child))) return true;
    } else if (v && typeof v === 'object') {
      if (hasAnyCostKey(v)) return true;
    }
  }
  return false;
}

console.log('\n=== TEJARTY STORE Infinite Scroll Gap Closure Tests (pg-mem + JSON Fallback + Offline Merge) ===');

// ---------------------------------------------------------------------------
// 1. Offline / Hybrid conflict-safe merge unit tests
// ---------------------------------------------------------------------------
{
  type TestMergeRow = {
    id: string;
    name: string;
    version?: number;
    updatedAt: string;
    _pendingSync?: boolean;
    syncStatus?: string;
  };
  const serverRows: TestMergeRow[] = [
    { id: 'srv-1', name: 'Server One v1', version: 1, updatedAt: '2026-06-01T10:00:00.000Z' },
    { id: 'srv-2', name: 'Server Two v3', version: 3, updatedAt: '2026-06-02T10:00:00.000Z' },
    { id: 'srv-3', name: 'Server Three v1', version: 1, updatedAt: '2026-06-03T10:00:00.000Z' },
  ];
  const localRows: TestMergeRow[] = [
    { id: 'LOC-999', name: 'Offline Created Invoice', updatedAt: '2026-06-04T10:00:00.000Z' },
    { id: 'srv-1', name: 'Local Edited One (pending)', _pendingSync: true, version: 1, updatedAt: '2026-06-01T12:00:00.000Z' },
    { id: 'srv-2', name: 'Stale Local Two v2', version: 2, updatedAt: '2026-06-02T09:00:00.000Z' },
    { id: 'srv-3', name: 'Newer Local Three v2', version: 2, updatedAt: '2026-06-03T11:00:00.000Z' },
    { id: 'pending-flag', name: 'Queued Row', syncStatus: 'pending', updatedAt: '2026-06-04T11:00:00.000Z' },
  ];

  assert.equal(isLocalPendingRecord(localRows[0]), true);
  assert.equal(isLocalPendingRecord(localRows[1]), true);
  assert.equal(isLocalPendingRecord(localRows[2]), false);
  assert.equal(isLocalPendingRecord(localRows[4]), true);

  const merged = mergeServerAndLocalRecords<TestMergeRow>({
    serverItems: serverRows,
    localItems: localRows,
    getKey: (r) => r.id,
  });

  const ids = merged.items.map((r) => r.id);
  assert.equal(ids.length, new Set(ids).size, 'Merged records must have zero duplicates');
  assert.deepEqual(ids, ['LOC-999', 'pending-flag', 'srv-1', 'srv-2', 'srv-3']);
  assert.equal(merged.items.find((r) => r.id === 'srv-1')?.name, 'Local Edited One (pending)', 'Pending local edit must not be overwritten');
  assert.equal(merged.items.find((r) => r.id === 'srv-2')?.name, 'Server Two v3', 'Newer server version must win over stale local row');
  assert.equal(merged.items.find((r) => r.id === 'srv-3')?.name, 'Newer Local Three v2', 'Strictly newer local version must not be overwritten');
  assert.equal(merged.preservedPendingCount, 3, 'Should count LOC-999, pending-flag, and srv-1 as preserved pending records');
  console.log('  [PASS] 1. Offline -> online hybrid merge (zero dupes, LOC-* preserved, newer local never overwritten)');
}

// ---------------------------------------------------------------------------
// 2. PostgreSQL-mode (pg-mem) tests across all 56 registered entities + new entities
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
  // Unauthenticated check
  const unauth = await req(baseUrl, 'GET', '/api/records/sales_invoices');
  assert.equal(unauth.status, 401, 'Unauthenticated request must return 401');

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

  // Create warehouse & cashbox
  await pool.query(
    `INSERT INTO warehouses (id, name, code, is_default, status) VALUES ($1, $2, $3, TRUE, 'active') ON CONFLICT (id) DO NOTHING`,
    ['wh-main', 'المخزن الرئيسي', 'WH-MAIN']
  );
  await pool.query(
    `INSERT INTO warehouses (id, name, code, is_default, status) VALUES ($1, $2, $3, FALSE, 'active') ON CONFLICT (id) DO NOTHING`,
    ['wh-rep-a', 'سيارة مندوب أ', 'WH-REPA']
  );
  await pool.query(
    `INSERT INTO warehouses (id, name, code, is_default, status) VALUES ($1, $2, $3, FALSE, 'active') ON CONFLICT (id) DO NOTHING`,
    ['wh-rep-b', 'سيارة مندوب ب', 'WH-REPB']
  );
  await pool.query(
    `INSERT INTO cashboxes (id, name, type, opening_balance, current_balance, is_default) VALUES ($1, $2, 'cashbox', 0, 0, TRUE) ON CONFLICT (id) DO NOTHING`,
    ['cb-main', 'الخزنة الرئيسية']
  );

  // Create users for all 4 roles
  const repUserA = await req(baseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: { fullName: 'مندوب أ', username: 'rep_a', password: 'RepPassword123!', role: 'representative' },
  });
  assert.equal(repUserA.status, 201);
  const repUserAId = repUserA.json.user.id;

  const repUserB = await req(baseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: { fullName: 'مندوب ب', username: 'rep_b', password: 'RepPassword123!', role: 'representative' },
  });
  assert.equal(repUserB.status, 201);
  const repUserBId = repUserB.json.user.id;

  const empRes = await req(baseUrl, 'POST', '/api/admin/users', {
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
        canViewCustomers: false,
        canManageSuppliers: false,
        canViewSuppliers: false,
        canManageInventory: false,
        canViewInventoryData: false,
        canManageWarehouses: false,
        canManageEmployees: false,
        canManageSettings: false,
        canViewPersonalAccounts: false,
        canViewDeletedInvoices: false,
        canView: false,
      },
    },
  });
  assert.equal(empRes.status, 201);
  const empUserId = empRes.json.user.id;

  const custUserA = await req(baseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: { fullName: 'عميل أ', username: 'cust_a', password: 'CustPassword123!', role: 'customer' },
  });
  assert.equal(custUserA.status, 201);
  const custUserAId = custUserA.json.user.id;

  const repLogin = await req(baseUrl, 'POST', '/api/auth/login', {
    body: { username: 'rep_a', password: 'RepPassword123!' },
  });
  const empLogin = await req(baseUrl, 'POST', '/api/auth/login', {
    body: { username: 'emp_limited', password: 'EmpPassword123!' },
  });
  const custLogin = await req(baseUrl, 'POST', '/api/auth/login', {
    body: { username: 'cust_a', password: 'CustPassword123!' },
  });
  const repToken = repLogin.json.accessToken;
  const empToken = empLogin.json.accessToken;
  const custToken = custLogin.json.accessToken;

  // Reuse auto-provisioned rep/customer profiles (or insert if absent)
  const existingRepA = await pool.query(`SELECT id FROM representatives WHERE user_id = $1`, [repUserAId]);
  let repAId = existingRepA.rows[0]?.id;
  if (repAId) {
    await pool.query(`UPDATE representatives SET warehouse_id = 'wh-rep-a', status = 'active' WHERE id = $1`, [repAId]);
  } else {
    repAId = 'rep-a';
    await pool.query(`INSERT INTO representatives (id, code, user_id, name, warehouse_id, status) VALUES ('rep-a', 'REP-A', $1, 'مندوب أ', 'wh-rep-a', 'active')`, [repUserAId]);
  }

  const existingRepB = await pool.query(`SELECT id FROM representatives WHERE user_id = $1`, [repUserBId]);
  let repBId = existingRepB.rows[0]?.id;
  if (repBId) {
    await pool.query(`UPDATE representatives SET warehouse_id = 'wh-rep-b', status = 'active' WHERE id = $1`, [repBId]);
  } else {
    repBId = 'rep-b';
    await pool.query(`INSERT INTO representatives (id, code, user_id, name, warehouse_id, status) VALUES ('rep-b', 'REP-B', $1, 'مندوب ب', 'wh-rep-b', 'active')`, [repUserBId]);
  }

  const existingCustA = await pool.query(`SELECT id FROM customers WHERE user_id = $1`, [custUserAId]);
  let custAId = existingCustA.rows[0]?.id;
  if (custAId) {
    await pool.query(`UPDATE customers SET assigned_rep_id = $2, account_status = 'active', status = 'active' WHERE id = $1`, [custAId, repAId]);
  } else {
    custAId = 'cust-a';
    await pool.query(`INSERT INTO customers (id, code, name, phone, user_id, assigned_rep_id, account_status, status) VALUES ('cust-a', 'C-A', 'عميل أ', '01000000001', $1, $2, 'active', 'active')`, [custUserAId, repAId]);
  }

  await pool.query(
    `INSERT INTO customers (id, code, name, phone, user_id, assigned_rep_id, account_status, status) VALUES
      ('cust-b', 'C-B', 'عميل ب', '01000000002', NULL, $1, 'pending_activation', 'active')
     ON CONFLICT (id) DO NOTHING`,
    [repBId]
  );
  await pool.query(
    `INSERT INTO suppliers (id, code, name, phone, status) VALUES ('sup-1', 'S-1', 'مورد رئيسي', '01100000001', 'active')`
  );
  await pool.query(
    `INSERT INTO products (id, code, name, category, base_unit, selling_price, purchase_price, status) VALUES
      ('prod-1', 'P-001', 'منتج نشط', 'عام', 'قطعة', 100, 70, 'active'),
      ('prod-2', 'P-002', 'منتج مخفي', 'عام', 'قطعة', 150, 95, 'inactive')`
  );

  // Confirm all 56 entities respond 200 for Admin
  const metaRes = await req(baseUrl, 'GET', '/api/records', { token: adminToken });
  assert.equal(metaRes.status, 200);
  const allEntities: string[] = metaRes.json.entities;
  assert.ok(allEntities.length >= 56, `Expected >= 56 entities, got ${allEntities.length}`);
  for (const entity of allEntities) {
    const r = await req(baseUrl, 'GET', `/api/records/${entity}?limit=30`, { token: adminToken });
    assert.equal(r.status, 200, `Entity ${entity} failed for admin with ${r.status}: ${JSON.stringify(r.json)}`);
    assert.equal(r.json.ok, true);
    assert.ok(Array.isArray(r.json.items));
  }
  console.log(`  [PASS] 2. All ${allEntities.length} registered entities return HTTP 200 for admin on pg-mem`);

  const baselineCounts: Record<string, number> = {};
  for (const e of ['quotes', 'sales_return_requests', 'identities', 'pairing_tokens', 'migration_logs']) {
    const pre = await req(baseUrl, 'GET', `/api/records/${e}?limit=30`, { token: adminToken });
    baselineCounts[e] = Number(pre.json?.total || 0);
  }

  // Seed 105 invoices (105 quotes + 105 sales invoices + 105 sales_return_requests + 105 identities + 105 pairing_tokens + 105 migration_logs)
  for (let i = 1; i <= 105; i++) {
    const pad = String(i).padStart(3, '0');
    const day = String(((i - 1) % 28) + 1).padStart(2, '0');
    const month = i <= 50 ? '01' : i <= 80 ? '02' : '03';
    const dt = `2026-${month}-${day}`;
    const ts = `${dt}T${String(i % 24).padStart(2, '0')}:15:00.000Z`;
    const isRepA = i <= 40;
    const isCustA = i <= 35;
    const invId = `inv-${pad}`;

    await pool.query(
      `INSERT INTO invoices (id, invoice_number, type, date, customer_id, customer_name, representative_id, representative_name, warehouse_id, warehouse_name, payment_type, cashbox_id, created_by, created_by_user_id, grand_total, paid_amount, remaining_amount, status, created_at)
       VALUES ($1, $2, 'sales', $3, $4, $5, $6, $7, 'wh-main', 'المخزن الرئيسي', 'cash', 'cb-main', 'المدير العام', $8, $9, $9, 0, $10, $11)`,
      [
        invId,
        `SAL-${pad}`,
        dt,
        isCustA ? custAId : 'cust-b',
        isCustA ? 'عميل أ' : 'عميل ب',
        isRepA ? repAId : repBId,
        isRepA ? 'مندوب أ' : 'مندوب ب',
        isRepA ? repUserAId : repUserBId,
        100 + i,
        i === 103 ? 'draft' : 'confirmed',
        ts,
      ]
    );

    await pool.query(
      `INSERT INTO invoices (id, invoice_number, type, date, customer_id, customer_name, representative_id, representative_name, warehouse_id, warehouse_name, payment_type, cashbox_id, created_by, created_by_user_id, grand_total, paid_amount, remaining_amount, status, notes, created_at)
       VALUES ($1, $2, 'quote', $3, $4, $5, $6, $7, 'wh-main', 'المخزن الرئيسي', 'credit', 'cb-main', 'المدير العام', $8, $9, 0, $9, 'draft', $10, $11)`,
      [
        `qt-${pad}`,
        `QT-${pad}`,
        dt,
        isCustA ? custAId : 'cust-b',
        isCustA ? 'عميل أ' : 'عميل ب',
        isRepA ? repAId : repBId,
        isRepA ? 'مندوب أ' : 'مندوب ب',
        isRepA ? repUserAId : repUserBId,
        200 + i,
        i === 103 ? 'OLD_QUOTE_TARGET_103' : 'عرض سعر',
        ts,
      ]
    );

    await pool.query(
      `INSERT INTO sales_return_requests (id, request_number, date, original_invoice_id, original_invoice_number, customer_id, customer_name, warehouse_id, representative_id, requested_by_user_id, requested_by_name, grand_total, reason, status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'wh-main', $8, $9, 'مستخدم', $10, $11, $12, $13)`,
      [
        `srr-${pad}`,
        `SRR-${pad}`,
        dt,
        invId,
        `SAL-${pad}`,
        isCustA ? custAId : 'cust-b',
        isCustA ? 'عميل أ' : 'عميل ب',
        isRepA ? repAId : repBId,
        isRepA ? repUserAId : repUserBId,
        50 + i,
        i === 103 ? 'OLD_RETURN_103' : 'تالف',
        i <= 20 ? 'approved' : 'pending',
        ts,
      ]
    );

    await pool.query(
      `INSERT INTO identities (id, identity_type, full_name, primary_phone, status, created_at)
       VALUES ($1, 'person', $2, $3, 'active', $4)`,
      [`idn-${pad}`, i === 103 ? 'هوية تاريخية نادرة 103' : `هوية رقم ${pad}`, `0120000${pad}`, ts]
    );

    await pool.query(
      `INSERT INTO pairing_tokens (id, token_hash, token_preview, created_by_name, expires_at, created_at)
       VALUES ($1, $2, $3, 'المدير العام', $4, $5)`,
      [`pt-${pad}`, `SECRET_HASH_${pad}`, `TOK-${pad}`, '2027-01-01T00:00:00.000Z', ts]
    );

    await pool.query(
      `INSERT INTO migration_logs (id, timestamp, version, action, source, destination, status, executed_by, notes)
       VALUES ($1, $2, '3.0.0', 'verify', 'json', 'pg', 'success', 'admin', $3)`,
      [`ml-${pad}`, ts, i === 103 ? 'MIGRATION_LOG_103' : 'ترحيل دوري']
    );
  }

  // Test 30 -> 30 -> 30 -> 15 on new entities + zero duplicates/skips + deep search #103
  for (const [entity, searchTerm, expectedId] of [
    ['quotes', 'OLD_QUOTE_TARGET_103', 'qt-103'],
    ['sales_return_requests', 'OLD_RETURN_103', 'srr-103'],
    ['identities', 'هوية تاريخية نادرة 103', 'idn-103'],
    ['pairing_tokens', 'TOK-103', 'pt-103'],
    ['migration_logs', 'MIGRATION_LOG_103', 'ml-103'],
  ] as const) {
    const expectedTotal = baselineCounts[entity] + 105;
    const expectedBatches: number[] = [];
    let rem = expectedTotal;
    while (rem > 0) {
      expectedBatches.push(Math.min(30, rem));
      rem -= Math.min(30, rem);
    }
    const all = await collectAllPages(baseUrl, entity, adminToken, 'limit=30');
    assert.equal(all.total, expectedTotal, `${entity} total must be ${expectedTotal}`);
    assert.equal(all.ids.length, expectedTotal, `${entity} fetched ids must be ${expectedTotal}`);
    assert.deepEqual(all.batchSizes, expectedBatches, `${entity} batch sizes must be ${JSON.stringify(expectedBatches)}`);

    if (entity === 'pairing_tokens') {
      assert.equal(all.items[0].tokenHash, undefined, 'tokenHash MUST be stripped from pairing_tokens API response');
      assert.equal(all.items[0].token_hash, undefined, 'token_hash MUST be stripped from pairing_tokens API response');
    }

    const searchRes = await req(
      baseUrl,
      'GET',
      `/api/records/${entity}?limit=30&search=${encodeURIComponent(searchTerm)}`,
      { token: adminToken }
    );
    assert.equal(searchRes.status, 200);
    assert.ok(searchRes.json.items.some((r: any) => r.id === expectedId), `DB search must find old unloaded record ${expectedId} in ${entity}`);
  }
  console.log('  [PASS] 3. 105-row cursor pagination (30->30->30->15), zero dupes/skips, tokenHash stripped, deep search #103 across 5 new entities');

  // Test filter & date-range changes mid-scroll
  const filteredApproved = await collectAllPages(baseUrl, 'sales_return_requests', adminToken, 'limit=30&status=approved');
  assert.equal(filteredApproved.total, 20);
  assert.equal(filteredApproved.ids.length, 20);
  const accountPending = await req(baseUrl, 'GET', '/api/records/customers?accountStatus=pending_activation', { token: adminToken });
  assert.equal(accountPending.status, 200);
  assert.equal(accountPending.json.total, 1);
  assert.equal(accountPending.json.items[0].id, 'cust-b');
  const dateScoped = await req(baseUrl, 'GET', '/api/records/quotes?dateFrom=2026-03-01&dateTo=2026-03-31', { token: adminToken });
  assert.equal(dateScoped.status, 200);
  assert.equal(dateScoped.json.total, 25); // rows 81..105
  console.log('  [PASS] 4. Mid-scroll filter changes (status, accountStatus, dateFrom/dateTo) accurate on pg-mem');

  // RBAC isolation checks (PG mode)
  const repQuotes = await collectAllPages(baseUrl, 'quotes', repToken);
  assert.equal(repQuotes.total, 40, 'Rep A must see only their 40 quotes');
  assert.ok(repQuotes.items.every((q) => q.representativeId === repAId && !hasAnyCostKey(q)), 'Rep quotes must be scoped and cost-redacted');

  const repSrr = await collectAllPages(baseUrl, 'sales_return_requests', repToken);
  assert.equal(repSrr.total, 40, 'Rep A must see only their 40 sales return requests');

  const repProducts = await req(baseUrl, 'GET', '/api/records/products?limit=30', { token: repToken });
  assert.equal(repProducts.status, 200);
  assert.ok(repProducts.json.items.every((p: any) => !hasAnyCostKey(p)), 'Rep products must have cost fields redacted');

  const custInvoices = await collectAllPages(baseUrl, 'sales_invoices', custToken);
  assert.equal(custInvoices.total, 35, 'Customer A must see only their 35 confirmed invoices');
  assert.ok(custInvoices.items.every((inv) => inv.customerId === custAId && !hasAnyCostKey(inv)));

  const custProducts = await req(baseUrl, 'GET', '/api/records/products?limit=30', { token: custToken });
  assert.equal(custProducts.status, 200);
  assert.equal(custProducts.json.total, 1, 'Customer must only see active products');
  assert.equal(hasAnyCostKey(custProducts.json.items[0]), false, 'Customer products must redact cost fields');

  for (const forbidden of ['quotes', 'sales_return_requests', 'purchase_return_requests', 'rep_custody_return_requests', 'identities', 'pairing_tokens', 'migration_logs']) {
    const f = await req(baseUrl, 'GET', `/api/records/${forbidden}`, { token: custToken });
    assert.equal(f.status, 403, `Customer must get 403 on ${forbidden}`);
  }
  for (const forbidden of ['sales_invoices', 'quotes', 'identities', 'pairing_tokens', 'migration_logs', 'audit_logs']) {
    const f = await req(baseUrl, 'GET', `/api/records/${forbidden}`, { token: empToken });
    assert.equal(f.status, 403, `Limited employee must get 403 on ${forbidden}`);
  }
  console.log('  [PASS] 5. Strict RBAC isolation & cost-field redaction across Admin / Employee / Rep / Customer (pg-mem)');
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

// ---------------------------------------------------------------------------
// 3. JSON fallback RBAC parity tests (ensures closed scoping gaps!)
// ---------------------------------------------------------------------------
const TMP_DIR_JSON = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_inf_gap_json_'));
process.env.TEJARTY_DATA_DIR = TMP_DIR_JSON;
process.env.AWLAD_DATA_DIR = TMP_DIR_JSON;
delete process.env.DATABASE_URL;
setInjectedPool(null);
resetPgModeCache();
resetAllRateLimitsForTests();

const jsonApp = createApiApp();
const jsonServer = http.createServer(jsonApp);
await new Promise<void>((resolve) => jsonServer.listen(0, '127.0.0.1', resolve));
const jsonAddr = jsonServer.address();
const jsonPort = typeof jsonAddr === 'object' && jsonAddr ? jsonAddr.port : 0;
const jsonBaseUrl = `http://127.0.0.1:${jsonPort}`;

try {
  const boot = await req(jsonBaseUrl, 'POST', '/api/auth/bootstrap-admin', {
    body: { fullName: 'مدير', username: 'admin', password: 'AdminPassword123!' },
  });
  assert.equal(boot.status, 201);
  const adminLogin = await req(jsonBaseUrl, 'POST', '/api/auth/login', {
    body: { username: 'admin', password: 'AdminPassword123!' },
  });
  const adminToken = adminLogin.json.accessToken;

  const repRes = await req(jsonBaseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: { fullName: 'مندوب ج', username: 'rep_j', password: 'RepPassword123!', role: 'representative' },
  });
  const repUserId = repRes.json.user.id;
  const custRes = await req(jsonBaseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: { fullName: 'عميل ج', username: 'cust_j', password: 'CustPassword123!', role: 'customer' },
  });
  const custUserId = custRes.json.user.id;

  const db = readJsonDatabase();
  db.representatives = [{ id: 'rep-j', userId: repUserId, name: 'مندوب ج', warehouseId: 'wh-j', status: 'active' }];
  db.customers = [{ id: 'cust-j', userId: custUserId, name: 'عميل ج', assignedRepId: 'rep-j', status: 'active' }];
  db.stockMovements = [
    { id: 'sm-1', warehouseId: 'wh-j', productName: 'صنف مسموح', quantity: 5, date: '2026-01-01', purchasePrice: 99 },
    { id: 'sm-2', warehouseId: 'wh-other', productName: 'صنف محجوب', quantity: 9, date: '2026-01-02', purchasePrice: 99 },
  ];
  db.stockTransferRequests = [
    { id: 'st-1', sourceWarehouseId: 'wh-j', targetWarehouseId: 'wh-main', createdByUserId: 'someone', date: '2026-01-01' },
    { id: 'st-2', sourceWarehouseId: 'wh-other', targetWarehouseId: 'wh-main', createdByUserId: 'someone', date: '2026-01-02' },
  ];
  db.salesRoutes = [
    { id: 'sr-1', representativeId: 'rep-j', name: 'خطي', status: 'active' },
    { id: 'sr-2', representativeId: 'rep-other', name: 'خط آخر', status: 'active' },
  ];
  db.userNotifications = [
    { id: 'n-1', recipientUserId: repUserId, title: 'إشعار المندوب', createdAt: '2026-01-01T00:00:00.000Z' },
    { id: 'n-2', recipientUserId: custUserId, recipientCustomerId: 'cust-j', title: 'إشعار العميل', createdAt: '2026-01-02T00:00:00.000Z' },
    { id: 'n-3', recipientUserId: 'other-user', title: 'إشعار مستخدم آخر', createdAt: '2026-01-03T00:00:00.000Z' },
  ];
  db.syncConflicts = [
    { id: 'sc-1', userId: repUserId, entityType: 'invoice', createdAt: '2026-01-01T00:00:00.000Z' },
    { id: 'sc-2', userId: 'other-user', entityType: 'invoice', createdAt: '2026-01-02T00:00:00.000Z' },
  ];
  db.syncDispatchBatches = [
    { id: 'sdb-1', senderUserId: repUserId, recipientUserId: 'other-user', createdAt: '2026-01-01T00:00:00.000Z' },
    { id: 'sdb-2', senderUserId: 'other-user', recipientUserId: 'third-user', createdAt: '2026-01-02T00:00:00.000Z' },
  ];
  db.pairingTokens = [{ id: 'pt-j1', tokenHash: 'SECRET_JSON_HASH', tokenPreview: 'TJ-1', createdAt: '2026-01-01T00:00:00.000Z' }];
  writeJsonDatabase(db);

  const repLogin = await req(jsonBaseUrl, 'POST', '/api/auth/login', {
    body: { username: 'rep_j', password: 'RepPassword123!' },
  });
  const custLogin = await req(jsonBaseUrl, 'POST', '/api/auth/login', {
    body: { username: 'cust_j', password: 'CustPassword123!' },
  });
  const repToken = repLogin.json.accessToken;
  const custToken = custLogin.json.accessToken;

  const sm = await req(jsonBaseUrl, 'GET', '/api/records/stock_movements', { token: repToken });
  assert.equal(sm.status, 200);
  assert.deepEqual(sm.json.items.map((x: any) => x.id), ['sm-1'], 'JSON fallback must scope stock_movements for rep');
  assert.equal(hasAnyCostKey(sm.json.items[0]), false);

  const st = await req(jsonBaseUrl, 'GET', '/api/records/stock_transfers', { token: repToken });
  assert.equal(st.status, 200);
  assert.deepEqual(st.json.items.map((x: any) => x.id), ['st-1'], 'JSON fallback must scope stock_transfers for rep');

  const sr = await req(jsonBaseUrl, 'GET', '/api/records/sales_routes', { token: repToken });
  assert.equal(sr.status, 200);
  assert.deepEqual(sr.json.items.map((x: any) => x.id), ['sr-1'], 'JSON fallback must scope sales_routes for rep');

  const repNotif = await req(jsonBaseUrl, 'GET', '/api/records/notifications', { token: repToken });
  assert.deepEqual(repNotif.json.items.map((x: any) => x.id), ['n-1']);

  const custNotif = await req(jsonBaseUrl, 'GET', '/api/records/notifications', { token: custToken });
  assert.deepEqual(custNotif.json.items.map((x: any) => x.id), ['n-2']);

  const sc = await req(jsonBaseUrl, 'GET', '/api/records/sync_conflicts', { token: repToken });
  assert.deepEqual(sc.json.items.map((x: any) => x.id), ['sc-1']);

  const sdb = await req(jsonBaseUrl, 'GET', '/api/records/sync_dispatch_batches', { token: repToken });
  assert.deepEqual(sdb.json.items.map((x: any) => x.id), ['sdb-1']);

  const pt = await req(jsonBaseUrl, 'GET', '/api/records/pairing_tokens', { token: adminToken });
  assert.equal(pt.json.items[0].tokenHash, undefined, 'JSON fallback must strip tokenHash');
  console.log('  [PASS] 6. JSON fallback RBAC scoping parity (stock_movements, stock_transfers, sales_routes, notifications, sync_conflicts, sync_dispatch_batches, pairing_tokens)');
} finally {
  await new Promise<void>((resolve) => jsonServer.close(() => resolve()));
}

// ---------------------------------------------------------------------------
// 4. Static wiring verification
// ---------------------------------------------------------------------------
assert.ok(fs.existsSync(path.resolve('src/hooks/useServerRecordsInfiniteScroll.ts')), 'useServerRecordsInfiniteScroll.ts must exist');
assert.ok(fs.existsSync(path.resolve('src/components/common/InfiniteScrollSection.tsx')), 'InfiniteScrollSection.tsx must exist');
console.log('  [PASS] 7. Static integrity check passed (hook + InfiniteScrollSection present)');
console.log('\nNOTE: Real PostgreSQL test is BLOCKED in this environment (psql/postgres/docker/DATABASE_URL unavailable). All DB tests above ran on pg-mem + JSON fallback.\n');
