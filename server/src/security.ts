import { readSetting, writeSetting } from "./settings.js";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import QRCode from "qrcode";
import { z } from "zod";
import type { Queryable } from "./db.js";
import { ROLE_LABELS, type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { HttpError, bad, forbidden, notFound } from "./errors.js";
import { assertCanManage, checkPasswordStrength, hashPw } from "./admin.js";
import { enqueueEmail } from "./notify.js";

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const ADMIN_ROLES = ["global_admin", "country_admin", "dept_admin"];

// ---------- TOTP (RFC 6238, SHA-1, 6 digits, 30 s) ----------
const ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const b32 = (b: Buffer) => { let bits = "", out = ""; for (const x of b) bits += x.toString(2).padStart(8, "0"); for (let i = 0; i < bits.length; i += 5) out += ALPHA[parseInt(bits.slice(i, i + 5).padEnd(5, "0"), 2)]; return out; };
const unb32 = (s: string) => { let bits = ""; for (const c of s.replace(/=+$/, "")) bits += ALPHA.indexOf(c).toString(2).padStart(5, "0"); const out: number[] = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); };
export const totp = (secret: string, step: number) => { const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(step)); const h = crypto.createHmac("sha1", unb32(secret)).update(c).digest(); const o = h[19] & 15; return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, "0"); };
/** Returns the matched time step (so a code cannot be used twice), or null. Accepts one step either side for clock drift. */
const matchStep = (secret: string, code: string, last: number) => { const now = Math.floor(Date.now() / 30000); for (const w of [0, -1, 1]) { const st = now + w; if (st > last && crypto.timingSafeEqual(Buffer.from(totp(secret, st)), Buffer.from(code.padStart(6, "0").slice(0, 6)))) return st; } return null; };

// ---------- throttling for second-factor and link endpoints ----------
const tries = new Map<string, { n: number; until: number }>();
export function throttle(key: string, max: number, windowMs: number) { const t = tries.get(key); if (t && t.until > Date.now() && t.n >= max) throw new HttpError(429, "Too many attempts. Try again in a few minutes.", "SEC-002"); tries.set(key, { n: (t && t.until > Date.now() ? t.n : 0) + 1, until: t && t.until > Date.now() ? t.until : Date.now() + windowMs }); }
export const clearThrottle = (key: string) => tries.delete(key);

// ---------- policy ----------
export interface SecurityPolicy { mfaRequiredForAdmins: boolean; mfaRequiredRoles: string[]; sessionHours: number; idleMinutes: number; maxSessions: number }
const DEFAULT_POLICY: SecurityPolicy = { mfaRequiredForAdmins: false, mfaRequiredRoles: [], sessionHours: 12, idleMinutes: 0, maxSessions: 0 };
const ROLE_KEYS = Object.keys(ROLE_LABELS);
const cache = new Map<string, { at: number; v: SecurityPolicy }>();
export async function getPolicy(q: Queryable, clientId?: string | null): Promise<SecurityPolicy> { const k = clientId ?? ""; const c = cache.get(k); if (c && Date.now() - c.at < 5000) return c.v; const r = await readSetting<any>(q, "security", clientId); const v = { ...DEFAULT_POLICY, ...(r.value ?? {}) }; cache.set(k, { at: Date.now(), v }); return v; }
export const roleRequiresMfa = (p: SecurityPolicy, roles: string[]) => roles.some((r) => (ADMIN_ROLES.includes(r) && p.mfaRequiredForAdmins) || p.mfaRequiredRoles.includes(r));
export async function savePolicy(q: Queryable, u: AuthUser, raw: unknown) {
  const before = await getPolicy(q, u.clientId);
  const v: SecurityPolicy = z.object({ mfaRequiredForAdmins: z.boolean(), mfaRequiredRoles: z.array(z.string()).optional(), sessionHours: z.number().int().min(1).max(72).optional(), idleMinutes: z.number().int().min(0).max(480).optional(), maxSessions: z.number().int().min(0).max(10).optional() }).strict()
    .transform((x) => ({ ...before, ...x })).parse(raw);
  if (v.mfaRequiredRoles.some((r) => !ROLE_KEYS.includes(r))) throw bad("Unknown role in the two-factor list.");
  if (roleRequiresMfa(v, u.assignments.map((a) => a.role)) && !(await q.query<any>(`SELECT mfa_enabled FROM users WHERE id=$1`, [u.id])).rows[0].mfa_enabled) throw bad("Turn on your own two-factor sign-in first, so you are not locked out by this rule.");
  await writeSetting(q, "security", u.clientId, v, u.id);
  cache.clear(); await audit(q, u, { objectType: "config", action: "security.policy_changed", before, after: v }); return v;
}
export async function mfaSetupRequired(q: Queryable, mfaEnabled: boolean, roles: string[], clientId?: string | null) { return !mfaEnabled && roleRequiresMfa(await getPolicy(q, clientId), roles); }

// ---------- sessions: lifetime, idle timeout, concurrent limit ----------
const clientOfUser = async (q: Queryable, userId: string) => (await q.query<any>(`SELECT o.client_id AS c FROM role_assignments ra JOIN org_units o ON o.id=ra.scope_unit_id WHERE ra.user_id=$1 AND ra.role<>'system_admin' LIMIT 1`, [userId])).rows[0]?.c ?? null;
export async function createSession(q: Queryable, userId: string) {
  const p = await getPolicy(q, await clientOfUser(q, userId)); const id = (await q.query<any>(`INSERT INTO user_sessions (user_id) VALUES ($1) RETURNING id`, [userId])).rows[0].id;
  if (p.maxSessions > 0) await q.query(`UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL AND id NOT IN (SELECT id FROM user_sessions WHERE user_id=$1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT $2)`, [userId, p.maxSessions]);
  return { id, hours: p.sessionHours };
}
/** Throws if the session was ended, replaced by a newer sign-in, or has been idle too long. Tokens issued before sessions existed (no sid) stay valid until they expire. */
export async function touchSession(q: Queryable, sid: string | undefined, userId: string) {
  if (!sid) return; const p = await getPolicy(q, await clientOfUser(q, userId));
  const s = (await q.query<any>(`SELECT revoked_at, extract(epoch FROM (now()-last_seen))::int AS idle FROM user_sessions WHERE id=$1 AND user_id=$2`, [sid, userId])).rows[0];
  if (!s || s.revoked_at) throw new HttpError(401, "This session was ended. Sign in again.", "SEC-004");
  if (p.idleMinutes > 0 && s.idle > p.idleMinutes * 60) { await q.query(`UPDATE user_sessions SET revoked_at=now() WHERE id=$1`, [sid]); throw new HttpError(401, "You were signed out after a period of inactivity.", "SEC-005"); }
  if (s.idle > 30) await q.query(`UPDATE user_sessions SET last_seen=now() WHERE id=$1`, [sid]);
}
export async function endSession(q: Queryable, sid: string | undefined, userId: string) { if (sid) await q.query(`UPDATE user_sessions SET revoked_at=now() WHERE id=$1 AND user_id=$2`, [sid, userId]); }

// ---------- MFA enrolment ----------
export async function mfaStatus(q: Queryable, u: AuthUser) { const r = (await q.query<any>(`SELECT mfa_enabled, jsonb_array_length(mfa_recovery)::int AS left FROM users WHERE id=$1`, [u.id])).rows[0]; return { enabled: r.mfa_enabled, recoveryCodesLeft: r.mfa_enabled ? r.left : 0, required: await mfaSetupRequired(q, r.mfa_enabled, u.assignments.map((a) => a.role)) }; }
export async function mfaBegin(q: Queryable, u: AuthUser) {
  const cur = (await q.query<any>(`SELECT mfa_enabled FROM users WHERE id=$1`, [u.id])).rows[0]; if (cur.mfa_enabled) throw bad("Two-factor sign-in is already on. Turn it off first to enrol a new device.");
  const secret = b32(crypto.randomBytes(20)); await q.query(`UPDATE users SET mfa_secret=$2 WHERE id=$1`, [u.id, secret]);
  const issuer = process.env.MFA_ISSUER ?? "CATS"; const url = `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(u.email)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
  return { secret, otpauthUrl: url, qr: await QRCode.toDataURL(url, { margin: 1, width: 220 }) };
}
const newCodes = () => Array.from({ length: 10 }, () => { const h = crypto.randomBytes(5).toString("hex"); return `${h.slice(0, 5)}-${h.slice(5)}`; });
export async function mfaEnable(q: Queryable, u: AuthUser, code: string) {
  throttle(`mfa-enable:${u.id}`, 8, 10 * 60_000);
  const r = (await q.query<any>(`SELECT mfa_secret, mfa_enabled FROM users WHERE id=$1`, [u.id])).rows[0]; if (!r.mfa_secret || r.mfa_enabled) throw bad("Start the set-up first.");
  const step = matchStep(r.mfa_secret, String(code).trim(), 0); if (step === null) throw bad("That code is not right. Check the time on your phone and try the next code.");
  const codes = newCodes();
  await q.query(`UPDATE users SET mfa_enabled=true, mfa_last_step=$2, mfa_recovery=$3::jsonb WHERE id=$1`, [u.id, step, JSON.stringify(codes.map(sha))]);
  clearThrottle(`mfa-enable:${u.id}`); await audit(q, u, { objectType: "user", objectId: u.id, action: "mfa.enabled" }); return { recoveryCodes: codes };
}
/** First-factor-passed users prove the second factor with an app code or a one-time recovery code. */
export async function checkSecondFactor(q: Queryable, userId: string, code: string) {
  const r = (await q.query<any>(`SELECT mfa_secret, mfa_last_step, mfa_recovery FROM users WHERE id=$1 AND mfa_enabled`, [userId])).rows[0]; if (!r) return false; const c = code.trim();
  if (/^\d{6}$/.test(c)) { const st = matchStep(r.mfa_secret, c, Number(r.mfa_last_step)); if (st === null) return false; await q.query(`UPDATE users SET mfa_last_step=$2 WHERE id=$1`, [userId, st]); return true; }
  const h = sha(c.toLowerCase()); if (!r.mfa_recovery.includes(h)) return false;
  await q.query(`UPDATE users SET mfa_recovery=(SELECT COALESCE(jsonb_agg(x),'[]'::jsonb) FROM jsonb_array_elements(mfa_recovery) x WHERE x <> to_jsonb($2::text)) WHERE id=$1`, [userId, h]); return true;
}
export async function mfaDisable(q: Queryable, u: AuthUser, password: string, code: string) {
  const r = (await q.query<any>(`SELECT password_hash, mfa_enabled FROM users WHERE id=$1`, [u.id])).rows[0]; if (!r.mfa_enabled) throw bad("Two-factor sign-in is not on.");
  if (await mfaSetupRequired(q, false, u.assignments.map((a) => a.role), u.clientId)) throw forbidden("Your role requires two-factor sign-in, so it cannot be turned off.");
  throttle(`mfa-disable:${u.id}`, 5, 10 * 60_000);
  if (!(await bcrypt.compare(password, r.password_hash)) || !(await checkSecondFactor(q, u.id, code))) throw bad("Password or code is incorrect.");
  await q.query(`UPDATE users SET mfa_enabled=false, mfa_secret=NULL, mfa_recovery='[]', token_version=token_version+1 WHERE id=$1`, [u.id]);
  clearThrottle(`mfa-disable:${u.id}`); await audit(q, u, { objectType: "user", objectId: u.id, action: "mfa.disabled" }); return { ok: true };
}
export async function adminResetMfa(q: Queryable, u: AuthUser, id: string) {
  const t = (await q.query<any>(`SELECT 1 FROM users WHERE id=$1`, [id])).rows[0]; if (!t) throw notFound("User not found"); await assertCanManage(q, u, id);
  await q.query(`UPDATE users SET mfa_enabled=false, mfa_secret=NULL, mfa_recovery='[]', token_version=token_version+1 WHERE id=$1`, [id]);
  await audit(q, u, { objectType: "user", objectId: id, action: "mfa.reset_by_admin" }); return { ok: true };
}

// ---------- invitation and reset links ----------
const base = () => (process.env.PUBLIC_URL ?? "http://localhost:4000").replace(/\/$/, "");
export async function issueLink(q: Queryable, actor: AuthUser | null, userId: string, kind: "invite" | "reset") {
  const u = (await q.query<any>(`SELECT id, email, status, is_service FROM users WHERE id=$1`, [userId])).rows[0]; if (!u) throw notFound("User not found");
  if (u.status !== "active" || u.is_service) throw bad("Links can only be sent to active people.");
  await q.query(`UPDATE auth_tokens SET used_at=now() WHERE user_id=$1 AND kind=$2 AND used_at IS NULL`, [userId, kind]);
  const raw = crypto.randomBytes(32).toString("base64url"); const hours = kind === "invite" ? 72 : 1;
  await q.query(`INSERT INTO auth_tokens (user_id, kind, token_hash, expires_at) VALUES ($1,$2,$3, now() + ($4::int * interval '1 hour'))`, [userId, kind, sha(raw), hours]);
  const link = `${base()}/set-password?token=${raw}`;
  await enqueueEmail(q, u.email, kind === "invite" ? "Welcome to CATS: set your password" : "CATS password reset", `${kind === "invite" ? "An account has been created for you." : "A password reset was requested for your account."} Open this link to choose a password (valid for ${hours === 1 ? "1 hour" : hours + " hours"}, one use only): ${link}\nIf you did not expect this message, ignore it.`, u.id, null, true);
  await audit(q, actor, { objectType: "user", objectId: userId, action: `user.${kind}_link_sent` }); return { ok: true };
}
/** Always answers the same way, so it cannot be used to discover which emails have accounts. */
export async function forgotPassword(q: Queryable, email: string) {
  const e = email.toLowerCase(); throttle(`forgot:${e}`, 3, 60 * 60_000);
  const u = (await q.query<any>(`SELECT id FROM users WHERE lower(email)=$1 AND status='active' AND NOT is_service`, [e])).rows[0]; if (u) await issueLink(q, null, u.id, "reset");
  return { ok: true, message: "If that email belongs to an active account, a reset link has been sent." };
}
export async function setPasswordWithToken(q: Queryable, token: string, password: string) {
  throttle(`token:${sha(token).slice(0, 12)}`, 10, 15 * 60_000);
  const t = (await q.query<any>(`SELECT id, user_id, kind FROM auth_tokens WHERE token_hash=$1 AND used_at IS NULL AND expires_at > now()`, [sha(token)])).rows[0];
  if (!t) throw new HttpError(400, "This link is invalid or has expired. Ask for a new one.", "SEC-007");
  checkPasswordStrength(password);
  await q.query(`UPDATE users SET password_hash=$2, must_change_password=false, token_version=token_version+1 WHERE id=$1 AND status='active'`, [t.user_id, await hashPw(password)]);
  await q.query(`UPDATE auth_tokens SET used_at=now() WHERE user_id=$1 AND used_at IS NULL`, [t.user_id]);
  const u = (await q.query<any>(`SELECT id, email FROM users WHERE id=$1`, [t.user_id])).rows[0];
  await audit(q, u, { objectType: "user", objectId: u.id, action: t.kind === "invite" ? "user.invite_accepted" : "user.password_reset_by_link" }); return { ok: true };
}

// ---------- remote wipe of offline data ----------
export async function requestWipe(q: Queryable, u: AuthUser, id: string) {
  const t = (await q.query<any>(`SELECT email FROM users WHERE id=$1`, [id])).rows[0]; if (!t) throw notFound("User not found"); await assertCanManage(q, u, id);
  await q.query(`UPDATE users SET wipe_requested=true, token_version=token_version+1 WHERE id=$1`, [id]);
  await audit(q, u, { objectType: "user", objectId: id, action: "device.wipe_requested", after: { email: t.email } }); return { ok: true };
}
export const ackWipe = async (q: Queryable, u: AuthUser) => { await q.query(`UPDATE users SET wipe_requested=false WHERE id=$1`, [u.id]); await audit(q, u, { objectType: "user", objectId: u.id, action: "device.wipe_done" }); return { ok: true }; };
