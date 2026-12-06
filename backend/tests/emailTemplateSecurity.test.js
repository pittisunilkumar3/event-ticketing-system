const assert = require('node:assert/strict');
const {test,before,after} = require('node:test');
const Studio = require('../models/Studio');
const {generateTemplateHTML} = require('../services/emailTemplateRenderer');
const {renderCampaign} = require('../services/bulkEmail');
const original = {getSetting:Studio.getSetting,pages:Studio.pages};
const injected = '<img src=x onerror="alert(1)"> & \' $& {{hidden}}';
const encoded = '&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39; $&amp; {{hidden}}';
const template = {title:'Hello {{customer_name}}',body:'<strong>Preserved formatting</strong> {{customer_name}}',body_2:'{{customer_name}}',footer_text:'{{customer_name}}',copyright_text:'{{customer_name}}',button_name:'View {{customer_name}}',button_url:'{{booking_url}}'};
const bookingUrl = 'https://tickets.fixture.test/bookings/TKT-AAAABBBB?view=tickets&mode=full#access=abc.def_ghi';
before(()=>{
  Studio.getSetting=async key=>key==='brand'?{company_name:'Fixture <Company>',site_url:'https://tickets.fixture.test'}:{};
  Studio.pages=async()=>[];
});
after(async()=>{Object.assign(Studio,original);await require('../config/db').end();});
for(let format=1;format<=11;format++) test(`format ${format} treats customer values as literal text`,async()=>{
  const html=await generateTemplateHTML({...template,email_template:format},{customer_name:injected,hidden:'private@fixture.test',booking_url:bookingUrl});
  assert(html.includes(encoded));
  assert(html.includes('<strong>Preserved formatting</strong>'));
  assert(html.includes('Fixture &lt;Company&gt;'));
  assert(!html.includes('<img src=x'));
  assert(!html.includes('private@fixture.test'),'replacement values must not expand nested placeholders');
  if(![7,9].includes(format)) assert(html.includes('href="https://tickets.fixture.test/bookings/TKT-AAAABBBB?view=tickets&amp;mode=full#access=abc.def_ghi"'));
});
test('unsafe button destinations are omitted without altering the message',async()=>{
  for(const url of ['javascript:alert(1)','data:text/html,<script>alert(1)</script>','https://user:secret@fixture.test/']) {
    const html=await generateTemplateHTML({...template,email_template:5,button_name:'Unsafe destination'},{customer_name:'Customer',booking_url:url});
    assert(!html.includes('Unsafe destination'));
    assert(html.includes('Preserved formatting'));
  }
});
test('button attribute values cannot create another attribute',async()=>{
  const html=await generateTemplateHTML({...template,email_template:5},{customer_name:'Customer',booking_url:'https://tickets.fixture.test/?name=" onmouseover="alert(1)'});
  assert(!html.includes(' onmouseover="'));
  assert(html.includes('%22'));
});
test('code, transaction and credential formats escape direct values',async()=>{
  for(const [format,fields] of [[4,['code']],[6,['transaction_id','time','amount']],[10,['email','password']]]) {
    const values=Object.fromEntries(fields.map(field=>[field,`<em data-injected="${field}">${field}</em>`]));
    const html=await generateTemplateHTML({title:'Notification',body:'Message',email_template:format},values);
    for(const field of fields) {
      assert(!html.includes(`<em data-injected="${field}">`));
      assert(html.includes(`&lt;em data-injected=&quot;${field}&quot;&gt;${field}&lt;/em&gt;`));
    }
  }
});
test('campaign rendering protects imported recipient names while preserving design markup',async()=>{
  const html=await renderCampaign({template_json:JSON.stringify({...template,email_template:5,button_url:bookingUrl})},'campaign@fixture.test',injected);
  assert(html.includes(encoded));
  assert(html.includes('<strong>Preserved formatting</strong>'));
  assert(!html.includes('<img src=x'));
  assert(!html.includes('campaign@fixture.test'));
});
