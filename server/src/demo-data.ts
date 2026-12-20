import bcrypt from "bcryptjs";
import type { Db, Queryable } from "./db.js";
import { DEMO_PASSWORD } from "./seed.js";
import { ensurePlatform } from "./clients.js";
import { writeSetting } from "./settings.js";
import { PACKS } from "./industry.js";
import { recomputeCompliance } from "./compliance.js";
import { runFullScan } from "./scan.js";
import { seedLicenceRequests } from "./demo-licences.js";
import { seedFinancials } from "./demo-finance.js";

/**
 * Demo data for presentations, training and testing. Fictional people, assets and records for Heirs Energies
 * (oil and gas) and its consumer-goods business (FMCG). Deterministic: the same data every time. Safe to run twice (it skips itself).
 */
const day = 86400000;
const iso = (offset: number) => new Date(Date.now() + offset * day).toISOString().slice(0, 10);
function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const R = rng(20261208);
const int = (a: number, b: number) => a + Math.floor(R() * (b - a + 1));
const pick = <T,>(xs: T[]): T => xs[Math.floor(R() * xs.length)];
const chance = (p: number) => R() < p;
const weighted = <T,>(xs: [T, number][]): T => { let r = R() * xs.reduce((s, x) => s + x[1], 0); for (const [v, w] of xs) { if ((r -= w) < 0) return v; } return xs[0][0]; };

// ---- organisation: Heirs Energies, Nigeria only --------------------------------------------------
// [code, type, name, parent code]; the client's root unit (code HE) and Nigeria (code NG) are created first.
const UNITS: [string, string, string, string][] = [
  ["LOS", "state", "Lagos State", "NG"], ["HQ-VI", "facility", "Corporate Headquarters, Victoria Island", "LOS"],
  ["RIV", "state", "Rivers State", "NG"], ["PHC-BASE", "facility", "Port Harcourt Operational Base", "RIV"],
  ["OML17", "business_unit", "OML 17", "RIV"],
  ["OML17-AG1", "site", "Agbada 1 Flow Station", "OML17"], ["OML17-AG2", "site", "Agbada 2 Flow Station", "OML17"], ["OML17-OBN", "site", "Obigbo North Flow Station", "OML17"],
  ["OML17-UME", "site", "Umuechem Flow Station", "OML17"], ["OML17-NKL", "site", "Nkali Flow Station", "OML17"], ["OML17-FS6", "site", "Sixth OML 17 Flow Station", "OML17"],
];
// [local part, name, role, scope code]
const PEOPLE: [string, string, string, string][] = [
  ["ng.admin", "Chidi Nigeria-Admin", "country_admin", "NG"], ["ops.head", "Funke Ops-Head", "dept_admin", "OML17"], ["ibrahim.bello", "Ibrahim Bello", "dept_admin", "RIV"], ["tolu.adeyemi", "Tolu Adeyemi", "dept_admin", "LOS"],
  ["hse", "Ife HSE-Officer", "compliance", "NG"], ["approver", "Bola Approver", "approver", "NG"], ["auditor", "Sade Auditor", "auditor", "HE"],
  ["custodian", "Tunde Custodian", "custodian", "HQ-VI"], ["ph.custodian", "Ngozi PH-Custodian", "custodian", "PHC-BASE"],
  ["segun.balogun", "Segun Balogun", "custodian", "OML17-AG1"], ["peter.amadi", "Peter Amadi", "custodian", "OML17-AG2"], ["kelechi.eze", "Kelechi Eze", "custodian", "OML17-OBN"],
  ["efe.okotie", "Efe Okotie", "custodian", "OML17-UME"], ["chinwe.obi", "Chinwe Obi", "custodian", "OML17-NKL"], ["funmi.ajayi", "Funmi Ajayi", "custodian", "OML17-FS6"],
  ["yusuf.danjuma", "Yusuf Danjuma", "compliance", "OML17"], ["adaeze.nwosu", "Adaeze Nwosu", "approver", "OML17"],
];
// site code -> [custodian local parts, owner local part]
const SITE: Record<string, [string[], string]> = {
  "HQ-VI": [["custodian"], "tolu.adeyemi"], "PHC-BASE": [["ph.custodian"], "ibrahim.bello"],
  "OML17-AG1": [["segun.balogun"], "ops.head"], "OML17-AG2": [["peter.amadi"], "ops.head"], "OML17-OBN": [["kelechi.eze"], "ops.head"],
  "OML17-UME": [["efe.okotie"], "ops.head"], "OML17-NKL": [["chinwe.obi"], "ops.head"], "OML17-FS6": [["funmi.ajayi"], "ops.head"],
};
const STATIONS = ["OML17-AG1", "OML17-AG2", "OML17-OBN", "OML17-UME", "OML17-NKL", "OML17-FS6"];
const BASE = ["PHC-BASE"]; const OFFICE = ["HQ-VI"];
const ALL_SITES = [...STATIONS, ...BASE, ...OFFICE];

// ---- asset templates ----------------------------------------------------------------------------
interface Gen { cat: string; count: number; sites: string[]; make: (n: number, site: string) => { name: string; attrs: any; risk: string; location: string; plan?: { title: string; kind: string; days: number } } }
const tagNo = (p: string, n: number) => `${p}-${String(100 + n)}`;
const area = ["Process area A", "Process area B", "Pump house", "Compressor shed", "Tank farm", "Jetty", "Utilities block", "Control room", "Workshop", "Warehouse"];
const ex = <T,>(s: T[]): T => pick(s);
const GENS: Gen[] = [
  { cat: "og_pressure", count: 40, sites: STATIONS, make: (n) => { const t = ex(["Production separator", "Test separator", "Surge vessel", "Scrubber", "Knock-out drum", "Fuel gas filter", "Relief valve"]); const psv = t === "Relief valve";
    return { name: `${t} ${tagNo(psv ? "PSV" : "V", n)}`, risk: weighted([["high", 5], ["critical", 3], ["medium", 2]]), location: ex(area), plan: { title: psv ? "Relief valve bench test" : "Statutory pressure inspection", kind: "inspection", days: psv ? 365 : 730 },
      attrs: { tagNumber: tagNo(psv ? "PSV" : "V", n), serialNumber: `SN${int(10000, 99999)}`, designPressureBar: int(10, 120), designTempC: int(60, 250), psvSetBar: int(8, 110), inspectionBody: ex(["Bureau Veritas", "Lloyd's Register", "DNV", "SGS"]), lastInspection: iso(-int(30, 600)) } }; } },
  { cat: "og_exequip", count: 45, sites: STATIONS, make: (n) => { const t = ex(["Flameproof motor", "Ex junction box", "Ex light fitting", "Ex pump motor", "Ex transmitter", "Ex heater"]);
    return { name: `${t} ${tagNo("EX", n)}`, risk: weighted([["high", 4], ["medium", 4], ["critical", 1]]), location: ex(area), plan: { title: "Ex detailed inspection", kind: "inspection", days: 365 },
      attrs: { tagNumber: tagNo("EX", n), serialNumber: `EX${int(10000, 99999)}`, exMethod: ex(["Ex d", "Ex e", "Ex i", "Ex p", "Ex n"]), zone: ex(["Zone 1", "Zone 1", "Zone 2", "Zone 2", "Zone 0"]), gasGroup: ex(["IIA", "IIB", "IIC"]), tempClass: ex(["T3", "T4", "T4", "T5"]), exCertNo: `IECEx ${ex(["BAS", "SIR", "DEK"])} ${int(10, 24)}.${int(1000, 9999)}X` } }; } },
  { cat: "og_safetycrit", count: 40, sites: STATIONS, make: (n) => { const t = ex([["Fire and gas detector panel", "Fire and gas detection"], ["ESD valve", "Emergency shutdown"], ["Deluge valve", "Deluge / firewater"], ["Firewater pump", "Deluge / firewater"], ["Blowdown valve", "Blowdown"], ["Pressure safety valve", "Pressure relief"]]);
    const months = ex([3, 6, 6, 12]); return { name: `${t[0]} ${tagNo("SCE", n)}`, risk: weighted([["critical", 6], ["high", 4]]), location: ex(area), plan: { title: "Proof test", kind: "inspection", days: months * 30 },
      attrs: { tagNumber: tagNo("SCE", n), sceType: t[1], performanceStd: `PS-${int(1, 24)}`, sil: ex(["SIL 1", "SIL 2", "SIL 2", "SIL 3", "None"]), proofTestMonths: months, lastProofTest: iso(-int(10, 300)) } }; } },
  { cat: "og_lifting", count: 30, sites: [...STATIONS, ...BASE], make: (n, site) => { const t = ex(["Overhead crane", "Chain hoist", "Wire rope sling set", "Forklift", "Mobile crane", "Shackle set"]);
    return { name: `${t} ${tagNo("LFT", n)}`, risk: weighted([["high", 4], ["medium", 5]]), location: site === "PHC-TRM" ? "Quayside" : ex(["Workshop", "Warehouse", "Jetty", "Yard"]), plan: { title: "Thorough examination", kind: "inspection", days: 180 },
      attrs: { tagNumber: tagNo("LFT", n), liftType: t.startsWith("Overhead") || t.startsWith("Mobile") ? "Crane" : t.startsWith("Chain") ? "Hoist" : t.startsWith("Wire") ? "Sling" : t.startsWith("Fork") ? "Forklift" : "Shackle", swlTonnes: ex([1, 2, 5, 10, 20, 50]), lastExam: iso(-int(10, 170)) } }; } },
  { cat: "og_instrument", count: 50, sites: STATIONS, make: (n) => { const t = ex([["Pressure transmitter", "Pressure"], ["Temperature transmitter", "Temperature"], ["Flow meter", "Flow"], ["Level transmitter", "Level"], ["Fixed gas detector", "Gas detector"], ["Pressure gauge", "Pressure"]]);
    return { name: `${t[0]} ${tagNo(t[1] === "Gas detector" ? "GD" : "IT", n)}`, risk: weighted([["medium", 6], ["high", 3], ["low", 1]]), location: ex(area), plan: { title: "Calibration", kind: "calibration", days: ex([180, 365]) },
      attrs: { tagNumber: tagNo(t[1] === "Gas detector" ? "GD" : "IT", n), instType: t[1], rangeMin: 0, rangeMax: ex([10, 25, 100, 250, 600]), calMonths: ex([6, 12]) } }; } },





  { cat: "licence", count: 14, sites: [...STATIONS, ...BASE, ...OFFICE], make: (n, site) => { const og = true; const t = og ? ex([["Hazardous materials storage permit", "NMDPRA"], ["Operating licence", "NMDPRA"], ["Environmental compliance certificate", "NESREA"], ["Fire safety certificate", "State Fire Service"], ["Radio licence", "NCC"]]) : ex([["Manufacturing licence", "NAFDAC"], ["Factory registration", "SON"], ["Fire safety certificate", "State Fire Service"], ["Environmental permit", "NESREA"]]);
    return { name: `${t[0]} ${n}`, risk: weighted([["high", 5], ["critical", 3], ["medium", 2]]), location: "Site office", attrs: { licenceNumber: `LIC-${site}-${int(1000, 9999)}`, issuingAuthority: t[1], licenceType: t[0].split(" ")[0] } }; } },
  { cat: "device", count: 20, sites: ALL_SITES, make: (n) => { const t = ex(["Ruggedised tablet", "Laptop", "Handheld scanner", "Radio handset", "Gas detector handheld", "Thermal camera"]);
    return { name: `${t} ${n}`, risk: weighted([["low", 6], ["medium", 3], ["high", 1]]), location: ex(["Field kit", "Control room", "Workshop"]), attrs: { serialNumber: `D${int(100000, 999999)}`, model: ex(["Zebra ET40", "Dell Latitude", "Honeywell BW", "Motorola MTP", "FLIR E8"]) } }; } },
  { cat: "equipment", count: 20, sites: ALL_SITES, make: (n) => { const t = ex(["Generator", "Fire pump", "Air compressor", "Forklift", "Welding set", "Water tanker", "Emergency eyewash station"]);
    return { name: `${t} ${n}`, risk: weighted([["medium", 5], ["high", 3], ["low", 2]]), location: ex(area), plan: { title: "Service", kind: "maintenance", days: ex([90, 180]) }, attrs: { serialNumber: `E${int(100000, 999999)}`, model: ex(["Caterpillar", "Grundfos", "Atlas Copco", "Toyota", "Lincoln"]), calibrationDue: iso(int(-20, 200)) } }; } },
];

const TAGS_HZ: [string, string][] = [["Class 3 flammable", "Flammables store"], ["Class 8 corrosive acid", "Chemical store"], ["Class 8 corrosive base", "Chemical store"], ["Class 5.1 oxidiser", "Chemical store"], ["Class 9 miscellaneous", "Dry chemical store"]];
const CHEMS_OG: [string, string, number][] = [["Methanol", "Class 3 flammable", 200], ["Corrosion inhibitor", "Class 8 corrosive acid", 150], ["MEG (glycol)", "Class 9 miscellaneous", 300], ["Diesel additive", "Class 3 flammable", 200], ["Demulsifier", "Class 3 flammable", 150], ["Biocide", "Class 8 corrosive base", 100], ["Scale inhibitor", "Class 9 miscellaneous", 200]];
const CHEMS_FM: [string, string, number][] = [["Caustic soda (CIP)", "Class 8 corrosive base", 400], ["Peracetic acid", "Class 8 corrosive acid", 200], ["Sodium hypochlorite", "Class 5.1 oxidiser", 200], ["Food-grade lubricant", "Class 9 miscellaneous", 50]];

export interface DemoResult { loaded: boolean; reason?: string; people?: number; assets?: number; plans?: number; workOrders?: number; evidence?: number; chemicals?: number; spareParts?: number; alerts?: number; auditEvents?: number }

export const HEIRS = { name: "Heirs Energies", slug: "heirs-energies", themeColor: "#FE0000",
  logoUrl: "/brand/heirs-logo.png", faviconUrl: "/brand/heirs-favicon.jpg",
  headquarters: "Plot 107B Ajose Adeogun Street, Victoria Island, Lagos", operationalBase: "Port Harcourt, Rivers State (supporting the OML 17 Integrated Operations Management Centre and field logistics)" };

/** The one populated client: Heirs Energies (Oil and gas), Nigeria only. Every other client the System Admin creates starts empty. */
export async function loadDemoData(db: Db): Promise<DemoResult> {
  if ((await db.query<any>(`SELECT 1 FROM app_settings WHERE key='demo_data'`)).rows.length) return { loaded: false, reason: "Demo data is already loaded." };
  await ensurePlatform(db);
  if ((await db.query<any>(`SELECT 1 FROM clients LIMIT 1`)).rows.length) return { loaded: false, reason: "This system already has clients, so sample data was not added." };
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const out: DemoResult = { loaded: true };
  await db.tx(async (q) => {
    const unitId = new Map<string, string>();
    const mk = async (code: string, type: string, name: string, parent: string | null, clientId: string | null, country: string | null) => {
      const r = (await q.query<any>(`INSERT INTO org_units (type,name,code,parent_id,country_id,client_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [type, name, code, parent ? unitId.get(parent) : null, country ? unitId.get(country) : null, clientId])).rows[0];
      unitId.set(code, r.id); return r.id as string;
    };
    const root = await mk("HE", "global", HEIRS.name, null, null, null);
    const client = (await q.query<any>(`INSERT INTO clients (name,slug,sector,root_unit_id) VALUES ($1,$2,'oil_gas',$3) RETURNING id`, [HEIRS.name, HEIRS.slug, root])).rows[0];
    await q.query(`UPDATE org_units SET client_id=$2 WHERE id=$1`, [root, client.id]);
    const ng = await mk("NG", "country", "Nigeria", "HE", client.id, null); await q.query(`UPDATE org_units SET country_id=id WHERE id=$1`, [ng]); unitId.set("NG", ng);
    await q.query(`INSERT INTO country_settings (country_id,date_format,currency,language) VALUES ($1,'DD MMM YYYY','NGN','en')`, [ng]);
    for (const [code, type, name, parent] of UNITS) await mk(code, type, name, parent, client.id, "NG");
    await writeSetting(q, "assistant", client.id, { enabled: true });
    await writeSetting(q, "branding", client.id, { appName: "CATS", logoFileId: null, faviconFileId: null, logoUrl: HEIRS.logoUrl, faviconUrl: HEIRS.faviconUrl, themeColor: HEIRS.themeColor });
    await writeSetting(q, "company_profile", client.id, { headquarters: HEIRS.headquarters, operationalBase: HEIRS.operationalBase });
    const ctry = (_: string) => unitId.get("NG")!;
    const countryFor = (_site: string) => unitId.get("NG")!;

    const cats = new Map<string, any>((await q.query<any>(`SELECT * FROM categories`)).rows.map((c) => [c.id, c]));

    // people
    const userId = new Map<string, string>();
    const adm = (await q.query<any>(`INSERT INTO users (email,name,password_hash) VALUES ('admin@heirs.example','Ada Global-Admin',$1) RETURNING id`, [hash])).rows[0];
    await q.query(`INSERT INTO role_assignments (user_id, role, scope_unit_id) VALUES ($1,'global_admin',$2)`, [adm.id, root]); userId.set("admin", adm.id);
    for (const [local, name, role, scope] of PEOPLE) {
      const r = (await q.query<any>(`INSERT INTO users (email,name,password_hash) VALUES ($1,$2,$3) RETURNING id`, [`${local}@heirs.example`, name, hash])).rows[0];
      await q.query(`INSERT INTO role_assignments (user_id, role, scope_unit_id) VALUES ($1,$2,$3)`, [r.id, role, unitId.get(scope)]); userId.set(local, r.id);
    }
    const adminRow = { id: adm.id, email: "admin@heirs.example" };
    out.people = PEOPLE.length;
    const who = (l: string) => userId.get(l) ?? adminRow.id;
    const emailOf = (id: string) => (id === adminRow.id ? adminRow.email : [...userId.entries()].find(([, v]) => v === id)?.[0] + "@heirs.example");

    let audits = 0;
    const log = async (at: string, actor: string, type: string, objectId: string, unit: string | null, action: string, after: any) => {
      await q.query(`INSERT INTO audit_events (at, actor_id, actor_email, source, object_type, object_id, unit_id, action, after) VALUES ($1,$2,$3,'web',$4,$5,$6,$7,$8::jsonb)`, [at, actor, emailOf(actor), type, objectId, unit, action, JSON.stringify(after)]); audits++;
    };
    const ago = (d: number, h = 9) => new Date(Date.now() - d * day + (h - 12) * 3600_000).toISOString();

    // assets
    const made: { id: string; cat: string; site: string; lifecycle: string; custodian: string | null; risk: string; plan?: any; name: string; unit: string }[] = [];
    const evidenceStats = { n: 0 };
    for (const g of GENS) {
      const cat = cats.get(g.cat); if (!cat) continue;
      for (let i = 1; i <= g.count; i++) {
        const site = g.sites[(i - 1) % g.sites.length]; const spec = g.make(i, site);
        const lifecycle = weighted<string>([["active", 82], ["pending_review", 4], ["draft", 4], ["suspended", 3], ["retired", 4], ["approved", 3]]);
        let expiry: string | null = null;
        if (cat.requires_expiry) { const b = R(); expiry = iso(b < 0.08 ? -int(1, 70) : b < 0.25 ? int(0, 30) : b < 0.45 ? int(31, 90) : int(91, 540)); }
        const [custs, ownerL] = SITE[site]; const custodianL = chance(0.05) ? null : pick(custs);
        const createdDays = int(30, 260); const cc = "NG";
        const seq = (await q.query<any>(`SELECT nextval('asset_seq') AS n`)).rows[0].n;
        const pre = ({ licence: "LIC", device: "DEV", equipment: "EQP" } as Record<string, string>)[g.cat] ?? g.cat.replace(/[^a-z]/g, "").slice(0, 3).toUpperCase().padEnd(3, "X");
        const owner = who(ownerL); const cust = custodianL ? who(custodianL) : null;
        const cond = weighted<string>([["operational", 86], ["restricted", 5], ["under_maintenance", 5], ["out_of_service", 2], ["damaged", 2]]);
        const a = (await q.query<any>(`INSERT INTO assets (asset_no, category, name, org_unit_id, country_id, owner_id, custodian_id, location, risk, condition, expiry_date, attrs, lifecycle, submitted_by, created_by, created_at, updated_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$16) RETURNING id`,
          [`${cc}-${pre}-${String(seq).padStart(6, "0")}`, g.cat, spec.name, unitId.get(site), countryFor(site), owner, cust, spec.location, spec.risk, cond, expiry, JSON.stringify(spec.attrs), lifecycle, lifecycle === "pending_review" ? (cust ?? owner) : null, owner, ago(createdDays)])).rows[0];
        await q.query(`INSERT INTO custody_records (asset_id, owner_id, custodian_id, location, org_unit_id, reason, effective_from) VALUES ($1,$2,$3,$4,$5,'Initial registration',$6)`, [a.id, owner, cust, spec.location, unitId.get(site), ago(createdDays)]);
        const obIds: { id: string; ob: any }[] = [];
        for (const ob of cat.obligations as any[]) obIds.push({ id: (await q.query<any>(`INSERT INTO obligations (asset_id,name,mandatory,drives_expiry,grace_days,created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [a.id, ob.name, ob.mandatory !== false, !!ob.drivesExpiry, ob.graceDays ?? 14, chance(0.85) || lifecycle === "draft" || lifecycle === "retired" ? ago(int(2, 11)) : ago(createdDays)])).rows[0].id, ob });
        await log(ago(createdDays), owner, "asset", a.id, unitId.get(site)!, "asset.created", { name: spec.name, category: g.cat, risk: spec.risk });
        if (["active", "suspended", "approved", "retired", "pending_review"].includes(lifecycle)) await log(ago(Math.max(1, createdDays - int(1, 8))), who("approver"), "asset", a.id, unitId.get(site)!, lifecycle === "pending_review" ? "asset.submitted" : "asset.approved", {});
        if (lifecycle !== "draft") for (const { id: obId, ob } of obIds) {
          const roll = R(); if (roll > 0.95) continue;
          const state = roll < 0.86 ? "verified" : roll < 0.93 ? "pending_verification" : "rejected";
          const issue = iso(-int(10, Math.min(createdDays, 300))); const evExp = ob.drivesExpiry && expiry ? expiry : chance(0.4) ? iso(int(10, 400)) : null;
          await q.query(`INSERT INTO evidence (asset_id,obligation_id,type,reference,issue_date,expiry_date,file_name,verification_state,verified_by,verified_at,reject_reason,created_by,created_at)
            VALUES ($1,$2,'document',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [a.id, obId, `REF-${int(10000, 99999)}`, issue, evExp, `${ob.name.replace(/[^A-Za-z0-9]+/g, "-").slice(0, 40)}.pdf`, state, state === "verified" ? who("hse") : null, state === "verified" ? ago(int(1, 60)) : null, state === "rejected" ? ex(["Certificate unreadable", "Wrong asset serial number", "Certificate expired at upload", "Signature missing"]) : null, cust ?? owner, ago(int(2, 120))]);
          evidenceStats.n++;
          if (state === "verified") await log(ago(int(1, 60)), who("hse"), "evidence", a.id, unitId.get(site)!, "evidence.verified", { obligation: ob.name });
        }
        made.push({ id: a.id, cat: g.cat, site, lifecycle, custodian: cust, risk: spec.risk, plan: spec.plan, name: spec.name, unit: unitId.get(site)! });
      }
    }
    out.assets = made.length; out.evidence = evidenceStats.n;

    // chemicals (stock, movements, a deliberate storage conflict at Apapa Terminal)
    const chemAssets: { id: string; name: string; site: string }[] = [];
    const addChem = async (site: string, base: string, hz: string, reorder: number, location: string, mode: "normal" | "low" | "empty" | "expiring") => {
      const unit = unitId.get(site)!; const [custs, ownerL] = SITE[site]; const cust = who(custs[0]); const owner = who(ownerL);
      const qty = mode === "normal" ? int(4, 12) * 100 : mode === "low" ? int(30, 90) : mode === "empty" ? 0 : int(2, 6) * 100;
      const exp = mode === "expiring" ? iso(int(5, 40)) : iso(int(60, 500)); const seq = (await q.query<any>(`SELECT nextval('asset_seq') AS n`)).rows[0].n;
      const attrs = { batchNumber: `${base.slice(0, 4).toUpperCase().replace(/[^A-Z]/g, "X")}-${int(1000, 9999)}`, quantity: qty, unit: "L", hazardClass: hz, storageRequirement: "Cool, ventilated, bunded", reorderLevel: reorder };
      const cc = "NG";
      const a = (await q.query<any>(`INSERT INTO assets (asset_no, category, name, org_unit_id, country_id, owner_id, custodian_id, location, risk, condition, expiry_date, attrs, lifecycle, created_by, created_at, updated_at)
        VALUES ($1,'chemical',$2,$3,$4,$5,$6,$7,$8,'operational',$9,$10::jsonb,'active',$5,$11,$11) RETURNING id`, [`${cc}-CHM-${String(seq).padStart(6, "0")}`, base, unit, countryFor(site), owner, cust, `${location}`, hz.includes("flammable") || hz.includes("acid") ? "high" : "medium", exp, JSON.stringify(attrs), ago(int(60, 200))])).rows[0];
      await q.query(`INSERT INTO custody_records (asset_id, owner_id, custodian_id, location, org_unit_id, reason) VALUES ($1,$2,$3,$4,$5,'Initial registration')`, [a.id, owner, cust, location, unit]);
      const obs: string[] = []; for (const ob of cats.get("chemical").obligations as any[]) obs.push((await q.query<any>(`INSERT INTO obligations (asset_id,name,mandatory,drives_expiry,grace_days,created_at) VALUES ($1,$2,true,false,14,$3) RETURNING id`, [a.id, ob.name, ago(100)])).rows[0].id);
      for (const o of obs) if (chance(0.85)) { await q.query(`INSERT INTO evidence (asset_id,obligation_id,type,reference,file_name,verification_state,verified_by,verified_at,created_by) VALUES ($1,$2,'document',$3,'evidence.pdf','verified',$4,now(),$5)`, [a.id, o, `SDS-${int(1000, 9999)}`, who("hse"), cust]); evidenceStats.n++; }
      const received = qty + int(2, 8) * 100; await q.query(`INSERT INTO chemical_transactions (asset_id,type,quantity,unit,reason,user_id,at) VALUES ($1,'receipt',$2,'L','Delivery from supplier',$3,$4)`, [a.id, received, cust, ago(int(40, 90))]);
      let left = received - qty; while (left > 0) { const u = Math.min(left, int(20, 120)); left -= u; await q.query(`INSERT INTO chemical_transactions (asset_id,type,quantity,unit,reason,user_id,at) VALUES ($1,'usage',$2,'L',$3,$4,$5)`, [a.id, -u, ex(["Dosing - production", "Pipeline treatment", "Tank cleaning", "CIP cycle"]), cust, ago(int(1, 39))]); }
      chemAssets.push({ id: a.id, name: base, site }); made.push({ id: a.id, cat: "chemical", site, lifecycle: "active", custodian: cust, risk: "high", name: base, unit });
    };
    await addChem("OML17-AG1", "Methanol 200L drums", "Class 3 flammable", 200, "Bay 2 / Chemical store", "normal");
    await addChem("OML17-AG1", "Corrosion inhibitor CI-90", "Class 8 corrosive acid", 150, "Bay 2 / Chemical store", "low"); // storage conflict with the methanol
    for (const site of [...STATIONS.slice(1), "PHC-BASE"]) for (const [name, hz, rl] of [pick(CHEMS_OG), pick(CHEMS_OG)]) await addChem(site, name, hz, rl, `${ex(["Bay 1", "Bay 4", "Tank farm C"])} / ${hz.includes("flammable") ? "Flammables store" : "Chemical store"}`, weighted<"normal" | "low" | "empty" | "expiring">([["normal", 5], ["low", 2], ["expiring", 2], ["empty", 1]]));
    out.chemicals = chemAssets.length;
    for (const c of chemAssets.slice(0, 2)) await q.query(`INSERT INTO disposals (asset_id, quantity, unit, method, contractor, reason, requested_by) VALUES ($1,40,'L','Licensed incineration','EnviroServe Ltd','Past shelf life',$2)`, [c.id, who("custodian")]);

    // maintenance plans, work orders and work records
    let plans = 0, wos = 0;
    for (const a of made) {
      if (!a.plan || !["active"].includes(a.lifecycle) || !chance(0.55)) continue;
      const assignee = a.custodian ?? who(SITE[a.site][0][0]); const next = chance(0.14) ? int(-14, -1) : int(2, a.plan.days > 120 ? 75 : 40);
      const p = (await q.query<any>(`INSERT INTO maintenance_plans (asset_id,title,kind,interval_days,next_due,assignee_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [a.id, a.plan.title, a.plan.kind, a.plan.days, iso(next), assignee, who(SITE[a.site][1])])).rows[0]; plans++;
      if (next <= 10 && chance(0.8)) { await q.query(`INSERT INTO work_orders (asset_id,plan_id,title,kind,priority,status,assignee_id,due_date,created_by,started_at,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [a.id, p.id, `${a.plan.title}: ${a.name}`, a.plan.kind, a.risk === "critical" ? "critical" : a.risk === "high" ? "high" : "medium", chance(0.3) ? "in_progress" : "open", assignee, iso(next), who("ops.head"), null, ago(int(1, 14))]); wos++; }
      const hist = int(1, 3);
      for (let h = 1; h <= hist; h++) { const when = a.plan.days * h + int(-5, 5); const pass = chance(0.88);
        await q.query(`INSERT INTO work_records (asset_id, kind, outcome, condition, notes, performed_by, performed_at, next_due) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [a.id, a.plan.kind === "maintenance" ? "maintenance" : "inspection", pass ? "pass" : "fail", pass ? "operational" : "restricted", pass ? null : ex(["Seal leaking, replaced", "Reading outside tolerance, recalibrated", "Corrosion on support, repaired"]), assignee, ago(when), iso(next)]);
        await q.query(`INSERT INTO work_orders (asset_id,title,kind,priority,status,assignee_id,due_date,created_by,started_at,completed_at,completed_by,outcome,created_at) VALUES ($1,$2,$3,'medium','completed',$4,$5,$6,$7,$7,$4,$8,$9)`, [a.id, `${a.plan.title}: ${a.name}`, a.plan.kind, assignee, iso(-when), who("ops.head"), ago(when), pass ? "pass" : "fail", ago(when + 5)]); wos++; }
    }
    out.plans = plans; out.workOrders = wos;

    // spare parts
    const PARTS: [string, string, string, string][] = [["Mechanical seal 40mm", "each", "Pump house", "pump"], ["Bearing 6310", "each", "Workshop", "motor"], ["Gasket set DN100", "set", "Workshop", "vessel"], ["Relief valve spring kit", "kit", "Workshop", "psv"], ["Gas sensor head", "each", "Control room", "gas"], ["Fuse 10A", "each", "Electrical store", "elec"], ["Hydraulic hose 1m", "each", "Workshop", "lift"], ["Conveyor belt 5m", "each", "Line stores", "line"], ["Filler nozzle", "each", "Line stores", "line"], ["Label roll 5000", "roll", "Packing hall", "line"], ["Metal detector probe", "each", "QA store", "ccp"], ["Temperature probe PT100", "each", "QA store", "cold"]];
    let parts = 0;
    for (const site of [...STATIONS, ...BASE]) for (const [nm, unit, loc] of PARTS.filter(() => chance(0.45))) {
      const reorder = int(2, 10); const qty = weighted<number>([[int(reorder + 2, reorder + 30), 7], [int(0, reorder), 3]]); const cust = who(SITE[site][0][0]);
      const sp = (await q.query<any>(`INSERT INTO spare_parts (sku, name, org_unit_id, quantity, unit, reorder_level, location, created_by, low_since) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [`SP-${int(10000, 99999)}`, nm, unitId.get(site), qty, unit, reorder, loc, cust, qty <= reorder ? ago(int(1, 20)) : null])).rows[0]; parts++;
      await q.query(`INSERT INTO spare_movements (part_id, kind, quantity, balance, reason, created_by, created_at) VALUES ($1,'receive',$2,$2,'Opening stock',$3,$4)`, [sp.id, qty, cust, ago(60)]);
      const link = made.find((m) => m.site === site && m.cat !== "chemical" && m.cat !== "licence"); if (link) await q.query(`INSERT INTO asset_spares (asset_id, part_id, qty_per) VALUES ($1,$2,1) ON CONFLICT DO NOTHING`, [link.id, sp.id]);
    }
    out.spareParts = parts;

    // transfers, approvals and exceptions
    const movable = made.filter((m) => m.lifecycle === "active" && ["equipment", "device", "og_lifting"].includes(m.cat));
    const dest: Record<string, string> = { "OML17-AG1": "OML17-AG2", "OML17-AG2": "OML17-OBN", "OML17-OBN": "OML17-UME", "OML17-UME": "OML17-NKL", "OML17-NKL": "OML17-FS6", "OML17-FS6": "OML17-AG1", "PHC-BASE": "OML17-AG1", "HQ-VI": "PHC-BASE" };
    const used = new Set<string>(); let tcount = 0;
    for (const m of movable) { if (tcount >= 10 || used.has(m.id) || dest[m.site] === m.site) continue; used.add(m.id);
      const state = ["requested", "requested", "requested", "requested", "approved", "approved", "rejected", "requested", "rejected", "requested"][tcount];
      await q.query(`INSERT INTO transfers (asset_id, from_unit_id, to_unit_id, to_custodian_id, to_location, reason, state, requested_by, approved_by, decision_comment, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [m.id, m.unit, unitId.get(dest[m.site]), who(SITE[dest[m.site]][0][0]), "Receiving bay", ex(["Project requirement", "Replace failed unit", "Rebalancing between sites", "Shutdown support"]), state, m.custodian ?? who(SITE[m.site][1]), state === "requested" ? null : who("approver"), state === "rejected" ? "Needed on site for the shutdown." : null, ago(int(1, 12))]); tcount++; }
    for (const m of made.filter((x) => x.lifecycle === "active" && ["high", "critical"].includes(x.risk)).slice(0, 4)) await q.query(`INSERT INTO approval_requests (asset_id, kind, reason, requested_by) VALUES ($1,$2,$3,$4)`, [m.id, chance(0.5) ? "suspend" : "retire", ex(["Failed inspection, awaiting repair", "End of service life", "Replaced by new unit", "Suspected fault under investigation"]), m.custodian ?? who("ops.head")]);
    for (const m of made.filter((x) => x.lifecycle === "active" && ["critical", "high"].includes(x.risk)).slice(10, 18)) await q.query(`INSERT INTO compliance_exceptions (asset_id, severity, rationale, action_plan, owner_id, due_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [m.id, m.risk, ex(["Certificate renewal delayed by the inspection body", "Calibration lab backlog", "Spare part on order"]), "Renew evidence and re-verify", who("hse"), iso(int(7, 45)), who("hse")]);
    await q.query(`UPDATE assets SET updated_at = created_at + (random() * interval '40 days') WHERE updated_at = created_at`);

    // compliance state for every asset, then the same scan the live system runs, then some acknowledged alerts
    for (const m of made) await recomputeCompliance(q, m.id);
    await seedLicenceRequests(q, client.id, "NGN", who("approver"));
    await seedFinancials(q, client.id);
    await runFullScan(q, iso(0));
    await q.query(`UPDATE alerts SET state='acknowledged', acknowledged_at=now() - (random() * interval '5 days') WHERE state='new' AND random() < 0.2`);
    out.alerts = Number((await q.query<any>(`SELECT count(*) AS n FROM alerts`)).rows[0].n); out.auditEvents = audits;
    await q.query(`INSERT INTO app_settings (key, value) VALUES ('demo_data', $1::jsonb)`, [JSON.stringify({ loadedAt: new Date().toISOString(), assets: made.length })]);
  });
  return out;
}
