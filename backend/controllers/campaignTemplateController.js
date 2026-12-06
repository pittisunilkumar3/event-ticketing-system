const CampaignTemplate = require('../models/CampaignTemplate');
const { generateTemplateHTML } = require('../services/emailTemplateRenderer');
const Studio = require('../models/Studio');
const mailer = require('../services/mailer');
const { asyncHandler } = require('../middleware/errorHandler');
const { fail } = require('../services/studioValidation');
const emailTemplateController = require('./emailTemplateController');

// GET /api/o/:slug/admin/bulk-emails/templates — organizer's saved campaign designs
const list = asyncHandler(async (req, res) => {
  const templates = await CampaignTemplate.getAll();
  res.json({ success: true, message: 'Templates fetched', data: templates });
});

// POST /api/o/:slug/admin/bulk-emails/templates — save a new reusable campaign design
const create = asyncHandler(async (req, res) => {
  const title = String(req.body.title || '').trim();
  if (!title) fail('Enter a template title.');
  if (title.length > 100) fail('Template title must be 100 characters or fewer.');
  const body = String(req.body.body || '').trim();
  if (!body || body.replace(/<[^>]*>/g, '').trim().length < 1) fail('Write the email message.');
  const format = String(req.body.email_template || '');
  req.body.email_template = /^[1-9]$|^10$|^11$/.test(format) ? format : '5';
  const template = await CampaignTemplate.create(req.body);
  res.status(201).json({ success: true, message: 'Template created', data: { id: template.id, template } });
});

// PUT /api/o/:slug/admin/bulk-emails/templates/:id
const update = asyncHandler(async (req, res) => {
  const template = await CampaignTemplate.update(req.params.id, req.body);
  if (!template) return res.status(404).json({ success: false, message: 'Template not found' });
  res.json({ success: true, message: 'Template updated', data: template });
});

// PATCH /api/o/:slug/admin/bulk-emails/templates/:id/toggle
const toggle = asyncHandler(async (req, res) => {
  const isActive = req.body.status !== undefined ? !!req.body.status : !!req.body.is_active;
  const template = await CampaignTemplate.toggleStatus(req.params.id, isActive);
  if (!template) return res.status(404).json({ success: false, message: 'Template not found' });
  res.json({ success: true, message: `Template ${isActive ? 'activated' : 'deactivated'}`, data: template });
});

// DELETE /api/o/:slug/admin/bulk-emails/templates/:id
const remove = asyncHandler(async (req, res) => {
  const existing = await CampaignTemplate.getById(req.params.id);
  if (!existing) return res.status(404).json({ success: false, message: 'Template not found' });
  res.json({ success: true, message: 'Template deleted', data: await CampaignTemplate.remove(req.params.id) });
});

// POST /api/o/:slug/admin/bulk-emails/templates/send-test — { to, templateId }
// Renders with sample data through the same pipeline as transactional templates.
const sendTest = asyncHandler(async (req, res) => {
  const { to, templateId } = req.body;
  if (!to) {
    return res.status(400).json({ success: false, message: "Recipient email 'to' is required" });
  }
  const recipient = require('../services/studioValidation').emailAddress(to, true);

  const smtp = await Studio.getSetting('smtp');
  if (!smtp.enabled) {
    return res.status(400).json({
      success: false,
      message: 'Mail service is disabled. Enable it in your Organization SMTP settings.',
    });
  }
  if (!smtp.host || !smtp.from_email) {
    return res.status(400).json({
      success: false,
      message: 'SMTP not configured. Configure your organization’s email delivery in Organization SMTP.',
    });
  }

  const template = await CampaignTemplate.getById(Number(templateId));
  if (!template) {
    return res.status(404).json({ success: false, message: 'Template not found' });
  }
  if (!template.status) {
    return res.status(400).json({
      success: false,
      message: `Template '${template.title}' is disabled. Enable it first.`,
    });
  }

  // Dummy replacements — campaign-safe placeholder set.
  const brand = await Studio.getSetting('brand');
  const testReplacements = {
    name: 'Test User',
    email: recipient,
    customer_name: 'Test Customer',
    company_name: (brand && brand.company_name) || 'TicketFlow',
    support_email: (smtp && smtp.from_email) || '',
    year: String(new Date().getFullYear()),
  };

  const html = await generateTemplateHTML(template, testReplacements);
  try {
    const subject = require('../services/emailRenderer').replace(template.title || 'Test email', testReplacements, false).replace(/[\r\n]/g, ' ');
    await mailer.send(smtp, recipient, { subject: '[TEST] ' + subject, html });
  } catch {
    return res.status(502).json({
      success: false,
      message: 'Test email failed. Check your organization SMTP settings and recipient address.',
    });
  }

  res.json({ success: true, message: `Test email accepted by your SMTP server for ${recipient}. Check your inbox and spam folder.` });
});

// Image upload / delete / footer data are org-generic — reuse the email-template handlers.
module.exports = { list, create, update, toggle, remove, sendTest,
  uploadImage: emailTemplateController.uploadImage,
  deleteImage: emailTemplateController.deleteImage,
  footerData: emailTemplateController.footerData };
