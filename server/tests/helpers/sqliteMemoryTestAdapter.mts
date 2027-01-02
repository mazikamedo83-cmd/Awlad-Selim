import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { WEB_SQLITE_SCHEMA_DDL, WEB_SQLITE_SCHEMA_VERSION } from '../../../src/services/sqliteWebSchema.ts';
import { registerCustomSqliteDriver, type SqliteDriverAdapter, type SqliteTransactionStep } from '../../../src/services/sqliteDriver.ts';

/**
 * Real SQLite (WASM) in-memory adapter for Node test processes.
 * This is test-only: it exercises the same SQL repository contract without
 * pretending that localStorage/IndexedDB is an operational database.
 */
export async function installMemorySqliteTestDriver(): Promise<() => void> {
  const sqlite3 = await sqlite3InitModule();
  const db = new sqlite3.oo1.DB(':memory:', 'c');
  db.exec('PRAGMA foreign_keys = ON');
  for (const ddl of WEB_SQLITE_SCHEMA_DDL) db.exec(ddl);
  db.exec(`PRAGMA user_version = ${WEB_SQLITE_SCHEMA_VERSION}`);

  const rows = (sql: string, params: any[] = []) => {
    const result: any[] = [];
    db.exec({ sql, bind: params, rowMode: 'object', callback: (row: any) => { result.push(row); } });
    return result;
  };
  const execute = (sql: string, params: any[] = []) => {
    db.exec({ sql, bind: params });
    return { changes: Number(rows('SELECT changes() AS changes')[0]?.changes || 0) };
  };
  const adapter: SqliteDriverAdapter = {
    engineName: 'custom:sqlite',
    async query(sql, params = []) { return rows(sql, params); },
    async queryOne(sql, params = []) { return rows(sql, params)[0] ?? null; },
    async execute(sql, params = []) { return execute(sql, params); },
    async runTransaction(steps: SqliteTransactionStep[]) {
      if (!steps.length) return [];
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = steps.map((step) => {
          const kind = step.kind || 'execute';
          if (kind === 'query') return rows(step.sql, step.params || []);
          if (kind === 'queryOne') return rows(step.sql, step.params || [])[0] ?? null;
          return execute(step.sql, step.params || []);
        });
        db.exec('COMMIT');
        return result;
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* preserve original error */ }
        throw error;
      }
    },
    async kvGet(namespace, key) {
      const row = rows('SELECT value_json FROM kv_store WHERE namespace = ? AND key = ?', [namespace, key])[0];
      return row?.value_json == null ? null : JSON.parse(row.value_json);
    },
    async kvSet(namespace, key, value) {
      execute('INSERT INTO kv_store(namespace,key,value_json,updated_at) VALUES(?,?,?,?) ON CONFLICT(namespace,key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at', [namespace, key, JSON.stringify(value === undefined ? null : value), new Date().toISOString()]);
    },
    async kvRemove(namespace, key) { execute('DELETE FROM kv_store WHERE namespace = ? AND key = ?', [namespace, key]); },
    async writeMedia(mediaKey, dataUrl) {
      execute('INSERT INTO media_store(media_key,data_url,updated_at) VALUES(?,?,?) ON CONFLICT(media_key) DO UPDATE SET data_url=excluded.data_url,updated_at=excluded.updated_at', [mediaKey, dataUrl, new Date().toISOString()]);
    },
    async readMedia(mediaKey) { return rows('SELECT data_url FROM media_store WHERE media_key = ?', [mediaKey])[0]?.data_url ?? null; },
    async getDiagnostics() {
      const counts: Record<string, number> = {};
      for (const table of ['products','customers','invoices','sync_outbox','sync_conflicts','sync_dispatch_batches','send_receive_history']) {
        counts[table] = Number(rows('SELECT COUNT(*) AS count FROM ' + table)[0]?.count || 0);
      }
      return { engine: 'custom:sqlite', schemaVersion: WEB_SQLITE_SCHEMA_VERSION, counts, pendingOutbox: counts.sync_outbox || 0 };
    },
  };
  registerCustomSqliteDriver(adapter);
  return () => {
    registerCustomSqliteDriver(null);
    db.close();
  };
}
