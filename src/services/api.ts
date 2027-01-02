import {
  DEVICE_ID_STORAGE_KEY,
  getOrCreatePersistentDeviceId,
  getPref,
  hydrateNativePreferences,
  isElectronDesktop,
  isNativeCapacitor,
  removePref,
  setPref,
} from './native';
import type { ConnectionMode, ConnectionProfilesConfig } from '../types';
import { logDiagnostic } from './diagnostics';
import { removeSealedKey, SecureVaultError, sealJson, unsealJson } from './secureVault';
import { tr } from '../i18n/translator';

const TOKENS_KEY = 'awlad_selim_auth_tokens_v3';
const VAULT_TOKENS_KEY = 'auth_tokens_v1';
const SERVER_URL_KEY = 'awlad_selim_server_base_url';
const CONNECTION_PROFILES_KEY = 'awlad_selim_connection_profiles_v1';
const FALLBACK_ENDPOINTS_KEY = 'awlad_selim_fallback_endpoints_v1';
const INSTALLATION_ID_KEY = 'awlad_selim_server_installation_id_v1';

let inMemoryTokens: StoredTokens | null = null;
let tokenHydrated = false;
let lastVaultErrorMessage: string | null = null;

// Synchronous consumers read a cache hydrated from the authoritative SQLite
// preferences store during startup; browser storage is import-only legacy data.
const sqlitePreferenceCache = new Map<string, string>();
const sqlitePreferencesHydratedKeys = new Set<string>();
const sqlitePreferencesPendingKeys = new Set<string>();
let sqlitePreferencesHydration: Promise<void> | null = null;

async function hydrateSqlitePreferenceCache(keys: string[]): Promise<void> {
  for (const key of keys) {
    if (!sqlitePreferencesHydratedKeys.has(key)) sqlitePreferencesPendingKeys.add(key);
  }
  // A caller can enqueue another key at the exact moment a previous drain is
  // finishing. Loop after awaiting the shared drain so no queued key is stranded.
  while (sqlitePreferencesPendingKeys.size > 0) {
    if (!sqlitePreferencesHydration) {
      sqlitePreferencesHydration = (async () => {
        while (sqlitePreferencesPendingKeys.size > 0) {
          const batch = Array.from(sqlitePreferencesPendingKeys);
          for (const key of batch) sqlitePreferencesPendingKeys.delete(key);
          for (let index = 0; index < batch.length; index += 1) {
            const key = batch[index];
            try {
              const value = await getPref(key);
              if (value !== null) sqlitePreferenceCache.set(key, value);
              else sqlitePreferenceCache.delete(key);
              sqlitePreferencesHydratedKeys.add(key);
            } catch (error) {
              for (const pendingKey of batch.slice(index)) sqlitePreferencesPendingKeys.add(pendingKey);
              console.error('[TEJARTY] SQLite preference hydration failed:', key, error);
              throw error;
            }
          }
        }
      })().finally(() => { sqlitePreferencesHydration = null; });
    }
    await sqlitePreferencesHydration;
  }
}
export function shouldPersistTokensInNativeVault(): boolean {
  return isElectronDesktop() || isNativeCapacitor();
}

export function getLastVaultError(): string | null {
  return lastVaultErrorMessage;
}

export interface StoredTokens {
  accessToken: string;
  refreshToken: string;
}

export interface StoredFallbackEndpoint {
  mode: ConnectionMode;
  url: string;
  label: string;
}

type AuthExpiredCallback = (message?: string) => void;
let onAuthExpiredHandler: AuthExpiredCallback | null = null;

export function setAuthExpiredHandler(cb: AuthExpiredCallback | null): void {
  onAuthExpiredHandler = cb;
}

export function triggerAuthExpired(message?: string): void {
  saveStoredTokens(null);
  if (onAuthExpiredHandler) {
    onAuthExpiredHandler(message);
  }
}

export const DEFAULT_DB_UNAVAILABLE_MESSAGE =
  'قاعدة البيانات المركزية (PostgreSQL) غير متاحة مؤقتًا. تم إيقاف العمليات لحماية البيانات ومنع انقسامها.';

export function getDefaultDbUnavailableMessage(): string {
  return tr(
    DEFAULT_DB_UNAVAILABLE_MESSAGE,
    'Central database (PostgreSQL) is temporarily unavailable. Operations are paused to protect data integrity.'
  );
}

export function isDatabaseUnavailableError(err: any): boolean {
  const code = String(err?.code || '');
  return err?.status === 503 || code === 'DATABASE_UNAVAILABLE';
}

type ServerDbStatusCallback = (available: boolean, message?: string) => void;
let onServerDbStatusHandler: ServerDbStatusCallback | null = null;
const serverDbStatusListeners = new Set<ServerDbStatusCallback>();

export function setServerDbStatusHandler(cb: ServerDbStatusCallback | null): void {
  onServerDbStatusHandler = cb;
}

export function subscribeServerDbStatus(cb: ServerDbStatusCallback): () => void {
  serverDbStatusListeners.add(cb);
  return () => {
    serverDbStatusListeners.delete(cb);
  };
}

type ServerReachabilityCallback = (reachable: boolean) => void;
const serverReachabilityListeners = new Set<ServerReachabilityCallback>();

export function subscribeServerReachability(cb: ServerReachabilityCallback): () => void {
  serverReachabilityListeners.add(cb);
  return () => {
    serverReachabilityListeners.delete(cb);
  };
}

function notifyServerReachable(reachable: boolean): void {
  for (const listener of serverReachabilityListeners) {
    try {
      listener(reachable);
    } catch {
      // ignore listener errors
    }
  }
}

function notifyServerDbStatus(available: boolean, message?: string): void {
  if (onServerDbStatusHandler) {
    onServerDbStatusHandler(available, message);
  }
  for (const listener of serverDbStatusListeners) {
    try {
      listener(available, message);
    } catch {
      // ignore listener errors
    }
  }
}

function purgeLegacyPlaintextTokens(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(TOKENS_KEY);
    }
  } catch {
    // ignore
  }
  if (isNativeCapacitor()) {
    removePref(TOKENS_KEY).catch(() => {});
  }
}

async function readLegacyPlaintextTokensRaw(): Promise<string | null> {
  try {
    if (typeof localStorage !== 'undefined') {
      const lsRaw = localStorage.getItem(TOKENS_KEY);
      if (lsRaw) return lsRaw;
    }
  } catch {
    // ignore
  }
  if (isNativeCapacitor()) {
    // A SQLite/preferences read failure is not evidence that the legacy token
    // is absent. Propagate it so initialization can retry without losing session data.
    return await getPref(TOKENS_KEY);
  }
  return null;
}

export async function initSecureTokenCache(): Promise<void> {
  if (tokenHydrated && inMemoryTokens) return;
  lastVaultErrorMessage = null;

  // On plain Web browsers, session tokens are governed by HttpOnly cookies + in-memory Bearer,
  // never persisted in IndexedDB, localStorage, or Capacitor Preferences.
  if (!shouldPersistTokensInNativeVault()) {
    purgeLegacyPlaintextTokens();
    await removeSealedKey(VAULT_TOKENS_KEY).catch(() => {});
    tokenHydrated = true;
    return;
  }

  let safeToPurgeLegacy = false;
  let vaultReadCompleted = false;
  try {
    const sealed = await unsealJson<StoredTokens>(VAULT_TOKENS_KEY);
    vaultReadCompleted = true;
    if (sealed?.accessToken && sealed?.refreshToken && !inMemoryTokens) {
      inMemoryTokens = {
        accessToken: String(sealed.accessToken),
        refreshToken: String(sealed.refreshToken),
      };
      safeToPurgeLegacy = true;
    } else if (!inMemoryTokens) {
      const legacyRaw = await readLegacyPlaintextTokensRaw();
      if (legacyRaw) {
        let parsed: any = null;
        try {
          parsed = JSON.parse(legacyRaw);
        } catch {
          // Keep malformed legacy token data for manual recovery; it was not
          // successfully migrated or verified in the secure vault.
          parsed = null;
        }
        if (parsed?.accessToken && parsed?.refreshToken) {
          const migrated: StoredTokens = {
            accessToken: String(parsed.accessToken),
            refreshToken: String(parsed.refreshToken),
          };
          await sealJson(VAULT_TOKENS_KEY, migrated);
          const verified = await unsealJson<StoredTokens>(VAULT_TOKENS_KEY);
          if (
            verified?.accessToken === migrated.accessToken &&
            verified?.refreshToken === migrated.refreshToken
          ) {
            inMemoryTokens = migrated;
            safeToPurgeLegacy = true;
          } else {
            throw new SecureVaultError(tr('تعذر التحقق من حفظ رموز الدخول بعد ترحيلها إلى المخزن الآمن.', 'Failed to verify login tokens after migrating to the secure vault.'));
          }
        }
      }
    }
  } catch (err: any) {
    const fallbackMsg = err?.message ? tr(err.message) : tr('تعذر الوصول إلى المخزن الآمن لاستعادة الجلسة أو ترحيلها.', 'Failed to access the secure vault to restore or migrate the session.');
    lastVaultErrorMessage = fallbackMsg;
    logDiagnostic({
      category: 'auth',
      severity: 'error',
      source: 'api.initSecureTokenCache',
      message: fallbackMsg,
    });
  } finally {
    // Do not memoize a transient vault/SQLite failure as a completed hydration.
    // The next startup/auth call must be able to retry the secure read.
    tokenHydrated = vaultReadCompleted;
    if (safeToPurgeLegacy) {
      purgeLegacyPlaintextTokens();
    }
  }
}

export async function hydrateServerUrlFromNative(): Promise<void> {
  const preferenceKeys = [
    SERVER_URL_KEY,
    CONNECTION_PROFILES_KEY,
    FALLBACK_ENDPOINTS_KEY,
    DEVICE_ID_STORAGE_KEY,
    INSTALLATION_ID_KEY,
  ];
  await hydrateNativePreferences(preferenceKeys);
  await hydrateSqlitePreferenceCache(preferenceKeys);
  if (isElectronDesktop() && typeof window !== 'undefined') {
    try {
      const desktopInfo = await window.awladDesktop?.getDesktopInfo?.();
      if (desktopInfo?.offlineMode) {
        sqlitePreferenceCache.set('awlad_selim_force_offline_mode', '1');
        const identity = String(desktopInfo.offlineServerIdentity || '').trim();
        if (identity) sqlitePreferenceCache.set('awlad_selim_offline_server_identity', identity);
      } else {
        sqlitePreferenceCache.delete('awlad_selim_force_offline_mode');
        sqlitePreferenceCache.delete('awlad_selim_offline_server_identity');
        if (desktopInfo?.remoteClient && desktopInfo?.remoteServerUrl) {
          sqlitePreferenceCache.set('awlad_selim_packaged_remote_client_url', String(desktopInfo.remoteServerUrl));
          sqlitePreferenceCache.set(SERVER_URL_KEY, String(desktopInfo.remoteServerUrl));
        }
      }
    } catch (error) {
      console.error('[TEJARTY] Desktop launch configuration unavailable:', error);
    }
  }
  await initSecureTokenCache();
  getOrCreatePersistentDeviceId();
}

export function getFallbackEndpoints(): StoredFallbackEndpoint[] {
  try {
    const raw = sqlitePreferenceCache.get(FALLBACK_ENDPOINTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

export async function saveFallbackEndpointsAsync(list: StoredFallbackEndpoint[]): Promise<void> {
  const value = JSON.stringify(list || []);
  await setPref(FALLBACK_ENDPOINTS_KEY, value);
  sqlitePreferenceCache.set(FALLBACK_ENDPOINTS_KEY, value);
}

export function saveFallbackEndpoints(list: StoredFallbackEndpoint[]): void {
  saveFallbackEndpointsAsync(list).catch(() => {});
}

function isPrivateOrLoopbackIpv4(host: string): boolean {
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const [a, b, c, d] = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
  if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  if (a === 10 || a === 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

function extractCleanHostForTransport(hostOrUrl: string): string {
  const raw = String(hostOrUrl || '').trim();
  if (!raw) return '';
  try {
    const parsed = /^https?:\/\//i.test(raw) ? new URL(raw) : new URL(`http://${raw}`);
    let host = parsed.hostname.trim().toLowerCase();
    if (host.startsWith('[') && host.endsWith(']')) {
      host = host.slice(1, -1);
    }
    return host;
  } catch {
    const withoutScheme = raw.replace(/^https?:\/\//i, '').split('/')[0].trim();
    if (withoutScheme.startsWith('[')) {
      const endBracket = withoutScheme.indexOf(']');
      if (endBracket > 1) return withoutScheme.slice(1, endBracket).toLowerCase();
    }
    return withoutScheme.split(':')[0].trim().toLowerCase();
  }
}

export function isLoopbackServerHost(hostOrUrl: string): boolean {
  const cleanHost = extractCleanHostForTransport(hostOrUrl);
  return cleanHost === 'localhost' || cleanHost === '127.0.0.1' || cleanHost === '::1';
}

export function isLocalOrIpHost(hostOrUrl: string): boolean {
  const cleanHost = extractCleanHostForTransport(hostOrUrl);
  if (!cleanHost) return true;
  if (
    cleanHost === 'localhost' ||
    cleanHost === '127.0.0.1' ||
    cleanHost === '::1' ||
    cleanHost === '10.0.2.2' ||
    cleanHost === 'tejarty-store-server' ||
    cleanHost === 'awlad-selim-server'
  ) {
    return true;
  }
  if (cleanHost.endsWith('.local')) return true;
  if (/^f[cd][0-9a-f]{2}:[0-9a-f:]+$/i.test(cleanHost) || /^fe80:(?:[0-9a-f:]+)?(?:%[a-z0-9_.-]+)?$/i.test(cleanHost)) {
    return true;
  }
  if (isPrivateOrLoopbackIpv4(cleanHost)) return true;
  return false;
}

function assertSafeHttpTransport(baseUrl: string): void {
  if (!baseUrl) return;
  if (/^http:\/\//i.test(baseUrl) && !isLocalOrIpHost(baseUrl)) {
    const profiles = getStoredConnectionProfiles();
    if (isNativeCapacitor() || profiles.enforceHttpsForRemote !== false) {
      throw new ApiError(
        400,
        tr('يُمنع الاتصال غير المشفر (HTTP) خارج الشبكة المحلية. يرجى استخدام رابط HTTPS آمن.', 'Unencrypted HTTP connections are not allowed outside the local network. Please use a secure HTTPS URL.'),
        'HTTPS_REQUIRED_FOR_REMOTE'
      );
    }
  }
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = (raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return isLocalOrIpHost(trimmed) ? `http://${trimmed}` : `https://${trimmed}`;
}

export function getDefaultConnectionProfiles(): ConnectionProfilesConfig {
  // One shared first-run endpoint for Web, Windows (Electron), and Android (Capacitor).
  // Existing saved connection profiles are intentionally left untouched; offline cache
  // remains available when this central endpoint cannot be reached.
  return {
    activeMode: 'cloud_vps',
    localNetwork: {
      ip: '192.168.1.100',
      port: 3000,
      hostname: 'tejarty-store-server',
    },
    freeRemote: {
      tunnelUrl: '',
    },
    proRemote: {
      domainUrl: '',
    },
    cloudVps: {
      vpsUrl: 'https://tejarty-store.dockhosting.cloud',
      notes: 'Primary shared TEJARTY STORE server',
    },
    enforceHttpsForRemote: true,
  };
}

export function getStoredConnectionProfiles(): ConnectionProfilesConfig {
  const defaults = getDefaultConnectionProfiles();
  try {
    const raw = sqlitePreferenceCache.get(CONNECTION_PROFILES_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaults;
    return {
      ...defaults,
      ...parsed,
      localNetwork: {
        ...defaults.localNetwork,
        ...(parsed.localNetwork || {}),
        port: Number(parsed.localNetwork?.port || 3000) || 3000,
      },
      freeRemote: {
        ...defaults.freeRemote,
        ...(parsed.freeRemote || {}),
      },
      proRemote: {
        ...defaults.proRemote,
        ...(parsed.proRemote || {}),
      },
      cloudVps: {
        ...defaults.cloudVps,
        ...(parsed.cloudVps || {}),
      },
      enforceHttpsForRemote: parsed.enforceHttpsForRemote !== false,
    };
  } catch {
    return defaults;
  }
}

export async function saveStoredConnectionProfilesAsync(config: ConnectionProfilesConfig): Promise<void> {
  const value = JSON.stringify(config);
  await setPref(CONNECTION_PROFILES_KEY, value);
  sqlitePreferenceCache.set(CONNECTION_PROFILES_KEY, value);
}

export function saveStoredConnectionProfiles(config: ConnectionProfilesConfig): void {
  saveStoredConnectionProfilesAsync(config).catch(() => {});
}

export function resolveModeEndpointUrl(
  mode: ConnectionMode,
  profiles: ConnectionProfilesConfig
): string {
  if (mode === 'local_network') {
    const rawIp = (profiles.localNetwork?.ip || '').trim();
    if (!rawIp) return '';
    if (/^https?:\/\//i.test(rawIp)) {
      return normalizeServerUrl(rawIp);
    }
    const cleanHost = rawIp.split('/')[0].split(':')[0];
    const port = Number(profiles.localNetwork?.port || 3000) || 3000;
    return `http://${cleanHost}:${port}`;
  }
  if (mode === 'free_remote') {
    return normalizeServerUrl(profiles.freeRemote?.tunnelUrl || '');
  }
  if (mode === 'pro_remote') {
    return normalizeServerUrl(profiles.proRemote?.domainUrl || '');
  }
  if (mode === 'cloud_vps') {
    return normalizeServerUrl(profiles.cloudVps?.vpsUrl || '');
  }
  return '';
}

function isInvalidPartialIpv4(hostname: string): boolean {
  if (!/^[\d.]+$/.test(hostname)) return false;
  const parts = hostname.split('.');
  if (parts.length !== 4) return true;
  return parts.some((part) => {
    if (!/^\d{1,3}$/.test(part)) return true;
    const num = Number(part);
    return !Number.isInteger(num) || num < 0 || num > 255;
  });
}

export function validateConnectionUrl(
  mode: ConnectionMode,
  rawUrl: string,
  enforceHttpsForRemote = true
): { valid: boolean; normalizedUrl: string; error?: string } {
  const trimmedRaw = String(rawUrl || '').trim();
  if (!trimmedRaw) {
    return {
      valid: false,
      normalizedUrl: '',
      error: tr('يرجى إدخال عنوان السيرفر أولاً.', 'Please enter the server address first.'),
    };
  }
  if (/\s/.test(trimmedRaw)) {
    return {
      valid: false,
      normalizedUrl: '',
      error: tr('عنوان السيرفر يحتوي على مسافات غير صالحة.', 'Server address contains invalid whitespace.'),
    };
  }
  const normalizedUrl = normalizeServerUrl(trimmedRaw);
  if (!normalizedUrl) {
    return {
      valid: false,
      normalizedUrl: '',
      error: tr('يرجى إدخال عنوان السيرفر أولاً.', 'Please enter the server address first.'),
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(normalizedUrl);
  } catch {
    return {
      valid: false,
      normalizedUrl,
      error: tr('صيغة عنوان السيرفر غير صالحة. تأكد من كتابة الرابط بشكل صحيح.', 'Invalid server address format. Make sure the URL is typed correctly.'),
    };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      valid: false,
      normalizedUrl,
      error: tr('يجب أن يبدأ عنوان السيرفر ببروتوكول http:// أو https:// فقط.', 'Server address must start with http:// or https:// only.'),
    };
  }
  const rawHostCandidate = normalizedUrl
    .replace(/^https?:\/\//i, '')
    .split('/')[0]
    .split(':')[0]
    .trim();
  if (!parsed.hostname || isInvalidPartialIpv4(rawHostCandidate) || isInvalidPartialIpv4(parsed.hostname)) {
    return {
      valid: false,
      normalizedUrl,
      error: tr('عنوان المضيف أو الـ IP غير مكتمل أو غير صالح.', 'Hostname or IP address is incomplete or invalid.'),
    };
  }
  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return {
        valid: false,
        normalizedUrl,
        error: tr('رقم المنفذ (Port) يجب أن يكون بين 1 و 65535.', 'Port number must be between 1 and 65535.'),
      };
    }
  }
  if (isNativeCapacitor() && isLoopbackServerHost(parsed.hostname)) {
    return {
      valid: false,
      normalizedUrl,
      error: tr(
        'عنوان localhost أو 127.0.0.1 يشير إلى الهاتف نفسه. أدخل عنوان IP اللابتوب على شبكة Wi-Fi (مثل 192.168.1.100:3000) أو 10.0.2.2 لمحاكي أندرويد.',
        'localhost or 127.0.0.1 points to the phone itself. Enter the laptop IP on the Wi-Fi network (e.g. 192.168.1.100:3000) or 10.0.2.2 for Android emulator.'
      ),
    };
  }
  if (mode !== 'local_network') {
    if (enforceHttpsForRemote && parsed.protocol !== 'https:') {
      return {
        valid: false,
        normalizedUrl,
        error: tr('الاتصالات الخارجية تتطلب بروتوكول HTTPS المشفر لحماية البيانات والتوكنات.', 'Remote connections require encrypted HTTPS protocol to protect data and tokens.'),
      };
    }
    const hostLower = parsed.hostname.toLowerCase();
    if (
      hostLower === 'localhost' ||
      hostLower === '127.0.0.1' ||
      hostLower === '10.0.2.2' ||
      !hostLower.includes('.') ||
      hostLower.startsWith('.') ||
      hostLower.endsWith('.') ||
      hostLower.includes('..')
    ) {
      return {
        valid: false,
        normalizedUrl,
        error: tr('يجب إدخال دومين أو عنوان خارجي صالح لوضع الاتصال البعيد.', 'Please enter a valid domain or external address for remote connection mode.'),
      };
    }
  }
  return {
    valid: true,
    normalizedUrl: parsed.origin + (parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : ''),
  };
}

export function resolvePairingEndpointForMode(options: {
  selectedMode: 'auto' | ConnectionMode;
  activeMode: ConnectionMode;
  profiles?: ConnectionProfilesConfig;
  activeEndpoint?: string;
  tunnelStatus?: { status?: string; tunnelUrl?: string } | null;
  detectedLanUrls?: string[];
}): { effectiveMode: ConnectionMode; endpointUrl: string } {
  const enforceHttps = options.profiles?.enforceHttpsForRemote !== false;
  const detectedLanList = Array.isArray(options.detectedLanUrls)
    ? options.detectedLanUrls.map((u) => normalizeServerUrl(u)).filter((u) => Boolean(u) && !isLoopbackServerHost(u))
    : [];
  const primaryLanFallback = detectedLanList[0] || '';
  const isTunnelOffline =
    Boolean(options.tunnelStatus) && options.tunnelStatus?.status !== 'online';

  const pickBestLanUrl = (candidate: string): string => {
    const clean = normalizeServerUrl(candidate);
    if (!clean) return primaryLanFallback;
    if (isLoopbackServerHost(clean) && primaryLanFallback) {
      return primaryLanFallback;
    }
    if (
      primaryLanFallback &&
      /^http:\/\/192\.168\.1\.100(?::\d+)?$/i.test(clean) &&
      !detectedLanList.includes(clean)
    ) {
      return primaryLanFallback;
    }
    return clean;
  };

  if (options.selectedMode !== 'auto') {
    const effectiveMode: ConnectionMode = options.selectedMode;
    const rawProfileUrl = options.profiles
      ? resolveModeEndpointUrl(effectiveMode, options.profiles)
      : '';
    const endpointUrl =
      effectiveMode === 'local_network'
        ? pickBestLanUrl(rawProfileUrl)
        : normalizeServerUrl(rawProfileUrl);
    return {
      effectiveMode,
      endpointUrl,
    };
  }

  // Auto mode: prefer activeMode's configured URL (skipping offline free_remote tunnels
  // and replacing stale/loopback LAN URLs with live detected LAN NICs).
  const preferredMode: ConnectionMode =
    options.activeMode === 'free_remote' && isTunnelOffline
      ? 'local_network'
      : options.activeMode;

  const rawActiveProfileUrl = options.profiles
    ? resolveModeEndpointUrl(preferredMode, options.profiles)
    : '';
  const activeProfileUrl =
    preferredMode === 'local_network'
      ? pickBestLanUrl(rawActiveProfileUrl)
      : rawActiveProfileUrl;
  const rawActiveFallback = normalizeServerUrl(options.activeEndpoint || '');
  const activeFallbackUrl =
    rawActiveFallback && (!isLoopbackServerHost(rawActiveFallback) || !primaryLanFallback)
      ? rawActiveFallback
      : primaryLanFallback;

  if (activeProfileUrl && !(preferredMode === 'free_remote' && isTunnelOffline)) {
    const check = validateConnectionUrl(preferredMode, activeProfileUrl, enforceHttps);
    if (check.valid && (preferredMode !== 'local_network' || !isLoopbackServerHost(check.normalizedUrl) || !primaryLanFallback)) {
      return { effectiveMode: preferredMode, endpointUrl: check.normalizedUrl };
    }
  }
  if (activeFallbackUrl && !(preferredMode === 'free_remote' && isTunnelOffline)) {
    const check = validateConnectionUrl(preferredMode, activeFallbackUrl, enforceHttps);
    if (check.valid) {
      return { effectiveMode: preferredMode, endpointUrl: check.normalizedUrl };
    }
  }

  if (options.profiles) {
    const priorityOrder: ConnectionMode[] = ['pro_remote', 'cloud_vps', 'free_remote', 'local_network'];
    for (const candidateMode of priorityOrder) {
      if (candidateMode === 'free_remote' && isTunnelOffline) continue;
      const rawCandidate = resolveModeEndpointUrl(candidateMode, options.profiles);
      const candidateUrl =
        candidateMode === 'local_network' ? pickBestLanUrl(rawCandidate) : rawCandidate;
      if (!candidateUrl) continue;
      const check = validateConnectionUrl(candidateMode, candidateUrl, enforceHttps);
      if (check.valid) {
        return { effectiveMode: candidateMode, endpointUrl: check.normalizedUrl };
      }
    }
  }

  if (activeFallbackUrl) {
    const inferredMode = detectModeFromUrl(activeFallbackUrl, options.profiles);
    if (!(inferredMode === 'free_remote' && isTunnelOffline)) {
      const check = validateConnectionUrl(inferredMode, activeFallbackUrl, enforceHttps);
      if (check.valid) {
        return { effectiveMode: inferredMode, endpointUrl: check.normalizedUrl };
      }
    }
  }

  if (primaryLanFallback) {
    return {
      effectiveMode: 'local_network',
      endpointUrl: primaryLanFallback,
    };
  }

  return {
    effectiveMode: preferredMode,
    endpointUrl: activeProfileUrl || activeFallbackUrl || '',
  };
}

export function getConnectionModeLabel(mode?: string): string {
  switch (mode) {
    case 'local_network':
    case 'lan':
      return tr('الشبكة المحلية (Local Network)', 'Local Network');
    case 'free_remote':
      return tr('الاتصال الخارجي المجاني (Quick Tunnel)', 'Free Remote (Quick Tunnel)');
    case 'pro_remote':
    case 'reverse_proxy':
    case 'vpn':
      return tr('الاتصال الاحترافي (Named Tunnel + HTTPS)', 'Pro Remote (Named Tunnel + HTTPS)');
    case 'cloud_vps':
      return tr('السيرفر السحابي الدائم (Cloud VPS)', 'Cloud VPS Server');
    case 'offline_local':
      return tr('وضع عدم الاتصال (Offline Cache)', 'Offline Cache Mode');
    default:
      return tr('الشبكة المحلية (Local Network)', 'Local Network');
  }
}

export function detectModeFromUrl(
  url: string,
  profiles?: ConnectionProfilesConfig
): ConnectionMode {
  const normalized = normalizeServerUrl(url);
  if (!normalized) return profiles?.activeMode || 'local_network';
  if (profiles) {
    if (normalizeServerUrl(profiles.cloudVps?.vpsUrl || '') === normalized) return 'cloud_vps';
    if (normalizeServerUrl(profiles.proRemote?.domainUrl || '') === normalized) return 'pro_remote';
    if (normalizeServerUrl(profiles.freeRemote?.tunnelUrl || '') === normalized) return 'free_remote';
    if (resolveModeEndpointUrl('local_network', profiles) === normalized) return 'local_network';
  }
  if (/trycloudflare\.com/i.test(normalized)) return 'free_remote';
  if (isLocalOrIpHost(normalized)) return 'local_network';
  return 'pro_remote';
}

export function getStoredTokens(): StoredTokens | null {
  if (inMemoryTokens?.accessToken && inMemoryTokens?.refreshToken) {
    return inMemoryTokens;
  }
  return null;
}

export async function saveStoredTokensAsync(tokens: StoredTokens | null): Promise<void> {
  tokenHydrated = true;
  const nextTokens = tokens?.accessToken && tokens?.refreshToken
    ? { accessToken: String(tokens.accessToken), refreshToken: String(tokens.refreshToken) }
    : null;
  if (!nextTokens) {
    inMemoryTokens = null;
    lastVaultErrorMessage = null;
    purgeLegacyPlaintextTokens();
    await removeSealedKey(VAULT_TOKENS_KEY).catch(() => {});
    return;
  }

  if (!shouldPersistTokensInNativeVault()) {
    inMemoryTokens = nextTokens;
    purgeLegacyPlaintextTokens();
    await removeSealedKey(VAULT_TOKENS_KEY).catch(() => {});
    return;
  }

  try {
    await sealJson(VAULT_TOKENS_KEY, nextTokens);
    const verified = await unsealJson<StoredTokens>(VAULT_TOKENS_KEY);
    if (
      !verified ||
      verified.accessToken !== nextTokens.accessToken ||
      verified.refreshToken !== nextTokens.refreshToken
    ) {
      throw new SecureVaultError(tr('فشل التحقق من حفظ رموز الجلسة داخل المخزن الآمن.', 'Failed to verify session tokens inside the secure vault.'));
    }
    inMemoryTokens = nextTokens;
    lastVaultErrorMessage = null;
    purgeLegacyPlaintextTokens();
  } catch (err: any) {
    lastVaultErrorMessage = err?.message ? tr(err.message) : tr('فشل تخزين بيانات الجلسة في المخزن الآمن الأصلي.', 'Failed to store session data in the native secure vault.');
    throw err;
  }
}

export function saveStoredTokens(tokens: StoredTokens | null): void {
  tokenHydrated = true;
  inMemoryTokens = tokens?.accessToken && tokens?.refreshToken
    ? { accessToken: String(tokens.accessToken), refreshToken: String(tokens.refreshToken) }
    : null;
  saveStoredTokensAsync(inMemoryTokens).catch(() => {});
}

export function getConfiguredApiBaseUrl(): string {
  // In packaged Windows offline fallback, keep API traffic on the local shell
  // (whose /api requests intentionally fail into SQLite/outbox handling).
  try {
    if (sqlitePreferenceCache.get('awlad_selim_force_offline_mode') === '1') return '';
  } catch {
    // ignore storage access errors
  }
  // Packaged Windows cloud clients receive this trusted endpoint from Electron's
  // main process. It must outrank stale LAN URLs retained from older installations.
  try {
    if (isElectronDesktop()) {
      const packagedRemote = sqlitePreferenceCache.get('awlad_selim_packaged_remote_client_url')?.trim() || '';
      if (packagedRemote) {
        const normalizedPackagedRemote = normalizeServerUrl(packagedRemote);
        if (/^https:\/\//i.test(normalizedPackagedRemote) && !isLocalOrIpHost(normalizedPackagedRemote)) {
          return normalizedPackagedRemote;
        }
      }
    }
  } catch {
    // Continue with normal endpoint resolution when storage is unavailable.
  }

  const nativeCap = isNativeCapacitor();
  const envBase = (import.meta as any).env?.VITE_API_BASE_URL;
  const normalizedEnv =
    typeof envBase === 'string' && envBase.trim()
      ? normalizeServerUrl(envBase)
      : '';

  let normalizedCustom = '';
  try {
    const custom = sqlitePreferenceCache.get(SERVER_URL_KEY)?.trim() || '';
    if (custom) normalizedCustom = normalizeServerUrl(custom);
  } catch {
    // ignore
  }

  // A native build deployed for the cloud must not keep using a previously paired
  // private LAN address (for example 172.16/12 or 192.168/16). That address only
  // works on the original Wi-Fi and masks the public HTTPS API baked into the build.
  // Keep explicitly configured public endpoints, but prefer the deployment endpoint
  // over stale private/loopback values on Android.
  if (
    nativeCap &&
    normalizedEnv &&
    /^https:\/\//i.test(normalizedEnv) &&
    !isLocalOrIpHost(normalizedEnv) &&
    normalizedCustom &&
    isLocalOrIpHost(normalizedCustom)
  ) {
    return normalizedEnv;
  }

  if (normalizedCustom && (!nativeCap || !isLoopbackServerHost(normalizedCustom))) {
    return normalizedCustom;
  }

  if (normalizedEnv && (!nativeCap || !isLoopbackServerHost(normalizedEnv))) {
    return normalizedEnv;
  }

  // Inside native Capacitor shell there is no same-origin Express backend on capacitor://localhost
  if (nativeCap) {
    return '';
  }
  // Same-origin by default on web / Electron
  return '';
}

export function hasConfiguredServerUrl(): boolean {
  if (!isNativeCapacitor()) return true;
  return Boolean(getConfiguredApiBaseUrl());
}

export function resolveAuthenticatedApiUrl(rawPath: string): string {
  const clean = String(rawPath || '').trim();
  if (!clean) return '';
  if (/^(?:data:|blob:)/i.test(clean)) return clean;

  const base = getConfiguredApiBaseUrl().replace(/\/+$/, '');
  let fullUrl = clean;
  if (!/^https?:\/\//i.test(clean)) {
    if (isNativeCapacitor() && !base) return '';
    fullUrl = base ? (clean.startsWith('/') ? `${base}${clean}` : `${base}/${clean}`) : clean;
  }

  const token = getStoredTokens()?.accessToken;
  if (token && !/[?&](?:token|access_token)=/i.test(fullUrl)) {
    const sep = fullUrl.includes('?') ? '&' : '?';
    fullUrl = `${fullUrl}${sep}token=${encodeURIComponent(token)}`;
  }
  return fullUrl;
}

export async function setConfiguredApiBaseUrlAsync(url: string): Promise<void> {
  const clean = normalizeServerUrl(url);
  // Keep synchronous API consumers in step with the persisted preference.
  // In particular, a reconnect immediately after changing the server URL must
  // not issue requests against a stale/empty endpoint while SQLite is writing.
  if (!clean) {
    sqlitePreferenceCache.delete(SERVER_URL_KEY);
    await removePref(SERVER_URL_KEY);
  } else {
    sqlitePreferenceCache.set(SERVER_URL_KEY, clean);
    await setPref(SERVER_URL_KEY, clean);
  }
}

export function setConfiguredApiBaseUrl(url: string): void {
  const clean = normalizeServerUrl(url);
  if (!clean) sqlitePreferenceCache.delete(SERVER_URL_KEY);
  else sqlitePreferenceCache.set(SERVER_URL_KEY, clean);
  setConfiguredApiBaseUrlAsync(clean).catch(() => {});
}

export function getStoredInstallationId(): string {
  return (sqlitePreferenceCache.get(INSTALLATION_ID_KEY) || '').trim();
}

export function getOfflineServerIdentity(): string {
  return (sqlitePreferenceCache.get('awlad_selim_offline_server_identity') || '').trim();
}

export async function setStoredInstallationIdAsync(installationId: string): Promise<void> {
  const clean = String(installationId || '').trim();
  try {
    if (!clean) {
      await removePref(INSTALLATION_ID_KEY);
      sqlitePreferenceCache.delete(INSTALLATION_ID_KEY);
    } else {
      await setPref(INSTALLATION_ID_KEY, clean);
      sqlitePreferenceCache.set(INSTALLATION_ID_KEY, clean);
    }
  } catch {
    // ignore storage errors
  }
}

export function setStoredInstallationId(installationId: string): void {
  setStoredInstallationIdAsync(installationId).catch(() => {});
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      const err = new Error('Request timeout');
      err.name = 'AbortError';
      reject(err);
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      fetch(url, { ...init, signal: controller.signal }),
      timeoutPromise,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function testServerHealth(baseUrl: string): Promise<{
  ok: boolean;
  latencyMs: number;
  mode?: string;
  version?: string;
  lanUrls?: string[];
  protocol?: string;
  httpsActive?: boolean;
  connectionModesSupported?: string[];
  error?: string;
}> {
  const clean = normalizeServerUrl(baseUrl);
  const effectiveBase = clean || (!isNativeCapacitor() ? '' : '');
  if (isNativeCapacitor() && !clean) {
    return {
      ok: false,
      latencyMs: 0,
      error: tr('يرجى إدخال عنوان السيرفر المركزي أولاً (مثل http://192.168.1.100:3000 أو رابط HTTPS).', 'Please enter the central server URL first (e.g. http://192.168.1.100:3000 or HTTPS URL).'),
    };
  }
  try {
    assertSafeHttpTransport(effectiveBase);
  } catch (err: any) {
    return {
      ok: false,
      latencyMs: 0,
      error: err?.message ? tr(err.message) : tr('الاتصالات الخارجية تتطلب HTTPS.', 'Remote connections require HTTPS.'),
    };
  }

  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  try {
    const res = await fetchWithTimeout(`${effectiveBase}/api/health`, { method: 'GET' }, 7000);
    const latencyMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.ok === false) {
      return {
        ok: false,
        latencyMs,
        mode: data?.mode,
        error: data?.error
          ? tr(data.error)
          : data?.postgres?.message
          ? tr(data.postgres.message)
          : tr(`السيرفر استجاب برمز خطأ (${res.status})`, `Server responded with error code (${res.status})`),
      };
    }
    return {
      ok: true,
      latencyMs,
      mode: data?.mode || 'central-server',
      version: data?.version,
      lanUrls: Array.isArray(data?.lanUrls) ? data.lanUrls : [],
      protocol: data?.protocol,
      httpsActive: Boolean(data?.httpsActive || /^https:\/\//i.test(effectiveBase)),
      connectionModesSupported: Array.isArray(data?.connectionModesSupported)
        ? data.connectionModesSupported
        : undefined,
    };
  } catch (err: any) {
    const latencyMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt);
    return {
      ok: false,
      latencyMs,
      error:
        err?.name === 'AbortError'
          ? tr('انتهت مهلة الاتصال بالسيرفر (7 ثوانٍ) — تأكد من عنوان السيرفر وتشغيل النفق أو الشبكة.', 'Server connection timed out (7s) — verify server address and tunnel/network status.')
          : tr('تعذر الوصول إلى السيرفر المركزي. تأكد من تشغيل البرنامج على اللابتوب ومن رابط الاتصال.', 'Could not reach the central server. Ensure the desktop app is running and verify the connection URL.'),
    };
  }
}

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;
  errorRef?: string;
  constructor(status: number, message: string, code = 'API_ERROR', details?: unknown, errorRef?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.errorRef = errorRef;
  }
}

interface RefreshAttemptResult {
  tokens: StoredTokens | null;
  dbUnavailableError?: ApiError;
  networkError?: ApiError;
  transientError?: ApiError;
  authErrorMessage?: string;
}

let refreshPromise: Promise<RefreshAttemptResult> | null = null;

async function refreshAccessToken(allowCookieRefresh = false): Promise<RefreshAttemptResult> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    const current = getStoredTokens();
    const useCookieFlow = !current?.refreshToken && allowCookieRefresh && !shouldPersistTokensInNativeVault();
    if (!current?.refreshToken && !useCookieFlow) return { tokens: null };
    try {
      const base = getConfiguredApiBaseUrl();
      if (isNativeCapacitor() && !base) return { tokens: null };
      const res = await fetch(`${base}/api/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Id': getOrCreatePersistentDeviceId(),
          'X-Requested-With': 'tejarty-store-spa',
        },
        body: JSON.stringify(current?.refreshToken ? { refreshToken: current.refreshToken } : {}),
      });
      const data = await res.json().catch(() => null);
      if (res.status === 503 || data?.code === 'DATABASE_UNAVAILABLE') {
        const message = data?.error ? tr(data.error) : getDefaultDbUnavailableMessage();
        notifyServerDbStatus(false, message);
        logDiagnostic({
          category: 'network_error',
          severity: 'error',
          source: 'api.refreshAccessToken',
          message,
          details: { status: 503, code: 'DATABASE_UNAVAILABLE' },
        });
        return {
          tokens: null,
          dbUnavailableError: new ApiError(503, message, 'DATABASE_UNAVAILABLE', data?.details),
        };
      }
      if (!res.ok) {
        if (res.status >= 500) {
          const transientMsg = data?.error
            ? tr(data.error)
            : tr(`خطأ مؤقت في الخادم (${res.status})`, `Temporary server error (${res.status})`);
          logDiagnostic({
            category: 'network_error',
            severity: 'error',
            source: 'api.refreshAccessToken',
            message: transientMsg,
            details: { status: res.status, code: data?.code },
          });
          return {
            tokens: null,
            transientError: new ApiError(
              res.status,
              transientMsg,
              data?.code || `HTTP_${res.status}`,
              data?.details
            ),
          };
        }
        saveStoredTokens(null);
        const authErrMsg = data?.error ? tr(data.error) : tr('تعذر تجديد جلسة المصادقة', 'Could not refresh authentication session');
        logDiagnostic({
          category: 'auth',
          severity: 'warning',
          source: 'api.refreshAccessToken',
          message: authErrMsg,
          details: { status: res.status, code: data?.code },
        });
        return { tokens: null, authErrorMessage: data?.error ? tr(data.error) : undefined };
      }
      if (data?.ok && data.accessToken && data.refreshToken) {
        const nextTokens = { accessToken: data.accessToken, refreshToken: data.refreshToken };
        await saveStoredTokensAsync(nextTokens).catch(() => {});
        return { tokens: nextTokens };
      }
      saveStoredTokens(null);
      return { tokens: null };
    } catch {
      return {
        tokens: null,
        networkError: new ApiError(0, tr('تعذر الاتصال بالسيرفر، تحقق من الشبكة أو تشغيل الخادم', 'Unable to connect to the server. Check network or ensure the server is running.'), 'NETWORK_ERROR'),
      };
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

export async function apiRequest<T = any>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    idempotencyKey?: string;
    skipAuth?: boolean;
    timeoutMs?: number;
    keepalive?: boolean;
    signal?: AbortSignal;
  } = {}
): Promise<T> {
  const method = options.method || 'GET';
  const base = getConfiguredApiBaseUrl();

  if (isNativeCapacitor() && !base) {
    const err = new ApiError(
      0,
      tr('لم يتم تحديد عنوان السيرفر المركزي (لابتوب المحل) بعد. يرجى ضبط عنوان السيرفر أولاً أو مسح رمز QR.', 'Central server URL is not configured yet. Please configure the server URL first or scan the QR code.'),
      'SERVER_URL_NOT_CONFIGURED'
    );
    logDiagnostic({
      category: 'network_error',
      severity: 'warning',
      source: `api.${method}`,
      message: err.message,
      details: { path, code: err.code },
    });
    throw err;
  }
  assertSafeHttpTransport(base);

  const url = `${base}${path.startsWith('/') ? path : `/${path}`}`;

  const buildHeaders = (accessToken?: string): Record<string, string> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Device-Id': getOrCreatePersistentDeviceId(),
      'X-Requested-With': 'tejarty-store-spa',
    };
    if (accessToken && !options.skipAuth) {
      headers['Authorization'] = `Bearer ${accessToken}`;
    }
    if (options.idempotencyKey) {
      headers['Idempotency-Key'] = options.idempotencyKey;
    }
    return headers;
  };

  const executeFetch = async (token?: string) => {
    try {
      const fetchOpts: RequestInit = {
        method,
        credentials: 'include',
        headers: buildHeaders(token),
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        ...(options.keepalive ? { keepalive: true } : {}),
      };
      if (options.signal) {
        return await fetch(url, { ...fetchOpts, signal: options.signal });
      }
      return await fetchWithTimeout(url, fetchOpts, options.timeoutMs || 20000);
    } catch (err: any) {
      if (options.signal?.aborted && err?.name === 'AbortError') {
        throw err;
      }
      notifyServerReachable(false);
      if (err?.name === 'AbortError') {
        const timeoutMsg = tr('انتهت مهلة الاتصال بالسيرفر، يرجى المحاولة مرة أخرى', 'Server connection timed out, please try again');
        logDiagnostic({
          category: 'network_error',
          severity: 'error',
          source: `api.${method}`,
          message: timeoutMsg,
          details: { path, code: 'TIMEOUT', timeoutMs: options.timeoutMs || 20000 },
        });
        throw new ApiError(0, timeoutMsg, 'TIMEOUT');
      }
      const netMsg = tr('تعذر الاتصال بالسيرفر، تحقق من الشبكة أو تشغيل الخادم', 'Unable to connect to the server. Check network or ensure the server is running.');
      logDiagnostic({
        category: 'network_error',
        severity: 'error',
        source: `api.${method}`,
        message: netMsg,
        details: { path, code: 'NETWORK_ERROR' },
      });
      throw new ApiError(0, netMsg, 'NETWORK_ERROR');
    }
  };

  const tokens = getStoredTokens();
  let res = await executeFetch(tokens?.accessToken);
  notifyServerReachable(true);

  let refreshAuthErrorMessage: string | undefined;
  if (res.status === 401 && !options.skipAuth) {
    if (tokens?.refreshToken || !shouldPersistTokensInNativeVault()) {
      const refreshOutcome = await refreshAccessToken(!tokens?.refreshToken);
      if (refreshOutcome.dbUnavailableError) {
        throw refreshOutcome.dbUnavailableError;
      }
      if (refreshOutcome.networkError) {
        throw refreshOutcome.networkError;
      }
      if (refreshOutcome.transientError) {
        throw refreshOutcome.transientError;
      }
      if (refreshOutcome.tokens?.accessToken) {
        res = await executeFetch(refreshOutcome.tokens.accessToken);
      } else {
        refreshAuthErrorMessage = refreshOutcome.authErrorMessage;
      }
    }
    if (res.status === 401) {
      saveStoredTokens(null);
      if (onAuthExpiredHandler) {
        onAuthExpiredHandler(
          refreshAuthErrorMessage || tr('انتهت صلاحية جلسة الدخول، يرجى تسجيل الدخول مجدداً.', 'Login session expired, please sign in again.')
        );
      }
    }
  }

  let json: any = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }

  if (
    res.status === 403 &&
    (json?.code === 'DEVICE_REVOKED' ||
      json?.code === 'ACCOUNT_DEACTIVATED' ||
      json?.code === 'ACCOUNT_SUSPENDED') &&
    !options.skipAuth
  ) {
    saveStoredTokens(null);
    if (onAuthExpiredHandler) {
      onAuthExpiredHandler(json?.error ? tr(json.error) : tr('تم إلغاء ربط هذا الجهاز من قِبل الإدارة.', 'This device was unlinked by administration.'));
    }
  }

  if (!res.ok || (json && json.ok === false)) {
    const isDb503 = res.status === 503 || json?.code === 'DATABASE_UNAVAILABLE';
    const errorRef = typeof json?.errorRef === 'string' && json.errorRef.trim() ? json.errorRef.trim() : undefined;
    const baseMessage = json?.error
      ? tr(json.error)
      : isDb503
      ? getDefaultDbUnavailableMessage()
      : tr(`خطأ في الاستجابة (${res.status})`, `Response error (${res.status})`);
    const message =
      res.status >= 500 && !isDb503 && errorRef && !baseMessage.includes(errorRef)
        ? `${baseMessage} (${tr('المرجع', 'Ref')}: ${errorRef})`
        : baseMessage;
    const code = json?.code || (isDb503 ? 'DATABASE_UNAVAILABLE' : `HTTP_${res.status}`);
    if (isDb503) {
      notifyServerDbStatus(false, message);
    }
    logDiagnostic({
      category:
        code === 'DEVICE_REVOKED' ||
        code === 'ACCOUNT_DEACTIVATED' ||
        code === 'ACCOUNT_SUSPENDED' ||
        code === 'SESSION_REVOKED' ||
        res.status === 401
          ? 'auth'
          : 'network_error',
      severity: res.status >= 500 || isDb503 ? 'error' : 'warning',
      source: `api.${method}`,
      message,
      details: { path, status: res.status, code, ...(errorRef ? { errorRef } : {}) },
    });
    throw new ApiError(res.status, message, code, json?.details, errorRef);
  }

  notifyServerDbStatus(true);

  return (json ?? {}) as T;
}

export async function fetchComprehensiveReport(
  params: Record<string, string | number | undefined>
): Promise<import('../types').ComprehensiveReportResponse> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '' && v !== 'all') {
      qs.set(k, String(v));
    } else if (k === 'reportType' && v) {
      qs.set(k, String(v));
    }
  }
  const res = await apiRequest<{ ok: boolean; report: import('../types').ComprehensiveReportResponse }>(
    `/api/reports/comprehensive?${qs.toString()}`
  );
  return res.report;
}

export async function saveSalesIndicatorsSettingsApi(payload: {
  retailMode: import('../types').SalesIndicatorVisibilityMode;
  combinedMode: import('../types').SalesIndicatorVisibilityMode;
}): Promise<{ ok: boolean; salesIndicators: import('../types').SalesIndicatorsSettings; settings?: import('../types').SystemSettings }> {
  return apiRequest<{
    ok: boolean;
    salesIndicators: import('../types').SalesIndicatorsSettings;
    settings?: import('../types').SystemSettings;
  }>('/api/admin/settings/sales-indicators', {
    method: 'PUT',
    body: payload,
  });
}

export async function fetchReportSourceDocument(docType: string, docId: string): Promise<import('../types').ReportSourceDocumentResponse> {
  const qs = new URLSearchParams({ docType, docId });
  return apiRequest<import('../types').ReportSourceDocumentResponse>(`/api/reports/source-document?${qs.toString()}`);
}

export async function fetchRepSummaryReport(
  params: Record<string, string | number | undefined> = {}
): Promise<import('../types').RepDetailedReportResponse> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '' && v !== 'all') {
      qs.set(k, String(v));
    }
  }
  const queryStr = qs.toString();
  const res = await apiRequest<{ ok: boolean; report: import('../types').RepDetailedReportResponse }>(
    `/api/reports/rep-summary${queryStr ? `?${queryStr}` : ''}`
  );
  return res.report;
}

export async function fetchStoreAnalyticsApi(
  params: {
    dateFrom?: string;
    dateTo?: string;
    allTime?: boolean;
    period?: string;
    saleChannel?: 'all' | 'wholesale' | 'retail';
    collectionId?: string;
    brandId?: string;
    limit?: number;
  } = {}
): Promise<import('../types').StoreAnalyticsResponse> {
  const qs = new URLSearchParams();
  if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params.dateTo) qs.set('dateTo', params.dateTo);
  if (params.allTime) qs.set('allTime', 'true');
  if (params.period) qs.set('period', params.period);
  if (params.saleChannel && params.saleChannel !== 'all') qs.set('saleChannel', params.saleChannel);
  if (params.collectionId && params.collectionId !== 'all') qs.set('collectionId', params.collectionId);
  if (params.brandId && params.brandId !== 'all') qs.set('brandId', params.brandId);
  if (params.limit !== undefined) qs.set('limit', String(params.limit));
  const queryStr = qs.toString();
  const res = await apiRequest<{ ok: boolean; analytics: import('../types').StoreAnalyticsResponse }>(
    `/api/reports/store-analytics${queryStr ? `?${queryStr}` : ''}`
  );
  return res.analytics;
}

export async function fetchOffersReportApi(
  params: {
    dateFrom?: string;
    dateTo?: string;
    allTime?: boolean;
    saleChannel?: 'all' | 'wholesale' | 'retail';
    offerId?: string;
    status?: string;
  } = {}
): Promise<import('../types').OffersReportResponse> {
  const qs = new URLSearchParams();
  if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params.dateTo) qs.set('dateTo', params.dateTo);
  if (params.allTime) qs.set('allTime', 'true');
  if (params.saleChannel && params.saleChannel !== 'all') qs.set('saleChannel', params.saleChannel);
  if (params.offerId && params.offerId !== 'all') qs.set('offerId', params.offerId);
  if (params.status && params.status !== 'all') qs.set('status', params.status);
  const queryStr = qs.toString();
  const res = await apiRequest<{ ok: boolean; report: import('../types').OffersReportResponse }>(
    `/api/marketing/offers-report${queryStr ? `?${queryStr}` : ''}`
  );
  return res.report;
}

export async function fetchIdentitiesOverview(): Promise<{
  ok: boolean;
  identities: import('../types').UnifiedIdentity[];
  identityRoles: import('../types').IdentityRoleLink[];
  conflicts: import('../types').IdentityConflict[];
}> {
  return apiRequest('/api/admin/identities');
}

export async function runIdentityAuditApi(createBackup = true): Promise<{
  ok: boolean;
  result?: any;
  identities: import('../types').UnifiedIdentity[];
  identityRoles: import('../types').IdentityRoleLink[];
  conflicts: import('../types').IdentityConflict[];
}> {
  return apiRequest('/api/admin/identities/audit', {
    method: 'POST',
    body: { createBackup },
  });
}

export async function linkEntityToIdentityApi(payload: {
  targetType: import('../types').IdentityEntityType;
  targetId: string;
  identityId?: string | null;
  linkEmployeeId?: string | null;
  linkUserId?: string | null;
}): Promise<{
  ok: boolean;
  result?: { ok: boolean; identityId: string; linkedBy?: string };
  identities: import('../types').UnifiedIdentity[];
  identityRoles: import('../types').IdentityRoleLink[];
  conflicts: import('../types').IdentityConflict[];
}> {
  return apiRequest('/api/admin/identities/link', {
    method: 'POST',
    body: payload,
  });
}

export async function resolveIdentityConflictApi(
  conflictId: string,
  payload: { status: 'resolved' | 'dismissed' | 'pending_review'; resolutionNotes?: string }
): Promise<{
  ok: boolean;
  conflict?: import('../types').IdentityConflict;
  identities: import('../types').UnifiedIdentity[];
  identityRoles: import('../types').IdentityRoleLink[];
  conflicts: import('../types').IdentityConflict[];
}> {
  return apiRequest(`/api/admin/identities/conflicts/${encodeURIComponent(conflictId)}/resolve`, {
    method: 'POST',
    body: payload,
  });
}

export async function fetchPublishedStorefrontApi(): Promise<{
  ok: boolean;
  storefront: import('../types').StorefrontConfig;
}> {
  return apiRequest('/api/storefront/published');
}

export async function fetchAdminStorefrontApi(): Promise<{
  ok: boolean;
  draft: import('../types').StorefrontConfig;
  published: import('../types').StorefrontConfig;
}> {
  return apiRequest('/api/storefront/admin');
}

export async function saveStorefrontDraftApi(
  config: Partial<import('../types').StorefrontConfig>
): Promise<{
  ok: boolean;
  draft: import('../types').StorefrontConfig;
  published: import('../types').StorefrontConfig;
}> {
  return apiRequest('/api/storefront/draft', {
    method: 'PUT',
    body: config,
  });
}

export async function publishStorefrontApi(
  config?: Partial<import('../types').StorefrontConfig>
): Promise<{
  ok: boolean;
  draft: import('../types').StorefrontConfig;
  published: import('../types').StorefrontConfig;
}> {
  return apiRequest('/api/storefront/publish', {
    method: 'POST',
    body: config || {},
  });
}

export async function toggleCustomerFavoriteApi(productId: string): Promise<{
  ok: boolean;
  favoriteProductIds: string[];
  isFavorite: boolean;
}> {
  return apiRequest('/api/storefront/favorites/toggle', {
    method: 'POST',
    body: { productId },
  });
}

export interface ServerCustomerCartItem {
  productId: string;
  unitName: string;
  unitFactor: number;
  quantity: number;
  unitPrice: number | null;
  productName?: string;
  productCode?: string;
}

export interface ServerCustomerCart {
  customerId: string;
  items: ServerCustomerCartItem[];
  notes: string;
  revision: number;
  lastMutationId?: string;
  isDeleted: boolean;
  deletedAt: string | null;
  updatedAt: string | null;
}

export async function fetchCustomerCartApi(): Promise<{
  ok: boolean;
  cart: ServerCustomerCart;
}> {
  return apiRequest('/api/storefront/cart', { method: 'GET' });
}

export async function saveCustomerCartApi(
  payload: {
    items: ServerCustomerCartItem[];
    notes?: string;
    baseRevision: number;
    mutationId?: string;
  },
  options?: { keepalive?: boolean }
): Promise<{
  ok: boolean;
  cart: ServerCustomerCart;
  deduplicated?: boolean;
}> {
  return apiRequest('/api/storefront/cart', {
    method: 'PUT',
    body: payload,
    idempotencyKey: payload.mutationId,
    keepalive: options?.keepalive,
  });
}

export async function clearCustomerCartApi(
  payload?: { mutationId?: string },
  options?: { keepalive?: boolean }
): Promise<{
  ok: boolean;
  cart: ServerCustomerCart;
  alreadyEmpty?: boolean;
  deduplicated?: boolean;
}> {
  return apiRequest('/api/storefront/cart', {
    method: 'DELETE',
    body: payload?.mutationId ? { mutationId: payload.mutationId } : undefined,
    idempotencyKey: payload?.mutationId,
    keepalive: options?.keepalive,
  });
}

export async function fetchPublishedMarketingApi(sinceVersion?: number): Promise<{
  ok: boolean;
  notModified?: boolean;
  version?: number;
  marketing: import('../types').MarketingCatalogSnapshot;
}> {
  const qs = typeof sinceVersion === 'number' && Number.isFinite(sinceVersion)
    ? `?sinceVersion=${encodeURIComponent(String(sinceVersion))}`
    : '';
  return apiRequest(`/api/marketing/published${qs}`);
}

export async function previewMarketingCartApi(payload: {
  items: Array<{ productId: string; unit?: string; quantity: number }>;
  customerId?: string;
  saleChannel?: import('../types').SaleChannel;
}): Promise<{
  ok: boolean;
  preview: import('../types').CartPricingPreviewResult;
}> {
  return apiRequest('/api/marketing/preview-cart', {
    method: 'POST',
    body: payload,
  });
}

export async function fetchAdminMarketingApi(): Promise<{
  ok: boolean;
} & import('../types').MarketingAdminSnapshot> {
  return apiRequest('/api/marketing/admin');
}

export async function fetchMyMinOrderApi(customerId?: string): Promise<{
  ok: boolean;
  policy: import('../types').MinOrderPolicy;
}> {
  const qs = customerId ? `?customerId=${encodeURIComponent(customerId)}` : '';
  return apiRequest(`/api/storefront/min-order/me${qs}`);
}

export async function fetchAdminMinOrderApi(): Promise<{
  ok: boolean;
} & import('../types').MinOrderAdminSettings> {
  return apiRequest('/api/storefront/admin/min-order');
}

export async function updateGlobalMinOrderApi(
  payload:
    | number
    | {
        defaultMinOrderAmount?: number;
        isEnabled?: boolean;
        scopeMode?: import('../types').MinOrderScopeMode;
      }
): Promise<{
  ok: boolean;
} & import('../types').MinOrderAdminSettings> {
  const body = typeof payload === 'number' ? { defaultMinOrderAmount: payload } : payload;
  return apiRequest('/api/storefront/admin/min-order/global', {
    method: 'PUT',
    body,
  });
}

export async function setCustomerMinOrderApi(
  customerId: string,
  minOrderAmount: number,
  notes?: string
): Promise<{
  ok: boolean;
} & import('../types').MinOrderAdminSettings> {
  return apiRequest(`/api/storefront/admin/min-order/customers/${encodeURIComponent(customerId)}`, {
    method: 'PUT',
    body: { minOrderAmount, notes: notes || '' },
  });
}

export async function setCustomerMinOrderFlagsApi(
  customerId: string,
  flags: {
    isExempt?: boolean;
    isTargeted?: boolean;
    notes?: string;
  }
): Promise<{
  ok: boolean;
} & import('../types').MinOrderAdminSettings> {
  return apiRequest(`/api/storefront/admin/min-order/customers/${encodeURIComponent(customerId)}/flags`, {
    method: 'PUT',
    body: flags,
  });
}

export async function bulkSetCustomerMinOrderApi(
  customerIds: string[],
  minOrderAmount: number,
  notes?: string
): Promise<{
  ok: boolean;
  updatedCount: number;
} & import('../types').MinOrderAdminSettings> {
  return apiRequest('/api/storefront/admin/min-order/customers/bulk', {
    method: 'POST',
    body: { customerIds, minOrderAmount, notes: notes || '' },
  });
}

export async function bulkSetCustomerMinOrderFlagsApi(
  customerIds: string[],
  flags: {
    isExempt?: boolean;
    isTargeted?: boolean;
    clearOverride?: boolean;
    notes?: string;
  }
): Promise<{
  ok: boolean;
  updatedCount: number;
} & import('../types').MinOrderAdminSettings> {
  return apiRequest('/api/storefront/admin/min-order/customers/bulk-flags', {
    method: 'POST',
    body: { customerIds, ...flags },
  });
}

export async function clearCustomerMinOrderApi(customerId: string): Promise<{
  ok: boolean;
} & import('../types').MinOrderAdminSettings> {
  return apiRequest(`/api/storefront/admin/min-order/customers/${encodeURIComponent(customerId)}`, {
    method: 'DELETE',
  });
}

export async function uploadMarketingMediaApi(payload: {
  dataUrl: string;
  scope?: string;
  entityId?: string;
}): Promise<{ ok: boolean; imageUrl: string }> {
  return apiRequest('/api/marketing/media/upload', {
    method: 'POST',
    body: payload,
  });
}

export async function publishMarketingCatalogApi(): Promise<{
  ok: boolean;
  publishedAt?: string;
} & import('../types').MarketingAdminSnapshot> {
  return apiRequest('/api/marketing/publish', { method: 'POST', body: {} });
}

export async function createMarketingCollectionApi(payload: {
  name: string;
  parentId?: string | null;
  description?: string;
  imageUrl?: string;
  sortOrder?: number;
  isActive?: boolean;
  productIds?: string[];
}): Promise<{
  ok: boolean;
  collection: import('../types').MarketingCollection;
  snapshot: import('../types').MarketingAdminSnapshot;
}> {
  const idempotencyKey = `mkt-col-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  return apiRequest('/api/marketing/collections', {
    method: 'POST',
    body: payload,
    idempotencyKey,
  });
}

export async function updateMarketingCollectionApi(
  id: string,
  payload: Partial<import('../types').MarketingCollection> & { productIds?: string[] }
): Promise<{
  ok: boolean;
  collection: import('../types').MarketingCollection;
  snapshot: import('../types').MarketingAdminSnapshot;
}> {
  return apiRequest(`/api/marketing/collections/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: payload,
  });
}

export async function reorderMarketingCollectionsApi(
  items: Array<{ id: string; parentId?: string | null; sortOrder: number }>
): Promise<{ ok: boolean; snapshot: import('../types').MarketingAdminSnapshot }> {
  return apiRequest('/api/marketing/collections/reorder', {
    method: 'PUT',
    body: { items },
  });
}

export async function setMarketingCollectionProductsApi(
  collectionId: string,
  productIds: string[]
): Promise<{
  ok: boolean;
  collectionId: string;
  productIds: string[];
  snapshot: import('../types').MarketingAdminSnapshot;
}> {
  return apiRequest(`/api/marketing/collections/${encodeURIComponent(collectionId)}/products`, {
    method: 'PUT',
    body: { productIds },
  });
}

export async function assignProductsToCollectionsApi(payload: {
  collectionIds: string[];
  productIds: string[];
}): Promise<{ ok: boolean; snapshot: import('../types').MarketingAdminSnapshot }> {
  return apiRequest('/api/marketing/collections/assign-products', {
    method: 'POST',
    body: payload,
  });
}

export async function deleteMarketingCollectionApi(
  id: string,
  force = false
): Promise<{ ok: boolean; snapshot: import('../types').MarketingAdminSnapshot }> {
  return apiRequest(`/api/marketing/collections/${encodeURIComponent(id)}${force ? '?force=true' : ''}`, {
    method: 'DELETE',
  });
}

export async function createMarketingOfferApi(
  payload: Partial<import('../types').MarketingOffer> & { title: string }
): Promise<{
  ok: boolean;
  offer: import('../types').MarketingOffer;
  snapshot: import('../types').MarketingAdminSnapshot;
}> {
  const idempotencyKey = `mkt-off-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  return apiRequest('/api/marketing/offers', {
    method: 'POST',
    body: payload,
    idempotencyKey,
  });
}

export async function updateMarketingOfferApi(
  id: string,
  payload: Partial<import('../types').MarketingOffer>
): Promise<{
  ok: boolean;
  offer: import('../types').MarketingOffer;
  snapshot: import('../types').MarketingAdminSnapshot;
}> {
  return apiRequest(`/api/marketing/offers/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: payload,
  });
}

export async function reorderMarketingOffersApi(
  items: Array<{ id: string; sortOrder: number }>
): Promise<{ ok: boolean; snapshot: import('../types').MarketingAdminSnapshot }> {
  return apiRequest('/api/marketing/offers/reorder', {
    method: 'PUT',
    body: { items },
  });
}

export async function deleteMarketingOfferApi(
  id: string
): Promise<{ ok: boolean; snapshot: import('../types').MarketingAdminSnapshot }> {
  return apiRequest(`/api/marketing/offers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function createMarketingBannerApi(
  payload: Partial<import('../types').MarketingBanner>
): Promise<{
  ok: boolean;
  banner: import('../types').MarketingBanner;
  snapshot: import('../types').MarketingAdminSnapshot;
}> {
  const idempotencyKey = `mkt-bnr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  return apiRequest('/api/marketing/banners', {
    method: 'POST',
    body: payload,
    idempotencyKey,
  });
}

export async function updateMarketingBannerApi(
  id: string,
  payload: Partial<import('../types').MarketingBanner>
): Promise<{
  ok: boolean;
  banner: import('../types').MarketingBanner;
  snapshot: import('../types').MarketingAdminSnapshot;
}> {
  return apiRequest(`/api/marketing/banners/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: payload,
  });
}

export async function reorderMarketingBannersApi(
  items: Array<{ id: string; sortOrder: number }>
): Promise<{ ok: boolean; snapshot: import('../types').MarketingAdminSnapshot }> {
  return apiRequest('/api/marketing/banners/reorder', {
    method: 'PUT',
    body: { items },
  });
}

export async function deleteMarketingBannerApi(
  id: string
): Promise<{ ok: boolean; snapshot: import('../types').MarketingAdminSnapshot }> {
  return apiRequest(`/api/marketing/banners/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function fetchMapsClientConfigApi(): Promise<{
  ok: boolean;
  configured: boolean;
  apiKey: string;
  mapId: string;
  attributionId: string;
}> {
  return apiRequest('/api/maps/config', { skipAuth: true });
}

export async function geocodeAddressViaServerApi(address: string): Promise<{
  ok: boolean;
  latitude: number;
  longitude: number;
  coords: string;
  formattedAddress: string;
  area?: string;
  city?: string;
  governorate?: string;
}> {
  return apiRequest(`/api/maps/geocode?address=${encodeURIComponent(address)}`);
}

export async function fetchDispatchBatchDetails(batchId: string): Promise<{
  ok: boolean;
  batch: import('../types').SyncDispatchBatch;
  auditTrail: import('../types').AuditLogItem[];
}> {
  return apiRequest(`/api/sync/dispatches/${encodeURIComponent(batchId)}`);
}

export async function fetchUserSyncStateApi(): Promise<{
  ok: boolean;
  state: import('../types').ServerUserSyncState;
  serverTime: string;
}> {
  return apiRequest('/api/sync/state');
}

export async function sendManualSyncApi(
  operations: import('../types').SyncQueueItem[]
): Promise<import('../types').ServerSendSyncResponse> {
  return apiRequest('/api/sync/send', {
    method: 'POST',
    body: { operations },
  });
}

export async function fetchReceivePreviewApi(): Promise<import('../types').ReceivePreviewResponse> {
  return apiRequest('/api/sync/receive-preview');
}

export async function confirmManualReceiveApi(payload?: {
  idempotencyKey?: string;
  confirmCustodyIds?: string[];
  confirmCashTransferIds?: string[];
  confirmBatchIds?: string[];
  confirmPurchaseInvoiceIds?: string[];
  confirmPurchaseOnReceive?: boolean;
  allowRetryFailed?: boolean;
  retryFailedOnly?: boolean;
}): Promise<import('../types').ReceiveConfirmResponse> {
  return apiRequest('/api/sync/receive-confirm', {
    method: 'POST',
    body: payload || {},
    idempotencyKey: payload?.idempotencyKey,
  });
}

export async function fetchReceiveFromRepsPreviewApi(): Promise<
  import('../types').ReceiveFromRepsPreviewResponse
> {
  return apiRequest('/api/sync/receive-from-reps/preview');
}

export async function confirmReceiveFromRepsApi(payload?: {
  idempotencyKey?: string;
  confirmBatchIds?: string[];
  confirmPurchaseInvoiceIds?: string[];
  confirmCashTransferIds?: string[];
  confirmPurchaseOnReceive?: boolean;
  allowRetryFailed?: boolean;
  retryFailedOnly?: boolean;
}): Promise<import('../types').ReceiveFromRepsConfirmResponse> {
  return apiRequest('/api/sync/receive-from-reps/confirm', {
    method: 'POST',
    body: payload || {},
    idempotencyKey: payload?.idempotencyKey,
  });
}

export async function fetchRepresentativeStatementApi(
  repId: string
): Promise<{
  ok: boolean;
  statement: import('../types').RepresentativeAccountStatement;
} & import('../types').RepresentativeAccountStatement> {
  return apiRequest(`/api/mobile/representatives/${encodeURIComponent(repId)}/statement`);
}

export async function fetchSupplierPriceHistoryApi(
  supplierId: string,
  productId?: string
): Promise<{
  ok: boolean;
  priceHistory: Record<string, import('../types').SupplierPriceHistoryEntry[]>;
}> {
  const qs = productId ? `?productId=${encodeURIComponent(productId)}` : '';
  return apiRequest(`/api/inventory/suppliers/${encodeURIComponent(supplierId)}/price-history${qs}`);
}

export async function fetchRepCustodyReturnRequestsApi(params?: {
  repId?: string;
  status?: string;
}): Promise<{
  ok: boolean;
  requests: import('../types').RepCustodyReturnRequest[];
}> {
  const qs = new URLSearchParams();
  if (params?.repId) qs.set('repId', params.repId);
  if (params?.status) qs.set('status', params.status);
  const query = qs.toString();
  return apiRequest(`/api/inventory/rep-custody/return-requests${query ? `?${query}` : ''}`);
}

export async function createRepCustodyReturnRequestApi(payload: {
  representativeId?: string;
  targetWarehouseId?: string;
  date?: string;
  notes?: string;
  idempotencyKey?: string;
  items: Array<{
    productId: string;
    unit?: string;
    unitFactor?: number;
    requestedQty: number;
    notes?: string;
  }>;
}): Promise<{
  ok: boolean;
  request: import('../types').RepCustodyReturnRequest;
}> {
  return apiRequest('/api/inventory/rep-custody/return-requests', {
    method: 'POST',
    body: payload,
    idempotencyKey: payload.idempotencyKey,
  });
}

export async function approveRepCustodyReturnRequestApi(
  requestId: string,
  payload: {
    items?: Array<{
      productId: string;
      unit?: string;
      actualReceivedQty: number;
      approvedQty: number;
      rejectionReason?: string;
    }>;
    reviewNotes?: string;
  }
): Promise<{
  ok: boolean;
  request: import('../types').RepCustodyReturnRequest;
}> {
  return apiRequest(`/api/inventory/rep-custody/return-requests/${encodeURIComponent(requestId)}/approve`, {
    method: 'POST',
    body: payload,
  });
}

export async function rejectRepCustodyReturnRequestApi(
  requestId: string,
  reason: string
): Promise<{
  ok: boolean;
  request: import('../types').RepCustodyReturnRequest;
}> {
  return apiRequest(`/api/inventory/rep-custody/return-requests/${encodeURIComponent(requestId)}/reject`, {
    method: 'POST',
    body: { reason },
  });
}

export async function fetchSendReceiveActivityLogApi(params?: {
  dateFrom?: string;
  dateTo?: string;
  repId?: string;
  operationType?: string;
  status?: string;
  docNumber?: string;
}): Promise<import('../types').SendReceiveActivityLogResponse> {
  const qs = new URLSearchParams();
  if (params?.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params?.dateTo) qs.set('dateTo', params.dateTo);
  if (params?.repId && params.repId !== 'all') qs.set('repId', params.repId);
  if (params?.operationType && params.operationType !== 'all') qs.set('operationType', params.operationType);
  if (params?.status && params.status !== 'all') qs.set('status', params.status);
  if (params?.docNumber) qs.set('docNumber', params.docNumber);
  const query = qs.toString();
  return apiRequest(`/api/sync/send-receive-log${query ? `?${query}` : ''}`);
}

export async function fetchSyncSourceDocumentApi(
  docType: string,
  docId: string
): Promise<{
  ok: boolean;
  document: any;
  auditTrail?: import('../types').AuditLogItem[];
}> {
  const qs = new URLSearchParams({ docType, docId });
  return apiRequest(`/api/sync/source-document?${qs.toString()}`);
}

export async function setMarketingCollectionBrandsApi(
  collectionId: string,
  brandIds: string[]
): Promise<{
  ok: boolean;
  collectionId: string;
  brandIds: string[];
  snapshot: import('../types').MarketingAdminSnapshot;
}> {
  return apiRequest(`/api/marketing/collections/${encodeURIComponent(collectionId)}/brands`, {
    method: 'PUT',
    body: { brandIds },
  });
}

export async function createMarketingBrandApi(payload: {
  name: string;
  description?: string;
  logoUrl?: string;
  sortOrder?: number;
  isActive?: boolean;
  collectionIds?: string[];
}): Promise<{
  ok: boolean;
  brand: import('../types').MarketingBrand;
  snapshot: import('../types').MarketingAdminSnapshot;
}> {
  const idempotencyKey = `mkt-brd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  return apiRequest('/api/marketing/brands', {
    method: 'POST',
    body: payload,
    idempotencyKey,
  });
}

export async function updateMarketingBrandApi(
  id: string,
  payload: Partial<import('../types').MarketingBrand> & { collectionIds?: string[]; clearLogo?: boolean }
): Promise<{
  ok: boolean;
  brand: import('../types').MarketingBrand;
  snapshot: import('../types').MarketingAdminSnapshot;
}> {
  return apiRequest(`/api/marketing/brands/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: payload,
  });
}

export async function reorderMarketingBrandsApi(
  items: Array<{ id: string; sortOrder: number }>
): Promise<{ ok: boolean; snapshot: import('../types').MarketingAdminSnapshot }> {
  return apiRequest('/api/marketing/brands/reorder', {
    method: 'PUT',
    body: { items },
  });
}

export async function deleteMarketingBrandApi(
  id: string,
  force = false
): Promise<{ ok: boolean; snapshot: import('../types').MarketingAdminSnapshot }> {
  return apiRequest(`/api/marketing/brands/${encodeURIComponent(id)}${force ? '?force=true' : ''}`, {
    method: 'DELETE',
  });
}

export async function checkProductDuplicateGetApi(params: {
  code?: string;
  barcode?: string;
  name?: string;
  category?: string;
  baseUnit?: string;
  excludeId?: string;
}): Promise<{
  ok: boolean;
  hasDuplicate?: boolean;
  reason?: string;
  exactMatch?: import('../types').Product | null;
  similarMatches?: import('../types').Product[];
}> {
  const qs = new URLSearchParams();
  if (params.code) qs.set('code', params.code);
  if (params.barcode) qs.set('barcode', params.barcode);
  if (params.name) qs.set('name', params.name);
  if (params.category) qs.set('category', params.category);
  if (params.baseUnit) qs.set('baseUnit', params.baseUnit);
  if (params.excludeId) qs.set('excludeId', params.excludeId);
  const query = qs.toString();
  return apiRequest(`/api/products/check-duplicate${query ? `?${query}` : ''}`);
}

export async function fetchAvailabilityRequestsApi(params?: {
  status?: string;
  productId?: string;
  search?: string;
}): Promise<{
  ok: boolean;
  requests: import('../types').StockAvailabilityRequest[];
  productSummaries: import('../types').StockAvailabilityProductSummary[];
  openCount: number;
}> {
  const qs = new URLSearchParams();
  if (params?.status) qs.set('status', params.status);
  if (params?.productId) qs.set('productId', params.productId);
  if (params?.search) qs.set('search', params.search);
  const query = qs.toString();
  return apiRequest(`/api/storefront/availability-requests${query ? `?${query}` : ''}`);
}

export async function createAvailabilityRequestApi(payload: {
  productId: string;
  customerId?: string;
  requestedQty?: number;
  notes?: string;
  idempotencyKey?: string;
}): Promise<{
  ok: boolean;
  deduplicated?: boolean;
  request: import('../types').StockAvailabilityRequest;
}> {
  const idempotencyKey =
    payload.idempotencyKey || `avreq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  return apiRequest('/api/storefront/availability-requests', {
    method: 'POST',
    body: { ...payload, idempotencyKey },
    idempotencyKey,
  });
}

export async function fetchAdminAvailabilityRequestsApi(params?: {
  status?: string;
  productId?: string;
  search?: string;
}): Promise<{
  ok: boolean;
  requests: import('../types').StockAvailabilityRequest[];
  productSummaries: import('../types').StockAvailabilityProductSummary[];
  openCount: number;
}> {
  const qs = new URLSearchParams();
  if (params?.status) qs.set('status', params.status);
  if (params?.productId) qs.set('productId', params.productId);
  if (params?.search) qs.set('search', params.search);
  const query = qs.toString();
  return apiRequest(`/api/storefront/admin/availability-requests${query ? `?${query}` : ''}`);
}

export async function updateAvailabilityRequestStatusApi(
  id: string,
  payload: {
    status: import('../types').StockAvailabilityRequestStatus;
    notes?: string;
  }
): Promise<{
  ok: boolean;
  request: import('../types').StockAvailabilityRequest;
}> {
  return apiRequest(`/api/storefront/admin/availability-requests/${encodeURIComponent(id)}/status`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function fetchAdminNotificationsApi(params?: {
  unreadOnly?: boolean;
  limit?: number;
}): Promise<{
  ok: boolean;
  notifications: import('../types').AdminNotificationItem[];
  unreadCount: number;
}> {
  const qs = new URLSearchParams();
  if (params?.unreadOnly) qs.set('unreadOnly', 'true');
  if (params?.limit) qs.set('limit', String(params.limit));
  const query = qs.toString();
  return apiRequest(`/api/admin/notifications${query ? `?${query}` : ''}`);
}

export async function markAdminNotificationReadApi(id: string): Promise<{
  ok: boolean;
  notification: import('../types').AdminNotificationItem;
}> {
  return apiRequest(`/api/admin/notifications/${encodeURIComponent(id)}/read`, {
    method: 'POST',
    body: {},
  });
}

export async function markAllAdminNotificationsReadApi(): Promise<{
  ok: boolean;
  updatedCount?: number;
}> {
  return apiRequest('/api/admin/notifications/read-all', {
    method: 'POST',
    body: {},
  });
}

export async function fetchImportBatchesApi(params?: {
  entityType?: import('../types').ExcelImportEntityType;
  limit?: number;
}): Promise<{
  ok: boolean;
  batches: import('../types').ExcelImportBatch[];
}> {
  const qs = new URLSearchParams();
  if (params?.entityType) qs.set('entityType', params.entityType);
  if (params?.limit) qs.set('limit', String(params.limit));
  const query = qs.toString();
  return apiRequest(`/api/import/batches${query ? `?${query}` : ''}`);
}

export async function fetchImportPresetsApi(
  entityType?: import('../types').ExcelImportEntityType
): Promise<{
  ok: boolean;
  presets: import('../types').ExcelImportMappingPreset[];
}> {
  const qs = new URLSearchParams();
  if (entityType) qs.set('entityType', entityType);
  const query = qs.toString();
  return apiRequest(`/api/import/presets${query ? `?${query}` : ''}`);
}

export async function saveImportPresetApi(payload: {
  name: string;
  entityType: import('../types').ExcelImportEntityType;
  sourceProgram?: string;
  mapping: Record<string, string>;
}): Promise<{
  ok: boolean;
  preset: import('../types').ExcelImportMappingPreset;
}> {
  return apiRequest('/api/import/presets', {
    method: 'POST',
    body: payload,
  });
}

export async function deleteImportPresetApi(id: string): Promise<{ ok: boolean }> {
  return apiRequest(`/api/import/presets/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function executeExcelImportApi(
  payload: import('../types').ExcelImportExecutePayload
): Promise<import('../types').ExcelImportExecuteResponse> {
  const idempotencyKey =
    payload.idempotencyKey ||
    `imp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return apiRequest('/api/import/execute', {
    method: 'POST',
    body: { ...payload, idempotencyKey },
    idempotencyKey,
    timeoutMs: 120000,
  });
}

export async function rollbackImportBatchApi(batchId: string): Promise<{
  ok: boolean;
  batch: import('../types').ExcelImportBatch;
  revertedCreatedCount: number;
  restoredUpdatedCount: number;
  retainedReferencedCount: number;
  retainedItems?: Array<{ id: string; name?: string; reason?: string }>;
}> {
  return apiRequest(`/api/import/batches/${encodeURIComponent(batchId)}/rollback`, {
    method: 'POST',
    body: {},
    timeoutMs: 60000,
  });
}

// --- Sales Routes & Egypt Locations & Customer Account Status ---

export async function fetchEgyptLocationsApi(): Promise<{
  ok: boolean;
  governorates: Array<{ name: string; districts: string[] }>;
}> {
  return apiRequest('/api/sales-routes/egypt-locations', { method: 'GET', skipAuth: true });
}

export async function fetchPublicSalesRoutesApi(): Promise<{
  ok: boolean;
  routes: import('../types').SalesRoute[];
}> {
  return apiRequest('/api/sales-routes/public', { method: 'GET', skipAuth: true });
}

export async function fetchGeoGovernoratesApi(): Promise<{
  ok: boolean;
  governorates: import('../utils/egyptLocations').GeoGovernorate[];
}> {
  return apiRequest('/api/sales-routes/geo/governorates', { method: 'GET', skipAuth: true });
}

export async function fetchGeoCitiesApi(governorateId: string): Promise<{
  ok: boolean;
  cities: import('../utils/egyptLocations').GeoCity[];
}> {
  const q = new URLSearchParams({ governorateId });
  return apiRequest(`/api/sales-routes/geo/cities?${q.toString()}`, { method: 'GET', skipAuth: true });
}

export async function fetchGeoNeighborhoodsApi(cityId: string, governorateId?: string): Promise<{
  ok: boolean;
  neighborhoods: import('../utils/egyptLocations').GeoNeighborhood[];
}> {
  const q = new URLSearchParams({ cityId });
  if (governorateId) q.set('governorateId', governorateId);
  return apiRequest(`/api/sales-routes/geo/neighborhoods?${q.toString()}`, { method: 'GET', skipAuth: true });
}

export async function fetchAdminGeoNeighborhoodsApi(cityId: string, governorateId?: string): Promise<{
  ok: boolean;
  neighborhoods: import('../utils/egyptLocations').GeoNeighborhood[];
}> {
  const q = new URLSearchParams({ cityId });
  if (governorateId) q.set('governorateId', governorateId);
  return apiRequest(`/api/sales-routes/admin/geo/neighborhoods?${q.toString()}`, { method: 'GET' });
}

export async function createCustomNeighborhoodApi(payload: {
  governorateId?: string;
  cityId: string;
  name: string;
  latitude?: number;
  longitude?: number;
}): Promise<{ ok: boolean; neighborhood: import('../utils/egyptLocations').GeoNeighborhood & { alreadyExists?: boolean } }> {
  return apiRequest('/api/sales-routes/geo/neighborhoods', { method: 'POST', body: payload });
}


export async function updateCustomNeighborhoodCoordinatesApi(
  neighborhoodId: string,
  payload: { latitude?: number; longitude?: number }
): Promise<{ ok: boolean; neighborhood: import('../utils/egyptLocations').GeoNeighborhood }> {
  return apiRequest(`/api/sales-routes/geo/neighborhoods/${encodeURIComponent(neighborhoodId)}/coordinates`, {
    method: 'PUT',
    body: payload,
  });
}

export async function findNearestNeighborhoodByCoordinatesApi(params: {
  latitude: number;
  longitude: number;
  governorateId: string;
  cityId: string;
}): Promise<{
  ok: boolean;
  matched: boolean;
  reason?: string;
  method?: string;
  distanceKm?: number | null;
  neighborhood: import('../utils/egyptLocations').GeoNeighborhood | null;
}> {
  const q = new URLSearchParams({
    latitude: String(params.latitude),
    longitude: String(params.longitude),
    governorateId: params.governorateId,
    cityId: params.cityId,
  });
  return apiRequest(`/api/sales-routes/geo/nearest-neighborhood?${q.toString()}`, { method: 'GET', skipAuth: true });
}

export async function resolveSalesRouteByGeoApi(params: {
  governorateId?: string;
  cityId?: string;
  neighborhoodId: string;
}): Promise<{
  ok: boolean;
  assigned: boolean;
  route: {
    id: string;
    name: string;
    description?: string;
    representativeId?: string;
    representativeName?: string;
  } | null;
  message: string;
}> {
  const q = new URLSearchParams({ neighborhoodId: params.neighborhoodId });
  if (params.governorateId) q.set('governorateId', params.governorateId);
  if (params.cityId) q.set('cityId', params.cityId);
  return apiRequest(`/api/sales-routes/resolve?${q.toString()}`, { method: 'GET', skipAuth: true });
}

export async function fetchUnmappedAreasApi(): Promise<{
  ok: boolean;
  areas: import('../types').UnmappedGeoArea[];
}> {
  return apiRequest('/api/sales-routes/unmapped-areas', { method: 'GET' });
}

export async function fetchSalesRoutesApi(): Promise<{
  ok: boolean;
  routes: import('../types').SalesRoute[];
}> {
  return apiRequest('/api/sales-routes', { method: 'GET' });
}

export async function createSalesRouteApi(payload: {
  name: string;
  description?: string;
  status?: 'active' | 'inactive';
  visibleOnRegistration?: boolean;
  representativeId?: string;
  governorateId?: string;
  governorateName?: string;
  cityId?: string;
  cityName?: string;
  neighborhoodIds?: string[];
  syncExistingCustomers?: boolean;
}): Promise<{ ok: boolean; route: import('../types').SalesRoute }> {
  return apiRequest('/api/sales-routes', { method: 'POST', body: payload });
}

export async function updateSalesRouteApi(
  id: string,
  payload: Partial<{
    name: string;
    description: string;
    status: 'active' | 'inactive';
    visibleOnRegistration: boolean;
    representativeId: string | null;
    governorateId: string;
    governorateName: string;
    cityId: string;
    cityName: string;
    neighborhoodIds: string[];
    syncExistingCustomers: boolean;
  }>
): Promise<{ ok: boolean; route: import('../types').SalesRoute }> {
  return apiRequest(`/api/sales-routes/${encodeURIComponent(id)}`, { method: 'PUT', body: payload });
}

export async function deleteSalesRouteApi(id: string): Promise<{ ok: boolean; deletedId: string }> {
  return apiRequest(`/api/sales-routes/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function moveNeighborhoodBetweenRoutesApi(
  fromRouteId: string,
  payload: {
    toRouteId: string;
    neighborhoodId: string;
    cityId?: string;
    governorateId?: string;
    reason?: string;
  }
): Promise<{
  ok: boolean;
  fromRouteId: string;
  toRouteId: string;
  neighborhoodId: string;
  movedCustomersCount: number;
}> {
  return apiRequest(`/api/sales-routes/${encodeURIComponent(fromRouteId)}/move-neighborhood`, {
    method: 'POST',
    body: payload,
  });
}

export async function rebindExistingCustomersByGeoApi(payload?: {
  onlyUnassigned?: boolean;
}): Promise<{ ok: boolean; reboundCount: number; skippedCount: number }> {
  return apiRequest('/api/sales-routes/rebind-existing-customers', {
    method: 'POST',
    body: payload || { onlyUnassigned: true },
  });
}

export async function assignRepToRouteApi(
  routeId: string,
  representativeId: string | null
): Promise<{ ok: boolean; route: import('../types').SalesRoute }> {
  return apiRequest(`/api/sales-routes/${encodeURIComponent(routeId)}/assign-rep`, {
    method: 'POST',
    body: { representativeId },
  });
}

export async function assignCustomerToRouteApi(
  customerId: string,
  salesRouteId: string | null,
  reason?: string
): Promise<{
  ok: boolean;
  customer: import('../types').Customer;
  historyEntry?: import('../types').CustomerRouteHistoryEntry;
}> {
  return apiRequest(`/api/sales-routes/customers/${encodeURIComponent(customerId)}/assign`, {
    method: 'POST',
    body: { salesRouteId, reason },
  });
}

export async function fetchCustomerRouteHistoryApi(customerId: string): Promise<{
  ok: boolean;
  history: import('../types').CustomerRouteHistoryEntry[];
}> {
  return apiRequest(`/api/sales-routes/customers/${encodeURIComponent(customerId)}/history`, {
    method: 'GET',
  });
}

export async function updateCustomerAccountStatusApi(
  customerId: string,
  payload: {
    accountStatus: import('../types').CustomerAccountStatus;
    minOrderAmount?: number;
    salesRouteId?: string;
    notes?: string;
    reason?: string;
    rejectionReason?: string;
  }
): Promise<{
  ok: boolean;
  customer: import('../types').Customer;
  minOrderPolicy?: import('../types').MinOrderPolicy | null;
}> {
  return apiRequest(`/api/customers/${encodeURIComponent(customerId)}/account-status`, {
    method: 'POST',
    body: payload,
  });
}

export async function getActivationRequestsApi(params?: {
  status?: 'all' | 'pending' | 'active' | 'rejected' | 'suspended';
  search?: string;
}): Promise<{
  ok: boolean;
  requests: import('../types').Customer[];
  counts: { all: number; pending: number; active: number; rejected: number; suspended: number };
}> {
  const q = new URLSearchParams();
  if (params?.status) q.set('status', params.status);
  if (params?.search) q.set('search', params.search);
  const qs = q.toString();
  return apiRequest(`/api/customers/activation-requests${qs ? `?${qs}` : ''}`, {
    method: 'GET',
  });
}

export async function requestCustomerSupportContactApi(payload?: {
  message?: string;
  channel?: string;
}): Promise<{
  ok: boolean;
  requestId: string;
  contactRequestCount: number;
  lastContactRequestedAt: string;
  message: string;
}> {
  return apiRequest('/api/customers/me/contact-request', {
    method: 'POST',
    body: payload || {},
  });
}

export async function getNotificationPreferencesApi(): Promise<{ ok: boolean; preferences: Record<string, boolean> }> {
  return apiRequest('/api/notifications/preferences', { method: 'GET' });
}

export async function saveNotificationPreferencesApi(preferences: Record<string, boolean>): Promise<{ ok: boolean; preferences: Record<string, boolean> }> {
  return apiRequest('/api/notifications/preferences', { method: 'PUT', body: { preferences } });
}

export async function getUnifiedNotificationsApi(params?: {
  unreadOnly?: boolean;
  limit?: number;
}): Promise<{
  ok: boolean;
  notifications: import('../types').MobileNotificationItem[];
  unreadCount: number;
}> {
  const q = new URLSearchParams();
  if (params?.unreadOnly) q.set('unreadOnly', 'true');
  if (params?.limit) q.set('limit', String(params.limit));
  const qs = q.toString();
  return apiRequest(`/api/notifications${qs ? `?${qs}` : ''}`, {
    method: 'GET',
  });
}

export async function markNotificationReadApi(
  notificationId: string
): Promise<{ ok: boolean; notification: import('../types').MobileNotificationItem }> {
  return apiRequest(`/api/notifications/${encodeURIComponent(notificationId)}/read`, {
    method: 'POST',
  });
}

export async function markAllNotificationsReadApi(): Promise<{ ok: boolean }> {
  return apiRequest('/api/notifications/read-all', {
    method: 'POST',
  });
}

export async function registerPushDeviceApi(payload: {
  deviceId: string;
  pushToken: string;
  platform: 'android' | 'ios' | 'web' | 'windows';
  pushProvider?: 'fcm' | 'webpush' | 'local';
  deviceName?: string;
  appVersion?: string;
}): Promise<{ ok: boolean; device: Record<string, any> }> {
  return apiRequest('/api/notifications/devices', {
    method: 'POST',
    body: payload,
  });
}

export async function deactivatePushDeviceApi(deviceId: string): Promise<{ ok: boolean }> {
  return apiRequest(`/api/notifications/devices/${encodeURIComponent(deviceId)}`, {
    method: 'DELETE',
  });
}

export async function recordInvoicePrintApi(
  invoiceId: string
): Promise<{ ok: boolean; printCount: number; isReprint?: boolean; invoice?: import('../types').Invoice }> {
  return apiRequest(`/api/invoices/${encodeURIComponent(invoiceId)}/print`, {
    method: 'POST',
  });
}

export interface InfiniteRecordsResponse<T = any> {
  ok: boolean;
  entity: string;
  items: T[];
  data: T[];
  total: number;
  totalCount: number;
  limit: number;
  pageSize: number;
  page: number;
  totalPages: number;
  hasMore: boolean;
  hasNextPage: boolean;
  nextCursor: string | null;
}

export async function fetchInfiniteRecordsApi<T = any>(
  entity: string,
  params: {
    limit?: number;
    page?: number;
    cursor?: string | null;
    search?: string;
    dateFrom?: string;
    dateTo?: string;
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
    [filterKey: string]: string | number | null | undefined;
  } = {},
  signal?: AbortSignal
): Promise<InfiniteRecordsResponse<T>> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    q.set(k, String(v));
  }
  if (!q.has('limit')) q.set('limit', '30');
  const qs = q.toString();
  return apiRequest<InfiniteRecordsResponse<T>>(
    `/api/records/${encodeURIComponent(entity)}${qs ? `?${qs}` : ''}`,
    {
      method: 'GET',
      signal,
    }
  );
}
