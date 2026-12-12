import { parsePairingInput, type ParsedPairingInput } from '../services/discovery';
import { isLoopbackServerHost } from '../services/api';
import { isNativeCapacitor } from '../services/native';

export type ScanMode = 'qr' | 'barcode';

export function validateQrPayloadStrict(rawText: string): {
  valid: boolean;
  parsed?: ParsedPairingInput;
  error?: string;
} {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    return { valid: false, error: 'رمز QR فارغ.' };
  }
  const parsed = parsePairingInput(trimmed);
  if (!parsed || !parsed.token || parsed.token.length < 10) {
    return {
      valid: false,
      error: 'رمز QR غير صالح أو لا يخص برنامج شركة المستقبل لتجارة الجملة.',
    };
  }
  if (parsed.rawFormat === 'json' || parsed.rawFormat === 'deeplink' || parsed.rawFormat === 'http_url') {
    if (!parsed.serverUrl) {
      return {
        valid: false,
        error: 'رمز QR لا يحتوي على عنوان سيرفر صالح.',
      };
    }
    const hasNonLoopbackFallback = Array.isArray(parsed.lanUrls)
      ? parsed.lanUrls.some((u) => Boolean(u) && !isLoopbackServerHost(u))
      : false;
    if (isNativeCapacitor() && isLoopbackServerHost(parsed.serverUrl) && !hasNonLoopbackFallback) {
      return {
        valid: false,
        error:
          'رمز QR يحتوي على عنوان محلي 127.0.0.1 لا يصلح للهاتف — أعد توليد الرمز من شاشة Windows بعد الاتصال بالـ Wi-Fi.',
      };
    }
  }
  return { valid: true, parsed };
}

export function isValidScannedPayload(rawText: string, mode: ScanMode): boolean {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return false;

  if (mode === 'qr') {
    return validateQrPayloadStrict(trimmed).valid;
  }

  // Product barcode or internal code: printable string without control characters
  if (trimmed.length < 2 || trimmed.length > 128) return false;
  return !/[\u0000-\u001F\u007F\r\n]/.test(trimmed);
}

export interface ScanStabilityTracker {
  pushFrame: (
    rawText: string,
    mode: ScanMode,
    nowMs?: number
  ) =>
    | { status: 'confirmed'; value: string; elapsedMs: number; hits: number }
    | {
        status: 'stabilizing';
        value: string;
        hits: number;
        requiredHits: number;
        elapsedMs: number;
        minHoldMs: number;
        progress: number;
      }
    | { status: 'invalid_format'; value: string; reason?: string };
  reset: () => void;
}

export function createScanStabilityTracker(options: {
  requiredHits?: number;
  windowMs?: number;
  minHoldMs?: number;
} = {}): ScanStabilityTracker {
  const requiredHits = Math.max(1, Number(options.requiredHits || 2));
  const windowMs = Math.max(300, Number(options.windowMs || 1500));
  const minHoldMs = Math.max(0, Number(options.minHoldMs ?? 0));

  let lastValue = '';
  let hits = 0;
  let firstTimestamp = 0;
  let lastTimestamp = 0;

  return {
    pushFrame(rawText: string, mode: ScanMode, nowMs = Date.now()) {
      const cleaned = String(rawText || '').trim();
      if (mode === 'qr') {
        const strictRes = validateQrPayloadStrict(cleaned);
        if (!strictRes.valid) {
          hits = 0;
          lastValue = '';
          firstTimestamp = 0;
          lastTimestamp = 0;
          return { status: 'invalid_format', value: cleaned, reason: strictRes.error };
        }
      } else if (!isValidScannedPayload(cleaned, mode)) {
        hits = 0;
        lastValue = '';
        firstTimestamp = 0;
        lastTimestamp = 0;
        return { status: 'invalid_format', value: cleaned };
      }

      if (cleaned === lastValue && nowMs - lastTimestamp <= windowMs) {
        hits += 1;
      } else {
        lastValue = cleaned;
        hits = 1;
        firstTimestamp = nowMs;
      }
      lastTimestamp = nowMs;

      const elapsedMs = Math.max(0, nowMs - firstTimestamp);
      const hitRatio = Math.min(1, hits / requiredHits);
      const holdRatio = minHoldMs > 0 ? Math.min(1, elapsedMs / minHoldMs) : 1;
      const progress = Math.min(100, Math.round(Math.min(hitRatio, holdRatio) * 100));

      if (hits >= requiredHits && elapsedMs >= minHoldMs) {
        return { status: 'confirmed', value: cleaned, elapsedMs, hits };
      }
      return {
        status: 'stabilizing',
        value: cleaned,
        hits,
        requiredHits,
        elapsedMs,
        minHoldMs,
        progress,
      };
    },
    reset() {
      lastValue = '';
      hits = 0;
      firstTimestamp = 0;
      lastTimestamp = 0;
    },
  };
}
