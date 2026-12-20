import bcrypt from "bcryptjs";
import type { Db } from "./db.js";
import { recomputeCompliance } from "./compliance.js";
import { adoptLegacy } from "./clients.js";

export const DEMO_PASSWORD = "Cats@2026!";
const iso = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

export const CATEGORIES = [
  { id: "chemical", name: "Chemical", requiresExpiry: true,
    fields: [{ key: "batchNumber", label: "Batch number", required: true }, { key: "quantity", label: "Quantity on hand", type: "number" }, { key: "unit", label: "Unit of measure", required: true }, { key: "hazardClass", label: "Hazard class", required: true }, { key: "storageRequirement", label: "Storage requirement" }, { key: "reorderLevel", label: "Reorder level", type: "number" }],
    obligations: [{ name: "Safety data sheet (SDS)", mandatory: true }, { name: "Storage compliance certificate", mandatory: true, drivesExpiry: false }] },
  { id: "licence", name: "Licence / Permit", requiresExpiry: true,
    fields: [{ key: "licenceNumber", label: "Licence number", required: true }, { key: "issuingAuthority", label: "Issuing authority", required: true }, { key: "licenceType", label: "Licence type" }],
    obligations: [{ name: "Valid licence document", mandatory: true, drivesExpiry: true, graceDays: 7 }] },
  { id: "device", name: "Device / IT asset", requiresExpiry: false,
    fields: [{ key: "serialNumber", label: "Serial number", required: true }, { key: "model", label: "Make / model" }, { key: "warrantyUntil", label: "Warranty until" }],
    obligations: [{ name: "Handover acknowledgement", mandatory: true }] },
  { id: "equipment", name: "Equipment", requiresExpiry: false,
    fields: [{ key: "serialNumber", label: "Serial number", required: true }, { key: "model", label: "Make / model" }, { key: "calibrationDue", label: "Calibration due", type: "date" }],
    obligations: [{ name: "Inspection certificate", mandatory: true }] },
];

export async function seed(db: Db) {
  const ids: Record<string, string> = {};
  await db.tx(async (q) => {
    for (const c of CATEGORIES) await q.query(`INSERT INTO categories (id,name,fields,requires_expiry,obligations) VALUES ($1,$2,$3::jsonb,$4,$5::jsonb)`, [c.id, c.name, JSON.stringify(c.fields), c.requiresExpiry, JSON.stringify(c.obligations)]);

    const unit = async (key: string, type: string, name: string, code: string, parent?: string, country?: string) => {
      const r = await q.query<any>(`INSERT INTO org_units (type,name,code,parent_id,country_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [type, name, code, parent ? ids[parent] : null, country ? ids[country] : null]);
      ids[key] = r.rows[0].id; if (type === "country") { await q.query(`UPDATE org_units SET country_id=id WHERE id=$1`, [ids[key]]); await q.query(`INSERT INTO country_settings (country_id,date_format,currency,language) VALUES ($1,$2,$3,'en') ON CONFLICT DO NOTHING`, [ids[key], "DD MMM YYYY", code === "NG" ? "NGN" : code === "GH" ? "GHS" : "USD"]); }
    };
    await unit("global", "global", "Heirs Energies Group", "HE");
    await unit("ng", "country", "Nigeria", "NG", "global");
    await unit("lagos", "state", "Lagos", "LOS", "ng", "ng");
    await unit("rivers", "state", "Rivers", "RIV", "ng", "ng");
    await unit("lagosOps", "department", "Lagos Operations", "LOS-OPS", "lagos", "ng");
    await unit("lagosHse", "department", "Lagos HSE", "LOS-HSE", "lagos", "ng");
    await unit("lagosDepot", "site", "Lagos Depot", "LOS-DEP", "lagosOps", "ng");
    await unit("phTerminal", "site", "Port Harcourt Terminal", "PHC-TRM", "rivers", "ng");
    await unit("gh", "country", "Ghana", "GH", "global");
    await unit("accra", "state", "Greater Accra", "ACC", "gh", "gh");
    await unit("accraOps", "department", "Accra Operations", "ACC-OPS", "accra", "gh");
    await unit("tema", "site", "Tema Yard", "TEM-YRD", "accraOps", "gh");

    const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
    const users: [string, string, string, string][] = [
      ["admin", "Ada Global-Admin", "global_admin", "global"], ["ngAdmin", "Chidi Nigeria-Admin", "country_admin", "ng"],
      ["ghAdmin", "Kwame Ghana-Admin", "country_admin", "gh"], ["opsHead", "Funke Ops-Head", "dept_admin", "lagosOps"],
      ["custodian", "Tunde Custodian", "custodian", "lagosDepot"], ["phCustodian", "Ngozi PH-Custodian", "custodian", "phTerminal"],
      ["hse", "Ife HSE-Officer", "compliance", "ng"], ["approver", "Bola Approver", "approver", "ng"], ["auditor", "Sade Auditor", "auditor", "global"],
    ];
    const emails: Record<string, string> = { admin: "admin", ngAdmin: "ng.admin", ghAdmin: "gh.admin", opsHead: "ops.head", custodian: "custodian", phCustodian: "ph.custodian", hse: "hse", approver: "approver", auditor: "auditor" };
    for (const [k, name, role, scope] of users) {
      const r = await q.query<any>(`INSERT INTO users (email,name,password_hash) VALUES ($1,$2,$3) RETURNING id`, [`${emails[k]}@heirs.example`, name, hash]);
      ids["u_" + k] = r.rows[0].id;
      await q.query(`INSERT INTO role_assignments (user_id, role, scope_unit_id) VALUES ($1,$2,$3)`, [r.rows[0].id, role, ids[scope]]);
    }

    let n = 0;
    const asset = async (category: string, name: string, unitKey: string, risk: string, expiry: number | null, attrs: any, opts: { lifecycle?: string; custodian?: string; owner?: string; location?: string } = {}) => {
      n++; const cc = unitKey.startsWith("accra") || unitKey === "tema" ? "GH" : "NG";
      const pre = { chemical: "CHM", licence: "LIC", device: "DEV", equipment: "EQP" }[category];
      const unitRow = (await q.query<any>(`SELECT country_id FROM org_units WHERE id=$1`, [ids[unitKey]])).rows[0];
      const r = await q.query<any>(
        `INSERT INTO assets (asset_no, category, name, org_unit_id, country_id, owner_id, custodian_id, location, risk, condition, expiry_date, attrs, lifecycle, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'operational',$10,$11::jsonb,$12,$13) RETURNING id`,
        [`${cc}-${pre}-${String(n).padStart(6, "0")}`, category, name, ids[unitKey], unitRow.country_id, ids["u_" + (opts.owner ?? "opsHead")], opts.custodian === "" ? null : ids["u_" + (opts.custodian ?? "custodian")], opts.location ?? null, risk,
         expiry === null ? null : iso(expiry), JSON.stringify(attrs), opts.lifecycle ?? "active", ids.u_admin]);
      const id = r.rows[0].id;
      await q.query(`INSERT INTO custody_records (asset_id, owner_id, custodian_id, location, org_unit_id, reason) SELECT id, owner_id, custodian_id, location, org_unit_id, 'Initial registration' FROM assets WHERE id=$1`, [id]);
      const cat = CATEGORIES.find((c) => c.id === category)!;
      const obIds: string[] = [];
      for (const o of cat.obligations as any[]) obIds.push((await q.query<any>(`INSERT INTO obligations (asset_id,name,mandatory,drives_expiry,grace_days,created_at) VALUES ($1,$2,true,$3,$4, now() - interval '30 days') RETURNING id`, [id, o.name, !!o.drivesExpiry, o.graceDays ?? 14])).rows[0].id);
      return { id, obIds };
    };
    const verified = async (a: { id: string; obIds: string[] }, expiry: number | null) => {
      for (const ob of a.obIds) await q.query(`INSERT INTO evidence (asset_id,obligation_id,type,reference,expiry_date,file_name,verification_state,verified_by,verified_at,created_by) VALUES ($1,$2,'document','Seed doc',$3,'seed.pdf','verified',$4,now(),$5)`, [a.id, ob, expiry === null ? null : iso(expiry), ids.u_hse, ids.u_custodian]);
    };

    const chem = (b: string, qty: number, hz = "Class 3 flammable", reorder = 200) => ({ batchNumber: b, quantity: qty, unit: "L", hazardClass: hz, storageRequirement: "Cool, ventilated", reorderLevel: reorder });
    const a1 = await asset("chemical", "Methanol 200L drums", "lagosDepot", "high", 60, chem("MEOH-2291", 800), { location: "Bay 3 / Flammables store" }); await verified(a1, null);
    await q.query(`INSERT INTO chemical_transactions (asset_id,type,quantity,unit,reason,user_id) VALUES ($1,'receipt',800,'L','Opening balance',$2)`, [a1.id, ids.u_custodian]);
    const a2 = await asset("chemical", "Corrosion inhibitor CI-40", "lagosDepot", "medium", 12, chem("CI40-0071", 120, "Class 8 corrosive acid", 150), { location: "Bay 3 / Flammables store" }); await verified(a2, null);
    const a3 = await asset("chemical", "Diesel additive batch", "phTerminal", "medium", -5, chem("DA-7710", 300), { custodian: "phCustodian", location: "Tank farm B" }); // expired
    const a4 = await asset("licence", "Hazardous materials storage permit", "lagosDepot", "critical", 28, { licenceNumber: "HMS-LOS-1182", issuingAuthority: "NMDPRA", licenceType: "Storage" }); await verified(a4, 28);
    const a5 = await asset("licence", "Operating licence - Port Harcourt Terminal", "phTerminal", "critical", 9, { licenceNumber: "OL-PHC-0332", issuingAuthority: "NMDPRA" }, { custodian: "phCustodian", location: "Terminal office" }); await verified(a5, 9);
    const a6 = await asset("licence", "Environmental compliance certificate", "tema", "high", 200, { licenceNumber: "EPA-GH-5521", issuingAuthority: "EPA Ghana" }, { custodian: "", owner: "ghAdmin" });
    const a7 = await asset("device", "Ruggedised tablet RT-14", "lagosDepot", "low", null, { serialNumber: "RT14-88231", model: "Zebra ET40" }, { location: "Field kit" }); await verified(a7, null);
    const a8 = await asset("device", "Gas detector handheld", "phTerminal", "high", null, { serialNumber: "GD-4410", model: "Honeywell BW" }, { custodian: "phCustodian" }); await verified(a8, null);
    const a9 = await asset("equipment", "Fire pump P-02", "lagosDepot", "critical", null, { serialNumber: "FP-02-7781", model: "Grundfos NK", calibrationDue: iso(-3) }, { location: "Pump house" });
    const a10 = await asset("equipment", "Forklift FL-07", "tema", "medium", null, { serialNumber: "FL-07-4412", model: "Toyota 8FD" }, { custodian: "", owner: "ghAdmin" });
    await asset("equipment", "Spill kit trolley", "lagosDepot", "low", null, { serialNumber: "SK-1190" }, { lifecycle: "pending_review" });
    await asset("device", "Laptop LT-221 (draft)", "lagosOps", "low", null, { serialNumber: "LT-221-9910" }, { lifecycle: "draft", custodian: "" });
    await q.query(`UPDATE assets SET submitted_by=$1 WHERE lifecycle='pending_review'`, [ids.u_custodian]);
    await q.query(`INSERT INTO work_records (asset_id, kind, outcome, performed_by, next_due, performed_at) VALUES ($1,'inspection','pass',$2,$3, now() - interval '100 days')`, [a9.id, ids.u_custodian, iso(-10)]);
    await q.query(`INSERT INTO chemical_transactions (asset_id,type,quantity,unit,reason,user_id) VALUES ($1,'receipt',120,'L','Opening balance',$2)`, [a2.id, ids.u_custodian]);
    await q.query(`INSERT INTO maintenance_plans (asset_id,title,kind,interval_days,next_due,assignee_id,created_by) VALUES ($1,'Quarterly pump inspection','inspection',90,$2,$3,$4)`, [a9.id, iso(3), ids.u_custodian, ids.u_opsHead]);
    void a3; void a6; void a10;
    const all = (await q.query<any>(`SELECT id FROM assets`)).rows;
    for (const a of all) await recomputeCompliance(q, a.id);
    await adoptLegacy(q);
  });
  return ids;
}
