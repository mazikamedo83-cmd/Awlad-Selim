import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');

let passed = 0;
function test(name: string, fn: () => void) {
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

console.log('\n=== Manual-Only Sync Guard Verification Suite ===');

test('1. DataContext runs a ten-second technical-only tick and preserves explicit manual Send/Receive', () => {
  const ctx = read('src/context/DataContext.tsx');
  const policy = read('src/services/autoSyncPolicy.ts');
  const eng = read('src/services/syncEngine.ts');
  assert.ok(ctx.includes('Technical-only background synchronization runs every 10 seconds'), 'DataContext must document technical-only polling');
  assert.ok(!ctx.includes('runAutoDeltaTick'), 'DataContext must not retain an automatic delta tick');
  assert.ok(ctx.includes('window.setInterval(runTechnicalTick, AUTO_SYNC_INTERVAL_MS)'), 'DataContext must schedule the technical tick');
  assert.ok(ctx.includes('skipFinancialAndManualOps: true'), 'Background tick must exclude financial and manual operations');
  assert.ok(ctx.includes("syncChannel: 'technical_delta'"), 'Background tick must use the technical channel');
  assert.ok(policy.includes('AUTO_SYNC_INTERVAL_MS = 10_000'), 'Policy interval must be 10 seconds');
  assert.ok(ctx.includes('executeManualSendSync'), 'Explicit manual Send implementation must remain available');
  assert.ok(ctx.includes('executeManualReceiveConfirm'), 'Explicit manual Receive confirmation must remain available');
  assert.ok(ctx.includes('الإرسال التلقائي ملغى'), 'Automatic mandatory send must remain explicitly disabled');
  assert.ok(policy.includes('isAutoDeltaPushBlocked'), 'Financial/manual operation guard must remain available for legacy callers');
  assert.ok(eng.includes('technicalSyncLocks.get(params.userId)'), 'syncEngine must prevent concurrent sync cycles per user');
  assert.ok(!/setInterval\s*\(/.test(eng), 'syncEngine must not register automatic intervals');
  assert.ok(!/subscribeNetworkStatus\s*\(/.test(eng), 'syncEngine must not subscribe to reconnect events');
  assert.ok(!/subscribeAppForeground\s*\(/.test(eng), 'syncEngine must not subscribe to foreground events');
});
test('2. Screen refresh is local-only and never performs an implicit Receive', () => {
  const ctx = read('src/context/DataContext.tsx');
  const start = ctx.indexOf('const refreshScreenData = useCallback');
  const end = ctx.indexOf('const loadRoleScopedData', start);
  assert.ok(start !== -1 && end > start, 'refreshScreenData block must exist');
  const refreshBlock = ctx.slice(start, end);
  assert.ok(refreshBlock.includes('localDb.getSnapshot'), 'Screen refresh must read the local snapshot');
  assert.ok(refreshBlock.includes('localDb.listSyncQueue'), 'Screen refresh must restore pending local operations');
  assert.ok(!refreshBlock.includes('runSyncCycle'), 'Screen refresh must never start a Receive cycle');
  assert.ok(!refreshBlock.includes('apiRequest'), 'Screen refresh must never fetch remote business data');
  assert.ok(!refreshBlock.includes('/api/admin/bootstrap'), 'Screen refresh must never pull the admin bootstrap');
  const hydrateStart = ctx.indexOf('const hydrateFromLocalDb = async');
  const hydrateEnd = ctx.indexOf('\n    };\n\n    hydrateFromLocalDb();', hydrateStart);
  assert.ok(hydrateStart !== -1 && hydrateEnd > hydrateStart, 'local hydration effect must exist');
  const hydrateBlock = ctx.slice(hydrateStart, hydrateEnd);
  assert.ok(!hydrateBlock.includes('loadRoleScopedData()'), 'Login/initial hydration must never auto-pull business data');
  assert.ok(!hydrateBlock.includes('/api/admin/bootstrap'), 'Initial hydration must require explicit Receive for bootstrap');
});

test('3. Customer reconnect retries media only and never replays pending cart writes', () => {
  const portal = read('src/components/modules/mobile/CustomerPortal.tsx');
  const start = portal.indexOf('const handleOnline = () =>');
  const end = portal.indexOf('const handlePageHide', start);
  assert.ok(start !== -1 && end > start, 'Customer online handler must exist');
  const onlineBlock = portal.slice(start, end);
  assert.ok(onlineBlock.includes('clearTaxonomyMediaFailures'), 'Reconnect should clear media retry cooldowns');
  assert.ok(onlineBlock.includes('setFailedImageIds'), 'Reconnect should allow failed images to retry');
  assert.ok(!onlineBlock.includes('executePendingCartSyncForCustomer'), 'Reconnect must never sync customer cart writes');
  assert.ok(!onlineBlock.includes('flushPendingCartSave'), 'Reconnect must not flush pending cart writes');
});

test('2. SSE is completely removed from DataContext, api.ts, server/app.js, and server/realtime/hub.js', () => {
  const ctx = read('src/context/DataContext.tsx');
  const api = read('src/services/api.ts');
  const appJs = read('server/app.js');
  const hubJs = read('server/realtime/hub.js');
  assert.ok(!/\bEventSource\b/.test(ctx), 'DataContext must not use EventSource');
  assert.ok(!ctx.includes('buildRealtimeStreamUrl'), 'DataContext must not reference buildRealtimeStreamUrl');
  assert.ok(!ctx.includes('AUTO_SYNC_SSE_DEBOUNCE_MS'), 'DataContext must not reference AUTO_SYNC_SSE_DEBOUNCE_MS');
  assert.ok(!ctx.includes('autoSyncSseTimerRef'), 'DataContext must not keep autoSyncSseTimerRef');
  assert.ok(!api.includes('buildRealtimeStreamUrl'), 'api.ts must not export buildRealtimeStreamUrl');
  assert.ok(!api.includes('/api/realtime/stream'), 'api.ts must not reference /api/realtime/stream');
  assert.ok(!appJs.includes('/api/realtime/stream'), 'server/app.js must not register /api/realtime/stream');
  assert.ok(!appJs.includes('registerRealtimeClient'), 'server/app.js must not reference registerRealtimeClient');
  assert.ok(!hubJs.includes('text/event-stream'), 'server/realtime/hub.js must not write text/event-stream');
  assert.ok(!hubJs.includes('registerRealtimeClient'), 'server/realtime/hub.js must not export registerRealtimeClient');
  assert.ok(!/setInterval\s*\(/.test(hubJs), 'server/realtime/hub.js must not keep keepalive intervals');
});

test('3. App.tsx attemptAutoReconnect checks reachability/auth ONLY (never calls refreshData automatically)', () => {
  const app = read('src/App.tsx');
  const runStart = app.indexOf('const runReconnect = async');
  assert.ok(runStart !== -1, 'runReconnect block must exist');
  const runBlock = app.slice(runStart, app.indexOf('const unsubNet = subscribeNetworkStatus', runStart));
  assert.ok(runBlock.includes('attemptAutoReconnect'), 'runReconnect must retain server discovery');
  assert.ok(!runBlock.includes('refreshData('), 'runReconnect must NOT auto-pull business data via refreshData()');
  assert.ok(!runBlock.includes('triggerTechnicalOutboxSync'), 'runReconnect must NOT push outbox ops');
  assert.ok(!runBlock.includes('triggerSync'), 'runReconnect must NOT trigger sync');
});

test('4. discovery.ts attemptAutoReconnect only probes health/heartbeat without transferring business data', () => {
  const disc = read('src/services/discovery.ts');
  assert.ok(!disc.includes('/api/sync/'), 'discovery.ts must never call /api/sync/* endpoints');
  assert.ok(!disc.includes('/api/admin/bootstrap'), 'discovery.ts must never pull bootstrap data');
  assert.ok(!disc.includes('/api/invoices'), 'discovery.ts must never touch invoices');
  assert.ok(!disc.includes('runTechnicalOutboxSync'), 'discovery.ts must never invoke sync engine');
});

test('5. syncEngine.ts is strictly manual/pure (zero timers, network/foreground listeners, or EventSource)', () => {
  const eng = read('src/services/syncEngine.ts');
  assert.ok(!/setInterval\s*\(/.test(eng), 'syncEngine.ts must not register intervals');
  assert.ok(!/subscribeNetworkStatus\s*\(/.test(eng), 'syncEngine.ts must not subscribe to network reconnect');
  assert.ok(!/subscribeAppForeground\s*\(/.test(eng), 'syncEngine.ts must not subscribe to foreground events');
  assert.ok(!/\bEventSource\b/.test(eng), 'syncEngine.ts must not open EventSource');
});

test('6. QR / pairing / mobile components do not auto-trigger push/pull sync', () => {
  const mobileDir = path.join(root, 'src', 'components', 'modules', 'mobile');
  const settingsDir = path.join(root, 'src', 'components', 'modules', 'settings');
  for (const dir of [mobileDir, settingsDir]) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.tsx') && !file.endsWith('.ts')) continue;
      const src = fs.readFileSync(path.join(dir, file), 'utf8');
      assert.ok(
        !/(?:onQr|handleQr|onScan)[\s\S]{0,600}(?:triggerTechnicalOutboxSync|runTechnicalOutboxSync|executeManualReceiveConfirm|executeManualSend)/i.test(src),
        `${file} must not auto-sync on QR scan`
      );
    }
  }
});

console.log(`\nALL MANUAL-ONLY SYNC GUARD TESTS PASSED (${passed}/6)!\n`);
