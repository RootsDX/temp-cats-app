import type { Queryable } from "./db.js";
import { writeSetting } from "./settings.js";

/** Demonstration only: gives a sample client believable costs, depreciation schedules and a few fines so the value views have something to show. */
const RANGE: Record<string, [number, number]> = {
  equipment: [2e6, 180e6], hazardous: [5e6, 250e6], pressure: [8e6, 300e6], lifting: [3e6, 60e6], safety: [2e6, 90e6], calibrated: [15e4, 6e6], device: [8e4, 25e5],
  fm_line: [20e6, 600e6], fm_ccp: [1e6, 25e6], fm_coldchain: [3e6, 80e6], fm_metrology: [2e5, 5e6], fm_lot: [1e5, 8e6],
  mf_machine: [10e6, 500e6], mf_press: [8e6, 300e6], mf_tooling: [1e6, 40e6], mf_gauge: [2e5, 6e6], mf_electrical: [3e6, 120e6], mf_material: [1e5, 9e6],
};
const hash = (s: string) => { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967295; };
const pick = (cat: string) => { const k = Object.keys(RANGE).find((x) => cat.includes(x) || (x === "hazardous" && /ex|hazard/.test(cat)) || (x === "pressure" && /pressure/.test(cat)) || (x === "lifting" && /lift/.test(cat)) || (x === "safety" && /safety|sce/.test(cat)) || (x === "calibrated" && /calib|instrument/.test(cat))); return RANGE[k ?? ""] ?? [5e5, 20e6]; };

export async function seedFinancials(q: Queryable, clientId: string, scale = 1) {
  await q.query(`UPDATE assets a SET cost=lr.amount FROM (SELECT DISTINCT ON (asset_id) asset_id, amount FROM licence_requests ORDER BY asset_id, created_at DESC) lr WHERE lr.asset_id=a.id AND a.cost IS NULL`);
  const rows = (await q.query<any>(`SELECT a.id, a.asset_no, a.category, a.created_at FROM assets a JOIN org_units o ON o.id=a.org_unit_id WHERE o.client_id=$1 AND a.cost IS NULL`, [clientId])).rows;
  const ids: string[] = [], cost: number[] = [], acq: string[] = [], meth: (string | null)[] = [], yrs: (number | null)[] = [];
  for (const r of rows) {
    const h = hash(r.asset_no), h2 = hash(r.asset_no + "x");
    let c: number;
    if (r.category === "chemical") c = Math.round((800 + h * 24000) * scale);
    else if (["licence", "rent", "drivers_licence"].includes(r.category)) c = Math.round((75e3 + h * 1.4e6) * scale);
    else { const [lo, hi] = pick(r.category); c = Math.round((lo + Math.pow(h, 2) * (hi - lo)) * scale / 1000) * 1000; }
    ids.push(r.id); cost.push(c);
    acq.push(new Date(Date.now() - (30 + h2 * 365 * 6) * 86400000).toISOString().slice(0, 10));
    const sched = !["chemical", "licence", "rent", "drivers_licence"].includes(r.category) && h2 > 0.45;
    meth.push(sched ? (h > 0.8 ? "reducing_balance" : "straight_line") : null); yrs.push(sched ? [5, 7, 8, 10, 15][Math.floor(h * 5)] : null);
  }
  for (let i = 0; i < ids.length; i += 500) {
    const s = i, e = i + 500;
    await q.query(`UPDATE assets a SET cost=v.c, acquired_on=CASE WHEN a.category IN ('chemical') THEN NULL ELSE v.d::date END, dep_method=v.m, dep_years=v.y
      FROM (SELECT unnest($1::uuid[]) AS id, unnest($2::numeric[]) AS c, unnest($3::text[]) AS d, unnest($4::text[]) AS m, unnest($5::numeric[]) AS y) v WHERE a.id=v.id`, [ids.slice(s, e), cost.slice(s, e), acq.slice(s, e), meth.slice(s, e), yrs.slice(s, e)]);
  }
  // a few fines, mostly on regulated or hazardous assets
  const fine = rows.filter((r: any) => hash(r.asset_no + "f") > 0.975 && !["chemical", "licence", "rent", "drivers_licence"].includes(r.category)).slice(0, 40);
  const AUTH = ["NUPRC", "NMDPRA", "NOSDRA", "NAFDAC", "SON", "NESREA", "Fire Service", "State Ministry of Environment"];
  const WHY = ["Inspection certificate lapsed at the time of audit", "Late renewal of statutory certificate", "Unapproved emission or effluent reading", "Missing calibration record", "Safety signage and guarding non-compliance"];
  let k = 0; for (const r of fine) { k++; const st = k % 4 === 0 ? "paid" : k % 7 === 0 ? "disputed" : "unpaid";
    await q.query(`INSERT INTO asset_fines (asset_id, amount, authority, reason, issued_on, status, paid_on, reference) VALUES ($1,$2,$3,$4,CURRENT_DATE - $5::int,$6,$7,$8)`,
      [r.id, Math.round((120e3 + hash(r.asset_no + "a") * 4.5e6) * scale / 1000) * 1000, AUTH[k % AUTH.length], WHY[k % WHY.length], 10 + (k * 13) % 300, st, st === "paid" ? new Date().toISOString().slice(0, 10) : null, `FN-${2026}-${String(k).padStart(4, "0")}`]); }
  await writeSetting(q, "depreciation_defaults", clientId, { equipment: { method: "straight_line", years: 10 }, device: { method: "straight_line", years: 4 } });
  return { costed: ids.length, fines: fine.length };
}
