const router = require('express').Router();
const controller = require('../controllers/orderController');
const { verifyToken } = require('../middleware/auth');

router.use(verifyToken);

router.use('/tickets', require('./ticketReportRoutes'));
router.get('/', controller.list);
router.get('/:id', controller.detail);
router.get('/:id/registration-files/:field',require('../middleware/errorHandler').asyncHandler(async(req,res)=>{
 const [[file]]=await require('../config/db').query('SELECT file_name,mime_type,file_data FROM registration_answer_files WHERE order_id=? AND field_id=?',[req.params.id,req.params.field]);
 if(!file)return res.status(404).json({success:false,message:'Attachment not found.'});
 res.attachment(file.file_name);res.set('Content-Type',file.mime_type);res.set('X-Content-Type-Options','nosniff');res.set('Cache-Control','private, no-store');res.send(file.file_data);
}));
router.get('/:id/attendees/:attendeeId/files/:field',require('../middleware/errorHandler').asyncHandler(async(req,res)=>{
 const [[file]]=await require('../config/db').query('SELECT f.file_name,f.mime_type,f.file_data FROM attendee_registration_files f JOIN order_attendees a ON a.id=f.attendee_id WHERE a.order_id=? AND a.id=? AND f.field_id=?',[req.params.id,req.params.attendeeId,req.params.field]);
 if(!file)return res.status(404).json({success:false,message:'Attachment not found.'});
 res.attachment(file.file_name);res.set('Content-Type',file.mime_type);res.set('X-Content-Type-Options','nosniff');res.set('Cache-Control','private, no-store');res.send(file.file_data);
}));


// GET /admin/orders/:id/files — inventory of every file attached to a booking
router.get('/:id/files', require('../middleware/errorHandler').asyncHandler(async (req, res) => {
  const db = require('../config/db');
  const [[order]] = await db.query('SELECT id FROM orders WHERE id=? AND archived_at IS NULL', [req.params.id]);
  if (!order) return res.status(404).json({ success: false, message: 'Booking not found.' });
  const [tickets] = await db.query('SELECT id, ticket_code, attendee_name FROM tickets WHERE order_id=? ORDER BY id', [order.id]);
  const registration = await require('../services/registrationForms').forOrder(order.id);
  const fields = (registration && registration.form && registration.form.fields) || [];
  const labelOf = fid => { const f = fields.find(x => x.id === fid); return (f && f.label) || fid; };
  const [orderFiles] = await db.query('SELECT field_id, file_name, mime_type, LENGTH(file_data) size FROM registration_answer_files WHERE order_id=?', [order.id]);
  const [attendeeFiles] = await db.query('SELECT f.attendee_id, a.name attendee_name, f.field_id, f.file_name, f.mime_type, LENGTH(f.file_data) size FROM attendee_registration_files f JOIN order_attendees a ON a.id=f.attendee_id WHERE a.order_id=? ORDER BY a.id, f.field_id', [order.id]);
  res.json({ success: true, data: {
    tickets: tickets.map(t => ({ id: t.id, ticket_code: t.ticket_code, attendee_name: t.attendee_name, pdf_url: `/admin/orders/${order.id}/tickets/${t.id}/pdf` })),
    orderFiles: orderFiles.map(f => ({ ...f, label: labelOf(f.field_id), url: `/admin/orders/${order.id}/registration-files/${encodeURIComponent(f.field_id)}` })),
    attendeeFiles: attendeeFiles.map(f => ({ ...f, label: labelOf(f.field_id), url: `/admin/orders/${order.id}/attendees/${f.attendee_id}/files/${encodeURIComponent(f.field_id)}` })),
  } });
}));

// GET /admin/orders/:id/tickets/:ticketId/pdf — render one ticket PDF from its design snapshot
router.get('/:id/tickets/:ticketId/pdf', require('../middleware/errorHandler').asyncHandler(async (req, res) => {
  const Ticket = require('../models/Ticket');
  const tickets = await Ticket.findByOrderId(req.params.id);
  const t = tickets.find(x => String(x.id) === String(req.params.ticketId));
  if (!t) return res.status(404).json({ success: false, message: 'Ticket not found.' });
  const [[order]] = await require('../config/db').query('SELECT o.booking_ref, e.title event_title, e.start_datetime event_date, e.schedule_text event_schedule, e.venue, e.city FROM orders o JOIN events e ON e.id=o.event_id WHERE o.id=?', [req.params.id]);
  const data = { ...require('../services/ticketEmails').values(t, t.attendee_answers, {}), ...order, customer_name: t.attendee_name };
  const pdf = await require('../services/ticketPdf')(data);
  res.attachment('ticket-' + t.ticket_code + '.pdf');
  res.set('Content-Type', 'application/pdf');
  res.send(pdf);
}));

// POST /admin/orders/:id/resend-confirmation — re-send confirmation email with tickets
router.post('/:id/resend-confirmation', require('../middleware/errorHandler').asyncHandler(async (req, res) => {
  const db = require('../config/db');
  const Order = require('../models/Order');
  const mailer = require('../services/mailer');
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ success: false, message: 'Booking not found.' });
  if (order.status !== 'paid') return res.status(409).json({ success:false, message:'Only a paid booking can receive a ticket confirmation.' });
  const [tickets] = await db.query('SELECT COUNT(*) n FROM tickets WHERE order_id=?', [order.id]);
  if (!tickets[0].n) return res.status(409).json({ success: false, message: 'No tickets are issued for this booking yet.' });
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    // Do not replace an in-flight send or reset an automatic retry's stable Message-ID.
    const [existing] = await conn.query("SELECT id,status FROM mail_outbox WHERE order_id=? AND event_key='booking_confirmed' FOR UPDATE", [order.id]);
    if (!existing.some(job=>['pending','sending'].includes(job.status))) {
      await conn.query("DELETE FROM mail_outbox WHERE order_id=? AND event_key='booking_confirmed'", [order.id]);
      await mailer.enqueue(conn, order.id, 'booking_confirmed');
    }
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  await mailer.processOutbox();
  const db2 = require('../config/db');
  const [jobs] = await db2.query("SELECT status,error_message FROM mail_outbox WHERE order_id=? AND event_key='booking_confirmed'", [order.id]);
  if (!jobs.length) return res.status(409).json({ success: false, message: 'Could not queue the confirmation email. Try again.' });
  if (jobs.some(job=>['failed','skipped'].includes(job.status))) return res.status(502).json({ success: false, message: 'One or more confirmation emails need review in Email delivery. Check their delivery outcome before retrying.' });
  if (jobs.some(job=>['pending','sending'].includes(job.status))) return res.status(202).json({ success:true, message:'Confirmation queued with the same ticket. Delivery or an automatic retry is in progress; check Email delivery for the result.' });
  res.json({ success: true, message: `Confirmation email with the same ticket sent to ${order.email}.` });
}));

// POST /admin/orders/:id/resend-payment-link — email a fresh payment link for a pending booking,
// or a retry link for a booking that lapsed unpaid (same provider order, confirmed through late recovery)
router.post('/:id/resend-payment-link', require('../middleware/errorHandler').asyncHandler(async (req, res) => {
  const db = require('../config/db');
  const Studio = require('../models/Studio');
  const mailer = require('../services/mailer');
  const bookingPayments = require('../services/bookingPayments');
  // The service re-arms or re-opens the hold and rotates both checkout hashes in one locked
  // transaction. Everything below runs after it commits, so no lock is held while
  // settings, the template and SMTP are consulted.
  const [[payment]] = await db.platform.query('SELECT status,provider_payment_id FROM booking_payments WHERE organization_id=? AND order_id=?', [req.organization.id, req.params.id]);
  const lapsed = payment?.status === 'expired' && !payment.provider_payment_id;
  const { token, order, amount_minor, currency, expires_at } = lapsed ? await bookingPayments.retryPaymentLink(req.params.id) : await bookingPayments.refreshPaymentLink(req.params.id);
  const [items] = await db.query('SELECT ticket_type_id,qty FROM booking_reserved_items WHERE order_id=?', [order.id]);
  const cart = items.map(i => `${i.ticket_type_id}:${i.qty}`).join(',');
  const brand = await Studio.getSetting('brand');
  const link = brand.site_url.replace(/\/$/, '') + '/checkout/' + order.event_slug + '?cart=' + encodeURIComponent(cart) + '&resume=' + token;
  const amount = new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(amount_minor / 100);
  const payBy = lapsed ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(expires_at.replace(' ', 'T') + 'Z')) : '';

  const [tplRows] = await db.query("SELECT config_json FROM design_templates WHERE event_key='booking_confirmed' AND active=1 ORDER BY id LIMIT 1");
  const config = tplRows[0] ? JSON.parse(tplRows[0].config_json) : {};
  const { renderEmail } = require('../services/emailRenderer');
  const rendered = renderEmail({
    ...config,
    subject: `Complete your payment for ${order.booking_ref}`,
    title: 'Complete payment',
    body: lapsed
      ? `<p>Hi {{customer_name}},</p><p>Payment for your booking <strong>{{booking_ref}}</strong> for {{event_title}} was not completed, so the booking was cancelled. You can still have the same tickets.</p><p><strong>Amount due:</strong> {{amount}}</p><p>Pay by ${payBy} and your tickets will be emailed to you instantly.</p>`
      : `<p>Hi {{customer_name}},</p><p>Your booking <strong>{{booking_ref}}</strong> for {{event_title}} is reserved and waiting for payment.</p><p><strong>Amount due:</strong> {{amount}}</p><p>Your seats are held for a limited time. Complete the payment and your tickets will be emailed to you instantly.</p>`,
    button_name: 'Complete payment',
    button_url: link,
  }, brand, { customer_name: order.customer_name, booking_ref: order.booking_ref, event_title: order.event_title, amount, event_date: order.event_start, venue: order.venue, city: order.city });
  const smtp = await Studio.getSetting('smtp');
  try {
    await mailer.send(smtp, order.email.trim(), rendered);
  } catch {
    // SMTP errors can carry hostnames, credentials and provider internals.
    return res.json({ success: true, message: 'Payment link was refreshed, but the email could not be sent. Check the email settings and send it again.', link });
  }
  res.json({ success: true, message: `Payment link sent to ${order.email}.`, link });
}));
router.patch('/:id/cancel', controller.cancel);
router.patch('/:id/refund', controller.refund);

module.exports = router;
