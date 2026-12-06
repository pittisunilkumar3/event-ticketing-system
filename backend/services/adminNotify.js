// New-booking alerts for the organizer. Enqueued inside the payment
// transaction as a data-only row; delivery happens in the mail worker so an
// SMTP outage can never break or delay a booking.
const AdminNotify = {
  async enqueue(conn, orderId) {
    try {
      const [[order]] = await conn.query(
        'SELECT id, event_id, booking_ref, customer_name, email, total_amount, currency, status FROM orders WHERE id=?',
        [orderId]
      );
      if (!order || !order.event_id) return;
      const [[event]] = await conn.query('SELECT admin_notify_email FROM events WHERE id=?', [order.event_id]);
      const to = String(event?.admin_notify_email || '').trim().toLowerCase();
      if (!to) return;
      const [[template]] = await conn.query(
        "SELECT * FROM email_templates WHERE email_type='new_booking' AND template_type='admin' AND status=1 LIMIT 1"
      );
      if (!template) return;
      await conn.query(
        'INSERT IGNORE INTO mail_outbox (order_id, event_key, recipient_key, recipient_email, recipient_name, ticket_id, template_snapshot, status, error_message) VALUES (?,?,?,?,?,?,?,?,?)',
        [orderId, 'admin_booking_arrived', 'admin', to, 'Organizer', null, JSON.stringify({ admin_template: template }), 'pending', null]
      );
    } catch { /* a notification problem must never fail a booking */ }
  },
};
module.exports = AdminNotify;
