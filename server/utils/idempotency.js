import crypto from 'node:crypto';
import { readJsonIdempotency, writeJsonIdempotency } from '../db/jsonLedger.js';
import { isUsingInjectedPool } from '../db/postgres.js';

export function buildScopedIdemKey(endpoint, actor, rawKey) {
  const clean = String(rawKey || '').trim();
  if (!clean) return null;
  const actorPart = String(actor?.id || 'anon').trim();
  const full = `${endpoint}::${actorPart}::${clean}`;
  if (full.length <= 128) return full;
  const digest = crypto.createHash('sha256').update(full).digest('hex').slice(0, 48);
  const shortEp = String(endpoint || '').slice(0, 48);
  const shortActor = actorPart.slice(0, 24);
  return `${shortEp}::${shortActor}::${digest}`.slice(0, 128);
}

export async function findPgIdempotency(client, scopedKey) {
  if (!scopedKey) return null;
  // Serialize the entire caller transaction without persisting a placeholder.
  // This is safe for business paths that may return early without savePgIdempotency.
  if (!isUsingInjectedPool()) {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [scopedKey]);
  }
  const dup = await client.query(
    'SELECT response_json FROM idempotency_keys WHERE key_id = $1 LIMIT 1',
    [scopedKey]
  );
  return dup.rows[0]?.response_json || null;
}

export async function savePgIdempotency(client, scopedKey, actor, endpoint, responseJson) {
  if (!scopedKey) return;
  const safeEndpoint = String(endpoint || '').slice(0, 128);
  const safeJson = JSON.stringify(responseJson ?? {});
  await client.query(
    `INSERT INTO idempotency_keys (key_id, user_id, endpoint, response_json)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (key_id) DO NOTHING`,
    [scopedKey, actor?.id || null, safeEndpoint, safeJson]
  );
}

export function findJsonIdempotency(scopedKey) {
  if (!scopedKey) return null;
  const map = readJsonIdempotency();
  return map[scopedKey] || null;
}

export function saveJsonIdempotency(scopedKey, responseJson) {
  if (!scopedKey) return;
  const map = readJsonIdempotency();
  map[scopedKey] = responseJson;
  const keys = Object.keys(map);
  if (keys.length > 2000) {
    for (const oldKey of keys.slice(0, keys.length - 2000)) {
      delete map[oldKey];
    }
  }
  writeJsonIdempotency(map);
}
