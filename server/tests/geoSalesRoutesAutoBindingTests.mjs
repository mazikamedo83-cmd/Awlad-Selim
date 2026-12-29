import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { newDb } from 'pg-mem';

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_geo_routes_'));
process.env.AWLAD_DATA_DIR = tempDataDir;
process.env.JWT_SECRET = 'geo_sales_routes_test_secret_2026_!#';

const { createApiApp } = await import('../app.js');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache, isPgMode } = await import('../db/stores/mode.js');
const { EGYPT_GOVERNORATES, GEO_GOVERNORATES, GEO_CITIES, GEO_NEIGHBORHOODS, findStaticGovernorate, findStaticCity, findStaticNeighborhood, getDistrictsForGovernorate, findNearestNeighborhoodByCoordinates } = await import('../utils/egyptLocations.js');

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

async function req(baseUrl, method, urlPath, { token, body } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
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

function createPgMemPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  const pgAdapter = db.adapters.createPg();
  const MemPool = pgAdapter.Pool;
  const memPool = new MemPool();

  return {
    db,
    memPool,
    async query(sql, params) {
      return memPool.query(sql, params);
    },
    async connect() {
      const client = await memPool.connect();
      let txBackup = null;
      return {
        async query(sql, params) {
          const normalized = typeof sql === 'string' ? sql.trim().toUpperCase() : '';
          if (normalized === 'BEGIN') {
            txBackup = db.backup();
            return client.query(sql, params);
          }
          if (normalized === 'COMMIT') {
            const res = await client.query(sql, params);
            txBackup = null;
            return res;
          }
          if (normalized === 'ROLLBACK') {
            const res = await client.query(sql, params);
            if (txBackup) {
              txBackup.restore();
              txBackup = null;
            }
            return res;
          }
          return client.query(sql, params);
        },
        release() {
          txBackup = null;
          client.release();
        },
      };
    },
  };
}

async function runSuite(modeName, setupFn) {
  console.log(`\n=== Geo Sales Routes Suite [${modeName}] ===`);
  await setupFn();
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    await test('0. Full attributed Egypt geography catalog and legacy ID compatibility', async () => {
      assert.equal(EGYPT_GOVERNORATES.length, 27, 'All 27 governorates must be present');
      assert.equal(GEO_GOVERNORATES.length, 27, 'All 27 normalized governorates must be present');
      assert.equal(GEO_CITIES.filter((city) => city.sourceId).length, 365, 'All 365 source districts must map to a city record');
      assert.ok(GEO_NEIGHBORHOODS.filter((nb) => nb.source === 'open-admin-data').length > 5_000, 'The 5,716-shiyakha source catalog must be substantially represented');
      assert.ok(GEO_NEIGHBORHOODS.length >= 5_716, 'Existing curated neighborhoods plus source shiyakhas must remain available');

      const sharqia = findStaticGovernorate('EG13');
      assert.equal(sharqia?.id, 'gov_sharqia', 'Legacy governorate ID must remain stable');
      const zagazig = GEO_CITIES.find((city) => city.name === 'الزقازيق' && city.governorateId === 'gov_sharqia');
      assert.equal(zagazig?.id, 'city_sharqia_الزقازيق', 'Legacy city ID must remain stable');
      const qawmiya = GEO_NEIGHBORHOODS.find((nb) => nb.name === 'القومية' && nb.cityId === zagazig?.id);
      assert.equal(qawmiya?.id, 'nb_sharqia_الزقازيق_القومية', 'Curated neighborhood ID must remain stable');

      const sourceDistrict = findStaticCity('EG1209');
      assert.equal(sourceDistrict?.name, 'مركز دكرنس', 'Source district ID must resolve');
      assert.equal(findStaticCity('EG1209', 'EG12')?.id, sourceDistrict?.id, 'Source governorate and district IDs must resolve together');
      assert.ok(getDistrictsForGovernorate('EG12').includes('مركز دكرنس'), 'District list must accept source governorate IDs');
      const sourceShiyakha = findStaticNeighborhood('EG120918');
      assert.equal(sourceShiyakha?.name, 'الجزيره', 'Source shiyakha ID must resolve');
      assert.equal(findStaticNeighborhood('EG120918', 'EG1209')?.id, sourceShiyakha?.id, 'Source district ID must scope shiyakha lookup');

      const coordinateBacked = GEO_NEIGHBORHOODS.find((item) => item.latitude != null && item.longitude != null && item.source === 'open-admin-data');
      assert.ok(coordinateBacked, 'At least one source neighborhood must have coordinates');
      const nearest = findNearestNeighborhoodByCoordinates({
        latitude: coordinateBacked.latitude,
        longitude: coordinateBacked.longitude,
        governorateId: coordinateBacked.governorateId,
        cityId: coordinateBacked.cityId,
      });
      assert.equal(nearest.matched, true, 'Exact source centroid must resolve');
      assert.equal(nearest.neighborhood?.id, coordinateBacked.id, 'Nearest lookup must preserve the stable neighborhood ID');
      assert.equal(nearest.distanceKm, 0, 'Exact centroid should have zero distance');
      const tooFar = findNearestNeighborhoodByCoordinates({
        latitude: 0.5,
        longitude: 0.5,
        governorateId: coordinateBacked.governorateId,
        cityId: coordinateBacked.cityId,
      });
      assert.equal(tooFar.matched, false, 'Coordinates far from the selected city must not be auto-assigned');

      const geoCitiesResponse = await req(baseUrl, 'GET', `/api/sales-routes/geo/cities?governorateId=${findStaticGovernorate('EG12').id}`);
      assert.equal(geoCitiesResponse.status, 200);
      assert.ok(geoCitiesResponse.json.cities.some((city) => city.id === sourceDistrict?.id), 'Geo API must expose source district records');
      const geoNeighborhoodsResponse = await req(baseUrl, 'GET', `/api/sales-routes/geo/neighborhoods?cityId=${sourceDistrict.id}&governorateId=${findStaticGovernorate('EG12').id}`);
      assert.equal(geoNeighborhoodsResponse.status, 200);
      assert.ok(geoNeighborhoodsResponse.json.neighborhoods.some((nb) => nb.id === sourceShiyakha?.id), 'Geo API must expose source shiyakha records');
    });

    // Bootstrap admin and log in
    const adminUsername = `admin_${modeName.toLowerCase()}`;
    const adminPassword = 'AdminPassword123!';
    const bootRes = await req(baseUrl, 'POST', '/api/auth/bootstrap-admin', {
      body: {
        fullName: 'مدير النظام',
        username: adminUsername,
        password: adminPassword,
        phone: '01000000001',
        companyName: 'تجارتي ستور',
      },
    });
    assert.equal(bootRes.status, 201, `bootstrap-admin failed: ${JSON.stringify(bootRes.json)}`);
    const adminLoginRes = await req(baseUrl, 'POST', '/api/auth/login', {
      body: { username: adminUsername, password: adminPassword },
    });
    assert.equal(adminLoginRes.status, 200, `admin login failed: ${JSON.stringify(adminLoginRes.json)}`);
    const adminToken = adminLoginRes.json.accessToken;
    assert.ok(adminToken, 'admin access token must exist');

    // Fetch default warehouse and create basic catalog item for order & invoice snapshot checks
    const admBoot = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
    assert.equal(admBoot.status, 200);
    const defaultWh = (admBoot.json.data?.warehouses || []).find((w) => w.isDefault) || admBoot.json.data?.warehouses?.[0];
    assert.ok(defaultWh?.id, 'Default warehouse must exist');

    const prodRes = await req(baseUrl, 'POST', '/api/products', {
      token: adminToken,
      body: {
        name: 'سكر أبيض فاخر 10 كجم',
        category: 'بقالة',
        baseUnit: 'كيس',
        purchasePrice: 250,
        sellingPrice: 300,
        wholesaleSellingPrice: 290,
        retailSellingPrice: 310,
        stockPerWarehouse: { [defaultWh.id]: 500 },
      },
    });
    assert.ok(prodRes.status === 200 || prodRes.status === 201, `product create failed: ${JSON.stringify(prodRes.json)}`);
    const productId = prodRes.json.product?.id || prodRes.json.id;
    assert.ok(productId);

    // Fetch hierarchy from public cascading API
    const govsRes = await req(baseUrl, 'GET', '/api/sales-routes/geo/governorates');
    assert.equal(govsRes.status, 200);
    const sharqia = govsRes.json.governorates.find((g) => g.name.includes('الشرقية'));
    assert.ok(sharqia, 'Sharqia governorate must exist in DB catalog');

    const citiesRes = await req(baseUrl, 'GET', `/api/sales-routes/geo/cities?governorateId=${encodeURIComponent(sharqia.id)}`);
    assert.equal(citiesRes.status, 200);
    const zagazig = citiesRes.json.cities.find((c) => c.name.includes('الزقازيق'));
    assert.ok(zagazig, 'Zagazig city must exist');

    const nbsRes = await req(baseUrl, 'GET', `/api/sales-routes/geo/neighborhoods?cityId=${encodeURIComponent(zagazig.id)}&governorateId=${encodeURIComponent(sharqia.id)}`);
    assert.equal(nbsRes.status, 200);
    assert.ok(nbsRes.json.neighborhoods.length >= 4, 'Zagazig must have multiple neighborhoods');

    const qawmiya = nbsRes.json.neighborhoods.find((n) => n.name.includes('القومية'));
    const ghasham = nbsRes.json.neighborhoods.find((n) => n.name.includes('الغشام'));
    const unmappedNb = nbsRes.json.neighborhoods.find((n) => n.id !== qawmiya?.id && n.id !== ghasham?.id);
    assert.ok(qawmiya && ghasham && unmappedNb, 'Distinct Zagazig neighborhoods required');

    // Verify public endpoint does NOT leak boundRouteId or boundRouteName
    assert.equal('boundRouteId' in qawmiya, false, 'Public neighborhood list must hide boundRouteId');
    assert.equal('boundRouteName' in qawmiya, false, 'Public neighborhood list must hide boundRouteName');

    let customNb = null;
    let routeA = null;
    let routeB = null;
    let custBound = null;
    let custUnmapped = null;
    let custToken = null;
    let order1 = null;
    let invoice1 = null;

    await test(`[${modeName}] 1&2. Create custom-named route and bind gov + city + multiple neighborhoods (+ custom area)`, async () => {
      const addNbRes = await req(baseUrl, 'POST', '/api/sales-routes/geo/neighborhoods', {
        token: adminToken,
        body: { governorateId: sharqia.id, cityId: zagazig.id, name: 'حي السلام الجديد' },
      });
      assert.equal(addNbRes.status, 201);
      customNb = addNbRes.json.neighborhood;
      assert.ok(customNb?.id);

      const createARes = await req(baseUrl, 'POST', '/api/sales-routes', {
        token: adminToken,
        body: {
          name: 'خط قطاع الشمال التجاري',
          description: 'تغطية القومية والسلام الجديد',
          status: 'active',
          governorateId: sharqia.id,
          cityId: zagazig.id,
          neighborhoodIds: [qawmiya.id, customNb.id],
        },
      });
      assert.equal(createARes.status, 201, JSON.stringify(createARes.json));
      routeA = createARes.json.route;
      assert.equal(routeA.name, 'خط قطاع الشمال التجاري');
      assert.equal(routeA.governorateId, sharqia.id);
      assert.equal(routeA.cityId, zagazig.id);
      assert.equal(routeA.neighborhoodCount, 2);

      // Admin neighborhoods list shows binding info
      const adminNbsRes = await req(baseUrl, 'GET', `/api/sales-routes/admin/geo/neighborhoods?cityId=${encodeURIComponent(zagazig.id)}`, { token: adminToken });
      assert.equal(adminNbsRes.status, 200);
      const qAdmin = adminNbsRes.json.neighborhoods.find((n) => n.id === qawmiya.id);
      assert.equal(qAdmin?.boundRouteId, routeA.id);
      assert.equal(qAdmin?.boundRouteName, routeA.name);
    });

    await test(`[${modeName}] 3&4. Register customer in bound neighborhood -> auto-assigned & resolved read-only`, async () => {
      const resolveRes = await req(
        baseUrl,
        'GET',
        `/api/sales-routes/resolve?governorateId=${encodeURIComponent(sharqia.id)}&cityId=${encodeURIComponent(zagazig.id)}&neighborhoodId=${encodeURIComponent(qawmiya.id)}`
      );
      assert.equal(resolveRes.status, 200);
      assert.equal(resolveRes.json.assigned, true);
      assert.equal('route' in resolveRes.json, false, 'Public resolver must not disclose route identity');

      const regRes = await req(baseUrl, 'POST', '/api/auth/register', {
        body: {
          role: 'customer',
          fullName: 'محمود القومية',
          username: `cust_qawm_${modeName.toLowerCase()}`,
          password: 'Password123!',
          phone: '01011112222',
          shopName: 'ماركت النور',
          governorateId: sharqia.id,
          cityId: zagazig.id,
          neighborhoodId: qawmiya.id,
          address: 'شارع القومية الرئيسي',
        },
      });
      assert.equal(regRes.status, 201, JSON.stringify(regRes.json));
      assert.equal(regRes.json.pendingActivation, true);
      assert.equal(regRes.json.routeInfo?.assigned, true);
      assert.equal(regRes.json.routeInfo?.route, null, 'Customer registration must not disclose route identity');
      assert.equal('salesRouteId' in (regRes.json.customerProfile || {}), false, 'Customer registration must not disclose route identity');
      assert.equal('routeAssignmentStatus' in (regRes.json.customerProfile || {}), false, 'Customer registration must not disclose internal route assignment state');
      custBound = regRes.json.customerProfile;
      const adminBootstrapAfterRegistration = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
      assert.equal(adminBootstrapAfterRegistration.status, 200);
      const internallyAssignedCustomer = adminBootstrapAfterRegistration.json.data.customers.find((customer) => customer.id === custBound.id);
      assert.equal(internallyAssignedCustomer?.salesRouteId, routeA.id);
      assert.equal(internallyAssignedCustomer?.routeAssignmentStatus, 'auto_assigned');

      // Public neighborhoods still do NOT leak route IDs/names
      const pubAgain = await req(baseUrl, 'GET', `/api/sales-routes/geo/neighborhoods?cityId=${encodeURIComponent(zagazig.id)}`);
      const pubQ = pubAgain.json.neighborhoods.find((n) => n.id === qawmiya.id);
      assert.equal('boundRouteId' in pubQ, false);
      assert.equal('boundRouteName' in pubQ, false);
      assert.equal(pubQ.hasAssignedRoute, true);
    });

    await test(`[${modeName}] 5. Reject customer route tampering on registration`, async () => {
      const tamperRes = await req(baseUrl, 'POST', '/api/auth/register', {
        body: {
          role: 'customer',
          fullName: 'عميل مخالف',
          username: `cust_tamper_${modeName.toLowerCase()}`,
          password: 'Password123!',
          phone: '01033334444',
          governorateId: sharqia.id,
          cityId: zagazig.id,
          neighborhoodId: qawmiya.id,
          proposedRouteId: 'FAKE-ROUTE-ID-999',
        },
      });
      assert.equal(tamperRes.status, 403, `Expected 403 tampering rejection, got ${tamperRes.status}`);
      assert.equal(tamperRes.json?.error?.code || tamperRes.json?.code, 'ROUTE_TAMPERING_REJECTED');

      const tamperUnmapped = await req(baseUrl, 'POST', '/api/auth/register', {
        body: {
          role: 'customer',
          fullName: 'عميل غير مربوط مخالف',
          username: `cust_tamper_unm_${modeName.toLowerCase()}`,
          password: 'Password123!',
          phone: '01033335555',
          governorateId: sharqia.id,
          cityId: zagazig.id,
          neighborhoodId: unmappedNb.id,
          salesRouteId: routeA.id,
        },
      });
      assert.equal(tamperUnmapped.status, 403);
      assert.equal(tamperUnmapped.json?.error?.code || tamperUnmapped.json?.code, 'ROUTE_TAMPERING_REJECTED');
    });

    await test(`[${modeName}] 6. Register customer in unmapped neighborhood -> allowed with clear Arabic message + appears in unmapped-areas`, async () => {
      const resUnm = await req(
        baseUrl,
        'GET',
        `/api/sales-routes/resolve?governorateId=${encodeURIComponent(sharqia.id)}&cityId=${encodeURIComponent(zagazig.id)}&neighborhoodId=${encodeURIComponent(unmappedNb.id)}`
      );
      assert.equal(resUnm.status, 200);
      assert.equal(resUnm.json.assigned, false);
      assert.equal(resUnm.json.message, 'سيتم مراجعة التغطية الجغرافية من الإدارة');

      const regUnm = await req(baseUrl, 'POST', '/api/auth/register', {
        body: {
          role: 'customer',
          fullName: 'عميل منطقة جديدة',
          username: `cust_unm_${modeName.toLowerCase()}`,
          password: 'Password123!',
          phone: '01055556666',
          governorateId: sharqia.id,
          cityId: zagazig.id,
          neighborhoodId: unmappedNb.id,
          address: 'منطقة غير مربوطة بعد',
        },
      });
      assert.equal(regUnm.status, 201, JSON.stringify(regUnm.json));
      assert.equal(regUnm.json.routeInfo?.assigned, false);
      assert.equal(regUnm.json.routeInfo?.message, 'سيتم مراجعة التغطية الجغرافية من الإدارة');
      assert.equal(regUnm.json.customerProfile?.salesRouteId || null, null);
      assert.equal('routeAssignmentStatus' in (regUnm.json.customerProfile || {}), false, 'Customer registration must not disclose internal route assignment state');
      custUnmapped = regUnm.json.customerProfile;

      const unmappedRes = await req(baseUrl, 'GET', '/api/sales-routes/unmapped-areas', { token: adminToken });
      assert.equal(unmappedRes.status, 200);
      const hit = unmappedRes.json.areas.find((a) => a.neighborhoodId === unmappedNb.id);
      assert.ok(hit, 'Unmapped area must surface in admin unmapped-areas report');
      assert.ok(hit.customerCount >= 1);
    });

    await test(`[${modeName}] 7. Two active routes in same city + conflict rejection on overlapping neighborhood`, async () => {
      // Overlapping neighborhood must fail with 409
      const conflictRes = await req(baseUrl, 'POST', '/api/sales-routes', {
        token: adminToken,
        body: {
          name: 'خط مكرر متعارض',
          governorateId: sharqia.id,
          cityId: zagazig.id,
          neighborhoodIds: [qawmiya.id, ghasham.id],
        },
      });
      assert.equal(conflictRes.status, 409, `Expected 409 conflict, got ${conflictRes.status}: ${JSON.stringify(conflictRes.json)}`);
      assert.equal(conflictRes.json?.error?.code || conflictRes.json?.code, 'ROUTE_NEIGHBORHOOD_CONFLICT');

      // Disjoint neighborhood in the SAME city succeeds
      const createBRes = await req(baseUrl, 'POST', '/api/sales-routes', {
        token: adminToken,
        body: {
          name: 'خط قطاع الغرب',
          governorateId: sharqia.id,
          cityId: zagazig.id,
          neighborhoodIds: [ghasham.id],
        },
      });
      assert.equal(createBRes.status, 201, JSON.stringify(createBRes.json));
      routeB = createBRes.json.route;
      assert.notEqual(routeB.id, routeA.id);
    });

    await test(`[${modeName}] 10a. Create order & invoice for bound customer capturing original route snapshot`, async () => {
      // Activate customer & log in
      const actRes = await req(baseUrl, 'POST', `/api/customers/${custBound.id}/account-status`, {
        token: adminToken,
        body: { accountStatus: 'active', minOrderAmount: 100 },
      });
      assert.equal(actRes.status, 200);

      const loginRes = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { username: `cust_qawm_${modeName.toLowerCase()}`, password: 'Password123!' },
      });
      assert.equal(loginRes.status, 200);
      custToken = loginRes.json.accessToken;
      assert.equal(loginRes.json.customerProfile?.salesRouteName, undefined, 'Customer login profile must not expose internal sales-route assignments');

      const authMeRes = await req(baseUrl, 'GET', '/api/auth/me', { token: custToken });
      assert.equal(authMeRes.status, 200);
      assert.equal(authMeRes.json.customerProfile?.salesRouteId, undefined, 'Customer /auth/me must not expose the assigned route ID');
      assert.equal(authMeRes.json.customerProfile?.salesRouteName, undefined, 'Customer /auth/me must not expose the assigned route name');
      assert.equal(authMeRes.json.representativeProfile, null, 'Customer /auth/me must not expose representative profile data');

      const ordRes = await req(baseUrl, 'POST', '/api/orders', {
        token: custToken,
        body: {
          customerId: custBound.id,
          items: [{ productId, unit: 'كيس', quantity: 10 }],
        },
      });
      assert.equal(ordRes.status, 201, JSON.stringify(ordRes.json));
      order1 = ordRes.json.order;
      assert.equal(order1.salesRouteId, undefined, 'Customer-facing order response must not expose internal route assignment');
      const adminOrderRes = await req(baseUrl, 'GET', `/api/orders/${order1.id}`, { token: adminToken });
      assert.equal(adminOrderRes.status, 200);
      assert.equal(adminOrderRes.json.order.salesRouteId, routeA.id, 'Internal route snapshot must remain persisted for staff workflows');

      const invRes = await req(baseUrl, 'POST', '/api/invoices/sales', {
        token: adminToken,
        body: {
          customerId: custBound.id,
          paymentType: 'credit',
          items: [{ productId, unit: 'كيس', quantity: 1, unitPrice: 300 }],
        },
      });
      assert.equal(invRes.status, 201, JSON.stringify(invRes.json));
      invoice1 = invRes.json.invoice || invRes.json;
      assert.equal(invoice1.salesRouteId, routeA.id);
      assert.equal(invoice1.salesRouteName, 'خط قطاع الشمال التجاري');

      const customerStatementRes = await req(baseUrl, 'GET', '/api/customers/me/statement', { token: custToken });
      assert.equal(customerStatementRes.status, 200);
      assert.equal(customerStatementRes.json.customer?.salesRouteId, undefined, 'Customer statement must hide assigned route ID');
      assert.equal(customerStatementRes.json.customer?.assignedRep, undefined, 'Customer statement must hide assigned representative');
      const statementOrder = customerStatementRes.json.orders.find((order) => order.id === order1.id);
      assert.ok(statementOrder, 'Customer statement must include the customer order');
      assert.equal(statementOrder.salesRouteId, undefined, 'Customer statement order must hide route ID');
      assert.equal(statementOrder.representativeName, undefined, 'Customer statement order must hide representative identity');

      const customerInvoicesRes = await req(baseUrl, 'GET', '/api/invoices/my', { token: custToken });
      assert.equal(customerInvoicesRes.status, 200);
      const customerInvoice = customerInvoicesRes.json.invoices.find((invoice) => invoice.id === invoice1.id);
      assert.ok(customerInvoice, 'Customer invoice list must include the invoice');
      assert.equal(customerInvoice.salesRouteId, undefined, 'Customer invoice response must hide route ID');
      assert.equal(customerInvoice.representativeId, undefined, 'Customer invoice response must hide representative ID');
      assert.equal(customerInvoice.representativeName, undefined, 'Customer invoice response must hide representative identity');
    });

    await test(`[${modeName}] 8&10b. Move neighborhood from Route A to Route B -> customer moves, history logged, old order/invoice untouched`, async () => {
      const moveRes = await req(baseUrl, 'POST', `/api/sales-routes/${routeA.id}/move-neighborhood`, {
        token: adminToken,
        body: {
          toRouteId: routeB.id,
          neighborhoodId: qawmiya.id,
          reason: 'إعادة هيكلة التوزيع',
        },
      });
      assert.equal(moveRes.status, 200, JSON.stringify(moveRes.json));
      assert.equal(moveRes.json.movedCustomersCount, 1);

      // Customer now points to Route B
      const histRes = await req(baseUrl, 'GET', `/api/sales-routes/customers/${custBound.id}/history`, { token: adminToken });
      assert.equal(histRes.status, 200);
      assert.ok(histRes.json.history.length >= 2, 'History must record both auto-assignment and neighborhood move');
      const latest = histRes.json.history[0];
      assert.equal(latest.toRouteId, routeB.id);
      assert.equal(latest.fromRouteId, routeA.id);

      // Resolution now returns Route B
      const resolveAfter = await req(
        baseUrl,
        'GET',
        `/api/sales-routes/resolve?governorateId=${encodeURIComponent(sharqia.id)}&cityId=${encodeURIComponent(zagazig.id)}&neighborhoodId=${encodeURIComponent(qawmiya.id)}`,
        { token: adminToken }
      );
      assert.equal(resolveAfter.json.assigned, true);
      assert.equal('route' in resolveAfter.json, false, 'Public resolver must not disclose route identity even to an authenticated caller');
      const movedCustomerBootstrap = await req(baseUrl, 'GET', '/api/admin/bootstrap', { token: adminToken });
      const movedCustomer = movedCustomerBootstrap.json.data.customers.find((customer) => customer.id === custBound.id);
      assert.equal(movedCustomer?.salesRouteId, routeB.id, 'Internal customer assignment must move to Route B');

      // Old order & invoice keep Route A snapshot!
      const ordersRes = await req(baseUrl, 'GET', '/api/orders', { token: adminToken });
      const fetchedOrd = (ordersRes.json.orders || []).find((o) => o.id === order1.id);
      assert.equal(fetchedOrd?.salesRouteId, routeA.id, 'Historical order route snapshot must remain untouched');
      assert.equal(fetchedOrd?.salesRouteName, 'خط قطاع الشمال التجاري');

      const invsRes = await req(baseUrl, 'GET', `/api/invoices/${invoice1.id}`, { token: adminToken });
      const fetchedInv = invsRes.json.invoice || invsRes.json;
      assert.equal(fetchedInv?.salesRouteId, routeA.id, 'Historical invoice route snapshot must remain untouched');
      assert.equal(fetchedInv?.salesRouteName, 'خط قطاع الشمال التجاري');
    });

    await test(`[${modeName}] 9. Edit route name safely without corrupting customer assignment`, async () => {
      const editRes = await req(baseUrl, 'PUT', `/api/sales-routes/${routeB.id}`, {
        token: adminToken,
        body: { name: 'خط قطاع الغرب المحدث' },
      });
      assert.equal(editRes.status, 200);
      assert.equal(editRes.json.route.name, 'خط قطاع الغرب المحدث');

      const resolveEdited = await req(
        baseUrl,
        'GET',
        `/api/sales-routes/resolve?governorateId=${encodeURIComponent(sharqia.id)}&cityId=${encodeURIComponent(zagazig.id)}&neighborhoodId=${encodeURIComponent(qawmiya.id)}`
      );
      assert.equal(resolveEdited.json.assigned, true);
      assert.equal('route' in resolveEdited.json, false, 'Public resolver must not disclose route identity');
      const adminNeighborhoodsAfterRename = await req(baseUrl, 'GET', `/api/sales-routes/admin/geo/neighborhoods?cityId=${encodeURIComponent(zagazig.id)}`, { token: adminToken });
      const renamedNeighborhood = adminNeighborhoodsAfterRename.json.neighborhoods.find((n) => n.id === qawmiya.id);
      assert.equal(renamedNeighborhood?.boundRouteId, routeB.id);
      assert.equal(renamedNeighborhood?.boundRouteName, 'خط قطاع الغرب المحدث');
    });

    await test(`[${modeName}] 11. RBAC blocks customer from creating, updating, moving, or deleting routes`, async () => {
      const cCreate = await req(baseUrl, 'POST', '/api/sales-routes', {
        token: custToken,
        body: { name: 'خط غير مصرح' },
      });
      assert.equal(cCreate.status, 403);

      const cUpdate = await req(baseUrl, 'PUT', `/api/sales-routes/${routeB.id}`, {
        token: custToken,
        body: { name: 'تعديل غير مصرح' },
      });
      assert.equal(cUpdate.status, 403);

      const cMove = await req(baseUrl, 'POST', `/api/sales-routes/${routeB.id}/move-neighborhood`, {
        token: custToken,
        body: { toRouteId: routeA.id, neighborhoodId: qawmiya.id },
      });
      assert.equal(cMove.status, 403);

      const cDel = await req(baseUrl, 'DELETE', `/api/sales-routes/${routeB.id}`, { token: custToken });
      assert.equal(cDel.status, 403);

      // Customer self-profile edit cannot tamper with salesRouteId
      const cSelfTamper = await req(baseUrl, 'PUT', '/api/customers/me', {
        token: custToken,
        body: { salesRouteId: routeA.id },
      });
      assert.equal(cSelfTamper.status, 403);
    });

    await test(`[${modeName}] 12. Safe delete blocks referenced routes (409) & deletes unused routes; rebind-existing-customers works`, async () => {
      // Route A is still referenced by historical order1/invoice1 -> must block delete
      const delRef = await req(baseUrl, 'DELETE', `/api/sales-routes/${routeA.id}`, { token: adminToken });
      assert.equal(delRef.status, 409, `Expected 409 ROUTE_IN_USE, got ${delRef.status}`);

      // Create an unused route bound to unmappedNb, test rebind, then create & delete an unused route
      const createCRes = await req(baseUrl, 'POST', '/api/sales-routes', {
        token: adminToken,
        body: {
          name: 'خط التوسع الجديد',
          governorateId: sharqia.id,
          cityId: zagazig.id,
          neighborhoodIds: [unmappedNb.id],
          syncExistingCustomers: false,
        },
      });
      assert.equal(createCRes.status, 201);
      const routeC = createCRes.json.route;

      const rebindRes = await req(baseUrl, 'POST', '/api/sales-routes/rebind-existing-customers', {
        token: adminToken,
        body: { onlyUnassigned: true },
      });
      assert.equal(rebindRes.status, 200);
      assert.ok(rebindRes.json.reboundCount >= 1, `Expected custUnmapped rebound, got ${JSON.stringify(rebindRes.json)}`);

      const createTmp = await req(baseUrl, 'POST', '/api/sales-routes', {
        token: adminToken,
        body: { name: 'خط مؤقت للحذف' },
      });
      assert.equal(createTmp.status, 201);
      const delOk = await req(baseUrl, 'DELETE', `/api/sales-routes/${createTmp.json.route.id}`, { token: adminToken });
      assert.equal(delOk.status, 200);
      assert.equal(delOk.json.deletedId, createTmp.json.route.id);

      // Keep lint happy
      assert.ok(custUnmapped?.id && routeC?.id);
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

let pgDataDir = null;
try {
  await runSuite('JSON_LEDGER', async () => {
    setInjectedPool(null);
    resetPgModeCache();
    assert.equal(await isPgMode(), false);
  });

  await runSuite('PG_MEM', async () => {
    pgDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_geo_routes_pg_'));
    process.env.AWLAD_DATA_DIR = pgDataDir;
    const pool = createPgMemPool();
    setInjectedPool(pool);
    resetPgModeCache();
    const schemaRes = await initializeSchema();
    assert.equal(schemaRes.success, true, `Schema init failed: ${JSON.stringify(schemaRes)}`);
    assert.equal(await isPgMode(), true);
  });

  console.log(`\nALL GEO SALES ROUTE TESTS PASSED: ${passed} checks`);
} finally {
  setInjectedPool(null);
  resetPgModeCache();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
  if (pgDataDir) fs.rmSync(pgDataDir, { recursive: true, force: true });
}
