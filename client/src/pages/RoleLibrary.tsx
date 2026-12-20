import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useApp } from "../ctx";
import { Card } from "../ui";
import { Icon } from "../components/Icons";

/** A plain-language reference for every role, so the right one is chosen when adding a user. */
export default function RoleLibrary() {
  const { toast } = useApp(); const [d, setD] = useState<any>(null); const [view, setView] = useState<"cards" | "matrix">("cards"); const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { api<any>("/admin/role-library").then(setD).catch((e) => toast(e.message, "err")); }, [toast]);
  if (!d) return <span className="spinner" aria-label="Loading" />;
  return <>
    <div className="head"><h2>Role library</h2><div className="seg" role="tablist" aria-label="View">{(["cards", "matrix"] as const).map((v) => <button key={v} role="tab" aria-selected={view === v} className={view === v ? "on" : ""} onClick={() => setView(v)}>{v === "cards" ? "Roles" : "Compare"}</button>)}</div></div>
    <p className="muted">What each role is for and exactly what it allows. Choose a role when you <Link to="/admin/users">add a user</Link>; a role applies to the organisational unit you pick and everything beneath it.</p>
    {view === "cards" ? <div className="rolegrid">{d.roles.map((r: any, i: number) => <Card key={r.id} title={r.label}><div className="rolecard" style={{ animationDelay: `${i * 50}ms` }}>
      <p>{r.summary}</p><small>Typically: {r.typical}</small>
      <div className="rolemeta"><span><Icon name="users" size={16} />{r.people} {r.people === 1 ? "person" : "people"}</span><span><Icon name="shield" size={16} />{r.permissions.length} permissions</span></div>
      <button className="linkbtn" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? "Hide what it allows" : "Show what it allows"}</button>
      {open === r.id && <ul className="ticks">{r.permissions.map((p: any) => <li key={p.id}>{p.label}</li>)}</ul>}</div></Card>)}</div>
    : <Card title="Permissions by role"><div className="tablewrap"><table className="list permmatrix"><thead><tr><th>Permission</th>{d.roles.map((r: any) => <th key={r.id} className="c">{r.label}</th>)}</tr></thead><tbody>
      {d.permissions.map((p: any) => <tr key={p.id}><td>{p.label}</td>{d.roles.map((r: any) => <td key={r.id} className="c">{r.permissions.some((x: any) => x.id === p.id) ? <span className="yes" aria-label="Allowed"><Icon name="check" size={16} /></span> : <span className="no" aria-label="Not allowed">–</span>}</td>)}</tr>)}</tbody></table></div></Card>}
  </>;
}
