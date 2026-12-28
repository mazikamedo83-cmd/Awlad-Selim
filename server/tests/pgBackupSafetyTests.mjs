#!/usr/bin/env node
/**
 * Isolated unit tests for server/db/pgBackup.js & scripts/pg-backup-restore.mjs
 *
 * Uses temp JSON snapshot files and in-memory mock pools ONLY.
 * ZERO real PostgreSQL connections.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  autoBackupBeforeMigration,
  verifyPostgreSqlBackupFile,
  restorePostgreSqlBackup,
} from '../db/pgBackup.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty-pgbackup-test-'));

function makeSnapshotFile(name, payload, overrides = {}) {
  const sha256 = crypto.createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex');
  const envelope = {
    format: 'tejarty-store-pg-snapshot-v1',
    backupId: 'test-bkp-001',
    reason: 'unit_test',
    createdAt: '2026-12-19T00:00:00.000Z',
    tableCount: payload.tableOrder.length,
    totalRows: payload.tableOrder.reduce((acc, t) => acc + (payload.tables[t]?.length || 0), 0),
    sha256,
    payload,
    ...overrides,
  };
  const filePath = path.join(tmpDir, name);
  fs.writeFileSync(filePath, JSON.stringify(envelope, null, 2), 'utf8');
  return filePath;
}

function makeMockRestorePool({ existingTables = [], failSetval = false, actualDatabase = 'tejarty_test' } = {}) {
  const queries = [];
  const client = {
    async query(sql, params) {
      const text = String(sql).trim();
      queries.push({ text, params });
      if (text.includes('setval(') && failSetval) {
        throw new Error('permission denied for sequence seq_sales_invoice_no');
      }
      return { rows: [] };
    },
    release() {},
  };
  return {
    queries,
    async query(sql) {
      const text = String(sql).trim();
      queries.push({ text, params: undefined });
      if (text.includes('current_database()')) return { rows: [{ database_name: actualDatabase }] };
      if (text.includes('FROM information_schema.tables')) {
        return { rows: existingTables.map((table_name) => ({ table_name })) };
      }
      return { rows: [] };
    },
    async connect() {
      return client;
    },
  };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

try {
  const basePayload = {
    schema: 'public',
    tableOrder: ['customers', 'invoices'],
    tableColumns: {
      customers: [{ name: 'id', dataType: 'text', udtName: 'text' }],
      invoices: [{ name: 'id', dataType: 'text', udtName: 'text' }],
    },
    tablePrimaryKeys: { customers: ['id'], invoices: ['id'] },
    tables: {
      customers: [{ id: 'c1' }],
      invoices: [{ id: 'i1' }, { id: 'i2' }],
    },
    sequenceValues: {
      seq_sales_invoice_no: { lastValue: 5, isCalled: true },
    },
  };

  await test('1. valid snapshot passes verifyPostgreSqlBackupFile', async () => {
    const file = makeSnapshotFile('valid.json', basePayload);
    const res = verifyPostgreSqlBackupFile(file);
    assert.equal(res.ok, true);
    assert.equal(res.tableCount, 2);
    assert.equal(res.totalRows, 3);
  });

  await test('2. tampered SHA-256 fails verifyPostgreSqlBackupFile', async () => {
    const file = makeSnapshotFile('bad-sha.json', basePayload, { sha256: 'deadbeef' });
    assert.throws(() => verifyPostgreSqlBackupFile(file), /SHA-256/);
  });

  await test('3. mismatched tableCount metadata fails verifyPostgreSqlBackupFile', async () => {
    const file = makeSnapshotFile('bad-tcnt.json', basePayload, { tableCount: 99 });
    assert.throws(() => verifyPostgreSqlBackupFile(file), /عدد الجداول/);
  });

  await test('4. mismatched totalRows metadata fails verifyPostgreSqlBackupFile', async () => {
    const file = makeSnapshotFile('bad-rcnt.json', basePayload, { totalRows: 999 });
    assert.throws(() => verifyPostgreSqlBackupFile(file), /إجمالي السجلات/);
  });

  await test('5. clean restore is denied by the restore API before querying or deleting anything unless explicitly confirmed', async () => {
    const file = makeSnapshotFile('direct-restore-denied.json', basePayload);
    const pool = makeMockRestorePool({ existingTables: ['customers', 'invoices'] });
    await assert.rejects(
      () => restorePostgreSqlBackup({ pool, backupPath: file, mode: 'clean_restore', strict: true }),
      /تم رفض الاستعادة المدمرة افتراضيًا/
    );
    assert.equal(pool.queries.length, 0, 'must reject before issuing database queries');
  });

  await test('6. strict restore rejects missing backed-up table with rows BEFORE any DELETE', async () => {
    const file = makeSnapshotFile('missing-tbl.json', basePayload);
    const pool = makeMockRestorePool({ existingTables: ['customers'] });
    await assert.rejects(
      () => restorePostgreSqlBackup({ pool, backupPath: file, mode: 'clean_restore', strict: true, allowCleanRestore: true, confirmDatabase: 'tejarty_test', targetDatabaseName: 'tejarty_test' }),
      /invoices/
    );
    assert.equal(
      pool.queries.some((q) => q.text.startsWith('DELETE')),
      false,
      'must abort before executing any DELETE'
    );
  });

  await test('7. clean restore refuses a confirmed name that differs from the actual PostgreSQL connection', async () => {
    const file = makeSnapshotFile('wrong-actual-db.json', basePayload);
    const pool = makeMockRestorePool({ existingTables: ['customers', 'invoices'], actualDatabase: 'tejarty_production' });
    await assert.rejects(
      () => restorePostgreSqlBackup({ pool, backupPath: file, mode: 'clean_restore', strict: true, allowCleanRestore: true, confirmDatabase: 'tejarty_test', targetDatabaseName: 'tejarty_test' }),
      /اتصال PostgreSQL الفعلي لا يطابق/
    );
    assert.equal(pool.queries.filter((q) => q.text.includes('current_database()')).length, 1, 'must verify the actual connected database first');
    assert.equal(pool.queries.some((q) => q.text.includes('information_schema.tables') || q.text.startsWith('DELETE')), false, 'must refuse before reading schema or deleting rows');
  });

  await test('8. strict restore rejects sequence setval failure and triggers ROLLBACK', async () => {
    const file = makeSnapshotFile('bad-seq.json', basePayload);
    const pool = makeMockRestorePool({ existingTables: ['customers', 'invoices'], failSetval: true });
    await assert.rejects(
      () => restorePostgreSqlBackup({ pool, backupPath: file, mode: 'clean_restore', strict: true, allowCleanRestore: true, confirmDatabase: 'tejarty_test', targetDatabaseName: 'tejarty_test' }),
      /seq_sales_invoice_no/
    );
    assert.ok(pool.queries.some((q) => q.text === 'ROLLBACK'));
    assert.ok(!pool.queries.some((q) => q.text === 'COMMIT'));
  });

  await test('9. restore rejects invalid mode explicitly', async () => {
    const file = makeSnapshotFile('bad-mode.json', basePayload);
    const pool = makeMockRestorePool({ existingTables: ['customers', 'invoices'] });
    await assert.rejects(
      () => restorePostgreSqlBackup({ pool, backupPath: file, mode: 'clean_restroe', strict: true }),
      /وضع الاستعادة غير صالح/
    );
  });

  await test('10. CLI rejects unknown cmd, unknown flag, and typo --mode without DB pool', async () => {
    const cliPath = path.resolve('scripts/pg-backup-restore.mjs');
    const cliSource = fs.readFileSync(cliPath, 'utf8');
    const actualDbGuardIndex = cliSource.indexOf("SELECT current_database() AS database_name");
    const schemaInitIndex = cliSource.indexOf('await initializeSchema(pool);', actualDbGuardIndex);
    assert.ok(actualDbGuardIndex >= 0 && schemaInitIndex > actualDbGuardIndex, 'CLI must verify the connected database before initializeSchema can mutate it');
    const file = makeSnapshotFile('cli-valid.json', basePayload);

    const badMode = spawnSync(process.execPath, [cliPath, 'restore', '--file', file, '--mode', 'typo_mode'], {
      encoding: 'utf8',
    });
    assert.notEqual(badMode.status, 0);
    assert.ok(badMode.stderr.includes('Refusing to default to clean_restore'));

    const badCmd = spawnSync(process.execPath, [cliPath, 'dropdb'], { encoding: 'utf8' });
    assert.notEqual(badCmd.status, 0);
    assert.ok(badCmd.stderr.includes('Unknown command'));

    const badFlag = spawnSync(process.execPath, [cliPath, 'verify', '--bogus'], { encoding: 'utf8' });
    assert.notEqual(badFlag.status, 0);
    assert.ok(badFlag.stderr.includes('Unknown flag'));

    const unsafeRestore = spawnSync(process.execPath, [cliPath, 'restore', '--file', file], { encoding: 'utf8' });
    assert.notEqual(unsafeRestore.status, 0);
    assert.ok(unsafeRestore.stderr.includes('تم رفض الاستعادة المدمرة افتراضيًا'));
    assert.ok(!unsafeRestore.stderr.includes('connection pool'), 'must reject before attempting to initialize a database connection');

    const goodVerify = spawnSync(process.execPath, [cliPath, 'verify', '--file', file], { encoding: 'utf8' });
    assert.equal(goodVerify.status, 0);
    const parsed = JSON.parse(goodVerify.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.tableCount, 2);
    assert.equal(parsed.totalRows, 3);
  });

  await test('9. autoBackupBeforeMigration creates verified non-empty tejarty-pg-backup snapshot with legacy v1 rows', async () => {
    const legacyBackupsDir = path.join(tmpDir, 'legacy-pre-mig-backups');
    const legacyRows = {
      users: [{ id: 'U-LEGACY-1', username: 'legacy_admin' }],
      customers: [{ id: 'C-LEGACY-1', code: 'CL1', name: 'عميل التراث', current_balance: 6420.5 }],
      products: [{ id: 'P-LEGACY-1', code: 'PL1', name: 'صنف قديم 1' }],
      invoices: [{ id: 'INV-LEGACY-1', invoice_number: 'S-OLD-1', grand_total: 2900 }],
    };
    const mockLegacyPool = {
      async query(sql, params) {
        const text = String(sql).trim();
        if (text.includes('FROM information_schema.tables')) {
          return { rows: Object.keys(legacyRows).map((table_name) => ({ table_name })) };
        }
        if (text.includes('FROM information_schema.columns')) {
          const tbl = params?.[1];
          const sample = legacyRows[tbl]?.[0] || {};
          return {
            rows: Object.keys(sample).map((column_name) => ({
              column_name,
              data_type: typeof sample[column_name] === 'number' ? 'numeric' : 'text',
              udt_name: typeof sample[column_name] === 'number' ? 'numeric' : 'text',
            })),
          };
        }
        if (text.includes('constraint_type = \'PRIMARY KEY\'')) {
          return { rows: [{ column_name: 'id' }] };
        }
        if (text.includes('FROM information_schema.table_constraints')) {
          return { rows: [] };
        }
        if (text.includes('FROM information_schema.sequences')) {
          return { rows: [] };
        }
        for (const tbl of Object.keys(legacyRows)) {
          if (text.includes(`SELECT COUNT(*)::int AS cnt FROM`) && text.includes(`"${tbl}"`)) {
            return { rows: [{ cnt: legacyRows[tbl].length }] };
          }
          if (text.startsWith('SELECT * FROM') && text.includes(`"${tbl}"`)) {
            return { rows: legacyRows[tbl] };
          }
        }
        return { rows: [] };
      },
    };

    const res = await autoBackupBeforeMigration({
      pool: mockLegacyPool,
      backupsDir: legacyBackupsDir,
      reason: 'smart_setup_pre_migration',
      requireBackupsDir: true,
    });
    assert.equal(res.ok, true);
    assert.equal(res.skipped, false);
    assert.equal(path.dirname(path.resolve(res.snapshotPath)), path.resolve(legacyBackupsDir));
    assert.ok(path.basename(res.snapshotPath).startsWith('tejarty-pg-backup-') && res.snapshotPath.endsWith('.json'));
    assert.ok(fs.statSync(res.snapshotPath).size > 0);

    const verified = verifyPostgreSqlBackupFile(res.snapshotPath);
    assert.equal(verified.ok, true);
    assert.equal(verified.sha256, res.verifiedSha256);
    assert.equal(verified.tableCount, 4);
    assert.equal(verified.totalRows, 4);
    assert.equal(verified.envelope.payload.tables.customers[0].id, 'C-LEGACY-1');
    assert.equal(verified.envelope.payload.tables.invoices[0].grand_total, 2900);
  });

  await test('10. runDatabaseMigrations aborts before any DDL when pre-migration backup fails', async () => {
    const requireCjs = createRequire(import.meta.url);
    const { runDatabaseMigrations } = requireCjs('../../electron/smartSetup/postgresProvisioner.cjs');
    const { resolveProgramDataPaths } = requireCjs('../../electron/smartSetup/dpapiVault.cjs');
    const pdRoot = path.join(tmpDir, 'abort-test-pd');
    const paths = resolveProgramDataPaths({ programDataRoot: pdRoot });
    const queriesExecuted = [];
    const mockPool = {
      async query(sql) {
        const text = String(sql).trim();
        queriesExecuted.push(text);
        if (text.includes('current_database()')) {
          return { rows: [{ db_name: 'legacy_v1_mock', schema_name: 'public', pg_version: 'PostgreSQL 16.0' }] };
        }
        return { rows: [] };
      },
    };

    await assert.rejects(
      () =>
        runDatabaseMigrations({
          paths,
          appRoot: process.cwd(),
          pool: mockPool,
          backupRunner: async () => {
            throw new Error('disk full during pre-migration backup');
          },
        }),
      (err) => {
        assert.equal(err.code, 'DB_PRE_MIGRATION_BACKUP_FAILED');
        assert.equal(err.migrationStep, 'pre_migration_backup');
        return true;
      }
    );

    const ddlAttempted = queriesExecuted.some((q) =>
      /^\s*(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|TRUNCATE)\b/i.test(q)
    );
    assert.equal(ddlAttempted, false, 'runDatabaseMigrations must execute zero DDL/DML queries if pre-migration backup fails');
  });

  console.log(`\nALL ${passed} PG BACKUP SAFETY TESTS PASSED (ZERO REAL DB CONNECTIONS).`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
