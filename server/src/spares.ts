import { z } from "zod";
import type { Queryable } from "./db.js";
import { require_, scopeFor, type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, conflict, notFound } from "./errors.js";
import { enqueueEmail } from "./notify.js";
import { getAsset } from "./assets.js";
import { createAlert, usersWithRolesAt } from "./alerts.js";

const num = z.number().finite();
const NewPart = z.object({ sku: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9._-]+$/, "SKU: letters, digits, dot, dash"), name: z.string().trim().min(2).max(120), orgUnitId: z.string().uuid(),
  unit: z.string().trim().min(1).max(12).default("each"), reorderLevel: num.min(0).default(0), quantity: num.min(0).default(0), location: z.string().trim().max(80).optional() });
async function part(q: Queryable, id: string) { const p = (await q.query<any>(`SELECT * FROM spare_parts WHERE id=$1`, [id])).rows[0]; if (!p) throw notFound("Spare part not found"); return p; }

export async function listParts(q: Queryable, u: AuthUser, f: any) {
  const scope = [...(await scopeFor(q, u, "asset.view"))];
  return (await q.query<any>(
    `SELECT p.id, p.sku, p.name, p.unit, p.quantity::float8 AS quantity, p.reorder_level::float8 AS "reorderLevel", p.location, p.active, o.name AS "unitName", p.org_unit_id AS "orgUnitId",
            (p.quantity <= p.reorder_level AND p.reorder_level > 0) AS low, (SELECT count(*)::int FROM asset_spares s WHERE s.part_id=p.id) AS "assetCount"
     FROM spare_parts p JOIN org_units o ON o.id=p.org_unit_id WHERE p.org_unit_id = ANY($1::uuid[]) AND p.active
       AND ($2::text IS NULL OR p.sku ILIKE '%'||$2||'%' OR p.name ILIKE '%'||$2||'%') AND (NOT $3::boolean OR (p.quantity <= p.reorder_level AND p.reorder_level > 0)) ORDER BY low DESC, p.name LIMIT 500`,
    [scope, f.q ? String(f.q) : null, f.low === "true"])).rows;
}
export async function createPart(q: Queryable, u: AuthUser, raw: unknown) {
  const i = NewPart.parse(raw); await require_(q, u, "maintenance.manage", i.orgUnitId, "You cannot manage spares in this unit.");
  if ((await q.query<any>(`SELECT 1 FROM spare_parts WHERE org_unit_id=$1 AND upper(sku)=upper($2)`, [i.orgUnitId, i.sku])).rows.length) throw conflict(`SKU ${i.sku} already exists in this unit.`);
  const r = (await q.query<any>(`INSERT INTO spare_parts (sku,name,org_unit_id,quantity,unit,reorder_level,location,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [i.sku, i.name, i.orgUnitId, i.quantity, i.unit, i.reorderLevel, i.location ?? null, u.id])).rows[0];
  if (i.quantity > 0) await q.query(`INSERT INTO spare_movements (part_id,kind,quantity,balance,reason,created_by) VALUES ($1,'receive',$2,$2,'Opening balance',$3)`, [r.id, i.quantity, u.id]);
  await audit(q, u, { objectType: "spare_part", objectId: r.id, unitId: i.orgUnitId, action: "spare.created", after: i });
  await flagLow(q, u, await part(q, r.id)); return { id: r.id };
}
export async function updatePart(q: Queryable, u: AuthUser, id: string, raw: unknown) {
  const i = z.object({ name: z.string().trim().min(2).max(120).optional(), reorderLevel: num.min(0).optional(), location: z.string().trim().max(80).nullable().optional(), active: z.boolean().optional() }).parse(raw);
  const p = await part(q, id); await require_(q, u, "maintenance.manage", p.org_unit_id);
  await q.query(`UPDATE spare_parts SET name=COALESCE($2,name), reorder_level=COALESCE($3,reorder_level), location=CASE WHEN $4::boolean THEN $5 ELSE location END, active=COALESCE($6,active) WHERE id=$1`, [id, i.name ?? null, i.reorderLevel ?? null, i.location !== undefined, i.location ?? null, i.active ?? null]);
  await audit(q, u, { objectType: "spare_part", objectId: id, unitId: p.org_unit_id, action: "spare.updated", before: { name: p.name, reorderLevel: Number(p.reorder_level) }, after: i });
  await flagLow(q, u, await part(q, id)); return { ok: true };
}
/** One email when stock first falls to the reorder level; the flag clears when stock is replenished above it. */
async function flagLow(q: Queryable, u: AuthUser | null, p: any) {
  const low = Number(p.reorder_level) > 0 && Number(p.quantity) <= Number(p.reorder_level);
  if (low && !p.low_since) {
    await q.query(`UPDATE spare_parts SET low_since=now() WHERE id=$1`, [p.id]);
    for (const m of await usersWithRolesAt(q, ["dept_admin", "custodian"], p.org_unit_id)) await enqueueEmail(q, m.email, `[CATS] Low stock: ${p.name} (${p.sku})`, `${p.name} (${p.sku}) is down to ${Number(p.quantity)} ${p.unit}; the reorder level is ${Number(p.reorder_level)}.`, m.id);
    if (u) await audit(q, u, { objectType: "spare_part", objectId: p.id, unitId: p.org_unit_id, action: "spare.low_stock", after: { quantity: Number(p.quantity) } });
  } else if (!low && p.low_since) await q.query(`UPDATE spare_parts SET low_since=NULL WHERE id=$1`, [p.id]);
}
const Move = z.object({ kind: z.enum(["receive", "issue", "adjust"]), quantity: num.refine((n) => n !== 0, "Quantity cannot be zero"), reason: z.string().trim().max(200).optional(), assetId: z.string().uuid().optional(), workOrderId: z.string().uuid().optional() });
export async function moveStock(q: Queryable, u: AuthUser, id: string, raw: unknown) {
  const i = Move.parse(raw); const p = await part(q, id);
  await require_(q, u, i.kind === "issue" ? "work.record" : "maintenance.manage", p.org_unit_id, i.kind === "issue" ? "You cannot issue spares in this unit." : "You cannot change stock in this unit.");
  if (i.kind !== "adjust" && i.quantity < 0) throw bad("Enter a positive quantity; the type decides the direction.");
  if (i.kind === "adjust" && !i.reason) throw bad("A reason is required for a stock adjustment.");
  if (i.kind === "issue" && !i.assetId && !i.workOrderId) throw bad("Say which asset or work order the part was used on.");
  if (i.assetId) await getAsset(q, u, i.assetId);
  if (i.workOrderId) { const w = (await q.query<any>(`SELECT asset_id FROM work_orders WHERE id=$1`, [i.workOrderId])).rows[0]; if (!w) throw notFound("Work order not found"); if (!i.assetId) await getAsset(q, u, w.asset_id); i.assetId ??= w.asset_id; }
  const delta = i.kind === "issue" ? -i.quantity : i.quantity;
  const r = await q.query<any>(`UPDATE spare_parts SET quantity = quantity + $2 WHERE id=$1 AND quantity + $2 >= 0 RETURNING quantity::float8 AS quantity`, [id, delta]);
  if (!r.rows.length) throw conflict(`Only ${Number(p.quantity)} ${p.unit} in stock; cannot issue ${i.quantity}.`);
  await q.query(`INSERT INTO spare_movements (part_id,kind,quantity,balance,reason,asset_id,work_order_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, i.kind, delta, r.rows[0].quantity, i.reason ?? null, i.assetId ?? null, i.workOrderId ?? null, u.id]);
  await audit(q, u, { objectType: "spare_part", objectId: id, unitId: p.org_unit_id, action: `spare.${i.kind}`, reason: i.reason, after: { delta, balance: r.rows[0].quantity, assetId: i.assetId } });
  await flagLow(q, u, await part(q, id)); return { balance: r.rows[0].quantity };
}
export async function movements(q: Queryable, u: AuthUser, id: string) {
  const p = await part(q, id); await require_(q, u, "asset.view", p.org_unit_id);
  return (await q.query<any>(`SELECT m.id, m.kind, m.quantity::float8 AS quantity, m.balance::float8 AS balance, m.reason, m.created_at AS at, us.name AS by, a.asset_no AS "assetNo" FROM spare_movements m JOIN users us ON us.id=m.created_by LEFT JOIN assets a ON a.id=m.asset_id WHERE m.part_id=$1 ORDER BY m.created_at DESC, m.id LIMIT 200`, [id])).rows;
}

// ---------- compatible parts per asset ----------
export async function assetSpares(q: Queryable, u: AuthUser, assetId: string) {
  await getAsset(q, u, assetId);
  return (await q.query<any>(`SELECT p.id, p.sku, p.name, p.unit, p.quantity::float8 AS quantity, s.qty_per::float8 AS "qtyPer", (p.quantity <= p.reorder_level AND p.reorder_level > 0) AS low, p.quantity < s.qty_per AS short FROM asset_spares s JOIN spare_parts p ON p.id=s.part_id WHERE s.asset_id=$1 AND p.active ORDER BY p.name`, [assetId])).rows;
}
export async function linkSpare(q: Queryable, u: AuthUser, assetId: string, raw: unknown) {
  const i = z.object({ partId: z.string().uuid(), qtyPer: num.min(0.01).max(10000).default(1), remove: z.boolean().optional() }).parse(raw);
  const a = await getAsset(q, u, assetId); await require_(q, u, "maintenance.manage", a.orgUnitId); await part(q, i.partId);
  if (i.remove) await q.query(`DELETE FROM asset_spares WHERE asset_id=$1 AND part_id=$2`, [assetId, i.partId]);
  else await q.query(`INSERT INTO asset_spares (asset_id,part_id,qty_per) VALUES ($1,$2,$3) ON CONFLICT (asset_id,part_id) DO UPDATE SET qty_per=EXCLUDED.qty_per`, [assetId, i.partId, i.qtyPer]);
  await audit(q, u, { objectType: "asset", objectId: assetId, unitId: a.orgUnitId, action: i.remove ? "asset.spare_unlinked" : "asset.spare_linked", after: i }); return { ok: true };
}

// ---------- warranty ----------
export async function setWarranty(q: Queryable, u: AuthUser, assetId: string, raw: unknown) {
  const i = z.object({ warrantyEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(), provider: z.string().trim().max(120).nullable().optional(), reference: z.string().trim().max(80).nullable().optional() }).parse(raw);
  const a = await getAsset(q, u, assetId); await require_(q, u, "asset.edit", a.orgUnitId);
  await q.query(`UPDATE assets SET warranty_end=$2, warranty_provider=$3, warranty_ref=$4 WHERE id=$1`, [assetId, i.warrantyEnd, i.warrantyEnd ? i.provider ?? null : null, i.warrantyEnd ? i.reference ?? null : null]);
  if (!i.warrantyEnd) await q.query(`UPDATE alerts SET state='resolved', resolved_at=now() WHERE asset_id=$1 AND kind='warranty' AND state<>'resolved'`, [assetId]);
  await audit(q, u, { objectType: "asset", objectId: assetId, unitId: a.orgUnitId, action: "asset.warranty_changed", before: { warrantyEnd: a.warrantyEnd }, after: i }); return { ok: true };
}
const WARRANTY_DAYS = [60, 30, 7, 0];
/** Warns owners and custodians as a warranty runs out, so claims can still be made. */
export async function runWarrantyScan(q: Queryable, today: string) {
  let n = 0;
  const rows = (await q.query<any>(`SELECT id, asset_no, name, org_unit_id, owner_id, custodian_id, to_char(warranty_end,'YYYY-MM-DD') AS w, (warranty_end - $1::date) AS days FROM assets WHERE warranty_end IS NOT NULL AND lifecycle IN ('active','suspended','transferred') AND warranty_end >= $1::date`, [today])).rows;
  for (const a of rows) {
    const t = WARRANTY_DAYS.find((x) => Number(a.days) <= x); if (t === undefined) continue;
    let rec = [a.owner_id, a.custodian_id].filter(Boolean) as string[]; if (!rec.length) rec = (await usersWithRolesAt(q, ["dept_admin"], a.org_unit_id)).map((x) => x.id);
    n += await createAlert(q, { assetId: a.id, kind: "warranty", severity: t <= 7 ? "high" : "medium", message: `${a.asset_no} ${a.name}: warranty ends ${a.w}${Number(a.days) === 0 ? " (today)" : ` (${a.days} days)`}. Raise any claim now.`, recipientIds: rec, dedupeBase: `warranty:${a.id}:${a.w}:${t}`, dueDate: a.w });
  }
  return n;
}
