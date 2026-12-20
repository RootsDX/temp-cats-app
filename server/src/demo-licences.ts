import type { Queryable } from "./db.js";
import { withLicenceStatus } from "./licstatus.js";
import { ensureLicenceCategories } from "./licstatus.js";

const day = 86400000; const iso = (o: number) => new Date(Date.now() + o * day).toISOString().slice(0, 10);
const AUTH = ["NAFDAC", "SON", "NESREA", "State Fire Service", "DPR / NMDPRA", "Factory Inspectorate", "Ministry of Environment"];
/** A handful of licence requests in every stage, built on the client's existing licence assets, so the workflow is visible in a demo. */
export async function seedLicenceRequests(q: Queryable, clientId: string, currency: string, approverId: string | null) {
  await ensureLicenceCategories(q);
  const rows = (await q.query<any>(`SELECT a.id, a.name, a.org_unit_id, a.custodian_id, a.owner_id, a.attrs FROM assets a JOIN org_units o ON o.id=a.org_unit_id WHERE o.client_id=$1 AND a.category='licence' AND a.lifecycle='active' ORDER BY a.asset_no LIMIT 12`, [clientId])).rows;
  const plan: [string, string, string][] = [["requested", "renewal", "regulatory"], ["requested", "new", "equipment_operation"], ["approved", "renewal", "regulatory"], ["approved", "new", "provider"], ["uploaded", "renewal", "regulatory"], ["uploaded", "renewal", "equipment_operation"], ["uploaded", "new", "provider"], ["completed", "renewal", "regulatory"], ["completed", "new", "equipment_operation"], ["completed", "renewal", "provider"], ["rejected", "new", "provider"], ["uploaded", "renewal", "regulatory"]];
  let n = 0;
  for (let i = 0; i < Math.min(rows.length, plan.length); i++) {
    const a = rows[i]; const [stage, kind, cls] = plan[i]; const by = a.custodian_id ?? a.owner_id; if (!by) continue;
    const amount = [150000, 320000, 75000, 1200000, 480000, 95000][i % 6] * (currency === "NGN" ? 1 : 0.001); const evalSt = stage === "completed" ? "passed" : stage === "uploaded" ? "scheduled" : "not_scheduled";
    const daysAgo = [2, 1, 12, 9, 6, 20, 27, 40, 33, 50, 15, 29][i];
    const reviewDue = stage === "uploaded" ? iso(30 - daysAgo) : null;
    const r = (await q.query<any>(`INSERT INTO licence_requests (org_unit_id, asset_id, category, licence_class, kind, title, authority, licence_number, amount, currency, stage, evaluation_date, evaluation_status, licence_status, requested_by, reason,
        decided_by, decided_at, decision_comment, uploaded_by, uploaded_at, issue_date, expiry_date, review_state, review_due, reviewed_by, reviewed_at, created_at)
      VALUES ($1,$2,'licence',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27) RETURNING id`,
      [a.org_unit_id, a.id, cls, kind, `${a.name} ${kind === "renewal" ? "renewal" : "application"}`, AUTH[i % AUTH.length], a.attrs?.licenceNumber ?? null, Math.round(amount), currency, stage,
       evalSt === "not_scheduled" ? null : iso(stage === "completed" ? -daysAgo + 5 : 10), evalSt, evalSt === "passed" ? "completed" : "pending", by, kind === "renewal" ? "Licence is due to expire" : "Needed for new activity",
       stage === "requested" ? null : approverId, stage === "requested" ? null : new Date(Date.now() - (daysAgo - 1) * day).toISOString(), stage === "requested" ? null : stage === "rejected" ? "Duplicate of an existing application" : "Approved within budget",
       ["uploaded", "completed"].includes(stage) ? by : null, ["uploaded", "completed"].includes(stage) ? new Date(Date.now() - (stage === "completed" ? daysAgo - 3 : daysAgo) * day).toISOString() : null,
       ["uploaded", "completed"].includes(stage) ? iso(-daysAgo) : null, ["uploaded", "completed"].includes(stage) ? iso(300 + i * 10) : null,
       stage === "uploaded" ? "pending" : stage === "completed" ? (i === 8 ? "auto_accepted" : "accepted") : null, reviewDue, stage === "completed" && i !== 8 ? approverId : null, stage === "completed" ? new Date(Date.now() - (daysAgo - 5) * day).toISOString() : null, new Date(Date.now() - daysAgo * day).toISOString()])).rows[0];
    await q.query(`INSERT INTO licence_events (request_id, actor_id, event, note, at) VALUES ($1,$2,'requested','Request raised',$3)`, [r.id, by, new Date(Date.now() - daysAgo * day).toISOString()]);
    if (stage !== "requested") await q.query(`INSERT INTO licence_events (request_id, actor_id, event, note, at) VALUES ($1,$2,$3,$4,$5)`, [r.id, approverId, stage === "rejected" ? "rejected" : "approved", stage === "rejected" ? "Duplicate of an existing application" : "Approved within budget", new Date(Date.now() - (daysAgo - 1) * day).toISOString()]);
    if (["uploaded", "completed"].includes(stage)) await q.query(`INSERT INTO licence_events (request_id, actor_id, event, note, at) VALUES ($1,$2,'uploaded','Licence copy uploaded',$3)`, [r.id, by, new Date(Date.now() - (stage === "completed" ? daysAgo - 3 : daysAgo) * day).toISOString()]);
    if (stage === "completed") await q.query(`INSERT INTO licence_events (request_id, actor_id, event, note, at) VALUES ($1,$2,$3,$4,$5)`, [r.id, i === 8 ? null : approverId, i === 8 ? "auto_accepted" : "review_accepted", i === 8 ? "Nobody reviewed the copy within 30 days, so the system accepted it." : "Copy matches the certificate", new Date(Date.now() - (daysAgo - 5) * day).toISOString()]);
    await q.query(`UPDATE assets SET attrs=$2::jsonb WHERE id=$1`, [a.id, JSON.stringify(withLicenceStatus({ ...a.attrs, licenceClass: cls, licenceKind: kind, evaluationStatus: evalSt }))]); n++;
  }
  return n;
}
