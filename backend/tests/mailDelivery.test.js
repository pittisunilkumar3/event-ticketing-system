// Unit tests only: no database, no network. The SMTP transport is a stub.
// Run: node --test tests/mailDelivery.test.js
const test = require('node:test'), assert = require('node:assert/strict');
const nodemailer = require('nodemailer');
const delivery = require('../services/mailDelivery');
const mailer = require('../services/mailer');

const smtp = { enabled: true, host: 'smtp.fixture.test', port: 587, encryption: 'none', from_email: 'tickets@fixture.test', from_name: 'Fixture', username: '' };
const rendered = { subject: 'Hello', html: '<p>Hi</p>' };
const trackedProbe = stream => ({ tracked: true, stream });
const smtpError = (props, probe) => delivery.tag(Object.assign(new Error(props.message || 'smtp failure'), props), 'smtp', probe);

test.after(() => { mailer.resetPools(); return require('../config/db').end(); });

test('provably unsent SMTP failures are transient', () => {
  const cases = [
    [{ code: 'ETIMEDOUT', command: 'CONN', timeoutType: 'CONNECT_TIMEOUT', message: 'Connection timeout' }, 'smtp_connect_timeout'],
    [{ code: 'ETIMEDOUT', command: 'CONN', timeoutType: 'GREETING_TIMEOUT', message: 'Greeting never received' }, 'smtp_connect_timeout'],
    [{ code: 'ETIMEDOUT', command: 'CONN', timeoutType: 'UPGRADE_TIMEOUT', message: 'TLS handshake timed out' }, 'smtp_connect_timeout'],
    [{ code: 'ETIMEDOUT', command: 'CONN', message: 'Connection timeout' }, 'smtp_connect_timeout'], // older nodemailer without timeoutType
    [{ code: 'ECONNECTION', originalCode: 'ECONNREFUSED', command: 'CONN', message: 'connect ECONNREFUSED' }, 'smtp_connect_refused'],
    [{ code: 'EDNS', originalCode: 'EAI_AGAIN', command: 'CONN', message: 'getaddrinfo EAI_AGAIN' }, 'smtp_dns_temporary'],
    [{ code: 'EENVELOPE', command: 'MAIL FROM', responseCode: 451, response: '451 4.3.0 try later' }, 'smtp_temporary_reject'],
    [{ code: 'ECONNECTION', command: 'CONN', responseCode: 421, response: '421 4.7.0 busy' }, 'smtp_temporary_reject'],
    [{ code: 'EAUTH', command: 'AUTH PLAIN', responseCode: 454, response: '454 4.7.0 Too many login attempts' }, 'smtp_temporary_reject'],
    [{ code: 'EMESSAGE', command: 'DATA', responseCode: 452, response: '452 4.3.1 insufficient storage' }, 'smtp_temporary_reject'],
    [{ code: 'EENVELOPE', command: 'RCPT TO', rejectedErrors: [{ responseCode: 450 }], message: "Can't send mail - all recipients were rejected" }, 'smtp_temporary_reject'],
  ];
  for (const [props, reason] of cases) {
    assert.deepEqual(delivery.classify(smtpError(props)), { kind: 'transient', reason }, JSON.stringify(props));
  }
});

test('a socket timeout is retryable only while no message data was started', () => {
  const timeout = { code: 'ETIMEDOUT', command: 'CONN', timeoutType: 'SOCKET_TIMEOUT', message: 'Timeout' };
  assert.deepEqual(delivery.classify(smtpError(timeout, trackedProbe(null))), { kind: 'transient', reason: 'smtp_connection_lost' });
  assert.deepEqual(delivery.classify(smtpError(timeout, trackedProbe({ readableDidRead: false }))), { kind: 'transient', reason: 'smtp_connection_lost' });
  assert.deepEqual(delivery.classify(smtpError(timeout, trackedProbe({ readableDidRead: true }))), { kind: 'ambiguous', reason: 'smtp_outcome_unknown' });
  assert.equal(delivery.classify(smtpError(timeout, delivery.createProbe())).kind, 'ambiguous'); // untracked transport: never guess
  assert.equal(delivery.classify(smtpError(timeout)).kind, 'ambiguous');
  const reset = { code: 'ECONNECTION', command: 'CONN', message: 'Connection closed unexpectedly' };
  assert.equal(delivery.classify(smtpError(reset, trackedProbe({ readableDidRead: true }))).kind, 'ambiguous');
  assert.equal(delivery.classify(smtpError(reset, trackedProbe(null))).kind, 'transient');
});

test('configuration, address and 5xx failures are permanent; unknown errors during sending are ambiguous', () => {
  const permanent = [
    { code: 'EAUTH', command: 'AUTH PLAIN', responseCode: 535, response: '535 5.7.8 bad credentials' },
    { code: 'EENVELOPE', command: 'RCPT TO', responseCode: 550, response: '550 5.1.1 no such user' },
    { code: 'EENVELOPE', command: 'RCPT TO', rejectedErrors: [{ responseCode: 450 }, { responseCode: 550 }] },
    { code: 'EMESSAGE', command: 'DATA', responseCode: 554 },
    { code: 'EDNS', originalCode: 'ENOTFOUND', command: 'CONN' },
    { code: 'EAUTH', command: 'AUTH PLAIN' },
    { code: 'ETLS', command: 'CONN', message: 'self-signed certificate' },
    { code: 'EREJECTED', message: 'SMTP server rejected the recipient.' },
    { code: 'EENVELOPE', command: 'RCPT TO', responseCode: 503, response: '503 5.5.1 bad sequence of commands' }, // no automatic retry for 503
    { code: 'EPROTOCOL', command: 'MAIL FROM', responseCode: 500, response: '500 5.5.2 syntax error' },
  ];
  for (const props of permanent) assert.equal(delivery.classify(smtpError(props)).kind, 'permanent', JSON.stringify(props));
  assert.equal(delivery.classify(smtpError({ message: 'Simulated failure' })).kind, 'ambiguous');
  assert.equal(delivery.classify(smtpError({ code: 'EREJECTED', smtpPartial: true })).kind, 'ambiguous');
  assert.equal(delivery.classify(delivery.tag(new Error('Email delivery is disabled.'), 'pre_send')).kind, 'permanent');
});

test('errors before anything reaches SMTP are retried only when explicitly retryable', () => {
  const busy = Object.assign(new Error('Ticket previews are busy. Please try again.'), { statusCode: 503, retryable: true, retryReason: 'ticket_pdf_busy' });
  assert.deepEqual(delivery.classify(busy), { kind: 'transient', reason: 'ticket_pdf_busy' });
  assert.deepEqual(delivery.classify(Object.assign(new Error('x'), { name: 'TimeoutError' })), { kind: 'transient', reason: 'ticket_pdf_timeout' });
  assert.deepEqual(delivery.classify(Object.assign(new Error('deadlock'), { code: 'ER_LOCK_DEADLOCK' })), { kind: 'transient', reason: 'database_transient' });
  assert.equal(delivery.classify(new Error('Ticket design is too tall to print.')).kind, 'permanent');
  assert.equal(delivery.classify(new Error('Ticket is missing for personal email.'), 'prepare').kind, 'permanent');
});

test('backoff doubles from the base delay and never exceeds the ceiling', () => {
  assert.deepEqual([1, 2, 3, 4].map(delivery.backoffSeconds), [60, 120, 240, 480]);
  assert.equal(delivery.backoffSeconds(5), 900);
  assert.equal(delivery.backoffSeconds(500), 900);
  assert.equal(delivery.policy.maxAttempts, 5);
});

test('state writes retry only transient database errors', async () => {
  const db = require('../config/db'), realQuery = db.query, savedDelays = delivery.policy.persistRetryDelaysMs;
  delivery.policy.persistRetryDelaysMs = [0, 0, 0];
  try {
    let calls = 0;
    db.query = async () => { calls++; throw Object.assign(new Error('Unknown column'), { code: 'ER_BAD_FIELD_ERROR' }); };
    await assert.rejects(delivery.recordSent(1, '<id@fixture>'), /Unknown column/);
    assert.equal(calls, 1, 'schema/query errors are thrown immediately');
    calls = 0;
    db.query = async () => { calls++; throw Object.assign(new Error('lost'), { code: 'PROTOCOL_CONNECTION_LOST' }); };
    await assert.rejects(delivery.recordSent(1, '<id@fixture>'), /lost/);
    assert.equal(calls, 3, 'connection errors use the bounded retry budget');
    calls = 0;
    db.query = async () => { calls++; if (calls < 3) throw Object.assign(new Error('deadlock'), { code: 'ER_LOCK_DEADLOCK' }); return [{ affectedRows: 1 }]; };
    await delivery.recordSent(1, '<id@fixture>');
    assert.equal(calls, 3);
  } finally { db.query = realQuery; delivery.policy.persistRetryDelaysMs = savedDelays; }
});

// A stub transport that behaves like nodemailer: runs the 'stream' plugin, exposes the message stream.
function stubTransport(behaviour) {
  const state = { plugin: null, sent: 0 };
  nodemailer.createTransport = () => ({
    close() {}, use(step, fn) { if (step === 'stream') state.plugin = fn; },
    async sendMail(message) {
      state.sent++;
      const stream = { readableDidRead: false };
      const mail = { data: message, message: { createReadStream: () => stream } };
      await new Promise(resolve => state.plugin(mail, resolve));
      return behaviour({ message, stream: () => mail.message.createReadStream() });
    },
  });
  mailer.resetPools();
  return state;
}

test('send() classifies by how far the message got, using the real stream plugin', async () => {
  const timeout = () => Object.assign(new Error('Timeout'), { code: 'ETIMEDOUT', command: 'CONN', timeoutType: 'SOCKET_TIMEOUT' });
  stubTransport(() => { throw timeout(); });
  const early = await mailer.send(smtp, 'guest@fixture.test', rendered, '<id@fixture>').catch(error => error);
  assert.deepEqual(delivery.classify(early), { kind: 'transient', reason: 'smtp_connection_lost' });

  stubTransport(({ stream }) => { stream().readableDidRead = true; throw timeout(); });
  const late = await mailer.send(smtp, 'guest@fixture.test', rendered, '<id@fixture>').catch(error => error);
  assert.equal(delivery.classify(late).kind, 'ambiguous');

  stubTransport(({ message }) => ({ accepted: [message.to.address], rejected: [], messageId: message.messageId }));
  assert.equal(await mailer.send(smtp, 'guest@fixture.test', rendered, '<ok@fixture>'), '<ok@fixture>');

  stubTransport(({ message }) => ({ accepted: [], rejected: [message.to.address], rejectedErrors: [{ responseCode: 550 }] }));
  assert.equal(delivery.classify(await mailer.send(smtp, 'guest@fixture.test', rendered, '<id@fixture>').catch(error => error)).kind, 'permanent');

  stubTransport(({ message }) => ({ accepted: [message.to.address], rejected: ['other@fixture.test'] }));
  assert.equal(delivery.classify(await mailer.send(smtp, 'guest@fixture.test', rendered, '<id@fixture>').catch(error => error)).kind, 'ambiguous');

  const state = stubTransport(() => { throw new Error('must not be reached'); });
  const disabled = await mailer.send({ ...smtp, enabled: false }, 'guest@fixture.test', rendered, '<id@fixture>').catch(error => error);
  assert.equal(delivery.classify(disabled).kind, 'permanent');
  const unconfigured = await mailer.send({ ...smtp, host: '' }, 'guest@fixture.test', rendered, '<id@fixture>').catch(error => error);
  assert.equal(delivery.classify(unconfigured).kind, 'permanent');
  assert.equal(state.sent, 0);
});

test('the real ticket PDF busy error is the retryable kind', async () => {
  // Fill both renderer slots with calls that stall on a missing image, then a third call is refused as busy.
  const ticketPdf = require('../services/ticketPdf');
  const slow = () => ticketPdf({ ticket_design: { logo: '/uploads/none-' + Math.random() + '.png' }, ticket_code: 'TCK-X' }).catch(() => {});
  const running = [slow(), slow()];
  const error = await ticketPdf({ ticket_code: 'TCK-X' }).catch(e => e);
  await Promise.all(running);
  assert.equal(error.retryable, true);
  assert.equal(error.statusCode, 503);
  assert.deepEqual(delivery.classify(error), { kind: 'transient', reason: 'ticket_pdf_busy' });
});
