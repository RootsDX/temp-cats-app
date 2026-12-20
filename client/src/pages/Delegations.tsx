import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import { Card, Empty, Field, localISO } from "../ui";

const today = () => localISO(); const plus = (n: number) => localISO(new Date(Date.now() + n * 86400000));
/** Temporary cover (IAM-009): hand a role you hold to a colleague for up to 30 days; it ends by itself. */
export default function Delegations() {
  const { me, toast } = useApp(); const [rows, setRows] = useState<any[]>([]); const [people, setPeople] = useState<any[]>([]);
  const mine = (me?.assignments ?? []).filter((a: any) => ["approver", "compliance", "custodian"].includes(a.role));
  const [f, setF] = useState({ toUserId: "", role: "", scopeUnitId: "", startsOn: today(), endsOn: plus(7), reason: "" });
  const load = useCallback(() => api<any[]>("/delegations").then(setRows).catch(() => {}), []);
  useEffect(() => { void load(); api<any[]>("/delegations/candidates").then(setPeople).catch(() => {}); }, [load]);
  const pick = (v: string) => { const a: any = mine[Number(v)]; setF({ ...f, role: a?.role ?? "", scopeUnitId: a?.scopeUnitId ?? "" }); };
  return <>
    <h2>Cover for leave</h2>
    <Card title="Delegate a role">
      {mine.length === 0 ? <Empty>You hold no role that can be delegated (Approver, Compliance officer or Custodian). Ask your administrator to grant cover.</Empty> :
        <form className="form inline" onSubmit={async (e) => { e.preventDefault(); try { await api("/delegations", { method: "POST", body: f }); toast("Cover arranged. They will be emailed and must sign in again."); setF({ ...f, reason: "", toUserId: "" }); await load(); } catch (x: any) { toast(x.message, "err"); } }}>
          <Field label="Role to hand over"><select required defaultValue="" onChange={(e) => pick(e.target.value)}><option value="" disabled>Choose…</option>{mine.map((a: any, i: number) => <option key={i} value={i}>{a.roleLabel} · {a.scopeName}</option>)}</select></Field>
          <Field label="Covering colleague"><select required value={f.toUserId} onChange={(e) => setF({ ...f, toUserId: e.target.value })}><option value="">Choose…</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.email})</option>)}</select></Field>
          <Field label="From"><input type="date" required min={today()} value={f.startsOn} onChange={(e) => setF({ ...f, startsOn: e.target.value })} /></Field>
          <Field label="Until (max 30 days)"><input type="date" required min={f.startsOn} value={f.endsOn} onChange={(e) => setF({ ...f, endsOn: e.target.value })} /></Field>
          <Field label="Reason"><input required minLength={5} maxLength={300} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="e.g. Annual leave" /></Field>
          <button className="btn primary" disabled={!f.role}>Arrange cover</button></form>}
      <p className="muted">The colleague gets the same access in the same unit for these dates only. You keep yours. You cannot delegate a role that was itself delegated to you.</p>
    </Card>
    <Card title="Delegations">{rows.length === 0 ? <Empty>Nothing yet.</Empty> : <table><thead><tr><th>Role</th><th>From</th><th>To</th><th>Dates</th><th>State</th><th /></tr></thead><tbody>{rows.map((r) => <tr key={r.id}>
      <td>{r.roleLabel}<small>{r.unit} · {r.reason}</small></td><td>{r.fromName}{r.mine ? " (you)" : ""}</td><td>{r.toName}{r.forMe ? " (you)" : ""}</td><td>{r.startsOn} to {r.endsOn}</td><td><span className={`badge ${r.status === "active" ? "ok" : "muted"}`}>{r.status}</span></td>
      <td>{r.canRevoke && <button className="btn danger" onClick={async () => { if (!confirm("End this cover now?")) return; try { await api(`/delegations/${r.id}`, { method: "DELETE" }); toast("Cover ended."); await load(); } catch (x: any) { toast(x.message, "err"); } }}>End now</button>}</td></tr>)}</tbody></table>}</Card>
  </>;
}
