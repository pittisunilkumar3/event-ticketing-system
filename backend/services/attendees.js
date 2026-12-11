const db=require('../config/db');
const {fail,string,emailAddress}=require('./studioValidation');
const forms=require('./registrationForms');
// Identity is the normalized (name, email, phone) tuple. People may share an email or phone number,
// but two tickets in one booking cannot carry the same tuple. When no name is collected the other
// visible answers are compared as well, so shared-email forms without a name field stay usable.
// Keep in sync with attendeeIdentity() in frontend/src/pages/CheckoutAttendees.jsx.
const clean=v=>String(v??'').normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
const phoneKey=v=>String(v??'').replace(/\D/g,'');
function answerKey(a){
 const v=a.value;
 if(a.type==='file'||v==null||v===''||v===false||(Array.isArray(v)&&!v.length))return '';
 return Array.isArray(v)?v.map(clean).sort().join('\u001f'):clean(v);
}
function identityKey(name,email,phone,answers,usedIds) {
 const n=clean(name),e=clean(email),p=phoneKey(phone);
 if(!n&&!e&&!p)return '';
 if(n)return JSON.stringify([n,e,p]);
 return JSON.stringify([n,e,p,answers.filter(a=>!usedIds.includes(a.id)).map(a=>[a.id,answerKey(a)]).filter(([,v])=>v).sort(([a],[b])=>a.localeCompare(b))]);
}
function validate(items,form,files=[],udyamPolicy) {
 const usedFiles=new Set(),identities=new Map();
 const result=new Map();
 for(const item of items){
  const id=Number(item.ticket_type_id),qty=Number(item.qty);
  if(!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(qty)||qty<1||!Array.isArray(item.attendees)||item.attendees.length!==qty)fail('Enter one attendee for every selected ticket.');
  if(result.has(id))fail('Select each ticket type once.');
  const ticketForm=form instanceof Map?form.get(id):form;
  if(!ticketForm)fail('Ticket type not found for this event.');
  const people=item.attendees.map((person,index)=>{
   if(!person||typeof person!=='object'||Array.isArray(person))fail('Enter valid attendee details.');
   const custom=ticketForm.config.attendee_mode==='fields';
   let name='',email='',phone='',identityIds=[],generatedName=false;
   if(!custom){
    name=string(person.name,`Attendee ${index+1} name`,150,true);
    email=emailAddress(person.email,true).toLowerCase();
    phone=string(person.phone,`${name}: phone number`,40,true);
    if(!/^\+?[0-9 ()\-.]{6,40}$/.test(phone)||phone.replace(/\D/g,'').length<6)fail(`${name}: enter a valid phone number.`);
   }
   const prefix=`attendee_file_${id}_${index}_`;
   const ownFiles=files.filter(file=>file.fieldname.startsWith(prefix)).map(file=>{usedFiles.add(file);return {...file,fieldname:'registration_file_'+file.fieldname.slice(prefix.length)};});
   let answers,attendeeForm;
   try{attendeeForm=require('./udyam').attendeeForm(ticketForm,person,udyamPolicy);answers=forms.answersFor(attendeeForm.config,person.registration_answers,ownFiles);}catch(e){e.message=`${name||`Attendee ${index+1}`}: ${e.message}`;throw e;}
   if(custom){
    const pick=type=>answers.find(a=>a.type===type&&a.value);
    const nameAnswer=pick('name'),emailAnswer=pick('email'),phoneAnswer=pick('tel');
    name=string(nameAnswer?.value||'',`Attendee ${index+1} name`,150);
    email=emailAnswer?emailAddress(emailAnswer.value).toLowerCase():'';
    phone=string(phoneAnswer?.value||'','Phone number',40);
    identityIds=[nameAnswer,emailAnswer,phoneAnswer].filter(Boolean).map(a=>a.id);
    if(!name)name=`Attendee ${index+1}`,generatedName=true;
   }
   const key=identityKey(generatedName?'':name,email,phone,answers,identityIds);
   if(key){
    const first=identities.get(key),at=`ticket type ${id} · Attendee ${index+1}`;
    if(first)fail(`Duplicate attendee: ${at} repeats ${first.id===id?`Attendee ${first.index+1}`:`ticket type ${first.id} · Attendee ${first.index+1}`}${first.name?` (${first.name})`:''}. Each ticket needs a different attendee. Enter that person's correct details.`);
    identities.set(key,{id,index,name:generatedName?(email||phone):name});
   }
   return {name,email,phone,position:index,answers,files:ownFiles,form:attendeeForm};
  });
  result.set(id,people);
 }
 if(files.some(file=>!usedFiles.has(file)))fail('Unexpected attendee attachment.');
 return result;
}
async function save(conn,orderId,typeId,people,form){
 const saved=[];
 for(const p of people){
  const ownForm=p.form||form;
  const [row]=await conn.query('INSERT INTO order_attendees(order_id,ticket_type_id,position,name,email,phone,form_json,answers_json) VALUES (?,?,?,?,?,?,?,?)',[orderId,typeId,p.position,p.name,p.email,p.phone,ownForm.config.enabled?JSON.stringify(ownForm):null,p.answers.length?JSON.stringify(p.answers):null]);
  for(const answer of p.answers.filter(a=>a.type==='file'&&a.value)){
   const file=p.files.find(f=>f.fieldname==='registration_file_'+answer.id);
   await conn.query('INSERT INTO attendee_registration_files(attendee_id,field_id,file_name,mime_type,file_data) VALUES (?,?,?,?,?)',[row.insertId,answer.id,answer.value.name,answer.value.mime,file.buffer]);
  }
  saved.push({...p,id:row.insertId});
 }
 return saved;
}
async function forOrder(orderId,conn=db){
 const [rows]=await conn.query('SELECT a.id,a.ticket_type_id,a.position,a.name,a.email,a.phone,a.answers_json,tt.name type_name FROM order_attendees a JOIN ticket_types tt ON tt.id=a.ticket_type_id WHERE a.order_id=? ORDER BY a.ticket_type_id,a.position',[orderId]);
 return rows.map(({answers_json,...row})=>({...row,answers:answers_json?JSON.parse(answers_json):[]}));
}
function bookingContact(attendees){
 const people=[...attendees.values()].flat();
 const person=people.find(p=>p.email)||people[0];
 if(!person)fail('Enter one attendee for every selected ticket.');
 return {customer_name:person.name,email:person.email||'',phone:person.phone||null};
}
// Student ID numbers are one per event: unique inside a booking and across its live bookings.
// Cancelled, refunded and archived bookings release their IDs automatically.
async function studentIdConflict(conn,eventId,people,excludeOrderId=null){
 const ids=[];
 for(const person of people||[]){
  const answer=(person.answers||[]).find(a=>a.id==='f_student_id');
  const value=typeof answer?.value==='string'?answer.value.trim():'';
  if(value)ids.push(value);
 }
 if(!ids.length)return null;
 const seen=new Set();
 for(const value of ids){
  const key=value.toLowerCase();
  if(seen.has(key))return `Student ID ${value} appears more than once in this booking. Each student needs their own ID.`;
  seen.add(key);
 }
 const [rows]=await conn.query("SELECT a.answers_json FROM order_attendees a JOIN orders o ON o.id=a.order_id WHERE o.event_id=? AND o.archived_at IS NULL AND o.status IN ('pending','paid')"+(excludeOrderId?' AND o.id<>?':''),excludeOrderId?[eventId,excludeOrderId]:[eventId]);
 const taken=new Set();
 for(const row of rows)for(const answer of JSON.parse(row.answers_json||'[]'))if(answer.id==='f_student_id'&&typeof answer.value==='string')taken.add(answer.value.trim().toLowerCase());
 for(const value of ids)if(taken.has(value.toLowerCase()))return `Student ID ${value} has already been used for this event. Each student can book once.`;
 return null;
}
module.exports={validate,save,forOrder,bookingContact,studentIdConflict};
