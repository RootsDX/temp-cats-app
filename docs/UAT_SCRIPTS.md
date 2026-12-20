# User acceptance test scripts

How to use: run on the UAT environment with the named role. Record Pass/Fail, tester, date and a note for each. A defect is anything where the result differs from "Expected". Exit criteria: all Critical scripts pass, no open high-severity defects, business owner signs.

Demo accounts (demo data only; password Cats@2026!): admin, ng.admin, gh.admin, ops.head, custodian, ph.custodian, hse, approver, auditor, all @heirs.example.

| ID | Priority | Role | Steps | Expected |
|---|---|---|---|---|
| UAT-01 | Critical | Any | Sign in with a wrong password six times, then the right one | Throttle message after repeated failures; later sign-in works |
| UAT-02 | Critical | New user | Open the emailed set-password link, set a password, sign in | Password saved; link cannot be reused |
| UAT-03 | Critical | Admin | Turn on two-step sign-in, scan the code, sign out and in | Code requested; wrong code refused; recovery code works once |
| UAT-04 | Critical | Custodian | Register an asset with all mandatory fields, submit | Asset gets a number and QR code; status Pending review |
| UAT-05 | Critical | Approver | Approve the asset from UAT-04 | Status Active; custodian notified; audit shows both people |
| UAT-06 | Critical | Custodian | Try to approve own asset | Refused (maker cannot be checker) |
| UAT-07 | High | Custodian | Scan the asset's QR code with a phone | Asset page opens within 3 seconds |
| UAT-08 | Critical | Custodian | Transfer an asset to another unit; approver approves | Custody changes only after approval; history recorded |
| UAT-09 | High | Custodian | Upload a PDF, a JPG and an .exe as evidence | PDF and JPG accepted; .exe refused with the allowed list |
| UAT-10 | High | Custodian | Upload a file over 10 MB | Refused with a size message |
| UAT-11 | Critical | Custodian | Set an expiry date 20 days ahead; run the alert scan | Alert and notification raised once, not repeated |
| UAT-12 | High | Custodian | Acknowledge, then resolve the alert with a note | States change; audit entries made |
| UAT-13 | Critical | Custodian | Go offline (flight mode); open the app, set a passcode, register an asset, scan a known QR | Works offline; item shows "waiting to upload" |
| UAT-14 | Critical | Custodian | Reconnect | Queue uploads; Sync Centre shows Synced; asset appears for others |
| UAT-15 | High | Two users | Edit the same asset offline and online, then sync | Conflict shown in Sync Centre with both versions to choose from |
| UAT-16 | High | Custodian | Lock the app, enter a wrong then correct passcode | Wrong refused; correct unlocks; data intact |
| UAT-17 | High | Admin | Wipe a user's devices; sign in on that device | Local data erased at sign-in; user signed out immediately |
| UAT-18 | High | Admin | Bulk upload users with one bad row | Good rows created, bad row listed with reason; tracking shows the batch |
| UAT-19 | High | Admin | Bulk upload assets; download the result as PDF, Excel, CSV | Files open and match the screen |
| UAT-20 | High | Admin | Replace logo and favicon | New images show after refresh; .exe refused |
| UAT-21 | High | HSE | Receive chemical stock; issue below reorder level | Reorder alert; ledger balances |
| UAT-22 | High | HSE | Issue a chemical without a current safety data sheet | Blocked |
| UAT-23 | High | HSE | Record an incompatible chemical in one store | Conflict warning |
| UAT-24 | High | Custodian | Create a maintenance plan; complete the work order with evidence | Next due date moves; history kept |
| UAT-25 | High | Ops head | Run the compliance report; download Excel | Figures match the screen and respect the unit scope |
| UAT-26 | Medium | Ops head | Schedule a weekly report | File appears in run history and by email |
| UAT-27 | Critical | Auditor | Open the audit log; filter by user and date; export | Complete, read-only, export matches |
| UAT-28 | Critical | Custodian | Try to open an asset in another country's unit | Not visible |
| UAT-29 | High | Custodian | Decommission an asset | Record with method and evidence; asset read-only |
| UAT-30 | Medium | Admin | Create an API key; read assets with it; try to write | Read works; write refused |
| UAT-31 | Medium | Admin | Create a webhook; change an asset | Signed delivery arrives; failures retried |
| UAT-32 | Medium | User | Sign in with single sign-on (if configured) | Signs in to the matching existing account only |
| UAT-33 | High | Admin | Download a full backup; restore into an empty test system | Records and files present; sign-in works |
| UAT-34 | High | All | Open on a phone and a laptop; use the main flows | Layout usable; no clipped text |
| UAT-35 | Medium | Tester | Run `scripts/load-test.mjs` and `scripts/security-check.mjs` | Pass at the agreed targets |

Sign-off: business owner ______  IT owner ______  Date ______
