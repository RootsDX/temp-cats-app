import { z } from "zod";
import type { Queryable } from "./db.js";
import { descendants, require_, scopeFor, type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, notFound } from "./errors.js";
import { TAGS, tagsOf } from "./chemicals.js";
import { balances, convert, convertible, normalizeUnit } from "./units.js";
import { createAlert, usersWithRolesAt } from "./alerts.js";

// CHM-005: how much of each hazard class a site may hold.
export const hazardTags = () => TAGS.map(([t]) => t);
const Limit = z.object({ orgUnitId: z.string().uuid(), hazardTag: z.string().refine((t) => hazardTags().includes(t), "Unknown hazard class"), maxQuantity: z.number().positive().max(1e9), unit: z.string().trim().min(1).max(12),
  enforce: z.boolean().default(false), note: z.string().trim().max(200).optional() });
const NEAR = 0.9;

async function ancestorsOf(q: Queryable, unitId: string): Promise<string[]> {
  return (await q.query<any>(`WITH RECURSIVE t AS (SELECT id, parent_id FROM org_units WHERE id=$1 UNION SELECT o.id, o.parent_id FROM org_units o JOIN t ON o.id=t.parent_id) SELECT id FROM t`, [unitId])).rows.map((r) => r.id);
}
/** Current load against one limit, counted across the unit and everything beneath it. */
async function loadOf(q: Queryable, l: any) {
  const units = await descendants(q, [l.org_unit_id]);
  const assets = (await q.query<any>(`SELECT id, asset_no, name, attrs FROM assets WHERE category='chemical' AND org_unit_id = ANY($1::uuid[]) AND lifecycle IN ('active','approved','pending_review','suspended')`, [units])).rows.filter((a) => tagsOf(a.attrs?.hazardClass).includes(l.hazard_tag));
  const bal = await balances(q, assets.map((a) => a.id)); let used = 0, skipped = 0; let top: any = null, topQ = -1;
  for (const a of assets) { const b = bal.get(a.id) ?? 0; if (b <= 0) continue; const unit = a.attrs?.unit; if (!unit || !convertible(unit, l.unit)) { skipped++; continue; } const c = convert(b, unit, l.unit); used += c; if (c > topQ) { topQ = c; top = a; } }
  used = Math.round(used * 1e6) / 1e6; const max = Number(l.max_quantity);
  return { used, max, pct: Math.round((used / max) * 1000) / 10, state: used > max ? "over" : used >= max * NEAR ? "near" : "ok", skipped, anchor: top };
}
export async function listLimits(q: Queryable, u: AuthUser) {
  const scope = [...(await scopeFor(q, u, "asset.view"))];
  const rows = (await q.query<any>(`SELECT s.*, o.name AS unit_name FROM storage_limits s JOIN org_units o ON o.id=s.org_unit_id WHERE s.org_unit_id = ANY($1::uuid[]) ORDER BY o.name, s.hazard_tag`, [scope])).rows;
  const out = []; for (const l of rows) { const x = await loadOf(q, l); out.push({ id: l.id, orgUnitId: l.org_unit_id, unitName: l.unit_name, hazardTag: l.hazard_tag, maxQuantity: Number(l.max_quantity), unit: l.unit, enforce: l.enforce, note: l.note, used: x.used, pct: x.pct, state: x.state, skipped: x.skipped }); }
  return out;
}
export async function saveLimit(q: Queryable, u: AuthUser, raw: unknown) {
  const i = Limit.parse(raw); await require_(q, u, "config.manage", i.orgUnitId);
  const unit = normalizeUnit(i.unit);
  const r = (await q.query<any>(`INSERT INTO storage_limits (org_unit_id,hazard_tag,max_quantity,unit,enforce,note,updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT (org_unit_id,hazard_tag) DO UPDATE SET max_quantity=EXCLUDED.max_quantity, unit=EXCLUDED.unit, enforce=EXCLUDED.enforce, note=EXCLUDED.note, updated_by=EXCLUDED.updated_by, updated_at=now() RETURNING id`,
    [i.orgUnitId, i.hazardTag, i.maxQuantity, unit, i.enforce, i.note ?? null, u.id])).rows[0];
  await audit(q, u, { objectType: "config", objectId: r.id, unitId: i.orgUnitId, action: "storage_limit.saved", after: { ...i, unit } });
  await checkStorageLimits(q); return { id: r.id };
}
export async function deleteLimit(q: Queryable, u: AuthUser, id: string) {
  const l = (await q.query<any>(`SELECT * FROM storage_limits WHERE id=$1`, [id])).rows[0]; if (!l) throw notFound("Limit not found");
  await require_(q, u, "config.manage", l.org_unit_id);
  await q.query(`DELETE FROM storage_limits WHERE id=$1`, [id]); await q.query(`UPDATE alerts SET state='resolved', resolved_at=now() WHERE kind='storage_limit' AND dedupe_key LIKE $1 AND state<>'resolved'`, [`storlimit:${id}:%`]);
  await audit(q, u, { objectType: "config", objectId: id, unitId: l.org_unit_id, action: "storage_limit.removed", before: { hazardTag: l.hazard_tag, max: Number(l.max_quantity) } }); return { ok: true };
}
/** Before a receipt is booked: refuse it if it would breach a limit that is set to be enforced. */
export async function assertReceiptWithinLimits(q: Queryable, asset: { id: string; orgUnitId: string; attrs: any }, addedInAssetUnit: number) {
  if (addedInAssetUnit <= 0) return; const tags = tagsOf(asset.attrs?.hazardClass); if (!tags.length || !asset.attrs?.unit) return;
  const up = await ancestorsOf(q, asset.orgUnitId);
  const limits = (await q.query<any>(`SELECT s.*, o.name AS unit_name FROM storage_limits s JOIN org_units o ON o.id=s.org_unit_id WHERE s.enforce AND s.org_unit_id = ANY($1::uuid[]) AND s.hazard_tag = ANY($2::text[])`, [up, tags])).rows;
  for (const l of limits) {
    if (!convertible(asset.attrs.unit, l.unit)) continue; const x = await loadOf(q, l); const after = x.used + convert(addedInAssetUnit, asset.attrs.unit, l.unit);
    if (after > x.max) throw bad(`This receipt would take ${l.hazard_tag.replace("_", "-")} storage at ${l.unit_name} to ${Math.round(after * 100) / 100} ${l.unit}, over the limit of ${x.max} ${l.unit} (currently ${x.used}).`, { limitId: l.id });
  }
}
/** Daily and after each stock change: alert when a site is at 90% of a limit or over it, and clear when it recovers. */
export async function checkStorageLimits(q: Queryable) {
  let n = 0; const month = new Date().toISOString().slice(0, 7);
  for (const l of (await q.query<any>(`SELECT s.*, o.name AS unit_name FROM storage_limits s JOIN org_units o ON o.id=s.org_unit_id`)).rows) {
    const x = await loadOf(q, l);
    if (x.state === "ok" || !x.anchor) { await q.query(`UPDATE alerts SET state='resolved', resolved_at=now() WHERE kind='storage_limit' AND dedupe_key LIKE $1 AND state<>'resolved'`, [`storlimit:${l.id}:%`]); continue; }
    const a = (await q.query<any>(`SELECT org_unit_id FROM assets WHERE id=$1`, [x.anchor.id])).rows[0];
    const rec = (await usersWithRolesAt(q, ["compliance", "dept_admin"], a.org_unit_id)).map((r) => r.id);
    n += await createAlert(q, { assetId: x.anchor.id, kind: "storage_limit", severity: x.state === "over" ? "high" : "medium",
      message: `${l.unit_name}: ${l.hazard_tag.replace("_", "-")} storage is ${x.state === "over" ? "OVER" : "at"} ${x.pct}% of its limit (${x.used} of ${x.max} ${l.unit})`, recipientIds: rec, dedupeBase: `storlimit:${l.id}:${x.state}:${month}` });
  }
  return n;
}
