package com.awladselim.erp;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.database.sqlite.SQLiteStatement;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.channels.FileChannel;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

@CapacitorPlugin(name = "LocalSqlite")
public class LocalSqlitePlugin extends Plugin {
    private static final String DB_NAME = "awlad_selim_offline.db";
    private static final int DB_VERSION = 1;

    private static volatile OfflineDatabaseHelper dbHelper;
    private static final Object DB_LOCK = new Object();

    private static final String[] V1_STATEMENTS = new String[] {
        "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS kv_store (namespace TEXT NOT NULL, key TEXT NOT NULL, value_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (namespace, key))",
        "CREATE TABLE IF NOT EXISTS media_files (media_key TEXT PRIMARY KEY, data_url TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS product_groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'active', version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, deleted_at TEXT, sync_status TEXT NOT NULL DEFAULT 'synced', raw_json TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, group_id TEXT, status TEXT NOT NULL DEFAULT 'active', version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, deleted_at TEXT, sync_status TEXT NOT NULL DEFAULT 'synced', raw_json TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS product_units (id TEXT PRIMARY KEY, name TEXT NOT NULL, short_code TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'active', version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, deleted_at TEXT, sync_status TEXT NOT NULL DEFAULT 'synced', raw_json TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS warehouses (id TEXT PRIMARY KEY, name TEXT NOT NULL, location TEXT DEFAULT '', is_default INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active', version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, deleted_at TEXT, sync_status TEXT NOT NULL DEFAULT 'synced', raw_json TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, code TEXT NOT NULL DEFAULT '', barcode TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, category_id TEXT, group_id TEXT, base_unit TEXT NOT NULL DEFAULT 'قطعة', purchase_price REAL NOT NULL DEFAULT 0, selling_price REAL NOT NULL DEFAULT 0, min_stock_level REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active', stock_json TEXT NOT NULL DEFAULT '{}', version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, deleted_at TEXT, sync_status TEXT NOT NULL DEFAULT 'synced', raw_json TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_products_code ON products(code)",
        "CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode)",
        "CREATE INDEX IF NOT EXISTS idx_products_name ON products(name)",
        "CREATE TABLE IF NOT EXISTS customers (id TEXT PRIMARY KEY, code TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, shop_name TEXT DEFAULT '', phone TEXT NOT NULL DEFAULT '', current_balance REAL NOT NULL DEFAULT 0, opening_balance REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active', version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, deleted_at TEXT, sync_status TEXT NOT NULL DEFAULT 'synced', raw_json TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone)",
        "CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name)",
        "CREATE TABLE IF NOT EXISTS suppliers (id TEXT PRIMARY KEY, code TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', current_balance REAL NOT NULL DEFAULT 0, opening_balance REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active', version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, deleted_at TEXT, sync_status TEXT NOT NULL DEFAULT 'synced', raw_json TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_suppliers_name ON suppliers(name)",
        "CREATE TABLE IF NOT EXISTS representatives (id TEXT PRIMARY KEY, user_id TEXT, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', warehouse_id TEXT, current_balance REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active', version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, deleted_at TEXT, sync_status TEXT NOT NULL DEFAULT 'synced', raw_json TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS cashboxes (id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'cash', current_balance REAL NOT NULL DEFAULT 0, is_default INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, deleted_at TEXT, sync_status TEXT NOT NULL DEFAULT 'synced', raw_json TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS invoices (id TEXT PRIMARY KEY, invoice_number TEXT NOT NULL DEFAULT '', type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'confirmed', dispatch_status TEXT, date TEXT NOT NULL DEFAULT '', customer_id TEXT, supplier_id TEXT, representative_id TEXT, warehouse_id TEXT, cashbox_id TEXT, grand_total REAL NOT NULL DEFAULT 0, paid_amount REAL NOT NULL DEFAULT 0, remaining_amount REAL NOT NULL DEFAULT 0, payment_type TEXT NOT NULL DEFAULT 'cash', local_id TEXT, operation_id TEXT, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT, sync_status TEXT NOT NULL DEFAULT 'synced', raw_json TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_invoices_type_date ON invoices(type, date DESC)",
        "CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices(customer_id)",
        "CREATE INDEX IF NOT EXISTS idx_invoices_supplier ON invoices(supplier_id)",
        "CREATE TABLE IF NOT EXISTS invoice_items (id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL, product_id TEXT NOT NULL, product_name TEXT NOT NULL DEFAULT '', unit TEXT NOT NULL DEFAULT '', unit_factor REAL NOT NULL DEFAULT 1, quantity REAL NOT NULL DEFAULT 0, unit_price REAL NOT NULL DEFAULT 0, discount REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0, FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE)",
        "CREATE INDEX IF NOT EXISTS idx_invoice_items_inv ON invoice_items(invoice_id)",
        "CREATE TABLE IF NOT EXISTS invoice_returns (id TEXT PRIMARY KEY, return_number TEXT NOT NULL DEFAULT '', type TEXT NOT NULL, original_invoice_id TEXT, party_id TEXT, date TEXT NOT NULL DEFAULT '', grand_total REAL NOT NULL DEFAULT 0, refund_type TEXT NOT NULL DEFAULT 'balance', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, sync_status TEXT NOT NULL DEFAULT 'synced', raw_json TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS financial_transactions (id TEXT PRIMARY KEY, transaction_number TEXT NOT NULL DEFAULT '', type TEXT NOT NULL, date TEXT NOT NULL DEFAULT '', amount REAL NOT NULL DEFAULT 0, cashbox_id TEXT, target_cashbox_id TEXT, party_id TEXT, related_doc_id TEXT, related_doc_type TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, sync_status TEXT NOT NULL DEFAULT 'synced', raw_json TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_fin_tx_date ON financial_transactions(date DESC)",
        "CREATE INDEX IF NOT EXISTS idx_fin_tx_party ON financial_transactions(party_id)",
        "CREATE TABLE IF NOT EXISTS expense_incomes (id TEXT PRIMARY KEY, record_number TEXT NOT NULL DEFAULT '', type TEXT NOT NULL, category TEXT NOT NULL DEFAULT '', amount REAL NOT NULL DEFAULT 0, date TEXT NOT NULL DEFAULT '', cashbox_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, sync_status TEXT NOT NULL DEFAULT 'synced', raw_json TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS stock_movements (id TEXT PRIMARY KEY, movement_number TEXT NOT NULL DEFAULT '', date TEXT NOT NULL DEFAULT '', product_id TEXT NOT NULL, warehouse_id TEXT, movement_type TEXT NOT NULL, quantity REAL NOT NULL DEFAULT 0, unit_factor REAL NOT NULL DEFAULT 1, related_doc_id TEXT, created_at TEXT NOT NULL, sync_status TEXT NOT NULL DEFAULT 'synced', raw_json TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_stock_movements_prod ON stock_movements(product_id, created_at DESC)",
        "CREATE TABLE IF NOT EXISTS sync_outbox (operation_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, device_id TEXT NOT NULL DEFAULT '', operation_type TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT, local_id TEXT, summary_ar TEXT NOT NULL DEFAULT '', payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', hold_for_dispatch_batch INTEGER NOT NULL DEFAULT 0, dispatch_batch_id TEXT, dispatch_stage TEXT, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, conflict_id TEXT, next_retry_at INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_sync_outbox_user_status ON sync_outbox(user_id, status, created_at)",
        "CREATE TABLE IF NOT EXISTS sync_conflicts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, operation_id TEXT NOT NULL, operation_type TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT, status TEXT NOT NULL DEFAULT 'needs_review', conflict_reason TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, raw_json TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_sync_conflicts_user ON sync_conflicts(user_id, status)",
        "CREATE TABLE IF NOT EXISTS sync_dispatch_batches (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, client_batch_uuid TEXT, batch_number TEXT NOT NULL DEFAULT '', send_status TEXT NOT NULL DEFAULT '', receipt_status TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, raw_json TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_sync_dispatch_batches_user ON sync_dispatch_batches(user_id, created_at DESC)",
        "CREATE TABLE IF NOT EXISTS send_receive_history (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, entry_type TEXT NOT NULL DEFAULT '', finished_at TEXT NOT NULL, raw_json TEXT NOT NULL)",
        "CREATE INDEX IF NOT EXISTS idx_sr_history_user ON send_receive_history(user_id, finished_at DESC)",
        "CREATE TABLE IF NOT EXISTS local_drafts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, draft_type TEXT NOT NULL, title TEXT DEFAULT '', payload_json TEXT NOT NULL, updated_at TEXT NOT NULL)"
    };

    private OfflineDatabaseHelper getHelper() {
        if (dbHelper == null) {
            synchronized (DB_LOCK) {
                if (dbHelper == null) {
                    dbHelper = new OfflineDatabaseHelper(getContext().getApplicationContext());
                }
            }
        }
        return dbHelper;
    }

    private static String nowIso() {
        return new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).format(new Date());
    }

    private static String[] toStringArgs(JSONArray params) {
        if (params == null || params.length() == 0) return new String[0];
        String[] args = new String[params.length()];
        for (int i = 0; i < params.length(); i++) {
            if (params.isNull(i)) {
                args[i] = null;
            } else {
                args[i] = String.valueOf(params.opt(i));
            }
        }
        return args;
    }

    private static void bindParams(SQLiteStatement stmt, JSONArray params) {
        stmt.clearBindings();
        if (params == null) return;
        for (int i = 0; i < params.length(); i++) {
            int bindIdx = i + 1;
            if (params.isNull(i)) {
                stmt.bindNull(bindIdx);
            } else {
                Object val = params.opt(i);
                if (val instanceof Number) {
                    if (val instanceof Double || val instanceof Float) {
                        stmt.bindDouble(bindIdx, ((Number) val).doubleValue());
                    } else {
                        stmt.bindLong(bindIdx, ((Number) val).longValue());
                    }
                } else if (val instanceof Boolean) {
                    stmt.bindLong(bindIdx, ((Boolean) val) ? 1L : 0L);
                } else {
                    stmt.bindString(bindIdx, String.valueOf(val));
                }
            }
        }
    }

    private static JSArray cursorToJsonArray(Cursor c) {
        JSArray arr = new JSArray();
        if (c == null) return arr;
        String[] cols = c.getColumnNames();
        while (c.moveToNext()) {
            JSObject row = new JSObject();
            for (int i = 0; i < cols.length; i++) {
                int type = c.getType(i);
                switch (type) {
                    case Cursor.FIELD_TYPE_NULL:
                        row.put(cols[i], JSONObject.NULL);
                        break;
                    case Cursor.FIELD_TYPE_INTEGER:
                        row.put(cols[i], c.getLong(i));
                        break;
                    case Cursor.FIELD_TYPE_FLOAT:
                        row.put(cols[i], c.getDouble(i));
                        break;
                    case Cursor.FIELD_TYPE_BLOB:
                        row.put(cols[i], "");
                        break;
                    case Cursor.FIELD_TYPE_STRING:
                    default:
                        row.put(cols[i], c.getString(i));
                        break;
                }
            }
            arr.put(row);
        }
        return arr;
    }

    @PluginMethod
    public void query(PluginCall call) {
        String sql = call.getString("sql");
        if (sql == null || sql.trim().isEmpty()) {
            call.reject("SQL query is required");
            return;
        }
        JSArray params = call.getArray("params", new JSArray());
        try {
            SQLiteDatabase db = getHelper().getReadableDatabase();
            Cursor c = db.rawQuery(sql, toStringArgs(params));
            try {
                JSArray rows = cursorToJsonArray(c);
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("rows", rows);
                call.resolve(res);
            } finally {
                c.close();
            }
        } catch (Exception e) {
            call.reject("SQLite query failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void queryOne(PluginCall call) {
        String sql = call.getString("sql");
        if (sql == null || sql.trim().isEmpty()) {
            call.reject("SQL query is required");
            return;
        }
        JSArray params = call.getArray("params", new JSArray());
        try {
            SQLiteDatabase db = getHelper().getReadableDatabase();
            Cursor c = db.rawQuery(sql, toStringArgs(params));
            try {
                JSArray rows = cursorToJsonArray(c);
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("row", rows.length() > 0 ? rows.get(0) : JSONObject.NULL);
                call.resolve(res);
            } finally {
                c.close();
            }
        } catch (Exception e) {
            call.reject("SQLite queryOne failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void execute(PluginCall call) {
        String sql = call.getString("sql");
        if (sql == null || sql.trim().isEmpty()) {
            call.reject("SQL statement is required");
            return;
        }
        JSArray params = call.getArray("params", new JSArray());
        synchronized (DB_LOCK) {
            try {
                SQLiteDatabase db = getHelper().getWritableDatabase();
                SQLiteStatement stmt = db.compileStatement(sql);
                try {
                    bindParams(stmt, params);
                    int changes = stmt.executeUpdateDelete();
                    JSObject res = new JSObject();
                    res.put("ok", true);
                    res.put("changes", changes);
                    call.resolve(res);
                } finally {
                    stmt.close();
                }
            } catch (Exception e) {
                call.reject("SQLite execute failed: " + e.getMessage(), e);
            }
        }
    }

    @PluginMethod
    public void runTransaction(PluginCall call) {
        JSArray steps = call.getArray("steps", new JSArray());
        synchronized (DB_LOCK) {
            SQLiteDatabase db = getHelper().getWritableDatabase();
            db.beginTransactionNonExclusive();
            try {
                JSArray results = new JSArray();
                for (int i = 0; i < steps.length(); i++) {
                    JSONObject step = steps.optJSONObject(i);
                    if (step == null) continue;
                    String sql = step.optString("sql", "");
                    String kind = step.optString("kind", "execute");
                    JSONArray params = step.optJSONArray("params");
                    if ("query".equals(kind)) {
                        Cursor c = db.rawQuery(sql, toStringArgs(params));
                        try {
                            results.put(cursorToJsonArray(c));
                        } finally {
                            c.close();
                        }
                    } else if ("queryOne".equals(kind)) {
                        Cursor c = db.rawQuery(sql, toStringArgs(params));
                        try {
                            JSArray arr = cursorToJsonArray(c);
                            results.put(arr.length() > 0 ? arr.get(0) : JSONObject.NULL);
                        } finally {
                            c.close();
                        }
                    } else {
                        SQLiteStatement stmt = db.compileStatement(sql);
                        try {
                            bindParams(stmt, params);
                            int changes = stmt.executeUpdateDelete();
                            JSObject itemRes = new JSObject();
                            itemRes.put("changes", changes);
                            results.put(itemRes);
                        } finally {
                            stmt.close();
                        }
                    }
                }
                db.setTransactionSuccessful();
                JSObject out = new JSObject();
                out.put("ok", true);
                out.put("results", results);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("SQLite transaction failed: " + e.getMessage(), e);
            } finally {
                db.endTransaction();
            }
        }
    }

    @PluginMethod
    public void kvGet(PluginCall call) {
        String namespace = call.getString("namespace", "default");
        String key = call.getString("key", "");
        try {
            SQLiteDatabase db = getHelper().getReadableDatabase();
            Cursor c = db.rawQuery(
                "SELECT value_json FROM kv_store WHERE namespace = ? AND key = ? LIMIT 1",
                new String[] { namespace, key }
            );
            try {
                JSObject res = new JSObject();
                res.put("ok", true);
                if (c.moveToFirst()) {
                    res.put("valueJson", c.getString(0));
                } else {
                    res.put("valueJson", JSONObject.NULL);
                }
                call.resolve(res);
            } finally {
                c.close();
            }
        } catch (Exception e) {
            call.reject("SQLite kvGet failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void kvSet(PluginCall call) {
        String namespace = call.getString("namespace", "default");
        String key = call.getString("key", "");
        String valueJson = call.getString("valueJson", "null");
        synchronized (DB_LOCK) {
            try {
                SQLiteDatabase db = getHelper().getWritableDatabase();
                SQLiteStatement stmt = db.compileStatement(
                    "INSERT INTO kv_store (namespace, key, value_json, updated_at) VALUES (?, ?, ?, ?) " +
                    "ON CONFLICT(namespace, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at"
                );
                try {
                    stmt.bindString(1, namespace);
                    stmt.bindString(2, key);
                    stmt.bindString(3, valueJson);
                    stmt.bindString(4, nowIso());
                    stmt.executeUpdateDelete();
                } finally {
                    stmt.close();
                }
                JSObject res = new JSObject();
                res.put("ok", true);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("SQLite kvSet failed: " + e.getMessage(), e);
            }
        }
    }

    @PluginMethod
    public void kvRemove(PluginCall call) {
        String namespace = call.getString("namespace", "default");
        String key = call.getString("key", "");
        synchronized (DB_LOCK) {
            try {
                SQLiteDatabase db = getHelper().getWritableDatabase();
                db.delete("kv_store", "namespace = ? AND key = ?", new String[] { namespace, key });
                JSObject res = new JSObject();
                res.put("ok", true);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("SQLite kvRemove failed: " + e.getMessage(), e);
            }
        }
    }

    @PluginMethod
    public void writeMedia(PluginCall call) {
        String mediaKey = call.getString("mediaKey", "");
        String dataUrl = call.getString("dataUrl", "");
        if (mediaKey == null || mediaKey.isEmpty()) {
            call.reject("mediaKey is required");
            return;
        }
        synchronized (DB_LOCK) {
            try {
                SQLiteDatabase db = getHelper().getWritableDatabase();
                SQLiteStatement stmt = db.compileStatement(
                    "INSERT INTO media_files (media_key, data_url, updated_at) VALUES (?, ?, ?) " +
                    "ON CONFLICT(media_key) DO UPDATE SET data_url = excluded.data_url, updated_at = excluded.updated_at"
                );
                try {
                    stmt.bindString(1, mediaKey);
                    stmt.bindString(2, dataUrl != null ? dataUrl : "");
                    stmt.bindString(3, nowIso());
                    stmt.executeUpdateDelete();
                } finally {
                    stmt.close();
                }
                JSObject res = new JSObject();
                res.put("ok", true);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("SQLite writeMedia failed: " + e.getMessage(), e);
            }
        }
    }

    @PluginMethod
    public void readMedia(PluginCall call) {
        String mediaKey = call.getString("mediaKey", "");
        if (mediaKey == null || mediaKey.isEmpty()) {
            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("dataUrl", JSONObject.NULL);
            call.resolve(res);
            return;
        }
        try {
            SQLiteDatabase db = getHelper().getReadableDatabase();
            Cursor c = db.rawQuery(
                "SELECT data_url FROM media_files WHERE media_key = ? LIMIT 1",
                new String[] { mediaKey }
            );
            try {
                JSObject res = new JSObject();
                res.put("ok", true);
                if (c.moveToFirst()) {
                    res.put("dataUrl", c.getString(0));
                } else {
                    res.put("dataUrl", JSONObject.NULL);
                }
                call.resolve(res);
            } finally {
                c.close();
            }
        } catch (Exception e) {
            call.reject("SQLite readMedia failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void getDiagnostics(PluginCall call) {
        try {
            SQLiteDatabase db = getHelper().getReadableDatabase();
            File dbFile = getContext().getDatabasePath(DB_NAME);
            int pendingOutbox = 0;
            Cursor c = db.rawQuery(
                "SELECT COUNT(*) FROM sync_outbox WHERE status IN ('local', 'pending', 'syncing', 'failed')",
                null
            );
            try {
                if (c.moveToFirst()) pendingOutbox = c.getInt(0);
            } finally {
                c.close();
            }
            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("engine", "android:sqlite");
            res.put("dbPath", dbFile != null ? dbFile.getAbsolutePath() : DB_NAME);
            res.put("schemaVersion", DB_VERSION);
            res.put("sizeBytes", dbFile != null && dbFile.exists() ? dbFile.length() : 0L);
            res.put("pendingOutbox", pendingOutbox);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("SQLite diagnostics failed: " + e.getMessage(), e);
        }
    }

    private static final class OfflineDatabaseHelper extends SQLiteOpenHelper {
        private final Context appContext;

        OfflineDatabaseHelper(Context context) {
            super(context, DB_NAME, null, DB_VERSION);
            this.appContext = context.getApplicationContext();
        }

        @Override
        public void onConfigure(SQLiteDatabase db) {
            super.onConfigure(db);
            db.enableWriteAheadLogging();
            db.setForeignKeyConstraintsEnabled(true);
        }

        @Override
        public void onCreate(SQLiteDatabase db) {
            db.beginTransaction();
            try {
                for (String stmt : V1_STATEMENTS) {
                    db.execSQL(stmt);
                }
                db.execSQL(
                    "INSERT OR REPLACE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
                    new Object[] { 1, "init_offline_first_sqlite_schema_v1", nowIso() }
                );
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
        }

        @Override
        public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
            backupDatabaseBeforeUpgrade(oldVersion);
            if (oldVersion < 1) {
                onCreate(db);
            }
        }

        private void backupDatabaseBeforeUpgrade(int oldVersion) {
            File dbFile = appContext.getDatabasePath(DB_NAME);
            if (dbFile == null || !dbFile.exists() || dbFile.length() == 0) return;
            File backupsDir = new File(appContext.getFilesDir(), "backups");
            if (!backupsDir.exists()) {
                //noinspection ResultOfMethodCallIgnored
                backupsDir.mkdirs();
            }
            String stamp = new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date());
            File dest = new File(backupsDir, "sqlite_pre_upgrade_v" + oldVersion + "_" + stamp + ".db");
            try (FileInputStream fis = new FileInputStream(dbFile);
                 FileOutputStream fos = new FileOutputStream(dest);
                 FileChannel inCh = fis.getChannel();
                 FileChannel outCh = fos.getChannel()) {
                inCh.transferTo(0, inCh.size(), outCh);
            } catch (Exception ignored) {
                // Best-effort backup
            }
        }
    }
}
