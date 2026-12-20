import { z } from "zod";
import type { Queryable } from "./db.js";
import { scopeFor, require_, type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, forbidden, notFound } from "./errors.js";
import { getAsset, updateAsset } from "./assets.js";
import { requestTransfer } from "./transfers.js";

const MAX = 100;
const Ids = z.array(z.string().uuid()).min(1, "Select at least one asset.").max(MAX, `Select at most ${MAX} assets at a time.`);
export interface RowResult { id: string; assetNo?: string; ok: boolean; error?: string }
export class Stop extends Error { constructor(public results: RowResult[]) { super("stop"); } }

/** Runs `fn` per asset in its own savepoint. atomic = any failure undoes everything; otherwise good rows are kept and bad rows are reported. */
async function each(q: Queryable, ids: string[], atomic: boolean, fn: (id: string) => Promise<void>) {
  const results: RowResult[] = [];
  for (const id of [...new Set(ids)]) {
    await q.query(`SAVEPOINT bulk_row`);
    try { await fn(id); await q.query(`RELEASE SAVEPOINT bulk_row`); results.push({ id, ok: true }); }
    catch (e: any) { await q.query(`ROLLBACK TO SAVEPOINT bulk_row`); results.push({ id, ok: false, error: e?.issues ? e.issues.map((i: any) => i.message).join("; ") : e.message }); }
  }
  const nos = (await q.query<any>(`SELECT id, asset_no FROM assets WHERE id = ANY($1::uuid[])`, [ids])).rows; for (const r of results) r.assetNo = nos.find((n) => n.id === r.id)?.asset_no;
  if (atomic && results.some((r) => !r.ok)) throw new Stop(results);
  return results;
}
export const summarise = (results: RowResult[], atomic: boolean) => ({ total: results.length, succeeded: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, atomic, results });

export async function bulkTransfer(q: Queryable, u: AuthUser, raw: unknown) {
  const i = z.object({ assetIds: Ids, toUnitId: z.string().uuid(), toCustodianId: z.string().uuid().nullable().optional(), toLocation: z.string().max(200).nullable().optional(), reason: z.string().trim().min(3), atomic: z.boolean().default(false) }).parse(raw);
  { const r = await each(q, i.assetIds, i.atomic, async (id) => { await requestTransfer(q, u, id, { toUnitId: i.toUnitId, toCustodianId: i.toCustodianId, toLocation: i.toLocation, reason: i.reason }); }); await audit(q, u, { objectType: "bulk", action: "bulk.transfer_requested", reason: i.reason, after: { toUnitId: i.toUnitId, ok: r.filter((x) => x.ok).length } }); return summarise(r, i.atomic); }
}

const Changes = z.object({ risk: z.enum(["low", "medium", "high", "critical"]).optional(), location: z.string().max(200).nullable().optional(), condition: z.enum(["unknown", "operational", "restricted", "under_maintenance", "out_of_service", "damaged"]).optional(), custodianId: z.string().uuid().nullable().optional(), ownerId: z.string().uuid().nullable().optional() }).strict();
export async function bulkEdit(q: Queryable, u: AuthUser, raw: unknown) {
  const i = z.object({ assetIds: Ids, changes: Changes, reason: z.string().trim().min(3, "Give a reason for the change."), atomic: z.boolean().default(false) }).parse(raw);
  if (!Object.keys(i.changes).length) throw bad("Choose at least one field to change.");
  { const r = await each(q, i.assetIds, i.atomic, async (id) => { await updateAsset(q, u, id, { ...i.changes, reason: i.reason }, undefined, "bulk"); }); await audit(q, u, { objectType: "bulk", action: "bulk.edit", reason: i.reason, after: { fields: Object.keys(i.changes), ok: r.filter((x) => x.ok).length } }); return summarise(r, i.atomic); }
}

// ---- decommission record (what happened to the asset after retirement) ----
const METHODS = ["scrapped", "sold", "returned_to_vendor", "donated", "recycled", "other"];
export async function recordDecommission(q: Queryable, u: AuthUser, assetId: string, raw: unknown) {
  const i = z.object({ method: z.enum(METHODS as [string, ...string[]]), decommissionedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reference: z.string().max(100).nullable().optional(), residualValue: z.string().max(60).nullable().optional(), notes: z.string().max(1000).nullable().optional() }).parse(raw);
  const a = await getAsset(q, u, assetId); await require_(q, u, "asset.transition", a.orgUnitId);
  if (!["retired", "archived"].includes(a.lifecycle)) throw bad("Record the decommission after the asset has been retired.");
  if ((await q.query(`SELECT 1 FROM decommission_records WHERE asset_id=$1`, [assetId])).rows.length) throw bad("A decommission record already exists for this asset.");
  const r = (await q.query<any>(`INSERT INTO decommission_records (asset_id,method,decommissioned_on,reference,residual_value,notes,recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [assetId, i.method, i.decommissionedOn, i.reference ?? null, i.residualValue ?? null, i.notes ?? null, u.id])).rows[0];
  await audit(q, u, { objectType: "asset", objectId: assetId, unitId: a.orgUnitId, action: "asset.decommission_recorded", after: i }); return r;
}
export async function getDecommission(q: Queryable, u: AuthUser, assetId: string) {
  await getAsset(q, u, assetId);
  return (await q.query(`SELECT r.id, r.method, to_char(r.decommissioned_on,'YYYY-MM-DD') AS "decommissionedOn", r.reference, r.residual_value AS "residualValue", r.notes, us.name AS "recordedBy" FROM decommission_records r JOIN users us ON us.id=r.recorded_by WHERE r.asset_id=$1`, [assetId])).rows[0] ?? null;
}
export const DECOMMISSION_METHODS = METHODS; void scopeFor; void forbidden; void notFound;
