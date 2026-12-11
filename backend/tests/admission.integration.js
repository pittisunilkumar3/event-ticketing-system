// Run only on an isolated MariaDB instance (127.0.0.1:13317). Fixtures only; no real bookings, mail or providers.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const authTokens = require('../services/authTokens');
if (process.env.DB_HOST !== '127.0.0.1' || process.env.DB_PORT !== '13317') throw new Error('Use the isolated test database on 127.0.0.1:13317.');
process.env.DB_NAME = `tf_admission_${process.pid}_${Date.now()}`;
process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
process.env.SETTINGS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
process.env.NODE_ENV = 'production';
process.env.PUBLIC_SITE_URL = 'http://localhost:5173';
delete process.env.BASE_DOMAIN;
const db = require('../config/db');
const {migrateTenant, migratePlatform, sqlName} = require('../saas/provision');
const owned = [db.database];
let server;
const pass = name => console.log('PASS ' + name);
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const MIGRATION = '035_deployed_schema.sql';

async function columns(table, column) {
  const [rows] = await db.query('SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?', [table, column]);
  return rows.length === 1;
}
async function financialSnapshot() {
  const [orders] = await db.query('SELECT id,event_id,booking_ref,total_amount,status,payment_method,currency FROM orders ORDER BY id');
  const [tickets] = await db.query('SELECT id,order_id,ticket_code,status,checked_in_at FROM tickets ORDER BY id');
  const [wallets] = await db.query("SELECT COUNT(*) n FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('event_wallets','booking_payments')");
  const payments = wallets[0].n ? (await db.query('SELECT * FROM booking_payments ORDER BY id'))[0] : [];
  return JSON.stringify({orders, tickets, payments});
}

(async () => {
  const passwordHash = await bcrypt.hash('Admission-fixture-2026', 4);
  await migrateTenant(db.database);
  await migratePlatform();
  const tenants = [];
  for (const suffix of ['a', 'b']) {
    const name = db.database + '_' + suffix;
    owned.push(name);
    await migrateTenant(name);
    const slug = 'admission-' + suffix;
    const [created] = await db.platform.query("INSERT INTO organizations(name,slug,db_name,owner_email,status,event_balance) VALUES (?,?,?,'owner@fixture.test','active',5)", ['Admission ' + suffix, slug, name]);
    const org = {id: created.insertId, name: 'Admission ' + suffix, slug, db_name: name, status: 'active', is_legacy: false};
    await db.run(org, async () => {
      await db.query("INSERT INTO admins(id,name,email,password_hash,role) VALUES (1,'Owner','owner@fixture.test',?,'super_admin'),(2,'Manager','manager@fixture.test',?,'staff'),(3,'Scanner','scanner@fixture.test',?,'scanner')", [passwordHash, passwordHash, passwordHash]);
      for (const [id, email] of [[1, 'owner@fixture.test'], [2, 'manager@fixture.test'], [3, 'scanner@fixture.test']]) await require('../saas/loginDirectory').sync(db, id, email);
    });
    const token = id => authTokens.organizer({id, password_hash: passwordHash}, org.id);
    tenants.push({org, path: '/api/o/' + slug, owner: token(1), staff: token(2), scanner: token(3)});
  }
  const [a, b] = tenants;
  server = require('../server').listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  async function request(path, {method = 'GET', body, token, status = 200} = {}) {
    const response = await fetch(base + path, {method, headers: {'Content-Type': 'application/json', ...(token ? {Authorization: 'Bearer ' + token} : {})}, body: body === undefined ? undefined : JSON.stringify(body)});
    const json = await response.json();
    assert.equal(response.status, status, path + ': ' + JSON.stringify(json));
    return json;
  }

  // ---- Schema from migrations alone -------------------------------------------------------
  await db.run(a.org, async () => {
    assert(await columns('events', 'admin_notify_email'));
    assert(await columns('bulk_emails', 'template_json'));
    assert(await columns('bulk_email_recipients', 'name'));
  });
  const created = (await request(a.path + '/admin/events', {method: 'POST', token: a.owner, status: 201, body: {title: 'Fresh Org Event', start_datetime: '2035-03-01 10:00', end_datetime: '2035-03-01 18:00', status: 'published', admin_notify_email: 'notify@fixture.test'}})).data.event;
  assert.equal(created.admin_notify_email, 'notify@fixture.test');
  await db.run(a.org, async () => {
    const [bulk] = await db.query("INSERT INTO bulk_emails(subject,created_by,template_json) VALUES ('Fresh campaign',1,'{}')");
    await db.query("INSERT INTO bulk_email_recipients(bulk_id,email,name,status) VALUES (?,'guest@fixture.test','Guest','pending')", [bulk.insertId]);
  });
  const campaigns = (await request(a.path + '/admin/bulk-emails', {token: a.owner})).data.campaigns;
  assert.equal(campaigns.length, 1);
  assert.equal(campaigns[0].total, 1);
  pass('fresh tenant created from migrations alone can create events and list bulk campaigns');

  // ---- Fixture events, tickets and a financial snapshot ------------------------------------
  const codes = {};
  await db.run(a.org, async () => {
    await db.query("INSERT INTO events(id,title,slug,venue,city,start_datetime,end_datetime,status) VALUES (101,'Gate Event','gate','Hall','Hyd','2035-01-01 09:00:00','2035-01-02 18:00:00','published'),(102,'Other Event','other','Hall','Hyd','2035-01-01 09:00:00','2035-01-02 18:00:00','published'),(103,'Draft Event','draft-gate','Hall','Hyd','2035-01-01 09:00:00','2035-01-02 18:00:00','draft'),(104,'Archived Event','archived-gate','Hall','Hyd','2035-01-01 09:00:00','2035-01-02 18:00:00','published')");
    await db.query('UPDATE events SET archived_at=NOW() WHERE id=104');
    await db.query("INSERT INTO ticket_types(id,event_id,name,price,quantity,sold,is_active,min_per_order,max_per_order) VALUES (101,101,'General',50,100,0,1,1,10),(102,102,'General',50,100,0,1,1,10),(103,103,'General',50,100,0,1,1,10),(104,104,'General',50,100,0,1,1,10)");
    const Ticket = require('../models/Ticket');
    let n = 0;
    async function issue(key, {event = 101, type = event, status = 'paid', method = 'razorpay_live', ticketStatus = 'valid'} = {}) {
      n++;
      await db.query('INSERT INTO orders(id,event_id,booking_ref,customer_name,email,phone,total_amount,status,payment_method,currency,checkout_request_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?)', [n, event, 'TKT-FIX' + String(n).padStart(5, '0'), 'Fixture Buyer', 'buyer@fixture.test', '9876543210', 50, status, method, 'INR', hash('admission-' + key)]);
      const ticket = await Ticket.create({order_id: n, ticket_type_id: type, attendee_name: 'Guest ' + key, design_snapshot: {layout: 'classic'}}, db);
      if (ticketStatus !== 'valid') await db.query('UPDATE tickets SET status=? WHERE id=?', [ticketStatus, ticket.id]);
      codes[key] = ticket.ticket_code;
    }
    await issue('good');
    await issue('race');
    await issue('used', {ticketStatus: 'checked_in'});
    await issue('wrongEvent', {event: 102});
    await issue('draft', {event: 103});
    await issue('archived', {event: 104});
    await issue('unpaid', {status: 'pending'});
    await issue('refunded', {status: 'refunded'});
    await issue('orderCancelled', {status: 'cancelled'});
    await issue('ticketCancelled', {ticketStatus: 'cancelled'});
    await issue('mock', {method: 'mock'});
    await issue('razorpayTest', {method: 'razorpay_test'});
  });
  const before = await db.run(a.org, financialSnapshot);

  // ---- Migration reruns preserve every record ----------------------------------------------
  await db.run(a.org, () => db.query('DELETE FROM migrations WHERE name=?', [MIGRATION]));
  await migrateTenant(a.org.db_name);
  const after = await db.run(a.org, async () => {
    const [[event]] = await db.query("SELECT admin_notify_email FROM events WHERE id=?", [created.id]);
    const [[campaign]] = await db.query('SELECT COUNT(*) n FROM bulk_emails');
    const [[recipient]] = await db.query('SELECT COUNT(*) n FROM bulk_email_recipients');
    assert.equal(event.admin_notify_email, 'notify@fixture.test');
    assert.equal(campaign.n, 1);
    assert.equal(recipient.n, 1);
    return financialSnapshot();
  });
  assert.equal(after, before);
  // A legacy tenant that predates the columns/tables gets them without touching bookings.
  await db.run(b.org, async () => {
    await db.query("INSERT INTO events(id,title,slug,venue,city,start_datetime,status) VALUES (1,'Legacy event','legacy','Hall','Hyd','2035-01-01 09:00:00','published')");
    await db.query('ALTER TABLE events DROP COLUMN admin_notify_email');
    await db.query('DROP TABLE bulk_email_recipients');
    await db.query('DROP TABLE bulk_emails');
    await db.query('DELETE FROM migrations WHERE name=?', [MIGRATION]);
  });
  await migrateTenant(b.org.db_name);
  await migrateTenant(b.org.db_name);
  await db.run(b.org, async () => {
    assert(await columns('events', 'admin_notify_email'));
    assert(await columns('bulk_email_recipients', 'name'));
    const [[row]] = await db.query("SELECT title FROM events WHERE id=1");
    assert.equal(row.title, 'Legacy event');
  });
  await request(b.path + '/admin/bulk-emails', {token: b.owner});
  pass('035 migration is additive and idempotent on fresh, repeated and legacy tenants with orders/tickets unchanged');

  // ---- Web admission parity with the scanner core ------------------------------------------
  async function raw(path, body, token) {
    const response = await fetch(base + path, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token}, body: JSON.stringify(body)});
    return {status: response.status, json: await response.json()};
  }
  const refusals = {used: 'already_used', wrongEvent: 'wrong_event', draft: 'event_unavailable', archived: 'event_unavailable', unpaid: 'unpaid', refunded: 'cancelled', orderCancelled: 'cancelled', ticketCancelled: 'cancelled', mock: 'test_ticket', razorpayTest: 'test_ticket'};
  for (const [key, reason] of Object.entries(refusals)) {
    const event = {draft: 103, archived: 104}[key] || 101;
    const viaWeb = await raw(a.path + '/admin/tickets/checkin', {ticket_code: codes[key], event_id: event}, a.owner);
    const viaScanner = await raw(a.path + '/admin/scanner/checkin', {ticket_code: codes[key], event_id: event}, a.owner);
    assert.equal(viaWeb.status, 409, key);
    assert.equal(viaWeb.json.success, false);
    assert.equal(viaWeb.json.data.reason, reason, key);
    assert.equal(viaWeb.json.data.reason, viaScanner.json.data.reason);
    assert.equal(viaWeb.json.message, viaScanner.json.data.message);
  }
  const unknown = await raw(a.path + '/admin/tickets/checkin', {ticket_code: 'TCK-AAAA-BBBB-CCCC', event_id: 101}, a.owner);
  assert.equal(unknown.status, 404);
  const {ALL_EVENTS_ID} = require('../services/scanner');
  for (const body of [{ticket_code: codes.good}, {ticket_code: codes.good, event_id: 'abc'}, {ticket_code: codes.good, event_id: 0}, {ticket_code: codes.good, event_id: ALL_EVENTS_ID}, {event_id: 101}, {ticket_code: 'not-a-code', event_id: 101}, {ticket_code: ['TCK'], event_id: 101}]) {
    assert.equal((await raw(a.path + '/admin/tickets/checkin', body, a.owner)).status, 400, JSON.stringify(body));
  }
  const [[untouched]] = await db.run(a.org, () => db.query("SELECT COUNT(*) n FROM tickets WHERE status='checked_in'"));
  assert.equal(untouched.n, 1); // only the fixture that was already used
  pass('web check-in refuses wrong event, draft/archived, unpaid/refunded/cancelled/test and used tickets exactly like the scanner');

  const ok = await raw(a.path + '/admin/tickets/checkin', {ticket_code: codes.good, event_id: 101}, a.owner);
  assert.equal(ok.status, 200);
  assert.equal(ok.json.success, true);
  assert.equal(ok.json.data.reason, 'checked_in');
  for (const field of ['ticket_code', 'status', 'checked_in_at', 'order_status', 'customer_name', 'email', 'event_title', 'event_start', 'type_name', 'booking_ref', 'venue', 'city', 'attendee_answers']) assert.notEqual(ok.json.data.ticket[field], undefined, field);
  assert.equal(ok.json.data.ticket.status, 'checked_in');
  const again = await raw(a.path + '/admin/tickets/checkin', {ticket_code: codes.good, event_id: 101}, a.owner);
  assert.equal(again.status, 409);
  assert.equal(again.json.data.reason, 'already_used');
  assert.equal(again.json.data.ticket.status, 'checked_in');
  pass('eligible ticket is admitted once and keeps the response fields consumed by the check-in screen');

  const attempts = await Promise.all(Array.from({length: 10}, (_, index) => raw(a.path + '/admin/tickets/checkin', {ticket_code: codes.race, event_id: 101}, index % 2 ? a.owner : a.staff)));
  assert.equal(attempts.filter(r => r.status === 200).length, 1);
  assert.equal(attempts.filter(r => r.status === 409).length, 9);
  assert(attempts.filter(r => r.status === 409).every(r => ['already_used', 'changed'].includes(r.json.data.reason)));
  const concurrentScanner = await Promise.all(Array.from({length: 6}, () => raw(a.path + '/admin/scanner/checkin', {ticket_code: codes.used, event_id: 101}, a.scanner)));
  assert(concurrentScanner.every(r => r.status === 409));
  pass('concurrent web attempts produce exactly one winner');

  // ---- Tenant and role boundaries ---------------------------------------------------------
  assert.equal((await raw(a.path + '/admin/tickets/checkin', {ticket_code: codes.good, event_id: 101}, a.staff)).status, 409);
  assert.equal((await raw(a.path + '/admin/tickets/checkin', {ticket_code: codes.good, event_id: 101}, a.scanner)).status, 403);
  assert.equal((await raw(a.path + '/admin/scanner/verify', {ticket_code: codes.good, event_id: 101}, a.scanner)).status, 200);
  assert.equal((await raw(a.path + '/admin/tickets/checkin', {ticket_code: codes.good, event_id: 101}, b.owner)).status, 403);
  await request(a.path + '/admin/tickets/checkin', {method: 'POST', body: {ticket_code: codes.good, event_id: 101}, status: 401});
  const [[bTickets]] = await db.run(b.org, () => db.query('SELECT COUNT(*) n FROM tickets'));
  assert.equal(bTickets.n, 0);
  const events = (await request(a.path + '/admin/scanner/events', {token: a.owner})).data.events.map(e => e.title);
  assert(events.includes('Gate Event') && events.includes('Other Event'));
  assert(!events.includes('Draft Event') && !events.includes('Archived Event'));
  pass('check-in enforces tenant isolation and role access; selectable events are only open published events');
  console.log('Admission integration passed.');
})().catch(error => {console.error(error); process.exitCode = 1;}).finally(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await db.end();
  const connection = await mysql.createConnection(db.options);
  try { for (const name of owned.reverse()) { assert(/^tf_admission_\d+_\d+(?:_[ab])?$/.test(name)); await connection.query('DROP DATABASE IF EXISTS ' + sqlName(name)); } }
  finally { await connection.end(); }
});
