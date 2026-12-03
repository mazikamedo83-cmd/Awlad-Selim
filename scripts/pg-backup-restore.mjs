#!/usr/bin/env node
import path from 'node:path';
import { getPool, getPostgresConfig, initializeSchema } from '../server/db/postgres.js';
import {
  createPostgreSqlBackup,
  verifyPostgreSqlBackupFile,
  restorePostgreSqlBackup,
} from '../server/db/pgBackup.js';

function parseArgs(argv) {
  const args = { cmd: argv[2] || 'backup', dir: '', file: '', mode: 'clean_restore' };
  for (let i = 3; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--dir' && argv[i + 1]) args.dir = argv[++i];
    else if (token === '--file' && argv[i + 1]) args.file = argv[++i];
    else if (token === '--mode' && argv[i + 1]) args.mode = argv[++i];
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.cmd === 'verify') {
    const res = verifyPostgreSqlBackupFile(args.file);
    console.log(JSON.stringify({ ok: true, backupId: res.backupId, tableCount: res.tableCount, totalRows: res.totalRows, sha256: res.sha256 }, null, 2));
    return;
  }

  const pool = getPool();
  if (!pool) {
    throw new Error('PostgreSQL connection pool could not be initialized. Check PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD.');
  }
  const pgConfig = getPostgresConfig();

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
      if (!args.file) throw new Error('--file <backup.json> is required for restore.');
      await initializeSchema(pool);
      const res = await restorePostgreSqlBackup({
        pool,
        backupPath: path.resolve(args.file),
        mode: args.mode === 'preserve_upsert' ? 'preserve_upsert' : 'clean_restore',
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    throw new Error(`Unknown command "${args.cmd}". Supported commands: backup, verify, restore`);
  } finally {
    await pool.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error('[pg-backup-restore error]:', err?.message || err);
  process.exit(1);
});
