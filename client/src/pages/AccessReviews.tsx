import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import { Badge, Card, Empty, Field, localISO } from "../ui";

const plus = (n: number) => localISO(new Date(Date.now() + n * 86400000));
/** Periodic access review: confirm or remove every role in a unit. Nobody reviews their own access. */
export default function AccessReviews() {
  const { toast } = useApp(); const [rows, setRows] = useState<any[]>([]); const [units, setUnits] = useState<any[]>([]); const [open, setOpen] = useState<any>(null);
  const [f, setF] = useState({ name: "", scopeUnitId: "", dueDate: plus(30) });
  const load = useCallback(() => api<any[]>("/admin/access-reviews").then(setRows).catch(() => {}), []);
  const show = useCallback((id: string) => api<any>(`/admin/access-reviews/${id}`).then(setOpen).catch((e) => toast(e.message)), [toast]);
  useEffect(() => { void load(); api<any>("/admin/org").then((o) => setUnits((Array.isArray(o) ? o : o.units ?? []).filter((x: any) => x.status !== "deactivated" && x.active !== false))).catch(() => {}); }, [load]);
  const act = async (fn: () => Promise<any>, ok: string) => { try { await fn(); toast(ok); await load(); if (open) await show(open.id); } catch (e: any) { toast(e.message); } };
  const decide = (it: any, decision: "keep" | "revoke") => act(() => api(`/admin/access-reviews/${open.id}/items/${it.id}`, { method: "PUT", body: { decision } }), decision === "keep" ? "Marked to keep." : "Marked for removal.");
  if (open) { const pending = open.items.filter((i: any) => i.decision === "pending").length;
    return <>
      <div className="head"><h2>{open.name}</h2><button className="btn" onClick={() => { setOpen(null); void load(); }}>Back to reviews</button></div>
      <Card title={`${open.items.length} role assignments`} actions={open.status === "open" && <button className="btn primary" disabled={pending > 0} title={pending ? `${pending} still to decide` : ""} onClick={() => confirm("Close the review? Roles marked for removal are removed now and those people are signed out.") && act(() => api(`/admin/access-reviews/${open.id}/close`, { method: "POST", body: {} }), "Review closed.")}>Close review</button>}>
        <p className="muted">{open.status === "closed" ? "This review is closed." : `${pending} to decide. Due ${open.dueDate}. Roles marked for removal are removed when you close the review.`}</p>
        <div className="tablewrap"><table className="list"><thead><tr><th>Person</th><th>Role</th><th>Unit</th><th>Decision</th><th /></tr></thead><tbody>{open.items.map((i: any) => <tr key={i.id}>
          <td><b>{i.userName}</b>{i.mine && " (you)"}<small>{i.userEmail}</small></td><td>{i.roleLabel}</td><td>{i.scopeName}</td>
          <td>{i.decision === "pending" ? <Badge v="pending" /> : <span className={`badge ${i.decision === "keep" ? "ok" : "bad"}`}>{i.decision === "keep" ? "Keep" : i.applied ? "Removed" : "Remove"}</span>}{i.decidedBy && <small>{i.decidedBy}</small>}</td>
          <td className="acts">{open.status === "open" && (i.mayDecide ? <><button className="btn" onClick={() => decide(i, "keep")}>Keep</button><button className="btn danger" onClick={() => decide(i, "revoke")}>Remove</button></> : <small>{i.mine ? "Another administrator decides" : "Global Admin decides"}</small>)}</td></tr>)}</tbody></table></div>
      </Card></>; }
  return <>
    <h2>Access reviews</h2>
    <Card title="Start a review">
      <form className="form inline" onSubmit={(e) => { e.preventDefault(); void act(() => api("/admin/access-reviews", { method: "POST", body: f }), "Review started."); }}>
        <Field label="Name"><input required minLength={3} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Nigeria Q1 access review" /></Field>
        <Field label="Unit (and everything below it)"><select required value={f.scopeUnitId} onChange={(e) => setF({ ...f, scopeUnitId: e.target.value })}><option value="">Choose…</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
        <Field label="Due"><input type="date" required min={plus(0)} value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
        <button className="btn primary">Start review</button></form>
      <p className="muted">Lists every role assignment in the unit. For each, confirm it is still needed or remove it. You cannot decide your own access, and only a Global Admin reviews Global and Country Admin roles. Temporary cover is not included because it ends by itself.</p>
    </Card>
    <Card title="Reviews">{rows.length === 0 ? <Empty>No reviews yet. Run one every quarter or after a reorganisation.</Empty> : <div className="tablewrap"><table className="list"><thead><tr><th>Review</th><th>Unit</th><th>Progress</th><th>Due</th><th>Status</th><th /></tr></thead><tbody>{rows.map((r) => <tr key={r.id}>
      <td><b>{r.name}</b><small>Started {r.startedOn}</small></td><td>{r.scopeName}</td><td>{r.items - r.pending} of {r.items} decided{r.revoke ? ` · ${r.revoke} to remove` : ""}</td><td>{r.dueDate}</td>
      <td>{r.overdue ? <span className="badge bad">Overdue</span> : <Badge v={r.status} />}</td><td><button className="btn" onClick={() => void show(r.id)}>{r.status === "open" ? "Continue" : "View"}</button></td></tr>)}</tbody></table></div>}</Card>
  </>;
}
