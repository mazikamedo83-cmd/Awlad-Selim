import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { fileURLToPath } from 'node:url';
import mapsRouter, { resetMapsRateLimitForTests } from '../routes/maps.js';
import { errorMiddleware } from '../middleware/auth.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

console.log('\n=== Forensic Audit Regression Tests ===');

await test('1. GET /api/maps/config never exposes server-only GOOGLE_MAPS_API_KEY', async () => {
  const prevServerKey = process.env.GOOGLE_MAPS_API_KEY;
  const prevBrowserKey = process.env.VITE_GOOGLE_MAPS_API_KEY;
  process.env.GOOGLE_MAPS_API_KEY = 'SERVER_ONLY_TEST_SECRET_DO_NOT_LEAK';
  delete process.env.VITE_GOOGLE_MAPS_API_KEY;

  const app = express();
  app.use('/api/maps', mapsRouter);
  app.use(errorMiddleware);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/maps/config`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.configured, false);
    assert.equal(body.apiKey, '');
    assert.ok(!JSON.stringify(body).includes('SERVER_ONLY_TEST_SECRET_DO_NOT_LEAK'));

    process.env.VITE_GOOGLE_MAPS_API_KEY = 'BROWSER_PUBLIC_KEY_EXAMPLE';
    const res2 = await fetch(`http://127.0.0.1:${port}/api/maps/config`);
    const body2 = await res2.json();
    assert.equal(res2.status, 200);
    assert.equal(body2.configured, true);
    assert.equal(body2.apiKey, 'BROWSER_PUBLIC_KEY_EXAMPLE');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (prevServerKey === undefined) delete process.env.GOOGLE_MAPS_API_KEY;
    else process.env.GOOGLE_MAPS_API_KEY = prevServerKey;
    if (prevBrowserKey === undefined) delete process.env.VITE_GOOGLE_MAPS_API_KEY;
    else process.env.VITE_GOOGLE_MAPS_API_KEY = prevBrowserKey;
  }
});

await test('2. GET /api/maps/reverse-geocode enforces per-IP rate limit (429 after 60 requests)', async () => {
  resetMapsRateLimitForTests();
  const app = express();
  app.use('/api/maps', mapsRouter);
  app.use(errorMiddleware);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    for (let i = 0; i < 60; i++) {
      const r = await fetch(`http://127.0.0.1:${port}/api/maps/reverse-geocode?lat=0&lng=0`);
      assert.equal(r.status, 400);
    }
    const limited = await fetch(`http://127.0.0.1:${port}/api/maps/reverse-geocode?lat=0&lng=0`);
    const limitedBody = await limited.json();
    assert.equal(limited.status, 429);
    assert.equal(limitedBody.code, 'MAPS_RATE_LIMITED');
  } finally {
    resetMapsRateLimitForTests();
    await new Promise((resolve) => server.close(resolve));
  }
});

await test('3. wysiwygPrint.ts strips inline event handlers, active embeds, and unsafe URL schemes', () => {
  const src = fs.readFileSync(path.join(root, 'src', 'utils', 'wysiwygPrint.ts'), 'utf8');
  assert.ok(src.includes("querySelectorAll('script, iframe, object, embed, applet, .no-print')"));
  assert.ok(src.includes("name.startsWith('on')"));
  assert.ok(src.includes("lower.startsWith('javascript:')"));
  assert.ok(src.includes("lower.startsWith('vbscript:')"));
  assert.ok(src.includes('data:image\\/(png|jpeg|jpg|webp|gif|svg\\+xml);base64,'));
});

await test('4. install-windows-server-task.ps1 removes legacy AWLAD_SELIM_Central_Server task before registering new task', () => {
  const ps1 = fs.readFileSync(path.join(root, 'scripts', 'install-windows-server-task.ps1'), 'utf8');
  const legacyIdx = ps1.indexOf('$LegacyTaskName = "AWLAD_SELIM_Central_Server"');
  const registerIdx = ps1.indexOf('Register-ScheduledTask');
  assert.ok(legacyIdx > 0, 'Must check legacy scheduled task');
  assert.ok(ps1.includes('Unregister-ScheduledTask -TaskName $LegacyTaskName'));
  assert.ok(legacyIdx < registerIdx, 'Must clean legacy task before registering TEJARTY_STORE_Central_Server');
});

await test('5. Android package ID preserved and installer.nsh stays non-destructive', () => {
  const cap = fs.readFileSync(path.join(root, 'capacitor.config.ts'), 'utf8');
  assert.ok(cap.includes("ANDROID_APP_ID = 'com.awladselim.erp'"));
  const nsh = fs.readFileSync(path.join(root, 'build', 'installer.nsh'), 'utf8');
  assert.ok(!/RMDir\s+\/r\s+["']?\$APPDATA/i.test(nsh));
  assert.ok(!/RMDir\s+\/r\s+["']?\$ProgramData/i.test(nsh));
});

console.log(`\nALL FORENSIC AUDIT REGRESSION TESTS PASSED (${passed}/5)!\n`);
