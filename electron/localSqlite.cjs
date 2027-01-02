'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const LATEST_SQLITE_SCHEMA_VERSION = 3;

function splitSqlDefinitions(source) {
  const parts = [];
  let start = 0;
  let depth = 0;
  let quote = null;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quote) {
      if (char === quote) {
        if (source[i + 1] === quote) {
          i += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      continue;
    }
    if (char === '(') depth += 1;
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


function hasMultipleSqlStatements(sql) {
  let quote = null;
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

function ensureSchemaColumns(db) {
  for (const statement of SCHEMA_STATEMENTS) {
    const match = statement.match(/^CREATE TABLE IF NOT EXISTS\s+([A-Za-z_][\w]*)\s*\(([\s\S]*)\)\s*$/i);
    if (!match) continue;
    const [, tableName, definitions] = match;
    const existing = new Set(
      db.prepare(`PRAGMA table_info("${tableName}")`).all()
        .map((row) => String(row.name || '').toLowerCase())
    );

    for (const definition of splitSqlDefinitions(definitions)) {
      if (/^(PRIMARY KEY|FOREIGN KEY|UNIQUE|CHECK)\b/i.test(definition)) continue;
      const column = definition.match(/^([A-Za-z_][\w]*|"(?:[^"]|"")+")\s+([\s\S]+)$/);
      if (!column) continue;
      const columnName = column[1].replace(/^"|"$/g, '').replace(/""/g, '"');
      if (existing.has(columnName.toLowerCase())) continue;

      // Additive-only migration: preserve existing rows and table identity.
      // SQLite cannot add a required column without a constant default to a
      // populated table, so legacy additions are nullable until data is backfilled.
      const additiveDefinition = `${columnName} ${column[2]}`
        .replace(/\s+NOT\s+NULL\b/gi, '')
        .replace(/\s+PRIMARY\s+KEY\b/gi, '')
        .replace(/\s+UNIQUE\b/gi, '')
        .replace(/\s+REFERENCES\s+[^ ]+(?:\s+ON\s+DELETE\s+\w+)?/gi, '');
      db.exec(`ALTER TABLE "${tableName}" ADD COLUMN ${additiveDefinition}`);
      existing.add(columnName.toLowerCase());
    }
  }
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value_json TEXT,
    updated_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS kv_store (
    namespace TEXT NOT NULL,
    key TEXT NOT NULL,
    value_json TEXT,
    updated_at TEXT,
    PRIMARY KEY (namespace, key)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_kv_store_ns ON kv_store(namespace)`,
  `CREATE TABLE IF NOT EXISTS media_store (
    media_key TEXT PRIMARY KEY,
    data_url TEXT NOT NULL,
    updated_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS product_groups (
    id TEXT PRIMARY KEY,
    name TEXT,
    description TEXT,
    status TEXT DEFAULT 'active',
    version INTEGER DEFAULT 1,
    updated_at TEXT,
    deleted_at TEXT,
    sync_status TEXT DEFAULT 'synced',
    raw_json TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    name TEXT,
    group_id TEXT,
    status TEXT DEFAULT 'active',
    version INTEGER DEFAULT 1,
    updated_at TEXT,
    deleted_at TEXT,
    sync_status TEXT DEFAULT 'synced',
    raw_json TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS product_units (
    id TEXT PRIMARY KEY,
    name TEXT,
    short_code TEXT,
    status TEXT DEFAULT 'active',
    version INTEGER DEFAULT 1,
    updated_at TEXT,
    deleted_at TEXT,
    sync_status TEXT DEFAULT 'synced',
    raw_json TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS warehouses (
    id TEXT PRIMARY KEY,
    name TEXT,
    location TEXT,
    is_default INTEGER DEFAULT 0,
    status TEXT DEFAULT 'active',
    version INTEGER DEFAULT 1,
    updated_at TEXT,
    deleted_at TEXT,
    sync_status TEXT DEFAULT 'synced',
    raw_json TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    code TEXT,
    barcode TEXT,
    name TEXT,
    category_id TEXT,
    group_id TEXT,
    base_unit TEXT,
    purchase_price REAL DEFAULT 0,
    selling_price REAL DEFAULT 0,
    min_stock_level REAL DEFAULT 0,
    status TEXT DEFAULT 'active',
    stock_json TEXT,
    version INTEGER DEFAULT 1,
    updated_at TEXT,
    deleted_at TEXT,
    sync_status TEXT DEFAULT 'synced',
    raw_json TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_products_search ON products(name, code, barcode)`,
  `CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    code TEXT,
    name TEXT,
    shop_name TEXT,
    phone TEXT,
    current_balance REAL DEFAULT 0,
    opening_balance REAL DEFAULT 0,
    status TEXT DEFAULT 'active',
    version INTEGER DEFAULT 1,
    updated_at TEXT,
    deleted_at TEXT,
    sync_status TEXT DEFAULT 'synced',
    raw_json TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_customers_search ON customers(name, phone, code)`,
  `CREATE TABLE IF NOT EXISTS suppliers (
    id TEXT PRIMARY KEY,
    code TEXT,
    name TEXT,
    phone TEXT,
    current_balance REAL DEFAULT 0,
    opening_balance REAL DEFAULT 0,
    status TEXT DEFAULT 'active',
    version INTEGER DEFAULT 1,
    updated_at TEXT,
    deleted_at TEXT,
    sync_status TEXT DEFAULT 'synced',
    raw_json TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS representatives (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    name TEXT,
    phone TEXT,
    warehouse_id TEXT,
    current_balance REAL DEFAULT 0,
    status TEXT DEFAULT 'active',
    version INTEGER DEFAULT 1,
    updated_at TEXT,
    deleted_at TEXT,
    sync_status TEXT DEFAULT 'synced',
    raw_json TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS cashboxes (
    id TEXT PRIMARY KEY,
    name TEXT,
    type TEXT DEFAULT 'cashbox',
    current_balance REAL DEFAULT 0,
    is_default INTEGER DEFAULT 0,
    version INTEGER DEFAULT 1,
    updated_at TEXT,
    deleted_at TEXT,
    sync_status TEXT DEFAULT 'synced',
    raw_json TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS invoices (
    id TEXT PRIMARY KEY,
    invoice_number TEXT,
    type TEXT,
    status TEXT,
    dispatch_status TEXT,
    date TEXT,
    customer_id TEXT,
    supplier_id TEXT,
    representative_id TEXT,
    warehouse_id TEXT,
    cashbox_id TEXT,
    grand_total REAL DEFAULT 0,
    paid_amount REAL DEFAULT 0,
    remaining_amount REAL DEFAULT 0,
    payment_type TEXT,
    local_id TEXT,
    operation_id TEXT,
    version INTEGER DEFAULT 1,
    created_at TEXT,
    updated_at TEXT,
    deleted_at TEXT,
    sync_status TEXT DEFAULT 'synced',
    raw_json TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_invoices_lookup ON invoices(type, status, customer_id, supplier_id, date)`,
  `CREATE TABLE IF NOT EXISTS invoice_items (
    id TEXT PRIMARY KEY,
    invoice_id TEXT NOT NULL,
    product_id TEXT,
    product_name TEXT,
    unit TEXT,
    unit_factor REAL DEFAULT 1,
    quantity REAL DEFAULT 0,
    unit_price REAL DEFAULT 0,
    discount REAL DEFAULT 0,
    total REAL DEFAULT 0,
    FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_invoice_items_inv ON invoice_items(invoice_id)`,
  `CREATE TABLE IF NOT EXISTS invoice_returns (
    id TEXT PRIMARY KEY,
    return_number TEXT,
    type TEXT,
    original_invoice_id TEXT,
    party_id TEXT,
    date TEXT,
    grand_total REAL DEFAULT 0,
    refund_type TEXT,
    created_at TEXT,
    updated_at TEXT,
    sync_status TEXT DEFAULT 'synced',
    raw_json TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS financial_transactions (
    id TEXT PRIMARY KEY,
    transaction_number TEXT,
    type TEXT,
    date TEXT,
    amount REAL DEFAULT 0,
    cashbox_id TEXT,
    target_cashbox_id TEXT,
    party_id TEXT,
    related_doc_id TEXT,
    related_doc_type TEXT,
    created_at TEXT,
    updated_at TEXT,
    sync_status TEXT DEFAULT 'synced',
    raw_json TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS expense_incomes (
    id TEXT PRIMARY KEY,
    record_number TEXT,
    type TEXT,
    category TEXT,
    amount REAL DEFAULT 0,
    date TEXT,
    cashbox_id TEXT,
    created_at TEXT,
    updated_at TEXT,
    sync_status TEXT DEFAULT 'synced',
    raw_json TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS stock_movements (
    id TEXT PRIMARY KEY,
    movement_number TEXT,
    date TEXT,
    product_id TEXT,
    warehouse_id TEXT,
    movement_type TEXT,
    quantity REAL DEFAULT 0,
    unit_factor REAL DEFAULT 1,
    related_doc_id TEXT,
    created_at TEXT,
    sync_status TEXT DEFAULT 'synced',
    raw_json TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS sync_outbox (
    operation_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    device_id TEXT,
    operation_type TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    local_id TEXT,
    summary_ar TEXT,
    payload_json TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    hold_for_dispatch_batch INTEGER DEFAULT 0,
    dispatch_batch_id TEXT,
    dispatch_stage TEXT,
    attempts INTEGER DEFAULT 0,
    last_error TEXT,
    conflict_id TEXT,
    next_retry_at INTEGER,
    created_at TEXT,
    updated_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sync_outbox_user ON sync_outbox(user_id, status, created_at)`,
  `CREATE TABLE IF NOT EXISTS sync_conflicts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    operation_id TEXT,
    operation_type TEXT,
    entity_type TEXT,
    entity_id TEXT,
    status TEXT,
    conflict_reason TEXT,
    created_at TEXT,
    raw_json TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS sync_dispatch_batches (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    client_batch_uuid TEXT,
    batch_number TEXT,
    send_status TEXT,
    receipt_status TEXT,
    created_at TEXT,
    updated_at TEXT,
    raw_json TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS send_receive_history (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    entry_type TEXT,
    finished_at TEXT,
    raw_json TEXT
  )`,
];

function normalizeBindParam(v) {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

function normalizeParams(params) {
  if (!Array.isArray(params)) return [];
  return params.map(normalizeBindParam);
}

function nowIso() {
  return new Date().toISOString();
}

function openLocalSqlite(options = {}) {
  const dbPath = path.resolve(String(options.dbPath || path.join(process.cwd(), 'tejarty_store.sqlite')));
  const backupsDir = path.resolve(String(options.backupsDir || path.join(path.dirname(dbPath), 'backups')));
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.mkdirSync(backupsDir, { recursive: true });

  const preExisting = fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0;
  let lastMigrationBackupPath = null;

  const db = new DatabaseSync(dbPath);
  const journalModeRow = db.prepare('PRAGMA journal_mode = WAL').get();
  const journalMode = String(journalModeRow?.journal_mode || '').toLowerCase();
  if (journalMode !== 'wal') {
    db.close();
    throw new Error(`Local SQLite could not enable WAL mode (reported: ${journalMode || 'unknown'}); offline writes are blocked.`);
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA synchronous = FULL;');
  db.exec('PRAGMA secure_delete = ON;');
  db.exec('PRAGMA busy_timeout = 5000;')
  const secureDeleteMode = Number(db.prepare('PRAGMA secure_delete').get()?.secure_delete || 0);
  const synchronousMode = Number(db.prepare('PRAGMA synchronous').get()?.synchronous || 0);
  const busyTimeout = Number(db.prepare('PRAGMA busy_timeout').get()?.timeout || 0);
  if (synchronousMode !== 2 || busyTimeout !== 5000) {
    db.close();
    throw new Error('Local SQLite durability or busy-timeout settings could not be verified; offline writes are blocked.');
  }
  if (secureDeleteMode !== 1) {
    db.close();
    throw new Error('Local SQLite secure-delete could not be enabled; offline writes are blocked.');
  }

  const foreignKeysEnabled = Number(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys || 0);
  if (foreignKeysEnabled !== 1) {
    db.close();
    throw new Error('Local SQLite foreign-key enforcement is disabled; offline writes are blocked.');
  }
  const integrityRows = db.prepare('PRAGMA quick_check').all();
  if (integrityRows.length !== 1 || String(integrityRows[0]?.quick_check || '').toLowerCase() !== 'ok') {
    db.close();
    throw new Error('Local SQLite integrity check failed; local data is preserved and offline writes are blocked.');
  }
  const foreignKeyViolations = db.prepare('PRAGMA foreign_key_check').all();
  if (foreignKeyViolations.length > 0) {
    db.close();
    throw new Error(`Local SQLite contains ${foreignKeyViolations.length} foreign-key violation(s); local data is preserved and offline writes are blocked.`);
  }

  const verRow = db.prepare('PRAGMA user_version').get();
  const currentVersion = Number(verRow?.user_version || 0);
  if (currentVersion > LATEST_SQLITE_SCHEMA_VERSION) {
    db.close();
    throw new Error('Local SQLite database schema is newer than this application; the database was left untouched.');
  }

  if (preExisting && currentVersion < LATEST_SQLITE_SCHEMA_VERSION) {
    const backupName = `sqlite_pre_v${LATEST_SQLITE_SCHEMA_VERSION}_from_v${currentVersion}_${Date.now()}.sqlite`;
    lastMigrationBackupPath = path.join(backupsDir, backupName);
    // A file copy is a valid SQLite backup only after every committed WAL
    // page has been checkpointed. Never silently copy a stale main database.
    let checkpoint;
    try {
      checkpoint = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    } catch (error) {
      db.close();
      throw new Error(`Could not checkpoint SQLite before migration backup: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (Number(checkpoint?.busy || 0) !== 0
      || (Number(checkpoint?.log || 0) >= 0 && Number(checkpoint?.checkpointed || 0) < Number(checkpoint?.log || 0))) {
      db.close();
      throw new Error('SQLite WAL checkpoint was incomplete; migration is stopped and the original database is preserved.');
    }
    try {
      fs.copyFileSync(dbPath, lastMigrationBackupPath);
      const backupDb = new DatabaseSync(lastMigrationBackupPath);
      try {
        const backupIntegrity = backupDb.prepare('PRAGMA quick_check').all();
        if (backupIntegrity.length !== 1
          || String(backupIntegrity[0]?.quick_check || '').toLowerCase() !== 'ok') {
          throw new Error('Copied SQLite backup failed its integrity check.');
        }
      } finally {
        backupDb.close();
      }
    } catch (error) {
      db.close();
      throw new Error(`Could not verify SQLite migration backup: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  try {
    db.exec('BEGIN IMMEDIATE');
    // Create missing tables before reconciling columns on existing tables.
    for (const stmt of SCHEMA_STATEMENTS) {
      if (/^CREATE TABLE IF NOT EXISTS\b/i.test(stmt.trim())) db.exec(stmt);
    }
    ensureSchemaColumns(db);
    // Index creation follows additive column migration so old databases with
    // partially upgraded tables cannot fail before their missing columns exist.
    for (const stmt of SCHEMA_STATEMENTS) {
      if (/^CREATE (?:UNIQUE )?INDEX IF NOT EXISTS\b/i.test(stmt.trim())) db.exec(stmt);
    }
    db.exec(`PRAGMA user_version = ${LATEST_SQLITE_SCHEMA_VERSION};`);
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    try { db.close(); } catch { /* preserve the migration error */ }
    throw err;
  }

  function query(sql, params = []) {
    const stmt = db.prepare(sql);
    return stmt.all(...normalizeParams(params));
  }

  function queryOne(sql, params = []) {
    const stmt = db.prepare(sql);
    const row = stmt.get(...normalizeParams(params));
    return row === undefined ? null : row;
  }

  function execute(sql, params = []) {
    const stmt = db.prepare(sql);
    const info = stmt.run(...normalizeParams(params));
    return { changes: Number(info?.changes || 0) };
  }

  function runTransaction(steps = []) {
    if (!Array.isArray(steps) || steps.length === 0) return [];
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      const kind = step?.kind || 'execute';
      const sql = typeof step?.sql === 'string' ? step.sql.trim() : '';
      if (!step || typeof step !== 'object' || !sql || !['execute', 'query', 'queryOne'].includes(kind)) {
        throw new Error(`Invalid SQLite transaction step at index ${i}`);
      }
      // Transaction ownership belongs to this API. A caller-supplied control
      // statement could commit/rollback early and break all-or-nothing writes.
      const firstKeyword = sql.replace(/^(?:(?:--[^\n]*\n)|(?:\/\*[\s\S]*?\*\/))\s*/g, '').match(/^([A-Za-z]+)/)?.[1]?.toUpperCase();
      if (hasMultipleSqlStatements(sql) || ['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'PRAGMA', 'ATTACH', 'DETACH', 'VACUUM'].includes(firstKeyword)) {
        throw new Error(`SQLite transaction step ${i} contains a forbidden transaction/database-control statement (${firstKeyword})`);
      }
    }
    const results = [];
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const step of steps) {
        const kind = step.kind || 'execute';
        const sql = step.sql.trim();
        const params = normalizeParams(step.params || []);
        if (kind === 'query') {
          results.push(db.prepare(sql).all(...params));
        } else if (kind === 'queryOne') {
          const r = db.prepare(sql).get(...params);
          results.push(r === undefined ? null : r);
        } else {
          const info = db.prepare(sql).run(...params);
          results.push({ changes: Number(info?.changes || 0) });
        }
      }
      db.exec('COMMIT');
      return results;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  function kvGet(namespace, key) {
    const row = queryOne(`SELECT value_json FROM kv_store WHERE namespace = ? AND key = ?`, [
      String(namespace || ''),
      String(key || ''),
    ]);
    if (!row || row.value_json === null || row.value_json === undefined) return null;
    try {
      return JSON.parse(row.value_json);
    } catch {
      throw new Error('SQLite returned malformed stored KV JSON');
    }
  }

  function kvSet(namespace, key, value) {
    const ts = nowIso();
    const jsonVal = JSON.stringify(value === undefined ? null : value);
    execute(
      `INSERT INTO kv_store (namespace, key, value_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(namespace, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      [String(namespace || ''), String(key || ''), jsonVal, ts]
    );
  }

  function kvRemove(namespace, key) {
    execute(`DELETE FROM kv_store WHERE namespace = ? AND key = ?`, [
      String(namespace || ''),
      String(key || ''),
    ]);
  }

  function writeMedia(mediaKey, dataUrl) {
    execute(
      `INSERT INTO media_store (media_key, data_url, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(media_key) DO UPDATE SET data_url = excluded.data_url, updated_at = excluded.updated_at`,
      [String(mediaKey || ''), String(dataUrl || ''), nowIso()]
    );
  }

  function readMedia(mediaKey) {
    const row = queryOne(`SELECT data_url FROM media_store WHERE media_key = ?`, [String(mediaKey || '')]);
    return row?.data_url ?? null;
  }

  function getDiagnostics() {
    let sizeBytes = 0;
    try {
      sizeBytes = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
    } catch {
      sizeBytes = 0;
    }
    const outboxRow = queryOne(`SELECT COUNT(*) AS cnt FROM sync_outbox WHERE status IN ('pending', 'failed')`);
    const productsRow = queryOne(`SELECT COUNT(*) AS cnt FROM products WHERE deleted_at IS NULL`);
    const customersRow = queryOne(`SELECT COUNT(*) AS cnt FROM customers WHERE deleted_at IS NULL`);
    const invoicesRow = queryOne(`SELECT COUNT(*) AS cnt FROM invoices WHERE deleted_at IS NULL`);
    return {
      engine: 'node:sqlite',
      encryption: { atRest: false, cipher: null, status: 'not-encrypted' },
      dbPath,
      backupsDir,
      schemaVersion: LATEST_SQLITE_SCHEMA_VERSION,
      sizeBytes,
      pendingOutbox: Number(outboxRow?.cnt || 0),
      lastMigrationBackupPath,
      counts: {
        products: Number(productsRow?.cnt || 0),
        customers: Number(customersRow?.cnt || 0),
        invoices: Number(invoicesRow?.cnt || 0),
      },
    };
  }

  function close() {
    try {
      db.exec('PRAGMA wal_checkpoint(PASSIVE);');
    } catch {
      // ignore
    }
    db.close();
  }

  return {
    query,
    queryOne,
    execute,
    runTransaction,
    kvGet,
    kvSet,
    kvRemove,
    writeMedia,
    readMedia,
    getDiagnostics,
    close,
  };
}

module.exports = {
  openLocalSqlite,
  LATEST_SQLITE_SCHEMA_VERSION,
};
