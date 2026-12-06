const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const db = require('../config/db');
const {fail} = require('./studioValidation');
const {siteUrl} = require('../saas/provision');
const issuer = 'ticketflow-booking-access';
const audience = 'booking-read';

function signingKey() {
  if (!process.env.JWT_SECRET) throw new Error('Booking access signing is not configured.');
  // Booking capabilities cannot be used as organizer or platform login tokens.
  return crypto.createHmac('sha256', process.env.JWT_SECRET).update(issuer).digest();
}
function issue(order) {
  return jwt.sign({organization_id: db.current().id, order_id: order.id, booking_ref: order.booking_ref}, signingKey(), {algorithm: 'HS256', issuer, audience, expiresIn: '30d'});
}
function authorize(token, reference) {
  try {
    if (typeof token !== 'string' || token.length > 2048) throw new Error('Missing access token');
    const claims = jwt.verify(token, signingKey(), {algorithms: ['HS256'], issuer, audience});
    if (claims.organization_id !== db.current().id || claims.booking_ref !== reference || !Number.isSafeInteger(claims.order_id) || claims.order_id < 1) throw new Error('Wrong booking');
    return claims;
  } catch {
    fail('A secure booking link is required. Request one using your booking reference and email.', 401);
  }
}
function link(order) {
  return siteUrl(db.current()).replace(/\/$/, '') + '/confirmation/' + encodeURIComponent(order.booking_ref) + '#access=' + encodeURIComponent(issue(order));
}
async function sendAccessLink(reference, inputEmail) {
  // Identical HTTP responses for missing bookings, mismatched email, and delivery errors.
  if (typeof inputEmail !== 'string' || inputEmail.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(inputEmail.trim())) return;
  const email = inputEmail.trim().toLowerCase();
  const order = await require('../models/Order').findByRef(reference);
  if (!order || !order.email || order.email.trim().toLowerCase() !== email) return;
  try {
    const smtp = await require('../models/Studio').getSetting('smtp');
    const url = link(order).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    await require('./mailer').send(smtp, email, {
      subject: 'Your secure booking link',
      html: '<p>Use this private link to view your booking and tickets:</p><p><a href="' + url + '">View my booking</a></p><p>This link expires in 30 days. Do not share it. If you did not request it, ignore this email.</p>',
    });
  } catch {
    console.error('Booking access email could not be delivered.');
  }
}
module.exports = {issue, authorize, link, sendAccessLink};
