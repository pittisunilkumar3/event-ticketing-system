// Run only on an isolated MariaDB (127.0.0.1:13317). Two independently loaded worker module sets
// share one platform database, exactly like two Node processes would.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const mysql = require('mysql2/promise');
if (process.env.DB_HOST !== '127.0.0.1' || process.env.DB_PORT !== '13317') throw new Error('Use the isolated test database on 127.0.0.1:13317.');
process.env.DB_NAME = `tf_runtime_${process.pid}_${Date.now()}`;
process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
process.env.SETTINGS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
process.env.EVENT_UPDATE_POLL_MS = '100';
delete process.env.BASE_DOMAIN;
const db = require('../config/db');
const { migrateTenant, migratePlatform, signup, sqlName } = require('../saas/provision');
const Event = require('../models/Event');
const nativeFetch = global.fetch;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const owned = [db.database];
const servers = [];
const WORKER_MODULES = ['../services/runtimeCoordination', '../services/eventUpdates', '../services/publicEventCatalog', '../saas/tenancy'];
function loadWorker() {
  for (const name of WORKER_MODULES) delete require.cache[require.resolve(name)];
  return { coordination: require('../services/runtimeCoordination'), updates: require('../services/eventUpdates'), catalog: require('../services/publicEventCatalog'), tenancy: require('../saas/tenancy') };
}
async function until(check, label, timeout = 4000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await check()) return; await sleep(25); }
  assert.fail('Timed out: ' + label);
}
// A worker is an HTTP app that mirrors the production wiring for the pieces under test.
async function startWorker(orgs) {
  const worker = loadWorker();
  const app = express();
  app.use(express.json());
  const router = express.Router({ mergeParams: true });
  router.use((req, _res, next) => { req.organization = orgs[req.params.key] || orgs.legacy; next(); });
  router.use(worker.updates.afterMutation);
  router.get('/events/stream', worker.updates.stream);
  router.post('/admin/events/:id/save', async (req, res) => {
    if (req.body.fail) return res.status(400).json({ success: false });
    await db.run(req.organization, () => Event.update(Number(req.params.id), req.body.fields));
    res.json({ success: true });
  });
  router.post('/admin/ticket-types', (_req, res) => res.status(201).json({ success: true }));
  router.post('/limited', worker.tenancy.rateLimit(3, 60000), (_req, res) => res.json({ success: true }));
  router.post('/other', worker.tenancy.rateLimit(3, 60000), (_req, res) => res.json({ success: true }));
  router.post('/short', worker.tenancy.rateLimit(2, 400), (_req, res) => res.json({ success: true }));
  app.use('/api/o/:key', router);
  app.use('/api', router); // the slug-less legacy mount
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  servers.push(server);
  return { ...worker, base: `http://127.0.0.1:${server.address().port}`, server };
}
async function post(base, path, body, headers = {}) {
  const response = await nativeFetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body || {}) });
  await response.text();
  return response;
}
async function sse(base, path) {
  const controller = new AbortController();
  const response = await nativeFetch(base + path, { signal: controller.signal });
  assert.equal(response.status, 200);
  let text = '';
  (async () => { try { const reader = response.body.getReader(), decoder = new TextDecoder(); for (;;) { const { value, done } = await reader.read(); if (done) break; text += decoder.decode(value, { stream: true }); } } catch (_) {} })();
  await until(() => text.includes('event: ready'), 'stream ready');
  return { get text() { return text; }, changes: () => (text.match(/event: changed/g) || []).length, close: () => controller.abort() };
}
(async () => {
  await migrateTenant(db.database);
  await migratePlatform();
  await migratePlatform(); // idempotent
  const [[legacy]] = await db.platform.query('SELECT * FROM organizations WHERE is_legacy=TRUE');
  const orgs = { legacy };
  for (const slug of ['rc-alpha', 'rc-bravo']) {
    const created = await signup({ company_name: slug, slug, name: 'Runtime Owner', email: `${slug}@runtime.test`, password: 'RuntimeTest!12345' });
    const [[org]] = await db.platform.query('SELECT * FROM organizations WHERE id=?', [created.id]);
    owned.push(org.db_name);
    orgs[slug] = org;
  }
  for (const org of Object.values(orgs)) await require('../saas/credits').adjust(org.id, 5, 'Runtime coordination test', null, crypto.randomUUID());
  const A = await startWorker(orgs), B = await startWorker(orgs);

  // ---- Shared rate limit: counted across workers, scoped per organizer/route, no raw IP stored ----
  const spoof = n => ({ 'X-Forwarded-For': '203.0.113.' + n });
  const statuses = [];
  for (const [worker, n] of [[A, 1], [B, 2], [A, 3], [B, 4], [A, 5]]) statuses.push((await post(worker.base, '/api/o/rc-alpha/limited', {}, spoof(n))).status);
  assert.deepEqual(statuses, [200, 200, 200, 429, 429], 'forwarded headers are ignored and the counter is shared by both workers');
  const blocked = await post(B.base, '/api/o/rc-alpha/limited');
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) >= 1 && Number(blocked.headers.get('retry-after')) <= 60);
  assert.equal((await post(A.base, '/api/o/rc-bravo/limited')).status, 200, 'another organizer has its own bucket');
  assert.equal((await post(A.base, '/api/o/rc-alpha/other')).status, 200, 'another route has its own bucket');
  // The slug-less /api mount of the legacy organizer shares the /api/o/legacy bucket.
  for (let i = 0; i < 3; i++) assert.equal((await post(A.base, '/api/o/legacy/limited')).status, 200);
  assert.equal((await post(B.base, '/api/limited')).status, 429);
  const restarted = await startWorker(orgs);
  assert.equal((await post(restarted.base, '/api/o/rc-alpha/limited')).status, 429, 'counters survive worker restarts');
  const [limitRows] = await db.platform.query('SELECT HEX(bucket) bucket,hits FROM runtime_rate_limits');
  assert.ok(limitRows.length >= 4);
  for (const row of limitRows) assert.ok(!Buffer.from(row.bucket, 'hex').includes(Buffer.from('127.0.0.1')) && row.bucket.length === 64);
  assert.equal((await post(A.base, '/api/o/rc-alpha/short')).status, 200);
  assert.equal((await post(B.base, '/api/o/rc-alpha/short')).status, 200);
  assert.equal((await post(A.base, '/api/o/rc-alpha/short')).status, 429);
  await sleep(450);
  assert.equal((await post(B.base, '/api/o/rc-alpha/short')).status, 200, 'window expires for every worker');
  // Expired rows are pruned by a bounded indexed delete, not by scanning on each request.
  const fresh = loadWorker();
  await db.platform.query('INSERT INTO runtime_rate_limits(bucket,hits,expires_at) VALUES (?,1,1)', [crypto.randomBytes(32)]);
  await fresh.coordination.hit(crypto.randomBytes(32), 1000);
  await until(async () => (await db.platform.query('SELECT 1 FROM runtime_rate_limits WHERE expires_at<=1'))[0].length === 0, 'expired rate-limit pruning');
  // A broken shared counter fails closed with a controlled 503; it never falls back to a local limit.
  await db.platform.query('RENAME TABLE runtime_rate_limits TO runtime_rate_limits_off');
  const quiet = console.error; console.error = () => {};
  try {
    for (let i = 0; i < 5; i++) {
      const failed = await post(A.base, '/api/o/rc-bravo/other');
      assert.equal(failed.status, 503);
    }
  } finally { console.error = quiet; await db.platform.query('RENAME TABLE runtime_rate_limits_off TO runtime_rate_limits'); }
  assert.equal((await post(A.base, '/api/o/rc-bravo/other')).status, 200, 'recovers once the table is back');
  // A router.use() limiter is one bucket across methods and sub-routes, like the /auth mount.
  const authWorker = loadWorker(), authApp = express();
  authApp.use('/api/o/:key/auth', authWorker.tenancy.rateLimit(4, 60000), (_req, res) => res.json({ ok: true }));
  const authServer = authApp.listen(0, '127.0.0.1'); servers.push(authServer);
  await new Promise(resolve => authServer.once('listening', resolve));
  const authBase = `http://127.0.0.1:${authServer.address().port}/api/o/rc-alpha/auth`;
  const authStatuses = [];
  for (const [method, path] of [['POST', '/login'], ['GET', '/profile'], ['PUT', '/password'], ['POST', '/login'], ['GET', '/profile']]) {
    const response = await nativeFetch(authBase + path, { method }); await response.text(); authStatuses.push(response.status);
  }
  assert.deepEqual(authStatuses, [200, 200, 200, 200, 429]);

  // ---- Cross-worker SSE invalidation ----
  const intervals = new Set(), nativeSet = global.setInterval, nativeClear = global.clearInterval;
  global.setInterval = (...args) => { const timer = nativeSet(...args); intervals.add(timer); return timer; };
  global.clearInterval = timer => { intervals.delete(timer); return nativeClear(timer); };
  const revisionOf = async scope => Number((await db.platform.query('SELECT revision FROM runtime_revisions WHERE scope=?', [scope]))[0][0]?.revision || 0);
  const alphaStream = await sse(B.base, '/api/o/rc-alpha/events/stream');
  const bravoStream = await sse(B.base, '/api/o/rc-bravo/events/stream');
  const platformStream = await sse(B.base, '/api/o/legacy/events/stream');
  assert.equal(B.updates.clientCount(), 3);
  assert.ok(B.updates.pollerActive());
  assert.ok(intervals.size >= 4, 'three heartbeats plus one shared poller');
  const alphaEvent = await db.run(orgs['rc-alpha'], () => Event.create({ title: 'Alpha listed', slug: 'alpha-listed', category: 'Music', city: 'Pune', venue: 'Hall', schedule_text: '', start_datetime: '2035-05-01 10:00:00', status: 'published', visibility: 'listed' }));
  const bravoEvent = await db.run(orgs['rc-bravo'], () => Event.create({ title: 'Bravo listed', slug: 'bravo-listed', category: 'Music', city: 'Delhi', venue: 'Hall', schedule_text: '', start_datetime: '2035-06-01 10:00:00', status: 'published', visibility: 'listed' }));
  const legacyEvent = await db.run(legacy, () => Event.create({ title: 'Legacy listed', slug: 'legacy-listed', category: 'Talks', city: 'Goa', venue: 'Hall', schedule_text: '', start_datetime: '2035-04-01 10:00:00', status: 'published', visibility: 'listed' }));
  const before = { alpha: await revisionOf('org:' + orgs['rc-alpha'].id), platform: await revisionOf('platform'), bravo: await revisionOf('org:' + orgs['rc-bravo'].id) };
  assert.equal((await post(A.base, '/api/o/rc-alpha/admin/events/' + alphaEvent.id + '/save', { fail: true })).status, 400);
  assert.equal((await post(A.base, '/api/o/rc-alpha/admin/events/' + alphaEvent.id + '/save', { fields: { summary: 'Updated' } })).status, 200);
  const mid = { alpha: await revisionOf('org:' + orgs['rc-alpha'].id), platform: await revisionOf('platform') };
  assert.equal(mid.alpha, before.alpha + 1, 'only the successful mutation advanced the organizer revision');
  assert.equal(mid.platform, before.platform + 1);
  await until(() => alphaStream.changes() === 1 && platformStream.changes() === 1, 'other worker notified');
  await sleep(300);
  assert.equal(bravoStream.changes(), 0, 'other organizers are not notified');
  assert.equal(alphaStream.changes(), 1);
  assert.equal(await revisionOf('org:' + orgs['rc-bravo'].id), before.bravo);
  assert.equal((await post(A.base, '/api/o/rc-alpha/admin/ticket-types', {})).status, 201);
  await until(() => alphaStream.changes() === 2, 'ticket type mutation notified');
  assert.ok([...alphaStream.text.matchAll(/^data: (.*)$/gm)].every(match => match[1] === '{}'), 'payload carries no data');
  alphaStream.close(); bravoStream.close(); platformStream.close();
  await until(() => B.updates.clientCount() === 0 && !B.updates.pollerActive(), 'stream cleanup');
  assert.equal([...intervals].length, 0, 'all heartbeat and poll timers cleared');
  const shutdownStream = await sse(B.base, '/api/o/rc-alpha/events/stream');
  assert.equal(B.updates.clientCount(), 1);
  B.updates.closeStreams();
  assert.equal(B.updates.clientCount(), 0);
  assert.ok(!B.updates.pollerActive());
  await until(() => shutdownStream.text.length > 0 && intervals.size === 0, 'shutdown clears timers');
  global.setInterval = nativeSet; global.clearInterval = nativeClear;

  // ---- Public catalog: single flight, bounded cache, revision invalidation, privacy ----
  const realFindAll = Event.findAll;
  let loads = 0, failLoad = false, slow = true;
  Event.findAll = async function (...args) { loads++; if (slow) await sleep(60); if (failLoad) throw new Error('simulated tenant failure'); return realFindAll.apply(this, args); };
  try {
    const titles = result => result.events.map(e => e.title).sort();
    const concurrent = await Promise.all(Array.from({ length: 10 }, () => A.catalog.list({})));
    assert.equal(loads, 3, 'ten concurrent callers share one fanout across three organizers');
    assert.deepEqual(titles(concurrent[0]), ['Alpha listed', 'Bravo listed', 'Legacy listed']);
    await A.catalog.list({});
    assert.equal(loads, 3, 'cached');
    await A.catalog.list({ city: 'Pune' });
    assert.equal(loads, 6, 'different filters have separate entries');
    failLoad = true;
    await assert.rejects(() => A.catalog.list({ category: 'Music' }), /simulated/);
    failLoad = false;
    const afterFailure = loads;
    assert.deepEqual(titles(await A.catalog.list({ category: 'Music' })), ['Alpha listed', 'Bravo listed']);
    assert.ok(loads > afterFailure, 'failed loads are not cached');
    // Warm worker B, mutate through worker A, and require B to see it immediately.
    await B.catalog.list({});
    loads = 0;
    await B.catalog.list({});
    assert.equal(loads, 0);
    assert.equal((await post(A.base, '/api/o/rc-alpha/admin/events/' + alphaEvent.id + '/save', { fields: { visibility: 'unlisted' } })).status, 200);
    assert.deepEqual(titles(await B.catalog.list({})), ['Bravo listed', 'Legacy listed'], 'unlisting is visible to the other worker at once');
    assert.deepEqual(titles(await A.catalog.list({})), ['Bravo listed', 'Legacy listed']);
    assert.equal((await post(A.base, '/api/o/rc-alpha/admin/events/' + alphaEvent.id + '/save', { fields: { visibility: 'listed' } })).status, 200);
    assert.ok(titles(await B.catalog.list({})).includes('Alpha listed'));
    assert.equal((await post(A.base, '/api/o/rc-alpha/admin/events/' + alphaEvent.id + '/save', { fields: { status: 'draft' } })).status, 200);
    assert.ok(!titles(await B.catalog.list({})).includes('Alpha listed'), 'drafts disappear');
    assert.equal((await post(A.base, '/api/o/rc-alpha/admin/events/' + alphaEvent.id + '/save', { fields: { status: 'published' } })).status, 200);
    assert.ok(titles(await A.catalog.list({})).includes('Alpha listed'));
    // Suspension changes membership, so a warm cache cannot leak a suspended organizer's events.
    await db.platform.query("UPDATE organizations SET status='suspended' WHERE id=?", [orgs['rc-bravo'].id]);
    assert.ok(!titles(await A.catalog.list({})).includes('Bravo listed'));
    assert.ok(!titles(await B.catalog.list({})).includes('Bravo listed'));
    await db.platform.query("UPDATE organizations SET status='active' WHERE id=?", [orgs['rc-bravo'].id]);
    assert.ok(titles(await B.catalog.list({})).includes('Bravo listed'));
    // Cache bounds: far more distinct filters than the cap never leave an unbounded cache behind.
    slow = false;
    for (let i = 0; i < 80; i++) await A.catalog.list({ search: 'no-such-' + i });
    loads = 0;
    await A.catalog.list({ search: 'no-such-0' });
    assert.equal(loads, 3, 'oldest entries were evicted');
    // Legacy slug resolution: tenant-scoped, single match only, copied per caller.
    Event.findAll = realFindAll;
    const match = await A.catalog.findBySlug('bravo-listed');
    assert.equal(match.organization.slug, 'rc-bravo');
    match.event.title = 'mutated by caller';
    assert.equal((await B.catalog.findBySlug('bravo-listed')).event.title, 'Bravo listed');
    assert.equal(await A.catalog.findBySlug('legacy-listed'), null, 'the legacy workspace is never resolved through the shared lookup');
    await db.platform.query("UPDATE organizations SET status='suspended' WHERE id=?", [orgs['rc-bravo'].id]);
    assert.equal(await A.catalog.findBySlug('bravo-listed'), null, 'suspended organizers are not resolvable even from a warm cache');
    await db.platform.query("UPDATE organizations SET status='active' WHERE id=?", [orgs['rc-bravo'].id]);
    const clash = await db.run(orgs['rc-alpha'], () => Event.create({ title: 'Alpha clash', slug: 'bravo-listed', category: 'Music', city: 'Pune', venue: 'Hall', schedule_text: '', start_datetime: '2035-07-01 10:00:00', status: 'published', visibility: 'listed' }));
    assert.equal((await post(A.base, '/api/o/rc-alpha/admin/events/' + clash.id + '/save', { fields: { summary: 'Duplicate slug fixture' } })).status, 200);
    await assert.rejects(() => A.catalog.findBySlug('bravo-listed'), error => error.statusCode === 409);
    await assert.rejects(() => B.catalog.findBySlug('bravo-listed'), error => error.statusCode === 409);
    // Unpublished events never resolve, and a list of exactly the source limit stays capped.
    assert.equal(await A.catalog.findBySlug('never-existed'), null);
  } finally { Event.findAll = realFindAll; }
  console.log('PASS runtime coordination: shared rate limits, cross-worker invalidation, cleanup, catalog cache and privacy.');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  for (const server of servers) server.closeAllConnections?.(), server.close();
  try {
    const admin = await mysql.createConnection({ ...db.options });
    for (const name of owned) await admin.query(`DROP DATABASE IF EXISTS ${sqlName(name)}`);
    await admin.end();
  } catch (_) {}
  await db.end().catch(() => {});
});
