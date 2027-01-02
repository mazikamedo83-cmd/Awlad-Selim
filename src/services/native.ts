import { Capacitor, registerPlugin } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { Geolocation } from '@capacitor/geolocation';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Network } from '@capacitor/network';
import { App as CapacitorApp } from '@capacitor/app';
import { getActiveLanguage, tr } from '../i18n/translator';

export interface LocationDiagnosticsResult {
  fineGranted: boolean;
  coarseGranted: boolean;
  granted: boolean;
  approximateOnly: boolean;
  locationServicesEnabled: boolean;
  shouldShowRationale: boolean;
  hasAskedBefore: boolean;
  permanentlyDenied: boolean;
}

interface DeviceSettingsPluginInterface {
  getLocationDiagnostics(): Promise<LocationDiagnosticsResult>;
  requestLocationPermission(): Promise<LocationDiagnosticsResult>;
  openAppSettings(): Promise<{ opened: boolean }>;
  openLocationSettings(): Promise<{ opened: boolean }>;
  openExternalUrl(options: { url: string }): Promise<{ opened: boolean }>;
}

export interface NativeLanDiagnostics {
  ok?: boolean;
  hasNetwork: boolean;
  isWifi: boolean;
  isEthernet: boolean;
  isCellular: boolean;
  wifiEnabled: boolean;
  localIp: string;
  prefixLength: number;
  subnetPrefix: string;
  broadcastIp: string;
  interfaceName: string;
}

export interface NativeDiscoveredLanServer {
  url: string;
  port: number;
  serverId?: string;
  installationId?: string;
  companyName?: string;
  hostname?: string;
  source: 'udp_broadcast' | 'mdns';
  latencyMs: number;
}

interface LanDiscoveryPluginInterface {
  getNetworkDiagnostics(): Promise<NativeLanDiagnostics>;
  discoverServers(options?: {
    timeoutMs?: number;
    udpPort?: number;
    serviceType?: string;
  }): Promise<{
    ok: boolean;
    diagnostics?: NativeLanDiagnostics;
    servers?: NativeDiscoveredLanServer[];
  }>;
}

export interface LocalSqlitePluginInterface {
  query(options: { sql: string; params?: any[] }): Promise<{ ok: boolean; rows: any[] }>;
  queryOne(options: { sql: string; params?: any[] }): Promise<{ ok: boolean; row: any | null }>;
  execute(options: { sql: string; params?: any[] }): Promise<{ ok: boolean; changes: number }>;
  runTransaction(options: {
    steps: Array<{ sql: string; params?: any[]; kind?: 'query' | 'queryOne' | 'execute' }>;
  }): Promise<{ ok: boolean; results: any[] }>;
  kvGet(options: { namespace: string; key: string }): Promise<{ ok: boolean; valueJson: string | null }>;
  kvSet(options: { namespace: string; key: string; valueJson: string }): Promise<{ ok: boolean }>;
  kvRemove(options: { namespace: string; key: string }): Promise<{ ok: boolean }>;
  writeMedia(options: { mediaKey: string; dataUrl: string }): Promise<{ ok: boolean }>;
  readMedia(options: { mediaKey: string }): Promise<{ ok: boolean; dataUrl: string | null }>;
  getDiagnostics(): Promise<{
    ok: boolean;
    engine: string;
    dbPath: string;
    schemaVersion: number;
    sizeBytes: number;
    pendingOutbox: number;
  }>;
}

const DeviceSettings = registerPlugin<DeviceSettingsPluginInterface>('DeviceSettings');
const LanDiscovery = registerPlugin<LanDiscoveryPluginInterface>('LanDiscovery');
const LocalSqlite = registerPlugin<LocalSqlitePluginInterface>('LocalSqlite');

export function getNativeLocalSqlitePlugin(): LocalSqlitePluginInterface | null {
  try {
    if (
      isNativeCapacitor() &&
      getNativePlatform() === 'android' &&
      Capacitor.isPluginAvailable('LocalSqlite')
    ) {
      return LocalSqlite;
    }
    return null;
  } catch {
    return null;
  }
}

export function isNativeCapacitor(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function getNativePlatform(): 'android' | 'ios' | 'web' {
  try {
    const p = Capacitor.getPlatform();
    if (p === 'android' || p === 'ios') return p;
    return 'web';
  } catch {
    return 'web';
  }
}

export function isMobileAppPlatform(): boolean {
  const platform = getNativePlatform();
  return platform === 'android' || platform === 'ios';
}

export type AppPlatform = 'windows-desktop' | 'android' | 'ios' | 'web';

export function isElectronDesktop(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    const desktop = (window as any).awladDesktop;
    return Boolean(desktop && (desktop.isElectron === true || desktop.secureVault));
  } catch {
    return false;
  }
}

export function isWindowsDesktopApp(): boolean {
  if (isNativeCapacitor()) return false;
  const capPlatform = getNativePlatform();
  if (capPlatform === 'android' || capPlatform === 'ios') return false;
  if (!isElectronDesktop()) return false;
  try {
    const desktopPlatform = (window as any).awladDesktop?.platform;
    if (typeof desktopPlatform === 'string' && desktopPlatform.trim()) {
      return desktopPlatform === 'win32';
    }
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
    if (/android|iphone|ipad|ipod/i.test(ua)) return false;
    return true;
  } catch {
    return true;
  }
}

export function getAppPlatform(): AppPlatform {
  const capPlatform = getNativePlatform();
  if (capPlatform === 'android') return 'android';
  if (capPlatform === 'ios') return 'ios';
  if (isWindowsDesktopApp()) return 'windows-desktop';
  return 'web';
}

export function syncNativeStatusBarStyle(appearance: 'light-header' | 'dark-header'): void {
  if (!isNativeCapacitor()) return;
  try {
    const plugins = (Capacitor as any).Plugins;
    const systemBars = plugins?.SystemBars;
    if (systemBars && typeof systemBars.setStyle === 'function') {
      systemBars
        .setStyle({
          bar: 'StatusBar',
          style: appearance === 'light-header' ? 'LIGHT' : 'DARK',
        })
        .catch(() => {});
    }
  } catch {
    // ignore on platforms without SystemBars
  }
}

const PREFS_SQLITE_NAMESPACE = 'platform_preferences_v1';

async function getPreferencesSqlite() {
  // Dynamic import avoids the native <-> SQLite-driver module initialization cycle.
  const { getActiveSqliteDriver } = await import('./sqliteDriver');
  const driver = getActiveSqliteDriver();
  if (!driver) throw new Error('SQLite غير متاح؛ لم يتم استخدام مخزن بديل للتفضيلات.');
  return driver;
}

export async function getPref(key: string): Promise<string | null> {
  const sqlite = await getPreferencesSqlite();
  const current = await sqlite.kvGet<string>(PREFS_SQLITE_NAMESPACE, key);
  if (typeof current === 'string') {
    if (key === DEVICE_ID_STORAGE_KEY && current.trim()) {
      // Restore the durable SQLite identity before any synchronous caller
      // creates operation IDs or request headers for this device.
      persistentDeviceIdCache = current.trim();
    }
    return current;
  }

  // Import existing platform/browser preferences without deleting them until
  // the SQLite write has completed successfully.
  let legacy: string | null = null;
  if (isNativeCapacitor()) {
    const result = await Preferences.get({ key });
    legacy = result.value ?? null;
  }
  if (legacy === null && isElectronDesktop() && typeof window !== 'undefined') {
    const result = await window.awladDesktop?.offlineDb?.get('prefs', key);
    if (result?.ok && typeof result.value === 'string') legacy = result.value;
  }
  if (legacy === null) {
    try { legacy = localStorage.getItem(key); } catch { /* no legacy browser copy */ }
  }
  if (legacy === null) return null;

  await sqlite.kvSet(PREFS_SQLITE_NAMESPACE, key, legacy);
  const verified = await sqlite.kvGet<string>(PREFS_SQLITE_NAMESPACE, key);
  if (verified !== legacy) {
    throw new Error(`SQLite preference migration verification failed for ${key}; legacy source was retained.`);
  }
  if (key === DEVICE_ID_STORAGE_KEY && legacy.trim()) persistentDeviceIdCache = legacy.trim();
  if (isNativeCapacitor()) await Preferences.remove({ key });
  if (isElectronDesktop() && typeof window !== 'undefined') {
    await window.awladDesktop?.offlineDb?.remove('prefs', key);
  }
  try { localStorage.removeItem(key); } catch { /* best-effort legacy cleanup */ }
  return legacy;
}

export async function setPref(key: string, value: string): Promise<void> {
  const sqlite = await getPreferencesSqlite();
  await sqlite.kvSet(PREFS_SQLITE_NAMESPACE, key, value);
  const verified = await sqlite.kvGet<string>(PREFS_SQLITE_NAMESPACE, key);
  if (verified !== value) {
    throw new Error(`SQLite preference write verification failed for ${key}; legacy source was retained.`);
  }
  // Retire legacy copies only after the authoritative SQLite write commits and is verified.
  if (isNativeCapacitor()) await Preferences.remove({ key });
  if (isElectronDesktop() && typeof window !== 'undefined') {
    await window.awladDesktop?.offlineDb?.remove('prefs', key);
  }
  try { localStorage.removeItem(key); } catch { /* best effort */ }
}

export async function removePref(key: string): Promise<void> {
  const sqlite = await getPreferencesSqlite();
  await sqlite.kvRemove(PREFS_SQLITE_NAMESPACE, key);
  if (isNativeCapacitor()) await Preferences.remove({ key });
  if (isElectronDesktop() && typeof window !== 'undefined') {
    await window.awladDesktop?.offlineDb?.remove('prefs', key);
  }
  try { localStorage.removeItem(key); } catch { /* best effort */ }
}

export async function hydrateNativePreferences(keys: string[]): Promise<void> {
  if (!isNativeCapacitor()) return;
  for (const key of keys) {
    // getPref performs a safe one-way migration into SQLite when necessary.
    await getPref(key);
  }
}

export type GpsCaptureStatus =
  | 'granted'
  | 'approximate_only'
  | 'permission_denied'
  | 'permanently_denied'
  | 'location_disabled'
  | 'gps_timeout'
  | 'zero_zero'
  | 'unsupported'
  | 'error';

export interface GpsCaptureResult {
  ok: boolean;
  status: GpsCaptureStatus;
  coords?: string;
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number;
  approximateOnly?: boolean;
  canOpenAppSettings?: boolean;
  canOpenLocationSettings?: boolean;
  error?: string;
}

function isAndroidDeviceSettingsAvailable(): boolean {
  try {
    return (
      isNativeCapacitor() &&
      getNativePlatform() === 'android' &&
      Capacitor.isPluginAvailable('DeviceSettings')
    );
  } catch {
    return false;
  }
}

export async function openAppLocationSettings(): Promise<boolean> {
  if (!isAndroidDeviceSettingsAvailable()) return false;
  try {
    const res = await DeviceSettings.openAppSettings();
    return Boolean(res?.opened);
  } catch {
    return false;
  }
}

export async function openDeviceLocationSettings(): Promise<boolean> {
  if (!isAndroidDeviceSettingsAvailable()) return false;
  try {
    const res = await DeviceSettings.openLocationSettings();
    return Boolean(res?.opened);
  } catch {
    return false;
  }
}

export async function getNativeNetworkDiagnostics(): Promise<NativeLanDiagnostics | null> {
  try {
    if (
      !isNativeCapacitor() ||
      getNativePlatform() !== 'android' ||
      !Capacitor.isPluginAvailable('LanDiscovery')
    ) {
      return null;
    }
    return await LanDiscovery.getNetworkDiagnostics();
  } catch {
    return null;
  }
}

export async function discoverNativeLanServers(timeoutMs = 2200): Promise<{
  diagnostics: NativeLanDiagnostics | null;
  servers: NativeDiscoveredLanServer[];
}> {
  try {
    if (
      !isNativeCapacitor() ||
      getNativePlatform() !== 'android' ||
      !Capacitor.isPluginAvailable('LanDiscovery')
    ) {
      return { diagnostics: null, servers: [] };
    }
    const res = await LanDiscovery.discoverServers({ timeoutMs });
    return {
      diagnostics: res?.diagnostics || null,
      servers: Array.isArray(res?.servers) ? res.servers : [],
    };
  } catch {
    return { diagnostics: null, servers: [] };
  }
}

export function buildGoogleMapsDirectionsUrl(lat: number, lng: number): string {
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180 ||
    (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001)
  ) {
    return '';
  }
  const coords = `${lat.toFixed(6)},${lng.toFixed(6)}`;
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(coords)}`;
}

export async function openExternalMapsUrl(url: string): Promise<boolean> {
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl) return false;

  if (isAndroidDeviceSettingsAvailable()) {
    try {
      const res = await DeviceSettings.openExternalUrl({ url: cleanUrl });
      if (res?.opened) return true;
    } catch {
      // Fall through cleanly if custom handler unavailable
    }
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    try {
      const a = document.createElement('a');
      a.href = cleanUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.click();
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

function formatGpsPositionResult(
  pos: { coords: { latitude: number; longitude: number; accuracy?: number | null } },
  approximateOnly = false
): GpsCaptureResult {
  const lat = Number(pos.coords.latitude.toFixed(6));
  const lng = Number(pos.coords.longitude.toFixed(6));
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001)) {
    return {
      ok: false,
      status: 'zero_zero',
      error: tr('تمت قراءة إحداثيات غير صالحة (0, 0). يرجى المحاولة في مكان مفتوح أو اختيار الموقع يدوياً على الخريطة.'),
    };
  }
  const accuracy =
    typeof pos.coords.accuracy === 'number' && Number.isFinite(pos.coords.accuracy)
      ? Math.round(pos.coords.accuracy)
      : undefined;
  return {
    ok: true,
    status: approximateOnly ? 'approximate_only' : 'granted',
    approximateOnly,
    coords: `${lat.toFixed(6)}, ${lng.toFixed(6)}`,
    latitude: lat,
    longitude: lng,
    accuracyMeters: accuracy,
  };
}

function classifyNativeGpsError(err: any): GpsCaptureResult {
  const rawMsg = String(err?.message || '');
  const code = String(err?.code || '');
  const combined = `${code} ${rawMsg}`.toLowerCase();

  if (
    code === 'OS-PLUG-GLOC-0007' ||
    combined.includes('location services are not enabled') ||
    combined.includes('gps is disabled') ||
    combined.includes('location disabled')
  ) {
    return {
      ok: false,
      status: 'location_disabled',
      canOpenLocationSettings: isAndroidDeviceSettingsAvailable(),
      error: tr('خدمة الموقع (GPS) مغلقة على الهاتف. قم بتفعيل الموقع من الإعدادات ثم أعد المحاولة أو حدّد الموقع يدوياً على الخريطة.'),
    };
  }

  if (
    code === 'OS-PLUG-GLOC-0003' ||
    combined.includes('permission') ||
    combined.includes('denied')
  ) {
    return {
      ok: false,
      status: 'permission_denied',
      canOpenAppSettings: isAndroidDeviceSettingsAvailable(),
      error: tr('تم رفض صلاحية الوصول إلى الموقع الجغرافي. يمكنك منح الإذن أو التحديد يدوياً على الخريطة.'),
    };
  }

  if (
    code === 'OS-PLUG-GLOC-0010' ||
    combined.includes('timeout') ||
    combined.includes('timed out')
  ) {
    return {
      ok: false,
      status: 'gps_timeout',
      error: tr('استغرق قفل إشارة GPS وقتاً طويلاً (قد تكون الإشارة ضعيفة داخل المبنى). جرب في مكان مفتوح أو حدّد الموقع يدوياً على الخريطة.'),
    };
  }

  return {
    ok: false,
    status: 'error',
    error: rawMsg || tr('تعذر الحصول على الإحداثيات الحالية من GPS الهاتف.'),
  };
}

export async function getCurrentLocationSafe(): Promise<GpsCaptureResult> {
  if (isNativeCapacitor()) {
    let approximateOnly = false;
    try {
      if (isAndroidDeviceSettingsAvailable()) {
        let diag = await DeviceSettings.getLocationDiagnostics();
        if (!diag.granted) {
          diag = await DeviceSettings.requestLocationPermission();
        }
        if (!diag.granted) {
          return {
            ok: false,
            status: diag.permanentlyDenied ? 'permanently_denied' : 'permission_denied',
            canOpenAppSettings: Boolean(diag.permanentlyDenied || diag.hasAskedBefore),
            error: diag.permanentlyDenied
              ? tr('تم رفض إذن الموقع بشكل دائم. افتح إعدادات التطبيق وفعّل إذن الموقع، أو حدّد الموقع يدوياً على الخريطة.')
              : tr('تم رفض صلاحية تحديد الموقع الجغرافي (GPS). يرجى السماح بالوصول إلى الموقع أو التحديد يدوياً على الخريطة.'),
          };
        }
        if (!diag.locationServicesEnabled) {
          return {
            ok: false,
            status: 'location_disabled',
            canOpenLocationSettings: true,
            error: tr('خدمة تحديد الموقع (GPS) مغلقة على الهاتف. اضغط "فتح إعدادات الموقع" لتشغيلها أو حدّد الموقع يدوياً على الخريطة.'),
          };
        }
        approximateOnly = Boolean(diag.approximateOnly && !diag.fineGranted);
      } else {
        const perm = await Geolocation.checkPermissions();
        if (perm.location !== 'granted' && perm.coarseLocation !== 'granted') {
          const req = await Geolocation.requestPermissions();
          if (req.location !== 'granted' && req.coarseLocation !== 'granted') {
            return {
              ok: false,
              status: 'permission_denied',
              error: tr('تم رفض صلاحية تحديد الموقع الجغرافي (GPS).'),
            };
          }
          approximateOnly = req.location !== 'granted' && req.coarseLocation === 'granted';
        } else {
          approximateOnly = perm.location !== 'granted' && perm.coarseLocation === 'granted';
        }
      }

      if (!approximateOnly) {
        try {
          const highAccuracyPos = await Geolocation.getCurrentPosition({
            enableHighAccuracy: true,
            timeout: 12000,
            maximumAge: 15000,
          });
          const formatted = formatGpsPositionResult(highAccuracyPos, false);
          if (formatted.ok || formatted.status === 'zero_zero') {
            return formatted;
          }
        } catch (highErr: any) {
          const classified = classifyNativeGpsError(highErr);
          if (classified.status === 'location_disabled' || classified.status === 'permission_denied') {
            return classified;
          }
          // Fall through cleanly to network/coarse location fallback
        }
      }

      const fallbackPos = await Geolocation.getCurrentPosition({
        enableHighAccuracy: false,
        timeout: 15000,
        maximumAge: 60000,
      });
      return formatGpsPositionResult(fallbackPos, approximateOnly || true);
    } catch (err: any) {
      return classifyNativeGpsError(err);
    }
  }

  if (typeof navigator !== 'undefined' && navigator.geolocation) {
    const queryBrowserPosition = (highAccuracy: boolean, timeoutMs: number): Promise<GpsCaptureResult> =>
      new Promise((resolve) => {
        navigator.geolocation.getCurrentPosition(
          (pos) => resolve(formatGpsPositionResult(pos, !highAccuracy)),
          (err) => {
            if (err?.code === 1) {
              resolve({
                ok: false,
                status: 'permission_denied',
                error: tr('تم رفض صلاحية الوصول إلى الموقع الجغرافي في المتصفح. يمكنك التحديد يدوياً على الخريطة.'),
              });
            } else if (err?.code === 3) {
              resolve({
                ok: false,
                status: 'gps_timeout',
                error: tr('انتهت مهلة تحديد الموقع. جرب مرة أخرى أو اختر الموقع يدوياً على الخريطة.'),
              });
            } else {
              resolve({
                ok: false,
                status: 'error',
                error: err?.message || tr('تعذر الحصول على الموقع من المتصفح.'),
              });
            }
          },
          {
            enableHighAccuracy: highAccuracy,
            timeout: timeoutMs,
            maximumAge: highAccuracy ? 15000 : 60000,
          }
        );
      });

    const first = await queryBrowserPosition(true, 10000);
    if (first.ok || first.status === 'permission_denied' || first.status === 'zero_zero') {
      return first;
    }
    return queryBrowserPosition(false, 10000);
  }

  return {
    ok: false,
    status: 'unsupported',
    error: tr('خدمة تحديد الموقع غير مدعومة على هذا الجهاز.'),
  };
}

export function parseLatLngCoords(raw: string): { lat: number; lng: number } | null {
  const m = String(raw || '')
    .trim()
    .match(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) return null;
  return { lat, lng };
}

type ReverseGeocodeCacheValue = {
  expiresAt: number;
  value: { ok: true; address: string; area?: string; city?: string; governorate?: string };
};

const reverseGeocodeCache = new Map<string, ReverseGeocodeCacheValue>();
const REVERSE_GEOCODE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const REVERSE_GEOCODE_CACHE_MAX_ENTRIES = 300;

function rememberReverseGeocode(
  key: string,
  value: ReverseGeocodeCacheValue['value']
) {
  if (reverseGeocodeCache.has(key)) reverseGeocodeCache.delete(key);
  reverseGeocodeCache.set(key, { value, expiresAt: Date.now() + REVERSE_GEOCODE_CACHE_TTL_MS });
  while (reverseGeocodeCache.size > REVERSE_GEOCODE_CACHE_MAX_ENTRIES) {
    const oldestKey = reverseGeocodeCache.keys().next().value;
    if (!oldestKey) break;
    reverseGeocodeCache.delete(oldestKey);
  }
}

export async function reverseGeocodeCoords(
  lat: number,
  lng: number,
  apiBaseUrl = ''
): Promise<
  | { ok: true; address: string; area?: string; city?: string; governorate?: string }
  | { ok: false; quotaExceeded?: boolean; error: string }
> {
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180 ||
    (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001)
  ) {
    return { ok: false, error: tr('إحداثيات الموقع غير صالحة أو تساوي (0, 0). يرجى اختيار موقع حقيقي.') };
  }
  const cleanBase = String(apiBaseUrl || '').replace(/\/+$/, '');
  const cacheKey = `${cleanBase}|${getActiveLanguage()}|${lat.toFixed(5)},${lng.toFixed(5)}`;
  const cached = reverseGeocodeCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    reverseGeocodeCache.delete(cacheKey);
    reverseGeocodeCache.set(cacheKey, cached);
    return cached.value;
  }
  if (cached) reverseGeocodeCache.delete(cacheKey);

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      error: tr('الجهاز غير متصل بالإنترنت؛ تم حفظ الإحداثيات فقط ويمكنك كتابة العنوان يدوياً.'),
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const proxyRes = await fetch(
      `${cleanBase}/api/maps/reverse-geocode?lat=${encodeURIComponent(String(lat))}&lng=${encodeURIComponent(String(lng))}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      }
    ).catch(() => null);

    if (proxyRes) {
      const proxyJson: any = await proxyRes.json().catch(() => null);
      if (proxyRes.ok && proxyJson?.ok && proxyJson.address) {
        const value = {
          ok: true as const,
          address: String(proxyJson.address),
          area: proxyJson.area ? String(proxyJson.area) : undefined,
          city: proxyJson.city ? String(proxyJson.city) : undefined,
          governorate: proxyJson.governorate ? String(proxyJson.governorate) : undefined,
        };
        rememberReverseGeocode(cacheKey, value);
        return value;
      }
      if (proxyJson?.quotaExceeded && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded', { detail: { reason: 'reverse-geocode-429' } }));
        return {
          ok: false,
          quotaExceeded: true,
          error: proxyJson.error || tr('تم تجاوز حصة خدمة الخرائط المجانية.'),
        };
      }
    }

    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
      String(lat)
    )}&lon=${encodeURIComponent(String(lng))}&accept-language=${getActiveLanguage()}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        ok: false,
        error: tr('تعذر تحويل الإحداثيات لعنوان تلقائياً الآن؛ تم حفظ الإحداثيات ويمكنك كتابة العنوان يدوياً.', 'Could not reverse-geocode coordinates right now; coordinates saved and you can enter address manually.'),
      };
    }
    const json: any = await res.json().catch(() => null);
    const addrObj = json?.address && typeof json.address === 'object' ? json.address : {};
    const area =
      String(
        addrObj.suburb ||
          addrObj.neighbourhood ||
          addrObj.city_district ||
          addrObj.town ||
          addrObj.village ||
          addrObj.city ||
          ''
      ).trim() || undefined;
    const city =
      String(addrObj.city || addrObj.town || addrObj.county || addrObj.state_district || '').trim() || undefined;

    const parts = [
      addrObj.road,
      addrObj.neighbourhood || addrObj.suburb,
      addrObj.city || addrObj.town || addrObj.village,
      addrObj.state,
    ]
      .map((p) => String(p || '').trim())
      .filter(Boolean);

    const address =
      parts.length > 0
        ? Array.from(new Set(parts)).join(getActiveLanguage() === 'en' ? ', ' : '، ')
        : String(json?.display_name || '').trim();

    if (!address) {
      return {
        ok: false,
        error: tr('لم تُرجع خدمة الخرائط عنواناً وصفياً لهذه الإحداثيات؛ يمكنك كتابة العنوان يدوياً.', 'The map service did not return a descriptive address for these coordinates; you can enter the address manually.'),
      };
    }
    const governorate =
      String(addrObj.state || addrObj.governorate || addrObj.province || addrObj.region || '').trim() || undefined;
    const value = { ok: true as const, address, area, city, governorate };
    rememberReverseGeocode(cacheKey, value);
    return value;
  } catch {
    return {
      ok: false,
      error: tr('تعذر جلب العنوان من الخرائط (انتهت المهلة أو تعذر الاتصال)؛ تم الاحتفاظ بالإحداثيات فقط.', 'Could not fetch address from maps (timeout or network error); coordinates kept.'),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function saveAndShareDocument(params: {
  filename: string;
  content: string;
  mimeType: string;
  title: string;
  isBase64?: boolean;
}): Promise<{ ok: boolean; error?: string }> {
  const safeName = params.filename.replace(/[^\w.\-\u0600-\u06FF]/g, '_');

  if (!isNativeCapacitor()) {
    try {
      const blob = params.isBase64
        ? new Blob([Uint8Array.from(atob(params.content), (c) => c.charCodeAt(0))], { type: params.mimeType })
        : new Blob([params.content], { type: params.mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = safeName;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || tr('تعذر حفظ الملف') };
    }
  }

  try {
    const written = await Filesystem.writeFile({
      path: safeName,
      data: params.content,
      directory: Directory.Cache,
      encoding: params.isBase64 ? undefined : Encoding.UTF8,
      recursive: true,
    });

    await Share.share({
      title: params.title,
      text: params.title,
      url: written.uri,
      dialogTitle: params.title,
    });
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || tr('تعذر مشاركة أو حفظ المستند على الهاتف') };
  }
}

let notificationPermissionAsked = false;

export async function notifyLocal(params: {
  id: number;
  title: string;
  body: string;
  extra?: Record<string, any>;
}): Promise<void> {
  if (!isNativeCapacitor()) return;
  try {
    let status = await LocalNotifications.checkPermissions();
    if (status.display !== 'granted' && !notificationPermissionAsked) {
      notificationPermissionAsked = true;
      status = await LocalNotifications.requestPermissions();
    }
    if (status.display !== 'granted') return;

    await LocalNotifications.schedule({
      notifications: [
        {
          id: Math.abs(params.id) % 2147483000 || Math.floor(Date.now() % 2000000000),
          title: params.title,
          body: params.body,
          schedule: { at: new Date(Date.now() + 250) },
          extra: params.extra || {},
        },
      ],
    });
  } catch {
    // non-fatal on unsupported emulators
  }
}

export function subscribeNetworkStatus(
  onStatusChange: (connected: boolean) => void
): () => void {
  let active = true;
  let listenerHandle: { remove: () => Promise<void> } | null = null;

  const handleOnline = () => {
    if (active) onStatusChange(true);
  };
  const handleOffline = () => {
    if (active) onStatusChange(false);
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
  }

  if (isNativeCapacitor()) {
    Network.getStatus()
      .then((status) => {
        if (active) onStatusChange(Boolean(status.connected));
      })
      .catch(() => {});

    Network.addListener('networkStatusChange', (status) => {
      if (active) onStatusChange(Boolean(status.connected));
    })
      .then((handle) => {
        if (!active) {
          handle.remove().catch(() => {});
        } else {
          listenerHandle = handle;
        }
      })
      .catch(() => {});
  }

  return () => {
    active = false;
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    }
    if (listenerHandle) {
      listenerHandle.remove().catch(() => {});
    }
  };
}

export function subscribeAppForeground(onForeground: () => void): () => void {
  let active = true;
  let capHandle: { remove: () => Promise<void> } | null = null;

  const trigger = () => {
    if (active) onForeground();
  };

  const handleVisibility = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      trigger();
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('focus', trigger);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibility);
  }

  if (isNativeCapacitor()) {
    CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (active && isActive) {
        trigger();
      }
    })
      .then((h) => {
        if (!active) {
          h.remove().catch(() => {});
        } else {
          capHandle = h;
        }
      })
      .catch(() => {});
  }

  return () => {
    active = false;
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', trigger);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibility);
    }
    if (capHandle) {
      capHandle.remove().catch(() => {});
    }
  };
}

export function registerAndroidBackButton(handler: () => boolean | void): () => void {
  if (!isNativeCapacitor() || getNativePlatform() !== 'android') {
    return () => {};
  }

  let active = true;
  let handle: { remove: () => Promise<void> } | null = null;

  CapacitorApp.addListener('backButton', ({ canGoBack }) => {
    const handled = handler();
    if (handled === true) return;
    if (canGoBack && typeof window !== 'undefined') {
      window.history.back();
    } else {
      CapacitorApp.minimizeApp().catch(() => {});
    }
  })
    .then((h) => {
      if (!active) {
        h.remove().catch(() => {});
      } else {
        handle = h;
      }
    })
    .catch(() => {});

  return () => {
    active = false;
    if (handle) {
      handle.remove().catch(() => {});
    }
  };
}

export const DEVICE_ID_STORAGE_KEY = 'awlad_selim_device_id';
let persistentDeviceIdCache = '';

export function getOrCreatePersistentDeviceId(): string {
  if (persistentDeviceIdCache) return persistentDeviceIdCache;
  let existing = '';
  try { existing = localStorage.getItem(DEVICE_ID_STORAGE_KEY)?.trim() || ''; } catch { /* legacy copy unavailable */ }
  const deviceId = existing.length >= 8 ? existing :
    (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `DEV-${crypto.randomUUID()}`
      : `DEV-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
  persistentDeviceIdCache = deviceId;
  // Keep the synchronous API used by offline operation IDs, but persist only
  // to the authoritative SQLite preferences store. Retain the legacy value
  // until that write succeeds.
  void setPref(DEVICE_ID_STORAGE_KEY, deviceId).then(() => {
    try { localStorage.removeItem(DEVICE_ID_STORAGE_KEY); } catch { /* verified SQLite copy remains authoritative */ }
  }).catch((error) => {
    console.error('[TEJARTY] Could not persist device identity in SQLite:', error);
  });
  return deviceId;
}

export function getClientDeviceDescriptor(): {
  deviceId: string;
  deviceType: 'windows' | 'android' | 'ios' | 'web';
  deviceName: string;
  osVersion: string;
  appVersion: string;
} {
  const deviceId = getOrCreatePersistentDeviceId();
  const capPlatform = getNativePlatform();
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isElectronDesktop = typeof window !== 'undefined' && Boolean((window as any).awladDesktop?.isElectron);

  let deviceType: 'windows' | 'android' | 'ios' | 'web' = 'web';
  if (capPlatform === 'android' || /android/i.test(ua)) deviceType = 'android';
  else if (capPlatform === 'ios' || /iphone|ipad|ipod/i.test(ua)) deviceType = 'ios';
  else if (isElectronDesktop || /windows/i.test(ua)) deviceType = 'windows';

  let deviceName = tr('متصفح الويب');
  if (deviceType === 'windows') {
    deviceName = isElectronDesktop ? tr('كمبيوتر المحل (Windows Desktop)') : tr('جهاز Windows');
  } else if (deviceType === 'android') {
    deviceName = isNativeCapacitor() ? tr('تطبيق Android (تجارتي ستور)') : tr('هاتف Android');
  } else if (deviceType === 'ios') {
    deviceName = isNativeCapacitor() ? tr('تطبيق iPhone (تجارتي ستور)') : tr('هاتف iPhone / iPad');
  }

  return {
    deviceId,
    deviceType,
    deviceName,
    osVersion: ua.slice(0, 75),
    appVersion: '3.0.0',
  };
}

export function hasCameraMediaSupport(): boolean {
  return typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
}

export async function requestCameraStreamForQr(): Promise<
  | { ok: true; stream: MediaStream }
  | { ok: false; reason: 'unsupported' | 'permission_denied' | 'no_camera' | 'busy' | 'unknown'; error: string }
> {
  if (!hasCameraMediaSupport()) {
    return {
      ok: false,
      reason: 'unsupported',
      error: tr('الكاميرا غير متاحة في هذا المتصفح/الجهاز. يمكنك رفع صورة QR أو لصق الرابط.'),
    };
  }

  try {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
    } catch (constraintErr: any) {
      const errName = String(constraintErr?.name || '');
      if (
        errName === 'OverconstrainedError' ||
        errName === 'ConstraintNotSatisfiedError' ||
        errName === 'NotFoundError'
      ) {
        stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
      } else {
        throw constraintErr;
      }
    }
    return { ok: true, stream };
  } catch (err: any) {
    const errName = String(err?.name || '');
    if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
      return {
        ok: false,
        reason: 'permission_denied',
        error: tr(
          'تم رفض إذن الكاميرا. اسمح للتطبيق باستخدام الكاميرا عند المطالبة (أو فعّل الإذن من إعدادات التطبيق في الهاتف إذا سبق الرفض نهائياً)، أو استخدم "رفع صورة QR" أو "لصق رابط الدعوة".',
          'Camera permission was denied. Please allow camera access when prompted (or enable it in device settings), or use "Upload QR Image" or "Paste Invite Link".'
        ),
      };
    }
    if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
      return {
        ok: false,
        reason: 'no_camera',
        error: tr(
          'لم يتم العثور على كاميرا متاحة على هذا الجهاز. يمكنك رفع صورة رمز QR أو لصق رابط الدعوة.',
          'No camera found on this device. You can upload a QR image or paste the invite link.'
        ),
      };
    }
    if (errName === 'NotReadableError' || errName === 'TrackStartError') {
      return {
        ok: false,
        reason: 'busy',
        error: tr(
          'الكاميرا مستخدمة حالياً بواسطة تطبيق آخر. أغلقه وأعد المحاولة أو الصق رابط الدعوة.',
          'Camera is currently in use by another application. Close it and try again, or paste the invite link.'
        ),
      };
    }
    return {
      ok: false,
      reason: 'unknown',
      error: tr(
        'تعذر تشغيل الكاميرا على هذا الجهاز. يمكنك رفع صورة رمز QR أو لصق رابط الدعوة.',
        'Could not start camera on this device. You can upload a QR image or paste the invite link.'
      ),
    };
  }
}

export async function getLaunchDeepLinkUrl(): Promise<string | null> {
  if (!isNativeCapacitor()) return null;
  try {
    const launch = await CapacitorApp.getLaunchUrl();
    const url = launch?.url?.trim();
    return url || null;
  } catch {
    return null;
  }
}

const pendingDeepLinkUrls: string[] = [];
let earlyDeepLinkListenerStarted = false;
let activeDeepLinkDispatcher: ((url: string) => void) | null = null;

export function initDeepLinkCapture(): void {
  ensureEarlyNativeDeepLinkBuffer();
}

function ensureEarlyNativeDeepLinkBuffer(): void {
  if (earlyDeepLinkListenerStarted || !isNativeCapacitor()) return;
  earlyDeepLinkListenerStarted = true;
  try {
    CapacitorApp.addListener('appUrlOpen', (event) => {
      const clean = String(event?.url || '').trim();
      if (!clean) return;
      if (activeDeepLinkDispatcher) {
        activeDeepLinkDispatcher(clean);
      } else {
        pendingDeepLinkUrls.push(clean);
      }
    }).catch(() => {});
  } catch {
    // ignore in non-native environments
  }
}

export function subscribeDeepLinks(
  onUrl: (url: string) => void,
  options?: { skipInitialLaunchUrl?: boolean }
): () => void {
  if (!isNativeCapacitor()) {
    return () => {};
  }
  ensureEarlyNativeDeepLinkBuffer();

  let active = true;
  let lastUrl = '';
  let lastSeenAt = 0;

  const dispatchUrl = (rawUrl?: string | null) => {
    const clean = String(rawUrl || '').trim();
    if (!active || !clean) return;
    const now = Date.now();
    if (clean === lastUrl && now - lastSeenAt < 4000) return;
    lastUrl = clean;
    lastSeenAt = now;
    onUrl(clean);
  };

  activeDeepLinkDispatcher = dispatchUrl;

  while (pendingDeepLinkUrls.length > 0) {
    const queued = pendingDeepLinkUrls.shift();
    if (queued) dispatchUrl(queued);
  }

  if (!options?.skipInitialLaunchUrl) {
    getLaunchDeepLinkUrl()
      .then((url) => dispatchUrl(url))
      .catch(() => {});
  }

  return () => {
    active = false;
    if (activeDeepLinkDispatcher === dispatchUrl) {
      activeDeepLinkDispatcher = null;
    }
  };
}


