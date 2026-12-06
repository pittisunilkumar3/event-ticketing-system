import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MemoryRouter} from 'react-router-dom';
import {createServer} from 'vite';
import {canSelectTicket, nextQuantity, validQuantity} from '../src/pages/ticketSelection.js';
import {bookingAccess, rememberBookingAccess, forgetBookingAccess} from '../src/pages/bookingAccess.js';

const ticket = {id: 1, name: 'General', price: 50, max_per_order: 10, min_per_order: 1, is_on_sale: true, sale_status: 'on_sale'};
assert.equal(canSelectTicket(ticket), true);
assert.equal(nextQuantity(ticket, 0, 1), 1);
assert.equal(validQuantity(ticket, 10), 10);
assert.equal(validQuantity(ticket, 11), 0);
assert.equal(canSelectTicket({...ticket, is_on_sale: false, sale_status: 'sold_out'}), false);
assert.equal(canSelectTicket({...ticket, is_active: 0}), false);
console.log('PASS selection works without disclosing capacity or remaining inventory.');

const storage = new Map();
globalThis.sessionStorage = {getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key)};
let url = new URL('http://localhost/o/alpha-expo/confirmation/TKT-AAAABBBB#access=private-fixture-token');
globalThis.window = {get location() { return url; }, history: {state: null, replaceState(_state, _title, value) { url = new URL(value, url); }}};
assert.equal(bookingAccess('TKT-AAAABBBB'), 'private-fixture-token');
assert.equal(url.hash, '');
assert.equal(url.search, '');
assert.equal(bookingAccess('TKT-CCCCDDDD'), null);
url = new URL('http://localhost/o/bravo-expo/confirmation/TKT-AAAABBBB');
assert.equal(bookingAccess('TKT-AAAABBBB'), null);
url = new URL('http://localhost/o/alpha-expo/confirmation/TKT-AAAABBBB');
assert.equal(bookingAccess('TKT-AAAABBBB'), 'private-fixture-token');
forgetBookingAccess('TKT-AAAABBBB');
assert.equal(bookingAccess('TKT-AAAABBBB'), null);
rememberBookingAccess('TKT-AAAABBBB', 'checkout-capability');
assert.equal(bookingAccess('TKT-AAAABBBB'), 'checkout-capability');
console.log('PASS private links leave the URL, remain booking/tenant-scoped, and can be revoked locally.');

const server = await createServer({plugins: [{name: 'privacy-api-fixture', enforce: 'pre', load(id) { if (id.endsWith('/src/api/client.js')) return 'export default {};'; }}], server: {middlewareMode: true, hmr: false, ws: false}, appType: 'custom'});
try {
  const {default: MyBookings} = await server.ssrLoadModule('/src/pages/MyBookings.jsx');
  const form = renderToStaticMarkup(React.createElement(MemoryRouter, {initialEntries: ['/my-bookings?ref=TKT-AAAABBBB']}, React.createElement(MyBookings)));
  assert.match(form, /type="email"/);
  assert.match(form, /value="TKT-AAAABBBB"/);
  assert.match(form, /Email my secure link/);
  assert.doesNotMatch(form, /href="[^\"]*confirmation/);
  const {default: EventTickets} = await server.ssrLoadModule('/src/pages/EventTickets.jsx');
  const options = renderToStaticMarkup(React.createElement(EventTickets, {ticketTypes: [ticket], selection: {1: 2}, onQuantity() {}, onCheckout() {}}));
  assert.match(options, /Continue to booking/);
  assert.match(options, /Add General ticket/);
  assert.doesNotMatch(options, /NaN|undefined/);
  const {BookingReceipt} = await server.ssrLoadModule('/src/pages/Confirmation.jsx');
  const receipt = renderToStaticMarkup(React.createElement(MemoryRouter, {}, React.createElement(BookingReceipt, {booking: {order: {booking_ref: 'TKT-AAAABBBB', status: 'paid', event_title: 'Private fixture', currency: 'INR', total_amount: '50.00'}, tickets: [{id: 1, ticket_code: 'TCK-AAAA-BBBB-CCCC', attendee_name: 'Authorized guest', type_name: 'General', status: 'valid', price: '50.00', design: {}}]}})));
  assert.match(receipt, /Authorized guest/);
  assert.match(receipt, /TCK-AAAA-BBBB-CCCC/);
  console.log('PASS recovery form requires email, public ticket controls work, and authorized tickets render.');
} finally {
  await server.close();
}
