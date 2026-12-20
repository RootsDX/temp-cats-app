import bcrypt from "bcryptjs";
import type { Db } from "./db.js";
import { DEMO_PASSWORD } from "./seed.js";
import { ensurePlatform } from "./clients.js";
import { writeSetting } from "./settings.js";
import { recomputeCompliance } from "./compliance.js";
import { runFullScan } from "./scan.js";
import type { DemoResult } from "./demo-data.js";
import { seedLicenceRequests } from "./demo-licences.js";
import { seedFinancials } from "./demo-finance.js";

/**
 * Sample client: Tolaram Group (FMCG). Fictional records on an illustrative group structure (countries, subsidiaries, plants and
 * distribution sites). Deterministic. Loaded alongside Heirs Energies when sample data is on; safe to run twice.
 */
const day = 86400000;
const iso = (offset: number) => new Date(Date.now() + offset * day).toISOString().slice(0, 10);
function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const R = rng(20261211);
const int = (a: number, b: number) => a + Math.floor(R() * (b - a + 1));
const pick = <T,>(xs: T[]): T => xs[Math.floor(R() * xs.length)];
const chance = (p: number) => R() < p;
const weighted = <T,>(xs: [T, number][]): T => { let r = R() * xs.reduce((s, x) => s + x[1], 0); for (const [v, w] of xs) { if ((r -= w) < 0) return v; } return xs[0][0]; };

export const TOLARAM = { name: "Tolaram Group", slug: "tolaram-group", themeColor: "#E4002B", logoUrl: "/brand/tolaram-logo.png", faviconUrl: "/brand/tolaram-favicon.png",
  headquarters: "1A International Business Park, Singapore", operationalBase: "Lagos, Nigeria (Tolaram Africa) with plants in Ogun and Kaduna states and in Tema, Ghana" };

// [code, type, name, parent code, country code]
const COUNTRIES: [string, string, string, string][] = [["NG", "Nigeria", "NGN", "NG"], ["GH", "Ghana", "GHS", "GH"], ["SG", "Singapore", "SGD", "SG"]].map(([c, n, cur]) => [c, n, cur, c]);
const UNITS: [string, string, string, string, string][] = [
  ["LOS", "state", "Lagos State", "NG", "NG"], ["OGN", "state", "Ogun State", "NG", "NG"], ["KAD", "state", "Kaduna State", "NG", "NG"], ["RIV", "state", "Rivers State", "NG", "NG"],
  ["LOS-HQ", "facility", "Tolaram Africa Regional Office, Lagos", "LOS", "NG"],
  ["MPCP", "business_unit", "Multipro Consumer Products", "LOS", "NG"], ["LOS-DC", "site", "Lagos Distribution Centre", "MPCP", "NG"], ["LOS-WH", "site", "Apapa Warehouse", "MPCP", "NG"],
  ["KTN", "business_unit", "Kellogg Tolaram Nigeria", "LOS", "NG"], ["KTN-LOS", "site", "Cereal Plant, Lagos", "KTN", "NG"],
  ["DPF-OGN", "business_unit", "Dufil Prima Foods, Ogun", "OGN", "NG"], ["OTA-NP", "site", "Ota Noodle Plant", "DPF-OGN", "NG"], ["OTA-SF", "site", "Ota Seasoning and Flavour Plant", "DPF-OGN", "NG"], ["OTA-PK", "site", "Ota Packaging Plant", "DPF-OGN", "NG"],
  ["DPF-KAD", "business_unit", "Dufil Prima Foods, Kaduna", "KAD", "NG"], ["KAD-NP", "site", "Kaduna Noodle Plant", "DPF-KAD", "NG"], ["KAD-WH", "site", "Kaduna Warehouse", "DPF-KAD", "NG"],
  ["MPCP-RIV", "business_unit", "Multipro Consumer Products, Port Harcourt", "RIV", "NG"], ["RIV-DC", "site", "Port Harcourt Distribution Centre", "MPCP-RIV", "NG"],
  ["ACR", "state", "Greater Accra Region", "GH", "GH"], ["TGH", "business_unit", "Tolaram Ghana", "ACR", "GH"], ["TEM-NP", "site", "Tema Noodle Plant", "TGH", "GH"], ["ACC-DC", "site", "Accra Distribution Centre", "TGH", "GH"],
  ["SG-HQ", "facility", "Group Headquarters, Singapore", "SG", "SG"],
];
// [local part, name, role, scope code]
const PEOPLE: [string, string, string, string][] = [
  ["ng.admin", "Obinna Nigeria-Admin", "country_admin", "NG"], ["gh.admin", "Akosua Ghana-Admin", "country_admin", "GH"],
  ["ops.ogun", "Femi Ogun-Operations", "dept_admin", "DPF-OGN"], ["ops.kaduna", "Hauwa Kaduna-Operations", "dept_admin", "DPF-KAD"], ["ops.lagos", "Ngozi Lagos-Operations", "dept_admin", "LOS"], ["ops.ghana", "Kwame Ghana-Operations", "dept_admin", "TGH"], ["ops.sg", "Mei Ling Group-Operations", "dept_admin", "SG-HQ"],
  ["hse", "Ayo HSE-Officer", "compliance", "NG"], ["quality", "Chiamaka Quality-Lead", "compliance", "DPF-OGN"], ["gh.quality", "Esi Quality-Lead", "compliance", "GH"],
  ["approver", "Bayo Approver", "approver", "NG"], ["gh.approver", "Yaw Approver", "approver", "GH"], ["auditor", "Sola Auditor", "auditor", "TG"],
  ["ota.np", "Dayo Ota-Custodian", "custodian", "OTA-NP"], ["ota.sf", "Ife Ota-Custodian", "custodian", "OTA-SF"], ["ota.pk", "Kunle Ota-Custodian", "custodian", "OTA-PK"],
  ["kad.np", "Musa Kaduna-Custodian", "custodian", "KAD-NP"], ["kad.wh", "Zainab Kaduna-Custodian", "custodian", "KAD-WH"],
  ["los.dc", "Tobi Lagos-Custodian", "custodian", "LOS-DC"], ["los.wh", "Emeka Apapa-Custodian", "custodian", "LOS-WH"], ["los.hq", "Lola Office-Custodian", "custodian", "LOS-HQ"],
  ["ktn.los", "Rita Cereal-Custodian", "custodian", "KTN-LOS"], ["riv.dc", "Ibinabo PH-Custodian", "custodian", "RIV-DC"],
  ["tem.np", "Kofi Tema-Custodian", "custodian", "TEM-NP"], ["acc.dc", "Ama Accra-Custodian", "custodian", "ACC-DC"], ["sg.hq", "Wei Singapore-Custodian", "custodian", "SG-HQ"],
];
const SITE: Record<string, [string[], string]> = {
  "OTA-NP": [["ota.np"], "ops.ogun"], "OTA-SF": [["ota.sf"], "ops.ogun"], "OTA-PK": [["ota.pk"], "ops.ogun"], "KAD-NP": [["kad.np"], "ops.kaduna"], "KAD-WH": [["kad.wh"], "ops.kaduna"],
  "LOS-DC": [["los.dc"], "ops.lagos"], "LOS-WH": [["los.wh"], "ops.lagos"], "LOS-HQ": [["los.hq"], "ops.lagos"], "KTN-LOS": [["ktn.los"], "ops.lagos"], "RIV-DC": [["riv.dc"], "ops.lagos"],
  "TEM-NP": [["tem.np"], "ops.ghana"], "ACC-DC": [["acc.dc"], "ops.ghana"], "SG-HQ": [["sg.hq"], "ops.sg"],
};
const CC: Record<string, string> = { "OTA-NP": "NG", "OTA-SF": "NG", "OTA-PK": "NG", "KAD-NP": "NG", "KAD-WH": "NG", "LOS-DC": "NG", "LOS-WH": "NG", "LOS-HQ": "NG", "KTN-LOS": "NG", "RIV-DC": "NG", "TEM-NP": "GH", "ACC-DC": "GH", "SG-HQ": "SG" };
const PLANTS = ["OTA-NP", "OTA-SF", "OTA-PK", "KAD-NP", "KTN-LOS", "TEM-NP"]; const STORES = ["KAD-WH", "LOS-DC", "LOS-WH", "RIV-DC", "ACC-DC"]; const OFFICES = ["LOS-HQ", "SG-HQ"];
const ALL_SITES = [...PLANTS, ...STORES, ...OFFICES]; const OPS_SITES = [...PLANTS, ...STORES];
const ex = <T,>(s: T[]): T => pick(s);
const tag = (p: string, n: number) => `${p}-${String(1000 + n)}`;
const zone = ["Mixing hall", "Frying hall", "Packing hall", "Boiler house", "Utilities block", "Warehouse", "Dispatch bay", "Quality lab", "Workshop", "Seasoning room"];

interface Gen { cat: string; count: number; sites: string[]; make: (n: number, site: string) => { name: string; attrs: any; risk: string; location: string; plan?: { title: string; kind: string; days: number } } }
const GENS: Gen[] = [
  { cat: "fm_line", count: 520, sites: PLANTS, make: (n) => { const t = ex(["Dough mixer", "Noodle sheeter", "Steam cooker", "Fryer", "Cooling tunnel", "Flow wrapper", "Seasoning dosing unit", "Cartoning machine", "Case packer", "Palletiser", "Conveyor", "Oil filtration unit", "Retort"]);
    return { name: `${t} ${tag("LN", n)}`, risk: weighted([["medium", 6], ["high", 3], ["low", 1]]), location: ex(zone), plan: { title: "Preventive maintenance", kind: "maintenance", days: ex([30, 60, 90]) },
      attrs: { lineId: `Line ${int(1, 12)}`, serialNumber: `LN${int(100000, 999999)}`, manufacturer: ex(["Bühler", "Fritsch", "Sasib", "Mecatherm", "Tetra Pak", "Krones", "Local fabricator"]), foodContact: ex(["Yes", "Yes", "No"]), cleaning: ex(["CIP", "COP", "Manual", "None"]) } }; } },
  { cat: "fm_ccp", count: 240, sites: PLANTS, make: (n) => { const t = ex([["Metal detector", "Metal detector"], ["X-ray inspection unit", "X-ray inspection"], ["Checkweigher", "Checkweigher"], ["Fryer temperature probe", "Temperature probe"], ["Steam cooker probe", "Temperature probe"], ["Retort steriliser", "Retort / steriliser"]]);
    return { name: `${t[0]} ${tag("CCP", n)}`, risk: weighted([["high", 5], ["critical", 3], ["medium", 2]]), location: ex(["Packing hall", "Frying hall", "Cooking line", "Dispatch bay"]), plan: { title: "CCP verification", kind: "inspection", days: ex([90, 180]) },
      attrs: { ccpRef: tag("CCP", n), ccpType: t[1], criticalLimit: t[1] === "Metal detector" ? "Fe 2.0 mm, Non-Fe 2.5 mm, SS 3.0 mm" : t[1] === "Temperature probe" ? "165 to 175 °C" : "Per HACCP plan", monitoring: ex(["Every 30 minutes", "Hourly", "Each batch"]), lastVerified: iso(-int(5, 170)) } }; } },
  { cat: "fm_coldchain", count: 150, sites: [...STORES, ...PLANTS], make: (n) => { const t = ex(["Cold room", "Walk-in freezer", "Reefer container", "Blast chiller", "Display chiller", "Ingredient chiller"]); const mn = ex([-22, -18, 0, 2]);
    return { name: `${t} ${tag("CR", n)}`, risk: weighted([["high", 4], ["medium", 5], ["critical", 1]]), location: ex(["Warehouse", "Dispatch bay", "Ingredient store"]), plan: { title: "Temperature mapping and calibration", kind: "calibration", days: ex([180, 365]) },
      attrs: { assetTag: tag("CR", n), minTempC: mn, maxTempC: mn + ex([4, 6, 8]), loggerId: `LG-${int(10000, 99999)}`, lastMapping: iso(-int(20, 300)) } }; } },
  { cat: "fm_metrology", count: 260, sites: [...PLANTS, ...STORES], make: (n) => { const t = ex([["Platform scale", 500], ["Floor scale", 2000], ["Bench scale", 30], ["Weighbridge", 60000], ["Checkweigher", 5], ["Precision balance", 3], ["Flow meter", 1000]]);
    return { name: `${t[0]} ${tag("WM", n)}`, risk: weighted([["medium", 6], ["high", 3], ["low", 1]]), location: ex(["Packing hall", "Warehouse", "Quality lab", "Dispatch bay", "Gate"]), plan: { title: "Legal metrology verification", kind: "calibration", days: 365 },
      attrs: { assetTag: tag("WM", n), capacityKg: t[1], accuracyClass: ex(["II", "III", "III", "IIII"]), verifier: ex(["Weights and Measures Department", "SON", "Ghana Standards Authority", "Accredited lab"]) } }; } },
  { cat: "fm_lot", count: 360, sites: [...PLANTS, ...STORES], make: (n, site) => { const t = ex([["Wheat flour", "kg", "Gluten"], ["Palm oil", "L", "None"], ["Seasoning blend", "kg", "Soy, celery"], ["Noodle packaging film", "kg", "None"], ["Corrugated cartons", "pcs", "None"], ["Spice extract", "kg", "Mustard"], ["Sugar", "kg", "None"], ["Salt", "kg", "None"], ["Milk powder", "kg", "Milk"], ["Oat flakes", "kg", "Gluten"]]);
    return { name: `${t[0]} lot ${n}`, risk: weighted([["medium", 6], ["high", 2], ["low", 2]]), location: ex(["Ingredient store", "Raw material bay", "Cold room"]),
      attrs: { lotNumber: `LOT-${site.slice(0, 3)}-${int(100000, 999999)}`, supplier: ex(["Olam", "Flour Mills", "Wilmar", "Bua Foods", "Cargill", "Local supplier"]), allergens: t[2], quantity: int(200, 9000), unit: t[1] } }; } },
  { cat: "licence", count: 90, sites: ALL_SITES, make: (n, site) => { const t = site === "TEM-NP" || site === "ACC-DC" ? ex([["Food processing licence", "Ghana FDA"], ["Factory registration", "Ghana Standards Authority"], ["Environmental permit", "EPA Ghana"], ["Fire certificate", "Ghana National Fire Service"]]) : site === "SG-HQ" ? ex([["Business licence", "ACRA"], ["Fire safety certificate", "SCDF"]]) : ex([["Manufacturing licence", "NAFDAC"], ["Product registration", "NAFDAC"], ["Factory registration", "SON"], ["Fire safety certificate", "State Fire Service"], ["Environmental permit", "NESREA"], ["Effluent discharge permit", "State Ministry of Environment"], ["Boiler certificate", "Factory Inspectorate"]]);
    return { name: `${t[0]} ${n}`, risk: weighted([["high", 5], ["critical", 2], ["medium", 3]]), location: "Site office", attrs: { licenceNumber: `LIC-${site}-${int(1000, 9999)}`, issuingAuthority: t[1], licenceType: t[0].split(" ")[0], licenceClass: ex(["regulatory", "regulatory", "equipment_operation", "provider"]), licenceKind: ex(["new", "renewal"]), evaluationStatus: ex(["passed", "passed", "scheduled", "not_scheduled", "failed"]) } }; } },
  { cat: "device", count: 150, sites: ALL_SITES, make: (n) => { const t = ex(["Rugged tablet", "Laptop", "Handheld scanner", "Label printer", "Barcode scanner", "Thermal camera", "Tablet"]);
    return { name: `${t} ${n}`, risk: weighted([["low", 7], ["medium", 3]]), location: ex(["Control room", "Packing hall", "Warehouse", "Office"]), attrs: { serialNumber: `D${int(100000, 999999)}`, model: ex(["Zebra TC52", "Dell Latitude", "Honeywell CT40", "Brother QL", "FLIR E8"]) } }; } },
  { cat: "equipment", count: 200, sites: OPS_SITES, make: (n) => { const t = ex(["Generator", "Forklift", "Boiler", "Air compressor", "Fire pump", "Water treatment unit", "Pallet truck", "Chiller plant", "Transformer"]);
    return { name: `${t} ${tag("EQ", n)}`, risk: weighted([["medium", 5], ["high", 3], ["low", 2]]), location: ex(zone), plan: { title: "Service", kind: "maintenance", days: ex([90, 180]) }, attrs: { serialNumber: `E${int(100000, 999999)}`, model: ex(["Caterpillar", "Perkins", "Toyota", "Atlas Copco", "Grundfos", "Cochran"]), calibrationDue: iso(int(-20, 200)), oemName: ex(["Caterpillar", "Perkins", "Toyota Material Handling", "Atlas Copco", "Grundfos", "Cochran"]), oemModel: ex(["C18", "1106D", "8FBN25", "GA75", "CR45", "Chieftain"]), intendedUse: t === "Forklift" ? "Pallet handling" : t === "Generator" ? "Standby power" : "Plant utility" } }; } },
];
const CHEMS: [string, string, number][] = [["Caustic soda (CIP)", "Class 8 corrosive base", 400], ["Peracetic acid", "Class 8 corrosive acid", 200], ["Sodium hypochlorite", "Class 5.1 oxidiser", 200], ["Food-grade lubricant", "Class 9 miscellaneous", 50], ["Nitric acid (CIP)", "Class 8 corrosive acid", 200], ["Hydrogen peroxide", "Class 5.1 oxidiser", 150], ["Isopropyl alcohol sanitiser", "Class 3 flammable", 100], ["Ammonia (refrigeration)", "Class 2.3 toxic gas", 80], ["Boiler treatment chemical", "Class 8 corrosive base", 120], ["Chlorine dioxide", "Class 5.1 oxidiser", 100], ["Phosphoric acid", "Class 8 corrosive acid", 150], ["Diesel", "Class 3 flammable", 1000]];
const CHEM_SITES = [...PLANTS, "KAD-WH", "LOS-WH"];
const PARTS: [string, string, string][] = [["Conveyor belt 5m", "each", "Line stores"], ["Filler nozzle", "each", "Line stores"], ["Label roll 5000", "roll", "Packing hall"], ["Metal detector probe", "each", "QA store"], ["Temperature probe PT100", "each", "QA store"], ["Bearing 6310", "each", "Workshop"], ["Mechanical seal 40mm", "each", "Workshop"], ["Fuse 10A", "each", "Electrical store"], ["Heating element", "each", "Workshop"], ["Cutter blade set", "set", "Line stores"], ["Gasket set DN100", "set", "Workshop"], ["Hydraulic hose 1m", "each", "Workshop"]];

export async function loadTolaramData(db: Db): Promise<DemoResult> {
  if ((await db.query<any>(`SELECT 1 FROM app_settings WHERE key='demo_data_tolaram'`)).rows.length || (await db.query<any>(`SELECT 1 FROM clients WHERE slug=$1`, [TOLARAM.slug])).rows.length) return { loaded: false, reason: "Tolaram Group is already loaded." };
  await ensurePlatform(db);
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10); const out: DemoResult = { loaded: true };
  await db.tx(async (q) => {
    const unitId = new Map<string, string>();
    const mk = async (code: string, type: string, name: string, parent: string | null, clientId: string | null, country: string | null) => {
      const r = (await q.query<any>(`INSERT INTO org_units (type,name,code,parent_id,country_id,client_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [type, name, code, parent ? unitId.get(parent) : null, country ? unitId.get(country) : null, clientId])).rows[0];
      unitId.set(code, r.id); return r.id as string;
    };
    const root = await mk("TG", "global", TOLARAM.name, null, null, null);
    const client = (await q.query<any>(`INSERT INTO clients (name,slug,sector,root_unit_id) VALUES ($1,$2,'fmcg',$3) RETURNING id`, [TOLARAM.name, TOLARAM.slug, root])).rows[0];
    await q.query(`UPDATE org_units SET client_id=$2 WHERE id=$1`, [root, client.id]);
    for (const [code, name, cur] of COUNTRIES) {
      const id = await mk(code, "country", name, "TG", client.id, null); await q.query(`UPDATE org_units SET country_id=id WHERE id=$1`, [id]);
      await q.query(`INSERT INTO country_settings (country_id,date_format,currency,language) VALUES ($1,'DD MMM YYYY',$2,'en')`, [id, cur]);
    }
    for (const [code, type, name, parent, country] of UNITS) await mk(code, type, name, parent, client.id, country);
    await writeSetting(q, "assistant", client.id, { enabled: true });
    await writeSetting(q, "branding", client.id, { appName: "CATS", logoFileId: null, faviconFileId: null, logoUrl: TOLARAM.logoUrl, faviconUrl: TOLARAM.faviconUrl, themeColor: TOLARAM.themeColor });
    await writeSetting(q, "company_profile", client.id, { headquarters: TOLARAM.headquarters, operationalBase: TOLARAM.operationalBase });
    const cats = new Map<string, any>((await q.query<any>(`SELECT * FROM categories`)).rows.map((c) => [c.id, c]));

    const userId = new Map<string, string>();
    const adm = (await q.query<any>(`INSERT INTO users (email,name,password_hash) VALUES ('admin@tolaram.example','Tunde Global-Admin',$1) RETURNING id`, [hash])).rows[0];
    await q.query(`INSERT INTO role_assignments (user_id, role, scope_unit_id) VALUES ($1,'global_admin',$2)`, [adm.id, root]); userId.set("admin", adm.id);
    for (const [local, name, role, scope] of PEOPLE) {
      const r = (await q.query<any>(`INSERT INTO users (email,name,password_hash) VALUES ($1,$2,$3) RETURNING id`, [`${local}@tolaram.example`, name, hash])).rows[0];
      await q.query(`INSERT INTO role_assignments (user_id, role, scope_unit_id) VALUES ($1,$2,$3)`, [r.id, role, unitId.get(scope)]); userId.set(local, r.id);
    }
    out.people = PEOPLE.length; const who = (l: string) => userId.get(l) ?? adm.id;
    const emailOf = (id: string) => (id === adm.id ? "admin@tolaram.example" : [...userId.entries()].find(([, v]) => v === id)?.[0] + "@tolaram.example");
    let audits = 0; const ago = (d: number, h = 9) => new Date(Date.now() - d * day + (h - 12) * 3600_000).toISOString();
    const log = async (at: string, actor: string, type: string, objectId: string, unit: string | null, action: string, after: any) => {
      await q.query(`INSERT INTO audit_events (at, actor_id, actor_email, source, object_type, object_id, unit_id, action, after) VALUES ($1,$2,$3,'web',$4,$5,$6,$7,$8::jsonb)`, [at, actor, emailOf(actor), type, objectId, unit, action, JSON.stringify(after)]); audits++;
    };

    const made: { id: string; cat: string; site: string; lifecycle: string; custodian: string | null; risk: string; plan?: any; name: string; unit: string }[] = []; const evidenceStats = { n: 0 };
    for (const g of GENS) {
      const cat = cats.get(g.cat); if (!cat) continue;
      for (let i = 1; i <= g.count; i++) {
        const site = g.sites[(i - 1) % g.sites.length]; const spec = g.make(i, site);
        const lifecycle = weighted<string>([["active", 84], ["pending_review", 4], ["draft", 3], ["suspended", 3], ["retired", 3], ["approved", 3]]);
        let expiry: string | null = null; if (cat.requires_expiry) { const b = R(); expiry = iso(b < 0.07 ? -int(1, 70) : b < 0.22 ? int(0, 30) : b < 0.42 ? int(31, 90) : int(91, 540)); }
        const [custs, ownerL] = SITE[site]; const custodianL = chance(0.04) ? null : pick(custs); const createdDays = int(30, 300);
        const seq = (await q.query<any>(`SELECT nextval('asset_seq') AS n`)).rows[0].n;
        const pre = ({ licence: "LIC", device: "DEV", equipment: "EQP", fm_line: "LIN", fm_ccp: "CCP", fm_coldchain: "CLD", fm_metrology: "WGH", fm_lot: "LOT" } as Record<string, string>)[g.cat] ?? "AST";
        const owner = who(ownerL); const cust = custodianL ? who(custodianL) : null;
        const cond = weighted<string>([["operational", 87], ["restricted", 5], ["under_maintenance", 5], ["out_of_service", 2], ["damaged", 1]]);
        const a = (await q.query<any>(`INSERT INTO assets (asset_no, category, name, org_unit_id, country_id, owner_id, custodian_id, location, risk, condition, expiry_date, attrs, lifecycle, submitted_by, created_by, created_at, updated_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$16) RETURNING id`,
          [`${CC[site]}-${pre}-${String(seq).padStart(6, "0")}`, g.cat, spec.name, unitId.get(site), unitId.get(CC[site]), owner, cust, spec.location, spec.risk, cond, expiry, JSON.stringify(spec.attrs), lifecycle, lifecycle === "pending_review" ? (cust ?? owner) : null, owner, ago(createdDays)])).rows[0];
        await q.query(`INSERT INTO custody_records (asset_id, owner_id, custodian_id, location, org_unit_id, reason, effective_from) VALUES ($1,$2,$3,$4,$5,'Initial registration',$6)`, [a.id, owner, cust, spec.location, unitId.get(site), ago(createdDays)]);
        const obIds: { id: string; ob: any }[] = [];
        for (const ob of cat.obligations as any[]) obIds.push({ id: (await q.query<any>(`INSERT INTO obligations (asset_id,name,mandatory,drives_expiry,grace_days,created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [a.id, ob.name, ob.mandatory !== false, !!ob.drivesExpiry, ob.graceDays ?? 14, chance(0.85) || lifecycle === "draft" || lifecycle === "retired" ? ago(int(2, 11)) : ago(createdDays)])).rows[0].id, ob });
        if (i % 4 === 0) await log(ago(createdDays), owner, "asset", a.id, unitId.get(site)!, "asset.created", { name: spec.name, category: g.cat });
        if (lifecycle !== "draft") for (const { id: obId, ob } of obIds) {
          const roll = R(); if (roll > 0.95) continue; const state = roll < 0.86 ? "verified" : roll < 0.93 ? "pending_verification" : "rejected";
          const issue = iso(-int(10, Math.min(createdDays, 300))); const evExp = ob.drivesExpiry && expiry ? expiry : chance(0.4) ? iso(int(10, 400)) : null;
          await q.query(`INSERT INTO evidence (asset_id,obligation_id,type,reference,issue_date,expiry_date,file_name,verification_state,verified_by,verified_at,reject_reason,created_by,created_at)
            VALUES ($1,$2,'document',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [a.id, obId, `REF-${int(10000, 99999)}`, issue, evExp, `${ob.name.replace(/[^A-Za-z0-9]+/g, "-").slice(0, 40)}.pdf`, state, state === "verified" ? who("hse") : null, state === "verified" ? ago(int(1, 60)) : null, state === "rejected" ? ex(["Certificate unreadable", "Wrong asset serial number", "Certificate expired at upload", "Signature missing"]) : null, cust ?? owner, ago(int(2, 120))]);
          evidenceStats.n++;
        }
        made.push({ id: a.id, cat: g.cat, site, lifecycle, custodian: cust, risk: spec.risk, plan: spec.plan, name: spec.name, unit: unitId.get(site)! });
      }
    }

    // chemicals: several locations per site so filters have something to filter; one deliberate storage conflict at Ota
    const chemAssets: { id: string; name: string }[] = [];
    const addChem = async (site: string, base: string, hz: string, reorder: number, location: string, mode: "normal" | "low" | "empty" | "expiring") => {
      const unit = unitId.get(site)!; const [custs, ownerL] = SITE[site]; const cust = who(custs[0]); const owner = who(ownerL);
      const qty = mode === "normal" ? int(4, 12) * 100 : mode === "low" ? int(10, Math.max(11, reorder - 5)) : mode === "empty" ? 0 : int(2, 6) * 100;
      const exp = mode === "expiring" ? iso(int(5, 40)) : iso(int(60, 500)); const seq = (await q.query<any>(`SELECT nextval('asset_seq') AS n`)).rows[0].n;
      const attrs = { batchNumber: `${base.slice(0, 4).toUpperCase().replace(/[^A-Z]/g, "X")}-${int(1000, 9999)}`, quantity: qty, unit: "L", hazardClass: hz, storageRequirement: "Cool, ventilated, bunded", reorderLevel: reorder };
      const a = (await q.query<any>(`INSERT INTO assets (asset_no, category, name, org_unit_id, country_id, owner_id, custodian_id, location, risk, condition, expiry_date, attrs, lifecycle, created_by, created_at, updated_at)
        VALUES ($1,'chemical',$2,$3,$4,$5,$6,$7,$8,'operational',$9,$10::jsonb,'active',$5,$11,$11) RETURNING id`, [`${CC[site]}-CHM-${String(seq).padStart(6, "0")}`, base, unit, unitId.get(CC[site]), owner, cust, location, hz.includes("flammable") || hz.includes("acid") || hz.includes("toxic") ? "high" : "medium", exp, JSON.stringify(attrs), ago(int(60, 200))])).rows[0];
      await q.query(`INSERT INTO custody_records (asset_id, owner_id, custodian_id, location, org_unit_id, reason) VALUES ($1,$2,$3,$4,$5,'Initial registration')`, [a.id, owner, cust, location, unit]);
      const obs: string[] = []; for (const ob of cats.get("chemical").obligations as any[]) obs.push((await q.query<any>(`INSERT INTO obligations (asset_id,name,mandatory,drives_expiry,grace_days,created_at) VALUES ($1,$2,true,false,14,$3) RETURNING id`, [a.id, ob.name, ago(100)])).rows[0].id);
      for (const o of obs) if (chance(0.85)) { await q.query(`INSERT INTO evidence (asset_id,obligation_id,type,reference,file_name,verification_state,verified_by,verified_at,created_by) VALUES ($1,$2,'document',$3,'evidence.pdf','verified',$4,now(),$5)`, [a.id, o, `SDS-${int(1000, 9999)}`, who("hse"), cust]); evidenceStats.n++; }
      const received = qty + int(2, 8) * 100; await q.query(`INSERT INTO chemical_transactions (asset_id,type,quantity,unit,reason,user_id,at) VALUES ($1,'receipt',$2,'L','Delivery from supplier',$3,$4)`, [a.id, received, cust, ago(int(40, 90))]);
      let left = received - qty; while (left > 0) { const u = Math.min(left, int(40, 200)); left -= u; await q.query(`INSERT INTO chemical_transactions (asset_id,type,quantity,unit,reason,user_id,at) VALUES ($1,'usage',$2,'L',$3,$4,$5)`, [a.id, -u, ex(["CIP cycle", "Line sanitation", "Boiler dosing", "Water treatment", "Tank cleaning"]), cust, ago(int(1, 39))]); }
      chemAssets.push({ id: a.id, name: base }); made.push({ id: a.id, cat: "chemical", site, lifecycle: "active", custodian: cust, risk: "high", name: base, unit });
    };
    await addChem("OTA-NP", "Isopropyl alcohol sanitiser", "Class 3 flammable", 100, "Chemical store A", "normal");
    await addChem("OTA-NP", "Sodium hypochlorite", "Class 5.1 oxidiser", 200, "Chemical store A", "low"); // conflict: flammable beside an oxidiser
    for (const site of CHEM_SITES) for (let k = 0; k < 11; k++) { const [name, hz, rl] = CHEMS[(k + (site.length % 3)) % CHEMS.length];
      await addChem(site, name, hz, rl, `Chemical store ${ex(["B", "C", "D"])} / Bay ${int(1, 6)}`, weighted<"normal" | "low" | "empty" | "expiring">([["normal", 6], ["low", 2], ["expiring", 1], ["empty", 1]])); }
    out.chemicals = chemAssets.length;
    for (const c of chemAssets.slice(2, 6)) await q.query(`INSERT INTO disposals (asset_id, quantity, unit, method, contractor, reason, requested_by, kind) VALUES ($1,20,'L','licensed_contractor','EnviroServe Ltd','Past shelf life',$2,'disposal')`, [c.id, who("ota.np")]);
    out.assets = made.length; out.evidence = evidenceStats.n;

    let plans = 0, wos = 0;
    for (const a of made) {
      if (!a.plan || a.lifecycle !== "active" || !chance(0.5)) continue;
      const assignee = a.custodian ?? who(SITE[a.site][0][0]); const next = chance(0.13) ? int(-14, -1) : int(2, a.plan.days > 120 ? 75 : 40);
      const p = (await q.query<any>(`INSERT INTO maintenance_plans (asset_id,title,kind,interval_days,next_due,assignee_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [a.id, a.plan.title, a.plan.kind, a.plan.days, iso(next), assignee, who(SITE[a.site][1])])).rows[0]; plans++;
      if (next <= 10 && chance(0.8)) { await q.query(`INSERT INTO work_orders (asset_id,plan_id,title,kind,priority,status,assignee_id,due_date,created_by,started_at,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [a.id, p.id, `${a.plan.title}: ${a.name}`, a.plan.kind, a.risk === "critical" ? "critical" : a.risk === "high" ? "high" : "medium", chance(0.3) ? "in_progress" : "open", assignee, iso(next), who(SITE[a.site][1]), null, ago(int(1, 14))]); wos++; }
      if (chance(0.5)) { const when = a.plan.days + int(-5, 5); const pass = chance(0.88);
        await q.query(`INSERT INTO work_records (asset_id, kind, outcome, condition, notes, performed_by, performed_at, next_due) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [a.id, a.plan.kind === "maintenance" ? "maintenance" : "inspection", pass ? "pass" : "fail", pass ? "operational" : "restricted", pass ? null : ex(["Seal leaking, replaced", "Reading outside tolerance, recalibrated", "Belt worn, replaced"]), assignee, ago(when), iso(next)]); }
    }
    out.plans = plans; out.workOrders = wos;

    let parts = 0;
    for (const site of OPS_SITES) for (const [nm, unit, loc] of PARTS.filter(() => chance(0.6))) {
      const reorder = int(2, 10); const qty = weighted<number>([[int(reorder + 2, reorder + 30), 7], [int(0, reorder), 3]]); const cust = who(SITE[site][0][0]);
      const sp = (await q.query<any>(`INSERT INTO spare_parts (sku, name, org_unit_id, quantity, unit, reorder_level, location, created_by, low_since) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [`SP-${int(10000, 99999)}`, nm, unitId.get(site), qty, unit, reorder, loc, cust, qty <= reorder ? ago(int(1, 20)) : null])).rows[0]; parts++;
      await q.query(`INSERT INTO spare_movements (part_id, kind, quantity, balance, reason, created_by, created_at) VALUES ($1,'receive',$2,$2,'Opening stock',$3,$4)`, [sp.id, qty, cust, ago(60)]);
    }
    out.spareParts = parts;

    const movable = made.filter((m) => m.lifecycle === "active" && ["equipment", "device"].includes(m.cat));
    const dest: Record<string, string> = { "OTA-NP": "OTA-PK", "OTA-PK": "OTA-SF", "OTA-SF": "OTA-NP", "KAD-NP": "KAD-WH", "KAD-WH": "KAD-NP", "LOS-DC": "LOS-WH", "LOS-WH": "LOS-DC", "KTN-LOS": "LOS-WH", "RIV-DC": "LOS-DC", "TEM-NP": "ACC-DC", "ACC-DC": "TEM-NP", "LOS-HQ": "LOS-DC", "SG-HQ": "SG-HQ" };
    const used = new Set<string>(); let t = 0;
    for (const m of movable) { if (t >= 12 || used.has(m.id) || dest[m.site] === m.site || CC[dest[m.site]] !== CC[m.site]) continue; used.add(m.id);
      const state = ["requested", "requested", "requested", "approved", "approved", "rejected", "requested", "requested", "rejected", "requested", "requested", "approved"][t];
      await q.query(`INSERT INTO transfers (asset_id, from_unit_id, to_unit_id, to_custodian_id, to_location, reason, state, requested_by, approved_by, decision_comment, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [m.id, m.unit, unitId.get(dest[m.site]), who(SITE[dest[m.site]][0][0]), "Receiving bay", ex(["Line expansion", "Replace failed unit", "Rebalancing between sites", "Seasonal demand"]), state, m.custodian ?? who(SITE[m.site][1]), state === "requested" ? null : who("approver"), state === "rejected" ? "Needed on site for the production run." : null, ago(int(1, 12))]); t++; }
    for (const m of made.filter((x) => x.lifecycle === "active" && ["high", "critical"].includes(x.risk)).slice(0, 6)) await q.query(`INSERT INTO approval_requests (asset_id, kind, reason, requested_by) VALUES ($1,$2,$3,$4)`, [m.id, chance(0.5) ? "suspend" : "retire", ex(["Failed verification, awaiting repair", "End of service life", "Replaced by new unit", "Under investigation"]), m.custodian ?? who("ops.ogun")]);
    for (const m of made.filter((x) => x.lifecycle === "active" && ["critical", "high"].includes(x.risk)).slice(10, 22)) await q.query(`INSERT INTO compliance_exceptions (asset_id, severity, rationale, action_plan, owner_id, due_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [m.id, m.risk, ex(["Certificate renewal delayed by the authority", "Calibration lab backlog", "Spare part on order"]), "Renew evidence and re-verify", who("quality"), iso(int(7, 45)), who("quality")]);
    await q.query(`UPDATE assets SET updated_at = created_at + (random() * interval '40 days') WHERE updated_at = created_at`);
    for (const m of made) await recomputeCompliance(q, m.id);
    await runFullScan(q, iso(0));
    await seedLicenceRequests(q, client.id, "NGN", who("approver"));
    await seedFinancials(q, client.id);
    await q.query(`UPDATE alerts SET state='acknowledged', acknowledged_at=now() - (random() * interval '5 days') WHERE state='new' AND random() < 0.2`);
    out.alerts = Number((await q.query<any>(`SELECT count(*) AS n FROM alerts`)).rows[0].n); out.auditEvents = audits;
    await q.query(`INSERT INTO app_settings (key, value) VALUES ('demo_data_tolaram', $1::jsonb)`, [JSON.stringify({ loadedAt: new Date().toISOString(), assets: made.length })]);
  });
  return out;
}
