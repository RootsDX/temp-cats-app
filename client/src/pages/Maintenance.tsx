import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, qs } from "../api";
import { useApp } from "../ctx";
import { Badge, Card, Empty, Field, fmtDate, label } from "../ui";

export default function Maintenance() {
  const { toast, can } = useApp(); const [tab, setTab] = useState<"orders" | "plans">("orders"); const [f, setF] = useState({ status: "", mine: "", overdue: "" });
  const [orders, setOrders] = useState<any[] | null>(null); const [plans, setPlans] = useState<any[]>([]); const [done, setDone] = useState<{ id: string } | null>(null);
  const load = useCallback(() => { api<any[]>("/work-orders" + qs(f)).then(setOrders).catch((e) => toast(e.message, "err")); api<any[]>("/maintenance/plans").then(setPlans).catch(() => {}); }, [f, toast]);
  useEffect(() => { void load(); }, [load]);
  const act = async (fn: () => Promise<any>, ok: string) => { try { await fn(); toast(ok); await load(); } catch (e: any) { toast(e.message, "err"); } };
  return (
    <>
      <h2>Maintenance</h2>
      <div className="tabs"><button className={tab === "orders" ? "on" : ""} onClick={() => setTab("orders")}>Work orders</button><button className={tab === "plans" ? "on" : ""} onClick={() => setTab("plans")}>Recurring plans</button></div>
      {tab === "orders" && <>
        <div className="filters"><select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} aria-label="Status"><option value="">Any status</option>{["open", "in_progress", "completed", "cancelled"].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
          <label className="check"><input type="checkbox" checked={f.mine === "true"} onChange={(e) => setF({ ...f, mine: e.target.checked ? "true" : "" })} /> Assigned to me</label>
          <label className="check"><input type="checkbox" checked={f.overdue === "true"} onChange={(e) => setF({ ...f, overdue: e.target.checked ? "true" : "" })} /> Overdue only</label></div>
        {!orders ? <p>Loading…</p> : orders.length === 0 ? <Empty>No work orders. Plans create them automatically ahead of the due date; add one from an asset's Activity tab.</Empty> :
          <div className="tablewrap"><table className="list"><thead><tr><th>Work order</th><th>Asset</th><th>Priority</th><th>Due</th><th>Assignee</th><th>Status</th><th /></tr></thead><tbody>{orders.map((o) => <>
            <tr key={o.id}><td><b>{o.title}</b><small>{label(o.kind)}{o.planId ? " · from plan" : ""}</small></td><td><Link to={`/assets/${o.assetId}`}>{o.assetName}</Link><small>{o.assetNo}</small></td><td><Badge v={o.priority} /></td>
              <td className={o.overdue ? "txt-bad" : ""}>{fmtDate(o.dueDate)}{o.overdue && <small>overdue</small>}</td><td>{o.assigneeName ?? "—"}</td><td><Badge v={o.status} />{o.outcome && <small>{o.outcome}</small>}</td>
              <td className="row wrap">{o.status === "open" && <button className="btn" onClick={() => act(() => api(`/work-orders/${o.id}/start`, { method: "POST" }), "Started.")}>Start</button>}
                {["open", "in_progress"].includes(o.status) && <button className="btn primary" onClick={() => setDone({ id: o.id })}>Complete</button>}
                {["open", "in_progress"].includes(o.status) && can("maintenance.manage") && <button className="btn" onClick={() => { const r = prompt("Reason for cancelling?"); if (r) void act(() => api(`/work-orders/${o.id}/cancel`, { method: "POST", body: { reason: r } }), "Cancelled."); }}>Cancel</button>}</td></tr>
            {done?.id === o.id && <tr key={o.id + "d"}><td colSpan={7}><CompleteForm orderId={o.id} onClose={() => setDone(null)} onSave={(body) => act(() => api(`/work-orders/${o.id}/complete`, { method: "POST", body }), "Work order completed.").then(() => setDone(null))} /></td></tr>}</>)}</tbody></table></div>}</>}
      {tab === "plans" && <Card title="Recurring plans">{plans.length === 0 ? <Empty>No plans yet. Open an asset → Activity → Add recurring plan.</Empty> : <table><thead><tr><th>Plan</th><th>Asset</th><th>Every</th><th>Next due</th><th>Assignee</th><th /></tr></thead><tbody>{plans.map((p) => <tr key={p.id} className={p.active ? "" : "dim"}>
        <td><b>{p.title}</b><small>{label(p.kind)}</small></td><td><Link to={`/assets/${p.assetId}`}>{p.assetName}</Link></td><td>{p.intervalDays} days</td><td>{fmtDate(p.nextDue)}{p.hasOpenOrder && <small>work order open</small>}</td><td>{p.assigneeName ?? "Custodian"}</td>
        <td>{can("maintenance.manage") && <button className="btn" onClick={() => act(() => api(`/maintenance/plans/${p.id}`, { method: "PATCH", body: { active: !p.active } }), p.active ? "Plan paused." : "Plan resumed.")}>{p.active ? "Pause" : "Resume"}</button>}</td></tr>)}</tbody></table>}
        <p className="muted">A work order is created automatically {7} days (configurable in Alert rules) before each due date. Completing it records the inspection and moves the plan forward by its interval.</p></Card>}
    </>
  );
}

function CompleteForm({ onSave, onClose }: { orderId: string; onSave: (b: { outcome: string; condition: string; notes?: string }) => unknown; onClose: () => void }) {
  const [v, setV] = useState({ outcome: "pass", condition: "operational", notes: "" });
  return (
    <form className="form inline" onSubmit={(e) => { e.preventDefault(); void onSave({ outcome: v.outcome, condition: v.condition, notes: v.notes || undefined }); }}>
      <Field label="Outcome"><select value={v.outcome} onChange={(e) => setV({ ...v, outcome: e.target.value })}><option value="pass">Pass</option><option value="fail">Fail</option><option value="needs_action">Needs action</option></select></Field>
      <Field label="Condition now"><select value={v.condition} onChange={(e) => setV({ ...v, condition: e.target.value })}>{["operational", "restricted", "under_maintenance", "out_of_service", "damaged"].map((c) => <option key={c} value={c}>{label(c)}</option>)}</select></Field>
      <Field label={v.outcome === "pass" ? "Notes" : "Notes *"}><input value={v.notes} required={v.outcome !== "pass"} onChange={(e) => setV({ ...v, notes: e.target.value })} /></Field>
      <div className="row"><button className="btn primary">Save</button><button type="button" className="btn" onClick={onClose}>Close</button></div>
    </form>
  );
}
