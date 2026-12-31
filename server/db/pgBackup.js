import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const BACKUP_FORMAT = 'tejarty-store-pg-snapshot-v1';
const ACCEPTED_BACKUP_FORMATS = new Set([BACKUP_FORMAT, 'awlad-selim-pg-snapshot-v1']);

function quoteIdent(ident) {
  return `"${String(ident || '').replace(/"/g, '""')}"`;
}

function resolvePgCliPassword(pgConfig) {
  if (typeof pgConfig?.password === 'string' && pgConfig.password.length > 0) {
    return pgConfig.password;
  }
  const rawConnectionString = String(pgConfig?.connectionString || '').trim();
  if (rawConnectionString) {
    try {
      const parsed = new URL(rawConnectionString);
      if (parsed.password) return decodeURIComponent(parsed.password);
    } catch {
      // Fall through to environment credentials; never log the connection string.
    }
  }
  return String(process.env.PGPASSWORD || process.env.DB_PASSWORD || '');
}

function resolvePgCliSslMode(pgConfig) {
  // Keep pg_dump at least as strict as the node-postgres TLS client.
  return pgConfig?.ssl ? 'verify-full' : 'disable';
}

function findPgBinary(binaryName) {
  const candidates = [];
  if (process.platform === 'win32') {
    const exeName = binaryName.endsWith('.exe') ? binaryName : `${binaryName}.exe`;
    for (const envBin of [process.env.TEJARTY_PG_BIN, process.env.AWLAD_PG_BIN, process.env.PGBIN]) {
      if (envBin) candidates.push(path.join(envBin, exeName));
    }
    const pf64 = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    for (const major of [18, 17, 16, 15, 14, 13, 12]) {
      candidates.push(path.join(pf64, 'PostgreSQL', String(major), 'bin', exeName));
      candidates.push(path.join(pf86, 'PostgreSQL', String(major), 'bin', exeName));
      candidates.push(`C:\\PostgreSQL\\${major}\\bin\\${exeName}`);
      candidates.push(`D:\\PostgreSQL\\${major}\\bin\\${exeName}`);
      candidates.push(`D:\\Program Files\\PostgreSQL\\${major}\\bin\\${exeName}`);
    }
    candidates.push(exeName);
  } else {
    candidates.push(binaryName);
  }

  for (const cand of candidates) {
    if (cand.includes(path.sep) || cand.includes('\\') || cand.includes('/')) {
      if (fs.existsSync(cand)) return cand;
    } else {
      const check = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cand], {
        encoding: 'utf8',
        windowsHide: true,
      });
      if (check.status === 0 && String(check.stdout || '').trim()) {
        return String(check.stdout).trim().split(/\r?\n/)[0].trim();
      }
    }
  }
  return null;
}

export async function inspectPgTableSnapshotOrder(pool, schema = 'public') {
  const tablesRes = await pool.query(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = $1 AND table_type = 'BASE TABLE'
     ORDER BY table_name ASC`,
    [schema]
  );
  const allTables = (tablesRes.rows || []).map((r) => String(r.table_name)).filter(Boolean);
  const tableSet = new Set(allTables);

  // Query foreign key edges so parent tables are backed up & restored before child tables
  const deps = new Map();
  for (const t of allTables) deps.set(t, new Set());

  try {
    const fkRes = await pool.query(
      `SELECT
         tc.table_name AS child_table,
         ccu.table_name AS parent_table
       FROM information_schema.table_constraints AS tc
       JOIN information_schema.key_column_usage AS kcu
         ON tc.constraint_name = kcu.constraint_name
        AND tc.table_schema = kcu.table_schema
       JOIN information_schema.constraint_column_usage AS ccu
         ON ccu.constraint_name = tc.constraint_name
        AND ccu.table_schema = tc.table_schema
       WHERE tc.constraint_type = 'FOREIGN KEY'
         AND tc.table_schema = $1`,
      [schema]
    );
    for (const row of fkRes.rows || []) {
      const child = String(row.child_table || '');
      const parent = String(row.parent_table || '');
      if (child && parent && child !== parent && tableSet.has(child) && tableSet.has(parent)) {
        deps.get(child).add(parent);
      }
    }
  } catch {
    // Fallback gracefully if pg-mem or restricted catalog lacks constraint_column_usage
  }

  const ordered = [];
  const visiting = new Set();
  const visited = new Set();

  function visit(tbl) {
    if (visited.has(tbl)) return;
    if (visiting.has(tbl)) return; // Break any cyclic FK safely
    visiting.add(tbl);
    const parents = Array.from(deps.get(tbl) || []).sort();
    for (const p of parents) visit(p);
    visiting.delete(tbl);
    visited.add(tbl);
    ordered.push(tbl);
  }

  for (const t of allTables) visit(t);

  let sequences = [];
  try {
    const seqRes = await pool.query(
      `SELECT sequence_name
       FROM information_schema.sequences
       WHERE sequence_schema = $1
       ORDER BY sequence_name ASC`,
      [schema]
    );
    sequences = (seqRes.rows || []).map((r) => String(r.sequence_name)).filter(Boolean);
  } catch {
    sequences = [];
  }

  return { tableOrder: ordered, sequences };
}

function computePayloadSha256(payloadObj) {
  return crypto.createHash('sha256').update(JSON.stringify(payloadObj), 'utf8').digest('hex');
}

function serializeCellValue(val) {
  if (val === undefined) return null;
  if (val instanceof Date) return val.toISOString();
  if (Buffer.isBuffer(val)) return { __tejarty_type: 'bytea_b64', value: val.toString('base64') };
  if (typeof val === 'bigint') return val.toString();
  return val;
}

function deserializeCellValue(val) {
  if (
    val &&
    typeof val === 'object' &&
    !Array.isArray(val) &&
    (val.__tejarty_type === 'bytea_b64' || val.__awlad_type === 'bytea_b64')
  ) {
    return Buffer.from(String(val.value || ''), 'base64');
  }
  return val;
}

/** @param {{ pool?: any; outputDir?: string; pgConfig?: any; preferPgDump?: boolean; reason?: string; schema?: string }} [options] */
export async function createPostgreSqlBackup({
  pool = null,
  outputDir = '',
  pgConfig = null,
  preferPgDump = false,
  reason = 'manual',
  schema = 'public',
} = {}) {
  if (!pool) throw new Error('PostgreSQL pool is required to create backup.');
  if (!outputDir) throw new Error('Backup output directory is required.');

  // Newly created backup directories should not be readable by other local users on POSIX.
  fs.mkdirSync(outputDir, { recursive: true, mode: 0o700 });
  // mkdir mode is ignored when the directory already exists; tighten it too.
  try { fs.chmodSync(outputDir, 0o700); } catch { /* Best-effort on filesystems without POSIX modes. */ }
  // Keep every table read on one REPEATABLE READ snapshot.
  const backupClient = typeof pool.connect === 'function' ? await pool.connect() : pool;
  const ownsBackupClient = backupClient !== pool;
  let snapshotTransactionStarted = false;
  try {
    if (ownsBackupClient) {
      try {
        await backupClient.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      } catch (beginError) {
        const message = String(beginError?.message || beginError || '');
        const unsupportedByAdapter =
          beginError?.code === '42601' ||
          /💔|not supported|syntax error|unexpected token/i.test(message);
        if (!unsupportedByAdapter) throw beginError;
        // Lightweight SQL adapters (for example pg-mem) may not parse
        // transaction modes. Keep their backup path transactional; real
        // PostgreSQL always uses the stronger repeatable-read mode above.
        await backupClient.query('BEGIN');
      }
      snapshotTransactionStarted = true;
    }
  const { tableOrder, sequences } = await inspectPgTableSnapshotOrder(backupClient, schema);

  const tables = {};
  const tableCounts = {};
  const tableColumns = {};
  const tablePrimaryKeys = {};
  let totalRows = 0;

  for (const tbl of tableOrder) {
    let columns = [];
    try {
      const colRes = await backupClient.query(
        `SELECT column_name, data_type, udt_name
         FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = $2
         ORDER BY ordinal_position ASC`,
        [schema, tbl]
      );
      columns = (colRes.rows || []).map((c) => ({
        name: String(c.column_name),
        dataType: String(c.data_type || ''),
        udtName: String(c.udt_name || ''),
      }));
    } catch {
      columns = [];
    }

    let pkColumns = [];
    try {
      const pkRes = await backupClient.query(
        `SELECT kcu.column_name
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON tc.constraint_name = kcu.constraint_name
          AND tc.table_schema = kcu.table_schema
         WHERE tc.constraint_type = 'PRIMARY KEY'
           AND tc.table_schema = $1
           AND tc.table_name = $2
         ORDER BY kcu.ordinal_position ASC`,
        [schema, tbl]
      );
      pkColumns = (pkRes.rows || []).map((r) => String(r.column_name));
    } catch {
      pkColumns = [];
    }

    const rowRes = await backupClient.query(`SELECT * FROM ${quoteIdent(schema)}.${quoteIdent(tbl)}`);
    const rawRows = rowRes.rows || [];
    if (columns.length === 0 && rawRows.length > 0) {
      columns = Object.keys(rawRows[0]).map((name) => ({ name, dataType: '', udtName: '' }));
    }

    const serializedRows = rawRows.map((row) => {
      const clean = {};
      for (const [k, v] of Object.entries(row)) {
        clean[k] = serializeCellValue(v);
      }
      return clean;
    });

    tables[tbl] = serializedRows;
    tableCounts[tbl] = serializedRows.length;
    tableColumns[tbl] = columns;
    tablePrimaryKeys[tbl] = pkColumns;
    totalRows += serializedRows.length;
  }

  const sequenceValues = {};
  for (const seq of sequences) {
    try {
      const seqRes = await backupClient.query(
        `SELECT last_value, is_called FROM ${quoteIdent(schema)}.${quoteIdent(seq)}`
      );
      if (seqRes.rows?.[0]) {
        sequenceValues[seq] = {
          lastValue: Number(seqRes.rows[0].last_value || 1),
          isCalled: seqRes.rows[0].is_called !== false,
        };
      }
    } catch {
      try {
        const nextCheck = await backupClient.query(`SELECT last_value FROM ${quoteIdent(schema)}.${quoteIdent(seq)}`);
        if (nextCheck.rows?.[0]) {
          sequenceValues[seq] = {
            lastValue: Number(nextCheck.rows[0].last_value || 1),
            isCalled: true,
          };
        }
      } catch {
        // Some test adapters don't expose sequence relation select; ignore non-fatally
      }
    }
  }

  if (snapshotTransactionStarted) {
    await backupClient.query('COMMIT');
    snapshotTransactionStarted = false;
  }

  const backupId = crypto.randomBytes(6).toString('hex');
  const createdAt = new Date().toISOString();
  const stamp = createdAt.replace(/[:.]/g, '-');
  const snapshotFilename = `tejarty-pg-backup-${stamp}-${backupId}.json`;
  const snapshotPath = path.join(outputDir, snapshotFilename);

  let pgDumpFile = null;
  let pgDumpError = null;
  if (preferPgDump && pgConfig?.host && pgConfig?.database && pgConfig?.user) {
    const pgDumpBin = findPgBinary('pg_dump');
    if (pgDumpBin) {
      const dumpFilename = `tejarty-pg-dump-${stamp}-${backupId}.dump`;
      const dumpPath = path.join(outputDir, dumpFilename);
      // Pre-create the dump with owner-only permissions; pg_dump truncates this file
      // while preserving its mode instead of creating a broadly readable file.
      let dumpFd = null;
      try {
        dumpFd = fs.openSync(dumpPath, 'wx', 0o600);
        fs.closeSync(dumpFd);
        dumpFd = null;
      } catch (fileError) {
        if (dumpFd !== null) fs.closeSync(dumpFd);
        throw fileError;
      }
      const dumpArgs = [
        '-h',
        String(pgConfig.host),
        '-p',
        String(pgConfig.port || 5432),
        '-U',
        String(pgConfig.user),
        '-d',
        String(pgConfig.database),
        '-Fc',
        '-f',
        dumpPath,
      ];
      const dumpRes = spawnSync(pgDumpBin, dumpArgs, {
        env: {
          ...process.env,
          PGPASSWORD: resolvePgCliPassword(pgConfig),
          PGSSLMODE: resolvePgCliSslMode(pgConfig),
        },
        encoding: 'utf8',
        windowsHide: true,
        timeout: 120000,
      });
      if (dumpRes.status === 0 && fs.existsSync(dumpPath)) {
        try { fs.chmodSync(dumpPath, 0o600); } catch { /* Best-effort on filesystems without POSIX modes. */ }
        pgDumpFile = dumpFilename;
      } else {
        // Do not leave a partial dump behind after a failed pg_dump invocation.
        try { fs.rmSync(dumpPath, { force: true }); } catch { /* Preserve the original pg_dump error. */ }
        const rawErr = String(dumpRes.stderr || dumpRes.error?.message || '').trim();
        pgDumpError = `pg_dump failed (status=${dumpRes.status ?? 'null'})${rawErr ? `: ${rawErr.slice(0, 300)}` : ''}`;
      }
    }
  }

  const payload = {
    schema,
    tableOrder,
    tableColumns,
    tablePrimaryKeys,
    tables,
    sequenceValues,
  };
  const sha256 = computePayloadSha256(payload);

  const envelope = {
    format: BACKUP_FORMAT,
    backupId,
    reason,
    createdAt,
    tableCount: tableOrder.length,
    totalRows,
    tableCounts,
    pgDumpFile,
    pgDumpError,
    sha256,
    payload,
  };

  // Backups contain credentials hashes, customer records, and financial data.
  // Use a unique exclusive temp file and restrictive POSIX permissions.
  const tempPath = `${snapshotPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(envelope, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    });
    try { fs.chmodSync(tempPath, 0o600); } catch { /* Best-effort on filesystems without POSIX modes. */ }
    fs.renameSync(tempPath, snapshotPath);
    try { fs.chmodSync(snapshotPath, 0o600); } catch { /* Best-effort on filesystems without POSIX modes. */ }
  } catch (snapshotWriteError) {
    // A failed snapshot must not leave sensitive temporary JSON or an orphaned pg_dump.
    try { fs.rmSync(tempPath, { force: true }); } catch { /* Preserve the original write error. */ }
    if (pgDumpFile) {
      try { fs.rmSync(path.join(outputDir, pgDumpFile), { force: true }); } catch { /* Preserve the original write error. */ }
    }
    throw snapshotWriteError;
  }

  return {
    ok: true,
    backupId,
    snapshotPath,
    pgDumpPath: pgDumpFile ? path.join(outputDir, pgDumpFile) : null,
    pgDumpError,
    createdAt,
    tableCount: tableOrder.length,
    totalRows,
    tableCounts,
    sha256,
  };
  } finally {
    if (snapshotTransactionStarted) {
      await backupClient.query('ROLLBACK').catch(() => {});
    }
    if (ownsBackupClient) backupClient.release();
  }
}
export function verifyPostgreSqlBackupFile(backupPath) {
  if (!backupPath || !fs.existsSync(backupPath)) {
    throw new Error(`ملف النسخة الاحتياطية غير موجود: ${backupPath || '(empty)'}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
  } catch (err) {
    throw new Error(`تعذر قراءة ملف النسخة الاحتياطية JSON: ${err?.message || err}`);
  }

  if (!ACCEPTED_BACKUP_FORMATS.has(parsed?.format) || !parsed?.payload || !Array.isArray(parsed?.payload?.tableOrder)) {
    throw new Error('صيغة ملف النسخة الاحتياطية لـ PostgreSQL غير صالحة.');
  }

  const computedSha = computePayloadSha256(parsed.payload);
  if (computedSha !== parsed.sha256) {
    throw new Error('فشل التحقق من سلامة النسخة الاحتياطية (عدم تطابق توقيع SHA-256).');
  }

  const actualTableCount = parsed.payload.tableOrder.length;
  if (parsed.tableCount !== undefined && Number(parsed.tableCount) !== actualTableCount) {
    throw new Error(
      `فشل التحقق من سلامة النسخة الاحتياطية (عدم تطابق عدد الجداول: المعلن ${parsed.tableCount} مقابل الفعلي ${actualTableCount}).`
    );
  }

  let actualTotalRows = 0;
  for (const tbl of parsed.payload.tableOrder) {
    const tblRows = parsed.payload.tables?.[tbl];
    if (tblRows !== undefined && !Array.isArray(tblRows)) {
      throw new Error(`صيغة صفوف الجدول "${tbl}" غير صالحة داخل النسخة الاحتياطية.`);
    }
    actualTotalRows += Array.isArray(tblRows) ? tblRows.length : 0;
  }
  if (parsed.totalRows !== undefined && Number(parsed.totalRows) !== actualTotalRows) {
    throw new Error(
      `فشل التحقق من سلامة النسخة الاحتياطية (عدم تطابق إجمالي السجلات: المعلن ${parsed.totalRows} مقابل الفعلي ${actualTotalRows}).`
    );
  }

  return {
    ok: true,
    envelope: parsed,
    backupId: parsed.backupId,
    tableCount: actualTableCount,
    totalRows: actualTotalRows,
    sha256: computedSha,
  };
}

/** @param {{ pool?: any; backupPath?: string; schema?: string; mode?: string; strict?: boolean; allowCleanRestore?: boolean; confirmDatabase?: string; targetDatabaseName?: string }} [options] */
export async function restorePostgreSqlBackup({
  pool = null,
  backupPath = '',
  schema = 'public',
  mode = 'clean_restore',
  strict = false,
  allowCleanRestore = false,
  confirmDatabase = '',
  targetDatabaseName = '',
} = {}) {
  if (!pool) throw new Error('PostgreSQL pool is required for restore.');
  if (mode !== 'clean_restore' && mode !== 'preserve_upsert') {
    throw new Error(`وضع الاستعادة غير صالح: "${mode}". القيم المسموحة: clean_restore, preserve_upsert`);
  }
  if (mode === 'clean_restore') {
    const expectedDatabase = String(targetDatabaseName || '').trim();
    if (!allowCleanRestore) {
      throw new Error('تم رفض الاستعادة المدمرة افتراضيًا. يلزم تصريح صريح وتأكيد اسم قاعدة الهدف.');
    }
    if (!expectedDatabase || confirmDatabase !== expectedDatabase) {
      throw new Error('تم رفض الاستعادة: يجب أن يطابق تأكيد اسم قاعدة البيانات الهدف حرفيًا.');
    }
  }
  if (mode === 'clean_restore') {
    const actualRes = await pool.query('SELECT current_database() AS database_name');
    const actualDatabase = String(actualRes.rows?.[0]?.database_name || '').trim();
    const expectedDatabase = String(targetDatabaseName || '').trim();
    if (!actualDatabase || actualDatabase !== expectedDatabase) {
      throw new Error('تم رفض الاستعادة: اتصال PostgreSQL الفعلي لا يطابق قاعدة البيانات المؤكدة.');
    }
  }
  const verified = verifyPostgreSqlBackupFile(backupPath);
  const { payload } = verified.envelope;
  const targetSchema = payload.schema || schema || 'public';
  const payloadOrder = Array.isArray(payload.tableOrder) ? payload.tableOrder : [];

  const existingRes = await pool.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = $1`,
    [targetSchema]
  );
  const existingSet = new Set((existingRes.rows || []).map((r) => String(r.table_name)));

  if (strict) {
    const missingTablesWithRows = [];
    for (const tbl of payloadOrder) {
      const rows = Array.isArray(payload.tables?.[tbl]) ? payload.tables[tbl] : [];
      if (rows.length > 0 && !existingSet.has(tbl)) {
        missingTablesWithRows.push(`${tbl} (${rows.length} rows)`);
      }
    }
    if (missingTablesWithRows.length > 0) {
      throw new Error(
        `تم إيقاف الاستعادة الصارمة: الجداول التالية تحتوي بيانات في النسخة الاحتياطية لكنها غير موجودة على الهدف: ${missingTablesWithRows.join(', ')}`
      );
    }
  }

  const { tableOrder: targetFkOrder } = await inspectPgTableSnapshotOrder(pool, targetSchema);
  const targetOrderSet = new Set(targetFkOrder);
  const tableOrder = [...targetFkOrder, ...payloadOrder.filter((t) => !targetOrderSet.has(t))];

  const client = await pool.connect();
  let restoredRows = 0;
  let restoredTables = 0;

  try {
    await client.query('BEGIN');

    if (mode === 'clean_restore') {
      // Clear tables in reverse dependency order so FKs remain satisfied without dropping tables
      for (let i = tableOrder.length - 1; i >= 0; i -= 1) {
        const tbl = tableOrder[i];
        if (!existingSet.has(tbl)) continue;
        await client.query(`DELETE FROM ${quoteIdent(targetSchema)}.${quoteIdent(tbl)}`);
      }
    }

    // Detect nullable foreign-key columns whose referenced parent appears at >= child index
    // (cyclic or self-referential FKs such as employees.user_id <-> users.employee_id)
    // so Pass 1 inserts rows cleanly with NULL and Pass 2 restores exact non-null links.
    const tableOrderIndex = new Map(tableOrder.map((t, idx) => [t, idx]));
    const deferredFkColsByTable = new Map();
    try {
      const fkColsRes = await client.query(
        `SELECT
           tc.table_name AS child_table,
           kcu.column_name AS child_column,
           ccu.table_name AS parent_table,
           col.is_nullable AS is_nullable
         FROM information_schema.table_constraints AS tc
         JOIN information_schema.key_column_usage AS kcu
           ON tc.constraint_name = kcu.constraint_name
          AND tc.table_schema = kcu.table_schema
         JOIN information_schema.constraint_column_usage AS ccu
           ON ccu.constraint_name = tc.constraint_name
          AND ccu.table_schema = tc.table_schema
         JOIN information_schema.columns AS col
           ON col.table_schema = tc.table_schema
          AND col.table_name = tc.table_name
          AND col.column_name = kcu.column_name
         WHERE tc.constraint_type = 'FOREIGN KEY'
           AND tc.table_schema = $1`,
        [targetSchema]
      );
      for (const r of fkColsRes.rows || []) {
        const child = String(r.child_table || '');
        const col = String(r.child_column || '');
        const parent = String(r.parent_table || '');
        const isNullable = String(r.is_nullable || '').toUpperCase() === 'YES';
        const childIdx = tableOrderIndex.get(child);
        const parentIdx = tableOrderIndex.get(parent);
        if (
          isNullable &&
          childIdx !== undefined &&
          parentIdx !== undefined &&
          parentIdx >= childIdx
        ) {
          if (!deferredFkColsByTable.has(child)) deferredFkColsByTable.set(child, new Set());
          deferredFkColsByTable.get(child).add(col);
        }
      }
    } catch {
      // Lightweight engines (e.g., pg-mem) may omit constraint_column_usage
    }

    const deferredUpdates = [];

    for (const tbl of tableOrder) {
      if (!existingSet.has(tbl)) continue;
      const rows = Array.isArray(payload.tables?.[tbl]) ? payload.tables[tbl] : [];
      if (rows.length === 0) continue;

      const colMetaList = Array.isArray(payload.tableColumns?.[tbl]) ? payload.tableColumns[tbl] : [];
      const colTypeMap = new Map(colMetaList.map((c) => [c.name, c]));
      const rawPkCols = Array.isArray(payload.tablePrimaryKeys?.[tbl]) ? payload.tablePrimaryKeys[tbl] : [];
      const deferredCols = deferredFkColsByTable.get(tbl) || new Set();
      restoredTables += 1;

      for (const row of rows) {
        const cols = Object.keys(row);
        if (cols.length === 0) continue;
        const pkCols = rawPkCols.length > 0 ? rawPkCols : (cols.includes('id') ? ['id'] : []);
        const canDefer = deferredCols.size > 0 && pkCols.length > 0 && pkCols.every((pk) => cols.includes(pk));
        const colSql = cols.map(quoteIdent).join(', ');
        const params = [];
        const placeholders = cols.map((colName, idx) => {
          const meta = colTypeMap.get(colName);
          let rawVal = deserializeCellValue(row[colName]);
          if (canDefer && deferredCols.has(colName) && rawVal !== null && rawVal !== undefined) {
            deferredUpdates.push({
              table: tbl,
              colName,
              value: rawVal,
              pkCols,
              pkVals: pkCols.map((pk) => deserializeCellValue(row[pk])),
              meta,
            });
            rawVal = null;
          }
          if (
            rawVal !== null &&
            typeof rawVal === 'object' &&
            !Buffer.isBuffer(rawVal) &&
            (meta?.dataType === 'jsonb' || meta?.dataType === 'json' || meta?.udtName === 'jsonb' || meta?.udtName === 'json')
          ) {
            rawVal = JSON.stringify(rawVal);
            params.push(rawVal);
            return `$${idx + 1}::jsonb`;
          }
          params.push(rawVal);
          return `$${idx + 1}`;
        });

        let sql = `INSERT INTO ${quoteIdent(targetSchema)}.${quoteIdent(tbl)} (${colSql}) VALUES (${placeholders.join(', ')})`;
        if (mode === 'preserve_upsert' && pkCols.length > 0 && pkCols.every((pk) => cols.includes(pk))) {
          const nonPk = cols.filter((c) => !pkCols.includes(c));
          if (nonPk.length > 0) {
            const setSql = nonPk.map((c) => `${quoteIdent(c)} = EXCLUDED.${quoteIdent(c)}`).join(', ');
            sql += ` ON CONFLICT (${pkCols.map(quoteIdent).join(', ')}) DO UPDATE SET ${setSql}`;
          } else {
            sql += ` ON CONFLICT (${pkCols.map(quoteIdent).join(', ')}) DO NOTHING`;
          }
        } else if (mode === 'preserve_upsert') {
          sql += ` ON CONFLICT DO NOTHING`;
        }

        await client.query(sql, params);
        restoredRows += 1;
      }
    }

    // Pass 2: Restore deferred cyclic/self-referential FK column values now that all rows exist
    for (const item of deferredUpdates) {
      const whereSql = item.pkCols.map((pk, idx) => `${quoteIdent(pk)} = $${idx + 2}`).join(' AND ');
      await client.query(
        `UPDATE ${quoteIdent(targetSchema)}.${quoteIdent(item.table)} SET ${quoteIdent(item.colName)} = $1 WHERE ${whereSql}`,
        [item.value, ...item.pkVals]
      );
    }

    const sequenceValues = payload.sequenceValues || {};
    for (const [seqName, seqState] of Object.entries(sequenceValues)) {
      try {
        await client.query(`SELECT setval($1, $2, $3)`, [
          `${targetSchema}.${seqName}`,
          Math.max(1, Number(seqState?.lastValue || 1)),
          seqState?.isCalled !== false,
        ]);
      } catch (seqErr) {
        if (strict) {
          throw new Error(
            `فشل استعادة قيمة التسلسل "${targetSchema}.${seqName}": ${seqErr?.message || seqErr}`
          );
        }
        // Ignore on lightweight adapters (e.g., pg-mem) when strict=false
      }
    }

    await client.query('COMMIT');
    return {
      ok: true,
      backupId: verified.backupId,
      restoredTables,
      restoredRows,
      mode,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** @param {{ pool?: any; backupsDir?: string; pgConfig?: any; reason?: string; schema?: string; logger?: any; requireBackupsDir?: boolean }} [options] */
export async function autoBackupBeforeMigration({
  pool = null,
  backupsDir = '',
  pgConfig = null,
  reason = 'pre_migration',
  schema = 'public',
  logger = null,
  requireBackupsDir = false,
} = {}) {
  if (!pool) {
    return { ok: true, skipped: true, reason: 'missing_pool' };
  }
  if (!backupsDir) {
    if (requireBackupsDir) {
      throw new Error('مجلد النسخ الاحتياطي غير محدد قبل الترحيل، وتم إيقاف الترحيل لحماية البيانات.');
    }
    return { ok: true, skipped: true, reason: 'missing_dir' };
  }

  const tablesRes = await pool.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE'`,
    [schema]
  );
  const existingTables = new Set((tablesRes.rows || []).map((r) => String(r.table_name)));
  if (existingTables.size === 0) {
    return { ok: true, skipped: true, reason: 'fresh_empty_schema' };
  }

  const probeTables = [
    'users',
    'employees',
    'customers',
    'suppliers',
    'representatives',
    'warehouses',
    'products',
    'invoices',
    'invoice_returns',
    'cashboxes',
    'financial_transactions',
    'expenses_incomes',
    'customer_item_orders',
    'rep_transfers',
    'rep_item_transfers',
    'rep_custody_operations',
    'stock_movements',
    'sync_dispatch_batches',
    'system_settings',
  ];

  let hasData = false;
  for (const probeTable of probeTables) {
    if (!existingTables.has(probeTable)) continue;
    const cntRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM ${quoteIdent(schema)}.${quoteIdent(probeTable)}`
    );
    if (Number(cntRes.rows?.[0]?.cnt || 0) > 0) {
      hasData = true;
      break;
    }
  }

  if (!hasData) {
    return { ok: true, skipped: true, reason: 'no_existing_business_rows' };
  }

  const backupRes = await createPostgreSqlBackup({
    pool,
    outputDir: backupsDir,
    pgConfig,
    preferPgDump: true,
    reason,
    schema,
  });

  const stat = fs.statSync(backupRes.snapshotPath);
  if (!stat || stat.size <= 0) {
    throw new Error(`فشل التحقق من ملف النسخة الاحتياطية: حجم الملف فارغ (${backupRes.snapshotPath}).`);
  }

  const verified = verifyPostgreSqlBackupFile(backupRes.snapshotPath);
  if (!verified?.ok || verified.totalRows !== backupRes.totalRows || verified.tableCount !== backupRes.tableCount) {
    throw new Error('فشل مطابقة عداد السجلات أو الجداول أثناء التحقق من النسخة الاحتياطية قبل الترحيل.');
  }

  logger?.info?.(
    `تم إنشاء نسخة احتياطية قبل الترحيل والتحقق منها (${backupRes.totalRows} سجل): ${backupRes.snapshotPath}`
  );
  return {
    ok: true,
    skipped: false,
    ...backupRes,
    fileBytes: stat.size,
    verifiedSha256: verified.sha256,
  };
}
