// Run only on an isolated MariaDB instance. SMTP and Razorpay never leave this process.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const authTokens = require('../services/authTokens');
if (process.env.DB_HOST !== '127.0.0.1' || process.env.DB_PORT !== '13317') throw new Error('Use the isolated security-test database on 127.0.0.1:13317.');
process.env.DB_NAME = `tf_api_security_${process.pid}_${Date.now()}`;
process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
process.env.SETTINGS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
process.env.NODE_ENV = 'production';
process.env.PUBLIC_SITE_URL = 'http://localhost:5173';
process.env.RAZORPAY_LIVE_ONLY = 'false';
delete process.env.BASE_DOMAIN;
const deliveries = [];
let refuseMail = false;
require('nodemailer').createTransport = () => ({close() {}, async sendMail(message) {
  if (refuseMail) throw refuseMail instanceof Error ? refuseMail : new Error('Fixture SMTP refusal');
  deliveries.push(message);
  return {accepted: [message.to.address], rejected: [], messageId: 'fixture-' + deliveries.length};
}});
const db = require('../config/db');
const {migrateTenant, migratePlatform, sqlName} = require('../saas/provision');
const access = require('../services/bookingAccess');
const owned = [db.database];
const nativeFetch = global.fetch;
const providerOrders = new Map();
const providerPayments = new Map();
let server;
let groups = 0;
const pass = name => { groups++; console.log('PASS ' + name); };
global.fetch = async (url, options) => {
  const address = String(url);
  if (address.startsWith('http://127.0.0.1:')) return nativeFetch(url, options);
  if (!address.startsWith('https://api.razorpay.com/v1/')) throw new Error('Unexpected external request in security fixture');
  const path = address.split('/v1/')[1];
  if (path === 'orders' && options.method === 'POST') {
    const order = {...JSON.parse(options.body), id: 'order_security_' + (providerOrders.size + 1), status: 'created'};
    providerOrders.set(order.id, order);
    return Response.json(order);
  }
  if (path.startsWith('orders/') && !path.endsWith('/payments')) return Response.json(providerOrders.get(path.slice(7)));
  if (path.startsWith('payments/')) return Response.json(providerPayments.get(path.slice(9)));
  throw new Error('Unexpected payment fixture request: ' + path);
};
function noInternalFields(value) {
  if (!value || typeof value !== 'object') return;
  const forbidden = new Set(['sold','quantity','available','capacity','tickets_sold','revenue','credit_consumed','admin_notify_email','db_name','password_hash','template_id','email_template_id','checkout_request_hash','email_snapshot']);
  for (const [key, child] of Object.entries(value)) {
    assert(!forbidden.has(key), 'Private public-API field: ' + key);
    noInternalFields(child);
  }
}
(async () => {
  const password = 'Security-fixture-2026';
  const passwordHash = await bcrypt.hash(password, 4);
  await migrateTenant(db.database);
  await migratePlatform();
  const tenants = [];
  for (const suffix of ['a','b']) {
    const name = db.database + '_' + suffix;
    owned.push(name);
    await migrateTenant(name);
    const slug = 'security-' + (suffix === 'a' ? 'alpha' : 'bravo');
    const [created] = await db.platform.query("INSERT INTO organizations(name,slug,db_name,owner_email,status,event_balance) VALUES (?,?,?,'owner@fixture.test','active',3)", ['Security ' + suffix, slug, name]);
    const org = {id: created.insertId, name: 'Security ' + suffix, slug, db_name: name, status: 'active', is_legacy: false};
    await db.run(org, async () => {
      await require('../models/Studio').initialize();
      await require('../models/EmailTemplate').seedMissing('admin');
      await require('../models/Studio').saveSetting('smtp', {enabled: true, host: 'fixture.invalid', port: 587, encryption: 'none', from_email: 'tickets@fixture.test', from_name: 'Security fixture'});
      await db.query("INSERT INTO admins(id,name,email,password_hash,role) VALUES (1,'Fixture Owner','owner@fixture.test',?,'super_admin'),(2,'Fixture Manager','manager@fixture.test',?,'staff'),(3,'Fixture Scanner','scanner@fixture.test',?,'scanner')", [passwordHash,passwordHash,passwordHash]);
      for (const [id,email] of [[1,'owner@fixture.test'],[2,'manager@fixture.test'],[3,'scanner@fixture.test']]) await require('../saas/loginDirectory').sync(db,id,email);
      await db.query("INSERT INTO events(id,title,slug,venue,city,start_datetime,end_datetime,status,admin_notify_email) VALUES (1,'Public security fixture',?,'Fixture Hall','Hyderabad','2035-01-01 09:00:00','2035-01-02 18:00:00','published','private-admin@fixture.test'),(2,'Private draft',?,'Fixture Hall','Hyderabad','2035-01-01 09:00:00','2035-01-02 18:00:00','draft',NULL)", ['fixture-' + suffix, 'draft-' + suffix]);
      await db.query("INSERT INTO ticket_types(id,event_id,name,price,quantity,sold,is_active,min_per_order,max_per_order) VALUES (1,1,'General',50,200,23,1,1,10),(2,1,'Free pass',0,100,0,1,1,10),(3,1,'Hidden pass',20,100,5,0,1,10)");
      const config = {title:'Attendee details', enabled:true, attendee_mode:'fields', fields:[{id:'f_name',type:'name',label:'Full name',required:true,width:12,maxLength:150},{id:'f_email',type:'email',label:'Email',required:true,width:12,maxLength:150}]};
      await db.query('INSERT INTO event_registration_forms(event_id,config_json,revision) VALUES (1,?,1)', [JSON.stringify(config)]);
      await db.query("INSERT INTO orders(id,event_id,booking_ref,customer_name,email,phone,total_amount,status,payment_method,currency,checkout_request_hash) VALUES (1,1,'TKT-AAAABBBB','Private Customer','buyer@fixture.test','9876543210',50,'paid','razorpay_live','INR',?)", [crypto.createHash('sha256').update('private-checkout-' + suffix).digest('hex')]);
      await db.query("INSERT INTO order_attendees(id,order_id,ticket_type_id,position,name,email,phone,answers_json) VALUES (1,1,1,0,'Private Attendee','attendee@fixture.test','9876543210',?)", [JSON.stringify([{id:'f_student',label:'Student ID',type:'text',value:'PRIVATE-STUDENT-ID'}])]);
      await require('../models/Ticket').create({order_id:1,ticket_type_id:1,attendee_id:1,attendee_name:'Private Attendee',design_snapshot:{layout:'classic',brand:'Security fixture',price:50}}, db);
    });
    tenants.push({org, path:'/api/o/' + slug, token:authTokens.organizer({id:1,password_hash:passwordHash},org.id), staff:authTokens.organizer({id:2,password_hash:passwordHash},org.id), scanner:authTokens.organizer({id:3,password_hash:passwordHash},org.id)});
  }
  const [a,b] = tenants;
  server = require('../server').listen(process.env.SECURITY_UI_QA === '1' ? 5018 : 0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  async function request(path, {method='GET', body, headers={}, status=200}={}) {
    const response = await nativeFetch(base + path, {method, headers:{'Content-Type':'application/json',...headers}, body:body === undefined ? undefined : JSON.stringify(body)});
    const json = method === 'HEAD' ? null : await response.json();
    assert.equal(response.status, status, path + ': ' + JSON.stringify(json));
    assert.match(response.headers.get('cache-control') || '', /no-store/);
    return json;
  }
  const admin = {Authorization:'Bearer ' + a.token};
  for (const prefix of ['/api',a.path,b.path]) {
    const listing = (await request(prefix + '/events?status=draft&include_private=true')).data;
    noInternalFields(listing);
    assert(!JSON.stringify(listing).includes('Private draft'));
    const detail = (await request(prefix + '/events/' + (prefix === b.path ? 'fixture-b' : 'fixture-a'))).data;
    noInternalFields(detail);
    assert.equal(detail.ticketTypes.length, 2);
    const general = detail.ticketTypes.find(type => type.id === 1);
    assert.equal(Number(general.price), 50);
    assert.equal(general.is_on_sale, true);
    assert.equal(detail.registrationForm.config.fields[0].id, 'f_name');
  }
  await request(a.path + '/events/draft-a', {status:404});
  pass('platform and organizer public catalogs/details exclude financial, inventory and internal fields while preserving checkout data');

  const privatePaths = ['/admin/dashboard','/admin/events','/admin/orders','/admin/orders/1','/admin/tickets/TCK-AAAA-BBBB-CCCC','/admin/scanner/events','/admin/scanner/guests?event_id=1','/admin/wallet','/admin/coupons','/admin/taxes','/admin/bulk-emails','/admin/studio/bootstrap','/admin/messages','/admin/email-templates','/admin/registration-forms/events/1','/admin/saas/account','/admin/saas/team'];
  for (const path of privatePaths) await request(a.path + path, {status:401});
  for (const path of ['/overview','/booking-payments','/withdrawals','/settings','/settings/payments','/organizations/2','/website/brand','/email/templates']) await request('/api/platform' + path, {status:401});
  await request(b.path + '/admin/orders/1', {headers:admin,status:403});
  const ownerEvent = (await request(a.path + '/admin/events/1', {headers:admin})).data;
  assert.equal(ownerEvent.ticketTypes.find(t => t.id === 1).sold, 23);
  assert.equal((await request(a.path + '/admin/orders/1', {headers:admin})).data.order.email, 'buyer@fixture.test');
  await request(a.path + '/admin/saas/team', {headers:{Authorization:'Bearer ' + a.staff},status:403});
  pass('private admin/platform endpoints reject anonymous callers; owner and tenant/role checks remain intact');

  const order = await db.run(a.org, () => require('../models/Order').findById(1));
  const token = db.run(a.org, () => access.issue(order));
  const authorized = {'x-booking-access':token};
  for (const ref of ['TKT-AAAABBBB','TKT-CCCCDDDD']) await request(a.path + '/bookings/' + ref, {status:401});
  const receipt = (await request(a.path + '/bookings/TKT-AAAABBBB', {headers:authorized})).data;
  assert.equal(receipt.order.email, 'buyer@fixture.test');
  assert.equal(receipt.tickets[0].attendee_answers[0].value, 'PRIVATE-STUDENT-ID');
  assert.equal(receipt.order.checkout_request_hash, undefined);
  await request(a.path + '/bookings/TKT-CCCCDDDD', {headers:authorized,status:401});
  await request(b.path + '/bookings/TKT-AAAABBBB', {headers:authorized,status:401});
  await request('/api/bookings/TKT-AAAABBBB', {headers:authorized,status:401});
  await request(a.path + '/bookings/TKT-AAAABBBB', {headers:{'x-booking-access':token.slice(0,-5)+'wrong'},status:401});
  await request(a.path + '/bookings/TKT-AAAABBBB', {headers:{'x-booking-access':a.token},status:401});
  await request(a.path + '/admin/orders/1', {headers:{Authorization:'Bearer ' + token},status:401});
  await request('/api/platform/overview', {headers:{Authorization:'Bearer ' + token},status:401});
  const key = crypto.createHmac('sha256',process.env.JWT_SECRET).update('ticketflow-booking-access').digest();
  const expired = jwt.sign({organization_id:a.org.id,order_id:1,booking_ref:'TKT-AAAABBBB'},key,{issuer:'ticketflow-booking-access',audience:'booking-read',expiresIn:-1});
  await request(a.path + '/bookings/TKT-AAAABBBB', {headers:{'x-booking-access':expired},status:401});
  pass('booking references alone, forged/expired tokens, cross-booking/tenant tokens and admin-token substitution cannot disclose tickets');

  const find = require('../models/Order').findByRef;
  try {
    require('../models/Order').findByRef = async () => { throw new Error('SQL private_schema password SECRET_VALUE'); };
    const failed = await request(a.path + '/bookings/TKT-AAAABBBB', {headers:authorized,status:500});
    assert.doesNotMatch(JSON.stringify(failed), /SQL|private_schema|SECRET_VALUE|stack/);
  } finally { require('../models/Order').findByRef = find; }
  pass('unexpected server errors do not disclose database or credential details');

  const recovery = (ref,email) => request(a.path + '/bookings/' + ref + '/access-link', {method:'POST',body:{email},status:202});
  const unknown = await recovery('TKT-CCCCDDDD','buyer@fixture.test');
  const wrongEmail = await recovery('TKT-AAAABBBB','attacker@fixture.test');
  assert.deepEqual(unknown,wrongEmail);
  assert.equal(deliveries.length,0);
  assert.deepEqual(await recovery('TKT-AAAABBBB','buyer@fixture.test'),unknown);
  assert.equal(deliveries.length,1);
  assert.equal(deliveries[0].to.address,'buyer@fixture.test');
  const recoveredUrl = new URL(deliveries[0].html.match(/href="([^"]+)"/)[1]);
  assert.equal(recoveredUrl.search,'');
  const recoveredToken = new URLSearchParams(recoveredUrl.hash.slice(1)).get('access');
  await request(a.path + '/bookings/TKT-AAAABBBB',{headers:{'x-booking-access':recoveredToken}});
  refuseMail = true;
  assert.deepEqual(await recovery('TKT-AAAABBBB','buyer@fixture.test'),unknown);
  refuseMail = false;
  await db.platform.query("UPDATE organizations SET status='suspended' WHERE id=?",[a.org.id]);
  assert.deepEqual(await recovery('TKT-AAAABBBB','buyer@fixture.test'),unknown);
  await request(a.path + '/orders',{method:'POST',body:{},status:403});
  await db.platform.query("UPDATE organizations SET status='active' WHERE id=?",[a.org.id]);
  await request(a.path + '/bookings/TKT-AAAABBBB/access-link',{method:'POST',body:{email:'buyer@fixture.test'},status:429});
  pass('email recovery is non-enumerating, contact-only, throttled and available during suspension without enabling sales');

  function payload(typeId) { return {event_id:1,contact_source:'attendee',request_key:crypto.randomUUID(),form_revision:1,items:[{ticket_type_id:typeId,qty:1,form_version:'event:1:ticket:0',attendees:[{registration_answers:{f_name:'Checkout Guest',f_email:'checkout@fixture.test'}}]}]}; }
  const quote = (await request(a.path + '/checkout/quote',{method:'POST',body:{event_id:1,items:[{ticket_type_id:2,qty:1}]}})).data;
  assert.equal(quote.total_minor,0);
  const freePayload = {...payload(2),pricing_token:quote.pricing_token};
  const free = (await request(a.path + '/orders',{method:'POST',body:freePayload,status:201})).data;
  assert.equal(free.paid,true);
  assert.equal(free.order.checkout_request_hash,undefined);
  assert.equal(free.tickets.length,1);
  await request(a.path + '/bookings/' + free.order.booking_ref,{headers:{'x-booking-access':free.booking_access_token}});
  const repeated = (await request(a.path + '/orders',{method:'POST',body:freePayload,status:201})).data;
  assert.equal(repeated.order.id,free.order.id);
  assert.equal(repeated.tickets.length,1);
  await db.run(a.org, () => require('../services/mailer').processOutbox());
  const confirmation = deliveries.find(m => m.to.address === 'checkout@fixture.test' && m.html.includes('/confirmation/'));
  assert(confirmation,'Booking mail must contain an access link');
  const mailUrl = new URL(confirmation.html.match(/https?:[^"<>]+\/confirmation\/[^"<>]+/)[0].replace(/&amp;/g,'&'));
  const mailToken = new URLSearchParams(mailUrl.hash.slice(1)).get('access');
  await request(a.path + '/bookings/' + free.order.booking_ref,{headers:{'x-booking-access':mailToken}});
  pass('free checkout, idempotent retries, private receipt and automatic confirmation email links work end to end');
  refuseMail=true;
  const failedConfirmation=await request(a.path+'/admin/orders/'+free.order.id+'/resend-confirmation',{method:'POST',headers:admin,status:502});
  assert(!JSON.stringify(failedConfirmation).includes('Fixture SMTP refusal'));
  refuseMail=false;
  await request(a.path+'/admin/orders/'+free.order.id+'/resend-confirmation',{method:'POST',headers:admin});
  pass('confirmation resend hides provider errors and recovers after SMTP delivery resumes');
  refuseMail=Object.assign(new Error('Fixture temporary refusal'),{code:'EENVELOPE',responseCode:451});
  const queuedConfirmation=await request(a.path+'/admin/orders/'+free.order.id+'/resend-confirmation',{method:'POST',headers:admin,status:202});
  assert.match(queuedConfirmation.message,/queued/i);
  const queuedJobs=await db.run(a.org,()=>db.query("SELECT id,status,attempts,next_attempt_at FROM mail_outbox WHERE order_id=? AND event_key='booking_confirmed'",[free.order.id])).then(([rows])=>rows);
  assert(queuedJobs.every(job=>job.status==='pending'&&job.attempts===1&&job.next_attempt_at));
  await request(a.path+'/admin/orders/'+free.order.id+'/resend-confirmation',{method:'POST',headers:admin,status:202});
  assert.deepEqual(await db.run(a.org,()=>db.query("SELECT id,status,attempts,next_attempt_at FROM mail_outbox WHERE order_id=? AND event_key='booking_confirmed'",[free.order.id])).then(([rows])=>rows),queuedJobs);
  refuseMail=false;
  await db.run(a.org,async()=>{
    await db.query("UPDATE mail_outbox SET next_attempt_at=DATE_SUB(NOW(),INTERVAL 1 SECOND) WHERE order_id=? AND event_key='booking_confirmed'",[free.order.id]);
    await require('../services/mailer').processOutbox();
    const [jobs]=await db.query("SELECT status FROM mail_outbox WHERE order_id=? AND event_key='booking_confirmed'",[free.order.id]);
    assert(jobs.every(job=>job.status==='sent'));
  });
  pass('temporary SMTP refusal reports queued delivery, preserves in-flight job identity and recovers without repeated resend resets');

  await db.platform.query("INSERT INTO platform_admins(id,name,email,password_hash) VALUES (1,'Fixture','platform@fixture.test',?)", [passwordHash]);
  await require('../saas/paymentSettings').save({mode:'test',key_id:'rzp_test_security',key_secret:'fixture-key',webhook_secret:'fixture-hook'},1);
  for (const label of await require('./duplicateAttendeeSecurity').run({db,request,a,payload,providerOrders})) pass(label);
  const paidPayload = payload(1);
  paidPayload.items[0].attendees[0].registration_answers.f_name='Guest <img src=x onerror="alert(1)"> $& {{email}}';
  const pending = (await request(a.path + '/orders',{method:'POST',body:paidPayload,status:201})).data;
  assert.equal(pending.paid,false);
  assert.equal(pending.tickets.length,0);
  assert.equal(pending.order.checkout_request_hash,undefined);
  await request(a.path + '/booking-payments/status',{method:'POST',body:{},status:400});
  const providerOrder = providerOrders.get(pending.payment.order_id);
  providerOrder.status = 'paid';
  const payment = {id:'pay_security',order_id:providerOrder.id,status:'captured',captured:true,amount:providerOrder.amount,currency:providerOrder.currency};
  providerPayments.set(payment.id,payment);
  const proof = {razorpay_order_id:providerOrder.id,razorpay_payment_id:payment.id,razorpay_signature:crypto.createHmac('sha256','fixture-key').update(providerOrder.id+'|'+payment.id).digest('hex')};
  const capture = (await request(a.path + '/booking-payments/verify',{method:'POST',body:proof,headers:{'x-booking-token':paidPayload.request_key}})).data;
  assert.equal(capture.paid,true);
  assert.equal(capture.tickets.length,1);
  assert.equal(capture.order.checkout_request_hash,undefined);
  await request(a.path + '/bookings/' + capture.order.booking_ref,{headers:{'x-booking-access':capture.booking_access_token}});
  const resumed = (await request(a.path + '/booking-payments/status',{method:'POST',body:{},headers:{'x-booking-token':paidPayload.request_key}})).data;
  assert.equal(resumed.paid,true);
  assert.equal(resumed.tickets.length,1);
  await request(a.path + '/bookings/' + resumed.order.booking_ref,{headers:{'x-booking-access':resumed.booking_access_token}});
  await db.run(a.org,()=>require('../services/mailer').processOutbox());
  const adminNotice=deliveries.find(m=>m.to.address==='private-admin@fixture.test'&&m.html.includes(capture.order.booking_ref));
  assert(adminNotice,'Captured payment must deliver its organizer notification');
  assert(adminNotice.html.includes('Guest &lt;img src=x onerror=&quot;alert(1)&quot;&gt; $&amp; {{email}}'));
  assert(!adminNotice.html.includes('<img src=x'));
  pass('paid checkout, verified capture and payment recovery preserve private booking access without leaking request hashes');

  for (const label of await require('./authApiSecurity').run({db,request,a,b,admin,password,base})) pass(label);
  for (const label of await require('./paymentLifecycleSecurity').run({db,request,a,admin,payload,providerOrders,providerPayments})) pass(label);
  for (const label of await require('./registrationFileSecurity').run({db,request,a,b,admin,payload,base})) pass(label);
  for (const label of await require('./uploadApiSecurity').run({request,a,b,admin,base})) pass(label);
  for (const label of await require('./privateEventVisibility').run({request,a,b,admin,payload})) pass(label);

  console.log(`Public API security integration passed: ${groups} groups.`);
  if (process.env.SECURITY_UI_QA === '1') {
    console.log('SECURITY_UI_READY=http://127.0.0.1:5018');
    console.log('SECURITY_UI_BOOKING=' + db.run(a.org, () => access.link(order)));
    await new Promise(resolve => process.once('SIGTERM',resolve));
  }
})().catch(error => {console.error(error);process.exitCode=1;}).finally(async () => {
  global.fetch = nativeFetch;
  if (server) await new Promise(resolve => server.close(resolve));
  require('../services/mailer').resetPools();
  await db.end();
  const connection = await mysql.createConnection(db.options);
  try { for (const name of owned.reverse()) { assert(/^tf_api_security_\d+_\d+(?:_[ab])?$/.test(name)); await connection.query('DROP DATABASE IF EXISTS ' + sqlName(name)); } }
  finally { await connection.end(); }
});
