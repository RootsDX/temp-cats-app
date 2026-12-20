import type { Queryable } from "./db.js";
import type { AuthUser } from "./access.js";

export interface AuditInput {
  objectType: string; objectId?: string | null; unitId?: string | null; action: string;
  reason?: string | null; before?: any; after?: any; source?: string;
}
export async function audit(q: Queryable, actor: Pick<AuthUser, "id" | "email"> | null, e: AuditInput) {
  await q.query(
    `INSERT INTO audit_events (actor_id, actor_email, source, object_type, object_id, unit_id, action, reason, before, after)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb)`,
    [actor?.id ?? null, actor?.email ?? "system", e.source ?? "web", e.objectType, e.objectId ?? null, e.unitId ?? null,
     e.action, e.reason ?? null, e.before === undefined ? null : JSON.stringify(e.before), e.after === undefined ? null : JSON.stringify(e.after)]);
  await emit(q, actor?.email ?? "system", e);
}

const HOOKED = new Set(["asset", "transfer", "alert", "work_order", "maintenance_plan", "disposal", "approval", "evidence"]);
/** Webhook events are audit events for business objects; users, auth and config never leave the system this way. */
async function emit(q: Queryable, actor: string, e: AuditInput) {
  if (!HOOKED.has(e.objectType)) return;
  const hooks = (await q.query<any>(`SELECT id, events FROM webhooks WHERE active AND (client_id IS NULL OR client_id = (SELECT client_id FROM org_units WHERE id=$1::uuid))`, [e.unitId ?? null])).rows.filter((h) => h.events.includes("*") || h.events.some((p: string) => e.action === p || e.action.startsWith(p.endsWith(".") ? p : p + ".")));
  for (const h of hooks) await q.query(`INSERT INTO webhook_deliveries (webhook_id, event, payload) VALUES ($1,$2,$3::jsonb)`, [h.id, e.action, JSON.stringify({ event: e.action, at: new Date().toISOString(), object: { type: e.objectType, id: e.objectId ?? null }, unitId: e.unitId ?? null, actor, reason: e.reason ?? null, data: e.after ?? null })]);
}
