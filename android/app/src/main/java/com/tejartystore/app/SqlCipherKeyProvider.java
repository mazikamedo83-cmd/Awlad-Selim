package com.tejartystore.app;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.SecureRandom;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Device-bound SQLCipher passphrase storage.
 *
 * The random database key is AES-GCM wrapped by a non-exportable Android
 * Keystore key. Only the authenticated ciphertext is persisted, under
 * noBackupFilesDir. Callers must clear the returned passphrase byte array
 * after the SQLCipher connection has consumed it.
 *
 * This provider deliberately does not open, migrate, or replace databases.
 */
final class SqlCipherKeyProvider {
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String WRAPPING_ALIAS = "tejarty.sqlite.sqlcipher.wrap.v1";
    private static final String KEY_FILE = "tejarty_sqlcipher_key.v1";
    private static final byte[] MAGIC = new byte[] { 'T', 'J', 'S', 'Q', 'L', 'K', '1' };
    private static final int IV_LENGTH = 12;
    private static final int KEY_LENGTH = 64;
    private static final int TAG_BITS = 128;
    private static final SecureRandom RANDOM = new SecureRandom();

    private SqlCipherKeyProvider() {}

    static synchronized byte[] getOrCreateDatabaseKey(Context context) throws Exception {
        Context app = context.getApplicationContext();
        File keyFile = new File(app.getNoBackupFilesDir(), KEY_FILE);
        KeyStore keyStore = KeyStore.getInstance(KEYSTORE);
        keyStore.load(null);

        if (keyFile.exists()) {
            if (!keyStore.containsAlias(WRAPPING_ALIAS)) {
                throw new IOException("SQLCipher wrapping key is missing; refusing to replace the device database key.");
            }
            return unwrapDatabaseKey(app, keyStore.getKey(WRAPPING_ALIAS, null), keyFile);
        }

        // A missing envelope with an existing Keystore alias can indicate lost
        // key material. Never silently mint a replacement for an existing DB.
        File databaseFile = app.getDatabasePath(SqlCipherMigration.ENCRYPTED_DATABASE_NAME);
        if (keyStore.containsAlias(WRAPPING_ALIAS) || databaseFile.exists()) {
            throw new IOException("SQLCipher key material is incomplete; database access is blocked to protect existing data.");
        }

        SecretKey wrappingKey = createWrappingKey();
        byte[] randomKey = new byte[32];
        RANDOM.nextBytes(randomKey);
        byte[] databaseKey = toPassphraseHex(randomKey);
        Arrays.fill(randomKey, (byte) 0);
        boolean persisted = false;
        try {
            writeWrappedKey(app, wrappingKey, databaseKey, keyFile);
            persisted = true;
            return databaseKey;
        } finally {
            if (!persisted) {
                Arrays.fill(databaseKey, (byte) 0);
                KeyStore cleanup = KeyStore.getInstance(KEYSTORE);
                cleanup.load(null);
                if (cleanup.containsAlias(WRAPPING_ALIAS)) cleanup.deleteEntry(WRAPPING_ALIAS);
            }
        }
    }


    private static byte[] toPassphraseHex(byte[] rawKey) {
        final byte[] hex = "0123456789abcdef".getBytes(StandardCharsets.US_ASCII);
        byte[] encoded = new byte[rawKey.length * 2];
        for (int i = 0; i < rawKey.length; i++) {
            int value = rawKey[i] & 0xff;
            encoded[i * 2] = hex[value >>> 4];
            encoded[i * 2 + 1] = hex[value & 0x0f];
        }
        return encoded;
    }

    private static SecretKey createWrappingKey() throws Exception {
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(new KeyGenParameterSpec.Builder(
                WRAPPING_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build());
        return generator.generateKey();
    }

    private static byte[] associatedData(Context context) {
        return (context.getPackageName() + ":" + KEY_FILE).getBytes(StandardCharsets.UTF_8);
    }

    private static void writeWrappedKey(Context context, SecretKey wrappingKey,
                                        byte[] databaseKey, File destination) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, wrappingKey);
        cipher.updateAAD(associatedData(context));
        byte[] iv = cipher.getIV();
        byte[] encrypted = cipher.doFinal(databaseKey);
        if (iv == null || iv.length != IV_LENGTH) {
            throw new IOException("Android Keystore returned an invalid AES-GCM IV.");
        }

        ByteBuffer envelope = ByteBuffer.allocate(MAGIC.length + 1 + IV_LENGTH + encrypted.length);
        envelope.put(MAGIC);
        envelope.put((byte) 1);
        envelope.put(iv);
        envelope.put(encrypted);

        File parent = destination.getParentFile();
        if (parent == null || (!parent.exists() && !parent.mkdirs())) {
            throw new IOException("Unable to create private SQLCipher key directory.");
        }
        File temporary = new File(parent, KEY_FILE + ".tmp");
        try (FileOutputStream output = new FileOutputStream(temporary, false)) {
            output.write(envelope.array());
            output.flush();
            output.getFD().sync();
        } catch (Exception error) {
            // Keep no partial key envelope that could be mistaken for a valid key.
            if (temporary.exists() && !temporary.delete()) error.addSuppressed(
                    new IOException("Unable to remove incomplete SQLCipher key envelope."));
            throw error;
        }

        if (destination.exists()) {
            temporary.delete();
            throw new IOException("SQLCipher key envelope appeared during initialization; refusing to replace it.");
        }
        if (!temporary.renameTo(destination)) {
            temporary.delete();
            throw new IOException("Unable to atomically publish SQLCipher key envelope.");
        }
        try (FileInputStream input = new FileInputStream(destination)) {
            ByteArrayOutputStream readback = new ByteArrayOutputStream();
            byte[] buffer = new byte[256];
            int count;
            while ((count = input.read(buffer)) != -1) readback.write(buffer, 0, count);
            if (!Arrays.equals(envelope.array(), readback.toByteArray())) {
                if (!destination.delete()) {
                    throw new IOException("SQLCipher key envelope read-back failed and the invalid envelope could not be removed.");
                }
                throw new IOException("SQLCipher key envelope read-back verification failed.");
            }
        }
    }

    private static byte[] unwrapDatabaseKey(Context context, java.security.Key wrappingKey,
                                            File keyFile) throws Exception {
        byte[] envelope;
        try (FileInputStream input = new FileInputStream(keyFile);
             ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[256];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            envelope = output.toByteArray();
        }
        int minimumLength = MAGIC.length + 1 + IV_LENGTH + KEY_LENGTH + 16;
        if (envelope.length != minimumLength) {
            throw new IOException("SQLCipher key envelope has an invalid length; database access is blocked.");
        }
        ByteBuffer data = ByteBuffer.wrap(envelope);
        byte[] magic = new byte[MAGIC.length];
        data.get(magic);
        int version = data.get() & 0xff;
        if (!Arrays.equals(MAGIC, magic) || version != 1) {
            throw new IOException("SQLCipher key envelope format is unsupported; database access is blocked.");
        }
        byte[] iv = new byte[IV_LENGTH];
        data.get(iv);
        byte[] ciphertext = new byte[data.remaining()];
        data.get(ciphertext);

        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, wrappingKey, new GCMParameterSpec(TAG_BITS, iv));
        cipher.updateAAD(associatedData(context));
        byte[] databaseKey = cipher.doFinal(ciphertext);
        if (databaseKey.length != KEY_LENGTH) {
            Arrays.fill(databaseKey, (byte) 0);
            throw new IOException("Unwrapped SQLCipher key has an invalid length.");
        }
        return databaseKey;
    }
}
