import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useApp } from "../ctx";
import { Badge, Card, Empty, Field, label } from "../ui";

const DATE_FORMATS = ["DD MMM YYYY", "DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"];

export default function AdminCountries() {
  const { me, toast } = useApp(); const isGlobal = me!.assignments.some((a) => a.role === "global_admin");
  const [rows, setRows] = useState<any[]>([]); const [edit, setEdit] = useState<any>(null); const [ovFor, setOvFor] = useState<any>(null);
  const load = useCallback(() => api<any[]>("/admin/countries").then(setRows).catch((e) => toast(e.message, "err")), [toast]);
  useEffect(() => { void load(); }, [load]);
  const act = async (fn: () => Promise<any>, ok: string, done?: () => void) => { try { await fn(); toast(ok); done?.(); await load(); } catch (e: any) { toast(e.message, "err"); } };
  const fields = (v: any, set: (x: any) => void) => <>
    <Field label="Currency" hint="3-letter code, e.g. NGN"><input required maxLength={3} value={v.currency} onChange={(e) => set({ ...v, currency: e.target.value.toUpperCase() })} /></Field>
    <Field label="Date format"><select value={v.dateFormat} onChange={(e) => set({ ...v, dateFormat: e.target.value })}>{DATE_FORMATS.map((d) => <option key={d} value={d}>{d}</option>)}</select></Field>
    <Field label="Language" hint="e.g. en, fr"><input required maxLength={5} value={v.language} onChange={(e) => set({ ...v, language: e.target.value.toLowerCase() })} /></Field>
    <Field label="Time zone" hint="e.g. Africa/Lagos"><input required value={v.timezone} onChange={(e) => set({ ...v, timezone: e.target.value })} /></Field></>;
  return (
    <>
      <h2>Countries and regional settings</h2>
      <p className="muted">{me!.isSystem ? <>Countries are created in the <Link to="/system">System console</Link> (Countries tab).</> : "Countries are added by the System Admin. Ask them to add a new country to your organisation."} Regional settings and category overlays are managed here.</p>
      <Card title="Countries">{rows.length === 0 ? <Empty>No countries in your scope.</Empty> : <div className="tablewrap"><table className="list"><thead><tr><th>Country</th><th>Code</th><th>Currency</th><th>Date format</th><th>Language</th><th>Time zone</th><th>Assets</th><th /></tr></thead><tbody>{rows.map((c) => <tr key={c.id}>
        <td><b>{c.name}</b> {c.status !== "active" && <Badge v={c.status} />}</td><td><code>{c.code}</code></td><td>{c.currency}</td><td>{c.dateFormat}</td><td>{c.language}</td><td>{c.timezone}</td><td>{c.assetCount}</td>
        <td className="row"><button className="btn" onClick={() => setEdit({ id: c.id, name: c.name, currency: c.currency, dateFormat: c.dateFormat, language: c.language, timezone: c.timezone })}>Settings</button><button className="btn" onClick={() => setOvFor(c)}>Category overlays</button></td></tr>)}</tbody></table></div>}</Card>
      {edit && <Card title={`Settings: ${edit.name}`}><form className="form inline" onSubmit={(e) => { e.preventDefault(); void act(() => api(`/admin/countries/${edit.id}/settings`, { method: "PUT", body: edit }), "Settings saved. People in this country see them on their next sign-in or refresh.", () => setEdit(null)); }}>
        {fields(edit, setEdit)}<button className="btn primary">Save</button><button type="button" className="btn" onClick={() => setEdit(null)}>Cancel</button></form></Card>}
      {ovFor && <Overlays country={ovFor} onClose={() => setOvFor(null)} />}
    </>
  );
}

function Overlays({ country, onClose }: { country: any; onClose: () => void }) {
  const { toast } = useApp(); const [cats, setCats] = useState<any[]>([]); const [list, setList] = useState<any[]>([]); const [cat, setCat] = useState(""); const [fields, setFields] = useState<any[]>([]); const [obs, setObs] = useState<any[]>([]);
  const load = useCallback(() => api<any[]>(`/admin/countries/${country.id}/overlays`).then(setList).catch((e) => toast(e.message, "err")), [country.id, toast]);
  useEffect(() => { void load(); api<any[]>("/categories").then(setCats).catch(() => {}); }, [load]);
  const open = (id: string) => { setCat(id); const o = list.find((x) => x.categoryId === id); setFields(o?.extraFields ?? []); setObs(o?.extraObligations ?? []); };
  const save = async () => { try { await api(`/admin/countries/${country.id}/overlays/${cat}`, { method: "PUT", body: { extraFields: fields, extraObligations: obs } }); toast("Overlay saved. New and edited assets in this country use it."); await load(); } catch (e: any) { toast(e.message, "err"); } };
  const remove = async () => { if (!confirm("Remove this overlay? Existing assets keep the obligations they already have.")) return; try { await api(`/admin/countries/${country.id}/overlays/${cat}`, { method: "DELETE" }); toast("Overlay removed."); setCat(""); await load(); } catch (e: any) { toast(e.message, "err"); } };
  const set = (arr: any[], setArr: (x: any[]) => void, i: number, patch: any) => setArr(arr.map((x, n) => (n === i ? { ...x, ...patch } : x)));
  return (
    <Card title={`Category overlays: ${country.name}`} actions={<button className="btn" onClick={onClose}>Close</button>}>
      <p className="muted">An overlay adds fields and compliance obligations to a category for this country only. It cannot change or remove what the global category already defines.</p>
      <Field label="Category"><select value={cat} onChange={(e) => open(e.target.value)}><option value="">Choose…</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}{list.some((o) => o.categoryId === c.id) ? " (has overlay)" : ""}</option>)}</select></Field>
      {cat && <div className="form">
        <h4>Extra fields</h4>
        {fields.map((f, i) => <div className="row" key={i}><input placeholder="key (e.g. nesreaPermit)" value={f.key ?? ""} onChange={(e) => set(fields, setFields, i, { key: e.target.value })} /><input placeholder="Label" value={f.label ?? ""} onChange={(e) => set(fields, setFields, i, { label: e.target.value })} />
          <select value={f.type ?? "text"} onChange={(e) => set(fields, setFields, i, { type: e.target.value })}><option>text</option><option>number</option><option>date</option></select><label className="check"><input type="checkbox" checked={!!f.required} onChange={(e) => set(fields, setFields, i, { required: e.target.checked })} /> Required</label><button type="button" className="btn" onClick={() => setFields(fields.filter((_, n) => n !== i))}>Remove</button></div>)}
        <button type="button" className="btn" onClick={() => setFields([...fields, { key: "", label: "", type: "text", required: false }])}>Add field</button>
        <h4>Extra obligations</h4>
        {obs.map((o, i) => <div className="row" key={i}><input placeholder="Obligation name" value={o.name ?? ""} onChange={(e) => set(obs, setObs, i, { name: e.target.value })} /><label className="check"><input type="checkbox" checked={o.mandatory ?? true} onChange={(e) => set(obs, setObs, i, { mandatory: e.target.checked })} /> Mandatory</label>
          <input type="number" min={0} max={365} style={{ width: 90 }} aria-label="Grace days" value={o.graceDays ?? 14} onChange={(e) => set(obs, setObs, i, { graceDays: Number(e.target.value) })} /><small>grace days</small><button type="button" className="btn" onClick={() => setObs(obs.filter((_, n) => n !== i))}>Remove</button></div>)}
        <button type="button" className="btn" onClick={() => setObs([...obs, { name: "", mandatory: true, drivesExpiry: false, graceDays: 14 }])}>Add obligation</button>
        <div className="row"><button className="btn primary" onClick={save}>Save overlay</button>{list.some((o) => o.categoryId === cat) && <button className="btn danger" onClick={remove}>Remove overlay</button>}</div>
      </div>}
    </Card>
  );
}
