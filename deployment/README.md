# Production deployment

Deployed 15 October 2026 to https://ticket.cinica.org on 177.7.49.2.
Superadmin: https://ticket.cinica.org/superadmin

## Server layout

- Application: `/opt/ticketflow/app`
- Dedicated Node.js 22.23.3 runtime: `/opt/ticketflow/runtime`
- API service: `ticketflow.service`, loopback port 5017
- Dedicated MariaDB service: `ticketflow-db.service`, loopback port 3317
- Database files: `/var/lib/ticketflow-db`
- Database socket: `/run/ticketflow-db/mysql.sock`
- Database configuration: `/etc/ticketflow/mariadb.cnf`
- App configuration: `/opt/ticketflow/app/backend/.env` (root:ticketflow, 0640)
- Uploads: `/opt/ticketflow/app/backend/uploads` (ticketflow owns this directory)
- Nginx site: `/www/server/panel/vhost/nginx/ticket.cinica.org.conf`
- Certificate: `/etc/letsencrypt/live/ticket.cinica.org/`

The existing server-wide database and other websites were not reconfigured.
The app's database user can manage `ticketflow_prod` and its `tf_` organizer databases on the dedicated instance. Organizer sites use `/o/{slug}`; wildcard DNS is not required.

## Credentials and configuration

Fresh database, JWT and encryption secrets were generated on the server. The initial superadmin login is stored in `/root/ticketflow-superadmin-credentials.json` with owner-only access. No production passwords are stored in this repository.

Public branding, policies, social links and the three configured event packages were imported. Sample events, bookings and old login accounts were not imported. The internal legacy workspace is a compatibility record, with no organizer login, events or orders.

SMTP credentials, Razorpay keys/webhook secrets and private customized email templates were not copied. Configure the production SMTP and payment settings in superadmin before accepting payments or sending mail. Built-in email templates are available. No live charge or email-send test was performed.

## Operations

```sh
systemctl status ticketflow ticketflow-db
journalctl -u ticketflow -n 100 --no-pager
systemctl restart ticketflow
/www/server/nginx/sbin/nginx -t
```

Both services are enabled at boot. Certbot has automatic renewal configured; the deploy hook reloads nginx after renewal. Keep the database, uploads and `.env` encryption key backed up together; losing the key prevents reading saved encrypted settings. No off-server backup destination has been configured.

Before replacing application files, take a database dump through the dedicated socket and preserve uploads and `.env`. Build the frontend locally; production serves the built files. When packaging on macOS, exclude resource-fork metadata:

```sh
COPYFILE_DISABLE=1 tar --no-xattrs -czf /tmp/ticketflow-release.tgz \
  --exclude=node_modules --exclude=.env --exclude=backups \
  --exclude=tests --exclude='*.log' --exclude='._*' \
  backend shared frontend/dist
```

Do not rerun `bootstrap-production.py` on an existing deployment or run the demo seeder in production. For updates, use the dedicated runtime and run `node saas/migrate.js` from the backend directory before restarting the API.

## Deployment verification

- Valid HTTPS certificate and HTTP-to-HTTPS redirect.
- Superadmin login verified in the live browser.
- Overview, settings, payment configuration, booking payments, withdrawals, website settings, pages, social links and packages APIs returned success.
- Pricing page shows Starter (3 events / INR 1,000), Growth (10 / INR 3,000), Business (25 / INR 10,000).
- Production contains zero events, zero orders, zero organizer logins and one new superadmin.
- API and database listen only on loopback.

These are deployment smoke checks; they do not establish that paid checkout, email delivery or every organizer workflow has been exercised in production.

## Domain update — 18 October 2026

The primary site is `ticket.cinica.org`. The previous `ticket.cinematicaexpo.com` redirects permanently with paths and query strings preserved. Keep its DNS and certificate renewal active for old links. Both names continue using the same application, accounts and database. Use the new domain for Razorpay webhook URLs and other provider callback settings; these external provider settings are not changed by nginx redirects.

Ticket-specific registration questions require tenant migration `016_ticket_registration_forms.sql`. Existing event questions remain the default until an owner saves separate questions for a ticket type. No historic booking snapshots are rewritten.

The 18 October ticket-fields release backup is `/root/ticketflow-backup-before-ticket-fields-20261018/` on the server (code, private database dump and previous redirect config). Tests passed in disposable databases: registration integration (6 scenarios), payment-flow regression (9 scenarios), registration unit tests and frontend attendee tests. Browser QA saved separate ticket questions and completed a mixed booking; production checks were read-only.

## Organizer-defined attendee fields — 18 October 2026

Registration forms can now define the attendee's full name, email and phone alongside other questions. Each field can be required, optional, conditional or removed independently per ticket type. New empty forms have no fixed attendee contact inputs. Existing saved legacy forms retain their checkout behavior until an organizer saves them through the updated editor, where their former contact fields are editable. The buyer's booking contact remains separate for receipts and payment recovery.

The first completed Full name / Email address / Phone number fields populate the attendee identity, ticket name and optional confirmation recipient. Missing names are labeled “Attendee 1”, etc.; missing attendee emails do not create mail recipients. Validation uses the saved form and visible answers, never client-supplied identity shortcuts. Form versions prevent stale checkouts; historical booking snapshots remain unchanged. The form limit is 43 fields to accommodate conversion of the previous 40-question form plus its three contact fields.

No schema migration or production form data rewrite is required. Rollback backup: `/root/ticketflow-backup-required-fields-20261018/` (previous deployed code/assets and private database dump). Verification: 6 unit tests, 7 registration integration scenarios, attendee/payment/mail regression, frontend rendering/payload assertions, production build, and a local browser booking with required name and optional attendee email/phone left empty. Browser fixtures use disposable databases, not the live organizer account.

## Pass-specific email templates — 18 October 2026

Organizers can create custom CKEditor email designs and choose one independently in each ticket type's **Confirmation email template** selector. An unassigned or inactive custom template falls back to the default booking confirmation. The buyer retains a booking receipt; an assigned custom email is generated separately for every issued ticket and goes to its attendee email, falling back to the buyer when omitted. Editing the default template to include attendee/ticket tokens also enables individual messages.

The editor includes a pass selector for registration-field insertion and sample previews. `{{ticket}}` inserts a personalized ticket block with a valid check-in QR; `{{ticket_qr}}` inserts only the QR; `{{registration_fields}}` inserts all saved answers. Individual fields use `{{field_<field-id>}}`. Subject/body substitutions are escaped, uploaded answers expose filenames only, and inline QR images use CID attachments. This is an email ticket block, not a PDF attachment or a rendering of the pass's print-layout design. Existing booking links still open the normal ticket view.

Migration `017_ticket_email_templates.sql` adds assignment/link columns and immutable email snapshots for reservations, issued tickets and outbox jobs. Payment completion copies the reservation snapshot; template edits after checkout do not change that booking's email. Delivery requires a paid booking. Existing per-recipient uniqueness and explicit retry behavior prevent duplicate enqueueing. Disabling a template before delivery stops queued messages for that template.

Deployed after backup to `/root/ticketflow-backup-ticket-emails-20261018/`, including the prior app, private database dump and previous challenge submission URLs. The supplied Google Form URL was saved to Challengers and Pro Challengers. No custom production template was created or assigned, no email was sent, and the event remains draft with all five passes off sale. Organization SMTP is disabled with no host configured; configure it before email delivery.

Validation: disposable database integration covered tenant isolation, mixed passes, separate guests sharing an address, optional attendee email fallback, dynamic field values, QR attachments, pending payments, repeated payment capture, saved snapshots, disabled-template fallback, edited defaults and explicit delivery retry. Transport and payment provider were simulated. Unit tests cover escaping and token validation; attendee/editor frontend checks and production build passed. Browser QA saved a custom template and a pass assignment and checked the live personalized preview. Production API checks verified both challenge field sets and previews without creating bookings; the new frontend assets return HTTP 200.

## Public event status refresh — 18 October 2026

The organizer event was correctly saved as published, but already-open public pages only fetched events when first mounted. Event home/list/detail pages now refresh on tab focus, visibility return, organizer-scoped cross-tab save notifications and every 30 seconds while visible. Event and ticket-type mutations emit notifications only after a successful save. Superseded requests are aborted and ignored; ticket detail refreshes preserve still-valid quantities and clear the event when it becomes unavailable. Public event API responses use `Cache-Control: no-store`.

Backup: `/root/ticketflow-backup-event-refresh-20261018/app-before.tgz`. No production event statuses, sales switches, bookings or credit balances were changed. Targeted refresh, existing site refresh and ticket-selection tests passed; the production build passed. The broader pre-existing customer-pages suite stops on an unrelated package-button assertion (`Buy Saved Starter` versus `Add 3 events`), so it is not counted as passing for this release.

Browser verification used a disposable API fixture: the same open homepage showed an event after publishing without navigation/reload, and an open detail page changed to unavailable after unpublishing. Live checks confirmed event 1 remains published, the event API is no-store, and the new build is served over HTTPS.

## Platform event catalog and live updates — 18 October 2026

The main `/events` page previously queried only the compatibility workspace database. It now lists published, unarchived events from active organizations using public card fields only, organizer-specific full-navigation links and composite card keys. Search/category/city filters apply across those databases; results are capped at 100, with up to four tenant reads in parallel. Organizer catalogs retain their existing tenant scope.

Public `/events/stream` endpoints send empty invalidation messages after successful organizer event/ticket-type mutations. The platform receives all notices; organizer sites receive their own. Browsers refetch immediately and reconnect automatically; focus and 30-second polling remain fallbacks. Stream responses disable nginx buffering and send 15-second heartbeats. Notifications are in-process for the current single Node service; a future multi-process deployment needs shared pub/sub. No schema or live event data change was needed.

Backup: `/root/ticketflow-backup-public-catalog-20261018/app-before.tgz`. Verification: catalog filtering/projection/link-collision tests, notification scoping/error/cleanup tests, browser refresh and link rendering tests, and frontend build passed. An isolated browser fixture confirmed published events appeared and disappeared immediately through the actual stream without navigation/reload. Live HTTPS checks verified the main listing, search, ₹999 minimum price, organizer destination and unbuffered stream handshake. The browser showed Cinematica Expo 2026 on the main catalog and its link opened the organizer event.

## Hide disabled ticket options — 18 October 2026

Public event responses now exclude inactive ticket types as well as archived ones. The ticket-options renderer also hides inactive/paused types defensively, and selection validation ignores them. Enabled scheduled and sold-out tickets retain their availability labels. Admin records, issued tickets and manually authored event descriptions are unchanged. Existing live update notices remove or restore public options after a sales switch is saved.

Backup: `/root/ticketflow-backup-hide-disabled-passes-20261018/app-before.tgz`. Isolated public API tests covered disabling/re-enabling and archived/scheduled/sold-out behavior; frontend rendering/selection tests and production build passed. Deployment verification compares public IDs against active admin types without changing production ticket data.

## Ticket editor link-field removal — 18 October 2026

Removed the custom-email instructional paragraph and the Submission form link / Guidelines link inputs from the ticket editor at the user's request. The confirmation email-template selector remains. Editor saves omit both URL properties so existing values are preserved; email rendering and saved links are unchanged pending the user's placement instructions. Ticket editor regression assertions and production build passed. Frontend-only backup: `/root/ticketflow-backup-ticket-editor-links-20261018/frontend-before.tgz`.

## Email fields and PDF attachments — 18 October 2026

The organizer email editor now has readable field buttons, pass-specific registration fields, inline ticket/QR previews, an optional personalized ticket PDF, and uploaded PDF attachments with an in-page PDF viewer. The ticket PDF checkbox or `{{ticket_pdf}}` token enables attendee-specific confirmation delivery; `{{ticket}}` inserts the inline ticket, and `{{attachments}}` lists attachment names. Uploaded PDFs are attached regardless of whether their names are inserted into the message. Save the custom template and assign it to the relevant pass.

Uploads are limited to three PDFs, 5 MB each and 10 MB combined. Private immutable files are stored under `backend/private/email-attachments/{organization-id}` and accessed only through authenticated tenant-scoped routes. Include this directory in ongoing backups, alongside the database and encryption key. Files remain available for queued booking snapshots when removed from a later template revision. The service permits writes to the private directory; Nginx serves `.mjs` PDF viewer workers with the JavaScript MIME type. No database migration is required.

Generated PDFs use a standard printable layout with organizer name, email accent color, attendee full name, event details, ticket code, QR and registration answers. They do not reproduce the separate visual ticket-design gallery layouts. The PDF preview is marked invalid for admission. PDFKit and an OFL-licensed Noto Sans font generate the attachment; PDF.js renders previews without relying on a browser PDF plugin.

Backup: `/root/ticketflow-backup-email-attachments-20261018/` (prior app, private database dump, service and Nginx config). Checks passed: 15 targeted unit tests; isolated mixed-pass booking/payment/email integration with captured mail, correct per-attendee ticket PDFs, uploaded bytes, immutable snapshots, retries, invalid-file rejection and cross-tenant access denial; production build; browser field insertion and both PDF preview types. Live login, seven Challenger registration fields, rendered preview and generated PDF passed. Production templates, pass assignments and event sales switches were not changed. No real emails were sent. Organizer SMTP remains disabled with no host configured.

## Selected ticket design in PDF — 18 October 2026

Supersedes the earlier standard PDF layout: both email ticket attachments and email-editor PDF previews now use the same `DesignedTicket` / `ComposedTicket` React components and CSS as issued tickets. Preview resolves the selected pass's active ticket design (or its default); delivery uses each issued ticket's immutable `design_snapshot`. Ticket layout, colors, branding, uploaded imagery, visibility settings, pass name, price and QR are retained. Preview QR codes remain invalid for admission. Existing bookings preserve their original designs when a pass is changed later.

`npm run build` in frontend now also builds the server renderer into `backend/generated/ticketDocument.cjs`; include this generated file in backend deployments. Runtime uses `puppeteer-core` plus packaged `@sparticuz/chromium`, embedded Inter / Plus Jakarta Sans fonts with their OFL licenses, and the shared frontend markup. Ubuntu requires `libnspr4` and `libnss3` (installed). Each render uses an isolated headless process, disables page scripts, blocks outbound resource requests, and embeds platform-uploaded images from local storage. Arbitrary external image URLs are not fetched. Local development can use `TICKET_PDF_CHROME_PATH`; macOS defaults to the installed Google Chrome binary. PDFKit is no longer required. The multipart PDF-upload handler explicitly restores authenticated organizer context after receiving a larger streamed file.

Backup: `/root/ticketflow-backup-selected-design-pdf-20261018/app-before.tgz`. Validation: 18 targeted unit tests, all 100 current plus 80 legacy ticket-rendering assertions, the mixed-pass payment/email integration with real PDF buffers and captured transport, and visual checks of horizontal / portrait generated PDFs. Integration checks distinct selected designs and preserved issued-design snapshots after reassignment. The renderer passed a staged test under the production service user, followed by live API generation for all five passes. No production designs, bookings, template assignments or sales switches were changed, and no real email was sent. All five passes currently have no custom ticket design assigned and therefore use the default classic layout.

## Visible attachment previews — 18 October 2026

The email preview now shows its attachment list above the message instead of beneath a tall iframe. Ticket PDFs and uploaded PDFs appear as separate named buttons with a count; clicking either opens its actual PDF. A template with no attachments explicitly says so. The list follows current edits immediately, including unsaved uploads/removals and the ticket-PDF token; the preview panel scrolls within shorter screens. The user's long-open browser tab was still running the pre-attachment editor; it was refreshed to the current release. Existing saved templates had no attachments or ticket-PDF flag enabled, and no custom template was saved.

Backup: `/root/ticketflow-backup-attachment-preview-20261018/frontend-before.tgz`. The attachment preview component checks, production build, isolated mixed-pass email integration and browser checks passed. Browser QA verified a ticket PDF and uploaded Guidelines.pdf together in the list and opened both. No production attachment was invented/uploaded and no emails were sent.

## Uploaded PDFs on default booking emails — 18 October 2026

Booking confirmed, cancelled and refunded retain PDF upload/remove/preview controls and their attachment list. Ticket-PDF controls and inline ticket/QR insertion buttons are now shown only for custom templates; default empty-state copy points to file upload. Existing template content and attachments are preserved. Fixed the test-email endpoint to generate an inline QR attachment only when the message actually contains a ticket/QR token, matching automatic delivery.

Backup: `/root/ticketflow-backup-default-email-files-20261018/app-before.tgz`. All three default templates passed isolated upload/save/preview/test-send and automatic delivery tests, asserting exactly the uploaded PDF bytes and no generated ticket PDF or QR file. The full mixed-pass payment/email integration, attachment-preview checks and production build passed. No live templates or files were changed and no real emails were sent.

## Ticket PDF for default confirmation — 18 October 2026

Booking confirmed now exposes the ticket-PDF checkbox, actual-design preview and ticket/QR insert fields alongside file uploads. Custom templates retain the same controls; cancellation and refund templates retain uploads only. Enabled the saved Cincathon Expo booking-confirmed template's ticket-PDF option at the user's request. Existing per-pass custom-template assignments remain authoritative. Each attendee using the default confirmation gets a personalized PDF; the buyer also receives the separate booking receipt. SMTP still must be enabled for delivery.

Backup: `/root/ticketflow-backup-confirmation-ticket-pdf-20261018/frontend-before.tgz`. Full isolated email/payment integration passed, including a default confirmation with both uploaded PDF bytes and the attendee's selected-design PDF, plus the separate buyer receipt. Unit checks, attachment preview checks and production build passed. No real emails were sent.

## Registration input hints — 18 October 2026

Registration text, name, email, phone, number, URL and multiline fields now show an automatic placeholder when no custom placeholder is configured. Dropdowns use a field-specific empty prompt. Optional defaults include “(optional)”; organizer-authored placeholders remain authoritative. The same renderer serves checkout and organizer form previews. Legacy attendee contact inputs also gain hints. Visible labels, required attributes, help text, saved forms and answers remain unchanged. Native date/time/file and choice controls retain their native guidance.

Backup: `/root/ticketflow-backup-input-hints-20261018/frontend-before.tgz`. Checkout rendering/payload tests passed, including default hints, custom overrides, required/optional controls and dropdown prompts. Production build passed; public Explorer checkout visually verified after deployment. No booking was created.

## Shared platform event links — 18 October 2026

Fixed `/events/cinematica-expo-2026` returning “Event not found” on the main platform while the organizer event was published. The platform detail endpoint now resolves a unique published, unarchived event from active organizers when there is no published compatibility-workspace match. Every ticket and registration-form read runs in the resolved organizer database. Ambiguous cross-organizer slugs return a choice-directed error instead of selecting an arbitrary organizer; existing scoped catalog links remain unambiguous.

Platform event pages retain the main website presentation. Continue to booking opens the owning organizer's checkout with all selected quantities, and direct platform checkout links resolve to the same scoped checkout before rendering a booking form. Organizer event pages and checkout remain scoped to their own account. There are no booking, payment, event-content or schema changes.

Backup: `/root/ticketflow-backup-platform-event-link-20261018/` contains the previous routing files, frontend build and private database dump. Only the two changed backend files and rebuilt frontend assets/index were deployed; previous hashed assets were retained for existing browser tabs. Regression tests passed for platform resolution, matching organizer details, form/ticket isolation, disabled passes, missing/draft/archived/suspended events, duplicate slugs and legacy URL precedence. Frontend ticket-selection and checkout-destination tests and production build passed. Live API equality checks and browser verification passed: the platform event opens, selecting two Explorer and one Creators pass reaches the organizer's three attendee forms, and the organizer event also reaches checkout. Online payment remains unavailable in the current live configuration; no production booking, email or charge was created during verification.

## Attendee-only checkout and organizer booking details — 18 October 2026

Removed the separate Booking contact inputs, their copy-to-attendee button and unused styles. Checkout now posts `contact_source: attendee`; the server derives the order contact from the first validated attendee with an email, falling back to the first attendee when no email was collected. Identity comes from the organizer's saved form definitions and submitted answers inside the booking transaction, never client-supplied summary fields. Each attendee retains their own name, contacts, answers, uploads and ticket snapshot. Optional or uncollected contacts remain blank; no recipient is invented and personal email jobs without an address are explicitly skipped. Older clients using separate contacts retain compatibility.

The organizer booking detail now labels the summary Contact details, opens each attendee's saved registration answers by default, and includes phone numbers for pending attendees. Existing orders are not rewritten. Tenant scoping and attachment authorization remain unchanged.

Backup: `/root/ticketflow-backup-attendee-checkout-20261018/app-before.tgz`. Registration integration passed 8 scenarios, including attendee-only bookings, forged summary identity rejection, optional contacts, historical answers, stale forms and cross-organizer denial. The expanded suite waits for the normal booking rate window rather than weakening production limits. Mixed-pass payment/email integration passed, including attendee-derived contacts through reservation/capture, ticket PDFs, uploads and absent-email handling. Frontend checkout/order rendering and payload checks, required-field unit tests and production build passed. Browser QA checked saved individual contacts and expanded answers using disposable local data; live checkout shows only pass-specific attendee inputs. Test fixtures were cleaned up; no production booking or real email was created.

## Organizer event URL — 18 October 2026

The event workspace displays the full organizer-scoped public event URL beneath event actions. Copy link provides success/error feedback; Open event uses the same URL for published, unarchived events. Draft/hidden events retain a shareable address with a publication notice. URLs use the current origin and existing tenant route prefix, and wrap on narrow screens.

Backup: `/root/ticketflow-backup-event-url-20261018/frontend-before.tgz`. Frontend build and diff checks passed. Live browser verified the full Cincathon Expo event URL, successful copy feedback and the correct public event destination. No event data, sales switches or bookings changed.

## Organization website URL on dashboard — 18 October 2026

Each organizer dashboard now displays its full website address below the heading, with Copy link and Open website actions. The address uses the active organization's route prefix and current origin, matching the existing website navigation. URLs wrap on narrow screens; clipboard failures offer manual copying.

Backup: `/root/ticketflow-backup-dashboard-url-20261018/frontend-before.tgz`. Production build and diff checks passed. URL checks covered two distinct organizer slugs and the default host. Live Cincathon Expo dashboard displays its correct website URL and successful clipboard feedback. No database changes.

## Public experience section layout — 18 October 2026

Replaced the narrow plain-text description with full-width structured reading: numbered pass-and-price headings become individual cards, bullet benefits and exclusions become semantic lists, and the saved VIP dinner section receives a distinct panel. Desktop uses two columns; widths below 800px stack cards. Ordinary organizer descriptions remain text paragraphs, and all content is escaped by React. The renderer uses the saved description without changing event content, ticket prices, availability, or bookings.

Backup: `/root/ticketflow-backup-experience-layout-20261018/frontend-before.tgz`. Description rendering checks passed for saved headings, bullets, exclusions, dinner content, ordinary text and HTML escaping. Production build passed. Live browser verified all five Cinematica pass sections and the VIP dinner highlight. Screenshots: `event-experience-cards-live.png` and `event-experience-vip-live.png`.

## Per-event public page themes — 18 October 2026

Added Classic, Cinema, Poster and Editorial themes to Create/Edit event. The visual selector uses the current event banner/title, and full-page previews render the same EventPageView component as the public site, with booking interactions disabled. Use this theme updates the form selection; Save event persists it. Previewing never updates production content. Classic preserves the existing layout; Cinema uses dark/gold colors, Poster shows the complete banner above the details, and Editorial uses a split cover and serif headlines. Responsive rules retain usable cards and booking controls. Event emails and issued-ticket designs are separate.

Migration `018_event_themes.sql` adds `events.page_theme` with Classic as the default. Applied to the platform compatibility workspace and existing active/suspended organizers; new organizers receive it through normal provisioning. Backend validates theme IDs using shared/eventThemes.json, persists them per event and exposes them through existing scoped/public APIs. Partial updates retain the selection. Admin event detail includes the same availability fields as the public route for accurate previews. Existing event-content notifications refresh the selected public layout after saving.

Backup: `/root/ticketflow-backup-event-themes-20261018/app-before.tgz` plus private per-database event snapshots. All four themes passed disposable API tests for defaults, creation, update/reload, public/platform readback, invalid values, authentication, organizer isolation and unchanged ticket availability. Shared renderer tests passed for actual event content, cart totals, hidden tickets and unknown-theme fallback; description and ticket-editor checks and production build passed. Live browser verified Cinema, Editorial and Poster previews, selection via Use this theme, dismissal and Classic remaining saved after reload. No live theme was changed on the user's behalf, bookings created or emails sent. Temporary test databases were cleaned up and the test database service stopped.

## Six additional event themes — 18 October 2026

Added Aurora, Summit, Festival, Gala, Blueprint and Gallery, bringing the shared theme catalog to ten. New styles include centered purple covers, a blue split layout, coral/lilac festival styling, an ivory framed banner, navy/cyan technical styling and a white artwork-focused layout. Each has a matching gallery thumbnail and uses the existing full-page preview and per-event save flow. Existing selections remain unchanged. No schema migration was needed; the API was restarted to load the expanded validation catalog.

Backup: `/root/ticketflow-backup-more-themes-20261018/app-before.tgz`. All ten themes passed shared-renderer and isolated API persistence/public/isolation checks with unchanged ticket data. Production build passed. All six new previews were visually checked using the live event banner and content; no production selection was saved. Test databases were cleaned up and the isolated database service stopped. Preview screenshot: `event-theme-festival-preview.png`.

## Premiere event composition — 18 October 2026

Added Premiere as a new first gallery choice while retaining all ten existing themes in their original relative order. It uses a dedicated shared public/preview hero: full uncropped event artwork beside the headline, an availability-aware pass link, saved starting price and a date/venue/organizer strip. The body has two-column pass cards, a contrasting booking summary and full-width visit details. Narrow layouts stack the hero, cards and facts; absent artwork and unavailable tickets have honest fallbacks. Existing theme markup and selections remain unchanged.

Backup: `/root/ticketflow-backup-premiere-theme-20261018/app-before.tgz`. Shared-renderer tests cover all eleven themes, unchanged old theme IDs, actual event/ticket content, no-art/no-sale fallbacks and cart totals. Isolated API tests passed saving and reading all themes across organizer and public routes, with invalid-input rejection and tenant isolation. Production build passed. Live preview visually verified the complete Cinematica banner, actual event metadata, pass cards and booking panel. No live event theme was selected or saved; no bookings or messages were created. Test databases cleaned up and isolated server stopped. Screenshots: `premiere-event-theme-live.png`, `premiere-ticket-cards-live.png`.

## Four showcase event themes — 18 October 2026

Added Marquee, Atelier, Horizon and Pulse, bringing the catalog to fifteen while preserving all eleven previous IDs and their relative order. A shared ShowcaseHero renders real event metadata and availability-aware links in four compositions: oversized orange masthead with side guide, burgundy framed invitation, centered blue artwork cover with inset details, and lime poster grid. Each has coordinated pass styling and a matching admin thumbnail. Missing artwork and unavailable tickets use explicit fallbacks; responsive rules stack the layouts. Horizon reserves space beneath the image so its details panel never covers banner content.

Backup: `/root/ticketflow-backup-showcase-themes-20261018/app-before.tgz`. All fifteen themes passed renderer and disposable API persistence/public-route/isolation checks, preserving actual ticket availability and cart totals. Production build passed. Live previews visually checked all four themes with Cinematica's saved banner and content, plus Pulse ticket controls. Classic remained the saved selection; no live event was updated, bookings created or emails sent. Temporary databases cleaned up and isolated database service stopped. Screenshots: `event-theme-marquee-live.png`, `event-theme-atelier-live.png`, `event-theme-horizon-live.png`, `event-theme-pulse-live.png`.

## Checkout follows the event theme — 18 October 2026

Checkout now resolves the saved event theme from the same shared catalog as the public event page. Extracted the fourteen non-Classic palettes into eventThemeTokens.css so both pages share colors. Added checkout-specific styles for headings, attendee inputs and placeholders, focus indicators, cards, payment controls and the booking summary across all fifteen choices; Classic retains its original appearance. Event banner images remain fully visible. The existing event-change stream and focus/polling refresh update only the theme while checkout is open, preserving form definitions, entered attendee values, cart and pending payment data.

Backup: `/root/ticketflow-backup-checkout-theme-20261018/app-before.tgz`. Checkout-theme tests cover all fifteen choices, unknown-theme fallback, required fields, saved values, totals, theme-only refresh and pending-payment actions. Existing attendee and event-theme tests and the production build passed. Targeted lint reported only existing effect/dependency warnings. Live browser verified Cinema styling, editable attendee inputs, placeholders, full banner, and the Explorer Pass total of INR 999; entered text remained after background refresh. No production booking, payment or theme change was submitted. Screenshot: `checkout-cinema-theme-live.png`.

## Organizer SMTP and complete email-template checks — 18 October 2026

Configured Cincathon Expo's supplied Gmail SMTP account using port 465 with TLS/SSL and encrypted password storage. Verified authentication before enabling organizer delivery. Platform SMTP settings were not changed.

On explicit request, sent 22 marked test messages to the user's designated recipient: one SMTP test, three saved booking notifications, five unsaved custom drafts (one per pass), and thirteen entries from the older email library. All 22 were accepted by the SMTP server; no send failed. Confirmed-booking preview generated a ticket PDF. Each custom draft exercised pass registration placeholders, inline ticket QR, generated ticket PDF and an uploaded test PDF. Preview PDFs passed signature/size checks. No custom template or pass assignment was saved, no booking/payment was created, and the temporary uploaded test PDF was removed. Saved Studio templates were identical before and after. SMTP acceptance does not independently confirm inbox placement.

Found and fixed older-library test sends that left subject placeholders unresolved and lacked a test prefix. Subject fields now resolve, subjects are prefixed [TEST], recipients are validated, and errors refer to organizer SMTP settings. Focused email-library and SMTP tests passed (5 tests). Backup: `/root/ticketflow-backup-email-test-20261018/emailTemplateController.js`. Detailed private server report: `/root/ticketflow-email-delivery-check-20261018.json`.

## Cinematica Expo education coupon

`CINICAEDU` is an event-scoped fixed coupon on the published Cinematica Expo 2026 event. Migration `031_per_ticket_coupon.sql` adds two opt-in coupon fields: `fixed_per_ticket` applies the fixed discount to each eligible pass, and `tax_free_unit_max_minor` exempts only eligible passes at or below the discounted unit-price ceiling. Existing coupons default to per-booking pricing and no tax exemption.

For this coupon the discount is ₹500 per Explorer or Creators Pass; the ceiling is 49,900 paise. One Explorer and one Creators together quote ₹1,677.82 including ₹179.82 GST. Disable the code in the organizer’s coupon manager to stop the promotion without changing ticket prices or tax profiles.

## Student details for CINICAEDU

Migration `032_student_coupon_fields.sql` adds `require_student_fields` on coupons and the `event_student_registrations` registry. Enabled only on Cinematica Expo's `CINICAEDU` coupon, scoped to Explorer and Creators. Applying it displays required College name and Student ID fields for every eligible attendee; other passes, other coupons and no-code checkout are unchanged. Removing the code hides these fields. Organizers can manage the requirement using the coupon editor's “Require college name and student ID” checkbox.

Student IDs are trimmed, case-insensitively unique per event, and cannot be reused across the two passes, within a cart, or in concurrent bookings. Validation and the unique database constraint run inside the order transaction. Paid/refunded bookings retain their student and Udyam identity claims; expired unpaid reservations release them so abandoned checkout cannot permanently block an identity. College and student ID are saved as attendee answers for booking review. These are self-declared details, not independently verified student credentials.

Student identities do not enter pricing tokens: applying the coupon before entering the details still permits a correctly priced booking. Existing bookings are not changed. Prices and the per-pass tax threshold remain as documented above.

Verification: live quotes; desktop/mobile checkout with two Explorer attendees, a Creators attendee and an excluded Day Pass; coupon removal; existing checkout-attendee tests; `node tests/studentCoupons.integration.js` against an isolated temporary MariaDB instance. The integration test covers required fields through HTTP, transaction rollback, quote-to-booking consistency, stored answers, case-insensitive duplicates, database uniqueness, concurrent bookings, no-code checkout and event scoping. It creates and drops a unique `tf_student_test_*` database and requires test-database CREATE/DROP permissions. No production booking, payment or email was created by verification.

Pre-change source and database backups: `/opt/ticketflow/releases/student-fields-20261119/before/`. For rollback, disable the requirement and restore the source archive, rebuild the frontend, then restart the API; preserve the student registry and existing attendee answers.

### Required student fields and coupon-only checkout

College name and Student ID now have explicit required labels and reject blank or whitespace-only input. The requirement remains limited to CINICAEDU's Explorer and Creators attendees. Applying any coupon disables Udyam entry and its Clear control, removes certificate prompts and discount-status messages, and excludes Udyam values/certificates from the booking payload. Removing the coupon restores ordinary Udyam entry.

Verified with the checkout-attendee tests, isolated student-coupon booking integration (including whitespace rejection and refusal to combine coupon/Udyam discounts), and desktop/mobile live checkout. CINICAEDU's combined Explorer + Creators total remains ₹1,677.82. No production booking or payment was created. Source and built-frontend backup: `/opt/ticketflow/releases/coupon-required.1GvYVr/before/app.tgz`.

### Visibly disabled Udyam inputs

With a coupon applied, each Udyam input is natively disabled, labelled disabled, and muted with a not-allowed cursor. Its placeholder no longer invites number entry. The certificate and Udyam discount-status prompts remain absent; removing the coupon restores entry.

Verified through the public HTTPS endpoint without an origin resolver override: Explorer alone, Creators alone, and both together reject focus and typing into Udyam. Required college/student fields and totals of ₹499.00, ₹1,178.82 and ₹1,677.82 remain correct. Desktop/mobile screenshots and the checkout-attendee regression suite passed; no booking or payment was submitted. Reload an already-open checkout to load the new bundle. Backup: `/opt/ticketflow/releases/udyam-disabled.BLX0zV/before/frontend.tgz`.

### CINICAEDU extended to Day Pass

Day Pass now qualifies for ₹100 off its current ₹499 offer price, giving a tax-free ₹399 total. Explorer and Creators retain their ₹500 discounts. CINICAEDU's revision was advanced to invalidate stale quotes; other coupon settings and existing reservations remain unchanged.

Migration `033_coupon_ticket_discounts.sql` adds nullable `fixed_ticket_discounts_minor` JSON overrides for fixed-per-ticket coupons. The Day Pass override is 10,000 paise; other eligible passes use the default coupon amount. The mapping is preserved by ordinary coupon-editor updates.

College name and Student ID are required for every discounted Day Pass attendee. The existing event-wide student registry also covers Day, so IDs already used for Explorer or Creators cannot claim Day, and vice versa. Verification covered missing/blank fields, duplicate IDs within and across bookings, concurrent requests for all three passes, stored attendee answers, offer-price calculations, quantities and unchanged ineligible passes in an isolated database. Public desktop/mobile checkout showed Day at ₹399 and one of each eligible pass at ₹2,076.82; removing CINICAEDU restored Day to ₹499 and removed its student fields. No production booking, payment or email was created.

Backup and deployed source: `/opt/ticketflow/releases/cinicaedu-day.Mq9JI1/`. Migration 033 was applied to both existing tenant schemas; no frontend rebuild was needed because student-field eligibility comes from the coupon quote.

### Organizer booking notice

Site settings gain an optional `booking_notice` (up to 240 characters, empty by default). Organizers edit it under **Website & branding → Booking notice**; the platform's own branding page does not show it. When set, it renders as a highlighted `role="note"` beside ticket selection on the event page and directly above the payment button at checkout. Empty settings render nothing, so other organizers are unaffected.

Cinematica Expo is set to: “All ticket bookings are final. Tickets cannot be cancelled, exchanged or refunded once booked.” No other brand setting changed. The organizer admin's own cancel/refund actions are unchanged.

The organizer's published **Ticket Cancellation Policy** and **Ticket Refund Policy** pages still describe cancellation with a full refund before the event start time, and checkout links to them directly below the notice. Those pages are organizer content and were not modified; reconcile them with the new notice.

Verified live on the event page and checkout (notice immediately precedes the payment button). Backup: `/opt/ticketflow/releases/booking-notice.oMZTOv/before/`.

### Event banner on the platform homepage

The homepage “On the calendar” cards now show each published event's banner above its title, date and venue. The public catalog (`GET /api/events`) returns `banner_small`, the organizer's lightweight `-760.webp` variant when that file exists; cards fall back to the full `banner_image`. Events without a banner keep the previous compact row, and up to three events are listed. Clicking the card or banner opens the event.

Verified live at 390 px and 1440 px: the banner spans the card width, the text row is inset 14 px, and there is no horizontal overflow. Backup: `/opt/ticketflow/releases/home-banner.YZHDpU/before/`.

### Ticket card hints

Event-page pass cards no longer display “Up to N per booking”. Each card's hint now lists only what still applies: day validity, a minimum per booking when set, or sales/unavailability status, and the line is omitted entirely when there is nothing to show. The per-booking maximum itself is unchanged and still enforced by the quantity control. Verified live on Cinematica Expo 2026: the text is absent from all passes and the Day Pass hint reads “Valid for 1 day · choose the day at checkout”. Backup: `/opt/ticketflow/releases/ticket-hint.fHyXGB/before/`.

## Public API privacy — 27 November 2026

Public event lists and details use explicit field allowlists. Sold totals, revenue, capacity, remaining stock, internal notification addresses and template assignments are not public API fields. Public pages retain prices, per-booking limits and sale status; stock is checked authoritatively when quoting and reserving.

Booking references identify bookings but no longer authorize reads. `GET /api/o/{slug}/bookings/{ref}` requires `x-booking-access`, a 30-day signed capability bound to one organizer and booking, using a purpose-separated key derived from `JWT_SECRET`. The same restriction applies to `/api/bookings/{ref}`. Checkout/verified-payment responses return the capability; new booking emails include it in the URL fragment so it does not enter HTTP access logs. The browser removes the fragment and stores access only in its tenant-scoped session.

Old reference-only links open a recovery screen. Customers can request a new private link with their booking reference and booking email. Recovery is rate-limited and returns the same response for matching, unknown and mismatched details; delivery goes only to the recorded booking contact. Bookings without an email require organizer assistance. Suspended organizers retain booking recovery, not new sales. Do not forward private links or QR tickets.

All API responses are `Cache-Control: no-store`; unexpected server errors no longer expose database internals. Organizer and platform authentication remain separate from booking capabilities. No database migration or existing booking rewrite is required.

Targeted regression: `node tests/publicApiSecurity.integration.js` against an isolated MariaDB listener on port 13317 (never the production database), plus frontend `node tests/public-privacy.mjs`, `node tests/checkout-attendees.mjs` and `node tests/checkout-themes.mjs`. The integration fixture captures SMTP and simulates Razorpay; it must not send real email or collect payments.

## API authorization and checkout hardening — 27 November 2026

Organizer/scanner and platform sessions now require purpose-specific JWT audiences, an issuer, HS256 and a credential stamp bound to the current password hash. Password changes invalidate previous sessions immediately and return a replacement token for the current browser. Password changes use the same 12-character/72-byte policy as account creation and compare-and-swap the stored hash. Existing admin, scanner and platform sessions must sign in once after deployment; customer booking capabilities and payment nonces are unchanged. Roles and organization membership are checked against current database records on every protected request.

Payment-link renewal locks the event, payment and order, requires an unexpired pending booking, and rotates both nonce hashes atomically. It cannot revive paid, cancelled, archived or expired orders. Non-gateway cancellation refuses archived orders, preventing duplicate inventory release. Unpaid expiry releases student/Udyam claims under the existing event lock; settled bookings retain their claims.

Customer and imported recipient values are HTML-escaped in all eleven notification layouts without recursive placeholder expansion. Button destinations require HTTP(S), email previews are sandboxed, and streamed multipart registration uploads explicitly restore organizer context before checkout continues. Private attachments remain authenticated and scoped to their organizer and order. The canonical HTTPS frontend now receives the security headers that its location-specific cache header previously suppressed, including one-year HSTS without subdomain/preload opt-ins.

Production dependency locks include maintained Multer 2.x, patched body-parser/qs, Nodemailer and sanitize-html, and the fixed follow-redirects dependency. SheetJS is pinned to its official 0.20.3 CDN tarball with lockfile integrity because the npm `xlsx` release remains vulnerable. Spreadsheet/CSV import, image upload, private PDF upload and malformed multipart handling are covered through the real HTTP routes. Run `npm audit --omit=dev` in both backend and frontend when reviewing updates; a clean advisory report is not proof of complete security.

Focused regression commands: `node --test tests/emailTemplateSecurity.test.js` and the isolated `node tests/publicApiSecurity.integration.js`. The latter exercises registered private HTTP methods, role/tenant boundaries, shared and branded login, password/session revocation, signed webhooks, private receipts, payment lifecycle races and streamed attachment isolation. SMTP and payment-provider calls are captured locally. Browser checks cover real login, password change, preview rendering and public checkout; never create test bookings or send test emails in production.

Public API paths, published event details, prices and checkout remain visible by design. Authentication protects private data and writes; hiding URLs does not provide access control. Rotate any credentials previously shared with third-party tools. These checks are regression coverage, not a guarantee against every possible vulnerability.

### Verified rollout and operational limits

The hardening release is deployed at `https://ticket.cinica.org`. Focused verification passed: 29 integration groups covering 152 protected HTTP endpoints, 15 email-rendering tests, CSV/XLSX import assertions, four frontend regression scripts and the production build. Real fixture-browser checks covered login, password rotation, sandboxed previews, checkout and private receipt recovery. Backend and frontend `npm audit --omit=dev` each reported zero known vulnerabilities at rollout.

Non-destructive production checks passed for 106 anonymous private GET routes, public field allowlists, owner/platform isolation, legacy-session rejection, booking capabilities, ticket PDF rendering and HTTPS/security headers. The live organizer page rendered correctly in a browser. Verification created no production bookings, payments, users or emails.

Rollback material remains in `/opt/ticketflow/releases/api-hardening.HQFN1D/before/`, including `source-before.tgz`, `dist-before.tgz`, the original dependency directory and Nginx configuration. The isolated security-test MariaDB instance on port 13317 and its disposable data directory were removed after verification.

Two historical expired, unpaid Udyam claims with cancelled orders and no tickets were identified but retained because production cleanup was not approved. The new expiry path releases future unpaid claims automatically. No historical booking or payment records were changed.

The historical missing `events.admin_notify_email` column and bulk-email tables are supplied by tenant migration `035_deployed_schema.sql`. Fresh-organizer tests use the migrations directly rather than patching the fixture schema.

## Private (unlisted) event pages — 30 November 2026

Events gain a listing visibility of `listed` (default) or `unlisted` (migration `034_event_visibility.sql`). An unlisted event is published, so its direct link, checkout, emails and tickets work normally, but it is excluded from organizer and platform catalogs, search results and category/city filters. Slugs are not secret: anyone holding the link can register, so share it privately. Organizers choose **Visibility → Public listing** when editing an event; admin lists mark it “Live · Private link”. Changing the visibility back to listed makes the event public again.

Ticket-type creation through the API was repaired: the INSERT omitted the `offer_price` column while supplying its value, so creating a pass from the organizer workspace failed with a column-count error.

Verification: the isolated `publicApiSecurity.integration.js` passes 34 groups, including unlisted visibility across catalogs, filters, direct links, admin management and a completed free booking; frontend regressions and the production build pass.

## Mail delivery diagnostics — 1 December 2026

Booking mail failures are now recorded in the service journal (Nov 25 08:24:34 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 25 09:55:12 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 25 11:36:38 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 25 12:03:57 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 25 12:07:09 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 25 12:37:48 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 25 15:57:44 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 25 16:18:15 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 25 18:01:09 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 25 18:02:03 srv2097053 node[736567]: ❌ Error: This coupon code is invalid or disabled.
Nov 25 18:03:38 srv2097053 node[736567]: ❌ Error: This coupon code is invalid or disabled.
Nov 25 18:03:40 srv2097053 node[736567]: ❌ Error: This coupon code is invalid or disabled.
Nov 25 18:16:34 srv2097053 node[736567]: ❌ Error: Choose valid tickets.
Nov 26 06:25:26 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 26 08:19:01 srv2097053 node[736567]: ❌ Error: Choose valid tickets.
Nov 26 08:19:02 srv2097053 node[736567]: ❌ Error: Choose valid tickets.
Nov 26 12:16:24 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 26 13:49:07 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 27 03:19:54 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 27 04:35:29 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 27 05:45:45 srv2097053 node[736567]: ❌ Error: Attendee 1: Mobile Number: enter a valid phone number.
Nov 27 06:18:22 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 27 06:58:19 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 27 07:38:22 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 27 07:41:45 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 27 09:57:01 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 27 12:30:23 srv2097053 node[736567]: ❌ Error: Cannot read properties of undefined (reading 'id')
Nov 27 12:30:31 srv2097053 node[736567]: ❌ Error: Checkout not found.
Nov 27 13:32:05 srv2097053 systemd[1]: Stopping ticketflow.service - TicketFlow ticketing API...
Nov 27 13:32:05 srv2097053 systemd[1]: ticketflow.service: Deactivated successfully.
Nov 27 13:32:05 srv2097053 systemd[1]: Stopped ticketflow.service - TicketFlow ticketing API.
Nov 27 13:32:05 srv2097053 systemd[1]: ticketflow.service: Consumed 9min 50.933s CPU time over 3d 21h 18min 52.534s wall clock time, 510.5M memory peak.
Nov 27 13:32:05 srv2097053 systemd[1]: Started ticketflow.service - TicketFlow ticketing API.
Nov 27 13:32:06 srv2097053 node[844278]: TicketFlow API running on port 5017
Nov 27 13:33:04 srv2097053 node[844278]: ❌ Error: Event not available for booking.
Nov 27 13:35:44 srv2097053 node[844278]: ❌ Error: A secure booking link is required. Request one using your booking reference and email.
Nov 27 13:35:44 srv2097053 node[844278]: ❌ Error: A secure booking link is required. Request one using your booking reference and email.
Nov 27 13:35:44 srv2097053 node[844278]: ❌ Error: A secure booking link is required. Request one using your booking reference and email.
Nov 27 13:38:00 srv2097053 node[844278]: ❌ Error: A secure booking link is required. Request one using your booking reference and email.
Nov 27 16:13:18 srv2097053 systemd[1]: Stopping ticketflow.service - TicketFlow ticketing API...
Nov 27 16:13:18 srv2097053 systemd[1]: ticketflow.service: Deactivated successfully.
Nov 27 16:13:18 srv2097053 systemd[1]: Stopped ticketflow.service - TicketFlow ticketing API.
Nov 27 16:13:18 srv2097053 systemd[1]: ticketflow.service: Consumed 16.990s CPU time over 2h 41min 12.944s wall clock time, 49.3M memory peak.
Nov 27 16:13:19 srv2097053 systemd[1]: Started ticketflow.service - TicketFlow ticketing API.
Nov 27 16:13:19 srv2097053 node[853656]: node:internal/modules/cjs/loader:1433
Nov 27 16:13:19 srv2097053 node[853656]:   throw err;
Nov 27 16:13:19 srv2097053 node[853656]:   ^
Nov 27 16:13:19 srv2097053 node[853656]: Error: Cannot find module 'body-parser'
Nov 27 16:13:19 srv2097053 node[853656]: Require stack:
Nov 27 16:13:19 srv2097053 node[853656]: - /opt/ticketflow/deps/api-hardening.HQFN1D/express/lib/express.js
Nov 27 16:13:19 srv2097053 node[853656]: - /opt/ticketflow/deps/api-hardening.HQFN1D/express/index.js
Nov 27 16:13:19 srv2097053 node[853656]: - /opt/ticketflow/app/backend/server.js
Nov 27 16:13:19 srv2097053 node[853656]:     at Function._resolveFilename (node:internal/modules/cjs/loader:1430:15)
Nov 27 16:13:19 srv2097053 node[853656]:     at defaultResolveImpl (node:internal/modules/cjs/loader:1040:19)
Nov 27 16:13:19 srv2097053 node[853656]:     at resolveForCJSWithHooks (node:internal/modules/cjs/loader:1045:22)
Nov 27 16:13:19 srv2097053 node[853656]:     at Function._load (node:internal/modules/cjs/loader:1216:25)
Nov 27 16:13:19 srv2097053 node[853656]:     at wrapModuleLoad (node:internal/modules/cjs/loader:254:19)
Nov 27 16:13:19 srv2097053 node[853656]:     at Module.require (node:internal/modules/cjs/loader:1527:12)
Nov 27 16:13:19 srv2097053 node[853656]:     at require (node:internal/modules/helpers:147:16)
Nov 27 16:13:19 srv2097053 node[853656]:     at Object.<anonymous> (/opt/ticketflow/deps/api-hardening.HQFN1D/express/lib/express.js:15:18)
Nov 27 16:13:19 srv2097053 node[853656]:     at Module._compile (node:internal/modules/cjs/loader:1781:14)
Nov 27 16:13:19 srv2097053 node[853656]:     at Object..js (node:internal/modules/cjs/loader:1913:10) {
Nov 27 16:13:19 srv2097053 node[853656]:   code: 'MODULE_NOT_FOUND',
Nov 27 16:13:19 srv2097053 node[853656]:   requireStack: [
Nov 27 16:13:19 srv2097053 node[853656]:     '/opt/ticketflow/deps/api-hardening.HQFN1D/express/lib/express.js',
Nov 27 16:13:19 srv2097053 node[853656]:     '/opt/ticketflow/deps/api-hardening.HQFN1D/express/index.js',
Nov 27 16:13:19 srv2097053 node[853656]:     '/opt/ticketflow/app/backend/server.js'
Nov 27 16:13:19 srv2097053 node[853656]:   ]
Nov 27 16:13:19 srv2097053 node[853656]: }
Nov 27 16:13:19 srv2097053 node[853656]: Node.js v22.23.3
Nov 27 16:13:19 srv2097053 systemd[1]: ticketflow.service: Main process exited, code=exited, status=1/FAILURE
Nov 27 16:13:19 srv2097053 systemd[1]: ticketflow.service: Failed with result 'exit-code'.
Nov 27 16:13:24 srv2097053 systemd[1]: Stopped ticketflow.service - TicketFlow ticketing API.
Nov 27 16:13:24 srv2097053 systemd[1]: Started ticketflow.service - TicketFlow ticketing API.
Nov 27 16:13:24 srv2097053 node[853687]: TicketFlow API running on port 5017
Nov 27 16:16:52 srv2097053 systemd[1]: Stopping ticketflow.service - TicketFlow ticketing API...
Nov 27 16:16:52 srv2097053 systemd[1]: ticketflow.service: Deactivated successfully.
Nov 27 16:16:52 srv2097053 systemd[1]: Stopped ticketflow.service - TicketFlow ticketing API.
Nov 27 16:16:52 srv2097053 systemd[1]: ticketflow.service: Consumed 1.305s CPU time over 3min 28.075s wall clock time, 35.4M memory peak.
Nov 27 16:16:52 srv2097053 systemd[1]: Started ticketflow.service - TicketFlow ticketing API.
Nov 27 16:16:53 srv2097053 node[854325]: TicketFlow API running on port 5017
Nov 27 16:21:10 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 27 16:22:03 srv2097053 node[854325]: ❌ Error: A secure booking link is required. Request one using your booking reference and email.
Nov 27 16:30:25 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 27 17:06:28 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 27 17:22:43 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 27 17:53:34 srv2097053 node[854325]: ❌ Error: This coupon code is invalid or disabled.
Nov 27 21:27:58 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 28 07:31:14 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 28 09:12:04 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 28 09:47:11 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 28 09:47:11 srv2097053 node[854325]: ❌ Error: This Udyam number has already been used for this event. Use a different number or clear it to continue without the discount.
Nov 28 15:20:57 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 29 07:56:36 srv2097053 node[854325]: ❌ Error: This coupon code is invalid or disabled.
Nov 29 07:56:43 srv2097053 node[854325]: ❌ Error: This coupon code is invalid or disabled.
Nov 29 15:01:36 srv2097053 node[854325]: ❌ Error: This coupon does not apply to the selected tickets.
Nov 29 16:45:01 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 29 17:29:26 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 29 18:21:45 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 29 21:08:16 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 30 04:47:27 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 30 06:50:09 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 30 06:50:30 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 30 08:10:10 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 30 10:11:00 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 30 11:32:05 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 30 11:46:16 srv2097053 node[854325]: ❌ Error: This coupon code is invalid or disabled.
Nov 30 11:51:02 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 30 12:01:47 srv2097053 node[854325]: ❌ Error: This coupon code is invalid or disabled.
Nov 30 12:01:48 srv2097053 node[854325]: ❌ Error: This coupon code is invalid or disabled.
Nov 30 12:01:53 srv2097053 node[854325]: ❌ Error: This coupon code is invalid or disabled.
Nov 30 12:01:57 srv2097053 node[854325]: ❌ Error: This coupon code is invalid or disabled.
Nov 30 12:01:58 srv2097053 node[854325]: ❌ Error: This coupon code is invalid or disabled.
Nov 30 12:02:02 srv2097053 node[854325]: ❌ Error: This coupon code is invalid or disabled.
Nov 30 12:02:03 srv2097053 node[854325]: ❌ Error: This coupon code is invalid or disabled.
Nov 30 12:11:22 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 30 12:40:06 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 30 13:20:22 srv2097053 node[854325]: ❌ Error: Checkout not found.
Nov 30 13:27:43 srv2097053 systemd[1]: Stopping ticketflow.service - TicketFlow ticketing API...
Nov 30 13:27:43 srv2097053 systemd[1]: ticketflow.service: Deactivated successfully.
Nov 30 13:27:43 srv2097053 systemd[1]: Stopped ticketflow.service - TicketFlow ticketing API.
Nov 30 13:27:43 srv2097053 systemd[1]: ticketflow.service: Consumed 5min 30.400s CPU time over 2d 21h 10min 50.653s wall clock time, 499.7M memory peak.
Nov 30 13:27:43 srv2097053 systemd[1]: Started ticketflow.service - TicketFlow ticketing API.
Nov 30 13:27:44 srv2097053 node[964933]: TicketFlow API running on port 5017
Nov 30 15:34:13 srv2097053 node[964933]: ❌ Error: Checkout not found.
Nov 30 18:02:16 srv2097053 node[964933]: ❌ Error: Checkout not found.
Nov 30 18:12:51 srv2097053 node[964933]: ❌ Error: Checkout not found.
Dec 01 03:42:24 srv2097053 node[964933]: ❌ Error: Checkout not found.
Dec 01 04:40:24 srv2097053 node[964933]: ❌ Error: Checkout not found.
Dec 01 04:40:35 srv2097053 node[964933]: ❌ Error: This coupon code is invalid or disabled.
Dec 01 04:40:36 srv2097053 node[964933]: ❌ Error: This coupon code is invalid or disabled.
Dec 01 05:06:18 srv2097053 node[964933]: ❌ Error: Checkout not found.
Dec 01 05:46:03 srv2097053 node[964933]: ❌ Error: Checkout not found.
Dec 01 06:01:29 srv2097053 node[964933]: ❌ Error: Checkout not found.
Dec 01 06:01:58 srv2097053 node[964933]: ❌ Error: Checkout not found.
Dec 01 06:48:54 srv2097053 node[964933]: ❌ Error: This coupon code is invalid or disabled.
Dec 01 06:49:01 srv2097053 node[964933]: ❌ Error: This coupon code is invalid or disabled.
Dec 01 06:49:12 srv2097053 node[964933]: ❌ Error: Checkout not found.
Dec 01 08:44:01 srv2097053 node[964933]: ❌ Error: Checkout not found.
Dec 01 08:47:50 srv2097053 node[964933]: ❌ Error: Checkout not found.
Dec 01 08:49:21 srv2097053 node[964933]: ❌ Error: Checkout not found.
Dec 01 10:43:08 srv2097053 systemd[1]: Stopping ticketflow.service - TicketFlow ticketing API...
Dec 01 10:43:09 srv2097053 systemd[1]: ticketflow.service: Deactivated successfully.
Dec 01 10:43:09 srv2097053 systemd[1]: Stopped ticketflow.service - TicketFlow ticketing API.
Dec 01 10:43:09 srv2097053 systemd[1]: ticketflow.service: Consumed 2min 49.109s CPU time over 21h 15min 25.887s wall clock time, 437.3M memory peak.
Dec 01 10:43:09 srv2097053 systemd[1]: Started ticketflow.service - TicketFlow ticketing API.
Dec 01 10:43:10 srv2097053 node[988213]: TicketFlow API running on port 5017) with the job id, event and the provider/renderer reason, without credentials; the customer-facing outbox message is unchanged. Worker-level failures are logged as well. Failed or skipped messages can be re-queued from Email delivery in the organizer workspace or by setting the job back to pending.

## Delivery reliability and recovery

Booking emails retry only when the failure is known to be unsent and temporary. Retries are persisted, use increasing delays, and stop after five attempts. **Email delivery** shows the next retry and distinguishes uncertain outcomes from permanent failures. A timeout after message data was transmitted may already have delivered the email: check the provider's Sent folder or recipient before choosing **Review and retry**. “Sent” means SMTP acceptance, not inbox placement.

Repeated **Resend confirmation** requests preserve an existing queued or in-flight send. Queued retries return a queued message instead of claiming successful delivery. Ticket codes, saved designs, orders, prices, payments and wallet balances are not changed by retrying mail.

Apply tenant migrations `035_deployed_schema.sql` and `036_mail_delivery_retry.sql`, plus platform migration `005_runtime_coordination.sql`, before starting this API version. The platform migrator discovers numbered SQL migrations. Shared rate-limit counters and event revisions live in MariaDB; public catalog caches are bounded and revision-aware. A missing coordination database fails rate-limited requests closed rather than silently weakening the limit.

Web check-in requires an event selection and uses the same eligibility and atomic admission rules as the scanner API. Wrong-event, unpublished/archived, unpaid, cancelled/refunded and test tickets cannot be admitted. Existing ticket identities are unchanged.

Captured-reference payments in **Manual review required** are shown first and are not repeatedly polled or automatically refunded. Review them against Razorpay before taking a financial action. Wallet credits remain gross booking totals; gateway fees and commissions are not deducted automatically.

### Local backups

`ticketflow-backup.timer` takes an hourly backup, with up to five minutes of scheduling jitter. Root-only bundles under `/var/backups/ticketflow` include the platform and organizer databases, uploads, private attachments, the encryption key, application/build, Node runtime, backend dependencies and service configuration. Bundles have checksums and are published only after verification. Retention is seven days and runs only after a successful backup.

```sh
systemctl status ticketflow-backup.timer ticketflow-backup.service
systemctl start ticketflow-backup.service
journalctl -u ticketflow-backup.service --no-pager
ticketflow-backup verify /var/backups/ticketflow/ticketflow-YYYYMMDDTHHMMSSZ
```

Use `ticketflow-backup restore BUNDLE --target-dir EMPTY_DIRECTORY --db-socket ISOLATED_SOCKET` for a restore rehearsal. It refuses the production socket and port. Never start a restored application against the saved production `.env` while testing.

These are local backups only: loss of the server/disk remains uncovered. Binary logging is not enabled, so recovery returns to the last dump snapshot, not an arbitrary point in time. Database and file snapshots are separate. Check the service journal for failures and repeat an isolated restore after deployment changes.

API shutdown stops new requests, closes event streams and drains current worker passes before closing connections. Systemd allows up to five minutes for this drain.

## Checkout blank screen — 7 December 2026

From 6 December 10:57 UTC, the first **Pay securely** tap on `ticket.cinica.org` left an empty dark page. The retry loop added around `POST /orders` handed the API envelope to the payment step instead of the reservation inside it, so the checkout view read `order` from the wrong object. No error boundary existed, so React removed the whole page. The reservation itself was created, which is why a manual reload offered **Resume payment** and then worked. The same morning, deploys also deleted script files that tabs opened earlier still requested (`Checkout-*.js` and `Confirmation-*.js` returned 404, once directly after a paid order), which blanks the page in the same way.

- `frontend/src/pages/checkoutSubmit.js` returns the reservation and keeps the resend of a request that died without a response. `node tests/checkout-payment.mjs` renders the pending checkout from the order response and fails if the envelope is passed again.
- `frontend/src/components/AppBoundary.jsx` wraps the app and, again, the customer pages. A script that no longer exists (including Vite's `vite:preloadError`) reloads once per 15 seconds: checkout resumes from its session token and the confirmation page from its booking access. Any other render error shows a message with a reload button inside the site layout instead of removing the page. `node tests/app-boundary.mjs`.
- `razorpayCheckout.js` rejects after 20 seconds or when `checkout.js` loads without defining `Razorpay`, so the button cannot stay on "Preparing payment…".
- Builds no longer empty `dist`. `vite build` adds its new hashed files and leaves earlier ones, so a tab opened before a deploy keeps loading the files it was started with.

Deploy by building in place with `vite build`; do not delete or replace `dist`. To reclaim space, remove files in `dist/assets` older than 60 days during a period without live sales. Rollback material for this release is in `/opt/ticketflow/releases/checkout-blank-screen-20261207/before/` (`dist-before.tgz` plus the previous source files).

Verification was run in the live browser at the owner's request. It created pending reservations under the name **Payment Page Check** (`paymentpagecheck@example.com`); none was paid and each expires automatically.

## Retry payment link for lapsed bookings — 7 December 2026

**Resend payment link** now also appears on bookings cancelled because payment never arrived. Razorpay orders do not expire, so the customer pays the booking's original provider order. `retryPaymentLink` (`backend/services/bookingPayments.js`) reserves nothing: it rotates the checkout token, sets the link's deadline in `expires_at` (48 hours, or earlier at the ticket type's sales end or the event's end) and is refused unless the late-capture recovery could confirm the booking today (event published and not ended, every ticket type on sale, enough tickets, nothing already issued, no payment at the provider). When the customer pays, that recovery takes stock and claims back, issues the tickets and confirms the booking; if it can no longer do so, the payment is held for review like any late capture. The checkout page offers **Pay securely** for such a link; a lapsed booking without a link still offers only **Start a new booking**. Each link is recorded as `payment.retry_link` in the platform audit.

`node tests/latePaymentRecovery.integration.js` against the isolated MariaDB listener on 127.0.0.1:13317 covers the link through to confirmation, its refusals and its deadline. `node tests/checkout-payment.mjs` covers the customer page. Rollback material is in `/opt/ticketflow/releases/retry-payment-link-20261207/before/`.
