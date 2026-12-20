import { readSetting, writeSetting } from "./settings.js";
import { recoveryStatus } from "./recovery.js";
import zlib from "node:zlib";
import { z } from "zod";
import type { Db, Queryable } from "./db.js";
import type { AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, conflict } from "./errors.js";
import { providers } from "./notify.js";
import { checkStorage } from "./s3.js";
import { backupConfig, lastBackup } from "./backupjob.js";

// ---------- retention ----------
export const RETENTION_DEFAULTS = { archiveRetiredAfterDays: 365, purgeDeliveredNotificationsAfterDays: 90, purgeResolvedAlertsAfterDays: 365, purgeSyncHistoryAfterDays: 90 };
export type Retention = typeof RETENTION_DEFAULTS;
const RetentionIn = z.object({ archiveRetiredAfterDays: z.number().int().min(30).max(3650), purgeDeliveredNotificationsAfterDays: z.number().int().min(7).max(3650), purgeResolvedAlertsAfterDays: z.number().int().min(30).max(3650), purgeSyncHistoryAfterDays: z.number().int().min(7).max(3650) }).strict();
export async function getRetention(q: Queryable, clientId?: string | null): Promise<Retention> { const r = await readSetting<any>(q, "retention", clientId); return { ...RETENTION_DEFAULTS, ...(r.value ?? {}) }; }
export async function saveRetention(q: Queryable, u: AuthUser, raw: unknown) {
  const v = RetentionIn.parse(raw); const before = await getRetention(q, u.clientId);
  await writeSetting(q, "retention", u.clientId, v, u.id);
  await audit(q, u, { objectType: "config", action: "retention.changed", before, after: v }); return v;
}
/** The audit log is never purged (it is append-only by design). Everything else here is operational data. Each client's own rule applies to its own data only. */
export async function applyRetention(q: Queryable, u: AuthUser | null, dryRun: boolean, clientId?: string | null): Promise<any> {
  if (clientId === undefined) {
    if (u?.clientId) clientId = u.clientId;
    else { // scheduled run: every client in turn
      const parts: any[] = []; for (const c of (await q.query<any>(`SELECT id FROM clients`)).rows) parts.push(await applyRetention(q, u, dryRun, c.id));
      return { dryRun, assetsToArchive: parts.flatMap((p) => p.assetsToArchive), notifications: parts.reduce((s, p) => s + p.notifications, 0), resolvedAlerts: parts.reduce((s, p) => s + p.resolvedAlerts, 0), syncHistory: parts.reduce((s, p) => s + p.syncHistory, 0) };
    }
  }
  const r = await getRetention(q, clientId);
  const mine = `(SELECT id FROM org_units WHERE client_id=$2)`; const people = `(SELECT ra.user_id FROM role_assignments ra WHERE ra.scope_unit_id IN ${mine})`;
  const toArchive = (await q.query<any>(`SELECT a.id, a.asset_no, a.org_unit_id FROM assets a WHERE a.org_unit_id IN ${mine} AND a.lifecycle='retired' AND NOT a.legal_hold AND a.updated_at < now() - ($1::int * interval '1 day') ORDER BY a.asset_no`, [r.archiveRetiredAfterDays, clientId])).rows;
  const count = async (sql: string, p: any[]) => Number((await q.query<any>(sql, p)).rows[0].n);
  const NOTE = `FROM notifications WHERE user_id IN ${people} AND state IN ('sent','logged') AND created_at < now() - ($1::int * interval '1 day')`;
  const ALERT = `FROM alerts WHERE asset_id IN (SELECT id FROM assets WHERE org_unit_id IN ${mine}) AND state='resolved' AND COALESCE(resolved_at,created_at) < now() - ($1::int * interval '1 day')`;
  const SYNC = `FROM sync_transactions WHERE user_id IN ${people} AND state IN ('synced','resolved','discarded') AND received_at < now() - ($1::int * interval '1 day')`;
  const out = {
    dryRun, assetsToArchive: toArchive.map((a) => a.asset_no),
    notifications: await count(`SELECT count(*)::int AS n ${NOTE}`, [r.purgeDeliveredNotificationsAfterDays, clientId]),
    resolvedAlerts: await count(`SELECT count(*)::int AS n ${ALERT}`, [r.purgeResolvedAlertsAfterDays, clientId]),
    syncHistory: await count(`SELECT count(*)::int AS n ${SYNC}`, [r.purgeSyncHistoryAfterDays, clientId]),
  };
  if (dryRun) return out;
  for (const a of toArchive) {
    await q.query(`UPDATE assets SET lifecycle='archived', version=version+1, updated_at=now() WHERE id=$1`, [a.id]);
    await audit(q, u, { objectType: "asset", objectId: a.id, unitId: a.org_unit_id, action: "asset.archived", reason: `Retention rule: retired for more than ${r.archiveRetiredAfterDays} days`, before: { lifecycle: "retired" }, after: { lifecycle: "archived" }, source: "retention" });
  }
  await q.query(`DELETE ${NOTE}`, [r.purgeDeliveredNotificationsAfterDays, clientId]);
  await q.query(`DELETE ${ALERT}`, [r.purgeResolvedAlertsAfterDays, clientId]);
  await q.query(`DELETE ${SYNC}`, [r.purgeSyncHistoryAfterDays, clientId]);
  await audit(q, u, { objectType: "config", action: "retention.applied", after: { archived: toArchive.length, notifications: out.notifications, resolvedAlerts: out.resolvedAlerts, syncHistory: out.syncHistory }, source: u ? "web" : "retention" });
  return out;
}

// ---------- health ----------
export const markScan = (q: Queryable, result: any) => q.query(`INSERT INTO app_settings (key,value) VALUES ('last_scan',$1::jsonb) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, [JSON.stringify({ at: new Date().toISOString(), result })]);
const started = Date.now();
export async function health(q: Db, clientId?: string | null) {
  const t0 = Date.now(); await q.query(`SELECT 1`); const dbMs = Date.now() - t0;
  const one = async (sql: string) => (await q.query<any>(sql)).rows[0];
  const mine = clientId ? `(SELECT id FROM org_units WHERE client_id='${clientId.replace(/[^0-9a-f-]/gi, "")}')` : null;
  const [users, assets, files, outbox, sync, scan, audits] = await Promise.all([
    one(`SELECT count(*) FILTER (WHERE status='active')::int AS active, count(*)::int AS total FROM users${mine ? ` WHERE id IN (SELECT user_id FROM role_assignments WHERE scope_unit_id IN ${mine})` : ""}`),
    one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE lifecycle='active')::int AS active FROM assets${mine ? ` WHERE org_unit_id IN ${mine}` : ""}`),
    one(`SELECT count(*)::int AS n, COALESCE(sum(size),0)::float AS bytes FROM files`),
    one(`SELECT count(*) FILTER (WHERE state='pending')::int AS pending, count(*) FILTER (WHERE state='failed')::int AS failed FROM notifications`),
    one(`SELECT count(*) FILTER (WHERE state IN ('failed','conflict'))::int AS "needsAttention" FROM sync_transactions`),
    one(`SELECT value FROM app_settings WHERE key='last_scan'`), one(`SELECT count(*)::int AS n FROM audit_events${mine ? ` WHERE unit_id IN ${mine}` : ""}`),
  ]);
  const storage = await checkStorage(); const bc = backupConfig(); const lb = await lastBackup();
  const scanAt = scan?.value?.at ? new Date(scan.value.at) : null; const scanAgeMin = scanAt ? Math.round((Date.now() - scanAt.getTime()) / 60000) : null;
  const checks = [
    { name: "Database", ok: true, detail: `${dbMs} ms round trip` },
    { name: "Hourly scan", ok: scanAgeMin === null || scanAgeMin < 150, detail: scanAt ? `last ran ${scanAgeMin} min ago` : "has not run yet" },
    { name: "Notification queue", ok: outbox.failed === 0 && outbox.pending < 200, detail: `${outbox.pending} waiting, ${outbox.failed} failed` },
    { name: "Email delivery", ok: true, detail: providers().email ? "SMTP configured" : "not configured: messages are only logged" },
    { name: "File storage", ok: storage.ok, detail: storage.mode === "s3" ? (storage.ok ? "object storage reachable" : `object storage problem: ${(storage as any).error}`) : "files are kept in the database" },
    { name: "Scheduled backup", ok: !bc || (!!lb && Date.now() - lb.at.getTime() < bc.everyHours * 3600_000 * 2 + 3600_000), detail: !bc ? "not set up: set BACKUP_DIR (or rely on your own database backups)" : lb ? `last copy ${lb.at.toISOString().slice(0, 16).replace("T", " ")} UTC` : "no backup yet" },
    ...(q.kind === "postgres" && process.env.PITR_REQUIRED === "true" ? [await (async () => { const r = await recoveryStatus(q); return { name: "Point-in-time recovery", ok: !!r.pitrReady, detail: r.summary }; })()] : []),
    { name: "Sync backlog", ok: sync.needsAttention < 50, detail: `${sync.needsAttention} need attention` },
  ];
  return { status: checks.every((c) => c.ok) ? "healthy" : "attention", checks, uptimeSeconds: Math.round((Date.now() - started) / 1000), node: process.version, users, assets, files: { count: files.n, megabytes: Math.round(files.bytes / 1048576 * 10) / 10 }, outbox, audits: audits.n, lastScan: scan?.value ?? null };
}

// ---------- backup / restore ----------
const SKIP = new Set<string>([]);
async function tables(q: Queryable) { return (await q.query<any>(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1`)).rows.map((r) => r.t as string).filter((t) => !SKIP.has(t)); }
const enc = (v: any): any => Buffer.isBuffer(v) || v instanceof Uint8Array ? { $b64: Buffer.from(v).toString("base64") } : v instanceof Date ? v.toISOString() : v;
export async function createBackup(q: Queryable, u: AuthUser) {
  const snap: any = { format: "cats-backup", version: 1, createdAt: new Date().toISOString(), tables: {} };
  for (const t of await tables(q)) snap.tables[t] = (await q.query<any>(`SELECT * FROM "${t}"`)).rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, enc(v)])));
  await audit(q, u, { objectType: "platform", action: "backup.created", after: { tables: Object.keys(snap.tables).length, rows: Object.values<any>(snap.tables).reduce((s, r) => s + r.length, 0) } });
  return zlib.gzipSync(Buffer.from(JSON.stringify(snap)));
}
/** Restores into an EMPTY database only. Restoring over live data is refused so a mistake can never destroy records. */
export async function restoreBackup(db: Db, gz: Buffer) {
  let snap: any; try { snap = JSON.parse(zlib.gunzipSync(gz).toString("utf8")); } catch { throw bad("This is not a CATS backup file."); }
  if (snap?.format !== "cats-backup" || !snap.tables) throw bad("This is not a CATS backup file.");
  if (Number((await db.query<any>(`SELECT count(*)::int AS n FROM users`)).rows[0].n) > 0) throw conflict("Restore is only allowed into an empty database. Start a new instance, then restore.");
  if (Array.isArray(snap.tables.org_units)) { // a unit must exist before its children, whatever order the rows were read in
    const rows: any[] = snap.tables.org_units; const done = new Set<string>(); const ordered: any[] = []; let left = rows;
    while (left.length) { const next = left.filter((r) => !r.parent_id || done.has(r.parent_id)); if (!next.length) { ordered.push(...left); break; } for (const r of next) { done.add(r.id); ordered.push(r); } left = left.filter((r) => !next.includes(r)); }
    snap.tables.org_units = ordered;
  }
  return db.tx(async (q) => {
    let pending = Object.keys(snap.tables).filter((t) => snap.tables[t].length); let total = 0;
    for (let pass = 0; pass < 10 && pending.length; pass++) {
      const failed: string[] = [];
      for (const t of pending) {
        await q.query(`SAVEPOINT rt`);
        try { for (const row of snap.tables[t]) { const cols = Object.keys(row); const vals = cols.map((c) => { const v = row[c]; return v && typeof v === "object" && "$b64" in v ? Buffer.from(v.$b64, "base64") : v !== null && typeof v === "object" ? JSON.stringify(v) : v; });
          await q.query(`INSERT INTO "${t}" (${cols.map((c) => `"${c}"`).join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")})`, vals); }
          await q.query(`RELEASE SAVEPOINT rt`); total += snap.tables[t].length; }
        catch (e: any) { if (process.env.DEBUG_RESTORE) console.error("restore", t, e.message); await q.query(`ROLLBACK TO SAVEPOINT rt`); failed.push(t); }
      }
      if (failed.length === pending.length) throw bad(`Restore stopped: could not load ${failed.join(", ")}.`);
      pending = failed;
    }
    // sequences must continue after the restored data, or the next insert collides
    const seqs = (await q.query<any>(`SELECT c.table_name AS t, c.column_name AS c, pg_get_serial_sequence('"' || c.table_name || '"', c.column_name) AS s FROM information_schema.columns c WHERE c.table_schema='public' AND c.column_default LIKE 'nextval%'`)).rows;
    for (const s of seqs) if (s.s) await q.query(`SELECT setval($1, GREATEST((SELECT COALESCE(max("${s.c}"),0) FROM "${s.t}"), 1))`, [s.s]);
    const m = (await q.query<any>(`SELECT COALESCE(max(substring(asset_no from '[0-9]+$')::int),999) AS m FROM assets`)).rows[0].m; await q.query(`SELECT setval('asset_seq', GREATEST($1::int,1000))`, [m]);
    return { tables: Object.keys(snap.tables).length, rows: total, createdAt: snap.createdAt };
  });
}
