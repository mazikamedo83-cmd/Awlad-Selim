import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newDb } from 'pg-mem';

import { buildPrintableHtml, resolveEffectivePdfPrintRole } from '../../src/components/common/PdfExporter.ts';
import {
  clearPendingCartOp,
  enqueuePendingCartClear,
  enqueuePendingCartSave,
  executePendingCartOp,
  getPendingCartOp,
  shouldHydrateFromServerCart,
  type CartStorageLike,
} from '../../src/utils/customerCartSync.ts';
import type { SystemSettings } from '../../src/types/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty-final-acceptance-'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.TEJARTY_DATA_DIR = tempDataDir;
process.env.NODE_ENV = 'test';
process.env.AWLAD_JWT_SECRET = 'final-acceptance-test-secret-key-2026';

const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { createApiApp } = await import('../app.js');

function createPgMemPool() {
  const mem = newDb({ autoCreateForeignKeyIndices: true });
  const pgAdapter = mem.adapters.createPg();
  const MemPool = pgAdapter.Pool;
  const memPool = new MemPool();
  return {
    async query(sql: string, params?: unknown[]) {
      return memPool.query(sql, params);
    },
    async connect() {
      const client = await memPool.connect();
      return {
        query(sql: string, params?: unknown[]) {
          return client.query(sql, params);
        },
        release() {
          client.release();
        },
      };
    },
  };
}

function createMemoryStorage(): CartStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

async function req(baseUrl: string, method: string, urlPath: string, opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

// ============================================================================
// PART A: PDF Role-Scoped Print Settings (Scenarios 1–7)
// ============================================================================
console.log('=== PDF Role-Scoped Print Settings Tests ===');

const baseLayout = {
  marginTopMm: 4,
  marginBottomMm: 7,
  marginRightMm: 2,
  marginLeftMm: 2,
  fontSizePx: 11,
  headerFontSizePx: 15,
  metaFontSizePx: 9.5,
  totalsFontSizePx: 11,
  lineHeight: 1.4,
  rowHeightPx: 24,
  columnGapPx: 3,
  spacingPx: 6,
  tableToTotalsSpacingPx: 8,
  logoSizePx: 40,
  textAlign: 'right' as const,
  numberAlign: 'center' as const,
  wrapText: true,
};

const pdfSettings: Partial<SystemSettings> = {
  companyName: 'تجارتي ستور',
  defaultPrintMode: 'thermal80',
  invoiceNotes: 'تذييل عام مشترك',
  extraSettings: {
    thermalPrinter: {
      targetModel: 'Xprinter XP-Q805K',
      paperWidthMm: 80,
      printableWidthMm: 72,
      dpi: 203,
      fontScale: 1,
      density: 2,
      bottomFeedMm: 8,
      autoCut: true,
      silentPrint: false,
      defaultPrinterName: '',
      copies: 1,
      transportMode: 'auto',
      useArabicRasterForEscPos: true,
    },
    invoiceTemplate: {
      showLogo: true,
      showCompanyName: true,
      showCompanyAddress: true,
      showCompanyPhones: true,
      showPreviousBalance: true,
      showRemainingBalance: true,
      showSignatureBoxes: true,
      footerText: 'تذييل القالب العام',
      customPrintFields: [
        { id: 'cf-sales', label: 'رمز البيع', value: 'SLS-ONLY', type: 'text', placement: 'footer', visible: true, docTypes: ['sales'], order: 1 },
        { id: 'cf-stmt', label: 'رمز الكشف', value: 'STMT-ONLY', type: 'text', placement: 'footer', visible: true, docTypes: ['statement'], order: 2 },
      ],
    },
    dualInvoicePrintSettings: {
      customer: {
        ...baseLayout,
        columnWidthsPct: [40, 18, 17, 25],
        customElements: [
          { id: 'c1', type: 'text', text: 'CUSTOMER-ONLY-MARKER', visible: true },
          { id: 'c-xss', type: 'text', text: '<script>alert("xss")</script>', visible: true },
          { id: 'c-js-img', type: 'image', imageUrl: 'javascript:alert(1)', visible: true },
        ],
      },
      rep: {
        ...baseLayout,
        fontSizePx: 9,
        columnWidthsPct: [5, 25, 14, 9, 11, 17, 19],
        customElements: [
          { id: 'r1', type: 'text', text: 'REP-ONLY-MARKER', visible: true },
          { id: 'r-svg', type: 'image', imageUrl: 'data:image/svg+xml;base64,PHN2Zz4=', visible: true },
        ],
      },
    },
  },
};

await test('PDF 1. Rep report reads rep.customElements and NEVER leaks customer.customElements', () => {
  const html = buildPrintableHtml({
    title: 'تقرير المندوب',
    docTypeCategory: 'statement',
    printRole: 'rep',
    settings: pdfSettings,
  });
  assert.ok(html.includes('REP-ONLY-MARKER'));
  assert.ok(!html.includes('CUSTOMER-ONLY-MARKER'));
  assert.ok(html.includes('font-size: 9px'));
});

await test('PDF 2. Customer report reads customer.customElements and NEVER leaks rep.customElements', () => {
  const html = buildPrintableHtml({
    title: 'كشف حساب عميل',
    docTypeCategory: 'statement',
    printRole: 'customer',
    settings: pdfSettings,
  });
  assert.ok(html.includes('CUSTOMER-ONLY-MARKER'));
  assert.ok(!html.includes('REP-ONLY-MARKER'));
  assert.ok(html.includes('font-size: 11px'));
});

await test('PDF 3. Admin report inherits global margins/fonts while NEVER leaking customer or rep customElements', () => {
  const html = buildPrintableHtml({
    title: 'محضر جرد مخزن',
    docTypeCategory: 'all',
    printRole: 'admin',
    settings: pdfSettings,
  });
  assert.ok(!html.includes('CUSTOMER-ONLY-MARKER'));
  assert.ok(!html.includes('REP-ONLY-MARKER'));
  assert.ok(html.includes('padding: 4mm 2mm 8mm 2mm'));
  assert.ok(html.includes('font-size: 11px'));
  assert.ok(html.includes('تذييل القالب العام'));
});

await test('PDF 4. XSS HTML tags escaped and javascript:/SVG URLs strictly blocked in customElements', () => {
  const custHtml = buildPrintableHtml({ title: 'كشف', printRole: 'customer', settings: pdfSettings });
  assert.ok(!custHtml.includes('<script>alert("xss")</script>'));
  assert.ok(custHtml.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
  assert.ok(!custHtml.includes('javascript:alert(1)'));

  const repHtml = buildPrintableHtml({ title: 'تقرير', printRole: 'rep', settings: pdfSettings });
  assert.ok(!repHtml.includes('data:image/svg+xml'));
});

await test('PDF 5. docTypeCategory filtering isolates customPrintFields per document type', () => {
  const salesHtml = buildPrintableHtml({ title: 'فاتورة', docTypeCategory: 'sales', printRole: 'rep', settings: pdfSettings });
  assert.ok(salesHtml.includes('SLS-ONLY'));
  assert.ok(!salesHtml.includes('STMT-ONLY'));

  const stmtHtml = buildPrintableHtml({ title: 'كشف', docTypeCategory: 'statement', printRole: 'customer', settings: pdfSettings });
  assert.ok(stmtHtml.includes('STMT-ONLY'));
  assert.ok(!stmtHtml.includes('SLS-ONLY'));
});

await test('PDF 6. resolveEffectivePdfPrintRole never defaults ambiguous docs to customer', () => {
  assert.equal(resolveEffectivePdfPrintRole({}), 'admin');
  assert.equal(resolveEffectivePdfPrintRole({ docTypeCategory: 'custody' }), 'admin');
  assert.equal(resolveEffectivePdfPrintRole({ docTypeCategory: 'rep_report' }), 'rep');
  assert.equal(resolveEffectivePdfPrintRole({ docTypeCategory: 'customer_statement' }), 'customer');
  assert.equal(resolveEffectivePdfPrintRole({ printRole: 'rep', docTypeCategory: 'customer' }), 'rep');
});

await test('PDF 7. PdfExporter.ts has zero hardcoded customer role in resolveGlobalPrintConfig calls', () => {
  const exporterSrc = fs.readFileSync(path.join(ROOT, 'src/components/common/PdfExporter.ts'), 'utf8');
  assert.equal(/resolveGlobalPrintConfig\([^)]*['"]customer['"]/.test(exporterSrc), false);
});

// ============================================================================
// PART B: Customer Cart Client Sync Queue (offline clear, retry, page leave)
// ============================================================================
console.log('\n=== Customer Cart Sync Queue Tests ===');

await test('Cart Queue 1. Pending clear supersedes older save for same customer and isolates other customers', () => {
  const storage = createMemoryStorage();
  enqueuePendingCartSave('CUS-A', { items: [{ productId: 'P1', unitName: 'قطعة', unitFactor: 1, quantity: 2, unitPrice: 10 }], notes: 'n', baseRevision: 1 }, storage);
  enqueuePendingCartSave('CUS-B', { items: [{ productId: 'P2', unitName: 'قطعة', unitFactor: 1, quantity: 5, unitPrice: 20 }], notes: 'b', baseRevision: 3 }, storage);
  enqueuePendingCartClear('CUS-A', 1, 'clear-A-1', storage);

  assert.equal(getPendingCartOp('CUS-A', storage)?.kind, 'clear');
  assert.equal(getPendingCartOp('CUS-B', storage)?.kind, 'save');
  assert.equal(getPendingCartOp('CUS-B', storage)?.baseRevision, 3);
});

await test('Cart Queue 2. Failed DELETE keeps pending clear persisted until server confirms 200', async () => {
  const storage = createMemoryStorage();
  enqueuePendingCartClear('CUS-A', 2, 'clear-A-retry', storage);

  let deleteCalls = 0;
  const failRes = await executePendingCartOp('CUS-A', {
    storage,
    clearCart: async () => { deleteCalls += 1; throw Object.assign(new Error('offline'), { status: 0 }); },
    saveCart: async () => { throw new Error('must not call save when clear is pending'); },
    fetchCart: async () => ({ ok: true, cart: { customerId: 'CUS-A', items: [], notes: '', revision: 2, isDeleted: false, deletedAt: null, updatedAt: null } }),
  });
  assert.equal(failRes.status, 'failed');
  assert.equal(deleteCalls, 1);
  assert.equal(getPendingCartOp('CUS-A', storage)?.kind, 'clear');
  assert.equal(getPendingCartOp('CUS-A', storage)?.attempts, 1);

  // Retry succeeds -> clears pending op cleanly
  const okRes = await executePendingCartOp('CUS-A', {
    storage,
    clearCart: async ({ mutationId }) => {
      deleteCalls += 1;
      assert.equal(mutationId, 'clear-A-retry');
      return { ok: true, cart: { customerId: 'CUS-A', items: [], notes: '', revision: 3, isDeleted: true, deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() } };
    },
    saveCart: async () => { throw new Error('must not call save'); },
    fetchCart: async () => { throw new Error('not needed'); },
  });
  assert.equal(okRes.status, 'cleared');
  assert.equal(okRes.cart.revision, 3);
  assert.equal(getPendingCartOp('CUS-A', storage), null);
});

await test('Cart Queue 3. Hydration NEVER resurrects server items while pending clear exists', () => {
  const storage = createMemoryStorage();
  const clearOp = enqueuePendingCartClear('CUS-A', 2, 'clear-A-hyd', storage);
  const decision = shouldHydrateFromServerCart({
    pendingOp: clearOp,
    serverCart: { customerId: 'CUS-A', items: [{ productId: 'OLD', unitName: 'قطعة', unitFactor: 1, quantity: 9, unitPrice: 10 }], notes: '', revision: 2, isDeleted: false, deletedAt: null, updatedAt: null },
  });
  assert.equal(decision, 'execute_pending_clear');
  clearPendingCartOp('CUS-A', 'clear-A-hyd', storage);
});

await test('Cart Queue 4. 409 STALE_CART_VERSION syncs to server tombstone instead of overwriting', async () => {
  const storage = createMemoryStorage();
  enqueuePendingCartSave('CUS-A', { items: [{ productId: 'STALE', unitName: 'قطعة', unitFactor: 1, quantity: 1, unitPrice: 10 }], notes: '', baseRevision: 1, mutationId: 'save-stale' }, storage);
  const tombstone = { customerId: 'CUS-A', items: [], notes: '', revision: 2, isDeleted: true, deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  const res = await executePendingCartOp('CUS-A', {
    storage,
    saveCart: async () => {
      throw Object.assign(new Error('stale'), { status: 409, code: 'STALE_CART_VERSION', details: { currentCart: tombstone } });
    },
    clearCart: async () => { throw new Error('not needed'); },
    fetchCart: async () => ({ ok: true, cart: tombstone }),
  });
  assert.equal(res.status, 'conflict_synced');
  assert.equal(res.cart.isDeleted, true);
  assert.equal(res.cart.revision, 2);
  assert.equal(getPendingCartOp('CUS-A', storage), null);
});

await test('Cart Queue 5. Expired access token (401) during save retains pending op locally for retry', async () => {
  const storage = createMemoryStorage();
  enqueuePendingCartSave('CUS-A', { items: [{ productId: 'P1', unitName: 'قطعة', unitFactor: 1, quantity: 3, unitPrice: 15 }], notes: 'leave', baseRevision: 0, mutationId: 'save-401' }, storage);
  const res = await executePendingCartOp('CUS-A', {
    storage,
    saveCart: async () => { throw Object.assign(new Error('expired'), { status: 401 }); },
    clearCart: async () => { throw new Error('not needed'); },
    fetchCart: async () => { throw new Error('not needed'); },
  });
  assert.equal(res.status, 'failed');
  assert.equal(res.requiresAuth, true);
  assert.equal(getPendingCartOp('CUS-A', storage)?.mutationId, 'save-401');
});

// ============================================================================
// PART C: Full HTTP + pg-mem Backend Cart Versioning & Tombstone Tests
// ============================================================================
console.log('\n=== Backend Customer Cart Versioning & Tombstone Tests (pg-mem) ===');

const pgPool = createPgMemPool();
setInjectedPool(pgPool);
resetPgModeCache();
const initRes = await initializeSchema();
assert.equal(initRes.success, true, `Schema init failed: ${initRes.error || ''}`);

const app = createApiApp();
const server = app.listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const addr = server.address() as { port: number };
const baseUrl = `http://127.0.0.1:${addr.port}`;

try {
  // Bootstrap admin + register two customers (A and B) + activate both
  const boot = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
    body: { fullName: 'مدير', username: 'cart_admin', password: 'AdminPassword#2026' },
  });
  assert.equal(boot.status, 201);
  const adminToken = (await req(baseUrl, 'POST', '/api/auth/login', {
    body: { username: 'cart_admin', password: 'AdminPassword#2026' },
  })).json.accessToken;

  const regA = await req(baseUrl, 'POST', '/api/auth/register', {
    body: { role: 'customer', fullName: 'عميل أ', username: 'cart_cust_a', password: 'CustPassword#2026', phone: '01011110001' },
  });
  assert.equal(regA.status, 201, JSON.stringify(regA.json));
  const custAId = regA.json.customerProfile?.id || regA.json.customer?.id;
  assert.ok(custAId, 'customer A profile id missing');
  const actA = await req(baseUrl, 'POST', `/api/customers/${custAId}/account-status`, { token: adminToken, body: { accountStatus: 'active', minOrderAmount: 100 } });
  assert.equal(actA.status, 200, JSON.stringify(actA.json));
  const tokA = (await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'cart_cust_a', password: 'CustPassword#2026' } })).json.accessToken;
  assert.ok(tokA, 'customer A login token missing');

  const regB = await req(baseUrl, 'POST', '/api/auth/register', {
    body: { role: 'customer', fullName: 'عميل ب', username: 'cart_cust_b', password: 'CustPassword#2026', phone: '01011110002' },
  });
  assert.equal(regB.status, 201, JSON.stringify(regB.json));
  const custBId = regB.json.customerProfile?.id || regB.json.customer?.id;
  assert.ok(custBId, 'customer B profile id missing');
  const actB = await req(baseUrl, 'POST', `/api/customers/${custBId}/account-status`, { token: adminToken, body: { accountStatus: 'active', minOrderAmount: 100 } });
  assert.equal(actB.status, 200, JSON.stringify(actB.json));
  const tokB = (await req(baseUrl, 'POST', '/api/auth/login', { body: { username: 'cart_cust_b', password: 'CustPassword#2026' } })).json.accessToken;
  assert.ok(tokB, 'customer B login token missing');

  await test('Cart API 1. Initial GET returns revision 0 empty cart; unauth & non-customer blocked', async () => {
    assert.equal((await req(baseUrl, 'GET', '/api/storefront/cart')).status, 401);
    assert.equal((await req(baseUrl, 'GET', '/api/storefront/cart', { token: adminToken })).status, 403);
    const getA = await req(baseUrl, 'GET', '/api/storefront/cart', { token: tokA });
    assert.equal(getA.status, 200);
    assert.equal(getA.json.cart.revision, 0);
    assert.deepEqual(getA.json.cart.items, []);
  });

  await test('Cart API 2. Save increments revision; duplicate mutationId is idempotent', async () => {
    const save1 = await req(baseUrl, 'PUT', '/api/storefront/cart', {
      token: tokA,
      body: { items: [{ productId: 'P1', unitName: 'كرتونة', unitFactor: 1, quantity: 3, unitPrice: 50 }], notes: 'عاجل', baseRevision: 0, mutationId: 'm-save-1' },
    });
    assert.equal(save1.status, 200);
    assert.equal(save1.json.cart.revision, 1);
    assert.equal(save1.json.cart.items.length, 1);

    const dup = await req(baseUrl, 'PUT', '/api/storefront/cart', {
      token: tokA,
      body: { items: [{ productId: 'P1', unitName: 'كرتونة', unitFactor: 1, quantity: 3, unitPrice: 50 }], notes: 'عاجل', baseRevision: 0, mutationId: 'm-save-1' },
    });
    assert.equal(dup.status, 200);
    assert.equal(dup.json.deduplicated, true);
    assert.equal(dup.json.cart.revision, 1);
  });

  await test('Cart API 3. DELETE creates tombstone & increments revision; late stale PUT returns 409 and CANNOT resurrect items', async () => {
    const del1 = await req(baseUrl, 'DELETE', '/api/storefront/cart', {
      token: tokA,
      body: { mutationId: 'm-del-1' },
    });
    assert.equal(del1.status, 200);
    assert.equal(del1.json.cart.isDeleted, true);
    assert.equal(del1.json.cart.revision, 2);
    assert.deepEqual(del1.json.cart.items, []);

    // Repeated DELETE is idempotent (200 OK)
    const del2 = await req(baseUrl, 'DELETE', '/api/storefront/cart', { token: tokA, body: { mutationId: 'm-del-2' } });
    assert.equal(del2.status, 200);
    assert.equal(del2.json.alreadyEmpty, true);
    assert.equal(del2.json.cart.revision, 2);

    // Late stale PUT from before DELETE (baseRevision=1) MUST be rejected with 409 STALE_CART_VERSION
    const stalePut = await req(baseUrl, 'PUT', '/api/storefront/cart', {
      token: tokA,
      body: { items: [{ productId: 'GHOST', unitName: 'قطعة', unitFactor: 1, quantity: 99, unitPrice: 10 }], baseRevision: 1, mutationId: 'm-late-stale' },
    });
    assert.equal(stalePut.status, 409);
    assert.equal(stalePut.json.code, 'STALE_CART_VERSION');

    // Confirm cart remained empty tombstone
    const afterStale = await req(baseUrl, 'GET', '/api/storefront/cart', { token: tokA });
    assert.equal(afterStale.status, 200);
    assert.equal(afterStale.json.cart.isDeleted, true);
    assert.deepEqual(afterStale.json.cart.items, []);
    assert.equal(afterStale.json.cart.revision, 2);
  });

  await test('Cart API 4. New add using tombstone revision=2 succeeds cleanly and increments to 3', async () => {
    const freshSave = await req(baseUrl, 'PUT', '/api/storefront/cart', {
      token: tokA,
      body: { items: [{ productId: 'NEW-1', unitName: 'قطعة', unitFactor: 1, quantity: 1, unitPrice: 25 }], baseRevision: 2, mutationId: 'm-fresh-after-del' },
    });
    assert.equal(freshSave.status, 200);
    assert.equal(freshSave.json.cart.isDeleted, false);
    assert.equal(freshSave.json.cart.revision, 3);
    assert.equal(freshSave.json.cart.items[0].productId, 'NEW-1');
  });

  await test('Cart API 5. Strict customer isolation blocks cross-customer access with 403', async () => {
    const crossGet = await req(baseUrl, 'GET', `/api/storefront/cart?customerId=${encodeURIComponent(custAId)}`, { token: tokB });
    assert.equal(crossGet.status, 403);
    const crossPut = await req(baseUrl, 'PUT', '/api/storefront/cart', {
      token: tokB,
      body: { customerId: custAId, items: [], baseRevision: 0 },
    });
    assert.equal(crossPut.status, 403);
    const crossDel = await req(baseUrl, 'DELETE', `/api/storefront/cart?customerId=${encodeURIComponent(custAId)}`, { token: tokB });
    assert.equal(crossDel.status, 403);

    // Customer B's own cart stays completely independent
    const ownB = await req(baseUrl, 'GET', '/api/storefront/cart', { token: tokB });
    assert.equal(ownB.status, 200);
    assert.equal(ownB.json.cart.revision, 0);
    assert.deepEqual(ownB.json.cart.items, []);
  });

  await test('Cart API 6. DELETE on never-saved cart creates revision 1 tombstone blocking late baseRevision=0 PUT', async () => {
    const delB = await req(baseUrl, 'DELETE', '/api/storefront/cart', { token: tokB, body: { mutationId: 'm-del-b0' } });
    assert.equal(delB.status, 200);
    assert.equal(delB.json.cart.isDeleted, true);
    assert.equal(delB.json.cart.revision, 1);

    const latePutB = await req(baseUrl, 'PUT', '/api/storefront/cart', {
      token: tokB,
      body: { items: [{ productId: 'GHOST-B', unitName: 'قطعة', unitFactor: 1, quantity: 1, unitPrice: 5 }], baseRevision: 0, mutationId: 'm-late-b0' },
    });
    assert.equal(latePutB.status, 409);
    assert.equal(latePutB.json.code, 'STALE_CART_VERSION');
  });

  await test('Cart API 7. Schema re-initialization preserves existing customer_carts rows non-destructively', async () => {
    const before = await req(baseUrl, 'GET', '/api/storefront/cart', { token: tokA });
    const reinit = await initializeSchema();
    assert.equal(reinit.success, true);
    const after = await req(baseUrl, 'GET', '/api/storefront/cart', { token: tokA });
    assert.deepEqual(after.json.cart.items, before.json.cart.items);
    assert.equal(after.json.cart.revision, before.json.cart.revision);
  });

  console.log(`\nALL FINAL ACCEPTANCE FIX TESTS PASSED (${passed} checks)\n`);
} finally {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
