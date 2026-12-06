const nodemailer = require('nodemailer');
const crypto = require('node:crypto');
const sanitizeHtml = require('sanitize-html');
const Studio = require('../models/Studio');
const db = require('../config/db');
const { decrypt } = require('./secrets');
const ticketEmails=require('./ticketEmails');
const { renderEmail } = require('./emailRenderer');
const delivery = require('./mailDelivery');
function transport(smtp) {
  if (!smtp.host || !smtp.from_email) throw Object.assign(new Error('Save your SMTP host and sender email first.'), { code: 'ECONFIG' });
  return nodemailer.createTransport({
    host: smtp.host, port: smtp.port, secure: smtp.encryption === 'tls', requireTLS: smtp.encryption === 'starttls',
    auth: smtp.username ? { user: smtp.username, pass: decrypt(smtp.password_encrypted) } : undefined,
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
    disableFileAccess: true, disableUrlAccess: true,
  });
}
// Reuse one authenticated connection per SMTP account. Creating a transport per message
// means one LOGIN per email, which providers (Gmail in particular) throttle with
// "454 4.7.0 Too many login attempts" and then reject the rest of the run.
// Pooled-transport timeouts in ms. Mutable only so tests can use a local fake SMTP server quickly.
const timeouts = { connection: 10000, greeting: 10000, socket: 20000 };
const pools = new Map();
function poolKey(smtp) {
  return [smtp.host, smtp.port, smtp.encryption || '', smtp.username || '', smtp.password_encrypted || ''].join('|');
}
function pooledTransport(smtp) {
  if (!smtp.host || !smtp.from_email) throw Object.assign(new Error('Save your SMTP host and sender email first.'), { code: 'ECONFIG' });
  const key = poolKey(smtp);
  let t = pools.get(key);
  if (!t) {
    t = nodemailer.createTransport({
      host: smtp.host, port: smtp.port, secure: smtp.encryption === 'tls', requireTLS: smtp.encryption === 'starttls',
      auth: smtp.username ? { user: smtp.username, pass: decrypt(smtp.password_encrypted) } : undefined,
      connectionTimeout: timeouts.connection, greetingTimeout: timeouts.greeting, socketTimeout: timeouts.socket,
      disableFileAccess: true, disableUrlAccess: true,
      pool: true, maxConnections: 2, maxMessages: 100,
    });
    // Lets mailDelivery tell "never reached DATA" (safe to retry) from "outcome unknown".
    if (typeof t.use === 'function') t.use('stream', delivery.trackStream);
    pools.set(key, t);
  }
  return t;
}
function resetPools() {
  for (const t of pools.values()) { try { t.close(); } catch {} }
  pools.clear();
}
// Errors carry mailStage ('pre_send' = configuration, 'smtp' = transport) and a probe so
// mailDelivery can classify them without parsing provider text.
async function send(smtp, to, rendered, messageId) {
  let t;
  try {
    if (!smtp.enabled) throw Object.assign(new Error("Email delivery is disabled."), { code: 'EDISABLED' });
    // Pooled transports stay open for the next message; only one-off transports are closed.
    t = pooledTransport(smtp);
  } catch (error) { throw delivery.tag(error, 'pre_send'); }
  const probe = delivery.createProbe();
  let result;
  try {
    result = await t.sendMail({
      from: { name: smtp.from_name, address: smtp.from_email }, to: { address: to },
      replyTo: smtp.reply_to || undefined, ...rendered, messageId, tfProbe: probe,
      text: sanitizeHtml(rendered.html.replace(/<\/(p|h1|div|tr)>/g,'\n'),{allowedTags:[],allowedAttributes:{}}),
    });
  } catch (error) { throw delivery.tag(error, 'smtp', probe); }
  if (!result.accepted?.length || result.rejected?.length) {
    // Accepted for someone: the message left, so this must never be retried.
    throw delivery.tag(Object.assign(new Error('SMTP server rejected the recipient.'), { code: 'EREJECTED', smtpPartial: Boolean(result.accepted?.length), rejectedErrors: result.rejectedErrors }), 'smtp', probe);
  }
  return result.messageId;
}
async function enqueue(conn, orderId, eventKey) {
  const smtp = await Studio.getSetting('smtp', conn);
  if(eventKey==='payment_successful')await Studio.ensureEmailTemplate(eventKey,conn);
  const [templates] = await conn.query('SELECT * FROM design_templates WHERE event_key=?', [eventKey]);
  let enabled = smtp.enabled && templates[0]?.active;
  let confirmedDefault=null;
  const [[order]] = await conn.query('SELECT customer_name,email FROM orders WHERE id=?',[orderId]);
  if (!order) throw new Error('Booking not found for email delivery.');
  // Confirmations are ticket deliveries. Only the separate payment-success
  // event sends a buyer receipt, so assigned pass templates are not duplicated.
  const recipients = eventKey!=='booking_confirmed'&&order.email?.trim()?[{key:'booking',email:order.email.trim().toLowerCase(),name:order.customer_name}]:[];
  // A shared address receives one complete booking email, even if it covers several attendees.
  const seen = new Set(recipients.map(r=>r.email));
  if (eventKey === 'booking_confirmed') {
    const [issued]=await conn.query('SELECT t.id,t.attendee_id,t.attendee_name,t.email_snapshot,a.email FROM tickets t LEFT JOIN order_attendees a ON a.id=t.attendee_id WHERE t.order_id=? ORDER BY t.id',[orderId]);
    confirmedDefault=issued.map(t=>t.email_snapshot?JSON.parse(t.email_snapshot).default_template:null).find(Boolean)||null;
    if(confirmedDefault)enabled=smtp.enabled&&confirmedDefault.active;
    for(const ticket of issued){
      const snap=ticket.email_snapshot?JSON.parse(ticket.email_snapshot):null;
      if(!snap?.personal)continue;
      const recipient=ticket.email?.trim().toLowerCase()||order.email?.trim().toLowerCase()||'';
      const ready=smtp.enabled&&snap.template?.active&&Boolean(recipient);
      await conn.query('INSERT IGNORE INTO mail_outbox(order_id,event_key,recipient_key,recipient_email,recipient_name,ticket_id,template_snapshot,status,error_message) VALUES (?,?,?,?,?,?,?,?,?)',[orderId,eventKey,'ticket:'+ticket.id,recipient,ticket.attendee_name,ticket.id,JSON.stringify(snap),ready?'pending':'skipped',ready?null:!recipient?'No email address was collected for this attendee.':'Email delivery or this template was disabled at booking time.']);
    }
    for (const ticket of issued) {
      if(ticket.email_snapshot&&JSON.parse(ticket.email_snapshot).personal)continue;
      const email=ticket.email?.trim().toLowerCase()||order.email?.trim().toLowerCase();
      if (!email || seen.has(email)) continue;
      seen.add(email);
      recipients.push({key:crypto.createHash('sha256').update(email).digest('hex'),email,name:ticket.attendee_name});
    }
  }
  const receiptTemplate=confirmedDefault||(templates[0]?{id:templates[0].id,config:JSON.parse(templates[0].config_json)}:null);
  const receiptSnapshot=['booking_confirmed','payment_successful'].includes(eventKey)&&receiptTemplate?JSON.stringify({template:receiptTemplate}):null;
  for (const recipient of recipients) await conn.query('INSERT IGNORE INTO mail_outbox (order_id,event_key,recipient_key,recipient_email,recipient_name,status,error_message,template_snapshot) VALUES (?,?,?,?,?,?,?,?)',
    [orderId,eventKey,recipient.key,recipient.email,recipient.name,enabled ? 'pending' : 'skipped',enabled ? null : 'Email delivery or this template was disabled at booking time.',receiptSnapshot]);
}
// Organizer alert for a newly paid booking. Rendered from the editable
// "New Booking Received" template in Mail Templates > Admin.
async function deliverAdminNotice(job, snapshot) {
  const { generateTemplateHTML } = require('./emailTemplateRenderer');
  const template = snapshot?.admin_template;
  if (!template) {
    await delivery.recordSkipped(job.id, 'Template snapshot is missing.');
    return null;
  }
  const Order = require('../models/Order');
  const order = await Order.findById(job.order_id);
  if (!order || order.status !== 'paid') {
    await delivery.recordSkipped(job.id, 'Booking is no longer paid.');
    return null;
  }
  const [tickets] = await db.query('SELECT tt.name type_name FROM tickets t JOIN ticket_types tt ON tt.id=t.ticket_type_id WHERE t.order_id=? ORDER BY t.id',[order.id]);
  const counts = {};
  for (const t of tickets) counts[t.type_name] = (counts[t.type_name] || 0) + 1;
  const ticketsSummary = Object.entries(counts).map(([name, n]) => n + '\u00d7 ' + name).join(', ') || (tickets.length + ' ticket' + (tickets.length === 1 ? '' : 's'));
  const money = new Intl.NumberFormat('en-IN',{style:'currency',currency:order.currency||'INR'}).format(order.total_amount);
  const brand = await Studio.getSetting('brand');
  const start = String(order.event_start || '');
  const [datePart, timePart] = start.split(' ');
  const org = db.current();
  const adminBase = brand.site_url.replace(/\/$/,'');
  const bookingUrl = org && org.slug && !org.is_legacy
    ? adminBase + '/o/' + org.slug + '/admin/orders/' + order.id
    : adminBase + '/admin/orders/' + order.id;
  const replacements = {
    name: order.customer_name, customer_name: order.customer_name,
    email: order.email, customer_email: order.email,
    booking_id: order.booking_ref, booking_ref: order.booking_ref,
    event_title: order.event_title, event_date: datePart || '', event_time: timePart || '',
    venue: order.venue, city: order.city,
    tickets_summary: ticketsSummary, ticket_count: tickets.length,
    amount: money, total_amount: money, status: order.status,
    booking_url: bookingUrl,
    time: new Date().toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}),
    company_name: brand.company_name, support_email: brand.support_email || '', year: new Date().getFullYear(),
  };
  const html = await generateTemplateHTML(template, replacements);
  const subject = require('./emailRenderer').replace(template.title || 'New booking received', replacements, false).replace(/[\r\n]/g, ' ');
  const smtp = await Studio.getSetting('smtp');
  const messageId = await send(smtp, job.recipient_email, { subject, html }, `<ticketflow-${db.current()?.id || 'legacy'}-admin-${job.id}@${new URL(brand.site_url).hostname}>`);
  return messageId;
}
// SMTP has accepted the message: record it. This never throws and never leads to a retry;
// if the database write fails the row stays 'sending' and is swept to manual review.
async function recordAccepted(job, messageId) {
  try { await delivery.recordSent(job.id, messageId); }
  catch (error) { console.error('Mail accepted but not recorded', JSON.stringify({ job: job.id, event: job.event_key, message_id: messageId, code: error?.code || null })); }
}
let working = false;
async function processOutbox() {
  if (working) return;
  working = true;
  try {
    const smtp = await Studio.getSetting('smtp');
    if (!smtp.enabled) return;
    // An interrupted send has an uncertain outcome. Require an explicit retry rather than silently sending twice.
    await delivery.sweepInterrupted();
    const jobs = await delivery.dueJobs(5);
    for (const job of jobs) {
      if (!await delivery.claim(job.id)) continue;
      try {
        const snapshot=job.template_snapshot?JSON.parse(job.template_snapshot):null;
        if (job.event_key==='admin_booking_arrived') { const adminMessageId = await deliverAdminNotice(job, snapshot); if (adminMessageId) await recordAccepted(job, adminMessageId); continue; }
        const [templates] = snapshot?.template?.id?await db.query("SELECT * FROM design_templates WHERE id=? AND kind='email' AND active=1",[snapshot.template.id]):await db.query('SELECT * FROM design_templates WHERE event_key=? AND active=1', [job.event_key]);
        if (!templates.length) {
          await delivery.recordSkipped(job.id, 'Template disabled before delivery.'); continue;
        }
        const Order = require('../models/Order');
        const order = await Order.findById(job.order_id);
        if (!order) { await delivery.recordSkipped(job.id, 'Booking is no longer available.'); continue; }
        if (['booking_confirmed','payment_successful'].includes(job.event_key) && order.status !== 'paid') {
          await delivery.recordSkipped(job.id, 'Booking is no longer paid.'); continue;
        }
        const [tickets] = await db.query('SELECT t.id,t.ticket_code,t.attendee_name,t.email_snapshot,t.design_snapshot,t.status,tt.price,tt.name type_name,a.email attendee_email,a.phone attendee_phone,a.answers_json FROM tickets t JOIN ticket_types tt ON tt.id=t.ticket_type_id LEFT JOIN order_attendees a ON a.id=t.attendee_id WHERE t.order_id=? ORDER BY t.id',[order.id]);
        const recipientEmail=(job.recipient_email||order.email).trim().toLowerCase();
        const personalTickets=job.ticket_id?tickets.filter(t=>t.id===job.ticket_id):job.recipient_key==='booking'?tickets:tickets.filter(t=>(t.attendee_email?.trim().toLowerCase()||order.email?.trim().toLowerCase())===recipientEmail&&!(t.email_snapshot&&JSON.parse(t.email_snapshot).personal));
        if(job.ticket_id&&personalTickets.length!==1)throw Error('Ticket is missing for personal email.');
        const config=snapshot?.template?.config||JSON.parse(templates[0].config_json);
        const person=job.ticket_id?personalTickets[0]:null;
        const personal=person?ticketEmails.values(person,person.answers_json?JSON.parse(person.answers_json):[],snapshot):{};
        const qr=person&&/{{\s*(ticket|ticket_qr)\s*}}/.test(JSON.stringify(config))?await ticketEmails.qr(person.ticket_code):{};
        const brand = await Studio.getSetting('brand');
        const emailData={
          customer_name: job.recipient_name || order.customer_name, email: job.recipient_email || order.email, event_title: order.event_title,
          event_schedule:order.event_schedule, event_date: order.event_start, event_start:order.event_start,currency:order.currency, venue: order.venue, city: order.city, booking_ref: order.booking_ref,
          booking_url: require('./bookingAccess').link(order),
          amount: new Intl.NumberFormat('en-US',{style:'currency',currency:order.currency||'USD'}).format(order.total_amount),
          tax_amount:new Intl.NumberFormat('en-IN',{style:'currency',currency:order.currency||'INR'}).format(order.tax_amount||0),amount_excluding_tax:new Intl.NumberFormat('en-IN',{style:'currency',currency:order.currency||'INR'}).format(order.taxable_amount??order.total_amount),tax_details:order.tax_snapshot?JSON.parse(order.tax_snapshot).components.map(c=>c.name+' ('+(c.rate_bps/100)+'%): '+new Intl.NumberFormat('en-IN',{style:'currency',currency:order.currency||'INR'}).format(c.amount_minor/100)).join('; '):'',coupon_code:order.coupon_code||'',subtotal: new Intl.NumberFormat('en-IN',{style:'currency',currency:order.currency||'INR'}).format(order.subtotal_amount),discount_amount:new Intl.NumberFormat('en-IN',{style:'currency',currency:order.currency||'INR'}).format(order.discount_amount||0),
          ticket_count: job.ticket_id?1:tickets.length, status: order.status,
          tickets: personalTickets,
          ...personal,...qr,
        };
        const files=await require('./emailAttachments').build(config,brand,emailData);
        emailData.attachments=[...(emailData.attachments||[]),...files];
        emailData.attachment_names=files.map(f=>f.filename);
        const rendered=renderEmail(config,brand,emailData,await Studio.pages(true),await Studio.getSetting('social_links'));
        const messageId = await send(smtp,job.recipient_email || order.email,rendered,`<ticketflow-${db.current()?.id || 'legacy'}-${job.id}@${new URL(brand.site_url).hostname}>`);
        await recordAccepted(job, messageId);
      } catch (error) {
        // Acceptance was not recorded; recordFailure's classifier distinguishes ambiguous outcomes:
        // only provably unsent transient errors are rescheduled with backoff, everything else stays failed.
        await delivery.recordFailure(job, error);
      }
    }
  } finally { working = false; }
}
// Returns an async stop(): clears the timer and resolves once any sweep in progress finishes.
function startWorker() {
  let sweeping = null, stopped = false;
  const sweep = async () => {
    try {
      await require('../saas/platformMail').processOutbox().catch(error=>console.error('Platform mail pass failed', String(error?.message||error)));
      const [organizations]=await db.platform.query("SELECT * FROM organizations WHERE status IN ('active','suspended')");
      for(const organization of organizations) {
        if(stopped) break;
        await db.run(organization,async()=>{
          await processOutbox().catch(error=>console.error('Booking mail pass failed', String(error?.message||error)));
          if(!organization.is_legacy&&organization.status==='active')await require('./organizerMessages').processOutbox().catch(error=>console.error('Organizer message pass failed', String(error?.message||error)));
        });
      }
    } catch(error) { console.error('Mail worker pass failed', String(error?.message||error)); /* Retry on the next pass. */ }
  };
  const timer = setInterval(() => {
    if (sweeping || stopped) return;
    sweeping = sweep().finally(() => { sweeping = null; });
  },10000);
  timer.unref();
  return async function stop() {
    stopped = true;
    clearInterval(timer);
    await sweeping;
  };
}
module.exports = { transport, send, enqueue, processOutbox, startWorker, resetPools, timeouts };
