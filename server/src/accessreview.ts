import { z } from "zod";
import type { Queryable } from "./db.js";
import { descendants, ROLE_LABELS, type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, conflict, forbidden, notFound } from "./errors.js";

/**
 * Periodic access review (recertification). A reviewer confirms or removes each role assignment in a unit.
 * People can never review their own access, and only a Global Admin reviews the two most powerful roles.
 */
const TOP = new Set(["global_admin", "country_admin"]);
const isGlobal = (u: AuthUser) => u.assignments.some((a) => a.role === "global_admin");
const adminScopes = (u: AuthUser) => u.assignments.filter((a) => ["global_admin", "country_admin"].includes(a.role)).map((a) => a.scopeUnitId);
const uuid = (s: string) => /^[0-9a-f-]{36}$/i.test(s);

const Start = z.object({ name: z.string().trim().min(3).max(120), scopeUnitId: z.string().uuid(), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });

export async function startReview(q: Queryable, u: AuthUser, raw: unknown) {
  const i = Start.parse(raw); const roots = adminScopes(u); if (!roots.length) throw forbidden("Only a Global or Country Admin can start an access review.");
  const allowed = new Set(await descendants(q, roots)); if (!allowed.has(i.scopeUnitId)) throw forbidden("That unit is outside your administrative scope.");
  if (i.dueDate < new Date().toISOString().slice(0, 10)) throw bad("The due date must be today or later.");
  if ((await q.query<any>(`SELECT 1 FROM access_reviews WHERE status='open' AND scope_unit_id=$1`, [i.scopeUnitId])).rows.length) throw conflict("An access review is already open for that unit. Close it first.");
  const units = await descendants(q, [i.scopeUnitId]);
  const rows = (await q.query<any>(`SELECT ra.id, ra.user_id, ra.role, ra.scope_unit_id FROM role_assignments ra JOIN users x ON x.id=ra.user_id
     WHERE x.status='active' AND ra.delegation_id IS NULL AND ra.scope_unit_id = ANY($1::uuid[]) AND (ra.effective_to IS NULL OR ra.effective_to >= CURRENT_DATE) ORDER BY x.name`, [units])).rows;
  if (!rows.length) throw bad("There are no role assignments in that unit to review.");
  const r = (await q.query<any>(`INSERT INTO access_reviews (name, scope_unit_id, due_date, created_by) VALUES ($1,$2,$3,$4) RETURNING id`, [i.name, i.scopeUnitId, i.dueDate, u.id])).rows[0];
  for (const x of rows) await q.query(`INSERT INTO access_review_items (review_id, assignment_id, user_id, role, scope_unit_id) VALUES ($1,$2,$3,$4,$5)`, [r.id, x.id, x.user_id, x.role, x.scope_unit_id]);
  await audit(q, u, { objectType: "access_review", objectId: r.id, unitId: i.scopeUnitId, action: "access_review.started", after: { name: i.name, items: rows.length, dueDate: i.dueDate } });
  return { id: r.id, items: rows.length };
}

export async function listReviews(q: Queryable, u: AuthUser) {
  const roots = adminScopes(u); if (!roots.length) throw forbidden("Only a Global or Country Admin can see access reviews.");
  const units = await descendants(q, roots);
  return (await q.query<any>(`SELECT r.id, r.name, r.status, to_char(r.due_date,'YYYY-MM-DD') AS "dueDate", o.name AS "scopeName", to_char(r.created_at,'YYYY-MM-DD') AS "startedOn",
      (SELECT count(*)::int FROM access_review_items i WHERE i.review_id=r.id) AS items, (SELECT count(*)::int FROM access_review_items i WHERE i.review_id=r.id AND i.decision='pending') AS pending,
      (SELECT count(*)::int FROM access_review_items i WHERE i.review_id=r.id AND i.decision='revoke') AS revoke, (r.status='open' AND r.due_date < CURRENT_DATE) AS overdue
    FROM access_reviews r JOIN org_units o ON o.id=r.scope_unit_id WHERE r.scope_unit_id = ANY($1::uuid[]) ORDER BY r.created_at DESC LIMIT 100`, [units])).rows;
}

async function load(q: Queryable, u: AuthUser, id: string) {
  const roots = adminScopes(u); if (!roots.length) throw forbidden("Only a Global or Country Admin can see access reviews.");
  const r = uuid(id) ? (await q.query<any>(`SELECT * FROM access_reviews WHERE id=$1`, [id])).rows[0] : null; if (!r) throw notFound("Access review not found.");
  if (!(await descendants(q, roots)).includes(r.scope_unit_id)) throw notFound("Access review not found.");
  return r;
}

export async function getReview(q: Queryable, u: AuthUser, id: string) {
  const r = await load(q, u, id);
  const items = (await q.query<any>(`SELECT i.id, i.role, i.decision, i.note, i.applied, to_char(i.decided_at,'YYYY-MM-DD HH24:MI') AS "decidedAt", x.name AS "userName", x.email AS "userEmail", o.name AS "scopeName", d.email AS "decidedBy", i.user_id AS "userId"
    FROM access_review_items i JOIN users x ON x.id=i.user_id JOIN org_units o ON o.id=i.scope_unit_id LEFT JOIN users d ON d.id=i.decided_by WHERE i.review_id=$1 ORDER BY x.name, i.role`, [id])).rows
    .map((i: any) => ({ ...i, roleLabel: ROLE_LABELS[i.role] ?? i.role, mine: i.userId === u.id, mayDecide: i.userId !== u.id && (isGlobal(u) || !TOP.has(i.role)) }));
  return { id: r.id, name: r.name, status: r.status, dueDate: String(r.due_date).slice(0, 10), items };
}

export async function decide(q: Queryable, u: AuthUser, id: string, itemId: string, raw: unknown) {
  const i = z.object({ decision: z.enum(["keep", "revoke"]), note: z.string().trim().max(300).optional() }).parse(raw);
  const r = await load(q, u, id); if (r.status !== "open") throw conflict("This review is closed.");
  const it = uuid(itemId) ? (await q.query<any>(`SELECT * FROM access_review_items WHERE id=$1 AND review_id=$2`, [itemId, id])).rows[0] : null; if (!it) throw notFound("Review item not found.");
  if (it.user_id === u.id) throw forbidden("You cannot review your own access. Another administrator must decide it.");
  if (TOP.has(it.role) && !isGlobal(u)) throw forbidden("Only a Global Admin can review Global and Country Admin access.");
  await q.query(`UPDATE access_review_items SET decision=$3, note=$4, decided_by=$5, decided_at=now() WHERE id=$1 AND review_id=$2`, [itemId, id, i.decision, i.note ?? null, u.id]);
  return { ok: true };
}

export async function closeReview(q: Queryable, u: AuthUser, id: string) {
  const r = await load(q, u, id); if (r.status !== "open") throw conflict("This review is already closed.");
  const pending = Number((await q.query<any>(`SELECT count(*) AS n FROM access_review_items WHERE review_id=$1 AND decision='pending'`, [id])).rows[0].n);
  if (pending) throw conflict(`${pending} assignment${pending === 1 ? " is" : "s are"} still undecided. Decide every one before closing.`);
  const revokes = (await q.query<any>(`SELECT i.*, x.email FROM access_review_items i JOIN users x ON x.id=i.user_id WHERE i.review_id=$1 AND i.decision='revoke'`, [id])).rows;
  for (const it of revokes) {
    await q.query(`DELETE FROM role_assignments WHERE id=$1`, [it.assignment_id]);
    await q.query(`UPDATE users SET token_version=token_version+1 WHERE id=$1`, [it.user_id]);
    await q.query(`UPDATE access_review_items SET applied=true WHERE id=$1`, [it.id]);
    await audit(q, u, { objectType: "user", objectId: it.user_id, unitId: it.scope_unit_id, action: "access_review.role_removed", reason: it.note ?? "Removed in access review", before: { role: it.role, scopeUnitId: it.scope_unit_id }, after: { review: r.name } });
  }
  await q.query(`UPDATE access_reviews SET status='closed', closed_at=now(), closed_by=$2 WHERE id=$1`, [id, u.id]);
  const kept = Number((await q.query<any>(`SELECT count(*) AS n FROM access_review_items WHERE review_id=$1 AND decision='keep'`, [id])).rows[0].n);
  await audit(q, u, { objectType: "access_review", objectId: id, unitId: r.scope_unit_id, action: "access_review.closed", after: { kept, removed: revokes.length } });
  return { kept, removed: revokes.length };
}
