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

test('1. DataContext uses 30s delta auto-sync for general data while keeping manual dispatch/send strictly disabled', () => {
  const ctx = read('src/context/DataContext.tsx');
  const policy = read('src/services/autoSyncPolicy.ts');
  assert.ok(/AUTO_SYNC_INTERVAL_MS\s*=\s*30_000\b/.test(policy), 'General delta auto-sync interval must be exactly 30s');
  assert.ok(ctx.includes('AUTO_SYNC_INTERVAL_MS'), 'DataContext must schedule auto-sync with AUTO_SYNC_INTERVAL_MS');
  assert.ok(ctx.includes('pullDelta: true'), 'Auto-sync scheduler must pull incremental delta updates');
  assert.ok(ctx.includes('forceRetryFailed: false'), 'Auto-sync scheduler must not aggressively force-retry failed manual ops');
  assert.ok(ctx.includes('الإرسال التلقائي ملغى'), 'triggerMandatorySendNow must remain explicitly disabled');
  assert.ok(!/executeManualSend\s*\(/.test(ctx.slice(ctx.indexOf('runAutoDeltaTick'), ctx.indexOf('triggerMandatorySendNow'))), 'Auto-sync scheduler must never invoke executeManualSend');
  assert.ok(!/executeManualReceiveConfirm\s*\(/.test(ctx.slice(ctx.indexOf('runAutoDeltaTick'), ctx.indexOf('triggerMandatorySendNow'))), 'Auto-sync scheduler must never invoke executeManualReceiveConfirm');
});

test('2. DataContext SSE listener notifies and triggers debounced delta sync ONLY (never confirms manual receipt/dispatch)', () => {
  const ctx = read('src/context/DataContext.tsx');
  const sseStart = ctx.indexOf('const streamUrl = buildRealtimeStreamUrl();');
  assert.ok(sseStart !== -1, 'SSE block must exist');
  const sseBlock = ctx.slice(sseStart, sseStart + 1800);
  assert.ok(sseBlock.includes('setHasServerUpdatesAvailable(true)'), 'SSE must notify available updates');
  assert.ok(sseBlock.includes('AUTO_SYNC_SSE_DEBOUNCE_MS'), 'SSE delta sync must be debounced');
  assert.ok(!sseBlock.includes('executeManualSend'), 'SSE must NEVER invoke executeManualSend');
  assert.ok(!sseBlock.includes('executeManualReceiveConfirm'), 'SSE must NEVER invoke executeManualReceiveConfirm');
  assert.ok(!sseBlock.includes('confirm_dispatch_batch_receipt'), 'SSE must NEVER auto-confirm dispatch batch receipt');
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
