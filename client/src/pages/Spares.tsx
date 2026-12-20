import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import { Badge, Card, Empty, Field, fmtDate } from "../ui";

export default function Spares() {
  const { can, toast } = useApp(); const [rows, setRows] = useState<any[]>([]); const [q, setQ] = useState(""); const [low, setLow] = useState(false); const [add, setAdd] = useState(false); const [units, setUnits] = useState<any[]>([]);
  const [f, setF] = useState<any>({ sku: "", name: "", orgUnitId: "", quantity: "0", reorderLevel: "0", unit: "each", location: "" }); const [mv, setMv] = useState<any>(null); const [assets, setAssets] = useState<any[]>([]); const [hist, setHist] = useState<{ p: any; rows: any[] } | null>(null);
  const load = useCallback(() => api<any[]>(`/spares?${new URLSearchParams({ ...(q ? { q } : {}), ...(low ? { low: "true" } : {}) })}`).then(setRows).catch((e) => toast(e.message, "err")), [q, low, toast]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { api<any[]>("/org").then((o) => setUnits(o.filter((u) => ["site", "facility", "unit", "department"].includes(u.type)))).catch(() => {}); }, []);
  const run = async (fn: () => Promise<any>, ok: string, done?: () => void) => { try { await fn(); toast(ok); done?.(); await load(); } catch (e: any) { toast(e.message, "err"); } };
  useEffect(() => { if (mv?.kind === "issue") api<any>("/assets?limit=300").then((r) => setAssets(r.rows ?? [])).catch(() => {}); }, [mv?.kind]);
  const manage = can("maintenance.manage"), issue = can("work.record");
  return (<>
    <div className="head"><h2>Spare parts</h2><div className="row"><input placeholder="Search SKU or name" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" /><label className="check"><input type="checkbox" checked={low} onChange={(e) => setLow(e.target.checked)} /> Low stock only</label>{manage && <button className="btn primary" onClick={() => setAdd(!add)}>Add part</button>}</div></div>
    {add && <Card title="New spare part"><form className="form inline" onSubmit={(e) => { e.preventDefault(); void run(() => api("/spares", { method: "POST", body: { ...f, quantity: Number(f.quantity), reorderLevel: Number(f.reorderLevel), location: f.location || undefined } }), "Part added.", () => setAdd(false)); }}>
      <Field label="SKU *"><input required value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} /></Field><Field label="Name *"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Stored at *"><select required value={f.orgUnitId} onChange={(e) => setF({ ...f, orgUnitId: e.target.value })}><option value="">Choose…</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
      <Field label="Opening quantity"><input type="number" min="0" step="any" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} /></Field><Field label="Reorder level" hint="Alert at or below this"><input type="number" min="0" step="any" value={f.reorderLevel} onChange={(e) => setF({ ...f, reorderLevel: e.target.value })} /></Field>
      <Field label="Unit"><input value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} /></Field><Field label="Shelf / bin"><input value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></Field><button className="btn primary">Save</button></form></Card>}
    {mv && <Card title={`${mv.kind === "receive" ? "Receive" : mv.kind === "issue" ? "Issue" : "Adjust"}: ${mv.p.name}`}><form className="form inline" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/spares/${mv.p.id}/move`, { method: "POST", body: { kind: mv.kind, quantity: Number(mv.quantity), reason: mv.reason || undefined, assetId: mv.assetId || undefined } }), "Stock updated.", () => setMv(null)); }}>
      <Field label={mv.kind === "adjust" ? "Change (use − to reduce)" : "Quantity"}><input required type="number" step="any" value={mv.quantity} onChange={(e) => setMv({ ...mv, quantity: e.target.value })} /></Field>
      {mv.kind === "issue" && <Field label="Used on asset *"><select required value={mv.assetId ?? ""} onChange={(e) => setMv({ ...mv, assetId: e.target.value })}><option value="">Choose…</option>{assets.map((x) => <option key={x.id} value={x.id}>{x.assetNo} {x.name}</option>)}</select></Field>}
      <Field label={mv.kind === "adjust" ? "Reason *" : "Reference"}><input required={mv.kind === "adjust"} value={mv.reason ?? ""} onChange={(e) => setMv({ ...mv, reason: e.target.value })} /></Field><button className="btn primary">Save</button><button type="button" className="btn" onClick={() => setMv(null)}>Cancel</button></form></Card>}
    {rows.length === 0 ? <Empty>No spare parts found.</Empty> : <div className="tablewrap"><table className="list"><thead><tr><th>Part</th><th>Stored at</th><th>In stock</th><th>Reorder at</th><th>Used on</th><th /></tr></thead><tbody>{rows.map((p) => <tr key={p.id}>
      <td><b>{p.name}</b><small>{p.sku}{p.location ? ` · ${p.location}` : ""}</small></td><td>{p.unitName}</td><td>{p.quantity} {p.unit} {p.low && <Badge v="low" />}</td><td>{p.reorderLevel}</td><td>{p.assetCount} asset{p.assetCount === 1 ? "" : "s"}</td>
      <td className="row">{manage && <button className="btn" onClick={() => setMv({ p, kind: "receive", quantity: "" })}>Receive</button>}{issue && <button className="btn" onClick={() => setMv({ p, kind: "issue", quantity: "" })}>Issue</button>}{manage && <button className="btn" onClick={() => setMv({ p, kind: "adjust", quantity: "" })}>Adjust</button>}
        <button className="btn" onClick={async () => setHist({ p, rows: await api<any[]>(`/spares/${p.id}/movements`).catch(() => []) })}>History</button></td></tr>)}</tbody></table></div>}
    {hist && <Card title={`History: ${hist.p.name}`} actions={<button className="btn" onClick={() => setHist(null)}>Close</button>}>{hist.rows.length === 0 ? <Empty>No movements.</Empty> : <table><thead><tr><th>When</th><th>Type</th><th>Change</th><th>Balance</th><th>By</th><th>Asset / note</th></tr></thead><tbody>{hist.rows.map((m) => <tr key={m.id}><td>{fmtDate(m.at)}</td><td>{m.kind}</td><td>{m.quantity > 0 ? "+" : ""}{m.quantity}</td><td>{m.balance}</td><td>{m.by}</td><td>{m.assetNo ?? ""} {m.reason ?? ""}</td></tr>)}</tbody></table>}</Card>}
    
  </>);
}
