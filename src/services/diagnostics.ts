export type DiagnosticCategory = 'app_event' | 'network_error' | 'sync_issue' | 'auth';
export type DiagnosticSeverity = 'info' | 'warning' | 'error';

export interface DiagnosticLogEntry {
  id: string;
  timestamp: string;
  category: DiagnosticCategory;
  severity: DiagnosticSeverity;
  source: string;
  message: string;
  details?: Record<string, unknown>;
}

const DIAGNOSTICS_STORAGE_KEY = 'awlad_selim_diagnostic_logs_v1';
const MAX_DIAGNOSTIC_ENTRIES = 300;
const SENSITIVE_KEY_RE = /token|password|secret|authorization|cookie|refresh|pin|credential|apikey|api_key/i;
const BEARER_JWT_RE = /Bearer\s+[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+(?:\.[A-Za-z0-9\-_=]+)?/gi;
const RAW_JWT_RE = /\beyJ[A-Za-z0-9\-_]{8,}\.[A-Za-z0-9\-_]{8,}\.[A-Za-z0-9\-_]{4,}\b/g;
const QUERY_SECRET_RE = /([?&](?:pair_token|token|access_token|refresh_token|password|secret)=)([^&\s]+)/gi;

const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // ignore listener failures
    }
  }
}

export function redactDiagnosticString(value: string): string {
  return String(value ?? '')
    .replace(BEARER_JWT_RE, 'Bearer [REDACTED]')
    .replace(RAW_JWT_RE, '[REDACTED_JWT]')
    .replace(QUERY_SECRET_RE, '$1[REDACTED]');
}

export function redactDiagnosticData<T>(input: T, depth = 0): T {
  if (input === null || input === undefined) return input;
  if (depth > 5) return '[TRUNCATED]' as unknown as T;

  if (typeof input === 'string') {
    return redactDiagnosticString(input) as unknown as T;
  }
  if (typeof input === 'number' || typeof input === 'boolean') {
    return input;
  }
  if (input instanceof Error) {
    return {
      name: input.name,
      message: redactDiagnosticString(input.message || ''),
    } as unknown as T;
  }
  if (Array.isArray(input)) {
    return input.slice(0, 30).map((item) => redactDiagnosticData(item, depth + 1)) as unknown as T;
  }
  if (typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactDiagnosticData(val, depth + 1);
      }
    }
    return out as T;
  }
  return String(input) as unknown as T;
}

let cachedEntries: DiagnosticLogEntry[] = [];
let diagnosticsHydration: Promise<void> | null = null;
let diagnosticsHydrationError: unknown = null;
let diagnosticsRetryAfter = 0;
let diagnosticsLastFailureLogAt = 0;
const DIAGNOSTICS_RETRY_COOLDOWN_MS = 5_000;
let diagnosticsWriteQueue: Promise<void> = Promise.resolve();
let diagnosticsMutationVersion = 0;

function mergeDiagnosticEntries(primary: DiagnosticLogEntry[], secondary: DiagnosticLogEntry[]): DiagnosticLogEntry[] {
  const byId = new Map<string, DiagnosticLogEntry>();
  for (const entry of [...primary, ...secondary]) {
    if (entry && typeof entry.id === 'string') byId.set(entry.id, entry);
  }
  return [...byId.values()]
    .sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')))
    .slice(0, MAX_DIAGNOSTIC_ENTRIES);
}

async function persistDiagnostics(entries: DiagnosticLogEntry[]): Promise<void> {
  const { setKV } = await import('./localDb');
  await setKV('diagnostics', DIAGNOSTICS_STORAGE_KEY, entries.slice(0, MAX_DIAGNOSTIC_ENTRIES));
}

function reportDiagnosticsStorageFailure(message: string, error: unknown): void {
  const now = Date.now();
  if (now - diagnosticsLastFailureLogAt < DIAGNOSTICS_RETRY_COOLDOWN_MS) return;
  diagnosticsLastFailureLogAt = now;
  console.error(message, error);
}

async function hydrateDiagnostics(): Promise<void> {
  if (diagnosticsHydration) return diagnosticsHydration;
  if (diagnosticsHydrationError && Date.now() < diagnosticsRetryAfter) {
    throw diagnosticsHydrationError;
  }
  const hydrationVersion = diagnosticsMutationVersion;
  diagnosticsHydration = (async () => {
    const { getKV } = await import('./localDb');
    const stored = await getKV<DiagnosticLogEntry[]>('diagnostics', DIAGNOSTICS_STORAGE_KEY);
    if (Array.isArray(stored)) {
      // If clearDiagnostics() or logDiagnostic() ran while the read was in
      // flight, the caller's newer in-memory state wins over this stale snapshot.
      if (hydrationVersion === diagnosticsMutationVersion) {
        cachedEntries = mergeDiagnosticEntries(stored, cachedEntries);
      }
      return;
    }
    // Legacy localStorage is import-only. Keep it until SQLite confirms the write.
    let legacy: DiagnosticLogEntry[] = [];
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(DIAGNOSTICS_STORAGE_KEY) : null;
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) legacy = parsed.slice(0, MAX_DIAGNOSTIC_ENTRIES);
    } catch {
      // Preserve malformed legacy data for manual recovery.
    }
    if (legacy.length) {
      const merged = mergeDiagnosticEntries(legacy, cachedEntries);
      await persistDiagnostics(merged);
      const verified = await getKV<DiagnosticLogEntry[]>('diagnostics', DIAGNOSTICS_STORAGE_KEY);
      if (!Array.isArray(verified) || JSON.stringify(verified) !== JSON.stringify(merged)) {
        throw new Error('SQLite diagnostics migration read-back did not match; legacy source was retained.');
      }
      cachedEntries = verified;
      try { localStorage.removeItem(DIAGNOSTICS_STORAGE_KEY); } catch { /* legacy cleanup is best effort */ }
    }
  })().then(() => {
    diagnosticsHydrationError = null;
    diagnosticsRetryAfter = 0;
  }).catch((error) => {
    diagnosticsHydration = null;
    diagnosticsHydrationError = error;
    diagnosticsRetryAfter = Date.now() + DIAGNOSTICS_RETRY_COOLDOWN_MS;
    throw error;
  });
  return diagnosticsHydration;
}

function enqueueDiagnosticsWrite(entries: DiagnosticLogEntry[]): void {
  const snapshot = entries.slice(0, MAX_DIAGNOSTIC_ENTRIES);
  diagnosticsWriteQueue = diagnosticsWriteQueue.then(async () => {
    await hydrateDiagnostics();
    await persistDiagnostics(snapshot);
  }).catch((error) => {
    // Keep the in-memory entries visible, but never write to a JSON/localStorage fallback.
    reportDiagnosticsStorageFailure('[TEJARTY] SQLite diagnostics persistence failed:', error);
  });
}

export function logDiagnostic(params: {
  category: DiagnosticCategory;
  severity: DiagnosticSeverity;
  source: string;
  message: string;
  details?: Record<string, unknown>;
}): DiagnosticLogEntry {
  const entry: DiagnosticLogEntry = {
    id: `DIAG-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    category: params.category,
    severity: params.severity,
    source: redactDiagnosticString(String(params.source || 'app').trim()),
    message: redactDiagnosticString(String(params.message || '').trim()),
    details: params.details ? redactDiagnosticData(params.details) : undefined,
  };
  diagnosticsMutationVersion += 1;
  cachedEntries = [entry, ...cachedEntries].slice(0, MAX_DIAGNOSTIC_ENTRIES);
  enqueueDiagnosticsWrite(cachedEntries);
  void hydrateDiagnostics().then(() => {
    if (cachedEntries.length) enqueueDiagnosticsWrite(cachedEntries);
  }).catch((error) => reportDiagnosticsStorageFailure('[TEJARTY] SQLite diagnostics initialization failed:', error));
  notifyListeners();
  return entry;
}

export function getDiagnostics(): DiagnosticLogEntry[] {
  void hydrateDiagnostics().then(() => notifyListeners()).catch((error) => {
    reportDiagnosticsStorageFailure('[TEJARTY] SQLite diagnostics read failed:', error);
  });
  return cachedEntries.slice(0, MAX_DIAGNOSTIC_ENTRIES);
}

export function clearDiagnostics(): void {
  diagnosticsMutationVersion += 1;
  cachedEntries = [];
  diagnosticsWriteQueue = diagnosticsWriteQueue.then(async () => {
    const { removeKV } = await import('./localDb');
    await removeKV('diagnostics', DIAGNOSTICS_STORAGE_KEY);
    try { localStorage.removeItem(DIAGNOSTICS_STORAGE_KEY); } catch { /* legacy cleanup */ }
  }).catch((error) => reportDiagnosticsStorageFailure('[TEJARTY] SQLite diagnostics clear failed:', error));
  notifyListeners();
}

// Tests and controlled shutdowns can wait for fire-and-forget persistence to finish
// before the authoritative SQLite connection is closed or replaced.
export async function flushDiagnosticsStorage(): Promise<void> {
  await diagnosticsWriteQueue;
  if (diagnosticsHydration) await diagnosticsHydration;
  await diagnosticsWriteQueue;
}

export function subscribeDiagnostics(callback: () => void): () => void {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

export function formatDiagnosticsExport(): string {
  const entries = getDiagnostics();
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      count: entries.length,
      entries,
    },
    null,
    2
  );
}
