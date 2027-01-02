import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { WEB_SQLITE_SCHEMA_DDL, WEB_SQLITE_SCHEMA_VERSION } from './sqliteWebSchema';

type Step = { sql: string; params?: unknown[]; kind?: 'query' | 'queryOne' | 'execute' };
type RequestMessage = { id: number; method: string; args?: any[] };

function hasMultipleSqlStatements(sql: string): boolean {
  let quote: string | null = null;
  let lineComment = false;
  let blockComment = false;
  let terminated = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i], next = sql[i + 1];
    if (lineComment) { if (ch === '\n') lineComment = false; continue; }
    if (blockComment) { if (ch === '*' && next === '/') { blockComment = false; i += 1; } continue; }
    if (quote) {
      if (quote === ']' && ch === ']') quote = null;
      else if (ch === quote) { if (next === quote) i += 1; else quote = null; }
      continue;
    }
    if (ch === '-' && next === '-') { lineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { blockComment = true; i += 1; continue; }
    if (ch === "'" || ch === '"' || ch === '\`') { quote = ch; continue; }
    if (ch === '[') { quote = ']'; continue; }
    if (ch === ';') { terminated = true; continue; }
    if (terminated && !/\s/.test(ch)) return true;
  }
  return false;
}


let db: any = null;
let pool: any = null;
let initialized = false;
let lockHold: Promise<void> | null = null;
let releaseBrowserLock: (() => void) | null = null;

function run(sql: string, params: unknown[] = []): any[] {
  const rows: any[] = [];
  db.exec({
    sql,
    bind: params,
    rowMode: 'object',
    callback: (row: any) => rows.push(row),
  });
  return rows;
}

/**
 * Split SQLite table definitions only at top-level commas. Commas inside
 * CHECK expressions, composite keys, function calls, or quoted defaults must
 * not be mistaken for column boundaries during additive migrations.
 */
function splitSqlDefinitions(source: string): string[] {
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
 * Additive-only schema reconciliation for existing OPFS databases. Existing
 * rows and table identities are preserved; no table is dropped or rebuilt.
 */
function ensureSchemaColumns(): void {
  for (const ddl of WEB_SQLITE_SCHEMA_DDL) {
    if (!/^CREATE TABLE IF NOT EXISTS\b/i.test(ddl.trim())) continue;
    const open = ddl.indexOf('(');
    const close = ddl.lastIndexOf(')');
    if (open < 0 || close <= open) continue;
    const tableName = ddl.slice('CREATE TABLE IF NOT EXISTS '.length, open).trim();
    const definitions = ddl.slice(open + 1, close);
    const existing = new Set(
      run(`PRAGMA table_info("${tableName.replace(/"/g, '""')}")`)
        .map((row: any) => String(row.name || '').toLowerCase())
    );
    for (const definition of splitSqlDefinitions(definitions)) {
      const columnDefinition = definition.trim();
      if (!columnDefinition) continue;
      const upper = columnDefinition.toUpperCase();
      if (/^(PRIMARY KEY|FOREIGN KEY|UNIQUE|CHECK)\b/.test(upper)) continue;
      const parts = columnDefinition.split(/\s+/, 2);
      if (parts.length < 2) continue;
      const columnName = parts[0].replace(/["`]/g, '');
      if (existing.has(columnName.toLowerCase())) continue;
      const additiveDefinition = parts[0] + ' ' + parts[1]
        .replace(/\s+NOT\s+NULL/ig, '')
        .replace(/\s+PRIMARY\s+KEY/ig, '')
        .replace(/\s+UNIQUE/ig, '')
        .replace(/\s+REFERENCES\s+[^ ]+(?:\s+ON\s+DELETE\s+\w+)?/ig, '');
      db.exec(`ALTER TABLE "${tableName.replace(/"/g, '""')}" ADD COLUMN ${additiveDefinition}`);
      existing.add(columnName.toLowerCase());
    }
  }
}

function execute(sql: string, params: unknown[] = []): { changes: number } {
  db.exec({ sql, bind: params });
  const row = run('SELECT changes() AS changes')[0];
  return { changes: Number(row?.changes || 0) };
}

function runStep(step: Step): any {
  const kind = step.kind || 'execute';
  if (kind === 'query') return run(step.sql, step.params || []);
  if (kind === 'queryOne') return run(step.sql, step.params || [])[0] ?? null;
  return execute(step.sql, step.params || []);
}

async function initialize(): Promise<void> {
  if (initialized) return;
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory || !navigator.locks?.request) {
    throw new Error('Persistent browser SQLite requires OPFS and Web Locks support; no fallback storage is enabled.');
  }

  // SAH Pool is single-owner per origin. Hold an exclusive Web Lock for the
  // worker lifetime so a second tab cannot initialize another SQLite owner.
  let signalLockAcquired!: () => void;
  const lockReady = new Promise<void>((resolve) => { releaseBrowserLock = resolve; });
  const lockAcquired = new Promise<void>((resolve) => { signalLockAcquired = resolve; });
  // Do not leave a second tab waiting forever: the SAH Pool VFS is a
  // single-owner resource, so fail closed when another tab owns the lock.
  lockHold = navigator.locks.request(
    'tejarty-web-sqlite-opfs-owner-v1',
    { mode: 'exclusive', ifAvailable: true },
    async (lock) => {
      if (!lock) throw new Error('Browser SQLite is already open in another tab. Close the other tab and retry.');
      signalLockAcquired();
      await lockReady;
    },
  );
  // Attach a rejection handler immediately so lock acquisition failures do
  // not become unhandled while initialize() awaits the acquisition signal.
  void lockHold.catch((error) => {
    postMessage({
      type: 'lock-error',
      error: error instanceof Error ? error.message : String(error),
    });
  });
  await Promise.race([
    lockAcquired,
    lockHold.then(() => {
      throw new Error('Browser SQLite ownership lock was released unexpectedly.');
    }),
  ]);

  const sqlite3 = await sqlite3InitModule();
  pool = await sqlite3.installOpfsSAHPoolVfs({ preserveOnInitFailure: true });
  db = new pool.OpfsSAHPoolDb('/tejarty_store_offline.sqlite3');

  // Keep offline orders and financial records durable across abrupt power loss.
  db.exec('PRAGMA synchronous = FULL');
  const synchronousMode = Number(run('PRAGMA synchronous')[0]?.synchronous || 0);
  if (synchronousMode !== 2) {
    db.close();
    db = null;
    throw new Error('Browser SQLite could not enable FULL synchronous durability; offline writes are blocked.');
  }
  db.exec('PRAGMA secure_delete = ON');
  const secureDeleteMode = Number(run('PRAGMA secure_delete')[0]?.secure_delete || 0);
  if (secureDeleteMode !== 1) {
    db.close();
    db = null;
    throw new Error('Browser SQLite secure-delete could not be enabled; refusing offline writes.');
  }
  db.exec('PRAGMA foreign_keys = ON');
  const foreignKeysEnabled = Number(run('PRAGMA foreign_keys')[0]?.foreign_keys || 0);
  if (foreignKeysEnabled !== 1) {
    db.close();
    db = null;
    throw new Error('Browser SQLite could not enable foreign-key enforcement; refusing offline writes.');
  }
  // Fail closed on a damaged local database instead of letting corrupted
  // offline records enter the manual synchronization queue.
  const integrityRows = run('PRAGMA quick_check');
  const integrityResult = String(integrityRows[0]?.quick_check || '').toLowerCase();
  if (integrityResult !== 'ok' || integrityRows.length !== 1) {
    db.close();
    db = null;
    throw new Error('Browser SQLite integrity check failed; local data is preserved and offline writes are disabled.');
  }
  const foreignKeyViolations = run('PRAGMA foreign_key_check');
  if (foreignKeyViolations.length > 0) {
    db.close();
    db = null;
    throw new Error(`Browser SQLite contains ${foreignKeyViolations.length} foreign-key violation(s); local data is preserved and offline writes are disabled.`);
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const current = Number(run('PRAGMA user_version')[0]?.user_version || 0);
    if (current > WEB_SQLITE_SCHEMA_VERSION) {
      throw new Error('Browser SQLite database schema is newer than this application.');
    }
    // Create missing tables before adding columns to pre-existing tables.
    for (const ddl of WEB_SQLITE_SCHEMA_DDL) {
      if (/^CREATE TABLE IF NOT EXISTS\b/i.test(ddl.trim())) db.exec(ddl);
    }
    ensureSchemaColumns();
    // Indexes are created only after additive columns exist.
    for (const ddl of WEB_SQLITE_SCHEMA_DDL) {
      if (/^CREATE (?:UNIQUE )?INDEX IF NOT EXISTS\b/i.test(ddl.trim())) db.exec(ddl);
    }
    db.exec(`PRAGMA user_version = ${WEB_SQLITE_SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* preserve original failure */ }
    db.close();
    db = null;
    throw error;
  }
  initialized = true;
  postMessage({ type: 'ready', schemaVersion: WEB_SQLITE_SCHEMA_VERSION, engine: 'web:sqlite-opfs-sahpool' });
}

function handle(method: string, args: any[] = []): any {
  if (!initialized || !db) throw new Error('Browser SQLite worker is not initialized.');
  switch (method) {
    case 'query': return run(String(args[0]), args[1] || []);
    case 'queryOne': return run(String(args[0]), args[1] || [])[0] ?? null;
    case 'execute': return execute(String(args[0]), args[1] || []);
    case 'runTransaction': {
      const steps = Array.isArray(args[0]) ? args[0] as Step[] : [];
      if (steps.length === 0) return [];
      // Validate the complete batch before opening a write transaction so a
      // malformed later step cannot cause ambiguous partial offline work.
      for (let i = 0; i < steps.length; i += 1) {
        const step = steps[i];
        const kind = step?.kind || 'execute';
        if (!step || typeof step !== 'object'
          || typeof step.sql !== 'string' || !step.sql.trim()
          || !['execute', 'query', 'queryOne'].includes(kind)
          || (step.params !== undefined && !Array.isArray(step.params))) {
          throw new Error(`Invalid SQLite transaction step at index ${i}`);
        }
        const firstKeyword = step.sql.replace(/^(?:(?:--[^\n]*\n)|(?:\/\*[\s\S]*?\*\/))\s*/g, '').match(/^([A-Za-z]+)/)?.[1]?.toUpperCase();
        if (hasMultipleSqlStatements(step.sql) || ['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'PRAGMA', 'ATTACH', 'DETACH', 'VACUUM'].includes(firstKeyword || '')) {
          throw new Error(`SQLite transaction step ${i} contains a forbidden transaction/database-control statement (${firstKeyword})`);
        }
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        const results = steps.map(runStep);
        db.exec('COMMIT');
        return results;
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* preserve original failure */ }
        throw error;
      }
    }
    case 'kvGet': {
      const row = run('SELECT value_json FROM kv_store WHERE namespace = ? AND key = ?', [String(args[0] || ''), String(args[1] || '')])[0];
      return row?.value_json == null ? null : JSON.parse(row.value_json);
    }
    case 'kvSet': {
      execute('INSERT INTO kv_store(namespace,key,value_json,updated_at) VALUES(?,?,?,?) ON CONFLICT(namespace,key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at', [String(args[0] || ''), String(args[1] || ''), JSON.stringify(args[2] === undefined ? null : args[2]), new Date().toISOString()]);
      return null;
    }
    case 'kvRemove': execute('DELETE FROM kv_store WHERE namespace = ? AND key = ?', [String(args[0] || ''), String(args[1] || '')]); return null;
    case 'readMedia': return run('SELECT data_url FROM media_store WHERE media_key = ?', [String(args[0] || '')])[0]?.data_url ?? null;
    case 'writeMedia': execute('INSERT INTO media_store(media_key,data_url,updated_at) VALUES(?,?,?) ON CONFLICT(media_key) DO UPDATE SET data_url=excluded.data_url,updated_at=excluded.updated_at', [String(args[0] || ''), String(args[1] || ''), new Date().toISOString()]); return null;
    case 'shutdown': {
      try { db?.close(); } finally { db = null; initialized = false; releaseBrowserLock?.(); releaseBrowserLock = null; }
      return null;
    }
    case 'diagnostics': {
      const counts: Record<string, number> = {};
      for (const table of ['products','customers','invoices','sync_outbox','sync_conflicts','sync_dispatch_batches','send_receive_history']) {
        counts[table] = Number(run('SELECT COUNT(*) AS count FROM ' + table)[0]?.count || 0);
      }
      return { engine: 'web:sqlite-opfs-sahpool', encryption: { atRest: false, cipher: null, status: 'not-encrypted' }, schemaVersion: WEB_SQLITE_SCHEMA_VERSION, counts, pendingOutbox: Number(run("SELECT COUNT(*) AS count FROM sync_outbox WHERE status IN ('pending','failed')")[0]?.count || 0) };
    }
    default: throw new Error('Unsupported browser SQLite operation: ' + method);
  }
}

self.addEventListener('message', async (event: MessageEvent<RequestMessage>) => {
  const message = event.data;
  if (!message || typeof message.id !== 'number') return;
  try {
    if (message.method === '__init') await initialize();
    const result = message.method === '__init' ? null : handle(message.method, message.args || []);
    postMessage({ id: message.id, ok: true, result });
  } catch (error) {
    // Initialization may fail after acquiring the origin-wide Web Lock.
    // Always release it so a repaired/reloaded tab can retry without a stale owner.
    if (message.method === '__init') {
      try { db?.close(); } catch { /* preserve initialization error */ }
      db = null;
      initialized = false;
      releaseBrowserLock?.();
      releaseBrowserLock = null;
    }
    postMessage({ id: message.id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
});

