// Public invalidation notices contain no event, customer or authentication data.
// Revisions live in the platform database so every worker notices every committed change.
const coordination = require('./runtimeCoordination');
const clients = new Set();
let poller = null, polling = false, lastError = 0;
const pollMs = () => Math.max(50, Number(process.env.EVENT_UPDATE_POLL_MS) || 1500);
const scopeOf = organization => organization.is_legacy ? coordination.PLATFORM_SCOPE : coordination.orgScope(organization.id);
function logFailure(error) {
  const now = Date.now();
  if (now - lastError > 60000) { lastError = now; console.error('Event update coordination failed:', error.code || error.message); }
}
function close(client) {
  clearInterval(client.timer);
  clients.delete(client);
  if (!clients.size && poller) { clearInterval(poller); poller = null; }
}
function send(client, chunk) {
  if (client.res.destroyed || client.res.writableEnded) return close(client);
  try { client.res.write(chunk); } catch (_) { close(client); }
}
async function poll() {
  if (polling || !clients.size) return;
  polling = true;
  try {
    const current = await coordination.revisions([...new Set([...clients].map(client => client.scope))]);
    for (const client of [...clients]) {
      const revision = current.get(client.scope) ?? '0';
      if (client.seen === null) client.seen = revision;
      else if (client.seen !== revision) { client.seen = revision; send(client, 'event: changed\ndata: {}\n\n'); }
    }
  } catch (error) { logFailure(error); } finally { polling = false; }
}
function afterMutation(req, res, next) {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && /^\/admin\/(events|ticket-types)(\/|$)/.test(req.path)) {
    const id = req.organization.id, end = res.end;
    // Publish before the successful response is released so the caller's next read sees the new revision.
    res.end = function (...args) {
      res.end = end;
      if (res.statusCode < 200 || res.statusCode >= 300) return end.apply(this, args);
      coordination.bump(id).catch(logFailure).finally(() => { end.apply(this, args); poll(); });
      return this;
    };
  }
  next();
}
async function stream(req, res) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', 'Connection': 'keep-alive' });
  res.flushHeaders();
  const client = { res, scope: scopeOf(req.organization), seen: null, timer: null };
  clients.add(client);
  client.timer = setInterval(() => send(client, ': heartbeat\n\n'), 15000);
  client.timer.unref();
  res.once('close', () => close(client));
  res.once('error', () => close(client));
  if (!poller) { poller = setInterval(poll, pollMs()); poller.unref(); }
  try {
    const baseline = await coordination.revisions([client.scope]);
    if (client.seen === null && clients.has(client)) client.seen = baseline.get(client.scope) ?? '0';
  } catch (error) { logFailure(error); }
  // Ready means the revision baseline is recorded, so later changes are never missed.
  if (clients.has(client)) send(client, 'retry: 2000\nevent: ready\ndata: {}\n\n');
}
// Graceful shutdown: end every stream and release the shared poller and heartbeat timers.
function closeStreams() {
  for (const client of [...clients]) {
    const { res } = client;
    close(client);
    try { if (!res.writableEnded && !res.destroyed) res.end(); } catch (_) {}
  }
}
module.exports = { afterMutation, stream, closeStreams, clientCount: () => clients.size, pollerActive: () => Boolean(poller) };
