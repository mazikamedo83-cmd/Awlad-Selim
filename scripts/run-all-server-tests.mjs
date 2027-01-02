import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isSuiteSkipped } from './test-runner-utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const testsDir = path.join(projectRoot, 'server', 'tests');
const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const argSet = new Set(args);
const includeRealPg = argSet.has('--include-real-pg');
const requireRealPg = argSet.has('--require-real-pg');
const platformArg = args.find((a) => a.startsWith('--platform=') || a.startsWith('--target='));
const targetPlatform = platformArg
  ? String(platformArg.split('=')[1] || '').trim().toLowerCase()
  : 'all';
const sliceArg = args.find((a) => a.startsWith('--slice='));
const quietMode = argSet.has('--quiet');

const WINDOWS_ONLY_TEST_SUITES = new Set([
  'windowsSmartSetupTests.mjs',
  'verifyElectronBootstrap.mjs',
]);

const tsxCliPath = require.resolve('tsx/cli');

const allEntries = fs
  .readdirSync(testsDir)
  .filter((name) => !name.startsWith('.') && (name.endsWith('.mjs') || name.endsWith('.mts')))
  .sort((a, b) => a.localeCompare(b));

const baseTestFiles = allEntries.filter((name) => {
  if (name === 'postgresRealIntegrationTests.mjs') {
    return includeRealPg || requireRealPg;
  }
  if ((targetPlatform === 'android' || targetPlatform === 'mobile' || targetPlatform === 'ios') && WINDOWS_ONLY_TEST_SUITES.has(name)) {
    return false;
  }
  return true;
});

if (requireRealPg && !baseTestFiles.includes('postgresRealIntegrationTests.mjs')) {
  console.error('ERROR: --require-real-pg was specified, but server/tests/postgresRealIntegrationTests.mjs is missing.');
  process.exit(1);
}

let testFiles = baseTestFiles;
let sliceLabel = '';
if (sliceArg) {
  const [rawStart, rawEnd] = String(sliceArg.split('=')[1] || '').split(':');
  const start = Math.max(0, Number.parseInt(rawStart || '0', 10) || 0);
  const end = rawEnd !== undefined && rawEnd !== '' ? Number.parseInt(rawEnd, 10) : baseTestFiles.length;
  testFiles = baseTestFiles.slice(start, end);
  sliceLabel = ` | slice=${start}:${end} of ${baseTestFiles.length}`;
}

if (requireRealPg && !testFiles.includes('postgresRealIntegrationTests.mjs')) {
  console.error('ERROR: --require-real-pg cannot be combined with a slice that excludes postgresRealIntegrationTests.mjs.');
  process.exit(1);
}

if (testFiles.length === 0) {
  console.error('ERROR: No test files found in server/tests/');
  process.exit(1);
}

console.log(
  `\n=== TEJARTY STORE Complete Server/Client Test Runner (${testFiles.length} suites | target=${targetPlatform}${sliceLabel}) ===\n`
);

const TEST_SUITE_TIMEOUT_MS = 5 * 60 * 1000;
const results = [];
let failedCount = 0;

for (const fileName of testFiles) {
  const fullPath = path.join(testsDir, fileName);
  const cmdArgs = fileName.endsWith('.mts') ? [tsxCliPath, fullPath] : [fullPath];
  console.log(`\n▶ Running: ${fileName}`);
  const startedAt = Date.now();
  const proc = spawnSync(process.execPath, cmdArgs, {
    cwd: projectRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      AWLAD_TEST_TARGET: targetPlatform,
    },
    maxBuffer: 32 * 1024 * 1024,
    timeout: TEST_SUITE_TIMEOUT_MS,
  });
  const elapsedMs = Date.now() - startedAt;
  const stdoutBytes = Buffer.byteLength(proc.stdout || '', 'utf8');
  const stderrBytes = Buffer.byteLength(proc.stderr || '', 'utf8');
  const spawnErrorCode = proc.error?.code || '';
  const exitSignal = proc.signal || '';

  // Emit one compact, unconditional record per child process. This makes
  // quiet-mode CI runs auditable even when child output is very large or
  // GitHub's log viewer omits portions of streamed output.
  console.log(
    `[SUITE RESULT] ${fileName} | status=${proc.status ?? 'null'} | signal=${exitSignal || 'none'} | error=${spawnErrorCode || 'none'} | stdout=${stdoutBytes}B | stderr=${stderrBytes}B | elapsed=${elapsedMs}ms`
  );

  if (!quietMode || proc.status !== 0 || proc.error) {
    if (proc.stdout) process.stdout.write(proc.stdout);
    if (proc.stderr) process.stderr.write(proc.stderr);
    if (proc.error) console.error(proc.error);
  }

  const combinedOutput = `${proc.stdout || ''}\n${proc.stderr || ''}`;
  const isRealPg = fileName === 'postgresRealIntegrationTests.mjs';
  const wasSkipped = isSuiteSkipped(combinedOutput);

  if (proc.error || proc.status !== 0 || (requireRealPg && isRealPg && wasSkipped)) {
    failedCount += 1;
    const reason = proc.error
      ? proc.error.code === 'ETIMEDOUT'
        ? `Suite exceeded its ${TEST_SUITE_TIMEOUT_MS}ms execution limit`
        : `Spawn error: ${proc.error.message}`
      : requireRealPg && isRealPg && wasSkipped
      ? 'Real PostgreSQL test reported SKIPPED when strict PG verification was required'
      : `Exited with status ${proc.status ?? 'null'}`;
    // Keep the per-suite failure verdict on stdout alongside [SUITE RESULT].
    // Some CI log collectors handle captured child stderr inconsistently; the
    // authoritative parent-process verdict must remain visible in the main log.
    process.stdout.write(`✖ FAIL (${elapsedMs}ms): ${fileName} — ${reason}\n`);
    results.push({ fileName, status: 'FAIL', elapsedMs, reason });
  } else if (wasSkipped) {
    console.log(`↷ SKIPPED (${elapsedMs}ms): ${fileName}`);
    results.push({ fileName, status: 'SKIP', elapsedMs });
  } else {
    console.log(`✔ PASS (${elapsedMs}ms): ${fileName}`);
    results.push({ fileName, status: 'PASS', elapsedMs });
  }
}

const passedCount = results.filter((r) => r.status === 'PASS').length;
const skippedCount = results.filter((r) => r.status === 'SKIP').length;

console.log('\n=== Test Runner Summary ===');
console.log(`Total suites executed : ${results.length}`);
console.log(`Passed                : ${passedCount}`);
console.log(`Skipped               : ${skippedCount}`);
console.log(`Failed                : ${failedCount}`);

if (failedCount > 0) {
  process.exit(1);
}
