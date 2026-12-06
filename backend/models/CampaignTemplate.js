const db = require('../config/db');

/**
 * Campaign templates — reusable bulk-email designs using the same designer
 * column set as EmailTemplate (minus email_type / template_type). Rows are
 * created explicitly by organizers; no auto-seeding. Campaigns snapshot the
 * designer fields into bulk_emails.template_json at create time.
 */
const BOOL_FIELDS = ['privacy', 'refund', 'cancelation', 'contact',
  'facebook', 'instagram', 'twitter', 'linkedin', 'pinterest', 'status'];
const ALLOWED = ['title', 'body', 'body_2', 'icon', 'logo', 'banner_image', 'button_name', 'button_url',
  'footer_text', 'copyright_text', 'email_template', ...BOOL_FIELDS];

// Junk ids (old clients, typos) → not found, never a NaN SQL error.
const numericId = id => {
  const n = Number(id);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
};

const CampaignTemplate = {
  async getAll() {
    const [rows] = await db.query('SELECT * FROM campaign_templates ORDER BY updated_at DESC');
    return rows;
  },

  async getById(id) {
    const n = numericId(id);
    if (n === null) return null;
    const [rows] = await db.query('SELECT * FROM campaign_templates WHERE id = ? LIMIT 1', [n]);
    return rows[0] || null;
  },

  async create(data) {
    const [result] = await db.query(
      `INSERT INTO campaign_templates
        (title, body, body_2, icon, logo, banner_image, button_name, button_url, footer_text, copyright_text,
         email_template, privacy, refund, cancelation, contact,
         facebook, instagram, twitter, linkedin, pinterest, status)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        data.title || null, data.body || null, data.body_2 || null, data.icon || null, data.logo || null,
        data.banner_image || null, data.button_name || null, data.button_url || null,
        data.footer_text || null, data.copyright_text || null,
        data.email_template || '5',
        data.privacy || 0, data.refund || 0, data.cancelation || 0, data.contact || 0,
        data.facebook || 0, data.instagram || 0, data.twitter || 0, data.linkedin || 0, data.pinterest || 0,
        data.status === undefined ? 1 : data.status,
      ]
    );
    return this.getById(result.insertId);
  },

  async update(id, data) {
    const n = numericId(id);
    if (n === null) return null;
    const fields = [];
    const params = [];
    for (const key of ALLOWED) {
      if (data[key] !== undefined) {
        fields.push(`\`${key}\` = ?`);
        params.push(BOOL_FIELDS.includes(key) ? (data[key] ? 1 : 0) : data[key]);
      }
    }
    if (!fields.length) return this.getById(n);
    params.push(n);
    await db.query(`UPDATE campaign_templates SET ${fields.join(', ')} WHERE id = ?`, params);
    return this.getById(n);
  },

  async toggleStatus(id, isActive) {
    const n = numericId(id);
    if (n === null) return null;
    await db.query('UPDATE campaign_templates SET status = ? WHERE id = ?', [isActive ? 1 : 0, n]);
    return this.getById(n);
  },

  async remove(id) {
    const n = numericId(id);
    if (n === null) return { id: null };
    await db.query('DELETE FROM campaign_templates WHERE id = ?', [n]);
    return { id: n };
  },
};

module.exports = CampaignTemplate;
