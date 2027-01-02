import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newDb } from 'pg-mem';
import {
  DEFAULT_SALES_INDICATORS_SETTINGS,
  computeFallbackChannelBreakdown,
  hasActiveChannelSales,
  normalizeSalesIndicatorsSettings,
  resolveSalesIndicatorsVisibility,
} from '../../src/utils/salesIndicators';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_sales_ind_'));
process.env.TEJARTY_DATA_DIR = TMP_DIR;
process.env.AWLAD_DATA_DIR = TMP_DIR;
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
function createPgMemPool() {
  const db = newDb({ autoCreateForeignKeyIndices: true });
  const MemPool = db.adapters.createPg().Pool;
  const memPool = new MemPool();
  return {
    query: (sql: string, params?: any[]) => memPool.query(sql, params),
    async connect() {
      const client = await memPool.connect();
      return { query: (sql: string, params?: any[]) => client.query(sql, params), release: () => client.release() };
    },
    async end() { await memPool.end(); },
  };
}
const pgPool = createPgMemPool();
setInjectedPool(pgPool);
resetPgModeCache();
const schemaResult = await initializeSchema();
if (!schemaResult?.success) throw new Error('Sales indicators PostgreSQL schema initialization failed: ' + JSON.stringify(schemaResult));

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    throw err;
  }
}

console.log('\n=== TEJARTY STORE Sales Indicators Visibility, Persistence & RBAC Suite ===');

try {
  await test('1. First-run default: wholesale visible, retail hidden, combined hidden (1 col)', () => {
    assert.deepEqual(DEFAULT_SALES_INDICATORS_SETTINGS, { retailMode: 'auto', combinedMode: 'auto' });
    const norm = normalizeSalesIndicatorsSettings(undefined);
    assert.deepEqual(norm, { retailMode: 'auto', combinedMode: 'auto' });

    const vis = resolveSalesIndicatorsVisibility({
      settings: undefined,
      hasWholesaleSales: false,
      hasRetailSales: false,
    });
    assert.equal(vis.showWholesale, true);
    assert.equal(vis.showRetail, false);
    assert.equal(vis.showCombined, false);
    assert.equal(vis.visibleCount, 1);
    assert.equal(vis.gridColsClass, 'grid-cols-1');
  });

  await test('2. Wholesale sales only: wholesale visible, retail hidden, combined hidden', () => {
    const invoices: any[] = [
      { id: 'INV-W1', type: 'sales', status: 'confirmed', saleChannel: 'wholesale', date: '2026-12-10', grandTotal: 1500, discountTotal: 50 },
      { id: 'INV-D1', type: 'sales', status: 'draft', saleChannel: 'retail', date: '2026-12-10', grandTotal: 300, discountTotal: 0 },
    ];
    const br = computeFallbackChannelBreakdown(invoices, [], '2026-12-01', '2026-12-31');
    assert.equal(br.wholesale.invoicesCount, 1);
    assert.equal(br.retail.invoicesCount, 0);
    assert.equal(br.combined.netSales, 1500);

    const vis = resolveSalesIndicatorsVisibility({
      settings: DEFAULT_SALES_INDICATORS_SETTINGS,
      hasWholesaleSales: hasActiveChannelSales(br.wholesale),
      hasRetailSales: hasActiveChannelSales(br.retail),
    });
    assert.equal(vis.showWholesale, true);
    assert.equal(vis.showRetail, false);
    assert.equal(vis.showCombined, false);
    assert.equal(vis.visibleCount, 1);
  });

  await test('3. Retail sales only: wholesale shown, retail auto-shown, combined hidden (2 cols)', () => {
    const invoices: any[] = [
      { id: 'INV-R1', type: 'sales', status: 'confirmed', saleChannel: 'retail', date: '2026-12-11', grandTotal: 420, discountTotal: 20 },
    ];
    const br = computeFallbackChannelBreakdown(invoices, [], '2026-12-01', '2026-12-31');
    const vis = resolveSalesIndicatorsVisibility({
      settings: DEFAULT_SALES_INDICATORS_SETTINGS,
      hasWholesaleSales: hasActiveChannelSales(br.wholesale),
      hasRetailSales: hasActiveChannelSales(br.retail),
    });
    assert.equal(vis.showWholesale, true);
    assert.equal(vis.showRetail, true);
    assert.equal(vis.showCombined, false);
    assert.equal(vis.visibleCount, 2);
    assert.equal(vis.gridColsClass, 'grid-cols-1 sm:grid-cols-2');
  });

  await test('4. Both channels active: all 3 visible (3 cols), exact sum with zero double counting', () => {
    const invoices: any[] = [
      { id: 'INV-W1', type: 'sales', status: 'confirmed', saleChannel: 'wholesale', date: '2026-12-05', grandTotal: 1000, discountTotal: 10 },
      { id: 'INV-W1', type: 'sales', status: 'confirmed', saleChannel: 'wholesale', date: '2026-12-05', grandTotal: 1000, discountTotal: 10 }, // duplicate ID guard
      { id: 'INV-R1', type: 'sales', status: 'confirmed', saleChannel: 'retail', date: '2026-12-06', grandTotal: 250, discountTotal: 5 },
    ];
    const returns: any[] = [
      { id: 'RET-1', type: 'sales_return', originalInvoiceId: 'INV-R1', date: '2026-12-07', grandTotal: 50 },
    ];
    const br = computeFallbackChannelBreakdown(invoices, returns, '2026-12-01', '2026-12-31');
    assert.equal(br.wholesale.invoicesCount, 1);
    assert.equal(br.wholesale.netSales, 1000);
    assert.equal(br.retail.invoicesCount, 1);
    assert.equal(br.retail.returnsCount, 1);
    assert.equal(br.retail.netSales, 200);
    assert.equal(br.combined.invoicesCount, 2);
    assert.equal(br.combined.netSales, 1200);
    assert.equal(br.combined.netSales, br.wholesale.netSales + br.retail.netSales);

    const vis = resolveSalesIndicatorsVisibility({
      settings: DEFAULT_SALES_INDICATORS_SETTINGS,
      hasWholesaleSales: hasActiveChannelSales(br.wholesale),
      hasRetailSales: hasActiveChannelSales(br.retail),
    });
    assert.equal(vis.showWholesale, true);
    assert.equal(vis.showRetail, true);
    assert.equal(vis.showCombined, true);
    assert.equal(vis.visibleCount, 3);
    assert.equal(vis.gridColsClass, 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3');
  });

  await test('5. Auto-reveal after first retail sale & auto-hide after cancelling sole retail invoice', () => {
    const beforeRetail: any[] = [
      { id: 'INV-W1', type: 'sales', status: 'confirmed', saleChannel: 'wholesale', date: '2026-12-12', grandTotal: 800, discountTotal: 0 },
    ];
    const v0 = resolveSalesIndicatorsVisibility({
      settings: { retailMode: 'auto', combinedMode: 'auto' },
      hasWholesaleSales: hasActiveChannelSales(computeFallbackChannelBreakdown(beforeRetail, [], '2026-12-01', '2026-12-31').wholesale),
      hasRetailSales: hasActiveChannelSales(computeFallbackChannelBreakdown(beforeRetail, [], '2026-12-01', '2026-12-31').retail),
    });
    assert.equal(v0.showRetail, false);
    assert.equal(v0.showCombined, false);

    // First confirmed retail sale recorded
    const withRetail: any[] = [
      ...beforeRetail,
      { id: 'INV-R1', type: 'sales', status: 'confirmed', saleChannel: 'retail', date: '2026-12-12', grandTotal: 150, discountTotal: 0 },
    ];
    const br1 = computeFallbackChannelBreakdown(withRetail, [], '2026-12-01', '2026-12-31');
    const v1 = resolveSalesIndicatorsVisibility({
      settings: { retailMode: 'auto', combinedMode: 'auto' },
      hasWholesaleSales: hasActiveChannelSales(br1.wholesale),
      hasRetailSales: hasActiveChannelSales(br1.retail),
    });
    assert.equal(v1.showRetail, true);
    assert.equal(v1.showCombined, true);

    // Cancel the sole retail invoice
    const afterCancel: any[] = [
      ...beforeRetail,
      { id: 'INV-R1', type: 'sales', status: 'cancelled', saleChannel: 'retail', date: '2026-12-12', grandTotal: 150, discountTotal: 0 },
    ];
    const br2 = computeFallbackChannelBreakdown(afterCancel, [], '2026-12-01', '2026-12-31');
    assert.equal(br2.retail.invoicesCount, 0);
    assert.equal(br2.retail.netSales, 0);
    assert.equal(br2.combined.netSales, 800);
    const v2 = resolveSalesIndicatorsVisibility({
      settings: { retailMode: 'auto', combinedMode: 'auto' },
      hasWholesaleSales: hasActiveChannelSales(br2.wholesale),
      hasRetailSales: hasActiveChannelSales(br2.retail),
    });
    assert.equal(v2.showRetail, false);
    assert.equal(v2.showCombined, false);
  });

  await test('6. Manual hide respected even with active sales in both channels', () => {
    const vis = resolveSalesIndicatorsVisibility({
      settings: { retailMode: 'hide', combinedMode: 'hide' },
      hasWholesaleSales: true,
      hasRetailSales: true,
    });
    assert.equal(vis.showWholesale, true);
    assert.equal(vis.showRetail, false);
    assert.equal(vis.showCombined, false);
    assert.equal(vis.visibleCount, 1);

    const visShowAll = resolveSalesIndicatorsVisibility({
      settings: { retailMode: 'show', combinedMode: 'show' },
      hasWholesaleSales: false,
      hasRetailSales: false,
    });
    assert.equal(visShowAll.showWholesale, true);
    assert.equal(visShowAll.showRetail, true);
    assert.equal(visShowAll.showCombined, true);
    assert.equal(visShowAll.visibleCount, 3);
  });

  await test('7. Backend PostgreSQL: admin persists manual hide, survives reload, non-admin blocked (403)', async () => {
    const {
      updateSalesIndicatorsSettings,
      updateSystemSettings,
      sanitizeSalesIndicatorsSettings,
    } = await import('../db/stores/inventoryAdminStore.js');

    const adminActor = { id: 'U-ADM', fullName: 'مدير النظام', role: 'admin' };
    const managerActor = {
      id: 'U-MGR',
      fullName: 'مدير فرع',
      role: 'manager',
      permissions: { canManageSettings: true },
    };

    // Non-admin direct call rejected with 403
    await assert.rejects(
      () => updateSalesIndicatorsSettings({ retailMode: 'show', combinedMode: 'show' }, managerActor),
      (err: any) => err?.status === 403
    );

    // Admin saves manual hide
    const saved = await updateSalesIndicatorsSettings({ retailMode: 'hide', combinedMode: 'hide' }, adminActor);
    assert.equal(saved.salesIndicators.retailMode, 'hide');
    assert.equal(saved.salesIndicators.combinedMode, 'hide');

    // Simulated restart: re-read persisted PostgreSQL settings
    const persisted = await pgPool.query('SELECT extra_settings FROM system_settings WHERE id = $1', ['default']);
    assert.equal(persisted.rows[0]?.extra_settings?.salesIndicators?.retailMode, 'hide');
    assert.equal(persisted.rows[0]?.extra_settings?.salesIndicators?.combinedMode, 'hide');

    // Non-admin trying to spoof via generic updateSystemSettings cannot overwrite salesIndicators
    await updateSystemSettings(
      { extraSettings: { salesIndicators: { retailMode: 'show', combinedMode: 'show' } } },
      managerActor
    );
    const afterSpoofAttempt = await pgPool.query('SELECT extra_settings FROM system_settings WHERE id = $1', ['default']);
    assert.equal(afterSpoofAttempt.rows[0]?.extra_settings?.salesIndicators?.retailMode, 'hide');
    assert.equal(afterSpoofAttempt.rows[0]?.extra_settings?.salesIndicators?.combinedMode, 'hide');

    // Invalid value rejected with 400
    await assert.rejects(
      () => updateSalesIndicatorsSettings({ retailMode: 'bogus' }, adminActor),
      (err: any) => err?.status === 400
    );

    // Sanitizer defaults invalid input safely
    assert.deepEqual(sanitizeSalesIndicatorsSettings({ retailMode: 'invalid' }), {
      retailMode: 'auto',
      combinedMode: 'auto',
    });

    // Admin resets back to auto
    const reset = await updateSalesIndicatorsSettings({ retailMode: 'auto', combinedMode: 'auto' }, adminActor);
    assert.equal(reset.salesIndicators.retailMode, 'auto');
    assert.equal(reset.salesIndicators.combinedMode, 'auto');
  });

  await test('8. UI & route contracts: renamed label, admin-only button/route, Windows & Android responsive grid', () => {
    const dashboardSrc = fs.readFileSync('src/components/modules/dashboard/DashboardView.tsx', 'utf8');
    const reportsSrc = fs.readFileSync('src/components/modules/reports/ReportsView.tsx', 'utf8');
    const adminRouteSrc = fs.readFileSync('server/routes/admin.js', 'utf8');

    // Renamed third indicator everywhere
    assert.ok(dashboardSrc.includes('الإجمالي للجملة والقطاعي'), 'DashboardView must show الإجمالي للجملة والقطاعي');
    assert.ok(reportsSrc.includes('الإجمالي للجملة والقطاعي'), 'ReportsView must show الإجمالي للجملة والقطاعي');
    assert.ok(!dashboardSrc.includes('الإجمالي العام للقناتين'), 'DashboardView must not keep old label');
    assert.ok(!reportsSrc.includes('الإجمالي العام للقناتين'), 'ReportsView must not keep old label');

    // Reuses existing authoritative reports API
    assert.ok(dashboardSrc.includes('fetchComprehensiveReport'), 'DashboardView must reuse existing reports API');

    // Admin-only settings button & modal in UI
    assert.ok(dashboardSrc.includes('sales-indicators-settings-btn'));
    assert.ok(dashboardSrc.includes('{isAdminUser && ('));

    // Admin-only backend route strictly uses requireAdmin (not just canManageSettings)
    assert.match(
      adminRouteSrc,
      /router\.put\(\s*'\/settings\/sales-indicators'\s*,\s*blockRepAndCustomer\s*,\s*requireAdmin/
    );

    // Adaptive responsive grid for Windows & Android
    assert.ok(dashboardSrc.includes('indicatorVisibility.gridColsClass'));
    assert.ok(dashboardSrc.includes('dashboard-sales-indicators-grid'));
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  assert.equal(failed, 0);
} finally {
  setInjectedPool(null);
  resetPgModeCache();
  await pgPool.end();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
}
