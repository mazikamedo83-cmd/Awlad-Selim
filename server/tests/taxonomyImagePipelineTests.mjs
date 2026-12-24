import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { newDb } from 'pg-mem';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty-tax-img-pipeline-'));
process.env.AWLAD_DATA_DIR = TMP_DIR;
process.env.TEJARTY_DATA_DIR = TMP_DIR;
process.env.JWT_SECRET = 'test_jwt_secret_key_for_taxonomy_image_pipeline_2026_secure';
for (const k of [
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
  delete process.env[k];
}

const VALID_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const VALID_JPG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
const VALID_WEBP =
  'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';
const FAKE_PNG = `data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`;

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const { resolveTaxonomyImageInput, findStoredTaxonomyImageFile } = await import('../utils/taxonomyMedia.js');
const { findStoredProductImageFile } = await import('../utils/productMedia.js');

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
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
  const ct = res.headers.get('content-type') || '';
  const json = ct.includes('application/json') ? await res.json().catch(() => null) : null;
  return { status: res.status, json, res };
}

function createPgMemPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  const pgAdapter = db.adapters.createPg();
  const memPool = new pgAdapter.Pool();
  return {
    async query(sql, params) {
      return memPool.query(sql, params);
    },
    async connect() {
      const client = await memPool.connect();
      return {
        query: (sql, params) => client.query(sql, params),
        release: () => client.release(),
      };
    },
  };
}

async function runModeSuite(modeLabel, pgPool = null) {
  console.log(`\n=== Taxonomy Image Pipeline (${modeLabel}) ===`);
  if (pgPool) {
    setInjectedPool(pgPool);
    resetPgModeCache();
    const init = await initializeSchema();
    assert.equal(init.success, true, init.error || 'pg-mem init failed');
  } else {
    setInjectedPool(null);
    resetPgModeCache();
  }

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const bootRes = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: { fullName: 'مدير الصور', username: `img_admin_${modeLabel}`, password: 'StrongPassword!2026' },
    });
    assert.equal(bootRes.status, 201);

    const adminToken = (
      await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: `img_admin_${modeLabel}`, password: 'StrongPassword!2026' },
      })
    ).json.accessToken;

    const custReg = await req(baseUrl, 'POST', '/api/auth/register', {
      body: {
        role: 'customer',
        fullName: 'عميل الصور',
        username: `img_cust_${modeLabel}`,
        password: 'StrongPassword!2026',
        phone: `0109900${modeLabel === 'PG' ? '1111' : '2222'}`,
      },
    });
    assert.equal(custReg.status, 201);
    const actRes = await req(baseUrl, 'POST', `/api/customers/${custReg.json.customerProfile.id}/account-status`, {
      token: adminToken,
      body: { accountStatus: 'active', minOrderAmount: 500 },
    });
    assert.equal(actRes.status, 200, `Expected customer activation 200, got ${actRes.status}: ${JSON.stringify(actRes.json)}`);
    const custToken = (
      await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: `img_cust_${modeLabel}`, password: 'StrongPassword!2026' },
      })
    ).json.accessToken;

    let grp = null;
    let cat = null;
    let prod = null;

    await test(`[${modeLabel}] 1. Add/Edit department & group images (PNG/JPG/WebP), strip leaked tokens, verify isolation`, async () => {
      // Create department with PNG
      const gRes = await req(baseUrl, 'POST', '/api/products/groups', {
        token: adminToken,
        body: { name: `مشروبات ${modeLabel}`, image: VALID_PNG },
      });
      assert.equal(gRes.status, 201);
      grp = gRes.json.productGroup;
      assert.ok(grp.image && grp.image.startsWith(`/api/products/groups/${grp.id}/image?v=`));

      // Create group under department with WebP
      const cRes = await req(baseUrl, 'POST', '/api/products/categories', {
        token: adminToken,
        body: { name: `عصائر ${modeLabel}`, groupId: grp.id, image: VALID_WEBP },
      });
      assert.equal(cRes.status, 201);
      cat = cRes.json.category;
      assert.ok(cat.image && cat.image.startsWith(`/api/products/categories/${cat.id}/image?v=`));

      // Create product with JPG — verify product images & prices remain intact and isolated
      const pRes = await req(baseUrl, 'POST', '/api/products', {
        token: adminToken,
        body: {
          code: `IMG-SKU-${modeLabel}`,
          name: `منتج اختبار ${modeLabel}`,
          groupId: grp.id,
          categoryId: cat.id,
          baseUnit: 'عبوة',
          purchasePrice: 10,
          sellingPrice: 15,
          wholesaleSellingPrice: 15,
          retailSellingPrice: 19,
          image: VALID_JPG,
        },
      });
      assert.equal(pRes.status, 201);
      prod = pRes.json.product;
      assert.ok(prod.image && prod.image.startsWith(`/api/products/${prod.id}/image?v=`));
      assert.equal(prod.sellingPrice, 15);
      assert.equal(prod.retailSellingPrice, 19);

      // Update department name WITHOUT sending image -> image must be preserved
      const gRename = await req(baseUrl, 'PUT', `/api/products/groups/${grp.id}`, {
        token: adminToken,
        body: { name: `مشروبات محدثة ${modeLabel}` },
      });
      assert.equal(gRename.status, 200);
      assert.equal(gRename.json.productGroup.image, grp.image);

      // Attempt to save canonical URL containing leaked ?token=... -> must strip token cleanly
      const gTokenStrip = await req(baseUrl, 'PUT', `/api/products/groups/${grp.id}`, {
        token: adminToken,
        body: { image: `http://127.0.0.1:3000${grp.image}&token=SHOULD_BE_STRIPPED&access_token=ALSO_STRIP` },
      });
      assert.equal(gTokenStrip.status, 200);
      assert.ok(!gTokenStrip.json.productGroup.image.includes('token='), 'JWT token must be stripped from saved image URL');
      assert.equal(gTokenStrip.json.productGroup.image, grp.image);

      // Replace department image with JPG -> hash version (?v=) must change
      const gEditImg = await req(baseUrl, 'PUT', `/api/products/groups/${grp.id}`, {
        token: adminToken,
        body: { image: VALID_JPG },
      });
      assert.equal(gEditImg.status, 200);
      assert.notEqual(gEditImg.json.productGroup.image, grp.image, 'Updated image must produce a new cache-busting ?v= hash');
      grp = gEditImg.json.productGroup;

      // Files stored in completely separate directories
      assert.ok(findStoredTaxonomyImageFile('groups', grp.id));
      assert.ok(findStoredTaxonomyImageFile('categories', cat.id));
      assert.ok(findStoredProductImageFile(prod.id));
    });

    await test(`[${modeLabel}] 2. Serving headers, Bearer & query-token auth, ETag 304, and 401 unauth`, async () => {
      // Unauthenticated rejected
      const unauth = await fetch(`${baseUrl}${grp.image}`);
      assert.equal(unauth.status, 401);

      // Bearer header auth succeeds with hardened cache & CORP headers
      const bearerRes = await fetch(`${baseUrl}${grp.image}`, {
        headers: { Authorization: `Bearer ${custToken}` },
      });
      assert.equal(bearerRes.status, 200);
      assert.equal(bearerRes.headers.get('content-type'), 'image/jpeg');
      assert.ok((bearerRes.headers.get('cache-control') || '').includes('must-revalidate'));
      assert.ok((bearerRes.headers.get('vary') || '').toLowerCase().includes('authorization'));
      assert.equal(bearerRes.headers.get('cross-origin-resource-policy'), 'cross-origin');
      assert.equal(bearerRes.headers.get('x-content-type-options'), 'nosniff');
      const etag = bearerRes.headers.get('etag');
      assert.ok(etag, 'ETag header must be present');

      // Conditional ETag -> 304 Not Modified
      const res304 = await fetch(`${baseUrl}${grp.image}`, {
        headers: { Authorization: `Bearer ${custToken}`, 'If-None-Match': etag },
      });
      assert.equal(res304.status, 304);

      // Query-token fallback works for category image too
      const qRes = await fetch(`${baseUrl}${cat.image}&token=${encodeURIComponent(custToken)}`);
      assert.equal(qRes.status, 200);
      assert.equal(qRes.headers.get('content-type'), 'image/webp');

      // Product image still serves cleanly
      const pImgRes = await fetch(`${baseUrl}${prod.image}`, {
        headers: { Authorization: `Bearer ${custToken}` },
      });
      assert.equal(pImgRes.status, 200);
      assert.equal(pImgRes.headers.get('content-type'), 'image/jpeg');
    });

    await test(`[${modeLabel}] 3. Live delta sync & SSE data_changed broadcast propagate taxonomy image updates without reload`, async () => {
      const sseController = new AbortController();
      let sseBuffer = '';
      const ssePromise = fetch(`${baseUrl}/api/realtime/stream?token=${encodeURIComponent(custToken)}`, {
        signal: sseController.signal,
      }).then(async (res) => {
        assert.equal(res.status, 200);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        try {
          while (!sseController.signal.aborted) {
            const { value, done } = await reader.read();
            if (done) break;
            sseBuffer += decoder.decode(value, { stream: true });
            if (sseBuffer.includes('data_changed') && sseBuffer.includes('/categories/')) {
              sseController.abort();
              break;
            }
          }
        } catch {
          // aborted cleanly once event received
        }
      });

      // Give SSE connection a brief moment to register in realtime hub
      await new Promise((r) => setTimeout(r, 80));

      try {
        const oldSince = new Date(Date.now() - 60_000).toISOString();
        const updRes = await req(baseUrl, 'PUT', `/api/products/categories/${cat.id}`, {
          token: adminToken,
          body: { image: VALID_PNG },
        });
        assert.equal(updRes.status, 200);
        const newCatImg = updRes.json.category.image;
        assert.notEqual(newCatImg, cat.image);
        cat = updRes.json.category;

        // Wait up to 1.5s for live SSE data_changed delivery
        await Promise.race([
          ssePromise,
          new Promise((r) => setTimeout(() => { sseController.abort(); r(); }, 1500)),
        ]);
        assert.ok(
          sseBuffer.includes('event: data_changed') && sseBuffer.includes('"entity":"products"'),
          `Expected live SSE data_changed event on /api/realtime/stream, got: ${sseBuffer.slice(0, 300)}`
        );

        // Customer delta sync must return updated productGroups and categories with new image URL
        const deltaPull = await req(baseUrl, 'GET', `/api/sync/pull?since=${encodeURIComponent(oldSince)}`, {
          token: custToken,
        });
        assert.equal(deltaPull.status, 200);
        const syncedGrp = (deltaPull.json.productGroups || []).find((g) => g.id === grp.id);
        const syncedCat = (deltaPull.json.categories || []).find((c) => c.id === cat.id);
        assert.equal(syncedGrp?.image, grp.image, 'Delta pull must include latest department image');
        assert.equal(syncedCat?.image, cat.image, 'Delta pull must include latest group image');
      } finally {
        sseController.abort();
      }
    });

    await test(`[${modeLabel}] 4. Spoofed bytes rejected & clearImage deletes cleanly without touching products`, async () => {
      assert.throws(() => resolveTaxonomyImageInput('groups', 'GRP-SPOOF', { image: FAKE_PNG }, null));

      const clearRes = await req(baseUrl, 'PUT', `/api/products/categories/${cat.id}`, {
        token: adminToken,
        body: { clearImage: true },
      });
      assert.equal(clearRes.status, 200);
      assert.equal(clearRes.json.category.image, undefined);
      assert.equal(findStoredTaxonomyImageFile('categories', cat.id), null);

      // Product image must STILL exist!
      const pStillThere = await fetch(`${baseUrl}${prod.image}`, {
        headers: { Authorization: `Bearer ${custToken}` },
      });
      assert.equal(pStillThere.status, 200);
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

try {
  await runModeSuite('JSON', null);
  await runModeSuite('PG', createPgMemPool());

  await test('5. Frontend resilience contracts: ResilientImage, independent taxonomy cache, bounded concurrency, no permanent lockout', () => {
    const resilient = read('src/components/common/ResilientImage.tsx');
    assert.ok(resilient.includes('fetchAuthenticatedImageDataUrl'), 'ResilientImage must fallback to Bearer fetch');
    assert.ok(resilient.includes('RETRY_DELAYS_MS'), 'ResilientImage must retry with exponential backoff');
    assert.ok(resilient.includes("loading = 'eager'"), 'ResilientImage must default to eager loading for WebView reliability');
    assert.ok(resilient.includes("window.addEventListener('online'"), 'ResilientImage must auto-recover on online event');
    assert.ok(resilient.includes('visibilitychange'), 'ResilientImage must auto-recover when tab becomes visible');
    assert.ok(resilient.includes('abortRef'), 'ResilientImage must abort in-flight fetches on unmount');

    const mediaCache = read('src/services/mediaCache.ts');
    assert.ok(mediaCache.includes('WARM_CONCURRENCY = 3'), 'mediaCache must bound warming concurrency');
    assert.ok(mediaCache.includes('DEFAULT_FETCH_TIMEOUT_MS'), 'mediaCache must apply AbortController timeouts');
    assert.ok(mediaCache.includes('FAILURE_COOLDOWN_MS'), 'mediaCache must cool down repeated failures');
    assert.ok(mediaCache.includes('export async function warmTaxonomyMediaCache'), 'mediaCache must export independent warmTaxonomyMediaCache');
    assert.ok(mediaCache.includes('export function resolveTaxonomyAssetUrl'), 'mediaCache must export independent resolveTaxonomyAssetUrl');
    assert.ok(mediaCache.includes('tax_${kind}_'), 'Taxonomy cache keys must be isolated from product cache keys');
    assert.ok(mediaCache.includes('prod_${product.id}_'), 'Product cache keys must remain untouched');

    const portal = read('src/components/modules/mobile/CustomerPortal.tsx');
    assert.ok(!portal.includes('failedTaxonomyImages'), 'CustomerPortal must not have permanent failedTaxonomyImages lockout');
    assert.ok(portal.includes('<ResilientImage'), 'CustomerPortal must render taxonomy images via ResilientImage');
    assert.ok(portal.includes('warmTaxonomyMediaCache'), 'CustomerPortal must independently warm taxonomy media');
    assert.ok(portal.includes('productGroups={data.productGroups || []}'), 'CustomerPortal must pass productGroups to Home');

    const home = read('src/components/modules/mobile/CustomerStorefrontHome.tsx');
    assert.ok(!home.includes('failedBannerIds'), 'CustomerStorefrontHome must not have permanent failedBannerIds lockout');
    assert.ok(home.includes('<ResilientImage'), 'CustomerStorefrontHome must render banners/collections/categories via ResilientImage');
    assert.ok(home.includes('warmTaxonomyMediaCache'), 'CustomerStorefrontHome must independently warm taxonomy media');

    const inv = read('src/components/modules/inventory/InventoryView.tsx');
    assert.ok(inv.includes('previewSrc='), 'InventoryView edit modals must pass authenticated previewSrc');
    assert.ok(inv.includes('<ResilientImage'), 'InventoryView must display department/group images with ResilientImage');

    const picker = read('src/components/common/ProductImagePicker.tsx');
    assert.ok(picker.includes('previewSrc?: string'), 'ProductImagePicker must support previewSrc prop');

    const ctx = read('src/context/DataContext.tsx');
    assert.ok(ctx.includes('res?.productGroup') && ctx.includes('res?.category'), 'DataContext must immediately patch created/updated groups and categories');
  });

  await test('6. Product media pipeline untouched check', () => {
    const productMedia = read('server/utils/productMedia.js');
    assert.ok(productMedia.includes('resolveProductImageInput') && productMedia.includes('findStoredProductImageFile'));
  });

  console.log(`\nALL TAXONOMY IMAGE PIPELINE TESTS PASSED: ${passed}`);
} finally {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
}
