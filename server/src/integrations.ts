import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import type { Db, Queryable } from "./db.js";
import { type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, forbidden, notFound } from "./errors.js";

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const globalOnly = (u: AuthUser) => { if (!u.assignments.some((a) => a.role === "global_admin")) throw forbidden("Only a Global Admin can manage integrations."); };

// ---------- API keys: read-only service identities, limited to one organisational unit ----------
export async function createApiKey(q: Queryable, u: AuthUser, raw: unknown) {
  globalOnly(u);
  const i = z.object({ name: z.string().trim().min(3).max(80), scopeUnitId: z.string().uuid(), kind: z.enum(["read", "ingest", "directory"]).default("read"), defaultRole: z.string().max(40).optional(), expiresAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() }).parse(raw);
  if (!(await q.query(`SELECT 1 FROM org_units WHERE id=$1 AND status='active'`, [i.scopeUnitId])).rows.length) throw bad("Choose an active organisational unit.");
  if (i.expiresAt && i.expiresAt <= new Date().toISOString().slice(0, 10)) throw bad("The expiry date must be in the future.");
  const prefix = crypto.randomBytes(4).toString("hex"); const secret = crypto.randomBytes(24).toString("base64url"); const key = `cats_${prefix}_${secret}`;
  const svc = (await q.query<any>(`INSERT INTO users (email,name,password_hash,must_change_password,is_service) VALUES ($1,$2,$3,false,true) RETURNING id`, [`svc-${prefix}@api.local`, `API key: ${i.name}`, await bcrypt.hash(crypto.randomBytes(24).toString("hex"), 4)])).rows[0];
  await q.query(`INSERT INTO role_assignments (user_id, role, scope_unit_id) VALUES ($1,$3,$2)`, [svc.id, i.scopeUnitId, i.kind === "ingest" ? "dept_admin" : "auditor"]);
  const r = (await q.query<any>(`INSERT INTO api_keys (name, prefix, key_hash, service_user_id, scope_unit_id, expires_at, created_by, kind, default_role) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [i.name, prefix, sha(key), svc.id, i.scopeUnitId, i.expiresAt ?? null, u.id, i.kind, i.kind === "directory" ? (i.defaultRole ?? "custodian") : null])).rows[0];
  await audit(q, u, { objectType: "integration", objectId: r.id, action: "apikey.created", after: { name: i.name, kind: i.kind, scopeUnitId: i.scopeUnitId, expiresAt: i.expiresAt ?? null } });
  return { id: r.id, key, note: "Copy this key now. It cannot be shown again." };
}
export async function listApiKeys(q: Queryable, u: AuthUser) { globalOnly(u); return (await q.query(`SELECT k.id, k.name, k.kind, k.default_role AS "defaultRole", 'cats_' || k.prefix || '_…' AS "keyHint", ou.name AS "scopeName", to_char(k.expires_at,'YYYY-MM-DD') AS "expiresAt", k.active, k.last_used_at AS "lastUsedAt", k.created_at AS "createdAt" FROM api_keys k JOIN org_units ou ON ou.id=k.scope_unit_id WHERE ou.client_id IS NOT DISTINCT FROM $1::uuid ORDER BY k.created_at DESC`, [u.clientId ?? null])).rows; }
export async function revokeApiKey(q: Queryable, u: AuthUser, id: string) {
  globalOnly(u); const k = (await q.query<any>(`UPDATE api_keys SET active=false WHERE id=$1 AND scope_unit_id IN (SELECT id FROM org_units WHERE client_id IS NOT DISTINCT FROM $2::uuid) RETURNING service_user_id, name`, [id, u.clientId ?? null])).rows[0]; if (!k) throw notFound("Key not found");
  await q.query(`UPDATE users SET status='deactivated', token_version=token_version+1 WHERE id=$1`, [k.service_user_id]);
  await audit(q, u, { objectType: "integration", objectId: id, action: "apikey.revoked", after: { name: k.name } }); return { ok: true };
}
/** Resolves an X-API-Key header to a service user, or null. */
export async function resolveApiKey(q: Queryable, key: string) {
  const k = (await q.query<any>(`SELECT k.id, k.service_user_id AS "userId", k.kind, k.scope_unit_id AS "scopeUnitId", k.default_role AS "defaultRole", k.last_used_at AS "lastUsedAt" FROM api_keys k JOIN users s ON s.id=k.service_user_id WHERE k.key_hash=$1 AND k.active AND s.status='active' AND (k.expires_at IS NULL OR k.expires_at >= CURRENT_DATE)`, [sha(key)])).rows[0];
  if (k && (!k.lastUsedAt || Date.now() - new Date(k.lastUsedAt).getTime() > 60_000)) await q.query(`UPDATE api_keys SET last_used_at=now() WHERE id=$1`, [k.id]);
  return k ?? null;
}

// ---------- webhooks ----------
export function assertSafeUrl(raw: string) {
  let u: URL; try { u = new URL(raw); } catch { throw bad("Enter a full web address, for example https://example.com/hook."); }
  const prod = process.env.NODE_ENV === "production";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && !prod)) throw bad("Webhook addresses must use https.");
  const h = u.hostname.toLowerCase();
  if (/^169\.254\./.test(h) || h === "metadata.google.internal") throw bad("That address is not allowed.");
  if (prod && (h === "localhost" || h.endsWith(".local") || h === "[::1]" || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(h))) throw bad("Webhook addresses must be on the public internet.");
  return u;
}
const Events = z.array(z.string().regex(/^(\*|[a-z_]+(\.[a-z_]+)*\.?)$/)).min(1).max(20);
export async function createWebhook(q: Queryable, u: AuthUser, raw: unknown) {
  globalOnly(u); const i = z.object({ name: z.string().trim().min(3).max(80), url: z.string().url().max(500), events: Events }).parse(raw); assertSafeUrl(i.url);
  const secret = crypto.randomBytes(24).toString("hex");
  const r = (await q.query<any>(`INSERT INTO webhooks (name,url,secret,events,created_by,client_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [i.name, i.url, secret, i.events, u.id, u.clientId ?? null])).rows[0];
  await audit(q, u, { objectType: "integration", objectId: r.id, action: "webhook.created", after: { name: i.name, url: i.url, events: i.events } });
  return { id: r.id, secret, note: "Use this secret to verify the X-CATS-Signature header. It cannot be shown again." };
}
export async function listWebhooks(q: Queryable, u: AuthUser) { globalOnly(u); return (await q.query(`SELECT w.id, w.name, w.url, w.events, w.active, (SELECT count(*)::int FROM webhook_deliveries d WHERE d.webhook_id=w.id AND d.state='failed') AS failed, (SELECT count(*)::int FROM webhook_deliveries d WHERE d.webhook_id=w.id AND d.state='pending') AS pending FROM webhooks w WHERE w.client_id IS NOT DISTINCT FROM $1::uuid ORDER BY w.created_at DESC`, [u.clientId ?? null])).rows; }
export async function setWebhookActive(q: Queryable, u: AuthUser, id: string, active: boolean) { globalOnly(u); const r = await q.query(`UPDATE webhooks SET active=$2 WHERE id=$1 AND client_id IS NOT DISTINCT FROM $3::uuid RETURNING id`, [id, active, u.clientId ?? null]); if (!r.rows.length) throw notFound("Webhook not found"); await audit(q, u, { objectType: "integration", objectId: id, action: active ? "webhook.enabled" : "webhook.disabled" }); return { ok: true }; }
export async function deleteWebhook(q: Queryable, u: AuthUser, id: string) { globalOnly(u); const r = await q.query(`DELETE FROM webhooks WHERE id=$1 AND client_id IS NOT DISTINCT FROM $2::uuid RETURNING id`, [id, u.clientId ?? null]); if (!r.rows.length) throw notFound("Webhook not found"); await audit(q, u, { objectType: "integration", objectId: id, action: "webhook.deleted" }); return { ok: true }; }
export async function listDeliveries(q: Queryable, u: AuthUser) { globalOnly(u); return (await q.query(`SELECT d.id, w.name AS webhook, d.event, d.state, d.attempts, d.status_code AS "statusCode", d.error, d.created_at AS "createdAt" FROM webhook_deliveries d JOIN webhooks w ON w.id=d.webhook_id WHERE w.client_id IS NOT DISTINCT FROM $1::uuid ORDER BY d.created_at DESC LIMIT 100`, [u.clientId ?? null])).rows; }
export async function retryDelivery(q: Queryable, u: AuthUser, id: string) { globalOnly(u); const r = await q.query(`UPDATE webhook_deliveries SET state='pending', attempts=0, next_attempt_at=now(), error=NULL WHERE id=$1 AND webhook_id IN (SELECT id FROM webhooks WHERE client_id IS NOT DISTINCT FROM $2::uuid) RETURNING id`, [id, u.clientId ?? null]); if (!r.rows.length) throw notFound("Delivery not found"); return { ok: true }; }

const BACKOFF_MIN = [1, 2, 4, 8, 16]; const MAX_ATTEMPTS = 6;
async function post(w: { url: string; secret: string }, id: string, event: string, payload: any) {
  assertSafeUrl(w.url); const body = JSON.stringify({ id, ...payload }); const sig = crypto.createHmac("sha256", w.secret).update(body).digest("hex");
  const res = await fetch(w.url, { method: "POST", headers: { "Content-Type": "application/json", "User-Agent": "CATS-Webhook/1", "X-CATS-Event": event, "X-CATS-Delivery": id, "X-CATS-Signature": `sha256=${sig}` }, body, signal: AbortSignal.timeout(5000), redirect: "error" });
  return res.status;
}
export async function testWebhook(q: Queryable, u: AuthUser, id: string) {
  globalOnly(u); const w = (await q.query<any>(`SELECT url, secret FROM webhooks WHERE id=$1 AND client_id IS NOT DISTINCT FROM $2::uuid`, [id, u.clientId ?? null])).rows[0]; if (!w) throw notFound("Webhook not found");
  try { const code = await post(w, crypto.randomUUID(), "webhook.test", { event: "webhook.test", at: new Date().toISOString(), data: { hello: "from CATS" } }); return { ok: code >= 200 && code < 300, statusCode: code }; } catch (e: any) { return { ok: false, error: String(e.cause?.code ?? e.message).slice(0, 200) }; }
}
/** Sends due deliveries; retries with back-off, then marks failed. Safe to call often. */
export async function dispatchWebhooks(db: Db) {
  const due = (await db.query<any>(`SELECT d.id, d.event, d.payload, d.attempts, w.url, w.secret FROM webhook_deliveries d JOIN webhooks w ON w.id=d.webhook_id WHERE d.state='pending' AND d.next_attempt_at <= now() AND w.active ORDER BY d.created_at LIMIT 50`)).rows; let sent = 0;
  for (const d of due) {
    let code: number | null = null, err: string | null = null;
    try { code = await post(d, d.id, d.event, d.payload); if (code < 200 || code >= 300) err = `HTTP ${code}`; } catch (e: any) { err = String(e.cause?.code ?? e.message).slice(0, 200); }
    const n = d.attempts + 1;
    if (!err) { await db.query(`UPDATE webhook_deliveries SET state='sent', attempts=$2, status_code=$3, sent_at=now(), error=NULL WHERE id=$1`, [d.id, n, code]); sent++; }
    else if (n >= MAX_ATTEMPTS) await db.query(`UPDATE webhook_deliveries SET state='failed', attempts=$2, status_code=$3, error=$4 WHERE id=$1`, [d.id, n, code, err]);
    else await db.query(`UPDATE webhook_deliveries SET attempts=$2, status_code=$3, error=$4, next_attempt_at=now() + ($5::int * interval '1 minute') WHERE id=$1`, [d.id, n, code, err, BACKOFF_MIN[n - 1]]);
  }
  await db.query(`DELETE FROM webhook_deliveries WHERE state='sent' AND sent_at < now() - interval '30 days'`);
  return sent;
}
