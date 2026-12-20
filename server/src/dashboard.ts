import type { Queryable } from "./db.js";
import { scopeFor, type AuthUser } from "./access.js";

export async function dashboard(q: Queryable, u: AuthUser) {
  const scope = [...(await scopeFor(q, u, "asset.view"))];
  const one = async (sql: string, p: any[] = []) => (await q.query<any>(sql, [scope, ...p])).rows;
  const [totals] = await one(`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE lifecycle='active')::int AS active,
      count(*) FILTER (WHERE lifecycle='pending_review')::int AS "pendingReview",
      count(*) FILTER (WHERE compliance='non_compliant')::int AS "nonCompliant",
      count(*) FILTER (WHERE compliance='at_risk')::int AS "atRisk",
      count(*) FILTER (WHERE lifecycle IN ('active','suspended','transferred') AND expiry_date < CURRENT_DATE)::int AS expired,
      count(*) FILTER (WHERE lifecycle IN ('active','suspended','transferred') AND expiry_date BETWEEN CURRENT_DATE AND CURRENT_DATE+30)::int AS "expiring30",
      count(*) FILTER (WHERE lifecycle='active' AND custodian_id IS NULL)::int AS unassigned
    FROM assets WHERE org_unit_id = ANY($1::uuid[])`);
  const byCompliance = await one(`SELECT compliance AS key, count(*)::int AS n FROM assets WHERE org_unit_id = ANY($1::uuid[]) GROUP BY 1 ORDER BY 2 DESC`);
  const byLifecycle = await one(`SELECT lifecycle AS key, count(*)::int AS n FROM assets WHERE org_unit_id = ANY($1::uuid[]) GROUP BY 1 ORDER BY 2 DESC`);
  const byCategory = await one(`SELECT a.category AS key, c.name AS label, count(*)::int AS n FROM assets a JOIN categories c ON c.id=a.category WHERE a.org_unit_id = ANY($1::uuid[]) GROUP BY 1,2 ORDER BY 3 DESC LIMIT 8`);
  const upcoming = await one(`SELECT id, asset_no AS "assetNo", name, to_char(expiry_date,'YYYY-MM-DD') AS "expiryDate", risk, (expiry_date - CURRENT_DATE)::int AS days
      FROM assets WHERE org_unit_id = ANY($1::uuid[]) AND lifecycle IN ('active','suspended','transferred') AND expiry_date IS NOT NULL AND expiry_date <= CURRENT_DATE + 90 ORDER BY expiry_date LIMIT 10`);
  const [al] = await one(`SELECT count(*)::int AS open FROM alerts al JOIN assets a ON a.id=al.asset_id WHERE a.org_unit_id = ANY($1::uuid[]) AND al.recipient_id=$2 AND al.state='new'`, [u.id]);
  const [pend] = await q.query<any>(`SELECT count(*)::int AS n FROM sync_transactions WHERE user_id=$1 AND state IN ('failed','conflict')`, [u.id]).then((r) => r.rows);
  const [comp] = await one(`SELECT count(*) FILTER (WHERE category='chemical')::int AS chemicals, count(*) FILTER (WHERE category IN ('licence','rent','drivers_licence'))::int AS licences,
      count(*) FILTER (WHERE category NOT IN ('chemical','licence','rent','drivers_licence'))::int AS assets FROM assets WHERE org_unit_id = ANY($1::uuid[])`);
  return { composition: comp, totals, byCompliance, byLifecycle, byCategory, upcoming, myOpenAlerts: al.open, myFailedSync: pend.n };
}
