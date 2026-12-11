// Run only on an isolated MariaDB instance (127.0.0.1:13317). Razorpay and SMTP never leave this
// process: the provider is a fake behind global.fetch and no mail is ever delivered.
//
// Late-capture recovery matrix. Every case drives the real services (booking creation, expiry, fulfil,
// verify, resume, webhooks, sweep, refund, archive) against the isolated database and asserts what a
// customer, organizer or ledger would see. Callback bursts exceed the five-connection tenant pool
// to prove event-lock serialization cannot starve transactional email queuing.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');
const { setTimeout: sleep } = require('node:timers/promises');
if (process.env.DB_HOST !== '127.0.0.1' || process.env.DB_PORT !== '13317') throw new Error('Use the isolated test database on 127.0.0.1:13317.');
process.env.DB_NAME = `tf_late_payment_${process.pid}_${Date.now()}`;
process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
process.env.SETTINGS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
process.env.RAZORPAY_LIVE_ONLY = 'false';
delete process.env.BASE_DOMAIN;
require('nodemailer').createTransport = () => ({ close() {}, async sendMail() { throw new Error('Late payment recovery must never deliver mail itself.'); } });
const db = require('../config/db');
const { migrateTenant, migratePlatform, sqlName } = require('../saas/provision');
const paymentSettings = require('../saas/paymentSettings');
const bookingPayments = require('../services/bookingPayments');
const coupons = require('../services/coupons');
const udyam = require('../services/udyam');
const archiveBookings = require('../services/archiveBookings');

const nativeFetch = global.fetch;
const owned = [db.database];
const KEY_SECRET = 'fixture-key';
const providerOrders = new Map();
const providerPayments = new Map();
const providerRefunds = [];
const malformedRefundLists = new Set();
const calls = [];
let refundPosts = 0;
global.fetch = async (url, options = {}) => {
  const address = String(url);
  if (!address.startsWith('https://api.razorpay.com/v1/')) throw new Error('Unexpected external request in late payment fixture: ' + address);
  const path = address.split('/v1/')[1];
  const method = options.method || 'GET';
  calls.push(method + ' ' + path);
  let match;
  if (path === 'orders' && method === 'POST') {
    const order = { ...JSON.parse(options.body), id: 'order_late_' + (providerOrders.size + 1), status: 'created' };
    providerOrders.set(order.id, order);
    return Response.json(order);
  }
  if ((match = /^orders\/([^/]+)\/payments$/.exec(path))) return Response.json({ items: [...providerPayments.values()].filter(row => row.order_id === match[1]) });
  if ((match = /^orders\/([^/]+)$/.exec(path))) return Response.json(providerOrders.get(match[1]));
  if ((match = /^payments\/([^/]+)\/refunds$/.exec(path))) return Response.json(malformedRefundLists.has(match[1]) ? { entity: 'collection' } : { entity: 'collection', items: providerRefunds.filter(row => row.payment_id === match[1]) });
  if ((match = /^payments\/([^/]+)\/refund$/.exec(path)) && method === 'POST') {
    refundPosts++;
    const created = { id: 'rfnd_late_' + providerRefunds.length, payment_id: match[1], amount: JSON.parse(options.body).amount, status: 'processed' };
    providerRefunds.push(created);
    return Response.json(created);
  }
  if ((match = /^payments\/([^/]+)$/.exec(path))) return Response.json(providerPayments.get(match[1]));
  if ((match = /^refunds\/([^/]+)$/.exec(path))) return Response.json(providerRefunds.find(row => row.id === match[1]));
  throw new Error('Unexpected payment fixture request: ' + path);
};

let org, config, groups = 0;
const inOrg = fn => db.run(org, fn);
const rows = async (sql, args) => (await inOrg(() => db.query(sql, args)))[0];
const one = async (sql, args) => (await rows(sql, args))[0];
const sold = async typeId => Number((await one('SELECT sold FROM ticket_types WHERE id=?', [typeId])).sold);
const orderStatus = async orderId => (await one('SELECT status FROM orders WHERE id=?', [orderId])).status;
const paymentOf = async orderId => (await db.platform.query('SELECT * FROM booking_payments WHERE organization_id=? AND order_id=?', [org.id, orderId]))[0][0];
const audits = async (paymentId, action = 'payment.review') => (await db.platform.query('SELECT details_json FROM platform_audit WHERE organization_id=? AND action=? ORDER BY id', [org.id, action]))[0].map(row => JSON.parse(row.details_json)).filter(entry => entry.booking_payment_id === paymentId);
const lapse = orderId => db.platform.query('UPDATE booking_payments SET expires_at=DATE_SUB(NOW(),INTERVAL 1 SECOND) WHERE organization_id=? AND order_id=?', [org.id, orderId]);
const listCalls = booking => calls.filter(call => call === 'GET orders/' + booking.providerOrderId + '/payments').length;

const form = { title: 'Attendee details', enabled: true, attendee_mode: 'fields', fields: [{ id: 'f_name', type: 'name', label: 'Full name', required: true, width: 12, maxLength: 150 }, { id: 'f_email', type: 'email', label: 'Email', required: true, width: 12, maxLength: 150 }] };
let nextEvent = 9300;
// One isolated event per case keeps stock and claim assertions exact.
async function makeEvent({ quantities = [10], price = 50 } = {}) {
  const id = ++nextEvent;
  await inOrg(async () => {
    await db.query("INSERT INTO events(id,title,slug,venue,city,start_datetime,end_datetime,status) VALUES (?,?,?,'Fixture Hall','Hyderabad','2035-01-01 09:00:00','2035-01-02 18:00:00','published')", [id, 'Late recovery ' + id, 'late-recovery-' + id]);
    await db.query('INSERT INTO event_registration_forms(event_id,config_json,revision) VALUES (?,?,1)', [id, JSON.stringify(form)]);
  });
  const types = [];
  for (const [index, quantity] of quantities.entries()) {
    const [created] = await inOrg(() => db.query('INSERT INTO ticket_types(event_id,name,price,quantity,sold,is_active,min_per_order,max_per_order) VALUES (?,?,?,?,0,1,1,10)', [id, 'Pass ' + (index + 1), price, quantity]));
    types.push(created.insertId);
  }
  return { id, types };
}
const person = (tag, index = 0, extra = {}, email = `${tag}-${index + 1}@fixture.test`) => ({ registration_answers: { f_name: `Late Guest ${tag} ${index + 1}`, f_email: email }, ...extra });
const people = (tag, count, extra = () => ({})) => Array.from({ length: count }, (_, index) => person(tag, index, extra(index)));
async function book(event, lines, extra = {}) {
  const request_key = crypto.randomUUID();
  const body = { event_id: event.id, contact_source: 'attendee', request_key, form_revision: 1, ...extra, items: lines.map(line => ({ ticket_type_id: line.type, qty: line.people.length, form_version: 'event:1:ticket:0', attendees: line.people })) };
  const result = await inOrg(() => bookingPayments.create(body, request_key));
  assert.equal(result.paid, false);
  return { request_key, orderId: result.order.id, providerOrderId: result.payment.order_id, event, types: lines.map(line => line.type) };
}
const makeCoupon = async (event, { student = false, limit, perEmail, types = [event.types[0]] } = {}) => {
  const code = 'LATE-' + crypto.randomBytes(3).toString('hex').toUpperCase();
  await inOrg(() => coupons.save({ code, kind: 'fixed', value: '10', event_id: event.id, ticket_scope: 'selected', ticket_type_ids: types, enabled: true, student_fields: student, usage_limit: limit, per_email_limit: perEmail }));
  return code;
};
const capture = (booking, overrides = {}) => {
  const providerOrder = providerOrders.get(booking.providerOrderId);
  providerOrder.status = 'paid';
  const entity = { id: 'pay_late_' + crypto.randomBytes(6).toString('hex'), order_id: providerOrder.id, status: 'captured', captured: true, amount: providerOrder.amount, currency: providerOrder.currency, ...overrides };
  providerPayments.set(entity.id, entity);
  return entity;
};
const proofFor = entity => ({ razorpay_order_id: entity.order_id, razorpay_payment_id: entity.id, razorpay_signature: crypto.createHmac('sha256', KEY_SECRET).update(entity.order_id + '|' + entity.id).digest('hex') });
const settledOk = results => results.forEach(result => assert.equal(result.status, 'fulfilled', String(result.reason?.stack || result.reason)));
// Every delivery channel for one captured payment: fulfil, both webhooks, verify, status/resume.
// `http: false` skips verify and resume, which refuse an archived booking after the transaction commits.
async function deliver(booking, entity, { http = true } = {}) {
  const webhook = name => bookingPayments.webhookEvent({ event: name, payload: { payment: { entity } } }, config);
  return Promise.allSettled([
    inOrg(() => bookingPayments.fulfill(entity, config)),
    webhook('payment.captured'),
    http ? inOrg(() => bookingPayments.verify(booking.request_key, proofFor(entity))) : webhook('order.paid'),
    webhook('order.paid'),
    http ? inOrg(() => bookingPayments.resume(booking.request_key)) : inOrg(() => bookingPayments.fulfill(entity, config)),
    inOrg(() => bookingPayments.fulfill(entity, config)),
    webhook('payment.captured'),
    http ? inOrg(() => bookingPayments.resume(booking.request_key)) : webhook('order.paid'),
  ]);
}
const state = async booking => ({
  payment: await paymentOf(booking.orderId),
  order: await one('SELECT * FROM orders WHERE id=?', [booking.orderId]),
  tickets: await rows('SELECT id,status,attendee_id,ticket_code FROM tickets WHERE order_id=? ORDER BY id', [booking.orderId]),
  wallet: await rows('SELECT entry_type,amount FROM event_wallet_entries WHERE order_id=? ORDER BY id', [booking.orderId]),
  mail: await rows('SELECT event_key,recipient_key,status FROM mail_outbox WHERE order_id=? ORDER BY event_key,recipient_key', [booking.orderId]),
  redemption: await rows('SELECT status FROM coupon_redemptions WHERE order_id=?', [booking.orderId]),
  students: await rows('SELECT student_id FROM event_student_registrations WHERE order_id=?', [booking.orderId]),
  udyam: await rows('SELECT udyam_number FROM event_udyam_registrations WHERE order_id=?', [booking.orderId]),
  stock: await Promise.all(booking.event.types.map(sold)),
});
const mailKeys = async booking => Object.fromEntries((await rows('SELECT event_key,COUNT(*) n FROM mail_outbox WHERE order_id=? GROUP BY event_key', [booking.orderId])).map(row => [row.event_key, Number(row.n)]));
async function replayUnchanged(booking, entity, options) {
  const before = await state(booking);
  settledOk(await deliver(booking, entity, options));
  await bookingPayments.sweep();
  assert.deepEqual(await state(booking), before);
}
async function expireNow(booking) {
  await lapse(booking.orderId);
  await bookingPayments.expire(await paymentOf(booking.orderId));
  assert.equal((await paymentOf(booking.orderId)).status, 'expired');
  assert.equal(await orderStatus(booking.orderId), 'cancelled');
}
// A late capture that cannot be reinstated: held for manual review with the reasons recorded,
// nothing issued, credited or refunded, and nothing reserved on the way.
async function assertReview(booking, entity, codes) {
  const payment = await paymentOf(booking.orderId);
  assert.equal(payment.status, 'review');
  assert.equal(payment.provider_payment_id, entity.id);
  assert.equal(await orderStatus(booking.orderId), 'cancelled');
  assert.deepEqual(await rows('SELECT id FROM tickets WHERE order_id=?', [booking.orderId]), []);
  assert.deepEqual(await rows('SELECT id FROM event_wallet_entries WHERE order_id=?', [booking.orderId]), []);
  const entries = await audits(payment.id);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].reason, 'late_capture');
  assert.equal(entries[0].payment_id, entity.id);
  assert.match(entries[0].message, /manually/);
  assert.deepEqual(entries[0].blockers.map(blocker => blocker.code).sort(), [...codes].sort());
  assert.equal(refundPosts, 0, 'Exceptional late captures wait for a person; no automatic refund');
  return entries[0];
}
async function scenario(name, fn) { await fn(); groups++; console.log('PASS ' + name); }

(async () => {
  await migrateTenant(db.database);
  await migratePlatform();
  const name = db.database + '_a';
  owned.push(name);
  await migrateTenant(name);
  const [created] = await db.platform.query("INSERT INTO organizations(name,slug,db_name,owner_email,status,event_balance) VALUES ('Late payments','late-payments',?,'owner@fixture.test','active',3)", [name]);
  org = { id: created.insertId, name: 'Late payments', slug: 'late-payments', db_name: name, status: 'active', is_legacy: false };
  await inOrg(async () => {
    await require('../models/Studio').initialize();
    await require('../models/EmailTemplate').seedMissing('admin');
    await require('../models/Studio').saveSetting('smtp', { enabled: true, host: 'fixture.invalid', port: 587, encryption: 'none', from_email: 'tickets@fixture.test', from_name: 'Late payment fixture' });
  });
  await paymentSettings.save({ mode: 'test', key_id: 'rzp_test_late', key_secret: KEY_SECRET, webhook_secret: 'fixture-hook' }, 1);
  config = await paymentSettings.get();

  await scenario('a capture after expiry reinstates the same booking with its original amounts, snapshots, stock, one wallet credit and one mail set', async () => {
    const event = await makeEvent();
    const [type] = event.types;
    const booking = await book(event, [{ type, people: people('s1', 2) }]);
    const reserved = await one('SELECT design_json,email_snapshot FROM booking_reserved_items WHERE order_id=?', [booking.orderId]);
    const attendees = await rows('SELECT id,name FROM order_attendees WHERE order_id=? ORDER BY position', [booking.orderId]);
    const { status: _status, updated_at: _updated, ...orderBefore } = await one('SELECT * FROM orders WHERE id=?', [booking.orderId]);
    assert.equal(await sold(type), 2);
    await expireNow(booking);
    assert.equal(await sold(type), 0);
    const entity = capture(booking);
    settledOk(await deliver(booking, entity));

    const payment = await paymentOf(booking.orderId);
    assert.equal(payment.status, 'paid');
    assert.equal(payment.provider_payment_id, entity.id);
    assert.equal(payment.provider_order_id, booking.providerOrderId);
    const { status, updated_at, ...orderAfter } = await one('SELECT * FROM orders WHERE id=?', [booking.orderId]);
    assert.equal(status, 'paid');
    assert.deepEqual(orderAfter, orderBefore);
    const tickets = await rows('SELECT * FROM tickets WHERE order_id=? ORDER BY id', [booking.orderId]);
    assert.equal(tickets.length, 2);
    assert.deepEqual(tickets.map(ticket => ticket.status), ['valid', 'valid']);
    assert.deepEqual(tickets.map(ticket => ticket.attendee_id).sort(), attendees.map(row => row.id).sort());
    assert.deepEqual(tickets.map(ticket => ticket.attendee_name).sort(), attendees.map(row => row.name).sort());
    for (const ticket of tickets) {
      assert.deepEqual(JSON.parse(ticket.design_snapshot), JSON.parse(reserved.design_json));
      assert.deepEqual(JSON.parse(ticket.email_snapshot), JSON.parse(reserved.email_snapshot));
    }
    assert.equal(await sold(type), 2);
    assert.deepEqual(await rows('SELECT entry_type,amount FROM event_wallet_entries WHERE order_id=?', [booking.orderId]), [{ entry_type: 'booking', amount: '100.00' }]);
    assert.deepEqual(await mailKeys(booking), { payment_successful: 1, booking_confirmed: 2 });
    assert.equal(refundPosts, 0);
    assert.equal((await audits(payment.id, 'payment.late_recovered')).length, 1);

    // Replays through every channel, the sweep, expiry and an organizer resend change nothing.
    await replayUnchanged(booking, entity);
    await bookingPayments.expire(payment);
    assert.equal((await paymentOf(booking.orderId)).status, 'paid');
    await assert.rejects(inOrg(() => bookingPayments.refreshPaymentLink(booking.orderId)), error => error.statusCode === 409 && /paid/.test(error.message));
    const checkout = await inOrg(() => bookingPayments.resume(booking.request_key));
    assert.equal(checkout.paid, true);
    assert.equal(checkout.tickets.length, 2);
  });

  await scenario('capture and expiry race in either order ends paid exactly once', async () => {
    const event = await makeEvent();
    const [type] = event.types;
    // Capture first: the hold is past its time but still owns its stock, so nothing is reinstated.
    const early = await book(event, [{ type, people: people('s2a', 1) }]);
    await lapse(early.orderId);
    const earlyEntity = capture(early);
    settledOk(await deliver(early, earlyEntity));
    await bookingPayments.expire(await paymentOf(early.orderId));
    assert.equal((await paymentOf(early.orderId)).status, 'paid');
    assert.equal(await orderStatus(early.orderId), 'paid');
    assert.equal((await audits((await paymentOf(early.orderId)).id, 'payment.late_recovered')).length, 0);
    // Expiry first, then capture.
    const late = await book(event, [{ type, people: people('s2b', 1) }]);
    await expireNow(late);
    const lateEntity = capture(late);
    settledOk(await deliver(late, lateEntity));
    assert.equal((await paymentOf(late.orderId)).status, 'paid');
    assert.equal((await audits((await paymentOf(late.orderId)).id, 'payment.late_recovered')).length, 1);
    // Both at once, with duplicates.
    const racing = await book(event, [{ type, people: people('s2c', 1) }]);
    await lapse(racing.orderId);
    const racingEntity = capture(racing);
    const payment = await paymentOf(racing.orderId);
    settledOk(await Promise.allSettled([bookingPayments.expire(payment), inOrg(() => bookingPayments.fulfill(racingEntity, config)), bookingPayments.expire(payment)]));
    settledOk(await Promise.allSettled([inOrg(() => bookingPayments.fulfill(racingEntity, config)), bookingPayments.webhookEvent({ event: 'payment.captured', payload: { payment: { entity: racingEntity } } }, config)]));
    for (const booking of [early, late, racing]) {
      assert.equal((await paymentOf(booking.orderId)).status, 'paid');
      assert.equal(await orderStatus(booking.orderId), 'paid');
      assert.equal((await rows('SELECT id FROM tickets WHERE order_id=?', [booking.orderId])).length, 1);
      assert.equal((await rows('SELECT id FROM event_wallet_entries WHERE order_id=?', [booking.orderId])).length, 1);
      assert.deepEqual(await mailKeys(booking), { payment_successful: 1, booking_confirmed: 1 });
    }
    assert.equal(await sold(type), 3);
    assert.equal(refundPosts, 0);
  });

  await scenario('unavailable stock holds the capture for review with no partial reservation, and review is never revived', async () => {
    const event = await makeEvent({ quantities: [5, 2] });
    const [first, second] = event.types;
    const code = await makeCoupon(event, { student: true, limit: 5, types: [first] });
    const booking = await book(event, [{ type: first, people: people('s3a', 1, () => ({ college_name: 'Fixture College', student_id: 'ST-STOCK-1' })) }, { type: second, people: people('s3b', 2) }], { coupon_code: code });
    assert.deepEqual([await sold(first), await sold(second)], [1, 2]);
    assert.equal((await rows('SELECT student_id FROM event_student_registrations WHERE order_id=?', [booking.orderId])).length, 1);
    await expireNow(booking);
    assert.deepEqual([await sold(first), await sold(second)], [0, 0]);
    // Another booking takes the scarce pass while this hold is released.
    const taker = await book(event, [{ type: second, people: people('s3c', 2) }]);
    assert.equal(await sold(second), 2);
    const entity = capture(booking);
    settledOk(await deliver(booking, entity));
    const evidence = await assertReview(booking, entity, ['insufficient_inventory']);
    assert.equal(evidence.blockers[0].ticket_type_id, second);
    assert.equal(evidence.blockers[0].requested, 2);
    assert.equal(evidence.blockers[0].available, 0);
    assert.deepEqual([await sold(first), await sold(second)], [0, 2]);
    assert.deepEqual(await rows('SELECT status FROM coupon_redemptions WHERE order_id=?', [booking.orderId]), [{ status: 'released' }]);
    assert.deepEqual(await rows('SELECT student_id FROM event_student_registrations WHERE order_id=?', [booking.orderId]), []);
    assert.equal((await paymentOf(taker.orderId)).status, 'pending');
    assert.equal(await orderStatus(taker.orderId), 'pending');
    await replayUnchanged(booking, entity);
    // Freed stock does not revive a review row: only a person resolves it.
    await inOrg(() => db.query('UPDATE ticket_types SET sold=0 WHERE id=?', [second]));
    await replayUnchanged(booking, entity);
    assert.equal((await paymentOf(booking.orderId)).status, 'review');
    assert.equal(await sold(first), 0);
    assert.equal(refundPosts, 0);

    // A review row left by the previous behaviour (provider-linked, booking cancelled) is not revived either.
    const legacy = await book(event, [{ type: first, people: people('s3d', 1) }]);
    await expireNow(legacy);
    const legacyEntity = capture(legacy);
    await db.platform.query("UPDATE booking_payments SET status='review',provider_payment_id=? WHERE organization_id=? AND order_id=?", [legacyEntity.id, org.id, legacy.orderId]);
    await replayUnchanged(legacy, legacyEntity);
    assert.equal((await paymentOf(legacy.orderId)).status, 'review');
    assert.equal(await orderStatus(legacy.orderId), 'cancelled');
    assert.deepEqual(await rows('SELECT id FROM tickets WHERE order_id=?', [legacy.orderId]), []);
    assert.equal(await sold(first), 0);
  });

  await scenario('coupon, student and Udyam claims are taken back with the booking and block later reuse', async () => {
    const event = await makeEvent({ quantities: [10] });
    const [type] = event.types;
    await inOrg(() => udyam.saveSettings(event.id, { enabled: true, mode: 'manual', per_ticket_minor: 1000, placeholder: 'UDYAM-TS-09-0216688', revision: 0 }, 1));
    const code = await makeCoupon(event, { student: true, limit: 1 });
    const student = () => ({ college_name: 'Fixture College', student_id: 'ST-RESTORE-1' });
    const discounted = await book(event, [{ type, people: people('s4a', 1, student) }], { coupon_code: code });
    assert.equal((await one('SELECT total_amount FROM orders WHERE id=?', [discounted.orderId])).total_amount, '40.00');
    await expireNow(discounted);
    assert.deepEqual(await rows('SELECT student_id FROM event_student_registrations WHERE order_id=?', [discounted.orderId]), []);
    assert.deepEqual(await rows('SELECT status FROM coupon_redemptions WHERE order_id=?', [discounted.orderId]), [{ status: 'released' }]);
    const entity = capture(discounted);
    settledOk(await deliver(discounted, entity));
    assert.equal((await paymentOf(discounted.orderId)).status, 'paid');
    assert.deepEqual(await rows('SELECT student_id,college_name,ticket_type_id,attendee_position FROM event_student_registrations WHERE order_id=?', [discounted.orderId]), [{ student_id: 'ST-RESTORE-1', college_name: 'Fixture College', ticket_type_id: type, attendee_position: 0 }]);
    assert.deepEqual(await rows('SELECT status FROM coupon_redemptions WHERE order_id=?', [discounted.orderId]), [{ status: 'redeemed' }]);
    assert.equal((await one('SELECT amount FROM event_wallet_entries WHERE order_id=?', [discounted.orderId])).amount, '40.00');
    assert.equal(await sold(type), 1);
    await assert.rejects(book(event, [{ type, people: people('s4a2', 1, () => ({ college_name: 'Other College', student_id: 'ST-RESTORE-2' })) }], { coupon_code: code }), error => error.statusCode === 409 && /usage limit/.test(error.message));
    await assert.rejects(book(event, [{ type, people: people('s4a3', 1, student) }], { coupon_code: await makeCoupon(event, { student: true, limit: 3 }) }), error => error.statusCode === 409 && /already been used/.test(error.message));
    await replayUnchanged(discounted, entity);

    const number = 'UDYAM-TS-09-0001001';
    const registered = await book(event, [{ type, people: people('s4b', 1, () => ({ udyam_number: number })) }]);
    assert.equal((await one('SELECT total_amount FROM orders WHERE id=?', [registered.orderId])).total_amount, '40.00');
    await expireNow(registered);
    assert.deepEqual(await rows('SELECT udyam_number FROM event_udyam_registrations WHERE order_id=?', [registered.orderId]), []);
    const udyamEntity = capture(registered);
    settledOk(await deliver(registered, udyamEntity));
    assert.equal((await paymentOf(registered.orderId)).status, 'paid');
    assert.deepEqual(await rows('SELECT udyam_number,ticket_type_id,attendee_position FROM event_udyam_registrations WHERE order_id=?', [registered.orderId]), [{ udyam_number: number, ticket_type_id: type, attendee_position: 0 }]);
    await assert.rejects(book(event, [{ type, people: people('s4b2', 1, () => ({ udyam_number: number })) }]), error => error.statusCode === 409 && /already been used/.test(error.message));
    assert.equal(await sold(type), 2);
    assert.equal((await rows('SELECT id FROM tickets WHERE order_id IN (?,?)', [discounted.orderId, registered.orderId])).length, 2);
  });

  await scenario('a claim or limit taken meanwhile rolls the whole recovery back to manual review', async () => {
    const event = await makeEvent({ quantities: [20] });
    const [type] = event.types;
    await inOrg(() => udyam.saveSettings(event.id, { enabled: true, mode: 'manual', per_ticket_minor: 1000, placeholder: 'UDYAM-TS-09-0216688', revision: 0 }, 1));
    const redeemedCount = async booking => Number((await one("SELECT COUNT(*) n FROM coupon_redemptions WHERE coupon_id=(SELECT coupon_id FROM coupon_redemptions WHERE order_id=?) AND status IN ('reserved','redeemed')", [booking.orderId])).n);
    const settle = async booking => { const entity = capture(booking); settledOk(await deliver(booking, entity)); return entity; };

    // Total coupon usage limit consumed by another paid booking.
    const limited = await makeCoupon(event, { limit: 1 });
    const loser = await book(event, [{ type, people: people('s5a', 1) }], { coupon_code: limited });
    await expireNow(loser);
    const winner = await book(event, [{ type, people: people('s5b', 1) }], { coupon_code: limited });
    await settle(winner);
    assert.equal(await sold(type), 1);
    const limitedEntity = await settle(loser);
    const limitedEvidence = await assertReview(loser, limitedEntity, ['coupon_usage_limit']);
    assert.match(limitedEvidence.message, /usage limit/);
    assert.deepEqual(await rows('SELECT status FROM coupon_redemptions WHERE order_id=?', [loser.orderId]), [{ status: 'released' }]);
    assert.equal(await redeemedCount(winner), 1);
    assert.equal(await sold(type), 1);

    // Student id claimed by another paid booking. The coupon slot is checked first, so this also proves its restore is rolled back.
    const studentCoupon = await makeCoupon(event, { student: true, limit: 5 });
    const claim = () => ({ college_name: 'Fixture College', student_id: 'ST-CONFLICT-1' });
    const studentLoser = await book(event, [{ type, people: people('s5c', 1, claim) }], { coupon_code: studentCoupon });
    await expireNow(studentLoser);
    const studentWinner = await book(event, [{ type, people: people('s5d', 1, claim) }], { coupon_code: studentCoupon });
    await settle(studentWinner);
    assert.equal(await sold(type), 2);
    const studentEntity = await settle(studentLoser);
    await assertReview(studentLoser, studentEntity, ['student_claim_conflict']);
    assert.deepEqual(await rows('SELECT status FROM coupon_redemptions WHERE order_id=?', [studentLoser.orderId]), [{ status: 'released' }]);
    assert.deepEqual(await rows('SELECT student_id FROM event_student_registrations WHERE order_id=?', [studentLoser.orderId]), []);
    assert.deepEqual(await rows('SELECT student_id,order_id FROM event_student_registrations WHERE order_id=?', [studentWinner.orderId]), [{ student_id: 'ST-CONFLICT-1', order_id: studentWinner.orderId }]);
    assert.equal(await redeemedCount(studentWinner), 1);
    assert.equal(await sold(type), 2);

    // Udyam number claimed by another paid booking.
    const number = () => ({ udyam_number: 'UDYAM-TS-09-0002002' });
    const udyamLoser = await book(event, [{ type, people: people('s5e', 1, number) }]);
    await expireNow(udyamLoser);
    const udyamWinner = await book(event, [{ type, people: people('s5f', 1, number) }]);
    await settle(udyamWinner);
    assert.equal(await sold(type), 3);
    const udyamEntity = await settle(udyamLoser);
    await assertReview(udyamLoser, udyamEntity, ['udyam_claim_conflict']);
    assert.deepEqual(await rows('SELECT udyam_number FROM event_udyam_registrations WHERE order_id=?', [udyamLoser.orderId]), []);
    assert.deepEqual(await rows('SELECT order_id FROM event_udyam_registrations WHERE order_id=?', [udyamWinner.orderId]), [{ order_id: udyamWinner.orderId }]);
    assert.equal(await sold(type), 3);

    // Per-email limit reached by another paid booking using the same address.
    const perEmail = await makeCoupon(event, { limit: 10, perEmail: 1 });
    const shared = (tag, index) => person(tag, index, {}, 'shared-s5@fixture.test');
    const emailLoser = await book(event, [{ type, people: [shared('s5g', 0)] }], { coupon_code: perEmail });
    await expireNow(emailLoser);
    const emailWinner = await book(event, [{ type, people: [shared('s5h', 0)] }], { coupon_code: perEmail });
    await settle(emailWinner);
    const emailEntity = await settle(emailLoser);
    await assertReview(emailLoser, emailEntity, ['coupon_email_limit']);
    assert.deepEqual(await rows('SELECT status FROM coupon_redemptions WHERE order_id=?', [emailLoser.orderId]), [{ status: 'released' }]);
    assert.equal(await sold(type), 4);
  });

  await scenario('concurrent late captures on different events cannot share the last global coupon slot', async () => {
    const first = await makeEvent(), second = await makeEvent();
    const code = 'GLOBAL-LATE-' + crypto.randomBytes(3).toString('hex').toUpperCase();
    await inOrg(() => coupons.save({ code, kind: 'fixed', value: '10', event_id: null, ticket_scope: 'all', ticket_type_ids: [], enabled: true, student_fields: false, usage_limit: 1 }));
    const a = await book(first, [{ type: first.types[0], people: people('global-a', 1) }], { coupon_code: code });
    await expireNow(a);
    const b = await book(second, [{ type: second.types[0], people: people('global-b', 1) }], { coupon_code: code });
    await expireNow(b);
    const attempts = [{ booking: a, entity: capture(a) }, { booking: b, entity: capture(b) }];
    const conn = await inOrg(() => db.getConnection());
    let deliveries, completed;
    try {
      await conn.beginTransaction();
      const [[holder]] = await conn.query('SELECT CONNECTION_ID() id');
      await conn.query('SELECT id FROM discount_coupons WHERE code=? FOR UPDATE', [code]);
      deliveries = Promise.allSettled(attempts.map(({ entity }) => inOrg(() => bookingPayments.fulfill(entity, config)))).then(results => (completed = results));
      // Both real recovery transactions must have read the expired booking before either can claim the coupon.
      const deadline = Date.now() + 5000;
      while (true) {
        const [[waiting]] = await db.platform.query('SELECT COUNT(*) n FROM information_schema.INNODB_LOCK_WAITS w JOIN information_schema.INNODB_TRX t ON t.trx_id=w.blocking_trx_id WHERE t.trx_mysql_thread_id=?', [holder.id]);
        if (Number(waiting.n) === 2) break;
        if (Date.now() >= deadline) {
          const [transactions] = await db.platform.query('SELECT trx_state,trx_query FROM information_schema.INNODB_TRX');
          assert.fail('Both recoveries must wait for the shared coupon lock: ' + JSON.stringify({ waiting, transactions, completed: completed?.map(({ status, reason }) => ({ status, error: reason?.stack })) }));
        }
        await sleep(150); // Allow InnoDB's information-schema snapshot to refresh.
      }
      await conn.commit();
      settledOk(await deliveries);
    } finally {
      await conn.rollback();
      conn.release();
      if (deliveries) await deliveries;
    }
    const results = await Promise.all(attempts.map(({ booking }) => state(booking)));
    assert.deepEqual(results.map(result => result.payment.status).sort(), ['paid', 'review']);
    assert.equal(results.reduce((sum, result) => sum + result.tickets.length, 0), 1);
    assert.equal(results.reduce((sum, result) => sum + result.wallet.length, 0), 1);
    assert.equal(await sold(first.types[0]) + await sold(second.types[0]), 1);
    for (const [index, result] of results.entries()) {
      assert.deepEqual(result.redemption, [{ status: result.payment.status === 'paid' ? 'redeemed' : 'released' }]);
      if (result.payment.status === 'review') await assertReview(attempts[index].booking, attempts[index].entity, ['coupon_usage_limit']);
    }
  });

  await scenario('unavailable events, ticket types and archived bookings are never issued', async () => {
    const cases = [
      ['archived event', ['event_unavailable'], event => inOrg(() => db.query('UPDATE events SET archived_at=NOW() WHERE id=?', [event.id]))],
      ['unpublished event', ['event_unavailable'], event => inOrg(() => db.query("UPDATE events SET status='draft' WHERE id=?", [event.id]))],
      ['ended event', ['event_ended'], event => inOrg(() => db.query("UPDATE events SET start_datetime='2020-01-01 09:00:00',end_datetime='2020-01-02 18:00:00' WHERE id=?", [event.id]))],
      ['archived ticket type', ['ticket_type_unavailable'], event => inOrg(() => db.query('UPDATE ticket_types SET archived_at=NOW(),is_active=0 WHERE id=?', [event.types[0]]))],
      ['paused ticket type', ['ticket_type_unavailable'], event => inOrg(() => db.query('UPDATE ticket_types SET is_active=0 WHERE id=?', [event.types[0]]))],
      ['scheduled ticket type', ['ticket_type_unavailable'], event => inOrg(() => db.query("UPDATE ticket_types SET sales_start='2034-12-01 00:00:00' WHERE id=?", [event.types[0]]))],
      ['ended ticket sales', ['ticket_type_unavailable'], event => inOrg(() => db.query("UPDATE ticket_types SET sales_end='2020-01-01 00:00:00' WHERE id=?", [event.types[0]]))],
      ['archived booking', ['booking_archived'], (event, booking) => inOrg(() => archiveBookings([booking.orderId])), { http: false }],
    ];
    for (const [label, codes, change, options] of cases) {
      const event = await makeEvent({ quantities: [5] });
      const [type] = event.types;
      const booking = await book(event, [{ type, people: people('s6-' + label.replace(/\W+/g, ''), 1) }]);
      await expireNow(booking);
      await change(event, booking);
      const entity = capture(booking);
      settledOk(await deliver(booking, entity, options));
      await assertReview(booking, entity, codes);
      assert.equal(await sold(type), 0, label);
      if (options) assert((await one('SELECT archived_at FROM orders WHERE id=?', [booking.orderId])).archived_at, label);
      await replayUnchanged(booking, entity, options);
    }
  });

  await scenario('an unverified refund response cannot issue tickets and a later verified retry recovers exactly once', async () => {
    const event = await makeEvent();
    const booking = await book(event, [{ type: event.types[0], people: people('unknown-refunds', 1) }]);
    await expireNow(booking);
    const entity = capture(booking), before = await state(booking);
    malformedRefundLists.add(entity.id);
    try {
      await assert.rejects(inOrg(() => bookingPayments.fulfill(entity, config)), error => error.statusCode === 502);
      assert.deepEqual(await state(booking), before);
    } finally { malformedRefundLists.delete(entity.id); }
    settledOk(await deliver(booking, entity));
    assert.equal(await orderStatus(booking.orderId), 'paid');
    assert.equal((await state(booking)).tickets.length, 1);
    await replayUnchanged(booking, entity);
  });

  await scenario('partial, in-flight and full refunds and disputes are never fulfilled, and terminal states stay terminal', async () => {
    const event = await makeEvent({ quantities: [20] });
    const [type] = event.types;
    const refundCases = [
      ['partial', ['partial_refund'], entity => Object.assign(providerPayments.get(entity.id), { amount_refunded: 2000, refund_status: 'partial' })],
      ['in flight', ['refund_in_flight'], entity => providerRefunds.push({ id: 'rfnd_flight_' + entity.id, payment_id: entity.id, amount: entity.amount, status: 'pending' })],
      ['full', ['refund_in_flight'], entity => Object.assign(providerPayments.get(entity.id), { status: 'refunded', amount_refunded: entity.amount, refund_status: 'full' })],
    ];
    for (const [label, codes, mutate] of refundCases) {
      const booking = await book(event, [{ type, people: people('s7-' + label.replace(/\W+/g, ''), 1) }]);
      await expireNow(booking);
      const entity = capture(booking);
      const stale = { ...entity }; // the captured webhook the provider sent before the refund
      mutate(entity);
      settledOk(await Promise.allSettled([inOrg(() => bookingPayments.fulfill(stale, config)), bookingPayments.webhookEvent({ event: 'order.paid', payload: { payment: { entity: stale } } }, config)]));
      await assertReview(booking, entity, codes);
      assert.equal(await sold(type), 0, label);
      await replayUnchanged(booking, stale, { http: false });
    }

    // An older unmatched dispute audit must still block recovery after the reservation expires.
    const previouslyDisputed = await book(event, [{ type, people: people('s7-prior-dispute', 1) }]);
    const previousEntity = capture(previouslyDisputed);
    await db.platform.query("INSERT INTO platform_audit(action,details_json) VALUES ('payment.review',?)", [JSON.stringify({ event: 'payment.dispute.created', payment_id: previousEntity.id })]);
    await expireNow(previouslyDisputed);
    settledOk(await deliver(previouslyDisputed, previousEntity));
    await assertReview(previouslyDisputed, previousEntity, ['dispute']);
    assert.equal(await sold(type), 0);

    // A dispute that arrives before the late capture pins the expired hold to review.
    const disputed = await book(event, [{ type, people: people('s7dispute', 1) }]);
    await expireNow(disputed);
    const disputedEntity = capture(disputed);
    assert.equal(await bookingPayments.webhookEvent({ event: 'payment.dispute.created', payload: { dispute: { entity: { payment_id: disputedEntity.id } } } }, config), true);
    const disputedPayment = await paymentOf(disputed.orderId);
    assert.equal(disputedPayment.status, 'review');
    assert.equal(disputedPayment.provider_payment_id, disputedEntity.id);
    assert.equal((await audits(disputedPayment.id))[0].reason, 'dispute');
    settledOk(await deliver(disputed, disputedEntity));
    assert.equal((await paymentOf(disputed.orderId)).status, 'review');
    assert.equal(await orderStatus(disputed.orderId), 'cancelled');
    assert.deepEqual(await rows('SELECT id FROM tickets WHERE order_id=?', [disputed.orderId]), []);
    assert.deepEqual(await rows('SELECT id FROM event_wallet_entries WHERE order_id=?', [disputed.orderId]), []);
    assert.equal(await sold(type), 0);

    // Provider-linked review on a paid booking (partial refund) is never treated as a late capture.
    const partial = await book(event, [{ type, people: people('s7partial', 1) }]);
    const partialEntity = capture(partial);
    settledOk(await deliver(partial, partialEntity));
    assert.equal((await paymentOf(partial.orderId)).status, 'paid');
    assert.equal(await bookingPayments.processedRefund({ id: 'rfnd_partial_review', payment_id: partialEntity.id, status: 'processed', amount: 1000 }), true);
    assert.equal((await paymentOf(partial.orderId)).status, 'review');
    assert.equal(await orderStatus(partial.orderId), 'paid');
    await replayUnchanged(partial, partialEntity);
    assert.deepEqual((await rows('SELECT status FROM tickets WHERE order_id=?', [partial.orderId])).map(row => row.status), ['valid']);
    assert.deepEqual(await rows('SELECT entry_type FROM event_wallet_entries WHERE order_id=?', [partial.orderId]), [{ entry_type: 'booking' }]);

    // Paid then refunded stays refunded, released and unticketed however the capture is replayed.
    assert.equal(refundPosts, 0);
    const refunded = await book(event, [{ type, people: people('s7refunded', 1) }]);
    const refundedEntity = capture(refunded);
    settledOk(await deliver(refunded, refundedEntity));
    const stockBeforeRefund = await sold(type);
    assert.equal((await bookingPayments.refund((await paymentOf(refunded.orderId)).id)).status, 'refunded');
    assert.equal(refundPosts, 1);
    assert.equal(await sold(type), stockBeforeRefund - 1);
    assert.equal(await orderStatus(refunded.orderId), 'refunded');
    await replayUnchanged(refunded, refundedEntity);
    await bookingPayments.expire(await paymentOf(refunded.orderId));
    assert.equal((await paymentOf(refunded.orderId)).status, 'refunded');
    assert.deepEqual((await rows('SELECT status FROM tickets WHERE order_id=?', [refunded.orderId])).map(row => row.status), ['cancelled']);
    assert.deepEqual((await rows('SELECT entry_type FROM event_wallet_entries WHERE order_id=?', [refunded.orderId])).map(row => row.entry_type), ['booking', 'reversal']);
    assert.equal(refundPosts, 1);
  });

  await scenario('expiry cannot release stock for a booking that was already cancelled and archived', async () => {
    const event = await makeEvent({ quantities: [10] });
    const [type] = event.types;
    const closed = await book(event, [{ type, people: people('s8a', 1) }]);
    const bystander = await book(event, [{ type, people: people('s8b', 1) }]);
    assert.equal(await sold(type), 2);
    // Whoever closed the booking already released its stock.
    await inOrg(async () => {
      await db.query("UPDATE orders SET status='cancelled',archived_at=NOW() WHERE id=?", [closed.orderId]);
      await db.query('UPDATE ticket_types SET sold=sold-1 WHERE id=?', [type]);
    });
    await lapse(closed.orderId);
    await bookingPayments.expire(await paymentOf(closed.orderId));
    assert.equal((await paymentOf(closed.orderId)).status, 'expired');
    assert.equal(await sold(type), 1, 'Another booking stock must not be released a second time');
    assert.equal(await orderStatus(bystander.orderId), 'pending');
    assert.equal((await paymentOf(bystander.orderId)).status, 'pending');
    await bookingPayments.expire(await paymentOf(closed.orderId));
    assert.equal(await sold(type), 1);
  });

  await scenario('missed webhooks are recovered by a bounded sweep of recently expired holds, not by endless polling of history', async () => {
    const event = await makeEvent({ quantities: [30] });
    const [type] = event.types;
    // Leave the other cases' rows out of this sweep's window.
    await db.platform.query("UPDATE booking_payments SET updated_at=NOW() WHERE status='expired'");
    const age = (booking, expiredAgo, polledAgo) => db.platform.query(`UPDATE booking_payments SET expires_at=DATE_SUB(NOW(),INTERVAL ${expiredAgo}),updated_at=DATE_SUB(NOW(),INTERVAL ${polledAgo}) WHERE organization_id=? AND order_id=?`, [org.id, booking.orderId]);
    const prepare = async (tag, expiredAgo, polledAgo, { captured = true } = {}) => {
      const booking = await book(event, [{ type, people: people(tag, 1) }]);
      await expireNow(booking);
      await age(booking, expiredAgo, polledAgo);
      return { booking, entity: captured ? capture(booking) : null };
    };
    const fresh = await prepare('s9fresh', '30 MINUTE', '11 MINUTE');
    const recent = await prepare('s9recent', '30 MINUTE', '2 MINUTE');
    const hourly = await prepare('s9hourly', '3 HOUR', '61 MINUTE');
    const hourlyWait = await prepare('s9wait', '3 HOUR', '30 MINUTE');
    const ancient = await prepare('s9ancient', '72 HOUR', '72 HOUR');
    const quiet = await prepare('s9quiet', '30 MINUTE', '11 MINUTE', { captured: false });
    await bookingPayments.sweep();
    // Due and captured: recovered. Not yet due, or older than 48 hours: not even asked.
    for (const { booking, entity } of [fresh, hourly]) {
      assert.equal((await paymentOf(booking.orderId)).status, 'paid');
      assert.equal((await paymentOf(booking.orderId)).provider_payment_id, entity.id);
      assert.equal((await rows('SELECT id FROM tickets WHERE order_id=?', [booking.orderId])).length, 1);
    }
    for (const { booking } of [recent, hourlyWait, ancient]) {
      assert.equal(listCalls(booking), 0);
      assert.equal((await paymentOf(booking.orderId)).status, 'expired');
    }
    // Due but unpaid at the provider: one look, then it waits for its next slot.
    assert.equal(listCalls(quiet.booking), 1);
    assert.equal((await paymentOf(quiet.booking.orderId)).status, 'expired');
    await bookingPayments.sweep();
    // Each due hold was asked exactly once across both sweeps; the idle ones never were.
    assert.deepEqual([fresh, recent, hourly, hourlyWait, ancient, quiet].map(({ booking }) => listCalls(booking)), [1, 0, 1, 0, 0, 1]);
    assert.equal(refundPosts, 1, 'Only the explicit refund above may have reached the provider');
    // A signed webhook still recovers a hold the sweep no longer watches.
    settledOk(await deliver(ancient.booking, ancient.entity));
    assert.equal((await paymentOf(ancient.booking.orderId)).status, 'paid');
    assert.equal((await rows('SELECT id FROM tickets WHERE order_id=?', [ancient.booking.orderId])).length, 1);
  });

  await scenario('an organizer retry link makes a lapsed booking payable again, and the late-capture path then confirms that same booking', async () => {
    const event = await makeEvent();
    const [type] = event.types;
    const booking = await book(event, [{ type, people: people('s10', 1) }]);
    await expireNow(booking);
    // Without a link a lapsed booking cannot be paid from its old checkout.
    assert.equal((await inOrg(() => bookingPayments.resume(booking.request_key))).payment.can_pay, false);
    const link = await inOrg(() => bookingPayments.retryPaymentLink(booking.orderId));
    assert.equal(link.order.id, booking.orderId);
    assert.equal(link.amount_minor, 5000);
    assert.equal(link.currency, 'INR');
    assert.match(link.expires_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    const payment = await paymentOf(booking.orderId);
    assert.equal(payment.status, 'expired', 'a link reserves nothing: the booking stays lapsed until it is paid');
    assert.equal(await orderStatus(booking.orderId), 'cancelled');
    assert.equal(await sold(type), 0);
    assert.equal((await audits(payment.id, 'payment.retry_link')).length, 1);
    // The old checkout token is retired with the link; the link opens the booking's original provider order.
    await assert.rejects(inOrg(() => bookingPayments.resume(booking.request_key)), error => error.statusCode === 404);
    const checkout = await inOrg(() => bookingPayments.resume(link.token));
    assert.equal(checkout.payment.can_pay, true);
    assert.equal(checkout.payment.status, 'expired');
    assert.equal(checkout.payment.order_id, booking.providerOrderId);
    assert.equal(checkout.order.status, 'cancelled');
    // While the customer decides, nothing moves: not through the sweep, not through the link's own deadline.
    await bookingPayments.sweep();
    assert.equal((await paymentOf(booking.orderId)).status, 'expired');
    assert.equal(await orderStatus(booking.orderId), 'cancelled');
    assert.equal(await sold(type), 0);
    // The customer pays: the signed handler response runs the late-capture recovery and confirms the booking.
    const entity = capture(booking);
    const result = await inOrg(() => bookingPayments.verify(link.token, proofFor(entity)));
    assert.equal(result.paid, true);
    assert.equal(result.tickets.length, 1);
    assert.equal(result.order.status, 'paid');
    assert.equal(result.payment.status, 'paid');
    assert.equal(result.payment.can_pay, false);
    assert.equal(await sold(type), 1);
    assert.equal((await rows('SELECT entry_type,amount FROM event_wallet_entries WHERE order_id=?', [booking.orderId])).length, 1);
    assert.equal((await audits((await paymentOf(booking.orderId)).id, 'payment.late_recovered')).length, 1);
    await replayUnchanged({ ...booking, request_key: link.token }, entity);
    // A paid booking is never offered another link.
    await assert.rejects(inOrg(() => bookingPayments.retryPaymentLink(booking.orderId)), error => error.statusCode === 409 && /paid/.test(error.message));
  });

  await scenario('a retry link is refused unless the lapsed booking could still be confirmed', async () => {
    const refused = (booking, pattern) => assert.rejects(inOrg(() => bookingPayments.retryPaymentLink(booking.orderId)), error => error.statusCode === 409 && pattern.test(error.message));
    const event = await makeEvent({ quantities: [10, 10] });
    const [type] = event.types;
    // A booking still waiting for payment keeps its ordinary resend.
    const waiting = await book(event, [{ type, people: people('s11a', 1) }]);
    await refused(waiting, /pending/);
    await expireNow(waiting);
    const lapsed = await book(event, [{ type, people: people('s11b', 2) }]);
    await expireNow(lapsed);
    const setEvent = (column, value) => inOrg(() => db.query(`UPDATE events SET ${column}=? WHERE id=?`, [value, event.id]));
    const setType = (column, value) => inOrg(() => db.query(`UPDATE ticket_types SET ${column}=? WHERE id=?`, [value, type]));
    // Not enough tickets are free for the lapsed booking.
    const holder = await book(event, [{ type, people: people('s11c', 10) }]);
    await refused(lapsed, /Only 0 of 2 .* tickets are available/);
    await expireNow(holder);
    await setType('is_active', 0);
    await refused(lapsed, /no longer on sale/);
    await setType('is_active', 1);
    await setEvent('status', 'draft');
    await refused(lapsed, /no longer published/);
    await setEvent('status', 'published');
    await setEvent('start_datetime', '2020-01-01 09:00:00');
    await setEvent('end_datetime', '2020-01-02 18:00:00');
    await refused(lapsed, /already ended/);
    await setEvent('start_datetime', '2035-01-01 09:00:00');
    await setEvent('end_datetime', '2035-01-02 18:00:00');
    // A payment the provider already holds is reviewed, never paid twice.
    providerOrders.get(lapsed.providerOrderId).status = 'paid';
    await refused(lapsed, /already reports a payment/);
    providerOrders.get(lapsed.providerOrderId).status = 'created';
    // A booking the organizer removed is gone.
    await inOrg(() => archiveBookings([lapsed.orderId]));
    await assert.rejects(inOrg(() => bookingPayments.retryPaymentLink(lapsed.orderId)), error => error.statusCode === 404);
    // The admin list offers the link only for a lapsed online booking with an unpaid provider order.
    assert.equal(bookingPayments.retryLinkOffered(await one('SELECT status,payment_method FROM orders WHERE id=?', [waiting.orderId]), await paymentOf(waiting.orderId)), true);
    for (const [order, payment] of [
      [{ status: 'cancelled', payment_method: 'razorpay_live' }, { status: 'paid', provider_payment_id: 'pay_x', provider_order_id: 'order_x' }],
      [{ status: 'cancelled', payment_method: 'razorpay_live' }, { status: 'expired', provider_payment_id: null, provider_order_id: null }],
      [{ status: 'cancelled', payment_method: 'razorpay_live' }, { status: 'review', provider_payment_id: null, provider_order_id: 'order_x' }],
      [{ status: 'pending', payment_method: 'razorpay_live' }, { status: 'expired', provider_payment_id: null, provider_order_id: 'order_x' }],
      [{ status: 'cancelled', payment_method: 'mock' }, { status: 'expired', provider_payment_id: null, provider_order_id: 'order_x' }],
      [{ status: 'cancelled', payment_method: 'razorpay_live' }, null],
    ]) assert.equal(bookingPayments.retryLinkOffered(order, payment), false);
  });

  await scenario('a retry link stops at its deadline, never outlives sales, and can be issued again', async () => {
    const event = await makeEvent();
    const [type] = event.types;
    const booking = await book(event, [{ type, people: people('s12', 1) }]);
    await expireNow(booking);
    // Sales closing sooner than the link shortens it to that moment.
    await inOrg(() => db.query('UPDATE ticket_types SET sales_end=DATE_ADD(NOW(),INTERVAL 3 HOUR) WHERE id=?', [type]));
    const short = await inOrg(() => bookingPayments.retryPaymentLink(booking.orderId));
    const [[salesEnd]] = await inOrg(() => db.query('SELECT sales_end FROM ticket_types WHERE id=?', [type]));
    assert.equal(short.expires_at, salesEnd.sales_end);
    // The event ending sooner shortens it too.
    await inOrg(() => db.query('UPDATE ticket_types SET sales_end=NULL WHERE id=?', [type]));
    await inOrg(() => db.query('UPDATE events SET end_datetime=DATE_ADD(NOW(),INTERVAL 2 HOUR) WHERE id=?', [event.id]));
    const untilEvent = await inOrg(() => bookingPayments.retryPaymentLink(booking.orderId));
    const [[eventEnd]] = await inOrg(() => db.query('SELECT end_datetime FROM events WHERE id=?', [event.id]));
    assert.equal(untilEvent.expires_at, eventEnd.end_datetime);
    await inOrg(() => db.query("UPDATE events SET end_datetime='2035-01-02 18:00:00' WHERE id=?", [event.id]));
    // Past its deadline the link is dead and the sweep leaves the lapsed booking alone.
    await db.platform.query('UPDATE booking_payments SET expires_at=DATE_SUB(NOW(),INTERVAL 1 SECOND) WHERE organization_id=? AND order_id=?', [org.id, booking.orderId]);
    const late = await inOrg(() => bookingPayments.resume(untilEvent.token));
    assert.equal(late.payment.can_pay, false);
    assert.equal(late.payment.status, 'expired');
    await bookingPayments.sweep();
    assert.equal(await orderStatus(booking.orderId), 'cancelled');
    assert.equal((await rows('SELECT id FROM tickets WHERE order_id=?', [booking.orderId])).length, 0);
    // The organizer can issue a new link, which retires the previous one.
    const again = await inOrg(() => bookingPayments.retryPaymentLink(booking.orderId));
    assert.equal((await inOrg(() => bookingPayments.resume(again.token))).payment.can_pay, true);
    await assert.rejects(inOrg(() => bookingPayments.resume(untilEvent.token)), error => error.statusCode === 404);
    // Once sales have closed for the tickets, no link is issued at all.
    await inOrg(() => db.query('UPDATE ticket_types SET sales_end=DATE_SUB(NOW(),INTERVAL 1 HOUR) WHERE id=?', [type]));
    await assert.rejects(inOrg(() => bookingPayments.retryPaymentLink(booking.orderId)), error => error.statusCode === 409 && /no longer on sale/.test(error.message));
  });

  console.log(`Late payment recovery integration passed: ${groups} groups.`);
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  global.fetch = nativeFetch;
  require('../services/mailer').resetPools();
  await db.end();
  const connection = await mysql.createConnection(db.options);
  try { for (const name of owned.reverse()) { assert(/^tf_late_payment_\d+_\d+(?:_a)?$/.test(name)); await connection.query('DROP DATABASE IF EXISTS ' + sqlName(name)); } }
  finally { await connection.end(); }
});
