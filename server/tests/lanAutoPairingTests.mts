import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad-lan-autopair-test-'));
process.env.AWLAD_DATA_DIR = tempDir;
process.env.JWT_SECRET = 'awlad_selim_lan_autopair_test_secret_2026_abc';
process.env.BOOTSTRAP_ADMIN_SECRET = 'awlad_bootstrap_lan_autopair_2026';
process.env.NODE_ENV = 'test';

const memStorage = new Map<string, string>();
const localStorageMock = {
  getItem(k: string) {
    return memStorage.has(k) ? memStorage.get(k)! : null;
  },
  setItem(k: string, v: string) {
    memStorage.set(k, String(v));
  },
  removeItem(k: string) {
    memStorage.delete(k);
  },
  clear() {
    memStorage.clear();
  },
};

(globalThis as any).localStorage = localStorageMock;
(globalThis as any).window = {
  location: { origin: 'http://127.0.0.1:3000', protocol: 'http:' },
  localStorage: localStorageMock,
  addEventListener() {},
  removeEventListener() {},
};

const require = createRequire(import.meta.url);
const networkService = require('../../electron/smartSetup/networkService.cjs');

const { startStandaloneServer } = await import('../index.js');
const {
  listValidLanInterfaces,
  DISCOVERY_PROBE_MAGIC,
  DISCOVERY_ANNOUNCE_TYPE,
} = await import('../discovery/lanDiscoveryService.js');
const { bootstrapAdmin, loginUser } = await import('../db/stores/authStore.js');
const {
  getConfiguredApiBaseUrl,
  getStoredInstallationId,
  resolvePairingEndpointForMode,
  saveFallbackEndpointsAsync,
  setConfiguredApiBaseUrlAsync,
  setStoredInstallationIdAsync,
} = await import('../../src/services/api.ts');
const {
  attemptAutoReconnect,
  claimPairingInvitation,
  parsePairingInput,
  verifyServerHealthAndApi,
} = await import('../../src/services/discovery.ts');
const {
  createScanStabilityTracker,
  validateQrPayloadStrict,
} = await import('../../src/utils/qrValidation.ts');

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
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

async function sendUdpProbe(port: number, payload: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const client = dgram.createSocket('udp4');
    const timeout = setTimeout(() => {
      try {
        client.close();
      } catch {}
      reject(new Error(`UDP discovery probe timed out on port ${port}`));
    }, 3000);

    client.once('message', (msg) => {
      clearTimeout(timeout);
      try {
        client.close();
      } catch {}
      resolve(JSON.parse(msg.toString('utf8')));
    });

    client.once('error', (err) => {
      clearTimeout(timeout);
      try {
        client.close();
      } catch {}
      reject(err);
    });

    const buf = Buffer.from(payload, 'utf8');
    client.send(buf, 0, buf.length, port, '127.0.0.1');
  });
}

const srv = await startStandaloneServer({
  port: 0,
  host: '0.0.0.0',
  discovery: {
    udpPort: 0,
    mdnsEnabled: true,
    mdnsPort: 0,
    beaconIntervalMs: 0,
  },
});

const baseUrl = srv.localUrl;

try {
  await bootstrapAdmin({
    fullName: 'مدير تجربة الربط',
    username: 'lan_admin',
    password: 'LanAdminPassword!2026',
    bootstrapSecret: process.env.BOOTSTRAP_ADMIN_SECRET,
  });

  const loginRes = await loginUser({
    username: 'lan_admin',
    password: 'LanAdminPassword!2026',
    deviceId: 'DEV-WIN-HOST-01',
    deviceType: 'windows',
  });
  const adminToken = loginRes.accessToken;

  await test('1. LAN interface scanner excludes loopback/APIPA and ranks physical Wi-Fi NICs first', () => {
    const ranked = listValidLanInterfaces(3000, {
      Loopback: [{ family: 'IPv4', internal: true, address: '127.0.0.1', netmask: '255.0.0.0' }],
      APIPA: [{ family: 'IPv4', internal: false, address: '169.254.44.10', netmask: '255.255.0.0' }],
      'vEthernet (WSL)': [{ family: 'IPv4', internal: false, address: '172.24.0.1', netmask: '255.255.240.0' }],
      'VMware Network Adapter': [{ family: 'IPv4', internal: false, address: '192.168.56.1', netmask: '255.255.255.0' }],
      Ethernet: [{ family: 'IPv4', internal: false, address: '10.0.0.12', netmask: '255.255.255.0' }],
      'Wi-Fi': [{ family: 'IPv4', internal: false, address: '192.168.1.45', netmask: '255.255.255.0' }],
    });

    assert.ok(ranked.length >= 4);
    assert.equal(ranked.some((c: any) => c.ip.startsWith('127.') || c.ip.startsWith('169.254.')), false);
    assert.equal(ranked[0].ip, '192.168.1.45');
    assert.equal(ranked[0].url, 'http://192.168.1.45:3000');
    assert.equal(ranked[0].broadcastIp, '192.168.1.255');
    assert.equal(ranked[0].isVirtualAdapter, false);
  });

  await test('2. Standalone server listens on 0.0.0.0 and answers UDP discovery probes with serverId + port + lanUrls', async () => {
    assert.equal(srv.host, '0.0.0.0');
    assert.ok(srv.lanDiscovery);
    const status = srv.lanDiscovery.getStatus();
    assert.equal(status.udpActive, true);
    assert.ok(status.udpPort > 0);

    const announce1 = await sendUdpProbe(status.udpPort, DISCOVERY_PROBE_MAGIC);
    assert.equal(announce1.type, DISCOVERY_ANNOUNCE_TYPE);
    assert.equal(announce1.port, srv.port);
    assert.equal(announce1.protocolVersion, '2');
    assert.ok(announce1.serverId);

    const announce2 = await sendUdpProbe(
      status.udpPort,
      JSON.stringify({ type: DISCOVERY_PROBE_MAGIC, requestId: 'probe-xyz-1' })
    );
    assert.equal(announce2.requestId, 'probe-xyz-1');
    assert.equal(announce2.serverId, announce1.serverId);

    const healthJson = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.service, 'TEJARTY STORE Enterprise Server');
    assert.equal(healthJson.protocolVersion, '2');
    assert.equal(healthJson.serverId, announce1.serverId);
    assert.ok(healthJson.lanDiscovery);
  });

  await test('3. resolvePairingEndpointForMode skips offline Quick Tunnel and loopback placeholders in auto mode', () => {
    const resolved = resolvePairingEndpointForMode({
      selectedMode: 'auto',
      activeMode: 'free_remote',
      profiles: {
        activeMode: 'free_remote',
        localNetwork: { ip: '127.0.0.1', port: 3000 },
        freeRemote: { tunnelUrl: 'https://offline-demo.trycloudflare.com' },
        proRemote: { domainUrl: '' },
        cloudVps: { vpsUrl: '' },
        enforceHttpsForRemote: true,
      },
      tunnelStatus: { status: 'offline', tunnelUrl: '' },
      detectedLanUrls: ['http://192.168.1.77:3000'],
    });
    assert.equal(resolved.effectiveMode, 'local_network');
    assert.equal(resolved.endpointUrl, 'http://192.168.1.77:3000');
  });

  await test('4. Signed QR v2 rejects invalid signature (403) and mismatched serverId (409), and validates strict QR/stability', async () => {
    const createRes = await fetch(`${baseUrl}/api/admin/pairing/tokens`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        targetDeviceType: 'android',
        connectionMode: 'local_network',
        serverBaseUrl: baseUrl,
        ttlMinutes: 30,
        singleUse: false,
      }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.protocolVersion, 2);
    assert.ok(created.signature);
    assert.ok(created.serverId);

    const qrObj = JSON.parse(created.qrPayload);
    assert.equal(qrObj.v, 2);
    assert.equal(qrObj.serverId, created.serverId);
    assert.equal(qrObj.sig, created.signature);
    assert.equal(qrObj.port, srv.port);

    const parsedQr = parsePairingInput(created.qrPayload);
    assert.equal(parsedQr?.token, created.rawToken);
    assert.equal(parsedQr?.serverId, created.serverId);
    assert.equal(parsedQr?.sig, created.signature);
    assert.equal(parsedQr?.v, 2);

    // Tampered signature must fail 403
    const badSigClaim = await fetch(`${baseUrl}/api/pairing/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: created.rawToken,
        sig: '0000000000000000000000000000000000000000000000000000000000000000',
        ts: qrObj.ts,
        qrServerUrl: qrObj.serverUrl,
        qrPort: qrObj.port,
        expectedServerId: qrObj.serverId,
        deviceId: 'DEV-BAD-SIG',
        deviceType: 'android',
      }),
    });
    assert.equal(badSigClaim.status, 403);

    // Mismatched serverId must fail 409
    const badServerClaim = await fetch(`${baseUrl}/api/pairing/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: created.rawToken,
        sig: qrObj.sig,
        ts: qrObj.ts,
        qrServerUrl: qrObj.serverUrl,
        qrPort: qrObj.port,
        expectedServerId: 'WRONG-SERVER-ID-999',
        deviceId: 'DEV-WRONG-SERVER',
        deviceType: 'android',
      }),
    });
    assert.equal(badServerClaim.status, 409);

    // Strict QR validator rejects unrelated URLs
    assert.equal(validateQrPayloadStrict('https://google.com/search?q=awlad').valid, false);
    assert.equal(validateQrPayloadStrict(created.qrPayload).valid, true);

    // Stability tracker enforces >=1200ms hold + >=4 hits and resets on invalid frame
    const tracker = createScanStabilityTracker({ requiredHits: 4, windowMs: 2200, minHoldMs: 1200 });
    const f1 = tracker.pushFrame(created.qrPayload, 'qr', 1000);
    assert.equal(f1.status, 'stabilizing');
    const f2 = tracker.pushFrame(created.qrPayload, 'qr', 1400);
    assert.equal(f2.status, 'stabilizing');
    const f3 = tracker.pushFrame(created.qrPayload, 'qr', 1800);
    assert.equal(f3.status, 'stabilizing');
    const f4TooFast = tracker.pushFrame(created.qrPayload, 'qr', 2100);
    assert.equal(f4TooFast.status, 'stabilizing');
    const f5Confirmed = tracker.pushFrame(created.qrPayload, 'qr', 2250);
    assert.equal(f5Confirmed.status, 'confirmed');

    const badFrame = tracker.pushFrame('invalid', 'qr', 2400);
    assert.equal(badFrame.status, 'invalid_format');
  });

  await test('5. End-to-end post-QR claim verifies /api/health + /api/auth/status & recovers when QR IP is stale via fallback lanUrls', async () => {
    const createRes = await fetch(`${baseUrl}/api/admin/pairing/tokens`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        targetDeviceType: 'android',
        connectionMode: 'local_network',
        serverBaseUrl: baseUrl,
        ttlMinutes: 30,
        singleUse: false,
      }),
    });
    const created = await createRes.json();
    const qrObj = JSON.parse(created.qrPayload);

    const healthVerify = await verifyServerHealthAndApi(baseUrl, { expectedServerId: qrObj.serverId });
    assert.equal(healthVerify.ok, true);
    assert.equal(healthVerify.verifiedHealth, true);
    assert.equal(healthVerify.verifiedCoreApi, true);

    // Simulate laptop IP changing after QR generation: primary QR serverUrl fails fast on dead port 19,
    // but lanUrls fallback carries live reachable server with matching serverId!
    const staleQrWithFallback = JSON.stringify({
      ...qrObj,
      serverUrl: 'http://127.0.0.1:19',
      lanUrls: ['http://127.0.0.1:19', baseUrl],
    });

    const stepsSeen: string[] = [];
    const claimRes = await claimPairingInvitation(staleQrWithFallback, {
      clearExistingAuth: true,
      onProgress: (step) => stepsSeen.push(step),
    });

    assert.equal(claimRes.ok, true);
    assert.equal(claimRes.verifiedHealth, true);
    assert.equal(claimRes.verifiedCoreApi, true);
    assert.equal(claimRes.endpointUrl, baseUrl);
    assert.equal(claimRes.installationId, qrObj.serverId);
    assert.ok(stepsSeen.includes('validating_qr'));
    assert.ok(stepsSeen.includes('probing_server'));
    assert.ok(stepsSeen.includes('claiming_pairing'));
    assert.ok(stepsSeen.includes('verified'));
  });

  await test('6. attemptAutoReconnect preserves saved config on outage and auto-switches back when IP changes', async () => {
    const healthVerify = await verifyServerHealthAndApi(baseUrl);
    const liveServerId = healthVerify.installationId!;
    assert.ok(liveServerId);

    // Simulate previously paired device whose saved primary IP became stale (port 19), while fallback has liveUrl
    await setStoredInstallationIdAsync(liveServerId);
    await saveFallbackEndpointsAsync([{ mode: 'local_network', url: baseUrl, label: 'Live LAN' }]);
    await setConfiguredApiBaseUrlAsync('http://127.0.0.1:19');

    const recovered = await attemptAutoReconnect({ triggerHeartbeat: true });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.switchedUrl, true);
    assert.equal(recovered.activeUrl, baseUrl);
    assert.equal(getConfiguredApiBaseUrl(), baseUrl);

    // Simulate complete temporary network outage — shut down live server so saved LAN profiles
    // are also unreachable, and verify saved URL and installationId are NEVER deleted
    await srv.close();
    await saveFallbackEndpointsAsync([]);
    await setConfiguredApiBaseUrlAsync('http://127.0.0.1:19');
    const offlineAttempt = await attemptAutoReconnect({ triggerHeartbeat: false });
    assert.equal(offlineAttempt.ok, false);
    assert.equal(getConfiguredApiBaseUrl(), 'http://127.0.0.1:19');
    assert.equal(getStoredInstallationId(), liveServerId);
  });

  await test('7. Windows firewall rule builder protects port 5432 and opens TCP 3000 + UDP 41234 + UDP 5353', () => {
    const fw = networkService.buildFirewallCommands(3000);
    assert.ok(fw.addArgs.join(' ').includes('profile=private,domain'));
    assert.ok(fw.addArgs.join(' ').includes('localport=3000'));
    assert.equal(Array.isArray(fw.extraRules), true);

    const joinedAll = [
      fw.addArgs.join(' '),
      ...fw.extraRules.map((r: any) => r.addArgs.join(' ')),
    ].join('\n');

    assert.ok(joinedAll.includes('protocol=TCP localport=3000'));
    assert.ok(joinedAll.includes('remoteip=localsubnet'));
    assert.ok(joinedAll.includes('protocol=UDP localport=41234'));
    assert.ok(joinedAll.includes('protocol=UDP localport=5353'));
    assert.equal(joinedAll.includes('5432'), false);
  });
} finally {
  await srv.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
}

console.log(`\nALL LAN AUTO-PAIRING TESTS PASSED (${passed} groups)!`);
