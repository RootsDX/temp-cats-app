import { z } from "zod";
import type { Queryable } from "./db.js";
import { descendants, require_, scopeFor, type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, notFound } from "./errors.js";
import { readSetting, writeSetting } from "./settings.js";
import { balances } from "./units.js";
import { tagsOf } from "./chemicals.js";
import { LICENCE_CATEGORIES } from "./licstatus.js";

/* Money in CATS is always optional. An asset without a cost simply does not add to any total. */

export interface DepSchedule { method?: string | null; years?: number | null; rate?: number | null }
export interface DepDefaults { [categoryId: string]: { method: "straight_line" | "reducing_balance"; years?: number | null; rate?: number | null } }

/** Annual depreciation rate in percent for a schedule, or null when there is none. */
export function annualRate(s: DepSchedule): number | null {
  const years = s.years && s.years > 0 ? s.years : null, rate = s.rate && s.rate > 0 ? s.rate : null;
  if (!years && !rate) return null;
  if (s.method === "reducing_balance") return rate ?? Math.min(100, 200 / years!); // years alone means double-declining balance
  return rate ?? 100 / years!;
}
export const yearsBetween = (from: string | Date, to: Date) => Math.max(0, (to.getTime() - new Date(from).getTime()) / (365.25 * 86400000));

/** What an asset is worth today after depreciation. No schedule, no depreciation: book value equals cost. */
export function bookValue(cost: number | null | undefined, acquiredOn: string | Date | null | undefined, s: DepSchedule, asOf = new Date()): number | null {
  if (cost === null || cost === undefined || !Number.isFinite(Number(cost))) return null;
  const c = Number(cost), r = annualRate(s); if (r === null || !acquiredOn) return c;
  const t = yearsBetween(acquiredOn, asOf);
  const v = s.method === "reducing_balance" ? c * Math.pow(1 - Math.min(r, 100) / 100, t) : c - c * (r / 100) * t;
  return Math.max(0, Math.round(v * 100) / 100);
}

export async function depreciationDefaults(q: Queryable, clientId?: string | null): Promise<DepDefaults> {
  return ((await readSetting<DepDefaults>(q, "depreciation_defaults", clientId)).value ?? {}) as DepDefaults;
}
const DefaultsBody = z.record(z.string(), z.object({ method: z.enum(["straight_line", "reducing_balance"]), years: z.number().min(0.5).max(100).nullable().optional(), rate: z.number().min(0.1).max(100).nullable().optional() }));
export async function saveDepreciationDefaults(q: Queryable, u: AuthUser, raw: unknown) {
  if (!u.assignments.some((a) => a.role === "global_admin")) throw bad("Only a Global Admin can set depreciation defaults.");
  const body = DefaultsBody.parse(raw); const clean: DepDefaults = {};
  for (const [k, v] of Object.entries(body)) if (v.years || v.rate) clean[k] = { method: v.method, years: v.years ?? null, rate: v.rate ?? null };
  await writeSetting(q, "depreciation_defaults", u.clientId, clean, u.id);
  await audit(q, u, { objectType: "setting", objectId: u.clientId ?? "platform", action: "finance.depreciation_defaults", after: clean });
  return clean;
}

const scheduleOf = (a: any, defs: DepDefaults): DepSchedule => (a.dep_method || a.depMethod || a.dep_years || a.depYears || a.dep_rate || a.depRate)
  ? { method: a.dep_method ?? a.depMethod ?? "straight_line", years: a.dep_years ?? a.depYears, rate: a.dep_rate ?? a.depRate } : (defs[a.category] ?? {});

const isLive = (l: string) => !["draft", "retired", "archived"].includes(l);

async function scopeIds(q: Queryable, u: AuthUser, unitId?: string) {
  const scope = [...(await scopeFor(q, u, "asset.view"))];
  if (!unitId) return scope; const d = new Set(await descendants(q, [unitId])); return scope.filter((x) => d.has(x));
}

/** The summary strip on the Assets page. */
/** The company's reporting currency: that of its first country, or USD. */
export async function reportingCurrency(q: Queryable, clientId?: string | null): Promise<string> {
  const r = (await q.query<any>(`SELECT COALESCE(s.currency,'USD') AS c FROM org_units o LEFT JOIN country_settings s ON s.country_id=o.id WHERE o.type='country' AND o.client_id IS NOT DISTINCT FROM $1 ORDER BY o.name LIMIT 1`, [clientId ?? null])).rows[0];
  return r?.c ?? "USD";
}
export async function assetsSummary(q: Queryable, u: AuthUser, f: any = {}) {
  const scope = await scopeIds(q, u, f.unitId); const defs = await depreciationDefaults(q, u.clientId);
  const rows = (await q.query<any>(`SELECT a.id, a.category, a.lifecycle, a.cost::float8 AS cost, a.acquired_on, a.created_at, a.dep_method, a.dep_years::float8 AS dep_years, a.dep_rate::float8 AS dep_rate
    FROM assets a WHERE a.org_unit_id = ANY($1::uuid[]) AND a.category <> 'chemical' AND NOT (a.category = ANY($2::text[]))`, [scope, LICENCE_CATEGORIES])).rows;
  let live = 0, liveCost = 0, book = 0, noCost = 0;
  for (const r of rows) if (isLive(r.lifecycle)) {
    live++; if (r.cost === null) { noCost++; continue; } liveCost += r.cost;
    book += bookValue(r.cost, r.acquired_on ?? r.created_at, scheduleOf(r, defs)) ?? 0;
  }
  const fines = (await q.query<any>(`SELECT count(*)::int AS n, COALESCE(sum(f.amount) FILTER (WHERE f.status IN ('unpaid','disputed')),0)::float8 AS open, COALESCE(sum(f.amount),0)::float8 AS total
    FROM asset_fines f JOIN assets a ON a.id=f.asset_id WHERE a.org_unit_id = ANY($1::uuid[]) AND a.category <> 'chemical' AND NOT (a.category = ANY($2::text[]))`, [scope, LICENCE_CATEGORIES])).rows[0];
  return { currency: await reportingCurrency(q, u.clientId), total: rows.length, live, totalCost: Math.round(liveCost), bookValue: Math.round(book), withoutCost: noCost, fines: fines.n, finesOpen: Math.round(fines.open), finesTotal: Math.round(fines.total),
    attention: (await q.query<any>(`SELECT count(*)::int AS n FROM assets a WHERE a.org_unit_id = ANY($1::uuid[]) AND a.category <> 'chemical' AND NOT (a.category = ANY($2::text[])) AND a.compliance IN ('non_compliant','expired')`, [scope, LICENCE_CATEGORIES])).rows[0].n };
}

async function chemicalRows(q: Queryable, u: AuthUser, f: any = {}) {
  const scope = await scopeIds(q, u, f.unitId);
  const rows = (await q.query<any>(`SELECT a.id, a.asset_no AS "assetNo", a.name, ou.name AS unit, a.lifecycle, a.cost::float8 AS "unitCost", a.attrs, to_char(a.expiry_date,'YYYY-MM-DD') AS "expiryDate"
    FROM assets a JOIN org_units ou ON ou.id=a.org_unit_id WHERE a.category='chemical' AND a.org_unit_id = ANY($1::uuid[]) AND a.lifecycle NOT IN ('retired','archived')`, [scope])).rows;
  const bal = await balances(q, rows.map((r: any) => r.id));
  return rows.map((r: any) => { const balance = bal.get(r.id) ?? 0; const unitCost = r.unitCost ?? (Number.isFinite(Number(r.attrs?.unitCost)) && r.attrs?.unitCost !== "" ? Number(r.attrs.unitCost) : null);
    return { ...r, balance, unitCost, value: unitCost === null ? null : Math.round(balance * unitCost * 100) / 100, hazardClass: r.attrs?.hazardClass ?? "", unitOfMeasure: r.attrs?.unit ?? "", reorderLevel: Number(r.attrs?.reorderLevel) || 0 }; });
}

/** The summary strip on the Chemicals page. */
export async function chemicalsSummary(q: Queryable, u: AuthUser, f: any = {}) {
  const rows = await chemicalRows(q, u, f); const today = new Date().toISOString().slice(0, 10); const soon = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const empty = rows.filter((r: any) => r.balance <= 0), low = rows.filter((r: any) => r.balance > 0 && r.reorderLevel > 0 && r.balance <= r.reorderLevel);
  const value = rows.reduce((s: number, r: any) => s + (r.value ?? 0), 0);
  // items = healthy + low + empty, so the strip always adds up
  return { currency: await reportingCurrency(q, u.clientId), items: rows.length, healthy: rows.length - empty.length - low.length, low: low.length, empty: empty.length, inStock: rows.length - empty.length,
    expiring: rows.filter((r: any) => r.expiryDate && r.expiryDate >= today && r.expiryDate <= soon).length, expired: rows.filter((r: any) => r.expiryDate && r.expiryDate < today).length,
    totalCost: Math.round(value), withoutCost: rows.filter((r: any) => r.unitCost === null).length };
}

const HAZARD_LABEL: Record<string, string> = { flammable: "Flammable", oxidiser: "Oxidisers", acid: "Acids", base: "Bases and alkalis", explosive: "Explosives", water_reactive: "Water-reactive", toxic: "Toxic", corrosive: "Corrosive" };
export const hazardGroup = (h?: string) => { const t = tagsOf(h)[0]; return t ? (HAZARD_LABEL[t] ?? t) : (h && /corros/i.test(h) ? "Corrosive" : h && /toxic|harm/i.test(h) ? "Toxic" : "Other or not classified"); };

/** One view of what the company owns: assets, chemicals on hand and licences, with the breakdown behind each. */
export async function valueReport(q: Queryable, u: AuthUser, f: any = {}) {
  const scope = await scopeIds(q, u, f.unitId); const defs = await depreciationDefaults(q, u.clientId); const now = new Date();
  const cats = new Map((await q.query<any>(`SELECT id, name FROM categories`)).rows.map((c: any) => [c.id, c.name as string]));
  const raw = (await q.query<any>(`SELECT a.id, a.asset_no AS "assetNo", a.name, a.category, a.lifecycle, a.risk, ou.name AS unit, a.cost::float8 AS cost, to_char(a.acquired_on,'YYYY-MM-DD') AS "acquiredOn", a.created_at,
      a.dep_method, a.dep_years::float8 AS dep_years, a.dep_rate::float8 AS dep_rate, to_char(a.expiry_date,'YYYY-MM-DD') AS "expiryDate", a.attrs,
      (SELECT COALESCE(sum(f.amount),0)::float8 FROM asset_fines f WHERE f.asset_id=a.id AND f.status IN ('unpaid','disputed')) AS "finesOpen",
      (SELECT COALESCE(sum(f.amount),0)::float8 FROM asset_fines f WHERE f.asset_id=a.id) AS "finesTotal"
    FROM assets a JOIN org_units ou ON ou.id=a.org_unit_id WHERE a.org_unit_id = ANY($1::uuid[]) AND a.category <> 'chemical' AND a.lifecycle NOT IN ('retired','archived','draft')`, [scope])).rows;
  const assetsL: any[] = [], licL: any[] = [];
  for (const r of raw) {
    const isLic = LICENCE_CATEGORIES.includes(r.category);
    let cost = r.cost;
    if (isLic && cost === null) { const lr = (await q.query<any>(`SELECT amount::float8 AS a FROM licence_requests WHERE asset_id=$1 AND stage<>'rejected' ORDER BY created_at DESC LIMIT 1`, [r.id])).rows[0]; cost = lr?.a ?? null; }
    const bv = isLic ? cost : bookValue(cost, r.acquiredOn ?? r.created_at, scheduleOf(r, defs), now);
    const row = { id: r.id, assetNo: r.assetNo, name: r.name, category: r.category, categoryName: cats.get(r.category) ?? r.category, unit: r.unit, lifecycle: r.lifecycle, risk: r.risk, cost, bookValue: bv, finesOpen: r.finesOpen, finesTotal: r.finesTotal, expiryDate: r.expiryDate, licenceClass: r.attrs?.licenceClass ?? null };
    (isLic ? licL : assetsL).push(row);
  }
  const chems = await chemicalRows(q, u, f);
  const sum = (a: any[], k: string) => Math.round(a.reduce((s, x) => s + (Number(x[k]) || 0), 0));
  const group = (rows: any[], key: (r: any) => string, val: (r: any) => number, bv?: (r: any) => number) => {
    const m = new Map<string, any>(); for (const r of rows) { const k = key(r); const g = m.get(k) ?? { group: k, count: 0, value: 0, bookValue: 0 }; g.count++; g.value += val(r) || 0; g.bookValue += (bv ? bv(r) : val(r)) || 0; m.set(k, g); }
    return [...m.values()].map((g) => ({ ...g, value: Math.round(g.value), bookValue: Math.round(g.bookValue) })).sort((a, b) => b.value - a.value);
  };
  const byUnit = group([...assetsL, ...licL.map((x) => ({ ...x })), ...chems.map((c: any) => ({ unit: c.unit, cost: c.value, bookValue: c.value }))], (r) => r.unit, (r) => r.cost ?? 0, (r) => r.bookValue ?? 0).slice(0, 15);
  const assetCost = sum(assetsL, "cost"), assetBook = sum(assetsL, "bookValue"), chemValue = sum(chems, "value"), licCost = sum(licL, "cost");
  const top = (a: any[], k: string, n = 100) => [...a].sort((x, y) => (Number(y[k]) || 0) - (Number(x[k]) || 0)).slice(0, n);
  return {
    currency: await reportingCurrency(q, u.clientId),
    totals: { assets: { count: assetsL.length, cost: assetCost, bookValue: assetBook, withoutCost: assetsL.filter((x) => x.cost === null).length },
      chemicals: { count: chems.length, value: chemValue, withoutCost: chems.filter((x: any) => x.unitCost === null).length },
      licences: { count: licL.length, cost: licCost, withoutCost: licL.filter((x) => x.cost === null).length },
      overall: { cost: assetCost + chemValue + licCost, bookValue: assetBook + chemValue + licCost }, fines: { open: sum(assetsL, "finesOpen"), total: sum(assetsL, "finesTotal") } },
    assetsByGroup: group(assetsL, (r) => r.categoryName, (r) => r.cost ?? 0, (r) => r.bookValue ?? 0),
    chemicalsByHazard: group(chems, (r) => hazardGroup(r.hazardClass), (r) => r.value ?? 0),
    licencesByClass: group(licL, (r) => r.licenceClass ? String(r.licenceClass).replace(/_/g, " ") : r.categoryName, (r) => r.cost ?? 0),
    byUnit,
    assets: top(assetsL, "cost"), chemicals: top(chems.map((c: any) => ({ id: c.id, assetNo: c.assetNo, name: c.name, unit: c.unit, hazardClass: c.hazardClass, balance: c.balance, unitOfMeasure: c.unitOfMeasure, unitCost: c.unitCost, value: c.value })), "value"), licences: top(licL, "cost"),
  };
}

// ---------- fines (optional, per asset) ----------
const FineBody = z.object({ amount: z.number().min(0).max(1e12), reason: z.string().trim().min(3).max(300), authority: z.string().trim().max(150).optional().nullable(), issuedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  status: z.enum(["unpaid", "paid", "waived", "disputed"]).default("unpaid"), paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(), reference: z.string().trim().max(100).optional().nullable() });
/** One asset's money position: cost, the rule applied, and what it is worth today. */
export async function assetFinance(q: Queryable, u: AuthUser, id: string) {
  const a = (await q.query<any>(`SELECT category, org_unit_id, cost::float8 AS cost, acquired_on, created_at, dep_method, dep_years::float8 AS dep_years, dep_rate::float8 AS dep_rate FROM assets WHERE id=$1`, [id])).rows[0];
  if (!a) throw notFound("Asset not found"); await require_(q, u, "asset.view", a.org_unit_id);
  const defs = await depreciationDefaults(q, u.clientId); const own = !!(a.dep_method || a.dep_years || a.dep_rate); const sch = scheduleOf(a, defs); const rate = annualRate(sch);
  return { currency: await reportingCurrency(q, u.clientId), cost: a.cost, bookValue: bookValue(a.cost, a.acquired_on ?? a.created_at, sch), method: rate === null ? null : sch.method, annualRate: rate === null ? null : Math.round(rate * 100) / 100, source: rate === null ? null : own ? "asset" : "category default" };
}
const FINE = `id, asset_id AS "assetId", amount::float8 AS amount, authority, reason, to_char(issued_on,'YYYY-MM-DD') AS "issuedOn", status, to_char(paid_on,'YYYY-MM-DD') AS "paidOn", reference, created_at AS "createdAt"`;
async function assetUnit(q: Queryable, id: string) { const a = (await q.query<any>(`SELECT org_unit_id FROM assets WHERE id=$1`, [id])).rows[0]; if (!a) throw notFound("Asset not found"); return a.org_unit_id as string; }
export async function listFines(q: Queryable, u: AuthUser, assetId: string) {
  const unit = await assetUnit(q, assetId); await require_(q, u, "asset.view", unit);
  return (await q.query<any>(`SELECT ${FINE} FROM asset_fines WHERE asset_id=$1 ORDER BY issued_on DESC, created_at DESC`, [assetId])).rows;
}
export async function addFine(q: Queryable, u: AuthUser, assetId: string, raw: unknown) {
  const i = FineBody.parse(raw); const unit = await assetUnit(q, assetId); await require_(q, u, "asset.edit", unit, "You cannot record fines for this asset.");
  if (i.status === "paid" && !i.paidOn) i.paidOn = new Date().toISOString().slice(0, 10);
  const r = (await q.query<any>(`INSERT INTO asset_fines (asset_id, amount, authority, reason, issued_on, status, paid_on, reference, created_by) VALUES ($1,$2,$3,$4,COALESCE($5::date,CURRENT_DATE),$6,$7,$8,$9) RETURNING ${FINE}`,
    [assetId, i.amount, i.authority ?? null, i.reason, i.issuedOn ?? null, i.status, i.paidOn ?? null, i.reference ?? null, u.id])).rows[0];
  await audit(q, u, { objectType: "asset", objectId: assetId, unitId: unit, action: "asset.fine_added", after: { amount: i.amount, reason: i.reason, authority: i.authority } });
  return r;
}
export async function updateFine(q: Queryable, u: AuthUser, assetId: string, fineId: string, raw: unknown) {
  const i = FineBody.partial().parse(raw); const unit = await assetUnit(q, assetId); await require_(q, u, "asset.edit", unit, "You cannot change fines on this asset.");
  const cur = (await q.query<any>(`SELECT ${FINE} FROM asset_fines WHERE id=$1 AND asset_id=$2`, [fineId, assetId])).rows[0]; if (!cur) throw notFound("Fine not found");
  const next = { ...cur, ...Object.fromEntries(Object.entries(i).filter(([, v]) => v !== undefined)) } as any; if (next.status === "paid" && !next.paidOn) next.paidOn = new Date().toISOString().slice(0, 10);
  const r = (await q.query<any>(`UPDATE asset_fines SET amount=$3, authority=$4, reason=$5, issued_on=$6, status=$7, paid_on=$8, reference=$9 WHERE id=$1 AND asset_id=$2 RETURNING ${FINE}`,
    [fineId, assetId, next.amount, next.authority ?? null, next.reason, next.issuedOn, next.status, next.paidOn ?? null, next.reference ?? null])).rows[0];
  await audit(q, u, { objectType: "asset", objectId: assetId, unitId: unit, action: "asset.fine_updated", before: { status: cur.status, amount: cur.amount }, after: { status: next.status, amount: next.amount } });
  return r;
}
export async function deleteFine(q: Queryable, u: AuthUser, assetId: string, fineId: string) {
  const unit = await assetUnit(q, assetId); await require_(q, u, "asset.edit", unit, "You cannot remove fines from this asset.");
  const r = await q.query<any>(`DELETE FROM asset_fines WHERE id=$1 AND asset_id=$2 RETURNING id`, [fineId, assetId]); if (!r.rows.length) throw notFound("Fine not found");
  await audit(q, u, { objectType: "asset", objectId: assetId, unitId: unit, action: "asset.fine_removed", before: { fineId } }); return { ok: true };
}
