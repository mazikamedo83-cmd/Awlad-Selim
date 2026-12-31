import { getNativeLocalSqlitePlugin } from './native';

export interface SqliteTransactionStep {
  sql: string;
  params?: any[];
  kind?: 'query' | 'queryOne' | 'execute';
}

export interface SqliteDiagnostics {
  engine: 'electron:sqlite' | 'android:sqlite' | 'custom:sqlite' | 'web:idb';
  dbPath?: string;
  backupsDir?: string;
  schemaVersion?: number;
  sizeBytes?: number;
  counts?: Record<string, number>;
  pendingOutbox?: number;
}

export interface SqliteDriverAdapter {
  engineName: 'electron:sqlite' | 'android:sqlite' | 'custom:sqlite';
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
        return res.value === undefined || res.value === null ? null : (res.value as T);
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
        const res = await androidPlugin.runTransaction({ steps });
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

  return null;
}

export function isRealSqliteAvailable(): boolean {
  return getActiveSqliteDriver() !== null;
}
