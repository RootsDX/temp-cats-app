import { z } from "zod";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import type { Db, Queryable } from "./db.js";
import { type AuthUser, scopeFor } from "./access.js";
import { createAsset } from "./assets.js";
import { audit } from "./audit.js";
import { bad } from "./errors.js";
import { checkLowStock } from "./chemicals.js";
import { balanceOf } from "./units.js";
import { createAlert } from "./alerts.js";
import { recomputeCompliance } from "./compliance.js";
import { withLicenceStatus } from "./licstatus.js";
import { ROLE_LABELS } from "./access.js";
import { descendants } from "./admin.js";

/**
 * Systems that push data in: IoT platforms, ERP, CMMS, spreadsheets. Every item is matched on (source, externalId), so
 * sending the same record twice updates it rather than duplicating it. One bad item never blocks the others.
 */
export interface Ctx { key?: { id: string; scopeUnitId: string; defaultRole?: string | null } | null }
const MAX_ITEMS = 1000;
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable();
const base = { externalId: z.string().trim().min(1).max(120), orgUnitCode: z.string().trim().max(20).optional(), orgUnitId: z.string().uuid().optional(), location: z.string().trim().max(120).optional(), name: z.string().trim().min(2).max(150) };
const AssetItem = z.object({ ...base, cost: z.number().min(0).optional(), category: z.string().min(2).max(40), risk: z.enum(["low", "medium", "high", "critical"]).default("medium"), condition: z.string().max(30).optional(), expiryDate: dateStr, attrs: z.record(z.string(), z.any()).default({}), activate: z.boolean().optional() });
const ChemItem = z.object({ ...base, cost: z.number().min(0).optional(), hazardClass: z.string().max(80).default("Not classified"), unit: z.string().min(1).max(12).default("L"), reorderLevel: z.number().min(0).optional(), level: z.number().min(0).optional(), expiryDate: dateStr, batchNumber: z.string().max(60).optional(), storageRequirement: z.string().max(120).optional(), activate: z.boolean().optional() });
const ReadItem = z.object({ externalId: z.string().trim().min(1).max(120), metric: z.string().trim().min(1).max(40).toLowerCase(), value: z.number().finite(), unit: z.string().max(12).optional(), at: z.string().datetime({ offset: true }).optional() });
const Body = <T extends z.ZodTypeAny>(item: T) => z.object({ source: z.string().trim().min(2).max(40).regex(/^[\w.-]+$/).default("api"), items: z.array(z.any()).min(1).max(MAX_ITEMS) }).transform((b) => ({ ...b, item }));

const ns = (u: AuthUser, source: string) => `${u.clientId ?? "-"}:${source}`;
async function unitFor(q: Queryable, u: AuthUser, ctx: Ctx, i: { orgUnitCode?: string; orgUnitId?: string }): Promise<string> {
  const scope = [...(await scopeFor(q, u, "asset.create"))];
  if (i.orgUnitId) { if (!scope.includes(i.orgUnitId)) throw bad("That unit is outside what this key may write to."); return i.orgUnitId; }
  if (i.orgUnitCode) { const r = (await q.query<any>(`SELECT id FROM org_units WHERE upper(code)=upper($1) AND status='active' AND id = ANY($2::uuid[])`, [i.orgUnitCode, scope])).rows[0]; if (!r) throw bad(`Unit code "${i.orgUnitCode}" was not found in the allowed scope.`); return r.id; }
  if (ctx.key?.scopeUnitId) return ctx.key.scopeUnitId; throw bad("Give orgUnitCode or orgUnitId.");
}
async function record(db: Db, ctx: Ctx, kind: string, out: any) { await db.query(`INSERT INTO ingest_runs (key_id, kind, received, created, updated, failed, errors) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`, [ctx.key?.id ?? null, kind, out.received, out.created, out.updated, out.failed, JSON.stringify(out.errors.slice(0, 50))]).catch(() => {}); }
async function each(db: Db, kind: string, ctx: Ctx, items: any[], fn: (q: Queryable, it: any) => Promise<"created" | "updated" | "ok">) {
  const out = { received: items.length, created: 0, updated: 0, failed: 0, errors: [] as { index: number; externalId?: string; error: string }[] };
  for (let n = 0; n < items.length; n++) {
    try { const r = await db.tx((q) => fn(q, items[n])); if (r === "created") out.created++; else out.updated++; }
    catch (e: any) { out.failed++; out.errors.push({ index: n, externalId: items[n]?.externalId, error: e?.issues ? e.issues.map((x: any) => `${x.path.join(".")}: ${x.message}`).join("; ") : e?.message ?? "Failed" }); }
  }
  await record(db, ctx, kind, out); return out;
}
const finish = async (q: Queryable, u: AuthUser, id: string, activate?: boolean) => { if (activate) await q.query(`UPDATE assets SET lifecycle='active', updated_at=now() WHERE id=$1 AND lifecycle IN ('draft','pending_review','approved')`, [id]); await recomputeCompliance(q, id); };

export async function ingestAssets(db: Db, u: AuthUser, ctx: Ctx, raw: unknown) {
  const b = Body(AssetItem).parse(raw); const src = ns(u, b.source);
  return each(db, "assets", ctx, b.items, async (q, x) => {
    const i = AssetItem.parse(x); const unit = await unitFor(q, u, ctx, i);
    const cur = (await q.query<any>(`SELECT id, attrs FROM assets WHERE external_source=$1 AND external_ref=$2`, [src, i.externalId])).rows[0];
    if (cur) {
      await q.query(`UPDATE assets SET name=$2, location=COALESCE($3,location), risk=$4, condition=COALESCE($5,condition), expiry_date=COALESCE($6::date,expiry_date), attrs=$7::jsonb, version=version+1, updated_at=now() WHERE id=$1`,
        [cur.id, i.name, i.location ?? null, i.risk, i.condition ?? null, i.expiryDate ?? null, JSON.stringify(withLicenceStatus({ ...cur.attrs, ...i.attrs }))]);
      await audit(q, u, { objectType: "asset", objectId: cur.id, action: "asset.synced", after: { source: b.source, externalId: i.externalId } }); await finish(q, u, cur.id, i.activate); return "updated";
    }
    const a = await createAsset(q, u, { name: i.name, category: i.category, orgUnitId: unit, risk: i.risk, location: i.location, expiryDate: i.expiryDate ?? undefined, attrs: i.attrs, cost: i.cost, confirmDuplicate: true }, "ingest");
    await q.query(`UPDATE assets SET external_source=$2, external_ref=$3 WHERE id=$1`, [a.id, src, i.externalId]); await finish(q, u, a.id, i.activate); return "created";
  });
}

/** Moves a chemical's ledger to the level a sensor or ERP reports. A rise is booked as a receipt, a fall as usage. */
async function applyLevel(q: Queryable, u: AuthUser, assetId: string, level: number, source: string) {
  const bal = await balanceOf(q, assetId); const diff = Math.round((level - bal) * 1000) / 1000; if (diff === 0) return;
  const unit = (await q.query<any>(`SELECT attrs->>'unit' AS unit FROM assets WHERE id=$1`, [assetId])).rows[0]?.unit ?? "L";
  await q.query(`INSERT INTO chemical_transactions (asset_id,type,quantity,unit,reason,user_id) VALUES ($1,$2,$3,$4,$5,$6)`, [assetId, diff > 0 ? "receipt" : "usage", diff, unit, `Level reported by ${source}`, u.id]);
  await q.query(`UPDATE assets SET attrs=jsonb_set(attrs,'{quantity}',to_jsonb($2::float)), version=version+1, updated_at=now() WHERE id=$1`, [assetId, level]);
  await checkLowStock(q, assetId);
}
export async function ingestChemicals(db: Db, u: AuthUser, ctx: Ctx, raw: unknown) {
  const b = Body(ChemItem).parse(raw); const src = ns(u, b.source);
  return each(db, "chemicals", ctx, b.items, async (q, x) => {
    const i = ChemItem.parse(x); const unit = await unitFor(q, u, ctx, i);
    const attrs = { hazardClass: i.hazardClass, unit: i.unit, ...(i.reorderLevel !== undefined ? { reorderLevel: i.reorderLevel } : {}), ...(i.batchNumber ? { batchNumber: i.batchNumber } : {}), ...(i.storageRequirement ? { storageRequirement: i.storageRequirement } : {}) };
    const cur = (await q.query<any>(`SELECT id, attrs FROM assets WHERE external_source=$1 AND external_ref=$2 AND category='chemical'`, [src, i.externalId])).rows[0]; let id: string, res: "created" | "updated";
    if (cur) { id = cur.id; res = "updated"; await q.query(`UPDATE assets SET name=$2, location=COALESCE($3,location), expiry_date=COALESCE($4::date,expiry_date), attrs=$5::jsonb, version=version+1, updated_at=now() WHERE id=$1`, [id, i.name, i.location ?? null, i.expiryDate ?? null, JSON.stringify({ ...cur.attrs, ...attrs })]); }
    else {
      const a = await createAsset(q, u, { name: i.name, category: "chemical", orgUnitId: unit, risk: "high", cost: i.cost, location: i.location, expiryDate: i.expiryDate ?? undefined, attrs: { batchNumber: i.batchNumber ?? `EXT-${i.externalId}`.slice(0, 60), quantity: 0, ...attrs }, confirmDuplicate: true }, "ingest");
      id = a.id; res = "created"; await q.query(`UPDATE assets SET external_source=$2, external_ref=$3 WHERE id=$1`, [id, src, i.externalId]);
    }
    await finish(q, u, id, i.activate); if (i.level !== undefined) await applyLevel(q, u, id, i.level, b.source); return res;
  });
}

export async function ingestReadings(db: Db, u: AuthUser, ctx: Ctx, raw: unknown) {
  const b = Body(ReadItem).parse(raw); const src = ns(u, b.source);
  return each(db, "readings", ctx, b.items, async (q, x) => {
    const i = ReadItem.parse(x); const a = (await q.query<any>(`SELECT id, category, attrs, name, asset_no FROM assets WHERE external_source=$1 AND external_ref=$2`, [src, i.externalId])).rows[0];
    if (!a) throw bad(`No asset with externalId "${i.externalId}" from source "${b.source}". Send the asset first.`);
    await q.query(`INSERT INTO asset_readings (asset_id, metric, value, unit, at, source) VALUES ($1,$2,$3,$4,COALESCE($5::timestamptz, now()),$6)`, [a.id, i.metric, i.value, i.unit ?? null, i.at ?? null, b.source]);
    if (a.category === "chemical" && ["level", "quantity"].includes(i.metric)) await applyLevel(q, u, a.id, i.value, b.source);
    const lo = Number(a.attrs?.minTempC), hi = Number(a.attrs?.maxTempC);
    if (i.metric === "temperature" && Number.isFinite(lo) && Number.isFinite(hi) && (i.value < lo || i.value > hi)) {
      const owners = (await q.query<any>(`SELECT owner_id, custodian_id FROM assets WHERE id=$1`, [a.id])).rows[0];
      await createAlert(q, { assetId: a.id, kind: "sensor_out_of_range", severity: "high", message: `${a.asset_no} ${a.name}: temperature ${i.value}${i.unit ?? ""} is outside the ${lo} to ${hi} range.`, recipientIds: [owners.owner_id, owners.custodian_id].filter(Boolean), dedupeBase: `sensor:${a.id}:${new Date().toISOString().slice(0, 13)}`, forceEmail: true });
    }
    return "ok";
  });
}
export async function listReadings(q: Queryable, assetId: string) {
  const latest = (await q.query<any>(`SELECT DISTINCT ON (metric) metric, value::float8 AS value, unit, at, source FROM asset_readings WHERE asset_id=$1 ORDER BY metric, at DESC`, [assetId])).rows;
  const recent = (await q.query<any>(`SELECT metric, value::float8 AS value, unit, at FROM asset_readings WHERE asset_id=$1 ORDER BY at DESC LIMIT 60`, [assetId])).rows;
  return { latest, recent };
}
export async function ingestHistory(q: Queryable, u: AuthUser) {
  return (await q.query<any>(`SELECT r.at, r.kind, r.received, r.created, r.updated, r.failed, k.name AS "key" FROM ingest_runs r LEFT JOIN api_keys k ON k.id=r.key_id WHERE k.scope_unit_id IS NULL OR k.scope_unit_id IN (SELECT id FROM org_units WHERE client_id IS NOT DISTINCT FROM $1::uuid) ORDER BY r.at DESC LIMIT 40`, [u.clientId ?? null])).rows;
}

// ---------------- people from a directory (HR, ERP, Active Directory, Entra ID, Okta) ----------------
const BLOCKED_ROLES = ["global_admin", "system_admin"];
export interface DirUser { externalId?: string; email: string; name: string; role?: string; unitCode?: string; active?: boolean }
const UserItem = z.object({ externalId: z.string().trim().max(120).optional(), email: z.string().trim().toLowerCase().email().max(200), name: z.string().trim().min(1).max(150), role: z.string().optional(), unitCode: z.string().max(20).optional(), active: z.boolean().default(true) });
export async function upsertDirectoryUser(q: Queryable, actor: AuthUser, ctx: Ctx, source: string, raw: unknown): Promise<{ id: string; created: boolean }> {
  const i = UserItem.parse(raw); const key = ctx.key; if (!key) throw bad("A directory key is required.");
  const role = i.role ?? key.defaultRole ?? "custodian";
  if (BLOCKED_ROLES.includes(role) || !(role in ROLE_LABELS)) throw bad(`Role "${role}" cannot be assigned from a directory.`);
  const scope = await descendants(q, [key.scopeUnitId]);
  let unit = key.scopeUnitId; if (i.unitCode) { const r = (await q.query<any>(`SELECT id FROM org_units WHERE upper(code)=upper($1) AND id = ANY($2::uuid[])`, [i.unitCode, scope])).rows[0]; if (!r) throw bad(`Unit code "${i.unitCode}" is outside this key's scope.`); unit = r.id; }
  const src = ns(actor, source); let row = i.externalId ? (await q.query<any>(`SELECT id, email FROM users WHERE external_source=$1 AND external_id=$2`, [src, i.externalId])).rows[0] : undefined;
  if (!row) row = (await q.query<any>(`SELECT id, email, external_source AS src FROM users WHERE email=$1`, [i.email])).rows[0];
  let created = false, id: string;
  if (row) {
    const mine = row.src === src || (await q.query<any>(`SELECT 1 FROM role_assignments ra WHERE ra.user_id=$1 AND ra.scope_unit_id = ANY($2::uuid[])`, [row.id, scope])).rows.length > 0 || !!(await q.query<any>(`SELECT 1 FROM users WHERE id=$1 AND external_source=$2`, [row.id, src])).rows.length;
    if (!mine) throw bad("That email already belongs to an account outside this organisation.");
    id = row.id; await q.query(`UPDATE users SET name=$2, status=$3, external_id=COALESCE($4,external_id), external_source=COALESCE(external_source,$5), token_version=token_version + CASE WHEN $3='deactivated' THEN 1 ELSE 0 END WHERE id=$1 AND status<>'suspended'`, [id, i.name, i.active ? "active" : "deactivated", i.externalId ?? null, src]);
  } else {
    created = true; id = (await q.query<any>(`INSERT INTO users (email,name,password_hash,must_change_password,status,external_id,external_source) VALUES ($1,$2,$3,true,$4,$5,$6) RETURNING id`, [i.email, i.name, await bcrypt.hash(crypto.randomBytes(24).toString("hex"), 8), i.active ? "active" : "deactivated", i.externalId ?? null, src])).rows[0].id;
  }
  if (i.active && !(await q.query<any>(`SELECT 1 FROM role_assignments WHERE user_id=$1 AND role=$2 AND scope_unit_id=$3`, [id, role, unit])).rows.length) await q.query(`INSERT INTO role_assignments (user_id, role, scope_unit_id) VALUES ($1,$2,$3)`, [id, role, unit]);
  await audit(q, actor, { objectType: "user", objectId: id, unitId: unit, action: created ? "user.provisioned" : i.active ? "user.synced" : "user.deprovisioned", after: { source, role, email: i.email } });
  return { id, created };
}
export async function ingestUsers(db: Db, u: AuthUser, ctx: Ctx, raw: unknown) {
  const b = Body(UserItem).parse(raw);
  return each(db, "users", ctx, b.items, async (q, x) => (await upsertDirectoryUser(q, u, ctx, b.source, x)).created ? "created" : "updated");
}
