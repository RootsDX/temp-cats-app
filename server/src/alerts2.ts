import { z } from "zod";
import type { Queryable } from "./db.js";
import { require_, type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, conflict, forbidden, notFound } from "./errors.js";
import { enqueueEmail, enqueueForUser, getAlertSettings, userClient } from "./notify.js";
import { userInScope } from "./assets.js";

const isAdmin = (u: AuthUser) => u.assignments.some((a) => ["global_admin", "country_admin", "dept_admin"].includes(a.role));
async function load(q: Queryable, id: string) {
  const al = (await q.query<any>(`SELECT al.*, a.org_unit_id, a.asset_no, a.name AS asset_name FROM alerts al JOIN assets a ON a.id=al.asset_id WHERE al.id=$1`, [id])).rows[0];
  if (!al) throw notFound("Alert not found"); return al;
}
/** Who may act on an alert: its recipient, the person it was assigned to, or an administrator. */
async function mayAct(q: Queryable, u: AuthUser, al: any) {
  await require_(q, u, "alert.ack", al.org_unit_id);
  if (al.recipient_id !== u.id && al.assignee_id !== u.id && !isAdmin(u)) throw forbidden("This alert is assigned to someone else.");
}

// ---------- snooze (ALT-010) ----------
export const MAX_SNOOZE_DAYS = 14, MAX_SNOOZE_DAYS_CRITICAL = 3;
export async function snoozeAlert(q: Queryable, u: AuthUser, id: string, raw: unknown) {
  const i = z.object({ days: z.number().int().min(1).max(MAX_SNOOZE_DAYS), reason: z.string().trim().min(3, "Say why you are snoozing this alert").max(300) }).parse(raw);
  const al = await load(q, id); await mayAct(q, u, al);
  if (al.state === "resolved") throw conflict("This alert is already resolved.");
  if (al.severity === "critical" && i.days > MAX_SNOOZE_DAYS_CRITICAL) throw bad(`Critical alerts can be snoozed for at most ${MAX_SNOOZE_DAYS_CRITICAL} days.`);
  await q.query(`UPDATE alerts SET snoozed_until = now() + ($2::int * interval '1 day'), snooze_reason=$3 WHERE id=$1`, [id, i.days, i.reason]);
  await audit(q, u, { objectType: "alert", objectId: id, unitId: al.org_unit_id, action: "alert.snoozed", reason: i.reason, after: { days: i.days } });
  return { ok: true };
}
export async function unsnoozeAlert(q: Queryable, u: AuthUser, id: string) {
  const al = await load(q, id); await mayAct(q, u, al);
  await q.query(`UPDATE alerts SET snoozed_until=NULL, snooze_reason=NULL WHERE id=$1`, [id]);
  await audit(q, u, { objectType: "alert", objectId: id, unitId: al.org_unit_id, action: "alert.unsnoozed" });
  return { ok: true };
}

// ---------- assignment (ALT-010) ----------
export async function assignAlert(q: Queryable, u: AuthUser, id: string, raw: unknown) {
  const i = z.object({ userId: z.string().uuid().nullable(), note: z.string().trim().max(300).optional() }).parse(raw);
  const al = await load(q, id); await mayAct(q, u, al);
  if (al.state === "resolved") throw conflict("This alert is already resolved.");
  if (i.userId) { await userInScope(q, i.userId, al.org_unit_id); if (i.userId === al.assignee_id) throw conflict("Already assigned to that person."); }
  await q.query(`UPDATE alerts SET assignee_id=$2, assigned_note=$3 WHERE id=$1`, [id, i.userId, i.userId ? i.note ?? null : null]);
  if (i.userId) await enqueueForUser(q, i.userId, `[CATS] Assigned to you: ${al.message}`, `${u.name} assigned this alert to you.${i.note ? `\nNote: ${i.note}` : ""}\n\n${al.message}`, id, al.severity);
  await audit(q, u, { objectType: "alert", objectId: id, unitId: al.org_unit_id, action: i.userId ? "alert.assigned" : "alert.unassigned", before: { assigneeId: al.assignee_id }, after: { assigneeId: i.userId, note: i.note } });
  return { ok: true };
}

// ---------- list with grouping (ALT-009) ----------
export async function listAlertsPlus(q: Queryable, u: AuthUser, f: any, scope: string[]) {
  const wide = f.all === "true" && isAdmin(u);
  const snooze = f.snoozed === "include" ? "TRUE" : f.snoozed === "only" ? "(al.snoozed_until > now())" : "(al.snoozed_until IS NULL OR al.snoozed_until <= now())";
  const rows = (await q.query<any>(
    `SELECT al.id, al.asset_id AS "assetId", a.asset_no AS "assetNo", a.name AS "assetName", a.org_unit_id AS "orgUnitId", al.kind, al.severity, al.message, al.level, to_char(al.due_date,'YYYY-MM-DD') AS "dueDate",
            al.state, al.created_at AS "createdAt", al.recipient_id AS "recipientId", ru.name AS "recipientName",
            al.snoozed_until AS "snoozedUntil", al.snooze_reason AS "snoozeReason", al.assignee_id AS "assigneeId", asg.name AS "assigneeName", al.assigned_note AS "assignedNote"
     FROM alerts al JOIN assets a ON a.id=al.asset_id JOIN users ru ON ru.id=al.recipient_id LEFT JOIN users asg ON asg.id=al.assignee_id
     WHERE a.org_unit_id = ANY($1::uuid[]) AND ($2::boolean OR al.recipient_id=$3 OR al.assignee_id=$3) AND ($4::text IS NULL OR al.state=$4) AND ${snooze}
     ORDER BY (al.state='resolved'), CASE al.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, al.created_at DESC LIMIT 300`,
    [scope, wide, u.id, f.state ?? null])).rows;
  if (f.group !== "asset") return rows;
  const rank: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 }; const g = new Map<string, any>();
  for (const r of rows) {
    const x = g.get(r.assetId) ?? { assetId: r.assetId, assetNo: r.assetNo, assetName: r.assetName, count: 0, openCount: 0, worst: r.severity, alerts: [] };
    x.count++; if (r.state !== "resolved") x.openCount++; if ((rank[r.severity] ?? 9) < (rank[x.worst] ?? 9)) x.worst = r.severity; x.alerts.push(r); g.set(r.assetId, x);
  }
  return [...g.values()].sort((a, b) => (rank[a.worst] ?? 9) - (rank[b.worst] ?? 9) || b.openCount - a.openCount);
}

// ---------- daily digest (ALT-009) ----------
/** One email per person per day listing their non-critical open alerts, grouped by asset. Critical alerts are always sent straight away. */
export async function runDigests(q: Queryable, today: string, force = false) {
  const hour = Number(process.env.DIGEST_HOUR ?? 7); const last = (await q.query<any>(`SELECT value FROM app_settings WHERE key='digest.last'`)).rows[0]?.value?.date;
  if (!force && (new Date().getUTCHours() < hour || last === today)) return { digests: 0, alerts: 0, skipped: true };
  let digests = 0, alerts = 0;
  { const cfgs = new Map<string, boolean>(); const emailOn = async (uid: string) => { const c = (await userClient(q, uid)) ?? ""; if (!cfgs.has(c)) cfgs.set(c, (await getAlertSettings(q, c || null)).emailEnabled); return cfgs.get(c)!; };
    const people = (await q.query<any>(`SELECT p.user_id AS id, u.email FROM notification_prefs p JOIN users u ON u.id=p.user_id WHERE p.digest AND p.email_enabled AND u.status='active'`)).rows;
    for (const p of people) {
      if (!(await emailOn(p.id))) continue;
      const rows = (await q.query<any>(
        `SELECT al.id, al.message, al.severity, a.asset_no AS "assetNo", a.name FROM alerts al JOIN assets a ON a.id=al.asset_id
         WHERE al.recipient_id=$1 AND al.digested_at IS NULL AND al.state<>'resolved' AND al.severity<>'critical' AND (al.snoozed_until IS NULL OR al.snoozed_until<=now()) ORDER BY a.asset_no, al.created_at`, [p.id])).rows;
      if (!rows.length) continue;
      const by = new Map<string, any[]>(); for (const r of rows) by.set(`${r.assetNo}  ${r.name}`, [...(by.get(`${r.assetNo}  ${r.name}`) ?? []), r]);
      const body = [`You have ${rows.length} open alert${rows.length === 1 ? "" : "s"} on ${by.size} asset${by.size === 1 ? "" : "s"}.`, "", ...[...by].flatMap(([k, v]) => [k, ...v.map((r) => `  - [${r.severity}] ${r.message}`), ""])].join("\n");
      await enqueueEmail(q, p.email, `[CATS] Daily digest: ${rows.length} alert${rows.length === 1 ? "" : "s"} on ${by.size} asset${by.size === 1 ? "" : "s"}`, body, p.id);
      await q.query(`UPDATE alerts SET digested_at=now() WHERE id = ANY($1::uuid[])`, [rows.map((r: any) => r.id)]); digests++; alerts += rows.length;
    }
  }
  await q.query(`INSERT INTO app_settings (key,value) VALUES ('digest.last',$1::jsonb) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, [JSON.stringify({ date: today })]);
  return { digests, alerts, skipped: false };
}
