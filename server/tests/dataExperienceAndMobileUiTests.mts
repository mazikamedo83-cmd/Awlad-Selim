import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  mergeUniqueByKey,
  computeHasMore,
} from '../../src/hooks/useInfiniteDataList.ts';

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (err: any) {
    failed += 1;
    console.error(`FAIL ${name}: ${err?.message || err}`);
  }
}

await test('1. mergeUniqueByKey removes duplicates and preserves insertion order', () => {
  const existing = [
    { id: '1', name: 'A' },
    { id: '2', name: 'B' },
  ];
  const incoming = [
    { id: '2', name: 'B-dup' },
    { id: '3', name: 'C' },
    { id: '1', name: 'A-dup' },
    { id: '4', name: 'D' },
  ];
  const merged = mergeUniqueByKey(existing, incoming, (r) => r.id);
  assert.deepEqual(
    merged.map((x) => `${x.id}:${x.name}`),
    ['1:A', '2:B', '3:C', '4:D']
  );
});

await test('2. computeHasMore prefers explicit server flag, then totalCount, then batchLength', () => {
  assert.equal(computeHasMore({ loadedCount: 100, totalCount: 100, explicitHasMore: true }), true);
  assert.equal(computeHasMore({ loadedCount: 10, totalCount: 100, explicitHasMore: false }), false);
  assert.equal(computeHasMore({ loadedCount: 50, totalCount: 120 }), true);
  assert.equal(computeHasMore({ loadedCount: 120, totalCount: 120 }), false);
  assert.equal(computeHasMore({ loadedCount: 40, batchLength: 40, batchSize: 40 }), true);
  assert.equal(computeHasMore({ loadedCount: 39, batchLength: 39, batchSize: 40 }), false);
});

await test('3. UnifiedDataTable uses automatic infinite scroll with zero manual pagination controls', () => {
  const src = read('src/components/common/UnifiedDataTable.tsx');
  assert.ok(src.includes('useInfiniteSlice'), 'Must use useInfiniteSlice');
  assert.ok(src.includes('InfiniteScrollSentinel'), 'Must render InfiniteScrollSentinel');
  assert.equal(src.includes('setPageSize'), false, 'Must not contain setPageSize');
  assert.equal(src.includes('الصفحة السابقة'), false, 'Must not render Previous Page button');
  assert.equal(src.includes('الصفحة التالية'), false, 'Must not render Next Page button');
  assert.equal(src.includes('showMobileFilters'), false, 'Must not reintroduce showMobileFilters');
  assert.equal(src.includes('hidden sm:flex'), false, 'Must not hide toolbarFilters on mobile');
  assert.ok(src.includes('onDoubleClick') && src.includes('isInteractiveTarget'), 'Must preserve desktop row activation guards');
});

await test('4. ReportsView uses automatic server-side infinite scroll and preserves required audit contracts', () => {
  const src = read('src/components/modules/reports/ReportsView.tsx');
  assert.ok(src.includes('InfiniteScrollSentinel'), 'Must render InfiniteScrollSentinel');
  assert.ok(src.includes('mergeUniqueByKey'), 'Must deduplicate appended server batches');
  assert.ok(src.includes('REPORT_BATCH_SIZE'), 'Must use internal batch size');
  assert.equal(src.includes('setPageSize'), false, 'Must not render manual pageSize selector');
  assert.equal(src.includes('حجم الصفحة:'), false, 'Must not render Page Size label');
  assert.equal(src.includes('min-w-[1680px]'), false, 'Must not reintroduce min-w-[1680px]');
  assert.equal(src.includes('showMoreFilters'), false, 'Must not reintroduce showMoreFilters');
  assert.ok(src.includes('REPORT_TYPE_OPTIONS'), 'Must keep REPORT_TYPE_OPTIONS');
  assert.ok(src.includes('role="separator"'), 'Must keep dropdown group separators');
  assert.equal(/\bCOGS\b/i.test(src), false, 'Must never display raw COGS');
});

await test('5. RepPortal reports and ExcelImportView preview have zero manual pagination controls', () => {
  const repSrc = read('src/components/modules/mobile/RepPortal.tsx');
  const xlSrc = read('src/components/modules/import/ExcelImportView.tsx');
  assert.equal(repSrc.includes('rptPageSize'), false, 'RepPortal must not have rptPageSize selector');
  assert.ok(repSrc.includes('REP_REPORT_BATCH_SIZE'), 'RepPortal must use internal batch size');
  assert.ok(repSrc.includes('InfiniteScrollSentinel'), 'RepPortal must render InfiniteScrollSentinel');
  assert.ok(repSrc.includes('mergeUniqueByKey'), 'RepPortal must deduplicate merged server batches');
  assert.equal(xlSrc.includes('previewPage'), false, 'ExcelImportView must not have manual previewPage state');
  assert.ok(xlSrc.includes('useInfiniteSlice'), 'ExcelImportView must use useInfiniteSlice');
  assert.ok(xlSrc.includes('InfiniteScrollSentinel'), 'ExcelImportView must render InfiniteScrollSentinel');
});

await test('6. Android hides ONLY the 12 colored DashboardView quick-ops buttons while preserving original StaffMobileShell section shortcuts, Windows shortcuts & FontSizeControls', () => {
  const staffMobile = read('src/components/modules/mobile/StaffMobileShell.tsx');
  const dashboardSrc = read('src/components/modules/dashboard/DashboardView.tsx');
  const customerHome = read('src/components/modules/mobile/CustomerStorefrontHome.tsx');
  const repPortal = read('src/components/modules/mobile/RepPortal.tsx');
  const headerDesktop = read('src/components/layout/Header.tsx');
  const shortcutsCtx = read('src/context/ShortcutsContext.tsx');

  assert.ok(staffMobile.includes('mobileGridTiles'), 'StaffMobileShell must preserve original section shortcut tiles');
  assert.ok(staffMobile.includes('<FontSizeControls'), 'StaffMobileShell must keep FontSizeControls');
  assert.ok(
    dashboardSrc.includes('!isMobileShell && quickShortcuts.length > 0'),
    'DashboardView must hide the 12 colored quick-ops buttons on mobile shell while keeping them on Windows'
  );

  assert.equal(customerHome.includes('activeShortcuts'), false, 'CustomerStorefrontHome must not render shortcuts strip');
  assert.equal(customerHome.includes('getShortcutIcon'), false, 'CustomerStorefrontHome must remove unused shortcut helper');
  assert.ok(customerHome.includes('<FontSizeControls'), 'CustomerStorefrontHome must keep FontSizeControls');

  assert.equal(repPortal.includes('Quick Customers, Purchases, Suppliers & Reports Access Strip'), false, 'RepPortal must remove redundant shortcuts strip');
  assert.ok(repPortal.includes('<FontSizeControls'), 'RepPortal must keep FontSizeControls');

  assert.ok(headerDesktop.includes('header-quick-shortcuts'), 'Windows desktop Header quick shortcuts must remain intact');
  assert.ok(shortcutsCtx.includes('data-document-hotkey-scope="true"'), 'ShortcutsContext keyboard shortcuts must remain intact');
});

await test('7. Reusable horizontal mobile filter bar and CSS utility exist and stay RTL-safe', () => {
  const barSrc = read('src/components/common/MobileFilterBar.tsx');
  const cssSrc = read('src/styles/design-system.css');
  assert.ok(barSrc.includes('tejarty-mobile-filter-strip'), 'MobileFilterBar must use .tejarty-mobile-filter-strip');
  assert.ok(barSrc.includes('MobileFilterSheet'), 'Must export MobileFilterSheet for complex filters');
  assert.ok(cssSrc.includes('.tejarty-mobile-filter-strip'), 'design-system.css must define .tejarty-mobile-filter-strip');
  assert.ok(cssSrc.includes('touch-action: pan-x pan-y'), 'Must allow smooth horizontal drag without breaking vertical scroll');
  assert.ok(cssSrc.includes('scrollbar-width: none'), 'Must hide scrollbar cleanly');
});

await test('8. Backend /api/reports/comprehensive keeps real PostgreSQL pagination query contract', () => {
  const routeSrc = read('server/routes/reports.js');
  assert.ok(routeSrc.includes('page:') && routeSrc.includes('pageSize:'), 'Backend reports route must keep page/pageSize support');
});

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
