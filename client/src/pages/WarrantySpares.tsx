import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useApp } from "../ctx";
import { Badge, Card, Empty, Field, fmtDate } from "../ui";

/** Warranty details and compatible spare parts for one asset (MNT-007). */
export default function WarrantySpares({ a, reload }: { a: any; reload: () => void }) {
  const { can, toast, online } = useApp(); const [parts, setParts] = useState<any[]>([]); const [all, setAll] = useState<any[]>([]); const [edit, setEdit] = useState(false);
  const [w, setW] = useState({ warrantyEnd: a.warrantyEnd ?? "", provider: a.warrantyProvider ?? "", reference: a.warrantyRef ?? "" }); const [pick, setPick] = useState(""); const [qty, setQty] = useState("1");
  const load = useCallback(() => { if (!online) return; api<any[]>(`/assets/${a.id}/spares`).then(setParts).catch(() => {}); }, [a.id, online]);
  useEffect(() => { load(); if (online) api<any[]>("/spares").then(setAll).catch(() => {}); }, [load, online]);
  const run = async (fn: () => Promise<any>, ok: string) => { try { await fn(); toast(ok); setEdit(false); load(); reload(); } catch (e: any) { toast(e.message, "err"); } };
  const left = a.warrantyEnd ? Math.ceil((new Date(a.warrantyEnd + "T00:00:00").getTime() - Date.now()) / 86400000) : null;
  return (<>
    <Card title="Warranty" actions={can("asset.edit") && online && <button className="btn" onClick={() => setEdit(!edit)}>{a.warrantyEnd ? "Change" : "Record warranty"}</button>}>
      {edit && <form className="form inline" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/assets/${a.id}/warranty`, { method: "PUT", body: { warrantyEnd: w.warrantyEnd || null, provider: w.provider || null, reference: w.reference || null } }), "Warranty saved."); }}>
        <Field label="Warranty ends"><input type="date" value={w.warrantyEnd} onChange={(e) => setW({ ...w, warrantyEnd: e.target.value })} /></Field>
        <Field label="Provider"><input value={w.provider} onChange={(e) => setW({ ...w, provider: e.target.value })} /></Field><Field label="Reference"><input value={w.reference} onChange={(e) => setW({ ...w, reference: e.target.value })} /></Field>
        <button className="btn primary">Save</button><small>Leave the date empty to remove the warranty.</small></form>}
      {a.warrantyEnd ? <p>Ends <b>{fmtDate(a.warrantyEnd)}</b>{left !== null && (left < 0 ? " (ended)" : ` (${left} day${left === 1 ? "" : "s"} left)`)}{a.warrantyProvider ? ` · ${a.warrantyProvider}` : ""}{a.warrantyRef ? ` · ref ${a.warrantyRef}` : ""}</p> : <Empty>No warranty recorded.</Empty>}
    </Card>
    <Card title="Compatible spare parts">
      {parts.length === 0 ? <Empty>No spare parts linked.</Empty> : <table><thead><tr><th>Part</th><th>Needed per job</th><th>In stock</th><th /></tr></thead><tbody>{parts.map((p) => <tr key={p.id}><td>{p.name}<small>{p.sku}</small></td><td>{p.qtyPer} {p.unit}</td><td>{p.quantity} {p.unit} {p.low && <Badge v="low" />}{p.short && <Badge v="critical" />}</td>
        <td>{can("maintenance.manage") && online && <button className="btn" onClick={() => run(() => api(`/assets/${a.id}/spares`, { method: "POST", body: { partId: p.id, remove: true } }), "Part unlinked.")}>Unlink</button>}</td></tr>)}</tbody></table>}
      {can("maintenance.manage") && online && <form className="form inline" onSubmit={(e) => { e.preventDefault(); if (pick) void run(() => api(`/assets/${a.id}/spares`, { method: "POST", body: { partId: pick, qtyPer: Number(qty) || 1 } }), "Part linked."); }}>
        <Field label="Link a part"><select value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Choose…</option>{all.filter((p) => !parts.some((x) => x.id === p.id)).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.sku})</option>)}</select></Field>
        <Field label="Quantity per job"><input type="number" min="0.01" step="any" value={qty} onChange={(e) => setQty(e.target.value)} /></Field><button className="btn">Link</button></form>}
      <p className="muted"><Link to="/spares">Open the spares store</Link></p>
    </Card></>);
}
