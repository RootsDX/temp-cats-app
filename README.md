# CATS – Critical Asset Tracking System (Release 1 core slice)

Reference implementation of the CATS FRD v3.0 for Heirs Energies Limited (prepared by RootsDX Consulting).
React + TypeScript offline-first PWA, Node/Express API, PostgreSQL.

## What is in this slice

| Module | Delivered |
|---|---|
| Asset register + QR | Category-driven forms, auto asset numbers, duplicate detection, search/filter/sort/paging, CSV export (formula-injection safe), QR label (link only), scan/find page |
| Lifecycle, custody, approvals | Draft → Pending review → Approved → Active → Suspended / Transferred / Retired → Archived; maker-checker on approval, retirement, transfers; custody history; transfer request → approve → dispatch → receive |
| Alerts, compliance, evidence | Derived compliance from mandatory obligations + verified, unexpired evidence; evidence versioning and verification (uploader cannot verify); exceptions; idempotent expiry alerts at 90/60/30/15/10/3 days, 24 h and expiry date; escalation after 2 and 5 days; overdue inspection alerts |
| Offline + Sync Centre | IndexedDB queue, idempotent replay (`clientTxId`), cached reads with "saved data" banner, field-level conflict detection on high-risk fields (owner, unit, expiry, risk, compliance, quantity), side-by-side resolution, 7-day offline authorisation window, wipe on sign-out |
| Cross-cutting | Role permission ∩ organisational scope enforced server-side; append-only audit log (database trigger); Idempotency-Key replay; login lockout; helmet |

## Run it (no database install needed)

```bash
npm install
npm run dev:server     # API on :4000, embedded Postgres, demo data seeded
npm run dev:client     # UI on http://localhost:5173 (proxies /api)
```

**Easiest: run it on your PC** – install Node.js 20+, then run `npm install` then `npm run local`. See [docs/LOCAL_SETUP.md](docs/LOCAL_SETUP.md).

Production-style, single process: `npm run build && npm start` then open http://localhost:4000.

To use a real PostgreSQL: set `DATABASE_URL` (the schema is created automatically). Set `JWT_SECRET` in production (the server refuses to start without it).
Without `DATABASE_URL` the data is in memory and resets on restart (set `PGLITE_DIR=./pgdata` to persist).

## Demo accounts (password `Cats@2026!`)

`admin@`, `ng.admin@`, `gh.admin@`, `ops.head@`, `custodian@`, `ph.custodian@`, `hse@`, `approver@`, `auditor@` + `heirs.example`.
Try: sign in as `ph.custodian` (sees only Port Harcourt), as `custodian` and go offline in DevTools (Network → Offline) to edit an asset, then reconnect.
Conflict demo: edit an asset's expiry offline as `custodian`, change the same expiry online as `ops.head`, then reconnect.

## Tests

`npm test` – 225 API tests covering scope isolation, role checks, maker-checker, duplicates, versioning, transfers, evidence/compliance, maintenance plans and work orders, chemical controls and disposal, notification delivery, reports and schedules, two-factor sign-in, links, SSO, API keys, webhooks, bulk actions, retention, backup and restore, alert idempotency, sync idempotency/conflicts/ledger/window, audit immutability, CSV safety, idempotency keys. The UI was smoke-tested in a headless browser (login → list → detail → offline edit → queue → automatic sync).

See `docs/BUILD_STATUS.md` for the module-by-module record of what is built and what is pending.

## Added in batch 2
User and role administration, organisation editor, logo / favicon / name settings (Global Admin), validated file uploads (PDF, images, XLSX, CSV only), bulk upload of users and assets with templates and history, downloads in CSV / XLSX / PDF, QR label PNG and PDF sheet. Tests: 38.

## Not in this slice (be aware before go-live)

- **File storage:** files are stored in the database; no virus scanning or object storage yet.
- **Email/SMS:** notifier is a logging stub (`setNotifier` is the integration point). In-app alerts work.
- **Identity:** local email + password with JWT; no SSO/MFA or emailed reset/invitation links (admins issue temporary passwords).
- **Category editor**, scheduled reports, work-order management and chemical stock thresholds are not built.
- **Offline security:** the offline cache is plain IndexedDB (not encrypted); the app clears it on sign-out only. Review against your device policy (MDM / disk encryption) before field rollout.
- **Offline creates** are queued but a created-offline asset cannot be edited until it syncs.
- The scheduler runs inside the API process (hourly); run a single instance or move it to a job runner.
- Numeric targets (performance, availability) from the PRD are proposals and have not been load tested.
