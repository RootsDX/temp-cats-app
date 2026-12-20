import type { Db, Queryable } from "./db.js";
import { audit } from "./audit.js";
import { bad, forbidden } from "./errors.js";
import { readSetting, writeSetting } from "./settings.js";
import type { AuthUser } from "./access.js";
import { assistantEnabled } from "./clients.js";
import { optionalTypes } from "./licstatus.js";

/* ---------- currency rates ---------- */
/** Units of each currency per one US dollar. Starting values only; the Global Admin keeps them current. */
export const DEFAULT_RATES: Record<string, number> = { USD: 1, NGN: 1393, GHS: 12.4, SGD: 1.34, EUR: 0.92, GBP: 0.79, ZAR: 18.3, KES: 129, XOF: 603, AED: 3.67, CNY: 7.2, INR: 84 };
const isAdmin = (u: AuthUser) => u.assignments.some((a) => a.role === "global_admin");
export async function getRates(q: Queryable, u: AuthUser) {
  const s = await readSetting<{ rates: Record<string, number> }>(q, "fx_rates", u.clientId);
  return { base: "USD", rates: { ...DEFAULT_RATES, ...(s.value?.rates ?? {}) }, updatedAt: s.updatedAt ?? null, custom: !!s.value };
}
export async function saveRates(q: Queryable, u: AuthUser, body: any) {
  if (!u.clientId || !isAdmin(u)) throw forbidden("Only a Global Admin can change exchange rates.");
  const rates: Record<string, number> = {};
  for (const [k, v] of Object.entries(body?.rates ?? {})) { const c = k.trim().toUpperCase(); const n = Number(v); if (!/^[A-Z]{3}$/.test(c)) throw bad(`"${k}" is not a three-letter currency code.`); if (!Number.isFinite(n) || n <= 0) throw bad(`The rate for ${c} must be a number above zero.`); rates[c] = n; }
  rates.USD = 1; await writeSetting(q, "fx_rates", u.clientId, { rates }, u.id);
  await audit(q, u, { objectType: "setting", objectId: "fx_rates", action: "settings.fx.update", unitId: null, reason: null, before: null, after: { currencies: Object.keys(rates).length } } as any);
  return getRates(q, u);
}

/* ---------- assistant index: refreshed every 12 hours, or by an admin on demand ---------- */
export const ASSISTANT_REFRESH_HOURS = 12;
export async function buildIndex(q: Queryable, clientId: string) {
  const one = async (sql: string, p: any[] = []) => (await q.query<any>(sql, [clientId, ...p])).rows;
  const [c] = await one(`SELECT count(*) FILTER (WHERE a.category='chemical')::int AS chemicals, count(*) FILTER (WHERE a.category IN ('licence','rent','drivers_licence'))::int AS licences,
      count(*) FILTER (WHERE a.category NOT IN ('chemical','licence','rent','drivers_licence'))::int AS assets
    FROM assets a JOIN org_units o ON o.id=a.org_unit_id WHERE o.client_id=$1`);
  const cats = (await q.query<any>(`SELECT id, name FROM categories ORDER BY name`)).rows;
  const units = await one(`SELECT count(*)::int AS n FROM org_units WHERE client_id=$1 AND status='active'`);
  const sector = (await one(`SELECT sector FROM clients WHERE id=$1`))[0]?.sector ?? null;
  const optional = await optionalTypes(q, clientId);
  return { builtAt: new Date().toISOString(), sector, records: c.assets + c.chemicals + c.licences, counts: c, activeUnits: units[0].n, categories: cats, optionalTypes: optional };
}
export async function refreshIndex(q: Queryable, clientId: string, by: string | null = null) {
  const idx = await buildIndex(q, clientId); await writeSetting(q, "assistant_index", clientId, idx, by); return idx;
}
export async function indexStatus(q: Queryable, u: AuthUser) {
  const s = await readSetting<any>(q, "assistant_index", u.clientId);
  return { refreshedAt: s.value?.builtAt ?? null, everyHours: ASSISTANT_REFRESH_HOURS, records: s.value?.records ?? null };
}
export async function getIndex(q: Queryable, clientId: string) {
  const s = await readSetting<any>(q, "assistant_index", clientId);
  if (s.value && Date.now() - Date.parse(s.value.builtAt) < ASSISTANT_REFRESH_HOURS * 3600_000) return s.value;
  return refreshIndex(q, clientId);
}
export async function manualRefresh(q: Queryable, u: AuthUser) {
  if (!u.clientId || !isAdmin(u)) throw forbidden("Only a Global Admin can refresh the assistant.");
  const idx = await refreshIndex(q, u.clientId, u.id);
  await audit(q, u, { objectType: "setting", objectId: "assistant_index", action: "assistant.refresh", unitId: null, reason: "Manual refresh", before: null, after: { builtAt: idx.builtAt } } as any);
  return { refreshedAt: idx.builtAt, everyHours: ASSISTANT_REFRESH_HOURS, records: idx.records };
}
/** Called by the scheduler: refresh every client whose assistant is on and whose index is more than 12 hours old. */
export async function refreshDueIndexes(db: Db) {
  const cs = (await db.query<any>(`SELECT id FROM clients`)).rows; let n = 0;
  for (const c of cs) {
    if (!(await assistantEnabled(db, c.id))) continue;
    const s = await readSetting<any>(db, "assistant_index", c.id);
    if (!s.value || Date.now() - Date.parse(s.value.builtAt) >= ASSISTANT_REFRESH_HOURS * 3600_000) { await refreshIndex(db, c.id); n++; }
  }
  return n;
}

/** After any change to records (create, edit, import, upload, retire) the assistant's index is rebuilt a few seconds later, so it never waits for the 12-hour refresh. */
const pending = new Map<string, NodeJS.Timeout>();
export function scheduleIndexRefresh(db: Db, clientId: string | null | undefined) {
  if (!clientId || pending.has(clientId)) return;
  pending.set(clientId, setTimeout(async () => {
    pending.delete(clientId);
    try { if (await assistantEnabled(db, clientId)) await refreshIndex(db, clientId); } catch (e) { console.error("assistant index update failed", e); }
  }, process.env.NODE_ENV === "test" ? 150 : 3000)); pending.get(clientId)?.unref?.();
}
