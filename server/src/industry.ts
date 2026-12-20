import type { Queryable } from "./db.js";
import type { AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { forbidden, notFound } from "./errors.js";
import { VISIBLE } from "./categories.js";

type F = { key: string; label: string; type?: "text" | "number" | "date" | "select"; required?: boolean; options?: string[] };
type Ob = { name: string; mandatory?: boolean; drivesExpiry?: boolean; graceDays?: number };
interface Cat { id: string; name: string; requiresExpiry: boolean; fields: F[]; obligations: Ob[] }
interface Pack { id: string; name: string; summary: string; categories: Cat[] }

const tag: F = { key: "tagNumber", label: "Tag number", required: true };
const ser: F = { key: "serialNumber", label: "Serial number" };

/** Starting templates. They name the common regimes (for example IEC 60079, PSSR-style pressure systems, HACCP) as reference points; the client's HSE and quality teams must confirm intervals and evidence against their own legal obligations. */
export const PACKS: Pack[] = [
  { id: "oil_gas", name: "Oil and gas", summary: "Pressure equipment, hazardous-area equipment, safety-critical elements, lifting gear and calibrated instruments.", categories: [
    { id: "og_pressure", name: "Pressure equipment (vessel / PSV)", requiresExpiry: true, fields: [tag, ser, { key: "designPressureBar", label: "Design pressure (bar)", type: "number" }, { key: "designTempC", label: "Design temperature (°C)", type: "number" }, { key: "psvSetBar", label: "Relief valve set pressure (bar)", type: "number" }, { key: "inspectionBody", label: "Inspection body" }, { key: "lastInspection", label: "Last statutory inspection", type: "date" }],
      obligations: [{ name: "Statutory inspection certificate", drivesExpiry: true, graceDays: 0 }, { name: "Relief valve test certificate" }, { name: "Design data sheet", mandatory: false }] },
    { id: "og_exequip", name: "Hazardous-area (Ex) equipment", requiresExpiry: true, fields: [tag, ser, { key: "exMethod", label: "Protection method", type: "select", options: ["Ex d", "Ex e", "Ex i", "Ex p", "Ex n", "Ex m", "Other"] }, { key: "zone", label: "Zone", type: "select", options: ["Zone 0", "Zone 1", "Zone 2", "Zone 20", "Zone 21", "Zone 22"] }, { key: "gasGroup", label: "Gas group", type: "select", options: ["IIA", "IIB", "IIC"] }, { key: "tempClass", label: "Temperature class", type: "select", options: ["T1", "T2", "T3", "T4", "T5", "T6"] }, { key: "exCertNo", label: "Ex certificate number", required: true }],
      obligations: [{ name: "IECEx / ATEX certificate" }, { name: "Ex inspection record", drivesExpiry: true, graceDays: 0 }] },
    { id: "og_safetycrit", name: "Safety-critical element", requiresExpiry: true, fields: [tag, { key: "sceType", label: "Element type", type: "select", required: true, options: ["Fire and gas detection", "Emergency shutdown", "Deluge / firewater", "Blowdown", "Pressure relief", "Other"] }, { key: "performanceStd", label: "Performance standard reference" }, { key: "sil", label: "SIL rating", type: "select", options: ["None", "SIL 1", "SIL 2", "SIL 3"] }, { key: "proofTestMonths", label: "Proof test interval (months)", type: "number" }, { key: "lastProofTest", label: "Last proof test", type: "date" }],
      obligations: [{ name: "Proof test record", drivesExpiry: true, graceDays: 0 }, { name: "Performance standard document" }] },
    { id: "og_lifting", name: "Lifting equipment", requiresExpiry: true, fields: [tag, { key: "liftType", label: "Type", type: "select", options: ["Crane", "Hoist", "Sling", "Shackle", "Forklift", "Other"] }, { key: "swlTonnes", label: "Safe working load (tonnes)", type: "number", required: true }, { key: "lastExam", label: "Last thorough examination", type: "date" }],
      obligations: [{ name: "Thorough examination report", drivesExpiry: true, graceDays: 0 }] },
    { id: "og_instrument", name: "Calibrated instrument", requiresExpiry: true, fields: [tag, { key: "instType", label: "Instrument type", type: "select", options: ["Pressure", "Temperature", "Flow", "Level", "Gas detector", "Other"] }, { key: "rangeMin", label: "Range minimum", type: "number" }, { key: "rangeMax", label: "Range maximum", type: "number" }, { key: "calMonths", label: "Calibration interval (months)", type: "number" }],
      obligations: [{ name: "Calibration certificate", drivesExpiry: true, graceDays: 0 }] },
  ] },
  { id: "fmcg", name: "FMCG and food manufacturing", summary: "Production lines, critical control point equipment, cold chain, weighing equipment and ingredient lots.", categories: [
    { id: "fm_line", name: "Production line equipment", requiresExpiry: false, fields: [{ key: "lineId", label: "Production line", required: true }, ser, { key: "manufacturer", label: "Manufacturer" }, { key: "foodContact", label: "Food contact", type: "select", options: ["Yes", "No"] }, { key: "cleaning", label: "Cleaning method", type: "select", options: ["CIP", "COP", "Manual", "None"] }],
      obligations: [{ name: "Preventive maintenance record" }, { name: "Food-contact material certificate", mandatory: false }] },
    { id: "fm_ccp", name: "Critical control point (CCP) equipment", requiresExpiry: true, fields: [{ key: "ccpRef", label: "CCP reference", required: true }, { key: "ccpType", label: "Equipment type", type: "select", options: ["Metal detector", "X-ray inspection", "Checkweigher", "Pasteuriser", "Retort / steriliser", "Temperature probe", "Other"] }, { key: "criticalLimit", label: "Critical limit" }, { key: "monitoring", label: "Monitoring frequency" }, { key: "lastVerified", label: "Last verification", type: "date" }],
      obligations: [{ name: "Verification and calibration record", drivesExpiry: true, graceDays: 0 }, { name: "HACCP plan reference" }] },
    { id: "fm_coldchain", name: "Cold-chain equipment", requiresExpiry: true, fields: [{ key: "assetTag", label: "Equipment tag", required: true }, { key: "minTempC", label: "Minimum temperature (°C)", type: "number" }, { key: "maxTempC", label: "Maximum temperature (°C)", type: "number" }, { key: "loggerId", label: "Data logger id" }, { key: "lastMapping", label: "Last temperature mapping", type: "date" }],
      obligations: [{ name: "Temperature mapping and calibration certificate", drivesExpiry: true, graceDays: 0 }] },
    { id: "fm_metrology", name: "Weighing and measuring equipment", requiresExpiry: true, fields: [{ key: "assetTag", label: "Equipment tag", required: true }, { key: "capacityKg", label: "Capacity (kg)", type: "number" }, { key: "accuracyClass", label: "Accuracy class", type: "select", options: ["I", "II", "III", "IIII"] }, { key: "verifier", label: "Verification authority" }],
      obligations: [{ name: "Legal metrology verification certificate", drivesExpiry: true, graceDays: 0 }] },
    { id: "fm_lot", name: "Ingredient or packaging lot", requiresExpiry: true, fields: [{ key: "lotNumber", label: "Lot number", required: true }, { key: "supplier", label: "Supplier", required: true }, { key: "allergens", label: "Allergens (comma-separated, or None)" }, { key: "quantity", label: "Quantity", type: "number" }, { key: "unit", label: "Unit of measure" }],
      obligations: [{ name: "Certificate of analysis" }, { name: "Supplier approval record", mandatory: false }] },
  ] },
  { id: "manufacturing", name: "General manufacturing", summary: "Production machinery, pressure and press equipment, tooling and moulds, gauges and test equipment, electrical and utilities, and raw-material lots.", categories: [
    { id: "mf_machine", name: "Production machinery", requiresExpiry: false, fields: [{ key: "lineId", label: "Production line or cell", required: true }, ser, { key: "manufacturer", label: "Manufacturer (OEM)" }, { key: "model", label: "Model" }, { key: "ratedKw", label: "Rated power (kW)", type: "number" }, { key: "guarding", label: "Machine guarding", type: "select", options: ["Fixed", "Interlocked", "Light curtain", "None"] }, { key: "lastService", label: "Last planned service", type: "date" }],
      obligations: [{ name: "Preventive maintenance record" }, { name: "Machine safety assessment", mandatory: false }] },
    { id: "mf_press", name: "Pressure and thermal equipment", requiresExpiry: true, fields: [tag, ser, { key: "equipType", label: "Type", type: "select", options: ["Boiler", "Air receiver", "Compressor", "Autoclave", "Furnace", "Chiller", "Other"] }, { key: "designPressureBar", label: "Design pressure (bar)", type: "number" }, { key: "inspectionBody", label: "Inspection body" }, { key: "lastInspection", label: "Last statutory inspection", type: "date" }],
      obligations: [{ name: "Statutory inspection certificate", drivesExpiry: true, graceDays: 0 }, { name: "Safety valve test record" }] },
    { id: "mf_tooling", name: "Tooling, dies and moulds", requiresExpiry: false, fields: [{ key: "toolNumber", label: "Tool number", required: true }, { key: "toolType", label: "Type", type: "select", options: ["Die", "Mould", "Jig", "Fixture", "Cutting tool", "Other"] }, { key: "cavities", label: "Cavities", type: "number" }, { key: "shotLife", label: "Rated life (cycles)", type: "number" }, { key: "shotsToDate", label: "Cycles to date", type: "number" }, { key: "storageBay", label: "Storage bay" }],
      obligations: [{ name: "Tool inspection record" }] },
    { id: "mf_gauge", name: "Gauges and test equipment", requiresExpiry: true, fields: [{ key: "assetTag", label: "Equipment tag", required: true }, { key: "gaugeType", label: "Type", type: "select", options: ["Caliper", "Micrometer", "Torque wrench", "Pressure gauge", "Scale", "CMM", "Test rig", "Other"] }, { key: "rangeText", label: "Range" }, { key: "calMonths", label: "Calibration interval (months)", type: "number" }, { key: "traceability", label: "Traceable to" }],
      obligations: [{ name: "Calibration certificate", drivesExpiry: true, graceDays: 0 }] },
    { id: "mf_electrical", name: "Electrical and utilities", requiresExpiry: true, fields: [tag, { key: "utilType", label: "Type", type: "select", options: ["Generator", "Transformer", "Switchgear", "UPS", "Fire system", "Water treatment", "Other"] }, { key: "ratingKva", label: "Rating (kVA)", type: "number" }, { key: "lastTest", label: "Last test", type: "date" }],
      obligations: [{ name: "Test and inspection certificate", drivesExpiry: true, graceDays: 0 }] },
    { id: "mf_material", name: "Raw-material or component lot", requiresExpiry: false, fields: [{ key: "lotNumber", label: "Lot number", required: true }, { key: "supplier", label: "Supplier", required: true }, { key: "grade", label: "Grade or specification" }, { key: "quantity", label: "Quantity", type: "number" }, { key: "unit", label: "Unit of measure" }],
      obligations: [{ name: "Certificate of conformity" }, { name: "Supplier approval record", mandatory: false }] },
  ] },
];

const guard = (u: AuthUser) => { if (!u.isSystem || !u.clientId) throw forbidden("Only the System Admin, working inside a client, can manage industry packs."); };

export async function listPacks(q: Queryable, u: AuthUser) {
  guard(u); const have = new Set((await q.query<any>(`SELECT c.id FROM categories c WHERE ${VISIBLE}`, [u.clientId ?? null])).rows.map((r) => r.id));
  return PACKS.map((p) => ({ id: p.id, name: p.name, summary: p.summary, categories: p.categories.map((c) => ({ id: c.id, name: c.name, fields: c.fields.length, obligations: c.obligations.length, installed: have.has(c.id) })), installed: p.categories.every((c) => have.has(c.id)) }));
}
/** Adds the pack's categories. Categories that already exist are left untouched, so this is safe to run again. */
export async function installPack(q: Queryable, u: AuthUser, id: string) {
  guard(u); const p = PACKS.find((x) => x.id === id); if (!p) throw notFound("Industry pack not found.");
  const added: string[] = [], skipped: string[] = [];
  for (const c of p.categories) {
    const clash = (await q.query<any>(`SELECT 1 FROM categories WHERE id=$1 OR lower(name)=lower($2)`, [c.id, c.name])).rows.length;
    if (clash) { skipped.push(c.name); continue; }
    await q.query(`INSERT INTO categories (id,name,fields,requires_expiry,obligations,sector) VALUES ($1,$2,$3::jsonb,$4,$5::jsonb,$6)`, [c.id, c.name, JSON.stringify(c.fields), c.requiresExpiry, JSON.stringify(c.obligations.map((o) => ({ mandatory: true, drivesExpiry: false, graceDays: 14, ...o }))), p.id]);
    added.push(c.name);
  }
  await audit(q, u, { objectType: "category", objectId: p.id, action: "industry_pack.installed", after: { pack: p.name, added, skipped } });
  return { added, skipped };
}
