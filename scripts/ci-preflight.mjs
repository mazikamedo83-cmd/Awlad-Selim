#!/usr/bin/env node
/**
 * Unified CI Preflight Validator for TEJARTY STORE.
 * Checks ALL repository contracts, Windows/NSIS assets, Android Gradle Groovy DSL,
 * shell scripts, PostgreSQL schema ordering, and GitHub Actions workflow hygiene
 * in a single pass. Never stops at the first failure and never masks real errors.
 *
 * Usage:
 *   node scripts/ci-preflight.mjs [--target=all|windows|android|ios|postgres|ci] [--require-icons]
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const args = process.argv.slice(2);
const targetArg = args.find((a) => a.startsWith('--target='));
const TARGET = (targetArg ? targetArg.split('=')[1] : 'all').trim().toLowerCase();
const REQUIRE_ICONS = args.includes('--require-icons');

const VALID_TARGETS = new Set(['all', 'windows', 'android', 'ios', 'postgres', 'ci']);
if (!VALID_TARGETS.has(TARGET)) {
  console.error(`Invalid --target value: ${TARGET}. Allowed: ${[...VALID_TARGETS].join(', ')}`);
  process.exit(2);
}

const results = [];
function record(category, status, label, detail = '') {
  results.push({ category, status, label, detail });
}
const pass = (cat, label, detail = '') => record(cat, 'PASS', label, detail);
const warn = (cat, label, detail = '') => record(cat, 'WARN', label, detail);
const fail = (cat, label, detail = '') => record(cat, 'FAIL', label, detail);

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');
const abs = (p) => path.join(ROOT, p);
const existsNonEmpty = (p) => {
  const full = abs(p);
  if (!fs.existsSync(full)) return { ok: false, reason: 'missing' };
  const stat = fs.statSync(full);
  if (stat.isDirectory()) return { ok: true, size: 0, dir: true };
  if (stat.size <= 0) return { ok: false, reason: 'empty (0 bytes)' };
  return { ok: true, size: stat.size, dir: false };
};
const readText = (p) => fs.readFileSync(abs(p), 'utf8');

function runTarget(section) {
  return TARGET === 'all' || TARGET === 'ci' || TARGET === section;
}

// ---------------------------------------------------------------------------
// 1. Core Repository Files & Lockfile
// ---------------------------------------------------------------------------
const CORE_FILES = [
  'package.json',
  'bun.lock',
  'tsconfig.json',
  'vite.config.ts',
  'capacitor.config.ts',
  'index.html',
  'server.ts',
  'server/index.js',
  'server/db/schema.sql',
  'server/db/postgres.js',
  'server/db/postgresSchemaSpec.js',
  'public/tejarty-store-logo.png',
  'electron/main.cjs',
  'electron/serviceHost.cjs',
  'scripts/generate-win-icon.mjs',
  'scripts/package-windows-customer-zip.mjs',
  'scripts/run-all-server-tests.mjs',
  'scripts/gradle-with-retry.sh',
];

for (const f of CORE_FILES) {
  const res = existsNonEmpty(f);
  if (res.ok) {
    pass('core', `File present: ${f}`, `${res.size} bytes`);
  } else {
    fail('core', `Required source file ${res.reason}: ${f}`, `Restore ${f} from git history before building or pushing.`);
  }
}

let pkg = null;
try {
  pkg = JSON.parse(readText('package.json'));
  if (pkg.version && /^\d+\.\d+\.\d+/.test(pkg.version)) {
    pass('core', 'package.json valid semver version', `v${pkg.version}`);
  } else {
    fail('core', 'package.json missing valid semver version', `got ${String(pkg.version || '(empty)')}; fix: set a valid x.y.z version in package.json`);
  }
} catch (err) {
  fail('core', 'package.json parse failed', `${err.message}; fix: restore valid JSON in package.json`);
}

// Validate bun.lock parity with package.json (dependencies, devDependencies, overrides)
function parseJsonc(text) {
  return JSON.parse(text.replace(/,(\s*[}\]])/g, '$1'));
}

function stableEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k, i) => k === keysB[i] && stableEqual(a[k], b[k]));
}

if (pkg && existsNonEmpty('bun.lock').ok) {
  try {
    const lock = parseJsonc(readText('bun.lock'));
    const rootWs = lock?.workspaces?.[''] || null;
    if (!rootWs) {
      fail('core', 'bun.lock missing root workspace entry', 'fix: run bun install --linker=hoisted and commit updated bun.lock');
    } else {
      if (rootWs.name === pkg.name) {
        pass('core', 'bun.lock root workspace name matches package.json', String(rootWs.name));
      } else {
        fail(
          'core',
          'bun.lock root workspace name out of sync with package.json',
          `expected ${JSON.stringify(pkg.name)}, got ${JSON.stringify(rootWs.name)}; fix: align bun.lock workspaces[""].name with package.json name`
        );
      }
      const pkgOverrides = pkg.overrides || {};
      const lockOverrides = lock.overrides || {};
      if (stableEqual(pkgOverrides, lockOverrides)) {
        pass('core', 'bun.lock overrides match package.json', `${Object.keys(pkgOverrides).length} keys`);
      } else {
        const diffKeys = [...new Set([...Object.keys(pkgOverrides), ...Object.keys(lockOverrides)])]
          .filter((k) => !stableEqual(pkgOverrides[k], lockOverrides[k]));
        fail(
          'core',
          'bun.lock overrides out of sync with package.json',
          `mismatched keys: ${diffKeys.join(', ')}; fix: run bun install --linker=hoisted and commit the updated bun.lock`
        );
      }

      for (const section of ['dependencies', 'devDependencies']) {
        const pkgDeps = pkg[section] || {};
        const lockDeps = rootWs[section] || {};
        const missingOrChanged = [...new Set([...Object.keys(pkgDeps), ...Object.keys(lockDeps)])]
          .filter((k) => pkgDeps[k] !== lockDeps[k]);
        if (missingOrChanged.length === 0) {
          pass('core', `bun.lock ${section} match package.json`, `${Object.keys(pkgDeps).length} packages`);
        } else {
          fail(
            'core',
            `bun.lock ${section} out of sync with package.json`,
            `mismatched packages: ${missingOrChanged.join(', ')}; fix: run bun install --linker=hoisted and commit the updated bun.lock`
          );
        }
      }
    }
  } catch (err) {
    fail('core', 'bun.lock parse failed', `${err.message}; fix: regenerate bun.lock with bun install --linker=hoisted`);
  }
}

// ---------------------------------------------------------------------------
// 2. Windows Packaging, Icons & NSIS Contract
// ---------------------------------------------------------------------------
if (runTarget('windows')) {
  const cat = 'windows';

  if (pkg) {
    const nsis = pkg.build?.nsis || {};
    const expectedFlags = [
      ['build.nsis.include', nsis.include, 'build/installer.nsh'],
      ['build.nsis.perMachine', nsis.perMachine, true],
      ['build.nsis.allowElevation', nsis.allowElevation, true],
      ['build.nsis.deleteAppDataOnUninstall', nsis.deleteAppDataOnUninstall, false],
      ['build.nsis.runAfterFinish', nsis.runAfterFinish, false],
      ['build.win.icon', pkg.build?.win?.icon, 'build/icon.ico'],
      ['build.nsis.installerIcon', nsis.installerIcon, 'build/icon.ico'],
      ['build.nsis.uninstallerIcon', nsis.uninstallerIcon, 'build/icon.ico'],
      ['build.nsis.installerHeaderIcon', nsis.installerHeaderIcon, 'build/icon.ico'],
    ];
    for (const [key, actual, expected] of expectedFlags) {
      if (actual === expected) {
        pass(cat, `package.json ${key} === ${JSON.stringify(expected)}`);
      } else {
        fail(cat, `package.json ${key} mismatch`, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
      }
    }
    if (nsis.warningsAsErrors === false) {
      fail(cat, 'build.nsis.warningsAsErrors must not be disabled');
    } else {
      pass(cat, 'NSIS warnings-as-errors (-WX) enabled');
    }
  }

  for (const iconPath of ['build/icon.ico', 'build/icon.png']) {
    const res = existsNonEmpty(iconPath);
    if (res.ok) {
      pass(cat, `Generated icon present: ${iconPath}`, `${res.size} bytes`);
    } else if (REQUIRE_ICONS) {
      fail(cat, `Generated icon ${res.reason}: ${iconPath}`, 'Run node scripts/generate-win-icon.mjs');
    } else {
      warn(cat, `Generated icon ${res.reason}: ${iconPath}`, 'Generated at build time via npm run electron:icons (pass --require-icons to enforce)');
    }
  }

  const nshCheck = existsNonEmpty('build/installer.nsh');
  if (!nshCheck.ok) {
    fail(
      cat,
      `Source file ${nshCheck.reason}: build/installer.nsh`,
      'fix: restore the original NSIS installer script (preInit, customInit, customInstall, customUnInstall) from git history (e.g. commit e7f8c5ee:build/installer.nsh)'
    );
  } else {
    const nsh = readText('build/installer.nsh');
    pass(cat, 'build/installer.nsh present and non-empty', `${nshCheck.size} bytes`);

    const requiredMacros = ['!macro preInit', '!macro customInit', '!macro customInstall', '!macro customUnInstall'];
    for (const m of requiredMacros) {
      if (nsh.includes(m)) pass(cat, `NSIS macro defined: ${m}`);
      else fail(cat, `NSIS macro missing in build/installer.nsh: ${m}`);
    }

    const macroCount = (nsh.match(/^\s*!macro\s+/gm) || []).length;
    const macroEndCount = (nsh.match(/^\s*!macroend\b/gm) || []).length;
    if (macroCount === macroEndCount && macroCount >= 4) {
      pass(cat, 'NSIS !macro / !macroend balanced', `${macroCount} macros`);
    } else {
      fail(cat, 'NSIS !macro / !macroend mismatch', `!macro=${macroCount}, !macroend=${macroEndCount}`);
    }

    const requiredMarkers = [
      'central DockHosting API',
      'TEJARTY STORE.exe',
      'TEJARTY_STORE_Central_Server',
      'AWLAD_SELIM_Central_Server',
    ];
    for (const marker of requiredMarkers) {
      if (nsh.includes(marker)) pass(cat, `NSIS marker present: ${marker}`);
      else fail(cat, `NSIS marker missing: ${marker}`);
    }

    const customInstallMatch = nsh.match(/!macro\s+customInstall([\s\S]*?)!macroend/);
    if (!customInstallMatch) {
      fail(cat, 'Unable to parse !macro customInstall ... !macroend block');
    } else {
      const body = customInstallMatch[1];
      const shellAllIdx = body.indexOf('SetShellVarContext all');
      const appDataIdx = body.indexOf('$APPDATA\\TEJARTY STORE');
      if (shellAllIdx !== -1 && appDataIdx !== -1 && shellAllIdx < appDataIdx) {
        pass(cat, 'SetShellVarContext all precedes $APPDATA\\TEJARTY STORE in customInstall');
      } else {
        fail(cat, 'SetShellVarContext all must appear BEFORE $APPDATA\\TEJARTY STORE in customInstall');
      }
      for (const sub of ['config', 'secrets', 'logs', 'cache', 'backups', 'bin']) {
        if (body.includes(`$APPDATA\\TEJARTY STORE\\${sub}`)) {
          pass(cat, `NSIS creates shared dir: $APPDATA\\TEJARTY STORE\\${sub}`);
        } else {
          fail(cat, `NSIS missing shared dir: $APPDATA\\TEJARTY STORE\\${sub}`);
        }
      }
    }

    const forbiddenPatterns = [
      [/\$COMMONAPPDATA\b/i, 'Forbidden undefined constant $COMMONAPPDATA'],
      [/\$PROGRAMDATA\b/i, 'Forbidden undefined constant $PROGRAMDATA'],
      [/\$COMMONPROGRAMDATA\b/i, 'Forbidden NSIS 3.04 constant $COMMONPROGRAMDATA'],
      [/(^|[^$])\$_(?:\.|[A-Za-z0-9_]*)/, 'Forbidden unescaped $_ token'],
      [/RMDir\s+\/r.*(ProgramData|APPDATA|COMMONPROGRAMDATA|PostgreSQL)/i, 'Destructive RMDir /r targeting data/PostgreSQL'],
      [/taskkill\s+\/F/i, 'Blunt taskkill /F in installer'],
    ];
    for (const [regex, desc] of forbiddenPatterns) {
      if (regex.test(nsh)) fail(cat, `build/installer.nsh violation: ${desc}`);
      else pass(cat, `NSIS safety check clean: ${desc}`);
    }

    const allowedNsisVars = new Set([
      'INSTDIR', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES', 'PROGRAMFILES64',
      'DESKTOP', 'SMPROGRAMS', 'TEMP', 'SYSDIR', 'WINDIR',
      '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
      'R0', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9',
    ]);
    const codeOnly = nsh.split(/\r?\n/).filter((l) => !/^\s*[;#]/.test(l)).join('\n');
    const badVars = [...codeOnly.matchAll(/\$([A-Za-z0-9_]+)/g)]
      .map((m) => m[1])
      .filter((v) => !allowedNsisVars.has(v));
    if (badVars.length === 0) {
      pass(cat, 'All NSIS $ tokens are built-in NSIS 3.04 variables/registers');
    } else {
      fail(cat, 'Disallowed/unknown NSIS 3.04 variables detected', [...new Set(badVars)].map((v) => `$${v}`).join(', '));
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Android Gradle Groovy DSL, Repositories & Wrapper Hygiene
// ---------------------------------------------------------------------------
function checkGroovyFile(relPath) {
  const cat = 'android';
  const res = existsNonEmpty(relPath);
  if (!res.ok) {
    fail(cat, `Gradle file ${res.reason}: ${relPath}`);
    return null;
  }
  const src = readText(relPath);
  const lines = src.split(/\r?\n/);

  // Validate single-quoted Groovy string escapes and balanced braces
  let braceDepth = 0;
  let inBlockComment = false;
  const badEscapes = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let j = 0;
    let inSingle = false;
    let inDouble = false;

    while (j < line.length) {
      const ch = line[j];
      const next = line[j + 1];

      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          j += 2;
          continue;
        }
        j++;
        continue;
      }

      if (!inSingle && !inDouble) {
        if (ch === '/' && next === '*') {
          inBlockComment = true;
          j += 2;
          continue;
        }
        if (ch === '/' && next === '/') {
          break;
        }
        if (ch === "'") {
          inSingle = true;
          j++;
          continue;
        }
        if (ch === '"') {
          inDouble = true;
          j++;
          continue;
        }
        if (ch === '{') braceDepth++;
        else if (ch === '}') {
          braceDepth--;
          if (braceDepth < 0) {
            fail(cat, `${relPath}:${i + 1} unmatched closing brace '}'`);
            braceDepth = 0;
          }
        }
        j++;
        continue;
      }

      if (inSingle) {
        if (ch === '\\') {
          // Valid Groovy single-quoted escapes: \', \\, \b, \f, \n, \r, \t, \s, \uXXXX, \0-\7, \$
          if (!next || !/['\\bfnrts$0-7u]/.test(next)) {
            badEscapes.push(`line ${i + 1}: '\\${next || ''}'`);
          }
          j += 2;
          continue;
        }
        if (ch === "'") {
          inSingle = false;
        }
        j++;
        continue;
      }

      if (inDouble) {
        if (ch === '\\') {
          j += 2;
          continue;
        }
        if (ch === '"') {
          inDouble = false;
        }
        j++;
      }
    }
  }

  if (braceDepth === 0) {
    pass(cat, `Balanced braces: ${relPath}`);
  } else {
    fail(cat, `Unbalanced braces in ${relPath}`, `net depth ${braceDepth}`);
  }

  if (badEscapes.length === 0) {
    pass(cat, `Groovy single-quoted escapes valid: ${relPath}`);
  } else {
    fail(cat, `Invalid Groovy single-quoted escapes in ${relPath}`, badEscapes.join('; '));
  }

  return src;
}

if (runTarget('android')) {
  const cat = 'android';
  const gradleFiles = [
    'android/build.gradle',
    'android/app/build.gradle',
    'android/settings.gradle',
    'android/variables.gradle',
    'android/capacitor.build.gradle',
    'android/app/capacitor.build.gradle',
    'android/capacitor-cordova-android-plugins/build.gradle',
  ];

  const contents = {};
  for (const gf of gradleFiles) {
    if (fs.existsSync(abs(gf))) {
      contents[gf] = checkGroovyFile(gf);
    } else if (!gf.includes('capacitor')) {
      fail(cat, `Missing Gradle source file: ${gf}`, `fix: restore ${gf} from git history`);
    } else {
      warn(cat, `Generated Gradle file not present: ${gf}`, 'Generated by npx cap sync android at build time');
    }
  }

  for (const req of ['android/gradlew', 'android/gradle/wrapper/gradle-wrapper.properties']) {
    const res = existsNonEmpty(req);
    if (res.ok) pass(cat, `Gradle wrapper file present: ${req}`);
    else fail(cat, `Gradle wrapper file ${res.reason}: ${req}`);
  }

  const rootGradle = contents['android/build.gradle'] || '';
  const rootMirrorCount = (rootGradle.match(/GoogleMavenCentralMirror/g) || []).length;
  if (rootMirrorCount >= 2) {
    pass(cat, 'android/build.gradle contains GoogleMavenCentralMirror fallback in buildscript & allprojects', `count=${rootMirrorCount}`);
  } else {
    fail(cat, 'android/build.gradle missing GoogleMavenCentralMirror fallback in buildscript/allprojects', `found=${rootMirrorCount}, expected>=2`);
  }
  if (rootGradle.includes("classpath 'com.android.tools.build:gradle:8.13.0'")) {
    pass(cat, 'AGP version pinned to 8.13.0');
  } else {
    fail(cat, 'AGP version 8.13.0 pin missing in android/build.gradle');
  }
  if (rootGradle.includes("kotlin_version = '2.2.20'")) {
    pass(cat, 'Kotlin version pinned to 2.2.20');
  } else {
    fail(cat, 'Kotlin version 2.2.20 pin missing in android/build.gradle');
  }

  const appGradle = contents['android/app/build.gradle'] || '';
  if (appGradle.includes('applicationId "com.awladselim.erp"')) {
    pass(cat, 'Android applicationId preserved as com.awladselim.erp');
  } else {
    fail(cat, 'Android applicationId com.awladselim.erp missing in android/app/build.gradle');
  }

  // Capacitor sync can rewrite the native Android project identity from this
  // config. Guard both sources together so an innocent sync cannot silently
  // change the package ID and break upgrades for existing installations.
  const capacitorConfig = existsNonEmpty('capacitor.config.ts').ok
    ? readText('capacitor.config.ts')
    : '';
  const expectedAndroidAppId = 'com.awladselim.erp';
  const capacitorAndroidIdMatch = capacitorConfig.match(
    /export\\s+const\\s+ANDROID_APP_ID\\s*=\\s*['"]([^'"]+)['"]/
  );
  if (capacitorAndroidIdMatch?.[1] === expectedAndroidAppId) {
    pass(cat, 'Capacitor Android app ID matches the installed package identity');
  } else {
    fail(
      cat,
      'Capacitor Android app ID mismatch',
      `expected ${expectedAndroidAppId}, got ${capacitorAndroidIdMatch?.[1] || '(missing)'}; cap sync must never change the existing Android package identity`
    );
  }
  if (appGradle.includes('namespace = "com.tejartystore.app"')) {
    pass(cat, 'Android source namespace remains separate from the preserved applicationId');
  } else {
    fail(cat, 'Android source namespace mismatch', 'Expected namespace com.tejartystore.app while applicationId remains com.awladselim.erp');
  }
  if (appGradle.includes('GoogleMavenCentralMirror')) {
    pass(cat, 'android/app/build.gradle contains GoogleMavenCentralMirror fallback');
  } else {
    fail(cat, 'android/app/build.gradle missing GoogleMavenCentralMirror fallback');
  }
}

// ---------------------------------------------------------------------------
// 4. iOS Xcode Project & Bundle Identity
// ---------------------------------------------------------------------------
if (runTarget('ios')) {
  const cat = 'ios';
  for (const file of ['ios/App/App.xcodeproj/project.pbxproj', 'ios/App/App/Info.plist']) {
    const res = existsNonEmpty(file);
    if (res.ok) pass(cat, `iOS source file present: ${file}`, `${res.size} bytes`);
    else fail(cat, `Required iOS source file ${res.reason}: ${file}`);
  }

  if (existsNonEmpty('ios/App/App.xcodeproj/project.pbxproj').ok) {
    const project = readText('ios/App/App.xcodeproj/project.pbxproj');
    if (/PRODUCT_BUNDLE_IDENTIFIER\s*=\s*com\.tejartystore\.app\s*;/.test(project)) {
      pass(cat, 'iOS Xcode bundle identifier preserved as com.tejartystore.app');
    } else {
      fail(cat, 'iOS Xcode bundle identifier mismatch', 'Expected PRODUCT_BUNDLE_IDENTIFIER = com.tejartystore.app');
    }
  }
}

// ---------------------------------------------------------------------------
// 5. Shell Scripts Syntax Check (bash -n)
// ---------------------------------------------------------------------------
if (runTarget('android') || runTarget('ci')) {
  const cat = 'scripts';
  const scriptsDir = abs('scripts');
  if (fs.existsSync(scriptsDir)) {
    const shFiles = fs.readdirSync(scriptsDir).filter((f) => f.endsWith('.sh')).sort();
    for (const sh of shFiles) {
      const full = path.join(scriptsDir, sh);
      try {
        execFileSync('bash', ['-n', full], { stdio: 'pipe' });
        pass(cat, `bash -n passed: scripts/${sh}`);
      } catch (err) {
        fail(cat, `bash -n failed: scripts/${sh}`, (err.stderr || err.message).toString().trim());
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 6. PostgreSQL Schema & Migration Hygiene
// ---------------------------------------------------------------------------
if (runTarget('postgres')) {
  const cat = 'postgres';
  if (existsNonEmpty('server/db/schema.sql').ok) {
    const sql = readText('server/db/schema.sql');
    const brandColIdx = sql.indexOf('brand_id VARCHAR(64)');
    const brandAlterIdx = sql.indexOf('ALTER TABLE products ADD COLUMN IF NOT EXISTS brand_id VARCHAR(64);');
    const fkIdx = sql.indexOf('fk_products_brand_id');
    const idxBrand = sql.indexOf('idx_products_brand');

    if (brandColIdx !== -1 && brandAlterIdx !== -1 && fkIdx !== -1 && idxBrand !== -1 && brandAlterIdx < fkIdx && brandAlterIdx < idxBrand) {
      pass(cat, 'products.brand_id column guaranteed before fk_products_brand_id & idx_products_brand');
    } else {
      fail(cat, 'products.brand_id creation ordering invalid in server/db/schema.sql');
    }

    if (/table_name = 'product_groups' AND column_name = 'sort_order'/.test(sql) &&
        /table_name = 'product_categories' AND column_name = 'updated_at'/.test(sql)) {
      pass(cat, 'Taxonomy columns guarded via information_schema DO $$ block (prevents duplicate NOTICEs)');
    } else {
      fail(cat, 'Taxonomy column guards missing in server/db/schema.sql');
    }

    for (const tbl of ['store_order_settings', 'customer_min_order_overrides', 'min_order_audit_logs']) {
      if (sql.includes(`CREATE TABLE IF NOT EXISTS ${tbl}`)) {
        pass(cat, `v30 min-order table defined: ${tbl}`);
      } else {
        fail(cat, `v30 min-order table missing in schema.sql: ${tbl}`);
      }
    }

    const destructiveMatch = sql.match(/^\s*(DROP\s+TABLE|TRUNCATE\s+TABLE)\b/gim);
    if (!destructiveMatch) {
      pass(cat, 'No top-level DROP TABLE / TRUNCATE TABLE in runtime schema.sql');
    } else {
      fail(cat, 'Destructive DDL found in runtime schema.sql', destructiveMatch.join(', '));
    }
  }

  if (existsNonEmpty('server/db/postgresSchemaSpec.js').ok) {
    const spec = readText('server/db/postgresSchemaSpec.js');
    const missing = ['store_order_settings', 'customer_min_order_overrides', 'min_order_audit_logs']
      .filter((t) => !spec.includes(t));
    if (missing.length === 0) {
      pass(cat, 'postgresSchemaSpec.js includes all v30 min-order tables');
    } else {
      fail(cat, 'postgresSchemaSpec.js missing tables', missing.join(', '));
    }

    const requiredFinancialLinkColumns = ['linked_rep_transfer_id', 'linked_rep_transfer_number'];
    const financialSpec = spec.match(/financial_transactions:\s*\[([\s\S]*?)\n\s*\],/);
    const missingFinancialSpec = requiredFinancialLinkColumns.filter((column) => !financialSpec?.[1]?.includes(column));
    if (missingFinancialSpec.length === 0) {
      pass(cat, 'financial_transactions transfer-link columns are part of CORE_REQUIRED_COLUMNS');
    } else {
      fail(cat, 'financial_transactions transfer-link columns missing from schema contract', missingFinancialSpec.join(', '));
    }

    const schemaSql = existsNonEmpty('server/db/schema.sql').ok ? readText('server/db/schema.sql') : '';
    const missingFinancialSql = requiredFinancialLinkColumns.filter((column) => !schemaSql.includes(column));
    if (missingFinancialSql.length === 0) {
      pass(cat, 'schema.sql defines both financial transaction transfer-link columns');
    } else {
      fail(cat, 'schema.sql missing financial transaction transfer-link columns', missingFinancialSql.join(', '));
    }

    const pgSource = existsNonEmpty('server/db/postgres.js').ok ? readText('server/db/postgres.js') : '';
    if (pgSource.includes('09s_v42_financial_transaction_transfer_linkage') &&
        requiredFinancialLinkColumns.every((column) => pgSource.includes(column))) {
      pass(cat, 'tracked v42 additive migration provisions financial transaction transfer links');
    } else {
      fail(cat, 'tracked v42 financial transaction transfer-link migration missing or incomplete');
    }
  }
}

// ---------------------------------------------------------------------------
// 7. GitHub Actions Workflow Hygiene & Referenced File Integrity
// ---------------------------------------------------------------------------
if (runTarget('ci')) {
  const cat = 'workflows';
  const wfDir = abs('.github/workflows');
  if (!fs.existsSync(wfDir)) {
    fail(cat, 'Missing .github/workflows directory');
  } else {
    const wfFiles = fs.readdirSync(wfDir).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml')).sort();
    pass(cat, `Discovered ${wfFiles.length} workflow files`);

    const generatedAtBuild = new Set([
      'build/icon.ico',
      'build/icon.png',
      'android/capacitor.build.gradle',
      'android/app/capacitor.build.gradle',
      'android/capacitor-cordova-android-plugins/build.gradle',
    ]);

    const isBuildOutputPath = (ref) =>
      ref === 'dist' ||
      ref.startsWith('dist/') ||
      ref.startsWith('dist-android/') ||
      ref.startsWith('dist-electron/') ||
      ref.startsWith('android/build/') ||
      ref.startsWith('android/app/build/') ||
      ref.startsWith('android/capacitor-cordova-android-plugins/build/') ||
      ref.startsWith('ios/App/build/');

    for (const wf of wfFiles) {
      const wfRel = `.github/workflows/${wf}`;
      const content = readText(wfRel);

      if (/\t/.test(content)) {
        fail(cat, `Tab character in YAML: ${wfRel}`, 'fix: replace tab characters with 2 spaces');
      } else {
        pass(cat, `No YAML tab characters: ${wfRel}`);
      }

      if (/^permissions:\s*$/m.test(content)) {
        pass(cat, `Top-level permissions declared: ${wfRel}`);
      } else {
        fail(cat, `Missing top-level permissions block in ${wfRel}`, 'fix: add minimal permissions (e.g. permissions: { contents: read })');
      }

      if (/^concurrency:\s*$/m.test(content)) {
        pass(cat, `Top-level concurrency guard declared: ${wfRel}`);
      } else {
        warn(cat, `No concurrency block in ${wfRel}`, 'Recommended: add concurrency group to prevent overlapping runs');
      }

      if (content.includes('/tmp/awlad_selim_ci_sample.dump')) {
        fail(cat, `Hardcoded shared dump path /tmp/awlad_selim_ci_sample.dump in ${wfRel}`, 'fix: use mktemp -d isolated temp directory');
      }

      // Apply the isolated temporary-directory requirement to the workflow that actually
      // invokes PostgreSQL dump/restore commands; do not bind this safety check to a
      // historical filename such as ci.yml.
      if (/\b(?:pg_dump|pg_restore)\b/.test(content)) {
        if (content.includes('mktemp -d') && /trap\s+cleanup\s+EXIT/.test(content)) {
          pass(cat, `${wfRel} uses isolated mktemp -d + EXIT cleanup trap for pg_dump/pg_restore`);
        } else {
          fail(cat, `PostgreSQL dump/restore workflow lacks isolated temp cleanup: ${wfRel}`, 'fix: create dump dir via mktemp -d and remove it in trap cleanup EXIT');
        }
      }

      // Flag dangerous error-masking `|| true` on critical commands
      const lines = content.split(/\r?\n/);
      const maskedLines = [];
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (/\|\|\s*true\b/.test(l)) {
          if (/\b(npm|bun|node|tsc|gradle|gradlew|gradle-with-retry|pg_dump|pg_restore|psql)\b/.test(l) &&
              !/\b(grep|find|ls|rm|security)\b/.test(l)) {
            maskedLines.push(`${i + 1}: ${l.trim()}`);
          }
        }
      }
      if (maskedLines.length === 0) {
        pass(cat, `No critical command masked by || true: ${wfRel}`);
      } else {
        fail(cat, `Critical command masked by || true in ${wfRel}`, `${maskedLines.join(' | ')}; fix: remove || true so failures fail the job`);
      }

      // Check literal repo file paths invoked by node/bash/Test-Path/test -f and any-length PowerShell @(...) arrays
      const refs = new Set();
      for (const m of content.matchAll(/\b(?:node|bash)\s+(?:\.\.\/)?((?:scripts|server|electron)\/[A-Za-z0-9._\/-]+\.(?:mjs|cjs|js|mts|ts|sh))/g)) {
        refs.add(m[1]);
      }
      for (const m of content.matchAll(/(?:Test-Path\s+"|test\s+-f\s+)((?:build|scripts|server|electron|public|android|ios)\/[A-Za-z0-9._\/-]+|bun\.lock|package\.json)/g)) {
        refs.add(m[1]);
      }
      for (const m of content.matchAll(/@\(([^)]*)\)/g)) {
        for (const item of m[1].matchAll(/"([^"]+)"|'([^']+)'/g)) {
          const candidate = (item[1] || item[2] || '').trim();
          if (
            /^[A-Za-z0-9._\/-]+$/.test(candidate) &&
            (/^(?:build|scripts|server|electron|public|android|ios)\//.test(candidate) || candidate === 'bun.lock' || candidate === 'package.json')
          ) {
            refs.add(candidate);
          }
        }
      }

      const missingRefs = [];
      for (const ref of refs) {
        if (ref.includes('$') || isBuildOutputPath(ref)) continue;
        if (generatedAtBuild.has(ref) && !REQUIRE_ICONS) continue;
        if (!fs.existsSync(abs(ref))) missingRefs.push(ref);
      }
      if (missingRefs.length === 0) {
        pass(cat, `All literal repo file references exist: ${wfRel}`, `${refs.size} checked`);
      } else {
        fail(
          cat,
          `Missing workflow-referenced files in ${wfRel}`,
          `${missingRefs.join(', ')}; fix: restore missing source file(s) or fix the workflow path`
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Unified Summary Report
// ---------------------------------------------------------------------------
const passes = results.filter((r) => r.status === 'PASS');
const warns = results.filter((r) => r.status === 'WARN');
const fails = results.filter((r) => r.status === 'FAIL');

console.log(`\n=== TEJARTY STORE CI Preflight Report (target=${TARGET}, requireIcons=${REQUIRE_ICONS}) ===`);
for (const r of results) {
  if (r.status === 'FAIL' || r.status === 'WARN') {
    const tag = r.status === 'FAIL' ? '[FAIL]' : '[WARN]';
    console.log(`${tag} [${r.category}] ${r.label}${r.detail ? ` — ${r.detail}` : ''}`);
  }
}
console.log(`\nSummary: ${passes.length} PASS | ${warns.length} WARN | ${fails.length} FAIL`);

if (fails.length > 0) {
  console.error(`\nCI Preflight FAILED with ${fails.length} error(s). Fix ALL issues above before pushing or building.`);
  process.exit(1);
}
console.log('CI Preflight PASSED with 0 errors.');
