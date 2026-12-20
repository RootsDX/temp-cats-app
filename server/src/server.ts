import * as P25 from "./platform25.js";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import express from "express";
import { createApp } from "./app.js";
import { openDb } from "./db.js";
import { SCHEMA } from "./schema.js";
import { ensurePlatform, SYSTEM_ADMIN_EMAIL } from "./clients.js";
import { runFullScan } from "./scan.js";
import { asLeader } from "./jobs.js";
import { loadDemoData } from "./demo-data.js";
import { loadTolaramData } from "./demo-tolaram.js";
import { sealPending } from "./auditseal.js";
import { dispatchPending } from "./notify.js";
import { dispatchWebhooks } from "./integrations.js";
import { runFolderImports, actorByEmail } from "./folderimport.js";
import * as Fu from "./fusion.js";
import { runBackupIfDue } from "./backupjob.js";

const db = await openDb();
await db.exec(SCHEMA);
const n = (await db.query<any>(`SELECT count(*)::int AS n FROM users`)).rows[0].n;
const seedOk = process.env.NODE_ENV === "production" ? process.env.SEED === "true" : process.env.SEED !== "false"; // demo data is never loaded into production unless asked
await ensurePlatform(db); // System Admin, sector catalogue, and any pre-existing organisation becomes a client
if (n === 0 && seedOk) console.log(`Platform ready. System Admin: ${SYSTEM_ADMIN_EMAIL()} (password for all demo users: Cats@2026!)`);
if (process.env.DEMO_DATA === "true") { const r = await loadDemoData(db); if (r.loaded) console.log(`Loaded sample data: ${r.assets} assets, ${r.people} more people, ${r.workOrders} work orders, ${r.alerts} alerts.`); const t = await loadTolaramData(db); if (t.loaded) console.log(`Loaded Tolaram Group: ${t.assets} assets, ${t.people} more people.`); }
if (process.env.NODE_ENV === "production" && !process.env.JWT_SECRET) { console.error("JWT_SECRET must be set in production"); process.exit(1); }

const app = createApp(db);
// Serve the built PWA from the same process when present (npm run build, then npm start)
const dist = path.resolve(process.env.CLIENT_DIST ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "../../client/dist"));
if (fs.existsSync(dist)) {
  app.use(express.static(dist, { setHeaders: (res, f) => { if (f.endsWith("sw.js") || f.endsWith("index.html")) res.setHeader("Cache-Control", "no-cache"); } }));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(dist, "index.html")));
}
const port = Number(process.env.PORT ?? 4000);
const server = app.listen(port, () => console.log(`CATS API listening on http://localhost:${port}`));
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => { console.log(`${sig}: shutting down`); server.close(() => void db.close().finally(() => process.exit(0))); setTimeout(() => process.exit(1), 10_000).unref(); });
const scan = () => asLeader(db, "scan", () => db.tx((q) => runFullScan(q, new Date().toISOString().slice(0, 10)))).then((r) => console.log("alert scan", r)).catch((e) => console.error("alert scan failed", e));
setInterval(() => void asLeader(db, "outbox", () => dispatchPending(db)).catch((e) => console.error("dispatch failed", e)), 30_000); // outbox: email / SMS with retry
setInterval(() => void asLeader(db, "webhooks", () => dispatchWebhooks(db)).catch((e) => console.error("webhook dispatch failed", e)), 15_000);
setInterval(() => void asLeader(db, "folderimport", () => runFolderImports(db)).catch((e) => console.error("folder import failed", e)), 5 * 60_000);
setTimeout(scan, 3000); setInterval(scan, 60 * 60 * 1000);
setInterval(() => void asLeader(db, "auditseal", () => sealPending(db)).catch((e) => console.error("audit seal failed", e)), 60 * 60_000); // tamper-evidence seals
setTimeout(() => void asLeader(db, "auditseal", () => sealPending(db)).catch((e) => console.error("audit seal failed", e)), 90_000);

// Scheduled Oracle Fusion pull (only when FUSION_SYNC_HOURS and FUSION_SYNC_AS are set)
setInterval(async () => {
  const c = Fu.fusionConfig(); if (!c || !c.syncHours || !c.syncAs) return;
  try { await asLeader(db, "fusion", async () => {
    const u = await actorByEmail(db, c.syncAs); if (!u) return console.error("Fusion sync: account", c.syncAs, "not found"); const last = await Fu.lastSync(db, u.clientId);
    for (const kind of ["users", "assets"] as const) { const at = last[kind]?.at ? Date.parse(last[kind].at) : 0; if (Date.now() - at >= c.syncHours * 3600_000) await Fu.sync(db, u, kind, { onNewUsers: (e) => Fu.inviteUsers(db, u, e) }); }
  }); } catch (e) { console.error("Fusion sync failed", e); }
}, 10 * 60_000);

// Assistant index: rebuilt every 12 hours for each company that has the assistant on
setInterval(() => void asLeader(db, "assistantindex", () => P25.refreshDueIndexes(db)).catch((e) => console.error("assistant refresh failed", e)), 30 * 60_000);
setTimeout(() => void asLeader(db, "assistantindex", () => P25.refreshDueIndexes(db)).catch((e) => console.error("assistant refresh failed", e)), 120_000);

// Scheduled backup (only when BACKUP_DIR is set)
setInterval(() => void asLeader(db, "backup", () => runBackupIfDue(db)).catch((e) => console.error("scheduled backup failed", e)), 30 * 60_000);
setTimeout(() => void asLeader(db, "backup", () => runBackupIfDue(db)).catch((e) => console.error("scheduled backup failed", e)), 60_000);
