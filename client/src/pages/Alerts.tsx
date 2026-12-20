import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useApp } from "../ctx";
import { cachedGet } from "../offline";
import { Badge, Empty, Stale, fmtDate, label } from "../ui";

export default function Alerts() {
  const { me, toast, online } = useApp(); const [rows, setRows] = useState<any[] | null>(null); const [stale, setStale] = useState<string>(); const [show, setShow] = useState("open");
  const admin = me!.assignments.some((a) => ["global_admin", "country_admin", "dept_admin"].includes(a.role)); const [all, setAll] = useState(admin); // administrators see everyone's alerts first; they rarely have their own
  const [group, setGroup] = useState(false); const [snoozed, setSnoozed] = useState<"" | "include" | "only">(""); const [assignFor, setAssignFor] = useState<any>(null); const [people, setPeople] = useState<any[]>([]); const [pick, setPick] = useState(""); const [note, setNote] = useState("");
  const query = [all && "all=true", group && "group=asset", snoozed && `snoozed=${snoozed}`].filter(Boolean).join("&");
  const load = useCallback(() => cachedGet<any[]>(`/alerts${query ? "?" + query : ""}`, me!.id).then((r) => { setRows(r.data); setStale(r.stale); }).catch((e) => toast(e.message, "err")), [me, query, toast]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (assignFor) api<any[]>(`/users?unitId=${assignFor.orgUnitId}`).then(setPeople).catch(() => setPeople([])); }, [assignFor]);
  if (!rows) return <p>Loading…</p>;
  const act = async (fn: () => Promise<any>, ok?: string) => { try { await fn(); if (ok) toast(ok); setAssignFor(null); await load(); } catch (e: any) { toast(e.message, "err"); } };
  const open = (a: any) => (show === "open" ? a.state !== "resolved" : show === "new" ? a.state === "new" : true);
  const flat: any[] = group ? rows.flatMap((g) => g.alerts) : rows;
  const list = flat.filter(open);
  const snoozedNow = (a: any) => a.snoozedUntil && new Date(a.snoozedUntil) > new Date();
  const buttons = (a: any) => online && a.state !== "resolved" && <span className="row">
    {a.state === "new" && <button className="btn" onClick={() => act(() => api(`/alerts/${a.id}/ack`, { method: "POST" }))}>Acknowledge</button>}
    {snoozedNow(a) ? <button className="btn" onClick={() => act(() => api(`/alerts/${a.id}/unsnooze`, { method: "POST" }), "Alert is active again.")}>Wake</button>
      : <button className="btn" onClick={() => { const max = a.severity === "critical" ? 3 : 14; const d = Number(prompt(`Snooze for how many days? (1 to ${max})`, "1")); if (!d) return; const reason = prompt("Why are you snoozing it?"); if (reason) void act(() => api(`/alerts/${a.id}/snooze`, { method: "POST", body: { days: d, reason } }), `Snoozed for ${d} day${d === 1 ? "" : "s"}.`); }}>Snooze</button>}
    <button className="btn" onClick={() => { setAssignFor(a); setPick(""); setNote(""); }}>Assign</button></span>;
  const tr = (a: any) => <tr key={a.id}>
    <td><Badge v={a.severity} /></td>
    <td><Link to={`/assets/${a.assetId}`}>{a.message}</Link><small>{label(a.kind)} · {fmtDate(a.createdAt)}{a.assigneeName ? ` · assigned to ${a.assigneeName}${a.assignedNote ? `: ${a.assignedNote}` : ""}` : ""}{snoozedNow(a) ? ` · snoozed until ${fmtDate(a.snoozedUntil)} (${a.snoozeReason})` : ""}</small></td>
    <td>{fmtDate(a.dueDate)}</td><td>{a.level > 0 ? `Escalated L${a.level}` : "—"}</td>{all && <td>{a.recipientName}</td>}<td><Badge v={a.state} /></td><td>{buttons(a)}</td></tr>;
  const head = <thead><tr><th>Severity</th><th>Alert</th><th>Due</th><th>Level</th>{all && <th>To</th>}<th>State</th><th /></tr></thead>;
  return (
    <>
      <div className="head"><h2>Alerts</h2><div className="row">
        <select value={show} onChange={(e) => setShow(e.target.value)} aria-label="Filter"><option value="open">Open</option><option value="new">Unacknowledged</option><option value="all">All incl. resolved</option></select>
        <select value={snoozed} onChange={(e) => setSnoozed(e.target.value as any)} aria-label="Snoozed alerts"><option value="">Hide snoozed</option><option value="include">Include snoozed</option><option value="only">Only snoozed</option></select>
        <label className="check"><input type="checkbox" checked={group} onChange={(e) => setGroup(e.target.checked)} /> Group by asset</label>
        {admin && <label className="check"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Everyone's alerts</label>}</div></div>
      <Stale at={stale} />
      {assignFor && <div className="card"><h3>Assign: {assignFor.message}</h3><div className="form inline">
        <label>Assign to<select value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Choose a person…</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label>Note<input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="What do you need them to do?" /></label>
        <button className="btn primary" disabled={!pick} onClick={() => act(() => api(`/alerts/${assignFor.id}/assign`, { method: "POST", body: { userId: pick, note: note || undefined } }), "Assigned. They have been notified.")}>Assign</button>
        {assignFor.assigneeId && <button className="btn" onClick={() => act(() => api(`/alerts/${assignFor.id}/assign`, { method: "POST", body: { userId: null } }), "Assignment removed.")}>Remove assignment</button>}
        <button className="btn" onClick={() => setAssignFor(null)}>Cancel</button></div></div>}
      {list.length === 0 ? <Empty>No alerts. Expiry alerts appear at 90, 60, 30, 15, 10 and 3 days, 24 hours and on the expiry date.</Empty> : group ?
        rows.map((g) => { const items = g.alerts.filter(open); if (!items.length) return null; return <div className="card" key={g.assetId}><h3><Link to={`/assets/${g.assetId}`}>{g.assetNo} {g.assetName}</Link> <Badge v={g.worst} /> <small>{items.length} open</small></h3><div className="tablewrap"><table className="list">{head}<tbody>{items.map(tr)}</tbody></table></div></div>; }) :
        <div className="tablewrap"><table className="list">{head}<tbody>{list.map(tr)}</tbody></table></div>}
    </>
  );
}
