import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import api from "../api/client";
import CkEditor from "./CkEditor";
import { TEMPLATE_FORMATS, TRANSACTIONAL_PLACEHOLDERS, DEFAULT_FOOTER, generatePreviewHTML, ImageUploadBox } from "./emailTemplateShared";

// ═══════════════════════════════════════════════════════════════
// TYPES & CONSTANTS — exact port of the hostel reference project
// ═══════════════════════════════════════════════════════════════
const CATEGORIES = [
  { key: "user", label: "Customer Mail Templates" },
  { key: "admin", label: "Admin Notification Templates" },
];

const TABS = {
  user: [
    // ── Customer Templates ──
    { key: "registration", label: "Customer Registration", icon: "👋" },
    { key: "forgot_password", label: "Forgot Password", icon: "🔑" },
    { key: "booking_confirmation", label: "Booking Confirmed", icon: "✅" },
    { key: "booking_cancelled", label: "Booking Cancelled", icon: "❌" },
    { key: "payment_success", label: "Payment Success", icon: "💳" },
    { key: "payment_failed", label: "Payment Failed", icon: "⚠️" },
    { key: "event_reminder", label: "Event Reminder", icon: "🔔" },
    { key: "ticket_refunded", label: "Refund Processed", icon: "💰" },
  ],
  admin: [
    { key: "registration", label: "Customer Registration", icon: "🔔" },
    { key: "new_booking", label: "New Booking", icon: "📋" },
    { key: "booking_cancelled", label: "Booking Cancelled", icon: "❌" },
    { key: "payment_received", label: "Payment Received", icon: "💰" },
    { key: "contact_message", label: "Contact Message", icon: "💬" },
  ],
};

// ═══════════════════════════════════════════════════════════════
// MAIN PAGE
// ═══════════════════════════════════════════════════════════════
export default function EmailTemplates() {
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);
  const [category, setCategory] = useState("user");
  const [activeTab, setActiveTab] = useState("registration");
  const [editTemplate, setEditTemplate] = useState(null);
  const [previewKey, setPreviewKey] = useState(0);
  const initialLoadDone = useRef(false);
  const [footerData, setFooterData] = useState(DEFAULT_FOOTER);

  const [fd, setFd] = useState({
    title: "", body: "", body_2: "", button_name: "", button_url: "",
    footer_text: "", copyright_text: "", icon: "", logo: "", banner_image: "",
    email_template: "5", privacy: false, refund: false, cancelation: false,
    contact: false, facebook: false, instagram: false, twitter: false,
    linkedin: false, pinterest: false, status: true,
  });
  const [sendingTest, setSendingTest] = useState(false);
  const [testEmailModal, setTestEmailModal] = useState({ open: false, email: "" });

  // Update a single field + trigger preview refresh
  const u = useCallback((field, value) => {
    setFd(p => ({ ...p, [field]: value }));
    setPreviewKey(k => k + 1);
  }, []);

  const showMessage = (type, text) => {
    setMsg({ type, text });
    setTimeout(() => setMsg(null), 4000);
  };

  const hydrate = (tpl) => ({
    title: tpl.title || "", body: tpl.body || "", body_2: tpl.body_2 || "",
    button_name: tpl.button_name || "", button_url: tpl.button_url || "",
    footer_text: tpl.footer_text || "", copyright_text: tpl.copyright_text || "",
    icon: tpl.icon || "", logo: tpl.logo || "", banner_image: tpl.banner_image || "",
    email_template: tpl.email_template || "5",
    privacy: !!tpl.privacy, refund: !!tpl.refund, cancelation: !!tpl.cancelation,
    contact: !!tpl.contact, facebook: !!tpl.facebook, instagram: !!tpl.instagram,
    twitter: !!tpl.twitter, linkedin: !!tpl.linkedin, pinterest: !!tpl.pinterest,
    status: !!tpl.status,
  });

  // ─── Fetch footer data (social links + CMS pages + site URL) once ───
  useEffect(() => {
    api.get("/admin/email-templates/footer-data")
      .then(({ data: res }) => { if (res.success && res.data) setFooterData(res.data); })
      .catch(() => {});
  }, []);

  // ─── Auto-select template when tab or templates change ───
  useEffect(() => {
    if (templates.length === 0) return;
    const tpl = templates.find(t => t.email_type === activeTab);
    if (tpl) {
      queueMicrotask(() => setEditTemplate(tpl));
      queueMicrotask(() => setFd(hydrate(tpl)));
      queueMicrotask(() => setPreviewKey(k => k + 1));
    }
  }, [templates, activeTab]);

  const fetchTemplates = useCallback(async () => {
    setLoading(true);
    try {
      const { data: res } = await api.get(`/admin/email-templates?type=${category}`);
      if (res.success && res.data) {
        setTemplates(res.data);
        if (!initialLoadDone.current) {
          const tabs = TABS[category];
          const firstMatch = res.data.find(t => t.email_type === tabs[0].key);
          if (firstMatch) setActiveTab(tabs[0].key);
          initialLoadDone.current = true;
        }
      }
    } catch { /* ignore */ } finally { setLoading(false); }
  }, [category]);

  useEffect(() => {
    const t = setTimeout(() => fetchTemplates(), 0);
    return () => clearTimeout(t);
  }, [category, fetchTemplates]);

  const handleTabClick = (key) => {
    setActiveTab(key);
    setMsg(null);
    const tpl = templates.find(x => x.email_type === key);
    if (tpl) {
      queueMicrotask(() => setEditTemplate(tpl));
      setFd(hydrate(tpl));
      setPreviewKey(k => k + 1);
    } else {
      setEditTemplate(null);
    }
  };

  const handleSave = async (e) => {
    e?.preventDefault();
    if (!editTemplate) return;
    if (!fd.title || !fd.body) { showMessage("error", "Title and body are required"); return; }
    setSaving(true);
    try {
      const { data: res } = await api.put(`/admin/email-templates/${editTemplate.id}`, {
        ...fd,
        privacy: fd.privacy ? 1 : 0, refund: fd.refund ? 1 : 0,
        cancelation: fd.cancelation ? 1 : 0, contact: fd.contact ? 1 : 0,
        facebook: fd.facebook ? 1 : 0, instagram: fd.instagram ? 1 : 0,
        twitter: fd.twitter ? 1 : 0, linkedin: fd.linkedin ? 1 : 0,
        pinterest: fd.pinterest ? 1 : 0, status: fd.status ? 1 : 0,
      });
      if (res.success) {
        showMessage("success", "✅ Email template saved!");
        // Refresh from DB so preview matches exactly what's saved
        const { data: freshRes } = await api.get(`/admin/email-templates?type=${category}`);
        if (freshRes.success && freshRes.data) {
          setTemplates(freshRes.data);
          const freshTpl = freshRes.data.find(t => t.email_type === activeTab);
          if (freshTpl) {
            setEditTemplate(freshTpl);
            setFd(hydrate(freshTpl));
            setPreviewKey(k => k + 1);
          }
        }
      } else {
        showMessage("error", res.message || "Failed to save");
      }
    } catch {
      showMessage("error", "Network error — is the backend running?");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async () => {
    if (!editTemplate) return;
    const newStatus = fd.status ? 0 : 1;
    try {
      const { data: res } = await api.patch(`/admin/email-templates/${editTemplate.id}/toggle`, { status: newStatus });
      if (res.success) {
        u("status", !!newStatus);
        showMessage("success", newStatus ? "✅ Email enabled" : "⏸️ Email disabled");
        setTemplates(prev => prev.map(t => t.id === editTemplate.id ? { ...t, status: newStatus } : t));
      }
    } catch { /* ignore */ }
  };

  const handleReset = () => {
    if (!editTemplate) return;
    if (templates.find(t => t.email_type === activeTab)) handleTabClick(activeTab);
  };

  const handleSendTest = async () => {
    if (!editTemplate) return;
    if (!testEmailModal.email) { showMessage("error", "Please enter an email address"); return; }
    setSendingTest(true);
    try {
      const { data: res } = await api.post("/admin/email-templates/send-test",
        { to: testEmailModal.email, templateId: editTemplate.id },
        { timeout: 95_000 }
      );
      if (res.success) {
        showMessage("success", `✅ Test email sent to ${testEmailModal.email}`);
        setTestEmailModal({ open: false, email: "" });
      } else {
        showMessage("error", res.message || "Failed to send test email");
      }
    } catch (err) {
      showMessage("error", err.response?.data?.message || "Network error — is the backend running?");
    } finally {
      setSendingTest(false);
    }
  };

  // Preview HTML — recalculated whenever fd or previewKey changes
  const previewHtml = useMemo(() => generatePreviewHTML(fd, footerData), [fd, previewKey, footerData]);

  const inp = { width: "100%", padding: "10px 14px", border: "1px solid #e8ecf0", borderRadius: 8, fontSize: 14, color: "#1e283a", outline: "none", background: "#fff" };
  const lbl = { display: "block", fontSize: 13, fontWeight: 600, color: "#494e6b", marginBottom: 6 };

  return (
    <div style={{ background: "#fff", borderRadius: 14, boxShadow: "0 2px 10px rgba(0,0,0,0.04)", border: "1px solid rgba(0,0,0,0.06)", overflow: "hidden" }}>

      {/* Global spin animation for all upload boxes */}
      <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>

      {/* ═══ Header ═══ */}
      <div style={{ padding: "16px 24px", borderBottom: "1px solid #f0f2f5", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ width: 40, height: 40, borderRadius: 10, background: "linear-gradient(135deg,#7c3aed,#a855f7)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20 }}>📧</div>
          <div><h3 style={{ fontSize: 16, color: "#1e283a", fontWeight: 700, margin: 0 }}>Email Templates</h3><p style={{ color: "#9ca3af", fontSize: 12, margin: 0 }}>Design &amp; customize email templates</p></div>
        </div>
      </div>

      {/* ═══ Category Selector ═══ */}
      <div style={{ padding: "10px 24px", borderBottom: "1px solid #f0f2f5", background: "#fff", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: "#494e6b" }}>Select Template Category:</span>
        <select value={category} onChange={e => { setCategory(e.target.value); setActiveTab(TABS[e.target.value][0].key); setEditTemplate(null); setMsg(null); initialLoadDone.current = false; }} style={{ padding: "6px 14px", border: "1px solid #e8ecf0", borderRadius: 8, fontSize: 13, fontWeight: 600, color: "#1e283a", background: "#fff", cursor: "pointer", outline: "none" }}>
          {CATEGORIES.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
        </select>
      </div>

      {/* ═══ Sub Tabs ═══ */}
      {!loading && (
        <div style={{ display: "flex", gap: 2, padding: "8px 24px", borderBottom: "1px solid #f0f2f5", background: "#fafbfc", overflowX: "auto" }}>
          {TABS[category].map(t => {
            const tpl = templates.find(x => x.email_type === t.key);
            return (
              <button key={t.key} onClick={() => handleTabClick(t.key)}
                style={{ padding: "7px 16px", background: activeTab === t.key ? "#7c3aed" : "transparent", color: activeTab === t.key ? "#fff" : "#67768e", border: "none", borderRadius: 20, fontSize: 12, fontWeight: 600, cursor: "pointer", display: "flex", alignItems: "center", gap: 5, whiteSpace: "nowrap", transition: "all 0.2s" }}>
                {t.icon} {t.label}
                {tpl?.status ? <span style={{ width: 6, height: 6, borderRadius: "50%", background: activeTab === t.key ? "#86efac" : "#22c55e", display: "inline-block" }} /> : null}
              </button>
            );
          })}
        </div>
      )}

      {/* ═══ Status Toggle ═══ */}
      {editTemplate && (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 24px", background: fd.status ? "#e8fdf5" : "#fff0f0", borderBottom: `1px solid ${fd.status ? "#c0f0d0" : "#ffcdd2"}` }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: fd.status ? "#00875a" : "#d32f2f" }}>{fd.status ? "✅ Receive Mail On This Event" : "⏸️ Email Disabled"}</span>
          <label style={{ position: "relative", display: "inline-block", width: 40, height: 22, cursor: "pointer" }}>
            <input type="checkbox" checked={fd.status} onChange={handleToggleStatus} style={{ opacity: 0, width: 0, height: 0 }} />
            <span style={{ position: "absolute", cursor: "pointer", inset: 0, background: fd.status ? "#00875a" : "#ccc", borderRadius: 22, transition: "0.3s" }}>
              <span style={{ position: "absolute", height: 16, width: 16, left: fd.status ? 20 : 3, bottom: 3, background: "#fff", borderRadius: "50%", transition: "0.3s" }}></span>
            </span>
          </label>
        </div>
      )}

      {/* ═══ Message ═══ */}
      {msg && (
        <div style={{ margin: "12px 24px 0", padding: "10px 16px", borderRadius: 8, fontSize: 13, fontWeight: 600, background: msg.type === "success" ? "#e8fdf5" : "#fff0f0", color: msg.type === "success" ? "#00875a" : "#d32f2f", border: `1px solid ${msg.type === "success" ? "#c0f0d0" : "#ffcdd2"}` }}>
          {msg.text}
        </div>
      )}

      {/* ═══ Loading ═══ */}
      {loading ? (
        <div style={{ padding: 60, textAlign: "center" }}><div style={{ width: 36, height: 36, border: "3px solid #e8ecf0", borderTopColor: "#7c3aed", borderRadius: "50%", animation: "spin 1s linear infinite", margin: "0 auto 16px" }} /><p style={{ color: "#9ca3af", fontSize: 13 }}>Loading templates...</p></div>
      ) : editTemplate ? (

        /* ═══ Two Column Layout ═══ */
        <div style={{ display: "flex", minHeight: 600 }}>
          {/* LEFT — Live Preview */}
          <div style={{ width: 440, minWidth: 400, flexShrink: 0, background: "#e9ecef", display: "flex", flexDirection: "column", borderRight: "1px solid #dde1e6" }}>
            {/* Browser chrome */}
            <div style={{ padding: "8px 16px", background: "#f8f9fa", borderBottom: "1px solid #dde1e6", display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#ff5f57" }}></span>
              <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#ffbd2e" }}></span>
              <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#28ca42" }}></span>
              <span style={{ fontSize: 11, fontWeight: 600, color: "#9ca3af", marginLeft: 8, flex: 1 }}>Live Preview</span>
              <span style={{ fontSize: 10, fontWeight: 600, color: "#b0b8c4", background: "#fff", padding: "2px 8px", borderRadius: 4, border: "1px solid #dde1e6" }}>Format {fd.email_template || 5}</span>
            </div>
            {/* iframe */}
            <div style={{ flex: 1 }}>
              <iframe key={previewKey} srcDoc={previewHtml} sandbox="" style={{ width: "100%", height: "100%", minHeight: 560, border: "none", display: "block" }} title="Email Preview" />
            </div>
          </div>

          {/* RIGHT — Editor */}
          <div style={{ flex: 1, minWidth: 0, padding: 24, overflowY: "auto", maxHeight: 750 }}>
            <form onSubmit={handleSave}>

              {/* ── Placeholders ── */}
              <div style={{ padding: "10px 14px", background: "#fff8e1", borderRadius: 8, marginBottom: 20, border: "1px solid #ffe082" }}>
                <p style={{ fontSize: 12, color: "#e65100", marginBottom: 6, fontWeight: 700 }}>📋 Available Placeholders</p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                  {TRANSACTIONAL_PLACEHOLDERS.map(p => (
                    <code key={p} style={{ padding: "2px 8px", background: "#fff", borderRadius: 4, fontSize: 11, color: "#e65100", cursor: "pointer", border: "1px solid #ffe082", fontWeight: 600 }}
                      onClick={() => { navigator.clipboard.writeText("{{" + p + "}}"); showMessage("success", "Copied!"); }}>
                      {"{{"}{p}{"}}"}
                    </code>
                  ))}
                </div>
              </div>

              {/* ── Email Format ── */}
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
                <span style={{ fontSize: 14 }}>🎨</span>
                <h5 style={{ fontSize: 14, fontWeight: 700, color: "#1e283a", margin: 0 }}>Email Format</h5>
              </div>
              <select value={fd.email_template} onChange={e => u("email_template", e.target.value)} style={{ ...inp, marginBottom: 24 }}>
                {TEMPLATE_FORMATS.map(f => <option key={f.id} value={f.id}>{f.name} - {f.desc}</option>)}
              </select>

              {/* ── Images ── */}
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
                <span style={{ fontSize: 14 }}>🖼️</span>
                <h5 style={{ fontSize: 14, fontWeight: 700, color: "#1e283a", margin: 0 }}>Images</h5>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10, marginBottom: 24 }}>
                <div>
                  <label style={{ ...lbl, fontSize: 12 }}>Logo</label>
                  <ImageUploadBox label="Logo" value={fd.logo} onChange={url => u("logo", url)} />
                </div>
                <div>
                  <label style={{ ...lbl, fontSize: 12 }}>Icon</label>
                  <ImageUploadBox label="Icon" value={fd.icon} onChange={url => u("icon", url)} />
                </div>
                <div>
                  <label style={{ ...lbl, fontSize: 12 }}>Banner (Top)</label>
                  <ImageUploadBox label="Banner" value={fd.banner_image} onChange={url => u("banner_image", url)} isBanner />
                </div>
              </div>

              {/* ── Header Content ── */}
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
                <span style={{ fontSize: 14 }}>👆</span>
                <h5 style={{ fontSize: 14, fontWeight: 700, color: "#1e283a", margin: 0 }}>Header Content</h5>
              </div>
              <div style={{ background: "#f8f9fc", borderRadius: 10, padding: 16, marginBottom: 20 }}>
                <div style={{ marginBottom: 14 }}>
                  <label style={lbl}>Main Title<span style={{ color: "#ff6b6b" }}>*</span></label>
                  <input type="text" placeholder="Main Title or Subject of the Mail" value={fd.title} onChange={e => u("title", e.target.value)} style={inp} />
                </div>
                <div>
                  <label style={lbl}>Mail Body Message<span style={{ color: "#ff6b6b" }}>*</span></label>
                  <CkEditor data={fd.body} onChange={data => u("body", data)} />
                </div>
                {parseInt(fd.email_template) === 10 && (
                  <div style={{ marginTop: 14 }}>
                    <label style={lbl}>Body 2<span style={{ color: "#9ca3af", fontWeight: 400, fontSize: 11 }}> (Additional content for credentials format)</span></label>
                    <textarea value={fd.body_2} onChange={e => u("body_2", e.target.value)} rows={3} style={{ ...inp, resize: "vertical", fontFamily: "monospace" }} placeholder="Additional message after credentials..." />
                  </div>
                )}
              </div>

              {/* ── Button & Link ── */}
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
                <span style={{ fontSize: 14 }}>🔗</span>
                <h5 style={{ fontSize: 14, fontWeight: 700, color: "#1e283a", margin: 0 }}>Button &amp; Link</h5>
              </div>
              <div style={{ background: "#f8f9fc", borderRadius: 10, padding: 16, marginBottom: 20 }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                  <div><label style={lbl}>Button Name</label><input type="text" placeholder="View Details" value={fd.button_name} onChange={e => u("button_name", e.target.value)} style={inp} /></div>
                  <div><label style={lbl}>Button URL</label><input type="text" placeholder="https://..." value={fd.button_url} onChange={e => u("button_url", e.target.value)} style={inp} /></div>
                </div>
              </div>

              {/* ── Footer Content ── */}
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
                <span style={{ fontSize: 14 }}>👇</span>
                <h5 style={{ fontSize: 14, fontWeight: 700, color: "#1e283a", margin: 0 }}>Footer Content</h5>
              </div>
              <div style={{ background: "#f8f9fc", borderRadius: 10, padding: 16, marginBottom: 20 }}>
                <div style={{ marginBottom: 12 }}>
                  <label style={lbl}>Section Text</label>
                  <input type="text" placeholder="Please contact us for any queries..." value={fd.footer_text} onChange={e => u("footer_text", e.target.value)} style={inp} />
                </div>
                <div style={{ marginBottom: 12 }}>
                  <label style={lbl}>Copyright Content</label>
                  <input type="text" placeholder="© 2026 TicketFlow..." value={fd.copyright_text} onChange={e => u("copyright_text", e.target.value)} style={inp} />
                </div>
                <div style={{ marginBottom: 12 }}>
                  <label style={{ ...lbl, marginBottom: 8 }}>Page Links</label>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {[{ k: "privacy", l: "Privacy Policy" }, { k: "refund", l: "Refund Policy" }, { k: "cancelation", l: "Cancellation Policy" }, { k: "contact", l: "Contact Us" }].map(i => (
                      <label key={i.k} style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", background: "#fff", borderRadius: 8, border: fd[i.k] ? "1px solid #d0e3f7" : "1px solid #eee", cursor: "pointer", fontSize: 13, color: "#494e6b", fontWeight: 600 }}>
                        <input type="checkbox" checked={!!fd[i.k]} onChange={e => u(i.k, e.target.checked)} style={{ width: 16, height: 16, accentColor: "#7c3aed" }} />
                        {i.l}
                      </label>
                    ))}
                  </div>
                </div>
                <div>
                  <label style={{ ...lbl, marginBottom: 8 }}>Social Media Links</label>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {[{ k: "facebook", l: "Facebook", c: "#1877f2" }, { k: "instagram", l: "Instagram", c: "#e4405f" }, { k: "twitter", l: "Twitter", c: "#000" }, { k: "linkedin", l: "LinkedIn", c: "#0a66c2" }, { k: "pinterest", l: "Pinterest", c: "#e60023" }].map(i => (
                      <label key={i.k} style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", background: "#fff", borderRadius: 8, border: fd[i.k] ? "1px solid #d0e3f7" : "1px solid #eee", cursor: "pointer", fontSize: 13, color: "#494e6b", fontWeight: 600 }}>
                        <input type="checkbox" checked={!!fd[i.k]} onChange={e => u(i.k, e.target.checked)} style={{ width: 16, height: 16, accentColor: i.c }} />
                        <span style={{ color: i.c }}>{i.l}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              {/* ── Buttons ── */}
              <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", paddingTop: 16, borderTop: "1px solid #f0f2f5" }}>
                <button type="button" onClick={handleReset} style={{ padding: "10px 20px", background: "#f8f9fa", border: "1px solid #e8ecf0", borderRadius: 8, color: "#67768e", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>🔄 Reset</button>
                <button type="button" disabled={sendingTest} onClick={() => setTestEmailModal(p => ({ ...p, open: true }))} style={{ padding: "10px 20px", background: "#fff", border: "1px solid #e8ecf0", borderRadius: 8, color: "#1e283a", fontSize: 13, fontWeight: 600, cursor: sendingTest ? "not-allowed" : "pointer", display: "flex", alignItems: "center", gap: 6 }}>
                  {sendingTest ? "⏳ Sending..." : "📤 Send Test"}
                </button>
                <button type="submit" disabled={saving} style={{ padding: "10px 28px", background: saving ? "#ccc" : "linear-gradient(135deg,#7c3aed,#a855f7)", border: "none", borderRadius: 8, color: "#fff", fontSize: 14, fontWeight: 600, cursor: saving ? "not-allowed" : "pointer", display: "flex", alignItems: "center", gap: 6 }}>
                  {saving ? "⏳ Saving..." : "💾 Save Template"}
                </button>
              </div>
            </form>

            {/* ── Send Test Email Modal ── */}
            {testEmailModal.open && (
              <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center" }} onClick={() => setTestEmailModal(p => ({ ...p, open: false }))}>
                <div style={{ background: "#fff", borderRadius: 16, padding: 28, width: 420, maxWidth: "90vw", boxShadow: "0 20px 60px rgba(0,0,0,0.15)" }} onClick={e => e.stopPropagation()}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
                    <div>
                      <h3 style={{ fontSize: 16, fontWeight: 700, color: "#1e283a", margin: 0 }}>📤 Send Test Email</h3>
                      <p style={{ fontSize: 12, color: "#9ca3af", margin: "4px 0 0" }}>Sends a test email using platform email delivery</p>
                    </div>
                    <button onClick={() => setTestEmailModal(p => ({ ...p, open: false }))} style={{ background: "none", border: "none", fontSize: 18, cursor: "pointer", color: "#9ca3af", padding: 4 }}>✕</button>
                  </div>

                  {/* Template info */}
                  <div style={{ background: "#f8f9fc", borderRadius: 10, padding: 12, marginBottom: 16, border: "1px solid #e8ecf0" }}>
                    <p style={{ fontSize: 12, color: "#67768e", margin: 0 }}>Template: <strong style={{ color: "#1e283a" }}>{editTemplate?.title}</strong></p>
                    <p style={{ fontSize: 11, color: "#9ca3af", margin: "4px 0 0" }}>Type: {editTemplate?.template_type} • Format: {fd.email_template} • {fd.status ? "✅ Active" : "⏸️ Disabled"}</p>
                  </div>

                  {/* SMTP status */}
                  <div style={{ background: "#fff8e1", borderRadius: 8, padding: "8px 12px", marginBottom: 16, border: "1px solid #ffe082", display: "flex", alignItems: "center", gap: 8 }}>
                    <span style={{ fontSize: 14 }}>⚙️</span>
                    <span style={{ fontSize: 11, color: "#e65100", fontWeight: 600 }}>Email delivery is managed in Superadmin → Settings</span>
                  </div>

                  {/* Email input */}
                  <label style={{ display: "block", fontSize: 13, fontWeight: 600, color: "#494e6b", marginBottom: 6 }}>Recipient Email<span style={{ color: "#ff6b6b" }}>*</span></label>
                  <input
                    type="email"
                    placeholder="test@example.com"
                    value={testEmailModal.email}
                    onChange={e => setTestEmailModal(p => ({ ...p, email: e.target.value }))}
                    onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); handleSendTest(); } }}
                    autoFocus
                    style={{ width: "100%", padding: "12px 16px", border: "1px solid #e8ecf0", borderRadius: 10, fontSize: 14, color: "#1e283a", outline: "none", background: "#fff" }}
                  />

                  {/* Actions */}
                  <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 20 }}>
                    <button onClick={() => setTestEmailModal(p => ({ ...p, open: false }))} style={{ padding: "10px 20px", background: "#f8f9fa", border: "1px solid #e8ecf0", borderRadius: 8, color: "#67768e", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>Cancel</button>
                    <button onClick={handleSendTest} disabled={sendingTest || !testEmailModal.email} style={{ padding: "10px 24px", background: sendingTest ? "#ccc" : "linear-gradient(135deg,#f59e0b,#f97316)", border: "none", borderRadius: 8, color: "#fff", fontSize: 14, fontWeight: 600, cursor: sendingTest || !testEmailModal.email ? "not-allowed" : "pointer", display: "flex", alignItems: "center", gap: 6 }}>
                      {sendingTest ? (
                        <><div style={{ width: 14, height: 14, border: "2px solid rgba(255,255,255,0.3)", borderTopColor: "#fff", borderRadius: "50%", animation: "spin 1s linear infinite" }} /> Sending...</>
                      ) : "📤 Send Test Email"}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div style={{ padding: 60, textAlign: "center" }}>
          <div style={{ width: 64, height: 64, borderRadius: 16, background: "#f8f9fa", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 16px" }}>
            <span style={{ fontSize: 28, opacity: 0.3 }}>📧</span>
          </div>
          <h3 style={{ fontSize: 16, fontWeight: 700, color: "#b0b8c4", margin: 0 }}>Select a Template</h3>
          <p style={{ fontSize: 13, color: "#d0d7de", marginTop: 4 }}>Click a tab above to start editing</p>
        </div>
      )}
    </div>
  );
}
