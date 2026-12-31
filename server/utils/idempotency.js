import crypto from 'node:crypto';
import { readJsonIdempotency, writeJsonIdempotency } from '../db/jsonLedger.js';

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
  // Reserve the key inside the caller's transaction. A concurrent insert for
  // the same primary key waits; after the first transaction commits, this
  // transaction locks and reads its completed response before doing any work.
  // If the first transaction rolls back, this transaction can reserve the key.
  await client.query(
    `INSERT INTO idempotency_keys (key_id, endpoint, response_json)
     VALUES ($1, 'pending', '{}'::jsonb)
     ON CONFLICT (key_id) DO NOTHING`,
    [scopedKey]
  );
  const dup = await client.query(
    'SELECT response_json FROM idempotency_keys WHERE key_id = $1 FOR UPDATE',
    [scopedKey]
  );
  const response = dup.rows[0]?.response_json || null;
  return response && Object.keys(response).length > 0 ? response : null;
}

export async function savePgIdempotency(client, scopedKey, actor, endpoint, responseJson) {
  if (!scopedKey) return;
  const safeEndpoint = String(endpoint || '').slice(0, 128);
  const safeJson = JSON.stringify(responseJson ?? {});
  await client.query(
    `UPDATE idempotency_keys
     SET user_id = $2, endpoint = $3, response_json = $4
     WHERE key_id = $1`,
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
