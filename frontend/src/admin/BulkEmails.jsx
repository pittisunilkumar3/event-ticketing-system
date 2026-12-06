import { useEffect, useMemo, useState } from 'react';
import api from '../api/client';
import CkEditor from './CkEditor';
import Icon from '../components/Icon';
import './coupons.css';
import { TEMPLATE_FORMATS, CAMPAIGN_PLACEHOLDERS, DEFAULT_FOOTER, generatePreviewHTML, ImageUploadBox } from './emailTemplateShared';

const message = e => e.response?.data?.message || 'Something went wrong. Please try again.';

const BLANK_FD = {
  title: '', body: '', body_2: '', button_name: '', button_url: '',
  footer_text: '', copyright_text: '', icon: '', logo: '', banner_image: '',
  email_template: '5', privacy: false, refund: false, cancelation: false,
  contact: false, facebook: false, instagram: false, twitter: false,
  linkedin: false, pinterest: false, status: true,
};

function hydrate(tpl) {
  return {
    title: tpl.title || '', body: tpl.body || '', body_2: tpl.body_2 || '',
    button_name: tpl.button_name || '', button_url: tpl.button_url || '',
    footer_text: tpl.footer_text || '', copyright_text: tpl.copyright_text || '',
    icon: tpl.icon || '', logo: tpl.logo || '', banner_image: tpl.banner_image || '',
    email_template: tpl.email_template || '5',
    privacy: !!tpl.privacy, refund: !!tpl.refund, cancelation: !!tpl.cancelation,
    contact: !!tpl.contact, facebook: !!tpl.facebook, instagram: !!tpl.instagram,
    twitter: !!tpl.twitter, linkedin: !!tpl.linkedin, pinterest: !!tpl.pinterest,
    status: !!tpl.status,
  };
}

const serializeFd = fd => ({
  ...fd,
  privacy: fd.privacy ? 1 : 0, refund: fd.refund ? 1 : 0,
  cancelation: fd.cancelation ? 1 : 0, contact: fd.contact ? 1 : 0,
  facebook: fd.facebook ? 1 : 0, instagram: fd.instagram ? 1 : 0,
  twitter: fd.twitter ? 1 : 0, linkedin: fd.linkedin ? 1 : 0,
  pinterest: fd.pinterest ? 1 : 0, status: fd.status ? 1 : 0,
});

// ═══════════════════════════════════════════════════════════════
// DESIGNER — the exact EmailTemplates two-column editor:
// LEFT 440px live preview (browser chrome) + RIGHT editor column.
// `children` renders the per-view action row at the bottom.
// ═══════════════════════════════════════════════════════════════
function Designer({ fd, u, previewKey, footerData, uploadUrl, ckLabel, onCkBusy, children }) {
  const previewHtml = useMemo(() => generatePreviewHTML(fd, footerData), [fd, previewKey, footerData]);
  const [copied, setCopied] = useState('');
  const copy = p => { navigator.clipboard.writeText('{{' + p + '}}'); setCopied(p); setTimeout(() => setCopied(''), 1200); };

  const inp = { width: '100%', padding: '10px 14px', border: '1px solid #e8ecf0', borderRadius: 8, fontSize: 14, color: '#1e283a', outline: 'none', background: '#fff' };
  const lbl = { display: 'block', fontSize: 13, fontWeight: 600, color: '#494e6b', marginBottom: 6 };

  return (
    <div style={{ display: 'flex', minHeight: 600 }}>
      {/* LEFT — Live Preview */}
      <div style={{ width: 440, minWidth: 400, flexShrink: 0, background: '#e9ecef', display: 'flex', flexDirection: 'column', borderRight: '1px solid #dde1e6' }}>
        {/* Browser chrome */}
        <div style={{ padding: '8px 16px', background: '#f8f9fa', borderBottom: '1px solid #dde1e6', display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#ff5f57' }}></span>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#ffbd2e' }}></span>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#28ca42' }}></span>
          <span style={{ fontSize: 11, fontWeight: 600, color: '#9ca3af', marginLeft: 8, flex: 1 }}>Live Preview</span>
          <span style={{ fontSize: 10, fontWeight: 600, color: '#b0b8c4', background: '#fff', padding: '2px 8px', borderRadius: 4, border: '1px solid #dde1e6' }}>Format {fd.email_template || 5}</span>
        </div>
        {/* iframe */}
        <div style={{ flex: 1 }}>
          <iframe key={previewKey} srcDoc={previewHtml} sandbox="" style={{ width: '100%', height: '100%', minHeight: 560, border: 'none', display: 'block' }} title="Email Preview" />
        </div>
      </div>

      {/* RIGHT — Editor */}
      <div style={{ flex: 1, minWidth: 0, padding: 24, overflowY: 'auto', maxHeight: 750 }}>
        <form onSubmit={e => e.preventDefault()}>

          {/* ── Placeholders ── */}
          <div style={{ padding: '10px 14px', background: '#fff8e1', borderRadius: 8, marginBottom: 20, border: '1px solid #ffe082' }}>
            <p style={{ fontSize: 12, color: '#e65100', marginBottom: 6, fontWeight: 700 }}>📋 Available Placeholders {copied && <span style={{ fontWeight: 400 }}>— copied {`{{${copied}}}`}</span>}</p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {CAMPAIGN_PLACEHOLDERS.map(p => (
                <code key={p} style={{ padding: '2px 8px', background: '#fff', borderRadius: 4, fontSize: 11, color: '#e65100', cursor: 'pointer', border: '1px solid #ffe082', fontWeight: 600 }}
                  onClick={() => copy(p)}>
                  {'{{'}{p}{'}}'}
                </code>
              ))}
            </div>
          </div>

          {/* ── Email Format ── */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <span style={{ fontSize: 14 }}>🎨</span>
            <h5 style={{ fontSize: 14, fontWeight: 700, color: '#1e283a', margin: 0 }}>Email Format</h5>
          </div>
          <select value={fd.email_template} onChange={e => u('email_template', e.target.value)} style={{ ...inp, marginBottom: 24 }}>
            {TEMPLATE_FORMATS.map(f => <option key={f.id} value={f.id}>{f.name} - {f.desc}</option>)}
          </select>

          {/* ── Images ── */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <span style={{ fontSize: 14 }}>🖼️</span>
            <h5 style={{ fontSize: 14, fontWeight: 700, color: '#1e283a', margin: 0 }}>Images</h5>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10, marginBottom: 24 }}>
            <div>
              <label style={{ ...lbl, fontSize: 12 }}>Logo</label>
              <ImageUploadBox label="Logo" value={fd.logo} onChange={url => u('logo', url)} uploadUrl={uploadUrl} />
            </div>
            <div>
              <label style={{ ...lbl, fontSize: 12 }}>Icon</label>
              <ImageUploadBox label="Icon" value={fd.icon} onChange={url => u('icon', url)} uploadUrl={uploadUrl} />
            </div>
            <div>
              <label style={{ ...lbl, fontSize: 12 }}>Banner (Top)</label>
              <ImageUploadBox label="Banner" value={fd.banner_image} onChange={url => u('banner_image', url)} uploadUrl={uploadUrl} isBanner />
            </div>
          </div>

          {/* ── Header Content ── */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <span style={{ fontSize: 14 }}>👆</span>
            <h5 style={{ fontSize: 14, fontWeight: 700, color: '#1e283a', margin: 0 }}>Header Content</h5>
          </div>
          <div style={{ background: '#f8f9fc', borderRadius: 10, padding: 16, marginBottom: 20 }}>
            <div style={{ marginBottom: 14 }}>
              <label style={lbl}>Main Title<span style={{ color: '#ff6b6b' }}>*</span></label>
              <input type="text" placeholder="Main Title or Subject of the Mail" value={fd.title} onChange={e => u('title', e.target.value)} style={inp} />
            </div>
            <div>
              <label style={lbl}>Mail Body Message<span style={{ color: '#ff6b6b' }}>*</span></label>
              <CkEditor data={fd.body} onChange={data => u('body', data)} label={ckLabel} onBusy={onCkBusy} />
            </div>
            {parseInt(fd.email_template) === 10 && (
              <div style={{ marginTop: 14 }}>
                <label style={lbl}>Body 2<span style={{ color: '#9ca3af', fontWeight: 400, fontSize: 11 }}> (Additional content for credentials format)</span></label>
                <textarea value={fd.body_2} onChange={e => u('body_2', e.target.value)} rows={3} style={{ ...inp, resize: 'vertical', fontFamily: 'monospace' }} placeholder="Additional message after credentials..." />
              </div>
            )}
          </div>

          {/* ── Button & Link ── */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <span style={{ fontSize: 14 }}>🔗</span>
            <h5 style={{ fontSize: 14, fontWeight: 700, color: '#1e283a', margin: 0 }}>Button &amp; Link</h5>
          </div>
          <div style={{ background: '#f8f9fc', borderRadius: 10, padding: 16, marginBottom: 20 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div><label style={lbl}>Button Name</label><input type="text" placeholder="View Details" value={fd.button_name} onChange={e => u('button_name', e.target.value)} style={inp} /></div>
              <div><label style={lbl}>Button URL</label><input type="text" placeholder="https://..." value={fd.button_url} onChange={e => u('button_url', e.target.value)} style={inp} /></div>
            </div>
          </div>

          {/* ── Footer Content ── */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <span style={{ fontSize: 14 }}>👇</span>
            <h5 style={{ fontSize: 14, fontWeight: 700, color: '#1e283a', margin: 0 }}>Footer Content</h5>
            </div>
            <div style={{ background: '#f8f9fc', borderRadius: 10, padding: 16, marginBottom: 20 }}>
              <div style={{ marginBottom: 12 }}>
                <label style={lbl}>Section Text</label>
                <input type="text" placeholder="Please contact us for any queries..." value={fd.footer_text} onChange={e => u('footer_text', e.target.value)} style={inp} />
              </div>
            <div style={{ marginBottom: 12 }}>
              <label style={lbl}>Copyright Content</label>
              <input type="text" placeholder="© 2026 TicketFlow..." value={fd.copyright_text} onChange={e => u('copyright_text', e.target.value)} style={inp} />
            </div>
            <div style={{ marginBottom: 12 }}>
              <label style={{ ...lbl, marginBottom: 8 }}>Page Links</label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {[{ k: 'privacy', l: 'Privacy Policy' }, { k: 'refund', l: 'Refund Policy' }, { k: 'cancelation', l: 'Cancellation Policy' }, { k: 'contact', l: 'Contact Us' }].map(i => (
                  <label key={i.k} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', background: '#fff', borderRadius: 8, border: fd[i.k] ? '1px solid #d0e3f7' : '1px solid #eee', cursor: 'pointer', fontSize: 13, color: '#494e6b', fontWeight: 600 }}>
                    <input type="checkbox" checked={!!fd[i.k]} onChange={e => u(i.k, e.target.checked)} style={{ width: 16, height: 16, accentColor: '#7c3aed' }} />
                    {i.l}
                  </label>
                ))}
              </div>
            </div>
            <div>
              <label style={{ ...lbl, marginBottom: 8 }}>Social Media Links</label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {[{ k: 'facebook', l: 'Facebook', c: '#1877f2' }, { k: 'instagram', l: 'Instagram', c: '#e4405f' }, { k: 'twitter', l: 'Twitter', c: '#000' }, { k: 'linkedin', l: 'LinkedIn', c: '#0a66c2' }, { k: 'pinterest', l: 'Pinterest', c: '#e60023' }].map(i => (
                  <label key={i.k} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', background: '#fff', borderRadius: 8, border: fd[i.k] ? '1px solid #d0e3f7' : '1px solid #eee', cursor: 'pointer', fontSize: 13, color: '#494e6b', fontWeight: 600 }}>
                    <input type="checkbox" checked={!!fd[i.k]} onChange={e => u(i.k, e.target.checked)} style={{ width: 16, height: 16, accentColor: i.c }} />
                    <span style={{ color: i.c }}>{i.l}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>

          {/* ── Action row (per view) ── */}
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap', paddingTop: 16, borderTop: '1px solid #f0f2f5' }}>
            {children}
          </div>
        </form>
      </div>
    </div>
  );
}

export default function BulkEmails() {
  const [view, setView] = useState('list');
  const [campaigns, setCampaigns] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // ── Designer state (compose + template editor) ──
  const [fd, setFd] = useState({ ...BLANK_FD });
  const [previewKey, setPreviewKey] = useState(0);
  const [footerData, setFooterData] = useState(DEFAULT_FOOTER);
  const [subject, setSubject] = useState('');
  const [creating, setCreating] = useState(false);
  const [testBusy, setTestBusy] = useState(false);
  const [loadTplId, setLoadTplId] = useState('');

  // ── Campaign templates library ──
  const [templates, setTemplates] = useState(null);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editingSnapshot, setEditingSnapshot] = useState(null);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [testEmailModal, setTestEmailModal] = useState({ open: false, email: '' });

  // ── Campaign detail ──
  const [detail, setDetail] = useState(null);
  const [paste, setPaste] = useState('');
  const [fileMsg, setFileMsg] = useState('');
  const [fileBusy, setFileBusy] = useState(false);
  const [sendCount, setSendCount] = useState(50);
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState('');
  const [pageFilter, setPageFilter] = useState('all');

  const u = (field, value) => { setFd(p => ({ ...p, [field]: value })); setPreviewKey(k => k + 1); };

  async function loadList() {
    setError('');
    try { const { data } = await api.get('/admin/bulk-emails'); setCampaigns(data.data.campaigns); } catch (e) { setError(message(e)); }
  }
  useEffect(() => {
    if (view === 'list' && !campaigns) loadList();
  }, [view, campaigns]);

  async function loadTemplates() {
    setTemplatesLoading(true);
    try { const { data } = await api.get('/admin/bulk-emails/templates'); setTemplates(data.data || []); }
    catch (e) { setError(message(e)); }
    finally { setTemplatesLoading(false); }
  }
  useEffect(() => {
    if (view === 'templates' || (view === 'new' && !templates)) loadTemplates();
  }, [view]);

  // Footer data (social links + CMS pages + site URL) for the live preview.
  useEffect(() => {
    if (view !== 'new' && view !== 'template-edit') return;
    api.get('/admin/bulk-emails/templates/footer-data')
      .then(({ data: res }) => { if (res.success && res.data) setFooterData(res.data); })
      .catch(() => {});
  }, [view]);

  function startCompose() {
    setError(''); setNotice('');
    setSubject(''); setFd({ ...BLANK_FD }); setPreviewKey(k => k + 1); setLoadTplId('');
    setView('new');
  }

  function openTemplateEdit(tpl) {
    setError(''); setNotice('');
    setEditingId(tpl.id); setEditingSnapshot(tpl); setFd(hydrate(tpl)); setPreviewKey(k => k + 1);
    setView('template-edit');
  }

  function newTemplate() {
    setError(''); setNotice('');
    setEditingId(null); setEditingSnapshot(null); setFd({ ...BLANK_FD }); setPreviewKey(k => k + 1);
    setView('template-edit');
  }

  function loadTemplateChange(id) {
    setLoadTplId(id);
    if (id === '') { setFd({ ...BLANK_FD }); setPreviewKey(k => k + 1); return; }
    const tpl = (templates || []).find(t => String(t.id) === String(id));
    if (tpl) { setFd(hydrate(tpl)); setPreviewKey(k => k + 1); }
  }

  function designValid() {
    if (!String(fd.title || '').trim()) { setError('Enter the main title of the email design.'); return false; }
    if (!String(fd.body || '').replace(/<[^>]*>/g, '').trim()) { setError('Write the email message.'); return false; }
    return true;
  }

  async function saveTemplate(e) {
    e?.preventDefault();
    if (savingTemplate) return;
    setError(''); setNotice('');
    if (!designValid()) return;
    setSavingTemplate(true);
    try {
      const payload = serializeFd(fd);
      if (editingId) {
        const { data: res } = await api.put('/admin/bulk-emails/templates/' + editingId, payload);
        if (!res.success) throw { response: { data: res } };
        setEditingSnapshot(res.data);
        setNotice('✅ Campaign template saved!');
      } else {
        const { data: res } = await api.post('/admin/bulk-emails/templates', payload);
        if (!res.success) throw { response: { data: res } };
        setEditingId(res.data.id); setEditingSnapshot(res.data.template);
        setNotice(`✅ Campaign template saved (#${res.data.id}).`);
      }
      setTemplates(null);
    } catch (e2) { setError(message(e2)); } finally { setSavingTemplate(false); }
  }

  async function toggleTemplate(t) {
    setError('');
    try {
      const { data: res } = await api.patch('/admin/bulk-emails/templates/' + t.id + '/toggle', { status: t.status ? 0 : 1 });
      if (res.success) setTemplates(list => (list || []).map(x => x.id === t.id ? { ...x, status: t.status ? 0 : 1 } : x));
    } catch (e2) { setError(message(e2)); }
  }

  async function deleteTemplate(t) {
    if (!window.confirm(`Delete campaign template "${t.title}"? Campaigns already sent with it keep their design.`)) return;
    setError('');
    try {
      await api.delete('/admin/bulk-emails/templates/' + t.id);
      setTemplates(list => (list || []).filter(x => x.id !== t.id));
      setNotice('Template deleted.');
    } catch (e2) { setError(message(e2)); }
  }

  async function handleTemplateTest() {
    if (!editingId) return;
    if (!testEmailModal.email) { setError('Please enter an email address'); return; }
    setSendingTest(true); setError('');
    try {
      const { data: res } = await api.post('/admin/bulk-emails/templates/send-test',
        { to: testEmailModal.email, templateId: editingId },
        { timeout: 95_000 }
      );
      if (res.success) {
        setNotice(`✅ Test email sent to ${testEmailModal.email}`);
        setTestEmailModal({ open: false, email: '' });
      } else {
        setError(res.message || 'Failed to send test email');
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Network error — is the backend running?');
    } finally { setSendingTest(false); }
  }

  async function sendTest() {
    if (testBusy) return;
    setError(''); setNotice('');
    if (!String(fd.title || '').trim() || !String(fd.body || '').replace(/<[^>]*>/g, '').trim()) { setError('Design the title and message before sending a test.'); return; }
    setTestBusy(true);
    try {
      const { data } = await api.post('/admin/bulk-emails/test', { subject: subject || 'Bulk email test', template: serializeFd(fd) }, { timeout: 95_000 });
      setNotice(`Test email sent to ${data.data.sent_to}. Check your inbox to see exactly how it looks.`);
    } catch (e) { setError(message(e)); } finally { setTestBusy(false); }
  }

  async function saveAsTemplate() {
    setError(''); setNotice('');
    if (!designValid()) return;
    try {
      const { data: res } = await api.post('/admin/bulk-emails/templates', serializeFd(fd));
      setNotice(`✅ Saved as campaign template #${res.data.id}. Reuse it any time from Campaign templates.`);
      setTemplates(null);
    } catch (e) { setError(message(e)); }
  }

  async function createCampaign(e) {
    e.preventDefault(); if (creating) return;
    setError(''); setNotice('');
    if (!subject.trim()) { setError('Enter an email subject.'); return; }
    if (!designValid()) return;
    try {
      const { data } = await api.post('/admin/bulk-emails', { subject, template: serializeFd(fd) });
      await openCampaign(data.data.id);
    } catch (e2) { setError(message(e2)); } finally { setCreating(false); }
  }

  async function openCampaign(id, opts = {}) {
    setError('');
    const st = opts.status ?? 'all';
    try {
      const { data } = await api.get('/admin/bulk-emails/' + id + pageQuery(1, st));
      setDetail(data.data); setPageFilter(st); setView('detail');
    }
    catch (e) { setError(message(e)); }
  }

  // Re-read the open campaign without losing the current page / status filter.
  function pageQuery(p, st) {
    return `?page=${p}&pageSize=50${st && st !== 'all' ? `&status=${st}` : ''}`;
  }

  async function refreshDetail(st = pageFilter, p) {
    if (!detail?.campaign?.id) return;
    const cur = p ?? detail.pagination?.page ?? 1;
    const { data } = await api.get('/admin/bulk-emails/' + detail.campaign.id + pageQuery(cur, st));
    setDetail(data.data);
  }

  async function goPage(p, st = pageFilter) {
    if (!detail?.campaign?.id) return;
    setError('');
    try {
      const { data } = await api.get('/admin/bulk-emails/' + detail.campaign.id + pageQuery(p, st));
      setDetail(d => ({ ...d, recipients: data.data.recipients, pagination: data.data.pagination, stats: data.data.stats }));
      setPageFilter(st);
    } catch (e) { setError(message(e)); }
  }

  async function retryFromList(c) {
    if (!window.confirm(`Move ${c.failed} failed email(s) in "${c.subject}" back to pending so they can be sent again?`)) return;
    setError(''); setNotice('');
    try {
      const { data } = await api.post('/admin/bulk-emails/' + c.id + '/retry-failed');
      setNotice(`${data.data.requeued} failed email${data.data.requeued===1?'':'s'} requeued. Open the campaign and press Send now to retry them.`);
      setCampaigns(null); loadList();
    } catch (e) { setError(message(e)); }
  }

  async function deleteCampaign(c) {
    if (!window.confirm(`Delete campaign "${c.subject}"? Its ${c.total ?? 0} recipient(s) and stats are removed with it.`)) return;
    setError(''); setNotice('');
    try {
      await api.delete('/admin/bulk-emails/' + c.id);
      setNotice('Campaign deleted.');
      if (detail?.campaign?.id === c.id) { setDetail(null); setView('list'); }
      setCampaigns(null);
      loadList();
    } catch (e) { setError(message(e)); }
  }

  async function addPasted(e) {
    e.preventDefault(); if (!paste.trim()) { setError('Paste at least one email address.'); return; }
    setError('');
    try {
      const { data } = await api.post('/admin/bulk-emails/' + detail.campaign.id + '/recipients', { text: paste });
      setNotice(`Added ${data.data.added} new email${data.data.added===1?'':'s'}${data.data.duplicates?` · ${data.data.duplicates} duplicate${data.data.duplicates===1?'':'s'} skipped`:''}${data.data.invalid?` · ${data.data.invalid} invalid ignored`:''}.`);
      setPaste('');
      await refreshDetail();
    } catch (e) { setError(message(e)); }
  }

  async function uploadFile(e) {
    const file = e.target.files[0]; e.target.value = ''; if (!file) return;
    setFileBusy(true); setFileMsg(''); setError('');
    try {
      const body = new FormData(); body.append('file', file);
      const { data } = await api.post('/admin/bulk-emails/' + detail.campaign.id + '/file', body, { headers: { 'Content-Type': 'multipart/form-data' } });
      setFileMsg(`Found ${data.data.found} email${data.data.found===1?'':'s'} in the file · added ${data.data.added} new${data.data.duplicates?` · ${data.data.duplicates} duplicate${data.data.duplicates===1?'':'s'} skipped`:''}${data.data.invalid?` · ${data.data.invalid} invalid ignored`:''}.`);
      await refreshDetail();
    } catch (e) { setFileMsg(message(e)); } finally { setFileBusy(false); }
  }

  async function sendBatch(limit) {
    if (sending) return;
    setSending(true); setError(''); setProgress('');
    let sent = 0, failed = 0;
    try {
      for (;;) {
        const { data } = await api.post('/admin/bulk-emails/' + detail.campaign.id + '/send', { limit }, { timeout: 600_000 });
        sent += data.data.sent_now; failed += data.data.failed_now;
        setProgress(`Sent ${sent} · failed ${failed} · remaining ${data.data.pending}`);
        setDetail(d => ({ ...d, stats: { total: data.data.total, pending: data.data.pending, sent: data.data.sent, failed: data.data.failed } }));
        if (data.data.aborted) { setError(`Sending stopped by the mail provider: ${data.data.aborted}`); break; }
        if (!data.data.sent_now || data.data.pending === 0) break;
      }
      setNotice(`Batch complete — ${sent} sent, ${failed} failed.`);
      await refreshDetail();
    } catch (e) { setError(message(e)); } finally { setSending(false); }
  }

  async function retryFailed() {
    setError('');
    try {
      const { data } = await api.post('/admin/bulk-emails/' + detail.campaign.id + '/retry-failed');
      setNotice(`${data.data.requeued} failed email${data.data.requeued===1?'':'s'} requeued. Press Send to try them again.`);
      await refreshDetail();
    } catch (e) { setError(message(e)); }
  }

  const designerCard = { background: '#fff', borderRadius: 14, boxShadow: '0 2px 10px rgba(0,0,0,0.04)', border: '1px solid rgba(0,0,0,0.06)', overflow: 'hidden' };
  const msgBanner = (error || notice) && (
    <div style={{ margin: '12px 24px 0', padding: '10px 16px', borderRadius: 8, fontSize: 13, fontWeight: 600, background: error ? '#fff0f0' : '#e8fdf5', color: error ? '#d32f2f' : '#00875a', border: `1px solid ${error ? '#ffcdd2' : '#c0f0d0'}` }}>
      {error || notice}
    </div>
  );
  const uploadUrl = '/admin/bulk-emails/templates/upload';

  if (view === 'list') return <div className="coupon-workspace">
    <header className="coupon-header"><div><span className="studio-eyebrow">YOUR ORGANIZATION</span><h1>Bulk email</h1><p>Design your campaign with the email-template designer, add recipients, and send to everyone with your SMTP.</p></div>
      <div style={{ display: 'flex', gap: 10 }}>
        <button className="studio-button secondary" onClick={() => { setError(''); setNotice(''); setView('templates'); }}><Icon name="mail" />Campaign templates</button>
        <button className="studio-button primary" onClick={startCompose}><Icon name="plus" />New bulk email</button>
      </div>
    </header>
    {error && <p className="coupon-alert" role="alert">{error}</p>}
    {notice && <p className="coupon-notice" role="status">{notice}</p>}
    {!campaigns ? <p className="coupon-empty">Loading…</p> : campaigns.length ? <div className="coupon-table-wrap"><table>
      <thead><tr><th>Campaign</th><th>Recipients</th><th>Sent</th><th>Pending</th><th>Failed</th><th><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{campaigns.map(c => <tr key={c.id}>
        <td><strong>{c.subject}</strong><small>{new Date(c.created_at.replace(' ', 'T') + 'Z').toLocaleString()}</small></td>
        <td>{c.total}</td><td>{c.sent}</td><td>{c.pending}</td><td>{c.failed}</td>
        <td style={{ whiteSpace: 'nowrap' }}><button className="studio-button secondary" onClick={() => openCampaign(c.id)}>Open</button>{' '}{c.failed > 0 && <><button className="studio-button secondary" onClick={() => retryFromList(c)}>Requeue {c.failed} failed</button>{' '}</>}<button className="studio-button secondary" onClick={() => deleteCampaign(c)}>Delete</button></td>
      </tr>)}</tbody>
    </table></div> : <div className="coupon-empty"><h2>No campaigns yet</h2><p>Create your first bulk email, add recipients, and send.</p></div>}
  </div>;

  if (view === 'templates') return <div className="coupon-workspace">
    <header className="coupon-header"><div><span className="studio-eyebrow">BULK EMAIL</span><h1>Campaign templates</h1><p>Reusable email designs for your bulk campaigns — the same designer and design as Email Templates.</p></div>
      <div style={{ display: 'flex', gap: 10 }}>
        <button className="studio-button secondary" onClick={() => { setError(''); setNotice(''); setView('list'); }}>Back</button>
        <button className="studio-button primary" onClick={newTemplate}><Icon name="plus" />New template</button>
      </div>
    </header>
    {error && <p className="coupon-alert" role="alert">{error}</p>}
    {notice && <p className="coupon-notice" role="status">{notice}</p>}
    {templatesLoading ? <p className="coupon-empty">Loading…</p> : !templates || templates.length ? <div className="coupon-table-wrap"><table>
      <thead><tr><th>Template</th><th>Format</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{(templates || []).map(t => <tr key={t.id}>
        <td><strong>{t.title}</strong><small>Updated {new Date(String(t.updated_at).replace(' ', 'T') + 'Z').toLocaleString()}</small></td>
        <td>Format {t.email_template}</td>
        <td><span className={'coupon-status ' + (t.status ? 'active' : '')}>{t.status ? 'active' : 'disabled'}</span></td>
        <td style={{ whiteSpace: 'nowrap' }}>
          <button className="studio-button secondary" onClick={() => openTemplateEdit(t)}>Open</button>{' '}
          <button className="studio-button secondary" onClick={() => toggleTemplate(t)}>{t.status ? 'Disable' : 'Enable'}</button>{' '}
          <button className="studio-button secondary" onClick={() => deleteTemplate(t)}>Delete</button>
        </td>
      </tr>)}</tbody>
    </table></div> : <div className="coupon-empty"><h2>No campaign templates yet</h2><p>Create your first reusable design, then load it when composing a bulk email.</p></div>}
  </div>;

  if (view === 'template-edit') return <div className="coupon-workspace">
    <header className="coupon-header"><div><span className="studio-eyebrow">BULK EMAIL</span><h1>{editingId ? 'Edit campaign template' : 'New campaign template'}</h1><p>Design it once — load it into any bulk campaign later.</p></div>
      <button className="studio-button secondary" onClick={() => { setError(''); setNotice(''); setView('templates'); }}>Back</button></header>
    <div style={designerCard}>
      <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
      <div style={{ padding: '16px 24px', borderBottom: '1px solid #f0f2f5', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ width: 40, height: 40, borderRadius: 10, background: 'linear-gradient(135deg,#7c3aed,#a855f7)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 20 }}>🎨</div>
          <div><h3 style={{ fontSize: 16, color: '#1e283a', fontWeight: 700, margin: 0 }}>Campaign Template</h3><p style={{ color: '#9ca3af', fontSize: 12, margin: 0 }}>Design &amp; customize your bulk email template</p></div>
        </div>
      </div>
      {msgBanner}
      <Designer fd={fd} u={u} previewKey={previewKey} footerData={footerData} uploadUrl={uploadUrl} ckLabel="Campaign template message">
        <button type="button" onClick={() => { if (editingSnapshot) { setFd(hydrate(editingSnapshot)); } else setFd({ ...BLANK_FD }); setPreviewKey(k => k + 1); }} style={{ padding: '10px 20px', background: '#f8f9fa', border: '1px solid #e8ecf0', borderRadius: 8, color: '#67768e', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>🔄 Reset</button>
        <button type="button" disabled={sendingTest || !editingId} onClick={() => setTestEmailModal(p => ({ ...p, open: true }))} style={{ padding: '10px 20px', background: '#fff', border: '1px solid #e8ecf0', borderRadius: 8, color: '#1e283a', fontSize: 13, fontWeight: 600, cursor: sendingTest || !editingId ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}>
          {sendingTest ? '⏳ Sending...' : '📤 Send Test'}
        </button>
        <button type="button" disabled={savingTemplate} onClick={saveTemplate} style={{ padding: '10px 28px', background: savingTemplate ? '#ccc' : 'linear-gradient(135deg,#7c3aed,#a855f7)', border: 'none', borderRadius: 8, color: '#fff', fontSize: 14, fontWeight: 600, cursor: savingTemplate ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}>
          {savingTemplate ? '⏳ Saving...' : '💾 Save Template'}
        </button>
      </Designer>

      {/* ── Send Test Email Modal ── */}
      {testEmailModal.open && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={() => setTestEmailModal(p => ({ ...p, open: false }))}>
          <div style={{ background: '#fff', borderRadius: 16, padding: 28, width: 420, maxWidth: '90vw', boxShadow: '0 20px 60px rgba(0,0,0,0.15)' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
              <div>
                <h3 style={{ fontSize: 16, fontWeight: 700, color: '#1e283a', margin: 0 }}>📤 Send Test Email</h3>
                <p style={{ fontSize: 12, color: '#9ca3af', margin: '4px 0 0' }}>Sends a test email using your organization SMTP</p>
              </div>
              <button onClick={() => setTestEmailModal(p => ({ ...p, open: false }))} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: '#9ca3af', padding: 4 }}>✕</button>
            </div>

            <div style={{ background: '#f8f9fc', borderRadius: 10, padding: 12, marginBottom: 16, border: '1px solid #e8ecf0' }}>
              <p style={{ fontSize: 12, color: '#67768e', margin: 0 }}>Template: <strong style={{ color: '#1e283a' }}>{editingSnapshot?.title}</strong></p>
              <p style={{ fontSize: 11, color: '#9ca3af', margin: '4px 0 0' }}>Format: {fd.email_template} • {fd.status ? '✅ Active' : '⏸️ Disabled'}</p>
            </div>

            <div style={{ background: '#fff8e1', borderRadius: 8, padding: '8px 12px', marginBottom: 16, border: '1px solid #ffe082', display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 14 }}>⚙️</span>
              <span style={{ fontSize: 11, color: '#e65100', fontWeight: 600 }}>Email delivery is managed in your Organization SMTP settings</span>
            </div>

            <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#494e6b', marginBottom: 6 }}>Recipient Email<span style={{ color: '#ff6b6b' }}>*</span></label>
            <input
              type="email"
              placeholder="test@example.com"
              value={testEmailModal.email}
              onChange={e => setTestEmailModal(p => ({ ...p, email: e.target.value }))}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleTemplateTest(); } }}
              autoFocus
              style={{ width: '100%', padding: '12px 16px', border: '1px solid #e8ecf0', borderRadius: 10, fontSize: 14, color: '#1e283a', outline: 'none', background: '#fff' }}
            />

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 20 }}>
              <button onClick={() => setTestEmailModal(p => ({ ...p, open: false }))} style={{ padding: '10px 20px', background: '#f8f9fa', border: '1px solid #e8ecf0', borderRadius: 8, color: '#67768e', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
              <button onClick={handleTemplateTest} disabled={sendingTest || !testEmailModal.email} style={{ padding: '10px 24px', background: sendingTest ? '#ccc' : 'linear-gradient(135deg,#f59e0b,#f97316)', border: 'none', borderRadius: 8, color: '#fff', fontSize: 14, fontWeight: 600, cursor: sendingTest || !testEmailModal.email ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}>
                {sendingTest ? (
                  <><div style={{ width: 14, height: 14, border: '2px solid rgba(255,255,255,0.3)', borderTopColor: '#fff', borderRadius: '50%', animation: 'spin 1s linear infinite' }} /> Sending...</>
                ) : '📤 Send Test Email'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  </div>;

  if (view === 'new') return <div className="coupon-workspace">
    <header className="coupon-header"><div><span className="studio-eyebrow">BULK EMAIL</span><h1>New bulk email</h1><p>Load a saved template or start fresh, design it with live preview, then create the campaign.</p></div>
      <button className="studio-button secondary" onClick={() => { setView('list'); loadList(); }}>Back</button></header>
    <div style={designerCard}>
      <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
      <div style={{ padding: '16px 24px', borderBottom: '1px solid #f0f2f5', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ width: 40, height: 40, borderRadius: 10, background: 'linear-gradient(135deg,#7c3aed,#a855f7)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 20 }}>📨</div>
          <div><h3 style={{ fontSize: 16, color: '#1e283a', fontWeight: 700, margin: 0 }}>Design Your Campaign</h3><p style={{ color: '#9ca3af', fontSize: 12, margin: 0 }}>Same designer as Email Templates — every recipient gets the placeholders below filled in</p></div>
        </div>
      </div>
      {msgBanner}
      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 14, padding: '16px 24px', borderBottom: '1px solid #f0f2f5' }}>
        <div>
          <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#494e6b', marginBottom: 6 }}>Subject<span style={{ color: '#ff6b6b' }}>*</span></label>
          <input type="text" maxLength={200} value={subject} placeholder="e.g. {{name}}, Cinematica Expo opens Friday" onChange={e => setSubject(e.target.value)} style={{ width: '100%', padding: '10px 14px', border: '1px solid #e8ecf0', borderRadius: 8, fontSize: 14, color: '#1e283a', outline: 'none', background: '#fff' }} />
        </div>
        <div>
          <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#494e6b', marginBottom: 6 }}>Load template</label>
          <select value={loadTplId} onChange={e => loadTemplateChange(e.target.value)} style={{ width: '100%', padding: '10px 14px', border: '1px solid #e8ecf0', borderRadius: 8, fontSize: 14, color: '#1e283a', outline: 'none', background: '#fff' }}>
            <option value="">Blank (fresh design)</option>
            {(templates || []).map(t => <option key={t.id} value={String(t.id)}>{t.title}</option>)}
          </select>
        </div>
      </div>
      <Designer fd={fd} u={u} previewKey={previewKey} footerData={footerData} uploadUrl={uploadUrl} ckLabel="Bulk email message" onCkBusy={setCreating}>
        <span className="ticket-field-hint" style={{ alignSelf: 'center', marginRight: 'auto' }}>After creating, you will add recipients (CSV / XLSX upload or paste) and send.</span>
        <button type="button" className="studio-button secondary" disabled={testBusy} onClick={sendTest} style={{ cursor: testBusy ? 'not-allowed' : 'pointer' }}>{testBusy ? '⏳ Sending…' : '📤 Send test to my email'}</button>
        <button type="button" className="studio-button secondary" onClick={saveAsTemplate}>💾 Save as template</button>
        <button type="button" disabled={creating} onClick={createCampaign} style={{ padding: '10px 28px', background: creating ? '#ccc' : 'linear-gradient(135deg,#7c3aed,#a855f7)', border: 'none', borderRadius: 8, color: '#fff', fontSize: 14, fontWeight: 600, cursor: creating ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}>
          {creating ? '⏳ Creating…' : '📨 Create campaign'}
        </button>
      </Designer>
    </div>
  </div>;

  const s = detail.stats;
  const pg = detail.pagination;
  return <div className="coupon-workspace">
    <header className="coupon-header"><div><span className="studio-eyebrow">BULK EMAIL</span><h1>{detail.campaign.subject}</h1><p>Add recipients with a file or by pasting, then send in batches.</p></div><div style={{ display: 'flex', gap: 10 }}><button className="studio-button secondary" onClick={() => { setDetail(null); setView('list'); loadList(); }}>Back</button><button className="studio-button secondary" disabled={sending} onClick={() => deleteCampaign({ ...detail.campaign, total: s.total })}>Delete campaign</button></div></header>
    {error && <p className="coupon-alert" role="alert">{error}</p>}
    {notice && <p className="coupon-notice" role="status">{notice}</p>}
    <section className="coupon-panel" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12, padding: 16, marginBottom: 16 }}>
      {[['Total', s.total], ['Pending', s.pending], ['Sent', s.sent], ['Failed', s.failed]].map(([l, v]) => <div key={l} style={{ textAlign: 'center' }}><small style={{ color: '#657064' }}>{l}</small><div style={{ fontSize: 26, fontWeight: 750 }}>{v}</div></div>)}
    </section>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 16 }}>
      <section className="coupon-panel" style={{ padding: 16 }}>
        <h3 style={{ marginTop: 0 }}>1 · Upload CSV / XLSX</h3>
        <p style={{ fontSize: 13, color: '#657064' }}>Every email address found in the file is added (a Name column next to the email is picked up too). Duplicates are skipped automatically.</p>
        <input type="file" accept=".csv,.xlsx,.xls,.txt" disabled={fileBusy} onChange={uploadFile} />
        {fileBusy && <p role="status">Reading file…</p>}
        {fileMsg && <p role="status">{fileMsg}</p>}
      </section>
      <section className="coupon-panel" style={{ padding: 16 }}>
        <h3 style={{ marginTop: 0 }}>2 · Or paste a list</h3>
        <form onSubmit={addPasted}>
          <textarea rows={5} value={paste} onChange={e => setPaste(e.target.value)} placeholder={'Neelarani <one@example.com>\none@example.com, Two Name\nbare@example.com'} style={{ width: '100%', fontFamily: 'monospace', fontSize: 13 }} />
          <button className="studio-button primary" style={{ marginTop: 8 }}>Add emails</button>
        </form>
      </section>
    </div>
    <section className="coupon-panel" style={{ padding: 16, marginBottom: 16 }}>
      <h3 style={{ marginTop: 0 }}>3 · Send</h3>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <label>How many now: <input type="number" min={1} max={500} value={sendCount} onChange={e => setSendCount(e.target.value)} style={{ width: 90 }} /></label>
        <button className="studio-button primary" disabled={sending || !s.pending || s.total === 0} onClick={() => sendBatch(Math.min(Number(sendCount) || 50, 500))}>{sending ? 'Sending…' : 'Send now'}</button>
        <button className="studio-button secondary" disabled={sending || !s.pending} onClick={() => sendBatch(500)}>Send all remaining</button>
        {s.failed > 0 && <button className="studio-button secondary" disabled={sending} onClick={retryFailed}>Requeue {s.failed} failed</button>}
      </div>
      {progress && <p role="status" style={{ marginTop: 10 }}>{progress}</p>}
      <p className="ticket-field-hint" style={{ marginTop: 8 }}>Emails go out through your organization SMTP ({'{{email}}'} and {'{{name}}'} in the message are replaced per recipient). Large lists are sent in batches automatically.</p>
    </section>
    <section className="coupon-panel">
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '12px 16px 4px' }}>
        {[['all', 'All'], ['pending', 'Pending'], ['sent', 'Sent'], ['failed', 'Failed']].map(([k, l]) => (
          <button key={k} className={'studio-button ' + (pageFilter === k ? 'primary' : 'secondary')} disabled={sending} onClick={() => goPage(1, k)}>{l}</button>
        ))}
        {pg && <small style={{ marginLeft: 'auto', color: '#657064' }}>{pg.total} record{pg.total === 1 ? '' : 's'} in this view</small>}
      </div>
      <div className="coupon-table-wrap"><table>
        <thead><tr><th>#</th><th>Email</th><th>Name</th><th>Status</th><th>Details</th></tr></thead>
        <tbody>{detail.recipients.map((r, i) => <tr key={r.id}>
          <td>{(pg ? (pg.page - 1) * pg.pageSize : 0) + i + 1}</td>
          <td><strong>{r.email}</strong></td>
          <td>{r.name || '—'}</td>
          <td><span className={'coupon-status ' + (r.status === 'sent' ? 'active' : r.status === 'failed' ? 'error' : '')}>{r.status}</span></td>
          <td>{r.status === 'sent' ? (r.sent_at ? new Date(r.sent_at.replace(' ', 'T') + 'Z').toLocaleString() : '') : r.error_message || ''}</td>
        </tr>)}</tbody>
      </table></div>
      {detail.recipients.length === 0 && <p className="coupon-empty" style={{ padding: 20 }}>{pageFilter === 'all' ? 'No recipients yet. Upload a file or paste a list above.' : `No ${pageFilter} recipients.`}</p>}
      {pg && pg.pages > 1 && <div style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', padding: '14px 16px' }}>
        <button className="studio-button secondary" disabled={sending || pg.page <= 1} onClick={() => goPage(1)}>« First</button>
        <button className="studio-button secondary" disabled={sending || pg.page <= 1} onClick={() => goPage(pg.page - 1)}>‹ Prev</button>
        <span style={{ fontSize: 13, fontWeight: 600 }}>Page {pg.page} of {pg.pages}</span>
        <button className="studio-button secondary" disabled={sending || pg.page >= pg.pages} onClick={() => goPage(pg.page + 1)}>Next ›</button>
        <button className="studio-button secondary" disabled={sending || pg.page >= pg.pages} onClick={() => goPage(pg.pages)}>Last »</button>
      </div>}
    </section>
  </div>;
}
