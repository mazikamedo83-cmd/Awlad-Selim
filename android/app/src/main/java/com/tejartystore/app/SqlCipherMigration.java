package com.tejartystore.app;

import android.content.Context;
import android.database.Cursor;

import net.zetetic.database.sqlcipher.SQLiteDatabase;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * Crash-safe, non-destructive migration from the legacy plaintext Android
 * SQLite file to a separate SQLCipher file. The legacy source is never
 * deleted here; callers may switch to the encrypted database only after this
 * method returns successfully.
 */
final class SqlCipherMigration {
    static final String LEGACY_DATABASE_NAME = "tejarty_offline_local.sqlite";
    static final String ENCRYPTED_DATABASE_NAME = "tejarty_offline_local.sqlcipher";
    private static final String TEMP_DATABASE_NAME = "tejarty_offline_local.sqlcipher.migrating";

    private SqlCipherMigration() {}

    static synchronized void ensureEncryptedDatabase(Context context, byte[] passphrase) throws Exception {
        if (passphrase == null || passphrase.length == 0) {
            throw new IllegalArgumentException("SQLCipher passphrase is unavailable.");
        }
        File encrypted = context.getDatabasePath(ENCRYPTED_DATABASE_NAME);
        File legacy = context.getDatabasePath(LEGACY_DATABASE_NAME);
        File temporary = context.getDatabasePath(TEMP_DATABASE_NAME);

        if (encrypted.exists()) {
            verifyEncryptedDatabase(encrypted, passphrase);
            return;
        }
        if (!legacy.exists()) {
            if (temporary.exists() && !temporary.delete()) {
                throw new IOException("Unable to remove an incomplete SQLCipher migration file.");
            }
            return;
        }
        deleteTemporaryArtifacts(temporary);

        SQLiteDatabase source = null;
        boolean published = false;
        try {
            // Empty passphrase opens the existing plaintext SQLite database
            // through SQLCipher without altering the source file.
            source = SQLiteDatabase.openDatabase(
                legacy.getAbsolutePath(), new byte[0], null,
                SQLiteDatabase.OPEN_READWRITE, null, null
            );
            try (Cursor integrity = source.rawQuery("PRAGMA quick_check", null)) {
                if (!integrity.moveToFirst() || !"ok".equalsIgnoreCase(integrity.getString(0)) || integrity.moveToNext()) {
                    throw new IOException("Legacy Android database failed quick_check; source data was preserved.");
                }
            }
            try (Cursor violations = source.rawQuery("PRAGMA foreign_key_check", null)) {
                if (violations.moveToFirst()) {
                    throw new IOException("Legacy Android database has foreign-key violations; source data was preserved.");
                }
            }

            String keyText = new String(passphrase, StandardCharsets.UTF_8);
            String escapedKey = keyText.replace("'", "''");
            String escapedPath = temporary.getAbsolutePath().replace("'", "''");
            source.rawExecSQL("ATTACH DATABASE '" + escapedPath + "' AS encrypted KEY '" + escapedKey + "'");
            try {
                try (Cursor export = source.rawQuery("SELECT sqlcipher_export('encrypted')", null)) {
                    if (!export.moveToFirst()) {
                        throw new IOException("SQLCipher export returned no completion result.");
                    }
                }
                source.rawExecSQL("PRAGMA encrypted.user_version = " + source.getVersion());
            } finally {
                source.rawExecSQL("DETACH DATABASE encrypted");
            }
            source.close();
            source = null;

            // The ATTACH/DETACH export must leave a self-contained destination.
            // Never publish a database while a temporary WAL/journal is pending.
            checkpointAndVerifyTemporary(temporary, passphrase);
            verifyEncryptedDatabase(temporary, passphrase);
            if (encrypted.exists()) {
                throw new IOException("Encrypted Android database appeared during migration; refusing to overwrite it.");
            }
            if (!temporary.renameTo(encrypted)) {
                throw new IOException("Unable to atomically publish the encrypted Android database.");
            }
            published = true;
            verifyEncryptedDatabase(encrypted, passphrase);
        } finally {
            if (source != null) {
                try { source.close(); } catch (Exception ignored) { }
            }
            if (!published && temporary.exists()) {
                // Remove the unpublished destination and all SQLite sidecars.
                // The original plaintext database is always retained.
                deleteTemporaryArtifacts(temporary);
            }
        }
    }


    private static void deleteTemporaryArtifacts(File databaseFile) throws IOException {
        SQLiteDatabase.deleteDatabase(databaseFile);
        String[] suffixes = { "", "-journal", "-wal", "-shm" };
        for (String suffix : suffixes) {
            File artifact = new File(databaseFile.getAbsolutePath() + suffix);
            if (artifact.exists() && !artifact.delete()) {
                throw new IOException("Unable to remove interrupted SQLCipher migration artifact: " + suffix);
            }
        }
    }

    private static void checkpointAndVerifyTemporary(File file, byte[] passphrase) throws Exception {
        if (!file.isFile() || file.length() == 0L) {
            throw new IOException("SQLCipher migration did not produce a database file.");
        }
        SQLiteDatabase database = SQLiteDatabase.openDatabase(
            file.getAbsolutePath(), passphrase, null,
            SQLiteDatabase.OPEN_READWRITE, null, null
        );
        try {
            try (Cursor mode = database.rawQuery("PRAGMA journal_mode", null)) {
                if (!mode.moveToFirst()) throw new IOException("Unable to inspect migration journal mode.");
                String journalMode = mode.getString(0);
                if ("wal".equalsIgnoreCase(journalMode)) {
                    try (Cursor checkpoint = database.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null)) {
                        if (!checkpoint.moveToFirst() || checkpoint.getInt(0) != 0 || checkpoint.getInt(1) != checkpoint.getInt(2)) {
                            throw new IOException("SQLCipher migration WAL checkpoint was incomplete.");
                        }
                    }
                }
            }
        } finally {
            database.close();
        }
        String[] sidecars = { "-wal", "-shm", "-journal" };
        for (String suffix : sidecars) {
            if (new File(file.getAbsolutePath() + suffix).exists()) {
                throw new IOException("SQLCipher migration left an uncheckpointed database sidecar: " + suffix);
            }
        }
    }

    private static void verifyEncryptedDatabase(File file, byte[] passphrase) throws Exception {
        if (!file.isFile() || file.length() == 0L) {
            throw new IOException("Encrypted Android database is missing or empty.");
        }
        byte[] sqliteHeader = new byte[] { 'S', 'Q', 'L', 'i', 't', 'e', ' ', 'f', 'o', 'r', 'm', 'a', 't', ' ', '3', 0 };
        try (java.io.FileInputStream input = new java.io.FileInputStream(file)) {
            byte[] header = new byte[sqliteHeader.length];
            int read = input.read(header);
            if (read != header.length || Arrays.equals(header, sqliteHeader)) {
                throw new IOException("SQLCipher destination is not a valid encrypted-header database.");
            }
        }
        SQLiteDatabase database = SQLiteDatabase.openDatabase(
            file.getAbsolutePath(), passphrase, null,
            SQLiteDatabase.OPEN_READWRITE, null, null
        );
        try {
            try (Cursor integrity = database.rawQuery("PRAGMA cipher_integrity_check", null)) {
                if (!integrity.moveToFirst() || !"ok".equalsIgnoreCase(integrity.getString(0)) || integrity.moveToNext()) {
                    throw new IOException("SQLCipher encrypted database integrity check failed.");
                }
            }
            try (Cursor integrity = database.rawQuery("PRAGMA quick_check", null)) {
                if (!integrity.moveToFirst() || !"ok".equalsIgnoreCase(integrity.getString(0)) || integrity.moveToNext()) {
                    throw new IOException("Encrypted Android SQLite quick_check failed.");
                }
            }
            try (Cursor violations = database.rawQuery("PRAGMA foreign_key_check", null)) {
                if (violations.moveToFirst()) {
                    throw new IOException("Encrypted Android database has foreign-key violations.");
                }
            }
        } finally {
            database.close();
        }
    }
}
