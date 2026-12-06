import { useRef, useState } from "react";
import api from "../api/client";

// ═══════════════════════════════════════════════════════════════
// SHARED EMAIL-TEMPLATE DESIGNER BLOCKS
// Used by both EmailTemplates.jsx (transactional library) and
// BulkEmails.jsx (campaign templates) so both editors stay identical.
// ═══════════════════════════════════════════════════════════════

export const TEMPLATE_FORMATS = [
  { id: 1, name: "Format 1", desc: "Logo + Title + Body + Banner + Button" },
  { id: 2, name: "Format 2", desc: "Logo + Title + Body + Button" },
  { id: 3, name: "Format 3", desc: "Title + Body + Button + Green Section" },
  { id: 4, name: "Format 4", desc: "Icon + Title + Body + Code + Button" },
  { id: 5, name: "Format 5", desc: "Icon + Title | Body + Link (Default)" },
  { id: 6, name: "Format 6", desc: "Icon + Title + Body + Transaction Table" },
  { id: 7, name: "Format 7", desc: "Logo + Title + Body + Banner (No Button)" },
  { id: 8, name: "Format 8", desc: "Logo + Title + Body + Banner + Button" },
  { id: 9, name: "Format 9", desc: "Title + Body + Green Section + Order Info" },
  { id: 10, name: "Format 10", desc: "Icon + Title + Body + Banner + Credentials" },
  { id: 11, name: "Format 11", desc: "Icon Centered + Title + Body + Button" },
];

// Transactional placeholders (booking/event data) — EmailTemplates library.
export const TRANSACTIONAL_PLACEHOLDERS = [
  "name", "email", "phone", "customer_name", "booking_id", "event_title",
  "event_date", "event_time", "venue", "city", "tickets_summary", "amount",
  "refund_amount", "status", "reset_url", "message", "transaction_id", "time",
];

// Campaign placeholders — the per-recipient set bulk sends can substitute.
export const CAMPAIGN_PLACEHOLDERS = ["name", "email", "customer_name", "company_name", "support_email", "year"];

// ═══════════════════════════════════════════════════════════════
// FOOTER DATA — Real URLs from admin settings
// ═══════════════════════════════════════════════════════════════
export const DEFAULT_FOOTER = {
  siteUrl: window.location.origin,
  companyName: "TicketFlow",
  companyLogo: "",
  socialLinks: {},
  cmsPages: {},
};

// ═══════════════════════════════════════════════════════════════
// GENERATE PREVIEW HTML — table-based, email-compatible
// ═══════════════════════════════════════════════════════════════
export function absUrl(url) {
  if (!url) return url;
  return url.startsWith("/") ? window.location.origin + url : url;
}

export function generatePreviewHTML(tpl, footer) {
  const fmt = parseInt(tpl.email_template) || 5;
  const title = tpl.title || "Main Title";
  const bodyContent = tpl.body || '<span style="color:#9ca3af">Email body will appear here...</span>';

  const bannerImg = tpl.banner_image
    ? `<img src="${absUrl(tpl.banner_image)}" style="width:100%;height:auto;max-height:200px;object-fit:cover;display:block" alt="Banner" />`
    : "";
  const logoImg = tpl.logo
    ? `<img src="${absUrl(tpl.logo)}" style="width:140px;height:60px;object-fit:contain;display:block;margin:0 auto 10px" alt="Logo" />`
    : "";
  const iconImg = tpl.icon
    ? `<img src="${absUrl(tpl.icon)}" style="width:130px;height:45px;object-fit:contain;display:block;margin:0 auto 10px" alt="Icon" />`
    : "";
  const btnHtml = tpl.button_name
    ? `<span style="display:block;text-align:center;margin-top:16px"><a href="${tpl.button_url || "#"}" style="background:#ffa726;color:#fff;padding:8px 20px;display:inline-block;text-decoration:none;font-size:14px;border-radius:4px">${tpl.button_name}</a></span>`
    : "";

  const cmsUrl = (slug) => (footer.siteUrl ? `${footer.siteUrl}/pages/${slug}` : `#/pages/${slug}`);
  const contactUrl = footer.siteUrl ? `${footer.siteUrl}/contact` : "#/contact";

  const dot = `<span style="width:6px;height:6px;border-radius:50%;background:#334257;display:inline-block;margin:0 7px"></span>`;
  const footerLinks = [
    tpl.privacy ? `<a href="${cmsUrl(footer.cmsPages["privacy policy"] || "privacy-policy")}" style="text-decoration:none;color:#334257">Privacy Policy</a>` : "",
    tpl.refund ? `<a href="${cmsUrl(footer.cmsPages["refund policy"] || "refund-policy")}" style="text-decoration:none;color:#334257">Refund Policy</a>` : "",
    tpl.cancelation ? `<a href="${cmsUrl(footer.cmsPages["cancellation policy"] || "cancellation-policy")}" style="text-decoration:none;color:#334257">Cancellation Policy</a>` : "",
    tpl.contact ? `<a href="${contactUrl}" style="text-decoration:none;color:#334257">Contact Us</a>` : "",
  ].filter(Boolean).join(dot);

  const socialIcons = [
    tpl.facebook ? `<a href="${footer.socialLinks.facebook || "#"}" style="margin:0 5px;text-decoration:none"><img src="https://img.icons8.com/color/24/facebook.png" style="width:24px;height:24px" alt="Facebook" /></a>` : "",
    tpl.instagram ? `<a href="${footer.socialLinks.instagram || "#"}" style="margin:0 5px;text-decoration:none"><img src="https://img.icons8.com/color/24/instagram.png" style="width:24px;height:24px" alt="Instagram" /></a>` : "",
    tpl.twitter ? `<a href="${footer.socialLinks.twitter || "#"}" style="margin:0 5px;text-decoration:none"><img src="https://img.icons8.com/color/24/twitter.png" style="width:24px;height:24px" alt="Twitter" /></a>` : "",
    tpl.linkedin ? `<a href="${footer.socialLinks.linkedin || "#"}" style="margin:0 5px;text-decoration:none"><img src="https://img.icons8.com/color/24/linkedin.png" style="width:24px;height:24px" alt="LinkedIn" /></a>` : "",
    tpl.pinterest ? `<a href="${footer.socialLinks.pinterest || "#"}" style="margin:0 5px;text-decoration:none"><img src="https://img.icons8.com/color/24/pinterest.png" style="width:24px;height:24px" alt="Pinterest" /></a>` : "",
  ].join("");

  const footerBlock = `
    <span style="border-top:1px solid #e9ecef;display:block;margin-top:16px"></span>
    <span style="display:block;margin:14px 0;color:#737883;font-size:13px">${tpl.footer_text || "Please contact us for any queries, we are always happy to help."}</span>
    <span style="display:block;color:#334257;font-size:13px">Thanks &amp; Regards,</span>
    <span style="display:block;color:#334257;font-size:13px;margin-bottom:20px"><strong>${footer.companyName}</strong></span>
    ${footerLinks ? `<span style="display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:6px;margin:10px 0">${footerLinks}</span>` : ""}
    ${socialIcons ? `<span style="display:block;text-align:center;margin:15px 0 8px">${socialIcons}</span>` : ""}
    <span style="text-align:center;display:block;color:#aaa;font-size:11px;margin-top:8px">${tpl.copyright_text || `© ${new Date().getFullYear()} ${footer.companyName}. All rights reserved.`}</span>`;

  const titleH2 = `<h2 style="font-size:17px;font-weight:500;color:#334257;margin:8px 0">${title}</h2>`;
  const titleH3 = `<h3 style="font-size:17px;font-weight:500;color:#334257;margin-top:8px">${title}</h3>`;
  const titleH2b = `<h2 style="font-size:17px;font-weight:500;color:#334257;margin-bottom:15px">${title}</h2>`;
  const bd = `<span style="font-weight:500;display:block;margin:20px 0 11px;color:#737883;font-size:13px;line-height:21px">${bodyContent}</span>`;

  const bannerRow = bannerImg ? `<tr><td style="padding:0;font-size:0;line-height:0">${bannerImg}</td></tr>` : "";

  let bodyHtml = "";

  switch (fmt) {
    case 1:
      bodyHtml = tpl.banner_image
        ? `${bannerRow}<tr><td style="padding:30px 30px 0">${logoImg}${titleH2}${bd}<img src="${absUrl(tpl.banner_image)}" style="width:100%;height:auto;max-height:172px;object-fit:cover;display:block;margin-bottom:10px" alt="" />${btnHtml}${footerBlock}</td></tr>`
        : `${bannerRow}<tr><td style="padding:30px 30px 0">${logoImg}${titleH2}${bd}${btnHtml}${footerBlock}</td></tr>`;
      break;
    case 2:
      bodyHtml = `${bannerRow}<tr><td style="padding:30px 30px 0">${logoImg}${titleH2}${bd}${btnHtml}${footerBlock}</td></tr>`;
      break;
    case 3:
      bodyHtml = `${bannerRow}<tr><td style="padding:30px 30px 0">${titleH2b}${bd}${btnHtml}<table style="background:#E3F5F1;padding:10px;width:100%;text-align:center"><tr><td style="padding:10px;text-align:center">${logoImg}<h3 style="margin:0 0 15px;color:#334257">Order Info</h3></td></tr></table>${footerBlock}</td></tr>`;
      break;
    case 4:
      bodyHtml = `${bannerRow}<tr><td style="padding:30px 30px 0;text-align:center">${iconImg}${titleH3}${bd}<h2 style="font-size:26px;margin:0;letter-spacing:4px;color:#334257">123456</h2></td></tr><tr><td style="padding:0 30px 30px">${btnHtml}${footerBlock}</td></tr>`;
      break;
    case 5:
      bodyHtml = `${bannerRow}<tr><td style="padding:30px 30px 0;text-align:center">${iconImg}${titleH3}</td></tr><tr><td style="padding:0 30px 30px;text-align:left">${bd}<span style="display:block;margin-bottom:14px"><a href="#" style="color:#0177CD">generated_link</a></span>${footerBlock}${tpl.logo ? `<img src="${absUrl(tpl.logo)}" style="width:100px;display:block;margin:10px auto" alt="Logo" />` : ""}</td></tr>`;
      break;
    case 6:
      bodyHtml = `${bannerRow}<tr><td style="padding:30px 30px 0;text-align:center">${iconImg}${titleH3}${bd}</td></tr><tr><td style="padding:0 30px"><table style="background:#E3F5F1;padding:10px;width:100%;text-align:center"><thead><tr><th style="padding:5px">SL</th><th style="padding:5px">Transaction ID</th><th style="padding:5px">Time</th><th style="padding:5px">Amount</th></tr></thead><tbody><tr><td style="padding:5px">1</td><td style="padding:5px">TXN123456</td><td style="padding:5px">2026-01-01</td><td style="padding:5px">$100.00</td></tr></tbody></table>${btnHtml}${footerBlock}</td></tr>`;
      break;
    case 7:
      bodyHtml = `${bannerRow}<tr><td style="padding:30px 30px 0">${logoImg}${titleH2}${bd}${tpl.banner_image ? `<img src="${absUrl(tpl.banner_image)}" style="width:100%;height:auto;max-height:172px;object-fit:cover;display:block;margin-bottom:10px" alt="Banner" />` : ""}${footerBlock}</td></tr>`;
      break;
    case 8:
      bodyHtml = `${bannerRow}<tr><td style="padding:30px 30px 0">${logoImg}${titleH2}${bd}${tpl.banner_image ? `<img src="${absUrl(tpl.banner_image)}" style="width:100%;height:auto;max-height:172px;object-fit:cover;display:block;margin-bottom:10px" alt="Banner" />` : ""}${btnHtml}${footerBlock}</td></tr>`;
      break;
    case 9:
      bodyHtml = `${bannerRow}<tr><td style="padding:30px 30px 0">${titleH2b}${bd}<table style="background:#E3F5F1;padding:10px;width:100%"><tr><td style="padding:10px;text-align:center">${logoImg}<h3 style="margin:0 0 15px;color:#334257">Order Info</h3></td></tr></table>${footerBlock}</td></tr>`;
      break;
    case 10:
      bodyHtml = `${bannerRow}<tr><td style="padding:30px 30px 0">${iconImg}${titleH2}${bd}${tpl.banner_image ? `<img src="${absUrl(tpl.banner_image)}" style="width:100%;height:auto;max-height:172px;object-fit:cover;display:block;margin-bottom:10px" alt="Banner" />` : ""}${btnHtml}<span style="display:block;margin-bottom:5px"><span style="display:block;color:#737883;font-size:13px">Your account credentials:</span><h6 style="color:#334257;margin:5px 0">Email: user@example.com</h6><h6 style="color:#334257;margin:5px 0">Password: ********</h6></span>${tpl.body_2 ? `<span style="display:block;margin-bottom:5px;color:#737883;font-size:13px">${tpl.body_2}</span>` : ""}${footerBlock}</td></tr>`;
      break;
    case 11:
      bodyHtml = `${bannerRow}<tr><td style="padding:30px 30px 0;text-align:center">${iconImg}${titleH3}</td></tr><tr><td style="padding:0 30px 30px;text-align:left">${bd}${btnHtml}${footerBlock}</td></tr>`;
      break;
    default:
      bodyHtml = `${bannerRow}<tr><td style="padding:30px 30px 0">${logoImg}${titleH2}${bd}${btnHtml}${footerBlock}</td></tr>`;
  }

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font-family:Roboto,Arial,sans-serif;width:100%!important;height:100%!important;padding:0!important;margin:0!important;background:#e9ecef;color:#334257;font-size:13px;line-height:1.5}@import url("https://fonts.googleapis.com/css2?family=Roboto:wght@400;500&display=swap");table{border-collapse:collapse!important}img{-ms-interpolation-mode:bicubic}</style></head><body style="background-color:#e9ecef;padding:15px"><table style="width:100%;max-width:500px;margin:0 auto;text-align:center;background:#fff">${bodyHtml}</table></body></html>`;
}

// ═══════════════════════════════════════════════════════════════
// IMAGE UPLOAD BOX COMPONENT
// ═══════════════════════════════════════════════════════════════
export function ImageUploadBox({ label, value, onChange, isBanner, uploadUrl = "/admin/email-templates/upload" }) {
  const inputRef = useRef(null);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const uploadFile = async (file) => {
    if (!file) return;
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("image", file);
      const { data } = await api.post(uploadUrl, formData);
      if (data.success && data.url) {
        // Replacing an existing uploaded image? Remove the old file from disk
        // so we don't leave orphaned files in /uploads/email-templates.
        if (value && value !== data.url && /\/uploads\/email-templates\//.test(value)) {
          api.delete(uploadUrl, { data: { url: value } }).catch(() => {});
        }
        onChange(data.url);
      } else {
        alert(data.message || "Upload failed");
      }
    } catch {
      alert("Upload failed");
    } finally {
      setUploading(false);
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file && file.type.startsWith("image/")) uploadFile(file);
  };

  const deleteImage = async (url) => {
    // Only delete files we uploaded (skip data-URIs / external URLs)
    if (!url || !/\/uploads\/email-templates\//.test(url)) return;
    try {
      await api.delete(uploadUrl, { data: { url } });
    } catch { /* ignore — clear the field regardless */ }
  };

  const handleRemove = async () => {
    await deleteImage(value);
    onChange("");
  };

  if (value) {
    return (
      <div style={{ position: "relative" }}>
        <div style={{ height: isBanner ? 60 : 80, borderRadius: 8, overflow: "hidden", border: "1px solid #e8ecf0", background: "#f8f9fa", position: "relative" }}>
          <img src={value} style={{ width: "100%", height: "100%", objectFit: isBanner ? "cover" : "contain" }} alt={label} />
          {uploading && (
            <div style={{ position: "absolute", inset: 0, background: "rgba(255,255,255,0.8)", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <div style={{ width: 20, height: 20, border: "2px solid #e8ecf0", borderTopColor: "#7c3aed", borderRadius: "50%", animation: "spin 1s linear infinite" }} />
            </div>
          )}
        </div>
        <button type="button" onClick={handleRemove} style={{ position: "absolute", top: 4, right: 4, background: "rgba(220,38,38,0.9)", color: "#fff", border: "none", borderRadius: "50%", width: 20, height: 20, fontSize: 10, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700 }}>✕</button>
        <button type="button" onClick={() => inputRef.current?.click()} style={{ position: "absolute", top: 4, left: 4, background: "rgba(124,58,237,0.85)", color: "#fff", border: "none", borderRadius: "50%", width: 20, height: 20, fontSize: 9, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>↻</button>
        <input ref={inputRef} type="file" accept="image/*" style={{ display: "none" }} onChange={e => { const f = e.target.files?.[0]; if (f) uploadFile(f); }} />
      </div>
    );
  }

  return (
    <div
      onDragOver={e => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
      onClick={() => inputRef.current?.click()}
      style={{
        display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
        height: isBanner ? 60 : 80, border: `2px dashed ${dragOver ? "#7c3aed" : "#d0d7de"}`,
        borderRadius: 8, cursor: "pointer", background: dragOver ? "#f3f0ff" : "#fafbfc", transition: "all 0.2s",
      }}
    >
      <input ref={inputRef} type="file" accept="image/*" style={{ display: "none" }} onChange={e => { const f = e.target.files?.[0]; if (f) uploadFile(f); }} />
      {uploading ? (
        <div style={{ width: 20, height: 20, border: "2px solid #e8ecf0", borderTopColor: "#7c3aed", borderRadius: "50%", animation: "spin 1s linear infinite" }} />
      ) : (
        <>
          <span style={{ fontSize: 18, color: "#9ca3af" }}>{dragOver ? "📥" : "+"}</span>
          <span style={{ fontSize: 10, color: "#9ca3af", marginTop: 2 }}>{dragOver ? "Drop here" : "Upload"}</span>
        </>
      )}
    </div>
  );
}
