'use strict';
// Delivery bookkeeping for mail_outbox: failure classification, bounded persistent
// backoff and the SQL that moves a job between states. Loading this module has no
// side effects (no timers, no workers).
//
// A failed attempt is one of:
//   transient  - provably NOT accepted by any SMTP server (connect/DNS/greeting/TLS-setup
//                failures, a connection lost before the DATA command, an explicit 4xx
//                reply, a retryable pre-send render failure). Rescheduled with backoff
//                up to policy.maxAttempts attempts in total, then left failed.
//   permanent  - configuration, address or 5xx rejection. Stays failed, retried only by hand.
//   ambiguous  - the message may already have been accepted (connection lost or timed out
//                once DATA had started, unknown error while sending, partial accept).
//                Stays failed for manual review; it is never retried automatically.
// A message the SMTP server accepted is never an error: callers mark the attempt
// 'accepted' in control flow, so a database failure while recording it cannot reschedule
// (and therefore cannot duplicate) the send.
const db = require('../config/db');

const policy = {
  maxAttempts: 5,            // total attempts including the first one
  baseDelaySeconds: 60,      // delay after attempt 1; doubles each time
  maxDelaySeconds: 900,      // hard ceiling for any single delay
  persistRetryDelaysMs: [0, 250, 1000], // tries for each state write that must not be lost
};

const MESSAGES = {
  permanent: 'Delivery failed. Verify SMTP settings and recipient, then retry.',
  ambiguous: 'Delivery outcome is uncertain. Check the recipient before retrying.',
  interrupted: 'Delivery interrupted. Check the recipient before retrying.',
};
const REASON_TEXT = {
  smtp_connect_timeout: 'the mail server did not answer in time',
  smtp_connect_refused: 'the mail server refused the connection',
  smtp_dns_temporary: 'the mail server name could not be looked up',
  smtp_connection_lost: 'the connection to the mail server dropped',
  smtp_temporary_reject: 'the mail server asked us to try again later',
  ticket_pdf_busy: 'the ticket PDF renderer was busy',
  ticket_pdf_timeout: 'the ticket PDF renderer timed out',
  database_transient: 'the database was briefly unavailable',
};

const PRE_CONNECT_TIMEOUTS = new Set(['CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT']);
const NETWORK_CODES = new Set(['ETIMEDOUT', 'ECONNECTION', 'ESOCKET', 'ECONNRESET', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH']);
const PERMANENT_CODES = new Set(['EAUTH', 'ENOAUTH', 'EOAUTH2', 'ECONFIG', 'EENVELOPE', 'EMESSAGE', 'EREJECTED', 'EDISABLED', 'EREQUIRETLS', 'EPROXY', 'EFILEACCESS', 'EURLACCESS']);
const DNS_PERMANENT = new Set(['ENOTFOUND', 'ENODATA', 'EBADNAME', 'EBADFAMILY']);
// Connection-level / contention errors worth repeating. Schema, syntax and constraint errors are not.
const DB_TRANSIENT = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'ER_CON_COUNT_ERROR', 'ER_SERVER_SHUTDOWN', 'PROTOCOL_CONNECTION_LOST', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE']);
const isTransientDb = error => Boolean(error) && (DB_TRANSIENT.has(error.code) || error.fatal === true);

// Tracks how far one message got on the wire. The plugin below records the message
// stream nodemailer creates for the send; nodemailer only starts reading it after the
// server's 354 reply to DATA, so "never read" proves that no message content was
// transmitted (a DATA command that was never answered included).
function createProbe() { return { tracked: false, stream: null }; }
function trackStream(mail, done) {
  const probe = mail.data && mail.data.tfProbe;
  if (probe && mail.message && typeof mail.message.createReadStream === 'function') {
    probe.tracked = true;
    const create = mail.message.createReadStream.bind(mail.message);
    mail.message.createReadStream = (...args) => { probe.stream = create(...args); return probe.stream; };
  }
  done();
}
// 'pre_data' | 'data' | 'unknown'
function probePhase(probe) {
  if (!probe || !probe.tracked) return 'unknown';
  if (!probe.stream) return 'pre_data';
  return probe.stream.readableDidRead === false ? 'pre_data' : 'data';
}
// Marks where an error came from so classification does not depend on message text.
function tag(error, stage, probe) {
  const target = error instanceof Error ? error : new Error(String(error));
  target.mailStage = stage;
  if (probe) target.mailProbe = probe;
  return target;
}

function verdict(kind, reason) { return { kind, reason }; }
function classifySmtp(error) {
  const code = error.code;
  const origin = error.originalCode;
  const responseCode = Number(error.responseCode) || 0;
  if (error.smtpPartial) return verdict('ambiguous', 'smtp_partial_accept');
  // A reply code is a definitive answer from the server about this command.
  if (responseCode >= 400 && responseCode < 500) return verdict('transient', 'smtp_temporary_reject');
  if (responseCode >= 500 && responseCode < 600) return verdict('permanent', 'smtp_permanent_reject');
  if (Array.isArray(error.rejectedErrors) && error.rejectedErrors.length) {
    const codes = error.rejectedErrors.map(item => Number(item && item.responseCode) || 0);
    if (codes.every(item => item >= 400 && item < 500)) return verdict('transient', 'smtp_temporary_reject');
    return verdict('permanent', 'smtp_recipient_rejected');
  }
  if (code === 'EDNS') {
    return DNS_PERMANENT.has(origin) ? verdict('permanent', 'smtp_host_not_found') : verdict('transient', 'smtp_dns_temporary');
  }
  if (PRE_CONNECT_TIMEOUTS.has(error.timeoutType)) return verdict('transient', 'smtp_connect_timeout');
  if (code === 'ETIMEDOUT' && /^(Connection timeout|Greeting never received|TLS handshake timed out)/.test(String(error.message))) return verdict('transient', 'smtp_connect_timeout');
  if (origin === 'ECONNREFUSED' || (code === 'ECONNREFUSED')) return verdict('transient', 'smtp_connect_refused');
  if (code === 'ETLS') {
    return /closed unexpectedly/i.test(String(error.message)) && probePhase(error.mailProbe) === 'pre_data'
      ? verdict('transient', 'smtp_connection_lost') : verdict('permanent', 'smtp_tls_failed');
  }
  if (PERMANENT_CODES.has(code)) return verdict('permanent', code === 'EAUTH' ? 'smtp_auth_failed' : 'smtp_not_deliverable');
  if (NETWORK_CODES.has(code) || NETWORK_CODES.has(origin)) {
    return probePhase(error.mailProbe) === 'pre_data' ? verdict('transient', 'smtp_connection_lost') : verdict('ambiguous', 'smtp_outcome_unknown');
  }
  return verdict('ambiguous', 'smtp_outcome_unknown');
}
// Returns {kind:'transient'|'permanent'|'ambiguous', reason}. `stage` is the stage the
// caller was in: 'prepare' (nothing handed to SMTP yet) or 'sending'. Errors raised by
// mailer.send() carry their own mailStage.
function classify(error, stage) {
  const e = error && typeof error === 'object' ? error : new Error(String(error));
  const where = e.mailStage || (stage === 'sending' ? 'smtp' : 'prepare');
  if (where === 'pre_send') return verdict('permanent', 'smtp_not_configured');
  if (where === 'smtp') return classifySmtp(e);
  // Nothing was handed to an SMTP server yet, so a retryable failure here is always safe to repeat.
  if (e.retryable === true) return verdict('transient', e.retryReason || 'retryable_error');
  if (e.name === 'TimeoutError') return verdict('transient', 'ticket_pdf_timeout');
  if (isTransientDb(e)) return verdict('transient', 'database_transient');
  return verdict('permanent', 'render_failed');
}

function backoffSeconds(attempts) {
  const n = Math.max(1, Number(attempts) || 1);
  return Math.min(policy.maxDelaySeconds, policy.baseDelaySeconds * 2 ** Math.min(n - 1, 20));
}

// Identifier-like values only (codes, commands). Free text from errors is never logged:
// provider replies and messages can contain addresses or credentials.
const token = value => (typeof value === 'string' && /^[A-Za-z0-9_. -]{1,40}$/.test(value) ? value : null);
function safeFields(job, error, kind, reason, attemptNo) {
  const enhanced = String((error && error.response) || '').match(/\b[245]\.\d{1,3}\.\d{1,3}\b/);
  return {
    job: job.id, event: job.event_key, attempt: attemptNo, kind, reason,
    code: token(error && error.code), command: token(error && error.command),
    smtp_code: Number((error && error.responseCode) || 0) || null, enhanced: enhanced ? enhanced[0] : null,
  };
}

// Retries only connection/contention errors; deterministic schema, query or constraint errors throw at once.
async function persist(sql, params) {
  let last;
  for (const delay of policy.persistRetryDelaysMs) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    try { return await db.query(sql, params); } catch (error) {
      if (!isTransientDb(error)) throw error;
      last = error;
    }
  }
  throw last;
}

const CLEAR = 'next_attempt_at=NULL,delivery_class=NULL,delivery_reason=NULL';
const due = "status='pending' AND (next_attempt_at IS NULL OR next_attempt_at<=NOW())";

// Sending rows that stopped without a recorded outcome may or may not have been delivered.
async function sweepInterrupted() {
  await db.query("UPDATE mail_outbox SET status='failed',error_message=?,next_attempt_at=NULL,delivery_class='interrupted',delivery_reason='interrupted_while_sending' WHERE status='sending' AND updated_at < DATE_SUB(NOW(), INTERVAL 5 MINUTE)", [MESSAGES.interrupted]);
}
async function dueJobs(limit = 5) {
  const [jobs] = await db.query(`SELECT * FROM mail_outbox WHERE ${due} ORDER BY id LIMIT ?`, [limit]);
  return jobs;
}
// Atomic: of any number of concurrent claimers only one gets true. Rechecks that the job is due.
async function claim(id) {
  const [result] = await db.query(`UPDATE mail_outbox SET status='sending',attempts=attempts+1 WHERE id=? AND ${due}`, [id]);
  return result.affectedRows === 1;
}
function recordSent(id, messageId) {
  return persist(`UPDATE mail_outbox SET status='sent',message_id=?,error_message=NULL,${CLEAR} WHERE id=?`, [messageId, id]);
}
function recordSkipped(id, message) {
  return persist(`UPDATE mail_outbox SET status='skipped',error_message=?,${CLEAR} WHERE id=?`, [message, id]);
}
// Records a failed attempt; returns {action:'retry'|'failed', ...verdict}.
async function recordFailure(job, error, stage) {
  const attemptNo = Number(job.attempts || 0) + 1;
  const { kind, reason } = classify(error, stage);
  const fields = safeFields(job, error, kind, reason, attemptNo);
  if (kind === 'transient' && attemptNo < policy.maxAttempts) {
    const delay = backoffSeconds(attemptNo);
    const message = `Delivery will be retried automatically (attempt ${attemptNo} of ${policy.maxAttempts}): ${REASON_TEXT[reason] || 'temporary problem'}.`;
    await persist("UPDATE mail_outbox SET status='pending',error_message=?,next_attempt_at=DATE_ADD(NOW(), INTERVAL ? SECOND),delivery_class='transient',delivery_reason=? WHERE id=?", [message, delay, reason, job.id]);
    console.warn('Mail delivery will retry', JSON.stringify({ ...fields, retry_in_seconds: delay }));
    return { action: 'retry', kind, reason, delay };
  }
  const message = kind === 'transient'
    ? `Delivery failed after ${attemptNo} attempts (${REASON_TEXT[reason] || 'temporary problem'}). Verify SMTP settings and recipient, then retry.`
    : MESSAGES[kind];
  await persist("UPDATE mail_outbox SET status='failed',error_message=?,next_attempt_at=NULL,delivery_class=?,delivery_reason=? WHERE id=?", [message, kind, reason, job.id]);
  console.error('Mail delivery failed', JSON.stringify(fields));
  return { action: 'failed', kind, reason };
}
// Operator retry: failed/skipped jobs restart with a fresh attempt budget; a job waiting
// for its backoff is made due immediately. Sent and in-flight jobs are never touched.
async function retryNow(id) {
  const [restarted] = await db.query(`UPDATE mail_outbox SET status='pending',error_message=NULL,attempts=0,${CLEAR} WHERE id=? AND status IN ('failed','skipped')`, [id]);
  if (restarted.affectedRows) return true;
  const [expedited] = await db.query("UPDATE mail_outbox SET next_attempt_at=NULL WHERE id=? AND status='pending' AND next_attempt_at IS NOT NULL", [id]);
  return expedited.affectedRows > 0;
}

module.exports = { policy, classify, backoffSeconds, createProbe, trackStream, probePhase, tag, sweepInterrupted, dueJobs, claim, recordSent, recordSkipped, recordFailure, retryNow };
