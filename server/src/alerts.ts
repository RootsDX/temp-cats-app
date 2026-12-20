import type { Queryable } from "./db.js";
import { enqueueForUser, getAlertSettings } from "./notify.js";


export async function usersWithRolesAt(q: Queryable, roles: string[], unitId: string) {
  const r = await q.query<{ id: string; email: string; name: string }>(
    `WITH RECURSIVE up AS (
       SELECT id, parent_id FROM org_units WHERE id = $1
       UNION SELECT o.id, o.parent_id FROM org_units o JOIN up ON o.id = up.parent_id)
     SELECT DISTINCT u.id, u.email, u.name FROM role_assignments ra JOIN users u ON u.id = ra.user_id
     WHERE ra.role = ANY($2::text[]) AND ra.scope_unit_id IN (SELECT id FROM up) AND u.status = 'active' AND NOT u.is_service
       AND (ra.effective_to IS NULL OR ra.effective_to >= CURRENT_DATE)`, [unitId, roles]);
  return r.rows;
}

export async function createAlert(q: Queryable, a: {
  assetId: string; kind: string; severity: string; message: string; recipientIds: string[];
  dedupeBase: string; dueDate?: string | null; level?: number; forceEmail?: boolean;
}): Promise<number> {
  let n = 0;
  for (const rid of [...new Set(a.recipientIds)]) {
    const key = `${a.dedupeBase}:L${a.level ?? 0}:${rid}`;
    const r = await q.query<{ id: string }>(
      `INSERT INTO alerts (asset_id, kind, severity, message, recipient_id, dedupe_key, level, due_date, email_state)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'logged') ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
      [a.assetId, a.kind, a.severity, a.message, rid, key, a.level ?? 0, a.dueDate ?? null]);
    if (r.rows.length) {
      n++;
      await enqueueForUser(q, rid, `[CATS] ${a.severity.toUpperCase()}: ${a.message}`, a.message, r.rows[0].id, a.severity, !!a.forceEmail); // delivery is queued; a failed send never removes the in-app alert
    }
  }
  return n;
}

export async function resolveAlerts(q: Queryable, assetId: string, kinds: string[], keepDue?: string | null) {
  await q.query(
    `UPDATE alerts SET state='resolved', resolved_at=now()
     WHERE asset_id=$1 AND kind = ANY($2::text[]) AND state <> 'resolved'
       AND ($3::date IS NULL OR due_date IS DISTINCT FROM $3::date)`, [assetId, kinds, keepDue ?? null]);
}

const sev = (days: number) => (days <= 3 ? "critical" : days <= 15 ? "high" : days <= 30 ? "medium" : "low");
const dayDiff = (a: string, b: string) => Math.round((Date.parse(a + "T00:00:00Z") - Date.parse(b + "T00:00:00Z")) / 86400000);

/** Idempotent scan: generates at most one alert per asset / expiry date / threshold / recipient / level. */
export async function runAlertScan(q: Queryable, today: string) {
  const cfgs = new Map<string, any>(); const cfgFor = async (c: string | null) => { const k = c ?? ""; if (!cfgs.has(k)) cfgs.set(k, await getAlertSettings(q, c)); return cfgs.get(k); }; const out = { expiry: 0, maintenance: 0, escalated: 0 };
  const assets = await q.query<any>(
    `SELECT a.id, a.asset_no, a.name, a.org_unit_id, a.owner_id, a.custodian_id, to_char(a.expiry_date,'YYYY-MM-DD') AS expiry, o.client_id AS client_id
     FROM assets a JOIN org_units o ON o.id=a.org_unit_id WHERE a.lifecycle IN ('active','suspended','transferred') AND a.expiry_date IS NOT NULL`);
  for (const a of assets.rows) {
    const days = dayDiff(a.expiry, today);
    let t: number | null = null;
    if (days < 0) t = -1; else t = (await cfgFor(a.client_id)).thresholds.find((x: number) => days <= x) ?? null;
    if (t === null) continue;
    let recips = [a.owner_id, a.custodian_id].filter(Boolean) as string[];
    if (!recips.length) recips = (await usersWithRolesAt(q, ["dept_admin", "country_admin"], a.org_unit_id)).map((u) => u.id);
    const kind = t === -1 ? "expired" : "expiry";
    const msg = t === -1 ? `${a.asset_no} ${a.name} expired on ${a.expiry}`
      : days === 0 ? `${a.asset_no} ${a.name} expires today` : `${a.asset_no} ${a.name} expires in ${days} day${days === 1 ? "" : "s"} (${a.expiry})`;
    const base = `expiry:${a.id}:${a.expiry}:${t}`;
    const n = await createAlert(q, { assetId: a.id, kind, severity: t === -1 ? "critical" : sev(days), message: msg, recipientIds: recips, dedupeBase: base, dueDate: a.expiry });
    out.expiry += n;
    if (n) { // supersede looser-threshold alerts for the same expiry date
      await q.query(`UPDATE alerts SET state='resolved', resolved_at=now() WHERE asset_id=$1 AND kind IN ('expiry','expired') AND due_date=$2::date AND state<>'resolved' AND dedupe_key NOT LIKE $3`, [a.id, a.expiry, base + ":%"]);
    }
  }
  const maint = await q.query<any>(
    `SELECT DISTINCT ON (w.asset_id) w.asset_id, to_char(w.next_due,'YYYY-MM-DD') AS next_due, a.asset_no, a.name, a.owner_id, a.custodian_id, a.org_unit_id
     FROM work_records w JOIN assets a ON a.id = w.asset_id WHERE a.lifecycle IN ('active','suspended') AND w.next_due IS NOT NULL
     ORDER BY w.asset_id, w.performed_at DESC`);
  for (const m of maint.rows) {
    if (dayDiff(m.next_due, today) >= 0) continue;
    const recips = [m.owner_id, m.custodian_id].filter(Boolean) as string[];
    out.maintenance += await createAlert(q, { assetId: m.asset_id, kind: "maintenance_overdue", severity: "high",
      message: `${m.asset_no} ${m.name}: inspection / maintenance overdue since ${m.next_due}`, recipientIds: recips,
      dedupeBase: `maint:${m.asset_id}:${m.next_due}`, dueDate: m.next_due });
  }
  for (let lvl = 0; lvl < 2; lvl++) {
    const stale = await q.query<any>(
      `SELECT al.*, to_char(al.due_date,'YYYY-MM-DD') AS due_str, a.org_unit_id, a.asset_no, ou.client_id AS client_id FROM alerts al JOIN assets a ON a.id = al.asset_id JOIN org_units ou ON ou.id=a.org_unit_id
       WHERE al.state='new' AND al.level=$1 AND al.created_at::date <= ($2::date - $3::int) AND (al.snoozed_until IS NULL OR al.snoozed_until < now()) AND al.kind IN ('expiry','expired','maintenance_overdue','compliance','work_overdue','low_stock','storage_conflict','storage_limit')`,
      [lvl, today, 1]);
    for (const s of stale.rows) {
      if (dayDiff(today, s.created_at instanceof Date ? s.created_at.toISOString().slice(0, 10) : String(s.created_at).slice(0, 10)) < (await cfgFor(s.client_id)).escalateAfterDays[lvl]) continue;
      const roles = lvl === 0 ? ["dept_admin", "country_admin"] : ["country_admin", "compliance", "global_admin"];
      const rs = await usersWithRolesAt(q, roles, s.org_unit_id);
      out.escalated += await createAlert(q, { assetId: s.asset_id, kind: s.kind, severity: s.severity,
        message: `ESCALATED (L${lvl + 1}): ${s.message}`, recipientIds: rs.map((r) => r.id), dedupeBase: `esc:${s.id}`, dueDate: s.due_str ?? null, level: lvl + 1 });
    }
  }
  return out;
}
