import crypto from "node:crypto";
import type { Db, Queryable } from "./db.js";
import { audit } from "./audit.js";
import type { AuthUser } from "./access.js";
import { forbidden } from "./errors.js";

/**
 * Tamper evidence for the audit log. The database already refuses edits and deletes through a trigger.
 * Sealing adds a second line of defence against someone with direct database access: every so often the new audit events are
 * hashed into a "seal" that also includes the previous seal's hash. Changing, removing or inserting an old event, or removing a seal,
 * breaks the chain and `verifyChain` reports where.
 */
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const GENESIS = "0".repeat(64);
const PAGE = 2000;
const COLS = `id, to_char(at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') AS at, actor_id, actor_email, source, object_type, object_id, unit_id, action, reason, before::text AS before, after::text AS after`;
const digest = (r: any) => sha(JSON.stringify([String(r.id), r.at, r.actor_id, r.actor_email, r.source, r.object_type, r.object_id, r.unit_id, r.action, r.reason, r.before, r.after]));

async function hashRange(q: Queryable, from: number, to: number) {
  const h = crypto.createHash("sha256"); let last = from - 1, n = 0;
  for (;;) {
    const rows = (await q.query<any>(`SELECT ${COLS} FROM audit_events WHERE id>$1 AND id<=$2 ORDER BY id LIMIT ${PAGE}`, [last, to])).rows;
    if (!rows.length) break;
    for (const r of rows) { h.update(digest(r)); n++; }
    last = Number(rows[rows.length - 1].id);
  }
  return { hash: h.digest("hex"), count: n };
}
const sealHash = (prev: string, from: number, to: number, count: number, range: string) => sha(`${prev}:${from}:${to}:${count}:${range}`);

/** Seals audit events older than `marginSeconds` (so events from transactions still in flight are not missed). */
export async function sealPending(db: Db, marginSeconds = 120) {
  const last = (await db.query<any>(`SELECT to_id, hash FROM audit_seals ORDER BY id DESC LIMIT 1`)).rows[0];
  const from = last ? Number(last.to_id) + 1 : 1;
  const up = (await db.query<any>(`SELECT max(id) AS m FROM audit_events WHERE id>=$1 AND at <= now() - ($2 || ' seconds')::interval`, [from, String(marginSeconds)])).rows[0];
  if (!up?.m) return { sealed: 0 };
  const to = Number(up.m); const { hash: range, count } = await hashRange(db, from, to);
  if (!count) return { sealed: 0 };
  const prev = last ? last.hash : GENESIS;
  await db.query(`INSERT INTO audit_seals (from_id,to_id,event_count,range_hash,prev_hash,hash) VALUES ($1,$2,$3,$4,$5,$6)`, [from, to, count, range, prev, sealHash(prev, from, to, count, range)]);
  return { sealed: count };
}

export async function verifyChain(db: Db) {
  const seals = (await db.query<any>(`SELECT * FROM audit_seals ORDER BY id`)).rows;
  let prev = GENESIS, prevTo = 0, events = 0; let bad: { sealId: number; problem: string } | null = null;
  for (const s of seals) {
    if (s.prev_hash !== prev) { bad = { sealId: Number(s.id), problem: "A seal is missing or out of order." }; break; }
    if (Number(s.from_id) !== prevTo + 1) { bad = { sealId: Number(s.id), problem: "The seals leave a gap in the audit log." }; break; }
    const { hash: range, count } = await hashRange(db, Number(s.from_id), Number(s.to_id));
    if (count !== s.event_count) { bad = { sealId: Number(s.id), problem: `Events were removed or added: ${s.event_count} were sealed, ${count} exist.` }; break; }
    if (range !== s.range_hash || sealHash(prev, Number(s.from_id), Number(s.to_id), count, range) !== s.hash) { bad = { sealId: Number(s.id), problem: "An audit event was changed after it was sealed." }; break; }
    prev = s.hash; prevTo = Number(s.to_id); events += count;
  }
  const unsealed = Number((await db.query<any>(`SELECT count(*) AS n FROM audit_events WHERE id>$1`, [prevTo])).rows[0].n);
  return { ok: !bad, seals: seals.length, eventsChecked: events, unsealed, latestSeal: seals.length ? { id: Number(seals[seals.length - 1].id), hash: seals[seals.length - 1].hash, at: seals[seals.length - 1].sealed_at } : null, problem: bad };
}

const globalOnly = (u: AuthUser) => { if (!u.assignments.some((a) => ["global_admin", "auditor"].includes(a.role))) throw forbidden("Only a Global Admin or Auditor can check audit integrity."); };
export async function integrityReport(db: Db, u: AuthUser) { globalOnly(u); return verifyChain(db); }
export async function sealNow(db: Db, u: AuthUser) {
  if (!u.assignments.some((a) => a.role === "global_admin")) throw forbidden("Only a Global Admin can seal the audit log now.");
  const r = await sealPending(db, 0); await audit(db, u, { objectType: "audit", action: "audit.sealed", after: r }); return r;
}
