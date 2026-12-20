import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import { Card } from "../ui";

/** Starter asset categories for oil and gas and for FMCG. Installing adds categories; nothing existing is changed. */
export default function AdminIndustry() {
  const { toast } = useApp(); const [packs, setPacks] = useState<any[] | null>(null);
  const load = useCallback(() => api<any[]>("/admin/industry-packs").then(setPacks).catch((e) => toast(e.message)), [toast]);
  useEffect(() => { void load(); }, [load]);
  const install = async (p: any) => { try { const r = await api<any>(`/admin/industry-packs/${p.id}/install`, { method: "POST", body: {} }); toast(r.added.length ? `Added ${r.added.length} categories.` : "Nothing new to add."); await load(); } catch (e: any) { toast(e.message); } };
  return <>
    <h2>Industry packs</h2>
    <p className="muted">Ready-made asset categories with the fields and compliance evidence each industry usually needs. Add the pack, then adjust the categories to your own procedures under Categories. Intervals and certificates are starting points: your HSE and quality teams must confirm them against your legal obligations.</p>
    {!packs ? <p>Loading…</p> : <div className="grid2">{packs.map((p) => <Card key={p.id} title={p.name} actions={<button className="btn primary" disabled={p.installed} onClick={() => void install(p)}>{p.installed ? "Installed" : "Install pack"}</button>}>
      <p className="muted">{p.summary}</p>
      <ul className="plain">{p.categories.map((c: any) => <li key={c.id}><b>{c.name}</b> <small style={{ display: "inline" }}>· {c.fields} fields, {c.obligations} evidence {c.obligations === 1 ? "type" : "types"}{c.installed ? " · installed" : ""}</small></li>)}</ul></Card>)}</div>}
  </>;
}
