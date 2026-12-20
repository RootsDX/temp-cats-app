import { balances, balanceOf } from "./units.js";
import { checkStorageLimits } from "./storagelimits.js";
import { z } from "zod";
import type { Queryable } from "./db.js";
import { require_, scopeFor, type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, conflict, forbidden, notFound } from "./errors.js";
import { getAsset, requestApproval } from "./assets.js";
import { createAlert, resolveAlerts, usersWithRolesAt } from "./alerts.js";
import { recomputeCompliance } from "./compliance.js";

/** Starter segregation matrix keyed on hazard-class wording. HSE must confirm against the site's own chemical-compatibility policy. */
export const TAGS: [string, RegExp][] = [["explosive", /explosiv/i], ["oxidiser", /oxidi[sz]/i], ["flammable", /flammab/i], ["water_reactive", /water.?reactive|reacts with water/i], ["acid", /\bacid/i], ["base", /\b(base|alkali|caustic)/i], ["toxic", /toxic|poison/i], ["gas", /compressed|gas/i]];
export const INCOMPATIBLE: [string, string][] = [["flammable", "oxidiser"], ["acid", "base"], ["flammable", "acid"], ["oxidiser", "acid"], ["water_reactive", "acid"], ["water_reactive", "base"]];
export const tagsOf = (h?: string) => TAGS.filter(([, re]) => re.test(h ?? "")).map(([t]) => t);
export function conflictBetween(a: string[], b: string[]): string | null {
  if (a.includes("explosive") && b.some((t) => t !== "explosive") || b.includes("explosive") && a.some((t) => t !== "explosive")) return "Explosives must be stored apart from other hazard classes.";
  for (const [x, y] of INCOMPATIBLE) if ((a.includes(x) && b.includes(y)) || (a.includes(y) && b.includes(x))) return `${x.replace("_", "-")} and ${y.replace("_", "-")} materials must not share a storage location.`;
  return null;
}


export async function stockOverview(q: Queryable, u: AuthUser) {
  const scope = [...(await scopeFor(q, u, "asset.view"))];
  const rows = (await q.query<any>(`SELECT a.id, a.asset_no AS "assetNo", a.name, ou.name AS "unit", a.location, a.lifecycle, to_char(a.expiry_date,'YYYY-MM-DD') AS "expiryDate", a.attrs, a.cost::float8 AS "unitCost",
      0::float AS balance
    FROM assets a JOIN org_units ou ON ou.id=a.org_unit_id WHERE a.category='chemical' AND a.org_unit_id = ANY($1::uuid[]) AND a.lifecycle NOT IN ('retired','archived') ORDER BY a.name`, [scope])).rows;
  const bal = await balances(q, rows.map((r: any) => r.id)); for (const r of rows) r.balance = bal.get(r.id) ?? 0;
  return rows.map((r: any) => { const lvl = Number(r.attrs?.reorderLevel); const hasLvl = Number.isFinite(lvl) && lvl > 0; const uc = r.unitCost ?? null; return { ...r, unitCost: uc, value: uc === null ? null : Math.round(r.balance * uc * 100) / 100, unitOfMeasure: r.attrs?.unit ?? "", hazardClass: r.attrs?.hazardClass ?? "", reorderLevel: hasLvl ? lvl : null, stock: r.balance <= 0 ? "empty" : hasLvl && r.balance <= lvl ? "low" : "ok" }; });
}
export async function storageConflicts(q: Queryable, u: AuthUser) {
  const rows = (await stockOverview(q, u)).filter((r: any) => r.location && ["active", "approved", "pending_review", "suspended"].includes(r.lifecycle) && r.balance > 0);
  const groups = new Map<string, any[]>(); for (const r of rows) { const k = `${r.unit}|${String(r.location).trim().toLowerCase()}`; (groups.get(k) ?? groups.set(k, []).get(k)!).push(r); }
  const out: any[] = [];
  for (const g of groups.values()) for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) { const why = conflictBetween(tagsOf(g[i].hazardClass), tagsOf(g[j].hazardClass)); if (why) out.push({ unit: g[i].unit, location: g[i].location, a: { id: g[i].id, assetNo: g[i].assetNo, name: g[i].name, hazardClass: g[i].hazardClass }, b: { id: g[j].id, assetNo: g[j].assetNo, name: g[j].name, hazardClass: g[j].hazardClass }, reason: why }); }
  return out;
}

/** Called after every ledger change and by the daily scan: alert once per reorder cycle (until the next receipt). */
export async function checkLowStock(q: Queryable, assetId: string) {
  const a = (await q.query<any>(`SELECT id, asset_no, name, org_unit_id, owner_id, custodian_id, attrs, lifecycle FROM assets WHERE id=$1 AND category='chemical'`, [assetId])).rows[0]; if (!a || !["active", "suspended"].includes(a.lifecycle)) return 0;
  const lvl = Number(a.attrs?.reorderLevel); if (!Number.isFinite(lvl) || lvl <= 0) return 0;
  const bal = await balanceOf(q, assetId);
  if (bal > lvl) { await resolveAlerts(q, assetId, ["low_stock"]); return 0; }
  const last = (await q.query<any>(`SELECT COALESCE(extract(epoch from max(at))::bigint,0)::text AS t FROM chemical_transactions WHERE asset_id=$1 AND type='receipt'`, [assetId])).rows[0].t;
  const rec = [a.owner_id, a.custodian_id, ...(await usersWithRolesAt(q, ["compliance"], a.org_unit_id)).map((x) => x.id)].filter(Boolean);
  return createAlert(q, { assetId, kind: "low_stock", severity: bal <= 0 ? "high" : "medium", message: `Restock needed: ${a.asset_no} ${a.name} ${bal <= 0 ? "is empty" : `has dropped to ${bal} ${a.attrs?.unit ?? ""}, at or below the restock level of ${lvl}`}.`, recipientIds: rec, dedupeBase: `lowstock:${assetId}:${last}`, forceEmail: true }); // a restock email goes out at once, even to people on a daily digest
}
export async function runChemicalScan(q: Queryable) {
  const out = { lowStock: 0, storage: 0, limits: await checkStorageLimits(q) };
  for (const r of (await q.query<any>(`SELECT id FROM assets WHERE category='chemical' AND lifecycle IN ('active','suspended')`)).rows) out.lowStock += await checkLowStock(q, r.id);
  const roots = (await q.query<any>(`SELECT id FROM org_units WHERE type='global' AND code<>'PLATFORM'`)).rows; // every client, each checked within its own tree
  const found: any[] = []; for (const r of roots) { const admin = { id: "", email: "system", name: "system", assignments: [{ role: "global_admin", scopeUnitId: r.id }] } as AuthUser; found.push(...(await storageConflicts(q, admin))); }
  for (const c of found) {
    const a = (await q.query<any>(`SELECT org_unit_id FROM assets WHERE id=$1`, [c.a.id])).rows[0];
    const rec = (await usersWithRolesAt(q, ["compliance", "dept_admin"], a.org_unit_id)).map((x) => x.id);
    out.storage += await createAlert(q, { assetId: c.a.id, kind: "storage_conflict", severity: "high", message: `Storage conflict at ${c.location}: ${c.a.name} (${c.a.hazardClass}) with ${c.b.name} (${c.b.hazardClass}). ${c.reason}`, recipientIds: rec, dedupeBase: `storage:${[c.a.id, c.b.id].sort().join(":")}:${String(c.location).toLowerCase()}` });
  }
  return out;
}

// ---------- disposal workflow (request → approve by a different person → complete with manifest) ----------
export const METHODS = ["licensed_contractor", "incineration", "neutralisation", "permanent_containment", "return_to_supplier", "other"];
export const KINDS = ["disposal", "discharge", "dispatch"] as const; export const MEDIA = ["air", "water", "land"];
// Disposal = final elimination, neutralisation or permanent containment of waste chemicals. Discharge = release into air, water or land.
// Dispatch = sending the chemical from one location to another. Retirement (chemRetire) = discontinuing a chemical that is already fully depleted.
const Req = z.object({ kind: z.enum(KINDS).default("disposal"), quantity: z.number().positive(), method: z.enum(METHODS as [string, ...string[]]).optional(), medium: z.enum(MEDIA as [string, ...string[]]).optional(),
  destination: z.string().trim().max(200).optional().nullable(), carrier: z.string().max(150).optional().nullable(), contractor: z.string().max(150).optional().nullable(), reason: z.string().trim().min(5).max(500) });
const openQty = async (q: Queryable, assetId: string) => Number((await q.query<any>(`SELECT COALESCE(sum(quantity),0)::float AS s FROM disposals WHERE asset_id=$1 AND state IN ('requested','approved')`, [assetId])).rows[0].s);
const VERB: Record<string, string> = { disposal: "disposal", discharge: "discharge", dispatch: "dispatch" };
export async function requestDisposal(q: Queryable, u: AuthUser, assetId: string, raw: unknown) {
  const i = Req.parse(raw); const a = await getAsset(q, u, assetId); await require_(q, u, "chem.record", a.orgUnitId);
  if (a.category !== "chemical") throw bad("This applies to chemical assets only."); if (["retired", "archived"].includes(a.lifecycle)) throw conflict("This asset is closed.");
  if (i.kind === "disposal") { if (!i.method) throw bad("Choose a disposal method."); if (i.method === "licensed_contractor" && !i.contractor) throw bad("Name the licensed contractor."); }
  if (i.kind === "discharge" && !i.medium) throw bad("Say where it is released: air, water or land.");
  if (i.kind === "dispatch" && !i.destination) throw bad("Say where it is being sent.");
  const bal = await balanceOf(q, assetId), pending = await openQty(q, assetId);
  if (i.quantity + pending > bal) throw bad(`Only ${bal - pending} ${a.attrs?.unit ?? ""} is available for ${VERB[i.kind]} (${bal} on hand, ${pending} already requested).`);
  const method = i.kind === "discharge" ? `release_to_${i.medium}` : i.kind === "dispatch" ? "dispatch" : i.method!;
  const r = (await q.query<any>(`INSERT INTO disposals (asset_id,quantity,unit,method,contractor,reason,requested_by,kind,medium,destination,carrier) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, [assetId, i.quantity, a.attrs?.unit ?? "L", method, i.contractor ?? null, i.reason, u.id, i.kind, i.medium ?? null, i.destination ?? null, i.carrier ?? null])).rows[0];
  await audit(q, u, { objectType: "asset", objectId: assetId, unitId: a.orgUnitId, action: `${i.kind}.requested`, reason: i.reason, after: i }); return r;
}
/** Discontinue a chemical. Only possible once the balance is zero and it left through a disposal, discharge or dispatch. Goes to the normal retirement approval. */
export async function chemRetire(q: Queryable, u: AuthUser, assetId: string, reason: string) {
  const a = await getAsset(q, u, assetId); await require_(q, u, "chem.record", a.orgUnitId);
  if (a.category !== "chemical") throw bad("This applies to chemical assets only.");
  const bal = await balanceOf(q, assetId); if (bal > 0) throw conflict(`${bal} ${a.attrs?.unit ?? ""} is still on hand. Dispose of, discharge or dispatch it first; a chemical can be retired only when nothing is left.`);
  if (await openQty(q, assetId)) throw conflict("A disposal, discharge or dispatch is still waiting. Complete or reject it first.");
  const done = (await q.query<any>(`SELECT 1 FROM disposals WHERE asset_id=$1 AND state='completed' LIMIT 1`, [assetId])).rows.length;
  if (!done) throw conflict("Retirement needs the stock to have left through a completed disposal, discharge or dispatch.");
  if (!reason || reason.trim().length < 5) throw bad("Give a reason (at least 5 characters).");
  return requestApproval(q, u, assetId, "retire", reason.trim());
}
async function loadDisposal(q: Queryable, id: string) { const d = (await q.query<any>(`SELECT * FROM disposals WHERE id=$1`, [id])).rows[0]; if (!d) throw notFound("Disposal request not found"); return d; }
export async function decideDisposal(q: Queryable, u: AuthUser, id: string, decision: "approve" | "reject", comment?: string) {
  const d = await loadDisposal(q, id); const a = await getAsset(q, u, d.asset_id); await require_(q, u, "asset.approve", a.orgUnitId);
  if (d.state !== "requested") throw conflict("Already decided."); if (d.requested_by === u.id) throw forbidden("You cannot approve your own disposal request (maker-checker)."); if (decision === "reject" && !comment) throw bad("A comment is required to reject.");
  await q.query(`UPDATE disposals SET state=$2, approved_by=$3, decision_comment=$4, updated_at=now() WHERE id=$1`, [id, decision === "approve" ? "approved" : "rejected", u.id, comment ?? null]);
  await audit(q, u, { objectType: "asset", objectId: a.id, unitId: a.orgUnitId, action: `${d.kind ?? "disposal"}.${decision}d`, reason: comment }); return { ok: true };
}
export async function completeDisposal(q: Queryable, u: AuthUser, id: string, manifestRef?: string) {
  const d = await loadDisposal(q, id); const a = await getAsset(q, u, d.asset_id); await require_(q, u, "chem.record", a.orgUnitId);
  if (d.state !== "approved") throw conflict("Only approved requests can be completed."); if (!manifestRef || manifestRef.trim().length < 3) throw bad(d.kind === "discharge" ? "Enter the discharge permit or monitoring record reference." : d.kind === "dispatch" ? "Enter the waybill or delivery note number." : "Enter the waste manifest or certificate reference.");
  const bal = await balanceOf(q, a.id); const qty = Number(d.quantity); if (qty > bal) throw conflict(`Balance is now ${bal}; reduce or re-request the disposal.`);
  await q.query(`INSERT INTO chemical_transactions (asset_id,type,quantity,unit,reason,user_id) VALUES ($1,$2,$3,$4,$5,$6)`, [a.id, d.kind === "dispatch" ? "transfer" : d.kind, -qty, d.unit, d.kind === "dispatch" ? `Dispatch to ${d.destination} ref ${manifestRef}` : d.kind === "discharge" ? `Discharge to ${d.medium} ref ${manifestRef}` : `Disposal (${d.method}) manifest ${manifestRef}`, u.id]);
  await q.query(`UPDATE assets SET attrs=jsonb_set(attrs,'{quantity}',to_jsonb($2::float)), version=version+1, updated_at=now() WHERE id=$1`, [a.id, bal - qty]);
  await q.query(`UPDATE disposals SET state='completed', completed_by=$2, manifest_ref=$3, updated_at=now() WHERE id=$1`, [id, u.id, manifestRef.trim()]);
  await checkLowStock(q, a.id); await recomputeCompliance(q, a.id);
  await audit(q, u, { objectType: "asset", objectId: a.id, unitId: a.orgUnitId, action: `${d.kind ?? "disposal"}.completed`, before: { quantity: bal }, after: { quantity: bal - qty, manifestRef } }); return { ok: true, balance: bal - qty };
}
export async function listDisposals(q: Queryable, u: AuthUser, assetId?: string) {
  const scope = [...(await scopeFor(q, u, "asset.view"))];
  return (await q.query<any>(`SELECT d.id, d.asset_id AS "assetId", a.asset_no AS "assetNo", a.name AS "assetName", d.quantity::float AS quantity, d.unit, d.method, d.kind, d.medium, d.destination, d.carrier, d.contractor, d.reason, d.state, d.manifest_ref AS "manifestRef", d.decision_comment AS "decisionComment", d.requested_by AS "requestedBy", rq.name AS "requestedByName", d.created_at AS "createdAt"
    FROM disposals d JOIN assets a ON a.id=d.asset_id JOIN users rq ON rq.id=d.requested_by WHERE a.org_unit_id = ANY($1::uuid[]) AND ($2::uuid IS NULL OR d.asset_id=$2::uuid) ORDER BY d.created_at DESC LIMIT 200`, [scope, assetId ?? null])).rows;
}
