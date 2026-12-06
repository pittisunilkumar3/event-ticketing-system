// Real nodemailer (pooled transport + the stream probe plugin) against a local fake SMTP server on
// 127.0.0.1. No database, no external network. Proves the classification the worker relies on:
// a timeout before DATA is provably unsent; after DATA it is ambiguous.
// Run: node --test tests/mailDelivery.smtp.test.js
const test = require('node:test'), assert = require('node:assert/strict');
const net = require('node:net');
const delivery = require('../services/mailDelivery');
const mailer = require('../services/mailer');

mailer.timeouts.connection = 1000; mailer.timeouts.greeting = 200; mailer.timeouts.socket = 500;
test.after(() => { mailer.resetPools(); return require('../config/db').end(); });

// modes: ok | silent_greeting | stall_rcpt | rcpt_451 | rcpt_550 | rcpt_503 | stall_data_cmd | stall_after_data | drop_after_data | data_451
function fakeSmtp(mode) {
  const state = { bodies: 0, commands: [], sockets: new Set() };
  const server = net.createServer(socket => {
    state.sockets.add(socket);
    socket.on('error', () => {}); socket.on('close', () => state.sockets.delete(socket));
    const reply = text => socket.writable && socket.write(text + '\r\n');
    let buffer = '', inData = false;
    if (mode !== 'silent_greeting') reply('220 fake.test ESMTP');
    const finishBody = () => {
      state.bodies++;
      if (mode === 'stall_after_data') return;
      if (mode === 'drop_after_data') return socket.destroy();
      reply(mode === 'data_451' ? '451 4.3.0 Temporary local problem' : '250 2.0.0 queued as FAKE');
    };
    const command = line => {
      state.commands.push(line.split(/[ :]/)[0].toUpperCase());
      if (/^EHLO/i.test(line)) return reply('250 fake.test');
      if (/^MAIL FROM/i.test(line)) return reply('250 2.1.0 OK');
      if (/^RCPT TO/i.test(line)) {
        if (mode === 'stall_rcpt') return;
        if (mode === 'rcpt_451') return reply('451 4.7.1 Try again later');
        if (mode === 'rcpt_550') return reply('550 5.1.1 No such user');
        if (mode === 'rcpt_503') return reply('503 5.5.1 Bad sequence of commands');
        return reply('250 2.1.5 OK');
      }
      if (/^DATA/i.test(line)) { if (mode === 'stall_data_cmd') return; inData = true; return reply('354 End data with <CR><LF>.<CR><LF>'); }
      if (/^RSET/i.test(line)) return reply('250 OK');
      if (/^QUIT/i.test(line)) { reply('221 Bye'); return socket.end(); }
      reply('250 OK');
    };
    socket.on('data', chunk => {
      buffer += chunk.toString('latin1');
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end < 0) { state.body = buffer; return; }
          state.body = buffer.slice(0, end); buffer = buffer.slice(end + 5); inData = false; finishBody();
        } else {
          const eol = buffer.indexOf('\r\n');
          if (eol < 0) return;
          const line = buffer.slice(0, eol); buffer = buffer.slice(eol + 2); command(line);
        }
      }
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, state, port: server.address().port })));
}
async function attempt(mode) {
  const fake = await fakeSmtp(mode);
  const smtp = { enabled: true, host: '127.0.0.1', port: fake.port, encryption: 'none', username: '', from_name: 'Fixture', from_email: 'tickets@fixture.test' };
  mailer.resetPools();
  try {
    const messageId = await mailer.send(smtp, 'guest@fixture.test', { subject: 'Hello', html: '<p>Hi</p>' }, '<real-' + mode + '@fixture.test>').then(id => ({ id }), error => ({ error }));
    return { ...messageId, state: fake.state };
  } finally {
    mailer.resetPools();
    for (const socket of fake.state.sockets) socket.destroy();
    await new Promise(resolve => fake.server.close(resolve));
  }
}

test('an accepted message returns its Message-ID and reaches the server exactly once', async () => {
  const { id, error, state } = await attempt('ok');
  assert.equal(error, undefined);
  assert.equal(id, '<real-ok@fixture.test>');
  assert.equal(state.bodies, 1);
  assert.match(state.body, /Message-ID: <real-ok@fixture\.test>/i);
});

test('a socket timeout before DATA is classified transient and the server never saw a message body', async () => {
  const { error, state } = await attempt('stall_rcpt');
  assert.ok(error, 'send must fail');
  assert.equal(error.code, 'ETIMEDOUT');
  assert.equal(delivery.probePhase(error.mailProbe), 'pre_data');
  assert.deepEqual(delivery.classify(error), { kind: 'transient', reason: 'smtp_connection_lost' });
  assert.equal(state.bodies, 0);
  assert.ok(!state.commands.includes('DATA'));
});

test('a socket timeout after the message body was sent is ambiguous (the server did receive it)', async () => {
  const { error, state } = await attempt('stall_after_data');
  assert.ok(error, 'send must fail');
  assert.equal(error.code, 'ETIMEDOUT');
  assert.equal(delivery.probePhase(error.mailProbe), 'data');
  assert.equal(delivery.classify(error).kind, 'ambiguous');
  assert.equal(state.bodies, 1, 'the server really holds a copy, so an automatic retry would duplicate');
});

test('connection dropped after DATA is ambiguous; a DATA command that never gets its 354 reply is provably unsent', async () => {
  const dropped = await attempt('drop_after_data');
  assert.ok(dropped.error);
  assert.equal(delivery.probePhase(dropped.error.mailProbe), 'data');
  assert.equal(delivery.classify(dropped.error).kind, 'ambiguous');
  assert.equal(dropped.state.bodies, 1);
  // nodemailer reads the message stream only after the server's 354 reply, so with no 354 not a byte
  // of the message was transmitted: the server holds no copy and a retry cannot duplicate.
  const stalled = await attempt('stall_data_cmd');
  assert.ok(stalled.error);
  assert.equal(stalled.state.bodies, 0);
  assert.ok(stalled.state.commands.includes('DATA'));
  assert.equal(delivery.probePhase(stalled.error.mailProbe), 'pre_data');
  assert.equal(delivery.classify(stalled.error).kind, 'transient');
});

test('explicit SMTP replies: 4xx is transient even after DATA; 5xx including 503 is permanent', async () => {
  const early = await attempt('rcpt_451');
  assert.equal(early.error.responseCode, 451);
  assert.deepEqual(delivery.classify(early.error), { kind: 'transient', reason: 'smtp_temporary_reject' });
  assert.equal(early.state.bodies, 0);
  const afterBody = await attempt('data_451');
  assert.equal(afterBody.error.responseCode, 451);
  assert.deepEqual(delivery.classify(afterBody.error), { kind: 'transient', reason: 'smtp_temporary_reject' });
  assert.equal(afterBody.state.bodies, 1);
  for (const [mode, code] of [['rcpt_550', 550], ['rcpt_503', 503]]) {
    const { error } = await attempt(mode);
    assert.equal(error.responseCode, code);
    assert.equal(delivery.classify(error).kind, 'permanent', mode);
  }
});

test('connection failures before any SMTP conversation are transient', async () => {
  const silent = await attempt('silent_greeting');
  assert.ok(silent.error);
  // Which timer fires first (greeting vs socket) is scheduling; either way nothing was sent.
  const verdict = delivery.classify(silent.error);
  assert.equal(verdict.kind, 'transient');
  assert.ok(['smtp_connect_timeout', 'smtp_connection_lost'].includes(verdict.reason), verdict.reason);
  assert.equal(silent.state.bodies, 0);
  assert.deepEqual(silent.state.commands, []);
  // Reserve a port, release it, and connect to nothing.
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  mailer.resetPools();
  const refused = await mailer.send({ enabled: true, host: '127.0.0.1', port, encryption: 'none', username: '', from_email: 'tickets@fixture.test' }, 'guest@fixture.test', { subject: 'Hello', html: '<p>Hi</p>' }, '<refused@fixture.test>').catch(error => error);
  assert.deepEqual(delivery.classify(refused), { kind: 'transient', reason: 'smtp_connect_refused' });
});
