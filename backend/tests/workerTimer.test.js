const test = require('node:test');
const assert = require('node:assert/strict');
const startWorkerTimer = require('../services/workerTimer');
const flush = () => new Promise(resolve => setImmediate(resolve));

test('shutdown waits for an active pass and prevents overlapping or later work', async t => {
  t.mock.timers.enable({apis:['setInterval']});
  let release, calls = 0, finished = false, stopped = false;
  const stop = startWorkerTimer(async () => {
    calls++;
    await new Promise(resolve => { release = resolve; });
    finished = true;
  }, 1000, error => { throw error; });
  t.mock.timers.tick(1000);
  await flush();
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(calls, 1);
  const draining = stop().then(() => { stopped = true; });
  await flush();
  assert.equal(stopped, false);
  release();
  await draining;
  assert.equal(finished, true);
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(calls, 1);
});

test('a failed pass is reported once and does not prevent a later successful pass', async t => {
  t.mock.timers.enable({apis:['setInterval']});
  let calls = 0;
  const failures = [];
  const stop = startWorkerTimer(async () => { if (++calls === 1) throw new Error('fixture failure'); }, 1000, error => failures.push(error.message));
  t.mock.timers.tick(1000);
  await flush();
  t.mock.timers.tick(1000);
  await flush();
  await stop();
  assert.equal(calls, 2);
  assert.deepEqual(failures, ['fixture failure']);
});
