import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import { Card, Empty, Field, label } from "../ui";

const TAGS = ["flammable", "oxidiser", "acid", "base", "toxic", "gas", "water_reactive", "explosive"];
/** How much of each hazard class a site holds against its limit (CHM-005). */
export default function StorageLimits() {
  const { can, toast } = useApp(); const [rows, setRows] = useState<any[]>([]); const [units, setUnits] = useState<any[]>([]); const [open, setOpen] = useState(false);
  const [f, setF] = useState<any>({ orgUnitId: "", hazardTag: "flammable", maxQuantity: "", unit: "L", enforce: false, note: "" }); const manage = can("config.manage");
  const load = useCallback(() => api<any[]>("/chemicals/storage-limits").then(setRows).catch(() => {}), []);
  useEffect(() => { void load(); if (manage) api<any[]>("/org").then((o) => setUnits(o.filter((u) => ["country", "state", "site", "facility", "unit", "department"].includes(u.type)))).catch(() => {}); }, [load, manage]);
  const run = async (fn: () => Promise<any>, ok: string) => { try { await fn(); toast(ok); setOpen(false); await load(); } catch (e: any) { toast(e.message, "err"); } };
  return (
    <Card title="Storage limits" actions={manage && <button className="btn" onClick={() => setOpen(!open)}>Set a limit</button>}>
      {open && <form className="form inline" onSubmit={(e) => { e.preventDefault(); void run(() => api("/admin/storage-limits", { method: "PUT", body: { ...f, maxQuantity: Number(f.maxQuantity), note: f.note || undefined } }), "Limit saved."); }}>
        <Field label="Site or unit"><select required value={f.orgUnitId} onChange={(e) => setF({ ...f, orgUnitId: e.target.value })}><option value="">Choose…</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
        <Field label="Hazard class"><select value={f.hazardTag} onChange={(e) => setF({ ...f, hazardTag: e.target.value })}>{TAGS.map((t) => <option key={t} value={t}>{label(t)}</option>)}</select></Field>
        <Field label="Maximum"><input required type="number" min="0.001" step="any" value={f.maxQuantity} onChange={(e) => setF({ ...f, maxQuantity: e.target.value })} /></Field>
        <Field label="Unit" hint="L, m3, kg, t…"><input required value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} /></Field>
        <label className="check"><input type="checkbox" checked={f.enforce} onChange={(e) => setF({ ...f, enforce: e.target.checked })} /> Refuse receipts that would exceed it</label>
        <Field label="Note"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field><button className="btn primary">Save</button></form>}
      {rows.length === 0 ? <Empty>No storage limits set.</Empty> : <table><thead><tr><th>Site</th><th>Hazard class</th><th>Held</th><th>Limit</th><th style={{ width: 180 }}>Used</th><th /></tr></thead><tbody>{rows.map((l) => <tr key={l.id}>
        <td>{l.unitName}</td><td>{l.hazardTag.replace("_", "-")}{l.enforce && <small>Enforced</small>}</td><td>{l.used} {l.unit}</td><td>{l.maxQuantity} {l.unit}</td>
        <td><div className={`meter ${l.state}`} role="img" aria-label={`${l.pct}% of limit, ${l.state === "ok" ? "within limit" : l.state === "near" ? "near the limit" : "over the limit"}`}><i style={{ width: `${Math.min(100, l.pct)}%` }} /></div><small>{l.pct}% {l.state === "over" ? "· OVER LIMIT" : l.state === "near" ? "· near limit" : ""}{l.skipped ? ` · ${l.skipped} item(s) in other units not counted` : ""}</small></td>
        <td>{manage && <button className="btn" onClick={() => confirm("Remove this limit?") && run(() => api(`/admin/storage-limits/${l.id}`, { method: "DELETE" }), "Limit removed.")}>Remove</button>}</td></tr>)}</tbody></table>}
    </Card>
  );
}
