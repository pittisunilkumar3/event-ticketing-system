// Payment lifecycle cases for the publicApiSecurity fixture. Every transition
// goes through the real HTTP routes and service transactions on the isolated
// database; only the Razorpay boundary (and one SMTP failure) is faked. The
// fixture calls run(context) after its own payment verification cases and
// prints each returned label. Fixtures are reused so this adds eight public
// checkouts, well inside the fixture's shared POST /orders limit.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

// Isolated event so the base fixture rows stay untouched for later browser checks.
const EVENT = 9101, PASS = 9101, FREE = 9102;
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function run({ db, request, a, admin, payload, providerOrders, providerPayments }) {
  const labels = [];
  const asOrg = fn => db.run(a.org, fn);
  const one = async (sql, args) => (await asOrg(() => db.query(sql, args)))[0][0];
  const rows = async (sql, args) => (await asOrg(() => db.query(sql, args)))[0];
  const payment = async orderId => (await db.platform.query('SELECT * FROM booking_payments WHERE organization_id=? AND order_id=?', [a.org.id, orderId]))[0][0];
  const sold = async typeId => (await one('SELECT sold FROM ticket_types WHERE id=?', [typeId])).sold;
  const orderStatus = async orderId => (await one('SELECT status FROM orders WHERE id=?', [orderId])).status;
  const checkoutHash = async orderId => (await one('SELECT checkout_request_hash FROM orders WHERE id=?', [orderId])).checkout_request_hash;
  const claims = (table, orderId) => rows('SELECT * FROM ' + table + ' WHERE order_id=?', [orderId]);
  const redemption = async orderId => (await one('SELECT status FROM coupon_redemptions WHERE order_id=?', [orderId])).status;
  const wallet = async orderId => (await rows('SELECT entry_type FROM event_wallet_entries WHERE order_id=? ORDER BY id', [orderId])).map(row => row.entry_type);

  // Provider boundary: payment listing for an order and refund creation, both
  // backed by the fixture's captured provider state.
  const nativeFetch = global.fetch;
  const refunds = [];
  global.fetch = async (url, options = {}) => {
    const address = String(url);
    const path = address.startsWith('https://api.razorpay.com/v1/') ? address.split('/v1/')[1] : null;
    const list = path && /^orders\/([^/]+)\/payments$/.exec(path);
    if (list) return Response.json({ items: [...providerPayments.values()].filter(row => row.order_id === list[1]) });
    const refundList = path && /^payments\/([^/]+)\/refunds$/.exec(path);
    if (refundList && (options.method || 'GET') === 'GET') {
      const listed = refunds.filter(row => row.payment_id === refundList[1]);
      return Response.json({ entity: 'collection', count: listed.length, items: listed });
    }
    const refund = path && /^payments\/([^/]+)\/refund$/.exec(path);
    if (refund && options.method === 'POST') {
      const created = { id: 'rfnd_lifecycle_' + refunds.length, payment_id: refund[1], amount: JSON.parse(options.body).amount, status: 'processed' };
      refunds.push(created);
      return Response.json(created);
    }
    return nativeFetch(url, options);
  };

  // SMTP boundary: observe what the resend route hands to the mailer and let one delivery fail.
  const mailer = require('../services/mailer');
  const deliver = mailer.send;
  const mailed = [];
  let smtpFailure = null;
  mailer.send = async (...args) => {
    if (smtpFailure) { const message = smtpFailure; smtpFailure = null; throw new Error(message); }
    const messageId = await deliver(...args);
    mailed.push({ to: args[1], html: args[2].html });
    return messageId;
  };

  const form = { title: 'Attendee details', enabled: true, attendee_mode: 'fields', fields: [{ id: 'f_name', type: 'name', label: 'Full name', required: true, width: 12, maxLength: 150 }, { id: 'f_email', type: 'email', label: 'Email', required: true, width: 12, maxLength: 150 }] };
  await asOrg(async () => {
    await db.query("INSERT INTO events(id,title,slug,venue,city,start_datetime,end_datetime,status) VALUES (?,'Payment lifecycle fixture','payment-lifecycle-fixture','Fixture Hall','Hyderabad','2035-01-01 09:00:00','2035-01-02 18:00:00','published')", [EVENT]);
    await db.query("INSERT INTO ticket_types(id,event_id,name,price,quantity,sold,is_active,min_per_order,max_per_order) VALUES (?,?,'Lifecycle pass',50,100,0,1,1,10),(?,?,'Lifecycle free',0,100,0,1,1,10)", [PASS, EVENT, FREE, EVENT]);
    await db.query('INSERT INTO event_registration_forms(event_id,config_json,revision) VALUES (?,?,1)', [EVENT, JSON.stringify(form)]);
  });

  const guest = extra => ({ registration_answers: { f_name: 'Lifecycle Guest', f_email: 'lifecycle@fixture.test' }, ...extra });
  const checkoutBody = (typeId = PASS, extra = {}, attendee = {}) => {
    const body = { ...payload(typeId), event_id: EVENT, ...extra };
    body.items[0].attendees = [guest(attendee)];
    return body;
  };
  const startPending = async (attendee = {}, extra = {}) => {
    const body = checkoutBody(PASS, extra, attendee);
    const result = (await request(a.path + '/orders', { method: 'POST', body, status: 201 })).data;
    assert.equal(result.paid, false);
    assert.equal(result.tickets.length, 0);
    return { body, orderId: result.order.id, providerOrderId: result.payment.order_id };
  };
  // A later checkout through the real booking transaction; a retained claim must reject it there.
  const reserve = body => asOrg(() => require('../models/Order').createWithTickets({ ...body, payment: { id: crypto.randomUUID(), request_hash: sha256(body.request_key) } }));
  const keySecret = (await require('../saas/paymentSettings').get()).key_secret;
  const captureAtProvider = booking => {
    const providerOrder = providerOrders.get(booking.providerOrderId);
    providerOrder.status = 'paid';
    const captured = { id: 'pay_lifecycle_' + crypto.randomBytes(6).toString('hex'), order_id: providerOrder.id, status: 'captured', captured: true, amount: providerOrder.amount, currency: providerOrder.currency };
    providerPayments.set(captured.id, captured);
    return captured;
  };
  const captureJson = (booking, token = booking.body.request_key) => {
    const captured = captureAtProvider(booking);
    const proof = { razorpay_order_id: captured.order_id, razorpay_payment_id: captured.id, razorpay_signature: crypto.createHmac('sha256', keySecret).update(captured.order_id + '|' + captured.id).digest('hex') };
    return request(a.path + '/booking-payments/verify', { method: 'POST', body: proof, headers: { 'x-booking-token': token } });
  };
  const capture = async booking => (await captureJson(booking)).data;
  const status = (token, expected = 200) => request(a.path + '/booking-payments/status', { method: 'POST', body: {}, headers: { 'x-booking-token': token }, status: expected });
  // Move a hold past its expiry; the real reconcile path then releases it.
  const lapse = orderId => db.platform.query('UPDATE booking_payments SET expires_at=DATE_SUB(NOW(),INTERVAL 1 SECOND) WHERE organization_id=? AND order_id=?', [a.org.id, orderId]);
  const resend = (orderId, expected = 200) => request(a.path + '/admin/orders/' + orderId + '/resend-payment-link', { method: 'POST', headers: admin, status: expected });
  const refund = orderId => request(a.path + '/admin/orders/' + orderId + '/refund', { method: 'PATCH', headers: admin });
  const tokenOf = response => new URL(response.link).searchParams.get('resume');
  // A race may legitimately end either way; the shared request() helper asserts one status.
  const attempt = promise => promise.then(body => ({ status: 200, body }), error => {
    if (error && error.code === 'ERR_ASSERTION' && typeof error.actual === 'number') return { status: error.actual, body: null };
    throw error;
  });
  // Hold the event row the real transactions lock first, queue two requests behind it, then let both proceed.
  const waitForBlocked = async count => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const [[row]] = await db.platform.query("SELECT COUNT(DISTINCT w.requesting_trx_id) count FROM information_schema.INNODB_LOCK_WAITS w JOIN information_schema.INNODB_LOCKS l ON l.lock_id=w.requested_lock_id WHERE l.lock_table=?", ['`' + a.org.db_name + '`.`events`']);
      if (Number(row.count) >= count) return;
      await sleep(150); // Allow InnoDB's information-schema snapshot to refresh.
    }
    const [waiting] = await db.platform.query('SELECT l.lock_table,l.lock_index,l.lock_data,t.trx_query FROM information_schema.INNODB_LOCK_WAITS w JOIN information_schema.INNODB_LOCKS l ON l.lock_id=w.requested_lock_id JOIN information_schema.INNODB_TRX t ON t.trx_id=w.requesting_trx_id');
    throw new Error('Concurrent lifecycle requests did not reach the event lock: '+JSON.stringify(waiting));
  };
  const race = async (first, second) => {
    const gate = await asOrg(() => db.getConnection());
    try {
      await gate.beginTransaction();
      const [locked] = await gate.query('SELECT id FROM events WHERE id=? FOR UPDATE', [EVENT]);
      assert.deepEqual(locked.map(row=>row.id),[EVENT]);
      const earlier = attempt(first());
      await waitForBlocked(1);
      const later = attempt(second());
      await waitForBlocked(2);
      await gate.commit();
      return Promise.all([earlier, later]);
    } finally {
      await gate.rollback().catch(() => {});
      gate.release();
    }
  };
  const archive = require('../services/archiveBookings');

  try {
    const orders = [];
    let archived = 0, held = 0;
    const track = booking => { orders.push(booking.orderId); return booking; };
    const base = await sold(PASS);
    const providerOrdersBefore = providerOrders.size;

    // One live hold carries every resend case, then the capture race and the archived refund.
    const live = track(await startPending());
    held += 1;
    const original = await payment(live.orderId);
    let liveToken = tokenOf(await resend(live.orderId));
    assert.match(liveToken, /^[a-f0-9]{48}$/);
    const rearmed = await payment(live.orderId);
    assert.equal(rearmed.status, 'pending');
    assert.equal(rearmed.provider_order_id, original.provider_order_id);
    assert.equal(rearmed.request_hash, sha256(liveToken));
    assert.equal(await checkoutHash(live.orderId), rearmed.request_hash);
    assert(rearmed.expires_at > original.expires_at);
    assert.equal(mailed.at(-1).to, 'lifecycle@fixture.test');
    assert(mailed.at(-1).html.includes(liveToken));
    await status(live.body.request_key, 404);
    const resumed = (await status(liveToken)).data;
    assert.equal(resumed.paid, false);
    assert.equal(resumed.order.id, live.orderId);
    assert.equal(resumed.payment.order_id, original.provider_order_id);
    assert.equal(resumed.payment.can_pay, true);
    assert.equal(await sold(PASS), base + held);
    assert.equal(providerOrders.size, providerOrdersBefore + 1);
    labels.push('resend re-arms a live hold: one rotated link resumes the same provider order, the old token is dead and inventory is untouched');

    const links = (await Promise.all([1, 2, 3].map(() => resend(live.orderId)))).map(tokenOf);
    assert.equal(new Set(links).size, 3);
    assert(!links.includes(liveToken));
    const newestState = await payment(live.orderId);
    assert.equal(newestState.status, 'pending');
    assert.equal(await checkoutHash(live.orderId), newestState.request_hash);
    const newest = links.find(value => sha256(value) === newestState.request_hash);
    assert(newest, 'exactly one concurrent link must match the stored hashes');
    for (const stale of [...links.filter(value => value !== newest), liveToken]) await status(stale, 404);
    liveToken = newest;
    assert.equal((await status(liveToken)).data.payment.can_pay, true);
    labels.push('concurrent resends serialize: both hashes stay equal and only the newest link resumes');

    smtpFailure = '535 SECRET_VALUE smtp-secret';
    const undelivered = await resend(live.orderId);
    liveToken = tokenOf(undelivered);
    assert.match(undelivered.message, /could not be sent/);
    assert.doesNotMatch(JSON.stringify(undelivered), /SECRET_VALUE|smtp-secret/);
    assert.equal((await payment(live.orderId)).request_hash, sha256(liveToken));
    assert.equal((await status(liveToken)).data.order.id, live.orderId);
    labels.push('an SMTP failure during resend returns a safe message while the refreshed link still works');

    const [captured, linkRefresh] = await race(() => captureJson(live, liveToken), () => resend(live.orderId));
    const paidState = await payment(live.orderId);
    assert.equal(paidState.status, 'paid');
    assert.equal(await orderStatus(live.orderId), 'paid');
    assert.equal(await checkoutHash(live.orderId), paidState.request_hash);
    assert.deepEqual((await rows('SELECT status FROM tickets WHERE order_id=?', [live.orderId])).map(row => row.status), ['valid']);
    assert.deepEqual(await wallet(live.orderId), ['booking']);
    assert.equal(await sold(PASS), base + held);
    const current = linkRefresh.status === 200 ? tokenOf(linkRefresh.body) : liveToken;
    assert.equal(sha256(current), paidState.request_hash);
    assert.equal(captured.status, 200);
    assert.equal(captured.body.data.paid, true);
    assert.equal(captured.body.data.tickets.length, 1);
    assert.ok([200, 409].includes(linkRefresh.status));
    const settled = (await status(current)).data;
    assert.equal(settled.paid, true);
    assert.equal(settled.tickets.length, 1);
    assert.match((await resend(live.orderId, 409)).message, /paid/);
    labels.push('a capture racing a resend ends paid exactly once with matching hashes, one ticket and one wallet credit');

    // Archival releases the paid inventory once; the gateway refund then only returns the money.
    const beforeArchive = await sold(PASS);
    assert.deepEqual(await asOrg(() => archive([live.orderId])), { archived: 1 });
    archived += 1;
    assert.equal(await sold(PASS), beforeArchive - 1);
    assert.equal((await refund(live.orderId)).data.payment.status, 'refunded');
    assert.equal(await sold(PASS), beforeArchive - 1);
    assert.equal(await orderStatus(live.orderId), 'refunded');
    assert.deepEqual(await wallet(live.orderId), ['booking', 'reversal']);
    await resend(live.orderId, 404);
    held -= 1;
    await request(a.path + '/admin/orders/999999999/resend-payment-link', { method: 'POST', headers: admin, status: 404 });
    await request(a.path + '/admin/orders/not-an-id/resend-payment-link', { method: 'POST', headers: admin, status: 404 });
    labels.push('the gateway refund path refunds an archived paid booking without releasing inventory twice; paid and refunded stays refused for resend');

    // A lapsed hold that the sweep has not released yet is neither extended nor revived.
    const lapsed = track(await startPending());
    await lapse(lapsed.orderId);
    const lapsedState = await payment(lapsed.orderId);
    const delivered = mailed.length;
    assert.match((await resend(lapsed.orderId, 409)).message, /expired/);
    const untouched = await payment(lapsed.orderId);
    assert.equal(untouched.status, 'pending');
    assert.equal(untouched.request_hash, lapsedState.request_hash);
    assert.equal(untouched.expires_at, lapsedState.expires_at);
    assert.equal(mailed.length, delivered);
    labels.push('a lapsed hold is refused without being extended');

    // The same lapsed hold: expiry and resend race for the event lock.
    const [expired, refreshed] = await race(() => status(lapsed.body.request_key), () => resend(lapsed.orderId));
    assert.equal(refreshed.status, 409);
    assert.equal(expired.status, 200);
    assert.equal(expired.body.data.payment.status, 'expired');
    assert.equal((await payment(lapsed.orderId)).status, 'expired');
    assert.equal(await orderStatus(lapsed.orderId), 'cancelled');
    assert.match((await resend(lapsed.orderId, 409)).message, /cancelled/);
    assert.equal(await sold(PASS), base + held);
    labels.push('an expiry racing a resend ends as one serial outcome; an expired hold stays released and refused');

    // A capture the provider reports after that expiry reinstates this very booking once: same ticket
    // count, stock, ledger credit and mail jobs however many verify, status and webhook calls deliver it.
    const lateOrderBefore = await one('SELECT total_amount,booking_ref,checkout_request_hash,customer_name FROM orders WHERE id=?', [lapsed.orderId]);
    const refundsBeforeLate = refunds.length;
    const lateCapture = captureAtProvider(lapsed);
    const lateProof = { razorpay_order_id: lateCapture.order_id, razorpay_payment_id: lateCapture.id, razorpay_signature: crypto.createHmac('sha256', keySecret).update(lateCapture.order_id + '|' + lateCapture.id).digest('hex') };
    const lateVerify = () => request(a.path + '/booking-payments/verify', { method: 'POST', body: lateProof, headers: { 'x-booking-token': lapsed.body.request_key } });
    const bookingPayments = require('../services/bookingPayments');
    const providerConfig = await require('../saas/paymentSettings').get();
    const lateWebhook = name => bookingPayments.webhookEvent({ event: name, payload: { payment: { entity: lateCapture } } }, providerConfig);
    // At most three deliveries at once: each holds a connection while it waits for the event lock.
    const deliveredLate = await Promise.all([lateVerify(), status(lapsed.body.request_key), lateWebhook('payment.captured')]);
    const replayedLate = await Promise.all([lateVerify(), lateWebhook('order.paid')]);
    for (const response of [deliveredLate[0], deliveredLate[1], replayedLate[0]]) {
      assert.equal(response.data.paid, true);
      assert.equal(response.data.tickets.length, 1);
    }
    assert.deepEqual([deliveredLate[2], replayedLate[1]], [true, true]);
    const recovered = await payment(lapsed.orderId);
    assert.equal(recovered.status, 'paid');
    assert.equal(recovered.provider_payment_id, lateCapture.id);
    assert.equal(await orderStatus(lapsed.orderId), 'paid');
    assert.deepEqual(await one('SELECT total_amount,booking_ref,checkout_request_hash,customer_name FROM orders WHERE id=?', [lapsed.orderId]), lateOrderBefore);
    const lateTickets = await rows('SELECT t.status,t.attendee_id,a.id attendee FROM tickets t LEFT JOIN order_attendees a ON a.id=t.attendee_id WHERE t.order_id=?', [lapsed.orderId]);
    assert.equal(lateTickets.length, 1);
    assert.equal(lateTickets[0].status, 'valid');
    assert.equal(lateTickets[0].attendee_id, lateTickets[0].attendee);
    assert.deepEqual(await wallet(lapsed.orderId), ['booking']);
    const lateMail = async () => Object.fromEntries((await rows('SELECT event_key,COUNT(*) n FROM mail_outbox WHERE order_id=? GROUP BY event_key', [lapsed.orderId])).map(row => [row.event_key, Number(row.n)]));
    assert.deepEqual(await lateMail(), { booking_confirmed: 1, payment_successful: 1 });
    held += 1;
    assert.equal(await sold(PASS), base + held);
    assert.equal(refunds.length, refundsBeforeLate, 'A late capture must never start an automatic refund');
    // Replays and the expiry sweep leave the recovered booking exactly as it is.
    await lateVerify();
    assert.equal((await status(lapsed.body.request_key)).data.tickets.length, 1);
    await bookingPayments.expire(recovered);
    await bookingPayments.sweep();
    assert.deepEqual(await payment(lapsed.orderId), recovered);
    assert.deepEqual(await lateMail(), { booking_confirmed: 1, payment_successful: 1 });
    assert.deepEqual(await wallet(lapsed.orderId), ['booking']);
    assert.equal((await rows('SELECT id FROM tickets WHERE order_id=?', [lapsed.orderId])).length, 1);
    assert.equal(await sold(PASS), base + held);
    assert.match((await resend(lapsed.orderId, 409)).message, /paid/);
    labels.push('a capture arriving after expiry reinstates the same booking once across concurrent verify, status and webhook deliveries: one ticket, one wallet credit, one mail set, no refund');

    const freeQuote = (await request(a.path + '/checkout/quote', { method: 'POST', body: { event_id: EVENT, items: [{ ticket_type_id: FREE, qty: 1 }] } })).data;
    assert.equal(freeQuote.total_minor, 0);
    const startFree = async () => (await request(a.path + '/orders', { method: 'POST', body: checkoutBody(FREE, { pricing_token: freeQuote.pricing_token }), status: 201 })).data;
    const archivedFree = await startFree();
    orders.push(archivedFree.order.id);
    assert.equal(archivedFree.paid, true);
    assert.equal(archivedFree.tickets.length, 1);
    assert.equal(await sold(FREE), 1);
    assert.deepEqual(await asOrg(() => archive([archivedFree.order.id])), { archived: 1 });
    archived += 1;
    assert.equal(await sold(FREE), 0);
    assert.match((await request(a.path + '/admin/orders/' + archivedFree.order.id + '/cancel', { method: 'PATCH', headers: admin, status: 404 })).message, /not found/i);
    assert.match((await request(a.path + '/admin/orders/' + archivedFree.order.id + '/refund', { method: 'PATCH', headers: admin, status: 404 })).message, /not found/i);
    assert.equal(await sold(FREE), 0);
    const archivedRow = await one('SELECT status,archived_at FROM orders WHERE id=?', [archivedFree.order.id]);
    assert(archivedRow.archived_at);
    assert.equal(archivedRow.status, 'paid');
    assert.deepEqual(await wallet(archivedFree.order.id), ['booking']);
    const openFree = await startFree();
    orders.push(openFree.order.id);
    assert.equal(await sold(FREE), 1);
    assert.equal((await request(a.path + '/admin/orders/' + openFree.order.id + '/cancel', { method: 'PATCH', headers: admin })).data.order.status, 'cancelled');
    assert.equal(await sold(FREE), 0);
    assert.match((await request(a.path + '/admin/orders/' + openFree.order.id + '/refund', { method: 'PATCH', headers: admin, status: 409 })).message, /already cancelled/);
    assert.equal(await sold(FREE), 0);
    labels.push('an archived free booking cannot be cancelled or refunded again; an open one still cancels exactly once');

    const couponCode = 'LIFE-' + crypto.randomBytes(3).toString('hex').toUpperCase();
    await request(a.path + '/admin/coupons', { method: 'POST', headers: admin, status: 201, body: { code: couponCode, kind: 'fixed', value: '10', event_id: EVENT, ticket_scope: 'selected', ticket_type_ids: [PASS], enabled: true, usage_limit: 2, student_fields: true } });
    const student = { college_name: 'Fixture College', student_id: 'LIFE-ABANDON' };
    const abandoned = track(await startPending(student, { coupon_code: couponCode }));
    assert.equal(Number((await one('SELECT total_amount FROM orders WHERE id=?', [abandoned.orderId])).total_amount), 40);
    assert.deepEqual((await claims('event_student_registrations', abandoned.orderId)).map(row => row.student_id), ['LIFE-ABANDON']);
    assert.equal(await redemption(abandoned.orderId), 'reserved');
    await lapse(abandoned.orderId);
    assert.equal((await status(abandoned.body.request_key)).data.payment.status, 'expired');
    assert.deepEqual(await claims('event_student_registrations', abandoned.orderId), []);
    assert.equal(await redemption(abandoned.orderId), 'released');
    const fulfilled = track(await startPending(student, { coupon_code: couponCode }));
    assert.equal((await capture(fulfilled)).paid, true);
    held += 1;
    assert.deepEqual((await claims('event_student_registrations', fulfilled.orderId)).map(row => [row.student_id, row.college_name]), [['LIFE-ABANDON', 'Fixture College']]);
    assert.equal(await redemption(fulfilled.orderId), 'redeemed');
    await assert.rejects(reserve(checkoutBody(PASS, { coupon_code: couponCode }, student)), error => error.statusCode === 409 && /already been used/.test(error.message));
    assert.equal((await refund(fulfilled.orderId)).data.payment.status, 'refunded');
    held -= 1;
    assert.deepEqual((await claims('event_student_registrations', fulfilled.orderId)).map(row => row.student_id), ['LIFE-ABANDON']);
    assert.equal(await redemption(fulfilled.orderId), 'redeemed');
    assert.equal(await sold(PASS), base + held);
    labels.push('an abandoned student coupon releases its claim and discount on expiry; a paid claim persists through refund');

    await asOrg(() => require('../services/udyam').saveSettings(EVENT, { enabled: true, mode: 'manual', per_ticket_minor: 1000, placeholder: 'UDYAM-TS-09-0216688', revision: 0 }, 1));
    const number = { udyam_number: 'UDYAM-TS-09-0216688' };
    const abandonedUdyam = track(await startPending(number));
    assert.equal(Number((await one('SELECT total_amount FROM orders WHERE id=?', [abandonedUdyam.orderId])).total_amount), 40);
    assert.equal((await claims('event_udyam_registrations', abandonedUdyam.orderId)).length, 1);
    await lapse(abandonedUdyam.orderId);
    assert.equal((await status(abandonedUdyam.body.request_key)).data.payment.status, 'expired');
    assert.deepEqual(await claims('event_udyam_registrations', abandonedUdyam.orderId), []);
    const fulfilledUdyam = track(await startPending(number));
    assert.equal((await capture(fulfilledUdyam)).paid, true);
    held += 1;
    assert.equal((await claims('event_udyam_registrations', fulfilledUdyam.orderId)).length, 1);
    await assert.rejects(reserve(checkoutBody(PASS, {}, number)), error => error.statusCode === 409 && /already been used/.test(error.message));
    labels.push('an abandoned Udyam number is released on expiry and reusable; a paid registration stays claimed');

    // A late capture goes to manual review (never fulfillment) when it cannot be reinstated exactly:
    // here the Udyam number was meanwhile claimed by the fulfilled booking above.
    const capturedLate = captureAtProvider(abandonedUdyam);
    const reviewed = (await status(abandonedUdyam.body.request_key)).data;
    assert.equal(reviewed.payment.status, 'review');
    assert.equal(reviewed.paid, false);
    assert.deepEqual(reviewed.tickets, []);
    assert.equal(await orderStatus(abandonedUdyam.orderId), 'cancelled');
    assert.equal((await payment(abandonedUdyam.orderId)).provider_payment_id, capturedLate.id);
    const reviewedId = (await payment(abandonedUdyam.orderId)).id;
    const reviewAudit = (await db.platform.query("SELECT details_json FROM platform_audit WHERE organization_id=? AND action='payment.review'", [a.org.id]))[0].map(row => JSON.parse(row.details_json)).filter(entry => entry.booking_payment_id === reviewedId);
    assert.equal(reviewAudit.length, 1);
    assert.equal(reviewAudit[0].reason, 'late_capture');
    assert.deepEqual(reviewAudit[0].blockers.map(blocker => blocker.code), ['udyam_claim_conflict']);
    assert.equal((await claims('event_udyam_registrations', fulfilledUdyam.orderId)).length, 1);
    assert.equal(await sold(PASS), base + held);
    const beforeReview = await payment(abandonedUdyam.orderId);
    const beforeReviewOrder = await one('SELECT * FROM orders WHERE id=?', [abandonedUdyam.orderId]);
    const beforeReviewWallet = await wallet(abandonedUdyam.orderId);
    const providerFetch = global.fetch;
    let manualReviewCalls = 0;
    global.fetch = (url, ...args) => {
      if (String(url).includes(beforeReview.provider_order_id) || String(url).includes(beforeReview.provider_payment_id)) manualReviewCalls++;
      return providerFetch(url, ...args);
    };
    try {
      await require('../services/bookingPayments').sweep();
      assert.equal((await status(abandonedUdyam.body.request_key)).data.payment.status, 'review');
      assert.equal(manualReviewCalls, 0, 'Manual review must not repeatedly call the provider or initiate a refund');
      assert.deepEqual(await payment(abandonedUdyam.orderId), beforeReview);
      assert.deepEqual(await one('SELECT * FROM orders WHERE id=?', [abandonedUdyam.orderId]), beforeReviewOrder);
      assert.deepEqual(await wallet(abandonedUdyam.orderId), beforeReviewWallet);
      assert.deepEqual(await rows('SELECT id FROM tickets WHERE order_id=?', [abandonedUdyam.orderId]), []);
    } finally { global.fetch = providerFetch; }
    labels.push('manual payment review survives background sweeps and customer status reads without provider calls or booking/payment/ledger changes');
    assert.equal((await refund(abandonedUdyam.orderId)).data.payment.status, 'refunded');
    assert.equal(await sold(PASS), base + held);
    assert.deepEqual(await claims('event_udyam_registrations', abandonedUdyam.orderId), []);
    labels.push('a late capture whose Udyam number was meanwhile claimed goes to review and refunds without reviving inventory or claims');

    // Leave the fixture as found: release remaining holds, archive this event's bookings, hide the event.
    for (const orderId of orders) {
      const state = await payment(orderId);
      if (state && state.status === 'pending') {
        await lapse(orderId);
        await asOrg(() => require('../services/bookingPayments').expire(state));
      }
    }
    assert.deepEqual(await asOrg(() => archive(orders)), { archived: orders.length - archived });
    await asOrg(() => db.query("UPDATE events SET status='draft' WHERE id=?", [EVENT]));
    assert.equal(await sold(PASS), 0);
    assert.equal(await sold(FREE), 0);
  } finally {
    global.fetch = nativeFetch;
    mailer.send = deliver;
  }
  return labels;
}

module.exports = { run };
