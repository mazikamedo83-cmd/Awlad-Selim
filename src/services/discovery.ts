import {
  detectModeFromUrl,
  fetchWithTimeout,
  getConfiguredApiBaseUrl,
  getFallbackEndpoints,
  getStoredConnectionProfiles,
  getStoredInstallationId,
  isLocalOrIpHost,
  isLoopbackServerHost,
  normalizeServerUrl,
  resolveModeEndpointUrl,
  saveFallbackEndpoints,
  saveStoredConnectionProfiles,
  saveStoredTokens,
  setConfiguredApiBaseUrlAsync,
  setStoredInstallationIdAsync,
  validateConnectionUrl,
  type StoredFallbackEndpoint,
} from './api';
import {
  discoverNativeLanServers,
  getClientDeviceDescriptor,
  getNativeNetworkDiagnostics,
  getOrCreatePersistentDeviceId,
  isNativeCapacitor,
} from './native';
import type {
  ConnectionDiscoveryResponse,
  ConnectionMode,
  ConnectionProfilesConfig,
} from '../types';
import { tr } from '../i18n/translator';

export interface DiscoveredServerCandidate {
  url: string;
  companyName?: string;
  installationId?: string;
  latencyMs: number;
  mode?: ConnectionMode;
  activeMode?: ConnectionMode;
  profiles?: ConnectionProfilesConfig;
  fallbackEndpoints?: StoredFallbackEndpoint[];
  lanUrls?: string[];
  source?: 'udp_broadcast' | 'mdns' | 'saved_profile' | 'subnet_scan' | 'same_origin' | 'manual';
}

export interface ParsedPairingInput {
  token: string;
  serverUrl?: string;
  mode?: string;
  port?: number;
  serverId?: string;
  lanUrls?: string[];
  sig?: string;
  ts?: string;
  v?: number;
  app?: 'awlad_selim' | 'tejarty_store';
  scheme?: 'awladselim' | 'tejarty';
  rawFormat?: 'json' | 'deeplink' | 'http_url' | 'raw_token';
}

export function isSupportedPairingDeepLink(rawUrl: string): boolean {
  return /^(?:awladselim:\/\/|tejarty:\/\/|https?:\/\/[^/]+\/(?:pair|invite)\/)/i.test(
    String(rawUrl || '').trim()
  );
}

export type PairingProgressStep =
  | 'validating_qr'
  | 'probing_server'
  | 'rediscovering_lan'
  | 'claiming_pairing'
  | 'verified';

export interface ClaimPairingResult {
  ok: boolean;
  companyName?: string;
  installationId?: string;
  endpointUrl?: string;
  connectionMode?: ConnectionMode;
  requiresAdminApproval?: boolean;
  verifiedHealth?: boolean;
  verifiedCoreApi?: boolean;
  switchedViaRediscovery?: boolean;
  latencyMs?: number;
  diagnosticHint?: string;
  error?: string;
}

export interface ServerHealthVerifyResult {
  ok: boolean;
  url: string;
  installationId?: string;
  companyName?: string;
  lanUrls?: string[];
  latencyMs: number;
  verifiedHealth: boolean;
  verifiedCoreApi: boolean;
  mismatch?: boolean;
  error?: string;
}

function isSafeEndpointForCurrentPolicy(url: string, profiles?: ConnectionProfilesConfig): boolean {
  const clean = normalizeServerUrl(url);
  if (!clean) return false;
  if (/^https:\/\//i.test(clean)) return true;
  if (/^http:\/\//i.test(clean)) {
    if (isLocalOrIpHost(clean)) return true;
    return profiles?.enforceHttpsForRemote === false;
  }
  return false;
}

function normalizeUrlList(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of values) {
    const clean = normalizeServerUrl(String(item || ''));
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function parsePairingInput(rawInput: string): ParsedPairingInput | null {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return null;

  // 1. JSON QR payload (v1 or v2 signed payload)
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed);
      const token = String(obj?.token || obj?.rawToken || obj?.pairToken || '').trim();
      const serverRaw = String(obj?.serverUrl || obj?.serverBaseUrl || obj?.endpointUrl || '').trim();
      const mode = obj?.mode || obj?.connectionMode;
      const portNum = Number(obj?.port || 0);
      const serverId = String(obj?.serverId || obj?.installationId || '').trim() || undefined;
      const lanUrls = normalizeUrlList(obj?.lanUrls);
      const sig = String(obj?.sig || obj?.signature || '').trim() || undefined;
      const ts = String(obj?.ts || '').trim() || undefined;
      const v = Number(obj?.v || 0) || undefined;

      const rawApp = obj?.app;
      const hasRawApp = rawApp !== undefined && rawApp !== null && !(typeof rawApp === 'string' && rawApp.trim() === '');
      if (hasRawApp && typeof rawApp !== 'string') return null;
      const normalizedApp = hasRawApp ? rawApp.trim().toLowerCase() : '';
      if (normalizedApp && normalizedApp !== 'awlad_selim' && normalizedApp !== 'tejarty_store') {
        return null;
      }

      const rawScheme = obj?.scheme;
      const hasRawScheme =
        rawScheme !== undefined && rawScheme !== null && !(typeof rawScheme === 'string' && rawScheme.trim() === '');
      if (hasRawScheme && typeof rawScheme !== 'string') return null;
      const normalizedScheme = hasRawScheme ? rawScheme.trim().toLowerCase().replace(/:$/, '') : '';
      if (normalizedScheme && normalizedScheme !== 'awladselim' && normalizedScheme !== 'tejarty') {
        return null;
      }
      if (
        (normalizedApp === 'awlad_selim' && normalizedScheme === 'tejarty') ||
        (normalizedApp === 'tejarty_store' && normalizedScheme === 'awladselim')
      ) {
        return null;
      }

      const hasRawV = obj?.v !== undefined && obj?.v !== null && String(obj.v).trim() !== '';
      const parsedV = hasRawV ? Number(obj.v) : undefined;
      if (hasRawV && (parsedV === undefined || !Number.isInteger(parsedV) || parsedV < 1)) {
        return null;
      }

      const isTejarty = normalizedApp === 'tejarty_store' || normalizedScheme === 'tejarty';
      if (isTejarty && (parsedV !== 2 || !sig)) {
        return null;
      }
      if (parsedV !== undefined && parsedV >= 2 && !sig) {
        return null;
      }

      if (token && token.length >= 10) {
        let resolvedServerUrl = serverRaw ? normalizeServerUrl(serverRaw) : undefined;
        if (resolvedServerUrl && portNum > 0 && portNum <= 65535) {
          try {
            const u = new URL(resolvedServerUrl);
            if (!u.port && isLocalOrIpHost(u.hostname)) {
              resolvedServerUrl = `${u.protocol}//${u.hostname}:${portNum}`;
            }
          } catch {
            // keep normalized string
          }
        }
        return {
          token,
          serverUrl: resolvedServerUrl,
          mode: mode ? String(mode) : undefined,
          port: Number.isInteger(portNum) && portNum > 0 ? portNum : undefined,
          serverId,
          lanUrls: lanUrls.length > 0 ? lanUrls : undefined,
          sig,
          ts,
          v: parsedV,
          app: normalizedApp ? (normalizedApp as 'awlad_selim' | 'tejarty_store') : undefined,
          scheme: normalizedScheme ? (normalizedScheme as 'awladselim' | 'tejarty') : undefined,
          rawFormat: 'json',
        };
      }
      const nestedUrl = String(obj?.directInviteUrl || obj?.deepLinkUrl || '').trim();
      if (nestedUrl) {
        return parsePairingInput(nestedUrl);
      }
    } catch {
      // fall through
    }
  }

  // 2. URL formats:
  //    awladselim://pair?token=...&server=...&serverId=...&sig=...
  //    https://host/pair/:token
  //    https://host/invite/:token
  //    https://host/?pair_token=...
  try {
    const parsed = new URL(trimmed);
    const protocolLower = parsed.protocol.toLowerCase();
    if (protocolLower === 'awladselim:' || protocolLower === 'tejarty:') {
      const scheme: 'awladselim' | 'tejarty' = protocolLower === 'tejarty:' ? 'tejarty' : 'awladselim';
      const rawQueryApp = parsed.searchParams.get('app');
      const normalizedQueryApp = rawQueryApp ? rawQueryApp.trim().toLowerCase() : '';
      if (normalizedQueryApp && normalizedQueryApp !== 'awlad_selim' && normalizedQueryApp !== 'tejarty_store') {
        return null;
      }
      if (
        (scheme === 'tejarty' && normalizedQueryApp === 'awlad_selim') ||
        (scheme === 'awladselim' && normalizedQueryApp === 'tejarty_store')
      ) {
        return null;
      }

      const qToken =
        parsed.searchParams.get('token') ||
        parsed.searchParams.get('pair_token') ||
        parsed.pathname.replace(/^\/+/, '').split('/')[1] ||
        '';
      const qServer =
        parsed.searchParams.get('server') ||
        parsed.searchParams.get('serverUrl') ||
        parsed.searchParams.get('endpoint') ||
        '';
      const qMode = parsed.searchParams.get('mode') || undefined;
      const qPort = Number(parsed.searchParams.get('port') || 0) || undefined;
      const qServerId =
        parsed.searchParams.get('serverId') ||
        parsed.searchParams.get('installationId') ||
        undefined;
      const qSig = parsed.searchParams.get('sig')?.trim() || undefined;
      const qTs = parsed.searchParams.get('ts') || undefined;
      const rawQV = parsed.searchParams.get('v');
      const hasQV = rawQV !== null && rawQV.trim() !== '';
      const qV = hasQV ? Number(rawQV.trim()) : undefined;
      if (hasQV && (qV === undefined || !Number.isInteger(qV) || qV < 1)) {
        return null;
      }
      if (scheme === 'tejarty' && (qV !== 2 || !qSig)) {
        return null;
      }
      if (qV !== undefined && qV >= 2 && !qSig) {
        return null;
      }
      const qLanUrls = (parsed.searchParams.get('lanUrls') || '')
        .split(',')
        .map((s) => normalizeServerUrl(s))
        .filter(Boolean);

      if (qToken.trim().length >= 10) {
        return {
          token: qToken.trim(),
          serverUrl: qServer.trim() ? normalizeServerUrl(qServer.trim()) : undefined,
          mode: qMode,
          port: qPort,
          serverId: qServerId?.trim() || undefined,
          lanUrls: qLanUrls.length > 0 ? qLanUrls : undefined,
          sig: qSig,
          ts: qTs?.trim() || undefined,
          v: qV,
          app: normalizedQueryApp
            ? (normalizedQueryApp as 'awlad_selim' | 'tejarty_store')
            : scheme === 'tejarty'
            ? 'tejarty_store'
            : undefined,
          scheme,
          rawFormat: 'deeplink',
        };
      }
      return null;
    }

    if (protocolLower === 'http:' || protocolLower === 'https:') {
      const queryToken =
        parsed.searchParams.get('pair_token') ||
        parsed.searchParams.get('token') ||
        '';
      const qServerId =
        parsed.searchParams.get('serverId') ||
        parsed.searchParams.get('installationId') ||
        undefined;
      const qSig = parsed.searchParams.get('sig') || undefined;
      const qTs = parsed.searchParams.get('ts') || undefined;
      const qV = Number(parsed.searchParams.get('v') || 0) || undefined;

      if (queryToken.trim().length >= 10) {
        return {
          token: queryToken.trim(),
          serverUrl: parsed.origin,
          mode: parsed.searchParams.get('mode') || undefined,
          port: Number(parsed.port || (protocolLower === 'https:' ? 443 : 80)) || undefined,
          serverId: qServerId?.trim() || undefined,
          sig: qSig?.trim() || undefined,
          ts: qTs?.trim() || undefined,
          v: qV,
          rawFormat: 'http_url',
        };
      }

      const pathMatch = parsed.pathname.match(/^\/(?:pair|invite)\/([A-Za-z0-9._-]{10,})\/?$/i);
      if (pathMatch && pathMatch[1]) {
        return {
          token: pathMatch[1].trim(),
          serverUrl: parsed.origin,
          mode: parsed.searchParams.get('mode') || undefined,
          port: Number(parsed.port || (protocolLower === 'https:' ? 443 : 80)) || undefined,
          serverId: qServerId?.trim() || undefined,
          sig: qSig?.trim() || undefined,
          ts: qTs?.trim() || undefined,
          v: qV,
          rawFormat: 'http_url',
        };
      }
      return null;
    }
  } catch {
    // not a URL; check raw token
  }

  // 3. Raw token string
  if (/^[A-Za-z0-9._-]{12,128}$/.test(trimmed)) {
    return { token: trimmed, rawFormat: 'raw_token' };
  }

  return null;
}

export async function getLanDiscoveryDiagnosticHint(): Promise<string> {
  const diag = await getNativeNetworkDiagnostics();
  if (diag) {
    if (!diag.hasNetwork) {
      return tr(
        'الهاتف غير متصل بأي شبكة حالياً. فعّل الـ Wi-Fi واتصل بنفس شبكة اللابتوب.',
        'Phone is not connected to any network. Turn on Wi-Fi and connect to the same network as the laptop.'
      );
    }
    if (diag.isCellular && !diag.isWifi) {
      return tr(
        'الهاتف يستخدم بيانات الهاتف (4G/5G) وليس شبكة Wi-Fi المحلية. اتصل بنفس شبكة Wi-Fi الخاص بالمحل أو استخدم النفق الخارجي HTTPS.',
        'Phone is on Cellular data rather than local Wi-Fi. Connect to the store Wi-Fi network or use HTTPS remote tunnel.'
      );
    }
    if (diag.isWifi) {
      const ipNote = diag.localIp ? ` (${diag.localIp})` : '';
      return tr(
        `الهاتف متصل بالـ Wi-Fi${ipNote} لكن السيرفر لم يستجب على الشبكة المحلية. تحقق من: (1) تشغيل برنامج Windows، (2) وجود الجهازين على نفس الراوتر دون تفعيل AP/Client Isolation، (3) السماح بمنفذ 3000 وUDP 41234 في Windows Firewall.`,
        `Phone is on Wi-Fi${ipNote} but the server did not respond. Verify: (1) Windows server is running, (2) both devices share the same router without AP/Client Isolation, (3) TCP 3000 & UDP 41234 are open in Windows Firewall.`
      );
    }
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return tr(
      'يبدو أن الاتصال بالشبكة متوقف على هذا الجهاز. تحقق من اتصال Wi-Fi ثم أعد المحاولة.',
      'Network connectivity appears offline on this device. Check Wi-Fi and retry.'
    );
  }

  return tr(
    'لم يتم العثور على سيرفر يعمل على الشبكة الحالية تلقائياً. تأكد من أن جهازي Windows والهاتف على نفس شبكة Wi-Fi وأن السماح في الجدار الناري مفعّل أو امسح رمز QR.',
    'No server was found automatically on the current network. Confirm Windows and the phone share the same Wi-Fi network and firewall access is enabled, or scan the QR code.'
  );
}

async function probeDiscoveryEndpoint(
  url: string,
  timeoutMs = 2000,
  source: DiscoveredServerCandidate['source'] = 'saved_profile'
): Promise<DiscoveredServerCandidate | null> {
  const cleanUrl = normalizeServerUrl(url);
  if (!cleanUrl) return null;
  if (isNativeCapacitor() && isLoopbackServerHost(cleanUrl)) return null;
  const profiles = getStoredConnectionProfiles();
  if (!isSafeEndpointForCurrentPolicy(cleanUrl, profiles)) return null;

  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  try {
    const res = await fetchWithTimeout(`${cleanUrl}/api/connection/discovery`, { method: 'GET' }, timeoutMs);
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as
      | (ConnectionDiscoveryResponse & { installationId?: string; serverId?: string })
      | null;
    if (!data || !data.ok) return null;

    const latencyMs = Math.max(
      1,
      Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt)
    );

    const lanList = normalizeUrlList(data.lanUrls);
    let resolvedUrl = normalizeServerUrl(data.currentHostUrl || cleanUrl) || cleanUrl;
    if (isNativeCapacitor() && isLoopbackServerHost(resolvedUrl)) {
      resolvedUrl = lanList[0] || cleanUrl;
    }

    return {
      url: resolvedUrl,
      companyName: data.companyName || 'تجارتي ستور',
      installationId: data.installationId || data.serverId,
      latencyMs,
      mode: detectModeFromUrl(cleanUrl, data.profiles),
      activeMode: data.activeMode,
      profiles: data.profiles,
      fallbackEndpoints: Array.isArray(data.fallbackEndpoints) ? data.fallbackEndpoints : [],
      lanUrls: lanList,
      source,
    };
  } catch {
    return null;
  }
}

export async function verifyServerHealthAndApi(
  baseUrl: string,
  options: { expectedServerId?: string; timeoutMs?: number } = {}
): Promise<ServerHealthVerifyResult> {
  const cleanUrl = normalizeServerUrl(baseUrl);
  const timeoutMs = Number(options.timeoutMs || 3200);
  if (!cleanUrl) {
    return {
      ok: false,
      url: '',
      latencyMs: 0,
      verifiedHealth: false,
      verifiedCoreApi: false,
      error: tr('عنوان السيرفر فارغ.', 'Server URL is empty.'),
    };
  }

  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  try {
    const healthRes = await fetchWithTimeout(`${cleanUrl}/api/health`, { method: 'GET' }, timeoutMs);
    if (!healthRes.ok) {
      return {
        ok: false,
        url: cleanUrl,
        latencyMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
        verifiedHealth: false,
        verifiedCoreApi: false,
        error: tr(`فشل فحص /api/health (${healthRes.status})`, `/api/health check failed (${healthRes.status})`),
      };
    }

    const healthJson = await healthRes.json().catch(() => null);
    if (!healthJson || healthJson.ok === false) {
      return {
        ok: false,
        url: cleanUrl,
        latencyMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
        verifiedHealth: false,
        verifiedCoreApi: false,
        error: tr('استجابة /api/health غير صالحة.', 'Invalid /api/health response.'),
      };
    }

    const remoteServerId = String(healthJson.installationId || healthJson.serverId || '').trim() || undefined;
    if (options.expectedServerId && remoteServerId && options.expectedServerId !== remoteServerId) {
      return {
        ok: false,
        url: cleanUrl,
        installationId: remoteServerId,
        latencyMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
        verifiedHealth: true,
        verifiedCoreApi: false,
        mismatch: true,
        error: tr(
          'السيرفر المستجيب لا يطابق هوية السيرفر المسجلة في رمز QR.',
          'Responding server does not match the server identity in the QR code.'
        ),
      };
    }

    const authRes = await fetchWithTimeout(`${cleanUrl}/api/auth/status`, { method: 'GET' }, timeoutMs);
    const authJson = authRes.ok ? await authRes.json().catch(() => null) : null;
    const verifiedCoreApi = Boolean(authRes.ok && authJson && typeof authJson === 'object');
    if (!verifiedCoreApi) {
      return {
        ok: false,
        url: cleanUrl,
        installationId: remoteServerId,
        latencyMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
        verifiedHealth: true,
        verifiedCoreApi: false,
        error: tr('الخادم متاح لكن نقطة /api/auth/status لم تستجب بشكل صحيح.', 'Server reached, but /api/auth/status did not respond cleanly.'),
      };
    }

    const latencyMs = Math.max(
      1,
      Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt)
    );
    return {
      ok: true,
      url: cleanUrl,
      installationId: remoteServerId,
      companyName: String(healthJson.companyName || '').trim() || undefined,
      lanUrls: normalizeUrlList(healthJson.lanUrls),
      latencyMs,
      verifiedHealth: true,
      verifiedCoreApi: true,
    };
  } catch (err: any) {
    return {
      ok: false,
      url: cleanUrl,
      latencyMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
      verifiedHealth: false,
      verifiedCoreApi: false,
      error:
        err?.name === 'AbortError'
          ? tr('انتهت مهلة الاتصال أثناء التحقق من السيرفر.', 'Connection timed out while verifying server.')
          : tr('تعذر الوصول إلى السيرفر على الشبكة.', 'Unable to reach server over the network.'),
    };
  }
}

function extractSubnetSweepUrls(seedUrls: string[], extraSubnetPrefixes: string[] = []): string[] {
  const sweep = new Set<string>();
  const prefixes = new Set<string>();

  for (const prefix of extraSubnetPrefixes) {
    const clean = String(prefix || '').trim();
    if (/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(clean)) {
      prefixes.add(`${clean}::3000`);
    }
  }

  for (const raw of seedUrls) {
    const m = String(raw || '').match(/^http:\/\/(\d{1,3}\.\d{1,3}\.\d{1,3})\.(\d{1,3})(?::(\d+))?/i);
    if (m && (m[1].startsWith('192.168.') || m[1].startsWith('10.') || m[1].startsWith('172.'))) {
      prefixes.add(`${m[1]}::${m[3] || '3000'}`);
    }
  }
  const commonHosts = [2, 3, 4, 5, 10, 11, 12, 15, 20, 50, 100, 101, 102, 105, 110, 150, 200];
  for (const entry of prefixes) {
    const [prefix, port] = entry.split('::');
    for (const host of commonHosts) {
      sweep.add(`http://${prefix}.${host}:${port}`);
    }
  }
  return Array.from(sweep).slice(0, 32);
}

export async function discoverServerCandidates(
  options: { expectedServerId?: string; timeoutMs?: number } = {}
): Promise<DiscoveredServerCandidate[]> {
  const nativeCap = isNativeCapacitor();
  const candidates = new Map<string, DiscoveredServerCandidate['source']>();

  const addCandidate = (rawUrl: string, source: DiscoveredServerCandidate['source']) => {
    const clean = normalizeServerUrl(rawUrl);
    if (!clean) return;
    if (nativeCap && isLoopbackServerHost(clean)) return;
    if (!candidates.has(clean)) {
      candidates.set(clean, source);
    }
  };

  // Cellular networks cannot reach private LAN addresses. Probe the public HTTPS
  // endpoint first there; retain UDP/mDNS/subnet discovery for Wi-Fi and Ethernet.
  let extraPrefixes: string[] = [];
  const nativeDiagnostics = nativeCap ? await getNativeNetworkDiagnostics() : null;
  const cellularOnly = Boolean(nativeDiagnostics?.isCellular && !nativeDiagnostics?.isWifi && !nativeDiagnostics?.isEthernet);
  if (nativeCap && !cellularOnly) {
    const nativeRes = await discoverNativeLanServers(options.timeoutMs || 2200);
    if (nativeRes.diagnostics?.subnetPrefix) {
      extraPrefixes.push(nativeRes.diagnostics.subnetPrefix);
    }
    for (const srv of nativeRes.servers) {
      addCandidate(srv.url, srv.source === 'mdns' ? 'mdns' : 'udp_broadcast');
    }
  }

  const currentConfigured = getConfiguredApiBaseUrl();
  if (currentConfigured) addCandidate(currentConfigured, 'saved_profile');

  const storedProfiles = getStoredConnectionProfiles();
  const modeUrls: ConnectionMode[] = cellularOnly
    ? ['pro_remote', 'cloud_vps', 'free_remote', 'local_network']
    : ['local_network', 'pro_remote', 'cloud_vps', 'free_remote'];
  for (const mode of modeUrls) {
    const resolved = resolveModeEndpointUrl(mode, storedProfiles);
    if (resolved) addCandidate(resolved, 'saved_profile');
  }

  const fallbackEndpoints = getFallbackEndpoints().slice().sort((a, b) => {
    const aRemote = /^https:\/\//i.test(String(a?.url || '')) ? 0 : 1;
    const bRemote = /^https:\/\//i.test(String(b?.url || '')) ? 0 : 1;
    return aRemote - bRemote;
  });
  for (const fb of fallbackEndpoints) {
    if (fb?.url) addCandidate(fb.url, 'saved_profile');
  }

  if (!nativeCap && typeof window !== 'undefined' && window.location?.origin && /^https?:\/\//i.test(window.location.origin)) {
    addCandidate(window.location.origin, 'same_origin');
  }

  // Standard emulator / fallback candidates
  addCandidate('http://10.0.2.2:3000', 'subnet_scan');
  if (!nativeCap) {
    addCandidate('http://127.0.0.1:3000', 'same_origin');
    addCandidate('http://localhost:3000', 'same_origin');
  }

  const primaryEntries = Array.from(candidates.entries());
  const subnetSweepUrls = extractSubnetSweepUrls(
    primaryEntries.map(([u]) => u),
    extraPrefixes
  ).filter((u) => !candidates.has(u));

  const settled = await Promise.all([
    ...primaryEntries.map(([u, src]) => probeDiscoveryEndpoint(
      u,
      cellularOnly && /^https:\/\//i.test(u) ? Math.max(options.timeoutMs || 8000, 8000) : (options.timeoutMs || 2200),
      src
    )),
    ...subnetSweepUrls.map((u) => probeDiscoveryEndpoint(u, 1100, 'subnet_scan')),
  ]);

  const foundMap = new Map<string, DiscoveredServerCandidate>();
  for (const item of settled) {
    if (!item) continue;
    const prev = foundMap.get(item.url);
    if (!prev || item.latencyMs < prev.latencyMs) {
      foundMap.set(item.url, item);
    }
  }

  const sourcePriority = (src?: DiscoveredServerCandidate['source']): number => {
    if (src === 'udp_broadcast' || src === 'mdns') return 0;
    if (src === 'saved_profile' || src === 'same_origin') return 1;
    return 2;
  };

  return Array.from(foundMap.values()).sort((a, b) => {
    if (options.expectedServerId) {
      const aMatch = a.installationId === options.expectedServerId ? 0 : 1;
      const bMatch = b.installationId === options.expectedServerId ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
    }
    const sDiff = sourcePriority(a.source) - sourcePriority(b.source);
    if (sDiff !== 0) return sDiff;
    return a.latencyMs - b.latencyMs;
  });
}

function mergeFallbackLists(
  existing: StoredFallbackEndpoint[],
  lanUrls: string[]
): StoredFallbackEndpoint[] {
  const seen = new Set<string>();
  const out: StoredFallbackEndpoint[] = [];
  for (const item of existing) {
    const clean = normalizeServerUrl(item?.url || '');
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push({ mode: item.mode || 'local_network', url: clean, label: item.label || clean });
  }
  for (const lan of lanUrls) {
    const clean = normalizeServerUrl(lan);
    if (!clean || isLoopbackServerHost(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push({ mode: 'local_network', url: clean, label: `LAN (${clean})` });
  }
  return out;
}

export async function claimPairingInvitation(
  rawInput: string,
  options: {
    clearExistingAuth?: boolean;
    onProgress?: (step: PairingProgressStep) => void;
  } = {}
): Promise<ClaimPairingResult> {
  options.onProgress?.('validating_qr');
  const parsed = parsePairingInput(rawInput);
  if (!parsed?.token) {
    return {
      ok: false,
      error: tr('رمز أو رابط الربط غير صالح. يرجى مسح رمز QR صحيح أو لصق رابط الدعوة كاملاً.'),
    };
  }

  const storedProfiles = getStoredConnectionProfiles();
  const nativeCap = isNativeCapacitor();
  const explicitUrls: string[] = [];
  const pushUrl = (raw?: string) => {
    const clean = normalizeServerUrl(raw || '');
    if (!clean) return;
    if (nativeCap && isLoopbackServerHost(clean)) return;
    if (!explicitUrls.includes(clean)) explicitUrls.push(clean);
  };

  pushUrl(parsed.serverUrl);
  if (Array.isArray(parsed.lanUrls)) {
    for (const u of parsed.lanUrls) pushUrl(u);
  }

  if (explicitUrls.length === 0) {
    const configured = getConfiguredApiBaseUrl();
    pushUrl(configured);
    if (!nativeCap && typeof window !== 'undefined' && /^https?:\/\//i.test(window.location?.origin || '')) {
      pushUrl(window.location.origin);
    }
  }

  // If QR had localhost/127.0.0.1 on mobile and no fallback LAN URL was embedded,
  // try live LAN discovery filtered by expectedServerId before failing!
  let verifiedTarget: ServerHealthVerifyResult | null = null;
  let switchedViaRediscovery = false;

  if (explicitUrls.length > 0) {
    options.onProgress?.('probing_server');
    for (const candidateUrl of explicitUrls) {
      const inferredMode = detectModeFromUrl(candidateUrl, storedProfiles);
      const urlCheck = validateConnectionUrl(
        inferredMode,
        candidateUrl,
        storedProfiles.enforceHttpsForRemote !== false
      );
      if (!urlCheck.valid || !urlCheck.normalizedUrl) continue;

      const healthRes = await verifyServerHealthAndApi(urlCheck.normalizedUrl, {
        expectedServerId: parsed.serverId,
        timeoutMs: 3200,
      });
      if (healthRes.ok) {
        verifiedTarget = healthRes;
        break;
      }
      if (healthRes.mismatch) {
        return {
          ok: false,
          error: healthRes.error,
        };
      }
    }
  }

  // Fallback: if QR primary IP was unreachable (or loopback on native), run LAN auto-discovery matching serverId
  if (!verifiedTarget) {
    options.onProgress?.('rediscovering_lan');
    const discovered = await discoverServerCandidates({
      expectedServerId: parsed.serverId,
      timeoutMs: 2400,
    });
    const matched = parsed.serverId
      ? discovered.filter((d) => !d.installationId || d.installationId === parsed.serverId)
      : discovered;

    for (const cand of matched) {
      const healthRes = await verifyServerHealthAndApi(cand.url, {
        expectedServerId: parsed.serverId,
        timeoutMs: 3200,
      });
      if (healthRes.ok) {
        verifiedTarget = healthRes;
        switchedViaRediscovery = Boolean(parsed.serverUrl && healthRes.url !== parsed.serverUrl);
        break;
      }
    }
  }

  if (!verifiedTarget || !verifiedTarget.ok) {
    if (nativeCap && parsed.serverUrl && isLoopbackServerHost(parsed.serverUrl) && explicitUrls.length === 0) {
      return {
        ok: false,
        error: tr(
          'رمز QR يحتوي على عنوان محلي 127.0.0.1 لا يصلح للهاتف — أعد توليد رمز QR من شاشة Windows بعد الاتصال بالشبكة.',
          'QR contains localhost 127.0.0.1 which cannot be reached from a phone — regenerate the QR from Windows on Wi-Fi.'
        ),
      };
    }
    const hint = await getLanDiscoveryDiagnosticHint();
    return {
      ok: false,
      diagnosticHint: hint,
      error: parsed.serverUrl
        ? tr(
            `تعذر الوصول إلى السيرفر (${parsed.serverUrl}) أو التحقق من /api/health. ${hint}`,
            `Unable to reach server (${parsed.serverUrl}) or verify /api/health. ${hint}`
          )
        : tr(
            `تعذر تحديد سيرفر متاح لتفعيل الربط. ${hint}`,
            `Could not locate an available server to claim pairing. ${hint}`
          ),
    };
  }

  const inferredMode = detectModeFromUrl(verifiedTarget.url, storedProfiles);
  const deviceMeta = getClientDeviceDescriptor();
  const deviceId = deviceMeta.deviceId || getOrCreatePersistentDeviceId();

  options.onProgress?.('claiming_pairing');
  try {
    const res = await fetchWithTimeout(
      `${verifiedTarget.url}/api/pairing/claim`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Id': deviceId,
          'X-Requested-With': 'tejarty-store-spa',
        },
        body: JSON.stringify({
          token: parsed.token,
          ...(parsed.app ? { app: parsed.app } : {}),
          ...(parsed.scheme ? { scheme: parsed.scheme } : {}),
          ...(parsed.v !== undefined ? { v: parsed.v } : {}),
          sig: parsed.sig,
          ts: parsed.ts,
          qrServerUrl: parsed.serverUrl,
          qrPort: parsed.port,
          expectedServerId: parsed.serverId,
          deviceId,
          deviceName: deviceMeta.deviceName,
          deviceType: deviceMeta.deviceType,
          osVersion: deviceMeta.osVersion,
          appVersion: deviceMeta.appVersion,
          connectionMode: parsed.mode || inferredMode,
          serverUrlUsed: verifiedTarget.url,
        }),
      },
      10000
    );

    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.ok === false) {
      return {
        ok: false,
        error: data?.error || tr(`تعذر إتمام ربط الجهاز (${res.status})`, `Could not complete device pairing (${res.status})`),
      };
    }

    let effectiveEndpoint = normalizeServerUrl(
      data.endpointUrl || data.serverBaseUrl || verifiedTarget.url
    );
    if (nativeCap && isLoopbackServerHost(effectiveEndpoint)) {
      effectiveEndpoint = verifiedTarget.url;
    }
    if (switchedViaRediscovery && verifiedTarget.url) {
      effectiveEndpoint = verifiedTarget.url;
    }
    if (!effectiveEndpoint) {
      return { ok: false, error: tr('لم يرجع الخادم عنوان اتصال صالحاً.') };
    }

    if (options.clearExistingAuth) {
      saveStoredTokens(null);
    }

    if (data.profiles) {
      saveStoredConnectionProfiles(data.profiles);
    }
    const mergedFallbacks = mergeFallbackLists(
      Array.isArray(data.fallbackEndpoints) ? data.fallbackEndpoints : [],
      verifiedTarget.lanUrls || parsed.lanUrls || []
    );
    if (mergedFallbacks.length > 0) {
      saveFallbackEndpoints(mergedFallbacks);
    }
    const finalInstallationId = String(data.installationId || verifiedTarget.installationId || '').trim();
    if (finalInstallationId) {
      await setStoredInstallationIdAsync(finalInstallationId);
    }
    await setConfiguredApiBaseUrlAsync(effectiveEndpoint);

    options.onProgress?.('verified');

    return {
      ok: true,
      companyName: data.companyName || verifiedTarget.companyName || 'تجارتي ستور',
      installationId: finalInstallationId || undefined,
      endpointUrl: effectiveEndpoint,
      connectionMode: data.connectionMode || inferredMode,
      requiresAdminApproval: Boolean(data.requiresAdminApproval),
      verifiedHealth: verifiedTarget.verifiedHealth,
      verifiedCoreApi: verifiedTarget.verifiedCoreApi,
      switchedViaRediscovery,
      latencyMs: verifiedTarget.latencyMs,
    };
  } catch (err: any) {
    return {
      ok: false,
      error:
        err?.name === 'AbortError'
          ? tr('انتهت مهلة الاتصال بالسيرفر أثناء تفعيل رابط الربط.')
          : tr('تعذر الوصول إلى السيرفر المركزي لتفعيل رابط الربط. تحقق من الشبكة.'),
    };
  }
}

export async function syncConnectionConfigFromServer(options: {
  triggerHeartbeat?: boolean;
  allowLanDiscoveryOnFailure?: boolean;
} = {}): Promise<{ ok: boolean; switchedUrl?: boolean; activeUrl?: string }> {
  const currentConfigured = getConfiguredApiBaseUrl();
  const baseUrl =
    currentConfigured ||
    (!isNativeCapacitor() && typeof window !== 'undefined' && /^https?:\/\//i.test(window.location?.origin || '')
      ? normalizeServerUrl(window.location.origin)
      : '');

  if (baseUrl) {
    const probed = await probeDiscoveryEndpoint(baseUrl, 3500, 'saved_profile');
    if (probed) {
      const prevProfiles = getStoredConnectionProfiles();
      if (probed.profiles) {
        saveStoredConnectionProfiles(probed.profiles);
      }
      const merged = mergeFallbackLists(
        Array.isArray(probed.fallbackEndpoints) ? probed.fallbackEndpoints : [],
        probed.lanUrls || []
      );
      if (merged.length > 0) {
        saveFallbackEndpoints(merged);
      }
      if (probed.installationId) {
        await setStoredInstallationIdAsync(probed.installationId);
      }

      const prevVersion = Number(prevProfiles.configVersion || 0);
      const nextVersion = Number(probed.profiles?.configVersion || 0);
      if (
        nextVersion > prevVersion &&
        probed.profiles?.activeMode &&
        isNativeCapacitor()
      ) {
        const nextEndpoint = resolveModeEndpointUrl(probed.profiles.activeMode, probed.profiles);
        if (nextEndpoint && nextEndpoint !== currentConfigured && isSafeEndpointForCurrentPolicy(nextEndpoint, probed.profiles)) {
          const healthy = await probeDiscoveryEndpoint(nextEndpoint, 2500, 'saved_profile');
          if (healthy) {
            await setConfiguredApiBaseUrlAsync(nextEndpoint);
            return { ok: true, switchedUrl: true, activeUrl: nextEndpoint };
          }
        }
      }

      if (options.triggerHeartbeat) {
        try {
          await fetchWithTimeout(
            `${baseUrl}/api/connection/heartbeat`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-Device-Id': getOrCreatePersistentDeviceId(),
                'X-Requested-With': 'tejarty-store-spa',
              },
              body: JSON.stringify({
                deviceId: getOrCreatePersistentDeviceId(),
                serverUrlUsed: baseUrl,
              }),
            },
            3000
          );
        } catch {
          // heartbeat is best-effort
        }
      }

      return { ok: true, switchedUrl: false, activeUrl: baseUrl };
    }
  }

  if (options.allowLanDiscoveryOnFailure) {
    const expectedServerId = getStoredInstallationId() || undefined;
    const discovered = await discoverServerCandidates({ expectedServerId, timeoutMs: 2200 });
    const matched = expectedServerId
      ? discovered.filter((d) => !d.installationId || d.installationId === expectedServerId)
      : discovered;

    if (matched.length > 0) {
      const best = matched[0];
      if (best.profiles) saveStoredConnectionProfiles(best.profiles);
      const merged = mergeFallbackLists(best.fallbackEndpoints || [], best.lanUrls || []);
      if (merged.length > 0) saveFallbackEndpoints(merged);
      if (best.installationId) await setStoredInstallationIdAsync(best.installationId);
      if (best.url !== currentConfigured) {
        await setConfiguredApiBaseUrlAsync(best.url);
        return { ok: true, switchedUrl: true, activeUrl: best.url };
      }
      return { ok: true, switchedUrl: false, activeUrl: best.url };
    }
  }

  return { ok: false };
}

export async function attemptAutoReconnect(options: {
  triggerHeartbeat?: boolean;
} = {}): Promise<{
  ok: boolean;
  recovered: boolean;
  switchedUrl: boolean;
  activeUrl?: string;
  companyName?: string;
}> {
  const currentConfigured = getConfiguredApiBaseUrl();
  const expectedInstallationId = getStoredInstallationId() || undefined;

  // Never erase saved server config on temporary disconnect!
  if (currentConfigured) {
    const verifyCurrent = await verifyServerHealthAndApi(currentConfigured, {
      expectedServerId: expectedInstallationId,
      timeoutMs: /^https:\/\//i.test(currentConfigured) ? 8000 : 4000,
    });
    if (verifyCurrent.ok) {
      await syncConnectionConfigFromServer({
        triggerHeartbeat: options.triggerHeartbeat !== false,
        allowLanDiscoveryOnFailure: false,
      }).catch(() => {});
      return {
        ok: true,
        recovered: false,
        switchedUrl: false,
        activeUrl: currentConfigured,
        companyName: verifyCurrent.companyName,
      };
    }
  }

  // Try fallback endpoints + live LAN discovery matching saved installationId
  const candidatesToTry: string[] = [];
  for (const fb of getFallbackEndpoints()) {
    const clean = normalizeServerUrl(fb?.url || '');
    if (clean && clean !== currentConfigured && (!isNativeCapacitor() || !isLoopbackServerHost(clean))) {
      if (!candidatesToTry.includes(clean)) candidatesToTry.push(clean);
    }
  }
  const storedProfiles = getStoredConnectionProfiles();
  const reconnectModes: ConnectionMode[] = isNativeCapacitor()
    ? ['pro_remote', 'cloud_vps', 'free_remote', 'local_network']
    : ['local_network', 'pro_remote', 'cloud_vps', 'free_remote'];
  for (const mode of reconnectModes) {
    const clean = resolveModeEndpointUrl(mode, storedProfiles);
    if (clean && clean !== currentConfigured && (!isNativeCapacitor() || !isLoopbackServerHost(clean))) {
      if (!candidatesToTry.includes(clean)) candidatesToTry.push(clean);
    }
  }

  for (const candidateUrl of candidatesToTry) {
    const healthRes = await verifyServerHealthAndApi(candidateUrl, {
      expectedServerId: expectedInstallationId,
      timeoutMs: /^https:\/\//i.test(candidateUrl) ? 6500 : 3000,
    });
    if (healthRes.ok) {
      await setConfiguredApiBaseUrlAsync(healthRes.url);
      await syncConnectionConfigFromServer({
        triggerHeartbeat: options.triggerHeartbeat !== false,
        allowLanDiscoveryOnFailure: false,
      }).catch(() => {});
      return {
        ok: true,
        recovered: true,
        switchedUrl: healthRes.url !== currentConfigured,
        activeUrl: healthRes.url,
        companyName: healthRes.companyName,
      };
    }
  }

  // Run full LAN UDP broadcast + mDNS + Wi-Fi subnet discovery
  const discovered = await discoverServerCandidates({
    expectedServerId: expectedInstallationId,
    timeoutMs: 2400,
  });
  const matching = expectedInstallationId
    ? discovered.filter((d) => !d.installationId || d.installationId === expectedInstallationId)
    : discovered;

  for (const srv of matching) {
    const healthRes = await verifyServerHealthAndApi(srv.url, {
      expectedServerId: expectedInstallationId,
      timeoutMs: 2400,
    });
    if (healthRes.ok) {
      if (srv.profiles) saveStoredConnectionProfiles(srv.profiles);
      const merged = mergeFallbackLists(srv.fallbackEndpoints || [], srv.lanUrls || []);
      if (merged.length > 0) saveFallbackEndpoints(merged);
      if (srv.installationId) await setStoredInstallationIdAsync(srv.installationId);
      await setConfiguredApiBaseUrlAsync(srv.url);
      await syncConnectionConfigFromServer({
        triggerHeartbeat: options.triggerHeartbeat !== false,
        allowLanDiscoveryOnFailure: false,
      }).catch(() => {});
      return {
        ok: true,
        recovered: true,
        switchedUrl: srv.url !== currentConfigured,
        activeUrl: srv.url,
        companyName: srv.companyName,
      };
    }
  }

  return {
    ok: false,
    recovered: false,
    switchedUrl: false,
    activeUrl: currentConfigured || undefined,
  };
}
