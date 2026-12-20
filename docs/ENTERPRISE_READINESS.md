# CATS enterprise readiness (Batch 16)

This page says what CATS does today for large-enterprise use in oil and gas and FMCG, how it maps to common control frameworks, and what is still the customer's job or still to build. It supports an audit; it is not a certification. ISO 27001 and SOC 2 certify an organisation and its operations, not a piece of software.

## What Batch 16 added

| Area | What it does |
|---|---|
| Industry packs | One click adds ready-made categories. **Oil and gas:** pressure equipment and relief valves, hazardous-area (Ex) equipment, safety-critical elements, lifting equipment, calibrated instruments. **FMCG:** production lines, critical control point equipment, cold chain, weighing equipment, ingredient and packaging lots. Each has typed fields (text, number, date, choice) and the evidence that sets the asset's expiry. Intervals and certificates are starting points that the client's HSE and quality teams must confirm. |
| Typed fields | Category fields can now be dates and choices from a list. Dates, numbers and choices are validated on the server for every route (web, bulk upload, sync, API). |
| Access reviews | A Global or Country Admin starts a review of every role in a unit. Each assignment is kept or removed by a different administrator. Closing the review removes the marked roles, signs those people out and writes each removal to the audit log. Nobody reviews their own access; only a Global Admin reviews Global and Country Admin roles. |
| Audit seals | Every hour new audit events are fingerprinted (SHA-256) and chained to the previous seal. Platform → Audit log integrity re-checks the whole chain and reports the first changed, removed or missing item. Seals cannot be edited or deleted. Keep a copy of the latest seal hash outside the system. |
| Scale | 28 database indexes on the columns used by lists, alerts, audit search, work orders, roles and sync. |
| Several servers | Background jobs (alert scan, email and SMS sending, webhooks, folder import, backups, Fusion pull, audit sealing) take a database lock, so running two or more CATS servers does not send things twice. Login lockout is now stored in the database, so every server applies the same lockout. |

## Control mapping (what in CATS supports each control)

| Control area | ISO 27001:2022 Annex A | SOC 2 criteria | Where it is in CATS |
|---|---|---|---|
| Access control and least privilege | 5.15, 5.18, 8.2 | CC6.1, CC6.2, CC6.3 | Seven roles, permission intersected with organisation scope; grants limited to the granter's own level |
| Periodic access review | 5.18 | CC6.2, CC6.3 | Access reviews (new) |
| Authentication | 5.17, 8.5 | CC6.1 | Password policy, TOTP two-factor (can be required by role), OIDC and SAML single sign-on, lockout after 5 failures, session limits and idle sign-out |
| Segregation of duties | 5.3 | CC5.1 | Maker-checker approvals; no self-review in access reviews; no self-approval |
| Logging and tamper evidence | 8.15, 8.17 | CC7.2 | Append-only audit log with database trigger plus hourly hash-chained seals (new) |
| Change and configuration | 8.9, 8.32 | CC8.1 | Category and setting changes audited with before and after values |
| Backup and recovery | 8.13 | A1.2, A1.3 | Scheduled backups, restore drill script, point-in-time recovery readiness check |
| Data retention and legal hold | 5.33, 8.10 | C1.2 | Retention rules, legal hold, controlled deletion |
| Secure transfer and API access | 8.20, 8.26 | CC6.7 | HTTPS behind the customer's proxy, read-only API keys and OAuth clients, HMAC-signed webhooks |
| Malware handling | 8.7 | CC6.8 | File-type validation and virus scan on every upload |
| Privacy (NDPR, GDPR) | 5.34 | P-series | Scoped access, retention, audit; **no automated data-subject export or erasure yet** (see below) |

## Sizing guidance (design target: hundreds of thousands of assets, thousands of users)

- Use PostgreSQL, not the embedded database. Run two or more CATS servers behind a load balancer; every server must use the same `DATABASE_URL` and `JWT_SECRET`.
- Use object storage (S3 settings) for files so every server can read them, and set `PITR_REQUIRED=true` with WAL archiving on the database.
- Put a managed database with a read replica and automatic failover under it. CATS needs no change for failover; connections reconnect.
- Run `docs/` load-test scripts against a copy of production data before go-live.

## Known limits (be honest with auditors and with the client)

1. **API rate limits are counted per server.** With three servers the effective limit is three times the setting. Login lockout is shared.
2. **Asset lists use page numbers.** Pages deep into hundreds of thousands of rows are slower; narrow the filter instead. Cursor paging is a later improvement.
3. **Search uses substring matching without a trigram index.** Fast to tens of thousands of assets; at hundreds of thousands, enable the `pg_trgm` extension and add trigram indexes on asset name and number (a one-line change per index).
4. **Data-subject requests** (export a person's data, erase or anonymise a person) are handled by the administrator and the audit log today; there is no one-click tool.
5. **Accessibility:** the interface follows good practice (keyboard focus, contrast, reduced motion), but no formal WCAG 2.2 audit has been done.
6. **Languages:** English only. Dates and units follow country settings.
7. **Not provided:** SCIM user provisioning, field-level encryption with customer-managed keys, SIEM streaming. Webhooks and the audit export can feed a SIEM today.
8. **Industry packs** use common industry reference points (for example IEC 60079 for Ex equipment, HACCP for food safety, legal metrology for scales). They are not legal advice; the client must confirm intervals and evidence with its regulators and quality system.
9. Not tested here: behaviour with more than one server on a real PostgreSQL cluster (the lock logic is unit-tested only on the embedded database); a real load test; a penetration test.

## Suggested next batches

Data-subject tooling, cursor paging and trigram search, permit-to-work and isolation records for oil and gas, batch recall tracing for FMCG, a WCAG 2.2 audit, French and Portuguese for the regions, SCIM, and SIEM streaming.
