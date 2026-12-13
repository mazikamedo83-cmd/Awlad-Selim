'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const LATEST_SQLITE_SCHEMA_VERSION = 1;

const MIGRATIONS = [
  {
    version: 1,
    name: 'init_offline_first_sqlite_schema_v1',
    statements: [
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS kv_store (
        namespace TEXT NOT NULL,
        key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (namespace, key)
      )`,
      `CREATE TABLE IF NOT EXISTS media_files (
        media_key TEXT PRIMARY KEY,
        data_url TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS product_groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        sync_status TEXT NOT NULL DEFAULT 'synced',
        raw_json TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS categories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        group_id TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        sync_status TEXT NOT NULL DEFAULT 'synced',
        raw_json TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS product_units (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        short_code TEXT DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        sync_status TEXT NOT NULL DEFAULT 'synced',
        raw_json TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS warehouses (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        location TEXT DEFAULT '',
        is_default INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        sync_status TEXT NOT NULL DEFAULT 'synced',
        raw_json TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS products (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL DEFAULT '',
        barcode TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        category_id TEXT,
        group_id TEXT,
        base_unit TEXT NOT NULL DEFAULT 'قطعة',
        purchase_price REAL NOT NULL DEFAULT 0,
        selling_price REAL NOT NULL DEFAULT 0,
        min_stock_level REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        stock_json TEXT NOT NULL DEFAULT '{}',
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        sync_status TEXT NOT NULL DEFAULT 'synced',
        raw_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_products_code ON products(code)`,
      `CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode)`,
      `CREATE INDEX IF NOT EXISTS idx_products_name ON products(name)`,
      `CREATE TABLE IF NOT EXISTS customers (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        shop_name TEXT DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        current_balance REAL NOT NULL DEFAULT 0,
        opening_balance REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        sync_status TEXT NOT NULL DEFAULT 'synced',
        raw_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone)`,
      `CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name)`,
      `CREATE TABLE IF NOT EXISTS suppliers (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '',
        current_balance REAL NOT NULL DEFAULT 0,
        opening_balance REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        sync_status TEXT NOT NULL DEFAULT 'synced',
        raw_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_suppliers_name ON suppliers(name)`,
      `CREATE TABLE IF NOT EXISTS representatives (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        name TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '',
        warehouse_id TEXT,
        current_balance REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        sync_status TEXT NOT NULL DEFAULT 'synced',
        raw_json TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS cashboxes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'cash',
        current_balance REAL NOT NULL DEFAULT 0,
        is_default INTEGER NOT NULL DEFAULT 0,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        sync_status TEXT NOT NULL DEFAULT 'synced',
        raw_json TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS invoices (
        id TEXT PRIMARY KEY,
        invoice_number TEXT NOT NULL DEFAULT '',
        type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'confirmed',
        dispatch_status TEXT,
        date TEXT NOT NULL DEFAULT '',
        customer_id TEXT,
        supplier_id TEXT,
        representative_id TEXT,
        warehouse_id TEXT,
        cashbox_id TEXT,
        grand_total REAL NOT NULL DEFAULT 0,
        paid_amount REAL NOT NULL DEFAULT 0,
        remaining_amount REAL NOT NULL DEFAULT 0,
        payment_type TEXT NOT NULL DEFAULT 'cash',
        local_id TEXT,
        operation_id TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        sync_status TEXT NOT NULL DEFAULT 'synced',
        raw_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_invoices_type_date ON invoices(type, date DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices(customer_id)`,
      `CREATE INDEX IF NOT EXISTS idx_invoices_supplier ON invoices(supplier_id)`,
      `CREATE TABLE IF NOT EXISTS invoice_items (
        id TEXT PRIMARY KEY,
        invoice_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        product_name TEXT NOT NULL DEFAULT '',
        unit TEXT NOT NULL DEFAULT '',
        unit_factor REAL NOT NULL DEFAULT 1,
        quantity REAL NOT NULL DEFAULT 0,
        unit_price REAL NOT NULL DEFAULT 0,
        discount REAL NOT NULL DEFAULT 0,
        total REAL NOT NULL DEFAULT 0,
        FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_invoice_items_inv ON invoice_items(invoice_id)`,
      `CREATE TABLE IF NOT EXISTS invoice_returns (
        id TEXT PRIMARY KEY,
        return_number TEXT NOT NULL DEFAULT '',
        type TEXT NOT NULL,
        original_invoice_id TEXT,
        party_id TEXT,
        date TEXT NOT NULL DEFAULT '',
        grand_total REAL NOT NULL DEFAULT 0,
        refund_type TEXT NOT NULL DEFAULT 'balance',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        sync_status TEXT NOT NULL DEFAULT 'synced',
        raw_json TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS financial_transactions (
        id TEXT PRIMARY KEY,
        transaction_number TEXT NOT NULL DEFAULT '',
        type TEXT NOT NULL,
        date TEXT NOT NULL DEFAULT '',
        amount REAL NOT NULL DEFAULT 0,
        cashbox_id TEXT,
        target_cashbox_id TEXT,
        party_id TEXT,
        related_doc_id TEXT,
        related_doc_type TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        sync_status TEXT NOT NULL DEFAULT 'synced',
        raw_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_fin_tx_date ON financial_transactions(date DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_fin_tx_party ON financial_transactions(party_id)`,
      `CREATE TABLE IF NOT EXISTS expense_incomes (
        id TEXT PRIMARY KEY,
        record_number TEXT NOT NULL DEFAULT '',
        type TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT '',
        amount REAL NOT NULL DEFAULT 0,
        date TEXT NOT NULL DEFAULT '',
        cashbox_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        sync_status TEXT NOT NULL DEFAULT 'synced',
        raw_json TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS stock_movements (
        id TEXT PRIMARY KEY,
        movement_number TEXT NOT NULL DEFAULT '',
        date TEXT NOT NULL DEFAULT '',
        product_id TEXT NOT NULL,
        warehouse_id TEXT,
        movement_type TEXT NOT NULL,
        quantity REAL NOT NULL DEFAULT 0,
        unit_factor REAL NOT NULL DEFAULT 1,
        related_doc_id TEXT,
        created_at TEXT NOT NULL,
        sync_status TEXT NOT NULL DEFAULT 'synced',
        raw_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_stock_movements_prod ON stock_movements(product_id, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS sync_outbox (
        operation_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        device_id TEXT NOT NULL DEFAULT '',
        operation_type TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT,
        local_id TEXT,
        summary_ar TEXT NOT NULL DEFAULT '',
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        hold_for_dispatch_batch INTEGER NOT NULL DEFAULT 0,
        dispatch_batch_id TEXT,
        dispatch_stage TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        conflict_id TEXT,
        next_retry_at INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sync_outbox_user_status ON sync_outbox(user_id, status, created_at)`,
      `CREATE TABLE IF NOT EXISTS sync_conflicts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        operation_type TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT,
        status TEXT NOT NULL DEFAULT 'needs_review',
        conflict_reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        raw_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sync_conflicts_user ON sync_conflicts(user_id, status)`,
      `CREATE TABLE IF NOT EXISTS sync_dispatch_batches (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        client_batch_uuid TEXT,
        batch_number TEXT NOT NULL DEFAULT '',
        send_status TEXT NOT NULL DEFAULT '',
        receipt_status TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        raw_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sync_dispatch_batches_user ON sync_dispatch_batches(user_id, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS send_receive_history (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        entry_type TEXT NOT NULL DEFAULT '',
        finished_at TEXT NOT NULL,
        raw_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sr_history_user ON send_receive_history(user_id, finished_at DESC)`,
      `CREATE TABLE IF NOT EXISTS local_drafts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        draft_type TEXT NOT NULL,
        title TEXT DEFAULT '',
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    ],
  },
];

function ensureDir(dirPath) {
  if (!dirPath) return;
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function nowIso() {
  return new Date().toISOString();
}

function createBackupBeforeMigration(dbPath, backupsDir, targetVersion) {
  if (!dbPath || !backupsDir || !fs.existsSync(dbPath)) return null;
  const stat = fs.statSync(dbPath);
  if (!stat.size) return null;
  ensureDir(backupsDir);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFile = path.join(backupsDir, `sqlite_pre_migration_v${targetVersion}_${stamp}.sqlite`);
  fs.copyFileSync(dbPath, backupFile);
  return backupFile;
}

class LocalSqliteEngine {
  constructor({ dbPath, backupsDir }) {
    if (!dbPath) {
      throw new Error('dbPath is required for LocalSqliteEngine');
    }
    this.dbPath = path.resolve(dbPath);
    this.backupsDir = backupsDir ? path.resolve(backupsDir) : path.join(path.dirname(this.dbPath), 'backups');
    ensureDir(path.dirname(this.dbPath));
    ensureDir(this.backupsDir);

    this.db = new DatabaseSync(this.dbPath);
    this.configurePragmas();
    this.lastMigrationBackupPath = null;
    this.runMigrations();
  }

  configurePragmas() {
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
  }

  getCurrentSchemaVersion() {
    const tbl = this.db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations' LIMIT 1`)
      .get();
    if (!tbl) return 0;
    const row = this.db.prepare(`SELECT COALESCE(MAX(version), 0) AS ver FROM schema_migrations`).get();
    return Number(row?.ver || 0);
  }

  runMigrations() {
    const currentVersion = this.getCurrentSchemaVersion();
    const pending = MIGRATIONS.filter((m) => m.version > currentVersion).sort((a, b) => a.version - b.version);
    if (pending.length === 0) return;

    const existingTablesRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations'`
      )
      .get();
    const hasExistingTables = Number(existingTablesRow?.cnt || 0) > 0;

    if (currentVersion > 0 || hasExistingTables) {
      try {
        // Checkpoint WAL before creating consistent pre-migration file copy
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        this.lastMigrationBackupPath = createBackupBeforeMigration(
          this.dbPath,
          this.backupsDir,
          pending[0].version
        );
      } catch (err) {
        console.warn('[LocalSQLite Pre-Migration Backup Warning]:', err?.message || err);
      }
    }

    for (const migration of pending) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        for (const sql of migration.statements) {
          this.db.exec(sql);
        }
        this.db
          .prepare(`INSERT OR REPLACE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`)
          .run(migration.version, migration.name, nowIso());
        this.db.exec('COMMIT;');
      } catch (err) {
        try {
          this.db.exec('ROLLBACK;');
        } catch {
          // ignore rollback errors
        }
        throw err;
      }
    }
  }

  query(sql, params = []) {
    const stmt = this.db.prepare(sql);
    const args = Array.isArray(params) ? params : [];
    return stmt.all(...args);
  }

  queryOne(sql, params = []) {
    const stmt = this.db.prepare(sql);
    const args = Array.isArray(params) ? params : [];
    return stmt.get(...args) || null;
  }

  execute(sql, params = []) {
    const stmt = this.db.prepare(sql);
    const args = Array.isArray(params) ? params : [];
    const info = stmt.run(...args);
    return {
      changes: Number(info?.changes || 0),
      lastInsertRowid: info?.lastInsertRowid !== undefined ? Number(info.lastInsertRowid) : null,
    };
  }

  runTransaction(steps = []) {
    if (!Array.isArray(steps)) {
      throw new Error('Transaction steps must be an array');
    }
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const results = [];
      for (const step of steps) {
        if (!step || typeof step.sql !== 'string') {
          throw new Error('Invalid SQLite transaction step');
        }
        const stmt = this.db.prepare(step.sql);
        const args = Array.isArray(step.params) ? step.params : [];
        if (step.kind === 'query') {
          results.push(stmt.all(...args));
        } else if (step.kind === 'queryOne') {
          results.push(stmt.get(...args) || null);
        } else {
          const info = stmt.run(...args);
          results.push({
            changes: Number(info?.changes || 0),
            lastInsertRowid: info?.lastInsertRowid !== undefined ? Number(info.lastInsertRowid) : null,
          });
        }
      }
      this.db.exec('COMMIT;');
      return results;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  }

  kvGet(namespace, key) {
    const row = this.queryOne(
      `SELECT value_json FROM kv_store WHERE namespace = ? AND key = ? LIMIT 1`,
      [String(namespace || 'default'), String(key || '')]
    );
    if (!row) return null;
    try {
      return JSON.parse(row.value_json);
    } catch {
      return null;
    }
  }

  kvSet(namespace, key, value) {
    const ns = String(namespace || 'default');
    const k = String(key || '');
    const json = JSON.stringify(value === undefined ? null : value);
    this.execute(
      `INSERT INTO kv_store (namespace, key, value_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(namespace, key) DO UPDATE SET
         value_json = excluded.value_json,
         updated_at = excluded.updated_at`,
      [ns, k, json, nowIso()]
    );
    return true;
  }

  kvRemove(namespace, key) {
    this.execute(
      `DELETE FROM kv_store WHERE namespace = ? AND key = ?`,
      [String(namespace || 'default'), String(key || '')]
    );
    return true;
  }

  writeMedia(mediaKey, dataUrl) {
    this.execute(
      `INSERT INTO media_files (media_key, data_url, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(media_key) DO UPDATE SET
         data_url = excluded.data_url,
         updated_at = excluded.updated_at`,
      [String(mediaKey || ''), String(dataUrl || ''), nowIso()]
    );
    return true;
  }

  readMedia(mediaKey) {
    const row = this.queryOne(
      `SELECT data_url FROM media_files WHERE media_key = ? LIMIT 1`,
      [String(mediaKey || '')]
    );
    return row ? row.data_url : null;
  }

  getDiagnostics() {
    const schemaVersion = this.getCurrentSchemaVersion();
    const pendingOutbox = this.queryOne(
      `SELECT COUNT(*) AS cnt FROM sync_outbox WHERE status IN ('local', 'pending', 'syncing', 'failed')`
    );
    const productsCount = this.queryOne(`SELECT COUNT(*) AS cnt FROM products WHERE deleted_at IS NULL`);
    const customersCount = this.queryOne(`SELECT COUNT(*) AS cnt FROM customers WHERE deleted_at IS NULL`);
    const invoicesCount = this.queryOne(`SELECT COUNT(*) AS cnt FROM invoices WHERE deleted_at IS NULL`);
    const sizeBytes = fs.existsSync(this.dbPath) ? fs.statSync(this.dbPath).size : 0;
    return {
      engine: 'node:sqlite',
      dbPath: this.dbPath,
      backupsDir: this.backupsDir,
      schemaVersion,
      latestSchemaVersion: LATEST_SQLITE_SCHEMA_VERSION,
      lastMigrationBackupPath: this.lastMigrationBackupPath,
      sizeBytes,
      counts: {
        pendingOutbox: Number(pendingOutbox?.cnt || 0),
        products: Number(productsCount?.cnt || 0),
        customers: Number(customersCount?.cnt || 0),
        invoices: Number(invoicesCount?.cnt || 0),
      },
    };
  }

  close() {
    try {
      this.db.close();
    } catch {
      // ignore close errors
    }
  }
}

function openLocalSqlite({ dbPath, backupsDir }) {
  return new LocalSqliteEngine({ dbPath, backupsDir });
}

module.exports = {
  LATEST_SQLITE_SCHEMA_VERSION,
  MIGRATIONS,
  LocalSqliteEngine,
  openLocalSqlite,
};
