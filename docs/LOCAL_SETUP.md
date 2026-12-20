# Running CATS on your own PC (Node.js)

No Docker and no separate database are needed. CATS uses an embedded PostgreSQL (PGlite) and keeps its data in a `data` folder next to the app.

## 1. Install Node.js
Install the current **LTS** (version 20 or newer) from https://nodejs.org. Check with `node -v`.

## 2. Start it
Unzip `CATS-app.zip`, then:

| Windows | macOS / Linux |
|---|---|
| Double-click `start.bat` | `./start.sh` |

Or from any terminal in the folder: `npm run local`.

The first run installs the packages and builds the app (a few minutes, needs internet). Later runs start in seconds.
Open **http://localhost:4000**. Stop with Ctrl+C.

### Windows notes
- Install Node.js with the default options (keep "Add to PATH" ticked), then **close and reopen** any File Explorer or terminal window.
- Unzip with right-click → **Extract All** to a normal folder such as `C:\CATS`, not into a zip preview. A folder name with spaces is fine.
- If Windows SmartScreen says "Windows protected your PC" on `start.bat`, choose **More info → Run anyway** (the file is a plain text script you can open in Notepad).
- When Windows Firewall asks about Node.js, **Allow on private networks**. Choose that only if you want colleagues on your network to reach it at `http://YOUR-PC-NAME:4000`; clicking Cancel still lets you use it on your own PC.
- To stop CATS, close the black window or press Ctrl+C in it.
- PowerShell alternative: `cd C:\CATS\cats-app; npm run local`.

## 3. Sign in
Demo data is loaded on the very first run. Password for every demo account: `Cats@2026!`

| Account | Role |
|---|---|
| admin@heirs.example | Global admin |
| ng.admin@heirs.example | Country admin |
| ops.head@heirs.example | Department admin |
| custodian@heirs.example | Custodian |
| hse@heirs.example | Compliance |
| approver@heirs.example | Approver |
| auditor@heirs.example | Auditor |

The app asks you to set a device passcode the first time (it protects the offline copy on that browser).

## Where things are kept
| What | Where |
|---|---|
| Database | `data/pgdata` |
| Signing key (keeps you signed in across restarts) | `data/jwt.secret` |
| Backups | `data/backups` |
| Uploaded files | inside the database, unless you set `S3_*` |

To reset to a fresh demo: stop the app and delete the `data` folder. To keep a copy of your work: copy the `data` folder while the app is stopped, or use Admin → Platform → Backup.

## Settings (optional)
Copy `.env.example` to `.env` and uncomment what you need. Useful ones: `PORT=4000`, `CATS_DATA_DIR=D:\cats-data`, `SEED=false` (start empty, no demo data), `DATABASE_URL=postgres://…` (use your own PostgreSQL instead of the embedded one).
Email, Oracle Fusion, SSO and the rest are configured in the app under Admin → Integrations, or by the variables in `.env.example`.

## Developing
`npm run dev:server` (API with auto-reload, port 4000) and `npm run dev:client` (UI with hot reload, http://localhost:5173), in two terminals. `npm test` runs the API tests. After pulling changes, `node scripts/local.mjs --rebuild` rebuilds the production bundle.

## Troubleshooting
- **"Port 4000 in use"**: set `PORT=4001` in `.env`.
- **Build fails on first run**: check the internet connection and that `node -v` is 20+; delete `node_modules` and run again.
- **Notifications on your PC (installable app)**: browsers treat `localhost` as secure, so offline mode and install-as-app work. From another device on your network you need HTTPS (see DEPLOYMENT.md).
