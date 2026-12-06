const assert=require('node:assert/strict');
const crypto=require('node:crypto');

// Unlisted events: published for their direct link, absent from every public
// catalog, search and filter, still manageable and bookable.
async function run({request,a,b,admin,payload}) {
  const slug='industry-fixture-'+crypto.randomBytes(3).toString('hex');
  const base={title:'Industry Fixture',slug,category:'PrivateExpo',city:'PrivateCity',venue:'Private Hall',start_datetime:'2035-02-01 10:00:00',end_datetime:'2035-02-01 18:00:00',status:'published',visibility:'unlisted'};
  await request(a.path+'/admin/events',{method:'POST',headers:admin,body:{...base,visibility:'secret'},status:400});
  const created=(await request(a.path+'/admin/events',{method:'POST',headers:admin,body:base,status:201})).data.event;
  assert.equal(created.visibility,'unlisted');
  const pass=(await request(a.path+'/admin/ticket-types',{method:'POST',headers:admin,body:{event_id:created.id,name:'Industry Pass',price:0,quantity:50},status:201})).data.ticketType;
  const config={title:'Attendee details',enabled:true,attendee_mode:'fields',fields:[{id:'f_name',type:'name',label:'Full name',required:true,width:12,maxLength:150},{id:'f_email',type:'email',label:'Email',required:true,width:12,maxLength:254}]};
  await request(a.path+`/admin/registration-forms/events/${created.id}/tickets/${pass.id}`,{method:'PUT',headers:admin,body:{inherit:false,version:'event:0:ticket:0',config}});
  const labels=[];
  try {
    const hidden=async()=>{
      for(const path of [a.path+'/events',a.path+'/events?search=Industry','/api/events','/api/events?search=Industry']) {
        const listing=(await request(path)).data;
        assert(!listing.events.some(event=>event.slug===slug),'Unlisted event leaked through '+path);
      }
      for(const path of [a.path+'/events/filters','/api/events/filters']) {
        const filters=(await request(path)).data;
        assert(!filters.categories.includes('PrivateExpo')&&!filters.cities.includes('PrivateCity'),'Unlisted filter value leaked through '+path);
      }
    };
    await hidden();
    labels.push('unlisted published events are absent from organizer and platform catalogs, search results and filters');

    for(const path of [a.path+'/events/'+slug,'/api/events/'+slug]) {
      const detail=(await request(path)).data;
      assert.equal(detail.event.visibility,'unlisted');
      assert.equal(detail.ticketTypes.length,1);
      assert.equal(Number(detail.ticketTypes[0].price),0);
      assert.equal(detail.ticketTypes[0].is_on_sale,true);
      assert.equal(detail.ticketTypes[0].registrationForm.config.title,'Attendee details');
    }
    await request(b.path+'/events/'+slug,{status:404});
    labels.push('the direct link opens the private event on both organizer and platform domains; other organizers cannot see it');

    const body={event_id:created.id,contact_source:'attendee',request_key:crypto.randomUUID(),form_revision:0,items:[{ticket_type_id:pass.id,qty:1,form_version:'ticket:1',attendees:[{registration_answers:{f_name:'Industry Guest',f_email:'industry@fixture.test'}}]}]};
    const quote=(await request(a.path+'/checkout/quote',{method:'POST',body:{event_id:created.id,items:[{ticket_type_id:pass.id,qty:1}]}})).data;
    assert.equal(quote.total_minor,0);
    const booking=(await request(a.path+'/orders',{method:'POST',body:{...body,pricing_token:quote.pricing_token},status:201})).data;
    assert.equal(booking.paid,true);
    assert.equal(booking.tickets.length,1);
    assert.equal(booking.tickets[0].type_name,'Industry Pass');
    assert.equal(booking.tickets[0].design.type_name,'Industry Pass');
    labels.push('a free Industry Pass quotes ₹0 and completes a paid booking with its own QR ticket');

    const managed=(await request(a.path+'/admin/events?search=Industry',{headers:admin})).data;
    assert.equal(managed.events.filter(event=>event.id===created.id).length,1);
    assert.equal(managed.events.find(event=>event.id===created.id).visibility,'unlisted');
    const detail=(await request(a.path+'/admin/events/'+created.id,{headers:admin})).data;
    assert.equal(detail.event.visibility,'unlisted');
    labels.push('organizer admin search and event detail keep the private event manageable');

    await request(a.path+'/admin/events/'+created.id,{method:'PUT',headers:admin,body:{visibility:'listed'}});
    assert((await request(a.path+'/events')).data.events.some(event=>event.slug===slug));
    await request(a.path+'/admin/events/'+created.id,{method:'PUT',headers:admin,body:{visibility:'unlisted'}});
    await hidden();
    labels.push('organizers can switch listing visibility; switching back to listed shows the event publicly');
  } finally {
    await request(a.path+'/admin/events/'+created.id,{method:'DELETE',headers:admin});
  }
  return labels;
}
module.exports={run};
