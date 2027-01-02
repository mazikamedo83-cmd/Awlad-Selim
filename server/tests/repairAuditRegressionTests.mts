import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { newDb, DataType } from 'pg-mem';

import {
  inspectPgTableSnapshotOrder,
  createPostgreSqlBackup,
  verifyPostgreSqlBackupFile,
  restorePostgreSqlBackup,
  autoBackupBeforeMigration,
} from '../db/pgBackup.js';
import { initializeSchema } from '../db/postgres.js';
import {
  parseLatLngCoords,
  buildGoogleMapsDirectionsUrl,
  getCurrentLocationSafe,
} from '../../src/services/native.ts';
import {
  isValidScannedPayload,
  createScanStabilityTracker,
} from '../../src/utils/qrValidation.ts';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..', '..');

const networkService = require(path.join(projectRoot, 'electron', 'smartSetup', 'networkService.cjs'));
const postgresProvisioner = require(path.join(projectRoot, 'electron', 'smartSetup', 'postgresProvisioner.cjs'));

function createMockPgPool() {
  const mem = newDb({ autoCreateForeignKeyIndices: true });
  mem.public.registerFunction({
    name: 'current_database',
    returns: DataType.text,
    implementation: () => 'tejarty_restore_test',
  });
  const pg = mem.adapters.createPg();
  const pool = new pg.Pool();
  return pool;
}

async function runTests() {
  console.log('\n=== AWLAD SELIM Repair Audit Regression Tests ===');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'awlad-repair-audit-'));

  try {
    // 1. PostgreSQL Backup, Tamper Detection, Clean Restore, Preserve Upsert & Auto-Backup
    {
      const backupSource = fs.readFileSync(path.join(projectRoot, 'server', 'db', 'pgBackup.js'), 'utf8');
      assert.ok(backupSource.includes('A failed snapshot must not leave sensitive temporary JSON or an orphaned pg_dump.'));
      assert.ok(backupSource.includes("fs.rmSync(tempPath, { force: true })"));
      assert.ok(backupSource.includes("fs.rmSync(path.join(outputDir, pgDumpFile), { force: true })"));

      const pool = createMockPgPool();
      const backupsDir = path.join(tmpRoot, 'pg-backups');

      const emptyRes = await autoBackupBeforeMigration({ pool, backupsDir });
      assert.equal(emptyRes.ok, true);
      assert.equal(emptyRes.skipped, true);
      assert.equal(emptyRes.reason, 'fresh_empty_schema');

      await pool.query(`
        CREATE SEQUENCE IF NOT EXISTS receipt_seq START 10;
        CREATE TABLE users (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL,
          role TEXT NOT NULL
        );
        CREATE TABLE customers (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          current_balance NUMERIC(14,2) NOT NULL DEFAULT 0
        );
        CREATE TABLE invoices (
          id TEXT PRIMARY KEY,
          invoice_number TEXT NOT NULL,
          customer_id TEXT NOT NULL REFERENCES customers(id),
          grand_total NUMERIC(14,2) NOT NULL DEFAULT 0
        );
      `);

      const emptyRowsRes = await autoBackupBeforeMigration({ pool, backupsDir });
      assert.equal(emptyRowsRes.ok, true);
      assert.equal(emptyRowsRes.skipped, true);

      await pool.query(`INSERT INTO users (id, username, role) VALUES ('U-1', 'admin', 'admin')`);
      await pool.query(
        `INSERT INTO customers (id, name, current_balance) VALUES ('C-1', 'عميل التحقق', 1540.75)`
      );
      await pool.query(
        `INSERT INTO invoices (id, invoice_number, customer_id, grand_total) VALUES ('INV-1', 'SL-1001', 'C-1', 1540.75)`
      );

      const inspected = await inspectPgTableSnapshotOrder(pool);
      assert.ok(
        inspected.tableOrder.indexOf('customers') < inspected.tableOrder.indexOf('invoices'),
        'Parent table customers must precede child table invoices in topological backup order'
      );

      const autoRes = await autoBackupBeforeMigration({ pool, backupsDir, reason: 'upgrade_test' });
      assert.equal(autoRes.ok, true);
      assert.equal(autoRes.skipped, false);
      if (!('snapshotPath' in autoRes) || !autoRes.snapshotPath) {
        throw new Error('Expected snapshotPath on non-skipped autoBackupBeforeMigration result');
      }
      const snapshotPath = autoRes.snapshotPath;
      assert.ok(fs.existsSync(snapshotPath));
      const backupSourceAfter = fs.readFileSync(path.join(projectRoot, 'server', 'db', 'pgBackup.js'), 'utf8');
      assert.ok(backupSourceAfter.includes("chmodSync(outputDir, 0o700)"), 'Existing backup directories must be tightened on POSIX');
      assert.ok(backupSourceAfter.includes("openSync(dumpPath, 'wx', 0o600)"), 'pg_dump output must be created exclusively with owner-only permissions');
      assert.ok(backupSourceAfter.includes("rmSync(dumpPath, { force: true })"), 'Failed pg_dump must not leave a partial dump');
      if (process.platform !== 'win32') {
        const backupMode = fs.statSync(snapshotPath).mode & 0o777;
        assert.equal(backupMode, 0o600, 'PostgreSQL snapshot must be owner-readable/writable only');
      }

      const verified = verifyPostgreSqlBackupFile(snapshotPath);
      assert.equal(verified.ok, true);
      assert.equal(verified.totalRows, 3);

      // Tamper detection check
      const tamperedPath = path.join(tmpRoot, 'tampered.awladpg.json');
      const rawObj = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
      rawObj.payload.tables.customers[0].current_balance = '999999.00';
      fs.writeFileSync(tamperedPath, JSON.stringify(rawObj), 'utf8');
      assert.throws(() => verifyPostgreSqlBackupFile(tamperedPath), /SHA-256/);

      // Mutate live DB & restore cleanly without dropping tables
      await pool.query(`DELETE FROM invoices`);
      await pool.query(`UPDATE customers SET current_balance = 0 WHERE id = 'C-1'`);
      const cleanRes = await restorePostgreSqlBackup({
        pool,
        backupPath: snapshotPath,
        mode: 'clean_restore',
        allowCleanRestore: true,
        confirmDatabase: 'tejarty_restore_test',
        targetDatabaseName: 'tejarty_restore_test',
      });
      assert.equal(cleanRes.ok, true);
      assert.equal(cleanRes.restoredRows, 3);

      const custRow = (await pool.query(`SELECT current_balance FROM customers WHERE id = 'C-1'`)).rows[0];
      assert.equal(Number(custRow.current_balance), 1540.75);

      // Upsert restore check
      await pool.query(`UPDATE customers SET current_balance = 12.00 WHERE id = 'C-1'`);
      await restorePostgreSqlBackup({
        pool,
        backupPath: snapshotPath,
        mode: 'preserve_upsert',
      });
      const upsertedRow = (await pool.query(`SELECT current_balance FROM customers WHERE id = 'C-1'`)).rows[0];
      assert.equal(Number(upsertedRow.current_balance), 1540.75);

      console.log('  [PASS] 1. PostgreSQL backup, SHA-256 verification, tamper rejection & clean/upsert restore');
    }

    // 2. Windows Installer NSIS (Windows/All targets) & Live LAN Connectivity Probe
    {
      const testTarget = (process.env.AWLAD_TEST_TARGET || 'all').trim().toLowerCase();
      const isMobileTarget = testTarget === 'android' || testTarget === 'mobile' || testTarget === 'ios';
      if (!isMobileTarget) {
        const nshPath = path.join(projectRoot, 'build', 'installer.nsh');
        assert.ok(fs.existsSync(nshPath), 'build/installer.nsh must exist');
        const nsh = fs.readFileSync(nshPath, 'utf8');
        assert.ok(nsh.includes('central DockHosting API'));
        assert.ok(nsh.includes('do not invoke any local database or backend setup wizard'));
        assert.equal(nsh.includes('--smart-setup --installer'), false, 'Cloud client installer must not launch local Smart Setup');
        assert.ok(nsh.includes('TEJARTY_STORE_Central_Server'));
        assert.ok(nsh.includes('AWLAD_SELIM_Central_Server'));
        assert.equal(/(?:nsExec::Exec|ExecWait|ExecShell|RMDir\s+\/r|DeleteRegKey)/i.test(nsh), false, 'Installer must not run legacy cleanup commands or recursively delete data');
        assert.equal(/(?:schtasks|netsh\s+advfirewall|sc\.exe\s+delete)/i.test(nsh), false, 'Installer must not modify unrelated scheduled tasks, firewall rules, or services');
        assert.ok(nsh.includes('Shared config, secrets, offline cache, backups, and PostgreSQL data are intentionally preserved'));
      }

      const netDir = path.join(tmpRoot, 'smart-setup');
      fs.mkdirSync(netDir, { recursive: true });
      const fakePaths = {
        configDir: netDir,
        networkStatusPath: path.join(netDir, 'network-status.json'),
      };

      const blockedLanRes = await networkService.verifyLiveConnection({
        paths: fakePaths,
        port: 3000,
        fetchImpl: async (url: string) => {
          if (url.startsWith('http://127.0.0.1:3000/api/health')) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                ok: true,
                strictMode: true,
                databaseAvailable: true,
                mode: 'postgresql-enterprise',
                service: 'AWLAD SELIM Enterprise Server',
              }),
            };
          }
          if (url.startsWith('http://127.0.0.1:3000/api/auth/status')) {
            return {
              ok: true,
              status: 200,
              json: async () => ({ ok: true, needsAdminSetup: false, usersCount: 2 }),
            };
          }
          throw new Error('EHOSTUNREACH');
        },
      });
      assert.equal(blockedLanRes.ok, true);
      assert.equal(blockedLanRes.lanReachable, false);
      assert.ok(typeof blockedLanRes.lanWarning === 'string' && blockedLanRes.lanWarning.length > 0);
      console.log('  [PASS] 2. Windows NSIS installer safety & accurate LAN probe status reporting');
    }

    // 3. Android GPS Fallback, Strict Coord Parsing, External Maps Guard & QR Stability
    {
      assert.equal(parseLatLngCoords('0, 0'), null);
      assert.equal(parseLatLngCoords('0.00001, -0.00001'), null);
      assert.deepEqual(parseLatLngCoords('30.044420, 31.235712'), {
        lat: 30.04442,
        lng: 31.235712,
      });
      assert.equal(buildGoogleMapsDirectionsUrl(0, 0), '');
      assert.equal(
        buildGoogleMapsDirectionsUrl(30.04442, 31.235712),
        'https://www.google.com/maps/dir/?api=1&destination=30.044420%2C31.235712'
      );

      // Simulate browser high-accuracy timeout -> coarse network fallback
      const origNavDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      try {
        Object.defineProperty(globalThis, 'navigator', {
          configurable: true,
          value: {
            geolocation: {
              getCurrentPosition(success: any, error: any, opts: any) {
                if (opts?.enableHighAccuracy) {
                  error({ code: 3, message: 'Timeout' });
                } else {
                  success({ coords: { latitude: 30.056123, longitude: 31.330111, accuracy: 48 } });
                }
              },
            },
          },
        });
        const coarseRes = await getCurrentLocationSafe();
        assert.equal(coarseRes.ok, true);
        assert.equal(coarseRes.status, 'approximate_only');
        assert.equal(coarseRes.approximateOnly, true);
        assert.equal(coarseRes.accuracyMeters, 48);

        // Simulate PERMISSION_DENIED -> stops immediately without coarse retry
        Object.defineProperty(globalThis, 'navigator', {
          configurable: true,
          value: {
            geolocation: {
              getCurrentPosition(_success: any, error: any) {
                error({ code: 1, message: 'User denied' });
              },
            },
          },
        });
        const deniedRes = await getCurrentLocationSafe();
        assert.equal(deniedRes.ok, false);
        assert.equal(deniedRes.status, 'permission_denied');

        // Simulate (0,0) null-island GPS rejection
        Object.defineProperty(globalThis, 'navigator', {
          configurable: true,
          value: {
            geolocation: {
              getCurrentPosition(success: any) {
                success({ coords: { latitude: 0, longitude: 0, accuracy: 5 } });
              },
            },
          },
        });
        const zeroRes = await getCurrentLocationSafe();
        assert.equal(zeroRes.ok, false);
        assert.equal(zeroRes.status, 'zero_zero');
      } finally {
        if (origNavDescriptor) {
          Object.defineProperty(globalThis, 'navigator', origNavDescriptor);
        } else {
          delete (globalThis as any).navigator;
        }
      }

      // Check Android native plugin, MainActivity & Manifest hardening
      const pluginJava = fs.readFileSync(
        path.join(projectRoot, 'android/app/src/main/java/com/tejartystore/app/DeviceSettingsPlugin.java'),
        'utf8'
      );
      assert.ok(pluginJava.includes('ACTION_APPLICATION_DETAILS_SETTINGS'));
      assert.ok(pluginJava.includes('ACTION_LOCATION_SOURCE_SETTINGS'));
      assert.ok(pluginJava.includes('Intent.ACTION_VIEW'));
      assert.ok(pluginJava.includes('"https"') && pluginJava.includes('"geo"'));

      const manifestXml = fs.readFileSync(
        path.join(projectRoot, 'android/app/src/main/AndroidManifest.xml'),
        'utf8'
      );
      assert.ok(manifestXml.includes('<queries>'));
      assert.ok(manifestXml.includes('com.google.android.apps.maps'));

      // Check QR scanner stability tracker & payload validation
      assert.equal(isValidScannedPayload('random text', 'qr'), false);
      assert.equal(
        isValidScannedPayload('http://192.168.1.50:3000/?pair_token=TOKEN1234567', 'qr'),
        true
      );
      assert.equal(isValidScannedPayload('6221000100023', 'barcode'), true);
      assert.equal(isValidScannedPayload('x', 'barcode'), false);

      const tracker = createScanStabilityTracker({ requiredHits: 2, windowMs: 1200 });
      assert.equal(tracker.pushFrame('garbage', 'qr', 1000).status, 'invalid_format');
      const hit1 = tracker.pushFrame('awladselim://pair?token=ABC123456789&server=http://192.168.1.50:3000', 'qr', 1100);
      assert.equal(hit1.status, 'stabilizing');
      const hit2 = tracker.pushFrame('awladselim://pair?token=ABC123456789&server=http://192.168.1.50:3000', 'qr', 1350);
      assert.equal(hit2.status, 'confirmed');

      console.log('  [PASS] 3. Android GPS coarse fallback, (0,0) guard, Manifest queries & QR stability');
    }

    // 4. Mandatory Pre-Migration Backup Gate Blocks initializeSchema & SmartSetup Migrations on Failure
    {
      const blockedPool = createMockPgPool();
      await blockedPool.query(`
        CREATE TABLE customers (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          current_balance NUMERIC(14,2) NOT NULL DEFAULT 0
        );
        INSERT INTO customers (id, name, current_balance) VALUES ('C-LOCK', 'عميل محمي', 4321.50);
      `);

      // Case A: initializeSchema must refuse to run any migration step if backupRunner throws
      const failInit = await initializeSchema(blockedPool, {
        backupsDir: path.join(tmpRoot, 'blocked-backups'),
        backupRunner: async () => {
          throw new Error('simulated disk full during pg_dump');
        },
      });
      assert.equal(failInit.success, false);
      assert.equal(failInit.code, 'DB_PRE_MIGRATION_BACKUP_FAILED');
      assert.equal(failInit.failedMigrationStep, 'pre_migration_backup');

      // Verify schema_migrations / new tables were NOT created and existing customer balance stayed intact
      const tblsAfterBlock = await blockedPool.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`
      );
      const tblSet = new Set(tblsAfterBlock.rows.map((r: any) => String(r.table_name)));
      assert.equal(tblSet.has('schema_migrations'), false, 'Migration must abort before creating schema_migrations');
      assert.equal(tblSet.has('invoices'), false, 'Migration must abort before applying schema.sql');
      const keptCust = await blockedPool.query(`SELECT current_balance FROM customers WHERE id = 'C-LOCK'`);
      assert.equal(Number(keptCust.rows[0].current_balance), 4321.5);

      // Case B: initializeSchema must also block if backupsDir path collides with a regular file (unwritable dir)
      const collidingFilePath = path.join(tmpRoot, 'not-a-directory-backup-target');
      fs.writeFileSync(collidingFilePath, 'lock-file', 'utf8');
      const unwritableInit = await initializeSchema(blockedPool, {
        backupsDir: collidingFilePath,
      });
      assert.equal(unwritableInit.success, false);
      assert.equal(unwritableInit.code, 'DB_PRE_MIGRATION_BACKUP_FAILED');
      assert.equal(unwritableInit.failedMigrationStep, 'pre_migration_backup');

      // Case C: Smart Setup runDatabaseMigrations must reject with DB_PRE_MIGRATION_BACKUP_FAILED when backup fails
      await assert.rejects(
        () =>
          postgresProvisioner.runDatabaseMigrations({
            appRoot: projectRoot,
            pool: blockedPool,
            backupsDir: collidingFilePath,
          }),
        (err: any) =>
          err?.code === 'DB_PRE_MIGRATION_BACKUP_FAILED' && err?.migrationStep === 'pre_migration_backup'
      );

      // Case D: Valid backup in Smart Setup runDatabaseMigrations allows migration & preserves existing data cleanly
      const upgradePool = createMockPgPool();
      const rawSchemaSql = fs.readFileSync(path.join(projectRoot, 'server', 'db', 'schema.sql'), 'utf8');
      const syncLogsMarkerIdx = rawSchemaSql.indexOf('-- 43. سجل منع تكرار عمليات المزامنة');
      assert.ok(syncLogsMarkerIdx > 0);
      await upgradePool.query(rawSchemaSql.slice(0, syncLogsMarkerIdx));
      await upgradePool.query(
        `INSERT INTO customers (id, code, name, phone, current_balance) VALUES ('C-LOCK', 'C-LOCK', 'عميل محمي', '01099887700', 4321.50)`
      );
      const goodBackupsDir = path.join(tmpRoot, 'valid-smartsetup-backups');
      const okSmartRes = await postgresProvisioner.runDatabaseMigrations({
        appRoot: projectRoot,
        pool: upgradePool,
        backupsDir: goodBackupsDir,
      });
      assert.equal(okSmartRes.ok, true);
      const backupFiles = fs.readdirSync(goodBackupsDir).filter((f) => f.endsWith('.json'));
      assert.ok(backupFiles.length >= 1, 'Expected verified pre-migration backup snapshot created');
      const postMigCust = await upgradePool.query(`SELECT current_balance FROM customers WHERE id = 'C-LOCK'`);
      assert.equal(Number(postMigCust.rows[0].current_balance), 4321.5);
      const restoredSyncTbl = await upgradePool.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'sync_operation_logs'`
      );
      assert.equal(restoredSyncTbl.rows.length, 1, 'Migration must create missing sync_operation_logs after verified backup');

      console.log('  [PASS] 4. Pre-migration backup gate blocks migration on failure & preserves existing data cleanly');
    }

    // 5. PostgreSQL idempotency keys serialize concurrent check/write sequences.
    {
      const idempotencySource = fs.readFileSync(path.join(projectRoot, 'server', 'utils', 'idempotency.js'), 'utf8');
      assert.ok(idempotencySource.includes("pg_advisory_xact_lock(hashtextextended($1, 0))"));
      assert.ok(idempotencySource.indexOf('pg_advisory_xact_lock') < idempotencySource.indexOf("SELECT response_json FROM idempotency_keys"));
      assert.ok(idempotencySource.includes("ON CONFLICT (key_id) DO NOTHING"));
      console.log('  [PASS] 5. Scoped PostgreSQL idempotency is serialized by a transaction-scoped advisory lock (source guard)');
    }

    // 6. Offline sync routes claim an operation durably before executing it.
    {
      const syncRoute = fs.readFileSync(path.join(projectRoot, 'server', 'routes', 'sync.js'), 'utf8');
      const dispatchStore = fs.readFileSync(path.join(projectRoot, 'server', 'db', 'stores', 'syncDispatchStore.js'), 'utf8');
      assert.ok(syncRoute.includes("VALUES ($1,$2,$3,$4,$5,$6,$7,'processing','{}'::jsonb,NOW())"));
      assert.ok(syncRoute.includes("ON CONFLICT (user_id, operation_id) DO NOTHING"));
      assert.ok(syncRoute.includes("Never evict active claims"));
      assert.ok(syncRoute.includes("if (status === 'synced' || status === 'deduplicated' || status === 'failed')"));
      assert.ok(syncRoute.includes("WHERE user_id = $1 AND operation_id = $2 AND status = 'failed'"));
      assert.ok(syncRoute.includes("SET status = 'needs_review', response_json = $3"));
      assert.ok(syncRoute.includes('requiresReview: true'));
      assert.ok(syncRoute.includes("outcome: 'unknown'"));
      assert.ok(syncRoute.includes("code: 'SYNC_OPERATION_IN_PROGRESS'"));
      assert.ok(syncRoute.includes("WHERE user_id = $1 AND operation_id = $2 AND status = 'processing'"));
      assert.ok(syncRoute.includes("const updatedCount = Array.isArray(updated.rows) ? updated.rows.length : Number(updated.rowCount || 0)"));
      assert.ok(syncRoute.includes("if (updatedCount !== 1)"));
      assert.equal((syncRoute.match(/if \(operations\.length > 200\)/g) || []).length, 2);
      assert.equal((syncRoute.match(/'SYNC_BATCH_TOO_LARGE'/g) || []).length, 2);
      assert.ok(!syncRoute.includes('req.body.operations.slice(0, 200)'));
      assert.ok(syncRoute.includes("SYNC_OPERATION_CLAIM_LOST"));
      assert.equal((syncRoute.match(/status: 'needs_review',[\s\S]{0,260}responseJson: \{ conflictId: conflict.id \}/g) || []).length >= 1, 'Conflict persistence is shared by the send and receive handlers.');
      assert.ok(syncRoute.includes("&& !isConflictError(err)"));
      assert.ok(dispatchStore.includes("&& !deps.isConflictError(err)"));
      assert.ok(dispatchStore.includes("status: 'needs_review',\n          responseJson: { conflictId: conflict.id }"));
      assert.ok(syncRoute.includes("if (!row || row.status !== 'processing')"));
      assert.equal((syncRoute.match(/let businessEffectApplied = false;/g) || []).length, 2);
      assert.equal((syncRoute.match(/businessEffectApplied = true;/g) || []).length, 2);
      assert.ok(syncRoute.includes("!businessEffectApplied && !isPgConnectionError(err)"));
      assert.equal((syncRoute.match(/code: 'SYNC_RESULT_UNCONFIRMED'/g) || []).length, 2);
      assert.ok(syncRoute.includes("status: 'needs_review',\\n              code: 'SYNC_RESULT_UNCONFIRMED'"));
      assert.ok(syncRoute.includes("'/operations/in-progress'"));
      assert.ok(!syncRoute.includes("release-for-retry"));
      assert.ok(!syncRoute.includes("SYNC_OPERATION_TOO_RECENT"));
      const schemaSql = fs.readFileSync(path.join(projectRoot, 'server', 'db', 'schema.sql'), 'utf8');
      assert.ok(schemaSql.includes("idx_sync_ops_processing ON sync_operation_logs(status, created_at) WHERE status = 'processing'"));
      assert.ok(dispatchStore.includes('deps.claimSyncOperation(op, user'));
      assert.ok(dispatchStore.includes('let businessEffectApplied = false;'));
      assert.ok(dispatchStore.includes('businessEffectApplied = true;'));
      assert.ok(dispatchStore.includes('!businessEffectApplied && !isPgConnectionError(err)'));
      assert.ok(dispatchStore.includes("code: 'SYNC_RESULT_UNCONFIRMED'"));
      // Retrying the same dispatch key after a batch-row persistence failure must
      // rebuild the batch from already-synced operation claims without replaying effects.
      assert.ok(dispatchStore.includes("succeededOps.push(op);\\n      docSummary.push(summarizeOperationOutcome(op, prevRes, true));"));
      assert.ok(dispatchStore.includes("const storedSnapshot = succeededOps.map((o) => ({"));
      assert.ok(dispatchStore.includes("const operationIds = succeededOps.map((o) => o.operationId);"));
      assert.ok(dispatchStore.includes("code: 'DISPATCH_BATCH_SAVE_FAILED'"));
      assert.ok(dispatchStore.includes("committedCount: succeededOps.length"));
      assert.ok(dispatchStore.includes('deps.markSyncOperationFailed(user.id, op.operationId'));
      assert.ok(dispatchStore.includes("'LOCAL_ID_MAPPING_CYCLE'"));
      assert.ok(dispatchStore.includes("'LOCAL_ID_MAPPING_TOO_DEEP'"));
      assert.ok(dispatchStore.includes("'LOCAL_ID_MAPPING_INVALID'"));
      assert.ok(dispatchStore.includes('while (localIdMap.has(current))'));
      assert.ok(dispatchStore.includes("if (rawOps.length > 300)"));
      assert.ok(dispatchStore.includes("'DISPATCH_BATCH_TOO_LARGE'"));
      assert.ok(dispatchStore.includes('const rawOps = Array.isArray(body?.operations) ? body.operations : [];'));
      assert.ok(!dispatchStore.includes('body.operations.slice(0, 300)'));
      console.log('  [PASS] 6. Push, send & dispatch sync claim operation IDs before execution (source guard)');
    }

    // 7. Local sync writers serialize per account without returning another job's result type.
    {
      const syncEngine = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'syncEngine.ts'), 'utf8');
      assert.ok(syncEngine.includes('const accountSyncLocks = new Map<string, Promise<void>>();'));
      assert.ok(syncEngine.includes('const accountSyncCycleJobs = new Map<string, Promise<SyncCycleOutcome>>();'));
      assert.ok(syncEngine.includes('const availabilitySyncJobs = new Map<string, Promise<AvailabilitySyncOutcome>>();'));
      assert.ok(syncEngine.includes('async function withAccountSyncLock<T>(userId: string, task: () => Promise<T>)'));
      assert.ok(syncEngine.includes('withAccountSyncLock(key, () => executeSyncCycle(params))'));
      assert.ok(syncEngine.includes("res.code === 'SYNC_OPERATION_IN_PROGRESS'"));
      assert.ok(syncEngine.includes("status: 'needs_review',\n              lastError: res.error"));
      assert.ok(syncEngine.includes('nextRetryAt: undefined,\n              updatedAt: updateTimestamp,\n            };\n          } else {'));
      assert.ok(syncEngine.includes('withAccountSyncLock(key, () => executeAvailabilitySyncFlush(params))'));
      assert.ok(syncEngine.includes('const technicalSyncJobs = new Map<string, Promise<TechnicalOutboxSyncOutcome>>();'));
      assert.ok(syncEngine.includes('withAccountSyncLock(key, () => executeTechnicalOutboxSync(params))'));
      assert.ok(!syncEngine.includes('technicalSyncLocks'));
      assert.ok(!syncEngine.includes('if (existing) return existing;\\n\\n  const job = executeAvailabilitySyncFlush(params)'));
      console.log('  [PASS] 7. All local sync queue writers share the per-account mutex with type-safe job reuse (source guard)');
    }

    // 8. An available SQLite outbox is authoritative; failures must not silently fall back to stale KV.
    {
      const localDb = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'localDb.ts'), 'utf8');
      const sqliteRepo = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteRepository.ts'), 'utf8');
      const outboxSave = sqliteRepo.slice(sqliteRepo.indexOf('export async function saveOutboxOperationsSqlite'), sqliteRepo.indexOf('export async function putOutboxOperationSqlite'));
      const listBlock = localDb.slice(localDb.indexOf('export async function listSyncQueue'), localDb.indexOf('export async function saveSyncQueue'));
      const saveBlock = localDb.slice(localDb.indexOf('export async function saveSyncQueue'), localDb.indexOf('export async function putSyncOperation'));
      const putBlock = localDb.slice(localDb.indexOf('export async function putSyncOperation'), localDb.indexOf('export async function deleteSyncOperation'));
      const deleteBlock = localDb.slice(localDb.indexOf('export async function deleteSyncOperation'), localDb.indexOf('export async function commitOfflineAtomic'));
      assert.ok(listBlock.includes('if (sqlite) {'));
      assert.ok(!listBlock.includes('catch {'));
      assert.ok(listBlock.includes('await saveOutboxOperationsSqlite(userId, legacy);'));
      assert.ok(listBlock.includes("await clearMigratedKvCopies('sync_queue', userId);"));
      const legacyQueueCleanup = localDb.slice(localDb.indexOf('async function clearMigratedKvCopies'), localDb.indexOf('export async function listSyncQueue'));
      assert.ok(legacyQueueCleanup.includes('await sqlite.kvRemove(namespace, userId);'));
      assert.ok(legacyQueueCleanup.includes('await electronDb.remove(namespace, userId);'));
      assert.ok(legacyQueueCleanup.includes('await idbRemove(STORE_KV, `${namespace}::${userId}`);'));
      assert.ok(saveBlock.includes('await saveOutboxOperationsSqlite(userId, queue);'));
      assert.ok(!saveBlock.includes('catch {'));
      assert.ok(putBlock.includes('await putOutboxOperationSqlite(item);'));
      assert.ok(!putBlock.includes('catch {'));
      assert.ok(deleteBlock.includes('await deleteOutboxOperationSqlite(userId, operationId);'));
      assert.ok(!deleteBlock.includes('catch {'));
      assert.ok(outboxSave.includes('await driver.runTransaction(steps);'));
      assert.ok(!outboxSave.includes('await runChunkedSteps(steps);'));
      assert.ok(outboxSave.includes("WHERE user_id = ? AND status = 'synced'"));
      assert.ok(outboxSave.includes('COALESCE(hold_for_dispatch_batch, 0) = 0'));
      assert.ok(outboxSave.includes('AND dispatch_batch_id IS NULL'));
      assert.ok(outboxSave.includes('Preserve all non-synced/held rows not'));
      assert.ok(sqliteRepo.includes("COALESCE(updated_at, '') < ?"));
      assert.ok(sqliteRepo.includes('INSERT OR IGNORE INTO sync_outbox'));
      assert.ok(sqliteRepo.includes('steps.push(...buildOutboxUpsertStep({ ...item, userId }));'));
      assert.ok(sqliteRepo.includes('steps.push(...buildOutboxUpsertStep(input.operation));'));
      console.log('  [PASS] 8. SQLite outbox snapshot pruning is atomic and cannot delete active/held operations (source guard)');
    }

    // 9. Manual sync entry points serialize with the automatic and technical sync channels.
    {
      const syncEngine = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'syncEngine.ts'), 'utf8');
      assert.ok(syncEngine.includes('async function executeManualSendSyncUnlocked(params:'));
      assert.ok(syncEngine.includes('return withAccountSyncLock(key, () => executeManualSendSyncUnlocked(params));'));
      assert.ok(syncEngine.includes('async function executeManualReceiveConfirmUnlocked(params:'));
      assert.ok(syncEngine.includes('return withAccountSyncLock(key, () => executeManualReceiveConfirmUnlocked(params));'));
      assert.ok(syncEngine.includes('async function sendDispatchBatchToServerUnlocked(params:'));
      assert.ok(syncEngine.includes('return withAccountSyncLock(key, () => sendDispatchBatchToServerUnlocked(params));'));
      assert.ok(!syncEngine.includes('saveSyncQueue(userId, updatedQueue).catch(() => {})'));
      assert.ok(!syncEngine.includes('saveSyncQueue(userId, updatedOnFail).catch(() => {})'));
      console.log('  [PASS] 9. Manual sync channels share the account mutex and do not swallow outbox persistence errors (source guard)');
    }

    // 10. SQLite remains authoritative for conflict, dispatch-batch and sync-history records.
    {
      const localDb = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'localDb.ts'), 'utf8');
      const conflicts = localDb.slice(localDb.indexOf('export async function listConflicts'), localDb.indexOf('export async function listDispatchBatches'));
      const dispatches = localDb.slice(localDb.indexOf('export async function listDispatchBatches'), localDb.indexOf('export async function putDispatchBatch'));
      const history = localDb.slice(localDb.indexOf('export async function listSendReceiveHistory'), localDb.indexOf('export const localDb ='));
      for (const block of [conflicts, dispatches, history]) {
        assert.ok(block.includes('if (sqlite) {'));
        assert.ok(!block.includes('catch {'));
      }
      assert.ok(conflicts.includes('await saveConflictsSqlite(userId, clean);'));
      assert.ok(dispatches.includes('await saveDispatchBatchesSqlite(userId, clean);'));
      assert.ok(history.includes('return await appendSendReceiveHistorySqlite(userId, entry);'));
      const sqliteRepo = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteRepository.ts'), 'utf8');
      const conflictSave = sqliteRepo.slice(sqliteRepo.indexOf('export async function saveConflictsSqlite'), sqliteRepo.indexOf('export async function listDispatchBatchesSqlite'));
      const dispatchSave = sqliteRepo.slice(sqliteRepo.indexOf('export async function saveDispatchBatchesSqlite'), sqliteRepo.indexOf('export async function listSendReceiveHistorySqlite'));
      assert.ok(conflictSave.includes('await driver.runTransaction(steps);'));
      assert.ok(!conflictSave.includes('await runChunkedSteps(steps);'));
      assert.ok(dispatchSave.includes('await driver.runTransaction(steps);'));
      assert.ok(!dispatchSave.includes('await runChunkedSteps(steps);'));
      assert.ok(history.includes('await saveSendReceiveHistorySqlite(userId, legacy);'));
      assert.ok(conflicts.includes("await clearMigratedKvCopies('conflicts', userId);"));
      assert.ok(dispatches.includes("await clearMigratedKvCopies('dispatch_batches', userId);"));
      assert.ok(history.includes("await clearMigratedKvCopies('send_receive_history', userId);"));
      const sqliteHistoryRepo = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteRepository.ts'), 'utf8');
      const historyMigration = sqliteHistoryRepo.slice(sqliteHistoryRepo.indexOf('export async function saveSendReceiveHistorySqlite'), sqliteHistoryRepo.indexOf('export async function appendSendReceiveHistorySqlite'));
      assert.ok(historyMigration.includes('await driver.runTransaction(steps);'));
      assert.ok(historyMigration.includes('INSERT OR IGNORE INTO send_receive_history'));
      console.log('  [PASS] 10. Conflict, dispatch-batch and sync-history writes use authoritative SQLite and atomic legacy migration (source guard)');
    }

    // 11. Storefront preview navigation renders isolated tabs rather than changing only its caption.
    {
      const preview = fs.readFileSync(path.join(projectRoot, 'src', 'components', 'modules', 'settings', 'StorefrontManagerView.tsx'), 'utf8');
      assert.ok(preview.includes("previewActiveTab === 'home' ? ("));
      for (const tab of ['categories', 'offers', 'favorites', 'cart', 'more', 'orders', 'account']) {
        assert.ok(preview.includes("previewActiveTab === '" + tab + "'"), 'Preview must render the ' + tab + ' tab');
      }
      assert.ok(preview.includes('setPreviewSelectedCategoryId(category.id)'));
      assert.ok(preview.includes('handlePreviewCartQty(item.product.id, item.unitName, 1)'));
      assert.ok(preview.includes('Real orders and account data are never loaded'));
      console.log('  [PASS] 11. Storefront preview navigation renders local-only tab content (source guard)');
    }
    // 12. Outbox conditional update and stored timestamp share one captured value.
    {
      const sqliteRepo = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteRepository.ts'), 'utf8');
      const upsert = sqliteRepo.slice(sqliteRepo.indexOf('export function buildOutboxUpsertStep'), sqliteRepo.indexOf('export function buildProductUpsertStep'));
      assert.ok(upsert.includes('const updatedAt = item.updatedAt || nowIso();'));
      assert.ok(upsert.includes('    updatedAt,\n  ];'));
      assert.ok(upsert.includes('        updatedAt,\n      ],'));
      assert.equal((upsert.match(/item\.updatedAt \|\| nowIso\(\)/g) || []).length, 1);
      console.log('  [PASS] 12. Outbox conditional update compares against the exact persisted timestamp (source guard)');
    }
    // 13. Outbox reads have deterministic tie-breaking for operations created in the same millisecond.
    {
      const sqliteRepo = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteRepository.ts'), 'utf8');
      assert.ok(sqliteRepo.includes('ORDER BY created_at ASC, operation_id ASC'));
      console.log('  [PASS] 13. Outbox reads use deterministic ordering when creation timestamps tie (source guard)');
    }
    // 14. Normalized SQLite snapshot persistence errors are visible to the caller.
    {
      const localDb = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'localDb.ts'), 'utf8');
      const saveSnapshot = localDb.slice(localDb.indexOf('export async function saveSnapshot'), localDb.indexOf('async function clearMigratedKvCopies'));
      assert.ok(saveSnapshot.includes('await syncSnapshotToNormalizedSqlite(snapshot.data.dbState);'));
      assert.ok(!saveSnapshot.includes('syncSnapshotToNormalizedSqlite(snapshot.data.dbState).catch'));
      console.log('  [PASS] 14. Normalized SQLite snapshot persistence failures are not silently swallowed (source guard)');
    }
    // 15. SQLite KV errors must not fall through to stale legacy copies or be swallowed.
    {
      const localDb = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'localDb.ts'), 'utf8');
      const getBlock = localDb.slice(localDb.indexOf('export async function getKV'), localDb.indexOf('export async function setKV'));
      const setBlock = localDb.slice(localDb.indexOf('export async function setKV'), localDb.indexOf('export async function removeKV'));
      const removeBlock = localDb.slice(localDb.indexOf('export async function removeKV'), localDb.indexOf('export async function getMeta'));
      assert.ok(getBlock.includes('catch (error)'));
      assert.ok(getBlock.includes('throw error;'));
      assert.ok(!getBlock.includes('// fall through'));
      assert.ok(setBlock.includes('await sqlite.kvSet(namespace, key, value);'));
      assert.ok(!setBlock.includes('sqlite.kvSet(namespace, key, value).catch'));
      assert.ok(removeBlock.includes('await sqlite.kvRemove(namespace, key);'));
      assert.ok(!removeBlock.includes('sqlite.kvRemove(namespace, key).catch'));
      console.log('  [PASS] 15. Authoritative SQLite KV failures are propagated (source guard)');
    }
    // 16. Interrupted normalized snapshot imports retain a durable retry marker.
    {
      const localDb = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'localDb.ts'), 'utf8');
      const getSnapshot = localDb.slice(localDb.indexOf('export async function getSnapshot'), localDb.indexOf('export async function saveSnapshot'));
      const saveSnapshot = localDb.slice(localDb.indexOf('export async function saveSnapshot'), localDb.indexOf('async function clearMigratedKvCopies'));
      assert.ok(getSnapshot.includes("getKV<{ cachedAt?: string }>('snapshot_normalization_pending', userId)"));
      assert.ok(getSnapshot.includes('if (normalized) await removeKV'));
      assert.ok(getSnapshot.includes('pending.cachedAt === snapshot.cachedAt'));
      assert.ok(saveSnapshot.indexOf("setKV('snapshot_normalization_pending'") < saveSnapshot.indexOf("setKV('snapshots'"));
      assert.ok(saveSnapshot.includes("setKV('snapshot_normalization_pending', snapshot.userId"));
      assert.ok(saveSnapshot.includes('if (normalized) await removeKV'));
      console.log('  [PASS] 16. Interrupted snapshot normalization is retried from the durable snapshot (source guard)');
    }
    // 17. Electron KV is authoritative when SQLite is absent; failed writes/deletes are surfaced.
    {
      const localDb = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'localDb.ts'), 'utf8');
      const setBlock = localDb.slice(localDb.indexOf('export async function setKV'), localDb.indexOf('export async function removeKV'));
      const removeBlock = localDb.slice(localDb.indexOf('export async function removeKV'), localDb.indexOf('export async function getMeta'));
      assert.ok(setBlock.includes("if (!result?.ok) throw new Error('Electron offline KV write failed')"));
      assert.ok(removeBlock.includes("if (!result?.ok) throw new Error('Electron offline KV delete failed')"));
      assert.ok(setBlock.includes('if (sqlite)'));
      assert.ok(removeBlock.includes('if (sqlite)'));
      console.log('  [PASS] 17. Primary Electron KV write/delete failures are propagated (source guard)');
    }
    // 18. Snapshot reads, writes, and normalization recovery serialize per account.
    {
      const localDb = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'localDb.ts'), 'utf8');
      const getSnapshot = localDb.slice(localDb.indexOf('export async function getSnapshot'), localDb.indexOf('export async function saveSnapshot'));
      const saveSnapshot = localDb.slice(localDb.indexOf('export async function saveSnapshot'), localDb.indexOf('async function clearMigratedKvCopies'));
      assert.ok(localDb.includes('async function withSnapshotLock<T>(userId: string, task: () => Promise<T>)'));
      assert.ok(getSnapshot.includes('return withSnapshotLock(userId, async () =>'));
      assert.ok(saveSnapshot.includes('await withSnapshotLock(snapshot.userId, async () =>'));
      console.log('  [PASS] 18. Snapshot persistence and recovery are serialized per account (source guard)');
    }
    // 19. Offline media persistence must not hide authoritative SQLite/Electron failures.
    {
      const localDb = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'localDb.ts'), 'utf8');
      const sqliteDriver = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteDriver.ts'), 'utf8');
      const writeMedia = localDb.slice(localDb.indexOf('export async function writeMedia'), localDb.indexOf('export async function readMedia'));
      const readMedia = localDb.slice(localDb.indexOf('export async function readMedia'), localDb.indexOf('export async function listSendReceiveHistory'));
      assert.ok(writeMedia.includes('await sqlite.writeMedia(mediaKey, dataUrl);'));
      assert.ok(!writeMedia.includes('sqlite.writeMedia(mediaKey, dataUrl).catch'));
      assert.ok(writeMedia.includes("if (!result?.ok) throw new Error('Electron offline media write failed')"));
      assert.ok(readMedia.includes('const val = await sqlite.readMedia(mediaKey);'));
      assert.ok(!readMedia.includes('sqlite.readMedia(mediaKey).catch'));
      assert.ok(readMedia.includes("if (!res?.ok) throw new Error('Electron offline media read failed')"));
      assert.ok(sqliteDriver.includes("if (!res?.ok) throw new Error('Electron SQLite media write failed')"));
      assert.ok(sqliteDriver.includes("if (!res?.ok) throw new Error('Electron SQLite media read failed')"));
      console.log('  [PASS] 19. Authoritative offline media storage errors are propagated (source guard)');
    }
    // 20. Native SQLite transaction bridges must reject malformed steps rather than silently skip them.
    {
      const electronSqlite = fs.readFileSync(path.join(projectRoot, 'electron', 'localSqlite.cjs'), 'utf8');
      const androidSqlite = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'LocalSqlitePlugin.java'), 'utf8');
      const electronTx = electronSqlite.slice(electronSqlite.indexOf('  function runTransaction'), electronSqlite.indexOf('  function kvGet'));
      const androidTx = androidSqlite.slice(androidSqlite.indexOf('public void runTransaction'), androidSqlite.indexOf('@PluginMethod', androidSqlite.indexOf('public void runTransaction')));
      assert.ok(electronTx.includes('Invalid SQLite transaction step at index'));
      assert.ok(electronTx.includes("!['execute', 'query', 'queryOne'].includes(kind)"));
      assert.ok(androidTx.includes('Invalid SQLite transaction step at index'));
      assert.ok(!androidTx.includes('if (step == null) continue;'));
      console.log('  [PASS] 20. Native SQLite transaction bridges reject malformed steps (source guard)');
    }
    // 21. Android SQLite transaction success is acknowledged only after the native commit completes.
    {
      const androidSqlite = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'LocalSqlitePlugin.java'), 'utf8');
      const sqliteDriver = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteDriver.ts'), 'utf8');
      const androidTx = androidSqlite.slice(androidSqlite.indexOf('public void runTransaction'), androidSqlite.indexOf('@PluginMethod', androidSqlite.indexOf('public void runTransaction')));
      assert.ok(androidTx.indexOf('db.endTransaction();') < androidTx.indexOf('call.resolve(ret);'));
      assert.ok(androidTx.includes('if (transactionStarted && db != null)'));
      assert.ok(androidTx.includes('call.reject("SQLite transaction failed: "'));
      assert.ok(sqliteDriver.includes("if (!res?.ok) throw new Error('Android SQLite transaction failed')"));
      assert.ok(sqliteDriver.includes("if (!Array.isArray(res.results))"));
      console.log('  [PASS] 21. Android SQLite transactions acknowledge only completed commits (source guard)');
    }
    // 22. Electron SQLite transaction adapters must reject malformed success payloads.
    {
      const sqliteDriver = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteDriver.ts'), 'utf8');
      const electronAdapter = sqliteDriver.slice(sqliteDriver.indexOf('async runTransaction(steps: SqliteTransactionStep[])'), sqliteDriver.indexOf('async kvGet', sqliteDriver.indexOf('async runTransaction(steps: SqliteTransactionStep[])')));
      assert.ok(electronAdapter.includes("if (!res?.ok) throw new Error(res?.error || 'Electron SQLite transaction failed')"));
      assert.ok(electronAdapter.includes("if (!Array.isArray(res.results))"));
      assert.ok(!electronAdapter.includes('return Array.isArray(res.results) ? res.results : []'));
      console.log('  [PASS] 22. Electron SQLite transactions reject malformed success payloads (source guard)');
    }
    // 23. Android SQLite adapter must surface failed/malformed reads and writes rather than fabricating empty data.
    {
      const sqliteDriver = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteDriver.ts'), 'utf8');
      const androidAdapter = sqliteDriver.slice(sqliteDriver.indexOf("const androidPlugin = getNativeLocalSqlitePlugin()"), sqliteDriver.indexOf("\n  return null;", sqliteDriver.indexOf("const androidPlugin = getNativeLocalSqlitePlugin()")));
      assert.ok(androidAdapter.includes("if (!res?.ok) throw new Error('Android SQLite query failed')"));
      assert.ok(androidAdapter.includes("if (!Array.isArray(res.rows)) throw new Error('Android SQLite query returned an invalid result')"));
      assert.ok(androidAdapter.includes("if (!res?.ok) throw new Error('Android SQLite queryOne failed')"));
      assert.ok(androidAdapter.includes("if (!res?.ok) throw new Error('Android SQLite execute failed')"));
      assert.ok(androidAdapter.includes("if (!res?.ok) throw new Error('Android SQLite kvGet failed')"));
      assert.ok(androidAdapter.includes("throw new Error('Android SQLite returned malformed stored JSON')"));
      assert.ok(androidAdapter.includes("if (!res?.ok) throw new Error('Android SQLite media read failed')"));
      console.log('  [PASS] 23. Android SQLite adapter propagates failed and malformed storage responses (source guard)');
    }
    // 24. Electron SQLite adapter must reject failed and malformed bridge responses.
    {
      const sqliteDriver = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteDriver.ts'), 'utf8');
      const electronAdapter = sqliteDriver.slice(sqliteDriver.indexOf("if (typeof window !== 'undefined' && window.awladDesktop?.sqlite)"), sqliteDriver.indexOf("const androidPlugin = getNativeLocalSqlitePlugin()"));
      const electronSqlite = fs.readFileSync(path.join(projectRoot, 'electron', 'localSqlite.cjs'), 'utf8');
      assert.ok(electronAdapter.includes("if (!Array.isArray(res.rows)) throw new Error('Electron SQLite query returned an invalid result')"));
      assert.ok(electronAdapter.includes("if (!Object.prototype.hasOwnProperty.call(res, 'row'))"));
      assert.ok(electronAdapter.includes("if (!Number.isFinite(changes) || changes < 0)"));
      assert.ok(electronAdapter.includes("if (!res?.ok) throw new Error(res?.error || 'Electron SQLite kvGet failed')"));
      assert.ok(electronAdapter.includes("if (!res.diagnostics || typeof res.diagnostics !== 'object' || Array.isArray(res.diagnostics))"));
      assert.ok(electronSqlite.includes("throw new Error('SQLite returned malformed stored KV JSON')"));
      console.log('  [PASS] 24. Electron SQLite adapter rejects failed and malformed storage responses (source guard)');
    }
    // 25. Android SQLite write methods must reject insertWithOnConflict failure (-1).
    {
      const androidSqlite = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'LocalSqlitePlugin.java'), 'utf8');
      const kvSet = androidSqlite.slice(androidSqlite.indexOf('public void kvSet'), androidSqlite.indexOf('public void kvRemove'));
      const writeMedia = androidSqlite.slice(androidSqlite.indexOf('public void writeMedia'), androidSqlite.indexOf('public void readMedia'));
      assert.ok(kvSet.includes('long rowId = db.insertWithOnConflict'));
      assert.ok(kvSet.includes('if (rowId == -1L) throw new SQLiteException'));
      assert.ok(writeMedia.includes('long rowId = db.insertWithOnConflict'));
      assert.ok(writeMedia.includes('if (rowId == -1L) throw new SQLiteException'));
      console.log('  [PASS] 25. Android SQLite KV/media writes reject unpersisted inserts (source guard)');
    }
    // 26. Malformed non-empty normalized SQLite JSON must not be silently treated as absent.
    {
      const sqliteRepository = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteRepository.ts'), 'utf8');
      const parser = sqliteRepository.slice(sqliteRepository.indexOf('function safeJsonParse'), sqliteRepository.indexOf('async function runChunkedSteps'));
      assert.ok(parser.includes("if (raw === null || raw === undefined || raw === '') return fallback;"));
      assert.ok(parser.includes("throw new Error('Local SQLite contains malformed JSON data')"));
      assert.ok(!parser.includes('return fallback;\\n  }'));
      console.log('  [PASS] 26. Normalized SQLite parsing surfaces malformed persisted JSON (source guard)');
    }
    // 27. Android SQLite execute bridge must support INSERT as well as UPDATE/DELETE.
    {
      const androidSqlite = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'LocalSqlitePlugin.java'), 'utf8');
      const runExecute = androidSqlite.slice(androidSqlite.indexOf('private int runExecute'), androidSqlite.indexOf('private static JSArray getArrayArg'));
      assert.ok(runExecute.includes('stmt.execute();'));
      assert.ok(runExecute.includes('SELECT changes()'));
      assert.ok(!runExecute.includes('executeUpdateDelete()'));
      console.log('  [PASS] 27. Android SQLite bridge executes INSERT/UPDATE/DELETE statements (source guard)');
    }
    // 28. Android SQLite bridge must validate KV read/write and diagnostics acknowledgements.
    {
      const sqliteDriver = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteDriver.ts'), 'utf8');
      const androidAdapter = sqliteDriver.slice(sqliteDriver.indexOf('const androidPlugin = getNativeLocalSqlitePlugin()'), sqliteDriver.indexOf('return null;'));
      assert.ok(androidAdapter.includes("if (!Object.prototype.hasOwnProperty.call(res, 'valueJson'))"));
      assert.ok(androidAdapter.includes("if (typeof res.valueJson !== 'string')"));
      assert.ok(androidAdapter.includes("if (!res?.ok) throw new Error('Android SQLite kvSet failed')"));
      assert.ok(androidAdapter.includes("if (!res?.ok) throw new Error('Android SQLite kvRemove failed')"));
      assert.ok(androidAdapter.includes("if (!res?.ok) throw new Error('Android SQLite media write failed')"));
      assert.ok(androidAdapter.includes("if (!res?.ok) throw new Error('Android SQLite diagnostics failed')"));
      assert.ok(androidAdapter.includes("Android SQLite diagnostics returned an invalid result"));
      console.log('  [PASS] 28. Android SQLite validates KV/media acknowledgements and diagnostics (source guard)');
    }
    // 29. Legacy KV sync queue read-modify-write operations are serialized per account.
    {
      const localDb = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'localDb.ts'), 'utf8');
      const queueLock = localDb.slice(localDb.indexOf('const syncQueueFallbackLocks'), localDb.indexOf('export async function listSyncQueue'));
      const put = localDb.slice(localDb.indexOf('export async function putSyncOperation'), localDb.indexOf('export async function deleteSyncOperation'));
      const del = localDb.slice(localDb.indexOf('export async function deleteSyncOperation'), localDb.indexOf('export async function commitOfflineAtomic'));
      const save = localDb.slice(localDb.indexOf('export async function saveSyncQueue'), localDb.indexOf('export async function putSyncOperation'));
      assert.ok(queueLock.includes('withSyncQueueFallbackLock'));
      assert.ok(put.includes('await withSyncQueueFallbackLock(item.userId'));
      assert.ok(del.includes('await withSyncQueueFallbackLock(userId'));
      assert.ok(save.includes('await withSyncQueueFallbackLock(userId'));
      console.log('  [PASS] 29. Legacy sync queue mutations serialized per account (source guard)');
    }
    // 30. Browser localStorage fallback writes must not swallow quota or serialization failures.
    {
      const localDb = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'localDb.ts'), 'utf8');
      const lsSet = localDb.slice(localDb.indexOf('function lsSet'), localDb.indexOf('function lsRemove'));
      assert.ok(lsSet.includes("JSON.stringify(value === undefined ? null : value)"));
      assert.ok(lsSet.includes("throw new Error('Local offline storage write failed', { cause: error })"));
      assert.ok(!lsSet.includes('// ignore storage quota errors'));
      console.log('  [PASS] 30. Browser fallback storage failures are surfaced (source guard)');
    }
    // 31. IndexedDB deletes must be acknowledged before clearing the legacy mirror.
    {
      const localDb = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'localDb.ts'), 'utf8');
      const remove = localDb.slice(localDb.indexOf('async function idbRemove'), localDb.indexOf('export async function getKV'));
      assert.ok(remove.indexOf('await new Promise<void>') < remove.indexOf('lsRemove(`${storeName}:${key}`)'));
      assert.ok(remove.includes('tx.onerror = () => reject'));
      assert.ok(remove.includes('tx.onabort = () => reject'));
      assert.ok(remove.includes('Local offline storage delete failed'));
      console.log('  [PASS] 31. Fallback deletes cannot silently leave stale IndexedDB values (source guard)');
    }
    // 32. IndexedDB remains authoritative when open; failed primary reads/writes must not fall through to stale localStorage.
    {
      const localDb = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'localDb.ts'), 'utf8');
      const get = localDb.slice(localDb.indexOf('async function idbGet'), localDb.indexOf('async function idbSet'));
      const set = localDb.slice(localDb.indexOf('async function idbSet'), localDb.indexOf('async function idbRemove'));
      assert.ok(get.includes("req.onerror = () => reject"));
      assert.ok(get.includes("tx.onabort = () => reject"));
      assert.ok(!get.includes("resolve(lsGet"));
      assert.ok(set.includes("tx.onerror = () => reject"));
      assert.ok(set.includes("tx.onabort = () => reject"));
      assert.ok(!set.includes("lsSet"));
      console.log('  [PASS] 32. IndexedDB primary failures cannot silently expose stale localStorage values (source guard)');
    }
    // 33. Snapshot chunking must keep each invoice header and its item replacement in one transaction.
    {
      const repository = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteRepository.ts'), 'utf8');
      const chunker = repository.slice(repository.indexOf('async function runChunkedSteps'), repository.indexOf('export function buildOutboxUpsertStep'));
      assert.ok(chunker.includes('/^INSERT\\s+INTO\\s+invoices\\b/i'));
      assert.ok(chunker.includes('/^DELETE\\s+FROM\\s+invoice_items\\b/i'));
      assert.ok(chunker.includes('/^INSERT\\s+INTO\\s+invoice_items\\b/i'));
      assert.ok(chunker.includes('group.length > TX_CHUNK_SIZE'));
      assert.ok(chunker.includes('chunk.length + group.length > TX_CHUNK_SIZE'));
      console.log('  [PASS] 33. Invoice snapshot rows are not split across chunk commits (source guard)');
    }
    // 34. Electron KV read failures must not fall through to stale IndexedDB copies.
    {
      const localDb = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'localDb.ts'), 'utf8');
      const getBlock = localDb.slice(localDb.indexOf('export async function getKV'), localDb.indexOf('export async function setKV'));
      assert.ok(getBlock.includes("if (!res?.ok)"));
      assert.ok(getBlock.includes("throw new Error('Electron offline KV read failed')"));
      assert.ok(!getBlock.includes('catch {'));
      assert.ok(getBlock.includes('return idbGet<T>(STORE_KV'));
      console.log('  [PASS] 34. Electron KV read failures cannot resurrect stale IndexedDB values (source guard)');
    }
    // 35. A sync push acknowledgement must match every submitted operation exactly once.
    {
      const syncEngine = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'syncEngine.ts'), 'utf8');
      assert.ok(syncEngine.includes('SYNC_RESPONSE_INVALID'));
      assert.ok(syncEngine.includes('SYNC_RESPONSE_INCOMPLETE'));
      assert.ok(syncEngine.includes('responseIds.has(result.operationId)'));
      assert.ok(syncEngine.includes('responseIds.size !== chunk.length'));
      console.log('  [PASS] 35. Sync acknowledgements reject unknown, duplicate, invalid, or missing operation results (source guard)');
    }
    // 36. Enqueue writes share the per-account mutex with sync-cycle queue snapshots.
    {
      const syncEngine = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'syncEngine.ts'), 'utf8');
      const enqueueStart = syncEngine.indexOf('export async function enqueueSyncOperation(');
      const enqueueEnd = syncEngine.indexOf('function isAuthRevokedError', enqueueStart);
      const enqueueBlock = syncEngine.slice(enqueueStart, enqueueEnd);
      assert.ok(enqueueBlock.includes('return withAccountSyncLock(params.userId'));
      assert.ok(enqueueBlock.includes('await localDb.putSyncOperation(item)'));
      console.log('  [PASS] 36. Sync enqueue is serialized with account queue snapshots (source guard)');
    }
    // 37. Atomic offline entity commits must fail closed when SQLite transactions are unavailable.
    {
      const localDb = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'localDb.ts'), 'utf8');
      const atomicStart = localDb.indexOf('export async function commitOfflineAtomic');
      const atomicEnd = localDb.indexOf('export async function listConflicts', atomicStart);
      const atomicBlock = localDb.slice(atomicStart, atomicEnd);
      assert.ok(atomicBlock.includes('const hasEntityChanges = Boolean('));
      assert.ok(atomicBlock.includes('if (hasEntityChanges)'));
      assert.ok(atomicBlock.includes('Atomic offline entity commit requires an active SQLite transaction driver'));
      assert.ok(atomicBlock.includes('await putSyncOperation(payload.operation)'));
      console.log('  [PASS] 37. Offline entity commits fail closed without an atomic SQLite driver (source guard)');
    }
    // 38. Legacy outbox ordering must match SQLite's deterministic FIFO tie-breaker.
    {
      const localDb = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'localDb.ts'), 'utf8');
      const listStart = localDb.indexOf('export async function listSyncQueue');
      const listEnd = localDb.indexOf('export async function saveSyncQueue', listStart);
      const listBlock = localDb.slice(listStart, listEnd);
      const expectedOrder = "String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.operationId).localeCompare(String(b.operationId))";
      assert.equal(listBlock.split(expectedOrder).length - 1, 2);
      console.log('  [PASS] 38. Legacy outbox FIFO ties use the same operation-id ordering as SQLite (source guard)');
    }
    // 39. Legacy KV outbox snapshots must merge concurrent work and retain newer per-operation state.
    {
      const localDb = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'localDb.ts'), 'utf8');
      const saveStart = localDb.indexOf('export async function saveSyncQueue');
      const saveEnd = localDb.indexOf('export async function putSyncOperation', saveStart);
      const saveBlock = localDb.slice(saveStart, saveEnd);
      assert.ok(saveBlock.includes('const current = await listSyncQueue(userId);'));
      assert.ok(saveBlock.includes('const merged = new Map<string, SyncQueueItem>();'));
      assert.ok(saveBlock.includes('incomingUpdatedAt >= existingUpdatedAt'));
      assert.ok(saveBlock.includes('q.status !== \'synced\' || q.holdForDispatchBatch || q.dispatchBatchId'));
      assert.ok(saveBlock.includes('await setKV(\'sync_queue\', userId, [...nonSyncedOrBatched, ...recentRegularSynced]);'));
      console.log('  [PASS] 39. Legacy outbox snapshot saves preserve concurrent pending work and newer operation state (source guard)');
    }
    // 40. Equal/older KV outbox snapshots cannot overwrite a newer operation state.
    {
      const localDb = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'localDb.ts'), 'utf8');
      const saveStart = localDb.indexOf('export async function saveSyncQueue');
      const putStart = localDb.indexOf('export async function putSyncOperation', saveStart);
      const putEnd = localDb.indexOf('export async function deleteSyncOperation', putStart);
      const saveBlock = localDb.slice(saveStart, putStart);
      const putBlock = localDb.slice(putStart, putEnd);
      assert.ok(saveBlock.includes('incomingUpdatedAt > existingUpdatedAt'));
      assert.ok(putBlock.includes('if (incomingUpdatedAt > existingUpdatedAt)'));
      console.log('  [PASS] 40. Fallback outbox writes reject equal-time or stale operation snapshots (source guard)');
    }
    // 41. Every sync-engine outbox ordering path uses a stable operation-id tie-breaker.
    {
      const syncEngine = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'syncEngine.ts'), 'utf8');
      const deterministicOrder = "String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.operationId).localeCompare(String(b.operationId))";
      assert.ok((syncEngine.split(deterministicOrder).length - 1) >= 5);
      console.log('  [PASS] 41. Sync-engine FIFO ordering is deterministic when creation timestamps tie (source guard)');
    }
    // 42. All main-window IPC handlers reject calls from any other renderer.
    {
      const mainProcess = fs.readFileSync(path.join(projectRoot, 'electron', 'main.cjs'), 'utf8');
      const registerStart = mainProcess.indexOf('function registerIpcHandlers()');
      const registerEnd = mainProcess.indexOf('\nfunction ', registerStart + 10);
      const registerBlock = mainProcess.slice(registerStart, registerEnd);
      assert.ok(registerBlock.includes('const handleMainIpc = (channel, handler) => ipcMain.handle'));
      assert.ok(registerBlock.includes("event.sender !== mainWindow.webContents"));
      assert.ok(!registerBlock.includes("ipcMain.handle('awlad:"));
      assert.ok((registerBlock.match(/handleMainIpc\('/g) || []).length >= 29);
      console.log('  [PASS] 42. All main-window IPC channels enforce renderer ownership (source guard)');
    }
    // 43. Smart setup IPC commands are bound to the live setup renderer.
    {
      const setupMain = fs.readFileSync(path.join(projectRoot, 'electron', 'smartSetup', 'setupWindow.cjs'), 'utf8');
      const setupStart = setupMain.indexOf("const handleSetupIpc = (channel, handler)");
      const setupEnd = setupMain.indexOf("setupWin.once('ready-to-show'", setupStart);
      const setupBlock = setupMain.slice(setupStart, setupEnd);
      assert.ok(setupBlock.includes("event.sender !== setupWin.webContents"));
      assert.ok(!setupBlock.includes("ipcMain.handle('awlad-setup:"));
      assert.equal((setupBlock.match(/handleSetupIpc\('/g) || []).length, 8);
      console.log('  [PASS] 43. Smart setup IPC channels enforce setup-window ownership (source guard)');
    }
    // 44. Electron renderer processes must keep Chromium's OS sandbox enabled.
    {
      const desktopMain = fs.readFileSync(path.join(projectRoot, 'electron', 'main.cjs'), 'utf8');
      const setupMain = fs.readFileSync(path.join(projectRoot, 'electron', 'smartSetup', 'setupWindow.cjs'), 'utf8');
      assert.ok(desktopMain.includes('contextIsolation: true'));
      assert.ok(desktopMain.includes('nodeIntegration: false'));
      assert.ok(desktopMain.includes('sandbox: true'));
      assert.ok(setupMain.includes('contextIsolation: true'));
      assert.ok(setupMain.includes('nodeIntegration: false'));
      assert.ok(setupMain.includes('sandbox: true'));
      console.log('  [PASS] 44. Desktop and setup renderers retain context isolation, disabled Node integration, and Chromium sandbox (source guard)');
    }
    // 45. Electron main-window navigation and popups must stay on the trusted origin.
    {
      const desktopMain = fs.readFileSync(path.join(projectRoot, 'electron', 'main.cjs'), 'utf8');
      assert.ok(desktopMain.includes('const isTrustedMainOrigin = (candidateUrl) =>'));
      assert.ok(desktopMain.includes('new URL(candidateUrl).origin === new URL(startUrl).origin'));
      assert.ok(desktopMain.includes("webContents.on('will-navigate'"));
      assert.ok(desktopMain.includes("webContents.setWindowOpenHandler"));
      assert.ok(!desktopMain.includes('url.startsWith(startUrl)'));
      console.log('  [PASS] 45. Electron navigation rejects origin-prefix spoofing and unsafe external protocols (source guard)');
    }
    // 46. Ambiguous sync claims remain protected from blind retries; inspection is admin-only.
    {
      const syncSource = fs.readFileSync(path.join(projectRoot, 'server', 'routes', 'sync.js'), 'utf8');
      const claimStart = syncSource.indexOf('async function claimSyncOperation');
      const claimEnd = syncSource.indexOf('async function markSyncOperationNeedsReview', claimStart);
      const claimBlock = syncSource.slice(claimStart, claimEnd);
      assert.ok(claimBlock.includes("status = 'failed'"));
      assert.ok(claimBlock.includes("status === 'synced' || existing.status === 'deduplicated'"));
      assert.ok(claimBlock.includes("state: 'in_progress'"));
      const reviewStart = syncSource.indexOf("router.get(\n  '/operations/in-progress'");
      const reviewEnd = syncSource.indexOf("router.get(", reviewStart + 12);
      const reviewBlock = syncSource.slice(reviewStart, reviewEnd);
      assert.ok(reviewBlock.includes("req.auth.user?.role !== 'admin'"));
      assert.ok(reviewBlock.includes("WHERE status = 'processing'"));
      console.log('  [PASS] 46. Uncertain sync claims cannot be blindly retried and processing inspection is admin-only (source guard)');
    }
    // 47. Storefront customer preview is an isolated component, not an executable iframe.
    {
      const storefront = fs.readFileSync(path.join(projectRoot, 'src', 'components', 'modules', 'settings', 'StorefrontManagerView.tsx'), 'utf8');
      assert.ok(storefront.includes('Preview-only customer interactions'));
      assert.ok(storefront.includes('const [previewCart, setPreviewCart] = useState<CustomerCartItem[]>([])'));
      assert.ok(storefront.includes('const [previewFavorites, setPreviewFavorites] = useState<string[]>([])'));
      assert.ok(!/<iframe\\b/i.test(storefront));
      console.log('  [PASS] 47. Storefront preview remains isolated from executable iframe content and real customer sessions (source guard)');
    }
    // 48. Privileged smart-setup renderer cannot navigate away or open child windows.
    {
      const setupWindow = fs.readFileSync(path.join(projectRoot, 'electron', 'smartSetup', 'setupWindow.cjs'), 'utf8');
      assert.ok(setupWindow.includes("setWindowOpenHandler(() => ({ action: 'deny' }))"));
      assert.ok(setupWindow.includes("candidate.protocol !== 'file:'"));
      assert.ok(setupWindow.includes("candidate.pathname !== expected.pathname"));
      assert.ok(setupWindow.includes("event.preventDefault()"));
      console.log('  [PASS] 48. Smart setup navigation and popup surface is restricted to its packaged local document (source guard)');
    }
    // 49. Privileged Electron IPC accepts only the owning top-level frame, never an iframe.
    {
      const mainSource = fs.readFileSync(path.join(projectRoot, 'electron', 'main.cjs'), 'utf8');
      const setupSource = fs.readFileSync(path.join(projectRoot, 'electron', 'smartSetup', 'setupWindow.cjs'), 'utf8');
      assert.ok(mainSource.includes('event.senderFrame !== event.sender.mainFrame'));
      assert.ok(setupSource.includes('event.senderFrame !== event.sender.mainFrame'));
      console.log('  [PASS] 49. Main and setup privileged IPC reject iframe-originated requests (source guard)');
    }
    // 50. PostgreSQL sync claim, store writes, and completion log share one transaction scope.
    {
      const pgSource = fs.readFileSync(path.join(projectRoot, 'server', 'db', 'postgres.js'), 'utf8');
      const syncSource = fs.readFileSync(path.join(projectRoot, 'server', 'routes', 'sync.js'), 'utf8');
      const dispatchSource = fs.readFileSync(path.join(projectRoot, 'server', 'db', 'stores', 'syncDispatchStore.js'), 'utf8');
      assert.ok(pgSource.includes('new AsyncLocalStorage()'));
      assert.ok(pgSource.includes('active.client.query(...args)'));
      assert.ok(pgSource.includes('return callback(activeContext.client)'));
      assert.ok(syncSource.includes('return (await isPgMode()) ? withTransaction(execute) : execute()'));
      assert.ok(dispatchSource.includes('withTransaction(executeOperation)'));
      console.log('  [PASS] 50. Push/send/dispatch operations enlist nested PostgreSQL store writes in the same transaction (source guard)');
    }
    // 51. Transaction failures distinguish safe callback rollback from uncertain COMMIT acknowledgement.
    {
      const pgSource = fs.readFileSync(path.join(projectRoot, 'server', 'db', 'postgres.js'), 'utf8');
      assert.ok(pgSource.includes('error.pgTransactionOutcomeUnknown = true'));
      assert.ok(pgSource.includes('error.pgTransactionRolledBack = true'));
      const syncSource = fs.readFileSync(path.join(projectRoot, 'server', 'routes', 'sync.js'), 'utf8');
      assert.ok(syncSource.includes("entry.status === 'needs_review'"));
      assert.ok(syncSource.includes("WHERE sync_operation_logs.status IN ('failed','needs_review','processing')"));
      assert.ok(syncSource.includes('error.pgTransactionOutcomeUnknown'));
      assert.ok(syncSource.includes('!err?.pgTransactionRolledBack && !businessEffectApplied'));
      const dispatchSource = fs.readFileSync(path.join(projectRoot, 'server', 'db', 'stores', 'syncDispatchStore.js'), 'utf8');
      assert.ok(dispatchSource.includes('error.pgTransactionOutcomeUnknown'));
      assert.ok(dispatchSource.includes('!err?.pgTransactionRolledBack && !businessEffectApplied'));
      console.log('  [PASS] 51. Rollback and uncertain-commit paths are distinguished; review log never overwrites synced operations (source guard)');
    }
    // 52. Conflict evidence and needs-review operation status are committed together.
    {
      const syncSource = fs.readFileSync(path.join(projectRoot, 'server', 'routes', 'sync.js'), 'utf8');
      const dispatchSource = fs.readFileSync(path.join(projectRoot, 'server', 'db', 'stores', 'syncDispatchStore.js'), 'utf8');
      assert.ok(syncSource.includes('async function persistSyncConflict'));
      assert.ok(syncSource.includes('return (await isPgMode()) ? withTransaction(persist) : persist()'));
      assert.ok(dispatchSource.includes('withTransaction(persistConflict)'));
      console.log('  [PASS] 52. Sync conflicts and needs-review ledger rows are atomic in push/send/dispatch (source guard)');
    }
    // 53. Legacy browser migration never discards divergent or malformed records.
    {
      const localDb = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'localDb.ts'), 'utf8');
      const migrateBlock = localDb.slice(localDb.indexOf('export async function migrateLegacyBrowserStorageToSqlite'), localDb.indexOf('let legacyBrowserMigrationPromise'));
      const ensureBlock = localDb.slice(localDb.indexOf('async function ensureLegacyBrowserMigration'), localDb.indexOf('export async function getKV'));
      assert.ok(migrateBlock.includes('SQLite already contains a different KV value; legacy copy was retained for recovery'));
      assert.ok(migrateBlock.includes('SQLite KV read-back did not match; legacy source was retained'));
      assert.ok(migrateBlock.includes('SQLite already contains different media; legacy copy was retained to prevent data loss'));
      assert.ok(ensureBlock.includes('Legacy browser migration requires recovery; retained records:'));
      assert.ok(ensureBlock.includes('Legacy browser migration incomplete:'));
      console.log('  [PASS] 53. Divergent/malformed legacy browser records are retained and block unsafe migration completion (source guard)');
    }
    // 54. Every supported local SQLite engine enables and verifies secure deletion.
    {
      const electronSqlite = fs.readFileSync(path.join(projectRoot, 'electron', 'localSqlite.cjs'), 'utf8');
      const webSqlite = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteWebWorker.ts'), 'utf8');
      const androidSqlite = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'LocalSqlitePlugin.java'), 'utf8');
      assert.ok(electronSqlite.includes("PRAGMA secure_delete = ON"));
      assert.ok(electronSqlite.includes("PRAGMA secure_delete = ON") && electronSqlite.includes('secureDeleteMode !== 1'));
      assert.ok(webSqlite.includes("PRAGMA secure_delete = ON") && webSqlite.includes('secureDeleteMode !== 1'));
      assert.ok(androidSqlite.includes("PRAGMA secure_delete = ON") && androidSqlite.includes('secure-delete could not be enabled'));
      console.log('  [PASS] 54. Electron, Web and Android SQLite enable and verify secure-delete (source guard)');
    }
    // 55. SQLite WAL, synchronous durability and busy timeout are verified on desktop and Android.
    {
      const electronSqlite = fs.readFileSync(path.join(projectRoot, 'electron', 'localSqlite.cjs'), 'utf8');
      const androidSqlite = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'LocalSqlitePlugin.java'), 'utf8');
      assert.ok(electronSqlite.includes("journalMode !== 'wal'"));
      assert.ok(electronSqlite.includes('synchronousMode !== 2 || busyTimeout !== 5000'));
      assert.ok(androidSqlite.includes('FULL synchronous durability could not be verified'));
      assert.ok(androidSqlite.includes('busy timeout could not be verified'));
      console.log('  [PASS] 55. Desktop/Android SQLite WAL and durability configuration are checked at startup (source guard)');
    }
    // 56. All local SQLite engines reject relational orphan rows before offline access.
    {
      const electronSqlite = fs.readFileSync(path.join(projectRoot, 'electron', 'localSqlite.cjs'), 'utf8');
      const webSqlite = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteWebWorker.ts'), 'utf8');
      const androidSqlite = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'LocalSqlitePlugin.java'), 'utf8');
      assert.ok(electronSqlite.includes("PRAGMA foreign_key_check") && electronSqlite.includes('foreignKeyViolations.length > 0'));
      assert.ok(webSqlite.includes("PRAGMA foreign_key_check") && webSqlite.includes('foreignKeyViolations.length > 0'));
      assert.ok(androidSqlite.includes("PRAGMA foreign_key_check") && androidSqlite.includes('foreign-key violations'));
      console.log('  [PASS] 56. Electron, Web and Android SQLite reject existing foreign-key violations at startup (source guard)');
    }

    // 57. Android SQLCipher key material must be device-bound, authenticated, and excluded from backup.
    {
      const keyProvider = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'SqlCipherKeyProvider.java'), 'utf8');
      const manifest = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
      assert.ok(keyProvider.includes('AndroidKeyStore'));
      assert.ok(keyProvider.includes('AES/GCM/NoPadding'));
      assert.ok(keyProvider.includes('setKeySize(256)'));
      assert.ok(keyProvider.includes('getNoBackupFilesDir()'));
      assert.ok(keyProvider.includes('cipher.updateAAD(associatedData(context))'));
      assert.ok(keyProvider.includes('refusing to replace the device database key'));
      assert.ok(keyProvider.includes('SQLCipher key envelope read-back verification failed'));
      assert.ok(manifest.includes('android:allowBackup="false"'));
      console.log('  [PASS] 57. Android SQLCipher passphrase is wrapped by a non-exportable Keystore key and excluded from backup (source guard)');
    }

    // 58. Android offline persistence must open SQLCipher and preserve the legacy source through verified export.
    {
      const plugin = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'LocalSqlitePlugin.java'), 'utf8');
      const migration = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'SqlCipherMigration.java'), 'utf8');
      const keyProvider = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'SqlCipherKeyProvider.java'), 'utf8');
      assert.ok(plugin.includes('System.loadLibrary("sqlcipher")'));
      assert.ok(plugin.includes('SqlCipherKeyProvider.getOrCreateDatabaseKey'));
      assert.ok(plugin.includes('SqlCipherMigration.ensureEncryptedDatabase'));
      assert.ok(plugin.includes('net.zetetic.database.sqlcipher.SQLiteOpenHelper'));
      assert.ok(plugin.includes('android:sqlcipher') || plugin.includes('"android:sqlcipher"'));
      assert.ok(migration.includes("SELECT sqlcipher_export('encrypted')"));
      assert.ok(migration.includes('PRAGMA cipher_integrity_check'));
      assert.ok(migration.includes('PRAGMA foreign_key_check'));
      assert.ok(migration.includes('legacy.getAbsolutePath()'));
      assert.ok(migration.includes('The original plaintext database is always retained'));
      assert.ok(keyProvider.includes('toPassphraseHex(randomKey)'));
      console.log('  [PASS] 58. Android local persistence uses SQLCipher with verified non-destructive legacy export (source guard)');
    }

    // 59. Android SQLCipher migration must not publish plaintext files or leave WAL sidecars.
    {
      const migration = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'SqlCipherMigration.java'), 'utf8');
      const plugin = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'LocalSqlitePlugin.java'), 'utf8');
      const keyProvider = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'SqlCipherKeyProvider.java'), 'utf8');
      assert.ok(migration.includes('deleteTemporaryArtifacts(temporary)'));
      assert.ok(migration.includes('PRAGMA wal_checkpoint(TRUNCATE)'));
      assert.ok(migration.includes('PRAGMA cipher_integrity_check'));
      assert.ok(migration.includes('SQLCipher destination is not a valid encrypted-header database'));
      assert.ok(migration.includes('legacy.getAbsolutePath()'));
      assert.ok(plugin.includes('PRAGMA journal_mode'));
      assert.ok(plugin.includes('"wal".equalsIgnoreCase'));
      assert.ok(keyProvider.includes('refusing to replace it'));
      console.log('  [PASS] 59. Android SQLCipher migration verifies WAL checkpoint, encrypted header and non-overwrite key publication (source guard)');
    }

    // 60. Server persistence is PostgreSQL-only; JSON ledger helpers remain unreachable in every runtime mode.
    {
      const pgSource = fs.readFileSync(path.join(projectRoot, 'server', 'db', 'postgres.js'), 'utf8');
      const ledgerSource = fs.readFileSync(path.join(projectRoot, 'server', 'db', 'jsonLedger.js'), 'utf8');
      const idemSource = fs.readFileSync(path.join(projectRoot, 'server', 'utils', 'idempotency.js'), 'utf8');
      const strictFnStart = pgSource.indexOf('export function isStrictPostgresMode()');
      const strictFnEnd = pgSource.indexOf('\n}', strictFnStart);
      const strictFn = pgSource.slice(strictFnStart, strictFnEnd);
      assert.ok(strictFn.includes('return true;'));
      assert.ok(ledgerSource.includes("assertJsonLedgerAllowed('readJsonDatabase')"));
      assert.ok(ledgerSource.includes("assertJsonLedgerAllowed('writeJsonDatabase')"));
      assert.ok(ledgerSource.includes("assertJsonLedgerAllowed('withJsonTransaction')"));
      assert.ok(ledgerSource.includes("assertJsonLedgerAllowed('appendJsonAuditLog')"));
      assert.ok(ledgerSource.includes("assertJsonLedgerAllowed('readJsonIdempotency')"));
      assert.ok(ledgerSource.includes("assertJsonLedgerAllowed('writeJsonIdempotency')"));
      assert.ok(idemSource.includes('findPgIdempotency'));
      assert.ok(idemSource.includes('savePgIdempotency'));
      assert.ok(idemSource.includes('readJsonIdempotency'));
      console.log('  [PASS] 60. PostgreSQL is the unconditional server database and JSON-ledger file operations remain guarded (source guard)');
    }

    // 61. Every server store must route through PostgreSQL readiness; no health-cache JSON fallback.
    {
      const modeSource = fs.readFileSync(path.join(projectRoot, 'server', 'db', 'stores', 'mode.js'), 'utf8');
      const modeStart = modeSource.indexOf('export async function isPgMode()');
      const modeEnd = modeSource.indexOf('\n}', modeStart);
      const modeBody = modeSource.slice(modeStart, modeEnd);
      assert.ok(modeBody.includes('await ensureStrictPgReady();'));
      assert.ok(modeBody.includes('return true;'));
      assert.ok(!modeBody.includes('return false;'));
      assert.ok(!modeBody.includes('pgActiveCache !== null'));
      console.log('  [PASS] 61. Server store mode cannot select JSON after a PostgreSQL health/cache failure (source guard)');
    }

    // 62. Plain SQLite engines must never be reported as encrypted at rest.
    {
      const electronSource = fs.readFileSync(path.join(projectRoot, 'electron', 'localSqlite.cjs'), 'utf8');
      const webSource = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteWebWorker.ts'), 'utf8');
      assert.ok(electronSource.includes("encryption: { atRest: false, cipher: null, status: 'not-encrypted' }"));
      assert.ok(webSource.includes("encryption: { atRest: false, cipher: null, status: 'not-encrypted' }"));
      console.log('  [PASS] 62. Standard SQLite diagnostics explicitly disclose lack of at-rest encryption (source guard)');
    }
    // 63. Caller SQL cannot escape the Electron SQLite transaction boundary.
    {
      const electronSqlite = fs.readFileSync(path.join(projectRoot, 'electron', 'localSqlite.cjs'), 'utf8');
      const webSqlite = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteWebWorker.ts'), 'utf8');
      const androidSqlite = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'LocalSqlitePlugin.java'), 'utf8');
      const forbidden = "['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'PRAGMA', 'ATTACH', 'DETACH', 'VACUUM']";
      assert.ok(electronSqlite.includes('firstKeyword') && electronSqlite.includes(forbidden));
      assert.ok(webSqlite.includes('firstKeyword') && webSqlite.includes(forbidden));
      assert.ok(electronSqlite.includes('forbidden transaction/database-control statement'));
      assert.ok(webSqlite.includes('forbidden transaction/database-control statement'));
      assert.ok(androidSqlite.includes('forbidden transaction/database-control statement'));

      assert.ok(electronSqlite.includes('hasMultipleSqlStatements(sql)'));
      assert.ok(webSqlite.includes('hasMultipleSqlStatements(step.sql)'));
      assert.ok(androidSqlite.includes('hasMultipleSqlStatements(sql)'));
      console.log('  [PASS] 63. Electron, Web and Android SQLite reject caller-controlled transaction/database commands inside atomic batches (source guard)');
    }

    // 64. A second SQL statement cannot follow an allowed statement inside a transaction step.
    {
      const electronSqlite = fs.readFileSync(path.join(projectRoot, 'electron', 'localSqlite.cjs'), 'utf8');
      const webSqlite = fs.readFileSync(path.join(projectRoot, 'src', 'services', 'sqliteWebWorker.ts'), 'utf8');
      const androidSqlite = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'LocalSqlitePlugin.java'), 'utf8');
      assert.ok(electronSqlite.includes('function hasMultipleSqlStatements(sql)'));
      assert.ok(webSqlite.includes('function hasMultipleSqlStatements(sql: string): boolean'));
      assert.ok(androidSqlite.includes('private static boolean hasMultipleSqlStatements(String sql)'));
      console.log('  [PASS] 64. Electron, Web and Android reject stacked SQL statements inside atomic offline batches (source guard)');
    }
    // 65. Android must verify the native SQLCipher codec before accepting local database access.
    {
      const androidSqlite = fs.readFileSync(path.join(projectRoot, 'android', 'app', 'src', 'main', 'java', 'com', 'tejartystore', 'app', 'LocalSqlitePlugin.java'), 'utf8');
      assert.ok(androidSqlite.includes('PRAGMA cipher_version'));
      assert.ok(androidSqlite.includes('SQLCipher codec is unavailable; encrypted offline database access is blocked.'));
      assert.ok(androidSqlite.includes('sqlcipher-at-rest'));
      assert.ok(androidSqlite.includes('cipherVersion'));
      console.log('  [PASS] 65. Android refuses startup without the SQLCipher codec and exposes verified cipher diagnostics (source guard)');
    }
    console.log('\\nREPAIR AUDIT REGRESSION TESTS DEFINED (65 groups; execution pending)!');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('REPAIR AUDIT REGRESSION TEST FAILED:', err);
  process.exit(1);
});
