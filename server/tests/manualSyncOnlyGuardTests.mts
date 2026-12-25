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

test('1. DataContext uses 10s delta auto-sync for general data with overlap guards while blocking financial/manual dispatch ops', () => {
  const ctx = read('src/context/DataContext.tsx');
  const policy = read('src/services/autoSyncPolicy.ts');
  const eng = read('src/services/syncEngine.ts');
  assert.ok(/AUTO_SYNC_INTERVAL_MS\s*=\s*10_000\b/.test(policy), 'General delta auto-sync interval must be exactly 10s');
  assert.ok(/AUTO_SYNC_FOREGROUND_MIN_GAP_MS\s*=\s*10_000\b/.test(policy), 'Foreground min gap must be 10s');
  assert.ok(policy.includes('isAutoDeltaPushBlocked'), 'autoSyncPolicy must export isAutoDeltaPushBlocked');
  assert.ok(ctx.includes('AUTO_SYNC_INTERVAL_MS'), 'DataContext must schedule auto-sync with AUTO_SYNC_INTERVAL_MS');
  assert.ok(ctx.includes('pullDelta: true'), 'Auto-sync scheduler must pull incremental delta updates');
  assert.ok(ctx.includes('forceRetryFailed: false'), 'Auto-sync scheduler must not aggressively force-retry failed manual ops');
  assert.ok(ctx.includes('skipFinancialAndManualOps: true'), 'runAutoDeltaTick must block financial/invoice/treasury/custody/manual ops');
  assert.ok(eng.includes('isAutoDeltaPushBlocked(item, userRole)'), 'syncEngine must skip blocked financial/manual ops during auto delta');
  assert.ok(eng.includes('technicalSyncLocks.get(params.userId)'), 'syncEngine must prevent concurrent sync cycles per user');
  assert.ok(ctx.includes('if (isSyncingRef.current || technicalSyncPromiseRef.current) return;'), 'runAutoDeltaTick must prevent overlapping cycles');
  assert.ok(ctx.includes('الإرسال التلقائي ملغى'), 'triggerMandatorySendNow must remain explicitly disabled');
  const autoBlock = ctx.slice(ctx.indexOf('runAutoDeltaTick'), ctx.indexOf('triggerMandatorySendNow'));
  assert.ok(!/executeManualSend\s*\(/.test(autoBlock), 'Auto-sync scheduler must never invoke executeManualSend');
  assert.ok(!/executeManualReceiveConfirm\s*\(/.test(autoBlock), 'Auto-sync scheduler must never invoke executeManualReceiveConfirm');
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
