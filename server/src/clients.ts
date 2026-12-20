import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { z } from "zod";
import type { Queryable, Db } from "./db.js";
import type { AuthUser, Assignment } from "./access.js";
import { audit } from "./audit.js";
import { bad, conflict, forbidden, notFound } from "./errors.js";
import { PACKS } from "./industry.js";
import { CATEGORIES } from "./seed.js";
import { readSetting, writeSetting } from "./settings.js";

export const SECTORS = { oil_gas: "Oil and gas", fmcg: "FMCG", manufacturing: "Manufacturing" } as const;
export type Sector = keyof typeof SECTORS;
export const PLATFORM_ROOT_CODE = "PLATFORM";
export const SYSTEM_ADMIN_EMAIL = () => (process.env.SYSTEM_ADMIN_EMAIL || "system@rootsdx.example").toLowerCase();
export const DEMO_PASSWORD_DEFAULT = "Cats@2026!";
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "client";

/** The platform itself: a root unit that holds the System Admin role, the System Admin user, and the sector catalogue of asset categories. Safe to run on every start. */
export async function ensurePlatform(db: Db, password = process.env.SYSTEM_ADMIN_PASSWORD || DEMO_PASSWORD_DEFAULT) {
  await db.tx(async (q) => {
    let root = (await q.query<any>(`SELECT id FROM org_units WHERE code=$1 AND client_id IS NULL AND type='global'`, [PLATFORM_ROOT_CODE])).rows[0];
    if (!root) root = (await q.query<any>(`INSERT INTO org_units (type,name,code) VALUES ('global','Platform',$1) RETURNING id`, [PLATFORM_ROOT_CODE])).rows[0];
    let u = (await q.query<any>(`SELECT id FROM users WHERE lower(email)=$1`, [SYSTEM_ADMIN_EMAIL()])).rows[0];
    if (!u) u = (await q.query<any>(`INSERT INTO users (email,name,password_hash,must_change_password) VALUES ($1,'System Admin',$2,$3) RETURNING id`, [SYSTEM_ADMIN_EMAIL(), await bcrypt.hash(password, 10), process.env.NODE_ENV === "production"])).rows[0];
    if (!(await q.query<any>(`SELECT 1 FROM role_assignments WHERE user_id=$1 AND role='system_admin'`, [u.id])).rows.length) await q.query(`INSERT INTO role_assignments (user_id,role,scope_unit_id) VALUES ($1,'system_admin',$2)`, [u.id, root.id]);
    for (const c of CATEGORIES) if (!(await q.query<any>(`SELECT 1 FROM categories WHERE id=$1`, [c.id])).rows.length)
      await q.query(`INSERT INTO categories (id,name,fields,requires_expiry,obligations) VALUES ($1,$2,$3::jsonb,$4,$5::jsonb)`, [c.id, c.name, JSON.stringify(c.fields), c.requiresExpiry, JSON.stringify(c.obligations)]);
    for (const p of PACKS) for (const c of p.categories) {
      if ((await q.query<any>(`SELECT 1 FROM categories WHERE id=$1`, [c.id])).rows.length) { await q.query(`UPDATE categories SET sector=$2 WHERE id=$1 AND sector IS NULL AND client_id IS NULL`, [c.id, p.id]); continue; }
      await q.query(`INSERT INTO categories (id,name,fields,requires_expiry,obligations,sector) VALUES ($1,$2,$3::jsonb,$4,$5::jsonb,$6)`,
        [c.id, c.name, JSON.stringify(c.fields), c.requiresExpiry, JSON.stringify(c.obligations.map((o) => ({ mandatory: true, drivesExpiry: false, graceDays: 14, ...o }))), p.id]);
    }
    await adoptLegacy(q);
  });
}
/** Organisations created before multi-client existed become one client, together with their settings. */
export async function adoptLegacy(q: Queryable) {
  // Every organisation tree that does not yet belong to a client becomes one, so nothing is ever hidden from the System Admin.
  const roots = (await q.query<any>(`SELECT id, name FROM org_units WHERE type='global' AND client_id IS NULL AND code<>$1 ORDER BY name, id`, [PLATFORM_ROOT_CODE])).rows;
  for (const root of roots) {
    const first = !(await q.query<any>(`SELECT 1 FROM clients LIMIT 1`)).rows.length;
    const nm = String(root.name).replace(/ Group$/, "");
    let slug = slugify(nm); if ((await q.query<any>(`SELECT 1 FROM clients WHERE slug=$1`, [slug])).rows.length) slug = `${slug}-${String(root.id).slice(0, 4)}`;
    const c = (await q.query<any>(`INSERT INTO clients (name,slug,sector,root_unit_id) VALUES ($1,$2,'oil_gas',$3) RETURNING id`, [nm, slug, root.id])).rows[0];
    await q.query(`WITH RECURSIVE t AS (SELECT id FROM org_units WHERE id=$1 UNION SELECT o.id FROM org_units o JOIN t ON o.parent_id=t.id) UPDATE org_units SET client_id=$2 WHERE id IN (SELECT id FROM t)`, [root.id, c.id]);
    if (first) { // settings and webhooks that pre-date clients belong to the first (original) client
      await q.query(`UPDATE webhooks SET client_id=$1 WHERE client_id IS NULL`, [c.id]);
      for (const k of ["branding", "alerts", "security", "retention", "fusion_mapping", "fusion_last_sync"]) await q.query(`INSERT INTO app_settings (key,value) SELECT $2, value FROM app_settings WHERE key=$1 ON CONFLICT DO NOTHING`, [k, `${k}@${c.id}`]);
    }
  }
}

const NewClient = z.object({ name: z.string().trim().min(2).max(80), sector: z.enum(["oil_gas", "fmcg", "manufacturing"]), adminName: z.string().trim().min(2).max(80), adminEmail: z.string().trim().toLowerCase().email() });
export const tempPassword = () => `Cats-${crypto.randomBytes(9).toString("base64url")}9!`;
const needSystem = (u: AuthUser) => { if (!u.isSystem) throw forbidden("Only the System Admin can do this."); };
export { needSystem };

/** A new client starts completely empty: one root unit and one Global Admin, nothing else. */
export async function createClient(q: Queryable, u: AuthUser, raw: unknown) {
  needSystem(u); const i = NewClient.parse(raw);
  let slug = slugify(i.name); if ((await q.query<any>(`SELECT 1 FROM clients WHERE slug=$1`, [slug])).rows.length) slug = `${slug}-${crypto.randomBytes(2).toString("hex")}`;
  if ((await q.query<any>(`SELECT 1 FROM clients WHERE lower(name)=lower($1)`, [i.name])).rows.length) throw conflict("A client with that name already exists.");
  if ((await q.query<any>(`SELECT 1 FROM users WHERE lower(email)=$1`, [i.adminEmail])).rows.length) throw conflict(`A user with email ${i.adminEmail} already exists.`);
  const code = ("C-" + slug.replace(/-/g, "").toUpperCase()).slice(0, 14);
  const root = (await q.query<any>(`INSERT INTO org_units (type,name,code) VALUES ('global',$1,$2) RETURNING id`, [i.name, code])).rows[0];
  const c = (await q.query<any>(`INSERT INTO clients (name,slug,sector,root_unit_id) VALUES ($1,$2,$3,$4) RETURNING id`, [i.name, slug, i.sector, root.id])).rows[0];
  await q.query(`UPDATE org_units SET client_id=$2 WHERE id=$1`, [root.id, c.id]);
  const pw = tempPassword();
  const a = (await q.query<any>(`INSERT INTO users (email,name,password_hash,must_change_password) VALUES ($1,$2,$3,true) RETURNING id`, [i.adminEmail, i.adminName, await bcrypt.hash(pw, 10)])).rows[0];
  await q.query(`INSERT INTO role_assignments (user_id,role,scope_unit_id) VALUES ($1,'global_admin',$2)`, [a.id, root.id]);
  await audit(q, u, { objectType: "client", objectId: c.id, unitId: root.id, action: "client.created", after: { name: i.name, sector: i.sector, admin: i.adminEmail } });
  return { id: c.id, slug, name: i.name, sector: i.sector, adminEmail: i.adminEmail, temporaryPassword: pw };
}
export async function listClients(q: Queryable, u: AuthUser) {
  needSystem(u);
  return (await q.query<any>(`SELECT c.id, c.name, c.slug, c.sector, c.status, c.created_at AS "createdAt",
      (SELECT count(*)::int FROM assets a JOIN org_units o ON o.id=a.org_unit_id WHERE o.client_id=c.id) AS "assetCount",
      (SELECT count(*)::int FROM org_units o WHERE o.client_id=c.id AND o.type='country') AS "countryCount",
      (SELECT count(DISTINCT ra.user_id)::int FROM role_assignments ra JOIN org_units o ON o.id=ra.scope_unit_id WHERE o.client_id=c.id) AS "userCount",
      (SELECT string_agg(DISTINCT us.email, ', ') FROM role_assignments ra JOIN users us ON us.id=ra.user_id WHERE ra.role='global_admin' AND ra.scope_unit_id=c.root_unit_id) AS "admins",
      COALESCE((SELECT (s.value->>'enabled')::boolean FROM app_settings s WHERE s.key='assistant@'||c.id::text),false) AS "assistantEnabled"
    FROM clients c ORDER BY c.sector, c.name`)).rows.map((r) => ({ ...r, sectorLabel: SECTORS[r.sector as Sector] }));
}
/** The CATS Assistant is switched on or off per client by the System Admin. */
export async function setClientAssistant(q: Queryable, u: AuthUser, id: string, enabled: boolean) {
  needSystem(u); if (!(await q.query<any>(`SELECT 1 FROM clients WHERE id=$1`, [id])).rows.length) throw notFound("Client not found");
  await writeSetting(q, "assistant", id, { enabled }, u.id);
  await audit(q, u, { objectType: "client", objectId: id, action: enabled ? "client.assistant_enabled" : "client.assistant_disabled" }); return { ok: true, enabled };
}
export async function assistantEnabled(q: Queryable, clientId: string | null | undefined) { return !!clientId && !!((await readSetting<any>(q, "assistant", clientId)).value?.enabled); }
export async function setClientStatus(q: Queryable, u: AuthUser, id: string, status: string) {
  needSystem(u); if (!["active", "suspended"].includes(status)) throw bad("Status must be active or suspended.");
  const r = await q.query(`UPDATE clients SET status=$2 WHERE id=$1 RETURNING id`, [id, status]); if (!r.rows.length) throw notFound("Client not found");
  await audit(q, u, { objectType: "client", objectId: id, action: `client.${status}` }); return { ok: true };
}
/** Countries are added to a client by the System Admin only. */
export async function createClientCountry(q: Queryable, u: AuthUser, clientId: string, raw: unknown) {
  needSystem(u);
  const c = (await q.query<any>(`SELECT id, root_unit_id FROM clients WHERE id=$1`, [clientId])).rows[0]; if (!c) throw notFound("Client not found");
  const i = z.object({ name: z.string().trim().min(2).max(120), code: z.string().trim().toUpperCase().regex(/^[A-Z]{2,3}$/, "Country code is 2 or 3 letters"), timezone: z.string().trim().min(3).max(60).default("Africa/Lagos"), currency: z.string().trim().toUpperCase().length(3).default("USD") }).parse(raw);
  if ((await q.query<any>(`SELECT 1 FROM org_units WHERE upper(code)=$1 AND client_id=$2`, [i.code, clientId])).rows.length) throw conflict(`Code ${i.code} is already in use in this client.`);
  const r = (await q.query<any>(`INSERT INTO org_units (type,name,code,parent_id,timezone,client_id) VALUES ('country',$1,$2,$3,$4,$5) RETURNING id`, [i.name, i.code, c.root_unit_id, i.timezone, clientId])).rows[0];
  await q.query(`UPDATE org_units SET country_id=id WHERE id=$1`, [r.id]);
  await q.query(`INSERT INTO country_settings (country_id,date_format,currency,language,updated_by) VALUES ($1,'DD MMM YYYY',$2,'en',$3)`, [r.id, i.currency, u.id]);
  await audit(q, u, { objectType: "org_unit", objectId: r.id, unitId: r.id, action: "org.country_created", after: { ...i, clientId } });
  return { id: r.id };
}
export async function listClientCountries(q: Queryable, u: AuthUser, clientId: string) {
  needSystem(u);
  return (await q.query<any>(`SELECT o.id, o.name, o.code, o.status, (SELECT count(*)::int FROM assets a WHERE a.country_id=o.id) AS "assetCount" FROM org_units o WHERE o.client_id=$1 AND o.type='country' ORDER BY o.name`, [clientId])).rows;
}

/** Who the caller is, and where. A System Admin who has entered a client's portal works there as that client's Global Admin. */
export async function resolveIdentity(q: Queryable, userId: string, enteredClientId?: string | null): Promise<{ assignments: Assignment[]; clientId: string | null; isSystem: boolean; clientName?: string; clientSlug?: string; sector?: string; clientStatus?: string }> {
  const rows = (await q.query<any>(`SELECT ra.role, ra.scope_unit_id AS "scopeUnitId", o.client_id AS "clientId" FROM role_assignments ra JOIN org_units o ON o.id=ra.scope_unit_id
    WHERE ra.user_id=$1 AND ra.effective_from <= CURRENT_DATE AND (ra.effective_to IS NULL OR ra.effective_to >= CURRENT_DATE)`, [userId])).rows;
  const assignments: Assignment[] = rows.map((r) => ({ role: r.role, scopeUnitId: r.scopeUnitId }));
  const isSystem = rows.some((r) => r.role === "system_admin");
  let clientId: string | null = rows.find((r) => r.role !== "system_admin")?.clientId ?? null; let info: any = null;
  if (isSystem) {
    clientId = null;
    if (enteredClientId) {
      info = (await q.query<any>(`SELECT id, name, slug, sector, status, root_unit_id FROM clients WHERE id=$1`, [enteredClientId])).rows[0];
      if (info) { clientId = info.id; assignments.push({ role: "global_admin", scopeUnitId: info.root_unit_id }); }
    }
  }
  if (clientId && !info) info = (await q.query<any>(`SELECT id, name, slug, sector, status FROM clients WHERE id=$1`, [clientId])).rows[0];
  return { assignments, clientId, isSystem, clientName: info?.name, clientSlug: info?.slug, sector: info?.sector, clientStatus: info?.status };
}

/** Theme colour and branding live with the client. */
export async function clientOf(q: Queryable, clientId: string | null | undefined) {
  if (!clientId) return null; return (await q.query<any>(`SELECT id, name, slug, sector FROM clients WHERE id=$1`, [clientId])).rows[0] ?? null;
}
export { readSetting, writeSetting };
