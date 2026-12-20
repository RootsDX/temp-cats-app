import type { Queryable } from "./db.js";
import { scopeFor, descendants, type AuthUser } from "./access.js";
import { VISIBLE } from "./categories.js";

export interface AnalyticsFilter { unitId?: string; category?: string; risk?: string; months?: number }
/**
 * Analytics for the dashboard page. Everything is limited to the units the person may see (asset.view), then narrowed by the filters.
 * Returns plain numbers; the client draws the charts.
 */
export async function analytics(q: Queryable, u: AuthUser, f: AnalyticsFilter) {
  let scope = [...(await scopeFor(q, u, "asset.view"))];
  if (f.unitId) { const d = new Set(await descendants(q, [f.unitId])); scope = scope.filter((x) => d.has(x)); }
  const months = Math.min(24, Math.max(3, Number(f.months) || 12));
  const cat = f.category || null, risk = ["low", "medium", "high", "critical"].includes(String(f.risk)) ? String(f.risk) : null;
  const base = `a.org_unit_id = ANY($1::uuid[]) AND ($2::text IS NULL OR a.category=$2) AND ($3::text IS NULL OR a.risk=$3)`;
  const P = [scope, cat, risk];
  const rows = async (sql: string, extra: any[] = []) => (await q.query<any>(sql, [...P, ...extra])).rows;
  const one = async (sql: string, extra: any[] = []) => (await rows(sql, extra))[0];
  const live = `a.lifecycle IN ('active','suspended','transferred')`;

  const kpi = await one(`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE ${live})::int AS "inService",
      count(*) FILTER (WHERE a.risk='critical' AND ${live})::int AS "criticalInService",
      count(*) FILTER (WHERE ${live} AND a.compliance='compliant')::int AS compliant,
      count(*) FILTER (WHERE ${live} AND a.compliance IN ('non_compliant','at_risk'))::int AS "needAttention",
      count(*) FILTER (WHERE ${live} AND a.expiry_date < CURRENT_DATE)::int AS expired,
      count(*) FILTER (WHERE ${live} AND a.expiry_date BETWEEN CURRENT_DATE AND CURRENT_DATE+30)::int AS "expiring30",
      count(*) FILTER (WHERE a.lifecycle='pending_review')::int AS "pendingReview",
      count(*) FILTER (WHERE ${live} AND a.custodian_id IS NULL)::int AS unassigned,
      count(*) FILTER (WHERE ${live} AND a.evidence_state<>'complete' AND a.evidence_state<>'verified')::int AS "evidenceGaps"
    FROM assets a WHERE ${base}`);
  const compliancePct = kpi.inService ? Math.round((kpi.compliant / kpi.inService) * 1000) / 10 : null;

  const by = (col: string, extraWhere = "") => rows(`SELECT COALESCE(NULLIF(${col}::text,''),'unknown') AS key, count(*)::int AS n FROM assets a WHERE ${base} ${extraWhere} GROUP BY 1 ORDER BY 2 DESC`);
  const [byLifecycle, byCompliance, byRisk, byCondition, byEvidence] = await Promise.all([by("a.lifecycle"), by("a.compliance", `AND ${live}`), by("a.risk"), by("a.condition", `AND ${live}`), by("a.evidence_state", `AND ${live}`)]);
  const byCategory = await rows(`SELECT c.name AS key, count(*)::int AS n, count(*) FILTER (WHERE a.compliance='compliant')::int AS compliant, count(*) FILTER (WHERE a.compliance IN ('non_compliant','at_risk'))::int AS attention
      FROM assets a JOIN categories c ON c.id=a.category WHERE ${base} GROUP BY c.name ORDER BY n DESC LIMIT 12`);
  const byUnit = await rows(`SELECT o.name AS key, count(*)::int AS n, count(*) FILTER (WHERE a.compliance='compliant')::int AS compliant, count(*) FILTER (WHERE a.compliance IN ('non_compliant','at_risk'))::int AS attention,
      count(*) FILTER (WHERE a.risk IN ('high','critical'))::int AS "highRisk" FROM assets a JOIN org_units o ON o.id=a.org_unit_id WHERE ${base} GROUP BY o.name ORDER BY n DESC LIMIT 15`);
  // Risk x compliance matrix for in-service assets
  const matrix = await rows(`SELECT a.risk AS risk, a.compliance AS compliance, count(*)::int AS n FROM assets a WHERE ${base} AND ${live} GROUP BY 1,2`);

  // Expiry outlook by month (next 12 months) and overdue
  const expiry = await rows(`SELECT to_char(date_trunc('month', a.expiry_date),'YYYY-MM') AS month, count(*)::int AS n, count(*) FILTER (WHERE a.risk IN ('high','critical'))::int AS "highRisk"
      FROM assets a WHERE ${base} AND ${live} AND a.expiry_date >= date_trunc('month', CURRENT_DATE) AND a.expiry_date < date_trunc('month', CURRENT_DATE) + interval '12 months' GROUP BY 1 ORDER BY 1`);
  // Asset age of in-service assets (by registration date) in bands
  const age = await rows(`SELECT CASE WHEN age < 365 THEN 'Under 1 year' WHEN age < 365*3 THEN '1 to 3 years' WHEN age < 365*5 THEN '3 to 5 years' WHEN age < 365*10 THEN '5 to 10 years' ELSE 'Over 10 years' END AS key, count(*)::int AS n
      FROM (SELECT (CURRENT_DATE - a.created_at::date) AS age FROM assets a WHERE ${base} AND ${live}) t GROUP BY 1`);
  const order = ["Under 1 year", "1 to 3 years", "3 to 5 years", "5 to 10 years", "Over 10 years"];
  const ageBands = order.map((k) => ({ key: k, n: age.find((x: any) => x.key === k)?.n ?? 0 }));

  // Monthly trends (last N months): registrations, alerts raised, work orders completed, transfers
  const series = (sql: string) => rows(sql, [months]);
  const registered = await series(`SELECT to_char(date_trunc('month', a.created_at),'YYYY-MM') AS month, count(*)::int AS n FROM assets a WHERE ${base} AND a.created_at >= date_trunc('month', CURRENT_DATE) - ($4::int - 1) * interval '1 month' GROUP BY 1`);
  const alertsRaised = await series(`SELECT to_char(date_trunc('month', al.created_at),'YYYY-MM') AS month, count(*)::int AS raised, count(*) FILTER (WHERE al.state='resolved')::int AS resolved
      FROM alerts al JOIN assets a ON a.id=al.asset_id WHERE ${base} AND al.created_at >= date_trunc('month', CURRENT_DATE) - ($4::int - 1) * interval '1 month' GROUP BY 1`);
  const woDone = await series(`SELECT to_char(date_trunc('month', w.completed_at),'YYYY-MM') AS month, count(*)::int AS n FROM work_orders w JOIN assets a ON a.id=w.asset_id WHERE ${base} AND w.status='completed' AND w.completed_at >= date_trunc('month', CURRENT_DATE) - ($4::int - 1) * interval '1 month' GROUP BY 1`);
  const transfersM = await series(`SELECT to_char(date_trunc('month', t.created_at),'YYYY-MM') AS month, count(*)::int AS n FROM transfers t JOIN assets a ON a.id=t.asset_id WHERE ${base} AND t.created_at >= date_trunc('month', CURRENT_DATE) - ($4::int - 1) * interval '1 month' GROUP BY 1`);
  const monthKeys: string[] = (await q.query<any>(`SELECT to_char(date_trunc('month', CURRENT_DATE) - (g * interval '1 month'),'YYYY-MM') AS m FROM generate_series($1::int - 1, 0, -1) g`, [months])).rows.map((r) => r.m);
  const fill = (src: any[], key: string) => monthKeys.map((m) => Number(src.find((x) => x.month === m)?.[key] ?? 0));
  const trends = { months: monthKeys, registered: fill(registered, "n"), alertsRaised: fill(alertsRaised, "raised"), alertsResolved: fill(alertsRaised, "resolved"), workOrdersCompleted: fill(woDone, "n"), transfers: fill(transfersM, "n") };

  // Alerts now
  const alertsNow = await rows(`SELECT al.kind AS key, count(*) FILTER (WHERE al.state='new')::int AS "new", count(*) FILTER (WHERE al.state='acknowledged')::int AS acknowledged FROM alerts al JOIN assets a ON a.id=al.asset_id WHERE ${base} AND al.state<>'resolved' GROUP BY 1 ORDER BY 2 DESC`);
  const resolveTime = await one(`SELECT COALESCE(round(avg(extract(epoch FROM (al.resolved_at - al.created_at))/86400)::numeric,1),0)::float AS "avgDays" FROM alerts al JOIN assets a ON a.id=al.asset_id WHERE ${base} AND al.state='resolved' AND al.resolved_at >= CURRENT_DATE - 180`);

  // Maintenance
  const mnt = await one(`SELECT count(*) FILTER (WHERE p.active AND p.next_due < CURRENT_DATE)::int AS "plansOverdue", count(*) FILTER (WHERE p.active AND p.next_due BETWEEN CURRENT_DATE AND CURRENT_DATE+30)::int AS "plansDue30", count(*) FILTER (WHERE p.active)::int AS plans
      FROM maintenance_plans p JOIN assets a ON a.id=p.asset_id WHERE ${base}`);
  const wo = await rows(`SELECT w.status AS key, count(*)::int AS n FROM work_orders w JOIN assets a ON a.id=w.asset_id WHERE ${base} GROUP BY 1 ORDER BY 2 DESC`);
  const woTimely = await one(`SELECT count(*) FILTER (WHERE w.completed_at::date <= w.due_date)::int AS "onTime", count(*)::int AS done FROM work_orders w JOIN assets a ON a.id=w.asset_id WHERE ${base} AND w.status='completed' AND w.due_date IS NOT NULL AND w.completed_at >= CURRENT_DATE - 365`);
  const woOverdue = await one(`SELECT count(*)::int AS n FROM work_orders w JOIN assets a ON a.id=w.asset_id WHERE ${base} AND w.status IN ('open','in_progress') AND w.due_date < CURRENT_DATE`);

  // Exceptions and approvals and transfers
  const exceptions = await rows(`SELECT e.severity AS key, count(*)::int AS n FROM compliance_exceptions e JOIN assets a ON a.id=e.asset_id WHERE ${base} AND e.status<>'closed' GROUP BY 1`);
  const transferStates = await rows(`SELECT t.state AS key, count(*)::int AS n FROM transfers t JOIN assets a ON a.id=t.asset_id WHERE ${base} AND t.created_at >= CURRENT_DATE - 365 GROUP BY 1 ORDER BY 2 DESC`);

  // Chemicals: net movement by type, last N months
  const chem = await rows(`SELECT ct.type AS key, count(*)::int AS n FROM chemical_transactions ct JOIN assets a ON a.id=ct.asset_id WHERE ${base} AND ct.at >= date_trunc('month', CURRENT_DATE) - ($4::int - 1) * interval '1 month' GROUP BY 1 ORDER BY 2 DESC`, [months]);

  // Top assets needing attention
  const attention = await rows(`SELECT a.id, a.asset_no AS "assetNo", a.name, a.risk, a.compliance, to_char(a.expiry_date,'YYYY-MM-DD') AS "expiryDate", o.name AS unit,
      (SELECT count(*) FROM alerts al WHERE al.asset_id=a.id AND al.state<>'resolved')::int AS "openAlerts"
    FROM assets a JOIN org_units o ON o.id=a.org_unit_id WHERE ${base} AND ${live} AND (a.compliance IN ('non_compliant','at_risk') OR a.expiry_date < CURRENT_DATE + 30)
    ORDER BY CASE a.risk WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, a.expiry_date NULLS LAST LIMIT 12`);

  const cats = (await q.query<any>(`SELECT c.id, c.name FROM categories c WHERE ${VISIBLE} ORDER BY c.name`, [(u as any).clientId ?? null])).rows;
  return {
    generatedAt: new Date().toISOString(), filter: { unitId: f.unitId ?? null, category: cat, risk, months },
    kpi: { ...kpi, compliancePct, workOrdersOnTimePct: woTimely.done ? Math.round((woTimely.onTime / woTimely.done) * 1000) / 10 : null, workOrdersOverdue: woOverdue.n, avgAlertResolveDays: resolveTime.avgDays, ...mnt },
    byLifecycle, byCompliance, byRisk, byCondition, byEvidence, byCategory, byUnit, matrix, expiry, ageBands, trends, alertsNow, workOrders: wo, exceptions, transferStates, chemicalMovements: chem, attention, categories: cats,
  };
}
