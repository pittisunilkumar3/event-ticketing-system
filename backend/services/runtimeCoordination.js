// Cross-worker coordination kept in the platform database: shared rate-limit counters
// and per-organizer/global revisions. Nothing here touches financial tables.
const crypto = require('node:crypto');
const db = require('../config/db');

const PLATFORM_SCOPE = 'platform';
const orgScope = id => 'org:' + Number(id);

// Client addresses are never stored: buckets are keyed-HMAC digests shared by all workers.
function bucketFor(scope, ip) {
  const key = process.env.JWT_SECRET || process.env.SETTINGS_ENCRYPTION_KEY || 'ticketflow-rate-limit';
  return crypto.createHmac('sha256', key).update(String(scope) + '\0' + String(ip)).digest();
}

// One atomic upsert per request. LAST_INSERT_ID(expr) hands back this request's own count even
// when other workers increment the same row concurrently; a fresh insert reports insertId 0.
async function hit(bucket, windowMs, now = Date.now()) {
  const [result] = await db.platform.query(
    'INSERT INTO runtime_rate_limits(bucket,hits,expires_at) VALUES (?,1,?) ON DUPLICATE KEY UPDATE hits=LAST_INSERT_ID(IF(expires_at<=?,1,hits+1)),expires_at=IF(expires_at<=?,?,expires_at)',
    [bucket, now + windowMs, now, now, now + windowMs]);
  prune(now);
  return Number(result.insertId) || 1;
}
async function retryAfterMs(bucket, now = Date.now()) {
  const [[row]] = await db.platform.query('SELECT expires_at FROM runtime_rate_limits WHERE bucket=?', [bucket]);
  return row ? Math.max(0, Number(row.expires_at) - now) : 0;
}
// Bounded, indexed TTL cleanup: at most once a minute per worker, never awaited by requests.
let lastPrune = 0, pruning = false;
function prune(now) {
  if (pruning || now - lastPrune < 60000) return;
  pruning = true; lastPrune = now;
  db.platform.query('DELETE FROM runtime_rate_limits WHERE expires_at<=? LIMIT 1000', [now])
    .catch(error => console.error('Rate-limit pruning failed:', error.code || error.message))
    .finally(() => { pruning = false; });
}

async function revisions(scopes) {
  if (!scopes.length) return new Map();
  const [rows] = await db.platform.query('SELECT scope,revision FROM runtime_revisions WHERE scope IN (?)', [scopes]);
  return new Map(rows.map(row => [row.scope, String(row.revision)]));
}
// Called only after a mutation committed: one atomic statement advances both counters.
async function bump(organizationId) {
  for (let attempt = 0; ; attempt++) {
    try {
      await db.platform.query('INSERT INTO runtime_revisions(scope,revision) VALUES (?,1),(?,1) ON DUPLICATE KEY UPDATE revision=revision+1', [PLATFORM_SCOPE, orgScope(organizationId)]);
      return;
    } catch (error) {
      if (error.code !== 'ER_LOCK_DEADLOCK' || attempt >= 2) throw error;
    }
  }
}

// Single-flight TTL cache. Failed loads are never retained; entries are bounded by count and age.
function singleFlightCache({ ttlMs, maxEntries }) {
  const entries = new Map();
  return function get(key, load) {
    const now = Date.now(), hit = entries.get(key);
    if (hit && hit.expires > now) return hit.promise;
    entries.delete(key);
    for (const [k, v] of entries) { if (v.expires <= now) entries.delete(k); else break; }
    while (entries.size >= maxEntries) entries.delete(entries.keys().next().value);
    const entry = { expires: now + ttlMs, promise: null };
    entry.promise = Promise.resolve().then(load).catch(error => { if (entries.get(key) === entry) entries.delete(key); throw error; });
    entries.set(key, entry);
    return entry.promise;
  };
}
module.exports = { PLATFORM_SCOPE, orgScope, bucketFor, hit, retryAfterMs, revisions, bump, singleFlightCache };
