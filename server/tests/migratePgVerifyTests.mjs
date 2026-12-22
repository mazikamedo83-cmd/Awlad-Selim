#!/usr/bin/env node
/**
 * Isolated unit tests for scripts/migrate-pg-to-tejarty.mjs
 *
 * Uses strictly in-memory mock pools ONLY.
 * NEVER imports pg connections or connects to any real PostgreSQL server.
 */
import assert from 'node:assert/strict';
import {
  CHECKSUM_QUERIES,
  PARITY_SCOPE,
  READ_ONLY_BEGIN_SQL,
  READ_ONLY_CHECK_SQL,
  READ_ONLY_ROLLBACK_SQL,
  REQUIRED_SEQUENCES,
  REQUIRED_TABLES,
  SAVEPOINT_BEGIN_SQL,
  SAVEPOINT_RELEASE_SQL,
  SAVEPOINT_ROLLBACK_SQL,
  buildPoolOptions,
  canonicalizeDecimalString,
  canonicalizeNonNegativeIntegerString,
  compareDatabaseStats,
  redactSecrets,
  runCli,
  verifyDatabaseParity,
} from '../../scripts/migrate-pg-to-tejarty.mjs';
import { CORE_REQUIRED_COLUMNS } from '../db/postgresSchemaSpec.js';

const WRITE_OR_MUTATION_RE =
  /\b(INSERT|UPDATE|DELETE|TRUNCATE|CREATE|ALTER|DROP|GRANT|REVOKE|COPY|VACUUM|REINDEX|CLUSTER|LOCK|COMMIT|SET\s+(?!TRANSACTION))\b/i;

function buildDefaultState({ dbName = 'tejarty_store', dbUser = 'tejarty_store_app' } = {}) {
  const tables = new Map();
  for (const tbl of REQUIRED_TABLES) {
    tables.set(tbl, '10');
  }
  const columns = new Map();
  for (const [tbl, cols] of Object.entries(CORE_REQUIRED_COLUMNS)) {
    columns.set(tbl, new Set(cols));
  }
  const sequences = new Map();
  REQUIRED_SEQUENCES.forEach((seq, idx) => {
    sequences.set(seq, { last_value: String(100 + idx), is_called: true });
  });
  const checksums = new Map([
    ['invoices_total', '15000.50'],
    ['invoices_paid', '9000.25'],
    ['invoices_remaining', '6000.25'],
    ['customers_balance', '6000.25'],
    ['suppliers_balance', '3200.00'],
    ['cashboxes_balance', '25000.75'],
    ['reps_balance', '4100.00'],
    ['reps_cash_balance', '1600.00'],
    ['reps_goods_balance', '2500.00'],
    ['stock_movements_count', '120'],
    ['sync_ops_count', '55'],
  ]);
  return {
    dbName,
    dbUser,
    pgVersion: 'PostgreSQL 16.0 (mock)',
    readOnlyValue: 'on',
    connectError: null,
    beginError: null,
    readOnlyCheckError: null,
    readOnlyCheckOverride: null,
    rollbackError: null,
    releaseError: null,
    endError: null,
    savepointSetupErrorAt: null,
    forceExternal25P02: false,
    simulatePg25P02: true,
    tables,
    hiddenTables: new Set(),
    tableReadErrors: new Map(),
    tableCountRawOverride: new Map(),
    columns,
    columnReadErrors: new Map(),
    sequences,
    hiddenSequences: new Set(),
    sequenceReadErrors: new Map(),
    sequenceRawOverride: new Map(),
    checksums,
    checksumReadErrors: new Map(),
    checksumRawOverride: new Map(),
  };
}

function unquoteIdent(raw) {
  return String(raw).replace(/^"|"$/g, '').replace(/""/g, '"');
}

function makePgError(message, code) {
  const err = new Error(message);
  if (code) err.code = code;
  return err;
}

function createMockPool(state) {
  const executedSql = [];
  const releasedWithArgs = [];
  let ended = false;
  let released = 0;
  let inTx = false;
  let txAborted = false;
  let savepointDepth = 0;
  let savepointCount = 0;
  let savepointAbortedAtDepth = null;

  const checksumSqlToKey = new Map(
    Object.entries(CHECKSUM_QUERIES).map(([key, sql]) => [sql.trim(), key])
  );

  const client = {
    async query(sql) {
      const text = String(sql).trim();
      executedSql.push(text);

      if (text === READ_ONLY_BEGIN_SQL) {
        if (state.beginError) throw makePgError(state.beginError, '08006');
        inTx = true;
        txAborted = false;
        savepointDepth = 0;
        savepointAbortedAtDepth = null;
        return { rows: [] };
      }

      if (text === READ_ONLY_ROLLBACK_SQL) {
        inTx = false;
        txAborted = false;
        savepointDepth = 0;
        savepointAbortedAtDepth = null;
        if (state.rollbackError) throw makePgError(state.rollbackError, '08006');
        return { rows: [] };
      }

      if (text === SAVEPOINT_BEGIN_SQL) {
        savepointCount += 1;
        if (state.savepointSetupErrorAt === savepointCount) {
          throw makePgError('could not establish savepoint', '58000');
        }
        if (state.simulatePg25P02 && txAborted) {
          throw makePgError('current transaction is aborted, commands ignored until end of transaction block', '25P02');
        }
        savepointDepth += 1;
        return { rows: [] };
      }

      if (text === SAVEPOINT_ROLLBACK_SQL) {
        if (savepointDepth > 0) {
          if (savepointAbortedAtDepth === null || savepointDepth <= savepointAbortedAtDepth) {
            txAborted = false;
            savepointAbortedAtDepth = null;
          }
        }
        return { rows: [] };
      }

      if (text === SAVEPOINT_RELEASE_SQL) {
        if (savepointDepth > 0) savepointDepth -= 1;
        return { rows: [] };
      }

      // Real PostgreSQL rejects commands while transaction is aborted (25P02)
      if (state.simulatePg25P02 && inTx && txAborted) {
        throw makePgError('current transaction is aborted, commands ignored until end of transaction block', '25P02');
      }

      const failQuery = (err) => {
        if (state.simulatePg25P02 && inTx && !txAborted) {
          txAborted = true;
          savepointAbortedAtDepth = savepointDepth;
        }
        throw err;
      };

      if (text === READ_ONLY_CHECK_SQL) {
        if (state.readOnlyCheckError) failQuery(makePgError(state.readOnlyCheckError, '08006'));
        if (state.readOnlyCheckOverride !== null) return state.readOnlyCheckOverride;
        return { rows: [{ transaction_read_only: state.readOnlyValue }] };
      }

      if (text.includes('SELECT current_database()')) {
        return {
          rows: [
            {
              db_name: state.dbName,
              db_user: state.dbUser,
              pg_version: state.pgVersion,
            },
          ],
        };
      }

      if (text.includes('FROM information_schema.tables')) {
        if (state.forceExternal25P02) {
          failQuery(makePgError('current transaction is aborted, commands ignored until end of transaction block', '25P02'));
        }
        const visible = [...state.tables.keys()]
          .filter((t) => !state.hiddenTables.has(t))
          .sort();
        return { rows: visible.map((table_name) => ({ table_name })) };
      }

      if (text.includes('FROM information_schema.columns')) {
        const rows = [];
        for (const [table_name, colSet] of state.columns.entries()) {
          for (const column_name of colSet) {
            rows.push({ table_name, column_name });
          }
        }
        return { rows };
      }

      if (text.includes('FROM information_schema.sequences')) {
        const rows = [...state.sequences.keys()]
          .filter((s) => !state.hiddenSequences.has(s))
          .sort()
          .map((sequence_name) => ({ sequence_name }));
        return { rows };
      }

      const checksumKey = checksumSqlToKey.get(text);
      if (checksumKey) {
        if (state.checksumReadErrors.has(checksumKey)) {
          failQuery(makePgError(state.checksumReadErrors.get(checksumKey), '42501'));
        }
        if (state.checksumRawOverride.has(checksumKey)) {
          return state.checksumRawOverride.get(checksumKey);
        }
        return { rows: [{ val: state.checksums.get(checksumKey) }] };
      }

      const countMatch = text.match(/^SELECT COUNT\(\*\)::bigint AS cnt FROM public\.(.+)$/);
      if (countMatch) {
        const tbl = unquoteIdent(countMatch[1]);
        if (state.tableReadErrors.has(tbl)) {
          failQuery(makePgError(state.tableReadErrors.get(tbl), '42501'));
        }
        if (state.tableCountRawOverride.has(tbl)) {
          return state.tableCountRawOverride.get(tbl);
        }
        if (!state.tables.has(tbl)) {
          failQuery(makePgError(`relation "public.${tbl}" does not exist`, '42P01'));
        }
        return { rows: [{ cnt: state.tables.get(tbl) }] };
      }

      const colProbeMatch = text.match(/^SELECT (.+) FROM public\.(.+) LIMIT 0$/);
      if (colProbeMatch) {
        const tbl = unquoteIdent(colProbeMatch[2]);
        if (state.columnReadErrors.has(tbl)) {
          failQuery(makePgError(state.columnReadErrors.get(tbl), '42501'));
        }
        if (!state.tables.has(tbl)) {
          failQuery(makePgError(`relation "public.${tbl}" does not exist`, '42P01'));
        }
        const cols = colProbeMatch[1].split(',').map((c) => unquoteIdent(c.trim()));
        const existingCols = state.columns.get(tbl) || new Set();
        for (const c of cols) {
          if (!existingCols.has(c)) {
            failQuery(makePgError(`column "${c}" does not exist`, '42703'));
          }
        }
        return { rows: [] };
      }

      const seqMatch = text.match(/^SELECT last_value::text AS last_value, is_called FROM public\.(.+)$/);
      if (seqMatch) {
        const seq = unquoteIdent(seqMatch[1]);
        if (state.sequenceReadErrors.has(seq)) {
          failQuery(makePgError(state.sequenceReadErrors.get(seq), '42501'));
        }
        if (state.sequenceRawOverride.has(seq)) {
          return state.sequenceRawOverride.get(seq);
        }
        if (!state.sequences.has(seq)) {
          failQuery(makePgError(`relation "public.${seq}" does not exist`, '42P01'));
        }
        const entry = state.sequences.get(seq);
        return { rows: [{ last_value: entry.last_value, is_called: entry.is_called }] };
      }

      failQuery(makePgError(`Unexpected mock SQL: ${text}`, 'XX000'));
    },
    release(errArg) {
      released += 1;
      releasedWithArgs.push(errArg);
      if (state.releaseError) throw new Error(state.releaseError);
    },
  };

  return {
    executedSql,
    releasedWithArgs,
    get ended() {
      return ended;
    },
    get released() {
      return released;
    },
    async connect() {
      if (state.connectError) throw new Error(state.connectError);
      return client;
    },
    async end() {
      ended = true;
      if (state.endError) throw new Error(state.endError);
    },
  };
}

function assertStrictlyReadOnly(executedSql, label) {
  assert.ok(executedSql.length >= 3, `${label}: expected read-only transaction SQL sequence`);
  assert.equal(executedSql[0], READ_ONLY_BEGIN_SQL, `${label}: first statement must be READ ONLY BEGIN`);
  assert.equal(executedSql[1], READ_ONLY_CHECK_SQL, `${label}: second statement must verify transaction_read_only`);
  assert.equal(
    executedSql[executedSql.length - 1],
    READ_ONLY_ROLLBACK_SQL,
    `${label}: final statement must be ROLLBACK`
  );
  for (const sql of executedSql) {
    assert.ok(
      !WRITE_OR_MUTATION_RE.test(sql),
      `${label}: forbidden write/mutation/DDL/COMMIT SQL detected: ${sql}`
    );
  }
}

async function runViaCliWithMocks(srcState, dstState, envOverride = null) {
  const srcPool = createMockPool(srcState);
  const dstPool = createMockPool(dstState);
  const stdoutLines = [];
  const stderrLines = [];
  const env = envOverride || {
    SOURCE_DATABASE_URL: 'mock://source-never-connected',
    TARGET_DATABASE_URL: 'mock://target-never-connected',
  };
  const exitCode = await runCli(['--verify-only'], env, {
    createPool: (url) => (url.includes('source') ? srcPool : dstPool),
    stdout: (msg) => stdoutLines.push(msg),
    stderr: (msg) => stderrLines.push(msg),
  });
  assert.equal(srcPool.ended, true, 'sourcePool.end() must be called');
  assert.equal(dstPool.ended, true, 'targetPool.end() must be called');
  const rawStdout = stdoutLines.join('\n');
  const parsed = rawStdout ? JSON.parse(rawStdout) : null;
  return {
    exitCode,
    report: parsed,
    rawStdout,
    stderr: stderrLines.join('\n'),
    srcPool,
    dstPool,
  };
}

const results = [];
async function test(name, fn) {
  await fn();
  results.push(name);
  console.log(`PASS: ${name}`);
}

// 1. Full parity match (85 required tables incl. stock_count_items, schema_migrations, geo/sales_routes, customer_route_history, v30/v32 min-order tables, v33 treasury/custody tables, 21 sequences)
await test('1. exact parity across 85 tables, 21 sequences, 9 balances + 2 counts passes', async () => {
  assert.equal(REQUIRED_TABLES.length, 85);
  assert.ok(REQUIRED_TABLES.includes('stock_count_items'));
  assert.ok(REQUIRED_TABLES.includes('schema_migrations'));
  assert.ok(REQUIRED_TABLES.includes('geo_governorates'));
  assert.ok(REQUIRED_TABLES.includes('geo_cities'));
  assert.ok(REQUIRED_TABLES.includes('geo_neighborhoods'));
  assert.ok(REQUIRED_TABLES.includes('sales_route_neighborhoods'));
  assert.ok(REQUIRED_TABLES.includes('store_order_settings'));
  assert.ok(REQUIRED_TABLES.includes('customer_min_order_overrides'));
  assert.ok(REQUIRED_TABLES.includes('min_order_audit_logs'));
  assert.ok(REQUIRED_TABLES.includes('treasury_transfers'));
  assert.ok(REQUIRED_TABLES.includes('treasury_ledger_entries'));
  assert.ok(REQUIRED_TABLES.includes('rep_custody_ledger'));
  assert.ok(REQUIRED_TABLES.includes('rep_custody_expenses'));
  assert.ok(REQUIRED_TABLES.includes('rep_custody_settlements'));
  assert.ok(REQUIRED_TABLES.includes('treasury_reconciliations'));
  assert.equal(REQUIRED_SEQUENCES.length, 21);
  assert.ok(REQUIRED_SEQUENCES.includes('seq_sync_dispatch_no'));

  const poolOpts = buildPoolOptions('postgresql://example-only/db');
  assert.equal(poolOpts.options, '-c default_transaction_read_only=on');

  const src = buildDefaultState({ dbName: 'awlad_selim', dbUser: 'awlad_app' });
  const dst = buildDefaultState({ dbName: 'tejarty_store', dbUser: 'tejarty_store_app' });
  const { exitCode, report, srcPool, dstPool } = await runViaCliWithMocks(src, dst);
  assert.equal(exitCode, 0);
  assert.equal(report.ok, true);
  assert.equal(report.parityScope, PARITY_SCOPE);
  assert.equal(report.readOnly, true);
  assert.equal(report.source.tableCount, 85);
  assert.equal(report.target.tableCount, 85);
  assert.equal(report.source.sequenceCount, 21);
  assert.equal(report.target.sequenceCount, 21);
  assert.equal(Object.keys(report.source.checksums).length, 11);
  assert.equal(report.errors.length, 0);
  assert.equal(report.mismatches.length, 0);
  assertStrictlyReadOnly(srcPool.executedSql, 'SOURCE');
  assertStrictlyReadOnly(dstPool.executedSql, 'TARGET');
});

// 2-4. Connection failures (source, target, both)
await test('2. source connection failure fails with exit 2', async () => {
  const src = buildDefaultState();
  src.connectError = 'ECONNREFUSED source';
  const { exitCode, report } = await runViaCliWithMocks(src, buildDefaultState());
  assert.equal(exitCode, 2);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.includes('[SOURCE] CONNECTION_FAILED')));
});

await test('3. target connection failure fails with exit 2', async () => {
  const dst = buildDefaultState();
  dst.connectError = 'ECONNREFUSED target';
  const { exitCode, report } = await runViaCliWithMocks(buildDefaultState(), dst);
  assert.equal(exitCode, 2);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.includes('[TARGET] CONNECTION_FAILED')));
});

await test('4. both connection failures fail with exit 2', async () => {
  const src = buildDefaultState();
  src.connectError = 'ECONNREFUSED source';
  const dst = buildDefaultState();
  dst.connectError = 'ECONNREFUSED target';
  const { exitCode, report } = await runViaCliWithMocks(src, dst);
  assert.equal(exitCode, 2);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.includes('[SOURCE] CONNECTION_FAILED')));
  assert.ok(report.errors.some((e) => e.includes('[TARGET] CONNECTION_FAILED')));
});

// 5. Permission denied on table in BOTH sides (with 25P02 simulation!)
await test('5. permission denied on table in BOTH sides fails without 25P02 cascade', async () => {
  const src = buildDefaultState();
  const dst = buildDefaultState();
  src.tableReadErrors.set('invoices', 'permission denied for table invoices');
  dst.tableReadErrors.set('invoices', 'permission denied for table invoices');
  const { exitCode, report } = await runViaCliWithMocks(src, dst);
  assert.equal(exitCode, 2);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.includes('[SOURCE] TABLE_READ_ERROR') && e.includes('invoices')));
  assert.ok(report.errors.some((e) => e.includes('[TARGET] TABLE_READ_ERROR') && e.includes('invoices')));
  assert.ok(!report.errors.some((e) => e.includes('25P02')), `unexpected 25P02 cascade: ${report.errors.join('; ')}`);
});

// 6. Different privileges between SOURCE and TARGET
await test('6. asymmetric privileges (SOURCE readable, TARGET denied) fails clearly', async () => {
  const src = buildDefaultState();
  const dst = buildDefaultState();
  dst.hiddenTables.add('stock_count_items');
  dst.tableReadErrors.set('stock_count_items', 'permission denied for table stock_count_items');
  dst.hiddenSequences.add('seq_sync_dispatch_no');
  dst.sequenceReadErrors.set('seq_sync_dispatch_no', 'permission denied for sequence seq_sync_dispatch_no');
  const { exitCode, report } = await runViaCliWithMocks(src, dst);
  assert.equal(exitCode, 2);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.includes('[TARGET] REQUIRED_TABLE_MISSING_OR_HIDDEN') && e.includes('stock_count_items')));
  assert.ok(report.errors.some((e) => e.includes('[TARGET] REQUIRED_SEQUENCE_MISSING_OR_HIDDEN') && e.includes('seq_sync_dispatch_no')));
  assert.equal(report.source.errorCount, 0);
});

// 7. Single hidden required table (stock_count_items) in BOTH sides (even if COUNT succeeds!)
await test('7. single hidden required table (stock_count_items) in BOTH sides fails', async () => {
  const src = buildDefaultState();
  const dst = buildDefaultState();
  src.hiddenTables.add('stock_count_items');
  dst.hiddenTables.add('stock_count_items');
  const { exitCode, report } = await runViaCliWithMocks(src, dst);
  assert.equal(exitCode, 2);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.includes('[SOURCE] REQUIRED_TABLE_MISSING_OR_HIDDEN') && e.includes('stock_count_items')));
  assert.ok(report.errors.some((e) => e.includes('[TARGET] REQUIRED_TABLE_MISSING_OR_HIDDEN') && e.includes('stock_count_items')));
});

// 8. Missing stock_count_items table in BOTH sides
await test('8. missing stock_count_items table in BOTH sides fails', async () => {
  const src = buildDefaultState();
  const dst = buildDefaultState();
  src.tables.delete('stock_count_items');
  dst.tables.delete('stock_count_items');
  const { exitCode, report } = await runViaCliWithMocks(src, dst);
  assert.equal(exitCode, 2);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.includes('stock_count_items')));
});

// 9. ALL 21 required sequences individually tested for hidden/failure in BOTH sides
await test('9. every one of the 21 required sequences fails if hidden or unreadable in BOTH sides', async () => {
  for (const seq of REQUIRED_SEQUENCES) {
    // hidden from information_schema.sequences
    {
      const src = buildDefaultState();
      const dst = buildDefaultState();
      src.hiddenSequences.add(seq);
      dst.hiddenSequences.add(seq);
      const { exitCode, report } = await runViaCliWithMocks(src, dst);
      assert.equal(exitCode, 2, `${seq}: hidden must exit 2`);
      assert.equal(report.ok, false, `${seq}: hidden must fail`);
      assert.ok(
        report.errors.some((e) => e.includes('REQUIRED_SEQUENCE_MISSING_OR_HIDDEN') && e.includes(seq)),
        `${seq}: expected missing/hidden error`
      );
    }
    // permission denied reading sequence
    {
      const src = buildDefaultState();
      const dst = buildDefaultState();
      src.sequenceReadErrors.set(seq, `permission denied for sequence ${seq}`);
      dst.sequenceReadErrors.set(seq, `permission denied for sequence ${seq}`);
      const { exitCode, report } = await runViaCliWithMocks(src, dst);
      assert.equal(exitCode, 2, `${seq}: denied must exit 2`);
      assert.equal(report.ok, false, `${seq}: denied must fail`);
      assert.ok(!JSON.stringify(report).includes('unreadable'));
      assert.ok(
        report.errors.some((e) => e.includes('SEQUENCE_READ_ERROR') && e.includes(seq)),
        `${seq}: expected SEQUENCE_READ_ERROR`
      );
    }
  }
});

// 10. 25P02 aborted-transaction handling (external 25P02 triggers early stop, zero cascade spam)
await test('10. external 25P02 stops early with single root cause and zero cascade spam', async () => {
  const src = buildDefaultState();
  src.forceExternal25P02 = true;
  const { exitCode, report, srcPool } = await runViaCliWithMocks(src, buildDefaultState());
  assert.equal(exitCode, 2);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.includes('[SOURCE] TABLES_LIST_FAILED')));
  assert.ok(report.errors.some((e) => e.includes('[SOURCE] TX_ABORTED_EARLY_STOP')));
  // Must NOT spam 70+ cascading table errors
  assert.ok(report.errors.length <= 3, `expected early stop, got ${report.errors.length} errors`);
  assertStrictlyReadOnly(srcPool.executedSql, 'SOURCE');
});

// 11. Missing required column in BOTH sides
await test('11. missing required column in BOTH sides fails (no missing_table_or_col)', async () => {
  const src = buildDefaultState();
  const dst = buildDefaultState();
  src.columns.get('invoices').delete('sale_channel');
  dst.columns.get('invoices').delete('sale_channel');
  src.checksumReadErrors.set('reps_cash_balance', 'column "cash_balance" does not exist');
  dst.checksumReadErrors.set('reps_cash_balance', 'column "cash_balance" does not exist');
  const { exitCode, report } = await runViaCliWithMocks(src, dst);
  assert.equal(exitCode, 2);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.includes('[SOURCE] REQUIRED_COLUMN_MISSING_OR_HIDDEN') && e.includes('sale_channel')));
  assert.ok(report.errors.some((e) => e.includes('[TARGET] CHECKSUM_READ_ERROR') && e.includes('reps_cash_balance')));
  assert.ok(!JSON.stringify(report).includes('missing_table_or_col'));
});

// 12. Valid negative, zero ("0" vs "0.00" vs "-0.00"), and high-precision 28-digit decimals
await test('12. valid negative, zero ("0" vs "0.00" vs "-0.00"), and exact 28-digit decimals pass', async () => {
  assert.equal(canonicalizeDecimalString('0'), '0');
  assert.equal(canonicalizeDecimalString('0.00'), '0');
  assert.equal(canonicalizeDecimalString('-0.00'), '0');
  assert.equal(canonicalizeDecimalString('1500.50'), '1500.5');
  assert.equal(canonicalizeDecimalString('-150.750'), '-150.75');
  assert.equal(
    canonicalizeDecimalString('99999999999999999999999999.01'),
    '99999999999999999999999999.01'
  );
  assert.equal(canonicalizeNonNegativeIntegerString('00042'), '42');
  assert.equal(canonicalizeNonNegativeIntegerString(0n), '0');

  const src = buildDefaultState();
  const dst = buildDefaultState();
  src.checksums.set('invoices_remaining', '0');
  dst.checksums.set('invoices_remaining', '0.00');
  src.checksums.set('customers_balance', '-150.75');
  dst.checksums.set('customers_balance', '-150.750');
  src.checksums.set('suppliers_balance', '99999999999999999999999999.01');
  dst.checksums.set('suppliers_balance', '99999999999999999999999999.010');
  src.checksums.set('cashboxes_balance', '-0.00');
  dst.checksums.set('cashboxes_balance', '0');
  const { exitCode, report } = await runViaCliWithMocks(src, dst);
  assert.equal(exitCode, 0);
  assert.equal(report.ok, true);

  // High-precision difference MUST fail (no float truncation)
  const dstPrecDiff = buildDefaultState();
  dstPrecDiff.checksums.set('suppliers_balance', '99999999999999999999999999.02');
  const precRes = await runViaCliWithMocks(src, dstPrecDiff);
  assert.equal(precRes.exitCode, 2);
  assert.equal(precRes.report.ok, false);
  assert.ok(precRes.report.mismatches.some((m) => m.startsWith('CHECKSUM suppliers_balance:')));
});

// 13. Invalid numeric values: NaN, Infinity, -Infinity, 'abc', '1e5', decimal COUNT, bad is_called, null/undefined
await test('13. NaN, Infinity, abc, 1e5, decimal COUNT, bad is_called, null, undefined all fail', async () => {
  assert.equal(canonicalizeDecimalString('NaN'), null);
  assert.equal(canonicalizeDecimalString('Infinity'), null);
  assert.equal(canonicalizeDecimalString('-Infinity'), null);
  assert.equal(canonicalizeDecimalString('abc'), null);
  assert.equal(canonicalizeDecimalString('1e5'), null);
  assert.equal(canonicalizeDecimalString(NaN), null);
  assert.equal(canonicalizeDecimalString(Infinity), null);
  assert.equal(canonicalizeDecimalString(null), null);
  assert.equal(canonicalizeDecimalString(undefined), null);
  assert.equal(canonicalizeDecimalString(true), null);
  assert.equal(canonicalizeNonNegativeIntegerString('10.5'), null);
  assert.equal(canonicalizeNonNegativeIntegerString('-1'), null);

  for (const badVal of ['NaN', 'Infinity', '-Infinity', 'abc', '1e5', null, undefined]) {
    const src = buildDefaultState();
    const dst = buildDefaultState();
    src.checksumRawOverride.set('invoices_paid', { rows: [{ val: badVal }] });
    dst.checksumRawOverride.set('invoices_paid', { rows: [{ val: badVal }] });
    const { exitCode, report } = await runViaCliWithMocks(src, dst);
    assert.equal(exitCode, 2, `badVal=${String(badVal)} must exit 2`);
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((e) => e.includes('CHECKSUM_VALUE_INVALID') && e.includes('invoices_paid')));
  }

  for (const badCount of ['10.5', '-1', 'NaN', null, undefined]) {
    const src = buildDefaultState();
    src.tableCountRawOverride.set('products', { rows: [{ cnt: badCount }] });
    const { exitCode, report } = await runViaCliWithMocks(src, buildDefaultState());
    assert.equal(exitCode, 2, `badCount=${String(badCount)} must exit 2`);
    assert.ok(report.errors.some((e) => e.includes('TABLE_COUNT_INVALID') && e.includes('products')));
  }

  for (const badIsCalled of ['true', 'false', 1, 0, null, undefined]) {
    const src = buildDefaultState();
    src.sequenceRawOverride.set('seq_sales_invoice_no', {
      rows: [{ last_value: '55', is_called: badIsCalled }],
    });
    const { exitCode, report } = await runViaCliWithMocks(src, buildDefaultState());
    assert.equal(exitCode, 2, `badIsCalled=${String(badIsCalled)} must exit 2`);
    assert.ok(report.errors.some((e) => e.includes('SEQUENCE_VALUE_INVALID')));
  }
});

// 14. Row count & sequence mismatches + all 9 financial checksums individually
await test('14. row count, sequence, and EACH of the 9 balance checksum mismatches fail', async () => {
  const dstCount = buildDefaultState();
  dstCount.tables.set('invoices', '9');
  const countRes = await runViaCliWithMocks(buildDefaultState(), dstCount);
  assert.equal(countRes.exitCode, 2);
  assert.ok(countRes.report.mismatches.some((m) => m === 'TABLE invoices: source=10 target=9'));

  const dstSeq = buildDefaultState();
  dstSeq.sequences.set('seq_sales_invoice_no', { last_value: '999', is_called: false });
  const seqRes = await runViaCliWithMocks(buildDefaultState(), dstSeq);
  assert.equal(seqRes.exitCode, 2);
  assert.ok(seqRes.report.mismatches.some((m) => m.startsWith('SEQ seq_sales_invoice_no:')));

  const nineBalanceKeys = [
    'invoices_total',
    'invoices_paid',
    'invoices_remaining',
    'customers_balance',
    'suppliers_balance',
    'cashboxes_balance',
    'reps_balance',
    'reps_cash_balance',
    'reps_goods_balance',
  ];
  for (const key of nineBalanceKeys) {
    const dst = buildDefaultState();
    dst.checksums.set(key, '999999.99');
    const res = await runViaCliWithMocks(buildDefaultState(), dst);
    assert.equal(res.exitCode, 2, `${key}: expected exitCode 2`);
    assert.equal(res.report.ok, false, `${key}: expected ok:false`);
    assert.ok(res.report.mismatches.some((m) => m.startsWith(`CHECKSUM ${key}: `)));
  }
});

// 15. Extra keys in SOURCE only & TARGET only (clean — no unused pools!)
await test('15. extra keys in SOURCE only or TARGET only fail (union comparison)', async () => {
  const srcOnly = buildDefaultState();
  srcOnly.tables.set('extra_source_only_table', '3');
  srcOnly.sequences.set('source_only_seq', { last_value: '5', is_called: true });
  const srcRes = await runViaCliWithMocks(srcOnly, buildDefaultState());
  assert.equal(srcRes.exitCode, 2);
  assert.ok(srcRes.report.mismatches.some((m) => m === 'TABLE extra_source_only_table: source=3 target=<missing>'));
  assert.ok(srcRes.report.mismatches.some((m) => m === 'SEQ source_only_seq: source=5:true target=<missing>'));

  const dstOnly = buildDefaultState();
  dstOnly.tables.set('extra_target_only_table', '7');
  dstOnly.sequences.set('target_only_seq', { last_value: '9', is_called: true });
  const dstRes = await runViaCliWithMocks(buildDefaultState(), dstOnly);
  assert.equal(dstRes.exitCode, 2);
  assert.ok(dstRes.report.mismatches.some((m) => m === 'TABLE extra_target_only_table: source=<missing> target=7'));
  assert.ok(dstRes.report.mismatches.some((m) => m === 'SEQ target_only_seq: source=<missing> target=9:true'));

  const chkSrcOnly = compareDatabaseStats(
    { readOnlyVerified: true, errors: [], tableCounts: {}, sequenceValues: {}, checksums: { extra_chk: '12.34' } },
    { readOnlyVerified: true, errors: [], tableCounts: {}, sequenceValues: {}, checksums: {} },
    { requiredTables: [], requiredSequences: [], checksumQueries: {} }
  );
  assert.equal(chkSrcOnly.ok, false);
  assert.ok(chkSrcOnly.mismatches.some((m) => m === 'CHECKSUM extra_chk: source=12.34 target=<missing>'));

  const chkDstOnly = compareDatabaseStats(
    { readOnlyVerified: true, errors: [], tableCounts: {}, sequenceValues: {}, checksums: {} },
    { readOnlyVerified: true, errors: [], tableCounts: {}, sequenceValues: {}, checksums: { target_chk: '45.67' } },
    { requiredTables: [], requiredSequences: [], checksumQueries: {} }
  );
  assert.equal(chkDstOnly.ok, false);
  assert.ok(chkDstOnly.mismatches.some((m) => m === 'CHECKSUM target_chk: source=<missing> target=45.67'));
});

// 16. BEGIN, SHOW (exception/null/'off'), ROLLBACK (+ release(err)), release(), pool.end() failures
await test('16. BEGIN, SHOW, ROLLBACK, client.release, and pool.end failures all fail loudly', async () => {
  // BEGIN failure
  {
    const src = buildDefaultState();
    src.beginError = 'cannot execute BEGIN READ ONLY';
    const res = await runViaCliWithMocks(src, buildDefaultState());
    assert.equal(res.exitCode, 2);
    assert.ok(res.report.errors.some((e) => e.includes('READ_ONLY_SETUP_FAILED')));
  }
  // SHOW exception
  {
    const dst = buildDefaultState();
    dst.readOnlyCheckError = 'SHOW command failed';
    const res = await runViaCliWithMocks(buildDefaultState(), dst);
    assert.equal(res.exitCode, 2);
    assert.equal(res.report.readOnly, false);
    assert.ok(res.report.errors.some((e) => e.includes('READ_ONLY_CHECK_FAILED')));
  }
  // SHOW null & 'off'
  for (const badShow of [{ rows: [{ transaction_read_only: null }] }, { rows: [{ transaction_read_only: 'off' }] }]) {
    const dst = buildDefaultState();
    dst.readOnlyCheckOverride = badShow;
    const res = await runViaCliWithMocks(buildDefaultState(), dst);
    assert.equal(res.exitCode, 2);
    assert.equal(res.report.readOnly, false);
    assert.ok(res.report.errors.some((e) => e.includes('READ_ONLY_NOT_ENFORCED')));
  }
  // ROLLBACK failure must pass error into client.release(rollbackErr)
  {
    const src = buildDefaultState();
    src.rollbackError = 'socket closed during ROLLBACK';
    const res = await runViaCliWithMocks(src, buildDefaultState());
    assert.equal(res.exitCode, 2);
    assert.equal(res.report.ok, false);
    assert.ok(res.report.errors.some((e) => e.includes('[SOURCE] ROLLBACK_FAILED')));
    assert.equal(res.srcPool.released, 1);
    assert.ok(res.srcPool.releasedWithArgs[0] instanceof Error, 'must destroy broken client via release(err)');
  }
  // client.release failure
  {
    const dst = buildDefaultState();
    dst.releaseError = 'release error';
    const res = await runViaCliWithMocks(buildDefaultState(), dst);
    assert.equal(res.exitCode, 2);
    assert.ok(res.report.errors.some((e) => e.includes('[TARGET] CLIENT_RELEASE_FAILED')));
  }
  // pool.end failure must NOT be swallowed
  {
    const src = buildDefaultState();
    src.endError = 'pool shutdown failure';
    const res = await runViaCliWithMocks(src, buildDefaultState());
    assert.equal(res.exitCode, 2);
    assert.equal(res.report.ok, false);
    assert.ok(res.report.errors.some((e) => e.includes('[SOURCE] POOL_END_FAILED')));
    assert.ok(res.stderr.includes('POOL_END_FAILED'));
  }
});

// 17. Secret & URL redaction across stdout, stderr, and report.errors
await test('17. connection URLs, usernames, and passwords are redacted from all outputs', async () => {
  const secretPass = 'S3cr3t!FakePass_987';
  const fakeSrcUrl = `postgresql://source_user:${secretPass}@db-src.internal:5432/awlad_selim`;
  const fakeDstUrl = `postgres://target_user:Targ3t_FakePass@db-dst.internal:5432/tejarty_store`;

  const redacted = redactSecrets(
    `Failed connecting to ${fakeSrcUrl} with password=${secretPass} user=source_user`
  );
  assert.ok(!redacted.includes(secretPass));
  assert.ok(!redacted.includes('source_user'));

  const src = buildDefaultState();
  src.connectError = `connect failed for ${fakeSrcUrl} (password=${secretPass}, user=source_user)`;
  src.endError = `end failed for ${fakeDstUrl}`;
  const res = await runViaCliWithMocks(src, buildDefaultState(), {
    SOURCE_DATABASE_URL: fakeSrcUrl,
    TARGET_DATABASE_URL: fakeDstUrl,
  });
  assert.equal(res.exitCode, 2);
  const combinedOutput = `${res.rawStdout}\n${res.stderr}`;
  assert.ok(!combinedOutput.includes(secretPass), 'source secret password leaked!');
  assert.ok(!combinedOutput.includes('Targ3t_FakePass'), 'target secret password leaked!');
  assert.ok(!combinedOutput.includes('source_user'), 'source username leaked!');
  assert.ok(!combinedOutput.includes('target_user'), 'target username leaked!');
  assert.ok(!combinedOutput.includes('db-src.internal'), 'source host URL leaked!');
});

// 18. Honest limitation proof: equal COUNT & SUM with different row contents
await test('18. documents explicitly that COUNT+SUM alone do not detect swapped row contents', async () => {
  // Source rows: invoice A=100, invoice B=200 (count=2, sum=300.00)
  // Target rows: invoice A=150, invoice B=150 (count=2, sum=300.00)
  const src = buildDefaultState();
  const dst = buildDefaultState();
  src.tables.set('invoices', '2');
  dst.tables.set('invoices', '2');
  src.checksums.set('invoices_total', '300.00');
  dst.checksums.set('invoices_total', '300.00');

  const res = await verifyDatabaseParity({
    sourcePool: createMockPool(src),
    targetPool: createMockPool(dst),
  });
  assert.equal(res.ok, true);
  assert.equal(res.parityScope, PARITY_SCOPE);
});

// 19. CLI guardrails (missing env / missing --verify-only) & strict read-only proof on error paths
await test('19. CLI missing env/flag exit 1 and error paths remain strictly read-only', async () => {
  const errBuf = [];
  assert.equal(await runCli(['--verify-only'], {}, { stderr: (m) => errBuf.push(m) }), 1);
  assert.equal(
    await runCli(
      [],
      {
        SOURCE_DATABASE_URL: 'mock://source-never-connected',
        TARGET_DATABASE_URL: 'mock://target-never-connected',
      },
      { stderr: (m) => errBuf.push(m) }
    ),
    1
  );

  const src = buildDefaultState();
  src.checksumReadErrors.set('invoices_remaining', 'permission denied');
  src.tableReadErrors.set('suppliers', 'permission denied');
  const res = await runViaCliWithMocks(src, buildDefaultState());
  assert.equal(res.exitCode, 2);
  assertStrictlyReadOnly(res.srcPool.executedSql, 'SOURCE');
  assertStrictlyReadOnly(res.dstPool.executedSql, 'TARGET');
});

console.log(`\nALL ${results.length} TESTS PASSED (100% MOCKED, ZERO REAL DB CONNECTIONS).`);
