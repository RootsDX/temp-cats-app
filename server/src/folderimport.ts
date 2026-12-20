import fs from "node:fs/promises";
import path from "node:path";
import type { Db } from "./db.js";
import type { AuthUser } from "./access.js";
import { resolveIdentity } from "./clients.js";
import { runImport } from "./imports.js";
import { issueLink } from "./security.js";
import { audit } from "./audit.js";

/**
 * Scheduled imports from a folder. Drop a .csv or .xlsx into IMPORT_DIR/users or IMPORT_DIR/assets (for example from an ERP or HR export job).
 * Each file is imported as the account named in IMPORT_AS, with the same checks as the screen. The file is then moved to processed/ or failed/
 * with a .result.json next to it. New users get an emailed set-password link; no passwords are ever written to disk.
 */
export const folderImportConfig = () => process.env.IMPORT_DIR && process.env.IMPORT_AS ? { dir: process.env.IMPORT_DIR, as: process.env.IMPORT_AS.toLowerCase(), policy: (process.env.IMPORT_POLICY === "all_or_nothing" ? "all_or_nothing" : "skip_invalid") as "all_or_nothing" | "skip_invalid" } : null;
const SETTLE_MS = 10_000;
export async function actorByEmail(db: Db, email: string): Promise<AuthUser | null> {
  const u = (await db.query<any>(`SELECT id, email, name FROM users WHERE lower(email)=$1 AND status='active'`, [email])).rows[0]; if (!u) return null;
  const idn = await resolveIdentity(db, u.id);
  return { id: u.id, email: u.email, name: u.name, assignments: idn.assignments, clientId: idn.clientId, isSystem: idn.isSystem };
}
export async function runFolderImports(db: Db, settleMs = SETTLE_MS) {
  const cfg = folderImportConfig(); if (!cfg) return { enabled: false, files: 0 };
  const u = await actorByEmail(db, cfg.as); const summary: any[] = [];
  for (const kind of ["users", "assets"] as const) {
    const inbox = path.join(cfg.dir, kind); await fs.mkdir(inbox, { recursive: true }); await fs.mkdir(path.join(cfg.dir, "processed"), { recursive: true }); await fs.mkdir(path.join(cfg.dir, "failed"), { recursive: true });
    for (const e of await fs.readdir(inbox, { withFileTypes: true })) {
      if (!e.isFile() || e.isSymbolicLink()) continue; const file = path.join(inbox, e.name); const st = await fs.stat(file);
      if (Date.now() - st.mtimeMs < settleMs) continue; // still being written
      const stamp = new Date().toISOString().replace(/[:.]/g, "-"); let out: any; let ok = false;
      try {
        if (!u) throw new Error(`The import account ${cfg.as} does not exist or is inactive.`);
        if (st.size > 10 * 1024 * 1024) throw new Error("The file is larger than 10 MB.");
        const r = await runImport(db, u, kind, e.name, await fs.readFile(file), { mode: "commit", policy: cfg.policy });
        let invited = 0;
        if (kind === "users" && r.committed) for (const row of r.results) if (row.status === "ok" && row.ref) { const t = (await db.query<any>(`SELECT id FROM users WHERE lower(email)=$1 AND must_change_password`, [String(row.ref).toLowerCase()])).rows[0]; if (t) { try { await db.tx((q) => issueLink(q, u, t.id, "invite")); invited++; } catch { /* leave for an administrator */ } } }
        out = { file: e.name, kind, status: r.status, total: r.total, ok: r.ok, failed: r.failed, invited, errors: r.results.filter((x) => x.status === "error").map((x) => ({ row: x.row, message: x.message })), batchId: r.batchId };
        ok = r.committed;
      } catch (err: any) { out = { file: e.name, kind, status: "error", message: String(err.message ?? err).slice(0, 300) }; }
      const dest = path.join(cfg.dir, ok ? "processed" : "failed", `${stamp}-${e.name}`);
      await fs.rename(file, dest); await fs.writeFile(dest + ".result.json", JSON.stringify(out, null, 2));
      await audit(db, u, { objectType: "import", action: `import.folder.${ok ? "done" : "failed"}`, after: { file: e.name, kind, status: out.status, ok: out.ok, failed: out.failed }, source: "import" });
      summary.push(out);
    }
  }
  return { enabled: true, files: summary.length, summary };
}
