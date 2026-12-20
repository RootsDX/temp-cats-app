import type { Queryable } from "./db.js";
import type { AuthUser } from "./access.js";
import { balanceOf } from "./units.js";

/**
 * Record look-up for the CATS Assistant: "tell me about NG-OGP-001023", "who is the custodian of Fire pump 16",
 * "when does the NUPRC licence expire". It only ever reads inside the person's own scope.
 */
const NO = /\b[A-Za-z]{2,5}-[A-Za-z0-9]{2,6}-\d{3,}\b/g;
const LEAD = /^(?:please\s+)?(?:tell me|show me|give me|what(?:'s| is| are)|who(?:'s| is)|where(?:'s| is)|when (?:does|is|will)|how much is|status of|details?(?: of| for| on)?|info(?:rmation)?(?: on| about| for)?|find|look ?up|search(?: for)?|about)\b/i;
const ATTR = /\b(?:the\s+)?(?:details?|status|information|info|custodian|owner|location|expiry(?: date)?|value|cost|balance|stock|risk|condition|compliance|licen[cs]e|chemical|asset|record|about|of|for|on|expire|expires)\b/gi;
const fmt = (d: any) => (d ? new Date(d).toISOString().slice(0, 10) : "none");
const nice = (s: string) => (s ?? "").replace(/_/g, " ");

export async function lookupRecord(q: Queryable, u: AuthUser, scope: string[], message: string) {
  const nos = [...message.matchAll(NO)].map((x) => x[0].toUpperCase());
  let rows: any[] = [];
  const cols = `a.id, a.asset_no AS no, a.name, a.category, c.name AS cat, a.lifecycle, a.compliance, a.risk, a.condition, a.location, a.evidence_state AS ev, to_char(a.expiry_date,'YYYY-MM-DD') AS exp, a.cost::float8 AS cost, a.attrs, ou.name AS unit, ow.name AS owner, cu.name AS custodian`;
  const from = `FROM assets a JOIN org_units ou ON ou.id=a.org_unit_id JOIN categories c ON c.id=a.category LEFT JOIN users ow ON ow.id=a.owner_id LEFT JOIN users cu ON cu.id=a.custodian_id WHERE a.org_unit_id=ANY($1::uuid[])`;
  if (nos.length) rows = (await q.query<any>(`SELECT ${cols} ${from} AND upper(a.asset_no)=ANY($2::text[]) LIMIT 5`, [scope, nos])).rows;
  else if (LEAD.test(message.trim())) {
    const term = message.trim().replace(LEAD, "").replace(ATTR, " ").replace(/[?.!]+$/g, "").replace(/\s+/g, " ").trim();
    const words = term.toLowerCase().split(" ").filter((w) => w.length > 1 && !["a", "an", "the", "my", "our", "this", "that", "named", "called"].includes(w));
    if (words.join("").length >= 3) {
      const conds = words.map((_, i) => `(a.name ILIKE $${i + 2} OR a.asset_no ILIKE $${i + 2} OR a.attrs::text ILIKE $${i + 2})`).join(" AND ");
      rows = (await q.query<any>(`SELECT ${cols} ${from} AND ${conds} AND a.lifecycle <> 'archived' ORDER BY a.name LIMIT 6`, [scope, ...words.map((w) => `%${w}%`)])).rows;
    }
  }
  if (!rows.length) return null;
  const to = (r: any) => ({ to: `/assets/${r.id}`, label: `${r.no} ${r.name}` });
  if (rows.length > 1) return { text: `I found ${rows.length} records that match. Ask about one by its number for full details:\n` + rows.map((r) => `• ${r.no}: ${r.name} (${r.cat}, ${nice(r.lifecycle)}, ${nice(r.compliance)}, unit ${r.unit})`).join("\n"), links: rows.slice(0, 4).map(to), source: "data" as const };
  const r = rows[0]; const lines = [`${r.name} (${r.no}) is a ${r.cat.toLowerCase()} in ${r.unit}.`, `Status: ${nice(r.lifecycle)}; compliance ${nice(r.compliance)}; risk ${r.risk}; condition ${nice(r.condition)}; evidence ${nice(r.ev)}.`, `Expiry: ${fmt(r.exp)}.`];
  if (r.owner || r.custodian) lines.push(`Owner: ${r.owner ?? "not set"}. Custodian: ${r.custodian ?? "not set"}.`);
  if (r.location) lines.push(`Location: ${r.location}.`);
  if (r.category === "chemical") { const bal = await balanceOf(q, r.id); lines.push(`Balance on hand: ${bal}${r.attrs?.unit ? " " + r.attrs.unit : ""}.${r.attrs?.reorderLevel ? ` Reorder level ${r.attrs.reorderLevel}.` : ""}${r.attrs?.hazardClass ? ` Hazard class ${r.attrs.hazardClass}.` : ""}`); }
  if (r.cost) lines.push(`Recorded cost: ${r.cost.toLocaleString("en-US")} (as entered).`);
  const x = (await q.query<any>(`SELECT (SELECT count(*)::int FROM work_orders w WHERE w.asset_id=$1 AND w.status IN ('open','in_progress')) AS wo, (SELECT COALESCE(sum(f.amount),0)::float8 FROM asset_fines f WHERE f.asset_id=$1 AND f.status IN ('unpaid','disputed')) AS fines`, [r.id])).rows[0];
  if (x.wo) lines.push(`${x.wo} open work order${x.wo === 1 ? "" : "s"}.`); if (x.fines) lines.push(`Open fines: ${x.fines.toLocaleString("en-US")}.`);
  return { text: lines.join("\n"), links: [to(r)], source: "data" as const };
}
