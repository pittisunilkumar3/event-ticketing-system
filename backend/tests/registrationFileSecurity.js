const assert=require('node:assert/strict');
const forms=require('../services/registrationForms');

async function run({db,request,a,b,admin,payload,base}) {
  try {
    for(const [index,tenant] of [a,b].entries()) {
      await db.run(tenant.org,async()=>{
        const existing=await forms.get(1);
        const config=forms.validate({...existing.config,fields:[...existing.config.fields,{id:'f_upload',type:'file',label:'Attachment',required:true}]});
        await db.query('INSERT INTO ticket_registration_forms(ticket_type_id,config_json,revision) VALUES (2,?,1)',[JSON.stringify(config)]);
      });
      const booking=payload(2);
      booking.items[0].form_version='ticket:1';
      booking.items[0].attendees[0].registration_answers.f_name='File owner '+index;
      // Different valid PDF signatures/content make cross-tenant file mixups observable.
      const bytes=Buffer.from('%PDF-1.4\n% isolated attachment for tenant '+index+'\n%%EOF\n');
      const form=new FormData();
      form.append('booking',JSON.stringify(booking));
      form.append('attendee_file_2_0_f_upload',new Blob([bytes],{type:'application/pdf'}),'security-'+index+'.pdf');
      const wire=new Response(form),body=Buffer.from(await wire.arrayBuffer());
      async function* chunks() {
        for(let start=0;start<body.length;start+=37) {
          yield body.subarray(start,start+37);
          await new Promise(resolve=>setImmediate(resolve));
        }
      }
      const response=await fetch(base+tenant.path+'/orders',{method:'POST',headers:{'Content-Type':wire.headers.get('content-type')},body:chunks(),duplex:'half'});
      const result=await response.json();
      assert.equal(response.status,201,JSON.stringify(result));
      assert.equal(result.data.paid,true);
      const order=result.data.order;
      const [[attendee]]=await db.run(tenant.org,()=>db.query('SELECT id FROM order_attendees WHERE order_id=?',[order.id]));
      assert(attendee,'The streamed booking must persist in its own organizer database');
      const path=tenant.path+`/admin/orders/${order.id}/attendees/${attendee.id}/files/f_upload`;
      const headers=tenant===a?admin:{Authorization:'Bearer '+b.token};
      const download=await fetch(base+path,{headers});
      assert.equal(download.status,200);
      assert.equal(download.headers.get('x-content-type-options'),'nosniff');
      assert.match(download.headers.get('cache-control'),/private, no-store/);
      assert.match(download.headers.get('content-disposition'),/attachment/);
      assert.deepEqual(Buffer.from(await download.arrayBuffer()),bytes);
      await request(path,{status:401});
      await request(path,{headers:{Authorization:'Bearer '+(tenant===a?b.token:a.token)},status:403});
      await request(tenant.path+`/admin/orders/1/attendees/${attendee.id}/files/f_upload`,{headers,status:404});
    }
    return ['streamed multipart checkout retains organizer context; private attachments require the correct organizer, order and authenticated user'];
  } finally {
    for(const tenant of [a,b]) await db.run(tenant.org,()=>db.query('DELETE FROM ticket_registration_forms WHERE ticket_type_id=2'));
  }
}
module.exports={run};
