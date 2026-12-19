#!/usr/bin/env node
/**
 * TEJARTY STORE — Fail-Closed Read-Only PostgreSQL Parity Checker
 *
 * Usage:
 *   SOURCE_DATABASE_URL="postgresql://..." TARGET_DATABASE_URL="postgresql://..." node scripts/migrate-pg-to-tejarty.mjs --verify-only
 *
 * Security & Verification Rules:
 *   - ZERO hardcoded passwords or secrets; redacts connection URLs & credentials from all outputs.
 *   - NEVER drops, alters, or modifies the source or target database.
 *   - Enforces engine-level READ ONLY repeatable-read transactions (plus default_transaction_read_only=on)
 *     and always ROLLBACKs.
 *   - Uses SAVEPOINT / ROLLBACK TO SAVEPOINT per probe (valid inside READ ONLY) to prevent 25P02
 *     aborted-transaction cascades while preserving the exact root cause of every failure.
 *   - Fail-Closed: any connection, read-only, permission, missing table/column/sequence,
 *     rollback, release, pool-end, or invalid/null/undefined read failure produces ok: false
 *     and a non-zero exit code.
 *   - Scope note: verifies schema completeness (70 required tables, 21 required sequences,
 *     CORE_REQUIRED_COLUMNS), row counts, sequence states, and 9 financial/balance + 2 operation
 *     aggregate checksums. Aggregate COUNT/SUM do NOT guarantee row-by-row content equality.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { CORE_REQUIRED_TABLES, CORE_REQUIRED_COLUMNS } from '../server/db/postgresSchemaSpec.js';

const { Pool } = pg;

export const READ_ONLY_BEGIN_SQL = 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY';
export const READ_ONLY_CHECK_SQL = 'SHOW transaction_read_only';
export const READ_ONLY_ROLLBACK_SQL = 'ROLLBACK';
export const SAVEPOINT_NAME = 'sp_verify_probe';
export const SAVEPOINT_BEGIN_SQL = `SAVEPOINT ${SAVEPOINT_NAME}`;
export const SAVEPOINT_ROLLBACK_SQL = `ROLLBACK TO SAVEPOINT ${SAVEPOINT_NAME}`;
export const SAVEPOINT_RELEASE_SQL = `RELEASE SAVEPOINT ${SAVEPOINT_NAME}`;

export const PARITY_SCOPE =
  'schema_counts_sequences_aggregate_checksums_only_not_row_content_hash';

/**
 * Tables present in server/db/schema.sql that are omitted from CORE_REQUIRED_TABLES.
 * Note: schema_migrations is created dynamically by server/db/postgres.js (not in schema.sql)
 * and remains required via CORE_REQUIRED_TABLES.
 */
export const EXTRA_REQUIRED_TABLES = Object.freeze(['stock_count_items']);

export const REQUIRED_TABLES = Object.freeze(
  Array.from(new Set([...CORE_REQUIRED_TABLES, ...EXTRA_REQUIRED_TABLES])).sort()
);

/**
 * All 21 sequences defined in server/db/schema.sql (lines 8-27 + seq_sync_dispatch_no at line 1375).
 */
export const REQUIRED_SEQUENCES = Object.freeze([
  'seq_cash_op_no',
  'seq_customer_order_no',
  'seq_fin_tx_no',
  'seq_order_advance_no',
  'seq_owner_tx_no',
  'seq_purchase_invoice_no',
  'seq_purchase_return_no',
  'seq_purchase_return_req_no',
  'seq_quote_no',
  'seq_rep_custody_op_no',
  'seq_rep_custody_return_req_no',
  'seq_rep_item_transfer_no',
  'seq_rep_transfer_no',
  'seq_sales_invoice_no',
  'seq_sales_return_no',
  'seq_sales_return_req_no',
  'seq_stock_availability_req_no',
  'seq_stock_count_no',
  'seq_stock_movement_no',
  'seq_stock_transfer_no',
  'seq_sync_dispatch_no',
]);

export const COUNT_CHECKSUM_KEYS = new Set(['stock_movements_count', 'sync_ops_count']);

export const CHECKSUM_QUERIES = Object.freeze({
  invoices_total: 'SELECT COALESCE(SUM(grand_total), 0)::text AS val FROM public.invoices',
  invoices_paid: 'SELECT COALESCE(SUM(paid_amount), 0)::text AS val FROM public.invoices',
  invoices_remaining: 'SELECT COALESCE(SUM(remaining_amount), 0)::text AS val FROM public.invoices',
  customers_balance: 'SELECT COALESCE(SUM(current_balance), 0)::text AS val FROM public.customers',
  suppliers_balance: 'SELECT COALESCE(SUM(current_balance), 0)::text AS val FROM public.suppliers',
  cashboxes_balance: 'SELECT COALESCE(SUM(current_balance), 0)::text AS val FROM public.cashboxes',
  reps_balance: 'SELECT COALESCE(SUM(current_balance), 0)::text AS val FROM public.representatives',
  reps_cash_balance: 'SELECT COALESCE(SUM(cash_balance), 0)::text AS val FROM public.representatives',
  reps_goods_balance: 'SELECT COALESCE(SUM(goods_balance), 0)::text AS val FROM public.representatives',
  stock_movements_count: 'SELECT COUNT(*)::text AS val FROM public.stock_movements',
  sync_ops_count: 'SELECT COUNT(*)::text AS val FROM public.sync_operation_logs',
});

export function buildPoolOptions(connectionString) {
  return {
    connectionString,
    application_name: 'TEJARTY STORE Migration Check',
    options: '-c default_transaction_read_only=on',
  };
}

export function quoteIdent(ident) {
  return `"${String(ident || '').replace(/"/g, '""')}"`;
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function extractSecretTokens(urls = []) {
  const tokens = new Set();
  for (const rawUrl of urls) {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed) continue;
    tokens.add(trimmed);
    try {
      const parsed = new URL(trimmed);
      if (parsed.password) {
        tokens.add(parsed.password);
        try {
          const decoded = decodeURIComponent(parsed.password);
          if (decoded) tokens.add(decoded);
        } catch {
          // ignore malformed URI escape
        }
      }
      if (parsed.username && parsed.password) {
        tokens.add(`${parsed.username}:${parsed.password}`);
      }
    } catch {
      // Non-URL input already added verbatim
    }
  }
  return Array.from(tokens).filter((t) => t.length >= 3).sort((a, b) => b.length - a.length);
}

export function redactSecrets(input, extraSecrets = []) {
  let text = String(input ?? '');
  for (const secret of extraSecrets) {
    if (secret && text.includes(secret)) {
      text = text.split(secret).join('[REDACTED]');
    }
  }
  text = text
    .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, 'postgresql://[REDACTED]')
    .replace(/:\/\/[^:@/\s]+:[^@/\s]+@/g, '://[REDACTED]@')
    .replace(/\b(password|passwd|pwd)\s*=\s*("[^"]*"|'[^']*'|[^\s;,&)"'}]+)/gi, '$1=[REDACTED]')
    .replace(/\b(user(?:name)?)\s*=\s*("[^"]*"|'[^']*'|[^\s;,&)"'}]+)/gi, '$1=[REDACTED]')
    .replace(/(["']?(?:password|passwd|pwd)["']?\s*:\s*)("[^"]*"|'[^']*'|[^\s,}]+)/gi, '$1[REDACTED]');
  return text;
}

export function formatErrorMessage(err, extraSecrets = []) {
  if (!err) return 'unknown_error';
  const raw = typeof err === 'string' ? err : err.message ? String(err.message) : String(err);
  return redactSecrets(raw, extraSecrets);
}

/**
 * Lossless canonical decimal string formatter (ZERO floating-point math).
 * Accepts strict decimal strings, bigints, or finite non-scientific numbers.
 * Rejects null, undefined, booleans, NaN, Infinity, scientific notation, and non-numeric strings.
 */
export function canonicalizeDecimalString(val) {
  if (val === null || val === undefined) return null;
  let str;
  if (typeof val === 'bigint') {
    str = val.toString();
  } else if (typeof val === 'number') {
    if (!Number.isFinite(val)) return null;
    str = Object.is(val, -0) ? '0' : String(val);
  } else if (typeof val === 'string') {
    str = val.trim();
  } else {
    return null;
  }

  const match = str.match(/^([+-]?)(\d+)(?:\.(\d+))?$/);
  if (!match) return null;

  const isNegative = match[1] === '-';
  const intPart = match[2].replace(/^0+/, '') || '0';
  const fracPart = (match[3] || '').replace(/0+$/, '');

  if (intPart === '0' && fracPart === '') {
    return '0';
  }
  return `${isNegative ? '-' : ''}${intPart}${fracPart ? `.${fracPart}` : ''}`;
}

export function canonicalizeIntegerString(val) {
  if (val === null || val === undefined) return null;
  let str;
  if (typeof val === 'bigint') {
    str = val.toString();
  } else if (typeof val === 'number') {
    if (!Number.isSafeInteger(val)) return null;
    str = Object.is(val, -0) ? '0' : String(val);
  } else if (typeof val === 'string') {
    str = val.trim();
  } else {
    return null;
  }

  const match = str.match(/^([+-]?)(\d+)$/);
  if (!match) return null;

  const isNegative = match[1] === '-';
  const digits = match[2].replace(/^0+/, '') || '0';
  if (digits === '0') return '0';
  return `${isNegative ? '-' : ''}${digits}`;
}

export function canonicalizeNonNegativeIntegerString(val) {
  const normalized = canonicalizeIntegerString(val);
  if (normalized === null || normalized.startsWith('-')) return null;
  return normalized;
}

function isTxAbortedError(err) {
  return err?.code === '25P02' || /current transaction is aborted/i.test(String(err?.message || ''));
}

async function runWithSavepoint(client, fn, extraSecrets) {
  try {
    await client.query(SAVEPOINT_BEGIN_SQL);
  } catch (err) {
    return {
      ok: false,
      fatalTxAbort: true,
      error: err,
      detail: `savepoint setup failed: ${formatErrorMessage(err, extraSecrets)}`,
    };
  }

  try {
    const value = await fn();
    try {
      await client.query(SAVEPOINT_RELEASE_SQL);
    } catch (releaseSpErr) {
      return {
        ok: false,
        fatalTxAbort: true,
        error: releaseSpErr,
        detail: `savepoint release failed: ${formatErrorMessage(releaseSpErr, extraSecrets)}`,
      };
    }
    return { ok: true, value };
  } catch (err) {
    let spCleanupError = null;
    try {
      await client.query(SAVEPOINT_ROLLBACK_SQL);
      await client.query(SAVEPOINT_RELEASE_SQL);
    } catch (spErr) {
      spCleanupError = spErr;
    }

    if (spCleanupError || isTxAbortedError(err)) {
      const detail = spCleanupError
        ? `${formatErrorMessage(err, extraSecrets)} (savepoint rollback failed: ${formatErrorMessage(spCleanupError, extraSecrets)})`
        : formatErrorMessage(err, extraSecrets);
      return {
        ok: false,
        fatalTxAbort: true,
        error: err,
        detail,
      };
    }

    return {
      ok: false,
      fatalTxAbort: false,
      error: err,
      detail: formatErrorMessage(err, extraSecrets),
    };
  }
}

export async function collectDatabaseStats(
  pool,
  label,
  {
    requiredTables = REQUIRED_TABLES,
    requiredColumns = CORE_REQUIRED_COLUMNS,
    requiredSequences = REQUIRED_SEQUENCES,
    checksumQueries = CHECKSUM_QUERIES,
    extraSecrets = [],
  } = {}
) {
  const errors = [];
  const tableCounts = {};
  const sequenceValues = {};
  const checksums = {};
  let dbName = null;
  let dbUser = null;
  let pgVersion = null;
  let readOnlyVerified = false;
  let client = null;
  let inTransaction = false;
  let rollbackFailureError = null;
  let abortedEarly = false;

  const pushError = (code, detail) => {
    errors.push(`[${label}] ${code}: ${redactSecrets(detail, extraSecrets)}`);
  };

  const makeResult = () => ({
    label,
    dbName,
    dbUser,
    pgVersion,
    readOnlyVerified,
    abortedEarly,
    tableCount: Object.keys(tableCounts).length,
    tableCounts,
    sequenceValues,
    checksums,
    errors,
  });

  if (!pool || typeof pool.connect !== 'function') {
    pushError('POOL_INVALID', 'Database pool is missing or does not implement connect().');
    return makeResult();
  }

  try {
    client = await pool.connect();
  } catch (err) {
    pushError('CONNECTION_FAILED', formatErrorMessage(err, extraSecrets));
    return makeResult();
  }

  const handleFatalAbort = (code, detail) => {
    pushError(code, detail);
    if (!abortedEarly) {
      abortedEarly = true;
      pushError(
        'TX_ABORTED_EARLY_STOP',
        'Stopping remaining probes to avoid cascading 25P02 aborted-transaction errors.'
      );
    }
  };

  try {
    // 1. Strictly enforce engine-level READ ONLY repeatable-read transaction
    try {
      await client.query(READ_ONLY_BEGIN_SQL);
      inTransaction = true;
    } catch (err) {
      pushError('READ_ONLY_SETUP_FAILED', formatErrorMessage(err, extraSecrets));
      return makeResult();
    }

    try {
      const roRes = await client.query(READ_ONLY_CHECK_SQL);
      const roValue = roRes?.rows?.[0]?.transaction_read_only;
      if (typeof roValue !== 'string' || roValue.trim().toLowerCase() !== 'on') {
        pushError(
          'READ_ONLY_NOT_ENFORCED',
          `Expected transaction_read_only='on', received=${JSON.stringify(roValue)}`
        );
        return makeResult();
      }
      readOnlyVerified = true;
    } catch (err) {
      pushError('READ_ONLY_CHECK_FAILED', formatErrorMessage(err, extraSecrets));
      return makeResult();
    }

    // 2. Database metadata (wrapped in savepoint)
    const metaProbe = await runWithSavepoint(
      client,
      () =>
        client.query(
          'SELECT current_database() AS db_name, current_user AS db_user, version() AS pg_version'
        ),
      extraSecrets
    );
    if (!metaProbe.ok) {
      if (metaProbe.fatalTxAbort) {
        handleFatalAbort('METADATA_READ_FAILED', metaProbe.detail);
        return makeResult();
      }
      pushError('METADATA_READ_FAILED', metaProbe.detail);
    } else {
      const row = metaProbe.value?.rows?.[0];
      if (!row || !row.db_name || !row.db_user) {
        pushError('METADATA_INVALID', 'Missing current_database() or current_user metadata.');
      } else {
        dbName = String(row.db_name);
        dbUser = String(row.db_user);
        pgVersion = row.pg_version ? String(row.pg_version) : null;
      }
    }

    // 3. List visible base tables (never trusted alone for completeness/privileges)
    const visibleTables = [];
    let tablesListSucceeded = false;
    const tablesListProbe = await runWithSavepoint(
      client,
      () =>
        client.query(
          `SELECT table_name FROM information_schema.tables
           WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
           ORDER BY table_name ASC`
        ),
      extraSecrets
    );
    if (!tablesListProbe.ok) {
      if (tablesListProbe.fatalTxAbort) {
        handleFatalAbort('TABLES_LIST_FAILED', tablesListProbe.detail);
        return makeResult();
      }
      pushError('TABLES_LIST_FAILED', tablesListProbe.detail);
    } else if (!Array.isArray(tablesListProbe.value?.rows)) {
      pushError('TABLES_LIST_INVALID', 'information_schema.tables did not return a rows array.');
    } else {
      tablesListSucceeded = true;
      for (const row of tablesListProbe.value.rows) {
        if (!row || typeof row.table_name !== 'string' || !row.table_name.trim()) {
          pushError('TABLES_LIST_INVALID', `Invalid table_name entry: ${JSON.stringify(row)}`);
          continue;
        }
        visibleTables.push(row.table_name.trim());
      }
    }

    const visibleTableSet = new Set(visibleTables);
    if (tablesListSucceeded && visibleTables.length === 0) {
      pushError('NO_TABLES_VISIBLE', 'Zero public base tables are visible to current role.');
    }

    for (const reqTbl of requiredTables) {
      if (!visibleTableSet.has(reqTbl)) {
        pushError(
          'REQUIRED_TABLE_MISSING_OR_HIDDEN',
          `Table public.${reqTbl} is missing or hidden in information_schema.tables.`
        );
      }
    }

    // 4. Probe actual SELECT COUNT(*) readability on every visible AND required table
    const allTablesToProbe = Array.from(new Set([...visibleTables, ...requiredTables])).sort();
    for (const tbl of allTablesToProbe) {
      const probe = await runWithSavepoint(
        client,
        () => client.query(`SELECT COUNT(*)::bigint AS cnt FROM public.${quoteIdent(tbl)}`),
        extraSecrets
      );
      if (!probe.ok) {
        if (probe.fatalTxAbort) {
          handleFatalAbort('TABLE_READ_ERROR', `Table public.${tbl}: ${probe.detail}`);
          return makeResult();
        }
        pushError('TABLE_READ_ERROR', `Table public.${tbl}: ${probe.detail}`);
        continue;
      }
      const row = probe.value?.rows?.[0];
      const normalized = row && hasOwn(row, 'cnt') ? canonicalizeNonNegativeIntegerString(row.cnt) : null;
      if (normalized === null) {
        pushError(
          'TABLE_COUNT_INVALID',
          `Table public.${tbl} returned invalid count: ${JSON.stringify(row?.cnt)}`
        );
        continue;
      }
      tableCounts[tbl] = normalized;
    }

    // 5. Verify required columns exist in information_schema.columns AND are selectable (LIMIT 0)
    const columnsByTable = new Map();
    let columnsListSucceeded = false;
    const colsListProbe = await runWithSavepoint(
      client,
      () =>
        client.query(
          `SELECT table_name, column_name FROM information_schema.columns
           WHERE table_schema = 'public'
           ORDER BY table_name ASC, ordinal_position ASC`
        ),
      extraSecrets
    );
    if (!colsListProbe.ok) {
      if (colsListProbe.fatalTxAbort) {
        handleFatalAbort('COLUMNS_LIST_FAILED', colsListProbe.detail);
        return makeResult();
      }
      pushError('COLUMNS_LIST_FAILED', colsListProbe.detail);
    } else if (!Array.isArray(colsListProbe.value?.rows)) {
      pushError('COLUMNS_LIST_INVALID', 'information_schema.columns did not return a rows array.');
    } else {
      columnsListSucceeded = true;
      for (const row of colsListProbe.value.rows) {
        if (
          !row ||
          typeof row.table_name !== 'string' ||
          typeof row.column_name !== 'string' ||
          !row.table_name.trim() ||
          !row.column_name.trim()
        ) {
          pushError('COLUMNS_LIST_INVALID', `Invalid column entry: ${JSON.stringify(row)}`);
          continue;
        }
        const tName = row.table_name.trim();
        const cName = row.column_name.trim();
        if (!columnsByTable.has(tName)) columnsByTable.set(tName, new Set());
        columnsByTable.get(tName).add(cName);
      }
    }

    for (const [tbl, reqCols] of Object.entries(requiredColumns || {})) {
      const cols = Array.isArray(reqCols) ? reqCols : [];
      if (cols.length === 0) continue;

      if (columnsListSucceeded) {
        const presentCols = columnsByTable.get(tbl) || new Set();
        const missingCols = cols.filter((c) => !presentCols.has(c));
        for (const c of missingCols) {
          pushError(
            'REQUIRED_COLUMN_MISSING_OR_HIDDEN',
            `Column public.${tbl}.${c} is missing or hidden in information_schema.columns.`
          );
        }
      }

      const colsSql = cols.map(quoteIdent).join(', ');
      const colProbe = await runWithSavepoint(
        client,
        () => client.query(`SELECT ${colsSql} FROM public.${quoteIdent(tbl)} LIMIT 0`),
        extraSecrets
      );
      if (!colProbe.ok) {
        if (colProbe.fatalTxAbort) {
          handleFatalAbort(
            'REQUIRED_COLUMN_READ_ERROR',
            `Table public.${tbl} required columns check failed: ${colProbe.detail}`
          );
          return makeResult();
        }
        pushError(
          'REQUIRED_COLUMN_READ_ERROR',
          `Table public.${tbl} required columns check failed: ${colProbe.detail}`
        );
      }
    }

    // 6. Inspect visible AND required sequences strictly (never swallow errors into 'unreadable')
    const visibleSequences = [];
    const seqListProbe = await runWithSavepoint(
      client,
      () =>
        client.query(
          `SELECT sequence_name FROM information_schema.sequences
           WHERE sequence_schema = 'public'
           ORDER BY sequence_name ASC`
        ),
      extraSecrets
    );
    if (!seqListProbe.ok) {
      if (seqListProbe.fatalTxAbort) {
        handleFatalAbort('SEQUENCES_LIST_FAILED', seqListProbe.detail);
        return makeResult();
      }
      pushError('SEQUENCES_LIST_FAILED', seqListProbe.detail);
    } else if (!Array.isArray(seqListProbe.value?.rows)) {
      pushError('SEQUENCES_LIST_INVALID', 'information_schema.sequences did not return a rows array.');
    } else {
      for (const row of seqListProbe.value.rows) {
        if (!row || typeof row.sequence_name !== 'string' || !row.sequence_name.trim()) {
          pushError('SEQUENCES_LIST_INVALID', `Invalid sequence_name entry: ${JSON.stringify(row)}`);
          continue;
        }
        visibleSequences.push(row.sequence_name.trim());
      }
    }

    const visibleSeqSet = new Set(visibleSequences);
    for (const reqSeq of requiredSequences) {
      if (!visibleSeqSet.has(reqSeq)) {
        pushError(
          'REQUIRED_SEQUENCE_MISSING_OR_HIDDEN',
          `Sequence public.${reqSeq} is missing or hidden in information_schema.sequences.`
        );
      }
    }

    const allSeqsToProbe = Array.from(new Set([...visibleSequences, ...requiredSequences])).sort();
    for (const seq of allSeqsToProbe) {
      const seqProbe = await runWithSavepoint(
        client,
        () =>
          client.query(
            `SELECT last_value::text AS last_value, is_called FROM public.${quoteIdent(seq)}`
          ),
        extraSecrets
      );
      if (!seqProbe.ok) {
        if (seqProbe.fatalTxAbort) {
          handleFatalAbort('SEQUENCE_READ_ERROR', `Sequence public.${seq}: ${seqProbe.detail}`);
          return makeResult();
        }
        pushError('SEQUENCE_READ_ERROR', `Sequence public.${seq}: ${seqProbe.detail}`);
        continue;
      }

      const seqRow = seqProbe.value?.rows?.[0];
      const normalizedLast =
        seqRow && hasOwn(seqRow, 'last_value') ? canonicalizeIntegerString(seqRow.last_value) : null;
      if (
        !seqRow ||
        normalizedLast === null ||
        !hasOwn(seqRow, 'is_called') ||
        typeof seqRow.is_called !== 'boolean'
      ) {
        pushError(
          'SEQUENCE_VALUE_INVALID',
          `Sequence public.${seq} returned invalid state: last_value=${JSON.stringify(
            seqRow?.last_value
          )}, is_called=${JSON.stringify(seqRow?.is_called)}`
        );
        continue;
      }
      sequenceValues[seq] = `${normalizedLast}:${seqRow.is_called}`;
    }

    // 7. Financial/balance & operation checksums strictly (lossless decimal canonicalization)
    for (const [key, sql] of Object.entries(checksumQueries)) {
      const chkProbe = await runWithSavepoint(client, () => client.query(sql), extraSecrets);
      if (!chkProbe.ok) {
        if (chkProbe.fatalTxAbort) {
          handleFatalAbort('CHECKSUM_READ_ERROR', `Checksum ${key}: ${chkProbe.detail}`);
          return makeResult();
        }
        pushError('CHECKSUM_READ_ERROR', `Checksum ${key}: ${chkProbe.detail}`);
        continue;
      }

      const row = chkProbe.value?.rows?.[0];
      const rawVal = row && hasOwn(row, 'val') ? row.val : undefined;
      const normalized = COUNT_CHECKSUM_KEYS.has(key)
        ? canonicalizeNonNegativeIntegerString(rawVal)
        : canonicalizeDecimalString(rawVal);

      if (!row || normalized === null) {
        pushError(
          'CHECKSUM_VALUE_INVALID',
          `Checksum ${key} returned invalid value: ${JSON.stringify(rawVal)}`
        );
        continue;
      }
      checksums[key] = normalized;
    }

    return makeResult();
  } finally {
    if (inTransaction) {
      try {
        await client.query(READ_ONLY_ROLLBACK_SQL);
      } catch (rollbackErr) {
        rollbackFailureError = rollbackErr;
        pushError('ROLLBACK_FAILED', formatErrorMessage(rollbackErr, extraSecrets));
      }
    }
    if (client && typeof client.release === 'function') {
      try {
        if (rollbackFailureError) {
          // Destroy broken client instead of returning it to the pool
          client.release(rollbackFailureError);
        } else {
          client.release();
        }
      } catch (releaseErr) {
        pushError('CLIENT_RELEASE_FAILED', formatErrorMessage(releaseErr, extraSecrets));
      }
    }
  }
}

export function compareDatabaseStats(
  src,
  dst,
  {
    requiredTables = REQUIRED_TABLES,
    requiredSequences = REQUIRED_SEQUENCES,
    checksumQueries = CHECKSUM_QUERIES,
  } = {}
) {
  const errors = [];
  const mismatches = [];

  if (!src || !dst) {
    errors.push('COMPARISON_INPUT_INVALID: Both source and target stats are required.');
    return { ok: false, errors, mismatches };
  }

  for (const e of src.errors || []) errors.push(e);
  for (const e of dst.errors || []) errors.push(e);

  if (src.readOnlyVerified !== true) {
    errors.push('[SOURCE] READ_ONLY_UNVERIFIED: Read-only transaction was not verified.');
  }
  if (dst.readOnlyVerified !== true) {
    errors.push('[TARGET] READ_ONLY_UNVERIFIED: Read-only transaction was not verified.');
  }

  const srcTables = src.tableCounts || {};
  const dstTables = dst.tableCounts || {};
  const allTables = new Set([...Object.keys(srcTables), ...Object.keys(dstTables), ...requiredTables]);
  for (const tbl of [...allTables].sort()) {
    const inSrc = hasOwn(srcTables, tbl);
    const inDst = hasOwn(dstTables, tbl);
    if (!inSrc || !inDst) {
      mismatches.push(
        `TABLE ${tbl}: source=${inSrc ? srcTables[tbl] : '<missing>'} target=${inDst ? dstTables[tbl] : '<missing>'}`
      );
    } else if (srcTables[tbl] !== dstTables[tbl]) {
      mismatches.push(`TABLE ${tbl}: source=${srcTables[tbl]} target=${dstTables[tbl]}`);
    }
  }

  const srcSeqs = src.sequenceValues || {};
  const dstSeqs = dst.sequenceValues || {};
  const allSeqs = new Set([...Object.keys(srcSeqs), ...Object.keys(dstSeqs), ...requiredSequences]);
  for (const seq of [...allSeqs].sort()) {
    const inSrc = hasOwn(srcSeqs, seq);
    const inDst = hasOwn(dstSeqs, seq);
    if (!inSrc || !inDst) {
      mismatches.push(
        `SEQ ${seq}: source=${inSrc ? srcSeqs[seq] : '<missing>'} target=${inDst ? dstSeqs[seq] : '<missing>'}`
      );
    } else if (srcSeqs[seq] !== dstSeqs[seq]) {
      mismatches.push(`SEQ ${seq}: source=${srcSeqs[seq]} target=${dstSeqs[seq]}`);
    }
  }

  const srcChecksums = src.checksums || {};
  const dstChecksums = dst.checksums || {};
  const allChecksums = new Set([
    ...Object.keys(srcChecksums),
    ...Object.keys(dstChecksums),
    ...Object.keys(checksumQueries),
  ]);
  for (const key of [...allChecksums].sort()) {
    const inSrc = hasOwn(srcChecksums, key);
    const inDst = hasOwn(dstChecksums, key);
    if (!inSrc || !inDst) {
      mismatches.push(
        `CHECKSUM ${key}: source=${inSrc ? srcChecksums[key] : '<missing>'} target=${inDst ? dstChecksums[key] : '<missing>'}`
      );
    } else if (srcChecksums[key] !== dstChecksums[key]) {
      mismatches.push(`CHECKSUM ${key}: source=${srcChecksums[key]} target=${dstChecksums[key]}`);
    }
  }

  const ok = errors.length === 0 && mismatches.length === 0;
  return { ok, errors, mismatches };
}

export async function verifyDatabaseParity({
  sourcePool,
  targetPool,
  requiredTables = REQUIRED_TABLES,
  requiredColumns = CORE_REQUIRED_COLUMNS,
  requiredSequences = REQUIRED_SEQUENCES,
  checksumQueries = CHECKSUM_QUERIES,
  extraSecrets = [],
} = {}) {
  const src = await collectDatabaseStats(sourcePool, 'SOURCE', {
    requiredTables,
    requiredColumns,
    requiredSequences,
    checksumQueries,
    extraSecrets,
  });
  const dst = await collectDatabaseStats(targetPool, 'TARGET', {
    requiredTables,
    requiredColumns,
    requiredSequences,
    checksumQueries,
    extraSecrets,
  });

  const comparison = compareDatabaseStats(src, dst, {
    requiredTables,
    requiredSequences,
    checksumQueries,
  });

  return {
    ok: comparison.ok,
    parityScope: PARITY_SCOPE,
    readOnly: src.readOnlyVerified === true && dst.readOnlyVerified === true,
    source: {
      dbName: src.dbName,
      dbUser: src.dbUser,
      tableCount: src.tableCount,
      sequenceCount: Object.keys(src.sequenceValues).length,
      checksums: src.checksums,
      errorCount: src.errors.length,
    },
    target: {
      dbName: dst.dbName,
      dbUser: dst.dbUser,
      tableCount: dst.tableCount,
      sequenceCount: Object.keys(dst.sequenceValues).length,
      checksums: dst.checksums,
      errorCount: dst.errors.length,
    },
    errors: comparison.errors,
    mismatches: comparison.mismatches,
  };
}

export async function runCli(
  argv = process.argv.slice(2),
  env = process.env,
  {
    createPool = (connectionString) => new Pool(buildPoolOptions(connectionString)),
    stdout = (msg) => console.log(msg),
    stderr = (msg) => console.error(msg),
  } = {}
) {
  const sourceUrl = String(env.SOURCE_DATABASE_URL || '').trim();
  const targetUrl = String(env.TARGET_DATABASE_URL || '').trim();
  const verifyOnly = argv.includes('--verify-only') || argv.includes('--dry-run');
  const extraSecrets = extractSecretTokens([sourceUrl, targetUrl]);

  const safeStderr = (msg) => stderr(redactSecrets(msg, extraSecrets));
  const safeStdout = (msg) => stdout(redactSecrets(msg, extraSecrets));

  if (!sourceUrl || !targetUrl) {
    safeStderr(
      [
        'ERROR: Missing SOURCE_DATABASE_URL or TARGET_DATABASE_URL.',
        'TEJARTY STORE PostgreSQL Migration Parity Checker',
        'Required env vars (never commit secrets):',
        '  SOURCE_DATABASE_URL  (legacy awlad_selim DB)',
        '  TARGET_DATABASE_URL  (new tejarty_store DB owned by tejarty_store_app)',
        '',
        'Recommended migration workflow (on PostgreSQL host):',
        '  1. Stop client writes / central service temporarily.',
        '  2. pg_dump -Fc -d awlad_selim -f awlad_selim_pre_rebrand.dump',
        '  3. Create role tejarty_store_app (NOSUPERUSER, NOCREATEDB, NOCREATEROLE) and DB tejarty_store.',
        '  4. pg_restore --no-owner --no-acl -d tejarty_store awlad_selim_pre_rebrand.dump',
        '  5. Grant least-privilege DML & sequence privileges to tejarty_store_app.',
        '  6. Run this script with --verify-only to prove parity across tables, sequences, and balances.',
        '  7. Keep legacy DB & role untouched until full production verification completes (Rollback ready).',
      ].join('\n')
    );
    return 1;
  }

  if (!verifyOnly) {
    safeStderr('Refusing to mutate databases automatically. Use pg_dump/pg_restore and pass --verify-only.');
    return 1;
  }

  let sourcePool = null;
  let targetPool = null;
  let report = null;
  let fatalError = null;
  const cleanupErrors = [];

  try {
    sourcePool = createPool(sourceUrl);
    targetPool = createPool(targetUrl);
    report = await verifyDatabaseParity({ sourcePool, targetPool, extraSecrets });
  } catch (err) {
    fatalError = formatErrorMessage(err, extraSecrets);
  } finally {
    if (sourcePool?.end) {
      try {
        await sourcePool.end();
      } catch (err) {
        cleanupErrors.push(`[SOURCE] POOL_END_FAILED: ${formatErrorMessage(err, extraSecrets)}`);
      }
    }
    if (targetPool?.end) {
      try {
        await targetPool.end();
      } catch (err) {
        cleanupErrors.push(`[TARGET] POOL_END_FAILED: ${formatErrorMessage(err, extraSecrets)}`);
      }
    }
  }

  if (fatalError !== null) {
    safeStderr(`Migration check failed: ${fatalError}`);
    for (const ce of cleanupErrors) safeStderr(ce);
    return 1;
  }

  if (cleanupErrors.length > 0) {
    report.errors = [...(report.errors || []), ...cleanupErrors];
    report.ok = false;
    for (const ce of cleanupErrors) safeStderr(ce);
  }

  safeStdout(JSON.stringify(report, null, 2));
  return report.ok ? 0 : 2;
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectExecution) {
  runCli()
    .then((code) => {
      process.exit(code);
    })
    .catch((err) => {
      console.error('Migration check failed:', formatErrorMessage(err));
      process.exit(1);
    });
}
