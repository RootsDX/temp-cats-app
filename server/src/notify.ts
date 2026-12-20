import { readSetting, writeSetting } from "./settings.js";
import nodemailer from "nodemailer";
import { z } from "zod";
import type { Db, Queryable } from "./db.js";
import type { AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, forbidden, notFound } from "./errors.js";

// ---------- alert settings (configurable thresholds, escalation, channels) ----------
export interface AlertSettings { thresholds: number[]; escalateAfterDays: number[]; emailEnabled: boolean; smsEnabled: boolean; maintenanceLeadDays: number }
export const DEFAULT_ALERT_SETTINGS: AlertSettings = { thresholds: [0, 1, 3, 10, 15, 30, 60, 90], escalateAfterDays: [2, 5], emailEnabled: true, smsEnabled: false, maintenanceLeadDays: 7 };
const SettingsIn = z.object({
  thresholds: z.array(z.number().int().min(0).max(365)).min(1).max(12), escalateAfterDays: z.tuple([z.number().int().min(1).max(60), z.number().int().min(1).max(60)]),
  emailEnabled: z.boolean(), smsEnabled: z.boolean(), maintenanceLeadDays: z.number().int().min(0).max(60),
});
export async function getAlertSettings(q: Queryable, clientId?: string | null): Promise<AlertSettings> {
  const r = await readSetting<any>(q, "alerts", clientId);
  const v = { ...DEFAULT_ALERT_SETTINGS, ...(r.value ?? {}) } as AlertSettings;
  return { ...v, thresholds: [...new Set(v.thresholds)].sort((a, b) => a - b) };
}
export async function saveAlertSettings(q: Queryable, u: AuthUser, raw: unknown) {
  if (!u.assignments.some((a) => a.role === "global_admin")) throw forbidden("Only a Global Admin can change alert rules.");
  const i = SettingsIn.parse(raw);
  if (!i.thresholds.includes(0)) throw bad("Keep a threshold of 0 so an alert is raised on the expiry date itself.");
  if (i.escalateAfterDays[0] >= i.escalateAfterDays[1]) throw bad("The second escalation must come later than the first.");
  const before = await getAlertSettings(q, u.clientId); const next = { ...i, thresholds: [...new Set(i.thresholds)].sort((a, b) => a - b) };
  await writeSetting(q, "alerts", u.clientId, next, u.id);
  await audit(q, u, { objectType: "settings", objectId: "alerts", action: "settings.alerts_changed", before, after: next });
  return next;
}

// ---------- per-user preferences ----------
const phoneOk = (p: string) => /^\+?[0-9][0-9 ()-]{6,19}$/.test(p);
export async function getPrefs(q: Queryable, userId: string) {
  const r = (await q.query<any>(`SELECT email_enabled AS "emailEnabled", sms_enabled AS "smsEnabled", phone, digest FROM notification_prefs WHERE user_id=$1`, [userId])).rows[0];
  return r ?? { emailEnabled: true, smsEnabled: false, phone: null, digest: false };
}
export async function savePrefs(q: Queryable, u: AuthUser, raw: unknown) {
  const i = z.object({ emailEnabled: z.boolean(), smsEnabled: z.boolean(), digest: z.boolean().optional(), phone: z.string().trim().max(25).nullable().optional() }).parse(raw);
  const phone = i.phone ? i.phone : null; if (phone && !phoneOk(phone)) throw bad("Enter a valid phone number, e.g. +234 801 234 5678.");
  if (i.smsEnabled && !phone) throw bad("Add a phone number to receive SMS.");
  await q.query(`INSERT INTO notification_prefs (user_id,email_enabled,sms_enabled,phone,digest) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (user_id) DO UPDATE SET email_enabled=EXCLUDED.email_enabled, sms_enabled=EXCLUDED.sms_enabled, phone=EXCLUDED.phone, digest=EXCLUDED.digest`, [u.id, i.emailEnabled, i.smsEnabled, phone, i.digest ?? false]);
  await audit(q, u, { objectType: "user", objectId: u.id, action: "user.notification_prefs_changed", after: { emailEnabled: i.emailEnabled, smsEnabled: i.smsEnabled } });
  return getPrefs(q, u.id);
}

// ---------- outbox ----------
export async function enqueueEmail(q: Queryable, to: string, subject: string, body: string, userId?: string | null, alertId?: string | null, sensitive = false) {
  await q.query(`INSERT INTO notifications (user_id,channel,to_addr,subject,body,alert_id,sensitive) VALUES ($1,'email',$2,$3,$4,$5,$6)`, [userId ?? null, to, subject, body, alertId ?? null, sensitive]);
}
/** Alert delivery honours the global channel switches and each user's own preferences. In-app alerts are never affected. */
export async function enqueueForUser(q: Queryable, userId: string, subject: string, body: string, alertId?: string, severity?: string, force = false) {
  const [s, p, u] = [await getAlertSettings(q, await userClient(q, userId)), await getPrefs(q, userId), (await q.query<any>(`SELECT email FROM users WHERE id=$1 AND status='active'`, [userId])).rows[0]];
  if (!u) return;
  const digested = !force && p.digest && alertId && severity !== "critical"; // ALT-009: non-critical alerts wait for the person's daily digest
  if (s.emailEnabled && p.emailEnabled && !digested) await enqueueEmail(q, u.email, subject, body, userId, alertId);
  if (s.smsEnabled && p.smsEnabled && p.phone) await q.query(`INSERT INTO notifications (user_id,channel,to_addr,subject,body,alert_id) VALUES ($1,'sms',$2,NULL,$3,$4)`, [userId, p.phone, `${subject}`.slice(0, 300), alertId ?? null]);
}

let transport: ReturnType<typeof nodemailer.createTransport> | null = null;
export const providers = () => ({ email: !!process.env.SMTP_URL, sms: !!process.env.SMS_WEBHOOK_URL });
async function deliver(n: any) {
  if (n.channel === "email") {
    if (!process.env.SMTP_URL) return "logged";
    transport ??= nodemailer.createTransport(process.env.SMTP_URL);
    await transport.sendMail({ from: process.env.MAIL_FROM ?? "CATS <no-reply@localhost>", to: n.to_addr, subject: n.subject ?? "CATS notification", text: n.body });
    return "sent";
  }
  if (!process.env.SMS_WEBHOOK_URL) return "logged";
  const res = await fetch(process.env.SMS_WEBHOOK_URL, { method: "POST", headers: { "Content-Type": "application/json", ...(process.env.SMS_WEBHOOK_TOKEN ? { Authorization: `Bearer ${process.env.SMS_WEBHOOK_TOKEN}` } : {}) }, body: JSON.stringify({ to: n.to_addr, message: n.body }), signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`SMS gateway answered ${res.status}`);
  return "sent";
}
/** Sends pending messages with exponential back-off (1, 2, 4, 8 min); gives up as 'failed' after 5 attempts. */
export async function dispatchPending(db: Db, limit = 25) {
  const due = (await db.query<any>(`SELECT * FROM notifications WHERE state='pending' AND next_attempt_at <= now() ORDER BY created_at LIMIT $1`, [limit])).rows;
  let sent = 0, failed = 0, logged = 0;
  for (const n of due) {
    try { const st = await deliver(n); await db.query(`UPDATE notifications SET state=$2, attempts=attempts+1, sent_at=now(), error=$3, body=CASE WHEN sensitive THEN '[removed after delivery]' ELSE body END WHERE id=$1`, [n.id, st, st === "logged" ? "No provider configured; message was logged only." : null]); st === "sent" ? sent++ : logged++; if (st === "logged" && process.env.NODE_ENV !== "test") console.log(`[notify:${n.channel}] to=${n.to_addr} ${n.subject ?? ""}`); }
    catch (e: any) {
      const attempts = n.attempts + 1; const final = attempts >= 5; failed += final ? 1 : 0;
      await db.query(`UPDATE notifications SET state=$2, attempts=$3, error=$4, next_attempt_at = now() + ($5 || ' minutes')::interval WHERE id=$1`, [n.id, final ? "failed" : "pending", attempts, String(e?.message ?? e).slice(0, 300), String(2 ** (attempts - 1))]);
    }
  }
  return { processed: due.length, sent, logged, failed };
}
export async function listOutbox(q: Queryable, f: any) {
  return (await q.query<any>(`SELECT n.id, n.channel, n.to_addr AS "to", n.subject, n.state, n.attempts, n.error, n.created_at AS "createdAt", n.sent_at AS "sentAt" FROM notifications n
    WHERE ($1::text IS NULL OR n.state=$1) AND ($2::text IS NULL OR n.channel=$2) ORDER BY n.created_at DESC LIMIT 200`, [f.state ?? null, f.channel ?? null])).rows;
}
export async function retryNotification(q: Queryable, u: AuthUser, id: string) {
  const r = await q.query<any>(`UPDATE notifications SET state='pending', attempts=0, next_attempt_at=now(), error=NULL WHERE id=$1 AND state IN ('failed','logged') RETURNING id`, [id]);
  if (!r.rows.length) throw notFound("Nothing to retry for that message");
  await audit(q, u, { objectType: "notification", objectId: id, action: "notification.retried" }); return { ok: true };
}

/** The client a person works for (from where their roles apply). */
export async function userClient(q: Queryable, userId: string): Promise<string | null> {
  return (await q.query<any>(`SELECT o.client_id AS c FROM role_assignments ra JOIN org_units o ON o.id=ra.scope_unit_id WHERE ra.user_id=$1 AND ra.role<>'system_admin' LIMIT 1`, [userId])).rows[0]?.c ?? null;
}
