package com.tejartystore.app;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteException;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Arrays;
import java.util.Locale;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import net.zetetic.database.sqlcipher.SQLiteDatabase;
import net.zetetic.database.sqlcipher.SQLiteOpenHelper;
import net.zetetic.database.sqlcipher.SQLiteStatement;

@CapacitorPlugin(name = "LocalSqlite")
public class LocalSqlitePlugin extends Plugin {
    private static final int SCHEMA_VERSION = 3;
    private static final String DB_NAME = SqlCipherMigration.ENCRYPTED_DATABASE_NAME;

    private DbHelper dbHelper;


    private static boolean hasMultipleSqlStatements(String sql) {
        char quote = 0;
        boolean lineComment = false;
        boolean blockComment = false;
        boolean terminated = false;
        for (int i = 0; i < sql.length(); i++) {
            char ch = sql.charAt(i);
            char next = i + 1 < sql.length() ? sql.charAt(i + 1) : 0;
            if (lineComment) { if (ch == '\n') lineComment = false; continue; }
            if (blockComment) {
                if (ch == '*' && next == '/') { blockComment = false; i++; }
                continue;
            }
            if (quote != 0) {
                if (quote == ']' && ch == ']') quote = 0;
                else if (ch == quote) {
                    if (next == quote) i++;
                    else quote = 0;
                }
                continue;
            }
            if (ch == '-' && next == '-') { lineComment = true; i++; continue; }
            if (ch == '/' && next == '*') { blockComment = true; i++; continue; }
            if (ch == '\'' || ch == '"' || ch == '`') { quote = ch; continue; }
            if (ch == '[') { quote = ']'; continue; }
            if (ch == ';') { terminated = true; continue; }
            if (terminated && !Character.isWhitespace(ch)) return true;
        }
        return false;
    }

    private static java.util.List<String> splitSqlDefinitions(String source) {
        java.util.List<String> parts = new java.util.ArrayList<>();
        StringBuilder current = new StringBuilder();
        int depth = 0;
        char quote = 0;
        for (int i = 0; i < source.length(); i++) {
            char ch = source.charAt(i);
            if (quote != 0) {
                current.append(ch);
                if (ch == quote) {
                    if (i + 1 < source.length() && source.charAt(i + 1) == quote) {
                        current.append(source.charAt(++i));
                    } else {
                        quote = 0;
                    }
                }
                continue;
            }
            if (ch == '\'' || ch == '"' || ch == '`') {
                quote = ch;
                current.append(ch);
            } else if (ch == '(') {
                depth++;
                current.append(ch);
            } else if (ch == ')') {
                depth = Math.max(0, depth - 1);
                current.append(ch);
            } else if (ch == ',' && depth == 0) {
                String part = current.toString().trim();
                if (!part.isEmpty()) parts.add(part);
                current.setLength(0);
            } else {
                current.append(ch);
            }
        }
        String tail = current.toString().trim();
        if (!tail.isEmpty()) parts.add(tail);
        return parts;
    }

    private static final String[] SCHEMA_DDL = new String[] {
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
    };

    private static class DbHelper extends SQLiteOpenHelper {
        DbHelper(Context context, byte[] passphrase) {
            // SQLCipher 4.22.0 owns the database connection. The passphrase
            // originates from the Android Keystore-backed provider and is
            // retained only for this helper's connection lifecycle.
            super(context, DB_NAME, passphrase, null, SCHEMA_VERSION, 0, null, null, true);
        }

        @Override
        public void onConfigure(SQLiteDatabase db) {
            super.onConfigure(db);
            // Do not trust the Java class name alone: confirm the native SQLCipher
            // codec is loaded before any schema or application data is accessed.
            try (Cursor cipherVersion = db.rawQuery("PRAGMA cipher_version", null)) {
                if (!cipherVersion.moveToFirst()
                    || cipherVersion.getString(0) == null
                    || cipherVersion.getString(0).trim().isEmpty()) {
                    throw new SQLiteException("SQLCipher codec is unavailable; encrypted offline database access is blocked.");
                }
            }
            // WAL is requested by the SQLCipher SQLiteOpenHelper constructor.
            // Verify the effective journal mode instead of enabling it twice.
            boolean walEnabled;
            try (Cursor journalMode = db.rawQuery("PRAGMA journal_mode", null)) {
                walEnabled = journalMode.moveToFirst() && "wal".equalsIgnoreCase(journalMode.getString(0));
            }
            if (!walEnabled) {
                walEnabled = db.enableWriteAheadLogging();
                try (Cursor journalMode = db.rawQuery("PRAGMA journal_mode", null)) {
                    walEnabled = walEnabled && journalMode.moveToFirst()
                        && "wal".equalsIgnoreCase(journalMode.getString(0));
                }
            }
            if (!walEnabled) {
                throw new SQLiteException("SQLCipher could not enable and verify WAL mode; offline writes are blocked.");
            }
            db.setForeignKeyConstraintsEnabled(true);
            db.execSQL("PRAGMA synchronous = FULL");
            db.execSQL("PRAGMA secure_delete = ON");
            db.execSQL("PRAGMA busy_timeout = 5000");
            try (Cursor synchronous = db.rawQuery("PRAGMA synchronous", null)) {
                if (!synchronous.moveToFirst() || synchronous.getInt(0) != 2) {
                    throw new SQLiteException("SQLCipher FULL synchronous durability could not be verified; offline writes are blocked.");
                }
            }
            try (Cursor busyTimeout = db.rawQuery("PRAGMA busy_timeout", null)) {
                if (!busyTimeout.moveToFirst() || busyTimeout.getInt(0) != 5000) {
                    throw new SQLiteException("SQLCipher busy timeout could not be verified; offline writes are blocked.");
                }
            }
            try (Cursor secureDelete = db.rawQuery("PRAGMA secure_delete", null)) {
                if (!secureDelete.moveToFirst() || secureDelete.getInt(0) != 1) {
                    throw new SQLiteException("SQLCipher secure-delete could not be enabled; offline writes are blocked.");
                }
            }
        }

        @Override
        public void onOpen(SQLiteDatabase db) {
            super.onOpen(db);
            try (Cursor foreignKeys = db.rawQuery("PRAGMA foreign_keys", null)) {
                if (!foreignKeys.moveToFirst() || foreignKeys.getInt(0) != 1) {
                    throw new SQLiteException("Local SQLite foreign-key enforcement is disabled; offline writes are blocked.");
                }
            }
            // quick_check validates the local database structure without modifying
            // or rebuilding it. Preserve the file and fail closed if corruption is found.
            try (Cursor integrity = db.rawQuery("PRAGMA quick_check", null)) {
                if (!integrity.moveToFirst() || !"ok".equalsIgnoreCase(integrity.getString(0)) || integrity.moveToNext()) {
                    throw new SQLiteException("Local SQLite integrity check failed; local data is preserved and offline writes are blocked.");
                }
            }
            // quick_check does not report relational orphan rows; validate every
            // declared foreign key before allowing offline writes to continue.
            try (Cursor violations = db.rawQuery("PRAGMA foreign_key_check", null)) {
                if (violations.moveToFirst()) {
                    throw new SQLiteException("Local SQLite contains foreign-key violations; local data is preserved and offline writes are blocked.");
                }
            }
        }

        @Override
        public void onCreate(SQLiteDatabase db) {
            for (String ddl : SCHEMA_DDL) {
                db.execSQL(ddl);
            }
        }

        @Override
        public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
            // Create missing tables first, then add missing columns without dropping or
            // rebuilding existing tables. This preserves offline rows and pending outbox data.
            for (String ddl : SCHEMA_DDL) {
                if (ddl.startsWith("CREATE TABLE IF NOT EXISTS ")) {
                    db.execSQL(ddl);
                }
            }

            for (String ddl : SCHEMA_DDL) {
                if (!ddl.startsWith("CREATE TABLE IF NOT EXISTS ")) continue;
                int open = ddl.indexOf('(');
                int close = ddl.lastIndexOf(')');
                if (open < 0 || close <= open) continue;

                String tableName = ddl.substring("CREATE TABLE IF NOT EXISTS ".length(), open).trim();
                String definitions = ddl.substring(open + 1, close);
                java.util.HashSet<String> existingColumns = new java.util.HashSet<>();
                try (Cursor cursor = db.rawQuery("PRAGMA table_info('" + tableName.replace("'", "''") + "')", null)) {
                    while (cursor.moveToNext()) {
                        existingColumns.add(cursor.getString(cursor.getColumnIndexOrThrow("name")).toLowerCase(Locale.ROOT));
                    }
                }

                // Split only on top-level commas so nested CHECK/default expressions
                // and quoted text remain part of their original column definition.
                // Existing table constraints and keys are never rebuilt.
                for (String definition : splitSqlDefinitions(definitions)) {
                    String columnDefinition = definition.trim();
                    if (columnDefinition.isEmpty()) continue;
                    String upper = columnDefinition.toUpperCase(Locale.ROOT);
                    if (upper.startsWith("PRIMARY KEY") || upper.startsWith("FOREIGN KEY")
                        || upper.startsWith("UNIQUE") || upper.startsWith("CHECK")) continue;

                    String[] parts = columnDefinition.split("\\s+", 2);
                    if (parts.length < 2) continue;
                    String columnName = parts[0].replace("\"", "").replace("`", "");
                    if (existingColumns.contains(columnName.toLowerCase(Locale.ROOT))) continue;

                    // SQLite cannot add a NOT NULL column without a default to a populated
                    // table. Keep the declared type/default but make legacy additions nullable.
                    String additiveDefinition = parts[0] + " " + parts[1]
                        .replaceAll("(?i)\\s+NOT\\s+NULL", "")
                        .replaceAll("(?i)\\s+PRIMARY\\s+KEY", "")
                        .replaceAll("(?i)\\s+UNIQUE", "")
                        .replaceAll("(?i)\\s+REFERENCES\\s+[^ ]+(?:\\s+ON\\s+DELETE\\s+\\w+)?", "");
                    db.execSQL("ALTER TABLE \"" + tableName.replace("\"", "\"\"")
                        + "\" ADD COLUMN " + additiveDefinition);
                    existingColumns.add(columnName.toLowerCase(Locale.ROOT));
                }
            }

            // Recreate indexes only after every referenced column has been added.
            for (String ddl : SCHEMA_DDL) {
                if (ddl.startsWith("CREATE INDEX ") || ddl.startsWith("CREATE UNIQUE INDEX ")) {
                    db.execSQL(ddl);
                }
            }
        }
    }

    private synchronized DbHelper getHelper() {
        if (dbHelper == null) {
            byte[] passphrase = null;
            try {
                System.loadLibrary("sqlcipher");
                passphrase = SqlCipherKeyProvider.getOrCreateDatabaseKey(getContext());
                SqlCipherMigration.ensureEncryptedDatabase(getContext(), passphrase);
                dbHelper = new DbHelper(getContext(), passphrase);
                // Open immediately so the helper consumes the passphrase while
                // it is still available; all subsequent access uses this handle.
                dbHelper.getWritableDatabase();
            } catch (Exception error) {
                if (dbHelper != null) {
                    try { dbHelper.close(); } catch (Exception closeError) { error.addSuppressed(closeError); }
                    dbHelper = null;
                }
                if (passphrase != null) Arrays.fill(passphrase, (byte) 0);
                throw new SQLiteException("Encrypted local database could not be opened safely; existing data was preserved.", error);
            }
        }
        return dbHelper;
    }

    private static String nowIso() {
        SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        sdf.setTimeZone(TimeZone.getTimeZone("UTC"));
        return sdf.format(new Date());
    }

    private static String[] toStringArgs(JSONArray params) {
        if (params == null || params.length() == 0) return new String[0];
        String[] out = new String[params.length()];
        for (int i = 0; i < params.length(); i++) {
            Object v = params.opt(i);
            if (v == null || v == JSONObject.NULL) {
                out[i] = null;
            } else if (v instanceof Boolean) {
                out[i] = ((Boolean) v) ? "1" : "0";
            } else {
                out[i] = String.valueOf(v);
            }
        }
        return out;
    }

    private static void bindObjectArgs(SQLiteStatement stmt, JSONArray params) {
        stmt.clearBindings();
        if (params == null) return;
        for (int i = 0; i < params.length(); i++) {
            int bindIdx = i + 1;
            Object v = params.opt(i);
            if (v == null || v == JSONObject.NULL) {
                stmt.bindNull(bindIdx);
            } else if (v instanceof Boolean) {
                stmt.bindLong(bindIdx, ((Boolean) v) ? 1L : 0L);
            } else if (v instanceof Integer || v instanceof Long) {
                stmt.bindLong(bindIdx, ((Number) v).longValue());
            } else if (v instanceof Number) {
                stmt.bindDouble(bindIdx, ((Number) v).doubleValue());
            } else {
                stmt.bindString(bindIdx, String.valueOf(v));
            }
        }
    }

    private static JSObject cursorRowToJsObject(Cursor cursor) {
        JSObject obj = new JSObject();
        int cols = cursor.getColumnCount();
        for (int i = 0; i < cols; i++) {
            String name = cursor.getColumnName(i);
            int type = cursor.getType(i);
            if (type == Cursor.FIELD_TYPE_NULL) {
                obj.put(name, JSONObject.NULL);
            } else if (type == Cursor.FIELD_TYPE_INTEGER) {
                obj.put(name, cursor.getLong(i));
            } else if (type == Cursor.FIELD_TYPE_FLOAT) {
                obj.put(name, cursor.getDouble(i));
            } else if (type == Cursor.FIELD_TYPE_BLOB) {
                obj.put(name, new String(cursor.getBlob(i)));
            } else {
                obj.put(name, cursor.getString(i));
            }
        }
        return obj;
    }

    private JSArray runQuery(SQLiteDatabase db, String sql, JSONArray params) {
        JSArray rows = new JSArray();
        try (Cursor cursor = db.rawQuery(sql, toStringArgs(params))) {
            while (cursor.moveToNext()) {
                rows.put(cursorRowToJsObject(cursor));
            }
        }
        return rows;
    }

    private int runExecute(SQLiteDatabase db, String sql, JSONArray params) {
        SQLiteStatement stmt = db.compileStatement(sql);
        try {
            bindObjectArgs(stmt, params);
            // executeUpdateDelete only supports UPDATE/DELETE. Repository writes
            // also use INSERT/REPLACE, so execute() is required for all statement
            // kinds; SQLite's changes() reports the affected-row count afterward.
            stmt.execute();
            try (Cursor cursor = db.rawQuery("SELECT changes()", null)) {
                return cursor.moveToFirst() ? cursor.getInt(0) : 0;
            }
        } finally {
            stmt.close();
        }
    }

    private static JSArray getArrayArg(PluginCall call, String name) {
        JSArray arr = call.getArray(name, new JSArray());
        return arr != null ? arr : new JSArray();
    }

    @PluginMethod
    public void query(PluginCall call) {
        String sql = call.getString("sql", "");
        JSArray params = getArrayArg(call, "params");
        try {
            SQLiteDatabase db = getHelper().getReadableDatabase();
            JSArray rows = runQuery(db, sql, params);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("rows", rows);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("SQLite query failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void queryOne(PluginCall call) {
        String sql = call.getString("sql", "");
        JSArray params = getArrayArg(call, "params");
        try {
            SQLiteDatabase db = getHelper().getReadableDatabase();
            JSObject row = null;
            try (Cursor cursor = db.rawQuery(sql, toStringArgs(params))) {
                if (cursor.moveToFirst()) {
                    row = cursorRowToJsObject(cursor);
                }
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("row", row == null ? JSONObject.NULL : row);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("SQLite queryOne failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void execute(PluginCall call) {
        String sql = call.getString("sql", "");
        JSArray params = getArrayArg(call, "params");
        try {
            SQLiteDatabase db = getHelper().getWritableDatabase();
            int changes = runExecute(db, sql, params);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("changes", changes);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("SQLite execute failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void runTransaction(PluginCall call) {
        JSArray steps = getArrayArg(call, "steps");
        for (int i = 0; i < steps.length(); i++) {
            JSONObject step = steps.optJSONObject(i);
            String kind = step == null ? "" : step.optString("kind", "execute");
            String sql = step == null ? "" : step.optString("sql", "").trim();
            Object rawParams = step == null ? null : step.opt("params");
            if (step == null || sql.isEmpty()
                || !("execute".equals(kind) || "query".equals(kind) || "queryOne".equals(kind))
                || (rawParams != null && rawParams != JSONObject.NULL && !(rawParams instanceof JSONArray))) {
                call.reject("Invalid SQLite transaction step at index " + i);
                return;
            }
            if (hasMultipleSqlStatements(sql) || sql.matches("(?is)^\\s*(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE|PRAGMA|ATTACH|DETACH|VACUUM)\\b.*")) {
                call.reject("SQLite transaction step " + i + " contains a forbidden transaction/database-control statement");
                return;
            }
        }
        if (steps.length() == 0) {
            JSObject empty = new JSObject();
            empty.put("ok", true);
            empty.put("results", new JSArray());
            call.resolve(empty);
            return;
        }
        SQLiteDatabase db = null;
        JSArray results = new JSArray();
        boolean transactionStarted = false;
        try {
            db = getHelper().getWritableDatabase();
            db.beginTransactionNonExclusive();
            transactionStarted = true;
            for (int i = 0; i < steps.length(); i++) {
                JSONObject step = steps.optJSONObject(i);
                String kind = step.optString("kind", "execute");
                String sql = step.optString("sql", "").trim();
                JSONArray params = step.optJSONArray("params");
                if ("query".equals(kind)) {
                    results.put(runQuery(db, sql, params));
                } else if ("queryOne".equals(kind)) {
                    JSObject one = null;
                    try (Cursor cursor = db.rawQuery(sql, toStringArgs(params))) {
                        if (cursor.moveToFirst()) {
                            one = cursorRowToJsObject(cursor);
                        }
                    }
                    results.put(one == null ? JSONObject.NULL : one);
                } else {
                    int changes = runExecute(db, sql, params);
                    JSObject r = new JSObject();
                    r.put("changes", changes);
                    results.put(r);
                }
            }
            db.setTransactionSuccessful();
            db.endTransaction();
            transactionStarted = false;
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("results", results);
            call.resolve(ret);
        } catch (Exception e) {
            if (transactionStarted && db != null) {
                try {
                    db.endTransaction();
                } catch (Exception rollbackError) {
                    e.addSuppressed(rollbackError);
                }
            }
            call.reject("SQLite transaction failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void kvGet(PluginCall call) {
        String ns = call.getString("namespace", "");
        String key = call.getString("key", "");
        try {
            SQLiteDatabase db = getHelper().getReadableDatabase();
            String valueJson = null;
            try (Cursor cursor = db.rawQuery(
                "SELECT value_json FROM kv_store WHERE namespace = ? AND key = ?",
                new String[] { ns, key }
            )) {
                if (cursor.moveToFirst()) {
                    valueJson = cursor.getString(0);
                }
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("valueJson", valueJson == null ? JSONObject.NULL : valueJson);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("SQLite kvGet failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void kvSet(PluginCall call) {
        String ns = call.getString("namespace", "");
        String key = call.getString("key", "");
        String valueJson = call.getString("valueJson", "null");
        try {
            SQLiteDatabase db = getHelper().getWritableDatabase();
            ContentValues cv = new ContentValues();
            cv.put("namespace", ns);
            cv.put("key", key);
            cv.put("value_json", valueJson);
            cv.put("updated_at", nowIso());
            long rowId = db.insertWithOnConflict("kv_store", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
            if (rowId == -1L) throw new SQLiteException("SQLite did not persist the KV value");
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("SQLite kvSet failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void kvRemove(PluginCall call) {
        String ns = call.getString("namespace", "");
        String key = call.getString("key", "");
        try {
            SQLiteDatabase db = getHelper().getWritableDatabase();
            db.delete("kv_store", "namespace = ? AND key = ?", new String[] { ns, key });
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("SQLite kvRemove failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void writeMedia(PluginCall call) {
        String mediaKey = call.getString("mediaKey", "");
        String dataUrl = call.getString("dataUrl", "");
        try {
            SQLiteDatabase db = getHelper().getWritableDatabase();
            ContentValues cv = new ContentValues();
            cv.put("media_key", mediaKey);
            cv.put("data_url", dataUrl);
            cv.put("updated_at", nowIso());
            long rowId = db.insertWithOnConflict("media_store", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
            if (rowId == -1L) throw new SQLiteException("SQLite did not persist the media value");
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("SQLite writeMedia failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void readMedia(PluginCall call) {
        String mediaKey = call.getString("mediaKey", "");
        try {
            SQLiteDatabase db = getHelper().getReadableDatabase();
            String dataUrl = null;
            try (Cursor cursor = db.rawQuery(
                "SELECT data_url FROM media_store WHERE media_key = ?",
                new String[] { mediaKey }
            )) {
                if (cursor.moveToFirst()) {
                    dataUrl = cursor.getString(0);
                }
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("dataUrl", dataUrl == null ? JSONObject.NULL : dataUrl);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("SQLite readMedia failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void getDiagnostics(PluginCall call) {
        try {
            SQLiteDatabase db = getHelper().getReadableDatabase();
            File dbFile = getContext().getDatabasePath(DB_NAME);
            long sizeBytes = dbFile.exists() ? dbFile.length() : 0L;
            long pendingOutbox = 0L;
            try (Cursor cursor = db.rawQuery(
                "SELECT COUNT(*) FROM sync_outbox WHERE status IN ('pending', 'failed')",
                null
            )) {
                if (cursor.moveToFirst()) {
                    pendingOutbox = cursor.getLong(0);
                }
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            String cipherVersionValue = null;
            try (Cursor cipherVersion = db.rawQuery("PRAGMA cipher_version", null)) {
                if (cipherVersion.moveToFirst()) cipherVersionValue = cipherVersion.getString(0);
            }
            if (cipherVersionValue == null || cipherVersionValue.trim().isEmpty()) {
                throw new SQLiteException("SQLCipher codec is unavailable; refusing to report encrypted database diagnostics.");
            }
            ret.put("engine", "android:sqlcipher");
            ret.put("encryption", "sqlcipher-at-rest");
            ret.put("cipherVersion", cipherVersionValue);
            ret.put("dbPath", dbFile.getAbsolutePath());
            ret.put("schemaVersion", SCHEMA_VERSION);
            ret.put("sizeBytes", sizeBytes);
            ret.put("pendingOutbox", pendingOutbox);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("SQLite getDiagnostics failed: " + e.getMessage(), e);
        }
    }
}
