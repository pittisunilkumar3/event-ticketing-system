const crypto=require('node:crypto');
const db=require('../config/db');
const {sqlName}=require('../saas/provision');
const settings=require('../saas/paymentSettings');
const gateway=require('../saas/payments');
const {fail}=require('./studioValidation');
const wallet=require('./eventWallet');
const {availability}=require('./eventValidation');
const table=sqlName(db.database)+'.booking_payments';
const central=name=>sqlName(db.database)+'.'+name;
const hash=token=>crypto.createHash('sha256').update(token).digest('hex');
function tokenHash(token){if(typeof token!=='string'||!/^[a-zA-Z0-9-]{32,80}$/.test(token))fail('A valid checkout reference is required.');return hash(token);}
async function lockedConfig(conn){
 const wrapped={query:(sql,args)=>conn.query(sql.replaceAll('platform_settings',central('platform_settings')),args)};
 await settings.lock(wrapped);return settings.get(wrapped);
}
async function register(conn,p){
 await conn.query(`INSERT INTO ${table}(id,organization_id,event_id,order_id,request_hash,key_id,mode,amount_minor,currency,expires_at) VALUES (?,?,?,?,?,?,?,?,?,DATE_ADD(NOW(),INTERVAL 15 MINUTE))`,
 [p.id,db.current().id,p.event_id,p.order_id,p.request_hash,p.gateway.key_id,p.gateway.key_id.startsWith('rzp_live_')?'live':'test',p.amount_minor,p.currency]);
}
async function findToken(token){const [[p]]=await db.platform.query('SELECT *,expires_at>NOW() can_pay FROM booking_payments WHERE organization_id=? AND request_hash=?',[db.current().id,tokenHash(token)]);if(!p)fail('Checkout not found.',404);return p;}
async function configFor(p){return settings.forPayment(p.key_id);}
// Authorization happens before provider I/O. A concurrent resend may rotate the
// nonce meanwhile; finish that already-authorized request using the immutable payment id.
async function refreshedCheckout(p){
 const [[latest]]=await db.platform.query('SELECT *,expires_at>NOW() can_pay FROM booking_payments WHERE id=? AND organization_id=?',[p.id,db.current().id]);
 if(!latest)fail('Checkout not found.',404);
 return checkout(latest);
}
async function create(payload,token){
 const request_hash=tokenHash(token);
 const [[prior]]=await db.query('SELECT id,event_id,status,archived_at FROM orders WHERE checkout_request_hash=?',[request_hash]);
 if(prior?.archived_at)fail('This booking has been removed.',410);
 if(prior && prior.event_id!==Number(payload.event_id))fail('This checkout belongs to another event.',409);
 if(prior?.status==='paid'){const order=await require('../models/Order').findById(prior.id);return {paid:true,order,tickets:await require('../models/Ticket').findByOrderId(prior.id)};}
 let [[p]]=await db.platform.query('SELECT *,expires_at>NOW() can_pay FROM booking_payments WHERE organization_id=? AND request_hash=?',[db.current().id,request_hash]);
 if(!p){
  let result;
  try{result=await require('../models/Order').createWithTickets({...payload,payment:{id:crypto.randomUUID(),request_hash}});}
  catch(e){if(e.code!=='ER_DUP_ENTRY')throw e;const [[existing]]=await db.query('SELECT id,status FROM orders WHERE checkout_request_hash=?',[request_hash]);if(existing?.status==='paid')return {paid:true,order:await require('../models/Order').findById(existing.id),tickets:await require('../models/Ticket').findByOrderId(existing.id)};}
  if(result?.order.status==='paid')return {paid:true,...result};
  [[p]]=await db.platform.query('SELECT *,expires_at>NOW() can_pay FROM booking_payments WHERE organization_id=? AND request_hash=?',[db.current().id,request_hash]);
 }
 if(!p)fail('Could not prepare checkout.',409);
 if(Number(payload.event_id)!==p.event_id)fail('This checkout belongs to another event.',409);
 // Only the transaction which just created the booking may create its provider order.
 // A named claim is atomic and retained on unknown network outcomes.
 const [claim]=await db.platform.query("UPDATE booking_payments SET status='review' WHERE id=? AND status='creating'",[p.id]);
 if(claim.affectedRows){
  const config=await configFor(p);
  const provider=await gateway.razorpay('orders',{amount:Number(p.amount_minor),currency:p.currency,receipt:p.id,notes:{booking_payment_id:p.id,organization_id:String(p.organization_id)}},config);
  if(!provider.id||Number(provider.amount)!==Number(p.amount_minor)||provider.currency!==p.currency)fail('Payment provider returned an unexpected order.',502);
  await db.platform.query("UPDATE booking_payments SET provider_order_id=?,status=IF(status='review','pending',status) WHERE id=?",[provider.id,p.id]);
 }
 return refreshedCheckout(p);
}
async function checkout(p){
 const order=await require('../models/Order').findById(p.order_id);
 if(order?.archived_at)fail('This booking has been removed.',410);
 const [reserved]=await db.query('SELECT ticket_type_id,qty,design_json FROM booking_reserved_items WHERE order_id=?',[p.order_id]);
 const items=reserved.map(r=>{const design=JSON.parse(r.design_json);return {ticket_type_id:r.ticket_type_id,qty:r.qty,name:design.type_name,price:design.price};});
 return {attendees:await require('./attendees').forOrder(p.order_id),items,paid:p.status==='paid',order,tickets:p.status==='paid'?await require('../models/Ticket').findByOrderId(p.order_id):[],payment:{id:p.id,status:p.status,can_pay:Boolean((!settings.liveOnly()||p.mode==='live')&&p.can_pay&&!p.provider_payment_id&&(['pending','review'].includes(p.status)||(p.status==='expired'&&order?.status==='cancelled'))),order_id:p.provider_order_id,key:p.key_id,amount:Number(p.amount_minor),currency:p.currency,mode:p.mode,expires_at:p.expires_at}};
}
async function tenant(p,fn){const [[org]]=await db.platform.query('SELECT * FROM organizations WHERE id=?',[p.organization_id]);if(!org)fail('Organizer not found.',404);return db.run(org,fn);}
// Late recovery must see claims committed by other events while it waits for their shared coupon lock.
async function transaction(p,fn,readCommitted=false){return tenant(p,async()=>{const conn=await db.getConnection();try{if(readCommitted)await conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');await conn.beginTransaction();await conn.query('SELECT id FROM events WHERE id=? FOR UPDATE',[p.event_id]);const [[fresh]]=await conn.query(`SELECT *,expires_at<=NOW() expired FROM ${table} WHERE id=? FOR UPDATE`,[p.id]);const result=await fn(conn,fresh);await conn.commit();return result;}catch(e){await conn.rollback();throw e;}finally{conn.release();}});}
async function expire(p){return transaction(p,async(conn,fresh)=>{
 if(!fresh.expired||!['creating','pending','review'].includes(fresh.status)||fresh.provider_payment_id)return;
 const [[order]]=await conn.query('SELECT id,status,archived_at FROM orders WHERE id=? FOR UPDATE',[fresh.order_id]);
 // Only a live, unarchived pending hold still owns stock, a coupon slot and claims. A booking
 // somebody already closed released them then; releasing again would free another booking's stock.
 if(order?.status==='pending'&&!order.archived_at){
  const [items]=await conn.query('SELECT * FROM booking_reserved_items WHERE order_id=?',[fresh.order_id]);
  for(const item of items)await require('../models/TicketType').release(item.ticket_type_id,item.qty,conn);
  await conn.query("UPDATE orders SET status='cancelled' WHERE id=? AND status='pending'",[fresh.order_id]);
  await require('./coupons').transition(conn,fresh.order_id,'released');
  // Student and Udyam claims belong to the unpaid hold. Fulfilled and refunded bookings keep theirs.
  await conn.query('DELETE FROM event_student_registrations WHERE order_id=?',[fresh.order_id]);
  await conn.query('DELETE FROM event_udyam_registrations WHERE order_id=?',[fresh.order_id]);
 }else if(order?.status!=='cancelled')return;
 await conn.query(`UPDATE ${table} SET status='expired' WHERE id=?`,[fresh.id]);
});}
// Organizer "resend payment link": re-arm the booking's one live hold under the
// usual event -> payment -> order locks, rotating both checkout hashes together.
// Lapsed, expired, captured and terminal payments are refused here, so a resend
// can never revive a released reservation or overwrite a paid booking.
async function refreshPaymentLink(orderId){
 const id=Number(orderId);
 if(!Number.isSafeInteger(id)||id<1)fail('Booking not found.',404);
 const [[p]]=await db.platform.query('SELECT * FROM booking_payments WHERE organization_id=? AND order_id=?',[db.current().id,id]);
 if(!p){
  const [[booking]]=await db.query('SELECT payment_method FROM orders WHERE id=?',[id]);
  if(!booking)fail('Booking not found.',404);
  if(!/^razorpay/.test(booking.payment_method||''))fail('Payment links are only available for online (Razorpay) bookings.',409);
  fail('No payment attempt exists for this booking.',409);
 }
 const token=crypto.randomBytes(24).toString('hex'),request_hash=hash(token);
 const refreshed=await transaction(p,async(conn,fresh)=>{
  const [[order]]=await conn.query('SELECT o.*,e.title event_title,e.slug event_slug,e.venue,e.city,e.start_datetime event_start FROM orders o JOIN events e ON e.id=o.event_id WHERE o.id=? FOR UPDATE',[p.order_id]);
  if(!order||order.archived_at)fail('Booking not found.',404);
  if(order.status!=='pending')fail(`This booking is ${order.status}. Payment links are only for pending bookings.`,409);
  if(!order.email||!order.email.trim())fail('This booking has no customer email address.',409);
  if(fresh.provider_payment_id)fail('This payment needs organizer review before it can be retried.',409);
  if(!['pending','review'].includes(fresh.status))fail(`This payment is ${fresh.status} and cannot be retried.`,409);
  if(!fresh.provider_order_id)fail('The original payment session was never created. Start a new booking instead.',409);
  if(fresh.expired)fail('This reservation has expired. Ask the customer to start a new booking.',409);
  await conn.query(`UPDATE ${table} SET request_hash=?,status='pending',expires_at=DATE_ADD(NOW(),INTERVAL 48 HOUR) WHERE id=?`,[request_hash,p.id]);
  await conn.query('UPDATE orders SET checkout_request_hash=? WHERE id=?',[request_hash,p.order_id]);
  return {order,amount_minor:Number(fresh.amount_minor),currency:fresh.currency};
 });
 return {token,...refreshed};
}
// Organizer "resend payment link" for a booking that lapsed unpaid. Nothing is reserved here: the
// customer pays the booking's original provider order, and the late-capture recovery takes stock and
// claims back, issues the tickets and confirms, or holds the payment for review. A link is therefore
// issued only while that recovery would succeed today, and it carries its own deadline in expires_at.
const RETRY_LINK_HOURS=48;
async function retryPaymentLink(orderId){
 const id=Number(orderId);
 if(!Number.isSafeInteger(id)||id<1)fail('Booking not found.',404);
 const [[p]]=await db.platform.query('SELECT * FROM booking_payments WHERE organization_id=? AND order_id=?',[db.current().id,id]);
 if(!p)fail('No payment attempt exists for this booking.',409);
 if(p.status!=='expired'||p.provider_payment_id)fail(`This payment is ${p.status} and cannot be retried.`,409);
 if(!p.provider_order_id)fail('The original payment session was never created. Ask the customer to start a new booking.',409);
 // The provider is asked before the locks, never under them; the locked checks below stay authoritative.
 const provider=await gateway.razorpay('orders/'+encodeURIComponent(p.provider_order_id),undefined,await configFor(p));
 if(provider.status==='paid'||Number(provider.amount_paid)>0)fail('The payment provider already reports a payment for this booking. Review it before sending another link.',409);
 const token=crypto.randomBytes(24).toString('hex'),request_hash=hash(token);
 const retried=await transaction(p,async(conn,fresh)=>{
  const [[order]]=await conn.query('SELECT o.*,e.status event_status,e.archived_at event_archived,e.start_datetime event_start,e.end_datetime event_end FROM orders o JOIN events e ON e.id=o.event_id WHERE o.id=? FOR UPDATE',[p.order_id]);
  if(!order||order.archived_at)fail('Booking not found.',404);
  if(order.status!=='cancelled')fail(`This booking is ${order.status}. A lapsed-booking link needs a booking cancelled for non-payment.`,409);
  if(!order.email||!order.email.trim())fail('This booking has no customer email address.',409);
  if(fresh.provider_payment_id)fail('This payment needs organizer review before it can be retried.',409);
  if(fresh.status!=='expired')fail(`This payment is ${fresh.status} and cannot be retried.`,409);
  if(!fresh.provider_order_id)fail('The original payment session was never created. Ask the customer to start a new booking.',409);
  const [[issued]]=await conn.query('SELECT (SELECT COUNT(*) FROM tickets WHERE order_id=?) tickets,(SELECT COUNT(*) FROM event_wallet_entries WHERE order_id=?) credits',[p.order_id,p.order_id]);
  if(Number(issued.tickets)||Number(issued.credits))fail('Tickets were already issued for this booking.',409);
  // The same conditions the late-capture recovery applies, read without reserving anything.
  const [items]=await conn.query('SELECT r.qty,t.name,t.is_active,t.archived_at,t.sales_start,t.sales_end,t.quantity,t.sold FROM booking_reserved_items r JOIN ticket_types t ON t.id=r.ticket_type_id WHERE r.order_id=? ORDER BY r.ticket_type_id',[p.order_id]);
  if(!items.length)fail('This booking has no reserved tickets to issue.',409);
  const event={archived_at:order.event_archived,status:order.event_status,start_datetime:order.event_start,end_datetime:order.event_end};
  const sale=availability(event,OPEN_SALE);
  if(sale==='unavailable')fail('This event is no longer published.',409);
  if(sale==='ended')fail('This event has already ended.',409);
  for(const item of items){
   if(!item.is_active||item.archived_at||['scheduled','ended'].includes(availability(event,item)))fail(`"${item.name}" is no longer on sale.`,409);
   if(Number(item.quantity)-Number(item.sold)<item.qty)fail(`Only ${Math.max(Number(item.quantity)-Number(item.sold),0)} of ${item.qty} "${item.name}" tickets are available.`,409);
  }
  const [[limits]]=await conn.query(`SELECT LEAST(DATE_ADD(NOW(),INTERVAL ${RETRY_LINK_HOURS} HOUR),COALESCE(?,?),COALESCE((SELECT MIN(t.sales_end) FROM booking_reserved_items r JOIN ticket_types t ON t.id=r.ticket_type_id WHERE r.order_id=?),'9999-12-31 00:00:00')) deadline`,[order.event_end,order.event_start,p.order_id]);
  const expires_at=typeof limits.deadline==='string'?limits.deadline:limits.deadline.toISOString().slice(0,19).replace('T',' ');
  if(new Date(expires_at.replace(' ','T')+'Z')<=new Date())fail('Ticket sales for this event have ended.',409);
  await conn.query(`UPDATE ${table} SET request_hash=?,expires_at=? WHERE id=?`,[request_hash,expires_at,fresh.id]);
  await conn.query('UPDATE orders SET checkout_request_hash=? WHERE id=?',[request_hash,p.order_id]);
  return {order,amount_minor:Number(fresh.amount_minor),currency:fresh.currency,expires_at};
 });
 await db.platform.query(`INSERT INTO ${central('platform_audit')}(organization_id,action,details_json) VALUES (?,'payment.retry_link',?)`,[p.organization_id,JSON.stringify({booking_payment_id:p.id,order_id:p.order_id,expires_at:retried.expires_at})]);
 return {token,...retried};
}
// Admin lists: "Resend payment link" is offered for a lapsed online booking whose provider order can still be paid.
function retryLinkOffered(order,payment){
 return Boolean(order?.status==='cancelled'&&/^razorpay/.test(order.payment_method||'')&&payment?.status==='expired'&&!payment.provider_payment_id&&payment.provider_order_id);
}
// Reinstating a released hold needs a fresh look at the provider, which must never happen while
// the event and payment locks are held, so settle() asks for it and fulfill() retries once.
const NEEDS_PROOF=Symbol('late capture needs provider proof');
async function lateProof(payment,config){
 const id=encodeURIComponent(payment.id);
 const current=await gateway.razorpay('payments/'+id,undefined,config);
 const refunds=await gateway.razorpay('payments/'+id+'/refunds',undefined,config);
 if(!Array.isArray(refunds?.items))fail('Payment refund status could not be verified. Check payment again shortly.',502);
 return {payment:current||{},refunds:refunds.items};
}
const attendeesMismatch=(items,attendees)=>attendees.length>0&&(attendees.length!==items.reduce((sum,item)=>sum+item.qty,0)||items.some(item=>attendees.filter(a=>a.ticket_type_id===item.ticket_type_id).length!==item.qty));
// Tickets, status and wallet credit for one booking: shared by on-time and late fulfillment so both
// preserve the reserved design/email snapshots and attendee rows exactly as sold.
async function issue(conn,p,booking,items,attendees){
 for(const item of items){
  const people=attendees.filter(a=>a.ticket_type_id===item.ticket_type_id);
  for(let i=0;i<item.qty;i++)await require('../models/Ticket').create({order_id:p.order_id,ticket_type_id:item.ticket_type_id,attendee_name:people[i]?.name||booking.customer_name,attendee_id:people[i]?.id||null,design_snapshot:JSON.parse(item.design_json),email_snapshot:item.email_snapshot?JSON.parse(item.email_snapshot):null},conn);
 }
 await conn.query("UPDATE orders SET status='paid' WHERE id=?",[p.order_id]);
 await wallet.credit(conn,p.order_id);
}
async function confirm(conn,p,providerOrder,payment){
 await conn.query(`UPDATE ${table} SET status='paid',provider_order_id=?,provider_payment_id=? WHERE id=?`,[providerOrder.id,payment.id,p.id]);
 await require('./mailer').enqueue(conn,p.order_id,'payment_successful');
 await require('./mailer').enqueue(conn,p.order_id,'booking_confirmed');
 await require('./adminNotify').enqueue(conn,p.order_id);
}
// Exceptional late captures wait for a person: the money is recorded against the payment, nothing is
// issued or refunded, and the audit row says exactly what blocked automatic fulfillment.
async function holdForReview(conn,fresh,providerOrder,payment,blockers){
 await conn.query(`UPDATE ${table} SET status='review',provider_order_id=?,provider_payment_id=? WHERE id=?`,[providerOrder.id,payment.id,fresh.id]);
 await conn.query(`INSERT INTO ${central('platform_audit')}(organization_id,action,details_json) VALUES (?,'payment.review',?)`,[fresh.organization_id,JSON.stringify({booking_payment_id:fresh.id,order_id:fresh.order_id,reason:'late_capture',payment_id:payment.id,amount_minor:Number(fresh.amount_minor),currency:fresh.currency,message:`Payment ${payment.id} was captured after the booking hold expired and could not be fulfilled automatically: ${blockers.map(b=>b.message).join(' ')} Review the booking and refund or fulfil it manually.`,blockers})]);
}
const OPEN_SALE={archived_at:null,is_active:1,sales_start:null,sales_end:null,quantity:1,sold:0,min_per_order:1};
// Runs under the event, payment and order locks. Reinstates the released hold only when every
// reservation (stock, coupon slot, student and Udyam claims) can be taken back for this same booking;
// otherwise changes nothing but the payment's review state.
async function recoverLate(conn,fresh,payment,providerOrder,proof){
 const blockers=[];
 const block=(code,message,details={})=>{blockers.push({code,message,...details});};
 const TicketType=require('../models/TicketType'),coupons=require('./coupons'),udyam=require('./udyam');
 const amount=Number(fresh.amount_minor);
 const live=proof.payment,refunded=Number(live.amount_refunded||0),refundState=live.refund_status&&live.refund_status!=='null'?live.refund_status:null;
 if(refundState==='partial'||(refunded>0&&refunded<amount))block('partial_refund','The payment was partially refunded at the provider.',{amount_refunded_minor:refunded});
 else if(refundState==='full'||refunded>=amount&&amount>0||live.status==='refunded'||proof.refunds.length)block('refund_in_flight','A refund exists or is in progress for this payment.',{refund_ids:proof.refunds.map(r=>r.id)});
 else if(live.id!==payment.id||live.order_id!==providerOrder.id||live.status!=='captured'||live.captured!==true||Number(live.amount)!==amount||live.currency!==fresh.currency)block('provider_state','The provider no longer reports this payment as a full captured payment.',{provider_status:live.status||null});
 const [[dispute]]=await conn.query(`SELECT id FROM ${central('platform_audit')} WHERE action='payment.review' AND (organization_id=? OR organization_id IS NULL) AND JSON_UNQUOTE(JSON_EXTRACT(details_json,'$.payment_id'))=? AND (JSON_UNQUOTE(JSON_EXTRACT(details_json,'$.reason'))='dispute' OR JSON_UNQUOTE(JSON_EXTRACT(details_json,'$.event'))='payment.dispute.created') LIMIT 1`,[fresh.organization_id,payment.id]);
 if(dispute)block('dispute','The provider reported a dispute for this payment. Manual review is required.');
 const [[booking]]=await conn.query('SELECT * FROM orders WHERE id=? FOR UPDATE',[fresh.order_id]);
 if(!booking)block('booking_missing','The booking no longer exists.');
 else if(booking.archived_at)block('booking_archived','The booking was archived after its hold expired.');
 else if(booking.status!=='cancelled')block('booking_state',`The booking is ${booking.status}, so its released hold cannot be reinstated.`,{booking_status:booking.status});
 const [[event]]=await conn.query('SELECT * FROM events WHERE id=?',[fresh.event_id]);
 const sale=event?availability(event,OPEN_SALE):'unavailable';
 if(sale==='unavailable')block('event_unavailable','The event is archived or no longer published.');
 else if(sale==='ended')block('event_ended','The event has already ended.');
 let items=[],attendees=[];
 if(booking){
  [items]=await conn.query('SELECT * FROM booking_reserved_items WHERE order_id=? ORDER BY ticket_type_id',[fresh.order_id]);
  attendees=await require('./attendees').forOrder(fresh.order_id,conn);
  if(!items.length)block('no_reserved_items','The booking has no reserved tickets to issue.');
  if(attendeesMismatch(items,attendees))block('attendee_mismatch','Attendee details do not match the reserved tickets.');
  const studentConflict=await require('./attendees').studentIdConflict(conn,fresh.event_id,attendees,fresh.order_id);
  if(studentConflict)block('student_id_conflict',studentConflict);
  const [[issued]]=await conn.query('SELECT (SELECT COUNT(*) FROM tickets WHERE order_id=?) tickets,(SELECT COUNT(*) FROM event_wallet_entries WHERE order_id=?) credits',[fresh.order_id,fresh.order_id]);
  if(Number(issued.tickets)||Number(issued.credits))block('already_issued','Tickets or a wallet credit already exist for this booking.');
  for(const item of items){
   const [[type]]=await conn.query('SELECT * FROM ticket_types WHERE id=? AND event_id=? FOR UPDATE',[item.ticket_type_id,fresh.event_id]);
   if(!type||type.archived_at||!Number(type.is_active)||(sale==='on_sale'&&['scheduled','ended'].includes(availability(event,type))))block('ticket_type_unavailable',`${type?`"${type.name}"`:'A ticket type'} is no longer on sale.`,{ticket_type_id:item.ticket_type_id});
   else if(Number(type.quantity)-Number(type.sold)<item.qty)block('insufficient_inventory',`Only ${Math.max(Number(type.quantity)-Number(type.sold),0)} of ${item.qty} "${type.name}" tickets are available.`,{ticket_type_id:item.ticket_type_id,requested:item.qty,available:Math.max(Number(type.quantity)-Number(type.sold),0)});
  }
 }
 if(!blockers.length){
  // Stock and claims go back together or not at all. The savepoint also keeps a rejected claim from leaving a partial reservation.
  await conn.query('SAVEPOINT late_capture');
  for(const item of items)if(!await TicketType.reserve(item.ticket_type_id,item.qty,conn))block('insufficient_inventory','Ticket stock could not be reserved again.',{ticket_type_id:item.ticket_type_id,requested:item.qty});
  if(!blockers.length){
   for(const conflict of [await coupons.reacquire(conn,fresh.order_id),await udyam.reacquire(conn,fresh.event_id,fresh.order_id,udyam.entriesForOrder(booking,attendees)),await coupons.reacquireStudentIds(conn,fresh.event_id,fresh.order_id,coupons.studentEntriesForOrder(booking,attendees))])if(conflict)block(conflict.code,conflict.message);
  }
  if(blockers.length)await conn.query('ROLLBACK TO SAVEPOINT late_capture');
  else await conn.query('RELEASE SAVEPOINT late_capture');
 }
 if(blockers.length){await holdForReview(conn,fresh,providerOrder,payment,blockers);return;}
 await issue(conn,fresh,booking,items,attendees);
 await confirm(conn,fresh,providerOrder,payment);
 await conn.query(`INSERT INTO ${central('platform_audit')}(organization_id,action,details_json) VALUES (?,'payment.late_recovered',?)`,[fresh.organization_id,JSON.stringify({booking_payment_id:fresh.id,order_id:fresh.order_id,payment_id:payment.id})]);
}
async function settle(conn,fresh,p,payment,providerOrder,proof){
 if(['paid','refund_pending','refunded'].includes(fresh.status)){if(fresh.provider_payment_id!==payment.id)fail('A different payment is already linked to this booking.',409);return;}
 // A capture after expiry is recovered only from an expired hold. Review rows, whether late-capture,
 // dispute or partial-refund, already have a provider payment and are never revived here.
 if(fresh.status==='expired')return proof?recoverLate(conn,fresh,payment,providerOrder,proof):NEEDS_PROOF;
 if(fresh.status==='review'&&fresh.provider_payment_id)return;
 const [[booking]]=await conn.query('SELECT * FROM orders WHERE id=? FOR UPDATE',[p.order_id]);
 if(booking.status!=='pending')fail('Booking needs payment review.',409);
 const [items]=await conn.query('SELECT * FROM booking_reserved_items WHERE order_id=? ORDER BY ticket_type_id',[p.order_id]);
 const attendees=await require('./attendees').forOrder(p.order_id,conn);
 if(attendeesMismatch(items,attendees))fail('Attendee details do not match the reserved tickets.',409);
 await issue(conn,p,booking,items,attendees);
 await require('./coupons').transition(conn,p.order_id,'redeemed');
 await confirm(conn,p,providerOrder,payment);
}
async function fulfill(payment,config){
 if(payment.status!=='captured'||payment.captured!==true)fail('Payment is awaiting capture. Check payment again shortly.',409);
 const order=await gateway.razorpay('orders/'+encodeURIComponent(payment.order_id),undefined,config);
 const [[p]]=await db.platform.query('SELECT * FROM booking_payments WHERE id=?',[order.receipt]);
 if(!p)return false;
 if(config.key_id!==p.key_id||order.id!==payment.order_id||Number(payment.amount)!==Number(p.amount_minor)||Number(order.amount)!==Number(p.amount_minor)||payment.currency!==p.currency||order.currency!==p.currency||order.status!=='paid'||(p.provider_order_id&&p.provider_order_id!==order.id))fail('Payment amount, currency or account does not match this booking.',409);
 if(await transaction(p,(conn,fresh)=>settle(conn,fresh,p,payment,order,null))===NEEDS_PROOF){
  const proof=await lateProof(payment,config);
  await transaction(p,(conn,fresh)=>settle(conn,fresh,p,payment,order,proof),true);
 }
 return true;
}
async function reconcile(p){
 if(['paid','refunded'].includes(p.status)||(p.status==='review'&&p.provider_payment_id))return;
 const config=await configFor(p);
 if(!p.provider_order_id){
  const result=await gateway.razorpay('orders?receipt='+encodeURIComponent(p.id),undefined,config);
  const matches=(result.items||[]).filter(x=>x.receipt===p.id&&Number(x.amount)===Number(p.amount_minor)&&x.currency===p.currency);
  if(matches.length!==1){await expire(p);return;}
  p.provider_order_id=matches[0].id;
  await db.platform.query('UPDATE booking_payments SET provider_order_id=? WHERE id=? AND provider_order_id IS NULL',[p.provider_order_id,p.id]);
 }
 if(p.status==='refund_pending'&&!p.provider_refund_id){await refund(p.id);return;}
 if(p.status==='refund_pending'&&p.provider_refund_id){await processedRefund(await gateway.razorpay('refunds/'+encodeURIComponent(p.provider_refund_id),undefined,config));return;}
 const result=await gateway.razorpay('orders/'+encodeURIComponent(p.provider_order_id)+'/payments',undefined,config);
 const captured=(result.items||[]).find(x=>x.status==='captured'&&x.captured===true);
 if(captured)await fulfill(captured,config);else await expire(p);
}
async function verify(token,input){
 const p=await findToken(token),config=await configFor(p);
 if(!p.provider_order_id||input.razorpay_order_id!==p.provider_order_id||!gateway.signatureValid(p.provider_order_id+'|'+input.razorpay_payment_id,input.razorpay_signature,config.key_secret))fail('Payment signature is invalid.',400);
 const payment=await gateway.razorpay('payments/'+encodeURIComponent(input.razorpay_payment_id),undefined,config);
 if(payment.order_id!==p.provider_order_id)fail('Payment belongs to another booking.',400);
 await fulfill(payment,config);return refreshedCheckout(p);
}
async function resume(token){const p=await findToken(token);await reconcile(p);return refreshedCheckout(p);}
async function refund(id){
 const [[p]]=await db.platform.query('SELECT * FROM booking_payments WHERE id=?',[id]);if(!p)fail('Payment not found.',404);
 const config=await configFor(p);
 await transaction(p,async(conn,fresh)=>{
  if(fresh.status==='refunded')return;
  if(!['paid','refund_pending','review'].includes(fresh.status)||!fresh.provider_payment_id)fail('A captured payment is required before refunding.',409);
  await conn.query(`UPDATE ${table} SET status='refund_pending' WHERE id=?`,[p.id]);
 });
 if(p.status==='refunded')return {status:'refunded'};
 const result=await gateway.razorpay('payments/'+encodeURIComponent(p.provider_payment_id)+'/refund',{amount:Number(p.amount_minor),speed:'normal',receipt:p.id},config,{'X-Refund-Idempotency':p.id});
 if(result.payment_id!==p.provider_payment_id||Number(result.amount)!==Number(p.amount_minor))fail('Refund needs provider review.',409);
 await db.platform.query('UPDATE booking_payments SET provider_refund_id=? WHERE id=?',[result.id,p.id]);
 await processedRefund(result);
 const [[latest]]=await db.platform.query('SELECT status FROM booking_payments WHERE id=?',[p.id]);return latest;
}
async function processedRefund(refund){
 const [[p]]=await db.platform.query('SELECT * FROM booking_payments WHERE provider_payment_id=?',[refund.payment_id]);if(!p)return false;
 // Never accept partial/unverified reversals as a full refund.
 if(refund.status!=='processed')return true;
 if(Number(refund.amount)!==Number(p.amount_minor)){
  await transaction(p,async(conn,fresh)=>{if(fresh.status!=='refunded'){await conn.query(`UPDATE ${table} SET status='review' WHERE id=?`,[p.id]);await conn.query(`INSERT INTO ${central('platform_audit')}(organization_id,action,details_json) VALUES (?,'payment.review',?)`,[p.organization_id,JSON.stringify({booking_payment_id:p.id,reason:'partial_refund',refund_id:refund.id})]);}});
  return true;
 }
 await transaction(p,async(conn,fresh)=>{
  if(fresh.status==='refunded')return;
  const [[order]]=await conn.query('SELECT * FROM orders WHERE id=? FOR UPDATE',[p.order_id]);
  if(order.status==='paid'){
   await conn.query("UPDATE tickets SET status='cancelled',checked_in_at=NULL WHERE order_id=?",[p.order_id]);
   const [items]=await conn.query('SELECT * FROM booking_reserved_items WHERE order_id=?',[p.order_id]);
   if(!order.archived_at)for(const item of items)await require('../models/TicketType').release(item.ticket_type_id,item.qty,conn);
   await wallet.reverse(conn,p.order_id,'refunded');
   await conn.query("UPDATE orders SET status='refunded' WHERE id=?",[p.order_id]);
   await require('./mailer').enqueue(conn,p.order_id,'booking_refunded');
  }
  await conn.query(`UPDATE ${table} SET status='refunded',provider_refund_id=? WHERE id=?`,[refund.id,p.id]);
 });return true;
}
async function cancelOrder(orderId){
 const [[p]]=await db.platform.query('SELECT * FROM booking_payments WHERE organization_id=? AND order_id=?',[db.current().id,orderId]);
 if(!p)fail('Gateway booking not found.',404);
 if(['creating','pending'].includes(p.status)){await reconcile(p);fail('Payment is pending. Unpaid reservations expire automatically after 15 minutes.',409);}
 return refund(p.id);
}
async function webhookEvent(event,config){
 if(event.event==='payment.dispute.created'){
  const paymentId=event.payload?.dispute?.entity?.payment_id;
  let [[p]]=await db.platform.query('SELECT * FROM booking_payments WHERE provider_payment_id=?',[paymentId||'']);
  // A dispute can precede the late capture event itself. Pin that unfulfilled expired hold to review so the capture is never issued.
  let orderId=event.payload?.payment?.entity?.order_id;
  if(!p&&paymentId&&!orderId){const payment=await gateway.razorpay('payments/'+encodeURIComponent(paymentId),undefined,config);orderId=payment.order_id;}
  if(!p&&paymentId&&orderId){[[p]]=await db.platform.query("SELECT * FROM booking_payments WHERE provider_order_id=? AND key_id=? AND status='expired' AND provider_payment_id IS NULL",[orderId,config.key_id]);}
  if(!p)return false;
  await transaction(p,async(conn,fresh)=>{
   if(fresh.status==='refunded')return;
   const link=fresh.status==='expired'&&!fresh.provider_payment_id;
   if(!link&&fresh.provider_payment_id!==paymentId)return;
   await conn.query(`UPDATE ${table} SET status='review'${link?',provider_payment_id=?':''} WHERE id=?`,link?[paymentId,p.id]:[p.id]);
   await conn.query(`INSERT INTO ${central('platform_audit')}(organization_id,action,details_json) VALUES (?,'payment.review',?)`,[p.organization_id,JSON.stringify({booking_payment_id:p.id,reason:'dispute',payment_id:paymentId})]);
  });
  return true;
 }

 if(['payment.captured','order.paid'].includes(event.event)&&event.payload?.payment?.entity)return fulfill(event.payload.payment.entity,config);
 if(event.event==='refund.processed'&&event.payload?.refund?.entity){
  const entity=event.payload.refund.entity;
  const [[p]]=await db.platform.query('SELECT id FROM booking_payments WHERE provider_payment_id=?',[entity.payment_id]);
  if(!p)return false;
  return processedRefund(await gateway.razorpay('refunds/'+encodeURIComponent(entity.id),undefined,config));
 }
 return false;
}
let working=false;
// Missed callbacks and webhooks: open payments are reconciled every sweep, oldest first. Recently expired holds
// that reached the provider get a bounded second look for a late capture, never every historical order:
// every 10 minutes for the first hour after expiry, hourly up to 6 hours, then every 6 hours up to 48 hours.
const OPEN_PAYMENTS="SELECT * FROM booking_payments WHERE status IN ('creating','pending','refund_pending') OR (status='review' AND provider_payment_id IS NULL) ORDER BY updated_at LIMIT 25";
const LATE_CAPTURE_CANDIDATES="SELECT * FROM booking_payments WHERE status='expired' AND provider_order_id IS NOT NULL AND provider_payment_id IS NULL AND expires_at>DATE_SUB(NOW(),INTERVAL 48 HOUR) AND updated_at<=DATE_SUB(NOW(),INTERVAL CASE WHEN expires_at>DATE_SUB(NOW(),INTERVAL 1 HOUR) THEN 10 WHEN expires_at>DATE_SUB(NOW(),INTERVAL 6 HOUR) THEN 60 ELSE 360 END MINUTE) ORDER BY updated_at LIMIT 10";
async function sweep(){if(working)return;working=true;try{
 const [rows]=await db.platform.query(OPEN_PAYMENTS);
 for(const p of rows){try{await db.platform.query('UPDATE booking_payments SET updated_at=NOW() WHERE id=?',[p.id]);await reconcile(p);}catch{await expire(p).catch(()=>{});}}
 const [late]=await db.platform.query(LATE_CAPTURE_CANDIDATES);
 for(const p of late){try{await db.platform.query('UPDATE booking_payments SET updated_at=NOW() WHERE id=?',[p.id]);await reconcile(p);}catch{/* the next scheduled look retries */}}
}finally{working=false;}}
function startWorker(){return require('./workerTimer')(sweep,60000,()=>console.error('Booking payment reconciliation needs attention.'));}
module.exports={lockedConfig,register,create,resume,verify,refund,cancelOrder,webhookEvent,fulfill,processedRefund,expire,refreshPaymentLink,retryPaymentLink,retryLinkOffered,sweep,startWorker,central};
