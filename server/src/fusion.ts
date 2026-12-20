import { readSetting, writeSetting } from "./settings.js";
import { z } from "zod";
import type { Db } from "./db.js";
import type { AuthUser } from "./access.js";
import { runImport } from "./imports.js";
import { HttpError } from "./errors.js";
import { audit } from "./audit.js";
import { issueLink } from "./security.js";

/**
 * Oracle Fusion Cloud connector (read-only pull). CATS asks Fusion's REST API for a list, maps the fields you choose, and feeds the result through the
 * normal import checks. Assets arrive as drafts (so approval still applies); users arrive without a password and are sent a set-password link by the caller.
 * Nothing is ever written back to Fusion.
 *
 * Connection: FUSION_BASE_URL (e.g. https://xxxx.fa.us2.oraclecloud.com) and either FUSION_USER + FUSION_PASSWORD (a dedicated integration account with read-only
 * roles) or FUSION_TOKEN (an OAuth bearer token).
 */
export const fusionConfig = () => {
  const e = process.env; if (!e.FUSION_BASE_URL) return null; const auth = e.FUSION_TOKEN ? `Bearer ${e.FUSION_TOKEN}` : e.FUSION_USER && e.FUSION_PASSWORD ? `Basic ${Buffer.from(`${e.FUSION_USER}:${e.FUSION_PASSWORD}`).toString("base64")}` : null;
  if (!auth) return null; return { base: e.FUSION_BASE_URL.replace(/\/$/, ""), auth, syncHours: Number(e.FUSION_SYNC_HOURS) || 0, syncAs: (e.FUSION_SYNC_AS ?? "").toLowerCase() };
};

const Lookup = z.object({ field: z.string().optional(), map: z.record(z.string(), z.string()).default({}), default: z.string().default("") });
const Path = z.union([z.string(), z.array(z.string())]);
export const Mapping = z.object({
  assets: z.object({
    resource: z.string().default("fscmRestApi/resources/11.13.18.05/installedBaseAssets"), filter: z.string().default(""), idField: z.string().default("AssetNumber"),
    name: Path.default(["Description", "AssetDescription", "AssetNumber"]), location: Path.optional(), serialNumber: Path.optional(), expiryDate: Path.optional(), ownerEmail: Path.optional(), custodianEmail: Path.optional(),
    unit: Lookup.prefault({ default: "" }), category: Lookup.prefault({ default: "equipment" }), risk: Lookup.prefault({ default: "medium" }), condition: Lookup.prefault({ default: "unknown" }),
  }).prefault({}),
  users: z.object({
    resource: z.string().default("hcmRestApi/resources/11.13.18.05/publicWorkers"), filter: z.string().default(""), idField: z.string().default("PersonNumber"),
    email: Path.default("WorkEmail"), name: Path.default("DisplayName"), unit: Lookup.prefault({}), role: Lookup.prefault({ default: "custodian" }),
  }).prefault({}),
});
export type MappingT = z.infer<typeof Mapping>;
export async function getMapping(db: Db, clientId?: string | null): Promise<MappingT> { const r = await readSetting(db, "fusion_mapping", clientId); return Mapping.parse(r.value ?? {}); }
export async function saveMapping(db: Db, u: AuthUser, raw: unknown) {
  const m = Mapping.parse(raw);
  for (const r of [m.assets.resource, m.users.resource]) if (/^[a-z]+:|\.\.|^\//i.test(r)) throw new HttpError(400, "A resource path is relative to your Fusion address, for example fscmRestApi/resources/11.13.18.05/installedBaseAssets.", "VAL-001");
  await writeSetting(db, "fusion_mapping", u.clientId, m, u.id);
  await audit(db, u, { objectType: "platform", action: "fusion.mapping_saved" }); return m;
}

const dig = (o: any, path: string): any => path.split(".").reduce((x, k) => (x == null ? undefined : Array.isArray(x) ? x[0]?.[k] : x[k]), o);
const first = (o: any, p?: string | string[]) => { if (!p) return ""; for (const k of Array.isArray(p) ? p : [p]) { const v = dig(o, k); if (v !== undefined && v !== null && String(v).trim() !== "") return String(v).trim(); } return ""; };
const look = (o: any, l: z.infer<typeof Lookup>) => { const v = l.field ? first(o, l.field) : ""; return (v && (l.map[v] ?? l.map[v.toLowerCase()])) || l.default || (l.map["*"] ?? ""); };

/** Reads one or all pages of a Fusion collection (limit/offset, hasMore). */
export async function fetchCollection(resource: string, filter: string, opts: { firstPageOnly?: boolean; max?: number } = {}) {
  const c = fusionConfig(); if (!c) throw new HttpError(400, "Oracle Fusion is not connected. Set FUSION_BASE_URL and credentials.", "VAL-001");
  if (c.base.startsWith("http://") && process.env.NODE_ENV === "production") throw new HttpError(400, "FUSION_BASE_URL must use https.", "VAL-001");
  const items: any[] = []; const pageSize = opts.firstPageOnly ? 5 : 200; const cap = opts.max ?? 20000;
  for (let offset = 0; items.length < cap; offset += pageSize) {
    const qs = new URLSearchParams({ onlyData: "true", limit: String(pageSize), offset: String(offset), ...(filter ? { q: filter } : {}) });
    let res: Response; try { res = await fetch(`${c.base}/${resource}?${qs}`, { headers: { Authorization: c.auth, Accept: "application/json", "REST-Framework-Version": "4" }, signal: AbortSignal.timeout(45_000) }); }
    catch (e: any) { throw new HttpError(502, `Could not reach Oracle Fusion: ${e.message}`, "INT-001"); }
    if (res.status === 401 || res.status === 403) throw new HttpError(502, "Oracle Fusion refused the integration account. Check the user name, password and roles.", "INT-001");
    if (res.status === 404) throw new HttpError(502, "Oracle Fusion has no resource at that path. Check the resource name in the mapping.", "INT-001");
    if (!res.ok) throw new HttpError(502, `Oracle Fusion answered HTTP ${res.status}.`, "INT-001");
    const j: any = await res.json().catch(() => null); if (!j || !Array.isArray(j.items)) throw new HttpError(502, "Oracle Fusion returned something that is not a list.", "INT-001");
    items.push(...j.items); if (opts.firstPageOnly || !j.hasMore || !j.items.length) break;
  }
  return items.slice(0, cap);
}

const cell = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const toCsv = (head: string[], rows: string[][]) => [head, ...rows].map((r) => r.map(cell).join(",")).join("\n");

export function mapAssets(items: any[], m: MappingT["assets"]) {
  return items.map((o) => ({ ref: first(o, m.idField), row: { name: first(o, m.name), category: look(o, m.category), unit_code: look(o, m.unit), risk: look(o, m.risk), condition: look(o, m.condition), location: first(o, m.location), expiry_date: first(o, m.expiryDate)?.slice(0, 10), serial_number: first(o, m.serialNumber), owner_email: first(o, m.ownerEmail), custodian_email: first(o, m.custodianEmail) } }));
}
export function mapUsers(items: any[], m: MappingT["users"]) {
  return items.map((o) => ({ ref: first(o, m.idField), row: { email: first(o, m.email).toLowerCase(), name: first(o, m.name), role: look(o, m.role), unit_code: look(o, m.unit) } }));
}

export async function preview(db: Db, kind: "assets" | "users", clientId?: string | null) {
  const m = await getMapping(db, clientId); const sec = m[kind] as any; const items = await fetchCollection(sec.resource, sec.filter, { firstPageOnly: true });
  const mapped = kind === "assets" ? mapAssets(items, m.assets) : mapUsers(items, m.users);
  return { fieldsSeen: [...new Set(items.flatMap((i) => Object.keys(i)))].sort(), sampleRaw: items.slice(0, 2), sampleMapped: mapped.map((x) => ({ id: x.ref, ...x.row })) };
}

export async function sync(db: Db, u: AuthUser, kind: "assets" | "users", opts: { onNewUsers?: (emails: string[]) => Promise<void> } = {}) {
  const m = await getMapping(db, u.clientId); const sec = m[kind] as any; const items = await fetchCollection(sec.resource, sec.filter);
  let mapped: { ref: string; row: Record<string, string> }[] = kind === "assets" ? mapAssets(items, m.assets) : mapUsers(items, m.users); const total = mapped.length;
  mapped = mapped.filter((x) => (kind === "assets" ? x.ref : x.row.email));
  let known: Set<string>;
  if (kind === "assets") known = new Set((await db.query<any>(`SELECT attrs->>'erpRef' AS r FROM assets WHERE attrs->>'erpSystem'='oracle_fusion' AND attrs->>'erpRef' = ANY($1::text[])`, [mapped.map((x) => x.ref)])).rows.map((r) => r.r));
  else known = new Set((await db.query<any>(`SELECT lower(email) AS e FROM users WHERE lower(email) = ANY($1::text[])`, [mapped.map((x) => x.row.email)])).rows.map((r) => r.e));
  const fresh = mapped.filter((x) => !known.has(kind === "assets" ? x.ref : x.row.email)); const skipped = mapped.length - fresh.length;
  let result: any = { status: "nothing_new", total: 0, ok: 0, failed: 0, committed: false, results: [] };
  if (fresh.length) {
    const head = kind === "assets" ? ["name", "category", "unit_code", "risk", "condition", "location", "expiry_date", "serial_number", "owner_email", "custodian_email", "erp_ref"] : ["email", "name", "role", "unit_code"];
    const csv = toCsv(head, fresh.map((x) => head.map((h) => (h === "erp_ref" ? x.ref : String(x.row[h] ?? "")))));
    result = await runImport(db, u, kind, `oracle-fusion-${kind}.csv`, Buffer.from(csv), { mode: "commit", policy: "skip_invalid", submit: false });
    if (kind === "users" && opts.onNewUsers) await opts.onNewUsers(result.results.filter((r: any) => r.status === "ok" && r.ref).map((r: any) => r.ref));
  }
  const summary = { at: new Date().toISOString(), kind, fetched: items.length, withoutId: total - mapped.length, alreadyInCats: skipped, imported: result.ok, failed: result.failed, errors: (result.results ?? []).filter((r: any) => r.status === "error").slice(0, 50).map((r: any) => ({ row: r.row, message: r.message })), batchId: result.batchId ?? null };
  { const cur = ((await readSetting<any>(db, "fusion_last_sync", u.clientId)).value ?? {}) as any; await writeSetting(db, "fusion_last_sync", u.clientId, { ...cur, [kind]: summary }, u.id); }
  await audit(db, u, { objectType: "platform", action: `fusion.sync.${kind}`, after: { fetched: summary.fetched, imported: summary.imported, failed: summary.failed, alreadyInCats: skipped } });
  return summary;
}
export async function lastSync(db: Db, clientId?: string | null) { return (await readSetting<any>(db, "fusion_last_sync", clientId)).value ?? {}; }

/** New users get a set-password link by email; no password is ever created or shown. */
export async function inviteUsers(db: Db, u: AuthUser, emails: string[]) {
  for (const e of emails) { const t = (await db.query<any>(`SELECT id FROM users WHERE lower(email)=$1`, [e.toLowerCase()])).rows[0]; if (t) { try { await db.tx((q) => issueLink(q, u, t.id, "invite")); } catch { /* an administrator can resend */ } } }
}
