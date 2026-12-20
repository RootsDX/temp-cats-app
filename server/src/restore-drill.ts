// Usage: npm run drill -w server -- path/to/cats-backup.json.gz  (or no argument: newest file in BACKUP_DIR)
// Restores a backup into a throwaway in-memory database, checks it, prints a report and writes it next to the backup.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { openDb } from "./db.js";
import { SCHEMA } from "./schema.js";
import { restoreBackup } from "./platform.js";

export interface Drill { ok: boolean; startedAt: string; seconds: number; backupCreatedAt: string; tables: number; rows: number; checks: { name: string; ok: boolean; detail: string }[] }
export async function runDrill(gz: Buffer): Promise<Drill> {
  const t0 = Date.now(); const snap = JSON.parse(zlib.gunzipSync(gz).toString("utf8")); const db = await openDb("", ""); await db.exec(SCHEMA);
  const checks: Drill["checks"] = [];
  try {
    const r = await restoreBackup(db, gz); checks.push({ name: "Backup loads into an empty database", ok: true, detail: `${r.tables} tables, ${r.rows} rows` });
    const bad: string[] = []; for (const [t, rows] of Object.entries<any[]>(snap.tables)) { const n = (await db.query<any>(`SELECT count(*)::int n FROM "${t}"`)).rows[0].n; if (n !== rows.length) bad.push(`${t} (${n} of ${rows.length})`); }
    checks.push({ name: "Every table has the same row count as the backup", ok: !bad.length, detail: bad.length ? bad.join(", ") : "all match" });
    const one = async (sql: string) => (await db.query<any>(sql)).rows[0];
    const orphan = await one(`SELECT count(*)::int n FROM assets a LEFT JOIN org_units o ON o.id=a.org_unit_id WHERE o.id IS NULL`); checks.push({ name: "Every asset belongs to an organisation unit", ok: orphan.n === 0, detail: `${orphan.n} without` });
    const noRole = await one(`SELECT count(*)::int n FROM users u WHERE status='active' AND NOT is_service AND NOT EXISTS (SELECT 1 FROM role_assignments r WHERE r.user_id=u.id)`); checks.push({ name: "Every active person has a role", ok: noRole.n === 0, detail: `${noRole.n} without` });
    const admin = await one(`SELECT count(*)::int n FROM role_assignments WHERE role='global_admin'`); checks.push({ name: "At least one Global Admin exists", ok: admin.n > 0, detail: `${admin.n} found` });
    const noFile = await one(`SELECT count(*)::int n FROM files WHERE storage='db' AND data IS NULL`); checks.push({ name: "Files held in the database have their content", ok: noFile.n === 0, detail: `${noFile.n} empty` });
    const aud = await one(`SELECT count(*)::int n FROM audit_events`); checks.push({ name: "Audit history is present", ok: aud.n > 0, detail: `${aud.n} events` });
    const nx = await one(`SELECT nextval('asset_seq')::int AS n`); const mx = await one(`SELECT COALESCE(max(substring(asset_no from '[0-9]+$')::int),0) AS m FROM assets`); checks.push({ name: "New asset numbers continue after the restored ones", ok: nx.n > mx.m, detail: `next ${nx.n}, highest ${mx.m}` });
  } catch (e: any) { checks.push({ name: "Restore", ok: false, detail: String(e?.message ?? e) }); } finally { await db.close(); }
  return { ok: checks.every((c) => c.ok), startedAt: new Date(t0).toISOString(), seconds: Math.round((Date.now() - t0) / 100) / 10, backupCreatedAt: snap.createdAt, tables: Object.keys(snap.tables).length, rows: Object.values<any[]>(snap.tables).reduce((s, r) => s + r.length, 0), checks };
}
if (process.argv[1]?.endsWith("restore-drill.js")) {
  let file = process.argv[2];
  if (!file) { const dir = process.env.BACKUP_DIR; const f = dir && fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => /\.json\.gz$/.test(x)).sort().pop() : null; if (!f) { console.error("Give a backup file, or set BACKUP_DIR."); process.exit(2); } file = path.join(dir!, f); }
  const d = await runDrill(fs.readFileSync(file)); for (const c of d.checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}: ${c.detail}`);
  console.log(`\n${d.ok ? "Drill passed" : "Drill FAILED"} in ${d.seconds}s (backup made ${d.backupCreatedAt}).`); fs.writeFileSync(file.replace(/\.json\.gz$/, "") + ".drill.json", JSON.stringify(d, null, 2)); process.exit(d.ok ? 0 : 1);
}
