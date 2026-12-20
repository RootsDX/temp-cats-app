import { z } from "zod";
import type { Queryable } from "./db.js";
import { scopeFor, type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, forbidden, notFound } from "./errors.js";
import { render, type Col, type OutFormat } from "./tabular.js";
import { storeFile } from "./files.js";
import { enqueueEmail } from "./notify.js";
import * as C from "./chemicals.js";

export interface ReportDef { id: string; title: string; description: string; params?: { key: string; label: string; type: "number"; default: number }[]; cols: Col[]; run: (q: Queryable, u: AuthUser, p: any) => Promise<any[]> }
const sc = async (q: Queryable, u: AuthUser) => [...(await scopeFor(q, u, "asset.view"))];
const D = (c: string) => `to_char(${c},'YYYY-MM-DD')`;
const live = `a.lifecycle IN ('active','suspended','transferred')`;

export const REPORTS: ReportDef[] = [
  { id: "register-summary", title: "Register summary by category", description: "Asset counts per category with active, high-risk and non-compliant totals.",
    cols: [{ key: "category", header: "Category" }, { key: "total", header: "Total" }, { key: "active", header: "Active" }, { key: "highRisk", header: "High / critical risk" }, { key: "nonCompliant", header: "Non-compliant" }],
    run: async (q, u) => (await q.query(`SELECT category, count(*)::int AS total, count(*) FILTER (WHERE lifecycle='active')::int AS active, count(*) FILTER (WHERE risk IN ('high','critical'))::int AS "highRisk", count(*) FILTER (WHERE compliance='non_compliant')::int AS "nonCompliant" FROM assets a WHERE org_unit_id = ANY($1::uuid[]) GROUP BY category ORDER BY category`, [await sc(q, u)])).rows },
  { id: "compliance-gaps", title: "Compliance gaps", description: "Live assets that are non-compliant or at risk, with their evidence state.",
    cols: [{ key: "assetNo", header: "Asset no." }, { key: "name", header: "Name", width: 30 }, { key: "unit", header: "Unit" }, { key: "risk", header: "Risk" }, { key: "compliance", header: "Compliance" }, { key: "evidenceState", header: "Evidence" }, { key: "expiryDate", header: "Expiry" }],
    run: async (q, u) => (await q.query(`SELECT a.asset_no AS "assetNo", a.name, ou.name AS unit, a.risk, a.compliance, a.evidence_state AS "evidenceState", ${D("a.expiry_date")} AS "expiryDate" FROM assets a JOIN org_units ou ON ou.id=a.org_unit_id WHERE a.org_unit_id = ANY($1::uuid[]) AND ${live} AND a.compliance IN ('non_compliant','at_risk') ORDER BY a.compliance, a.risk DESC, a.asset_no`, [await sc(q, u)])).rows },
  { id: "expiring", title: "Expired and expiring assets", description: "Licences, certificates and stock expiring within the chosen number of days (expired ones are always included).",
    params: [{ key: "days", label: "Within days", type: "number", default: 90 }],
    cols: [{ key: "assetNo", header: "Asset no." }, { key: "name", header: "Name", width: 30 }, { key: "unit", header: "Unit" }, { key: "custodian", header: "Custodian" }, { key: "expiryDate", header: "Expiry" }, { key: "daysLeft", header: "Days left" }],
    run: async (q, u, p) => (await q.query(`SELECT a.asset_no AS "assetNo", a.name, ou.name AS unit, cu.name AS custodian, ${D("a.expiry_date")} AS "expiryDate", (a.expiry_date - CURRENT_DATE)::int AS "daysLeft" FROM assets a JOIN org_units ou ON ou.id=a.org_unit_id LEFT JOIN users cu ON cu.id=a.custodian_id WHERE a.org_unit_id = ANY($1::uuid[]) AND ${live} AND a.expiry_date IS NOT NULL AND a.expiry_date <= CURRENT_DATE + $2::int ORDER BY a.expiry_date`, [await sc(q, u), p.days])).rows },
  { id: "maintenance-overdue", title: "Overdue maintenance", description: "Open work orders past their due date.",
    cols: [{ key: "assetNo", header: "Asset no." }, { key: "assetName", header: "Asset", width: 28 }, { key: "title", header: "Work order", width: 30 }, { key: "priority", header: "Priority" }, { key: "dueDate", header: "Due" }, { key: "assignee", header: "Assignee" }],
    run: async (q, u) => (await q.query(`SELECT a.asset_no AS "assetNo", a.name AS "assetName", w.title, w.priority, ${D("w.due_date")} AS "dueDate", us.name AS assignee FROM work_orders w JOIN assets a ON a.id=w.asset_id LEFT JOIN users us ON us.id=w.assignee_id WHERE a.org_unit_id = ANY($1::uuid[]) AND w.status IN ('open','in_progress') AND w.due_date < CURRENT_DATE ORDER BY w.due_date`, [await sc(q, u)])).rows },
  { id: "chemical-stock", title: "Chemical stock position", description: "Current balance against reorder level for every live chemical asset.",
    cols: [{ key: "assetNo", header: "Asset no." }, { key: "name", header: "Name", width: 28 }, { key: "unit", header: "Unit" }, { key: "location", header: "Location" }, { key: "hazardClass", header: "Hazard" }, { key: "balance", header: "Balance" }, { key: "unitOfMeasure", header: "UoM" }, { key: "reorderLevel", header: "Reorder level" }, { key: "stock", header: "Stock" }],
    run: async (q, u) => C.stockOverview(q, u) },
  { id: "custody", title: "Custody by person", description: "Assets held by each custodian, with high-risk counts.",
    cols: [{ key: "custodian", header: "Custodian", width: 26 }, { key: "assets", header: "Assets" }, { key: "highRisk", header: "High / critical risk" }, { key: "nonCompliant", header: "Non-compliant" }],
    run: async (q, u) => (await q.query(`SELECT COALESCE(cu.name,'(unassigned)') AS custodian, count(*)::int AS assets, count(*) FILTER (WHERE a.risk IN ('high','critical'))::int AS "highRisk", count(*) FILTER (WHERE a.compliance='non_compliant')::int AS "nonCompliant" FROM assets a LEFT JOIN users cu ON cu.id=a.custodian_id WHERE a.org_unit_id = ANY($1::uuid[]) AND ${live} GROUP BY cu.name ORDER BY 2 DESC`, [await sc(q, u)])).rows },
  { id: "access-review", title: "Access review", description: "Every user with each role and scope, last sign-in, two-factor and status, for periodic recertification.",
    cols: [{ key: "name", header: "Name", width: 24 }, { key: "email", header: "Email", width: 30 }, { key: "status", header: "Status" }, { key: "role", header: "Role" }, { key: "scope", header: "Scope", width: 24 }, { key: "from", header: "From" }, { key: "to", header: "To" }, { key: "mfa", header: "Two-factor" }, { key: "lastLogin", header: "Last sign-in" }],
    run: async (q, u) => { const s = [...(await scopeFor(q, u, "user.manage"))]; if (!s.length) return []; return (await q.query(`SELECT us.name, us.email, us.status, ra.role, ou.name AS scope, ${D("ra.effective_from")} AS "from", ${D("ra.effective_to")} AS "to", CASE WHEN us.mfa_enabled THEN 'On' ELSE 'Off' END AS mfa,
        COALESCE(to_char((SELECT max(at) FROM audit_events e WHERE e.actor_id=us.id AND e.action='auth.login'),'YYYY-MM-DD'),'never') AS "lastLogin"
      FROM role_assignments ra JOIN users us ON us.id=ra.user_id JOIN org_units ou ON ou.id=ra.scope_unit_id WHERE NOT us.is_service AND ra.scope_unit_id = ANY($1::uuid[]) ORDER BY us.name, ra.role`, [s])).rows; } },
  { id: "open-alerts", title: "Open alerts", description: "Alerts not yet resolved, by severity and age.",
    cols: [{ key: "assetNo", header: "Asset no." }, { key: "kind", header: "Kind" }, { key: "severity", header: "Severity" }, { key: "message", header: "Message", width: 50 }, { key: "state", header: "State" }, { key: "level", header: "Escalation level" }, { key: "recipient", header: "Recipient" }],
    run: async (q, u) => (await q.query(`SELECT a.asset_no AS "assetNo", al.kind, al.severity, al.message, al.state, al.level, us.name AS recipient FROM alerts al JOIN assets a ON a.id=al.asset_id JOIN users us ON us.id=al.recipient_id WHERE a.org_unit_id = ANY($1::uuid[]) AND al.state <> 'resolved' ORDER BY al.level DESC, al.created_at DESC LIMIT 2000`, [await sc(q, u)])).rows },
  { id: "disposal-decommission", title: "Disposal and decommission register", description: "Chemical disposals and decommissioned assets with their references.",
    cols: [{ key: "kind", header: "Record" }, { key: "assetNo", header: "Asset no." }, { key: "name", header: "Name", width: 28 }, { key: "method", header: "Method" }, { key: "detail", header: "Detail", width: 30 }, { key: "reference", header: "Manifest / reference" }, { key: "on", header: "Date" }],
    run: async (q, u) => { const s = await sc(q, u);
      const d = (await q.query(`SELECT 'Disposal' AS kind, a.asset_no AS "assetNo", a.name, d.method, d.quantity::text || ' ' || d.unit || ' · ' || d.state AS detail, d.manifest_ref AS reference, ${D("d.created_at")} AS "on" FROM disposals d JOIN assets a ON a.id=d.asset_id WHERE a.org_unit_id = ANY($1::uuid[])`, [s])).rows;
      const r = (await q.query(`SELECT 'Decommission' AS kind, a.asset_no AS "assetNo", a.name, r.method, COALESCE(r.notes,'') AS detail, r.reference, ${D("r.decommissioned_on")} AS "on" FROM decommission_records r JOIN assets a ON a.id=r.asset_id WHERE a.org_unit_id = ANY($1::uuid[])`, [s])).rows;
      return [...d, ...r].sort((x: any, y: any) => String(y.on).localeCompare(String(x.on))); } },
];
const find = (id: string) => REPORTS.find((r) => r.id === id) ?? (() => { throw notFound("Unknown report"); })();
export const libraryList = () => REPORTS.map(({ run, ...r }) => r);
const cleanParams = (def: ReportDef, raw: any) => Object.fromEntries((def.params ?? []).map((p) => { const n = Number(raw?.[p.key] ?? p.default); if (!Number.isInteger(n) || n < 0 || n > 3650) throw bad(`${p.label} must be a whole number between 0 and 3650.`); return [p.key, n]; }));

export async function runReport(q: Queryable, u: AuthUser, id: string, raw: any) {
  const def = find(id); const params = cleanParams(def, raw); const rows = await def.run(q, u, params);
  return { id: def.id, title: def.title, cols: def.cols, params, rows, generatedAt: new Date().toISOString() };
}
export async function renderReport(q: Queryable, u: AuthUser, id: string, raw: any, fmt: OutFormat, log = true) {
  if (!(await scopeFor(q, u, "export")).size) throw forbidden("Downloads are not part of your role.");
  const r = await runReport(q, u, id, raw);
  if (log) await audit(q, u, { objectType: "export", action: `export.report.${id}.${fmt}`, after: { rows: r.rows.length, params: r.params } });
  return { ...(await render(fmt, r.title, r.cols, r.rows)), rows: r.rows.length, title: r.title };
}

// saved filters
export async function listSaved(q: Queryable, u: AuthUser) { return (await q.query(`SELECT id, report_id AS "reportId", name, params FROM saved_reports WHERE user_id=$1 ORDER BY name`, [u.id])).rows; }
export async function saveFilter(q: Queryable, u: AuthUser, raw: unknown) {
  const i = z.object({ reportId: z.string(), name: z.string().trim().min(2).max(80), params: z.record(z.string(), z.any()).default({}) }).parse(raw); const def = find(i.reportId);
  return (await q.query<any>(`INSERT INTO saved_reports (user_id,report_id,name,params) VALUES ($1,$2,$3,$4::jsonb) RETURNING id`, [u.id, i.reportId, i.name, JSON.stringify(cleanParams(def, i.params))])).rows[0];
}
export async function deleteSaved(q: Queryable, u: AuthUser, id: string) { const r = await q.query<any>(`DELETE FROM saved_reports WHERE id=$1 AND user_id=$2 RETURNING id`, [id, u.id]); if (!r.rows.length) throw notFound("Saved report not found"); return { ok: true }; }

// schedules
const next = (from: string, f: string) => { const d = new Date(from + "T00:00:00Z"); if (f === "daily") d.setUTCDate(d.getUTCDate() + 1); else if (f === "weekly") d.setUTCDate(d.getUTCDate() + 7); else d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 10); };
export async function listSchedules(q: Queryable, u: AuthUser) { return (await q.query(`SELECT id, report_id AS "reportId", params, format, frequency, ${D("next_run")} AS "nextRun", last_run AS "lastRun", active FROM report_schedules WHERE user_id=$1 ORDER BY created_at DESC`, [u.id])).rows; }
export async function createSchedule(q: Queryable, u: AuthUser, raw: unknown, today: string) {
  if (!(await scopeFor(q, u, "export")).size) throw forbidden("Scheduled reports need the download permission.");
  const i = z.object({ reportId: z.string(), params: z.record(z.string(), z.any()).default({}), format: z.enum(["csv", "xlsx", "pdf"]), frequency: z.enum(["daily", "weekly", "monthly"]) }).parse(raw); const def = find(i.reportId);
  const r = (await q.query<any>(`INSERT INTO report_schedules (user_id,report_id,params,format,frequency,next_run) VALUES ($1,$2,$3::jsonb,$4,$5,$6) RETURNING id`, [u.id, i.reportId, JSON.stringify(cleanParams(def, i.params)), i.format, i.frequency, next(today, "daily")])).rows[0];
  await audit(q, u, { objectType: "report_schedule", objectId: r.id, action: "report.schedule_created", after: i }); return r;
}
export async function toggleSchedule(q: Queryable, u: AuthUser, id: string, active: boolean) { const r = await q.query<any>(`UPDATE report_schedules SET active=$3 WHERE id=$1 AND user_id=$2 RETURNING id`, [id, u.id, active]); if (!r.rows.length) throw notFound("Schedule not found"); return { ok: true }; }
export async function deleteSchedule(q: Queryable, u: AuthUser, id: string) { const r = await q.query<any>(`DELETE FROM report_schedules WHERE id=$1 AND user_id=$2 RETURNING id`, [id, u.id]); if (!r.rows.length) throw notFound("Schedule not found"); return { ok: true }; }
export async function listRuns(q: Queryable, u: AuthUser) { return (await q.query(`SELECT id, report_id AS "reportId", file_id AS "fileId", row_count AS "rowCount", error, created_at AS "createdAt" FROM report_runs WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50`, [u.id])).rows; }

/** Runs each due schedule as its owner (so scope is theirs), stores the file and emails a link. One failing schedule never blocks the others. */
export async function runDueSchedules(q: Queryable, today: string, loadUser: (q: Queryable, id: string) => Promise<AuthUser | null>) {
  const due = (await q.query<any>(`SELECT id, user_id AS "userId", report_id AS "reportId", params, format, frequency FROM report_schedules WHERE active AND next_run <= $1::date ORDER BY next_run`, [today])).rows; let ran = 0;
  for (const s of due) {
    await q.query(`SAVEPOINT rs`);
    try {
      const u = await loadUser(q, s.userId); if (!u) { await q.query(`UPDATE report_schedules SET active=false WHERE id=$1`, [s.id]); await q.query(`RELEASE SAVEPOINT rs`); continue; }
      const out = await renderReport(q, u, s.reportId, s.params, s.format, false);
      const name = `${s.reportId}-${today}.${out.ext}`;
      const fileId = await storeFile(q, { name, ext: out.ext, mime: out.mime, size: out.body.length, kind: "report" }, out.body, { purpose: "report", userId: u.id });
      await q.query(`INSERT INTO report_runs (schedule_id,user_id,report_id,file_id,row_count) VALUES ($1,$2,$3,$4,$5)`, [s.id, u.id, s.reportId, fileId, out.rows]);
      await enqueueEmail(q, u.email, `CATS scheduled report: ${out.title}`, `Your ${s.frequency} report "${out.title}" is ready (${out.rows} rows). Sign in to CATS → Reports → Delivered reports to download ${name}.`, u.id);
      await audit(q, u, { objectType: "report_schedule", objectId: s.id, action: "report.scheduled_run", after: { rows: out.rows, format: s.format } });
      await q.query(`UPDATE report_schedules SET last_run=now(), next_run=$2::date WHERE id=$1`, [s.id, next(today, s.frequency)]); await q.query(`RELEASE SAVEPOINT rs`); ran++;
    } catch (e: any) {
      await q.query(`ROLLBACK TO SAVEPOINT rs`);
      await q.query(`INSERT INTO report_runs (schedule_id,user_id,report_id,error) VALUES ($1,$2,$3,$4)`, [s.id, s.userId, s.reportId, String(e.message).slice(0, 300)]);
      await q.query(`UPDATE report_schedules SET next_run=$2::date WHERE id=$1`, [s.id, next(today, s.frequency)]);
    }
  }
  return ran;
}
