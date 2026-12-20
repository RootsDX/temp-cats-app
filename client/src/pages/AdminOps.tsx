import { Link } from "react-router-dom";
import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import { Card, Empty, Field, label } from "../ui";
const Badge = ({ tone, children }: { tone: "good" | "warn" | "bad"; children: React.ReactNode }) => <span className={`badge ${tone === "good" ? "ok" : tone}`}>{children}</span>;

const ROLES = ["global_admin", "country_admin", "dept_admin", "custodian", "compliance", "approver", "auditor"];
function Flags({ countries }: { countries: any[] }) {
  const { toast } = useApp(); const [rows, setRows] = useState<any[]>([]);
  const load = useCallback(() => api<any[]>("/admin/flags").then(setRows).catch((e) => toast(e.message, "err")), [toast]);
  useEffect(() => { void load(); }, [load]);
  const save = async (f: any, patch: any) => { try { await api(`/admin/flags/${f.key}`, { method: "PUT", body: { enabled: f.enabled, countryIds: f.countryIds, roles: f.roles, ...patch } }); await load(); toast("Saved. People see it the next time they sign in or refresh."); } catch (e: any) { toast(e.message, "err"); } };
  return <Card title="Feature flags">
    <p className="muted">Switch features on or off for everyone, or limit them to chosen countries or roles. “Server” flags are enforced by the server; “screen” flags hide the menu entry or tab.</p>
    <table><thead><tr><th>Feature</th><th>On</th><th>Only in countries</th><th>Only for roles</th></tr></thead><tbody>{rows.map((f) => <tr key={f.key}>
      <td>{f.description}<small><code>{f.key}</code> · {f.enforced === "server" ? "server" : "screen"}</small></td>
      <td><input type="checkbox" checked={f.enabled} aria-label={`${f.key} on`} onChange={(e) => save(f, { enabled: e.target.checked })} /></td>
      <td><select multiple size={Math.min(4, Math.max(2, countries.length))} aria-label={`${f.key} countries`} value={f.countryIds} onChange={(e) => save(f, { countryIds: [...e.target.selectedOptions].map((o) => o.value) })}>{countries.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select><small>None selected = all</small></td>
      <td><select multiple size={4} aria-label={`${f.key} roles`} value={f.roles} onChange={(e) => save(f, { roles: [...e.target.selectedOptions].map((o) => o.value) })}>{ROLES.map((r) => <option key={r} value={r}>{label(r)}</option>)}</select></td></tr>)}</tbody></table></Card>;
}
const T = ({ rows, k, label }: { rows: any[]; k: string; label: string }) => rows.length === 0 ? <p className="muted">Nothing in this period.</p> :
  <table><thead><tr><th>{label}</th><th>Total</th><th>Synced</th><th>Failed</th><th>Conflicts</th><th>Fail rate</th></tr></thead><tbody>{rows.map((r) => <tr key={r[k]}><td>{r[k]}{r.last && <small>last {new Date(r.last).toLocaleString()}</small>}</td><td>{r.total}</td><td>{r.synced + r.resolved}</td><td>{r.failed + r.quarantined}</td><td>{r.conflict}</td><td><Badge tone={r.failRate >= 20 ? "bad" : r.failRate >= 5 ? "warn" : "good"}>{r.failRate}%</Badge></td></tr>)}</tbody></table>;
function SyncHealth() {
  const { toast } = useApp(); const [days, setDays] = useState(7); const [h, setH] = useState<any>(null);
  useEffect(() => { api<any>(`/admin/sync-health?days=${days}`).then(setH).catch((e) => toast(e.message, "err")); }, [days, toast]);
  if (!h) return <Card title="Sync health"><p>Loading…</p></Card>;
  return <Card title="Sync health" actions={<select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period"><option value={1}>Last day</option><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option></select>}>
    <p><b>{h.totals.total}</b> transactions · <b>{h.totals.failed + h.totals.quarantined}</b> failed · <b>{h.totals.conflict}</b> conflicts · fail rate <Badge tone={h.totals.failRate >= 20 ? "bad" : h.totals.failRate >= 5 ? "warn" : "good"}>{h.totals.failRate}%</Badge></p>
    <h4>By country</h4><T rows={h.byCountry} k="country" label="Country" /><h4>By site</h4><T rows={h.bySite} k="site" label="Site" />
    <h4>By browser</h4><T rows={h.byBrowser} k="browser" label="Browser" /><h4>By device</h4><T rows={h.byDevice} k="device" label="Device" />
    <h4>Oldest unresolved</h4>{h.oldestUnresolved.length === 0 ? <Empty>Nothing waiting.</Empty> : <table><thead><tr><th>Who</th><th>What</th><th>State</th><th>Waiting</th></tr></thead><tbody>{h.oldestUnresolved.map((r: any) => <tr key={r.clientTxId}><td>{r.email}<small>{r.browser}{r.device ? ` · ${r.device}` : ""}</small></td><td>{r.action}<small>{r.error}</small></td><td>{r.state}</td><td>{r.ageDays} d</td></tr>)}</tbody></table>}</Card>;
}
export default function AdminOps() {
  const { me } = useApp(); const [countries, setCountries] = useState<any[]>([]); const isGlobal = me?.assignments.some((a) => a.role === "global_admin");
  useEffect(() => { if (isGlobal) api<any[]>("/admin/countries").then((r) => setCountries(r.map((c: any) => ({ id: c.id, name: c.name })))).catch(() => {}); }, [isGlobal]);
  return <><h2>Operations</h2><SyncHealth />{isGlobal && <Card title="Assistant and exchange rates"><p>The CATS Assistant refresh, language-model key and exchange rates now have their own pages under <b>Configuration</b>.</p><div className="row"><Link className="btn" to="/admin/assistant">CATS Assistant</Link><Link className="btn" to="/admin/currency">Exchange rates</Link></div></Card>}{isGlobal && <Flags countries={countries} />}</>;
}
