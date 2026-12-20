/** Batch 12: resumable uploads (OFF-012), asynchronous exports (RPT-005), feature flags (ADM-005), sync health (ADM-006). */
import crypto from "node:crypto";
import type { Queryable } from "./db.js";
import { scopeFor, require_, descendants, type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, forbidden, notFound, HttpError } from "./errors.js";
import { validateFile, storeFile, loadFile, removeFile, MAX_FILE_BYTES } from "./files.js";
import { assertClean } from "./virus.js";
import { enqueueEmail } from "./notify.js";
import { renderReport } from "./reports.js";
import { asFormat } from "./tabular.js";

const sha = (b: Buffer | string) => crypto.createHash("sha256").update(b).digest("hex");
const isGlobal = (u: AuthUser) => u.assignments.some((a) => a.role === "global_admin");

// ======================= feature flags (ADM-005) =======================
export const FLAG_DEFS: { key: string; description: string; default: boolean; enforced: "server" | "client" }[] = [
  { key: "chunked_uploads", description: "Resumable chunked file uploads for weak connections.", default: true, enforced: "server" },
  { key: "async_exports", description: "Background exports with an expiring download link.", default: true, enforced: "server" },
  { key: "spares_store", description: "Spare parts store menu and asset spares tab.", default: true, enforced: "client" },
  { key: "storage_limits", description: "Chemical storage limits screen.", default: true, enforced: "client" },
  { key: "analytics_dashboard", description: "Analytics dashboard menu entry.", default: true, enforced: "client" },
  { key: "oauth_clients", description: "OAuth client administration.", default: true, enforced: "client" },
];
async function userCountries(q: Queryable, u: AuthUser): Promise<{ all: boolean; ids: Set<string> }> {
  const ids = [...new Set(u.assignments.map((a) => a.scopeUnitId))]; const out = new Set<string>(); let all = false;
  if (!ids.length) return { all, ids: out };
  for (const r of (await q.query<any>(`SELECT id, type, country_id FROM org_units WHERE id = ANY($1::uuid[])`, [ids])).rows) { if (r.type === "global") all = true; else out.add(r.type === "country" ? r.id : r.country_id ?? r.id); }
  return { all, ids: out };
}
export async function flagsFor(q: Queryable, u: AuthUser): Promise<Record<string, boolean>> {
  const rows = (await q.query<any>(`SELECT key, enabled, country_ids, roles FROM feature_flags`)).rows; const by = new Map(rows.map((r: any) => [r.key, r]));
  const c = await userCountries(q, u); const roles = new Set(u.assignments.map((a) => a.role)); const out: Record<string, boolean> = {};
  for (const d of FLAG_DEFS) {
    const r: any = by.get(d.key); if (!r) { out[d.key] = d.default; continue; }
    const okCountry = !r.country_ids.length || c.all || r.country_ids.some((x: string) => c.ids.has(x));
    const okRole = !r.roles.length || r.roles.some((x: string) => roles.has(x));
    out[d.key] = !!r.enabled && okCountry && okRole;
  }
  return out;
}
export async function assertFlag(q: Queryable, u: AuthUser, key: string) { if (!(await flagsFor(q, u))[key]) throw new HttpError(403, "This feature is switched off for your account.", "ADM-005"); }
export async function listFlags(q: Queryable, u: AuthUser) {
  if (!isGlobal(u)) throw forbidden("Only a Global Admin can manage feature flags.");
  const rows = (await q.query<any>(`SELECT key, enabled, country_ids AS "countryIds", roles, updated_at AS "updatedAt" FROM feature_flags`)).rows; const by = new Map(rows.map((r: any) => [r.key, r]));
  return FLAG_DEFS.map((d) => { const r: any = by.get(d.key); return { key: d.key, description: d.description, enforced: d.enforced, enabled: r ? r.enabled : d.default, countryIds: r?.countryIds ?? [], roles: r?.roles ?? [], customised: !!r, updatedAt: r?.updatedAt ?? null }; });
}
export async function setFlag(q: Queryable, u: AuthUser, key: string, i: { enabled: boolean; countryIds?: string[]; roles?: string[] }) {
  if (!isGlobal(u)) throw forbidden("Only a Global Admin can manage feature flags.");
  const d = FLAG_DEFS.find((x) => x.key === key); if (!d) throw notFound("Unknown feature flag.");
  const cs = i.countryIds ?? []; if (cs.length) { const n = (await q.query<any>(`SELECT count(*)::int n FROM org_units WHERE id = ANY($1::uuid[]) AND type='country'`, [cs])).rows[0].n; if (n !== cs.length) throw bad("Every country in the list must be a country unit."); }
  const before = (await listFlags(q, u)).find((f) => f.key === key);
  await q.query(`INSERT INTO feature_flags (key, description, enabled, country_ids, roles, updated_by, updated_at) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,now())
    ON CONFLICT (key) DO UPDATE SET enabled=EXCLUDED.enabled, country_ids=EXCLUDED.country_ids, roles=EXCLUDED.roles, updated_by=EXCLUDED.updated_by, updated_at=now()`, [key, d.description, i.enabled, JSON.stringify(cs), JSON.stringify(i.roles ?? []), u.id]);
  await audit(q, u, { objectType: "feature_flag", objectId: key, action: "flag.changed", before: { enabled: before?.enabled, countryIds: before?.countryIds, roles: before?.roles }, after: { enabled: i.enabled, countryIds: cs, roles: i.roles ?? [] } });
  return (await listFlags(q, u)).find((f) => f.key === key);
}

// ======================= resumable uploads (OFF-012) =======================
export const CHUNK_BYTES = 256 * 1024; const UPLOAD_HOURS = 24;
export async function createUpload(q: Queryable, u: AuthUser, i: { assetId: string; purpose?: string; name: string; size: number; sha256?: string }) {
  await assertFlag(q, u, "chunked_uploads");
  const a = (await q.query<any>(`SELECT id, org_unit_id FROM assets WHERE id=$1`, [i.assetId])).rows[0]; if (!a) throw notFound("Asset not found.");
  const purpose = i.purpose === "evidence" ? "evidence" : "asset";
  await require_(q, u, purpose === "evidence" ? "evidence.upload" : "asset.edit", a.org_unit_id);
  if (i.size <= 0 || i.size > MAX_FILE_BYTES) throw bad(`Files can be up to ${MAX_FILE_BYTES / 1048576} MB.`);
  if (i.sha256 && !/^[0-9a-f]{64}$/i.test(i.sha256)) throw bad("sha256 must be 64 hex characters.");
  if (((await q.query<any>(`SELECT count(*)::int n FROM upload_sessions WHERE user_id=$1 AND status='open' AND expires_at>now()`, [u.id])).rows[0].n) >= 10) throw bad("Finish or cancel your open uploads first (limit 10).");
  const r = (await q.query<any>(`INSERT INTO upload_sessions (user_id, asset_id, purpose, name, total_size, chunk_size, sha256, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7, now() + ($8 || ' hours')::interval) RETURNING id, expires_at AS "expiresAt"`,
    [u.id, a.id, purpose, i.name.slice(0, 200), i.size, CHUNK_BYTES, i.sha256?.toLowerCase() ?? null, String(UPLOAD_HOURS)])).rows[0];
  return { id: r.id, chunkSize: CHUNK_BYTES, chunks: Math.ceil(i.size / CHUNK_BYTES), expiresAt: r.expiresAt };
}
async function mySession(q: Queryable, u: AuthUser, id: string) {
  const s = /^[0-9a-f-]{36}$/i.test(id) ? (await q.query<any>(`SELECT * FROM upload_sessions WHERE id=$1 AND user_id=$2`, [id, u.id])).rows[0] : null; if (!s) throw notFound("Upload not found.");
  return s;
}
const live = (s: any) => { if (s.status === "open" && new Date(s.expires_at) < new Date()) throw new HttpError(410, "This upload expired. Start it again.", "OFF-012"); if (s.status === "aborted" || s.status === "expired") throw new HttpError(410, "This upload was cancelled.", "OFF-012"); };
export async function uploadStatus(q: Queryable, u: AuthUser, id: string) {
  const s = await mySession(q, u, id); const n = Math.ceil(s.total_size / s.chunk_size);
  const got = (await q.query<any>(`SELECT idx FROM upload_chunks WHERE session_id=$1 ORDER BY idx`, [id])).rows.map((r: any) => r.idx as number);
  return { id: s.id, name: s.name, status: s.status, size: s.total_size, chunkSize: s.chunk_size, chunks: n, received: got, missing: Array.from({ length: n }, (_, k) => k).filter((k) => !got.includes(k)), fileId: s.file_id, expiresAt: s.expires_at };
}
export async function putChunk(q: Queryable, u: AuthUser, id: string, idx: number, buf: Buffer) {
  const s = await mySession(q, u, id); live(s); if (s.status === "done") throw bad("This upload is already complete.");
  const n = Math.ceil(s.total_size / s.chunk_size); if (!Number.isInteger(idx) || idx < 0 || idx >= n) throw bad(`Chunk number must be 0 to ${n - 1}.`);
  const want = idx === n - 1 ? s.total_size - idx * s.chunk_size : s.chunk_size; if (buf.length !== want) throw bad(`Chunk ${idx} must be ${want} bytes (got ${buf.length}).`);
  await q.query(`INSERT INTO upload_chunks (session_id, idx, size, data) VALUES ($1,$2,$3,$4) ON CONFLICT (session_id, idx) DO UPDATE SET data=EXCLUDED.data, size=EXCLUDED.size`, [id, idx, buf.length, buf]);
  return { idx, received: ((await q.query<any>(`SELECT count(*)::int n FROM upload_chunks WHERE session_id=$1`, [id])).rows[0].n), chunks: n };
}
export async function completeUpload(q: Queryable, u: AuthUser, id: string) {
  const s = await mySession(q, u, id); if (s.status === "done") return { fileId: s.file_id, name: s.name, size: s.total_size, alreadyDone: true };
  live(s); const st = await uploadStatus(q, u, id); if (st.missing.length) throw new HttpError(409, `Chunks still missing: ${st.missing.slice(0, 20).join(", ")}.`, "OFF-012", { missing: st.missing });
  const rows = (await q.query<any>(`SELECT data FROM upload_chunks WHERE session_id=$1 ORDER BY idx`, [id])).rows; const buf = Buffer.concat(rows.map((r: any) => Buffer.from(r.data)));
  if (buf.length !== s.total_size) throw bad("The assembled file is the wrong size. Start the upload again.");
  if (s.sha256 && sha(buf) !== s.sha256) throw new HttpError(422, "The file arrived damaged (checksum mismatch). Start the upload again.", "OFF-012");
  const a = (await q.query<any>(`SELECT id, org_unit_id FROM assets WHERE id=$1`, [s.asset_id])).rows[0]; if (!a) throw notFound("Asset not found.");
  await require_(q, u, s.purpose === "evidence" ? "evidence.upload" : "asset.edit", a.org_unit_id);
  const chk = validateFile(s.name, buf); await assertClean(buf);
  const fileId = await storeFile(q, chk, buf, { purpose: s.purpose, assetId: a.id, orgUnitId: a.org_unit_id, userId: u.id });
  await q.query(`UPDATE upload_sessions SET status='done', file_id=$2 WHERE id=$1`, [id, fileId]); await q.query(`DELETE FROM upload_chunks WHERE session_id=$1`, [id]);
  await audit(q, u, { objectType: "asset", objectId: a.id, unitId: a.org_unit_id, action: "file.uploaded", after: { name: chk.name, size: chk.size, purpose: s.purpose, chunked: true } });
  return { fileId, name: chk.name, size: chk.size, kind: chk.kind };
}
export async function abortUpload(q: Queryable, u: AuthUser, id: string) {
  const s = await mySession(q, u, id); if (s.status === "done") throw bad("This upload is already complete.");
  await q.query(`UPDATE upload_sessions SET status='aborted' WHERE id=$1`, [id]); await q.query(`DELETE FROM upload_chunks WHERE session_id=$1`, [id]); return { ok: true };
}
export async function cleanupUploads(q: Queryable) {
  await q.query(`UPDATE upload_sessions SET status='expired' WHERE status='open' AND expires_at < now()`);
  const d = await q.query(`DELETE FROM upload_chunks WHERE session_id IN (SELECT id FROM upload_sessions WHERE status IN ('expired','aborted'))`);
  await q.query(`DELETE FROM upload_sessions WHERE status IN ('expired','aborted','done') AND created_at < now() - interval '7 days'`); return (d as any).rowCount ?? 0;
}

// ======================= asynchronous exports (RPT-005) =======================
export const LINK_HOURS = Number(process.env.EXPORT_LINK_HOURS ?? 24); export const KEEP_DAYS = 7; const MAX_DOWNLOADS = 5;
const appUrl = () => (process.env.APP_URL ?? "").replace(/\/$/, "");
export async function requestExport(q: Queryable, u: AuthUser, i: { reportId: string; params?: any; format?: string }) {
  await assertFlag(q, u, "async_exports");
  if (!(await scopeFor(q, u, "export")).size) throw forbidden("Downloads are not part of your role.");
  const fmt = asFormat(i.format);
  if (((await q.query<any>(`SELECT count(*)::int n FROM export_jobs WHERE user_id=$1 AND state IN ('queued','running')`, [u.id])).rows[0].n) >= 5) throw bad("You already have 5 exports waiting. Let them finish first.");
  const r = (await q.query<any>(`INSERT INTO export_jobs (user_id, report_id, params, format) VALUES ($1,$2,$3::jsonb,$4) RETURNING id`, [u.id, i.reportId, JSON.stringify(i.params ?? {}), fmt])).rows[0];
  await audit(q, u, { objectType: "export_job", objectId: r.id, action: "export.requested", after: { reportId: i.reportId, format: fmt } });
  return { id: r.id, state: "queued" };
}
const newToken = () => crypto.randomBytes(24).toString("base64url");
const linkOf = (t: string) => `${appUrl()}/api/exports/download/${t}`;
export async function runExportJobs(q: Queryable, loadUser: (q: Queryable, id: string) => Promise<AuthUser | null>, limit = 5) {
  const jobs = (await q.query<any>(`SELECT id, user_id AS "userId", report_id AS "reportId", params, format FROM export_jobs WHERE state='queued' ORDER BY created_at LIMIT $1`, [limit])).rows; let done = 0;
  for (const j of jobs) {
    await q.query(`SAVEPOINT ej`);
    try {
      const u = await loadUser(q, j.userId); if (!u) throw new Error("The requesting user is no longer active.");
      const out = await renderReport(q, u, j.reportId, j.params, j.format, true); const name = `${j.reportId}-${new Date().toISOString().slice(0, 10)}.${out.ext}`;
      const fileId = await storeFile(q, { name, ext: out.ext, mime: out.mime, size: out.body.length, kind: "report" }, out.body, { purpose: "report", userId: u.id });
      const t = newToken();
      await q.query(`UPDATE export_jobs SET state='done', file_id=$2, row_count=$3, token_hash=$4, link_expires_at=now() + ($5 || ' hours')::interval, completed_at=now() WHERE id=$1`, [j.id, fileId, out.rows, sha(t), String(LINK_HOURS)]);
      await enqueueEmail(q, u.email, `Your CATS export is ready: ${out.title}`, `Your export "${out.title}" (${out.rows} rows) is ready.\nDownload it within ${LINK_HOURS} hours: ${linkOf(t)}\nThe link works up to ${MAX_DOWNLOADS} times. You can also sign in → Reports → My exports to get a new link for ${KEEP_DAYS} days.`, u.id, null, true);
      await audit(q, u, { objectType: "export_job", objectId: j.id, action: "export.ready", after: { rows: out.rows } });
      await q.query(`RELEASE SAVEPOINT ej`); done++;
    } catch (e: any) {
      await q.query(`ROLLBACK TO SAVEPOINT ej`);
      await q.query(`UPDATE export_jobs SET state='failed', error=$2, completed_at=now() WHERE id=$1`, [j.id, String(e?.message ?? e).slice(0, 300)]);
    }
  }
  return done;
}
export async function listExports(q: Queryable, u: AuthUser) {
  return (await q.query<any>(`SELECT id, report_id AS "reportId", format, state, row_count AS "rows", error, downloads, created_at AS "createdAt", completed_at AS "completedAt", link_expires_at AS "linkExpiresAt",
    (state='done' AND file_id IS NOT NULL AND link_expires_at > now() AND token_hash IS NOT NULL) AS "linkActive", (state='done' AND file_id IS NOT NULL) AS downloadable FROM export_jobs WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50`, [u.id])).rows;
}
export async function newExportLink(q: Queryable, u: AuthUser, id: string) {
  const j = /^[0-9a-f-]{36}$/i.test(id) ? (await q.query<any>(`SELECT id, state, file_id FROM export_jobs WHERE id=$1 AND user_id=$2`, [id, u.id])).rows[0] : null; if (!j) throw notFound("Export not found.");
  if (j.state !== "done" || !j.file_id) throw bad("This export has no file to download (it failed, is still running or was cleared).");
  const t = newToken(); await q.query(`UPDATE export_jobs SET token_hash=$2, link_expires_at=now() + ($3 || ' hours')::interval, downloads=0 WHERE id=$1`, [id, sha(t), String(LINK_HOURS)]);
  await audit(q, u, { objectType: "export_job", objectId: id, action: "export.link_issued" }); return { link: linkOf(t), path: `/api/exports/download/${t}`, expiresInHours: LINK_HOURS };
}
/** Public by design: the link itself is the credential (192-bit random, stored only as a hash, expires, limited downloads). */
export async function downloadByToken(q: Queryable, token: string) {
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(token)) throw notFound("This link is not valid.");
  const j = (await q.query<any>(`SELECT j.id, j.file_id, j.user_id, j.downloads, j.link_expires_at < now() AS expired, u.email FROM export_jobs j JOIN users u ON u.id=j.user_id WHERE j.token_hash=$1 AND j.state='done' AND j.file_id IS NOT NULL`, [sha(token)])).rows[0];
  if (!j) throw notFound("This link is not valid."); if (j.expired) throw new HttpError(410, "This link has expired. Sign in and request a new one under Reports → My exports.", "RPT-005");
  if (j.downloads >= MAX_DOWNLOADS) throw new HttpError(410, "This link has been used the maximum number of times. Request a new one.", "RPT-005");
  const f = await loadFile(q, j.file_id); if (!f) throw new HttpError(410, "The file was cleared. Run the export again.", "RPT-005");
  await q.query(`UPDATE export_jobs SET downloads=downloads+1 WHERE id=$1`, [j.id]); await audit(q, { id: j.user_id, email: j.email }, { objectType: "export_job", objectId: j.id, action: "export.downloaded" });
  return f;
}
export async function cleanupExports(q: Queryable) {
  await q.query(`UPDATE export_jobs SET token_hash=NULL WHERE token_hash IS NOT NULL AND link_expires_at < now()`);
  const old = (await q.query<any>(`SELECT id, file_id FROM export_jobs WHERE file_id IS NOT NULL AND completed_at < now() - ($1 || ' days')::interval`, [String(KEEP_DAYS)])).rows;
  for (const o of old) { await q.query(`UPDATE export_jobs SET file_id=NULL, token_hash=NULL WHERE id=$1`, [o.id]); await removeFile(q, o.file_id); }
  return old.length;
}

// ======================= sync health (ADM-006) =======================
export function browserOf(ua: string | null): string {
  if (!ua) return "Unknown"; const m = /Mobile|Android|iPhone|iPad/i.test(ua) ? " (mobile)" : "";
  const n = /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\/|CriOS/.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : /node|supertest|axios|curl/i.test(ua) ? "API client" : "Other";
  return n + m;
}
type Bucket = { total: number; synced: number; failed: number; conflict: number; quarantined: number; resolved: number; discarded: number };
const empty = (): Bucket => ({ total: 0, synced: 0, failed: 0, conflict: 0, quarantined: 0, resolved: 0, discarded: 0 });
export async function syncHealth(q: Queryable, u: AuthUser, days = 7) {
  const scope = [...(await scopeFor(q, u, "user.manage"))]; if (!scope.length) throw forbidden("Sync health is for administrators.");
  const units = await descendants(q, scope); const d = Math.min(Math.max(Math.trunc(days) || 7, 1), 90);
  const rows = (await q.query<any>(`
    SELECT COALESCE(c.name,'Global') AS country, ou.name AS site, t.device_id AS device, t.user_agent AS ua, t.state, count(*)::int n, max(t.received_at) AS last
    FROM sync_transactions t
    JOIN LATERAL (SELECT scope_unit_id FROM role_assignments ra WHERE ra.user_id=t.user_id AND ra.scope_unit_id = ANY($1::uuid[]) ORDER BY effective_from LIMIT 1) ra ON true
    JOIN org_units ou ON ou.id=ra.scope_unit_id LEFT JOIN org_units c ON c.id = COALESCE(ou.country_id, CASE WHEN ou.type='country' THEN ou.id END)
    WHERE t.received_at > now() - ($2 || ' days')::interval GROUP BY 1,2,3,4,5`, [units, String(d)])).rows;
  const tot = empty(), byC = new Map<string, Bucket>(), byS = new Map<string, Bucket>(), byB = new Map<string, Bucket>(), byD = new Map<string, Bucket & { browser: string; last: string }>();
  const add = (m: Map<string, any>, k: string, r: any, extra?: any) => { const b = m.get(k) ?? { ...empty(), ...extra }; b.total += r.n; b[r.state] = (b[r.state] ?? 0) + r.n; if (extra && r.last > b.last) b.last = r.last; m.set(k, b); };
  for (const r of rows) { tot.total += r.n; (tot as any)[r.state] += r.n; add(byC, r.country, r); add(byS, `${r.country} · ${r.site}`, r); const b = browserOf(r.ua); add(byB, b, r); add(byD, r.device ?? "(no device id)", r, { browser: b, last: r.last }); }
  const fin = (m: Map<string, any>, key: string) => [...m.entries()].map(([k, v]) => ({ [key]: k, ...v, failRate: v.total ? Math.round(((v.failed + v.conflict + v.quarantined) / v.total) * 1000) / 10 : 0 })).sort((a: any, b: any) => b.total - a.total);
  const stuck = (await q.query<any>(`SELECT t.client_tx_id AS "clientTxId", t.action, t.state, t.error, t.device_id AS device, t.user_agent AS ua, usr.email, t.received_at AS "receivedAt", extract(epoch FROM (now()-t.received_at))/86400 AS age
    FROM sync_transactions t JOIN users usr ON usr.id=t.user_id WHERE t.state IN ('failed','conflict','quarantined')
    AND EXISTS (SELECT 1 FROM role_assignments ra WHERE ra.user_id=t.user_id AND ra.scope_unit_id = ANY($1::uuid[])) ORDER BY t.received_at LIMIT 20`, [units])).rows.map((r: any) => ({ ...r, ageDays: Math.round(Number(r.age) * 10) / 10, browser: browserOf(r.ua), ua: undefined, age: undefined }));
  return { days: d, totals: { ...tot, failRate: tot.total ? Math.round(((tot.failed + tot.conflict + tot.quarantined) / tot.total) * 1000) / 10 : 0 }, byCountry: fin(byC, "country"), bySite: fin(byS, "site"), byBrowser: fin(byB, "browser"), byDevice: fin(byD, "device").slice(0, 50), oldestUnresolved: stuck };
}
