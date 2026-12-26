/**
 * TEJARTY STORE — Safe Android Local SQLite & Outbox Migration Engine
 *
 * Purpose:
 *   Provides a verified, non-destructive local export/import bundle format to migrate
 *   SQLite business cache, pending sync_outbox operations, dispatch batches, conflicts,
 *   history, and non-secret preferences from legacy com.awladselim.erp to com.tejartystore.app.
 *
 * Mandatory Security Guarantees:
 *   1. NEVER exports or copies Android Keystore master keys, JWT tokens, passwords,
 *      refresh tokens, or secure_vault secrets. Target app MUST re-initialize its own
 *      Keystore key and re-authenticate the user (reauthRequired: true).
 *   2. Verifies SHA-256 checksum over the canonical payload before ANY database write.
 *   3. Verifies exact pending sync_outbox count and operation_id parity both before
 *      export and after atomic import inside SQLite.
 *   4. NEVER deletes existing local pending operations or the source app/database.
 */
import type { SqliteDriverAdapter, SqliteTransactionStep } from './sqliteDriver';

export const ANDROID_MIGRATION_BUNDLE_FORMAT = 'tejarty-android-local-migration-v1';
export const ANDROID_MIGRATION_SCHEMA_VERSION = 1;

/**
 * Explicitly allowed SQLite tables for local migration (whitelist — prevents arbitrary SQL injection).
 */
export const MIGRATION_TABLES = [
  'meta',
  'kv_store',
  'media_store',
  'product_groups',
  'categories',
  'product_units',
  'warehouses',
  'products',
  'customers',
  'suppliers',
  'cashboxes',
  'invoices',
  'invoice_items',
  'financial_transactions',
  'stock_movements',
  'sync_outbox',
  'sync_conflicts',
  'sync_dispatch_batches',
  'send_receive_history',
] as const;

export type MigrationTableName = (typeof MIGRATION_TABLES)[number];

/**
 * Patterns for kv_store keys / namespaces that may contain authentication secrets or
 * Keystore-bound material and MUST NEVER be exported into a portable migration bundle.
 */
const FORBIDDEN_SECRET_PATTERN =
  /(keystore|secure_vault|access_token|refresh_token|jwt|password|secret|bearer|session_token|dpapi|private_key)/i;

export interface AndroidMigrationPayload {
  tables: Record<string, Array<Record<string, unknown>>>;
  nonSecretSettings: Record<string, unknown>;
}

export interface AndroidMigrationBundle {
  format: typeof ANDROID_MIGRATION_BUNDLE_FORMAT;
  schemaVersion: typeof ANDROID_MIGRATION_SCHEMA_VERSION;
  exportedAt: string;
  sourceAppId: string;
  sourceDeviceId: string;
  reauthRequired: true;
  excludedSecretPolicy: 'strip_keystore_and_auth_tokens';
  counts: {
    tableRows: Record<string, number>;
    totalRows: number;
    outboxTotal: number;
    pendingOutboxCount: number;
    pendingOperationIds: string[];
    skippedSecretKvCount: number;
  };
  payloadSha256: string;
  payload: AndroidMigrationPayload;
}

export interface MigrationVerificationResult {
  valid: boolean;
  error?: string;
  computedSha256?: string;
  bundle?: AndroidMigrationBundle;
}

export interface MigrationImportResult {
  ok: boolean;
  reauthRequired: true;
  sourceAppId: string;
  importedTables: Record<string, number>;
  sourcePendingOutboxCount: number;
  targetPendingOutboxBefore: number;
  targetPendingOutboxAfter: number;
  verifiedPendingOperationIds: number;
  payloadSha256: string;
}

const IDENT_RE = /^[a-z_][a-z0-9_]*$/;

function assertSafeIdentifier(ident: string): string {
  if (!IDENT_RE.test(ident)) {
    throw new Error(`Unsafe SQLite identifier blocked: ${ident}`);
  }
  return ident;
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const gCrypto = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto;
  if (gCrypto?.subtle) {
    const digest = await gCrypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Node.js fallback for test runners without globalThis.crypto.subtle
  const nodeCrypto = await import('node:crypto');
  return nodeCrypto.createHash('sha256').update(bytes).digest('hex');
}

function isForbiddenSecretKv(namespace: unknown, key: unknown): boolean {
  const ns = String(namespace ?? '');
  const k = String(key ?? '');
  return FORBIDDEN_SECRET_PATTERN.test(ns) || FORBIDDEN_SECRET_PATTERN.test(k);
}

function sanitizeSettingsObject(input: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(input)) {
    if (FORBIDDEN_SECRET_PATTERN.test(key)) continue;
    out[key] = val;
  }
  return out;
}

function extractPendingOutboxStats(rows: Array<Record<string, unknown>>): {
  pendingCount: number;
  pendingOperationIds: string[];
} {
  const ids: string[] = [];
  for (const row of rows) {
    const status = String(row?.status ?? '').toLowerCase();
    if (status === 'pending' || status === 'failed') {
      const opId = String(row?.operation_id ?? row?.operationId ?? '').trim();
      if (opId) ids.push(opId);
    }
  }
  ids.sort();
  return { pendingCount: ids.length, pendingOperationIds: ids };
}

async function listExistingTables(driver: SqliteDriverAdapter): Promise<Set<string>> {
  const rows = (await driver.query(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`
  )) as Array<{ name: string }>;
  return new Set((rows || []).map((r) => String(r.name)));
}

/**
 * Exports local SQLite tables + pending sync_outbox + non-secret settings into a
 * SHA-256 checksummed JSON bundle. Strips all auth tokens & Keystore-related entries.
 */
export async function exportLocalMigrationBundle(params: {
  driver: SqliteDriverAdapter;
  sourceAppId?: string;
  sourceDeviceId?: string;
  nonSecretSettings?: Record<string, unknown>;
}): Promise<{ bundle: AndroidMigrationBundle; json: string }> {
  const {
    driver,
    sourceAppId = 'com.awladselim.erp',
    sourceDeviceId = '',
    nonSecretSettings = {},
  } = params;

  const existingTables = await listExistingTables(driver);
  const tables: Record<string, Array<Record<string, unknown>>> = {};
  const tableRows: Record<string, number> = {};
  let totalRows = 0;
  let skippedSecretKvCount = 0;

  for (const table of MIGRATION_TABLES) {
    if (!existingTables.has(table)) continue;
    const safeTable = assertSafeIdentifier(table);
    const rawRows = (await driver.query(`SELECT * FROM ${safeTable}`)) as Array<Record<string, unknown>>;
    let rows = rawRows || [];

    if (table === 'kv_store') {
      const filtered: Array<Record<string, unknown>> = [];
      for (const row of rows) {
        if (isForbiddenSecretKv(row.namespace, row.key)) {
          skippedSecretKvCount++;
          continue;
        }
        filtered.push(row);
      }
      rows = filtered;
    }

    tables[table] = rows;
    tableRows[table] = rows.length;
    totalRows += rows.length;
  }

  const outboxRows = tables.sync_outbox || [];
  const { pendingCount, pendingOperationIds } = extractPendingOutboxStats(outboxRows);

  const payload: AndroidMigrationPayload = {
    tables,
    nonSecretSettings: sanitizeSettingsObject(nonSecretSettings),
  };
  const payloadSha256 = await sha256Hex(stableStringify(payload));

  const bundle: AndroidMigrationBundle = {
    format: ANDROID_MIGRATION_BUNDLE_FORMAT,
    schemaVersion: ANDROID_MIGRATION_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    sourceAppId: String(sourceAppId || 'com.awladselim.erp').trim(),
    sourceDeviceId: String(sourceDeviceId || '').trim(),
    reauthRequired: true,
    excludedSecretPolicy: 'strip_keystore_and_auth_tokens',
    counts: {
      tableRows,
      totalRows,
      outboxTotal: outboxRows.length,
      pendingOutboxCount: pendingCount,
      pendingOperationIds,
      skippedSecretKvCount,
    },
    payloadSha256,
    payload,
  };

  return {
    bundle,
    json: JSON.stringify(bundle, null, 2),
  };
}

/**
 * Strictly validates bundle format, SHA-256 integrity, secret-stripping guarantee,
 * and pending outbox count/operationId consistency before any write is allowed.
 */
export async function verifyLocalMigrationBundle(rawJson: string): Promise<MigrationVerificationResult> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(rawJson || ''));
  } catch (err) {
    return { valid: false, error: `Invalid migration bundle JSON: ${(err as Error).message}` };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, error: 'Migration bundle must be a JSON object.' };
  }

  const b = parsed as Partial<AndroidMigrationBundle>;
  if (b.format !== ANDROID_MIGRATION_BUNDLE_FORMAT) {
    return { valid: false, error: `Unsupported migration bundle format: ${String(b.format)}` };
  }
  if (b.schemaVersion !== ANDROID_MIGRATION_SCHEMA_VERSION) {
    return { valid: false, error: `Unsupported migration schema version: ${String(b.schemaVersion)}` };
  }
  if (b.reauthRequired !== true) {
    return { valid: false, error: 'Migration bundle must enforce reauthRequired=true (Keystore keys cannot be transferred).' };
  }
  if (!b.payload || typeof b.payload !== 'object' || !b.payload.tables || typeof b.payload.tables !== 'object') {
    return { valid: false, error: 'Migration bundle payload.tables is missing or invalid.' };
  }
  if (!b.counts || typeof b.counts !== 'object' || typeof b.payloadSha256 !== 'string' || b.payloadSha256.length !== 64) {
    return { valid: false, error: 'Migration bundle integrity metadata is missing or malformed.' };
  }

  // Enforce whitelist of table names & block secret leakage inside kv_store/settings
  const allowedSet = new Set<string>(MIGRATION_TABLES);
  for (const [tableName, rows] of Object.entries(b.payload.tables)) {
    if (!allowedSet.has(tableName)) {
      return { valid: false, error: `Disallowed table in migration bundle: ${tableName}` };
    }
    if (!Array.isArray(rows)) {
      return { valid: false, error: `Table '${tableName}' rows must be an array.` };
    }
    if (tableName === 'kv_store') {
      for (const row of rows) {
        if (isForbiddenSecretKv(row?.namespace, row?.key)) {
          return { valid: false, error: 'Migration bundle rejected: contains forbidden auth/Keystore secret entry in kv_store.' };
        }
      }
    }
  }
  if (b.payload.nonSecretSettings && typeof b.payload.nonSecretSettings === 'object') {
    for (const key of Object.keys(b.payload.nonSecretSettings)) {
      if (FORBIDDEN_SECRET_PATTERN.test(key)) {
        return { valid: false, error: `Migration bundle rejected: forbidden secret key '${key}' in nonSecretSettings.` };
      }
    }
  }

  const computedSha256 = await sha256Hex(stableStringify(b.payload));
  if (computedSha256 !== b.payloadSha256) {
    return {
      valid: false,
      computedSha256,
      error: `SHA-256 checksum mismatch (expected ${b.payloadSha256}, computed ${computedSha256}).`,
    };
  }

  const outboxRows = b.payload.tables.sync_outbox || [];
  const { pendingCount, pendingOperationIds } = extractPendingOutboxStats(outboxRows);
  if (pendingCount !== b.counts.pendingOutboxCount) {
    return {
      valid: false,
      computedSha256,
      error: `Pending outbox count mismatch (manifest=${b.counts.pendingOutboxCount}, actual=${pendingCount}).`,
    };
  }
  const manifestIds = [...(b.counts.pendingOperationIds || [])].map(String).sort();
  if (JSON.stringify(manifestIds) !== JSON.stringify(pendingOperationIds)) {
    return {
      valid: false,
      computedSha256,
      error: 'Pending outbox operation IDs do not match manifest.',
    };
  }

  return {
    valid: true,
    computedSha256,
    bundle: b as AndroidMigrationBundle,
  };
}

/**
 * Atomically imports a verified migration bundle into the target SQLite database
 * WITHOUT deleting existing local data or pending operations, and verifies post-import
 * pending outbox parity directly from the target database.
 */
export async function importLocalMigrationBundle(params: {
  driver: SqliteDriverAdapter;
  rawJson: string;
}): Promise<MigrationImportResult> {
  const { driver, rawJson } = params;
  const verification = await verifyLocalMigrationBundle(rawJson);
  if (!verification.valid || !verification.bundle) {
    throw new Error(verification.error || 'Migration bundle verification failed.');
  }
  const bundle = verification.bundle;

  const existingTables = await listExistingTables(driver);
  const beforeRow = existingTables.has('sync_outbox')
    ? ((await driver.queryOne(
        `SELECT COUNT(*) AS cnt FROM sync_outbox WHERE status IN ('pending', 'failed')`
      )) as { cnt: number } | null)
    : null;
  const targetPendingOutboxBefore = Number(beforeRow?.cnt || 0);

  const steps: SqliteTransactionStep[] = [];
  const importedTables: Record<string, number> = {};

  for (const table of MIGRATION_TABLES) {
    const rows = bundle.payload.tables[table];
    if (!rows || rows.length === 0) continue;
    if (!existingTables.has(table)) continue;

    const safeTable = assertSafeIdentifier(table);
    const colInfo = (await driver.query(`PRAGMA table_info(${safeTable})`)) as Array<{ name: string }>;
    const validCols = new Set((colInfo || []).map((c) => String(c.name)));
    let countForTable = 0;

    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const cols = Object.keys(row).filter((c) => validCols.has(c) && IDENT_RE.test(c));
      if (cols.length === 0) continue;
      const placeholders = cols.map(() => '?').join(', ');
      const colList = cols.join(', ');
      const values = cols.map((c) => {
        const v = row[c];
        if (v === undefined) return null;
        if (typeof v === 'boolean') return v ? 1 : 0;
        if (v !== null && typeof v === 'object') return JSON.stringify(v);
        return v;
      });
      // Preserve every pre-existing target row. SQLite REPLACE deletes the conflicting
      // row before inserting and can cascade-delete dependent business records; migration
      // must never overwrite newer target data or trigger destructive FK side effects.
      // INSERT OR IGNORE makes the import additive and safe to retry across all whitelisted tables.
      const sql = `INSERT OR IGNORE INTO ${safeTable} (${colList}) VALUES (${placeholders})`;
      steps.push({ kind: 'execute', sql, params: values });
      countForTable++;
    }
    importedTables[table] = countForTable;
  }

  // Record explicit migration audit & safe re-auth requirement marker (zero secrets copied)
  if (existingTables.has('meta')) {
    steps.push({
      kind: 'execute',
      sql: `INSERT OR REPLACE INTO meta (key, value_json, updated_at) VALUES (?, ?, ?)`,
      params: [
        'last_local_migration_import',
        JSON.stringify({
          format: bundle.format,
          sourceAppId: bundle.sourceAppId,
          importedAt: new Date().toISOString(),
          payloadSha256: bundle.payloadSha256,
          sourcePendingOutboxCount: bundle.counts.pendingOutboxCount,
          reauthRequired: true,
        }),
        new Date().toISOString(),
      ],
    });
  }

  if (existingTables.has('kv_store') && Object.keys(bundle.payload.nonSecretSettings || {}).length > 0) {
    steps.push({
      kind: 'execute',
      sql: `INSERT OR REPLACE INTO kv_store (namespace, key, value_json, updated_at) VALUES (?, ?, ?, ?)`,
      params: [
        'migration_preferences',
        'imported_non_secret_settings',
        JSON.stringify(bundle.payload.nonSecretSettings),
        new Date().toISOString(),
      ],
    });
  }

  await driver.runTransaction(steps);

  // Post-import strict verification: confirm EVERY source pending operation_id exists in target SQLite
  let targetPendingOutboxAfter = targetPendingOutboxBefore;
  let verifiedPendingOperationIds = 0;

  if (existingTables.has('sync_outbox')) {
    const afterRow = (await driver.queryOne(
      `SELECT COUNT(*) AS cnt FROM sync_outbox WHERE status IN ('pending', 'failed')`
    )) as { cnt: number } | null;
    targetPendingOutboxAfter = Number(afterRow?.cnt || 0);

    const existingOutboxRows = (await driver.query(
      `SELECT operation_id FROM sync_outbox`
    )) as Array<{ operation_id: string }>;
    const targetIds = new Set((existingOutboxRows || []).map((r) => String(r.operation_id)));
    for (const opId of bundle.counts.pendingOperationIds) {
      if (!targetIds.has(opId)) {
        throw new Error(`POST-IMPORT VERIFICATION FAILED: missing pending operation '${opId}' in target SQLite!`);
      }
      verifiedPendingOperationIds++;
    }
    if (targetPendingOutboxAfter < bundle.counts.pendingOutboxCount) {
      throw new Error(
        `POST-IMPORT VERIFICATION FAILED: target pending count (${targetPendingOutboxAfter}) < source pending count (${bundle.counts.pendingOutboxCount})`
      );
    }
  }

  return {
    ok: true,
    reauthRequired: true,
    sourceAppId: bundle.sourceAppId,
    importedTables,
    sourcePendingOutboxCount: bundle.counts.pendingOutboxCount,
    targetPendingOutboxBefore,
    targetPendingOutboxAfter,
    verifiedPendingOperationIds,
    payloadSha256: bundle.payloadSha256,
  };
}
