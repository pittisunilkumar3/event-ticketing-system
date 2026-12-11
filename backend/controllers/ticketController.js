const Ticket = require('../models/Ticket');
const scanner = require('../services/scanner');
const { asyncHandler } = require('../middleware/errorHandler');

/** GET /api/admin/tickets/:code — validate/lookup a ticket */
const lookup = asyncHandler(async (req, res) => {
  const ticket = await Ticket.findByCode(req.params.code.toUpperCase());
  if (!ticket) {
    return res.status(404).json({ success: false, message: 'Ticket not found. Invalid code.' });
  }
  res.json({ success: true, data: { ticket } });
});

/** POST /api/admin/tickets/checkin — admit a ticket to the selected event through the scanner core */
const checkIn = asyncHandler(async (req, res) => {
  const { ticket_code, event_id } = req.body || {};
  // Only the gate scanner may omit the event; the web screen always names it.
  const result = await scanner.checkIn({
    ticket_code,
    event_id: scanner.eventId(event_id),
  });
  const ticket = result.ticket ? await Ticket.findByCode(result.ticket.ticket_code) : null;
  const status = result.valid ? 200 : result.reason === 'not_found' ? 404 : 409;
  res.status(status).json({ success: result.valid, message: result.message, data: { reason: result.reason, ticket } });
});

module.exports = { lookup, checkIn };
