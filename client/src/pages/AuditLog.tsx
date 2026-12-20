import { useEffect, useState } from "react";
import { api, download, qs } from "../api";
import { ExportMenu } from "./AdminUsers";
import { useApp } from "../ctx";
import { Card, Empty } from "../ui";

export default function AuditLog() {
  const [f, setF] = useState({ action: "", actor: "", from: "", to: "" }); const [rows, setRows] = useState<any[] | null>(null); const [err, setErr] = useState(""); const [open, setOpen] = useState<number | null>(null);
  const { can, toast } = useApp();
  const run = () => api<any[]>("/audit" + qs(f)).then((r) => { setRows(r); setErr(""); }).catch((e) => setErr(e.message));
  useEffect(() => { void run(); }, []);
  return (
    <>
      <div className="head"><h2>Audit log</h2>{can("export") && <ExportMenu onPick={(fmt) => download("/audit/export" + qs({ ...f, format: fmt })).catch((e) => toast(e.message, "err"))} />}</div>
      <Card><form className="filters" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <input placeholder="Action contains…" value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })} /><input placeholder="Actor email…" value={f.actor} onChange={(e) => setF({ ...f, actor: e.target.value })} />
        <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} aria-label="From" /><input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} aria-label="To" /><button className="btn primary">Search</button></form></Card>
      {err && <div className="banner bad">{err}</div>}
      {rows && (rows.length === 0 ? <Empty>No matching events.</Empty> : <div className="tablewrap"><table className="list"><thead><tr><th>When</th><th>Actor</th><th>Source</th><th>Action</th><th>Object</th><th /></tr></thead><tbody>{rows.map((r) => <>
        <tr key={r.id}><td>{new Date(r.at).toLocaleString()}</td><td>{r.actorEmail}</td><td>{r.source}</td><td>{r.action}</td><td><small>{r.objectType} {r.objectId?.slice(0, 8)}</small></td><td><button className="link" onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? "Hide" : "Detail"}</button></td></tr>
        {open === r.id && <tr key={r.id + "d"}><td colSpan={6}><pre>{JSON.stringify({ reason: r.reason, before: r.before, after: r.after }, null, 2)}</pre></td></tr>}</>)}</tbody></table></div>)}
      <p className="muted">Showing the latest 300 matching events. The log is append-only; no user can edit or delete entries.</p>
    </>
  );
}
