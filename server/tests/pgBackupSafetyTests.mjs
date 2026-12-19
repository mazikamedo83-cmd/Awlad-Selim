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
import {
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

function makeMockRestorePool({ existingTables = [], failSetval = false } = {}) {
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

  await test('5. strict restore rejects missing backed-up table with rows BEFORE any DELETE', async () => {
    const file = makeSnapshotFile('missing-tbl.json', basePayload);
    const pool = makeMockRestorePool({ existingTables: ['customers'] });
    await assert.rejects(
      () => restorePostgreSqlBackup({ pool, backupPath: file, mode: 'clean_restore', strict: true }),
      /invoices/
    );
    assert.equal(
      pool.queries.some((q) => q.text.startsWith('DELETE')),
      false,
      'must abort before executing any DELETE'
    );
  });

  await test('6. strict restore rejects sequence setval failure and triggers ROLLBACK', async () => {
    const file = makeSnapshotFile('bad-seq.json', basePayload);
    const pool = makeMockRestorePool({ existingTables: ['customers', 'invoices'], failSetval: true });
    await assert.rejects(
      () => restorePostgreSqlBackup({ pool, backupPath: file, mode: 'clean_restore', strict: true }),
      /seq_sales_invoice_no/
    );
    assert.ok(pool.queries.some((q) => q.text === 'ROLLBACK'));
    assert.ok(!pool.queries.some((q) => q.text === 'COMMIT'));
  });

  await test('7. restore rejects invalid mode explicitly', async () => {
    const file = makeSnapshotFile('bad-mode.json', basePayload);
    const pool = makeMockRestorePool({ existingTables: ['customers', 'invoices'] });
    await assert.rejects(
      () => restorePostgreSqlBackup({ pool, backupPath: file, mode: 'clean_restroe', strict: true }),
      /وضع الاستعادة غير صالح/
    );
  });

  await test('8. CLI rejects unknown cmd, unknown flag, and typo --mode without DB pool', async () => {
    const cliPath = path.resolve('scripts/pg-backup-restore.mjs');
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

    const goodVerify = spawnSync(process.execPath, [cliPath, 'verify', '--file', file], { encoding: 'utf8' });
    assert.equal(goodVerify.status, 0);
    const parsed = JSON.parse(goodVerify.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.tableCount, 2);
    assert.equal(parsed.totalRows, 3);
  });

  console.log(`\nALL ${passed} PG BACKUP SAFETY TESTS PASSED (ZERO REAL DB CONNECTIONS).`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
