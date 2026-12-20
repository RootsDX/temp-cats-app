import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import type { Queryable } from "./db.js";
import type { AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, forbidden, notFound } from "./errors.js";

// INT-002: OAuth 2.0 client-credentials for system-to-system integrations. A client is a read-only service identity limited to one unit,
// exactly like an API key, but it exchanges its secret for a short-lived bearer token instead of sending the secret on every call.
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
export const TOKEN_SECONDS = 900;
const globalOnly = (u: AuthUser) => { if (!u.assignments.some((a) => a.role === "global_admin")) throw forbidden("Only a Global Admin can manage integrations."); };

export async function createClient(q: Queryable, u: AuthUser, raw: unknown) {
  globalOnly(u);
  const i = z.object({ name: z.string().trim().min(3).max(80), scopeUnitId: z.string().uuid(), expiresAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() }).parse(raw);
  if (!(await q.query(`SELECT 1 FROM org_units WHERE id=$1 AND status='active'`, [i.scopeUnitId])).rows.length) throw bad("Choose an active organisational unit.");
  if (i.expiresAt && i.expiresAt <= new Date().toISOString().slice(0, 10)) throw bad("The expiry date must be in the future.");
  const clientId = `cats-${crypto.randomBytes(6).toString("hex")}`, secret = crypto.randomBytes(32).toString("base64url");
  const svc = (await q.query<any>(`INSERT INTO users (email,name,password_hash,must_change_password,is_service) VALUES ($1,$2,$3,false,true) RETURNING id`, [`svc-${clientId}@api.local`, `OAuth client: ${i.name}`, await bcrypt.hash(crypto.randomBytes(24).toString("hex"), 4)])).rows[0];
  await q.query(`INSERT INTO role_assignments (user_id, role, scope_unit_id) VALUES ($1,'auditor',$2)`, [svc.id, i.scopeUnitId]);
  const r = (await q.query<any>(`INSERT INTO oauth_clients (name,client_id,secret_hash,service_user_id,scope_unit_id,expires_at,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [i.name, clientId, sha(secret), svc.id, i.scopeUnitId, i.expiresAt ?? null, u.id])).rows[0];
  await audit(q, u, { objectType: "integration", objectId: r.id, action: "oauth_client.created", after: { name: i.name, clientId, scopeUnitId: i.scopeUnitId, expiresAt: i.expiresAt ?? null } });
  return { id: r.id, clientId, clientSecret: secret, tokenUrl: "/api/oauth/token", note: "Copy the client secret now. It cannot be shown again." };
}
export async function listClients(q: Queryable, u: AuthUser) {
  globalOnly(u);
  return (await q.query(`SELECT c.id, c.name, c.client_id AS "clientId", ou.name AS "scopeName", to_char(c.expires_at,'YYYY-MM-DD') AS "expiresAt", c.active, c.last_used_at AS "lastUsedAt" FROM oauth_clients c JOIN org_units ou ON ou.id=c.scope_unit_id WHERE ou.client_id IS NOT DISTINCT FROM $1::uuid ORDER BY c.created_at DESC`, [u.clientId ?? null])).rows;
}
export async function revokeClient(q: Queryable, u: AuthUser, id: string) {
  globalOnly(u); const c = (await q.query<any>(`UPDATE oauth_clients SET active=false WHERE id=$1 AND scope_unit_id IN (SELECT id FROM org_units WHERE client_id IS NOT DISTINCT FROM $2::uuid) RETURNING service_user_id, name`, [id, u.clientId ?? null])).rows[0]; if (!c) throw notFound("Client not found");
  await q.query(`UPDATE users SET status='deactivated', token_version=token_version+1 WHERE id=$1`, [c.service_user_id]);
  await audit(q, u, { objectType: "integration", objectId: id, action: "oauth_client.revoked", after: { name: c.name } }); return { ok: true };
}
/** Called on every request that carries an OAuth token, so revoking a client cuts off tokens already issued. */
export async function clientStillValid(q: Queryable, id: string) {
  return (await q.query<any>(`SELECT 1 FROM oauth_clients c JOIN users s ON s.id=c.service_user_id WHERE c.id=$1 AND c.active AND s.status='active' AND (c.expires_at IS NULL OR c.expires_at >= CURRENT_DATE)`, [id])).rows.length > 0;
}

// RFC 6749 error bodies, not the app's own error shape, because OAuth libraries expect them.
export class OAuthError extends Error { constructor(public status: number, public code: string, public description: string) { super(description); } }
const failures = new Map<string, { n: number; at: number }>();
export async function issueToken(q: Queryable, jwtSecret: string, req: { headers: Record<string, any>; body: any }) {
  const b = req.body ?? {};
  let id: string | undefined = b.client_id, secret: string | undefined = b.client_secret; const h = String(req.headers.authorization ?? "");
  if (h.startsWith("Basic ")) { const [a, ...rest] = Buffer.from(h.slice(6), "base64").toString().split(":"); id = decodeURIComponent(a); secret = decodeURIComponent(rest.join(":")); }
  if (b.grant_type !== "client_credentials") throw new OAuthError(400, "unsupported_grant_type", "Only grant_type=client_credentials is supported.");
  if (!id || !secret) throw new OAuthError(401, "invalid_client", "Send client_id and client_secret in the body, or use HTTP Basic authentication.");
  const f = failures.get(id); if (f && Date.now() - f.at < 60_000 && f.n >= 10) throw new OAuthError(429, "temporarily_unavailable", "Too many failed attempts. Wait a minute and try again.");
  const c = (await q.query<any>(`SELECT c.id, c.secret_hash, c.service_user_id FROM oauth_clients c JOIN users s ON s.id=c.service_user_id WHERE c.client_id=$1 AND c.active AND s.status='active' AND (c.expires_at IS NULL OR c.expires_at >= CURRENT_DATE)`, [id])).rows[0];
  const ok = c && crypto.timingSafeEqual(Buffer.from(sha(secret)), Buffer.from(c.secret_hash));
  if (!ok) { failures.set(id, { n: f && Date.now() - f.at < 60_000 ? f.n + 1 : 1, at: f && Date.now() - f.at < 60_000 ? f.at : Date.now() }); throw new OAuthError(401, "invalid_client", "Client authentication failed."); }
  failures.delete(id);
  await q.query(`UPDATE oauth_clients SET last_used_at=now() WHERE id=$1`, [c.id]);
  return { access_token: jwt.sign({ sub: c.service_user_id, svc: true, oc: c.id }, jwtSecret, { expiresIn: TOKEN_SECONDS }), token_type: "Bearer", expires_in: TOKEN_SECONDS };
}
