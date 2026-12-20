/** Licence status follows the evaluation: Passed means Completed; any other evaluation status means Pending. */
export const EVAL_STATUSES = ["passed", "failed", "scheduled", "not_scheduled"] as const;
export function withLicenceStatus<T extends Record<string, any>>(attrs: T): T {
  if (!attrs || attrs.evaluationStatus === undefined) return attrs;
  return { ...attrs, licenceStatus: attrs.evaluationStatus === "passed" ? "completed" : "pending" };
}

import type { Queryable } from "./db.js";
import { readSetting, writeSetting } from "./settings.js";

/** Asset types a client's Global Admin can switch on. Off until switched on. */
/** Categories that live under the Licences menu rather than Assets. */
export const LICENCE_CATEGORIES = ["licence", "rent", "drivers_licence"];
export const OPTIONAL_TYPES: Record<string, string> = { rent: "Rent / lease agreement", drivers_licence: "Driver's licence" };
export const LICENCE_CLASSES = ["regulatory", "equipment_operation", "provider"] as const;
export async function optionalTypes(q: Queryable, clientId?: string | null): Promise<Record<string, boolean>> {
  const v = (await readSetting<any>(q, "optional_types", clientId)).value ?? {}; return { rent: !!v.rent, drivers_licence: !!v.drivers_licence };
}
export async function setOptionalTypes(q: Queryable, clientId: string, v: Record<string, boolean>) {
  await writeSetting(q, "optional_types", clientId, { rent: !!v.rent, drivers_licence: !!v.drivers_licence });
}

const OEM = [{ key: "oemName", label: "OEM name (manufacturer)", type: "text" }, { key: "oemModel", label: "OEM model", type: "text" }, { key: "intendedUse", label: "Use / purpose", type: "text" }];
const LICENCE_FIELDS = [
  { key: "licenceClass", label: "Licence type", type: "select", options: [...LICENCE_CLASSES] },
  { key: "licenceKind", label: "New or renewal", type: "select", options: ["new", "renewal"] },
  { key: "evaluationDate", label: "Licence evaluation date", type: "date" },
  { key: "evaluationStatus", label: "Evaluation status", type: "select", options: [...EVAL_STATUSES] },
  { key: "holderType", label: "Held by", type: "select", options: ["organisation", "individual"] },
  { key: "holderName", label: "Holder (company, or the person for an individual certification)", type: "text" },
  { key: "holderStaffNo", label: "Staff or ID number (individual certifications)", type: "text" },
  { key: "issueDate", label: "Issue date", type: "date" },
  { key: "scopeOfAuthority", label: "What it authorises", type: "text" },
  { key: "licenceStatus", label: "Licence status (set from the evaluation)", type: "select", options: ["pending", "completed"] },
];
const EQUIPMENT_LIKE = ["equipment", "device", "og_pressure", "og_exequip", "og_safetycrit", "og_lifting", "og_instrument", "fm_line", "fm_ccp", "fm_coldchain", "fm_metrology"];
let done = false;
/** Idempotent: adds OEM fields to equipment and hardware categories, evaluation fields to licences, and the two optional types. */
export async function ensureLicenceCategories(q: Queryable) {
  if (done && (await q.query<any>(`SELECT 1 FROM categories WHERE id='rent'`)).rows.length) return;
  const add = async (id: string, fields: any[]) => {
    const c = (await q.query<any>(`SELECT fields FROM categories WHERE id=$1`, [id])).rows[0]; if (!c) return;
    const have = new Set((c.fields as any[]).map((f) => f.key)); const extra = fields.filter((f) => !have.has(f.key)); if (!extra.length) return;
    await q.query(`UPDATE categories SET fields=$2::jsonb WHERE id=$1`, [id, JSON.stringify([...c.fields, ...extra])]);
  };
  for (const id of EQUIPMENT_LIKE) await add(id, OEM);
  await add("licence", LICENCE_FIELDS);
  await q.query(`INSERT INTO categories (id,name,fields,requires_expiry,obligations) VALUES ('rent',$1,$2::jsonb,true,$3::jsonb) ON CONFLICT (id) DO NOTHING`,
    [OPTIONAL_TYPES.rent, JSON.stringify([{ key: "agreementRef", label: "Agreement reference", type: "text", required: true }, { key: "landlord", label: "Landlord or lessor", type: "text", required: true }, { key: "propertyAddress", label: "Property address", type: "text" }, { key: "annualRent", label: "Annual rent", type: "number" }, { key: "leaseStart", label: "Lease start", type: "date" }]),
      JSON.stringify([{ name: "Signed lease agreement", mandatory: true, drivesExpiry: true, graceDays: 30 }])]);
  await q.query(`INSERT INTO categories (id,name,fields,requires_expiry,obligations) VALUES ('drivers_licence',$1,$2::jsonb,true,$3::jsonb) ON CONFLICT (id) DO NOTHING`,
    [OPTIONAL_TYPES.drivers_licence, JSON.stringify([{ key: "licenceNumber", label: "Licence number", type: "text", required: true }, { key: "holderName", label: "Holder", type: "text", required: true }, { key: "issuingAuthority", label: "Issuing authority", type: "text" }, { key: "licenceClass", label: "Class", type: "text" }]),
      JSON.stringify([{ name: "Valid driver's licence", mandatory: true, drivesExpiry: true, graceDays: 14 }])]);
  done = true;
}
export function resetEnsureForTests() { done = false; }
