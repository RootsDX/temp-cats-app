import { z } from "zod";
import type { Queryable } from "./db.js";
import type { AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, conflict, forbidden, notFound } from "./errors.js";
import { assertScope } from "./admin.js";
import { Field, Ob } from "./categories.js";

// ---------- countries and regional settings (ORG-001, ORG-004) ----------
export const DATE_FORMATS = ["DD MMM YYYY", "DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"] as const;
const Regional = z.object({
  dateFormat: z.enum(DATE_FORMATS).default("DD MMM YYYY"),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Use a 3-letter currency code such as NGN or USD").default("USD"),
  language: z.string().trim().toLowerCase().regex(/^[a-z]{2}(-[a-z]{2})?$/, "Use a language code such as en or fr").default("en"),
  timezone: z.string().trim().min(3).max(60).refine((z_) => { try { new Intl.DateTimeFormat("en", { timeZone: z_ }); return true; } catch { return false; } }, "Unknown time zone").default("Africa/Lagos"),
});
const NewCountry = Regional.extend({ name: z.string().trim().min(2).max(120), code: z.string().trim().toUpperCase().regex(/^[A-Z]{2,3}$/, "Country code is 2 or 3 letters") });

const isGlobal = (u: AuthUser) => u.assignments.some((a) => a.role === "global_admin");

export async function createCountry(q: Queryable, u: AuthUser, raw: unknown) {
  if (!u.isSystem) throw forbidden("Only the System Admin can create a country. Ask them to add it from the System console.");
  const i = NewCountry.parse(raw);
  const root = (await q.query<any>(`SELECT root_unit_id AS id FROM clients WHERE id=$1`, [u.clientId ?? null])).rows[0]; if (!root) throw bad("Enter a client's portal first, or add the country from the System console.");
  if ((await q.query<any>(`SELECT 1 FROM org_units WHERE upper(code)=$1 AND client_id=$2`, [i.code, u.clientId])).rows.length) throw conflict(`Code ${i.code} is already in use.`);
  const r = (await q.query<any>(`INSERT INTO org_units (type,name,code,parent_id,timezone,client_id) VALUES ('country',$1,$2,$3,$4,$5) RETURNING id`, [i.name, i.code, root.id, i.timezone, u.clientId])).rows[0];
  await q.query(`UPDATE org_units SET country_id=id WHERE id=$1`, [r.id]);
  await q.query(`INSERT INTO country_settings (country_id,date_format,currency,language,updated_by) VALUES ($1,$2,$3,$4,$5)`, [r.id, i.dateFormat, i.currency, i.language, u.id]);
  await audit(q, u, { objectType: "org_unit", objectId: r.id, unitId: r.id, action: "org.country_created", after: i });
  return { id: r.id };
}
export async function listCountries(q: Queryable, u: AuthUser) {
  const roots = u.assignments.filter((a) => ["global_admin", "country_admin"].includes(a.role)).map((a) => a.scopeUnitId); if (!roots.length) throw forbidden();
  return (await q.query<any>(
    `WITH RECURSIVE t AS (SELECT * FROM org_units WHERE id = ANY($1::uuid[]) UNION SELECT o.* FROM org_units o JOIN t ON o.parent_id=t.id)
     SELECT c.id, c.name, c.code, c.status, c.timezone, COALESCE(s.date_format,'DD MMM YYYY') AS "dateFormat", COALESCE(s.currency,'USD') AS currency, COALESCE(s.language,'en') AS language,
       (SELECT count(*)::int FROM assets a WHERE a.country_id=c.id) AS "assetCount"
     FROM (SELECT DISTINCT * FROM t WHERE type='country') c LEFT JOIN country_settings s ON s.country_id=c.id ORDER BY c.name`, [roots])).rows;
}
export async function saveCountrySettings(q: Queryable, u: AuthUser, countryId: string, raw: unknown) {
  const c = (await q.query<any>(`SELECT * FROM org_units WHERE id=$1 AND type='country'`, [countryId])).rows[0]; if (!c) throw notFound("Country not found");
  await assertScope(q, u, "config.manage", countryId);
  const i = Regional.parse(raw);
  const before = (await q.query<any>(`SELECT date_format AS "dateFormat", currency, language FROM country_settings WHERE country_id=$1`, [countryId])).rows[0] ?? null;
  await q.query(`INSERT INTO country_settings (country_id,date_format,currency,language,updated_by) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (country_id) DO UPDATE SET date_format=EXCLUDED.date_format, currency=EXCLUDED.currency, language=EXCLUDED.language, updated_by=EXCLUDED.updated_by, updated_at=now()`, [countryId, i.dateFormat, i.currency, i.language, u.id]);
  await q.query(`UPDATE org_units SET timezone=$2 WHERE id=$1`, [countryId, i.timezone]);
  await audit(q, u, { objectType: "org_unit", objectId: countryId, unitId: countryId, action: "org.country_settings", before: { ...before, timezone: c.timezone }, after: i });
  return { ok: true };
}
/** Settings that apply to this person: their first country-scoped assignment, otherwise defaults. */
export async function regionalFor(q: Queryable, u: AuthUser) {
  const ids = u.assignments.map((a) => a.scopeUnitId);
  const r = (await q.query<any>(
    `SELECT COALESCE(s.date_format,'DD MMM YYYY') AS "dateFormat", COALESCE(s.currency,'USD') AS currency, COALESCE(s.language,'en') AS language, c.timezone
     FROM org_units o JOIN org_units c ON c.id = COALESCE(o.country_id, CASE WHEN o.type='country' THEN o.id END) LEFT JOIN country_settings s ON s.country_id=c.id
     WHERE o.id = ANY($1::uuid[]) ORDER BY c.name LIMIT 1`, [ids])).rows[0];
  return r ?? { dateFormat: "DD MMM YYYY", currency: "USD", language: "en", timezone: "Africa/Lagos" };
}

// ---------- country overlays on the category catalogue (ORG-005) ----------
const Overlay = z.object({ extraFields: z.array(Field).max(15).default([]), extraObligations: z.array(Ob).max(10).default([]) });
export async function listOverlays(q: Queryable, u: AuthUser, countryId: string) {
  await assertScope(q, u, "config.manage", countryId);
  return (await q.query<any>(`SELECT v.category_id AS "categoryId", c.name AS "categoryName", v.extra_fields AS "extraFields", v.extra_obligations AS "extraObligations", v.updated_at AS "updatedAt" FROM category_overlays v JOIN categories c ON c.id=v.category_id WHERE v.country_id=$1 ORDER BY c.name`, [countryId])).rows;
}
export async function saveOverlay(q: Queryable, u: AuthUser, countryId: string, categoryId: string, raw: unknown) {
  const c = (await q.query<any>(`SELECT 1 FROM org_units WHERE id=$1 AND type='country'`, [countryId])).rows[0]; if (!c) throw notFound("Country not found");
  const cat = (await q.query<any>(`SELECT fields, obligations FROM categories WHERE id=$1`, [categoryId])).rows[0]; if (!cat) throw notFound("Category not found");
  await assertScope(q, u, "config.manage", countryId);
  const i = Overlay.parse(raw);
  const keys = new Set<string>((cat.fields as any[]).map((f) => f.key)); const dupe = i.extraFields.find((f, n) => keys.has(f.key) || i.extraFields.findIndex((g) => g.key === f.key) !== n);
  if (dupe) throw bad(`Field key '${dupe.key}' already exists on this category. A country overlay can only add new fields.`);
  const names = new Set<string>((cat.obligations as any[]).map((o) => String(o.name).toLowerCase())); const dupO = i.extraObligations.find((o, n) => names.has(o.name.toLowerCase()) || i.extraObligations.findIndex((g) => g.name.toLowerCase() === o.name.toLowerCase()) !== n);
  if (dupO) throw bad(`Obligation '${dupO.name}' already exists on this category.`);
  if (i.extraObligations.some((o) => o.drivesExpiry)) throw bad("A country overlay cannot change which obligation drives the expiry date.");
  await q.query(`INSERT INTO category_overlays (country_id,category_id,extra_fields,extra_obligations,updated_by) VALUES ($1,$2,$3::jsonb,$4::jsonb,$5)
    ON CONFLICT (country_id,category_id) DO UPDATE SET extra_fields=EXCLUDED.extra_fields, extra_obligations=EXCLUDED.extra_obligations, updated_by=EXCLUDED.updated_by, updated_at=now()`,
    [countryId, categoryId, JSON.stringify(i.extraFields), JSON.stringify(i.extraObligations), u.id]);
  await audit(q, u, { objectType: "config", objectId: countryId, unitId: countryId, action: "category.overlay_saved", after: { categoryId, ...i } });
  return { ok: true };
}
export async function deleteOverlay(q: Queryable, u: AuthUser, countryId: string, categoryId: string) {
  await assertScope(q, u, "config.manage", countryId);
  await q.query(`DELETE FROM category_overlays WHERE country_id=$1 AND category_id=$2`, [countryId, categoryId]);
  await audit(q, u, { objectType: "config", objectId: countryId, unitId: countryId, action: "category.overlay_removed", after: { categoryId } });
  return { ok: true };
}
/** Overlays for every country the person can see, keyed by country id, so forms can merge them client-side. */
export async function overlaysForUser(q: Queryable, u: AuthUser) {
  const base = `SELECT v.country_id AS "countryId", v.category_id AS "categoryId", v.extra_fields AS "extraFields", v.extra_obligations AS "extraObligations" FROM category_overlays v`;
  if (isGlobal(u)) return (await q.query<any>(base)).rows;
  return (await q.query<any>(`${base} WHERE v.country_id IN (SELECT CASE WHEN o.type='country' THEN o.id ELSE o.country_id END FROM org_units o WHERE o.id = ANY($1::uuid[]))`, [u.assignments.map((a) => a.scopeUnitId)])).rows;
}

// ---------- saved views (AST-007) ----------
const View = z.object({
  name: z.string().trim().min(2).max(60), screen: z.enum(["assets"]).default("assets"), shared: z.boolean().default(false),
  config: z.object({
    filters: z.record(z.string().max(100), z.string().max(200)).default({}),
    sort: z.string().max(40).optional(), dir: z.enum(["asc", "desc"]).optional(),
    columns: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,40}$/)).max(30).optional(),
  }),
});
export async function listViews(q: Queryable, u: AuthUser, screen = "assets") {
  return (await q.query<any>(`SELECT v.id, v.name, v.config, v.shared, v.user_id = $1 AS mine, o.name AS owner FROM saved_views v JOIN users o ON o.id=v.user_id WHERE v.screen=$2 AND (v.user_id=$1 OR v.shared) ORDER BY mine DESC, v.name`, [u.id, screen])).rows;
}
export async function saveView(q: Queryable, u: AuthUser, raw: unknown) {
  const i = View.parse(raw);
  const r = (await q.query<any>(`INSERT INTO saved_views (user_id,name,screen,config,shared) VALUES ($1,$2,$3,$4::jsonb,$5)
    ON CONFLICT (user_id,screen,name) DO UPDATE SET config=EXCLUDED.config, shared=EXCLUDED.shared RETURNING id`, [u.id, i.name, i.screen, JSON.stringify(i.config), i.shared])).rows[0];
  return { id: r.id };
}
export async function deleteView(q: Queryable, u: AuthUser, id: string) {
  const r = await q.query<any>(`DELETE FROM saved_views WHERE id=$1 AND user_id=$2 RETURNING id`, [id, u.id]); if (!r.rows.length) throw notFound("View not found, or it belongs to someone else.");
  return { ok: true };
}
