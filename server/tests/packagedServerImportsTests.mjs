import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');

let passed = 0;

async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

function walkJsFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkJsFiles(full));
    } else if (/\.(js|mjs|cjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function checkExactCaseExists(absPath, rootDir) {
  if (!fs.existsSync(absPath)) {
    return { ok: false, reason: 'missing' };
  }
  const rel = path.relative(rootDir, absPath);
  const parts = rel.split(path.sep);
  let cur = rootDir;
  for (const part of parts) {
    const entries = fs.readdirSync(cur);
    if (!entries.includes(part)) {
      const ciMatch = entries.find((e) => e.toLowerCase() === part.toLowerCase());
      return { ok: false, reason: 'case_mismatch', expected: ciMatch || null, got: part };
    }
    cur = path.join(cur, part);
  }
  return { ok: true };
}

function copyFilteredTree(srcDir, dstDir, shouldExcludeRel) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    const rel = path.relative(repoRoot, srcPath).replace(/\\/g, '/');
    if (shouldExcludeRel(rel)) continue;
    if (entry.isDirectory()) {
      copyFilteredTree(srcPath, dstPath, shouldExcludeRel);
    } else {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

console.log('=== TEJARTY STORE Packaged Server Imports & egyptLocations Regression Suite ===');

const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const buildFiles = Array.isArray(pkg.build?.files) ? pkg.build.files : [];

await test('1. package.json preserves strict exclusion of server/data and server/tests', () => {
  assert.ok(buildFiles.includes('server/**/*'), 'build.files must include server/**/*');
  assert.ok(buildFiles.includes('!server/data'), 'build.files must exclude !server/data');
  assert.ok(buildFiles.includes('!server/data/**/*'), 'build.files must exclude !server/data/**/*');
  assert.ok(buildFiles.includes('!server/tests'), 'build.files must exclude !server/tests');
  assert.ok(buildFiles.includes('!server/tests/**/*'), 'build.files must exclude !server/tests/**/*');
  assert.equal(pkg.build?.extraResources, undefined, 'must not leak server/data via extraResources');
});

await test('2. Static egyptLocations module lives in server/utils/ (not excluded server/data/) with all 27 governorates', async () => {
  const newPath = path.join(repoRoot, 'server', 'utils', 'egyptLocations.js');
  const oldPath = path.join(repoRoot, 'server', 'data', 'egyptLocations.js');
  assert.equal(checkExactCaseExists(newPath, repoRoot).ok, true, 'server/utils/egyptLocations.js must exist with exact casing');
  assert.equal(fs.existsSync(oldPath), false, 'server/data/egyptLocations.js must not remain in excluded runtime data dir');

  const mod = await import('../utils/egyptLocations.js');
  assert.ok(Array.isArray(mod.EGYPT_GOVERNORATES), 'EGYPT_GOVERNORATES must be exported as an array');
  assert.equal(mod.EGYPT_GOVERNORATES.length, 27, 'Must preserve all 27 Egyptian governorates');
  const cairoDistricts = mod.getDistrictsForGovernorate('القاهرة');
  assert.ok(cairoDistricts.includes('مدينة نصر'), 'Cairo districts must include مدينة نصر');
  assert.deepEqual(mod.getDistrictsForGovernorate('cairo'), cairoDistricts, 'Lookup by id must match Arabic name');
  assert.deepEqual(mod.getDistrictsForGovernorate(''), [], 'Empty input must return empty array');
});

await test('3. Zero missing, case-mismatched, or packaging-excluded relative imports in server/ and electron/', () => {
  const serverFiles = walkJsFiles(path.join(repoRoot, 'server')).filter((f) => {
    const rel = path.relative(repoRoot, f).replace(/\\/g, '/');
    return !rel.startsWith('server/data/') && !rel.startsWith('server/tests/');
  });
  const electronFiles = walkJsFiles(path.join(repoRoot, 'electron'));
  const allFiles = [...serverFiles, ...electronFiles];

  const importRe = /(?:import\s+(?:[^'"()]*?\s+from\s+)?|import\s*\(|require\s*\()\s*['"](\.[^'"]+)['"]/g;
  const issues = [];

  for (const filePath of allFiles) {
    const src = fs.readFileSync(filePath, 'utf8');
    const relFile = path.relative(repoRoot, filePath).replace(/\\/g, '/');
    for (const match of src.matchAll(importRe)) {
      const spec = match[1];
      const resolved = path.resolve(path.dirname(filePath), spec);
      const relTarget = path.relative(repoRoot, resolved).replace(/\\/g, '/');
      const caseCheck = checkExactCaseExists(resolved, repoRoot);
      if (!caseCheck.ok) {
        issues.push({ file: relFile, spec, target: relTarget, ...caseCheck });
        continue;
      }
      if (
        relTarget === 'server/data' ||
        relTarget.startsWith('server/data/') ||
        relTarget === 'server/tests' ||
        relTarget.startsWith('server/tests/')
      ) {
        issues.push({ file: relFile, spec, target: relTarget, reason: 'excluded_by_packaging' });
      }
    }
  }

  assert.deepEqual(issues, [], `Found invalid or excluded imports: ${JSON.stringify(issues, null, 2)}`);
});

await test('4. Simulated packaged resources/app (NO server/data or server/tests) imports customers.js, routes.js, auth.js & server/index.js cleanly', () => {
  const tmpApp = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_packaged_app_'));
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_packaged_data_'));
  try {
    const exclude = (rel) =>
      rel === 'server/data' ||
      rel.startsWith('server/data/') ||
      rel === 'server/tests' ||
      rel.startsWith('server/tests/');

    fs.copyFileSync(path.join(repoRoot, 'package.json'), path.join(tmpApp, 'package.json'));
    copyFilteredTree(path.join(repoRoot, 'server'), path.join(tmpApp, 'server'), exclude);
    copyFilteredTree(path.join(repoRoot, 'electron'), path.join(tmpApp, 'electron'), exclude);
    fs.symlinkSync(path.join(repoRoot, 'node_modules'), path.join(tmpApp, 'node_modules'), 'dir');

    assert.equal(fs.existsSync(path.join(tmpApp, 'server', 'data')), false, 'Simulated packaged app must have NO server/data');
    assert.equal(fs.existsSync(path.join(tmpApp, 'server', 'tests')), false, 'Simulated packaged app must have NO server/tests');

    const probeCode = `
      const loc = await import('./server/utils/egyptLocations.js');
      if (!Array.isArray(loc.EGYPT_GOVERNORATES) || loc.EGYPT_GOVERNORATES.length !== 27) {
        throw new Error('Expected 27 governorates in packaged app');
      }
      await import('./server/routes/customers.js');
      await import('./server/routes/routes.js');
      await import('./server/routes/auth.js');
      const idx = await import('./server/index.js');
      if (typeof idx.startStandaloneServer !== 'function') {
        throw new Error('Missing startStandaloneServer export in packaged app');
      }
      console.log('PACKAGED_IMPORT_OK:' + loc.EGYPT_GOVERNORATES.length);
    `;

    const res = spawnSync(process.execPath, ['--input-type=module', '-e', probeCode], {
      cwd: tmpApp,
      encoding: 'utf8',
      env: {
        ...process.env,
        TEJARTY_DATA_DIR: tmpData,
        AWLAD_DATA_DIR: tmpData,
        JWT_SECRET: 'packaged_import_regression_test_secret_2026_abc',
      },
    });

    assert.equal(
      res.status,
      0,
      `Packaged import probe failed (exit=${res.status}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
    );
    assert.match(res.stdout, /PACKAGED_IMPORT_OK:27/, `Unexpected stdout: ${res.stdout}`);
  } finally {
    fs.rmSync(tmpApp, { recursive: true, force: true });
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

console.log(`\nALL PACKAGED SERVER IMPORT REGRESSION TESTS PASSED: ${passed}/4`);
