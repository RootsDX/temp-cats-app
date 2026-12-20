import type { Queryable } from "./db.js";
import { bad } from "./errors.js";

// CHM-007: quantities may be entered in different units; balances are kept in the asset's own unit.
type Def = { dim: "volume" | "mass"; f: number; label: string };
const DEFS: Record<string, Def> = {
  L: { dim: "volume", f: 1, label: "litre" }, mL: { dim: "volume", f: 0.001, label: "millilitre" }, m3: { dim: "volume", f: 1000, label: "cubic metre" },
  gal: { dim: "volume", f: 3.785411784, label: "US gallon" }, bbl: { dim: "volume", f: 158.987294928, label: "barrel (42 US gal)" },
  kg: { dim: "mass", f: 1, label: "kilogram" }, g: { dim: "mass", f: 0.001, label: "gram" }, mg: { dim: "mass", f: 0.000001, label: "milligram" }, t: { dim: "mass", f: 1000, label: "tonne" }, lb: { dim: "mass", f: 0.45359237, label: "pound" },
};
const ALIAS: Record<string, string> = { l: "L", lt: "L", litre: "L", litres: "L", liter: "L", liters: "L", ml: "mL", millilitre: "mL", millilitres: "mL", milliliter: "mL", m3: "m3", "m³": "m3", kl: "m3", kilolitre: "m3", gal: "gal", gallon: "gal", gallons: "gal", usgal: "gal", bbl: "bbl", barrel: "bbl", barrels: "bbl",
  kg: "kg", kilogram: "kg", kilograms: "kg", kgs: "kg", g: "g", gram: "g", grams: "g", mg: "mg", milligram: "mg", t: "t", tonne: "t", tonnes: "t", mt: "t", lb: "lb", lbs: "lb", pound: "lb", pounds: "lb" };
/** Canonical spelling of a unit; units CATS does not know (drum, each…) are kept as typed and only match themselves. */
export const normalizeUnit = (u?: string | null) => { const t = String(u ?? "").trim(); return ALIAS[t.toLowerCase()] ?? t; };
const dimOf = (u: string) => DEFS[u]?.dim ?? `other:${u.toLowerCase()}`;
export function convertible(from: string, to: string) { const a = normalizeUnit(from), b = normalizeUnit(to); return dimOf(a) === dimOf(b); }
/** Convert, or throw a message the person can act on. */
export function convert(qty: number, from: string, to: string): number {
  const a = normalizeUnit(from), b = normalizeUnit(to); if (a === b) return qty;
  if (!convertible(a, b)) throw bad(`${a} cannot be converted to ${b}: they measure different things. Enter the quantity in ${b} or a unit of the same kind.`);
  return Math.round(((qty * DEFS[a].f) / DEFS[b].f) * 1e6) / 1e6;
}
const soft = (qty: number, from: string, to: string) => (convertible(from, to) ? convert(qty, from, to) : qty); // reading old data never throws
export const listUnits = () => ({ volume: Object.entries(DEFS).filter(([, d]) => d.dim === "volume").map(([k, d]) => ({ unit: k, label: d.label })), mass: Object.entries(DEFS).filter(([, d]) => d.dim === "mass").map(([k, d]) => ({ unit: k, label: d.label })) });

/** Stock balance per chemical asset, expressed in each asset's own unit. */
export async function balances(q: Queryable, assetIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>(); if (!assetIds.length) return out;
  const base = new Map((await q.query<any>(`SELECT id, attrs->>'unit' AS u FROM assets WHERE id = ANY($1::uuid[])`, [assetIds])).rows.map((r) => [r.id, r.u as string | null]));
  const rows = (await q.query<any>(`SELECT asset_id, unit, sum(quantity)::float AS s FROM chemical_transactions WHERE asset_id = ANY($1::uuid[]) GROUP BY 1,2`, [assetIds])).rows;
  for (const r of rows) { const b = base.get(r.asset_id) || r.unit; out.set(r.asset_id, (out.get(r.asset_id) ?? 0) + soft(r.s, r.unit, b)); }
  for (const id of assetIds) out.set(id, Math.round((out.get(id) ?? 0) * 1e6) / 1e6);
  return out;
}
export const balanceOf = async (q: Queryable, assetId: string) => (await balances(q, [assetId])).get(assetId) ?? 0;
