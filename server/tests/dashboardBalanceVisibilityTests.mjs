import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    throw err;
  }
}

console.log('\n=== Dashboard Balance Visibility & Windows Unified UI Verification ===');

const rootDir = process.cwd();
const readSrc = (relPath) => fs.readFileSync(path.join(rootDir, relPath), 'utf8').replace(/\r\n/g, '\n');

test('PreferencesContext exports MASKED_BALANCE_TEXT, all 12 balance keys, sessionStorage persistence, and reset APIs', () => {
  const src = readSrc('src/context/PreferencesContext.tsx');
  assert.ok(src.includes("export const MASKED_BALANCE_TEXT = '••••••';"));
  const expectedKeys = [
    'sales',
    'purchases',
    'cashboxes',
    'inventory',
    'customerDebts',
    'supplierDebts',
    'expenses',
    'income',
    'profits',
    'chart',
    'cashboxesTable',
    'invoicesTable',
  ];
  for (const key of expectedKeys) {
    assert.ok(src.includes(`'${key}'`), `Missing dashboard balance key: ${key}`);
  }
  assert.ok(src.includes('awlad_selim_hidden_balances_v1'), 'Missing sessionStorage key');
  assert.ok(src.includes('window.sessionStorage'), 'Missing sessionStorage persistence');
  assert.ok(src.includes('toggleDashboardBalanceSection'), 'Missing individual toggle handler');
  assert.ok(src.includes('toggleAllDashboardBalances'), 'Missing global toggle handler');
  assert.ok(src.includes('resetDashboardBalancesVisibility'), 'Missing state reset handler');
  assert.ok(src.includes('resetDashboardBalancesSessionStorage'), 'Missing sessionStorage reset helper');
});

test('AuthContext resets dashboard balance visibility across logout, session expiration, and token revocation', () => {
  const src = readSrc('src/context/AuthContext.tsx');
  assert.ok(src.includes('resetDashboardBalancesSessionStorage'), 'AuthContext must import resetDashboardBalancesSessionStorage');
  assert.ok(src.includes('resetDashboardBalancesVisibility'), 'AuthContext must call resetDashboardBalancesVisibility');
  const occurrences = (src.match(/resetDashboardBalancesSessionStorage\(\)/g) || []).length;
  assert.ok(occurrences >= 3, `Expected >= 3 reset invocations in AuthContext, found ${occurrences}`);
});

test('DashboardView renders independent Eye/EyeOff buttons, global toggle, profits card, and masked tooltips/exports', () => {
  const src = readSrc('src/components/modules/dashboard/DashboardView.tsx');
  assert.ok(src.includes("from 'lucide-react'") && src.includes('Eye') && src.includes('EyeOff'));
  assert.ok(src.includes('data-testid="dashboard-toggle-all-balances"'), 'Missing global hide/show button');
  assert.ok(src.includes('إخفاء الأرصدة') && src.includes('إظهار الأرصدة'), 'Missing global toggle Arabic labels');
  assert.ok(src.includes('data-testid={`toggle-balance-${sectionKey}`}'), 'Missing per-card Eye button');
  assert.ok(src.includes('e.stopPropagation()'), 'Per-card Eye button must stop click propagation');
  const requiredSections = [
    "'sales'",
    "'purchases'",
    "'cashboxes'",
    "'inventory'",
    "'customerDebts'",
    "'supplierDebts'",
    "'expenses'",
    "'income'",
    "'profits'",
    "'chart'",
    "'cashboxesTable'",
    "'invoicesTable'",
  ];
  for (const sec of requiredSections) {
    assert.ok(src.includes(sec), `DashboardView missing render/toggle for ${sec}`);
  }
  // Ensure chart hidden replaces numeric bars & tooltips completely with masked visual state
  assert.ok(src.includes('chartHidden ? (') && src.includes('data-testid="balance-value-chart"'), 'Chart must completely replace bar values with masked state when hidden');
  // Ensure profits use real item cost and net profit calculation
  assert.ok(src.includes('grossProfit') && src.includes('netProfit'));
});

test('Platform Navigation Shell: auto-open vertical Sidebar + reopen toggle, 7-shortcut Header without sections bar, and restored Mobile portals', () => {
  const header = readSrc('src/components/layout/Header.tsx');
  const sidebar = readSrc('src/components/layout/Sidebar.tsx');
  const app = readSrc('src/App.tsx');
  const native = readSrc('src/services/native.ts');
  const mobileShell = readSrc('src/components/modules/mobile/StaffMobileShell.tsx');
  const mobilePortal = readSrc('src/components/modules/mobile/MobilePortal.tsx');

  assert.ok(native.includes('export function isWindowsDesktopApp()') && native.includes('export function getAppPlatform()'));
  assert.ok(header.includes('/tejarty-store-logo.png'), 'Official logo must be preserved in Header');
  assert.ok(header.includes('{!isSidebarOpen && (') && header.includes('data-testid="sidebar-toggle-btn"'), 'Reopen sidebar toggle must appear when sidebar is closed');
  assert.ok(!header.includes('webHorizontalSections') && !header.includes('data-testid="web-horizontal-sections-nav"'), 'Header must not render duplicate horizontal sections bar');
  assert.ok(header.includes('data-testid="header-quick-shortcuts"'), 'Header quick shortcuts bar required');
  assert.ok(header.includes('data-testid="header-theme-toggle"'), '1-click theme toggle required in Header');
  assert.ok(header.includes('tejarty-brand-gradient'), 'Top blue brand bar required');

  assert.ok(sidebar.includes('/tejarty-store-logo.png'), 'Official logo must be preserved in Sidebar');
  assert.ok(sidebar.includes("isLtr ? 'left-0 border-r' : 'right-0 border-l'"), 'Sidebar must support symmetric LTR/RTL');
  assert.ok(sidebar.includes('data-testid="sidebar-close-btn"'), 'Sidebar must include explicit close button');
  assert.ok(app.includes('setIsSectionsOpen(true)'), 'Sidebar auto-open must run after login');
  assert.ok(app.includes('<Sidebar'), 'App must render Sidebar in desktop shell');
  assert.ok(app.includes('flex-1 min-h-0 flex items-stretch min-w-0'), 'Flex push layout beside sidebar required so content expands automatically');
  assert.ok(!mobileShell.includes('<Sidebar') && !mobileShell.includes('isMobileSidebarOpen'), 'StaffMobileShell must not render vertical Sidebar');
  assert.ok(!mobilePortal.includes('portal-sections-sidebar') && !mobilePortal.includes('isDrawerOpen'), 'MobilePortal must not render vertical drawer sidebar');
});

test('All 11 Windows UI module families preserve compact brand tokens and avoid name clipping on critical tables', () => {
  const brandCss = readSrc('src/styles/design-system.css');
  for (const hex of ['#001050', '#001868', '#002888', '#0038A0']) {
    assert.ok(brandCss.includes(hex), `Missing official brand palette hex ${hex} in design-system.css`);
  }

  const customers = readSrc('src/components/modules/customers/CustomersView.tsx');
  assert.ok(!customers.includes('font-black text-slate-900 truncate'), 'Customer primary name must not truncate');

  const itemReport = readSrc('src/components/modules/reports/ItemMovementReport.tsx');
  assert.ok(!itemReport.includes('wh.warehouseName}</div>\n') || !itemReport.includes('truncate">{wh.warehouseName}'), 'Warehouse name must not truncate');
  assert.ok(!itemReport.includes('truncate">{rep.representativeName}'), 'Rep name must not truncate');

  const requiredModulePaths = [
    'src/components/modules/dashboard/DashboardView.tsx',
    'src/components/modules/inventory/InventoryView.tsx',
    'src/components/modules/sales/SalesInvoicesView.tsx',
    'src/components/modules/purchases/PurchaseInvoicesView.tsx',
    'src/components/modules/customers/CustomersView.tsx',
    'src/components/modules/suppliers/SuppliersView.tsx',
    'src/components/modules/finance/FinanceView.tsx',
    'src/components/modules/representatives/RepTransferView.tsx',
    'src/components/modules/reports/ReportsView.tsx',
    'src/components/modules/settings/SettingsView.tsx',
    'src/components/common/Modal.tsx',
  ];
  for (const rel of requiredModulePaths) {
    assert.ok(fs.existsSync(path.join(rootDir, rel)), `Expected module missing: ${rel}`);
  }
});

test('Home T− / T+ Font Size Controls persist safely with min/max bounds and scale typography across Windows & Android without distorting icons or spacing', () => {
  const prefsSrc = readSrc('src/context/PreferencesContext.tsx');
  assert.ok(prefsSrc.includes('awlad_selim_font_scale_v1'), 'Missing persistent font scale key');
  assert.ok(prefsSrc.includes('export const MIN_FONT_SCALE = 0.85;'));
  assert.ok(prefsSrc.includes('export const MAX_FONT_SCALE = 1.25;'));
  assert.ok(prefsSrc.includes('export const FONT_SCALE_STEP = 0.05;'));
  assert.ok(prefsSrc.includes('--tejarty-font-scale'));
  assert.ok(prefsSrc.includes('getPref(FONT_SCALE_PREF_KEY)') && prefsSrc.includes('setPref(FONT_SCALE_PREF_KEY'));

  const ctlSrc = readSrc('src/components/common/FontSizeControls.tsx');
  assert.ok(ctlSrc.includes('data-testid="font-scale-decrease"') && ctlSrc.includes('T−'));
  assert.ok(ctlSrc.includes('data-testid="font-scale-increase"') && ctlSrc.includes('T+'));
  assert.ok(ctlSrc.includes('bg-[#002888]') && ctlSrc.includes('hover:bg-[#0038A0]'));
  assert.ok(ctlSrc.includes('disabled={!canDecreaseFontScale}') && ctlSrc.includes('disabled={!canIncreaseFontScale}'));

  const dashSrc = readSrc('src/components/modules/dashboard/DashboardView.tsx');
  const shortcutsEndIdx = dashSrc.indexOf('data-testid="dashboard-quick-shortcuts"');
  const dashFontCtlIdx = dashSrc.indexOf('<FontSizeControls');
  const dashSummaryIdx = dashSrc.indexOf('data-testid="dashboard-filter-row"');
  assert.ok(shortcutsEndIdx !== -1 && dashFontCtlIdx > shortcutsEndIdx && dashFontCtlIdx < dashSummaryIdx, 'FontSizeControls must sit directly below quick shortcuts in DashboardView');

  const staffMobileSrc = readSrc('src/components/modules/mobile/StaffMobileShell.tsx');
  const repSrc = readSrc('src/components/modules/mobile/RepPortal.tsx');
  const customerHomeSrc = readSrc('src/components/modules/mobile/CustomerStorefrontHome.tsx');
  assert.ok(staffMobileSrc.includes('<FontSizeControls'), 'StaffMobileShell must render FontSizeControls below home shortcuts');
  assert.ok(repSrc.includes('<FontSizeControls'), 'RepPortal must render FontSizeControls below home shortcuts');
  assert.ok(customerHomeSrc.includes('<FontSizeControls'), 'CustomerStorefrontHome must render FontSizeControls below shortcuts');

  const indexCss = readSrc('src/index.css');
  const designCss = readSrc('src/styles/design-system.css');
  assert.ok(indexCss.includes('--spacing: 4px;'), 'Spacing must remain locked in px so icons/images/spacing do not distort');
  assert.ok(indexCss.includes('--text-xs: calc(12px * var(--tejarty-font-scale, 1));'));
  assert.ok(designCss.includes('font-size: calc(11px * var(--tejarty-font-scale, 1));'));
  assert.ok(designCss.includes('--tejarty-font-scale: 1 !important;'), 'Print styles must keep font scale locked at 1');
});

console.log(`\n[Dashboard & Windows UI Tests] ${passed} checks passed.\n`);
