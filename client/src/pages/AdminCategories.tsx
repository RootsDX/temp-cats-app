import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import { Card, Field } from "../ui";

const blank = { id: "", name: "", requiresExpiry: false, fields: [] as any[], obligations: [] as any[] };
export default function AdminCategories() {
  const { toast } = useApp(); const [rows, setRows] = useState<any[]>([]); const [e, setE] = useState<any>(null); const isNew = e && !rows.some((r) => r.id === e.id && !e._new);
  const load = useCallback(() => api<any[]>("/admin/categories").then(setRows).catch((x) => toast(x.message, "err")), [toast]);
  useEffect(() => { void load(); }, [load]);
  const upd = (k: string, v: any) => setE({ ...e, [k]: v }); const arr = (k: "fields" | "obligations", i: number, patch: any) => upd(k, e[k].map((x: any, j: number) => (j === i ? { ...x, ...patch } : x)));
  const save = async () => { try { const { _new, assetCount, ...body } = e; if (_new) await api("/admin/categories", { method: "POST", body }); else { const { id, ...rest } = body; await api(`/admin/categories/${id}`, { method: "PUT", body: rest }); } toast("Category saved."); setE(null); await load(); } catch (x: any) { toast(x.message, "err"); } };
  return (<>
    <div className="head"><h2>Asset categories</h2><button className="btn primary" onClick={() => setE({ ...blank, _new: true })}>New category</button></div>
    {!e && <OptionalTypes />}
    {!e && <DepreciationDefaults cats={rows} />}
    {!e && <div className="tablewrap"><table className="list"><thead><tr><th>Category</th><th>Fields</th><th>Obligations</th><th>Assets</th><th /></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td><b>{r.name}</b><small>{r.id}</small></td><td>{r.fields.length}</td><td>{r.obligations.map((o: any) => o.name).join(", ") || "—"}</td><td>{r.assetCount}</td><td><button className="btn" onClick={() => setE(JSON.parse(JSON.stringify(r)))}>Edit</button></td></tr>)}</tbody></table></div>}
    {e && <><Card title={e._new ? "New category" : `Edit ${e.name}`}><div className="form">
      <Field label="Id *" hint="Lower-case, used in asset numbers. Cannot change later."><input disabled={!e._new} value={e.id} onChange={(x) => upd("id", x.target.value.toLowerCase())} /></Field>
      <Field label="Name *"><input value={e.name} onChange={(x) => upd("name", x.target.value)} /></Field>
      <label className="check"><input type="checkbox" checked={e.requiresExpiry} onChange={(x) => upd("requiresExpiry", x.target.checked)} /> Assets in this category need an expiry date</label></div></Card>
      <Card title="Fields" actions={<button className="btn" onClick={() => upd("fields", [...e.fields, { key: "", label: "", type: "text", required: false }])}>Add field</button>}>
        {e.fields.map((f: any, i: number) => <div className="row wrap" key={i} style={{ marginBottom: 8 }}><input placeholder="key (e.g. serialNumber)" value={f.key} onChange={(x) => arr("fields", i, { key: x.target.value })} aria-label="Field key" /><input placeholder="Label" value={f.label} onChange={(x) => arr("fields", i, { label: x.target.value })} aria-label="Field label" />
          <select value={f.type ?? "text"} onChange={(x) => arr("fields", i, { type: x.target.value })} aria-label="Type"><option value="text">Text</option><option value="number">Number</option><option value="date">Date</option><option value="select">Choice</option></select>
          {f.type === "select" && <input placeholder="Options, comma-separated" value={(f.options ?? []).join(", ")} onChange={(x) => arr("fields", i, { options: x.target.value.split(",").map((o) => o.trim()).filter(Boolean) })} aria-label="Options" />}
          <label className="check"><input type="checkbox" checked={!!f.required} onChange={(x) => arr("fields", i, { required: x.target.checked })} /> Required</label><button className="link" onClick={() => upd("fields", e.fields.filter((_: any, j: number) => j !== i))}>Remove</button></div>)}</Card>
      <Card title="Compliance obligations" actions={<button className="btn" onClick={() => upd("obligations", [...e.obligations, { name: "", mandatory: true, drivesExpiry: false, graceDays: 14 }])}>Add obligation</button>}>
        {e.obligations.map((o: any, i: number) => <div className="row wrap" key={i} style={{ marginBottom: 8 }}><input placeholder="Obligation name" value={o.name} onChange={(x) => arr("obligations", i, { name: x.target.value })} aria-label="Obligation name" />
          <label className="check"><input type="checkbox" checked={o.mandatory} onChange={(x) => arr("obligations", i, { mandatory: x.target.checked })} /> Mandatory</label><label className="check"><input type="checkbox" checked={o.drivesExpiry} onChange={(x) => arr("obligations", i, { drivesExpiry: x.target.checked })} /> Sets asset expiry</label>
          <input type="number" min={0} style={{ width: 80 }} value={o.graceDays} onChange={(x) => arr("obligations", i, { graceDays: Number(x.target.value) })} aria-label="Grace days" /><small style={{ display: "inline" }}>days grace</small><button className="link" onClick={() => upd("obligations", e.obligations.filter((_: any, j: number) => j !== i))}>Remove</button></div>)}
        <p className="muted">Changes apply to assets registered from now on. Existing assets keep their data and obligations.{isNew ? "" : ""}</p></Card>
      <div className="row stickybar"><button className="btn" onClick={() => setE(null)}>Cancel</button><button className="btn primary" onClick={save}>Save category</button></div></>}
  </>);
}

/** Rent and driver's licence stay out of the system until the Global Admin switches them on. */
function OptionalTypes() {
  const { toast } = useApp(); const [t, setT] = useState<any[]>([]);
  useEffect(() => { api<any[]>("/admin/optional-types").then(setT).catch(() => {}); }, []);
  const save = async (next: any[]) => { setT(next); try { await api("/admin/optional-types", { method: "PUT", body: Object.fromEntries(next.map((x) => [x.id, x.enabled])) }); toast("Saved. The menus update when people reload."); } catch (x: any) { toast(x.message, "err"); } };
  if (!t.length) return null;
  return <Card title="Optional asset types"><p className="muted">These stay out of the system until you switch them on for your company.</p>
    {t.map((x) => <label key={x.id} className="check"><input type="checkbox" checked={x.enabled} onChange={(e) => void save(t.map((y) => y.id === x.id ? { ...y, enabled: e.target.checked } : y))} /> {x.name}</label>)}</Card>;
}

/** A starting depreciation rule for each category. An asset can still carry its own. */
function DepreciationDefaults({ cats }: { cats: any[] }) {
  const { toast } = useApp(); const [d, setD] = useState<Record<string, any>>({}); const [open, setOpen] = useState(false);
  useEffect(() => { api<Record<string, any>>("/admin/depreciation").then(setD).catch(() => {}); }, []);
  const set = (id: string, patch: any) => setD((p) => ({ ...p, [id]: { method: "straight_line", years: null, rate: null, ...p[id], ...patch } }));
  const save = async () => { const body: any = {}; for (const [k, v] of Object.entries(d)) { const years = v.years === "" || v.years == null ? null : Number(v.years), rate = v.rate === "" || v.rate == null ? null : Number(v.rate); if (years || rate) body[k] = { method: v.method, years, rate }; }
    try { setD(await api("/admin/depreciation", { method: "PUT", body })); toast("Depreciation defaults saved."); } catch (x: any) { toast(x.message, "err"); } };
  const list = cats.filter((c) => c.id !== "chemical" && !["licence", "rent", "drivers_licence"].includes(c.id));
  return <Card title="Depreciation defaults" actions={<button className="btn" onClick={() => setOpen(!open)}>{open ? "Hide" : "Set up"}</button>}>
    <p className="muted">Optional. Give a category a life in years or a yearly percentage and its assets lose value on that schedule unless an asset has its own. Leave blank to carry assets at cost.</p>
    {open && <><div className="tablewrap"><table className="list"><thead><tr><th>Category</th><th>Method</th><th>Years</th><th>Or % per year</th></tr></thead><tbody>{list.map((c) => <tr key={c.id}><td>{c.name}</td>
      <td><select aria-label={`Method for ${c.name}`} value={d[c.id]?.method ?? "straight_line"} onChange={(e) => set(c.id, { method: e.target.value })}><option value="straight_line">Straight-line</option><option value="reducing_balance">Reducing balance</option></select></td>
      <td><input aria-label={`Years for ${c.name}`} type="number" min="0.5" step="any" style={{ width: 90 }} value={d[c.id]?.years ?? ""} onChange={(e) => set(c.id, { years: e.target.value })} /></td>
      <td><input aria-label={`Percentage for ${c.name}`} type="number" min="0.1" max="100" step="any" style={{ width: 90 }} value={d[c.id]?.rate ?? ""} onChange={(e) => set(c.id, { rate: e.target.value })} /></td></tr>)}</tbody></table></div>
      <div className="row"><button className="btn primary" onClick={save}>Save defaults</button></div></>}</Card>;
}
