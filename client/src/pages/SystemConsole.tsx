import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { useApp } from "../ctx";
import { Card, Field } from "../ui";
import { Icon } from "../components/Icons";
import PlatformIdentity from "../components/PlatformIdentity";

interface Client { id: string; name: string; slug: string; sector: "oil_gas" | "fmcg" | "manufacturing"; sectorLabel: string; status: string; assetCount: number; countryCount: number; userCount: number; admins: string | null; assistantEnabled: boolean; sample?: boolean }
interface Country { id: string; name: string; code: string; assetCount: number }

export default function SystemConsole() {
  const { me, enterPortal, toast } = useApp(); const nav = useNavigate();
  const [rows, setRows] = useState<Client[] | null>(null); const [sector, setSector] = useState<"all" | "oil_gas" | "fmcg" | "manufacturing">("all");
  const [form, setForm] = useState({ name: "", sector: "oil_gas", adminName: "", adminEmail: "" }); const [made, setMade] = useState<any>(null); const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null); const [countries, setCountries] = useState<Country[]>([]); const [cf, setCf] = useState({ name: "", code: "", timezone: "Africa/Lagos", currency: "USD" });
  const [view, setView] = useState<"clients" | "countries" | "platform">("clients"); const [all, setAll] = useState<Record<string, Country[]>>({}); const [cc, setCc] = useState({ clientId: "", name: "", code: "", timezone: "Africa/Lagos", currency: "NGN" });
  const loadAll = useCallback(async (list: Client[]) => { const out: Record<string, Country[]> = {}; await Promise.all(list.map(async (c) => { out[c.id] = await api<Country[]>(`/system/clients/${c.id}/countries`).catch(() => []); })); setAll(out); }, []);
  const load = useCallback(() => api<Client[]>("/system/clients").then((r) => { setRows(r); setCc((x) => ({ ...x, clientId: x.clientId || r[0]?.id || "" })); void loadAll(r); }).catch((e) => toast(e.message, "err")), [toast, loadAll]);
  useEffect(() => { void load(); }, [load]);
  const enter = async (c: Client) => { try { await enterPortal(c.id); nav("/"); } catch (e: any) { toast(e.message, "err"); } };
  const create = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true); try { setMade(await api("/system/clients", { method: "POST", body: form })); setForm({ name: "", sector: form.sector, adminName: "", adminEmail: "" }); await load(); } catch (x: any) { toast(x.message, "err"); } finally { setBusy(false); } };
  const showCountries = async (c: Client) => { if (open === c.id) return setOpen(null); setOpen(c.id); setCountries(await api<Country[]>(`/system/clients/${c.id}/countries`)); };
  const addCountry = async (e: React.FormEvent, c: Client) => { e.preventDefault(); try { await api(`/system/clients/${c.id}/countries`, { method: "POST", body: cf }); toast(`${cf.name} added to ${c.name}.`); setCf({ ...cf, name: "", code: "" }); setCountries(await api<Country[]>(`/system/clients/${c.id}/countries`)); await load(); } catch (x: any) { toast(x.message, "err"); } };
  const status = async (c: Client) => { try { await api(`/system/clients/${c.id}/status`, { method: "PUT", body: { status: c.status === "active" ? "suspended" : "active" } }); await load(); } catch (x: any) { toast(x.message, "err"); } };
  const toggleAssistant = async (c: Client) => { try { await api(`/system/clients/${c.id}/assistant`, { method: "PUT", body: { enabled: !c.assistantEnabled } }); toast(`CATS Assistant ${c.assistantEnabled ? "deactivated" : "activated"} for ${c.name}.`); await load(); } catch (x: any) { toast(x.message, "err"); } };
  const addAnyCountry = async (e: React.FormEvent) => { e.preventDefault(); try { await api(`/system/clients/${cc.clientId}/countries`, { method: "POST", body: { name: cc.name, code: cc.code, timezone: cc.timezone, currency: cc.currency } }); toast(`${cc.name} added.`); setCc({ ...cc, name: "", code: "" }); await load(); } catch (x: any) { toast(x.message, "err"); } };
  const shown = (rows ?? []).filter((c) => sector === "all" || c.sector === sector);
  return <>
    <h2>System console</h2>
    <p className="muted">{rows ? `${rows.length} ${rows.length === 1 ? "client" : "clients"} on the platform. ` : ""}Each client has its own portal, people, assets, settings and branding. Nothing is shared between clients. Signed in as {me?.name}.</p>
    <nav className="navtabs static" aria-label="System console sections"><button className={view === "clients" ? "on" : ""} onClick={() => setView("clients")}><Icon name="building" size={16} />Clients<b className="tabn">{rows?.length ?? 0}</b></button><button className={view === "countries" ? "on" : ""} onClick={() => setView("countries")}><Icon name="globe" size={16} />Countries<b className="tabn">{Object.values(all).reduce((a, l) => a + l.length, 0)}</b></button><button className={view === "platform" ? "on" : ""} onClick={() => setView("platform")}><Icon name="brand" size={16} />Platform identity</button></nav>
    {view === "platform" ? <PlatformIdentity /> : view === "countries" ? <Card title="Countries by client">
      {(rows ?? []).length === 0 ? <p className="muted">Create a client first.</p> : <>
        <form className="form inline" onSubmit={addAnyCountry}>
          <Field label="Client"><select value={cc.clientId} onChange={(e) => setCc({ ...cc, clientId: e.target.value })} required>{(rows ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Country"><input value={cc.name} onChange={(e) => setCc({ ...cc, name: e.target.value })} required minLength={2} /></Field>
          <Field label="Code (2–3 letters)"><input value={cc.code} onChange={(e) => setCc({ ...cc, code: e.target.value.toUpperCase() })} required maxLength={3} style={{ width: 80 }} /></Field>
          <Field label="Currency"><input value={cc.currency} onChange={(e) => setCc({ ...cc, currency: e.target.value.toUpperCase() })} required maxLength={3} style={{ width: 80 }} /></Field>
          <Field label="Time zone"><input value={cc.timezone} onChange={(e) => setCc({ ...cc, timezone: e.target.value })} required /></Field>
          <button className="btn primary">Add country</button></form>
        <div className="tablewrap"><table className="list"><thead><tr><th>Client</th><th>Country</th><th>Code</th><th>Assets</th></tr></thead><tbody>
          {(rows ?? []).flatMap((c) => (all[c.id] ?? []).map((k) => <tr key={k.id}><td>{c.name}</td><td><b>{k.name}</b></td><td><code>{k.code}</code></td><td>{k.assetCount}</td></tr>))}</tbody></table></div>
        <p className="muted">Only the System Admin creates countries. A client's own administrators then manage the regions, sites and departments beneath each country.</p></>}
    </Card> : <>
    <div className="row" role="tablist" aria-label="Sector" style={{ gap: 8, marginBottom: 12 }}>
      {([["all", "All clients"], ["oil_gas", "Oil and gas"], ["fmcg", "FMCG"], ["manufacturing", "Manufacturing"]] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={sector === k} className={`btn ${sector === k ? "primary" : ""}`} onClick={() => setSector(k)}>{l}</button>)}
    </div>
    {!rows ? <p>Loading…</p> : shown.length === 0 ? <div className="muted"><p>{(rows ?? []).length === 0 ? "There are no clients on this platform yet. Create one below, or load the Heirs Energies sample client to explore CATS with data." : "No clients in this sector yet. Create one below."}</p>{(rows ?? []).length === 0 && <button className="btn primary" disabled={busy} onClick={async () => { setBusy(true); try { await api("/system/sample-client", { method: "POST" }); await load(); toast("Heirs Energies sample client loaded."); } catch (e: any) { toast(e.message, "err"); } finally { setBusy(false); } }}>Load Heirs Energies sample client</button>}</div> :
      <div className="sysgrid">{shown.map((c) => <Card key={c.id} title={c.name}><div className="clientcard">
        <div className="row" style={{ gap: 8 }}><span className={`sector ${c.sector}`}>{c.sectorLabel}</span>{c.status !== "active" && <span className="sector">Suspended</span>}</div>
        <small>{c.assetCount} assets · {c.userCount} people · {c.countryCount} {c.countryCount === 1 ? "country" : "countries"}</small>
        <small>Global Admin: {c.admins ?? "none"}</small>
        <label className="switchrow"><input type="checkbox" role="switch" checked={c.assistantEnabled} onChange={() => toggleAssistant(c)} /><span className="sw" aria-hidden /><span>CATS Assistant <small>{c.assistantEnabled ? "active for this client" : "off"}</small></span></label>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <button className="btn primary" disabled={c.status !== "active"} onClick={() => enter(c)}>Enter portal</button>
          <button className="btn" onClick={() => showCountries(c)}>{open === c.id ? "Hide countries" : "Countries"}</button>
          <button className="btn" onClick={() => status(c)}>{c.status === "active" ? "Suspend" : "Reactivate"}</button></div>
        {open === c.id && <div>
          {countries.length === 0 ? <p className="muted">No countries yet.</p> : <ul>{countries.map((k) => <li key={k.id}>{k.name} ({k.code}) <small>{k.assetCount} assets</small></li>)}</ul>}
          <form className="form inline" onSubmit={(e) => addCountry(e, c)}>
            <Field label="Country"><input value={cf.name} onChange={(e) => setCf({ ...cf, name: e.target.value })} required minLength={2} /></Field>
            <Field label="Code (2–3 letters)"><input value={cf.code} onChange={(e) => setCf({ ...cf, code: e.target.value.toUpperCase() })} required maxLength={3} style={{ width: 80 }} /></Field>
            <Field label="Currency"><input value={cf.currency} onChange={(e) => setCf({ ...cf, currency: e.target.value.toUpperCase() })} required maxLength={3} style={{ width: 80 }} /></Field>
            <Field label="Time zone"><input value={cf.timezone} onChange={(e) => setCf({ ...cf, timezone: e.target.value })} required /></Field>
            <button className="btn primary">Add country</button></form></div>}
      </div></Card>)}</div>}
    <Card title="Create a client">
      <form className="form inline" onSubmit={create}>
        <Field label="Company name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required minLength={2} /></Field>
        <Field label="Sector"><select value={form.sector} onChange={(e) => setForm({ ...form, sector: e.target.value })}><option value="oil_gas">Oil and gas</option><option value="fmcg">FMCG</option><option value="manufacturing">Manufacturing</option></select></Field>
        <Field label="Global Admin name"><input value={form.adminName} onChange={(e) => setForm({ ...form, adminName: e.target.value })} required minLength={2} /></Field>
        <Field label="Global Admin email"><input type="email" value={form.adminEmail} onChange={(e) => setForm({ ...form, adminEmail: e.target.value })} required /></Field>
        <button className="btn primary" disabled={busy}>{busy ? "Creating…" : "Create client"}</button></form>
      <p className="muted">A new client starts empty: one Global Admin, no assets and no countries. Add its countries here, then enter its portal to set it up.</p>
      {made && <div className="banner ok" role="status"><b>{made.name} created.</b> Give {made.adminEmail} this temporary password. It is shown once and must be changed at first sign-in: <code>{made.temporaryPassword}</code></div>}
    </Card>
    </>}
  </>;
}
