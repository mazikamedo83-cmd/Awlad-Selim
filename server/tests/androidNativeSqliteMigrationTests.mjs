import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const pluginPath = path.join(
  projectRoot,
  'android',
  'app',
  'src',
  'main',
  'java',
  'com',
  'tejartystore',
  'app',
  'LocalSqlitePlugin.java'
);
const source = fs.readFileSync(pluginPath, 'utf8');
const upgradeStart = source.indexOf('public void onUpgrade(');
const upgradeEnd = source.indexOf('\n        }\n    }', upgradeStart);
assert.ok(upgradeStart >= 0 && upgradeEnd > upgradeStart, 'Native SQLite upgrade hook must exist');
const upgrade = source.slice(upgradeStart, upgradeEnd);

assert.match(source, /SCHEMA_VERSION\s*=\s*3\s*;/, 'Native SQLite schema version must advance');
assert.match(upgrade, /CREATE TABLE IF NOT EXISTS/, 'Upgrade must create newly introduced tables');
assert.match(upgrade, /PRAGMA table_info/, 'Upgrade must inspect existing table columns');
assert.match(upgrade, /ALTER TABLE/, 'Upgrade must add missing columns to existing tables');
assert.match(upgrade, /existingColumns\.contains/, 'Upgrade must skip columns that already exist');
assert.match(upgrade, /CREATE INDEX/, 'Upgrade must recreate indexes after column migration');
assert.doesNotMatch(upgrade, /DROP TABLE|DELETE FROM|VACUUM INTO/i, 'Upgrade must not discard offline tables or rows');
assert.match(source, /CREATE TABLE IF NOT EXISTS sync_outbox/, 'Current native schema must continue to include the pending sync outbox');

console.log('✔ Android native SQLite additive migration source guards passed.');
