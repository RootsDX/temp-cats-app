import { checkSecondFactor, throttle } from "./security.js";
import { readSetting, writeSetting } from "./settings.js";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { z } from "zod";
import type { Queryable } from "./db.js";
import { ROLE_LABELS, descendants, scopeFor, type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, conflict, forbidden, notFound } from "./errors.js";
import { enqueueEmail } from "./notify.js";

/** Which roles each administrator may hand out (prevents privilege escalation, e.g. a department admin creating a global admin). */
export const GRANTABLE: Record<string, string[]> = {
  global_admin: Object.keys(ROLE_LABELS),
  country_admin: ["country_admin", "dept_admin", "custodian", "compliance", "approver", "auditor"],
  dept_admin: ["custodian", "approver", "compliance"],
};
export const grantable = (u: AuthUser) => [...new Set(u.assignments.flatMap((a) => GRANTABLE[a.role] ?? []))];
const isGlobal = (u: AuthUser) => u.assignments.some((a) => a.role === "global_admin");

export const tempPassword = () => { const b = crypto.randomBytes(9).toString("base64url"); return `Cats-${b}9!`; };
export const hashPw = (p: string) => bcrypt.hash(p, 10);
export function checkPasswordStrength(p: string) { if (p.length < 10 || !/[a-z]/.test(p) || !/[A-Z]/.test(p) || !/\d/.test(p)) throw bad("Password must be at least 10 characters with upper case, lower case and a number."); }

export async function assertScope(q: Queryable, u: AuthUser, action: string, unitId: string) {
  if (!(await scopeFor(q, u, action)).has(unitId)) throw forbidden("That organisational unit is outside your administrative scope.");
}
export async function assertCanManage(q: Queryable, u: AuthUser, targetId: string) {
  const scope = await scopeFor(q, u, "user.manage");
  const rows = (await q.query<any>(`SELECT scope_unit_id FROM role_assignments WHERE user_id=$1`, [targetId])).rows;
  if (rows.some((r) => !scope.has(r.scope_unit_id))) throw forbidden("This user has access outside your administrative scope.");
}
async function lastGlobalAdmin(q: Queryable, userId: string) {
  const n = (await q.query<any>(`SELECT count(DISTINCT u.id)::int AS n FROM role_assignments ra JOIN users u ON u.id=ra.user_id WHERE ra.role='global_admin' AND u.status='active' AND u.id<>$1`, [userId])).rows[0].n;
  const isG = (await q.query<any>(`SELECT 1 FROM role_assignments WHERE user_id=$1 AND role='global_admin'`, [userId])).rows.length > 0;
  return isG && n === 0;
}

export async function listUsers(q: Queryable, u: AuthUser, f: any) {
  const scope = [...(await scopeFor(q, u, "user.manage"))];
  const rows = (await q.query<any>(
    `SELECT us.id, us.email, us.name, us.status, us.created_at AS "createdAt", us.must_change_password AS "mustChangePassword",
       COALESCE(json_agg(json_build_object('id', ra.id, 'role', ra.role, 'scopeUnitId', ra.scope_unit_id, 'scopeName', ou.name) ORDER BY ou.name) FILTER (WHERE ra.id IS NOT NULL), '[]') AS roles
     FROM users us LEFT JOIN role_assignments ra ON ra.user_id=us.id LEFT JOIN org_units ou ON ou.id=ra.scope_unit_id
     WHERE us.id IN (SELECT user_id FROM role_assignments WHERE scope_unit_id = ANY($1::uuid[]) UNION SELECT $2::uuid)
       AND ($3::text IS NULL OR us.status=$3) AND ($4::text IS NULL OR us.name ILIKE $4 OR us.email ILIKE $4)
     GROUP BY us.id ORDER BY us.name`, [scope, u.id, f.status ?? null, f.q ? `%${f.q}%` : null])).rows;
  return rows.filter((r: any) => !f.role || r.roles.some((x: any) => x.role === f.role) ).map((r: any) => ({ ...r, roles: r.roles.map((x: any) => ({ ...x, roleLabel: ROLE_LABELS[x.role] })), manageable: r.roles.every((x: any) => scope.includes(x.scopeUnitId)) && r.id !== u.id }));
}

const RoleIn = z.object({ role: z.string(), scopeUnitId: z.string().uuid() });
const NewUser = z.object({ email: z.string().email().max(200), name: z.string().trim().min(2).max(120), roles: z.array(RoleIn).min(1), password: z.string().optional() });

export async function createUser(q: Queryable, u: AuthUser, raw: unknown, source = "web") {
  const i = NewUser.parse(raw);
  await validateRoles(q, u, i.roles);
  const email = i.email.toLowerCase();
  if ((await q.query<any>(`SELECT 1 FROM users WHERE lower(email)=$1`, [email])).rows.length) throw conflict(`A user with email ${email} already exists.`);
  const pw = i.password ?? tempPassword(); if (i.password) checkPasswordStrength(pw);
  const r = (await q.query<any>(`INSERT INTO users (email,name,password_hash,must_change_password) VALUES ($1,$2,$3,true) RETURNING id`, [email, i.name, await hashPw(pw)])).rows[0];
  for (const x of i.roles) await q.query(`INSERT INTO role_assignments (user_id, role, scope_unit_id) VALUES ($1,$2,$3)`, [r.id, x.role, x.scopeUnitId]);
  await audit(q, u, { objectType: "user", objectId: r.id, unitId: i.roles[0].scopeUnitId, action: "user.created", after: { email, roles: i.roles }, source });
  await enqueueEmail(q, email, "Your CATS account", `An account was created for you. Temporary password: ${pw}. You must change it at first sign-in.`, r.id, null, true);
  return { id: r.id, email, temporaryPassword: pw };
}
async function validateRoles(q: Queryable, u: AuthUser, roles: z.infer<typeof RoleIn>[]) {
  const ok = grantable(u);
  for (const x of roles) {
    if (!ROLE_LABELS[x.role]) throw bad(`Unknown role '${x.role}'`);
    if (!ok.includes(x.role)) throw forbidden(`You cannot grant the ${ROLE_LABELS[x.role]} role.`);
    await assertScope(q, u, "user.manage", x.scopeUnitId);
  }
}

export async function updateUser(q: Queryable, u: AuthUser, id: string, raw: unknown) {
  const i = z.object({ name: z.string().trim().min(2).max(120).optional(), status: z.enum(["active", "suspended", "deactivated"]).optional() }).parse(raw);
  const t = (await q.query<any>(`SELECT * FROM users WHERE id=$1`, [id])).rows[0]; if (!t) throw notFound("User not found");
  await assertCanManage(q, u, id);
  if (id === u.id && i.status && i.status !== "active") throw forbidden("You cannot deactivate your own account.");
  if (i.status && i.status !== "active" && (await lastGlobalAdmin(q, id))) throw conflict("This is the last active Global Admin; it cannot be deactivated.");
  await q.query(`UPDATE users SET name=COALESCE($2,name), status=COALESCE($3,status), token_version = token_version + CASE WHEN $3 IS NOT NULL AND $3<>'active' THEN 1 ELSE 0 END WHERE id=$1`, [id, i.name ?? null, i.status ?? null]); // bump token_version: kills live sessions
  await audit(q, u, { objectType: "user", objectId: id, action: i.status ? `user.${i.status}` : "user.updated", before: { name: t.name, status: t.status }, after: i });
  return { ok: true };
}
export async function addRole(q: Queryable, u: AuthUser, id: string, raw: unknown) {
  const r = RoleIn.parse(raw);
  if (!(await q.query<any>(`SELECT 1 FROM users WHERE id=$1`, [id])).rows.length) throw notFound("User not found");
  await assertCanManage(q, u, id); await validateRoles(q, u, [r]);
  if ((await q.query<any>(`SELECT 1 FROM role_assignments WHERE user_id=$1 AND role=$2 AND scope_unit_id=$3`, [id, r.role, r.scopeUnitId])).rows.length) throw conflict("The user already has this role in this unit.");
  await q.query(`INSERT INTO role_assignments (user_id, role, scope_unit_id) VALUES ($1,$2,$3)`, [id, r.role, r.scopeUnitId]);
  await q.query(`UPDATE users SET token_version=token_version+1 WHERE id=$1`, [id]);
  await audit(q, u, { objectType: "user", objectId: id, unitId: r.scopeUnitId, action: "role.granted", after: r });
  return { ok: true };
}
export async function removeRole(q: Queryable, u: AuthUser, id: string, assignmentId: string) {
  const a = (await q.query<any>(`SELECT * FROM role_assignments WHERE id=$1 AND user_id=$2`, [assignmentId, id])).rows[0]; if (!a) throw notFound("Role assignment not found");
  await assertCanManage(q, u, id);
  if (id === u.id) throw forbidden("You cannot remove your own roles.");
  const count = (await q.query<any>(`SELECT count(*)::int AS n FROM role_assignments WHERE user_id=$1`, [id])).rows[0].n;
  if (count <= 1) throw conflict("A user must keep at least one role; deactivate the user instead.");
  if (a.role === "global_admin" && (await lastGlobalAdmin(q, id))) throw conflict("This is the last Global Admin.");
  await q.query(`DELETE FROM role_assignments WHERE id=$1`, [assignmentId]);
  await q.query(`UPDATE users SET token_version=token_version+1 WHERE id=$1`, [id]);
  await audit(q, u, { objectType: "user", objectId: id, unitId: a.scope_unit_id, action: "role.revoked", before: { role: a.role, scopeUnitId: a.scope_unit_id } });
  return { ok: true };
}
export async function resetPassword(q: Queryable, u: AuthUser, id: string) {
  const t = (await q.query<any>(`SELECT email FROM users WHERE id=$1`, [id])).rows[0]; if (!t) throw notFound("User not found");
  await assertCanManage(q, u, id);
  const pw = tempPassword();
  await q.query(`UPDATE users SET password_hash=$2, must_change_password=true, token_version=token_version+1 WHERE id=$1`, [id, await hashPw(pw)]);
  await audit(q, u, { objectType: "user", objectId: id, action: "user.password_reset" });
  await enqueueEmail(q, t.email, "CATS password reset", `Your temporary password is ${pw}. You must change it at next sign-in.`, id, null, true);
  return { temporaryPassword: pw };
}
export async function changeOwnPassword(q: Queryable, u: AuthUser, current: string, next: string) {
  const row = (await q.query<any>(`SELECT password_hash FROM users WHERE id=$1`, [u.id])).rows[0];
  if (!(await bcrypt.compare(current, row.password_hash))) throw bad("Current password is incorrect.");
  checkPasswordStrength(next); if (current === next) throw bad("Choose a password different from the current one.");
  await q.query(`UPDATE users SET password_hash=$2, must_change_password=false, token_version=token_version+1 WHERE id=$1`, [u.id, await hashPw(next)]);
  await audit(q, u, { objectType: "user", objectId: u.id, action: "user.password_changed" });
  const tv = (await q.query<any>(`SELECT token_version FROM users WHERE id=$1`, [u.id])).rows[0].token_version;
  return { tokenVersion: tv as number };
}

// ---------- organisation configuration ----------
export async function listOrgAdmin(q: Queryable, u: AuthUser) {
  const roots = u.assignments.filter((a) => a.role === "global_admin" || a.role === "country_admin").map((a) => a.scopeUnitId);
  if (!roots.length) throw forbidden();
  const rows = (await q.query<any>(
    `WITH RECURSIVE t AS (SELECT * FROM org_units WHERE id = ANY($1::uuid[]) UNION SELECT o.* FROM org_units o JOIN t ON o.parent_id=t.id)
     SELECT t.id, t.type, t.name, t.code, t.parent_id AS "parentId", t.status, t.country_id AS "countryId",
       (SELECT count(*)::int FROM assets a WHERE a.org_unit_id=t.id) AS "assetCount" FROM t ORDER BY t.name`, [roots])).rows;
  return rows;
}
// Built-in unit types and their depth. A client's own types sit between these (org_types), so any type can be placed anywhere below a country.
export const BUILTIN_TYPES: { code: string; label: string; level: number }[] = [["global", "Group", 0], ["country", "Country", 10], ["state", "State or region", 20], ["business_unit", "Business unit", 30], ["department", "Department", 40], ["unit", "Unit", 50], ["facility", "Facility", 60], ["site", "Site", 70]].map(([code, label, level]) => ({ code: code as string, label: label as string, level: level as number }));
export async function orgTypes(q: Queryable, clientId: string | null) {
  const custom = clientId ? (await q.query<any>(`SELECT id, code, label, level::float AS level FROM org_types WHERE client_id=$1`, [clientId])).rows : [];
  return [...BUILTIN_TYPES.map((t) => ({ ...t, id: null as string | null, custom: false })), ...custom.map((c: any) => ({ ...c, custom: true }))].sort((a, b) => a.level - b.level);
}
const isGlobalAdmin = (u: AuthUser) => u.assignments.some((a) => a.role === "global_admin");
export async function listOrgTypes(q: Queryable, u: AuthUser) {
  if (!isGlobalAdmin(u) && !u.assignments.some((a) => a.role === "country_admin")) throw forbidden();
  const out = await orgTypes(q, u.clientId ?? null);
  const used = (await q.query<any>(`SELECT type, count(*)::int AS n FROM org_units GROUP BY type`)).rows; const n = new Map(used.map((r: any) => [r.type, r.n]));
  return out.map((t) => ({ ...t, inUse: n.get(t.code) ?? 0 }));
}
export async function createOrgType(q: Queryable, u: AuthUser, raw: unknown) {
  if (!isGlobalAdmin(u) || !u.clientId) throw forbidden("Only a Global Admin can create an organisation type.");
  const i = z.object({ label: z.string().trim().min(2).max(40), below: z.string().min(2).max(40) }).parse(raw);
  const all = await orgTypes(q, u.clientId); const anchor = all.find((t) => t.code === i.below); if (!anchor) throw bad("Choose the type it sits below.");
  if (anchor.code === "site") throw bad("Nothing can sit below a site. Choose a higher type.");
  const code = i.label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 30); if (code.length < 2) throw bad("Use letters or digits in the name.");
  if (all.some((t) => t.code === code || t.label.toLowerCase() === i.label.toLowerCase())) throw conflict(`A type called ${i.label} already exists.`);
  const next = all.filter((t) => t.level > anchor.level)[0]?.level ?? anchor.level + 10; const level = (anchor.level + next) / 2;
  const r = (await q.query<any>(`INSERT INTO org_types (client_id,code,label,level,created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [u.clientId, code, i.label, level, u.id])).rows[0];
  await audit(q, u, { objectType: "org_type", objectId: r.id, action: "org_type.created", after: { ...i, code, level } }); return { id: r.id, code };
}
export async function updateOrgType(q: Queryable, u: AuthUser, id: string, raw: unknown) {
  if (!isGlobalAdmin(u) || !u.clientId) throw forbidden("Only a Global Admin can change an organisation type.");
  const i = z.object({ label: z.string().trim().min(2).max(40) }).parse(raw);
  const t = (await q.query<any>(`SELECT * FROM org_types WHERE id=$1 AND client_id=$2`, [id, u.clientId])).rows[0]; if (!t) throw notFound("Type not found");
  if ((await orgTypes(q, u.clientId)).some((x) => x.id !== id && x.label.toLowerCase() === i.label.toLowerCase())) throw conflict(`A type called ${i.label} already exists.`);
  await q.query(`UPDATE org_types SET label=$2 WHERE id=$1`, [id, i.label]); await audit(q, u, { objectType: "org_type", objectId: id, action: "org_type.renamed", before: { label: t.label }, after: i }); return { ok: true };
}
export async function deleteOrgType(q: Queryable, u: AuthUser, id: string) {
  if (!isGlobalAdmin(u) || !u.clientId) throw forbidden("Only a Global Admin can remove an organisation type.");
  const t = (await q.query<any>(`SELECT * FROM org_types WHERE id=$1 AND client_id=$2`, [id, u.clientId])).rows[0]; if (!t) throw notFound("Type not found");
  const n = (await q.query<any>(`SELECT count(*)::int AS n FROM org_units WHERE type=$1 AND client_id=$2`, [t.code, u.clientId])).rows[0].n; if (n) throw conflict(`${n} unit(s) use this type. Change them first.`);
  await q.query(`DELETE FROM org_types WHERE id=$1`, [id]); await audit(q, u, { objectType: "org_type", objectId: id, action: "org_type.deleted", before: { label: t.label } }); return { ok: true };
}
const levelOf = (all: Awaited<ReturnType<typeof orgTypes>>, code: string) => { const t = all.find((x) => x.code === code); if (!t) throw bad(`Unknown unit type ${code}.`); return t.level; };
const NewUnit = z.object({ parentId: z.string().uuid(), type: z.string().min(2).max(40), name: z.string().trim().min(2).max(120), code: z.string().trim().min(2).max(20).regex(/^[A-Za-z0-9-]+$/, "Code may use letters, digits and hyphens") });
export async function createUnit(q: Queryable, u: AuthUser, raw: unknown) {
  const i = NewUnit.parse(raw);
  const p = (await q.query<any>(`SELECT * FROM org_units WHERE id=$1 AND status='active'`, [i.parentId])).rows[0]; if (!p) throw bad("Parent unit not found or inactive");
  await assertScope(q, u, "config.manage", i.parentId);
  const all = await orgTypes(q, p.client_id ?? null);
  if (i.type === "country" || i.type === "global") throw bad("Countries and the group root are created by the System Admin.");
  if (levelOf(all, i.type) <= levelOf(all, p.type)) throw bad(`A ${i.type.replace(/_/g, " ")} cannot sit under a ${p.type.replace(/_/g, " ")}.`);
  const code = i.code.toUpperCase();
  if ((await q.query<any>(`SELECT 1 FROM org_units WHERE upper(code)=$1 AND client_id IS NOT DISTINCT FROM $2::uuid`, [code, p.client_id ?? null])).rows.length) throw conflict(`Code ${code} is already in use.`);
  const r = (await q.query<any>(`INSERT INTO org_units (type,name,code,parent_id,country_id,client_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [i.type, i.name, code, p.id, p.country_id, p.client_id ?? null])).rows[0];
  u._scope = undefined; // the tree changed: scope computed earlier in this request is stale
  await audit(q, u, { objectType: "org_unit", objectId: r.id, unitId: r.id, action: "org.created", after: i });
  return { id: r.id };
}
const EditUnit = z.object({ mfaCode: z.string().trim().min(6).max(20).optional(), name: z.string().trim().min(2).max(120).optional(), status: z.enum(["active", "inactive", "suspended"]).optional(), code: z.string().trim().min(2).max(20).regex(/^[A-Za-z0-9-]+$/, "Code may use letters, digits and hyphens").optional(), type: z.string().min(2).max(40).optional(), parentId: z.string().uuid().optional() });
export async function updateUnit(q: Queryable, u: AuthUser, id: string, raw: unknown) {
  const i = EditUnit.parse(raw);
  const o = (await q.query<any>(`SELECT * FROM org_units WHERE id=$1`, [id])).rows[0]; if (!o) throw notFound("Unit not found");
  const reactivating = i.status === "active" && (o.status === "inactive" || o.status === "suspended");
  await assertScope(q, u, "config.manage", reactivating && o.parent_id ? o.parent_id : id); // a closed unit is outside everyone's scope, so authority comes from the unit above it
  if (reactivating) {
    // Switching a unit back on needs a second factor, so a stolen session cannot quietly bring a closed site back
    if (!(await q.query<any>(`SELECT 1 FROM users WHERE id=$1 AND mfa_enabled`, [u.id])).rows.length) throw conflict("Turn on two-factor sign-in under Security before you activate units.");
    throttle(`unit-activate:${u.id}`, 6, 10 * 60_000);
    if (!i.mfaCode || !(await checkSecondFactor(q, u.id, i.mfaCode))) throw bad("That authentication code is not right. Enter the current 6-digit code from your authenticator app.");
    if (o.parent_id && (await q.query<any>(`SELECT status FROM org_units WHERE id=$1`, [o.parent_id])).rows[0]?.status !== "active") throw conflict("Activate the parent unit first.");
  }
  if (i.status === "suspended") {
    if (!o.parent_id) throw conflict("The root unit cannot be suspended.");
    if (o.status !== "active") throw conflict("Only an active unit can be suspended.");
  }
  if (i.status === "inactive") {
    if (!o.parent_id) throw conflict("The root unit cannot be deactivated.");
    const kids = (await q.query<any>(`SELECT count(*)::int AS n FROM org_units WHERE parent_id=$1 AND status='active'`, [id])).rows[0].n;
    const assets = (await q.query<any>(`SELECT count(*)::int AS n FROM assets WHERE org_unit_id=$1 AND lifecycle NOT IN ('retired','archived')`, [id])).rows[0].n;
    if (kids || assets) throw conflict(`Cannot deactivate: ${kids} active child unit(s) and ${assets} live asset(s). Move or retire them first.`);
  }
  const structural = i.code !== undefined || i.type !== undefined || i.parentId !== undefined;
  if (structural && (!o.parent_id || o.type === "country")) throw conflict("The code, type and position of the group root and of countries are managed by the System Admin.");
  let code = o.code, type = o.type, parent = o.parent_id;
  if (structural) {
    const all = await orgTypes(q, o.client_id ?? null);
    if (i.code) { code = i.code.toUpperCase(); if ((await q.query<any>(`SELECT 1 FROM org_units WHERE upper(code)=$1 AND client_id IS NOT DISTINCT FROM $2::uuid AND id<>$3`, [code, o.client_id ?? null, id])).rows.length) throw conflict(`Code ${code} is already in use.`); }
    if (i.type) { if (["global", "country"].includes(i.type)) throw bad("A unit cannot become a country or group root."); type = i.type; }
    if (i.parentId && i.parentId !== o.parent_id) {
      const np = (await q.query<any>(`SELECT * FROM org_units WHERE id=$1 AND status='active'`, [i.parentId])).rows[0]; if (!np) throw bad("The new parent was not found or is inactive.");
      if ((np.client_id ?? null) !== (o.client_id ?? null)) throw bad("A unit cannot move to another client.");
      await assertScope(q, u, "config.manage", i.parentId);
      if ((await descendants(q, [id])).includes(i.parentId) || i.parentId === id) throw bad("A unit cannot move beneath itself.");
      parent = np.id;
    }
    const pt = (await q.query<any>(`SELECT type FROM org_units WHERE id=$1`, [parent])).rows[0].type;
    if (levelOf(all, type) <= levelOf(all, pt)) throw bad(`A ${type.replace(/_/g, " ")} cannot sit under a ${pt.replace(/_/g, " ")}.`);
    const kidTypes = (await q.query<any>(`SELECT DISTINCT type FROM org_units WHERE parent_id=$1`, [id])).rows.map((r: any) => r.type);
    for (const k of kidTypes) if (levelOf(all, k) <= levelOf(all, type)) throw bad(`Its ${k.replace(/_/g, " ")} units sit beneath it, so it cannot become a ${type.replace(/_/g, " ")}.`);
  }
  await q.query(`UPDATE org_units SET name=COALESCE($2,name), status=COALESCE($3,status), code=$4, type=$5, parent_id=$6 WHERE id=$1`, [id, i.name ?? null, i.status ?? null, code, type, parent]);
  if (parent !== o.parent_id) { const np = (await q.query<any>(`SELECT country_id FROM org_units WHERE id=$1`, [parent])).rows[0]; const ids = await descendants(q, [id]); await q.query(`UPDATE org_units SET country_id=$2 WHERE id=ANY($1::uuid[])`, [ids, np.country_id]); await q.query(`UPDATE assets SET country_id=$2 WHERE org_unit_id=ANY($1::uuid[])`, [ids, np.country_id]); }
  u._scope = undefined;
  await audit(q, u, { objectType: "org_unit", objectId: id, unitId: id, action: i.status ? `org.${i.status === "active" ? (o.status === "suspended" ? "resumed" : "reactivated") : i.status === "suspended" ? "suspended" : "deactivated"}` : structural ? "org.edited" : "org.renamed", before: { name: o.name, status: o.status, code: o.code, type: o.type, parentId: o.parent_id }, after: { ...i, mfaCode: undefined } });
  return { ok: true };
}
export { descendants };

// ---------- branding / settings ----------
export interface Branding { appName: string; logoFileId: string | null; faviconFileId: string | null; logoUrl: string | null; faviconUrl: string | null; themeColor: string | null; badge?: ClientBadge; updatedAt?: string }
/** The bottom-left "Powered by" badge for one client. Only the System Admin, working inside that client, can change it. Blank text or no logo means "use the platform default". */
export interface ClientBadge { enabled: boolean; text: string | null; logoFileId: string | null }
export async function getBranding(q: Queryable, clientId?: string | null): Promise<Branding> {
  const r = await readSetting<any>(q, "branding", clientId);
  const b = { appName: "", logoFileId: null, faviconFileId: null, logoUrl: null, faviconUrl: null, themeColor: null, ...(r.value ?? {}), updatedAt: r.updatedAt }; return b;
}
export const HEX = /^#[0-9a-fA-F]{6}$/;
export async function saveBranding(q: Queryable, u: AuthUser, patch: Partial<Branding>) {
  if (!u.isSystem || !u.clientId) throw forbidden("Only the System Admin, working inside a client, can change branding.");
  const cur = await getBranding(q, u.clientId); const next = { appName: cur.appName, logoFileId: cur.logoFileId, faviconFileId: cur.faviconFileId, logoUrl: cur.logoUrl, faviconUrl: cur.faviconUrl, themeColor: cur.themeColor, badge: cur.badge, ...patch } as Branding;
  if (patch.badge) next.badge = { ...({ enabled: true, text: null, logoFileId: null } as ClientBadge), ...(cur.badge ?? {}), ...patch.badge }; if (next.badge) { next.badge.text = next.badge.text ? String(next.badge.text).trim().slice(0, 40) : null; next.badge.enabled = next.badge.enabled !== false; }
  next.appName = (next.appName ?? "").trim(); if (next.appName && (next.appName.length < 2 || next.appName.length > 40)) throw bad("Application name must be 2–40 characters, or left blank.");
  if (next.themeColor && !HEX.test(next.themeColor)) throw bad("Theme colour must look like #1A73E8.");
  if (next.themeColor) next.themeColor = next.themeColor.toUpperCase();
  await writeSetting(q, "branding", u.clientId, next, u.id);
  await audit(q, u, { objectType: "settings", objectId: "branding", action: "settings.branding_changed", before: cur, after: next });
  return next;
}
