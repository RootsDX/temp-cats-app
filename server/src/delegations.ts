/** IAM-009: temporary delegation of an operational role (cover for leave). The delegate gets a dated role assignment that ends by itself. */
import { z } from "zod";
import type { Queryable } from "./db.js";
import { scopeFor, descendants, ROLE_LABELS, type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, conflict, forbidden, notFound } from "./errors.js";
import { enqueueEmail } from "./notify.js";

export const DELEGABLE = ["approver", "compliance", "custodian"]; export const MAX_DAYS = 30;
const In = z.object({ toUserId: z.string().uuid(), role: z.string(), scopeUnitId: z.string().uuid(), startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reason: z.string().trim().min(5).max(300) });
const day = (d: Date) => d.toISOString().slice(0, 10); const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

export async function createDelegation(q: Queryable, u: AuthUser, raw: unknown, today = day(new Date())) {
  const i = In.parse(raw); const starts = i.startsOn ?? today;
  if (!DELEGABLE.includes(i.role)) throw bad(`Only these roles can be delegated: ${DELEGABLE.map((r) => ROLE_LABELS[r]).join(", ")}.`);
  if (starts < today) throw bad("A delegation cannot start in the past."); if (i.endsOn < starts) throw bad("The end date must be on or after the start date.");
  if (days(starts, i.endsOn) + 1 > MAX_DAYS) throw bad(`A delegation can last at most ${MAX_DAYS} days. Ask your administrator for a longer cover.`);
  if (i.toUserId === u.id) throw bad("You cannot delegate to yourself.");
  // the delegator must personally hold the role (not a delegated copy) in a unit that contains the target unit
  const own = (await q.query<any>(`SELECT scope_unit_id FROM role_assignments WHERE user_id=$1 AND role=$2 AND delegation_id IS NULL AND effective_from <= CURRENT_DATE AND (effective_to IS NULL OR effective_to >= CURRENT_DATE)`, [u.id, i.role])).rows.map((r: any) => r.scope_unit_id);
  if (!own.length || !(await descendants(q, own)).includes(i.scopeUnitId)) throw forbidden(`You can only delegate a role you hold yourself, within your own unit.`);
  const t = (await q.query<any>(`SELECT id, name, email, status FROM users WHERE id=$1`, [i.toUserId])).rows[0]; if (!t || t.status !== "active") throw notFound("The person you chose is not an active user.");
  if ((await q.query<any>(`SELECT 1 FROM role_assignments WHERE user_id=$1 AND role='global_admin'`, [t.id])).rows.length) throw bad("Delegate to a non-administrator, or ask a Global Admin to grant access.");
  if ((await q.query<any>(`SELECT 1 FROM role_assignments WHERE user_id=$1 AND role=$2 AND scope_unit_id=$3 AND (effective_to IS NULL OR effective_to >= $4::date)`, [t.id, i.role, i.scopeUnitId, starts])).rows.length) throw conflict("That person already has this role in this unit.");
  if ((await q.query<any>(`SELECT 1 FROM delegations WHERE from_user=$1 AND to_user=$2 AND role=$3 AND scope_unit_id=$4 AND status='active' AND ends_on >= $5::date`, [u.id, t.id, i.role, i.scopeUnitId, today])).rows.length) throw conflict("You already delegated this role to that person.");
  const d = (await q.query<any>(`INSERT INTO delegations (from_user,to_user,role,scope_unit_id,starts_on,ends_on,reason) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [u.id, t.id, i.role, i.scopeUnitId, starts, i.endsOn, i.reason])).rows[0];
  await q.query(`INSERT INTO role_assignments (user_id, role, scope_unit_id, effective_from, effective_to, delegation_id) VALUES ($1,$2,$3,$4,$5,$6)`, [t.id, i.role, i.scopeUnitId, starts, i.endsOn, d.id]);
  await q.query(`UPDATE users SET token_version=token_version+1 WHERE id=$1`, [t.id]);
  await enqueueEmail(q, t.email, `CATS: you are covering for ${u.email}`, `${u.email} has delegated the ${ROLE_LABELS[i.role]} role to you from ${starts} to ${i.endsOn}. Reason: ${i.reason}\nThe access ends by itself on the last day. Sign in again to see it.`, t.id);
  await audit(q, u, { objectType: "delegation", objectId: d.id, unitId: i.scopeUnitId, action: "delegation.created", after: { to: t.email, role: i.role, startsOn: starts, endsOn: i.endsOn, reason: i.reason } });
  return { id: d.id };
}
async function endOne(q: Queryable, d: any, status: "revoked" | "ended", by: string | null) {
  await q.query(`DELETE FROM role_assignments WHERE delegation_id=$1`, [d.id]); await q.query(`UPDATE delegations SET status=$2, revoked_by=$3 WHERE id=$1`, [d.id, status, by]);
  await q.query(`UPDATE users SET token_version=token_version+1 WHERE id=$1`, [d.to_user]);
}
export async function revokeDelegation(q: Queryable, u: AuthUser, id: string) {
  const d = /^[0-9a-f-]{36}$/i.test(id) ? (await q.query<any>(`SELECT * FROM delegations WHERE id=$1`, [id])).rows[0] : null; if (!d) throw notFound("Delegation not found.");
  const admin = (await scopeFor(q, u, "user.manage")); const mayAdmin = admin.has(d.scope_unit_id);
  if (d.from_user !== u.id && !mayAdmin) throw notFound("Delegation not found."); if (d.status !== "active") throw conflict("This delegation has already ended.");
  await endOne(q, d, "revoked", u.id); await audit(q, u, { objectType: "delegation", objectId: id, unitId: d.scope_unit_id, action: "delegation.revoked", after: { role: d.role } }); return { ok: true };
}
export async function endLapsedDelegations(q: Queryable, today: string) {
  const rows = (await q.query<any>(`SELECT * FROM delegations WHERE status='active' AND ends_on < $1::date`, [today])).rows;
  for (const d of rows) await endOne(q, d, "ended", null); return rows.length;
}
export async function listDelegations(q: Queryable, u: AuthUser) {
  const scope = [...(await scopeFor(q, u, "user.manage"))];
  const rows = (await q.query<any>(`SELECT d.id, d.role, d.reason, d.status, to_char(d.starts_on,'YYYY-MM-DD') AS "startsOn", to_char(d.ends_on,'YYYY-MM-DD') AS "endsOn", f.email AS "fromEmail", f.name AS "fromName", t.email AS "toEmail", t.name AS "toName", ou.name AS unit,
      d.from_user = $1 AS "mine", d.to_user = $1 AS "forMe", (d.from_user = $1 OR d.scope_unit_id = ANY($2::uuid[])) AS "canRevoke"
    FROM delegations d JOIN users f ON f.id=d.from_user JOIN users t ON t.id=d.to_user JOIN org_units ou ON ou.id=d.scope_unit_id
    WHERE d.from_user=$1 OR d.to_user=$1 OR d.scope_unit_id = ANY($2::uuid[]) ORDER BY (d.status='active') DESC, d.ends_on DESC LIMIT 200`, [u.id, scope])).rows;
  return rows.map((r: any) => ({ ...r, roleLabel: ROLE_LABELS[r.role], canRevoke: r.canRevoke && r.status === "active" }));
}
/** People a person may name as cover: any other active, non-administrator user. */
export async function coverCandidates(q: Queryable, u: AuthUser) {
  return (await q.query<any>(`SELECT id, name, email FROM users WHERE status='active' AND id<>$1 AND EXISTS (SELECT 1 FROM role_assignments rc JOIN org_units oc ON oc.id=rc.scope_unit_id WHERE rc.user_id=users.id AND oc.client_id IS NOT DISTINCT FROM $2::uuid) AND NOT EXISTS (SELECT 1 FROM role_assignments ra WHERE ra.user_id=users.id AND ra.role='global_admin') ORDER BY name LIMIT 500`, [u.id, u.clientId ?? null])).rows;
}
