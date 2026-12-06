const db = require('../config/db');
const { fail } = require('./studioValidation');
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

function extract(text) {
  const found = String(text || '').match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
  const emails = [], invalid = new Set();
  for (const raw of found) {
    const email = raw.toLowerCase();
    if (EMAIL_RE.test(email) && email.length <= 254) emails.push(email); else invalid.add(raw);
  }
  return { emails, invalid: [...invalid] };
}

// Parse one line into { email, name } — accepts:
//   "Display Name <email>", "email, Name" / "Name<TAB>email" (any 2-cell order), or a bare email.
function extractNamedLine(line) {
  const text = String(line || '').trim();
  if (!text) return null;
  const angled = text.match(/^(.*)<\s*([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\s*>$/);
  if (angled && angled[1].trim()) {
    return { email: angled[2].toLowerCase(), name: angled[1].trim().replace(/[",]/g, '').slice(0, 120) };
  }
  const cells = text.split(/[,\t;]+/).map(c => c.trim()).filter(Boolean);
  if (cells.length >= 2) {
    const emailIdx = cells.findIndex(c => EMAIL_RE.test(c));
    if (emailIdx >= 0) {
      const other = cells[(emailIdx + 1) % cells.length];
      return { email: cells[emailIdx].toLowerCase(), name: other.replace(/^"|"$/g, '').slice(0, 120) };
    }
  }
  return EMAIL_RE.test(text) ? { email: text.toLowerCase(), name: null } : null;
}

// Named extraction over a pasted blob: valid lines → {email,name}; anything else
// falls back to bare-email scanning so plain lists keep working.
function extractNamed(text) {
  const entries = [], invalid = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const hit = extractNamedLine(line);
    if (hit) entries.push(hit); else invalid.push(line.trim());
  }
  if (entries.length) return { entries, invalid };
  const bare = extract(text);
  return { entries: bare.emails.map(e => ({ email: e, name: null })), invalid: [...invalid, ...bare.invalid] };
}

function parseFile(buffer, name) {
  const lower = String(name || '').toLowerCase();
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    const XLSX = require('xlsx');
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const entries = [], invalid = [];
    for (const sheetName of wb.SheetNames) {
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, raw: false, defval: '' });
      for (const row of rows) {
        const cells = row.map(c => String(c ?? '').trim());
        if (!cells.some(Boolean)) continue;
        const emailIdx = cells.findIndex(c => EMAIL_RE.test(c));
        if (emailIdx >= 0) {
          const other = cells.find((c, i) => i !== emailIdx && c);
          entries.push({ email: cells[emailIdx].toLowerCase(), name: other ? other.slice(0, 120) : null });
        } else {
          invalid.push(cells.join(' '));
        }
      }
    }
    return { entries, invalid };
  }
  // CSV / TXT / any text: parse per line (Name <email> / email,Name / bare email)
  return extractNamed(buffer.toString('utf8'));
}

// Keep only placeholders that make sense for bulk emails.
const keepBulkPlaceholders = text => String(text || '').replace(/{{\s*([\w-]+)\s*}}/g, (m, k) => ['email', 'company_name', 'support_email', 'year'].includes(k) ? m : '');

async function loadDesign(designId) {
  if (designId) {
    const [[row]] = await db.query("SELECT config_json, event_key FROM design_templates WHERE id=? AND kind='email' AND active=1", [Number(designId)]);
    if (row) return { config: JSON.parse(row.config_json), event_key: row.event_key };
  }
  return { config: null, event_key: null };
}

// Wrap campaign content. designId null = blank: plain white card, no branding.
async function wrap(contentHtml, designId, recipientEmail, overrides = {}) {
  const Studio = require('../models/Studio');
  const brand = await Studio.getSetting('brand');
  const { config } = await loadDesign(designId);
  if (!config) {
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#eef0f3;font-family:Arial,Helvetica,sans-serif"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#eef0f3"><tr><td style="padding:30px 12px"><table role="presentation" align="center" width="600" cellspacing="0" cellpadding="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:12px"><tr><td style="padding:32px;color:#536173;font-size:15px;line-height:1.8">${contentHtml}<div style="border-top:1px solid #e7e9ee;margin-top:30px;padding-top:24px;color:#7b8493;font-size:12px;text-align:center"><p style="color:#344054;font-weight:bold;margin:0">${escapeHtml(brand.company_name || '')}</p></div></td></tr></table></td></tr></table></body></html>`;
  }
  const merged = {
    ...config,
    title: keepBulkPlaceholders(config.title || '').trim(),
    body: contentHtml,
    body_2: '',
    button_name: '',
    button_url: '',
    banner_image: overrides.banner_image || config.banner_image,
    logo: overrides.logo_image || config.logo,
  };
  const rendered = require('./emailRenderer').renderEmail(merged, brand, { email: recipientEmail, customer_name: recipientEmail }, await Studio.pages(true), await Studio.getSetting('social_links'));
  return rendered.html;
}

function escapeHtml(v) { return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// Campaign-safe replacement set for the generateTemplateHTML pipeline.
function sampleReplacements(brand, smtp, email, name) {
  return {
    email,
    name: name || '',
    customer_name: name || email,
    company_name: (brand && brand.company_name) || 'TicketFlow',
    support_email: (smtp && smtp.from_email) || '',
    year: String(new Date().getFullYear()),
  };
}

// Render a campaign for one recipient. Designed campaigns (template_json) go
// through the exact EmailTemplates pipeline; legacy rows keep wrap().
async function renderCampaign(campaign, email, name) {
  if (campaign.template_json) {
    const tpl = JSON.parse(campaign.template_json);
    const Studio = require('../models/Studio');
    const [brand, smtp] = await Promise.all([Studio.getSetting('brand'), Studio.getSetting('smtp')]);
    return require('./emailTemplateRenderer').generateTemplateHTML(tpl, sampleReplacements(brand, smtp, email, name));
  }
  return wrap(campaign.body_html, campaign.design_id, email, { banner_image: campaign.banner_image, logo_image: campaign.logo_image });
}

function validTemplate(input) {
  const template = (input && typeof input.template === 'object') ? input.template : null;
  if (!template) fail('Design the email from a template first.');
  const title = String(template.title || '').trim();
  if (!title) fail('Enter the main title for the email design.');
  const body = String(template.body || '').trim();
  if (!body || body.replace(/<[^>]*>/g, '').trim().length < 1) fail('Write the email message.');
  return { ...template, title, body };
}

async function create(adminId, input) {
  const subject = String(input.subject || '').trim();
  if (!subject || subject.length > 200) fail('Enter an email subject up to 200 characters.');
  const template = validTemplate(input);
  const [res] = await db.query('INSERT INTO bulk_emails (subject, body_html, template_json, created_by) VALUES (?,?,?,?)', [subject, null, JSON.stringify(template), adminId]);
  return res.insertId;
}

async function addEmails(id, entries) {
  if (!Number.isSafeInteger(Number(id)) || Number(id) < 1) fail('Campaign not found.', 404);
  const seen = new Set();
  const unique = [];
  for (const entry of entries) {
    const email = String(entry.email || '').toLowerCase();
    if (!EMAIL_RE.test(email) || seen.has(email)) continue;
    seen.add(email);
    unique.push({ email, name: entry.name ? String(entry.name).trim().slice(0, 120) : null });
  }
  const batch = unique.slice(0, 20000);
  let added = 0;
  for (const { email, name } of batch) {
    const [r] = await db.query('INSERT IGNORE INTO bulk_email_recipients (bulk_id, email, name) VALUES (?,?,?)', [Number(id), email, name]);
    added += r.affectedRows;
  }
  return { added, duplicates: unique.length - added, total: unique.length };
}

async function exists(id) {
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n < 1) fail('Campaign not found.', 404); // junk ids (old clients, typos) → clean 404, not a NaN SQL error
  const [[row]] = await db.query('SELECT * FROM bulk_emails WHERE id=?', [n]);
  if (!row) fail('Campaign not found.', 404);
  return row;
}

async function stats(id) {
  const [[c]] = await db.query("SELECT COUNT(*) total, SUM(status='pending') pending, SUM(status='sent') sent, SUM(status='failed') failed FROM bulk_email_recipients WHERE bulk_id=?", [Number(id)]);
  return { total: Number(c.total || 0), pending: Number(c.pending || 0), sent: Number(c.sent || 0), failed: Number(c.failed || 0) };
}

async function testSend(admin, input) {
  const subject = String(input.subject || '').trim();
  if (!subject) fail('Enter a subject for the test email.');
  const template = validTemplate(input);
  const smtp = await require('../models/Studio').getSetting('smtp');
  if (!smtp.enabled) fail('SMTP is not enabled. Set it up under Organization SMTP first.');
  const to = (admin.email || '').toLowerCase();
  const html = await renderCampaign({ template_json: JSON.stringify(template) }, to, admin.name || '');
  await require('./mailer').send(smtp, to, { subject: subject.replaceAll('{{email}}', to).replaceAll('{{name}}', admin.name || ''), html }, `<bulk-preview-${Date.now()}@cinica.org>`);
  return { sent_to: to };
}

// Provider-level refusals that mean "stop trying" rather than "this address bounced".
const PROVIDER_REFUSAL = /too many login attempts|invalid login|authentication failed|application-specific password|username and password not accepted|rate limit|too many messages|421 |454 |535 /i;

async function list() {
  const [rows] = await db.query(`SELECT b.*, COUNT(r.id) total, SUM(r.status='sent') sent, SUM(r.status='pending') pending, SUM(r.status='failed') failed
    FROM bulk_emails b LEFT JOIN bulk_email_recipients r ON r.bulk_id=b.id GROUP BY b.id ORDER BY b.id DESC LIMIT 50`);
  return rows.map(r => ({ ...r, total: Number(r.total || 0), sent: Number(r.sent || 0), pending: Number(r.pending || 0), failed: Number(r.failed || 0) }));
}

async function detail(id, opts = {}) {
  const campaign = await exists(id);
  // Recipient list is paged so a large campaign stays responsive and every record is reachable.
  const status = ['sent', 'pending', 'failed'].includes(opts.status) ? opts.status : null;
  const pageSize = Math.max(10, Math.min(Number(opts.pageSize) || 50, 200));
  const requested = Math.max(1, Number(opts.page) || 1);
  const where = status ? 'bulk_id=? AND status=?' : 'bulk_id=?';
  const args = status ? [Number(id), status] : [Number(id)];
  const [[countRow]] = await db.query(`SELECT COUNT(*) total FROM bulk_email_recipients WHERE ${where}`, args);
  const filtered = Number(countRow.total || 0);
  const pages = Math.max(1, Math.ceil(filtered / pageSize));
  const page = Math.min(requested, pages);
  const [rows] = await db.query(`SELECT id, email, name, status, error_message, sent_at FROM bulk_email_recipients WHERE ${where} ORDER BY id LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, args);
  return { campaign: { id: campaign.id, subject: campaign.subject, design_id: campaign.design_id, banner_image: campaign.banner_image, logo_image: campaign.logo_image, template: campaign.template_json ? JSON.parse(campaign.template_json) : null, created_at: campaign.created_at }, stats: await stats(id), recipients: rows, pagination: { page, pageSize, pages, total: filtered, status: status || 'all' } };
}

async function send(id, limit) {
  const campaign = await exists(id);
  const smtp = await require('../models/Studio').getSetting('smtp');
  if (!smtp.enabled) fail('SMTP is not enabled. Set it up under Organization SMTP first.');
  const n = Math.max(1, Math.min(Number(limit) || 100, 500));
  const [jobs] = await db.query("SELECT * FROM bulk_email_recipients WHERE bulk_id=? AND status='pending' ORDER BY id LIMIT ?", [Number(id), n]);
  let sent = 0, failed = 0, aborted = null;
  const brand = await require('../models/Studio').getSetting('brand');
  const host = (() => { try { return new URL(brand.site_url || 'https://localhost').hostname; } catch { return 'localhost'; } })();
  for (const job of jobs) {
    const subject = campaign.subject.replaceAll('{{email}}', job.email).replaceAll('{{name}}', job.name || '');
    try {
      const html = await renderCampaign(campaign, job.email, job.name);
      const messageId = await require('./mailer').send(smtp, job.email, { subject, html }, `<bulk-${id}-r${job.id}@${host}>`);
      await db.query("UPDATE bulk_email_recipients SET status='sent', message_id=?, error_message=NULL, sent_at=NOW() WHERE id=?", [String(messageId).slice(0, 120), job.id]);
      sent++;
    } catch (e) {
      const reason = String(e.message || 'Delivery failed').slice(0, 240);
      await db.query("UPDATE bulk_email_recipients SET status='failed', error_message=? WHERE id=?", [reason, job.id]);
      failed++;
      // If the provider is refusing logins or throttling us, stop the run. Continuing would
      // mark every remaining recipient as failed and destroy the list.
      if (PROVIDER_REFUSAL.test(reason)) { aborted = reason; break; }
    }
    await new Promise(r => setTimeout(r, 350));
  }
  const counts = await stats(id);
  return { sent_now: sent, failed_now: failed, aborted, ...counts };
}

async function retryFailed(id) {
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n < 1) fail('Campaign not found.', 404);
  const [r] = await db.query("UPDATE bulk_email_recipients SET status='pending' WHERE bulk_id=? AND status='failed'", [n]);
  return { requeued: r.affectedRows };
}

async function removeCampaign(id) {
  await exists(id);
  await db.query('DELETE FROM bulk_email_recipients WHERE bulk_id=?', [Number(id)]);
  await db.query('DELETE FROM bulk_emails WHERE id=?', [Number(id)]);
  return { id: Number(id) };
}

module.exports = { create, addEmails, parseFile, extract, extractNamed, exists, testSend, list, detail, send, retryFailed, removeCampaign, renderCampaign, sampleReplacements };
