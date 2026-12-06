const test=require('node:test'),assert=require('node:assert/strict');
const forms=require('../services/registrationForms');
const attendees=require('../services/attendees');
test.after(()=>require('../config/db').end());
const field=(id,type,rest={})=>({id:'f_'+id,type,label:id,required:false,width:12,options:[],...rest});
const standard=fields=>({config:forms.validate({title:'Details',enabled:fields.length>0,fields})});
const custom=fields=>({config:forms.validate({title:'Guest',enabled:true,attendee_mode:'fields',fields})});
const std=(name,email='shared@example.test',phone='+91 98765 43210',registration_answers)=>({name,email,phone,...(registration_answers?{registration_answers}:{})});
const book=(form,...groups)=>attendees.validate(groups.map(([ticket_type_id,...people])=>({ticket_type_id,qty:people.length,attendees:people})),form);
const duplicate=/Duplicate attendee: ticket type 1 · Attendee 2 repeats Attendee 1 \(Asha Rao\)\. Each ticket needs a different attendee/;

test('exact copied standard attendee forms are rejected with the duplicate ticket identified',()=>{
 const form=standard([field('company','text'),field('meal','radio',{options:['Standard','Special']})]);
 const copy=()=>std('Asha Rao','asha@example.test','9876543210',{f_company:'Acme',f_meal:'Standard'});
 assert.throws(()=>book(form,[1,copy(),copy()]),duplicate);
});
test('case, spacing, email case and phone-format differences are normalized',()=>{
 const form=standard([]);
 assert.throws(()=>book(form,[1,std('Asha Rao','asha@example.test','+91 98765-43210'),std('  ASHA   rao ','ASHA@Example.TEST','91 (98765) 43210')]),duplicate);
});
test('duplicates are rejected across ticket types in the same booking',()=>{
 const form=standard([]);
 assert.throws(()=>book(form,[1,std('Asha Rao')],[2,std('asha  rao')]),/ticket type 2 · Attendee 1 repeats ticket type 1 · Attendee 1 \(Asha Rao\)/);
});
test('different people may share email and phone or share only a name',()=>{
 const form=standard([]);
 const result=book(form,[1,std('Asha Rao'),std('Ravi Rao')],[2,std('Meena Rao')]);
 assert.deepEqual([...result.values()].flat().map(p=>p.name),['Asha Rao','Ravi Rao','Meena Rao']);
 assert.equal(book(form,[1,std('Asha Rao','one@example.test'),std('Asha Rao','two@example.test')]).get(1).length,2);
 assert.equal(book(form,[1,std('Asha Rao','a@example.test','9876543210'),std('Asha Rao','a@example.test','9123456780')]).get(1).length,2);
 assert.equal(book(form,[1,std('Asha Rao','a@example.test','+91 98765 43210'),std('Asha Rao','a@example.test','+44 98765 43210')]).get(1).length,2,'different country codes with the same national digits are different numbers');
 assert.equal(book(form,[1,std('Asha Rao','a@example.test','9876543210'),std('Asha Rao','a@example.test','+91 9876543210')]).get(1).length,2,'a missing country code is not assumed to be India');
});
test('correcting the second attendee passes validation',()=>{
 const form=standard([]);
 assert.throws(()=>book(form,[1,std('Asha Rao'),std('Asha Rao')]),duplicate);
 assert.equal(book(form,[1,std('Asha Rao'),std('Ravi Rao')]).get(1)[1].name,'Ravi Rao');
});
test('custom fields use optional identity answers and ignore anonymous forms',()=>{
 const form=custom([field('name','name'),field('email','email'),field('phone','tel'),field('note','text')]);
 const guest=answers=>({registration_answers:answers});
 const same={f_name:'Kiran Rao',f_email:'kiran@example.test',f_phone:'+91 98765-43210',f_note:'vegan'};
 assert.throws(()=>book(form,[1,guest(same),guest({...same})]),/Attendee 2 repeats Attendee 1 \(Kiran Rao\)/);
 assert.throws(()=>book(form,[1,guest(same)],[2,guest({...same,f_name:' KIRAN  rao ',f_phone:'91 (98765) 43210'})]),/ticket type 2 · Attendee 1 repeats ticket type 1 · Attendee 1/);
 assert.equal(book(form,[1,guest(same),guest({...same,f_name:'Kiran Two'})]).get(1).length,2);
 assert.equal(book(form,[1,guest({}),guest({}),guest({f_note:'x'}),guest({f_note:'x'})]).get(1).length,4);
 assert.equal(attendees.validate([{ticket_type_id:1,qty:2,attendees:[{},{}]}],custom([])).get(1).length,2);
 assert.deepEqual(book(custom([]),[1,{},{}]).get(1).map(p=>p.name),['Attendee 1','Attendee 2']);
});
test('without a name the other visible answers distinguish shared contact details',()=>{
 const form=custom([field('email','email'),field('note','text')]);
 const guest=answers=>({registration_answers:answers});
 assert.throws(()=>book(form,[1,guest({f_email:'team@example.test',f_note:'a'}),guest({f_email:'Team@example.test',f_note:' A '})]),/Attendee 2 repeats Attendee 1 \(team@example\.test\)/);
 assert.equal(book(form,[1,guest({f_email:'team@example.test',f_note:'a'}),guest({f_email:'team@example.test',f_note:'b'})]).get(1).length,2);
});
test('nameless copies cannot bypass comparison by reordering questions or checkbox answers',()=>{
 const fields=[field('email','email'),field('choices','checkboxes',{options:['Audio','Video']}),field('count','number')];
 const mapped=new Map([[1,custom(fields)],[2,custom([...fields].reverse())]]);
 const guest=answers=>({registration_answers:answers});
 assert.throws(()=>book(mapped,[1,guest({f_email:'team@example.test',f_choices:['Audio','Video'],f_count:'02'})],[2,guest({f_email:'TEAM@example.test',f_choices:['Video','Audio'],f_count:2})]),/Duplicate attendee/);
 const distinct=book(mapped,[1,guest({f_email:'team@example.test',f_choices:['Audio']})],[2,guest({f_email:'team@example.test',f_choices:['Video']})]);
 assert.deepEqual([...distinct.values()].flat().map(p=>p.answers.find(a=>a.id==='f_choices').value),[['Audio'],['Video']]);
});
test('only visible conditional identity fields count',()=>{
 const form=custom([field('kind','radio',{options:['Guest','Representative']}),field('name','name',{condition:{field_id:'f_kind',value:'Guest'}}),field('rep','name',{condition:{field_id:'f_kind',value:'Representative'}})]);
 const guest=answers=>({registration_answers:answers});
 assert.throws(()=>book(form,[1,guest({f_kind:'Guest',f_name:'Sam'}),guest({f_kind:'Guest',f_name:'sam'})]),/Attendee 2 repeats Attendee 1 \(Sam\)/);
 assert.throws(()=>book(form,[1,guest({f_kind:'Guest',f_name:'Sam'}),guest({f_kind:'Representative',f_rep:' SAM '})]),/Attendee 2 repeats Attendee 1 \(Sam\)/);
 assert.equal(book(form,[1,guest({f_kind:'Guest',f_name:'Sam'}),guest({f_kind:'Representative',f_name:'Sam',f_rep:'Lee'})]).get(1)[1].name,'Lee');
});
