import { z } from "zod";
import type { Queryable } from "./db.js";
import { require_, scopeFor, type AuthUser } from "./access.js";
import { getAsset } from "./assets.js";
import { audit } from "./audit.js";
import { bad, conflict, forbidden, notFound } from "./errors.js";
import { recomputeCompliance } from "./compliance.js";
import { createAlert, usersWithRolesAt } from "./alerts.js";
import { createException } from "./evidence.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const today = () => new Date().toISOString().slice(0, 10);

// ---------- exemptions (FR-CMP-006): rationale, a different approver, effective date and a review date ----------
const Ex = z.object({ obligationId: z.string().uuid(), rationale: z.string().min(10).max(1000), effectiveFrom: date.optional(), reviewDate: date });
export async function listExemptions(q: Queryable, u: AuthUser, assetId: string) {
  await getAsset(q, u, assetId);
  return (await q.query<any>(`SELECT x.id, x.status, x.rationale, o.name AS obligation, to_char(x.effective_from,'YYYY-MM-DD') AS "effectiveFrom", to_char(x.review_date,'YYYY-MM-DD') AS "reviewDate", r.name AS "requestedBy", a.name AS "approvedBy", x.decision_comment AS "decisionComment"
    FROM compliance_exemptions x JOIN obligations o ON o.id=x.obligation_id JOIN users r ON r.id=x.requested_by LEFT JOIN users a ON a.id=x.approved_by WHERE x.asset_id=$1 ORDER BY x.created_at DESC`, [assetId])).rows;
}
export async function requestExemption(q: Queryable, u: AuthUser, assetId: string, raw: unknown) {
  const i = Ex.parse(raw); const a = await getAsset(q, u, assetId); await require_(q, u, "exception.manage", a.orgUnitId);
  const from = i.effectiveFrom ?? today(); if (i.reviewDate <= from) throw bad("The review date must be after the start date.");
  if (!(await q.query<any>(`SELECT 1 FROM obligations WHERE id=$1 AND asset_id=$2`, [i.obligationId, assetId])).rows[0]) throw bad("That requirement does not belong to this asset.");
  if ((await q.query<any>(`SELECT 1 FROM compliance_exemptions WHERE obligation_id=$1 AND status IN ('pending','approved')`, [i.obligationId])).rows[0]) throw conflict("There is already a pending or active exemption for this requirement.");
  const r = (await q.query<any>(`INSERT INTO compliance_exemptions (asset_id, obligation_id, rationale, requested_by, effective_from, review_date) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [assetId, i.obligationId, i.rationale, u.id, from, i.reviewDate])).rows[0];
  await audit(q, u, { objectType: "exemption", objectId: r.id, unitId: a.orgUnitId, action: "exemption.requested", after: { assetId, ...i } }); return r;
}
export async function decideExemption(q: Queryable, u: AuthUser, id: string, decision: "approve" | "reject", comment?: string) {
  const x = (await q.query<any>(`SELECT * FROM compliance_exemptions WHERE id=$1`, [id])).rows[0]; if (!x) throw notFound("Exemption not found");
  const a = await getAsset(q, u, x.asset_id); await require_(q, u, "asset.approve", a.orgUnitId);
  if (x.status !== "pending") throw conflict("This exemption has already been decided.");
  if (x.requested_by === u.id) throw forbidden("You cannot approve your own exemption request.");
  if (decision === "reject" && !comment) throw bad("Give a reason for rejecting.");
  await q.query(`UPDATE compliance_exemptions SET status=$2, approved_by=$3, decision_comment=$4, decided_at=now() WHERE id=$1`, [id, decision === "approve" ? "approved" : "rejected", u.id, comment ?? null]);
  await recomputeCompliance(q, x.asset_id);
  await audit(q, u, { objectType: "exemption", objectId: id, unitId: a.orgUnitId, action: `exemption.${decision}d`, reason: comment }); return { ok: true };
}
/** Exemptions whose review date has passed stop applying; the asset is re-assessed and the owner is told. */
export async function endLapsedExemptions(q: Queryable, on = today()) {
  const rows = (await q.query<any>(`SELECT x.id, x.asset_id, a.asset_no, a.name, a.owner_id, a.org_unit_id FROM compliance_exemptions x JOIN assets a ON a.id=x.asset_id WHERE x.status='approved' AND x.review_date < $1::date`, [on])).rows;
  for (const r of rows) {
    await q.query(`UPDATE compliance_exemptions SET status='ended' WHERE id=$1`, [r.id]); await recomputeCompliance(q, r.asset_id, on);
    const who = [...(await usersWithRolesAt(q, ["compliance"], r.org_unit_id)).map((x) => x.id), ...(r.owner_id ? [r.owner_id] : [])];
    if (who.length) await createAlert(q, { assetId: r.asset_id, kind: "exemption_ended", severity: "medium", message: `The compliance exemption on ${r.asset_no} ${r.name} has reached its review date and no longer applies.`, recipientIds: who, dedupeBase: `exemption-ended:${r.id}` });
  }
  return rows.length;
}

// ---------- corrective actions (FR-CMP-008): owner submits evidence, a reviewer closes or reopens ----------
export async function submitCorrective(q: Queryable, u: AuthUser, id: string, note: string) {
  if (!note || note.trim().length < 5) throw bad("Describe what was done.");
  const x = (await q.query<any>(`SELECT * FROM compliance_exceptions WHERE id=$1`, [id])).rows[0]; if (!x) throw notFound("Exception not found"); const a = await getAsset(q, u, x.asset_id);
  if (x.status === "closed") throw conflict("Already closed."); if (x.owner_id !== u.id) await require_(q, u, "exception.manage", a.orgUnitId);
  await q.query(`UPDATE compliance_exceptions SET status='submitted', submitted_note=$2, submitted_by=$3, submitted_at=now() WHERE id=$1`, [id, note.trim(), u.id]);
  const officers = await usersWithRolesAt(q, ["compliance"], a.orgUnitId);
  if (officers.length) await createAlert(q, { assetId: x.asset_id, kind: "corrective_review", severity: "medium", message: `Corrective action on ${a.assetNo} is ready for review.`, recipientIds: officers.map((o) => o.id), dedupeBase: `corrective:${id}:${Date.now()}` });
  await audit(q, u, { objectType: "exception", objectId: id, unitId: a.orgUnitId, action: "exception.submitted", reason: note }); return { ok: true };
}
export async function reviewCorrective(q: Queryable, u: AuthUser, id: string, decision: "close" | "reopen", note?: string) {
  const x = (await q.query<any>(`SELECT * FROM compliance_exceptions WHERE id=$1`, [id])).rows[0]; if (!x) throw notFound("Exception not found"); const a = await getAsset(q, u, x.asset_id);
  await require_(q, u, "exception.manage", a.orgUnitId); if (x.status !== "submitted") throw conflict("Nothing has been submitted for review.");
  if (x.submitted_by === u.id) throw forbidden("Someone other than the person who submitted it must review it.");
  if (decision === "reopen" && !note) throw bad("Say what is still missing.");
  if (decision === "close") await q.query(`UPDATE compliance_exceptions SET status='closed', closed_by=$2, closed_at=now(), review_note=$3 WHERE id=$1`, [id, u.id, note ?? null]);
  else await q.query(`UPDATE compliance_exceptions SET status='in_progress', review_note=$2 WHERE id=$1`, [id, note]);
  await recomputeCompliance(q, x.asset_id); await audit(q, u, { objectType: "exception", objectId: id, unitId: a.orgUnitId, action: decision === "close" ? "exception.closed" : "exception.reopened", reason: note }); return { ok: true };
}

// ---------- renewal (FR-LCY-010) ----------
export async function renewAsset(q: Queryable, u: AuthUser, assetId: string, raw: unknown) {
  const i = z.object({ newExpiry: date, reference: z.string().max(200).optional(), notes: z.string().max(500).optional() }).parse(raw);
  const a = await getAsset(q, u, assetId); await require_(q, u, "asset.edit", a.orgUnitId);
  const cur = (await q.query<any>(`SELECT to_char(expiry_date,'YYYY-MM-DD') AS e FROM assets WHERE id=$1`, [assetId])).rows[0].e;
  if (!cur) throw bad("This asset has no expiry date to renew."); if (i.newExpiry <= cur) throw bad(`The new expiry must be later than the current one (${cur}).`);
  await q.query(`INSERT INTO asset_renewals (asset_id, previous_expiry, new_expiry, reference, notes, renewed_by) VALUES ($1,$2,$3,$4,$5,$6)`, [assetId, cur, i.newExpiry, i.reference ?? null, i.notes ?? null, u.id]);
  await q.query(`UPDATE assets SET expiry_date=$2, version=version+1, updated_at=now() WHERE id=$1`, [assetId, i.newExpiry]);
  await q.query(`UPDATE alerts SET state='resolved', resolved_at=now() WHERE asset_id=$1 AND kind IN ('expiry','expired') AND state<>'resolved'`, [assetId]); // future alerts follow the new date
  await recomputeCompliance(q, assetId); await audit(q, u, { objectType: "asset", objectId: assetId, unitId: a.orgUnitId, action: "asset.renewed", before: { expiryDate: cur }, after: { expiryDate: i.newExpiry, reference: i.reference } });
  return { previousExpiry: cur, newExpiry: i.newExpiry };
}
export async function listRenewals(q: Queryable, u: AuthUser, assetId: string) {
  await getAsset(q, u, assetId); return (await q.query<any>(`SELECT to_char(r.previous_expiry,'YYYY-MM-DD') AS "previousExpiry", to_char(r.new_expiry,'YYYY-MM-DD') AS "newExpiry", r.reference, r.notes, u.name AS "by", r.created_at AS "at" FROM asset_renewals r JOIN users u ON u.id=r.renewed_by WHERE r.asset_id=$1 ORDER BY r.created_at DESC`, [assetId])).rows;
}

// ---------- suspected unauthorised movement (FR-LCY-011) ----------
export async function flagMovement(q: Queryable, u: AuthUser, assetId: string, raw: unknown) {
  const i = z.object({ note: z.string().min(10).max(1000), lastSeen: z.string().max(200).optional() }).parse(raw);
  const a = await getAsset(q, u, assetId); await require_(q, u, "asset.view", a.orgUnitId);
  const due = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const ex = await createExceptionAs(q, u, assetId, { severity: "high", rationale: `Suspected unauthorised movement: ${i.note}${i.lastSeen ? ` (last seen: ${i.lastSeen})` : ""}`, ownerId: a.ownerId ?? u.id, dueDate: due, actionPlan: "Locate the asset, confirm custody and record the outcome." });
  const who = new Set<string>([...(await usersWithRolesAt(q, ["compliance"], a.orgUnitId)).map((x) => x.id), ...(a.ownerId ? [a.ownerId] : [])]);
  await createAlert(q, { assetId, kind: "movement", severity: "high", message: `Suspected unauthorised movement reported for ${a.assetNo} ${a.name}.`, recipientIds: [...who], dedupeBase: `movement:${assetId}:${ex.id}` });
  await audit(q, u, { objectType: "asset", objectId: assetId, unitId: a.orgUnitId, action: "asset.movement_flagged", reason: i.note }); return ex;
}
// anyone who can see the asset may raise the flag; the exception itself is then created on their behalf so a custodian does not need the exception permission
async function createExceptionAs(q: Queryable, u: AuthUser, assetId: string, i: any) {
  const r = (await q.query<any>(`INSERT INTO compliance_exceptions (asset_id, severity, rationale, action_plan, owner_id, due_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [assetId, i.severity, i.rationale, i.actionPlan, i.ownerId, i.dueDate, u.id])).rows[0];
  await recomputeCompliance(q, assetId); return r;
}
void createException;

// ---------- legal hold (FR-CMP-012) ----------
export async function setLegalHold(q: Queryable, u: AuthUser, assetId: string, raw: unknown) {
  const i = z.object({ hold: z.boolean(), reason: z.string().min(5).max(500) }).parse(raw);
  const a = await getAsset(q, u, assetId); await require_(q, u, "config.manage", a.orgUnitId);
  await q.query(`UPDATE assets SET legal_hold=$2, legal_hold_reason=$3, updated_at=now() WHERE id=$1`, [assetId, i.hold, i.hold ? i.reason : null]);
  await audit(q, u, { objectType: "asset", objectId: assetId, unitId: a.orgUnitId, action: i.hold ? "asset.legal_hold_set" : "asset.legal_hold_released", reason: i.reason }); return { legalHold: i.hold };
}

// ---------- calendar of everything with a date (FR-CMP-009, FR-MNT-002) ----------
export async function calendar(q: Queryable, u: AuthUser, from: string, to: string) {
  const scope = [...(await scopeFor(q, u, "asset.view"))]; if (!scope.length) return [];
  const D = (c: string) => `to_char(${c},'YYYY-MM-DD')`;
  const parts = [
    `SELECT ${D("a.expiry_date")} AS date, 'expiry' AS kind, a.asset_no||' '||a.name AS title, a.id AS "assetId", a.risk FROM assets a WHERE a.org_unit_id=ANY($1::uuid[]) AND a.lifecycle IN ('active','suspended','transferred') AND a.expiry_date BETWEEN $2 AND $3`,
    `SELECT ${D("e.expiry_date")}, 'evidence_expiry', e.type||' for '||a.asset_no, a.id, a.risk FROM evidence e JOIN assets a ON a.id=e.asset_id WHERE a.org_unit_id=ANY($1::uuid[]) AND e.superseded=false AND e.verification_state='verified' AND e.expiry_date BETWEEN $2 AND $3`,
    `SELECT ${D("x.review_date")}, 'exemption_review', 'Exemption review: '||a.asset_no, a.id, a.risk FROM compliance_exemptions x JOIN assets a ON a.id=x.asset_id WHERE a.org_unit_id=ANY($1::uuid[]) AND x.status='approved' AND x.review_date BETWEEN $2 AND $3`,
    `SELECT ${D("x.due_date")}, 'exception_due', 'Corrective action due: '||a.asset_no, a.id, a.risk FROM compliance_exceptions x JOIN assets a ON a.id=x.asset_id WHERE a.org_unit_id=ANY($1::uuid[]) AND x.status<>'closed' AND x.due_date BETWEEN $2 AND $3`,
    `SELECT ${D("w.due_date")}, 'work_due', 'Work order: '||w.title||' ('||a.asset_no||')', a.id, a.risk FROM work_orders w JOIN assets a ON a.id=w.asset_id WHERE a.org_unit_id=ANY($1::uuid[]) AND w.status IN ('open','in_progress') AND w.due_date BETWEEN $2 AND $3`,
    `SELECT ${D("p.next_due")}, 'plan_due', 'Planned: '||p.title||' ('||a.asset_no||')', a.id, a.risk FROM maintenance_plans p JOIN assets a ON a.id=p.asset_id WHERE a.org_unit_id=ANY($1::uuid[]) AND p.active AND p.next_due BETWEEN $2 AND $3`,
    `SELECT ${D("a.warranty_end")}, 'warranty_end', 'Warranty ends: '||a.asset_no||' '||a.name, a.id, a.risk FROM assets a WHERE a.org_unit_id=ANY($1::uuid[]) AND a.lifecycle IN ('active','suspended','transferred') AND a.warranty_end BETWEEN $2 AND $3`,
  ];
  return (await q.query<any>(`SELECT * FROM (${parts.join(" UNION ALL ")}) t ORDER BY date, kind LIMIT 1500`, [scope, from, to])).rows;
}
