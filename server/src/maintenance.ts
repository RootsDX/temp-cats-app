import { z } from "zod";
import type { Queryable } from "./db.js";
import { descendants, require_, scopeFor, type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, conflict, forbidden, notFound } from "./errors.js";
import { getAsset } from "./assets.js";
import { createAlert, resolveAlerts } from "./alerts.js";
import { getAlertSettings } from "./notify.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const KIND = z.enum(["inspection", "maintenance", "calibration"]);
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

async function assignable(q: Queryable, userId: string | null | undefined, unitId: string) {
  if (!userId) return;
  const u = (await q.query<any>(`SELECT status FROM users WHERE id=$1`, [userId])).rows[0]; if (!u || u.status !== "active") throw bad("Assignee must be an active user.");
  const roots = (await q.query<any>(`SELECT scope_unit_id FROM role_assignments WHERE user_id=$1`, [userId])).rows.map((r) => r.scope_unit_id);
  if (!(await descendants(q, roots)).includes(unitId)) throw bad("Assignee has no access to this asset's unit.");
}

const PlanIn = z.object({ title: z.string().trim().min(3).max(150), kind: KIND, intervalDays: z.number().int().min(1).max(3650), nextDue: date, assigneeId: z.string().uuid().nullable().optional() });
export async function createPlan(q: Queryable, u: AuthUser, assetId: string, raw: unknown) {
  const i = PlanIn.parse(raw); const a = await getAsset(q, u, assetId);
  await require_(q, u, "maintenance.manage", a.orgUnitId);
  if (["retired", "archived"].includes(a.lifecycle)) throw conflict("Retired assets cannot have plans.");
  await assignable(q, i.assigneeId, a.orgUnitId);
  const r = (await q.query<any>(`INSERT INTO maintenance_plans (asset_id,title,kind,interval_days,next_due,assignee_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [assetId, i.title, i.kind, i.intervalDays, i.nextDue, i.assigneeId ?? null, u.id])).rows[0];
  await audit(q, u, { objectType: "asset", objectId: assetId, unitId: a.orgUnitId, action: "plan.created", after: i }); return r;
}
export async function updatePlan(q: Queryable, u: AuthUser, id: string, raw: unknown) {
  const i = PlanIn.partial().extend({ active: z.boolean().optional() }).parse(raw);
  const p = (await q.query<any>(`SELECT * FROM maintenance_plans WHERE id=$1`, [id])).rows[0]; if (!p) throw notFound("Plan not found");
  const a = await getAsset(q, u, p.asset_id); await require_(q, u, "maintenance.manage", a.orgUnitId);
  if (i.assigneeId !== undefined) await assignable(q, i.assigneeId, a.orgUnitId);
  await q.query(`UPDATE maintenance_plans SET title=COALESCE($2,title), kind=COALESCE($3,kind), interval_days=COALESCE($4,interval_days), next_due=COALESCE($5,next_due), assignee_id = CASE WHEN $6::boolean THEN $7::uuid ELSE assignee_id END, active=COALESCE($8,active) WHERE id=$1`,
    [id, i.title ?? null, i.kind ?? null, i.intervalDays ?? null, i.nextDue ?? null, i.assigneeId !== undefined, i.assigneeId ?? null, i.active ?? null]);
  await audit(q, u, { objectType: "asset", objectId: p.asset_id, unitId: a.orgUnitId, action: "plan.updated", after: i }); return { ok: true };
}
export async function listPlans(q: Queryable, u: AuthUser, assetId?: string) {
  const scope = [...(await scopeFor(q, u, "asset.view"))];
  return (await q.query<any>(`SELECT p.id, p.asset_id AS "assetId", a.asset_no AS "assetNo", a.name AS "assetName", p.title, p.kind, p.interval_days AS "intervalDays", to_char(p.next_due,'YYYY-MM-DD') AS "nextDue", p.active, p.assignee_id AS "assigneeId", us.name AS "assigneeName",
      EXISTS (SELECT 1 FROM work_orders w WHERE w.plan_id=p.id AND w.status IN ('open','in_progress')) AS "hasOpenOrder"
    FROM maintenance_plans p JOIN assets a ON a.id=p.asset_id LEFT JOIN users us ON us.id=p.assignee_id WHERE a.org_unit_id = ANY($1::uuid[]) AND ($2::uuid IS NULL OR p.asset_id=$2::uuid) ORDER BY p.active DESC, p.next_due`, [scope, assetId ?? null])).rows;
}

const WoIn = z.object({ title: z.string().trim().min(3).max(150), kind: KIND, priority: z.enum(["low", "medium", "high", "critical"]).default("medium"), dueDate: date.optional().nullable(), assigneeId: z.string().uuid().nullable().optional() });
export async function createWorkOrder(q: Queryable, u: AuthUser, assetId: string, raw: unknown) {
  const i = WoIn.parse(raw); const a = await getAsset(q, u, assetId);
  await require_(q, u, "maintenance.manage", a.orgUnitId);
  if (["retired", "archived"].includes(a.lifecycle)) throw conflict("Retired assets cannot have work orders.");
  const as_ = i.assigneeId ?? a.custodianId ?? null; await assignable(q, as_, a.orgUnitId);
  const r = (await q.query<any>(`INSERT INTO work_orders (asset_id,title,kind,priority,assignee_id,due_date,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [assetId, i.title, i.kind, i.priority, as_, i.dueDate ?? null, u.id])).rows[0];
  if (as_ && as_ !== u.id) await createAlert(q, { assetId, kind: "work_assigned", severity: i.priority === "critical" ? "high" : "low", message: `${a.assetNo} ${a.name}: work order "${i.title}" assigned to you${i.dueDate ? `, due ${i.dueDate}` : ""}`, recipientIds: [as_], dedupeBase: `woassign:${r.id}` });
  await audit(q, u, { objectType: "asset", objectId: assetId, unitId: a.orgUnitId, action: "workorder.created", after: { id: r.id, ...i } }); return r;
}
export async function listWorkOrders(q: Queryable, u: AuthUser, f: any) {
  const scope = [...(await scopeFor(q, u, "asset.view"))];
  return (await q.query<any>(`SELECT w.id, w.asset_id AS "assetId", a.asset_no AS "assetNo", a.name AS "assetName", w.plan_id AS "planId", w.title, w.kind, w.priority, w.status, w.assignee_id AS "assigneeId", us.name AS "assigneeName",
      to_char(w.due_date,'YYYY-MM-DD') AS "dueDate", w.created_at AS "createdAt", w.completed_at AS "completedAt", w.outcome, w.notes, (w.status IN ('open','in_progress') AND w.due_date < CURRENT_DATE) AS overdue
    FROM work_orders w JOIN assets a ON a.id=w.asset_id LEFT JOIN users us ON us.id=w.assignee_id
    WHERE a.org_unit_id = ANY($1::uuid[]) AND ($2::text IS NULL OR w.status=$2) AND ($3::boolean IS NOT TRUE OR w.assignee_id=$4) AND ($5::uuid IS NULL OR w.asset_id=$5::uuid) AND ($6::boolean IS NOT TRUE OR (w.status IN ('open','in_progress') AND w.due_date < CURRENT_DATE))
    ORDER BY (w.status IN ('completed','cancelled')), w.due_date NULLS LAST, w.created_at DESC LIMIT 300`,
    [scope, f.status || null, f.mine === "true", u.id, f.assetId || null, f.overdue === "true"])).rows;
}
async function loadWo(q: Queryable, u: AuthUser, id: string) {
  const w = (await q.query<any>(`SELECT * FROM work_orders WHERE id=$1`, [id])).rows[0]; if (!w) throw notFound("Work order not found");
  const a = await getAsset(q, u, w.asset_id);
  const mayAct = w.assignee_id === u.id || (await scopeFor(q, u, "maintenance.manage")).has(a.orgUnitId);
  if (!mayAct) throw forbidden("Only the assignee or a maintenance manager can act on this work order."); return { w, a };
}
export async function startWo(q: Queryable, u: AuthUser, id: string) {
  const { w, a } = await loadWo(q, u, id); if (w.status !== "open") throw conflict("Only open work orders can be started.");
  await q.query(`UPDATE work_orders SET status='in_progress', started_at=now() WHERE id=$1`, [id]);
  await audit(q, u, { objectType: "asset", objectId: a.id, unitId: a.orgUnitId, action: "workorder.started", after: { id } }); return { ok: true };
}
const Done = z.object({ outcome: z.enum(["pass", "fail", "needs_action"]), condition: z.enum(["operational", "restricted", "under_maintenance", "out_of_service", "damaged"]).optional(), notes: z.string().max(1000).optional() });
export async function completeWo(q: Queryable, u: AuthUser, id: string, raw: unknown, today = new Date().toISOString().slice(0, 10)) {
  const i = Done.parse(raw); const { w, a } = await loadWo(q, u, id);
  if (!["open", "in_progress"].includes(w.status)) throw conflict("This work order is already closed.");
  if (i.outcome !== "pass" && !i.notes) throw bad("Add notes explaining the failed or needs-action result.");
  let nextDue: string | null = null;
  if (w.plan_id) { const p = (await q.query<any>(`SELECT interval_days FROM maintenance_plans WHERE id=$1 AND active`, [w.plan_id])).rows[0]; if (p) { nextDue = addDays(today, p.interval_days); await q.query(`UPDATE maintenance_plans SET next_due=$2 WHERE id=$1`, [w.plan_id, nextDue]); } }
  await q.query(`INSERT INTO work_records (asset_id,kind,outcome,condition,notes,performed_by,next_due) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [w.asset_id, w.kind === "inspection" ? "inspection" : "maintenance", i.outcome, i.condition ?? null, i.notes ?? w.title, u.id, nextDue]);
  if (i.condition) await q.query(`UPDATE assets SET condition=$2, version=version+1, updated_at=now() WHERE id=$1`, [w.asset_id, i.condition]);
  if (w.kind === "calibration" && nextDue && i.outcome === "pass") await q.query(`UPDATE assets SET attrs = jsonb_set(attrs,'{calibrationDue}', to_jsonb($2::text)), version=version+1 WHERE id=$1 AND attrs ? 'calibrationDue'`, [w.asset_id, nextDue]);
  await q.query(`UPDATE work_orders SET status='completed', completed_at=now(), completed_by=$2, outcome=$3, notes=$4 WHERE id=$1`, [id, u.id, i.outcome, i.notes ?? null]);
  await resolveAlerts(q, w.asset_id, ["maintenance_overdue", "work_overdue", "work_due"]);
  await audit(q, u, { objectType: "asset", objectId: a.id, unitId: a.orgUnitId, action: "workorder.completed", after: { id, ...i, nextDue } }); return { ok: true, nextDue };
}
export async function cancelWo(q: Queryable, u: AuthUser, id: string, reason?: string) {
  const { w, a } = await loadWo(q, u, id); await require_(q, u, "maintenance.manage", a.orgUnitId);
  if (!["open", "in_progress"].includes(w.status)) throw conflict("This work order is already closed."); if (!reason) throw bad("A reason is required.");
  await q.query(`UPDATE work_orders SET status='cancelled', cancel_reason=$2 WHERE id=$1`, [id, reason]);
  await audit(q, u, { objectType: "asset", objectId: a.id, unitId: a.orgUnitId, action: "workorder.cancelled", reason }); return { ok: true };
}

/** Idempotent: a plan produces at most one open work order (unique index), and each alert is de-duplicated. */
export async function runMaintenanceScan(q: Queryable, today: string) {
  const cfgs = new Map<string, any>(); const cfgFor = async (c: string | null) => { const k = c ?? ""; if (!cfgs.has(k)) cfgs.set(k, await getAlertSettings(q, c)); return cfgs.get(k); }; const out = { created: 0, overdue: 0 };
  const due = (await q.query<any>(`SELECT p.*, to_char(p.next_due,'YYYY-MM-DD') AS nd, a.asset_no, a.name AS aname, a.custodian_id, a.owner_id, ou.client_id AS client_id FROM maintenance_plans p JOIN assets a ON a.id=p.asset_id JOIN org_units ou ON ou.id=a.org_unit_id
    WHERE p.active AND a.lifecycle IN ('active','suspended') AND p.next_due <= $1::date + 60 AND NOT EXISTS (SELECT 1 FROM work_orders w WHERE w.plan_id=p.id AND w.status IN ('open','in_progress'))`, [today])).rows;
  for (const p of due) {
    if (p.nd > new Date(Date.parse(today) + (await cfgFor(p.client_id)).maintenanceLeadDays * 86400000).toISOString().slice(0, 10)) continue;
    const assignee = p.assignee_id ?? p.custodian_id ?? p.owner_id;
    const r = await q.query<any>(`INSERT INTO work_orders (asset_id,plan_id,title,kind,priority,assignee_id,due_date) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id`, [p.asset_id, p.id, p.title, p.kind, p.nd < today ? "high" : "medium", assignee, p.nd]);
    if (r.rows.length) { out.created++; await createAlert(q, { assetId: p.asset_id, kind: "work_due", severity: p.nd < today ? "high" : "low", message: `${p.asset_no} ${p.aname}: ${p.kind} "${p.title}" is due ${p.nd}`, recipientIds: [assignee, p.owner_id].filter(Boolean), dedupeBase: `wo:${r.rows[0].id}:due`, dueDate: p.nd }); }
  }
  const late = (await q.query<any>(`SELECT w.id, w.title, w.assignee_id, to_char(w.due_date,'YYYY-MM-DD') AS dd, a.id AS aid, a.asset_no, a.name, a.owner_id, a.custodian_id FROM work_orders w JOIN assets a ON a.id=w.asset_id WHERE w.status IN ('open','in_progress') AND w.due_date < $1::date AND a.lifecycle IN ('active','suspended','transferred')`, [today])).rows;
  for (const w of late) out.overdue += await createAlert(q, { assetId: w.aid, kind: "work_overdue", severity: "high", message: `${w.asset_no} ${w.name}: work order "${w.title}" is overdue (due ${w.dd})`, recipientIds: [w.assignee_id, w.owner_id, w.custodian_id].filter(Boolean), dedupeBase: `wo:${w.id}:overdue`, dueDate: w.dd });
  return out;
}
