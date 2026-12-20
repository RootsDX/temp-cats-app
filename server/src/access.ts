import type { Queryable } from "./db.js";
import { forbidden } from "./errors.js";

const ALL = [
  "asset.view","asset.create","asset.edit","asset.submit","asset.approve","asset.transition",
  "transfer.initiate","transfer.approve","transfer.receive","evidence.upload","evidence.verify","exception.manage",
  "alert.ack","audit.view","export","user.manage","sync.resolve","config.manage","work.record","chem.record","alert.scan","maintenance.manage","licence.manage",
];
const pick = (...x: string[]) => x;
export const ROLE_ACTIONS: Record<string, string[]> = {
  global_admin: ALL,
  country_admin: ALL.filter((a) => a !== "alert.scan"),
  dept_admin: pick("asset.view","asset.create","asset.edit","asset.submit","asset.approve","asset.transition","transfer.initiate","transfer.approve","transfer.receive","evidence.upload","alert.ack","export","user.manage","sync.resolve","work.record","chem.record","maintenance.manage","licence.manage"),
  custodian: pick("asset.view","asset.create","asset.edit","asset.submit","transfer.initiate","transfer.receive","evidence.upload","alert.ack","sync.resolve","work.record","chem.record","maintenance.manage"),
  compliance: pick("asset.view","evidence.upload","evidence.verify","exception.manage","alert.ack","export"),
  approver: pick("asset.view","asset.approve","transfer.approve","alert.ack"),
  auditor: pick("asset.view","audit.view","export"),
  system_admin: [], // acts on the platform only; to work inside a client the system admin enters that client's portal
};
export const ROLE_LABELS: Record<string, string> = {
  global_admin: "Global Company Admin", country_admin: "Country Admin", dept_admin: "Department Admin",
  custodian: "Asset Custodian", compliance: "Compliance / HSE Officer", approver: "Approver", auditor: "Auditor (read-only)", system_admin: "System Admin",
};

export interface Assignment { role: string; scopeUnitId: string }
export interface AuthUser {
  id: string; email: string; name: string; assignments: Assignment[];
  clientId?: string | null; // the client (portal) this request works in; null on the platform console
  isSystem?: boolean;       // holds the System Admin role
  _scope?: Map<string, Set<string>>; // action -> allowed unit ids (per-request cache)
}

export async function descendants(q: Queryable, rootIds: string[]): Promise<string[]> {
  if (!rootIds.length) return [];
  const r = await q.query<{ id: string }>(
    `WITH RECURSIVE t AS (
       SELECT id FROM org_units WHERE id = ANY($1::uuid[]) AND status='active'
       UNION SELECT o.id FROM org_units o JOIN t ON o.parent_id = t.id WHERE o.status='active')
     SELECT id FROM t`, [rootIds]);
  return r.rows.map((x) => x.id);
}

/** Units in which the user holds `action` (role permission INTERSECT organisational scope). */
export async function scopeFor(q: Queryable, u: AuthUser, action: string): Promise<Set<string>> {
  u._scope ??= new Map();
  const hit = u._scope.get(action);
  if (hit) return hit;
  const roots = u.assignments.filter((a) => ROLE_ACTIONS[a.role]?.includes(action)).map((a) => a.scopeUnitId);
  const set = new Set(await descendants(q, roots));
  u._scope.set(action, set);
  return set;
}
export async function can(q: Queryable, u: AuthUser, action: string, unitId: string | null | undefined): Promise<boolean> {
  if (!unitId) return false;
  return (await scopeFor(q, u, action)).has(unitId);
}
export async function require_(q: Queryable, u: AuthUser, action: string, unitId: string | null | undefined, msg?: string) {
  if (!(await can(q, u, action, unitId))) throw forbidden(msg);
}
export function permissionSnapshot(u: AuthUser): string[] {
  return [...new Set(u.assignments.flatMap((a) => ROLE_ACTIONS[a.role] ?? []))].sort();
}
