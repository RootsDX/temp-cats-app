import { listAlertsPlus } from "./alerts2.js";
import { z } from "zod";
import type { Queryable } from "./db.js";
import { require_, scopeFor, type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, conflict, forbidden, notFound } from "./errors.js";
import { getAsset } from "./assets.js";
import { recomputeCompliance } from "./compliance.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Ev = z.object({ obligationId: z.string().uuid().optional().nullable(), type: z.string().min(2), reference: z.string().max(200).optional().nullable(),
  issueDate: date.optional().nullable(), expiryDate: date.optional().nullable(), fileId: z.string().uuid().optional().nullable(),
  classification: z.enum(["internal", "restricted"]).default("internal"), externalUrl: z.string().url().max(500).optional().nullable() });
/** Evidence can point to a document that stays in an approved repository. Set EVIDENCE_LINK_HOSTS (comma list) to limit which sites are accepted; links must always be https. */
export const checkExternalUrl = (url: string) => { const u = new URL(url); if (u.protocol !== "https:") throw bad("Links must start with https://"); const ok = (process.env.EVIDENCE_LINK_HOSTS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean); if (ok.length && !ok.some((h) => u.hostname.toLowerCase() === h || u.hostname.toLowerCase().endsWith("." + h))) throw bad(`Links are only accepted from: ${ok.join(", ")}.`); };

export async function listEvidence(q: Queryable, u: AuthUser, assetId: string) {
  await getAsset(q, u, assetId);
  const obligations = (await q.query<any>(`SELECT id, name, mandatory, drives_expiry AS "drivesExpiry", grace_days AS "graceDays" FROM obligations WHERE asset_id=$1 ORDER BY created_at`, [assetId])).rows;
  const evidence = (await q.query<any>(
    `SELECT e.id, e.obligation_id AS "obligationId", e.type, e.reference, to_char(e.issue_date,'YYYY-MM-DD') AS "issueDate", to_char(e.expiry_date,'YYYY-MM-DD') AS "expiryDate",
     e.version, e.file_name AS "fileName", e.file_ref AS "fileId", e.classification, e.external_url AS "externalUrl", e.verification_state AS "verificationState", e.reject_reason AS "rejectReason", e.superseded, e.created_at AS "createdAt", cu.name AS "uploadedBy", vu.name AS "verifiedBy"
     FROM evidence e LEFT JOIN users cu ON cu.id=e.created_by LEFT JOIN users vu ON vu.id=e.verified_by WHERE e.asset_id=$1 ORDER BY e.created_at DESC`, [assetId])).rows;
  const exceptions = (await q.query<any>(
    `SELECT x.id, x.severity, x.rationale, x.action_plan AS "actionPlan", to_char(x.due_date,'YYYY-MM-DD') AS "dueDate", x.status, o.name AS "ownerName"
     FROM compliance_exceptions x LEFT JOIN users o ON o.id=x.owner_id WHERE x.asset_id=$1 ORDER BY x.created_at DESC`, [assetId])).rows;
  const mayRead = (await scopeFor(q, u, "evidence.verify")).has((await getAsset(q, u, assetId)).orgUnitId);
  for (const r of evidence) if (r.classification === "restricted" && !mayRead) { r.restricted = true; r.fileId = null; r.externalUrl = null; }
  return { obligations, evidence, exceptions };
}

export async function addEvidence(q: Queryable, u: AuthUser, assetId: string, raw: unknown) {
  const i = Ev.parse(raw);
  const a = await getAsset(q, u, assetId);
  await require_(q, u, "evidence.upload", a.orgUnitId);
  let fname: string | null = null;
  if (i.fileId) { // the file was already validated (type, content, size) when uploaded; here we make sure it belongs to this asset
    const f = (await q.query<any>(`SELECT name FROM files WHERE id=$1 AND asset_id=$2 AND purpose='evidence'`, [i.fileId, assetId])).rows[0];
    if (!f) throw bad("The attached file was not found for this asset. Upload it again.");
    fname = f.name;
  }
  if (i.externalUrl) checkExternalUrl(i.externalUrl);
  if (i.issueDate && i.expiryDate && i.expiryDate < i.issueDate) throw bad("Expiry date cannot be before the issue date.");
  if (i.obligationId) {
    const o = (await q.query<any>(`SELECT 1 FROM obligations WHERE id=$1 AND asset_id=$2`, [i.obligationId, assetId])).rows;
    if (!o.length) throw bad("Obligation does not belong to this asset");
  }
  const ver = (await q.query<any>(`SELECT COALESCE(max(version),0)+1 AS v FROM evidence WHERE asset_id=$1 AND obligation_id IS NOT DISTINCT FROM $2::uuid`, [assetId, i.obligationId ?? null])).rows[0].v;
  const r = (await q.query<any>(
    `INSERT INTO evidence (asset_id, obligation_id, type, reference, issue_date, expiry_date, version, file_name, file_ref, created_by, classification, external_url) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [assetId, i.obligationId ?? null, i.type, i.reference ?? null, i.issueDate ?? null, i.expiryDate ?? null, ver, fname, i.fileId ?? null, u.id, i.classification, i.externalUrl ?? null])).rows[0];
  await recomputeCompliance(q, assetId);
  await audit(q, u, { objectType: "evidence", objectId: r.id, unitId: a.orgUnitId, action: "evidence.uploaded", after: { assetId, type: i.type, version: ver } });
  return { id: r.id, version: ver };
}

export async function verifyEvidence(q: Queryable, u: AuthUser, evidenceId: string, decision: "verify" | "reject", reason?: string) {
  const e = (await q.query<any>(`SELECT * FROM evidence WHERE id=$1`, [evidenceId])).rows[0];
  if (!e) throw notFound("Evidence not found");
  const a = await getAsset(q, u, e.asset_id);
  await require_(q, u, "evidence.verify", a.orgUnitId);
  if (e.verification_state !== "pending_verification") throw conflict("Evidence has already been reviewed.");
  if (e.created_by === u.id) throw forbidden("You cannot verify evidence you uploaded.");
  if (decision === "reject" && !reason) throw bad("A reason is required to reject evidence.");
  await q.query(`UPDATE evidence SET verification_state=$2, verified_by=$3, verified_at=now(), reject_reason=$4 WHERE id=$1`, [evidenceId, decision === "verify" ? "verified" : "rejected", u.id, reason ?? null]);
  if (decision === "verify") {
    // Supersede earlier versions for the same obligation; history is preserved.
    await q.query(`UPDATE evidence SET superseded=true WHERE asset_id=$1 AND obligation_id IS NOT DISTINCT FROM $2::uuid AND version < $3`, [e.asset_id, e.obligation_id, e.version]);
    // BR: a verified evidence expiry on an expiry-driving obligation sets the asset expiry
    if (e.expiry_date && e.obligation_id) {
      const ob = (await q.query<any>(`SELECT drives_expiry FROM obligations WHERE id=$1`, [e.obligation_id])).rows[0];
      if (ob?.drives_expiry) await q.query(`UPDATE assets SET expiry_date=$2, version=version+1, updated_at=now() WHERE id=$1 AND (expiry_date IS DISTINCT FROM $2::date)`, [e.asset_id, e.expiry_date]);
    }
  }
  await recomputeCompliance(q, e.asset_id);
  await audit(q, u, { objectType: "evidence", objectId: evidenceId, unitId: a.orgUnitId, action: `evidence.${decision === "verify" ? "verified" : "rejected"}`, reason });
  return { ok: true };
}

const Exc = z.object({ obligationId: z.string().uuid().optional().nullable(), severity: z.enum(["low", "medium", "high", "critical"]), rationale: z.string().min(5), actionPlan: z.string().optional().nullable(), ownerId: z.string().uuid().optional().nullable(), dueDate: date.optional().nullable() });
export async function createException(q: Queryable, u: AuthUser, assetId: string, raw: unknown) {
  const i = Exc.parse(raw);
  const a = await getAsset(q, u, assetId);
  await require_(q, u, "exception.manage", a.orgUnitId);
  if (["high", "critical"].includes(i.severity) && (!i.ownerId || !i.dueDate)) throw bad("High / critical exceptions need an owner and a due date.");
  const r = (await q.query<any>(`INSERT INTO compliance_exceptions (asset_id, obligation_id, severity, rationale, action_plan, owner_id, due_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [assetId, i.obligationId ?? null, i.severity, i.rationale, i.actionPlan ?? null, i.ownerId ?? null, i.dueDate ?? null, u.id])).rows[0];
  await recomputeCompliance(q, assetId);
  await audit(q, u, { objectType: "exception", objectId: r.id, unitId: a.orgUnitId, action: "exception.created", after: i });
  return r;
}
export async function closeException(q: Queryable, u: AuthUser, id: string, note?: string) {
  const x = (await q.query<any>(`SELECT * FROM compliance_exceptions WHERE id=$1`, [id])).rows[0];
  if (!x) throw notFound("Exception not found");
  const a = await getAsset(q, u, x.asset_id);
  await require_(q, u, "exception.manage", a.orgUnitId);
  if (x.status === "closed") throw conflict("Already closed.");
  await q.query(`UPDATE compliance_exceptions SET status='closed', closed_by=$2, closed_at=now() WHERE id=$1`, [id, u.id]);
  await recomputeCompliance(q, x.asset_id);
  await audit(q, u, { objectType: "exception", objectId: id, unitId: a.orgUnitId, action: "exception.closed", reason: note });
  return { ok: true };
}

export async function listAlerts(q: Queryable, u: AuthUser, f: any) {
  return listAlertsPlus(q, u, f, [...(await scopeFor(q, u, "asset.view"))]);
}
export async function ackAlert(q: Queryable, u: AuthUser, id: string) {
  const al = (await q.query<any>(`SELECT al.*, a.org_unit_id FROM alerts al JOIN assets a ON a.id=al.asset_id WHERE al.id=$1`, [id])).rows[0];
  if (!al) throw notFound("Alert not found");
  await require_(q, u, "alert.ack", al.org_unit_id);
  if (al.recipient_id !== u.id && al.assignee_id !== u.id && !u.assignments.some((a) => ["global_admin", "country_admin", "dept_admin"].includes(a.role))) throw forbidden("This alert is assigned to someone else.");
  if (al.state === "new") await q.query(`UPDATE alerts SET state='acknowledged', acknowledged_at=now(), snoozed_until=NULL WHERE id=$1`, [id]);
  await audit(q, u, { objectType: "alert", objectId: id, unitId: al.org_unit_id, action: "alert.acknowledged" });
  return { ok: true };
}
