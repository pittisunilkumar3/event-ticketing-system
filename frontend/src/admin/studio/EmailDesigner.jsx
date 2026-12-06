import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import PdfPreview from './PdfPreview';
import EmailAttachmentPreview from './EmailAttachmentPreview';
import {requestEmailPreview,previewFormat} from './emailPreview';
import { Link } from 'react-router-dom';
import api from '../../api/client';
import { useSiteSettings } from '../../settings/SiteSettingsContext';
import { socialNetworks, templateSocialMode } from '../../utils/social';
import { Field, Toggle, ImageField, RichEditor, Notice, Icon, errorText, useUnsaved } from './StudioUI';

const fieldLabel=key=>({ticket:'Ticket + QR code',ticket_qr:'QR code',ticket_pdf:'Ticket PDF attachment',attachments:'Attached PDF names',registration_fields:'All registration answers',attendee_name:'Attendee full name',attendee_email:'Attendee email',attendee_phone:'Attendee phone'}[key]||key.replaceAll('_',' ').replace(/^./,c=>c.toUpperCase()));
const formats=['Logo · message · banner · button','Logo · message · button','Message · button · highlighted section','Icon · booking code · button','Icon · message · link','Icon · message · button','Logo · message · banner (no button)','Banner first · logo · message','Banner · message · highlighted section · button','Icon · banner · booking code · extra message','Centered icon · message · button'];
export default function EmailDesigner({data,onUpdate}) {
  const site=useSiteSettings();
  const [selected,setSelected]=useState(data.emailTemplates[0]);
  const [saved,setSaved]=useState(JSON.stringify(selected));
  const [category,setCategory]=useState('automated');
  const [ticketTypeId,setTicketTypeId]=useState(''),[registrationFields,setRegistrationFields]=useState([]),[fieldsError,setFieldsError]=useState('');
  const [preview,setPreview]=useState(null);
  const [previewError,setPreviewError]=useState('');
  const [previewBusy,setPreviewBusy]=useState(false);
  const [message,setMessage]=useState(null);
  const [saving,setSaving]=useState(false);
  const [testOpen,setTestOpen]=useState(false);
  const [recipient,setRecipient]=useState('');
  const [sending,setSending]=useState(false);
  const [uploading,setUploading]=useState(false),[pdfPreview,setPdfPreview]=useState(null),[pdfBusy,setPdfBusy]=useState(false);
  useEffect(()=>()=>{if(pdfPreview)URL.revokeObjectURL(pdfPreview.url);},[pdfPreview]);
  const editorRef=useRef(null);
  const customTemplate=!selected.event_key;
  const allowTicket=customTemplate||selected.event_key==='booking_confirmed';
  const config=selected.config;
  const previewContext=String(selected.id||'new')+':'+ticketTypeId;
  const previousContext=useRef(null);
  // Layout is selected locally; every other draft value refreshes server rendering.
  const previewInput=JSON.stringify({...config,format:8});
  const currentPreview=preview?.context===previewContext?preview:null;
  const hasTicketPdf=config.attach_ticket_pdf===true||/{{\s*ticket_pdf\s*}}/.test(JSON.stringify(config));
  const attachmentFiles=(config.attachments||[]).map(file=>preview?.file_attachments?.find(item=>item.id===file.id)||file);
  const allowChange=useUnsaved(JSON.stringify(selected)!==saved);
  const update=(key,value)=>setSelected(s=>({...s,config:{...s.config,[key]:value}}));
  function insertField(key){const token='{{'+key+'}}';if(editorRef.current)editorRef.current.insertText(token);else update('body',(config.body||'')+'<p>'+token+'</p>');}
  async function uploadPdf(e){const file=e.target.files[0];e.target.value='';if(!file)return;setUploading(true);setMessage(null);try{const form=new FormData();form.append('file',file);const {data:r}=await api.post('/admin/studio/email-attachment',form,{headers:{'Content-Type':'multipart/form-data'}});setSelected(s=>({...s,config:{...s.config,attachments:[...(s.config.attachments||[]),r.data.attachment]}}));}catch(err){setMessage({text:errorText(err)});}finally{setUploading(false);}}
  async function previewPdf(file){setPdfBusy(true);try{const response=file?await api.get('/admin/studio/email-attachments/'+file.id,{responseType:'blob'}):await api.post('/admin/studio/email-ticket-preview',{config,ticket_type_id:ticketTypeId||undefined},{responseType:'blob'});setPdfPreview({name:file?.name||'Ticket PDF preview',url:URL.createObjectURL(response.data)});}catch{setMessage({text:'Unable to preview this PDF. Please try again.'});}finally{setPdfBusy(false);}}
  function select(template){if(!allowChange())return;setSelected(structuredClone(template));setSaved(JSON.stringify(template));setMessage(null);}
  const newEmailConfig=()=>({...data.defaults.email,...(data.emailTemplates.find(t=>t.event_key==='booking_confirmed')?.config.show_logo===false?{show_logo:false}:{})});
  function newTemplate(){if(!allowChange())return;const t={kind:'email',name:'My custom email',active:true,config:newEmailConfig()};setSelected(t);setSaved(JSON.stringify(t));setCategory('custom');setMessage(null);}
  function changeCategory(value){if(!allowChange())return;setCategory(value);const t=data.emailTemplates.find(t=>value==='automated'?t.event_key:!t.event_key);if(t){setSelected(structuredClone(t));setSaved(JSON.stringify(t));}else{const draft={kind:'email',name:'My custom email',active:true,config:newEmailConfig()};setSelected(draft);setSaved(JSON.stringify(draft));}setMessage(null);}
  useEffect(()=>{const controller=new AbortController();setRegistrationFields([]);setFieldsError('');if(ticketTypeId)api.get('/admin/studio/email-fields/'+ticketTypeId,{signal:controller.signal}).then(r=>setRegistrationFields(r.data.data.fields)).catch(e=>{if(!controller.signal.aborted)setFieldsError(errorText(e));});return()=>controller.abort();},[ticketTypeId]);
  useEffect(()=>{
    const delay=previousContext.current===previewContext?150:0;
    previousContext.current=previewContext;
    setPreviewBusy(true);setPreviewError('');
    return requestEmailPreview(api,JSON.parse(previewInput),ticketTypeId,{
      success:value=>setPreview({...value,context:previewContext}),
      error:err=>setPreviewError(errorText(err)),
      settled:()=>setPreviewBusy(false),
    },delay);
  },[previewInput,previewContext,ticketTypeId]);
  async function save(e){e.preventDefault();setSaving(true);setMessage(null);try{const {data:r}=await api[selected.id?'put':'post'](`/admin/studio/templates${selected.id?'/'+selected.id:''}`,selected);setSelected(r.data.template);setSaved(JSON.stringify(r.data.template));onUpdate(r.data.template);setMessage({type:'success',text:'Email template saved.'});}catch(err){setMessage({text:errorText(err)});}finally{setSaving(false);}}
  async function sendTest(e){e.preventDefault();setSending(true);setMessage(null);try{const {data:r}=await api.post('/admin/studio/email-test',{recipient,config,ticket_type_id:ticketTypeId||undefined,template_id:selected.id||undefined});setTestOpen(false);setMessage({type:'success',text:r.message});}catch(err){setMessage({text:errorText(err)});}finally{setSending(false);}}
  return <><div className="studio-heading"><div><span className="studio-eyebrow">DESIGN STUDIO / EMAILS</span><h1>A better first impression.</h1><p>Payment receipts, ticket emails, cancellations and refunds, sent with your organization’s own SMTP.</p></div><button className="studio-button secondary" onClick={newTemplate}><Icon name="plus"/>Create template</button></div><Notice message={message}/>
    <p className="studio-preview-footnote"><Link to="/admin/mail-settings">Organization SMTP settings →</Link> · <Link to="/admin/email-library">Previously saved email library →</Link></p><div className="studio-panel studio-email-panel"><div className="studio-panel-title"><div><Icon name="mail"/><h2>Email templates</h2></div><select aria-label="Template category" value={category} onChange={e=>changeCategory(e.target.value)}><option value="automated">Booking notifications</option><option value="custom">My custom templates</option></select></div>
    <div className="studio-tabs">{data.emailTemplates.filter(t=>category==='automated'?t.event_key:!t.event_key).map(t=><button key={t.id} className={selected.id===t.id?'active':''} onClick={()=>select(t)}><span className={t.active?'studio-live-dot':'studio-muted-dot'}/>{t.name}</button>)}{!selected.id && <span className="studio-new-tab">New template</span>}</div>
    <div className="studio-email-status"><Toggle label={selected.event_key==='payment_successful'?'Send after payment is confirmed':selected.event_key==='booking_confirmed'?'Send the default ticket email':selected.event_key?'Send this email when the booking status changes':'Keep this custom template active'} hint={selected.event_key==='payment_successful'?'One receipt goes to the buyer after verified payment. Each pass’s ticket email is sent separately.':selected.event_key==='booking_confirmed'?'Used for passes with no custom email template selected. A selected custom template replaces this email.':selected.event_key?'Automatic delivery also requires enabled SMTP settings.':'Assign this template in an event’s ticket editor to send it after successful booking.'} checked={selected.active} onChange={v=>setSelected({...selected,active:v})}/></div>
    <div className="studio-email-workspace"><section className="studio-email-preview"><div className="studio-browser-bar"><i/><i/><i/><span>{previewBusy?'Updating preview…':'Live preview'}</span><b>Format {config.format}</b></div><div className="studio-preview-subject"><small>SUBJECT</small><strong>{currentPreview?.subject || 'Your email preview'}</strong></div><EmailAttachmentPreview ticketPdf={hasTicketPdf} allowTicket={allowTicket} files={attachmentFiles} busy={pdfBusy} onPreview={previewPdf}/>{previewError && <div className="studio-preview-warning">{previewError} Preview shows the last valid version.</div>}<iframe title="Email preview" sandbox="" srcDoc={previewFormat(currentPreview,config.format) || '<p style="font-family:sans-serif;padding:24px;color:#667085">Preparing your preview…</p>'}/><p className="studio-preview-footnote">Sample booking data · Only published policy links appear</p></section>
    <form className="studio-email-editor" onSubmit={save}><div className="studio-token-box"><strong>{allowTicket?'Insert a field or ticket':'Insert a field'}</strong><p>Click a button to insert it into the message. The live preview fills it with sample details.</p><div>{data.placeholders.filter(key=>allowTicket||!['ticket','ticket_qr','ticket_pdf'].includes(key)).map(key=><button type="button" key={key} title={`{{${key}}}`} onClick={()=>insertField(key)}>{fieldLabel(key)}</button>)}</div></div>
    <div className="studio-token-box"><Field label="Choose pass for fields & preview"><select aria-label="Choose pass for fields & preview" value={ticketTypeId} onChange={e=>setTicketTypeId(e.target.value)}><option value="">Choose a pass for field placeholders…</option>{(data.emailTicketTypes||[]).map(t=><option key={t.id} value={t.id}>{t.event_title} · {t.name}</option>)}</select></Field>{fieldsError&&<p role="alert">{fieldsError}</p>}<div>{registrationFields.map(f=><button type="button" key={f.key} title={'{{'+f.key+'}}'} onClick={()=>insertField(f.key)}>{f.label}</button>)}</div>{!ticketTypeId?<p>Select a pass to see its registration fields.</p>:!registrationFields.length&&!fieldsError?<p>This pass has no registration questions configured.</p>:null}<p>Sample answers are shown in the preview.{customTemplate?' Assign the saved template in the ticket editor.':''}</p></div>
    <section className="studio-token-box" aria-label="Email attachments"><strong>Attachments</strong><p>PDFs are sent with the email. Up to 3 uploaded PDFs, 5 MB each and 10 MB total.</p>
      {allowTicket&&<><label className="studio-attachment-toggle"><input type="checkbox" checked={!!config.attach_ticket_pdf} onChange={e=>update('attach_ticket_pdf',e.target.checked)}/> Attach a personalized ticket PDF</label>
      <p><button type="button" disabled={pdfBusy} onClick={()=>previewPdf()}>Preview ticket PDF</button></p></>}
      <label className="studio-field"><span>{uploading?'Uploading PDF…':'Upload PDF attachment'}</span><input type="file" accept="application/pdf,.pdf" disabled={uploading||(config.attachments||[]).length>=3} onChange={uploadPdf}/></label>
      {(config.attachments||[]).map(file=>{const info=preview?.file_attachments?.find(f=>f.id===file.id)||file;return <div key={file.id} className="studio-attachment-row"><span>{info.name||'PDF attachment'}</span><button type="button" disabled={pdfBusy} onClick={()=>previewPdf(info)}>Preview PDF</button><button type="button" onClick={()=>update('attachments',config.attachments.filter(f=>f.id!==file.id))}>Remove</button></div>;})}
    </section>
    <Field label="Template name" value={selected.name} maxLength={120} required onChange={e=>setSelected({...selected,name:e.target.value})}/>
    <Field label="Email format"><select value={config.format} onChange={e=>update('format',Number(e.target.value))}>{formats.map((name,i)=><option key={name} value={i+1}>Format {i+1} — {name}</option>)}</select></Field>
    <div className="studio-section-label">Brand & imagery</div><div className="studio-three-col">{[['logo','Logo'],['icon','Icon'],['banner_image','Banner']].map(([key,label])=><ImageField key={key} label={label} value={key==='logo'?(config.show_logo===false?'':config.logo||data.brand.logo):config[key]} onChange={v=>key==='logo'?setSelected(s=>({...s,config:{...s.config,logo:v,show_logo:!!v}})):update(key,v)}/>)}</div>
    <Field label="Accent color"><div className="studio-color"><input type="color" value={config.accent} onChange={e=>update('accent',e.target.value)}/><code>{config.accent}</code></div></Field>
    <div className="studio-section-label">The message</div><Field label="Subject line" value={config.subject} maxLength={255} required onChange={e=>update('subject',e.target.value)}/><Field label="Main title" value={config.title} maxLength={255} required onChange={e=>update('title',e.target.value)}/><div className="studio-field"><span>Mail body message</span><RichEditor value={config.body} onChange={v=>update('body',v)} editorRef={editorRef}/></div>
    {[3,9,10].includes(config.format) && <div className="studio-field"><span>Additional message</span><RichEditor label="Additional message" value={config.body_2} onChange={v=>update('body_2',v)}/></div>}
    {config.format!==7 && <><div className="studio-section-label">Button & destination</div><div className="studio-two-col"><Field label="Button label" value={config.button_name} onChange={e=>update('button_name',e.target.value)}/><Field label="Button URL" value={config.button_url} hint="Use {{booking_url}}, {{submission_url}} or {{guidelines_url}}." onChange={e=>update('button_url',e.target.value)}/></div></>}
    <div className="studio-section-label">Footer & links</div><Field label="Footer message"><textarea rows={2} value={config.footer_text} onChange={e=>update('footer_text',e.target.value)}/></Field><Field label="Copyright text" value={config.copyright_text} onChange={e=>update('copyright_text',e.target.value)}/>
    <div className="studio-check-grid">{data.pages.map(page=><label key={page.slug}><input type="checkbox" checked={config.page_links.includes(page.slug)} onChange={e=>update('page_links',e.target.checked?[...config.page_links,page.slug]:config.page_links.filter(s=>s!==page.slug))}/><span>{page.title}<small>{page.published?'Published':'Draft — hidden in emails'}</small></span></label>)}</div>{site.is_organizer?<Link className="studio-text-link" to="/admin/policies">Manage policy pages →</Link>:<p className="studio-social-help">Platform policy pages are managed by the superadmin.</p>}
    <section className="studio-socials" aria-label="Social media links"><h3>Social media links</h3><Field label="Social links for this email"><select value={templateSocialMode(config)} onChange={e=>update('social_mode',e.target.value)}><option value="brand">Use saved brand links</option><option value="custom">Customize for this template</option><option value="hidden">Hide social links</option></select></Field>
      {templateSocialMode(config)==='custom' ? socialNetworks.map(({key,name,example})=><Field key={key} label={name} type="url" maxLength={2048} placeholder={example} value={config.social_links?.[key] || ''} onChange={e=>update('social_links',{...config.social_links,[key]:e.target.value})}/>) : <p className="studio-social-help">{templateSocialMode(config)==='brand'?'Uses your saved website social links. Empty profiles are hidden.':'No social links will appear in this email.'}</p>}
      {site.is_organizer?<Link className="studio-text-link" to="/admin/mail-settings">Manage brand social links →</Link>:<p className="studio-social-help">Platform social links are managed by the superadmin.</p>}
    </section>
    <div className="studio-save-bar"><button type="button" className="studio-button secondary" onClick={()=>{setSelected(JSON.parse(saved));setMessage(null);}}>Reset changes</button><button type="button" className="studio-button secondary" disabled={uploading} onClick={()=>setTestOpen(true)}>Send test</button><button className="studio-button primary" disabled={saving||uploading}>{saving?'Saving…':'Save template'}<Icon name="check" size={16}/></button></div>
    </form></div></div>
    {pdfPreview&&createPortal(<div className="studio-modal-backdrop"><section className="studio-pdf-modal" role="dialog" aria-modal="true" aria-label={pdfPreview.name}><header><strong>{pdfPreview.name}</strong><button type="button" onClick={()=>setPdfPreview(null)}>Close preview</button></header><PdfPreview url={pdfPreview.url}/><a href={pdfPreview.url} download={pdfPreview.name.endsWith('.pdf')?pdfPreview.name:'ticket-preview.pdf'}>Download PDF</a></section></div>,document.body)}
    {testOpen && <div className="studio-modal-backdrop"><form role="dialog" aria-modal="true" aria-labelledby="test-email-title" className="studio-modal" onSubmit={sendTest}><h2 id="test-email-title">Send a test email</h2><p>This sends the current preview, including unsaved edits, using your saved SMTP settings.</p><Notice message={message}/><Field label="Recipient email" type="email" required value={recipient} onChange={e=>setRecipient(e.target.value)} placeholder="you@example.com"/><div className="studio-save-bar"><button type="button" className="studio-button secondary" disabled={sending} onClick={()=>setTestOpen(false)}>Cancel</button><button className="studio-button primary" disabled={sending}>{sending?'Sending…':'Send test email'}</button></div></form></div>}
  </>;
}
