import { z } from "zod";
import type { Queryable } from "./db.js";
import { can, require_, scopeFor, type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, conflict, forbidden, notFound } from "./errors.js";
import { getAsset, getAssetRow } from "./assets.js";
import { recomputeCompliance } from "./compliance.js";

const Req = z.object({ toUnitId: z.string().uuid(), toCustodianId: z.string().uuid().optional().nullable(), toLocation: z.string().max(200).optional().nullable(), reason: z.string().min(3) });

export async function requestTransfer(q: Queryable, u: AuthUser, assetId: string, raw: unknown) {
  const i = Req.parse(raw);
  const a = await getAsset(q, u, assetId);
  await require_(q, u, "transfer.initiate", a.orgUnitId);
  if (a.lifecycle !== "active") throw conflict("Only active assets can be transferred.");
  if (i.toUnitId === a.orgUnitId) throw bad("Destination must differ from the current unit.");
  const dest = (await q.query<any>(`SELECT id FROM org_units WHERE id=$1 AND status='active'`, [i.toUnitId])).rows[0];
  if (!dest) throw bad("Unknown destination unit");
  const open = (await q.query<any>(`SELECT 1 FROM transfers WHERE asset_id=$1 AND state IN ('requested','approved','dispatched')`, [assetId])).rows;
  if (open.length) throw conflict("An open transfer already exists for this asset.");
  const t = (await q.query<any>(
    `INSERT INTO transfers (asset_id, from_unit_id, to_unit_id, to_custodian_id, to_location, reason, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [assetId, a.orgUnitId, i.toUnitId, i.toCustodianId ?? null, i.toLocation ?? null, i.reason, u.id])).rows[0];
  await audit(q, u, { objectType: "asset", objectId: assetId, unitId: a.orgUnitId, action: "transfer.requested", reason: i.reason, after: { toUnitId: i.toUnitId } });
  return getTransfer(q, u, t.id);
}

async function row(q: Queryable, id: string) {
  const t = (await q.query<any>(
    `SELECT t.id, t.asset_id AS "assetId", t.from_unit_id AS "fromUnitId", t.to_unit_id AS "toUnitId", t.to_custodian_id AS "toCustodianId", t.to_location AS "toLocation",
            t.reason, t.state, t.requested_by AS "requestedBy", t.approved_by AS "approvedBy", t.decision_comment AS "decisionComment", t.created_at AS "createdAt",
            a.asset_no AS "assetNo", a.name AS "assetName", fu.name AS "fromUnit", tu.name AS "toUnit"
     FROM transfers t JOIN assets a ON a.id=t.asset_id JOIN org_units fu ON fu.id=t.from_unit_id JOIN org_units tu ON tu.id=t.to_unit_id WHERE t.id=$1`, [id])).rows[0];
  if (!t) throw notFound("Transfer not found");
  return t;
}
export async function getTransfer(q: Queryable, u: AuthUser, id: string) {
  const t = await row(q, id);
  if (!(await can(q, u, "asset.view", t.fromUnitId)) && !(await can(q, u, "asset.view", t.toUnitId))) throw notFound("Transfer not found");
  return t;
}
export async function listTransfers(q: Queryable, u: AuthUser, assetId?: string) {
  const scope = [...(await scopeFor(q, u, "asset.view"))];
  const r = await q.query<any>(`SELECT id FROM transfers WHERE (from_unit_id = ANY($1::uuid[]) OR to_unit_id = ANY($1::uuid[])) AND ($2::uuid IS NULL OR asset_id=$2::uuid) ORDER BY created_at DESC LIMIT 200`, [scope, assetId ?? null]);
  return Promise.all(r.rows.map((x: any) => row(q, x.id)));
}

export async function decideTransfer(q: Queryable, u: AuthUser, id: string, decision: "approve" | "reject", comment?: string) {
  const t = await row(q, id);
  await require_(q, u, "transfer.approve", t.fromUnitId);
  if (t.state !== "requested") throw conflict("This transfer has already been decided.");
  if (t.requestedBy === u.id) throw forbidden("You cannot approve your own transfer request (maker-checker).");
  if (decision === "reject" && !comment) throw bad("A comment is required to reject.");
  await q.query(`UPDATE transfers SET state=$2, approved_by=$3, decision_comment=$4, updated_at=now() WHERE id=$1`, [id, decision === "approve" ? "approved" : "rejected", u.id, comment ?? null]);
  await audit(q, u, { objectType: "asset", objectId: t.assetId, unitId: t.fromUnitId, action: `transfer.${decision}d`, reason: comment });
  return row(q, id);
}

export async function dispatchTransfer(q: Queryable, u: AuthUser, id: string) {
  const t = await row(q, id);
  await require_(q, u, "transfer.initiate", t.fromUnitId);
  if (t.state !== "approved") throw conflict("Only approved transfers can be dispatched.");
  await q.query(`UPDATE transfers SET state='dispatched', dispatched_by=$2, updated_at=now() WHERE id=$1`, [id, u.id]);
  await q.query(`UPDATE assets SET lifecycle='transferred', version=version+1, updated_at=now() WHERE id=$1`, [t.assetId]);
  await audit(q, u, { objectType: "asset", objectId: t.assetId, unitId: t.fromUnitId, action: "transfer.dispatched", before: { lifecycle: "active" }, after: { lifecycle: "transferred" } });
  return row(q, id);
}

export async function receiveTransfer(q: Queryable, u: AuthUser, id: string, condition = "operational", notes?: string) {
  const t = await row(q, id);
  await require_(q, u, "transfer.receive", t.toUnitId, "Only a user in the receiving unit can confirm receipt.");
  if (t.state !== "dispatched") throw conflict("Only dispatched transfers can be received.");
  const dest = (await q.query<any>(`SELECT id, country_id FROM org_units WHERE id=$1`, [t.toUnitId])).rows[0];
  const before = await getAssetRow(q, t.assetId);
  const newCustodian = t.toCustodianId ?? u.id;
  await q.query(`UPDATE custody_records SET effective_to=now() WHERE asset_id=$1 AND effective_to IS NULL`, [t.assetId]);
  await q.query(`INSERT INTO custody_records (asset_id, owner_id, custodian_id, location, org_unit_id, reason) VALUES ($1,$2,$3,$4,$5,$6)`,
    [t.assetId, before.ownerId, newCustodian, t.toLocation ?? before.location, t.toUnitId, `Transfer received: ${t.reason}`]);
  await q.query(`UPDATE assets SET org_unit_id=$2, country_id=COALESCE($3, country_id), custodian_id=$4, location=COALESCE($5, location), condition=$6, lifecycle='active', version=version+1, updated_at=now() WHERE id=$1`,
    [t.assetId, t.toUnitId, dest.country_id, newCustodian, t.toLocation ?? null, condition]);
  await q.query(`UPDATE transfers SET state='received', received_by=$2, condition_on_receipt=$3, updated_at=now() WHERE id=$1`, [id, u.id, condition]);
  await recomputeCompliance(q, t.assetId);
  await audit(q, u, { objectType: "asset", objectId: t.assetId, unitId: t.toUnitId, action: "transfer.received", reason: notes, before: { orgUnitId: before.orgUnitId, custodianId: before.custodianId }, after: { orgUnitId: t.toUnitId, custodianId: newCustodian } });
  return row(q, id);
}

export async function custodyHistory(q: Queryable, u: AuthUser, assetId: string) {
  await getAsset(q, u, assetId);
  return (await q.query<any>(
    `SELECT c.id, c.effective_from AS "from", c.effective_to AS "to", c.location, c.reason, ou.name AS "orgUnitName", ow.name AS "ownerName", cu.name AS "custodianName"
     FROM custody_records c JOIN org_units ou ON ou.id=c.org_unit_id LEFT JOIN users ow ON ow.id=c.owner_id LEFT JOIN users cu ON cu.id=c.custodian_id
     WHERE c.asset_id=$1 ORDER BY c.effective_from DESC`, [assetId])).rows;
}
