import { getNativeLocalSqlitePlugin, getNativePlatform } from './native';
import { getBrowserSqliteDriver } from './sqliteWebClient';

export interface SqliteTransactionStep {
  sql: string;
  params?: any[];
  kind?: 'query' | 'queryOne' | 'execute';
}

export interface SqliteDiagnostics {
  engine: 'electron:sqlite' | 'android:sqlite' | 'custom:sqlite' | 'web:sqlite-opfs-sahpool';
  dbPath?: string;
  backupsDir?: string;
  schemaVersion?: number;
  sizeBytes?: number;
  counts?: Record<string, number>;
  pendingOutbox?: number;
}

export interface SqliteDriverAdapter {
  engineName: 'electron:sqlite' | 'android:sqlite' | 'custom:sqlite' | 'web:sqlite-opfs-sahpool';
  query: (sql: string, params?: any[]) => Promise<any[]>;
  queryOne: (sql: string, params?: any[]) => Promise<any | null>;
  execute: (sql: string, params?: any[]) => Promise<{ changes: number }>;
  runTransaction: (steps: SqliteTransactionStep[]) => Promise<any[]>;
  kvGet: <T = any>(namespace: string, key: string) => Promise<T | null>;
  kvSet: <T = any>(namespace: string, key: string, value: T) => Promise<void>;
  kvRemove: (namespace: string, key: string) => Promise<void>;
  writeMedia?: (mediaKey: string, dataUrl: string) => Promise<void>;
  readMedia?: (mediaKey: string) => Promise<string | null>;
  getDiagnostics: () => Promise<SqliteDiagnostics>;
}


/**
 * Split comma-delimited SQL fragments without breaking quoted strings or
 * nested expressions. Used only by the conservative Android UPSERT adapter.
 */
function splitSqlList(source: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quote) {
      if (char === quote) {
        if (source[i + 1] === quote) i += 1;
        else quote = null;
      } else if (char === '\\\\' && i + 1 < source.length) {
        i += 1;
      }
      continue;
    }
    if (char === "'" || char === '"' || char === '`') quote = char;
    else if (char === '(') depth += 1;
    else if (char === ')') depth = Math.max(0, depth - 1);
    else if (char === ',' && depth === 0) {
      parts.push(source.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = source.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

/**
 * Android's platform SQLite on older OS releases predates UPSERT (3.24.0).
 * Expand the simple INSERT ... ON CONFLICT(id) DO UPDATE forms into UPDATE
 * followed by INSERT OR IGNORE. Both statements remain in the caller's native
 * transaction, preserving atomicity without REPLACE's delete/insert side effects.
 */
function readSqlParenthesized(source: string, openIndex: number): { value: string; end: number } | null {
  if (source[openIndex] !== '(') return null;
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIndex; i < source.length; i += 1) {
    const char = source[i];
    if (quote) {
      if (char === quote) {
        if (source[i + 1] === quote) i += 1;
        else quote = null;
      } else if (char === '\\' && i + 1 < source.length) i += 1;
      continue;
    }
    if (char === "'" || char === '"' || char === '\`') quote = char;
    else if (char === '[') quote = ']';
    else if (char === ']') quote = null;
    else if (char === '(') depth += 1;
    else if (char === ')') {
      depth -= 1;
      if (depth === 0) return { value: source.slice(openIndex + 1, i), end: i + 1 };
    }
  }
  return null;
}

function expandAndroidSqliteUpsert(step: SqliteTransactionStep): SqliteTransactionStep[] {
  const sql = String(step.sql || '').trim();
  const prefix = sql.match(/^INSERT\s+INTO\s+([A-Za-z_][\w]*)\s*/i);
  if (!prefix) return [step];
  const table = prefix[1];
  let cursor = prefix[0].length;
  const columnsGroup = readSqlParenthesized(sql, cursor);
  if (!columnsGroup) return [step];
  cursor = columnsGroup.end;
  const valuesPrefix = sql.slice(cursor).match(/^\s*VALUES\s*/i);
  if (!valuesPrefix) return [step];
  cursor += valuesPrefix[0].length;
  const valuesGroup = readSqlParenthesized(sql, cursor);
  if (!valuesGroup) return [step];
  cursor = valuesGroup.end;
  const conflictPrefix = sql.slice(cursor).match(/^\s*ON\s+CONFLICT\s*/i);
  if (!conflictPrefix) return [step];
  cursor += conflictPrefix[0].length;
  const conflictGroup = readSqlParenthesized(sql, cursor);
  if (!conflictGroup) return [step];
  const conflictParts = splitSqlList(conflictGroup.value);
  if (conflictParts.length !== 1 || !/^[A-Za-z_][\w]*$/.test(conflictParts[0])) return [step];
  const conflictColumn = conflictParts[0];
  cursor = conflictGroup.end;
  const updatePrefix = sql.slice(cursor).match(/^\s*DO\s+UPDATE\s+SET\s+/i);
  if (!updatePrefix) return [step];
  const rawAssignments = sql.slice(cursor + updatePrefix[0].length);
  if (!rawAssignments) return [step];
  const rawColumns = columnsGroup.value;
  const rawValues = valuesGroup.value;
  const columns = splitSqlList(rawColumns).map((v) => v.trim().replace(/^[`"\[]|[`"\]]$/g, ''));
  const values = splitSqlList(rawValues);
  const params = step.params || [];
  if (columns.length !== values.length) {
    throw new Error(`Unsupported SQLite UPSERT shape for ${table}: column/value count mismatch`);
  }

  const parameterByColumn = new Map<string, any>();
  let parameterIndex = 0;
  for (let i = 0; i < columns.length; i += 1) {
    if (values[i] === '?') {
      if (parameterIndex >= params.length) {
        throw new Error(`Unsupported SQLite UPSERT shape for ${table}: missing bound value for ${columns[i]}`);
      }
      parameterByColumn.set(columns[i].toLowerCase(), params[parameterIndex++]);
    }
  }
  if (parameterIndex !== params.length) {
    throw new Error(`Unsupported SQLite UPSERT shape for ${table}: bound parameter count mismatch`);
  }
  const conflictValue = parameterByColumn.get(conflictColumn.toLowerCase());
  if (conflictValue === undefined || !columns.some((column) => column.toLowerCase() === conflictColumn.toLowerCase())) {
    throw new Error(`Unsupported SQLite UPSERT shape for ${table}: missing conflict key value`);
  }

  const assignments = splitSqlList(rawAssignments).map((part) => {
    const excludedAssignment = part.trim().match(/^([A-Za-z_][\w]*)\s*=\s*excluded\.([A-Za-z_][\w]*)$/i);
    if (excludedAssignment) return { target: excludedAssignment[1], source: excludedAssignment[2], literal: null };
    const literalAssignment = part.trim().match(/^([A-Za-z_][\w]*)\s*=\s*(NULL|-?\d+(?:\.\d+)?|'(?:''|[^'])*')$/i);
    if (literalAssignment) return { target: literalAssignment[1], source: null, literal: literalAssignment[2] };
    throw new Error(`Unsupported SQLite UPSERT assignment for ${table}: ${part}`);
  });

  const updateParams: any[] = [];
  const updateSql = `UPDATE ${table} SET ${assignments.map(({ target, source, literal }) => {
    if (source) {
      const index = columns.findIndex((column) => column.toLowerCase() === source.toLowerCase());
      if (index < 0 || values[index] !== '?') throw new Error(`Unsupported SQLite UPSERT source column for ${table}: ${source}`);
      let priorParams = 0;
      for (let i = 0; i < index; i += 1) if (values[i] === '?') priorParams += 1;
      updateParams.push(params[priorParams]);
      return `${target} = ?`;
    }
    return `${target} = ${literal}`;
  }).join(', ')} WHERE ${conflictColumn} = ?`;
  updateParams.push(conflictValue);

  const insertSql = `INSERT OR IGNORE INTO ${table} (${rawColumns}) VALUES (${rawValues})`;
  return [
    { kind: 'execute', sql: updateSql, params: updateParams },
    { kind: 'execute', sql: insertSql, params },
  ];
}

let customDriverAdapter: SqliteDriverAdapter | null = null;

export function registerCustomSqliteDriver(adapter: SqliteDriverAdapter | null): void {
  customDriverAdapter = adapter;
}

export function getActiveSqliteDriver(): SqliteDriverAdapter | null {
  if (customDriverAdapter) {
    return customDriverAdapter;
  }

  if (typeof window !== 'undefined' && window.awladDesktop?.sqlite) {
    const bridge = window.awladDesktop.sqlite;
    return {
      engineName: 'electron:sqlite',
      async query(sql: string, params: any[] = []) {
        const res = await bridge.query(sql, params);
        if (!res?.ok) throw new Error(res?.error || 'Electron SQLite query failed');
        if (!Array.isArray(res.rows)) throw new Error('Electron SQLite query returned an invalid result');
        return res.rows;
      },
      async queryOne(sql: string, params: any[] = []) {
        const res = await bridge.queryOne(sql, params);
        if (!res?.ok) throw new Error(res?.error || 'Electron SQLite queryOne failed');
        if (!Object.prototype.hasOwnProperty.call(res, 'row')) {
          throw new Error('Electron SQLite queryOne returned an invalid result');
        }
        return res.row ?? null;
      },
      async execute(sql: string, params: any[] = []) {
        const res = await bridge.execute(sql, params);
        if (!res?.ok) throw new Error(res?.error || 'Electron SQLite execute failed');
        const changes = Number(res.changes);
        if (!Number.isFinite(changes) || changes < 0) {
          throw new Error('Electron SQLite execute returned an invalid change count');
        }
        return { changes };
      },
      async runTransaction(steps: SqliteTransactionStep[]) {
        const res = await bridge.runTransaction(steps);
        if (!res?.ok) throw new Error(res?.error || 'Electron SQLite transaction failed');
        if (!Array.isArray(res.results)) {
          throw new Error('Electron SQLite transaction returned an invalid result');
        }
        return res.results;
      },
      async kvGet<T = any>(namespace: string, key: string): Promise<T | null> {
        const res = await bridge.kvGet(namespace, key);
        if (!res?.ok) throw new Error(res?.error || 'Electron SQLite kvGet failed');
        if (!Object.prototype.hasOwnProperty.call(res, 'value')) {
          throw new Error('Electron SQLite kvGet returned an invalid result');
        }
        if (res.value !== undefined && res.value !== null) return res.value as T;

        // One-way compatibility import: older Electron releases stored some
        // offline snapshots/auth envelopes as individually encrypted files.
        // The main-process bridge decrypts and copies a hit into this same
        // SQLite database; it is not a separate operational store.
        const legacyBridge = (window as any).awladDesktop?.offlineDb;
        if (legacyBridge && typeof legacyBridge.get === 'function') {
          const legacy = await legacyBridge.get(namespace, key);
          if (!legacy?.ok) throw new Error(legacy?.error || 'Electron encrypted offline KV migration failed');
          return legacy.value === undefined || legacy.value === null ? null : (legacy.value as T);
        }
        return null;
      },
      async kvSet<T = any>(namespace: string, key: string, value: T): Promise<void> {
        const res = await bridge.kvSet(namespace, key, value);
        if (!res?.ok) throw new Error(res?.error || 'Electron SQLite kvSet failed');
      },
      async kvRemove(namespace: string, key: string): Promise<void> {
        const res = await bridge.kvRemove(namespace, key);
        if (!res?.ok) throw new Error(res?.error || 'Electron SQLite kvRemove failed');
      },
      async writeMedia(mediaKey: string, dataUrl: string): Promise<void> {
        const res = await bridge.writeMedia(mediaKey, dataUrl);
        if (!res?.ok) throw new Error('Electron SQLite media write failed');
      },
      async readMedia(mediaKey: string): Promise<string | null> {
        const res = await bridge.readMedia(mediaKey);
        if (!res?.ok) throw new Error(res?.error || 'Electron SQLite media read failed');
        if (res.dataUrl === undefined || res.dataUrl === null || res.dataUrl === '') return null;
        if (typeof res.dataUrl !== 'string') throw new Error('Electron SQLite media read returned an invalid result');
        return res.dataUrl;
      },
      async getDiagnostics(): Promise<SqliteDiagnostics> {
        const res = await bridge.getDiagnostics();
        if (!res?.ok) throw new Error(res?.error || 'Electron SQLite diagnostics failed');
        if (!res.diagnostics || typeof res.diagnostics !== 'object' || Array.isArray(res.diagnostics)) {
          throw new Error('Electron SQLite diagnostics returned an invalid result');
        }
        return {
          engine: 'electron:sqlite',
          ...res.diagnostics,
        };
      },
    };
  }

  const androidPlugin = getNativeLocalSqlitePlugin();
  if (androidPlugin) {
    return {
      engineName: 'android:sqlite',
      async query(sql: string, params: any[] = []) {
        const res = await androidPlugin.query({ sql, params });
        if (!res?.ok) throw new Error('Android SQLite query failed');
        if (!Array.isArray(res.rows)) throw new Error('Android SQLite query returned an invalid result');
        return res.rows;
      },
      async queryOne(sql: string, params: any[] = []) {
        const res = await androidPlugin.queryOne({ sql, params });
        if (!res?.ok) throw new Error('Android SQLite queryOne failed');
        if (!Object.prototype.hasOwnProperty.call(res, 'row')) {
          throw new Error('Android SQLite queryOne returned an invalid result');
        }
        return res.row ?? null;
      },
      async execute(sql: string, params: any[] = []) {
        const res = await androidPlugin.execute({ sql, params });
        if (!res?.ok) throw new Error('Android SQLite execute failed');
        const changes = Number(res.changes);
        if (!Number.isFinite(changes) || changes < 0) {
          throw new Error('Android SQLite execute returned an invalid change count');
        }
        return { changes };
      },
      async runTransaction(steps: SqliteTransactionStep[]) {
        const compatibleSteps = steps.flatMap(expandAndroidSqliteUpsert);
        const res = await androidPlugin.runTransaction({ steps: compatibleSteps });
        if (!res?.ok) throw new Error('Android SQLite transaction failed');
        if (!Array.isArray(res.results)) {
          throw new Error('Android SQLite transaction returned an invalid result');
        }
        return res.results;
      },
      async kvGet<T = any>(namespace: string, key: string): Promise<T | null> {
        const res = await androidPlugin.kvGet({ namespace, key });
        if (!res?.ok) throw new Error('Android SQLite kvGet failed');
        if (!Object.prototype.hasOwnProperty.call(res, 'valueJson')) {
          throw new Error('Android SQLite kvGet returned an invalid result');
        }
        if (res.valueJson === undefined || res.valueJson === null || res.valueJson === '') return null;
        if (typeof res.valueJson !== 'string') throw new Error('Android SQLite kvGet returned an invalid value');
        try {
          return JSON.parse(res.valueJson) as T;
        } catch {
          throw new Error('Android SQLite returned malformed stored JSON');
        }
      },
      async kvSet<T = any>(namespace: string, key: string, value: T): Promise<void> {
        const valueJson = JSON.stringify(value === undefined ? null : value);
        const res = await androidPlugin.kvSet({ namespace, key, valueJson });
        if (!res?.ok) throw new Error('Android SQLite kvSet failed');
      },
      async kvRemove(namespace: string, key: string): Promise<void> {
        const res = await androidPlugin.kvRemove({ namespace, key });
        if (!res?.ok) throw new Error('Android SQLite kvRemove failed');
      },
      async writeMedia(mediaKey: string, dataUrl: string): Promise<void> {
        const res = await androidPlugin.writeMedia({ mediaKey, dataUrl });
        if (!res?.ok) throw new Error('Android SQLite media write failed');
      },
      async readMedia(mediaKey: string): Promise<string | null> {
        const res = await androidPlugin.readMedia({ mediaKey });
        if (!res?.ok) throw new Error('Android SQLite media read failed');
        if (res.dataUrl === undefined || res.dataUrl === null || res.dataUrl === '') return null;
        if (typeof res.dataUrl !== 'string') throw new Error('Android SQLite media read returned an invalid result');
        return res.dataUrl;
      },
      async getDiagnostics(): Promise<SqliteDiagnostics> {
        const res = await androidPlugin.getDiagnostics();
        if (!res?.ok) throw new Error('Android SQLite diagnostics failed');
        if (typeof res.dbPath !== 'string' || !res.dbPath
          || !Number.isFinite(Number(res.schemaVersion)) || !Number.isFinite(Number(res.sizeBytes))
          || !Number.isFinite(Number(res.pendingOutbox))) {
          throw new Error('Android SQLite diagnostics returned an invalid result');
        }
        return {
          engine: 'android:sqlite',
          dbPath: res?.dbPath,
          schemaVersion: res?.schemaVersion,
          sizeBytes: res?.sizeBytes,
          pendingOutbox: res?.pendingOutbox,
        };
      },
    };
  }

  // Browser-only persistent SQLite uses OPFS through a dedicated module worker.
  // Electron and Android have already selected their native SQLite adapters.
  if (typeof window !== 'undefined' && getNativePlatform() === 'web') {
    // Do not advertise a browser SQLite adapter on runtimes that cannot
    // actually provide its persistent OPFS + cross-tab lock requirements.
    // The worker repeats these checks before opening the database; this early
    // guard prevents callers from mistaking an unusable adapter for availability.
    const supportsPersistentBrowserSqlite =
      typeof Worker !== 'undefined' &&
      window.isSecureContext === true &&
      typeof navigator !== 'undefined' &&
      typeof navigator.storage?.getDirectory === 'function' &&
      typeof navigator.locks?.request === 'function';
    if (supportsPersistentBrowserSqlite) return getBrowserSqliteDriver();
  }

  return null;
}

export function isRealSqliteAvailable(): boolean {
  return getActiveSqliteDriver() !== null;
}
