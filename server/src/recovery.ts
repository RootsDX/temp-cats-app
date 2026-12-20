/** ADM-004: is the database set up so it can be rewound to a moment in time (point-in-time recovery)? Reads settings only; changes nothing. */
import type { Db } from "./db.js";
import { backupConfig, lastBackup } from "./backupjob.js";

export interface Recovery { mode: "embedded" | "postgres"; pitrReady: boolean | null; required: boolean; items: { name: string; ok: boolean; detail: string }[]; lastArchivedAt: string | null; lastBackupAt: string | null; summary: string }
export async function recoveryStatus(db: Db): Promise<Recovery> {
  const required = process.env.PITR_REQUIRED === "true"; const lb = await lastBackup(); const bc = backupConfig();
  const lastBackupAt = lb ? lb.at.toISOString() : null;
  const backupItem = { name: "Scheduled copies", ok: !!bc && !!lb, detail: !bc ? "Not set up. Set BACKUP_DIR." : lb ? `Last copy ${lb.at.toISOString().slice(0, 16).replace("T", " ")} UTC` : "No copy yet." };
  if (db.kind !== "postgres") return { mode: "embedded", pitrReady: null, required, lastArchivedAt: null, lastBackupAt, items: [backupItem], summary: "Embedded database: recovery is by restoring the scheduled copies. Rewinding to a moment in time needs a managed or self-run PostgreSQL server." };
  const show = async (k: string) => { try { return String((await db.query<any>(`SHOW ${k}`)).rows[0]?.[k] ?? ""); } catch { return ""; } };
  const [mode, wal, cmd, lib] = await Promise.all([show("archive_mode"), show("wal_level"), show("archive_command"), show("archive_library")]);
  let arch: any = null; try { arch = (await db.query<any>(`SELECT last_archived_time, last_failed_time, failed_count, archived_count FROM pg_stat_archiver`)).rows[0]; } catch { /* limited rights */ }
  const archiving = mode === "on" || mode === "always"; const hasCmd = !!cmd && cmd !== "(disabled)" || !!lib;
  const lastOk = arch?.last_archived_time ? new Date(arch.last_archived_time) : null; const failing = !!arch?.last_failed_time && (!lastOk || new Date(arch.last_failed_time) > lastOk);
  const fresh = !!lastOk && Date.now() - lastOk.getTime() < 6 * 3600_000;
  const items = [
    { name: "WAL archiving on", ok: archiving, detail: archiving ? `archive_mode is ${mode}` : "archive_mode is off. Turn it on (needs a restart)." },
    { name: "Enough log detail", ok: wal === "replica" || wal === "logical", detail: `wal_level is ${wal || "unknown"}` },
    { name: "Archive destination set", ok: hasCmd, detail: hasCmd ? "archive command or library is set" : "No archive_command. Point it at your backup store." },
    { name: "Archiving is working", ok: archiving && !failing && (fresh || (arch?.archived_count ?? 0) > 0), detail: !arch ? "Could not read pg_stat_archiver (needs pg_monitor)." : failing ? `Last archive attempt failed (${arch.failed_count} failures).` : lastOk ? `Last segment archived ${lastOk.toISOString().slice(0, 16).replace("T", " ")} UTC` : "Nothing archived yet." },
    backupItem,
  ];
  const ready = items.slice(0, 4).every((i) => i.ok);
  return { mode: "postgres", pitrReady: ready, required, items, lastArchivedAt: lastOk ? lastOk.toISOString() : null, lastBackupAt, summary: ready ? "Point-in-time recovery is set up. See docs/RECOVERY.md for the rewind steps and the drill." : "Point-in-time recovery is not fully set up yet. See docs/RECOVERY.md." };
}
