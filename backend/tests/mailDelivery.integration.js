// Real mail_outbox SQL against a DISPOSABLE MariaDB database; only the SMTP transport and the
// ticket PDF renderer are stubbed (in-memory). No SMTP server, provider or production data is
// contacted. Refuses to run unless it targets the isolated MariaDB on 127.0.0.1:13317.
// Run: node tests/mailDelivery.integration.js
require('dotenv').config();
const assert = require('node:assert/strict'), crypto = require('node:crypto'), mysql = require('mysql2/promise');
if (process.env.DB_HOST !== '127.0.0.1' || process.env.DB_PORT !== '13317') { console.error('Refusing to run: use the isolated test database on 127.0.0.1:13317 (DB_HOST=127.0.0.1 DB_PORT=13317).'); process.exit(2); }
const DB_PREFIX = 'tf_maildelivery_test_';
process.env.DB_NAME = `${DB_PREFIX}${Date.now()}_${process.pid}`;
process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
process.env.SETTINGS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

// ---- external provider stubs -------------------------------------------------------------
const script = [], accepted = [], attemptedIds = [];
let sendCalls = 0, streamPlugin = null;
require('nodemailer').createTransport = () => ({
  close() {}, use(step, fn) { if (step === 'stream') streamPlugin = fn; },
  async sendMail(message) {
    sendCalls++; attemptedIds.push(message.messageId);
    const stream = { readableDidRead: false };
    const mail = { data: message, message: { createReadStream: () => stream } };
    await new Promise(resolve => streamPlugin(mail, resolve));
    const step = script.shift();
    if (step) return step({ message, stream: () => mail.message.createReadStream() });
    accepted.push(message);
    return { accepted: [message.to.address], rejected: [], messageId: message.messageId };
  },
});
const pdfCalls = [];
let pdfBehaviour = null;
const realPdf = require('../services/ticketPdf');
require.cache[require.resolve('../services/ticketPdf')].exports = async (...args) => { pdfCalls.push(1); return pdfBehaviour ? pdfBehaviour() : realPdf(...args); };

const db = require('../config/db'), delivery = require('../services/mailDelivery'), mailer = require('../services/mailer');
const Studio = require('../models/Studio'), defaults = require('../services/studioDefaults');
const { migrateTenant } = require('../saas/provision');
const org = { id: 1, slug: 'legacy', db_name: db.database, is_legacy: true };
const run = fn => db.run(org, fn);

const connectTimeout = () => Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT', command: 'CONN', timeoutType: 'CONNECT_TIMEOUT' });
const socketTimeoutAfterData = ({ stream }) => { stream().readableDidRead = true; throw Object.assign(new Error('Timeout'), { code: 'ETIMEDOUT', command: 'CONN', timeoutType: 'SOCKET_TIMEOUT' }); };
const smtpSettings = enabled => ({ enabled, host: 'smtp.fixture.test', port: 587, encryption: 'none', username: '', from_name: 'Fixture', from_email: 'tickets@fixture.test', reply_to: '', password_encrypted: '' });

let seq = 0, total = 0;
const pass = message => { total++; console.log('PASS ' + message); };
async function row(id) { const [[r]] = await db.query('SELECT *,TIMESTAMPDIFF(SECOND,NOW(),next_attempt_at) wait FROM mail_outbox WHERE id=?', [id]); return r; }
const makeDue = id => db.query('UPDATE mail_outbox SET next_attempt_at=DATE_SUB(NOW(), INTERVAL 1 SECOND) WHERE id=?', [id]);
async function order() {
  seq++;
  const [e] = await db.query('INSERT INTO events(title,slug,start_datetime,status) VALUES (?,?,?,?)', ['Fixture ' + seq, 'fixture-' + seq, '2035-01-01 12:00:00', 'published']);
  const [t] = await db.query('INSERT INTO ticket_types(event_id,name,price,quantity) VALUES (?,?,?,?)', [e.insertId, 'General', 100, 10]);
  const [o] = await db.query("INSERT INTO orders(event_id,booking_ref,customer_name,email,phone,total_amount,status) VALUES (?,?,?,?,?,?,'paid')", [e.insertId, 'TKT-FIX' + seq, 'Buyer ' + seq, `buyer${seq}@fixture.test`, '9876543210', 100]);
  await db.query('INSERT INTO tickets(order_id,ticket_type_id,ticket_code,attendee_name) VALUES (?,?,?,?)', [o.insertId, t.insertId, 'TCK-FIX-' + seq, 'Guest ' + seq]);
  return o.insertId;
}
async function enqueue(orderId, eventKey = 'booking_confirmed') {
  const conn = await db.getConnection();
  try { await mailer.enqueue(conn, orderId, eventKey); } finally { conn.release(); }
  const [[job]] = await db.query('SELECT * FROM mail_outbox WHERE order_id=? AND event_key=?', [orderId, eventKey]);
  return job;
}
// Orders, tickets, events/ticket types and every wallet/payment/payout table must stay untouched.
async function protectedChecksum() {
  const [tables] = await db.query("SELECT TABLE_NAME n FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND (TABLE_NAME IN ('orders','tickets','order_attendees','ticket_types','events') OR TABLE_NAME REGEXP 'wallet|payment|payout')");
  const [sums] = await db.query('CHECKSUM TABLE ' + tables.map(t => '`' + t.n + '`').join(','));
  return JSON.stringify(sums.map(s => [s.Table, s.Checksum]));
}
async function drain() { await mailer.processOutbox(); }
const consoleLines = [];
const realWarn = console.warn, realError = console.error;
console.warn = (...a) => consoleLines.push(a.join(' ')); console.error = (...a) => consoleLines.push(a.join(' '));

(async () => {
  await migrateTenant(db.database);
  await run(async () => {
    await Studio.saveSetting('smtp', smtpSettings(true));
    await Studio.saveSetting('brand', { ...(await Studio.getSetting('brand')), site_url: 'https://tickets.fixture.test', company_name: 'Fixture' });
    const templateConfig = JSON.stringify(defaults.email);
    await db.query("INSERT INTO design_templates(kind,name,event_key,config_json,active) VALUES ('email','Booking confirmed','booking_confirmed',?,1) ON DUPLICATE KEY UPDATE config_json=VALUES(config_json),active=1", [templateConfig]);
    delivery.policy.persistRetryDelaysMs = [0, 0, 0];

    // Migration 036 is additive and re-runnable.
    const migrationSql = require('node:fs').readFileSync(require('node:path').join(__dirname, '../migrations/036_mail_delivery_retry.sql'), 'utf8');
    const raw = await mysql.createConnection({ ...db.options, database: db.database, multipleStatements: true });
    try { await raw.query(migrationSql); await raw.query(migrationSql); } finally { await raw.end(); }
    const [[index]] = await db.query("SELECT COUNT(*) n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='mail_outbox' AND INDEX_NAME='idx_mail_due'");
    assert.equal(index.n, 3);
    pass('migration 036 re-runs cleanly and adds the due-job index');

    // ---- pre-connection timeout: retried with delay, delivered exactly once, same Message-ID ----
    {
      const orderId = await order(), job = await enqueue(orderId);
      const before = await protectedChecksum();
      script.push(() => { throw connectTimeout(); });
      await drain();
      let r = await row(job.id);
      assert.equal(r.status, 'pending'); assert.equal(r.attempts, 1); assert.equal(r.delivery_class, 'transient'); assert.equal(r.delivery_reason, 'smtp_connect_timeout');
      assert.ok(r.wait >= 50 && r.wait <= 61, 'first backoff is about a minute, got ' + r.wait);
      assert.match(r.error_message, /retried automatically \(attempt 1 of 5\)/);
      const calls = sendCalls; await drain(); assert.equal(sendCalls, calls, 'not due yet: no new attempt');
      await makeDue(job.id); await drain();
      r = await row(job.id);
      assert.equal(r.status, 'sent'); assert.equal(r.attempts, 2); assert.equal(r.next_attempt_at, null); assert.equal(r.delivery_class, null); assert.equal(r.error_message, null);
      assert.equal(accepted.length, 1); assert.equal(accepted[0].to.address, `buyer${seq}@fixture.test`);
      assert.equal(attemptedIds.at(-1), attemptedIds.at(-2), 'stable Message-ID across retries'); assert.equal(r.message_id, attemptedIds.at(-1));
      const calls2 = sendCalls; await drain(); assert.equal(sendCalls, calls2);
      assert.equal(await protectedChecksum(), before);
      const retryLog = JSON.parse(consoleLines.find(l => l.startsWith('Mail delivery will retry')).slice('Mail delivery will retry '.length));
      assert.equal(retryLog.reason, 'smtp_connect_timeout'); assert.equal(retryLog.code, 'ETIMEDOUT'); assert.equal(retryLog.retry_in_seconds, 60);
      pass('pre-connection timeout is rescheduled with backoff and delivered exactly once; financial tables unchanged');
    }

    // ---- permanent SMTP rejection: failed, no retry, log carries no address ----
    {
      const orderId = await order(), job = await enqueue(orderId), before = await protectedChecksum();
      script.push(() => { throw Object.assign(new Error('Recipient rejected: 550 5.1.1 <buyer@fixture.test> no such user'), { code: 'EENVELOPE', command: 'RCPT TO', response: '550 5.1.1 <buyer@fixture.test> no such user', responseCode: 550 }); });
      await drain();
      const r = await row(job.id), calls = sendCalls;
      assert.equal(r.status, 'failed'); assert.equal(r.delivery_class, 'permanent'); assert.equal(r.next_attempt_at, null); assert.equal(r.attempts, 1);
      assert.equal(r.error_message, 'Delivery failed. Verify SMTP settings and recipient, then retry.');
      await makeDue(job.id); await drain(); assert.equal(sendCalls, calls);
      const failure = consoleLines.filter(l => l.startsWith('Mail delivery failed')).at(-1);
      assert.doesNotMatch(failure, /buyer|@/); assert.equal(JSON.parse(failure.slice('Mail delivery failed '.length)).smtp_code, 550);
      assert.equal(await protectedChecksum(), before);
      pass('permanent 5xx rejection stays failed, is never retried automatically and is logged without addresses');
    }

    // ---- ambiguous timeout after DATA started: manual review, never retried ----
    {
      const orderId = await order(), job = await enqueue(orderId);
      script.push(socketTimeoutAfterData);
      await drain();
      let r = await row(job.id), calls = sendCalls;
      assert.equal(r.status, 'failed'); assert.equal(r.delivery_class, 'ambiguous'); assert.equal(r.next_attempt_at, null);
      await makeDue(job.id); await drain(); await drain(); assert.equal(sendCalls, calls); assert.equal(accepted.filter(m => m.to.address === `buyer${seq}@fixture.test`).length, 0);
      pass('timeout after DATA began is left for manual review and never auto-retried');
      // The very same socket timeout before DATA is provably unsent and retried (the production incident shape).
      const second = await enqueue(await order());
      script.push(() => { throw Object.assign(new Error('Timeout'), { code: 'ETIMEDOUT', command: 'CONN', timeoutType: 'SOCKET_TIMEOUT' }); });
      await drain();
      r = await row(second.id); assert.equal(r.status, 'pending'); assert.equal(r.delivery_reason, 'smtp_connection_lost');
      await makeDue(second.id); await drain(); assert.equal((await row(second.id)).status, 'sent');
      pass('socket timeout before DATA is retried and then delivered');
    }

    // ---- DB failure after SMTP acceptance never reschedules or duplicates ----
    {
      const realQuery = db.query; let failures = 1;
      db.query = (...args) => (failures > 0 && /SET status='sent'/.test(String(args[0]))) ? (failures--, Promise.reject(Object.assign(new Error('simulated outage'), { code: 'PROTOCOL_CONNECTION_LOST' }))) : realQuery(...args);
      try {
        const job = await enqueue(await order()), n = accepted.length;
        await drain();
        assert.equal(accepted.length, n + 1); assert.equal((await row(job.id)).status, 'sent', 'bounded persistence retry recorded the acceptance');
        const stuck = await enqueue(await order()); failures = 99;
        await drain();
        let r = await row(stuck.id);
        assert.equal(accepted.length, n + 2); assert.equal(r.status, 'sending'); assert.equal(r.attempts, 1); assert.equal(r.next_attempt_at, null);
        failures = 0;
        await drain(); await drain(); assert.equal(accepted.length, n + 2, 'no duplicate while the outcome is unrecorded');
        await db.query('UPDATE mail_outbox SET updated_at=DATE_SUB(NOW(), INTERVAL 10 MINUTE) WHERE id=?', [stuck.id]);
        await drain(); r = await row(stuck.id);
        assert.equal(r.status, 'failed'); assert.equal(r.delivery_class, 'interrupted'); assert.equal(accepted.length, n + 2, 'swept to manual review, still no resend');
        assert.ok(consoleLines.some(l => l.startsWith('Mail accepted but not recorded') && l.includes('"job":' + stuck.id)));
        assert.equal(await delivery.retryNow(job.id), false, 'sent jobs cannot be retried');
      } finally { db.query = realQuery; }
      pass('database failure after SMTP acceptance cannot enqueue a duplicate send');
    }

    // ---- retry exhaustion, then manual retry with a fresh budget ----
    {
      const job = await enqueue(await order()), before = sendCalls;
      for (let i = 1; i <= 5; i++) { script.push(() => { throw connectTimeout(); }); if (i > 1) await makeDue(job.id); await drain(); }
      let r = await row(job.id);
      assert.equal(sendCalls - before, 5); assert.equal(r.status, 'failed'); assert.equal(r.attempts, 5); assert.equal(r.delivery_class, 'transient'); assert.equal(r.next_attempt_at, null);
      assert.match(r.error_message, /after 5 attempts/);
      assert.deepEqual([1, 2, 3, 4].map(n => 0 + delivery.backoffSeconds(n)), [60, 120, 240, 480]);
      await makeDue(job.id); await drain(); assert.equal(sendCalls - before, 5, 'exhausted jobs stop');
      assert.equal(await delivery.retryNow(job.id), true);
      r = await row(job.id);
      assert.equal(r.status, 'pending'); assert.equal(r.attempts, 0); assert.equal(r.next_attempt_at, null); assert.equal(r.delivery_class, null); assert.equal(r.delivery_reason, null); assert.equal(r.error_message, null);
      await drain(); assert.equal((await row(job.id)).status, 'sent');
      // A job waiting out its backoff is expedited without touching its attempt count.
      const waiting = await enqueue(await order()); script.push(() => { throw connectTimeout(); }); await drain();
      assert.equal(await delivery.retryNow(waiting.id), true);
      r = await row(waiting.id); assert.equal(r.status, 'pending'); assert.equal(r.attempts, 1); assert.equal(r.next_attempt_at, null);
      await drain(); assert.equal((await row(waiting.id)).status, 'sent');
      pass('retries are bounded at 5 attempts; manual retry restores a fresh budget and leaves sent jobs alone');
    }

    // ---- disabled template / disabled delivery: skipped and never resurrected ----
    {
      await db.query("UPDATE design_templates SET active=0 WHERE event_key='booking_confirmed'");
      const job = await enqueue(await order()), calls = sendCalls;
      assert.equal(job.status, 'skipped'); await drain(); assert.equal(sendCalls, calls);
      await db.query("UPDATE design_templates SET active=1 WHERE event_key='booking_confirmed'");
      await Studio.saveSetting('smtp', smtpSettings(false));
      const offJob = await enqueue(await order()); assert.equal(offJob.status, 'skipped');
      await Studio.saveSetting('smtp', smtpSettings(true));
      await drain(); await drain();
      assert.equal((await row(job.id)).status, 'skipped'); assert.equal((await row(offJob.id)).status, 'skipped'); assert.equal(sendCalls, calls);
      // Disabled between enqueue and delivery: skipped by the worker, still no retry scheduling.
      const pending = await enqueue(await order());
      await db.query("UPDATE design_templates SET active=0 WHERE event_key='booking_confirmed'"); await drain();
      const r = await row(pending.id); assert.equal(r.status, 'skipped'); assert.equal(r.next_attempt_at, null); assert.equal(r.delivery_class, null); assert.equal(sendCalls, calls);
      await db.query("UPDATE design_templates SET active=1 WHERE event_key='booking_confirmed'"); await drain();
      assert.equal((await row(pending.id)).status, 'skipped');
      pass('disabled templates and disabled delivery stay skipped, never auto-resurrected');
    }

    // ---- concurrent claims: exactly one winner, not-due jobs unclaimable ----
    {
      const job = await enqueue(await order());
      const results = await Promise.all(Array.from({ length: 8 }, () => delivery.claim(job.id)));
      assert.equal(results.filter(Boolean).length, 1);
      let r = await row(job.id); assert.equal(r.status, 'sending'); assert.equal(r.attempts, 1);
      const later = await enqueue(await order());
      await db.query('UPDATE mail_outbox SET next_attempt_at=DATE_ADD(NOW(), INTERVAL 1 HOUR) WHERE id=?', [later.id]);
      assert.equal(await delivery.claim(later.id), false);
      assert.deepEqual((await delivery.dueJobs(50)).map(j => j.id).filter(id => id === later.id), []);
      await db.query("UPDATE mail_outbox SET status='skipped' WHERE id IN (?,?)", [job.id, later.id]); // leave nothing due
      pass('concurrent claims have a single winner and future-dated retries are not claimed');
    }

    // ---- transient PDF renderer failure before sending is retried; nothing reaches SMTP meanwhile ----
    {
      await db.query("UPDATE design_templates SET config_json=? WHERE event_key='booking_confirmed'", [JSON.stringify({ ...defaults.email, attach_ticket_pdf: true })]);
      const job = await enqueue(await order()), calls = sendCalls, before = await protectedChecksum();
      let busy = true;
      pdfBehaviour = () => { if (busy) { busy = false; throw Object.assign(new Error('Ticket previews are busy. Please try again.'), { statusCode: 503, retryable: true, retryReason: 'ticket_pdf_busy' }); } return Buffer.from('%PDF-1.4 fixture'); };
      await drain();
      let r = await row(job.id);
      assert.equal(r.status, 'pending'); assert.equal(r.delivery_reason, 'ticket_pdf_busy'); assert.equal(sendCalls, calls);
      await makeDue(job.id); await drain();
      r = await row(job.id); assert.equal(r.status, 'sent'); assert.equal(sendCalls, calls + 1);
      assert.equal(await protectedChecksum(), before);
      assert.ok(accepted.at(-1).attachments.some(f => /^ticket-TCK-FIX-.*\.pdf$/.test(f.filename)));
      // A deterministic render failure is not retried.
      const broken = await enqueue(await order()); pdfBehaviour = () => { throw new Error('Ticket design is too tall to print.'); };
      await drain(); r = await row(broken.id); assert.equal(r.status, 'failed'); assert.equal(r.delivery_class, 'permanent'); assert.equal(sendCalls, calls + 1);
      pdfBehaviour = null;
      await db.query("UPDATE design_templates SET config_json=? WHERE event_key='booking_confirmed'", [templateConfig]);
      // (checksum equality was asserted right after the retried send above)
      pass('busy ticket renderer is retried before any SMTP contact; deterministic render errors stay failed');
    }

    // ---- organizer new-booking alert uses the same bookkeeping ----
    {
      const orderId = await order();
      const template = { title: 'New booking {{booking_ref}}', body: '<p>Booking {{booking_ref}} by {{customer_name}}</p>', email_template: '5' };
      await db.query("INSERT INTO mail_outbox(order_id,event_key,recipient_key,recipient_email,recipient_name,template_snapshot,status) VALUES (?,?,?,?,?,?,'pending')", [orderId, 'admin_booking_arrived', 'admin', 'organizer@fixture.test', 'Organizer', JSON.stringify({ admin_template: template })]);
      const [[job]] = await db.query("SELECT * FROM mail_outbox WHERE order_id=? AND event_key='admin_booking_arrived'", [orderId]);
      script.push(() => { throw connectTimeout(); }); await drain();
      let r = await row(job.id); assert.equal(r.status, 'pending'); assert.equal(r.delivery_reason, 'smtp_connect_timeout');
      await makeDue(job.id); const n = accepted.length; await drain();
      r = await row(job.id); assert.equal(r.status, 'sent'); assert.equal(r.attempts, 2); assert.equal(accepted.length, n + 1); assert.equal(accepted.at(-1).to.address, 'organizer@fixture.test');
      pass('organizer alert is retried and recorded through the shared outbox bookkeeping');
    }
  });
  console.log(`\n${total} mail delivery checks passed.`);
})().catch(error => { console.warn = realWarn; console.error = realError; console.error('FAIL', error); process.exitCode = 1; })
  .finally(async () => {
    console.warn = realWarn; console.error = realError;
    mailer.resetPools();
    await db.end().catch(() => {});
    if (process.env.DB_NAME.startsWith(DB_PREFIX)) {
      const admin = await mysql.createConnection({ ...db.options, database: undefined });
      try { await admin.query('DROP DATABASE IF EXISTS `' + process.env.DB_NAME + '`'); } finally { await admin.end(); }
    }
  });
