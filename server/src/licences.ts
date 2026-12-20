import { valueReport, reportingCurrency } from "./finance.js";
import { z } from "zod";
import type { Queryable } from "./db.js";
import { require_, scopeFor, can, type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, conflict, forbidden, notFound } from "./errors.js";
import { createAsset, getAsset } from "./assets.js";
import { createAlert, usersWithRolesAt } from "./alerts.js";
import { recomputeCompliance } from "./compliance.js";
import { ensureLicenceCategories, LICENCE_CATEGORIES, optionalTypes, OPTIONAL_TYPES, LICENCE_CLASSES, EVAL_STATUSES, withLicenceStatus } from "./licstatus.js";

/**
 * Licence workflow:  Request (with cost) -> Approve or reject -> Upload the licence copy -> Approver reviews it
 * -> Completed.  If nobody reviews the upload within 30 days the system accepts it. An administrator can ask for a
 * fresh review or a re-upload at any time afterwards. The approver gets a reminder every day from the upload.
 */
export const REVIEW_DAYS = 30;
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2027-01-31");
const iso = (d = new Date()) => d.toISOString().slice(0, 10);
const addDays = (d: string, n: number) => iso(new Date(new Date(d + "T00:00:00Z").getTime() + n * 86400000));

const NewReq = z.object({
  orgUnitId: z.string().uuid(), category: z.enum(["licence", "rent", "drivers_licence"]).default("licence"),
  licenceClass: z.enum(LICENCE_CLASSES).default("regulatory"), kind: z.enum(["new", "renewal"]).default("new"),
  title: z.string().trim().min(3).max(150), authority: z.string().trim().max(120).optional().nullable(), licenceNumber: z.string().trim().max(60).optional().nullable(),
  relatedAssetId: z.string().uuid().optional().nullable(), assetId: z.string().uuid().optional().nullable(),
  amount: z.number().finite().min(0), currency: z.string().trim().length(3).default("NGN"), reason: z.string().trim().min(3).max(500),
  evaluationDate: dateStr.optional().nullable(),
  holderType: z.enum(["organisation", "individual"]).default("organisation"), holderName: z.string().trim().max(120).optional().nullable(), holderStaffNo: z.string().trim().max(60).optional().nullable(),
});
const SELECT = `r.id, r.org_unit_id AS "orgUnitId", o.name AS "unitName", r.asset_id AS "assetId", a.asset_no AS "assetNo", r.category, r.licence_class AS "licenceClass", r.kind, r.title, r.authority,
  r.licence_number AS "licenceNumber", r.related_asset_id AS "relatedAssetId", r.amount::float8 AS amount, r.currency, r.stage, to_char(r.evaluation_date,'YYYY-MM-DD') AS "evaluationDate",
  r.evaluation_status AS "evaluationStatus", r.licence_status AS "licenceStatus", r.reason, r.decision_comment AS "decisionComment", rq.name AS "requestedBy", r.requested_by AS "requestedById", dc.name AS "decidedBy",
  r.decided_at AS "decidedAt", up.name AS "uploadedBy", r.uploaded_by AS "uploadedById", r.uploaded_at AS "uploadedAt", r.file_id AS "fileId", to_char(r.issue_date,'YYYY-MM-DD') AS "issueDate", to_char(r.expiry_date,'YYYY-MM-DD') AS "expiryDate",
  r.review_state AS "reviewState", to_char(r.review_due,'YYYY-MM-DD') AS "reviewDue", rv.name AS "reviewedBy", r.reviewed_at AS "reviewedAt", r.review_note AS "reviewNote", r.created_at AS "createdAt"`;
const FROM = `FROM licence_requests r JOIN org_units o ON o.id=r.org_unit_id LEFT JOIN assets a ON a.id=r.asset_id LEFT JOIN users rq ON rq.id=r.requested_by LEFT JOIN users dc ON dc.id=r.decided_by LEFT JOIN users up ON up.id=r.uploaded_by LEFT JOIN users rv ON rv.id=r.reviewed_by`;
async function row(q: Queryable, id: string) { const r = (await q.query<any>(`SELECT ${SELECT} ${FROM} WHERE r.id=$1`, [id])).rows[0]; if (!r) throw notFound("Licence request not found"); return r; }
async function event(q: Queryable, id: string, actor: string | null, ev: string, note?: string | null) { await q.query(`INSERT INTO licence_events (request_id, actor_id, event, note) VALUES ($1,$2,$3,$4)`, [id, actor, ev, note ?? null]); }
async function visible(q: Queryable, u: AuthUser, id: string) { const r = await row(q, id); if (!(await can(q, u, "asset.view", r.orgUnitId))) throw notFound("Licence request not found"); return r; }

export async function listRequests(q: Queryable, u: AuthUser, f: any) {
  const scope = [...(await scopeFor(q, u, "asset.view"))];
  return (await q.query<any>(`SELECT ${SELECT} ${FROM} WHERE r.org_unit_id = ANY($1::uuid[]) AND ($2::text IS NULL OR r.stage=$2) AND ($3::text IS NULL OR r.title ILIKE '%'||$3||'%' OR a.asset_no ILIKE '%'||$3||'%') AND ($4::uuid IS NULL OR r.asset_id=$4)
     ORDER BY CASE r.stage WHEN 'requested' THEN 0 WHEN 'uploaded' THEN 1 WHEN 'approved' THEN 2 ELSE 3 END, r.created_at DESC LIMIT 500`, [scope, f.stage ? String(f.stage) : null, f.q ? String(f.q) : null, f.assetId ? String(f.assetId) : null])).rows;
}
export async function getRequest(q: Queryable, u: AuthUser, id: string) {
  const r = await visible(q, u, id);
  const events = (await q.query<any>(`SELECT e.at, e.event, e.note, u.name AS "by" FROM licence_events e LEFT JOIN users u ON u.id=e.actor_id WHERE e.request_id=$1 ORDER BY e.at`, [id])).rows;
  const me = { canDecide: r.stage === "requested" && r.requestedById !== u.id && await can(q, u, "asset.approve", r.orgUnitId),
    canReview: r.stage === "uploaded" && ["pending", "rereview"].includes(r.reviewState) && r.uploadedById !== u.id && await can(q, u, "asset.approve", r.orgUnitId),
    canRequestReview: ["uploaded", "completed"].includes(r.stage) && await can(q, u, "licence.manage", r.orgUnitId) };
  return { ...r, events, me };
}
/** Register figures that match Analytics, Value: licences, live licences, expiring soon and their total value. */
async function licenceRegisterTotals(q: Queryable, u: AuthUser) {
  const scope = [...(await scopeFor(q, u, "asset.view"))];
  const c = (await q.query<any>(`SELECT count(*)::int AS total, count(*) FILTER (WHERE lifecycle NOT IN ('draft','retired','archived'))::int AS live,
      count(*) FILTER (WHERE lifecycle IN ('active','suspended','transferred') AND expiry_date BETWEEN CURRENT_DATE AND CURRENT_DATE+30)::int AS "expiring30",
      count(*) FILTER (WHERE lifecycle IN ('active','suspended','transferred') AND expiry_date < CURRENT_DATE)::int AS expired,
      count(*) FILTER (WHERE attrs->>'holderType'='individual')::int AS individual
    FROM assets WHERE category = ANY($2::text[]) AND org_unit_id = ANY($1::uuid[])`, [scope, LICENCE_CATEGORIES])).rows[0];
  const v = (await valueReport(q, u, {})).totals.licences;
  return { licences: c.total, liveLicences: c.live, expiring30: c.expiring30, expired: c.expired, individualLicences: c.individual, totalValue: v.cost, withoutCost: v.withoutCost };
}
export async function summary(q: Queryable, u: AuthUser) {
  const scope = [...(await scopeFor(q, u, "asset.view"))];
  const row = (await q.query<any>(`SELECT count(*) FILTER (WHERE stage='requested')::int AS requested, count(*) FILTER (WHERE stage='approved')::int AS "toUpload", count(*) FILTER (WHERE stage='uploaded')::int AS "inReview",
     count(*) FILTER (WHERE stage='completed')::int AS completed, count(*) FILTER (WHERE stage='rejected')::int AS rejected, COALESCE(sum(amount) FILTER (WHERE stage IN ('requested','approved','uploaded','completed')),0)::float8 AS "totalCost" FROM licence_requests WHERE org_unit_id = ANY($1::uuid[])`, [scope])).rows[0];
  const cur = (await q.query<any>(`SELECT currency FROM licence_requests WHERE org_unit_id = ANY($1::uuid[]) ORDER BY created_at DESC LIMIT 1`, [scope])).rows[0]?.currency;
  const reg = await licenceRegisterTotals(q, u);
  return { ...row, currency: cur ?? (await reportingCurrency(q, u.clientId)), ...reg };
}

export async function createRequest(q: Queryable, u: AuthUser, raw: unknown) {
  await ensureLicenceCategories(q); const i = NewReq.parse(raw);
  await require_(q, u, "asset.create", i.orgUnitId, "You cannot request licences in this unit.");
  if (i.category !== "licence") { const opt = await optionalTypes(q, u.clientId); if (!(opt as any)[i.category]) throw bad(`${OPTIONAL_TYPES[i.category]} is not switched on for this company. Ask your Global Admin to switch it on.`); }
  if (i.kind === "renewal" && !i.assetId) throw bad("Choose the licence you are renewing.");
  let assetId = i.assetId ?? null;
  if (assetId) { const a = await getAsset(q, u, assetId); if (a.category !== i.category) throw bad("That asset is not the same type."); if ((await q.query<any>(`SELECT 1 FROM licence_requests WHERE asset_id=$1 AND stage IN ('requested','approved','uploaded')`, [assetId])).rows.length) throw conflict("This licence already has an open request."); }
  else {
    const attrs: any = i.category === "licence" ? { licenceNumber: i.licenceNumber || `PENDING-${crypto.randomUUID().slice(0, 8).toUpperCase()}`, issuingAuthority: i.authority || "To be confirmed", licenceClass: i.licenceClass, holderType: i.holderType, holderName: i.holderName || undefined, holderStaffNo: i.holderStaffNo || undefined, licenceKind: i.kind, evaluationStatus: "not_scheduled", evaluationDate: i.evaluationDate ?? undefined }
      : i.category === "rent" ? { agreementRef: i.licenceNumber || `PENDING-${crypto.randomUUID().slice(0, 8).toUpperCase()}`, landlord: i.authority || "To be confirmed" }
      : { licenceNumber: i.licenceNumber || `PENDING-${crypto.randomUUID().slice(0, 8).toUpperCase()}`, holderName: i.authority || "To be confirmed" };
    const a = await createAsset(q, u, { name: i.title, category: i.category, orgUnitId: i.orgUnitId, risk: "medium", attrs: Object.fromEntries(Object.entries(attrs).filter(([, v]) => v !== undefined)), confirmDuplicate: true });
    assetId = a.id;
  }
  await q.query(`UPDATE assets SET cost=$2 WHERE id=$1`, [assetId, i.amount]); // the licence's cost is what was requested
  const r = (await q.query<any>(`INSERT INTO licence_requests (org_unit_id, asset_id, category, licence_class, kind, title, authority, licence_number, related_asset_id, amount, currency, reason, evaluation_date, requested_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`, [i.orgUnitId, assetId, i.category, i.licenceClass, i.kind, i.title, i.authority ?? null, i.licenceNumber ?? null, i.relatedAssetId ?? null, i.amount, i.currency.toUpperCase(), i.reason, i.evaluationDate ?? null, u.id])).rows[0];
  await event(q, r.id, u.id, "requested", `${i.kind === "renewal" ? "Renewal" : "New"} request, cost ${i.currency.toUpperCase()} ${i.amount}`);
  await audit(q, u, { objectType: "licence_request", objectId: r.id, unitId: i.orgUnitId, action: "licence.requested", after: { title: i.title, amount: i.amount, kind: i.kind } });
  const approvers = (await usersWithRolesAt(q, ["approver", "dept_admin", "country_admin", "global_admin"], i.orgUnitId)).filter((x) => x.id !== u.id);
  if (assetId) await createAlert(q, { assetId, kind: "licence_request", severity: "medium", message: `Licence request to approve: ${i.title} (${i.currency.toUpperCase()} ${i.amount}).`, recipientIds: approvers.map((x) => x.id), dedupeBase: `licreq:${r.id}`, forceEmail: true });
  return { id: r.id };
}

export async function decide(q: Queryable, u: AuthUser, id: string, raw: unknown) {
  const i = z.object({ decision: z.enum(["approve", "reject"]), comment: z.string().trim().max(500).optional(), amount: z.number().finite().min(0).optional() }).parse(raw);
  const r = await visible(q, u, id); await require_(q, u, "asset.approve", r.orgUnitId, "You cannot approve licence requests in this unit.");
  if (r.stage !== "requested") throw conflict("This request has already been decided.");
  if (r.requestedById === u.id) throw forbidden("You cannot decide a request you raised. Another approver must.");
  if (i.decision === "reject" && (i.comment ?? "").length < 3) throw bad("Give a reason when you reject.");
  await q.query(`UPDATE licence_requests SET stage=$2, decided_by=$3, decided_at=now(), decision_comment=$4, amount=COALESCE($5,amount), updated_at=now() WHERE id=$1`, [id, i.decision === "approve" ? "approved" : "rejected", u.id, i.comment ?? null, i.amount ?? null]);
  await event(q, id, u.id, i.decision === "approve" ? "approved" : "rejected", i.comment);
  await audit(q, u, { objectType: "licence_request", objectId: id, unitId: r.orgUnitId, action: `licence.${i.decision}d`, after: { comment: i.comment, amount: i.amount ?? r.amount } });
  if (r.assetId) await createAlert(q, { assetId: r.assetId, kind: "licence_decision", severity: "low", message: i.decision === "approve" ? `Licence request approved: ${r.title}. Upload the licence copy when you have it.` : `Licence request rejected: ${r.title}. ${i.comment}`, recipientIds: [r.requestedById], dedupeBase: `licdec:${id}`, forceEmail: true });
  return row(q, id);
}

export async function setEvaluation(q: Queryable, u: AuthUser, id: string, raw: unknown) {
  const i = z.object({ evaluationDate: dateStr.nullable().optional(), evaluationStatus: z.enum(EVAL_STATUSES) }).parse(raw);
  const r = await visible(q, u, id); await require_(q, u, "asset.edit", r.orgUnitId, "You cannot update this licence.");
  if (["rejected", "cancelled"].includes(r.stage)) throw conflict("This request is closed.");
  const status = i.evaluationStatus === "passed" ? "completed" : "pending";
  await q.query(`UPDATE licence_requests SET evaluation_date=$2, evaluation_status=$3, licence_status=$4, updated_at=now() WHERE id=$1`, [id, i.evaluationDate ?? null, i.evaluationStatus, status]);
  if (r.assetId) { const a = await getAsset(q, u, r.assetId); await q.query(`UPDATE assets SET attrs=$2::jsonb, updated_at=now() WHERE id=$1`, [r.assetId, JSON.stringify(withLicenceStatus({ ...a.attrs, evaluationDate: i.evaluationDate ?? undefined, evaluationStatus: i.evaluationStatus }))]); }
  await event(q, id, u.id, "evaluation", `${i.evaluationStatus.replace("_", " ")}${i.evaluationDate ? " on " + i.evaluationDate : ""}`);
  await audit(q, u, { objectType: "licence_request", objectId: id, unitId: r.orgUnitId, action: "licence.evaluated", after: { ...i, licenceStatus: status } });
  return row(q, id);
}

/** Called after the file is stored on the asset (the upload route does that). Starts the 30-day review clock. */
export async function recordUpload(q: Queryable, u: AuthUser, id: string, raw: unknown) {
  const i = z.object({ fileId: z.string().uuid(), licenceNumber: z.string().trim().min(2).max(60), issueDate: dateStr.optional().nullable(), expiryDate: dateStr }).parse(raw);
  const r = await visible(q, u, id);
  if (!(r.requestedById === u.id || (await can(q, u, "asset.edit", r.orgUnitId)))) throw forbidden("You cannot upload for this request.");
  if (!["approved", "uploaded", "completed"].includes(r.stage)) throw conflict("The request must be approved before the licence copy is uploaded.");
  if (r.stage === "uploaded" && r.reviewState === "pending") throw conflict("A copy is already waiting for review.");
  if (r.stage === "completed" && !["reupload"].includes(r.reviewState)) throw conflict("This licence is completed. An administrator must ask for a re-upload first.");
  const f = (await q.query<any>(`SELECT id, name, asset_id FROM files WHERE id=$1`, [i.fileId])).rows[0]; if (!f || f.asset_id !== r.assetId) throw bad("Upload the file against this licence first.");
  const due = addDays(iso(), REVIEW_DAYS);
  await q.query(`UPDATE licence_requests SET stage='uploaded', file_id=$2, licence_number=$3, issue_date=$4, expiry_date=$5, uploaded_by=$6, uploaded_at=now(), review_state='pending', review_due=$7, last_reminder_on=NULL, reviewed_by=NULL, reviewed_at=NULL, updated_at=now() WHERE id=$1`,
    [id, i.fileId, i.licenceNumber, i.issueDate ?? null, i.expiryDate, u.id, due]);
  await event(q, id, u.id, "uploaded", `${f.name}. Review due by ${due}.`);
  await audit(q, u, { objectType: "licence_request", objectId: id, unitId: r.orgUnitId, action: "licence.uploaded", after: { fileId: i.fileId, reviewDue: due } });
  await remind(q, id, iso()); // the first reminder goes out at upload
  return row(q, id);
}

/** Moves the licence asset to Active with the licence number, expiry and a verified evidence record. */
async function complete(q: Queryable, id: string, by: string | null, how: "accepted" | "auto_accepted") {
  const r = await row(q, id); const a = (await q.query<any>(`SELECT attrs, category FROM assets WHERE id=$1`, [r.assetId])).rows[0];
  const attrs = withLicenceStatus({ ...a.attrs, ...(r.category === "licence" ? { licenceNumber: r.licenceNumber, issuingAuthority: r.authority ?? a.attrs.issuingAuthority, licenceClass: r.licenceClass, licenceKind: r.kind } : r.category === "rent" ? { agreementRef: r.licenceNumber } : { licenceNumber: r.licenceNumber }) });
  await q.query(`UPDATE assets SET attrs=$2::jsonb, expiry_date=$3, lifecycle=CASE WHEN lifecycle IN ('draft','pending_review','approved') THEN 'active' ELSE lifecycle END, version=version+1, updated_at=now() WHERE id=$1`, [r.assetId, JSON.stringify(attrs), r.expiryDate]);
  const ob = (await q.query<any>(`SELECT id FROM obligations WHERE asset_id=$1 AND drives_expiry LIMIT 1`, [r.assetId])).rows[0];
  const fname = (await q.query<any>(`SELECT name FROM files WHERE id=$1`, [r.fileId])).rows[0]?.name ?? "licence";
  await q.query(`UPDATE evidence SET superseded=true WHERE asset_id=$1 AND obligation_id IS NOT DISTINCT FROM $2 AND NOT superseded`, [r.assetId, ob?.id ?? null]);
  await q.query(`INSERT INTO evidence (asset_id,obligation_id,type,reference,issue_date,expiry_date,file_name,file_ref,verification_state,verified_by,verified_at,created_by) VALUES ($1,$2,'document',$3,$4,$5,$6,$7,'verified',$8,now(),$9)`,
    [r.assetId, ob?.id ?? null, r.licenceNumber, r.issueDate, r.expiryDate, fname, r.fileId, by, r.uploadedById]);
  await q.query(`UPDATE licence_requests SET stage='completed', review_state=$2, reviewed_by=$3, reviewed_at=now(), updated_at=now() WHERE id=$1`, [id, how, by]);
  await recomputeCompliance(q, r.assetId);
}
export async function review(q: Queryable, u: AuthUser, id: string, raw: unknown) {
  const i = z.object({ decision: z.enum(["accept", "reject"]), note: z.string().trim().max(500).optional() }).parse(raw);
  const r = await visible(q, u, id); await require_(q, u, "asset.approve", r.orgUnitId, "You cannot review licences in this unit.");
  if (r.stage !== "uploaded" || !["pending", "rereview"].includes(r.reviewState)) throw conflict("There is nothing waiting for review.");
  if (r.uploadedById === u.id) throw forbidden("You cannot review a copy you uploaded.");
  if (i.decision === "reject" && (i.note ?? "").length < 3) throw bad("Say what is wrong with the copy.");
  if (i.decision === "accept") await complete(q, id, u.id, "accepted");
  else await q.query(`UPDATE licence_requests SET stage='approved', review_state='reupload', reviewed_by=$2, reviewed_at=now(), review_note=$3, review_due=NULL, updated_at=now() WHERE id=$1`, [id, u.id, i.note ?? null]);
  await event(q, id, u.id, i.decision === "accept" ? "review_accepted" : "review_rejected", i.note);
  await audit(q, u, { objectType: "licence_request", objectId: id, unitId: r.orgUnitId, action: i.decision === "accept" ? "licence.review_accepted" : "licence.review_rejected", after: i });
  if (i.decision === "reject" && r.assetId) await createAlert(q, { assetId: r.assetId, kind: "licence_reupload", severity: "medium", message: `The licence copy for ${r.title} was not accepted: ${i.note}. Please upload it again.`, recipientIds: [r.uploadedById], dedupeBase: `licrej:${id}:${Date.now()}`, forceEmail: true });
  return row(q, id);
}
/** An administrator can reopen a licence at any time, including after the system accepted it. */
export async function requestAgain(q: Queryable, u: AuthUser, id: string, raw: unknown) {
  const i = z.object({ action: z.enum(["review", "reupload"]), note: z.string().trim().min(3).max(500) }).parse(raw);
  const r = await visible(q, u, id); await require_(q, u, "licence.manage", r.orgUnitId, "Only an administrator can reopen a licence.");
  if (!["uploaded", "completed"].includes(r.stage)) throw conflict("Nothing has been uploaded yet.");
  if (i.action === "review") await q.query(`UPDATE licence_requests SET stage='uploaded', review_state='rereview', review_due=$2, last_reminder_on=NULL, review_note=$3, updated_at=now() WHERE id=$1`, [id, addDays(iso(), REVIEW_DAYS), i.note]);
  else await q.query(`UPDATE licence_requests SET stage='approved', review_state='reupload', review_due=NULL, review_note=$2, updated_at=now() WHERE id=$1`, [id, i.note]);
  await event(q, id, u.id, i.action === "review" ? "review_requested" : "reupload_requested", i.note);
  await audit(q, u, { objectType: "licence_request", objectId: id, unitId: r.orgUnitId, action: `licence.${i.action}_requested`, after: i });
  if (i.action === "review") await remind(q, id, iso());
  else if (r.assetId) await createAlert(q, { assetId: r.assetId, kind: "licence_reupload", severity: "medium", message: `Please upload ${r.title} again: ${i.note}`, recipientIds: [r.uploadedById ?? r.requestedById], dedupeBase: `licre:${id}:${Date.now()}`, forceEmail: true });
  return row(q, id);
}
export async function cancel(q: Queryable, u: AuthUser, id: string) {
  const r = await visible(q, u, id); if (r.requestedById !== u.id && !(await can(q, u, "licence.manage", r.orgUnitId))) throw forbidden("Only the requester or an administrator can cancel.");
  if (r.stage !== "requested") throw conflict("Only a request that has not been decided can be cancelled.");
  await q.query(`UPDATE licence_requests SET stage='cancelled', updated_at=now() WHERE id=$1`, [id]); await event(q, id, u.id, "cancelled");
  await audit(q, u, { objectType: "licence_request", objectId: id, unitId: r.orgUnitId, action: "licence.cancelled" }); return row(q, id);
}

async function remind(q: Queryable, id: string, today: string) {
  const r = await row(q, id); if (!r.assetId) return 0;
  const to = (await usersWithRolesAt(q, ["approver"], r.orgUnitId)).filter((x) => x.id !== r.uploadedById); const ids = to.length ? to.map((x) => x.id) : (await usersWithRolesAt(q, ["dept_admin", "country_admin", "global_admin"], r.orgUnitId)).filter((x) => x.id !== r.uploadedById).map((x) => x.id);
  const left = Math.max(0, Math.round((new Date(r.reviewDue + "T00:00:00Z").getTime() - new Date(today + "T00:00:00Z").getTime()) / 86400000));
  const n = await createAlert(q, { assetId: r.assetId, kind: "licence_review", severity: left <= 5 ? "high" : "medium", message: `Review the uploaded licence: ${r.title}. It is accepted automatically in ${left} day${left === 1 ? "" : "s"} (${r.reviewDue}) if nobody reviews it.`, recipientIds: ids, dedupeBase: `licrev:${id}:${today}`, dueDate: r.reviewDue, forceEmail: true });
  await q.query(`UPDATE licence_requests SET last_reminder_on=$2 WHERE id=$1`, [id, today]); return n;
}
/** Daily: remind approvers about every copy awaiting review, and accept copies that waited 30 days. Safe to run repeatedly. */
export async function runLicenceJobs(q: Queryable, today: string) {
  let reminded = 0, accepted = 0;
  const due = (await q.query<any>(`SELECT id FROM licence_requests WHERE stage='uploaded' AND review_state IN ('pending','rereview') AND review_due <= $1`, [today])).rows;
  for (const d of due) {
    await complete(q, d.id, null, "auto_accepted"); await event(q, d.id, null, "auto_accepted", `Nobody reviewed the copy within ${REVIEW_DAYS} days, so the system accepted it.`);
    await q.query(`INSERT INTO audit_events (actor_email, source, object_type, object_id, action, after) VALUES ('system','job','licence_request',$1,'licence.auto_accepted','{}'::jsonb)`, [d.id]); accepted++;
  }
  const open = (await q.query<any>(`SELECT id FROM licence_requests WHERE stage='uploaded' AND review_state IN ('pending','rereview') AND (last_reminder_on IS NULL OR last_reminder_on < $1)`, [today])).rows;
  for (const o of open) { await remind(q, o.id, today); reminded++; }
  return { reminded, autoAccepted: accepted };
}
