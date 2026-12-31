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

test('1. DataContext performs no background push/pull; all business synchronization is explicit', () => {
  const ctx = read('src/context/DataContext.tsx');
  const eng = read('src/services/syncEngine.ts');
  assert.ok(ctx.includes('AUTO_SYNC_INTERVAL_MS'), 'Windows desktop may periodically refresh server-side data');
  assert.ok(ctx.includes('if (!isWindowsDesktopApp() || !isAuthenticated'), 'Timed refresh must be Windows-only and require an authenticated user');
  assert.ok(ctx.includes('pullOnly: true,'), 'Timed Windows refresh must be pull-only');
  assert.ok(ctx.includes('skipFinancialAndManualOps: true,'), 'Timed Windows refresh must skip financial and manual operations');
  assert.ok(!ctx.includes('runAutoDeltaTick'), 'DataContext must not keep a background delta-sync runner');
  assert.ok(ctx.includes('window.setInterval(pullServerUpdates, AUTO_SYNC_INTERVAL_MS)'), 'Only the guarded Windows pull-only refresh may use a timer');
  assert.ok(!ctx.includes('runAutoDeltaTick'), 'No general background delta push/pull runner may remain');
  assert.ok(ctx.includes('Connectivity is observed for status display.'), 'Network listeners may update connectivity status only');
  const connectivityEffect = ctx.slice(ctx.indexOf('const unsubscribeNet = subscribeNetworkStatus'), ctx.indexOf('return () => unsubscribeNet()'));
  assert.ok(connectivityEffect.includes('setIsServerReachable(connected)'), 'Connectivity listener may update reachability state');
  assert.ok(!/triggerTechnicalOutboxSync|runAutoDeltaTick|sendPending|pushDelta/.test(connectivityEffect), 'Connectivity listener must never trigger synchronization');
  assert.ok(ctx.includes('mode: \'send_only\''), 'Send must remain an explicit send-only action');
  assert.ok(ctx.includes('mode: \'receive_only\''), 'Receive must remain an explicit receive-only action');
  assert.ok(ctx.includes('الإرسال التلقائي ملغى'), 'Automatic mandatory send must remain disabled');
  assert.ok(eng.includes('isAutoDeltaPushBlocked(item, userRole)'), 'Sync engine retains server/client operation safety guards');
  assert.ok(!/setInterval\s*\(/.test(eng), 'syncEngine must not register timers');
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

test('7. Server dispatch-batch guard fails closed and checks all historical batch bindings', () => {
  const serverSync = read('server/routes/sync.js');
  const guardStart = serverSync.indexOf('async function loadBoundDispatchOperationIds()');
  const guardEnd = serverSync.indexOf('\nfunction checkAutoPushGuard', guardStart);
  assert.ok(guardStart >= 0 && guardEnd > guardStart, 'Authoritative server dispatch guard must exist');
  const guard = serverSync.slice(guardStart, guardEnd);
  assert.ok(!/LIMIT\s+1000/i.test(guard), 'Every historical dispatch batch must be checked');
  assert.ok(guard.includes('SYNC_DISPATCH_GUARD_UNAVAILABLE'), 'A failed lookup must stop technical sync with a dedicated error');
  assert.ok(guard.includes('throw new AppError(') && guard.includes('503,'), 'The guard must fail closed with HTTP 503');
  assert.ok(!/catch\s*\{[^}]*return\s+bound\b/s.test(guard), 'Database/index errors must never return an empty allow-all set');
});

test('8. Password-change forms enforce the server minimum of six characters', () => {
  const settings = read('src/components/modules/settings/SettingsView.tsx');
  const rep = read('src/components/modules/representatives/RepTransferView.tsx');
  const auth = read('server/db/stores/authStore.js');
  assert.ok(settings.includes('if (accountNewPassword.length < 6)'), 'Personal password form must reject passwords shorter than six characters');
  assert.ok(settings.includes('لا تقل عن 6 أحرف.'), 'Personal password error must state the six-character minimum');
  assert.ok(rep.includes('if (repPassword.length < 6)'), 'Representative account form must reject passwords shorter than six characters');
  assert.ok(rep.includes('لا تقل عن 6 أحرف.'), 'Representative password error must state the six-character minimum');
  assert.ok(auth.includes('if (cleanNew.length < 6)'), 'Server must independently enforce the six-character password minimum');
});

console.log(`\nALL MANUAL-ONLY SYNC GUARD TESTS PASSED (${passed}/8)!\n`);
