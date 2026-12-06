const {availability} = require('./eventValidation');
const TicketType = require('../models/TicketType');

const pick = (row, fields) => Object.fromEntries(fields.filter(key => row[key] !== undefined).map(key => [key, row[key]]));
const cardFields = ['id','title','slug','summary','category','venue','city','banner_image','banner_small','start_datetime','end_datetime','schedule_text','status','min_price'];
const eventFields = [...cardFields,'visibility','description','address','organizer_name','organizer_email','age_policy','highlights','entry_instructions','page_theme'];
const ticketFields = ['id','event_id','name','description','price','list_price','price_label','sales_start','sales_end','min_per_order','max_per_order','sort_order','udyam_discount_minor'];
const orderFields = ['id','event_id','booking_ref','customer_name','email','phone','status','currency','total_amount','subtotal_amount','discount_amount','coupon_code','coupon_breakdown','taxable_amount','tax_amount','tax_snapshot','event_title','event_start','event_end','event_schedule','venue','city','created_at'];
const issuedFields = ['id','ticket_type_id','ticket_code','attendee_name','attendee_email','attendee_phone','attendee_answers','status','checked_in_at','type_name','price','design'];

function card(row) { return pick(row, cardFields); }
function event(row) { return pick(row, eventFields); }
function ticket(row, event, now) {
  const sale_status = availability(event, row, now);
  return {...pick(TicketType.withOffer({...row}), ticketFields), sale_status, is_on_sale: sale_status === 'on_sale'};
}
function booking(order, tickets = []) {
  return {order: pick(order, orderFields), tickets: tickets.map(row => pick(row, issuedFields))};
}
function checkout(result) {
  return {...pick(result, ['paid','payment','items','attendees']), ...booking(result.order, result.tickets), booking_access_token: require('./bookingAccess').issue(result.order)};
}
function payment(config) { return pick(config, ['provider','currency','mode','configured','has_webhook_secret']); }
module.exports = {card, event, ticket, booking, checkout, payment};
