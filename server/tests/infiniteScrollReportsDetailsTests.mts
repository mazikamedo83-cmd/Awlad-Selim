import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { newDb } from 'pg-mem';

const TMP_DIR_PG = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_inf_reports_pg_'));
process.env.TEJARTY_DATA_DIR = TMP_DIR_PG;
process.env.AWLAD_DATA_DIR = TMP_DIR_PG;
process.env.DATABASE_URL = 'postgres://pgmem:local/tejarty_inf_reports_test';
process.env.TEJARTY_REQUIRE_POSTGRES = 'false';
process.env.AWLAD_REQUIRE_POSTGRES = 'false';

const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { createApiApp } = await import('../app.js');
const { resetAllRateLimitsForTests } = await import('../middleware/auth.js');
const { writeJsonDatabase } = await import('../db/jsonLedger.js');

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

async function collectAllCursorPages(
  baseUrl: string,
  urlPathBase: string,
  token: string,
  extraQs = '',
  idFn: (row: any) => string = (r) => String(r?.id ?? r?.offerId ?? r?.productId ?? r?.entryNumber ?? '')
) {
  const seen = new Set<string>();
  const items: any[] = [];
  const batchSizes: number[] = [];
  let cursor: string | null = null;
  let total = 0;
  let firstJson: any = null;

  for (let i = 0; i < 20; i++) {
    const q = new URLSearchParams(extraQs);
    if (!q.has('limit')) q.set('limit', '30');
    if (cursor) q.set('cursor', cursor);
    const res = await req(baseUrl, 'GET', `${urlPathBase}?${q.toString()}`, { token });
    assert.equal(res.status, 200, `Expected 200 for ${urlPathBase}?${q.toString()}, got ${res.status}: ${JSON.stringify(res.json)}`);
    assert.equal(res.json.ok, true);
    if (i === 0) {
      total = Number(res.json.total);
      firstJson = res.json;
    }
    const pageItems = Array.isArray(res.json.items) ? res.json.items : [];
    batchSizes.push(pageItems.length);
    for (const row of pageItems) {
      const id = idFn(row);
      assert.ok(id, `Row missing id on ${urlPathBase}`);
      assert.ok(!seen.has(id), `Duplicate row id=${id} on ${urlPathBase}`);
      seen.add(id);
      items.push(row);
    }
    if (!res.json.hasMore) {
      assert.equal(res.json.nextCursor, null);
      break;
    }
    assert.ok(res.json.nextCursor);
    cursor = res.json.nextCursor;
  }
  return { items, batchSizes, total, firstJson };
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
    'cogs',
    'profit',
    'margin',
    'grossProfit',
    'netProfit',
    'totalCost',
    'freeGiftCost',
    'actualProfit',
  ]);
  for (const [k, v] of Object.entries(obj)) {
    if (forbidden.has(k) && v !== undefined) return true;
    if (Array.isArray(v) && v.some((x) => hasAnyCostKey(x))) return true;
  }
  return false;
}

const pool = createPgMemPool();
setInjectedPool(pool);
resetPgModeCache();
await initializeSchema();
resetAllRateLimitsForTests();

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

  // Seed warehouses & cashboxes
  await pool.query(
    `INSERT INTO warehouses (id, name, code, is_default, status) VALUES ('wh-main', 'المخزن الرئيسي', 'WH-MAIN', TRUE, 'active') ON CONFLICT (id) DO NOTHING`
  );
  await pool.query(
    `INSERT INTO warehouses (id, name, code, is_default, status) VALUES ('wh-rep-a', 'سيارة أ', 'WH-REPA', FALSE, 'active') ON CONFLICT (id) DO NOTHING`
  );
  await pool.query(
    `INSERT INTO warehouses (id, name, code, is_default, status) VALUES ('wh-rep-b', 'سيارة ب', 'WH-REPB', FALSE, 'active') ON CONFLICT (id) DO NOTHING`
  );
  await pool.query(
    `INSERT INTO cashboxes (id, name, type, opening_balance, current_balance, is_default) VALUES ('cb-main', 'الخزنة الرئيسية', 'cashbox', 0, 0, TRUE) ON CONFLICT (id) DO NOTHING`
  );
  await pool.query(
    `INSERT INTO cashboxes (id, name, type, opening_balance, current_balance, is_default) VALUES ('cb-rep-a', 'عهدة أ', 'cashbox', 0, 5000, FALSE) ON CONFLICT (id) DO NOTHING`
  );
  await pool.query(
    `INSERT INTO cashboxes (id, name, type, opening_balance, current_balance, is_default) VALUES ('cb-rep-b', 'عهدة ب', 'cashbox', 0, 3000, FALSE) ON CONFLICT (id) DO NOTHING`
  );

  // Create users: 2 reps, 1 limited settings employee (NOT admin!), 2 customers
  const repUserA = await req(baseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: { fullName: 'مندوب أ', username: 'rep_a', password: 'RepPassword123!', role: 'representative' },
  });
  const repUserB = await req(baseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: { fullName: 'مندوب ب', username: 'rep_b', password: 'RepPassword123!', role: 'representative' },
  });
  const empSettings = await req(baseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: {
      fullName: 'موظف إعدادات محدود',
      username: 'emp_settings',
      password: 'EmpPassword123!',
      role: 'sales',
      permissions: {
        canManageSettings: true,
        canViewReports: false,
        canManageInventory: false,
        canManageCashboxes: false,
        canViewInvoices: false,
        canManageSales: false,
        canManagePurchases: false,
        canView: false,
      },
    },
  });
  assert.equal(empSettings.status, 201);

  const custUserA = await req(baseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: { fullName: 'عميل أ', username: 'cust_a', password: 'CustPassword123!', role: 'customer' },
  });
  const custUserB = await req(baseUrl, 'POST', '/api/admin/users', {
    token: adminToken,
    body: { fullName: 'عميل ب', username: 'cust_b', password: 'CustPassword123!', role: 'customer' },
  });

  const repARow = (await pool.query(`SELECT id, warehouse_id FROM representatives WHERE user_id = $1 LIMIT 1`, [repUserA.json.user.id])).rows[0];
  const repBRow = (await pool.query(`SELECT id, warehouse_id FROM representatives WHERE user_id = $1 LIMIT 1`, [repUserB.json.user.id])).rows[0];
  const repAId = repARow?.id || 'rep-a';
  const repBId = repBRow?.id || 'rep-b';
  if (!repARow) {
    await pool.query(
      `INSERT INTO representatives (id, code, user_id, name, phone, warehouse_id, status) VALUES ('rep-a', 'REP-A', $1, 'مندوب أ', '01001', 'wh-rep-a', 'active')`,
      [repUserA.json.user.id]
    );
  }
  if (!repBRow) {
    await pool.query(
      `INSERT INTO representatives (id, code, user_id, name, phone, warehouse_id, status) VALUES ('rep-b', 'REP-B', $1, 'مندوب ب', '01002', 'wh-rep-b', 'active')`,
      [repUserB.json.user.id]
    );
  }
  const custARow = (await pool.query(`SELECT id FROM customers WHERE user_id = $1 LIMIT 1`, [custUserA.json.user.id])).rows[0];
  const custBRow = (await pool.query(`SELECT id FROM customers WHERE user_id = $1 LIMIT 1`, [custUserB.json.user.id])).rows[0];
  const custAId = custARow?.id || 'cust-a';
  const custBId = custBRow?.id || 'cust-b';
  if (!custARow) {
    await pool.query(
      `INSERT INTO customers (id, code, user_id, name, phone, account_status, status, assigned_rep_id) VALUES ('cust-a', 'CUST-A', $1, 'عميل أ', '01111', 'active', 'active', $2)`,
      [custUserA.json.user.id, repAId]
    );
  }
  if (!custBRow) {
    await pool.query(
      `INSERT INTO customers (id, code, user_id, name, phone, account_status, status, assigned_rep_id) VALUES ('cust-b', 'CUST-B', $1, 'عميل ب', '01112', 'active', 'active', $2)`,
      [custUserB.json.user.id, repBId]
    );
  }

  // Login tokens
  const repAToken = (await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'rep_a', password: 'RepPassword123!' } })).json.accessToken;
  const repBToken = (await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'rep_b', password: 'RepPassword123!' } })).json.accessToken;
  const empToken = (await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'emp_settings', password: 'EmpPassword123!' } })).json.accessToken;
  const custAToken = (await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'cust_a', password: 'CustPassword123!' } })).json.accessToken;

  // Seed products (105 for portfolio/item-movement tests)
  for (let i = 1; i <= 105; i++) {
    const num = String(i).padStart(3, '0');
    await pool.query(
      `INSERT INTO products (id, code, barcode, name, category, base_unit, selling_price, purchase_price, status)
       VALUES ($1, $2, $3, $4, 'عام', 'قطعة', 100, 60, 'active')`,
      [`prod-${num}`, `P-${num}`, `BC-${num}`, `صنف اختبار ${num}`]
    );
  }

  // Seed invoices: confirmed sales for custAId/repAId (with 105 line items!), confirmed sales for custBId/repBId, draft for custAId, purchase invoice
  await pool.query(
    `INSERT INTO invoices (id, invoice_number, type, status, payment_type, date, warehouse_id, warehouse_name, cashbox_id, customer_id, customer_name, representative_id, representative_name, subtotal, grand_total, paid_amount, remaining_amount, created_by, created_by_user_id)
     VALUES ('inv-a-conf', 'INV-A-001', 'sales', 'confirmed', 'cash', '2026-01-10', 'wh-main', 'المخزن الرئيسي', 'cb-main', $2, 'عميل أ', $3, 'مندوب أ', 10500, 10500, 10500, 0, 'مندوب أ', $1)`,
    [repUserA.json.user.id, custAId, repAId]
  );
  await pool.query(
    `INSERT INTO invoices (id, invoice_number, type, status, payment_type, date, warehouse_id, warehouse_name, cashbox_id, customer_id, customer_name, representative_id, representative_name, subtotal, grand_total, paid_amount, remaining_amount, created_by, created_by_user_id)
     VALUES ('inv-b-conf', 'INV-B-001', 'sales', 'confirmed', 'cash', '2026-01-11', 'wh-main', 'المخزن الرئيسي', 'cb-main', $2, 'عميل ب', $3, 'مندوب ب', 500, 500, 500, 0, 'مندوب ب', $1)`,
    [repUserB.json.user.id, custBId, repBId]
  );
  await pool.query(
    `INSERT INTO invoices (id, invoice_number, type, status, payment_type, date, warehouse_id, warehouse_name, cashbox_id, customer_id, customer_name, representative_id, representative_name, subtotal, grand_total, paid_amount, remaining_amount, created_by, created_by_user_id)
     VALUES ('inv-a-draft', 'INV-A-DRF', 'sales', 'draft', 'credit', '2026-01-12', 'wh-main', 'المخزن الرئيسي', 'cb-main', $2, 'عميل أ', $3, 'مندوب أ', 200, 200, 0, 200, 'مندوب أ', $1)`,
    [repUserA.json.user.id, custAId, repAId]
  );
  await pool.query(
    `INSERT INTO invoices (id, invoice_number, type, status, payment_type, date, warehouse_id, warehouse_name, cashbox_id, subtotal, grand_total, paid_amount, remaining_amount, created_by)
     VALUES ('inv-pur-1', 'PUR-001', 'purchase', 'confirmed', 'cash', '2026-01-13', 'wh-main', 'المخزن الرئيسي', 'cb-main', 1000, 1000, 1000, 0, 'المدير العام')`
  );

  // 105 line items in inv-a-conf + 1 in inv-b-conf + 1 in inv-a-draft + 1 in inv-pur-1
  for (let i = 1; i <= 105; i++) {
    const num = String(i).padStart(3, '0');
    await pool.query(
      `INSERT INTO invoice_items (id, invoice_id, product_id, product_name, barcode, unit, quantity, unit_price, purchase_price_at_time, discount, total)
       VALUES ($1, 'inv-a-conf', $2, $3, $4, 'قطعة', 1, 100, 60, 0, 100)`,
      [`ii-a-${num}`, `prod-${num}`, `بند فاتورة ${num}`, `IBC-${num}`]
    );
  }
  await pool.query(
    `INSERT INTO invoice_items (id, invoice_id, product_id, product_name, barcode, unit, quantity, unit_price, purchase_price_at_time, discount, total)
     VALUES ('ii-b-001', 'inv-b-conf', 'prod-001', 'بند سري عميل ب', 'IBC-B', 'قطعة', 5, 100, 60, 0, 500)`
  );
  await pool.query(
    `INSERT INTO invoice_items (id, invoice_id, product_id, product_name, barcode, unit, quantity, unit_price, purchase_price_at_time, discount, total)
     VALUES ('ii-drf-001', 'inv-a-draft', 'prod-001', 'بند مسودة', 'IBC-D', 'قطعة', 2, 100, 60, 0, 200)`
  );
  await pool.query(
    `INSERT INTO invoice_items (id, invoice_id, product_id, product_name, barcode, unit, quantity, unit_price, purchase_price_at_time, discount, total)
     VALUES ('ii-pur-001', 'inv-pur-1', 'prod-001', 'بند شراء سري', 'IBC-P', 'قطعة', 10, 100, 60, 0, 1000)`
  );

  // Seed 1 stock count with 105 stock_count_items
  await pool.query(
    `INSERT INTO stock_counts (id, count_number, warehouse_id, warehouse_name, date, status, counter_name)
     VALUES ('sc-105', 'SC-2026-105', 'wh-main', 'المخزن الرئيسي', '2026-01-15', 'submitted', 'المدير العام')`
  );
  for (let i = 1; i <= 105; i++) {
    const num = String(i).padStart(3, '0');
    const vType = i % 3 === 0 ? 'shortage' : i % 2 === 0 ? 'surplus' : 'matched';
    await pool.query(
      `INSERT INTO stock_count_items (id, count_id, product_id, product_code, product_barcode, product_name, unit, system_qty, actual_qty, variance_qty, variance_type)
       VALUES ($1, 'sc-105', $2, $3, $4, $5, 'قطعة', 10, $6, $7, $8)`,
      [`sci-${num}`, `prod-${num}`, `P-${num}`, `BC-${num}`, `جرد صنف ${num}`, vType === 'shortage' ? 8 : vType === 'surplus' ? 12 : 10, vType === 'shortage' ? -2 : vType === 'surplus' ? 2 : 0, vType]
    );
  }

  // Seed 105 rep_custody_ledger entries for repAId + 1 for repBId
  for (let i = 1; i <= 105; i++) {
    const num = String(i).padStart(3, '0');
    const dt = `2026-01-${String((i % 28) + 1).padStart(2, '0')}`;
    const ts = `${dt}T${String(i % 23).padStart(2, '0')}:${String(i % 59).padStart(2, '0')}:00.000Z`;
    await pool.query(
      `INSERT INTO rep_custody_ledger (id, entry_number, representative_id, representative_name, custody_cashbox_id, entry_type, direction, amount, balance_after, status, entry_date, notes, created_at)
       VALUES ($1, $2, $7, 'مندوب أ', 'cb-rep-a', 'collection_in', 'in', 100, $3, 'posted', $4, $5, $6)`,
      [`rcl-a-${num}`, `RCL-A-${num}`, i * 100, dt, `تحصيل عهدة ${num}`, ts, repAId]
    );
  }
  await pool.query(
    `INSERT INTO rep_custody_ledger (id, entry_number, representative_id, representative_name, custody_cashbox_id, entry_type, direction, amount, balance_after, status, entry_date, notes, created_at)
     VALUES ('rcl-b-001', 'RCL-B-001', $1, 'مندوب ب', 'cb-rep-b', 'collection_in', 'in', 999, 999, 'posted', '2026-01-10', 'سري مندوب ب', '2026-01-10T10:00:00.000Z')`,
    [repBId]
  );

  // Seed 105 sync_operation_logs (admin-only!)
  for (let i = 1; i <= 105; i++) {
    const num = String(i).padStart(3, '0');
    const ts = `2026-01-${String((i % 28) + 1).padStart(2, '0')}T12:${String(i % 59).padStart(2, '0')}:00.000Z`;
    await pool.query(
      `INSERT INTO sync_operation_logs (id, operation_id, user_id, device_id, operation_type, entity_type, entity_id, status, created_at)
       VALUES ($1, $2, $3, 'dev-1', 'create_invoice', 'invoice', $4, $5, $6)`,
      [`sol-${num}`, `OP-${num}`, adminLogin.json.user.id, `inv-${num}`, i % 5 === 0 ? 'duplicate' : 'applied', ts]
    );
  }

  // Seed installments with installments_data JSONB
  await pool.query(
    `INSERT INTO installments (id, schedule_number, customer_id, customer_name, invoice_id, invoice_number, total_amount, paid_amount, remaining_amount, number_of_installments, interval_type, interval_days, start_date, status, installments_data)
     VALUES ('inst-a-1', 'SCH-A-001', $2, 'عميل أ', 'inv-a-conf', 'INV-A-001', 1000, 250, 750, 2, 'weekly', 7, '2026-01-01', 'active', $1::jsonb)`,
    [
      JSON.stringify([
        { installmentNumber: 1, dueDate: '2026-01-01', amount: 500, paidAmount: 250, payments: [] },
        { installmentNumber: 2, dueDate: '2026-01-08', amount: 500, paidAmount: 0, payments: [] },
      ]),
      custAId,
    ]
  );

  // Seed 105 marketing_offers for store-analytics/offers pagination
  for (let i = 1; i <= 105; i++) {
    const num = String(i).padStart(3, '0');
    await pool.query(
      `INSERT INTO marketing_offers (id, title, internal_name, offer_type, status, discount_type, discount_value, starts_at, ends_at, is_active, is_published)
       VALUES ($1, $2, $3, 'single_product', 'published', 'percentage', 10, '2026-01-01T00:00:00.000Z', '2027-12-31T23:59:59.000Z', TRUE, TRUE)`,
      [`off-${num}`, `عرض اختبار ${num}`, `offer-internal-${num}`]
    );
  }

  // Seed 1 rep_item_transfer for transfer ledger cursor tests
  await pool.query(
    `INSERT INTO rep_item_transfers (id, request_number, representative_id, representative_name, source_warehouse_id, source_warehouse_name, target_warehouse_id, target_warehouse_name, date, status, created_by)
     VALUES ('tr-test-1', 'TR-001', $1, 'مندوب أ', 'wh-main', 'المخزن الرئيسي', 'wh-rep-a', 'سيارة أ', '2026-01-10', 'received', 'المدير العام')`,
    [repAId]
  );
  for (let i = 1; i <= 105; i++) {
    const num = String(i).padStart(3, '0');
    await pool.query(
      `INSERT INTO rep_item_transfer_items (id, transfer_id, product_id, product_name, unit, requested_qty, shortage_qty, executed_qty, received_qty)
       VALUES ($1, 'tr-test-1', $2, $3, 'قطعة', 5, 0, 5, 5)`,
      [`tri-${num}`, `prod-${num}`, `صنف تحويل ${num}`]
    );
  }

  // -------------------------------------------------------------------------
  // GROUP 1: invoice_items (105 rows, 30->30->30->15, deep search, strict RBAC & cost redaction)
  // -------------------------------------------------------------------------
  const invItemsAll = await collectAllCursorPages(baseUrl, '/api/records/invoice_items', adminToken, 'invoiceId=inv-a-conf');
  assert.deepEqual(invItemsAll.batchSizes, [30, 30, 30, 15], 'invoice_items must paginate 30->30->30->15');
  assert.equal(invItemsAll.total, 105);

  const deepInvSearch = await req(baseUrl, 'GET', '/api/records/invoice_items?invoiceId=inv-a-conf&search=103', { token: adminToken });
  assert.equal(deepInvSearch.status, 200);
  assert.equal(deepInvSearch.json.items.length, 1);
  assert.equal(deepInvSearch.json.items[0].id, 'ii-a-103');

  // Customer A: sees own confirmed invoice items with cost redacted; 403 on B, draft, purchase
  const custInvItems = await req(baseUrl, 'GET', '/api/records/invoice_items?invoiceId=inv-a-conf&limit=30', { token: custAToken });
  assert.equal(custInvItems.status, 200);
  assert.equal(custInvItems.json.total, 105);
  assert.equal(hasAnyCostKey(custInvItems.json.items), false, 'Customer MUST NOT see purchasePriceAtTime');
  assert.equal((await req(baseUrl, 'GET', '/api/records/invoice_items?invoiceId=inv-b-conf', { token: custAToken })).status, 403);
  assert.equal((await req(baseUrl, 'GET', '/api/records/invoice_items?invoiceId=inv-a-draft', { token: custAToken })).status, 403);
  assert.equal((await req(baseUrl, 'GET', '/api/records/invoice_items?invoiceId=inv-pur-1', { token: custAToken })).status, 403);

  // Rep A: sees own invoice items redacted; 403 on rep B & purchase invoice
  const repInvItems = await req(baseUrl, 'GET', '/api/records/invoice_items?invoiceId=inv-a-conf&limit=30', { token: repAToken });
  assert.equal(repInvItems.status, 200);
  assert.equal(hasAnyCostKey(repInvItems.json.items), false, 'Representative MUST NOT see purchasePriceAtTime');
  assert.equal((await req(baseUrl, 'GET', '/api/records/invoice_items?invoiceId=inv-b-conf', { token: repAToken })).status, 403);
  assert.equal((await req(baseUrl, 'GET', '/api/records/invoice_items?invoiceId=inv-pur-1', { token: repAToken })).status, 403);
  console.log('PASS [1/7] invoice_items cursor pagination (105 rows), deep search, RBAC, and cost redaction');

  // -------------------------------------------------------------------------
  // GROUP 2: stock_count_items (105 rows, varianceType filter, RBAC)
  // -------------------------------------------------------------------------
  const sciAll = await collectAllCursorPages(baseUrl, '/api/records/stock_count_items', adminToken, 'countId=sc-105');
  assert.deepEqual(sciAll.batchSizes, [30, 30, 30, 15]);
  assert.equal(sciAll.total, 105);

  const sciShortage = await req(baseUrl, 'GET', '/api/records/stock_count_items?countId=sc-105&varianceType=shortage&limit=100', { token: adminToken });
  assert.equal(sciShortage.status, 200);
  assert.equal(sciShortage.json.total, 35);
  assert.equal((await req(baseUrl, 'GET', '/api/records/stock_count_items?countId=sc-105', { token: custAToken })).status, 403);
  assert.equal((await req(baseUrl, 'GET', '/api/records/stock_count_items?countId=sc-105', { token: empToken })).status, 403);
  console.log('PASS [2/7] stock_count_items cursor pagination (105 rows), varianceType filter, and RBAC');

  // -------------------------------------------------------------------------
  // GROUP 3: rep_custody_ledger (105 rows, cross-rep 403, customer 403)
  // -------------------------------------------------------------------------
  const rclAll = await collectAllCursorPages(baseUrl, '/api/records/rep_custody_ledger', adminToken, `representativeId=${encodeURIComponent(repAId)}`);
  assert.deepEqual(rclAll.batchSizes, [30, 30, 30, 15]);
  assert.equal(rclAll.total, 105);

  const rclRepA = await req(baseUrl, 'GET', '/api/records/rep_custody_ledger?limit=30', { token: repAToken });
  assert.equal(rclRepA.status, 200);
  assert.equal(rclRepA.json.total, 105);
  assert.equal((await req(baseUrl, 'GET', `/api/records/rep_custody_ledger?representativeId=${encodeURIComponent(repBId)}`, { token: repAToken })).status, 403);
  assert.equal((await req(baseUrl, 'GET', '/api/records/rep_custody_ledger', { token: custAToken })).status, 403);
  console.log('PASS [3/7] rep_custody_ledger cursor pagination (105 rows), rep scoping, and cross-rep RBAC');

  // -------------------------------------------------------------------------
  // GROUP 4: sync_operation_logs (105 rows, strict ADMIN-only!) & installments enriched items
  // -------------------------------------------------------------------------
  const solAll = await collectAllCursorPages(baseUrl, '/api/records/sync_operation_logs', adminToken);
  assert.deepEqual(solAll.batchSizes, [30, 30, 30, 15]);
  assert.equal(solAll.total, 105);
  assert.equal((await req(baseUrl, 'GET', '/api/records/sync_operation_logs', { token: empToken })).status, 403);
  assert.equal((await req(baseUrl, 'GET', '/api/records/sync_operation_logs', { token: repAToken })).status, 403);
  assert.equal((await req(baseUrl, 'GET', '/api/records/sync_operation_logs', { token: custAToken })).status, 403);

  const instRes = await req(baseUrl, 'GET', '/api/records/installments?limit=30', { token: custAToken });
  assert.equal(instRes.status, 200);
  assert.equal(instRes.json.items.length, 1);
  assert.equal(Array.isArray(instRes.json.items[0].items), true, 'installments must return enriched items[] from installments_data JSONB');
  assert.equal(instRes.json.items[0].items.length, 2);
  assert.equal(instRes.json.items[0].paidAmount, 250);
  assert.equal(instRes.json.items[0].remainingAmount, 750);
  console.log('PASS [4/7] sync_operation_logs admin-only (105 rows) and installments enriched items[]');

  // -------------------------------------------------------------------------
  // GROUP 5: Custom cursor endpoints (item-movement/page, store-analytics/offers, transfer ledger/page, rep-account-statement/page)
  // -------------------------------------------------------------------------
  const portfolioRes = await collectAllCursorPages(
    baseUrl,
    '/api/reports/item-movement/page',
    adminToken,
    'section=portfolio',
    (r) => String(r.productId || r.id)
  );
  assert.deepEqual(portfolioRes.batchSizes, [30, 30, 30, 15]);
  assert.equal(portfolioRes.total, 105);
  assert.ok(portfolioRes.firstJson.totals !== null, 'Full portfolio totals must be returned');
  assert.equal((await req(baseUrl, 'GET', '/api/reports/item-movement/page?section=portfolio', { token: custAToken })).status, 403);
  assert.equal((await req(baseUrl, 'GET', '/api/reports/item-movement/page?section=portfolio', { token: empToken })).status, 403);

  const offersRes = await collectAllCursorPages(
    baseUrl,
    '/api/reports/store-analytics/offers',
    adminToken,
    'allTime=true',
    (r) => String(r.offerId || r.id)
  );
  assert.deepEqual(offersRes.batchSizes, [30, 30, 30, 15]);
  assert.equal(offersRes.total, 105);
  assert.equal(offersRes.firstJson.summary.totalOffers, 105);
  assert.equal((await req(baseUrl, 'GET', '/api/reports/store-analytics/offers?allTime=true', { token: empToken })).status, 403);

  const trLedgerRes = await collectAllCursorPages(
    baseUrl,
    '/api/inventory/rep-item-transfers/tr-test-1/ledger/page',
    adminToken,
    'section=items',
    (r) => String(r.id)
  );
  assert.deepEqual(trLedgerRes.batchSizes, [30, 30, 30, 15]);
  assert.equal(trLedgerRes.total, 105);
  assert.equal((await req(baseUrl, 'GET', '/api/inventory/rep-item-transfers/tr-test-1/ledger/page?section=items', { token: custAToken })).status, 403);
  assert.equal((await req(baseUrl, 'GET', '/api/inventory/rep-item-transfers/tr-test-1/ledger/page?section=items', { token: repBToken })).status, 403);

  const stmtPageRes = await collectAllCursorPages(
    baseUrl,
    '/api/inventory/rep-account-statement/page',
    adminToken,
    `section=financial_entries&representativeId=${encodeURIComponent(repAId)}`,
    (r) => String(r.id)
  );
  assert.deepEqual(stmtPageRes.batchSizes, [30, 30, 30, 15]);
  assert.equal(stmtPageRes.total, 105);
  assert.equal((await req(baseUrl, 'GET', `/api/inventory/rep-account-statement/page?section=financial_entries&representativeId=${encodeURIComponent(repBId)}`, { token: repAToken })).status, 403);
  console.log('PASS [5/7] All 4 custom cursor endpoints (item-movement, store-analytics/offers, transfer ledger, rep statement) + RBAC');

  // -------------------------------------------------------------------------
  // GROUP 6: JSON fallback parity for new entities (genuine RBAC + redaction)
  // -------------------------------------------------------------------------
  setInjectedPool(null);
  process.env.DATABASE_URL = '';
  resetPgModeCache();
  resetAllRateLimitsForTests();

  const { hashPasswordBcrypt } = await import('../utils/crypto.js');
  const pwHash = await hashPasswordBcrypt('JsonPass123!');

  writeJsonDatabase({
    users: [
      { id: 'u-j-admin', username: 'jadmin', fullName: 'JAdmin', role: 'admin', isActive: true, permissions: {}, passwordHash: pwHash },
      { id: 'u-j-rep', username: 'jrep', fullName: 'JRep', role: 'representative', isActive: true, permissions: {}, passwordHash: pwHash },
      { id: 'u-j-cust', username: 'jcust', fullName: 'JCust', role: 'customer', isActive: true, permissions: {}, passwordHash: pwHash },
    ],
    representatives: [{ id: 'j-rep-a', userId: 'u-j-rep', name: 'Rep A', status: 'active' }],
    customers: [{ id: 'j-cust-a', userId: 'u-j-cust', name: 'Cust A', status: 'active', accountStatus: 'active' }],
    invoices: [
      {
        id: 'j-inv-a',
        type: 'sales',
        status: 'confirmed',
        customerId: 'j-cust-a',
        representativeId: 'j-rep-a',
        items: [{ id: 'ji-1', productId: 'p1', productName: 'بند JSON', quantity: 1, unitPrice: 50, purchasePriceAtTime: 25, total: 50 }],
      },
      {
        id: 'j-inv-b',
        type: 'sales',
        status: 'confirmed',
        customerId: 'j-cust-b',
        representativeId: 'j-rep-b',
        items: [{ id: 'ji-2', productId: 'p1', productName: 'سري', quantity: 1, unitPrice: 50, purchasePriceAtTime: 25, total: 50 }],
      },
    ],
    stockCounts: [
      {
        id: 'j-sc-1',
        items: [{ id: 'jsci-1', productName: 'جرد JSON', systemQty: 5, actualQty: 4, varianceQty: -1, varianceType: 'shortage' }],
      },
    ],
    repCustodyLedger: [
      { id: 'jrcl-1', representativeId: 'j-rep-a', entryNumber: 'JR-1', amount: 100, entryDate: '2026-01-10', createdAt: '2026-01-10T10:00:00Z' },
      { id: 'jrcl-2', representativeId: 'j-rep-b', entryNumber: 'JR-2', amount: 200, entryDate: '2026-01-10', createdAt: '2026-01-10T11:00:00Z' },
    ],
    syncOperationLogs: [
      { id: 'jsol-1', operationId: 'JOP-1', operationType: 'create', entityType: 'invoice', status: 'applied', createdAt: '2026-01-10T12:00:00Z' },
    ],
  });

  const jAdminToken = (await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'jadmin', password: 'JsonPass123!' } })).json.accessToken;
  const jRepToken = (await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'jrep', password: 'JsonPass123!' } })).json.accessToken;
  const jCustToken = (await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'jcust', password: 'JsonPass123!' } })).json.accessToken;

  // Admin sees all 4 new entities
  assert.equal((await req(baseUrl, 'GET', '/api/records/invoice_items?invoiceId=j-inv-a', { token: jAdminToken })).json.items.length, 1);
  assert.equal((await req(baseUrl, 'GET', '/api/records/stock_count_items?countId=j-sc-1', { token: jAdminToken })).json.items.length, 1);
  assert.equal((await req(baseUrl, 'GET', '/api/records/rep_custody_ledger', { token: jAdminToken })).json.items.length, 2);
  assert.equal((await req(baseUrl, 'GET', '/api/records/sync_operation_logs', { token: jAdminToken })).json.items.length, 1);

  // Customer A: own invoice items redacted, 403 on B, 403 on stock_count_items, rep_custody_ledger, sync_operation_logs
  const jCustItems = await req(baseUrl, 'GET', '/api/records/invoice_items?invoiceId=j-inv-a', { token: jCustToken });
  assert.equal(jCustItems.status, 200);
  assert.equal(jCustItems.json.items.length, 1);
  assert.equal(hasAnyCostKey(jCustItems.json.items), false, 'JSON fallback must redact purchasePriceAtTime for customer');
  assert.equal((await req(baseUrl, 'GET', '/api/records/invoice_items?invoiceId=j-inv-b', { token: jCustToken })).status, 403);
  assert.equal((await req(baseUrl, 'GET', '/api/records/stock_count_items?countId=j-sc-1', { token: jCustToken })).status, 403);
  assert.equal((await req(baseUrl, 'GET', '/api/records/rep_custody_ledger', { token: jCustToken })).status, 403);
  assert.equal((await req(baseUrl, 'GET', '/api/records/sync_operation_logs', { token: jCustToken })).status, 403);

  // Rep A: own ledger only, 403 on rep-b, 403 on sync_operation_logs, redacted invoice_items
  const jRepLedger = await req(baseUrl, 'GET', '/api/records/rep_custody_ledger', { token: jRepToken });
  assert.equal(jRepLedger.status, 200);
  assert.equal(jRepLedger.json.items.length, 1);
  assert.equal(jRepLedger.json.items[0].id, 'jrcl-1');
  assert.equal((await req(baseUrl, 'GET', '/api/records/rep_custody_ledger?representativeId=j-rep-b', { token: jRepToken })).status, 403);
  assert.equal((await req(baseUrl, 'GET', '/api/records/sync_operation_logs', { token: jRepToken })).status, 403);
  console.log('PASS [6/7] JSON fallback parity verified with strict RBAC & cost redaction');

  // -------------------------------------------------------------------------
  // GROUP 7: Static verification of all 12 targets wired to cursor endpoints
  // -------------------------------------------------------------------------
  const readSrc = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
  assert.ok(readSrc('src/components/modules/reports/ItemLifecycleAndPnlPanel.tsx').includes('/api/reports/item-movement/page'));
  assert.ok(readSrc('src/components/modules/reports/ItemMovementReport.tsx').includes('/api/reports/item-movement/page'));
  assert.ok(readSrc('src/components/modules/representatives/TransferOrderLedgerModal.tsx').includes('/ledger/page'));
  assert.ok(readSrc('src/components/modules/representatives/UnifiedRepStatementView.tsx').includes('/api/inventory/rep-account-statement/page'));
  assert.ok(readSrc('src/components/modules/reports/StoreAnalyticsPanel.tsx').includes('/api/reports/store-analytics/offers'));
  assert.ok(readSrc('src/components/modules/cheques/ScheduledCollectionPanel.tsx').includes('serverEntity="installments"'));
  assert.ok(readSrc('src/components/modules/mobile/CustomerPaymentPlanScreen.tsx').includes('serverEntity="installments"'));
  assert.ok(readSrc('src/components/modules/import/ExcelImportView.tsx').includes('serverEntity="import_batches"'));
  assert.ok(readSrc('src/components/modules/settings/DiagnosticLogsPanel.tsx').includes('serverEntity="sync_operation_logs"'));
  assert.ok(readSrc('src/components/modules/sales/SalesInvoicesView.tsx').includes('serverEntity="invoice_items"'));
  assert.ok(readSrc('src/components/modules/inventory/StockTransfersView.tsx').includes('serverEntity="invoice_items"'));
  assert.ok(readSrc('src/components/modules/customers/CustomersView.tsx').includes('serverEntity="invoice_items"'));
  assert.ok(readSrc('src/components/modules/inventory/StockCountView.tsx').includes('serverEntity="stock_count_items"'));
  assert.ok(readSrc('src/components/modules/treasury/TreasuryHubView.tsx').includes('serverEntity="rep_custody_ledger"'));
  console.log('PASS [7/7] Static wiring verified across all 12 targets (14 component bindings)');

  console.log('\nALL infiniteScrollReportsDetailsTests PASSED (7/7 groups on pg-mem)');
} finally {
  server.close();
  fs.rmSync(TMP_DIR_PG, { recursive: true, force: true });
}
