import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const PROJECT_ROOT = process.cwd();
const PREFLIGHT_SCRIPT = path.join(PROJECT_ROOT, 'scripts', 'ci-preflight.mjs');

function writeFile(root, relPath, content) {
  const full = path.join(root, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

function createValidFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty_preflight_fx_'));

  const pkg = {
    name: 'fixture-app',
    version: '3.0.0',
    dependencies: { xlsx: '^0.18.5' },
    devDependencies: { typescript: '^7.0.2' },
    overrides: {
      'app-builder-lib': { minimatch: '^11.0.9' },
      'cross-spawn': '^7.1.0',
      tar: '^8.0.2',
    },
    build: {
      win: { icon: 'build/icon.ico' },
      nsis: {
        include: 'build/installer.nsh',
        perMachine: true,
        allowElevation: true,
        deleteAppDataOnUninstall: false,
        runAfterFinish: false,
        installerIcon: 'build/icon.ico',
        uninstallerIcon: 'build/icon.ico',
        installerHeaderIcon: 'build/icon.ico',
      },
    },
  };

  const lock = {
    lockfileVersion: 3,
    workspaces: {
      '': {
        name: 'fixture-app',
        dependencies: { xlsx: '^0.18.5' },
        devDependencies: { typescript: '^7.0.2' },
      },
    },
    overrides: {
      'app-builder-lib': { minimatch: '^11.0.9' },
      'cross-spawn': '^7.1.0',
      tar: '^8.0.2',
    },
  };

  writeFile(dir, 'package.json', JSON.stringify(pkg, null, 2));
  writeFile(dir, 'bun.lock', JSON.stringify(lock, null, 2));

  for (const f of [
    'tsconfig.json',
    'vite.config.ts',
    'capacitor.config.ts',
    'index.html',
    'server.ts',
    'server/index.js',
    'public/tejarty-store-logo.png',
    'electron/main.cjs',
    'electron/serviceHost.cjs',
    'scripts/generate-win-icon.mjs',
    'scripts/package-windows-customer-zip.mjs',
    'scripts/run-all-server-tests.mjs',
    'ios/App/App.xcodeproj/project.pbxproj',
    'ios/App/App/Info.plist',
  ]) {
    writeFile(dir, f, '// fixture\n');
  }
  writeFile(dir, 'capacitor.config.ts', "export const ANDROID_APP_ID = 'com.awladselim.erp';\\n");
  writeFile(dir, 'scripts/gradle-with-retry.sh', '#!/usr/bin/env bash\\necho ok\\n');

  writeFile(
    dir,
    'server/db/schema.sql',
    [
      'CREATE TABLE IF NOT EXISTS products (id VARCHAR(64) PRIMARY KEY, brand_id VARCHAR(64));',
      'ALTER TABLE products ADD COLUMN IF NOT EXISTS brand_id VARCHAR(64);',
      'CREATE TABLE IF NOT EXISTS store_order_settings (id VARCHAR(64) PRIMARY KEY);',
      'CREATE TABLE IF NOT EXISTS customer_min_order_overrides (customer_id VARCHAR(64) PRIMARY KEY);',
      'CREATE TABLE IF NOT EXISTS min_order_audit_logs (id VARCHAR(64) PRIMARY KEY);',
      "-- table_name = 'product_groups' AND column_name = 'sort_order'",
      "-- table_name = 'product_categories' AND column_name = 'updated_at'",
      '-- fk_products_brand_id',
      '-- idx_products_brand',
      'CREATE TABLE IF NOT EXISTS financial_transactions (id VARCHAR(64) PRIMARY KEY, linked_rep_transfer_id VARCHAR(64), linked_rep_transfer_number VARCHAR(64));',
      'ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS linked_rep_transfer_id VARCHAR(64);',
      'ALTER TABLE financial_transactions ADD COLUMN IF NOT EXISTS linked_rep_transfer_number VARCHAR(64);',
    ].join('\n')
  );
  writeFile(
    dir,
    'server/db/postgres.js',
    "// fixture\\n// 09s_v42_financial_transaction_transfer_linkage\\n// linked_rep_transfer_id linked_rep_transfer_number\\n"
  );
  writeFile(
    dir,
    'server/db/postgresSchemaSpec.js',
    'export const TABLES = ["store_order_settings", "customer_min_order_overrides", "min_order_audit_logs"];\nexport const CORE_REQUIRED_COLUMNS = { financial_transactions: [\n  "linked_rep_transfer_id",\n  "linked_rep_transfer_number",\n], };\n'
  );
  writeFile(dir, 'ios/App/App.xcodeproj/project.pbxproj', 'PRODUCT_BUNDLE_IDENTIFIER = com.tejartystore.app;\\n');
  writeFile(dir, 'ios/App/App/Info.plist', '<?xml version="1.0"?><plist><dict></dict></plist>\\n');

  writeFile(
    dir,
    'build/installer.nsh',
    [
      '!macro preInit',
      '  SetShellVarContext all',
      '!macroend',
      '!macro customInit',
      '  SetShellVarContext all',
      '!macroend',
      '!macro customInstall',
      '  SetShellVarContext all',
      '  CreateDirectory "$APPDATA\\TEJARTY STORE"',
      '  CreateDirectory "$APPDATA\\TEJARTY STORE\\config"',
      '  CreateDirectory "$APPDATA\\TEJARTY STORE\\secrets"',
      '  CreateDirectory "$APPDATA\\TEJARTY STORE\\logs"',
      '  CreateDirectory "$APPDATA\\TEJARTY STORE\\cache"',
      '  CreateDirectory "$APPDATA\\TEJARTY STORE\\backups"',
      '  CreateDirectory "$APPDATA\\TEJARTY STORE\\bin"',
      '  ; This installer is a client of the central DockHosting API',
      '  ; TEJARTY_STORE_Central_Server AWLAD_SELIM_Central_Server',
      '  ; TEJARTY STORE.exe',
      '!macroend',
      '!macro customUnInstall',
      '  SetShellVarContext all',
      '!macroend',
    ].join('\n')
  );

  writeFile(
    dir,
    'android/build.gradle',
    "buildscript { repositories { // GoogleMavenCentralMirror\n dependencies { classpath 'com.android.tools.build:gradle:8.13.0' } } }\next { kotlin_version = '2.2.20' }\nallprojects { repositories { // GoogleMavenCentralMirror\n } }\n"
  );
  writeFile(
    dir,
    'android/app/build.gradle',
    'android { defaultConfig { applicationId "com.awladselim.erp" } }\n// GoogleMavenCentralMirror\n'
  );
  writeFile(dir, 'android/settings.gradle', 'rootProject.name = "app"\n');
  writeFile(dir, 'android/variables.gradle', 'ext { minSdkVersion = 24 }\n');
  writeFile(dir, 'android/gradlew', '#!/bin/sh\necho gradlew\n');
  writeFile(dir, 'android/gradle/wrapper/gradle-wrapper.properties', 'distributionUrl=https://example.invalid/gradle.zip\n');

  writeFile(
    dir,
    '.github/workflows/tejarty-test.yml',
    [
      'name: CI',
      'on:',
      '  push:',
      'permissions:',
      '  contents: read',
      'concurrency:',
      '  group: ci-${{ github.ref }}',
      '  cancel-in-progress: false',
      'jobs:',
      '  test:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: |',
      '          DUMP_DIR=$(mktemp -d)',
      '          trap cleanup EXIT',
      '          pg_dump -Fc -d fixture_db -f "$DUMP_DIR/fixture.dump"\n          pg_restore --list "$DUMP_DIR/fixture.dump" >/dev/null\n          $files = @("build/installer.nsh", "build/icon.ico", "build/icon.png", "scripts/generate-win-icon.mjs")',
      '          node scripts/run-all-server-tests.mjs',
    ].join('\n')
  );

  return dir;
}

function runPreflight(cwd, extraArgs = []) {
  return spawnSync(process.execPath, [PREFLIGHT_SCRIPT, '--target=all', ...extraArgs], {
    cwd,
    encoding: 'utf8',
  });
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

console.log('\n=== CI Preflight Independent Unit Tests ===');

test('1. Complete valid fixture passes with 0 FAIL and warns only on generated files', () => {
  const fx = createValidFixture();
  try {
    const res = runPreflight(fx);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /Summary: \d+ PASS \| 5 WARN \| 0 FAIL/);
    assert.match(res.stdout, /\[WARN\] \[windows\] Generated icon missing: build\/icon\.ico/);
    assert.match(res.stdout, /\[WARN\] \[windows\] Generated icon missing: build\/icon\.png/);
    assert.match(res.stdout, /\[WARN\] \[android\] Generated Gradle file not present: android\/capacitor\.build\.gradle/);
    assert.match(res.stdout, /\[WARN\] \[android\] Generated Gradle file not present: android\/app\/capacitor\.build\.gradle/);
    assert.match(res.stdout, /\[WARN\] \[android\] Generated Gradle file not present: android\/capacitor-cordova-android-plugins\/build\.gradle/);
  } finally {
    fs.rmSync(fx, { recursive: true, force: true });
  }
});

test('2. Missing build/installer.nsh causes hard FAIL with path, reason, and fix (never WARN)', () => {
  const fx = createValidFixture();
  try {
    fs.unlinkSync(path.join(fx, 'build/installer.nsh'));
    const res = runPreflight(fx);
    assert.equal(res.status, 1);
    assert.match(res.stdout, /\[FAIL\] \[windows\] Source file missing: build\/installer\.nsh/);
    assert.match(res.stdout, /fix:/i);
    assert.match(res.stdout, /\[FAIL\] \[workflows\] Missing workflow-referenced files in \.github\/workflows\/tejarty-test\.yml — build\/installer\.nsh/);
    assert.doesNotMatch(res.stdout, /\[WARN\].*installer\.nsh/);
  } finally {
    fs.rmSync(fx, { recursive: true, force: true });
  }
});

test('3. Empty (0-byte) build/installer.nsh causes hard FAIL', () => {
  const fx = createValidFixture();
  try {
    fs.writeFileSync(path.join(fx, 'build/installer.nsh'), '', 'utf8');
    const res = runPreflight(fx);
    assert.equal(res.status, 1);
    assert.match(res.stdout, /\[FAIL\] \[windows\] Source file empty \(0 bytes\): build\/installer\.nsh/);
  } finally {
    fs.rmSync(fx, { recursive: true, force: true });
  }
});

test('4. Arbitrary-length PowerShell @(...) array catches missing 4th item', () => {
  const fx = createValidFixture();
  try {
    const wfPath = path.join(fx, '.github/workflows/tejarty-test.yml');
    const wf = fs.readFileSync(wfPath, 'utf8').replace(
      'scripts/generate-win-icon.mjs',
      'scripts/missing-fourth-item.mjs'
    );
    fs.writeFileSync(wfPath, wf, 'utf8');
    const res = runPreflight(fx);
    assert.equal(res.status, 1);
    assert.match(res.stdout, /\[FAIL\] \[workflows\] Missing workflow-referenced files in \.github\/workflows\/tejarty-test\.yml — scripts\/missing-fourth-item\.mjs/);
  } finally {
    fs.rmSync(fx, { recursive: true, force: true });
  }
});

test('5. --require-icons turns missing generated icons into FAIL', () => {
  const fx = createValidFixture();
  try {
    const res = runPreflight(fx, ['--require-icons']);
    assert.equal(res.status, 1);
    assert.match(res.stdout, /\[FAIL\] \[windows\] Generated icon missing: build\/icon\.ico/);
    assert.match(res.stdout, /\[FAIL\] \[windows\] Generated icon missing: build\/icon\.png/);
  } finally {
    fs.rmSync(fx, { recursive: true, force: true });
  }
});

test('6. Mismatched bun.lock overrides or missing xlsx dependency causes hard FAIL', () => {
  const fx = createValidFixture();
  try {
    const lockPath = path.join(fx, 'bun.lock');
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    delete lock.overrides.tar;
    delete lock.workspaces[''].dependencies.xlsx;
    fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2), 'utf8');
    const res = runPreflight(fx);
    assert.equal(res.status, 1);
    assert.match(res.stdout, /\[FAIL\] \[core\] bun\.lock overrides out of sync with package\.json — mismatched keys: tar/);
    assert.match(res.stdout, /\[FAIL\] \[core\] bun\.lock dependencies out of sync with package\.json — mismatched packages: xlsx/);
  } finally {
    fs.rmSync(fx, { recursive: true, force: true });
  }
});

test('7. Invalid NSIS script (destructive RMDir or missing macro) causes hard FAIL', () => {
  const fx = createValidFixture();
  try {
    const nshPath = path.join(fx, 'build/installer.nsh');
    fs.writeFileSync(nshPath, '!macro preInit\n  RMDir /r "$APPDATA\\TEJARTY STORE"\n!macroend\n', 'utf8');
    const res = runPreflight(fx);
    assert.equal(res.status, 1);
    assert.match(res.stdout, /NSIS macro missing in build\/installer\.nsh: !macro customUnInstall/);
    assert.match(res.stdout, /Destructive RMDir \/r targeting data\/PostgreSQL/);
  } finally {
    fs.rmSync(fx, { recursive: true, force: true });
  }
});

test('8. Capacitor package identity mismatch fails before cap sync can rewrite Android identity', () => {
  const fx = createValidFixture();
  try {
    writeFile(fx, 'capacitor.config.ts', "export const ANDROID_APP_ID = 'com.tejartystore.app';\\n");
    const res = runPreflight(fx);
    assert.equal(res.status, 1);
    assert.match(res.stdout, /Capacitor Android app ID mismatch/);
  } finally {
    fs.rmSync(fx, { recursive: true, force: true });
  }
});

test('9. Current repository passes scripts/ci-preflight.mjs with 0 FAIL', () => {
  const res = runPreflight(PROJECT_ROOT);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /0 FAIL/);
});

console.log(`\n[SUCCESS] CI Preflight unit tests passed (${passed}/9).\n`);
