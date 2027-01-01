/**
 * Browser SQLite schema source, mirrored from Android LocalSqlitePlugin schema v3.
 * Keep additive migrations aligned with electron/localSqlite.cjs and Android.
 * This module contains schema only; persistence is provided by the SQLite worker.
 */
export const WEB_SQLITE_SCHEMA_VERSION = 3;

export const WEB_SQLITE_SCHEMA_DDL: readonly string[] = [
  "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value_json TEXT, updated_at TEXT)",
  "CREATE TABLE IF NOT EXISTS kv_store (namespace TEXT NOT NULL, key TEXT NOT NULL, value_json TEXT, updated_at TEXT, PRIMARY KEY (namespace, key))",
  "CREATE INDEX IF NOT EXISTS idx_kv_store_ns ON kv_store(namespace)",
  "CREATE TABLE IF NOT EXISTS media_store (media_key TEXT PRIMARY KEY, data_url TEXT NOT NULL, updated_at TEXT)",
  "CREATE TABLE IF NOT EXISTS product_groups (id TEXT PRIMARY KEY, name TEXT, description TEXT, status TEXT DEFAULT 'active', version INTEGER DEFAULT 1, updated_at TEXT, deleted_at TEXT, sync_status TEXT DEFAULT 'synced', raw_json TEXT)",
  "CREATE TABLE IF NOT EXISTS categories (id TEXT PRIMARY KEY, name TEXT, group_id TEXT, status TEXT DEFAULT 'active', version INTEGER DEFAULT 1, updated_at TEXT, deleted_at TEXT, sync_status TEXT DEFAULT 'synced', raw_json TEXT)",
  "CREATE TABLE IF NOT EXISTS product_units (id TEXT PRIMARY KEY, name TEXT, short_code TEXT, status TEXT DEFAULT 'active', version INTEGER DEFAULT 1, updated_at TEXT, deleted_at TEXT, sync_status TEXT DEFAULT 'synced', raw_json TEXT)",
  "CREATE TABLE IF NOT EXISTS warehouses (id TEXT PRIMARY KEY, name TEXT, location TEXT, is_default INTEGER DEFAULT 0, status TEXT DEFAULT 'active', version INTEGER DEFAULT 1, updated_at TEXT, deleted_at TEXT, sync_status TEXT DEFAULT 'synced', raw_json TEXT)",
  "CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, code TEXT, barcode TEXT, name TEXT, category_id TEXT, group_id TEXT, base_unit TEXT, purchase_price REAL DEFAULT 0, selling_price REAL DEFAULT 0, min_stock_level REAL DEFAULT 0, status TEXT DEFAULT 'active', stock_json TEXT, version INTEGER DEFAULT 1, updated_at TEXT, deleted_at TEXT, sync_status TEXT DEFAULT 'synced', raw_json TEXT)",
  "CREATE INDEX IF NOT EXISTS idx_products_search ON products(name, code, barcode)",
  "CREATE TABLE IF NOT EXISTS customers (id TEXT PRIMARY KEY, code TEXT, name TEXT, shop_name TEXT, phone TEXT, current_balance REAL DEFAULT 0, opening_balance REAL DEFAULT 0, status TEXT DEFAULT 'active', version INTEGER DEFAULT 1, updated_at TEXT, deleted_at TEXT, sync_status TEXT DEFAULT 'synced', raw_json TEXT)",
  "CREATE INDEX IF NOT EXISTS idx_customers_search ON customers(name, phone, code)",
  "CREATE TABLE IF NOT EXISTS suppliers (id TEXT PRIMARY KEY, code TEXT, name TEXT, phone TEXT, current_balance REAL DEFAULT 0, opening_balance REAL DEFAULT 0, status TEXT DEFAULT 'active', version INTEGER DEFAULT 1, updated_at TEXT, deleted_at TEXT, sync_status TEXT DEFAULT 'synced', raw_json TEXT)",
  "CREATE TABLE IF NOT EXISTS representatives (id TEXT PRIMARY KEY, user_id TEXT, name TEXT, phone TEXT, warehouse_id TEXT, current_balance REAL DEFAULT 0, status TEXT DEFAULT 'active', version INTEGER DEFAULT 1, updated_at TEXT, deleted_at TEXT, sync_status TEXT DEFAULT 'synced', raw_json TEXT)",
  "CREATE TABLE IF NOT EXISTS cashboxes (id TEXT PRIMARY KEY, name TEXT, type TEXT DEFAULT 'cashbox', current_balance REAL DEFAULT 0, is_default INTEGER DEFAULT 0, version INTEGER DEFAULT 1, updated_at TEXT, deleted_at TEXT, sync_status TEXT DEFAULT 'synced', raw_json TEXT)",
  "CREATE TABLE IF NOT EXISTS invoices (id TEXT PRIMARY KEY, invoice_number TEXT, type TEXT, status TEXT, dispatch_status TEXT, date TEXT, customer_id TEXT, supplier_id TEXT, representative_id TEXT, warehouse_id TEXT, cashbox_id TEXT, grand_total REAL DEFAULT 0, paid_amount REAL DEFAULT 0, remaining_amount REAL DEFAULT 0, payment_type TEXT, local_id TEXT, operation_id TEXT, version INTEGER DEFAULT 1, created_at TEXT, updated_at TEXT, deleted_at TEXT, sync_status TEXT DEFAULT 'synced', raw_json TEXT)",
  "CREATE INDEX IF NOT EXISTS idx_invoices_lookup ON invoices(type, status, customer_id, supplier_id, date)",
  "CREATE TABLE IF NOT EXISTS invoice_items (id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL, product_id TEXT, product_name TEXT, unit TEXT, unit_factor REAL DEFAULT 1, quantity REAL DEFAULT 0, unit_price REAL DEFAULT 0, discount REAL DEFAULT 0, total REAL DEFAULT 0, FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE)",
  "CREATE INDEX IF NOT EXISTS idx_invoice_items_inv ON invoice_items(invoice_id)",
  "CREATE TABLE IF NOT EXISTS invoice_returns (id TEXT PRIMARY KEY, return_number TEXT, type TEXT, original_invoice_id TEXT, party_id TEXT, date TEXT, grand_total REAL DEFAULT 0, refund_type TEXT, created_at TEXT, updated_at TEXT, sync_status TEXT DEFAULT 'synced', raw_json TEXT)",
  "CREATE TABLE IF NOT EXISTS financial_transactions (id TEXT PRIMARY KEY, transaction_number TEXT, type TEXT, date TEXT, amount REAL DEFAULT 0, cashbox_id TEXT, target_cashbox_id TEXT, party_id TEXT, related_doc_id TEXT, related_doc_type TEXT, created_at TEXT, updated_at TEXT, sync_status TEXT DEFAULT 'synced', raw_json TEXT)",
  "CREATE TABLE IF NOT EXISTS expense_incomes (id TEXT PRIMARY KEY, record_number TEXT, type TEXT, category TEXT, amount REAL DEFAULT 0, date TEXT, cashbox_id TEXT, created_at TEXT, updated_at TEXT, sync_status TEXT DEFAULT 'synced', raw_json TEXT)",
  "CREATE TABLE IF NOT EXISTS stock_movements (id TEXT PRIMARY KEY, movement_number TEXT, date TEXT, product_id TEXT, warehouse_id TEXT, movement_type TEXT, quantity REAL DEFAULT 0, unit_factor REAL DEFAULT 1, related_doc_id TEXT, created_at TEXT, sync_status TEXT DEFAULT 'synced', raw_json TEXT)",
  "CREATE TABLE IF NOT EXISTS sync_outbox (operation_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, device_id TEXT, operation_type TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT, local_id TEXT, summary_ar TEXT, payload_json TEXT, status TEXT NOT NULL DEFAULT 'pending', hold_for_dispatch_batch INTEGER DEFAULT 0, dispatch_batch_id TEXT, dispatch_stage TEXT, attempts INTEGER DEFAULT 0, last_error TEXT, conflict_id TEXT, next_retry_at INTEGER, created_at TEXT, updated_at TEXT)",
  "CREATE INDEX IF NOT EXISTS idx_sync_outbox_user ON sync_outbox(user_id, status, created_at)",
  "CREATE TABLE IF NOT EXISTS sync_conflicts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, operation_id TEXT, operation_type TEXT, entity_type TEXT, entity_id TEXT, status TEXT, conflict_reason TEXT, created_at TEXT, raw_json TEXT)",
  "CREATE TABLE IF NOT EXISTS sync_dispatch_batches (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, client_batch_uuid TEXT, batch_number TEXT, send_status TEXT, receipt_status TEXT, created_at TEXT, updated_at TEXT, raw_json TEXT)",
  "CREATE TABLE IF NOT EXISTS send_receive_history (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, entry_type TEXT, finished_at TEXT, raw_json TEXT)"
];
