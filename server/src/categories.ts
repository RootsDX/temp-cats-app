import { z } from "zod";
import type { Queryable } from "./db.js";
import type { AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { ensureLicenceCategories, optionalTypes, OPTIONAL_TYPES } from "./licstatus.js";
import { bad, conflict, forbidden, notFound } from "./errors.js";

export const Field = z.object({ key: z.string().regex(/^[a-z][A-Za-z0-9]{1,29}$/, "Field key: letters/digits, starting lower-case (e.g. serialNumber)"), label: z.string().trim().min(2).max(60), type: z.enum(["text", "number", "date", "select"]).default("text"), required: z.boolean().optional(), options: z.array(z.string().trim().min(1).max(40)).max(25).optional() })
  .refine((f) => f.type !== "select" || (f.options && f.options.length >= 2), { message: "A choice field needs at least two options.", path: ["options"] });
export const Ob = z.object({ name: z.string().trim().min(3).max(100), mandatory: z.boolean().default(true), drivesExpiry: z.boolean().default(false), graceDays: z.number().int().min(0).max(365).default(14) });
const Cat = z.object({ name: z.string().trim().min(2).max(60), requiresExpiry: z.boolean(), fields: z.array(Field).max(30), obligations: z.array(Ob).max(15) });

const guard = (u: AuthUser) => { if (!u.assignments.some((a) => a.role === "global_admin")) throw forbidden("Only a Global Admin can manage asset categories."); };
function check(c: z.infer<typeof Cat>) {
  const keys = c.fields.map((f) => f.key); if (new Set(keys).size !== keys.length) throw bad("Field keys must be unique.");
  const names = c.obligations.map((o) => o.name.toLowerCase()); if (new Set(names).size !== names.length) throw bad("Obligation names must be unique.");
  if (c.obligations.filter((o) => o.drivesExpiry).length > 1) throw bad("Only one obligation can drive the asset expiry.");
  if (c.obligations.some((o) => o.drivesExpiry) && !c.requiresExpiry) throw bad("An expiry-driving obligation needs 'requires expiry date' switched on.");
}
/** Categories a client can use: the platform catalogue for its sector, plus its own. $1 is the client id. */
export const VISIBLE = `((c.client_id IS NULL AND (c.sector IS NULL OR c.sector = (SELECT sector FROM clients WHERE id=$1::uuid))) OR c.client_id=$1::uuid)`;
export async function listCategories(q: Queryable, u: AuthUser) {
  await ensureLicenceCategories(q); const opt = await optionalTypes(q, u.clientId);
  const rows = (await q.query<any>(`SELECT c.id, c.name, c.sector, (c.client_id IS NOT NULL) AS "own", c.fields, c.requires_expiry AS "requiresExpiry", c.obligations, (SELECT count(*)::int FROM assets a JOIN org_units o ON o.id=a.org_unit_id WHERE a.category=c.id AND o.client_id IS NOT DISTINCT FROM $1::uuid) AS "assetCount" FROM categories c WHERE ${VISIBLE} ORDER BY c.name`, [u.clientId ?? null])).rows;
  return rows.filter((c: any) => !(c.id in OPTIONAL_TYPES) || (opt as any)[c.id]).map((c: any) => ({ ...c, optional: c.id in OPTIONAL_TYPES }));
}
export async function createCategory(q: Queryable, u: AuthUser, raw: unknown) {
  guard(u); const i = z.object({ id: z.string().regex(/^[a-z][a-z0-9_]{2,19}$/, "Id: 3–20 lower-case letters, digits or underscores") }).and(Cat).parse(raw); check(i);
  if ((await q.query<any>(`SELECT 1 FROM categories WHERE id=$1 OR lower(name)=lower($2)`, [i.id, i.name])).rows.length) throw conflict("A category with that id or name already exists.");
  await q.query(`INSERT INTO categories (id,name,fields,requires_expiry,obligations,client_id) VALUES ($1,$2,$3::jsonb,$4,$5::jsonb,$6)`, [i.id, i.name, JSON.stringify(i.fields), i.requiresExpiry, JSON.stringify(i.obligations), u.clientId ?? null]);
  await audit(q, u, { objectType: "category", objectId: i.id, action: "category.created", after: i }); return { id: i.id };
}
/** Edits apply to assets registered from now on. Existing assets keep their data and their own obligation copies. */
export async function updateCategory(q: Queryable, u: AuthUser, id: string, raw: unknown) {
  guard(u); const i = Cat.parse(raw); check(i);
  const cur = (await q.query<any>(`SELECT * FROM categories WHERE id=$1`, [id])).rows[0]; if (!cur || ((cur.client_id ?? null) !== (u.clientId ?? null) && !(u.isSystem && cur.client_id == null))) throw notFound(cur ? "Shared catalogue categories are managed by the System Admin. Copy it as your own category to change it." : "Category not found");
  await q.query(`UPDATE categories SET name=$2, fields=$3::jsonb, requires_expiry=$4, obligations=$5::jsonb WHERE id=$1`, [id, i.name, JSON.stringify(i.fields), i.requiresExpiry, JSON.stringify(i.obligations)]);
  await audit(q, u, { objectType: "category", objectId: id, action: "category.updated", before: { name: cur.name, fields: cur.fields, obligations: cur.obligations }, after: i }); return { ok: true };
}
