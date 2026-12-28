#!/usr/bin/env node
import path from 'node:path';
import { getPool, getPostgresConfig, initializeSchema } from '../server/db/postgres.js';
import {
  createPostgreSqlBackup,
  verifyPostgreSqlBackupFile,
  restorePostgreSqlBackup,
} from '../server/db/pgBackup.js';

const SUPPORTED_COMMANDS = new Set(['backup', 'verify', 'restore']);
const SUPPORTED_MODES = new Set(['clean_restore', 'preserve_upsert']);

function parseArgs(argv) {
  const cmd = argv[2] || 'backup';
  const args = { cmd, dir: '', file: '', mode: 'clean_restore', strict: true, allowCleanRestore: false, confirmDatabase: '' };
  for (let i = 3; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--dir') {
      if (!argv[i + 1]) throw new Error('--dir requires a directory path.');
      args.dir = argv[++i];
    } else if (token === '--file') {
      if (!argv[i + 1]) throw new Error('--file requires a backup JSON file path.');
      args.file = argv[++i];
    } else if (token === '--mode') {
      if (!argv[i + 1]) throw new Error('--mode requires clean_restore or preserve_upsert.');
      args.mode = argv[++i];
    } else if (token === '--allow-clean-restore') {
      args.allowCleanRestore = true;
    } else if (token === '--confirm-database') {
      if (!argv[i + 1]) throw new Error('--confirm-database requires the exact target database name.');
      args.confirmDatabase = argv[++i];
    } else if (token === '--allow-partial') {
      args.strict = false;
    } else {
      throw new Error(`Unknown flag "${token}". Supported flags: --dir, --file, --mode, --allow-partial, --allow-clean-restore, --confirm-database`);
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);

  if (!SUPPORTED_COMMANDS.has(args.cmd)) {
    throw new Error(`Unknown command "${args.cmd}". Supported commands: backup, verify, restore`);
  }

  if (args.cmd === 'restore' && !SUPPORTED_MODES.has(args.mode)) {
    throw new Error(
      `Invalid --mode "${args.mode}". Refusing to default to clean_restore. Allowed values: clean_restore, preserve_upsert`
    );
  }

  if (args.cmd === 'verify') {
    const res = verifyPostgreSqlBackupFile(args.file);
    console.log(
      JSON.stringify(
        {
          ok: true,
          backupId: res.backupId,
          tableCount: res.tableCount,
          totalRows: res.totalRows,
          sha256: res.sha256,
        },
        null,
        2
      )
    );
    return;
  }

  if (args.cmd === 'restore' && !args.file) {
    throw new Error('--file <backup.json> is required for restore.');
  }

  if (args.cmd === 'restore' && args.mode === 'clean_restore' && !args.allowCleanRestore) {
    throw new Error('تم رفض الاستعادة المدمرة افتراضيًا. أضف --allow-clean-restore مع --confirm-database واسم قاعدة الهدف حرفيًا بعد أخذ نسخة احتياطية مستقلة.');
  }

  if (args.cmd === 'restore' && args.mode === 'clean_restore' && !args.confirmDatabase) {
    throw new Error('تم رفض الاستعادة: يجب تمرير --confirm-database مع اسم قاعدة PostgreSQL الهدف حرفيًا.');
  }

  const pool = getPool();
  if (!pool) {
    throw new Error(
      'PostgreSQL connection pool could not be initialized. Check PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD.'
    );
  }
  const pgConfig = getPostgresConfig();

  if (args.cmd === 'restore' && args.mode === 'clean_restore') {
    if (!args.allowCleanRestore) {
      throw new Error('تم رفض الاستعادة المدمرة افتراضيًا. أضف --allow-clean-restore مع --confirm-database واسم قاعدة الهدف حرفيًا بعد أخذ نسخة احتياطية مستقلة.');
    }
    const expectedDatabase = String(pgConfig?.database || '').trim();
    if (!expectedDatabase || args.confirmDatabase !== expectedDatabase) {
      throw new Error('تم رفض الاستعادة: يجب أن يطابق --confirm-database اسم قاعدة PostgreSQL الهدف حرفيًا.');
    }
  }

  try {
    if (args.cmd === 'backup') {
      const outputDir = path.resolve(args.dir || path.join(process.cwd(), 'backups', 'postgres'));
      const res = await createPostgreSqlBackup({
        pool,
        outputDir,
        pgConfig,
        preferPgDump: true,
        reason: 'cli_backup',
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    if (args.cmd === 'restore') {
      if (args.mode === 'clean_restore') {
        const actualRes = await pool.query('SELECT current_database() AS database_name');
        const actualDatabase = String(actualRes.rows?.[0]?.database_name || '').trim();
        const expectedDatabase = String(pgConfig?.database || '').trim();
        if (!actualDatabase || actualDatabase !== expectedDatabase || actualDatabase !== args.confirmDatabase) {
          throw new Error('تم رفض الاستعادة: اتصال PostgreSQL الفعلي لا يطابق قاعدة البيانات المؤكدة قبل تهيئة المخطط.');
        }
      }
      await initializeSchema(pool);
      const res = await restorePostgreSqlBackup({
        pool,
        backupPath: path.resolve(args.file),
        mode: args.mode,
        strict: args.strict,
        allowCleanRestore: args.allowCleanRestore,
        confirmDatabase: args.confirmDatabase,
        targetDatabaseName: pgConfig?.database || '',
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }
  } finally {
    await pool.end().catch((err) => {
      console.error('[pg-backup-restore pool.end warning]:', err?.message || err);
    });
  }
}

main().catch((err) => {
  console.error('[pg-backup-restore error]:', err?.message || err);
  process.exit(1);
});
