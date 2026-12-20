# Data migration plan

## Order of load
1. **Organisation tree** (countries, regions, sites, units): created in Admin > Organisation. Countries are created by an administrator in the database or by seeding; agree the tree with Heirs first.
2. **Categories and fields**: Admin > Categories. Confirm the risk classes and mandatory fields with the business owner.
3. **Users and roles**: Admin > Bulk upload > Users (template available). One row per role per email. New users get a set-password link by email (or use a folder import from the HR export).
4. **Assets**: Bulk upload > Assets (template is generated per category). Rows go in as drafts, or as pending review if ticked, so the approval step still applies.
5. **Evidence files**: attach to assets after load (PDF, PNG, JPG, GIF, WEBP, XLSX, CSV; 10 MB each).
6. **Opening balances**: chemical stock quantities and maintenance plans, entered through the screens.

## Method
- **Extract** from the existing registers (spreadsheets, ERP). Map each source column to the template column; keep a mapping sheet.
- **Clean first**: duplicate asset numbers, free-text units, missing owners, dates in mixed formats. The import reports every bad row by number and reason, so run it in *validate* mode repeatedly until the failed count is zero or accepted.
- **Rehearse**: do a full load into a test copy, reconcile counts, then repeat for go-live. Limits: 1,000 asset rows or 300 user rows per file, so split larger registers.
- **Reconcile**: compare totals per unit and category with the source, spot-check 5% of assets (including every Critical one), and have each unit head sign off a printed list (Reports > Asset register).
- **Cut-over**: freeze changes in the old register, run the final load, verify, announce go-live, retire the old register as read-only.

## Rollback
Take a backup before the final load. A bad load is corrected by editing or decommissioning the affected assets, or by restoring the backup if nothing else has happened since.

## Sign-off checklist
Counts reconciled by unit and category; every Critical asset checked; owners and custodians resolved to real users; evidence for Critical assets attached; approvers confirmed; backup taken and restore tested.
