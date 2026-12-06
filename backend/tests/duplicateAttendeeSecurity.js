const assert = require('node:assert/strict');

async function run({ db, request, a, payload, providerOrders }) {
  const asOrg = fn => db.run(a.org, fn);
  const state = async () => {
    const [[tenant]] = await asOrg(() => db.query(`SELECT
      (SELECT COUNT(*) FROM orders) orders,
      (SELECT COUNT(*) FROM order_attendees) attendees,
      (SELECT COUNT(*) FROM tickets) tickets,
      (SELECT COUNT(*) FROM booking_reserved_items) reservations,
      (SELECT COUNT(*) FROM event_wallet_entries) wallet_entries,
      (SELECT COUNT(*) FROM mail_outbox) mail_jobs,
      (SELECT COALESCE(SUM(sold),0) FROM ticket_types) reserved_stock`));
    const [[payments]] = await db.platform.query('SELECT COUNT(*) n FROM booking_payments WHERE organization_id=?', [a.org.id]);
    return { ...tenant, payments: Number(payments.n), providerOrders: providerOrders.size };
  };
  const guest = { registration_answers: { f_name: 'Copied Guest', f_email: 'shared-family@fixture.test' } };
  const duplicate = payload(2);
  duplicate.items[0].qty = 2;
  duplicate.items[0].attendees = [structuredClone(guest), structuredClone(guest)];
  const before = await state();
  const rejected = async body => {
    const response = await request(a.path + '/orders', { method: 'POST', body, status: 400 });
    assert.match(response.message, /duplicate attendee/i);
    assert.match(response.message, /Attendee [12]/);
    assert.deepEqual(await state(), before, 'Rejected attendee copies must not create a booking, hold, payment, ticket, credit or email');
  };
  await rejected(duplicate);

  const normalized = payload(1);
  normalized.items[0].qty = 2;
  normalized.items[0].attendees = [structuredClone(guest), {
    registration_answers: { f_name: '  cOpIeD   gUeSt  ', f_email: 'SHARED-FAMILY@fixture.test' },
  }];
  await rejected(normalized);

  const mixed = payload(1);
  mixed.items[0].attendees = [structuredClone(guest)];
  mixed.items.push({ ...payload(2).items[0], attendees: [structuredClone(guest)] });
  await rejected(mixed);

  // Correct the same rejected request rather than silently discarding or merging a ticket.
  duplicate.items[0].attendees[1].registration_answers.f_name = 'Second Guest';
  const corrected = (await request(a.path + '/orders', { method: 'POST', body: duplicate, status: 201 })).data;
  assert.equal(corrected.paid, true);
  assert.equal(corrected.tickets.length, 2);
  assert.deepEqual(corrected.tickets.map(ticket => ticket.attendee_name), ['Copied Guest', 'Second Guest']);
  assert.equal(new Set(corrected.tickets.map(ticket => ticket.ticket_code)).size, 2);
  const [people] = await asOrg(() => db.query('SELECT name,email FROM order_attendees WHERE order_id=? ORDER BY position', [corrected.order.id]));
  assert.deepEqual(people.map(person => person.name), ['Copied Guest', 'Second Guest']);
  assert(people.every(person => person.email === guest.registration_answers.f_email));
  const after = await state();
  assert.equal(after.orders, before.orders + 1);
  assert.equal(after.attendees, before.attendees + 2);
  assert.equal(after.tickets, before.tickets + 2);
  assert.equal(after.reservations, before.reservations);
  assert.equal(after.wallet_entries, before.wallet_entries + 1);
  assert.equal(Number(after.reserved_stock), Number(before.reserved_stock) + 2);
  assert.equal(after.payments, before.payments);
  assert.equal(after.providerOrders, before.providerOrders);
  const repeated = (await request(a.path + '/orders', { method: 'POST', body: duplicate, status: 201 })).data;
  assert.equal(repeated.order.id, corrected.order.id);
  assert.deepEqual(repeated.tickets.map(ticket => ticket.ticket_code), corrected.tickets.map(ticket => ticket.ticket_code));
  assert.deepEqual(await state(), after, 'Retry must retain the same two tickets and one booking');
  return [
    'duplicate and normalized/cross-pass attendee copies are rejected through HTTP without inventory, payment, ticket or email side effects',
    'corrected distinct attendees can share contact email; retry preserves the original booking and exactly two tickets',
  ];
}

module.exports = { run };
