# Training material

## Sessions (suggested)
| Audience | Length | Content |
|---|---|---|
| Custodians and site staff | 90 min | Sign-in and set-up on phone; scan and look up; register an asset; evidence; transfers; alerts; working offline and the passcode; Sync Centre |
| Approvers and unit heads | 60 min | Approval queue; what to check before approving; maker-checker; transfers and decommissioning; reports and scheduled reports |
| HSE and chemical controllers | 60 min | Chemical register, stock ledger, safety data sheets, incompatibility warnings, disposal workflow |
| Administrators | 2 hours | Users and roles; scopes; bulk uploads; categories and fields; alert rules; branding; security settings (two-step, single sign-on, API keys, webhooks); storage; backup and health; retention |
| Auditors | 45 min | Audit log, filters, export, reading history |

## Quick reference for custodians
1. **Sign in**, set a passcode when asked (needed to use the app offline; it cannot be recovered).
2. **Find an asset**: Scan a QR code, or search by number or name. Works offline for assets you have opened or that were pre-loaded.
3. **Register**: New asset, fill the mandatory fields, attach photos, submit. An approver must approve it.
4. **Change custody**: open the asset, Transfer, choose the destination. It takes effect when approved.
5. **Alerts**: acknowledge, then resolve with a note. Expiring items warn 30, 14 and 7 days before.
6. **Offline**: keep working. Items show "waiting to upload"; when signed in again they upload. Check Sync Centre for anything needing your decision.
7. **Lost phone**: tell your administrator at once; they can sign the device out and wipe its local data.

## Administrator checklist
Weekly: Admin > Platform health; failed notifications; sync problems; pending imports. Monthly: users and roles review, API keys and webhooks review, backup restore test. Before leave or role change: reassign custodianship and remove access.

## Trainer notes
Use the UAT scripts as exercises. Run each session on the UAT system with named test accounts, never production data. Collect questions into a short FAQ for the first month. Aim for every custodian to have registered one asset and performed one offline sync before go-live.
