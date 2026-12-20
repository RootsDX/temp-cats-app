# CATS build status

Last updated: 6 Dec 2026 · Batch 5 (part 3) of the staged build · Server tests: 90 passing · Client type-checks and builds; headless-browser walkthroughs passed (offline passcode lock, offline asset creation and editing, offline lookup, core flow, offline queue, branding upload, bulk import, forced password change, maintenance / chemicals / alert-rule / category / notification screens, work-order completion, report run / download / schedule, bulk edit, platform health and backup, audit export).

## Built

| # | FRD module | Status | What works |
|---|---|---|---|
| 1 | IAM – identity, users, roles | **Built (batch 1, 2, 5)** | Sign-in with lockout; users and roles admin; temporary passwords with forced change; sessions revoked on any role or status change; grantable-role rules stop privilege escalation; last Global Admin protected. **Added in batch 5:** authenticator-app two-factor sign-in (TOTP) with 10 one-time recovery codes and replay protection; optional rule making it compulsory for administrators (with lock-out protection); admin reset of someone's 2FA; **emailed set-password invitation and reset links** (one use, expiring, rate limited, no account enumeration); **single sign-on (OpenID Connect)** for existing accounts only; **remote wipe** of a person's offline data |
| 2 | ORG – organisation & configuration | **Built (batch 3)** | Organisation tree screen (add, rename, deactivate / reactivate with safety checks); platform branding; **category and obligation-template editor** (add categories, edit fields and required documents; asset-number prefix follows the category). Countries are still not created from the UI |
| 3 | AST – asset register and forms | **Built** | Category forms, duplicate detection, search/filter/paging, photos and documents per asset, QR label (screen, PNG, PDF sheet), downloads in CSV / XLSX / PDF |
| 4 | LCY – lifecycle, ownership, custody | **Built** | Full lifecycle, maker-checker, transfers with custody history; **bulk transfer** and **bulk edit** (up to 100 assets, skip-failed or all-or-nothing, per-asset result); **decommission record** after retirement |
| 5 | CMP – compliance & evidence | **Built (batch 2)** | Derived compliance, verification rules, exceptions; evidence now carries real validated files (download in the app) |
| 6 | MNT – inspection & maintenance | **Built (batch 3)** | Recurring plans (inspection, maintenance, calibration), work orders created automatically ahead of due date, ad-hoc work orders, assignment, start / complete (pass, fail, needs action) / cancel with reason, plan rolls forward on completion, overdue alerts, Maintenance screen and asset Activity tab |
| 7 | CHM – chemical management | **Built (batch 3)** | Quantity ledger; **reorder levels and low-stock alerts**; SDS required before activation; storage-compatibility conflict detection (e.g. corrosives with flammables); **disposal workflow** (request → approval by a different person → completion with manifest) |
| 8 | ALT – alerts | **Built (batch 3)** | In-app alerts, idempotent thresholds, escalation, acknowledge; **email and SMS delivery** with retry (1/2/4/8 min), per-user preferences, admin **alert-rule settings** (thresholds, escalation), delivery log with retry and test send. Without SMTP / SMS settings, messages are recorded as “logged” |
| 9 | OFF – offline PWA and sync | **Built (batch 1, 5)** | Queue, replay, conflicts, Sync Centre, 7-day window. **Added in batch 5:** offline data **encrypted with a passcode** that never leaves the device (AES-256-GCM, key from PBKDF2), auto-lock after 15 minutes, unlock screen, erase-and-reset if forgotten; **offline asset lookup** (a compact copy of every asset the person may see, refreshed every 6 hours; typing a number or scanning works with no signal); **register and edit assets offline**, including changing an asset that has been saved on the device but not yet uploaded; reference data (categories, units, people) is pre-loaded so the registration form works offline |
| 10 | RPT – dashboards & reporting | **Built (batch 4)** | Dashboard; **report library** (8 reports: register summary, compliance gaps, expiring, overdue maintenance, chemical stock, custody, open alerts, disposal and decommission register) limited to the viewer's units, downloads in CSV / XLSX / PDF, saved settings, **scheduled reports** (daily / weekly / monthly, delivered as a stored file plus an email notice); audit-log export |
| 11 | AUD – audit | **Built** | Append-only log with filters and **export (CSV / XLSX / PDF)**; every admin, import, export, bulk, retention and backup action is recorded |
| 12 | INT – integration & data exchange | **Partly (batch 2, 5)** | Bulk upload of users/profiles and assets (CSV, XLSX). **Added in batch 5:** read-only **API keys** limited to one unit and revocable; **signed webhooks** for asset, transfer, alert, work-order, disposal and approval events with retries, test send and delivery log; **virus scanning** of every upload (ClamAV when configured, built-in test-signature check always). Not yet: ERP / HR connectors, scheduled imports, SAML, object storage |
| 13 | ADM – platform administration | **Built (batch 4)** | Branding, users, org, categories, alert rules, delivery log; **health page**, **retention rules** (archive retired assets, purge delivered notifications / resolved alerts / sync history; the audit log is never purged; preview then apply), **full backup download** and command-line **restore** into an empty database |

### Cross-cutting rule delivered in batch 2: file formats
Only **PDF, PNG, JPG/JPEG, GIF, WEBP, XLSX and CSV** are accepted anywhere (favicon also accepts ICO; bulk upload accepts only CSV and XLSX). Checked in the browser for quick feedback and again on the server, which compares the file's real content with its extension, so a renamed `.exe`, a Word file or an SVG is refused. Max 10 MB (2 MB for logo/favicon). Rejections carry error code FIL-001.

## Pending (next batches, suggested order)

**Batch 3 – operations: DONE** (alert delivery and rules, maintenance, chemical controls, category editor)

**Batch 4 – governance and reporting: DONE** (report library, scheduled reports, audit export, bulk actions, decommission records, retention, health, backup and restore)

**Batch 5 – done in part 1:** MFA, emailed invitation / reset links, OIDC single sign-on, API keys, webhooks, virus scanning, remote wipe (server side and sign-in handling)

**Batch 5 – done in part 2:** encrypted offline storage, offline asset lookup, offline editing of assets created offline

**Batch 5 – done in part 3:** S3-compatible object storage with migration and integrity checks; scheduled folder imports

**Batch 5 – left out for now**
8. SAML sign-in (OIDC covers the common providers); SFTP pickup (use a mounted folder)

**Batch 6 – done:** deployment pack (Dockerfile, compose with Postgres, Caddy HTTPS, CI), monitoring endpoints, load-test and security self-check scripts, deployment guide, data migration plan, 35 UAT scripts, training material
**Batch 7 – done:** analytics dashboard (Analytics page: 10 headline figures, compliance and risk charts, risk-by-compliance matrix, unit and category comparison, expiry outlook, age bands, 24-month trends, alerts, work orders, exceptions, transfers, chemicals, priority list; filters by unit, category, risk and period; table view for every chart; CSV download and print); Oracle Fusion connector (read-only pull of assets and people)
**Batch 7 – Oracle Fusion needs your tenant:** the connector is tested against a simulated Fusion server only. Oracle's Fixed Assets REST operations are write-oriented, so confirm with the Heirs Oracle team which resource holds the asset list (Fixed Assets extract, Maintenance assets, or a BI report exposed over REST), then use Preview to see the real field names and fill in the mapping.

**Batch 6 – needs people, not code:** an independent penetration test by a third party (the security self-check is only a first screen); a run of the load test on production-sized hardware against the PRD figures; a restore drill; UAT execution and sign-off; training delivery

**Batch 8 – done:**
- Security and sessions: server-side sessions with idle timeout and concurrent-session cap, logout that revokes the session, MFA required per role (not only admins), request ids, `/api/version`, Idempotency-Key on writes, denied-access attempts written to the audit log, API-key and rate limits, scheduled backups with retention, access-review report.
- Offline: a queued change that the person no longer has permission to make is quarantined, not applied; only an admin can discard it.
- Compliance: exemptions with maker-checker and an end date (they lapse automatically and compliance recomputes); corrective-action submit and independent review; renewal with history; flag suspected unauthorised movement (opens a high exception and alerts the owner); legal hold (blocks archiving and file deletion); restricted evidence (files and links visible to verifiers only); external evidence links (https only, optional host allow-list); compliance calendar.
- Tests: 107 passing.

**Batch 8 – still pending (from the requirement-level audit of the FRD):**
IAM-009 delegated administration (partial); CHM-005 storage thresholds by site and hazard class; CHM-007 unit conversions; OFF-012 resumable chunked uploads; RPT-005 asynchronous exports with expiring links; INT-001 OpenAPI documentation; INT-002 OAuth client credentials; ADM-005 feature flags; ADM-006 sync-health view by country, site and browser; ADM-004 point-in-time recovery (documented as Postgres WAL archiving, not built); SAML sign-in (not built).

**Batch 9 – done:**
- Run locally on a PC with Node.js: `start.bat` / `./start.sh` / `npm run local` (see docs/LOCAL_SETUP.md). Data persists in `./data`; the app rebuilds itself when the code changes.
- ORG-001 create countries in the UI (Global Admin). ORG-004 per-country date format, currency, language and time zone, applied to every date and amount a person sees. ORG-005 country category overlays: extra fields and obligations for one country only. ORG-007 bulk import of organisation units (CSV or Excel; parents can be created earlier in the same file; validate first, all-or-nothing or skip-invalid). AST-007 saved asset views (filters and columns, private or shared) and a column chooser.
- Tests: 112 passing.

**Batch 9 – still pending:** IAM-009 delegated administration (partial); MNT-007 spares and warranty; CHM-005 storage thresholds by site and hazard class; CHM-007 unit conversions; ALT-009 alert digest and grouping; ALT-010 snooze and assignment; OFF-012 resumable chunked uploads; RPT-005 asynchronous exports with expiring links; INT-001 OpenAPI documentation; INT-002 OAuth client credentials; ADM-005 feature flags; ADM-006 sync-health view by country, site and browser; ADM-004 point-in-time recovery (documented only); SAML sign-in (not built).

**Batch 10 – done:**
- Windows: `start.bat` checks that Node.js is installed and retries the install if needed; Windows notes added to docs/LOCAL_SETUP.md.
- ALT-009 alert digest and grouping: people can choose one daily email for routine alerts (critical alerts are still sent immediately; send hour set by `DIGEST_HOUR`, UTC, default 7); alerts can be grouped by asset, worst severity first.
- ALT-010 snooze and assignment: snooze with a reason (up to 14 days, 3 for critical), snoozed alerts are hidden and are not escalated until they wake; assign an alert to someone in scope, who is notified and can acknowledge it; all audited.
- MNT-007 spares and warranty: spare-parts store per unit (receive, issue against an asset or work order, adjust with a reason, full history, never below zero, one low-stock email when stock reaches the reorder level); compatible parts per asset with quantity per job; warranty end, provider and reference per asset with alerts at 60, 30 and 7 days and on the day, and a calendar entry.
- Tests: 122 passing.

**Batch 10 – still pending:** IAM-009 delegated administration (partial); CHM-005 storage thresholds by site and hazard class; CHM-007 unit conversions; OFF-012 resumable chunked uploads; RPT-005 asynchronous exports with expiring links; INT-001 OpenAPI documentation; INT-002 OAuth client credentials; ADM-005 feature flags; ADM-006 sync-health view by country, site and browser; ADM-004 point-in-time recovery (documented only); SAML sign-in (not built).

**Batch 11 – done:**
- CHM-007 unit conversions: quantities can be entered in L, mL, m3, US gal, barrel, kg, g, mg, t or lb; the balance stays in the asset's own unit; a unit of a different kind (kg for a litre product) is refused with a clear message; units CATS does not know (drum, each) only match themselves.
- CHM-005 storage limits by site and hazard class: set a maximum for a unit and hazard class (counted across everything beneath it, in any convertible unit); a bar shows how full it is; alert at 90% and when over, cleared when stock falls; optionally refuse receipts that would breach the limit.
- INT-001 API description: /api/docs and /api/openapi.json, generated from the running routes, with what API keys and OAuth clients may read. 150 of 183 operations still have a derived rather than hand-written summary.
- INT-002 OAuth 2.0 client credentials: clients created by a Global Admin, 15-minute bearer tokens, standard error bodies, lock-out after repeated wrong secrets, revoked clients stop working at once.
- docs/INTEGRATION.md for people connecting other systems.
- Tests: 131 passing.

**Batch 11 – still pending:** IAM-009 delegated administration (partial); OFF-012 resumable chunked uploads; RPT-005 asynchronous exports with expiring links; ADM-005 feature flags; ADM-006 sync-health view by country, site and browser; ADM-004 point-in-time recovery (documented only); SAML sign-in (not built); hand-written summaries for the remaining API routes.


**Batch 12 – done:**
- OFF-012 resumable chunked uploads: files over 1 MB go up in 256 KB pieces; progress is remembered, so after a dropped connection or reload, choosing the same file carries on from the missing pieces. Checksum, size, file type and virus checks run on completion; unfinished uploads expire after 24 hours.
- RPT-005 asynchronous exports: "Export in background" on any report queues a job; the hourly scan (and a quick worker kick) builds the file, emails a link valid 24 hours and up to 5 downloads, and Reports -> My exports can issue a new link for 7 days. Files are cleared after 7 days.
- ADM-005 feature flags: Global Admin can switch features on or off, or limit them to chosen countries or roles (Operations page). Chunked uploads and background exports are enforced by the server; spares, analytics, storage limits and OAuth clients hide their menu entries.
- ADM-006 sync health: Operations page shows transactions, failures and conflicts by country, site, browser and device, plus the oldest unresolved items; the browser is taken from each sync request.
- Tests: 138 passing.

**Batch 12 – still pending:** IAM-009 delegated administration (partial); ADM-004 point-in-time recovery (documented only); SAML sign-in; hand-written OpenAPI summaries for the remaining routes; independent penetration test; real-tenant Fusion mapping; restore drill, UAT and training.


**Batch 13 – done:**
- IAM-009 delegated cover: an Approver, Compliance officer or Custodian can hand their role to a colleague for up to 30 days (Cover page). The colleague gets a dated copy in the same unit; it ends by itself, can be withdrawn early by the delegator or an administrator, cannot be passed on, cannot go to a Global Admin, and is emailed and audited. Administrators can still grant longer-lived roles as before.
- INT-001 complete: every API operation now has a hand-written summary (a test fails if a new route lacks one).
- Tests: 142 passing.

**Batch 13 – still pending:** ADM-004 point-in-time recovery (documented only; needs Postgres WAL archiving on your database); SAML sign-in (OIDC SSO exists; needs your identity provider's metadata); independent penetration test; real-tenant Fusion mapping; restore drill, UAT and training.


**Interface redesign – done:** new design system (dark and light themes, Bricolage Grotesque and Figtree fonts bundled for offline use), rebuilt app shell with collapsible menu, quick jump (Ctrl/Cmd + K), glass top bar and account menu, new dashboard with animated compliance ring and "Needs attention" list, split-screen sign-in, restyled tables, forms, tabs, badges, toasts, charts and calendar, phone layout with slide-in menu. See docs/DESIGN.md. Browser-checked on the dashboard, assets, asset detail, analytics, register form and sign-in in both themes and at phone width; the other screens inherit the new styles but were not each reviewed one by one.


**Batch 14 – done:**
- SAML sign-in: service-provider metadata, sign-in start and reply endpoints, signed assertions required, each assertion usable once, sign-in must begin at CATS, unknown or suspended people refused and logged; shown on the sign-in page and in Integrations. Setup in docs/SAML.md.
- ADM-004 recovery: a "Recovery readiness" card (Administration -> Platform) reads the PostgreSQL archiving settings and the archiver's last result, and `PITR_REQUIRED=true` adds a health warning. Rewind steps in docs/RECOVERY.md.
- Restore drill: `npm run drill -w server -- <backup>` restores a copy into a scratch database, runs 8 checks and saves a `.drill.json` record.
- Fixed a load-order bug (storage limits and chemicals) that stopped the restore command-line tools from starting.
- Tests: 147 passing.

**Still pending (nothing else in the FRD):** actually turning on WAL archiving and rehearsing a rewind on your Postgres; configuring SAML against your identity provider; independent penetration test; real-tenant Fusion mapping; first live restore drill, UAT and training. SAML single logout, encrypted assertions and signed requests are not built.

## Delivery settings (batch 3)
`SMTP_URL`, `MAIL_FROM` for email; `SMS_WEBHOOK_URL`, `SMS_WEBHOOK_TOKEN` for SMS. Maintenance and chemical scans run hourly with the alert scan; an outbox worker dispatches every 30 seconds.

## Notes on batch 4
- Backups include password hashes and uploaded files; keep them encrypted. Restore only works into an empty database (by design) using `npm run restore -w server -- <file>`.
- Scheduled reports run in the hourly job as the person who created them, so they only ever contain what that person may see. If the person is deactivated, the schedule is switched off.
- Bulk actions are capped at 100 assets per run; bulk transfer still needs the normal second-person approval for each asset.
- Existing databases are upgraded automatically (the file-purpose rule is widened on start-up).

## Security and integration settings (batch 5)
- `PUBLIC_URL` (the web address people use; needed so emailed links work), `SMTP_URL` / `MAIL_FROM` (links are only logged without it).
- Single sign-on: `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, optional `OIDC_NAME`. Register `PUBLIC_URL/api/auth/sso/callback` as the redirect address. Accounts are never created automatically: the person must already exist in CATS with the same email.
- Virus scanning: `CLAMD_HOST`, `CLAMD_PORT` (default 3310); uploads are refused if the scanner is down unless `CLAMD_FAIL_OPEN=true`.
- Webhooks: addresses must be https in production and may not point at private or metadata addresses. Verify `X-CATS-Signature` (HMAC-SHA256 of the raw body with the secret shown once at creation).
- Remote wipe signs the person out immediately; local data on their device is erased the next time that device signs in (a browser cannot be reached while offline).

## Offline protection notes (batch 5, part 2)
- The passcode is separate from the sign-in password, is chosen on each device, and cannot be recovered; forgetting it means erasing that device's offline copy (anything not yet uploaded is lost, the server's data is not affected).
- It protects the saved copy and queued changes on a lost or shared device. It does not protect against someone who already knows the passcode, or against malware running in the browser.
- Only reference data and the asset lookup list are pre-loaded; asset detail pages are saved when they have been opened.
- Remote wipe still takes effect at the next sign-in (a device that never reconnects cannot be reached); the passcode and auto-lock cover that gap.

## Object storage and folder import (batch 5, part 3)
- Set `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` (plus `S3_ENDPOINT` for MinIO or other S3-compatible services, `S3_REGION`, `S3_PATH_STYLE`). New files then go to the bucket; every read is checked against the stored SHA-256, so a changed object is refused. Requests are signed natively (SigV4) and the signer is tested against AWS's published vector.
- Admin > Platform shows storage status and a button to move existing database files across, 100 at a time (safe to repeat).
- With S3 on, a CATS backup holds file records only. Back up the bucket separately and turn on versioning.
- Folder import: set `IMPORT_DIR` and `IMPORT_AS` (an active account whose role allows imports). Drop .csv/.xlsx into `users/` or `assets/`; every 5 minutes files untouched for 10 s are imported with the usual checks, then moved to `processed/` or `failed/` with a `.result.json`. New users are emailed a set-password link; no passwords are written to disk. Everything is audited.
- Not built: SAML (OIDC already covers Azure AD, Okta, Google).

## Analytics and Oracle Fusion (batch 7)
- Analytics (menu: Analytics) shows only the units the person can see. Click any bar or matrix cell to open the matching assets. "View as table" under each chart shows the same numbers as text.
- Oracle Fusion: set `FUSION_BASE_URL` with `FUSION_USER` + `FUSION_PASSWORD` (or `FUSION_TOKEN`). Admin > Integrations > Oracle Fusion: Preview shows the first five records and the field names Fusion returns; Pull imports. Assets are matched by their Fusion asset number (kept as the ERP reference) so repeat pulls add only new ones; they arrive as drafts so approval still applies. People are matched by email and get a set-password link. Units that cannot be mapped are reported as failures, never guessed.
- Not done: writing anything back to Fusion, updating existing assets from Fusion changes, retiring assets that disappear from Fusion. Say if you want any of these.

## Known limits of what exists
- Files live in the database unless S3_* is set (see below).
- Bulk upload limits: 1,000 asset rows or 300 user rows per file.
- Temporary passwords are logged by the email stub and shown once on screen; set SMTP_URL to send real email (otherwise it is only logged); invitation and reset links by email come in batch 5.
- Org units: countries are not created from the UI.
- Asset import creates drafts (or pending review if ticked); owners/custodians must already exist.

## Batch 15: screen-by-screen review of the new interface
Every signed-in screen was opened in a headless browser (dark theme at 1440x900, key screens also in light) and checked for layout, readability and console errors. No console errors were found. Fixed:
- **Administration menu hidden.** On shorter screens the sidebar's Administration group sat below the visible area with no hint that it scrolls. The menu is now more compact on screens under 980 px tall and fades at the bottom edge when there is more to scroll to.
- **Users and roles.** Five action buttons wrapped into a tall block on every row. Now each row shows Roles, a "More" menu (reset password, email link, reset 2FA, wipe devices) and Deactivate.
- **Security and integrations.** Checkboxes and the three numeric settings were cramped and unlabelled-looking; now laid out as a tidy grid with clear labels.
- **Operations.** Empty sync-health sections showed large dashed boxes; now a single quiet line.
- **Platform health.** Optional items that are simply not set up showed a green tick; they now show a neutral circle, so a green tick means "working".
Not changed: screens not opened with real data (large datasets, long names), and mobile layouts of the admin screens, which were not re-checked in this batch.

## Batch 16: enterprise-grade refinement for oil and gas and FMCG
Full detail and control mapping: docs/ENTERPRISE_READINESS.md.
- **Industry packs (done).** Oil and gas (5 categories) and FMCG (5 categories) installable from Administration → Industry packs. Category fields can now be date and choice types, validated on the server on every route.
- **Access reviews (done).** Start, decide, close, with no self-review, Global-Admin-only for top roles, removal applied and audited on close. Administration → Access reviews.
- **Audit seals (done).** Hourly hash-chained seals; Platform → Audit log integrity re-verifies the chain.
- **Scale (done).** 28 new indexes.
- **Several servers (done in code).** Background jobs take database locks; login lockout is shared through the database.
- Tests: 158 (11 new). Browser-checked: industry packs, asset form with choice and date fields, access review, platform integrity card.
**Pending (next batches):** data-subject export and erasure, cursor paging and trigram search, permit-to-work and isolations, recall tracing, WCAG 2.2 audit, more languages, SCIM, SIEM streaming. **Not verified:** more than one server on a real PostgreSQL cluster; load test; pen test.

## Sample data (after Batch 16)
`DEMO_DATA=true` or `npm run demo-data -w server` loads about 394 more assets, 18 more people, work, chemicals, spares, transfers, alerts and an audit history (docs/DEMO_DATA.md). Repeatable, runs once. The Windows bundle loads it on first start. Also fixed: dashboard category names, alerts opening empty for administrators. Tests: 162.

## Batch 17: several clients in one system (multi-sector)
- **System Admin** (above Global Admin): `system@rootsdx.example` / `Cats@2026!` (set `SYSTEM_ADMIN_EMAIL` / `SYSTEM_ADMIN_PASSWORD`; change in production). Console at `/system`: create clients (Oil and Gas or FMCG), suspend them, enter a client portal and return, create countries per client.
- **Isolation.** Each client has its own root organisation unit; users, assets, categories, settings (branding, alerts, security, retention), webhooks, API keys, OAuth clients and audit views are scoped to that client. Tested in `test/batch17.test.ts` (11 tests).
- **Populated data** is for one client only: **Heirs Energies** (Oil and Gas). Nigeria → Lagos State (HQ, Plot 107B Ajose Adeogun Street, Victoria Island) and Rivers State (Port Harcourt operational base; OML 17 with 6 flow stations), about 273 assets. New clients start empty.
- **Branding.** Theme colour with 60 swatches plus custom hex, logo and favicon URL per client. "Powered by RootsDX Consulting" footer links to https://www.rootsdx.africa/.
- **Asset page.** The "Audit" tab is now "Status" (fixed: it showed nothing).
- Tests: 173.
**Not verified:** Heirs/RootsDX logo URLs and the theme colour #C8102E are placeholders (the sandbox could not reach those sites); set the real ones under Branding. The sixth station is named "Sixth OML 17 Flow Station" as given. Export jobs started by a System Admin inside a portal may not carry the client scope. Windows Node download and multi-server on real PostgreSQL untested. Shared catalogue categories are editable only by the System Admin.

## Batch 18: Heirs brand, Apple-style design and motion, documents
- **Heirs Energies brand.** The supplied logo and globe favicon are bundled (`client/public/brand/`) and set as the Heirs client's logo, favicon and theme colour (#FE0000, from the logo). The RootsDX Consulting logo replaces the placeholder in the "Powered by" footer.
- **Design refinement** (`client/src/apple.css`): Apple Human Interface principles. Large-title type scale, 44-point touch targets, translucent materials on bars and menus, segmented tabs, spring-style press and hover, focus rings.
- **Motion:** staggered entrance of cards, count-up numbers, sheet-style menus, toasts that slide in, shimmer skeletons, slow ambient glow, pulsing live dot. All of it stops for people who set "reduce motion".
- **Branding screen** now previews a favicon supplied by URL.
- **Dependencies:** `npm audit fix` applied. Remaining advisories need major upgrades (zod 4, unzipper, uuid, glob) and are queued for a dependency batch with regression testing; none is reachable without an authenticated, size-limited request body.
- **Documents** (outside the zip): user manual (PPTX), product deck (PPTX), commercial proposal (DOCX) with USD and Naira prices at CBN central rate ₦1,385.07 per US$1 (4 Dec 2026).
- Tests: 173.

## Batch 19: upgrades and fixes after first Windows run
- **Reported:** sign-in said "Invalid email or password"; the console printed "scheduled backup failed ... No active administrator"; the Windows package did not load.
- **Cause (sign-in and backup):** the source launcher (`start.bat` / `npm run local`) did not load the sample data, so only the System Admin existed. `admin@heirs.example` was never created, and the backup job looked only for a client Global Admin.
- **Fixes:** the local launcher now loads the Heirs Energies sample data on the first start (`DEMO_DATA=false` in `.env` to start empty). The backup job records against the System Admin when no client administrator exists and never fails because nobody exists yet. An empty System console now offers **Load Heirs Energies sample client**. Every organisation tree not yet owned by a client is adopted as a client at start-up, so the System Admin sees them all.
- **Windows bundle:** Node.js download moved to a script (`get-node.ps1`) that forces TLS 1.2 and falls back to the newest 22.x; output is also written to `cats-log.txt`; dependencies rebuilt for the upgraded packages.
- **Dependency upgrades:** zod 4, react-router 7, unzipper 0.12.5 and uuid 11.1.1 (via overrides), vitest 5. All production advisories are cleared except `glob` inside exceljs's zip library, which only handles fixed internal patterns. Remaining development-only items: esbuild (vite dev server) and workbox's glob. Vite 8 is a separate, larger migration.
- One non-deterministic test (low-stock email) now picks a unit where someone is assigned.
- Tests: 176.

## Batch 20: System Admin control, RootsDX shell, assistant, navigation

- Countries are created only in the System console (Countries tab, per client); client admins manage regions, sites and departments beneath them.
- Branding and Install packs are System Admin only, inside a chosen client. Application name is optional (blank shows "CATS"). Before sign-in the product shows RootsDX logo and favicon; after sign-in, the client's own.
- System Admin can switch between clients and back to the System console (top bar switcher).
- New sidebar: toggle at the top, brand under it, "Powered by RootsDX" under the menu; collapsed shows icons only. Chemicals is its own group. Assets and Approvals have sub menus; every section has horizontal tabs.
- Role library (Roles cards and Compare matrix). Information icon on every page opens an explanatory dialog.
- Presence: online by default at sign-in; user can switch to Away, Busy or Appear offline.
- CATS Assistant: switched on or off per client by the System Admin (default off; on for the Heirs sample). Answers are limited to the user's role and scope. It is retrieval-based over a built-in library plus live scoped data; it does not use an LLM.
- Fixes: horizontal screen drift, see-through dialogs, table action cells misaligned, login animation, sector lens on the dashboard.
- Tests: 183 API tests pass; both type checks clean. Not tested on real Windows or Postgres.

## Batch 21: shell polish, chemical requests, organisation types, Tolaram Group

- **Shell:** logo above the sidebar toggle with the app name (or "CATS") beneath; "Powered by RootsDX" centred at the bottom of the sidebar; horizontal sub menus sit under each page title; the top-bar "About this page" button is replaced by an icon beside each title; a visible notification bell with a count of new alerts; Assets sub menu lists the asset types.
- **Assets list:** one Filters button groups every filter, saved view and column choice; a row Actions menu offers Edit, Suspend or Reinstate, Download (single-asset xlsx) and Request retirement.
- **Approvals:** search across assets, requests and transfers. **Assistant:** "What I can help with" topics are clickable and send the question.
- **Calendar dates:** the calendar built day keys through UTC, so every day shifted back one day in UTC+1 (Lagos). Fixed with local-date keys; asset dates were already correct. The calendar kind filter now matches the server's kinds.
- **Chemicals:** filters by location, balance and hazard type; multi-select with bulk Request disposal, discharge, dispatch and retirement. Disposal = final elimination, neutralisation or permanent containment; discharge = release to air, water or land; dispatch = send or ship to another location; retirement = discontinue, only when the balance is zero and at least one completed disposal, discharge or dispatch exists and no request is open.
- **Restock emails:** sent at once when stock falls to or below the restock level (chemicals and spares), bypassing the daily digest.
- **Organisation:** Global Admin can create, rename and remove organisation types (placed by level) and edit existing units (name, code, type, parent; moves re-check levels and update country on assets).
- **Spelling:** option labels use sentence case throughout.
- **Sign-in:** transparent animated RootsDX mark inside the rings, rings on the left; transparent favicon before sign-in.
- **Tolaram Group (FMCG sample):** 2,060 fictional assets across Nigeria, Ghana and Singapore (Dufil Prima Foods, Multipro Consumer Products, Kellogg Tolaram Nigeria), 14 sites, 26 people, plans, work orders, spares, transfers, exceptions. Loads with `DEMO_DATA=true`, or System Admin `POST /system/sample-client-fmcg`. The structure is illustrative and must be confirmed with the client. The favicon is derived from the supplied logo because tolaram.com could not be reached from the build environment; upload the real one in Branding.
- Tests: 188 API tests pass; both type checks clean. Not tested on real Windows or Postgres.

## Batch 22: licences as an ERP workflow, OEM details, optional asset types

- **OEM details:** equipment, hardware and similar asset types carry OEM name, OEM model and intended use.
- **Licence fields:** class (regulatory, equipment operation, provider), new or renewal, evaluation date and status (passed, failed, scheduled, not scheduled). A passed evaluation sets the licence status to Completed; any other status leaves it Pending.
- **Request workflow (Licences page):** request with cost, approver accepts or rejects (not the requester; rejection needs a reason), requester uploads the licence copy, an approver reviews it. A copy nobody reviews within 30 days is accepted automatically; the approver gets a reminder every day from the upload. A Global or Department Admin can reopen any accepted copy for review or re-upload.
- **Optional asset types:** Rent and Driver's licence exist but stay hidden until a Global Admin switches them on for the client.
- Tests: 195 API tests.

## Batch 23: layering, 2FA unit activation, integrations, sign-in polish

- **Menus:** the Actions and Filters menus open in front of the page (a finished entrance animation left a stacking layer that painted later content over them). Row Actions is now a drop-down on Assets and Chemicals; the Filters panel aligns to the right edge.
- **Chemicals** sits between Assets and CATS Assistant in the menu.
- **Unit activation:** inactive units can be reactivated after a pop-up asks for a 6-digit authenticator (or recovery) code; the actor must have two-factor enabled and the parent unit must be active.
- **Integrations:** ingest keys let IoT or other systems create and update assets, chemicals (with ledger entries and low-stock alerts) and sensor readings (out-of-range temperatures raise an alert); directory keys sync users by bulk endpoint or SCIM 2.0 (Entra ID, Okta and similar). Direct LDAP/Active Directory pulls are not built; use SCIM or the bulk endpoint. Directory keys cannot create Global Admins. New people get a random temporary password and must reset it or use SSO. Delivery history is on the Integrations page.
- **Sign-in:** the RootsDX mark inside the rings is removed and the rings are larger; "Powered by RootsDX" is a quiet footer in the platform and on sign-in.
- **Licences:** amounts show in the request's own currency.
- Tests: 201 API tests pass; both type checks clean. Not tested on real Windows, real Postgres or real IoT/Entra/Okta clients.

## Batch 24: money, licence register, value analytics, manufacturing pack

- **Powered by RootsDX Consulting:** every place now shows the same dark pill (RootsDX icon, "RootsDX" in blue to pink, "Consulting" in white) with "Powered by" above it. The client's brand colour tints the pill background.
- **Summary strips:** Assets (total cost of live assets, book value, needing attention, open fines) and Chemicals (total cost of chemicals = balance x cost per unit) now have strips like Licences. Large amounts are shortened (NGN 4.07M) so nothing overflows; the full figure shows on hover. This also fixes "Total cost of live requests".
- **Licences menu:** moved between Assets and Chemicals, with a sub-menu of types (Regulatory, Equipment operation, Provider, plus Rent and leases and Driver's licences when switched on). Licence, rent and driver's-licence records moved out of Assets into a Register tab on Licences; the Requests tab keeps the approval workflow. Opening one shows the normal asset page with a back link to Licences.
- **Analytics, Value view:** total value of assets, chemicals and licences, after-depreciation value, breakdown by asset group, chemical hazard group, licence type and unit, lists with links, CSV.
- **Fines (optional)** per asset: record, mark paid, waived or disputed, remove. Open fines feed the Assets strip and Value view.
- **Depreciation (optional):** straight-line or reducing balance, by years or percentage, per asset or as a category default (Configuration, Categories). No schedule means carried at cost.
- **Suspend a unit:** the Deactivate button on Organisation structure is now a menu: Suspend for now (keeps data, pauses the unit and everything under it) or Deactivate for good. Resume asks for the two-step code.
- **Assistant library:** new topics for licences, value analytics, fines, depreciation, suspending units, feeds from other systems, chemical requests and the manufacturing pack.
- **Manufacturing sector pack:** production machinery, pressure and thermal equipment, tooling and moulds, gauges and test equipment, electrical and utilities, raw-material lots; Manufacturing dashboard lens; selectable when the System Admin creates a client or installs packs. No manufacturing sample client is shipped (by request).
- **Naming review:** no third-party AI product names appear in the code, comments, docs or package metadata.
- Tests: 211 API tests pass; both type checks clean. Not tested on real Windows or Postgres.


## Batch 25 — fixes before the documents
- "Powered by RootsDX": pinned to the bottom of the sidebar (and fixed on the sign-in page), translucent so it blends with the surface, tinted by the client colour.
- Currency switching: top-bar selector ("As entered" plus any currency with a rate). Display conversion only, using rates kept by the Global Admin (Admin, Operations, Exchange rates; `GET /fx`, `PUT /admin/fx`, audited).
- Summary strips are links to the list they count (Assets, Chemicals, Licences, Analytics Value). Chemicals strip: Chemicals = Healthy + Low + Empty. Licences strip gains Licences, Live, Expired and "Total licence value" (matches Analytics). Dashboard shows assets + chemicals + licences = total.
- Asset, chemical and licence pages: Details left; QR label, Value and fines, Photos and documents on the right; Warranty and spares below.
- Evidence and files: file name opens the image/PDF in a new tab (`?inline=1`); Download kept.
- Licences: tabs become Overview, Holder and responsibility, Conditions and evidence, Renewals, Status. Licences can be held by an organisation or an individual (name, staff number). Renewal request button; `GET /licences?assetId=`.
- Assistant: index refreshes every 12 hours (scheduler) and on demand (Admin, Operations, "Refresh now"; audited). New library articles.
- Add chemical button on Chemicals. Analytics Value tiles no longer clip.
- Tests: 218 passing (7 new in batch25.test.ts).

## Batch 26 — assistant, branding, scanning and admin pages
- CATS Assistant (Admin, Configuration, CATS Assistant, Global Admin): refresh now, and an optional client-owned language-model key (Anthropic, OpenAI or OpenAI-compatible). Key sealed with AES-256-GCM, never returned, audited; used only when the rules and library have no confident answer; only the question, role and role-permitted help articles are sent.
- The assistant index now updates itself a few seconds after any create, edit, import, upload, transfer or approval (debounced per client), and still at least every 12 hours.
- Chat about any record: ask about an asset, chemical or licence by number or name ("Tell me about NG-OGP-001023", "Who is the custodian of Fire pump 16?"). Answers are read inside the person's own scope and role only.
- Exchange rates page (Admin, Configuration, Exchange rates, Global Admin).
- System Admin platform identity (System console, Platform identity): replaces the RootsDX logo, icon, name and link on the sign-in page, in the menu and in "Powered by" for every client. `GET /platform-brand` (public), `PATCH/PUT/DELETE /system/platform-brand`.
- QR scanning: a pop-up camera scanner (BarcodeDetector where available, jsQR everywhere else) tells the person to position the camera over the code, reads it and opens the record. Scan button in the top bar, "Choose a photo" and "Switch camera" options, clear messages if the camera is blocked or missing.
- Every Analytics performance figure is a link; Value chart numbers no longer overflow; submenus stay open as you move between sections; the mobile side menu is a drawer again.
- Tests: 224 passing (5 new in batch26.test.ts).

### Batch 26 addendum — "Powered by" badge
- Uses the RootsDX Consulting logo by default; plain logo, no border, bottom-left of the menu (client pages and System console). Removed from the sign-in screen.
- System Admin can deactivate/reactivate/edit text and logo platform-wide (System console → Platform identity) and per client (Admin → Branding while inside the client). 225 tests.
