import fs from "node:fs/promises";
import path from "node:path";
import type { Db } from "./db.js";
import { createBackup } from "./platform.js";
import { actorByEmail } from "./folderimport.js";
import { putObject, storageMode } from "./s3.js";

/**
 * Scheduled backups (FR-ADM-004). Set BACKUP_DIR to turn on. A gzip snapshot is written every BACKUP_EVERY_HOURS (default 24) and the newest
 * BACKUP_KEEP (default 14) are kept. With object storage on, a copy also goes to the bucket under backups/. For point-in-time recovery to the
 * minute, also enable WAL archiving on Postgres (see docs/DEPLOYMENT.md); this snapshot is the application-level safety net.
 */
export const backupConfig = () => process.env.BACKUP_DIR ? { dir: process.env.BACKUP_DIR, everyHours: Number(process.env.BACKUP_EVERY_HOURS) || 24, keep: Math.max(1, Number(process.env.BACKUP_KEEP) || 14), as: (process.env.BACKUP_AS ?? "").toLowerCase() } : null;
const FILE = /^cats-backup-.*\.json\.gz$/;
export async function lastBackup(): Promise<{ file: string; at: Date } | null> {
  const c = backupConfig(); if (!c) return null; try { const fs_ = await fs.readdir(c.dir); let best: { file: string; at: Date } | null = null; for (const f of fs_.filter((x) => FILE.test(x))) { const st = await fs.stat(path.join(c.dir, f)); if (!best || st.mtime > best.at) best = { file: f, at: st.mtime }; } return best; } catch { return null; }
}
export async function runBackupIfDue(db: Db, force = false) {
  const c = backupConfig(); if (!c) return { enabled: false };
  const last = await lastBackup(); if (!force && last && Date.now() - last.at.getTime() < c.everyHours * 3600_000) return { enabled: true, ran: false };
  // Record the backup against the System Admin first (it covers every client), then any active Global Admin.
  const email = c.as || (await db.query<any>(`SELECT u.email FROM users u JOIN role_assignments r ON r.user_id=u.id WHERE r.role IN ('system_admin','global_admin') AND u.status='active' AND NOT u.is_service ORDER BY (r.role='system_admin') DESC, u.created_at LIMIT 1`)).rows[0]?.email;
  const u = email ? await actorByEmail(db, String(email).toLowerCase()) : null;
  if (!u) { console.log("scheduled backup skipped: no administrator exists yet (it will run once the first administrator is created)."); return { enabled: true, ran: false }; }
  const gz = await db.tx((q) => createBackup(q, u)); await fs.mkdir(c.dir, { recursive: true });
  const name = `cats-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.json.gz`; const tmp = path.join(c.dir, name + ".tmp");
  await fs.writeFile(tmp, gz, { mode: 0o600 }); await fs.rename(tmp, path.join(c.dir, name));
  if (storageMode() === "s3") await putObject(`backups/${name}`, gz).catch((e) => console.error("backup copy to object storage failed", e.message));
  const old = (await fs.readdir(c.dir)).filter((x) => FILE.test(x)).sort().reverse().slice(c.keep); for (const f of old) await fs.unlink(path.join(c.dir, f));
  return { enabled: true, ran: true, file: name, bytes: gz.length, pruned: old.length };
}
