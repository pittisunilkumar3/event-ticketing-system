const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const XLSX=require('xlsx');

async function run({request,a,b,admin,base}) {
  let campaignId,pdfId,imageUrl;
  async function upload(route,field,bytes,name,type) {
    const body=new FormData();
    body.append(field,new Blob([bytes],{type}),name);
    const response=await fetch(base+a.path+route,{method:'POST',headers:admin,body});
    const json=await response.json();
    assert.equal(response.status,200,JSON.stringify(json));
    return json;
  }
  try {
    campaignId=(await request(a.path+'/admin/bulk-emails',{method:'POST',headers:admin,status:201,body:{subject:'Isolated import fixture',template:{title:'Fixture',body:'<p>Hello {{name}}</p>',email_template:5}}})).data.id;
    const workbook=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook,XLSX.utils.aoa_to_sheet([['Name','Email'],['Workbook Recipient','workbook@fixture.test']]),'Recipients');
    await upload('/admin/bulk-emails/'+campaignId+'/file','file',XLSX.write(workbook,{type:'buffer',bookType:'xlsx'}),'recipients.xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    await upload('/admin/bulk-emails/'+campaignId+'/file','file','CSV Recipient,csv@fixture.test\n','recipients.csv','text/csv');
    const detail=(await request(a.path+'/admin/bulk-emails/'+campaignId,{headers:admin})).data;
    assert.deepEqual(detail.recipients.map(({name,email})=>({name,email})),[{name:'Workbook Recipient',email:'workbook@fixture.test'},{name:'CSV Recipient',email:'csv@fixture.test'}]);

    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1cAAAAASUVORK5CYII=','base64');
    imageUrl=(await upload('/admin/email-templates/upload','image',png,'fixture.png','image/png')).url;
    assert(imageUrl.startsWith('/uploads/'+a.org.slug+'/'));
    const image=await fetch(base+imageUrl);
    assert.equal(image.status,200);
    assert.deepEqual(Buffer.from(await image.arrayBuffer()),png);

    const pdf=Buffer.from('%PDF-1.4\n% isolated private upload fixture\n%%EOF\n');
    pdfId=(await upload('/admin/studio/email-attachment','file',pdf,'fixture.pdf','application/pdf')).data.attachment.id;
    assert.match(pdfId,/^[a-f0-9]{32}$/);
    const attachmentPath='/admin/studio/email-attachments/'+pdfId;
    const download=await fetch(base+a.path+attachmentPath,{headers:admin});
    assert.equal(download.status,200);
    assert.equal(download.headers.get('x-content-type-options'),'nosniff');
    assert.deepEqual(Buffer.from(await download.arrayBuffer()),pdf);
    await request(a.path+attachmentPath,{status:401});
    await request(b.path+attachmentPath,{headers:{Authorization:'Bearer '+b.token},status:400});

    const malformed=await fetch(base+a.path+'/orders',{method:'POST',headers:{'Content-Type':'multipart/form-data; boundary=unfinished-fixture'},body:'--unfinished-fixture\r\nContent-Disposition: form-data; name="booking"\r\n\r\n{}'});
    assert.equal(malformed.status,400);
    assert.equal((await malformed.json()).success,false);
    await request(a.path+'/events/fixture-a');
    return ['updated upload parsers preserve CSV/XLSX recipients, organizer image uploads and private PDFs; malformed multipart is rejected without disrupting the API'];
  } finally {
    if(campaignId) await request(a.path+'/admin/bulk-emails/'+campaignId,{method:'DELETE',headers:admin});
    if(imageUrl) await request(a.path+'/admin/email-templates/upload',{method:'DELETE',headers:admin,body:{url:imageUrl}});
    if(pdfId) for(const extension of ['.pdf','.json']) await fs.unlink(path.join(process.env.EMAIL_ATTACHMENT_DIR||path.join(__dirname,'..','private','email-attachments'),String(a.org.id),pdfId+extension));
  }
}
module.exports={run};
