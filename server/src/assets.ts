import { LICENCE_CATEGORIES, withLicenceStatus, ensureLicenceCategories, optionalTypes, OPTIONAL_TYPES } from "./licstatus.js";
import { z } from "zod";
import type { Queryable } from "./db.js";
import { can, descendants, require_, scopeFor, type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { VISIBLE as CAT_VISIBLE } from "./categories.js";
import { bad, conflict, forbidden, HttpError, notFound } from "./errors.js";
import { recomputeCompliance } from "./compliance.js";
import { resolveAlerts } from "./alerts.js";

export const ASSET_SELECT = `
  a.id, a.asset_no AS "assetNo", a.category, a.name, a.org_unit_id AS "orgUnitId", a.country_id AS "countryId",
  a.owner_id AS "ownerId", a.custodian_id AS "custodianId", a.location, a.risk, a.lifecycle, a.condition, a.compliance,
  a.evidence_state AS "evidenceState", to_char(a.warranty_end,'YYYY-MM-DD') AS "warrantyEnd", a.warranty_provider AS "warrantyProvider", a.warranty_ref AS "warrantyRef", a.legal_hold AS "legalHold", a.legal_hold_reason AS "legalHoldReason", to_char(a.expiry_date,'YYYY-MM-DD') AS "expiryDate", a.attrs, a.version,
  a.cost::float8 AS cost, to_char(a.acquired_on,'YYYY-MM-DD') AS "acquiredOn", a.dep_method AS "depMethod", a.dep_years::float8 AS "depYears", a.dep_rate::float8 AS "depRate",
  a.submitted_by AS "submittedBy", a.created_at AS "createdAt", a.updated_at AS "updatedAt",
  ou.name AS "orgUnitName", ow.name AS "ownerName", cu.name AS "custodianName"`;
export const ASSET_FROM = `FROM assets a JOIN org_units ou ON ou.id=a.org_unit_id LEFT JOIN users ow ON ow.id=a.owner_id LEFT JOIN users cu ON cu.id=a.custodian_id`;

export const HIGH_RISK_FIELDS = ["ownerId", "orgUnitId", "expiryDate", "risk", "compliance", "quantity"];
const PREFIX: Record<string, string> = { chemical: "CHM", licence: "LIC", device: "DEV", equipment: "EQP" };
const CONDITIONS = ["unknown", "operational", "restricted", "under_maintenance", "out_of_service", "damaged"];

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
export const CreateAsset = z.object({
  name: z.string().trim().min(2).max(150),
  category: z.string(), orgUnitId: z.string().uuid(),
  risk: z.enum(["low", "medium", "high", "critical"]).default("medium"),
  location: z.string().max(200).optional().nullable(),
  expiryDate: dateStr.optional().nullable(),
  ownerId: z.string().uuid().optional().nullable(), custodianId: z.string().uuid().optional().nullable(),
  condition: z.enum(CONDITIONS as [string, ...string[]]).default("unknown"),
  attrs: z.record(z.string(), z.any()).default({}),
  submit: z.boolean().default(false), confirmDuplicate: z.boolean().default(false),
  riskRationale: z.string().optional().nullable(),
  cost: z.number().min(0).max(1e12).optional().nullable(), acquiredOn: dateStr.optional().nullable(),
  depMethod: z.enum(["straight_line", "reducing_balance"]).optional().nullable(), depYears: z.number().min(0.5).max(100).optional().nullable(), depRate: z.number().min(0.1).max(100).optional().nullable(),
});
export type CreateAssetInput = z.infer<typeof CreateAsset>;

export const UpdateAsset = z.object({
  name: z.string().trim().min(2).max(150).optional(), location: z.string().max(200).nullable().optional(),
  risk: z.enum(["low", "medium", "high", "critical"]).optional(), expiryDate: dateStr.nullable().optional(),
  condition: z.enum(CONDITIONS as [string, ...string[]]).optional(), attrs: z.record(z.string(), z.any()).optional(),
  ownerId: z.string().uuid().nullable().optional(), custodianId: z.string().uuid().nullable().optional(),
  reason: z.string().max(500).optional(),
  cost: z.number().min(0).max(1e12).optional().nullable(), acquiredOn: dateStr.optional().nullable(),
  depMethod: z.enum(["straight_line", "reducing_balance"]).optional().nullable(), depYears: z.number().min(0.5).max(100).optional().nullable(), depRate: z.number().min(0.1).max(100).optional().nullable(),
});

async function category(q: Queryable, id: string, orgUnitId?: string) {
  const c = (await q.query<any>(`SELECT c.* FROM categories c WHERE c.id=$2 AND ${CAT_VISIBLE.replaceAll("$1::uuid", "(SELECT client_id FROM org_units WHERE id=$1::uuid)")}`, [orgUnitId ?? null, id])).rows[0];
  if (!c) throw bad(`Unknown category '${id}'`);
  if (orgUnitId) { // country overlay (ORG-005): extra fields and obligations for the unit's country
    const o = (await q.query<any>(`SELECT v.extra_fields, v.extra_obligations FROM category_overlays v JOIN org_units u ON u.country_id=v.country_id WHERE u.id=$1 AND v.category_id=$2`, [orgUnitId, id])).rows[0];
    if (o) { const have = new Set((c.fields as any[]).map((f) => f.key)); const haveO = new Set((c.obligations as any[]).map((x) => String(x.name).toLowerCase()));
      return { ...c, fields: [...c.fields, ...(o.extra_fields as any[]).filter((f) => !have.has(f.key))], obligations: [...c.obligations, ...(o.extra_obligations as any[]).filter((x) => !haveO.has(String(x.name).toLowerCase()))] }; }
  }
  return c;
}
export function missingForSubmit(cat: any, a: { name?: string; expiryDate?: string | null; ownerId?: string | null; attrs: any; location?: string | null }) {
  const missing: string[] = [];
  if (!a.ownerId) missing.push("Owner");
  if (cat.requires_expiry && !a.expiryDate) missing.push("Expiry date");
  for (const f of cat.fields as any[]) if (f.required && (a.attrs?.[f.key] === undefined || a.attrs?.[f.key] === "" || a.attrs?.[f.key] === null)) missing.push(f.label);
  return missing;
}
/** Values must match the field type: dates as YYYY-MM-DD, numbers as numbers, choices from the list. */
export function badFieldValues(cat: any, attrs: any): string[] {
  const out: string[] = [];
  for (const f of cat.fields as any[]) {
    const v = attrs?.[f.key]; if (v === undefined || v === "" || v === null) continue;
    if (f.type === "date" && !(/^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !Number.isNaN(Date.parse(String(v))))) out.push(`${f.label} must be a date`);
    else if (f.type === "number" && !(typeof v === "number" ? Number.isFinite(v) : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)))) out.push(`${f.label} must be a number`);
    else if (f.type === "select" && !(f.options ?? []).includes(String(v))) out.push(`${f.label} must be one of: ${(f.options ?? []).join(", ")}`);
  }
  return out;
}
export async function userInScope(q: Queryable, userId: string | null | undefined, unitId: string) {
  if (!userId) return true;
  const u = (await q.query<any>(`SELECT status FROM users WHERE id=$1`, [userId])).rows[0];
  if (!u || u.status !== "active") throw bad("Owner / custodian must be an active user");
  const roots = (await q.query<any>(`SELECT scope_unit_id FROM role_assignments WHERE user_id=$1`, [userId])).rows.map((r) => r.scope_unit_id);
  if (!(await descendants(q, roots)).includes(unitId)) throw bad("Owner / custodian has no access to this organisational unit");
  return true;
}

export async function findDuplicates(q: Queryable, scope: Set<string>, category: string, attrs: any, excludeId?: string) {
  const ref = attrs?.serialNumber || attrs?.referenceNumber || attrs?.licenceNumber || attrs?.batchNumber;
  if (!ref) return [];
  const r = await q.query<any>(
    `SELECT id, asset_no AS "assetNo", name FROM assets WHERE category=$1 AND org_unit_id = ANY($2::uuid[]) AND ($4::uuid IS NULL OR id<>$4::uuid)
     AND (attrs->>'serialNumber'=$3 OR attrs->>'referenceNumber'=$3 OR attrs->>'licenceNumber'=$3 OR attrs->>'batchNumber'=$3)`,
    [category, [...scope], String(ref), excludeId ?? null]);
  return r.rows;
}

export async function createAsset(q: Queryable, u: AuthUser, raw: unknown, source = "web") {
  const i = CreateAsset.parse(raw);
  await ensureLicenceCategories(q); { const opt = await optionalTypes(q, u.clientId); if (i.category in OPTIONAL_TYPES && !(opt as any)[i.category]) throw bad(`${OPTIONAL_TYPES[i.category]} is not switched on for this company. Ask your Global Admin to switch it on.`); }
  const cat = await category(q, i.category, i.orgUnitId);
  { const bv = badFieldValues(cat, i.attrs); if (bv.length) throw bad(bv.join("; "), { invalid: bv }); }
  await require_(q, u, "asset.create", i.orgUnitId, "You cannot create assets in this organisational unit.");
  const unit = (await q.query<any>(`SELECT id, country_id FROM org_units WHERE id=$1 AND status='active'`, [i.orgUnitId])).rows[0];
  if (!unit) throw bad("Unknown or inactive organisational unit");
  await userInScope(q, i.ownerId, i.orgUnitId); await userInScope(q, i.custodianId, i.orgUnitId);
  if (["high", "critical"].includes(i.risk) && !i.riskRationale && i.submit) throw bad("Risk rationale is required for High / Critical assets.");
  const dups = await findDuplicates(q, await scopeFor(q, u, "asset.view"), i.category, i.attrs);
  if (dups.length && !i.confirmDuplicate) throw new HttpError(409, "Probable duplicate asset found", "VAL-003", { duplicates: dups });
  if (i.submit) {
    const m = missingForSubmit(cat, i);
    if (m.length) throw bad(`Cannot submit; missing: ${m.join(", ")}`, { missing: m });
    await require_(q, u, "asset.submit", i.orgUnitId);
  }
  const cc = (await q.query<any>(`SELECT code FROM org_units WHERE id=$1`, [unit.country_id ?? unit.id])).rows[0]?.code ?? "XX";
  const seq = (await q.query<any>(`SELECT nextval('asset_seq') AS n`)).rows[0].n;
  const assetNo = `${cc}-${PREFIX[i.category] ?? i.category.replace(/[^a-z]/g, "").slice(0, 3).toUpperCase().padEnd(3, "X")}-${String(seq).padStart(6, "0")}`;
  const attrs = withLicenceStatus({ ...i.attrs, ...(i.riskRationale ? { riskRationale: i.riskRationale } : {}) });
  const ins = await q.query<any>(
    `INSERT INTO assets (asset_no, category, name, org_unit_id, country_id, owner_id, custodian_id, location, risk, condition, expiry_date, attrs, lifecycle, submitted_by, created_by, cost, acquired_on, dep_method, dep_years, dep_rate)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
    [assetNo, i.category, i.name, i.orgUnitId, unit.country_id, i.ownerId ?? null, i.custodianId ?? null, i.location ?? null, i.risk, i.condition,
     i.expiryDate ?? null, JSON.stringify(attrs), i.submit ? "pending_review" : "draft", i.submit ? u.id : null, u.id,
     i.cost ?? null, i.acquiredOn ?? null, i.depMethod ?? null, i.depYears ?? null, i.depRate ?? null]);
  const id = ins.rows[0].id;
  await q.query(`INSERT INTO custody_records (asset_id, owner_id, custodian_id, location, org_unit_id, reason) VALUES ($1,$2,$3,$4,$5,'Initial registration')`,
    [id, i.ownerId ?? null, i.custodianId ?? null, i.location ?? null, i.orgUnitId]);
  for (const o of cat.obligations as any[])
    await q.query(`INSERT INTO obligations (asset_id, name, mandatory, drives_expiry, grace_days) VALUES ($1,$2,$3,$4,$5)`, [id, o.name, o.mandatory ?? true, !!o.drivesExpiry, o.graceDays ?? 14]);
  await recomputeCompliance(q, id);
  await audit(q, u, { objectType: "asset", objectId: id, unitId: i.orgUnitId, action: i.submit ? "asset.created_and_submitted" : "asset.created", after: { assetNo, name: i.name, category: i.category }, source });
  return getAsset(q, u, id);
}

export async function getAssetRow(q: Queryable, id: string) {
  const r = await q.query<any>(`SELECT ${ASSET_SELECT} ${ASSET_FROM} WHERE a.id=$1`, [id]);
  return r.rows[0];
}
export async function getAsset(q: Queryable, u: AuthUser, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("Asset not found");
  const a = await getAssetRow(q, id);
  if (!a || !(await can(q, u, "asset.view", a.orgUnitId))) throw notFound("Asset not found"); // do not leak existence
  return a;
}

export async function listAssets(q: Queryable, u: AuthUser, f: any) {
  const scope = [...(await scopeFor(q, u, "asset.view"))];
  const where: string[] = ["a.org_unit_id = ANY($1::uuid[])"]; const p: any[] = [scope];
  const add = (sql: string, v: any) => { p.push(v); where.push(sql.replace("?", `$${p.length}`)); };
  if (f.q) { p.push(`%${f.q}%`); const n = p.length; where.push(`(a.name ILIKE $${n} OR a.asset_no ILIKE $${n} OR a.attrs::text ILIKE $${n})`); }
  if (f.category) add("a.category = ?", f.category);
  else if (f.group === "licences") add("a.category = ANY(?::text[])", LICENCE_CATEGORIES);
  else if (f.includeLicences !== "true" && !f.ids) add("NOT (a.category = ANY(?::text[]))", LICENCE_CATEGORIES);
  if (f.licenceClass) add("a.attrs->>'licenceClass' = ?", f.licenceClass);
  if (f.lifecycle) add("a.lifecycle = ?", f.lifecycle);
  if (f.compliance) add("a.compliance = ?", f.compliance);
  if (f.orgUnitId) { const d = await descendants(q, [f.orgUnitId]); add("a.org_unit_id = ANY(?::uuid[])", d); }
  if (f.ownerId) add("a.owner_id = ?", f.ownerId);
  if (f.custodianId) add("a.custodian_id = ?", f.custodianId);
  if (f.risk) add("a.risk = ?", f.risk);
  if (f.ids) { const ids = String(f.ids).split(",").filter((x) => /^[0-9a-f-]{36}$/i.test(x)); if (ids.length) add("a.id = ANY(?::uuid[])", ids); }
  if (f.unassigned === "true") where.push("a.custodian_id IS NULL AND a.lifecycle='active'");
  if (f.notExpired === "1" || f.notExpired === "true") where.push("(a.expiry_date IS NOT NULL AND a.expiry_date >= CURRENT_DATE)");
  if (f.expiringDays !== undefined && f.expiringDays !== "") add("(a.expiry_date IS NOT NULL AND a.expiry_date <= CURRENT_DATE + (?::int))", Number(f.expiringDays));
  const where2 = where.join(" AND ");
  const page = Math.max(1, Number(f.page) || 1), size = Math.min(100, Math.max(1, Number(f.pageSize) || 25));
  const sort = { cost: "a.cost", name: "a.name", expiry: "a.expiry_date", updated: "a.updated_at", assetNo: "a.asset_no" }[f.sort as string] ?? "a.updated_at";
  const dir = f.dir === "asc" ? "ASC" : "DESC";
  const total = (await q.query<any>(`SELECT count(*)::int AS n FROM assets a WHERE ${where2}`, p)).rows[0].n;
  const rows = (await q.query<any>(`SELECT ${ASSET_SELECT} ${ASSET_FROM} WHERE ${where2} ORDER BY ${sort} ${dir} NULLS LAST, a.asset_no LIMIT ${size} OFFSET ${(page - 1) * size}`, p)).rows;
  return { total, page, pageSize: size, rows };
}

export async function updateAsset(q: Queryable, u: AuthUser, id: string, raw: unknown, expectedVersion: number | undefined, source = "web", opts: { force?: boolean } = {}) {
  const ch = UpdateAsset.parse(raw);
  const cur = await getAsset(q, u, id);
  await require_(q, u, "asset.edit", cur.orgUnitId, "You cannot edit this asset.");
  if (["retired", "archived"].includes(cur.lifecycle)) throw conflict("Retired and archived assets are read-only.");
  if (!opts.force && expectedVersion !== undefined && expectedVersion !== cur.version)
    throw conflict("This record changed on the server. Review the differences to continue.", { code: "SYN-002", serverVersion: cur.version, server: cur });
  const needsReason = ch.expiryDate !== undefined && ch.expiryDate !== cur.expiryDate || ch.ownerId !== undefined && ch.ownerId !== cur.ownerId || ch.risk !== undefined && ch.risk !== cur.risk;
  if (needsReason && !ch.reason) throw bad("A reason is required when changing owner, risk or expiry date.");
  if (ch.ownerId !== undefined) await userInScope(q, ch.ownerId, cur.orgUnitId);
  if (ch.custodianId !== undefined) await userInScope(q, ch.custodianId, cur.orgUnitId);
  const cat = await category(q, cur.category, cur.orgUnitId);
  if (ch.attrs) { const bv = badFieldValues(cat, ch.attrs); if (bv.length) throw bad(bv.join("; "), { invalid: bv }); }
  const next = { ...cur, ...Object.fromEntries(Object.entries(ch).filter(([k, v]) => v !== undefined && k !== "reason" && k !== "attrs")), attrs: withLicenceStatus({ ...cur.attrs, ...(ch.attrs ?? {}) }) };
  if (cur.lifecycle !== "draft") { const m = missingForSubmit(cat, next); if (m.length) throw bad(`Cannot save; missing: ${m.join(", ")}`, { missing: m }); }
  const before: any = {}, after: any = {};
  for (const k of ["name", "location", "risk", "expiryDate", "condition", "ownerId", "custodianId", "attrs", "cost", "acquiredOn", "depMethod", "depYears", "depRate"]) {
    if (JSON.stringify((cur as any)[k]) !== JSON.stringify((next as any)[k])) { before[k] = (cur as any)[k]; after[k] = (next as any)[k]; }
  }
  if (!Object.keys(after).length) return cur;
  await q.query(
    `UPDATE assets SET name=$2, location=$3, risk=$4, expiry_date=$5, condition=$6, owner_id=$7, custodian_id=$8, attrs=$9::jsonb, cost=$10, acquired_on=$11, dep_method=$12, dep_years=$13, dep_rate=$14, version=version+1, updated_at=now() WHERE id=$1`,
    [id, next.name, next.location ?? null, next.risk, next.expiryDate ?? null, next.condition, next.ownerId ?? null, next.custodianId ?? null, JSON.stringify(next.attrs),
     next.cost ?? null, next.acquiredOn ?? null, next.depMethod ?? null, next.depYears ?? null, next.depRate ?? null]);
  if ("ownerId" in after || "custodianId" in after || "location" in after) {
    await q.query(`UPDATE custody_records SET effective_to=now() WHERE asset_id=$1 AND effective_to IS NULL`, [id]);
    await q.query(`INSERT INTO custody_records (asset_id, owner_id, custodian_id, location, org_unit_id, reason) VALUES ($1,$2,$3,$4,$5,$6)`,
      [id, next.ownerId ?? null, next.custodianId ?? null, next.location ?? null, cur.orgUnitId, ch.reason ?? "Updated"]);
  }
  if ("expiryDate" in after) { // BR-008: recalculate future alerts, keep history
    await resolveAlerts(q, id, ["expiry", "expired"], next.expiryDate ?? null);
  }
  await recomputeCompliance(q, id);
  await audit(q, u, { objectType: "asset", objectId: id, unitId: cur.orgUnitId, action: "asset.updated", reason: ch.reason, before, after, source });
  return getAssetRow(q, id);
}

type Act = "submit" | "approve" | "reject" | "activate" | "suspend" | "reinstate" | "archive";
const MAP: Record<Act, { from: string[]; to: string; perm: string }> = {
  submit: { from: ["draft"], to: "pending_review", perm: "asset.submit" },
  approve: { from: ["pending_review"], to: "approved", perm: "asset.approve" },
  reject: { from: ["pending_review"], to: "draft", perm: "asset.approve" },
  activate: { from: ["approved"], to: "active", perm: "asset.transition" },
  suspend: { from: ["active"], to: "suspended", perm: "asset.transition" },
  reinstate: { from: ["suspended"], to: "active", perm: "asset.transition" },
  archive: { from: ["retired"], to: "archived", perm: "config.manage" },
};
export async function transition(q: Queryable, u: AuthUser, id: string, action: string, reason?: string) {
  const m = MAP[action as Act];
  if (!m) throw bad(`Unknown action '${action}'`);
  const a = await getAsset(q, u, id);
  await require_(q, u, m.perm, a.orgUnitId);
  if (!m.from.includes(a.lifecycle)) throw conflict(`Cannot ${action} an asset that is ${a.lifecycle.replace("_", " ")}.`);
  if (["reject", "suspend"].includes(action) && !reason) throw bad("A reason is required.");
  if (action === "approve" && a.submittedBy === u.id) throw forbidden("You cannot approve your own submission (maker-checker).");
  const cat = await category(q, a.category, a.orgUnitId);
  if (action === "submit") {
    const miss = missingForSubmit(cat, a); if (miss.length) throw bad(`Cannot submit; missing: ${miss.join(", ")}`, { missing: miss });
  }
  if (action === "activate" && (!a.ownerId || !a.custodianId)) throw bad("An owner and a custodian must be assigned before activation.");
  if (action === "activate" && a.category === "chemical") { // SDS-linked rule: no live chemical without a verified, unexpired safety data sheet
    const sds = (await q.query<any>(`SELECT o.id FROM obligations o WHERE o.asset_id=$1 AND o.name ILIKE '%SDS%' AND o.mandatory AND NOT EXISTS (SELECT 1 FROM evidence e WHERE e.obligation_id=o.id AND e.verification_state='verified' AND e.superseded=false AND (e.expiry_date IS NULL OR e.expiry_date >= CURRENT_DATE))`, [id])).rows;
    if (sds.length) throw bad("A verified safety data sheet (SDS) is required before a chemical can be activated.");
  }
  await q.query(`UPDATE assets SET lifecycle=$2, version=version+1, updated_at=now(), submitted_by = CASE WHEN $3='submit' THEN $4::uuid ELSE submitted_by END WHERE id=$1`, [id, m.to, action, u.id]);
  await recomputeCompliance(q, id);
  await audit(q, u, { objectType: "asset", objectId: id, unitId: a.orgUnitId, action: `asset.${action}`, reason, before: { lifecycle: a.lifecycle }, after: { lifecycle: m.to } });
  return getAssetRow(q, id);
}

export async function requestApproval(q: Queryable, u: AuthUser, id: string, kind: "retire" | "suspend", reason: string) {
  const a = await getAsset(q, u, id);
  await require_(q, u, "asset.transition", a.orgUnitId);
  if (!reason) throw bad("A reason is required.");
  if (!["active", "suspended"].includes(a.lifecycle)) throw conflict("Only active or suspended assets can be retired.");
  const pending = (await q.query<any>(`SELECT 1 FROM approval_requests WHERE asset_id=$1 AND kind=$2 AND status='pending'`, [id, kind])).rows;
  if (pending.length) throw conflict("A retirement request is already pending.");
  const r = (await q.query<any>(`INSERT INTO approval_requests (asset_id, kind, reason, requested_by) VALUES ($1,$2,$3,$4) RETURNING id`, [id, kind, reason, u.id])).rows[0];
  await audit(q, u, { objectType: "asset", objectId: id, unitId: a.orgUnitId, action: `asset.${kind}_requested`, reason });
  return r;
}
export async function decideApproval(q: Queryable, u: AuthUser, reqId: string, decision: "approve" | "reject", comment?: string) {
  const r = (await q.query<any>(`SELECT * FROM approval_requests WHERE id=$1`, [reqId])).rows[0];
  if (!r) throw notFound("Approval request not found");
  const a = await getAsset(q, u, r.asset_id);
  await require_(q, u, "asset.approve", a.orgUnitId);
  if (r.status !== "pending") throw conflict("This request has already been decided.");
  if (r.requested_by === u.id) throw forbidden("You cannot approve your own request (maker-checker).");
  if (decision === "reject" && !comment) throw bad("A comment is required to reject.");
  await q.query(`UPDATE approval_requests SET status=$2, decided_by=$3, comment=$4, decided_at=now() WHERE id=$1`, [reqId, decision === "approve" ? "approved" : "rejected", u.id, comment ?? null]);
  if (decision === "approve") {
    await q.query(`UPDATE assets SET lifecycle='retired', version=version+1, updated_at=now() WHERE id=$1`, [a.id]);
    await resolveAlerts(q, a.id, ["expiry", "expired", "maintenance_overdue"]);
    await recomputeCompliance(q, a.id);
  }
  await audit(q, u, { objectType: "asset", objectId: a.id, unitId: a.orgUnitId, action: `asset.${r.kind}_${decision}d`, reason: comment, before: { lifecycle: a.lifecycle }, after: decision === "approve" ? { lifecycle: "retired" } : undefined });
  return { ok: true };
}

export async function pendingApprovals(q: Queryable, u: AuthUser) {
  const scope = [...(await scopeFor(q, u, "asset.approve"))];
  const assets = (await q.query<any>(`SELECT ${ASSET_SELECT} ${ASSET_FROM} WHERE a.lifecycle='pending_review' AND a.org_unit_id = ANY($1::uuid[]) ORDER BY a.updated_at`, [scope])).rows;
  const retire = (await q.query<any>(
    `SELECT r.id, r.kind, r.reason, r.created_at AS "createdAt", r.requested_by AS "requestedBy", rq.name AS "requestedByName", a.id AS "assetId", a.asset_no AS "assetNo", a.name AS "assetName"
     FROM approval_requests r JOIN assets a ON a.id=r.asset_id JOIN users rq ON rq.id=r.requested_by WHERE r.status='pending' AND a.org_unit_id = ANY($1::uuid[]) ORDER BY r.created_at`, [scope])).rows;
  const tscope = [...(await scopeFor(q, u, "transfer.approve"))];
  const transfers = (await q.query<any>(
    `SELECT t.id, t.reason, t.state, t.created_at AS "createdAt", a.id AS "assetId", a.asset_no AS "assetNo", a.name AS "assetName", fu.name AS "fromUnit", tu.name AS "toUnit", rq.name AS "requestedByName", t.requested_by AS "requestedBy"
     FROM transfers t JOIN assets a ON a.id=t.asset_id JOIN org_units fu ON fu.id=t.from_unit_id JOIN org_units tu ON tu.id=t.to_unit_id JOIN users rq ON rq.id=t.requested_by
     WHERE t.state='requested' AND t.from_unit_id = ANY($1::uuid[]) ORDER BY t.created_at`, [tscope])).rows;
  return { assets: assets.map((a) => ({ ...a, canDecide: a.submittedBy !== u.id })), requests: retire.map((r) => ({ ...r, canDecide: r.requestedBy !== u.id })), transfers: transfers.map((t) => ({ ...t, canDecide: t.requestedBy !== u.id })) };
}
