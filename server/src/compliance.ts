import type { Queryable } from "./db.js";
import { createAlert, usersWithRolesAt } from "./alerts.js";

const RANK: Record<string, number> = { compliant: 0, not_applicable: 0, not_assessed: 1, due_for_review: 2, at_risk: 3, non_compliant: 4 };

/** Compliance is derived from mandatory obligations and verified, unexpired evidence (BR-010). */
export async function recomputeCompliance(q: Queryable, assetId: string, today = new Date().toISOString().slice(0, 10)) {
  const a = (await q.query<any>(
    `SELECT a.id, a.asset_no, a.name, a.org_unit_id, a.owner_id, a.compliance, a.lifecycle, to_char(a.expiry_date,'YYYY-MM-DD') AS expiry, c.requires_expiry
     FROM assets a JOIN categories c ON c.id=a.category WHERE a.id=$1`, [assetId])).rows[0];
  if (!a) return null;
  const obs = (await q.query<any>(
    `SELECT o.id, o.name, o.mandatory, o.grace_days, o.created_at::date::text AS created FROM obligations o WHERE o.asset_id=$1`, [assetId])).rows;
  const ev = (await q.query<any>(
    `SELECT obligation_id, verification_state, to_char(expiry_date,'YYYY-MM-DD') AS expiry FROM evidence WHERE asset_id=$1 AND superseded=false`, [assetId])).rows;
  const exc = (await q.query<any>(`SELECT severity FROM compliance_exceptions WHERE asset_id=$1 AND status<>'closed'`, [assetId])).rows;

  const exempt = new Set((await q.query<any>(`SELECT obligation_id FROM compliance_exemptions WHERE asset_id=$1 AND status='approved' AND effective_from <= $2::date AND review_date >= $2::date`, [assetId, today])).rows.map((r) => r.obligation_id));
  let unsatisfied = 0, overdueGrace = false, anyExpired = false, anyRejected = false, anyPending = false, anyVerified = false;
  for (const o of obs.filter((x) => x.mandatory && !exempt.has(x.id))) {
    const mine = ev.filter((e) => e.obligation_id === o.id);
    const ok = mine.some((e) => e.verification_state === "verified" && (!e.expiry || e.expiry >= today));
    if (mine.some((e) => e.verification_state === "verified" && e.expiry && e.expiry < today)) anyExpired = true;
    if (mine.some((e) => e.verification_state === "rejected")) anyRejected = true;
    if (mine.some((e) => e.verification_state === "pending_verification")) anyPending = true;
    if (mine.some((e) => e.verification_state === "verified")) anyVerified = true;
    if (!ok) {
      unsatisfied++;
      const age = Math.round((Date.parse(today) - Date.parse(o.created)) / 86400000);
      if (age > o.grace_days) overdueGrace = true;
    }
  }
  let state = "not_assessed";
  if (obs.filter((x) => x.mandatory).length) state = unsatisfied === 0 ? "compliant" : overdueGrace ? "non_compliant" : "at_risk";
  if (a.requires_expiry && a.expiry && a.expiry < today && ["active", "suspended", "transferred"].includes(a.lifecycle)) state = "non_compliant";
  if (exc.some((e) => ["high", "critical"].includes(e.severity)) && RANK[state] < RANK.at_risk) state = "at_risk";

  const evState = !obs.length ? "missing" : anyRejected ? "rejected" : anyExpired ? "expired" : unsatisfied === 0 ? "verified" : anyPending ? "pending_verification" : anyVerified ? "uploaded" : "missing";
  await q.query(`UPDATE assets SET compliance=$2, evidence_state=$3 WHERE id=$1`, [assetId, state, evState]);

  if (["active", "suspended", "transferred"].includes(a.lifecycle) && state !== a.compliance && RANK[state] >= RANK.at_risk && RANK[state] > RANK[a.compliance]) {
    const officers = await usersWithRolesAt(q, ["compliance"], a.org_unit_id);
    const recips = [...officers.map((o) => o.id), ...(a.owner_id ? [a.owner_id] : [])];
    await createAlert(q, { assetId, kind: "compliance", severity: state === "non_compliant" ? "high" : "medium",
      message: `${a.asset_no} ${a.name} is now ${state.replace("_", "-")}`, recipientIds: recips, dedupeBase: `compliance:${assetId}:${state}:${today}` });
  }
  return { state, evidenceState: evState, changed: state !== a.compliance };
}
