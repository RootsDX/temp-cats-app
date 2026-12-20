import { VISIBLE as CATV } from "./categories.js";
import type { Db, Queryable } from "./db.js";
import { descendants, scopeFor, type AuthUser } from "./access.js";
import { createUser, createUnit, addRole, grantable, tempPassword } from "./admin.js";
import { createAsset } from "./assets.js";
import { bad, forbidden, HttpError } from "./errors.js";
import { audit } from "./audit.js";
import { norm, readTable, render, type OutFormat } from "./tabular.js";
import { assertClean } from "./virus.js";
import { validateFile, storeFile } from "./files.js";
import { ROLE_LABELS } from "./access.js";

class Rollback extends Error {}
export interface RowResult { row: number; status: "ok" | "error"; message?: string; ref?: string; temporaryPassword?: string }
type Handler = (q: Queryable, r: Record<string, string>, n: number) => Promise<Partial<RowResult>>;

const alias = (r: Record<string, string>) => { const m: Record<string, string> = {}; for (const [k, v] of Object.entries(r)) m[norm(k)] = v; return m; };
const pick = (m: Record<string, string>, ...keys: string[]) => { for (const k of keys) if (m[k] !== undefined && m[k] !== "") return m[k]; return ""; };

async function unitByCode(q: Queryable, u: AuthUser, action: string, code: string) {
  if (!code) throw new Error("Unit code is required.");
  const r = (await q.query<any>(`SELECT id FROM org_units WHERE upper(code)=upper($1) AND status='active' AND client_id IS NOT DISTINCT FROM $2::uuid`, [code, u.clientId ?? null])).rows[0];
  if (!r) throw new Error(`Unknown unit code '${code}'.`);
  if (!(await scopeFor(q, u, action)).has(r.id)) throw new Error(`You have no '${action}' access to unit '${code}'.`);
  return r.id as string;
}
async function userByEmail(q: Queryable, email: string) {
  if (!email) return null;
  const r = (await q.query<any>(`SELECT id FROM users WHERE lower(email)=lower($1) AND status='active'`, [email])).rows[0];
  if (!r) throw new Error(`No active user with email '${email}'.`);
  return r.id as string;
}

export const handlers = {
  /** ORG-007: bulk-create hierarchy nodes. Parents may be created earlier in the same file. */
  org(u: AuthUser): Handler {
    return async (q, raw) => {
      const m = alias(raw); const parentCode = pick(m, "parentcode", "parent"); const type = pick(m, "type").toLowerCase().replace(/[ -]/g, "_");
      if (!parentCode) throw new Error("parent_code is required.");
      const parent = (await q.query<any>(`SELECT id FROM org_units WHERE upper(code)=upper($1) AND status='active' AND client_id IS NOT DISTINCT FROM $2::uuid`, [parentCode, u.clientId ?? null])).rows[0]; if (!parent) throw new Error(`Unknown parent code '${parentCode}'.`);
      const out = await createUnit(q, u, { parentId: parent.id, type, name: pick(m, "name"), code: pick(m, "code") });
      void out; return { ref: pick(m, "code").toUpperCase() };
    };
  },
  users(u: AuthUser): Handler {
    const seen = new Map<string, string>();
    return async (q, raw) => {
      const m = alias(raw); const email = pick(m, "email", "emailaddress").toLowerCase(); const name = pick(m, "name", "fullname"); const roleRaw = pick(m, "role");
      const role = Object.entries(ROLE_LABELS).find(([k, l]) => norm(k) === norm(roleRaw) || norm(l) === norm(roleRaw))?.[0];
      if (!role) throw new Error(`Unknown role '${roleRaw}'. Use one of: ${Object.keys(ROLE_LABELS).join(", ")}.`);
      if (!grantable(u).includes(role)) throw new Error(`You cannot grant the ${ROLE_LABELS[role]} role.`);
      const scopeId = await unitByCode(q, u, "user.manage", pick(m, "unitcode", "unit", "scope", "scopecode"));
      if (seen.has(email)) { await addRole(q, u, seen.get(email)!, { role, scopeUnitId: scopeId }); return { ref: email }; }
      const created = await createUser(q, u, { email, name, roles: [{ role, scopeUnitId: scopeId }], password: pick(m, "password") || undefined }, "import");
      seen.set(email, created.id);
      return { ref: email, temporaryPassword: created.temporaryPassword };
    };
  },
  assets(u: AuthUser, submit: boolean): Handler {
    return async (q, raw) => {
      const m = alias(raw); const catId = pick(m, "category").toLowerCase();
      const cat = (await q.query<any>(`SELECT c.* FROM categories c WHERE (lower(c.id)=$2 OR lower(c.name)=$2) AND ${CATV}`, [u.clientId ?? null, catId])).rows[0];
      if (!cat) throw new Error(`Unknown category '${catId}'.`);
      const attrs: Record<string, any> = {};
      for (const f of cat.fields as any[]) { const v = m[norm(f.key)] ?? m[norm(f.label)]; if (v !== undefined && v !== "") attrs[f.key] = f.type === "number" ? Number(v) : v; }
      const erp = pick(m, "erpref"); if (erp) { attrs.erpRef = erp; attrs.erpSystem = "oracle_fusion"; }
      const sn = pick(m, "serialnumber"); if (sn && attrs.serialNumber === undefined) attrs.serialNumber = sn;
      const bad_ = Object.entries(attrs).find(([k, v]) => typeof v === "number" && !Number.isFinite(v)); if (bad_) throw new Error(`${bad_[0]} must be a number.`);
      const out = await createAsset(q, u, {
        name: pick(m, "name", "assetname"), category: cat.id, orgUnitId: await unitByCode(q, u, "asset.create", pick(m, "unitcode", "unit", "orgunit")),
        risk: (pick(m, "risk") || "medium").toLowerCase(), location: pick(m, "location") || null, expiryDate: pick(m, "expirydate", "expiry") || null,
        ownerId: await userByEmail(q, pick(m, "owneremail", "owner")), custodianId: await userByEmail(q, pick(m, "custodianemail", "custodian")),
        condition: (pick(m, "condition") || "unknown").toLowerCase().replace(/ /g, "_"), attrs, riskRationale: pick(m, "riskrationale") || null, submit,
      }, "import");
      return { ref: out.assetNo };
    };
  },
};

export async function runImport(db: Db, u: AuthUser, kind: "users" | "assets" | "org", fileName: string, buf: Buffer, opts: { mode: "validate" | "commit"; policy: "all_or_nothing" | "skip_invalid"; submit?: boolean }) {
  if (kind === "users" && !(await scopeFor(db, u, "user.manage")).size) throw forbidden();
  if (kind === "assets" && !(await scopeFor(db, u, "asset.create")).size) throw forbidden();
  if (kind === "org" && !(await scopeFor(db, u, "config.manage")).size) throw forbidden();
  const chk = validateFile(fileName, buf, ["csv", "xlsx"]); await assertClean(buf);
  const { rows } = await readTable(buf, chk.ext, kind === "users" ? 300 : 1000);
  const handler = kind === "users" ? handlers.users(u) : kind === "org" ? handlers.org(u) : handlers.assets(u, !!opts.submit);
  const results: RowResult[] = [];
  let committed = false;
  try {
    await db.tx(async (q) => {
      for (let i = 0; i < rows.length; i++) {
        await q.query("SAVEPOINT row_sp");
        try { const r = await handler(q, rows[i], i); await q.query("RELEASE SAVEPOINT row_sp"); results.push({ row: i + 2, status: "ok", ...r }); }
        catch (e: any) {
          await q.query("ROLLBACK TO SAVEPOINT row_sp"); await q.query("RELEASE SAVEPOINT row_sp");
          const msg = e?.name === "ZodError" ? e.issues.map((x: any) => `${x.path.join(".")}: ${x.message}`).join("; ") : e instanceof HttpError ? (e.code === "VAL-003" ? `Duplicate of ${(e.details?.duplicates ?? []).map((d: any) => d.assetNo).join(", ")}` : e.message) : e?.message ?? "Unexpected error";
          results.push({ row: i + 2, status: "error", message: msg });
        }
      }
      const failed = results.filter((r) => r.status === "error").length;
      if (opts.mode === "commit" && (failed === 0 || opts.policy === "skip_invalid")) { committed = true; return; }
      throw new Rollback(); // validate-only, or rejected: nothing is kept
    });
  } catch (e) { if (!(e instanceof Rollback)) throw e; }
  const failed = results.filter((r) => r.status === "error").length, ok = results.length - failed;
  const status = opts.mode === "validate" ? "validated" : committed ? (failed ? "partial" : "imported") : "rejected";
  if (!committed) for (const r of results) delete r.temporaryPassword; // nothing was created
  const fileId = await storeFile(db, chk, buf, { purpose: "import", userId: u.id });
  const stored = results.map(({ temporaryPassword: _p, ...r }) => r); // never persist temporary passwords
  const b = (await db.query<any>(`INSERT INTO import_batches (kind,file_name,file_id,mode,status,total,ok,failed,results,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) RETURNING id`,
    [kind, chk.name, fileId, `${opts.mode}/${opts.policy}`, status, results.length, ok, failed, JSON.stringify(stored), u.id])).rows[0];
  await audit(db, u, { objectType: "import", objectId: b.id, action: `import.${kind}.${status}`, after: { file: chk.name, total: results.length, ok, failed }, source: "import" });
  return { batchId: b.id, status, total: results.length, ok, failed, committed, results };
}

export async function listBatches(q: Queryable, u: AuthUser) {
  const admin = u.assignments.some((a) => ["global_admin", "country_admin"].includes(a.role));
  return (await q.query<any>(`SELECT b.id, b.kind, b.file_name AS "fileName", b.file_id AS "fileId", b.mode, b.status, b.total, b.ok, b.failed, b.created_at AS "createdAt", us.name AS "by"
    FROM import_batches b JOIN users us ON us.id=b.created_by WHERE ($2::boolean OR b.created_by=$1) ORDER BY b.created_at DESC LIMIT 100`, [u.id, admin])).rows;
}
export async function batchDetail(q: Queryable, u: AuthUser, id: string) {
  const b = (await q.query<any>(`SELECT * FROM import_batches WHERE id=$1`, [id])).rows[0];
  const admin = u.assignments.some((a) => ["global_admin", "country_admin"].includes(a.role));
  if (!b || (b.created_by !== u.id && !admin)) throw bad("Import batch not found");
  return b;
}

export async function template(q: Queryable, kind: "users" | "assets" | "org", category: string | undefined, format: OutFormat, clientId?: string | null) {
  const units = (await q.query<any>(`SELECT code, name, type FROM org_units WHERE status='active' AND client_id IS NOT DISTINCT FROM $1::uuid ORDER BY code`, [clientId ?? null])).rows;
  if (kind === "org") {
    const cols = [{ key: "parent_code", header: "parent_code", width: 16 }, { key: "type", header: "type", width: 16 }, { key: "name", header: "name", width: 28 }, { key: "code", header: "code", width: 14 }];
    const par = units.find((x: any) => x.type === "country");
    return render(format, "org-template", cols, [{ parent_code: par?.code ?? "NG", type: "state", name: "Example State", code: "EX-ST" }, { parent_code: "EX-ST", type: "site", name: "Example Site", code: "EX-SITE1" }]);
  }
  if (kind === "users") {
    const cols = [{ key: "email", header: "email", width: 28 }, { key: "name", header: "name", width: 24 }, { key: "role", header: "role", width: 16 }, { key: "unit_code", header: "unit_code", width: 14 }];
    return render(format, "users-template", cols, [{ email: "jane.doe@example.com", name: "Jane Doe", role: "custodian", unit_code: units.find((x: any) => x.type === "site")?.code ?? "" }]);
  }
  const cat = (await q.query<any>(`SELECT c.* FROM categories c WHERE c.id=$2 AND ${CATV}`, [clientId ?? null, category ?? "device"])).rows[0]; if (!cat) throw bad("Unknown category");
  const base = ["name", "category", "unit_code", "risk", "owner_email", "custodian_email", "location", "expiry_date", "condition", "risk_rationale"];
  const cols = [...base, ...cat.fields.map((f: any) => f.key)].map((h) => ({ key: h, header: h, width: 20 }));
  const ex: any = { name: `Example ${cat.name}`, category: cat.id, unit_code: units.find((x: any) => x.type === "site")?.code ?? "", risk: "medium", condition: "operational", expiry_date: cat.requires_expiry ? "2027-12-31" : "" };
  for (const f of cat.fields) ex[f.key] = f.type === "number" ? "10" : `${f.label} value`;
  return render(format, `assets-${cat.id}-template`, cols, [ex]);
}
export { tempPassword, descendants };
