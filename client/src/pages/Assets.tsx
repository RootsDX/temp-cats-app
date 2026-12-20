import RowMenu from "../components/RowMenu";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, download, qs } from "../api";
import { ExportMenu } from "./AdminUsers";
import { useApp } from "../ctx";
import { cachedGet, listQueue, localAssetId, onQueueChange } from "../offline";
import { Badge, Empty, Expiry, Field, Stale, StatStrip, fmtMoney, label, money } from "../ui";
import FilterMenu from "../components/FilterMenu";
import Modal from "../components/Modal";

const COLS: { key: string; label: string }[] = [{ key: "category", label: "Category" }, { key: "unit", label: "Unit" }, { key: "custodian", label: "Custodian" }, { key: "risk", label: "Risk" }, { key: "lifecycle", label: "Lifecycle" }, { key: "compliance", label: "Compliance" }, { key: "expiry", label: "Expiry" }];
const ALL_COLS = COLS.map((c) => c.key);
const FILTER_KEYS = ["category", "lifecycle", "compliance", "risk", "expiringDays"];
const cap = (x: string) => { const t = x.replace(/_/g, " "); return t[0].toUpperCase() + t.slice(1); };

export default function Assets() {
  const { me, can, toast } = useApp(); const [sp, setSp] = useSearchParams();
  const [res, setRes] = useState<any>(null); const [cats, setCats] = useState<any[]>([]); const [stale, setStale] = useState<string>(); const [err, setErr] = useState("");
  const colKey = `cats.cols.${me!.id}`;
  const [cols, setColsRaw] = useState<string[]>(() => { try { const v = JSON.parse(localStorage.getItem(colKey) ?? "null"); return Array.isArray(v) ? v.filter((x: string) => ALL_COLS.includes(x)) : ALL_COLS; } catch { return ALL_COLS; } });
  const setCols = (c: string[]) => { setColsRaw(c); try { localStorage.setItem(colKey, JSON.stringify(c)); } catch { /* private mode */ } };
  const [views, setViews] = useState<any[]>([]); const loadViews = () => api<any[]>("/views?screen=assets").then(setViews).catch(() => setViews([]));
  useEffect(() => { void loadViews(); }, []);
  const show = (k: string) => cols.includes(k);
  const f = useMemo(() => Object.fromEntries(sp.entries()), [sp]);
  const set = (k: string, v: string) => { const n = new URLSearchParams(sp); v ? n.set(k, v) : n.delete(k); if (k !== "page") n.delete("page"); setSp(n, { replace: true }); };
  const [q, setQ] = useState(f.q ?? ""); const [waiting, setWaiting] = useState<any[]>([]); const [picked, setPicked] = useState<Set<string>>(new Set()); const [bulk, setBulk] = useState<null | "edit" | "transfer">(null);
  useEffect(() => setPicked(new Set()), [sp]);
  useEffect(() => { const load = () => void listQueue(me!.id).then((q) => setWaiting(q.filter((t) => t.action === "asset.create" && t.state !== "synced"))); load(); return onQueueChange(load); }, [me]);
  useEffect(() => { const t = setTimeout(() => q !== (f.q ?? "") && set("q", q), 350); return () => clearTimeout(t); }, [q]); // debounce search
  useEffect(() => { cachedGet<any[]>("/categories", me!.id).then((r) => setCats(r.data.filter((c: any) => !["licence", "rent", "drivers_licence"].includes(c.id) && !/chemical/i.test(c.id)))).catch(() => {}); }, [me]);
  useEffect(() => { setErr(""); cachedGet<any>("/assets" + qs({ ...f, pageSize: 25 }), me!.id).then((r) => { setRes(r.data); setStale(r.stale); }).catch((e) => setErr(e.message)); }, [sp, me]);
  const [sum, setSum] = useState<any>(null); const cur = me?.portal ? undefined : undefined;
  useEffect(() => { api<any>("/assets/summary").then(setSum).catch(() => setSum(null)); }, [sp, me]);
  const page = Number(f.page) || 1, pages = res ? Math.max(1, Math.ceil(res.total / res.pageSize)) : 1;
  const sel = (k: string, opts: [string, string][], ph: string) => <select value={f[k] ?? ""} onChange={(e) => set(k, e.target.value)} aria-label={ph}><option value="">{ph}</option>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>;
  return (
    <>
      <div className="head"><h2>Assets</h2><div className="row">
        {can("export") && <ExportMenu onPick={(fmt) => download("/assets/export" + qs({ ...f, format: fmt })).catch((e) => toast(e.message, "err"))} extra={[{ label: "QR labels sheet (PDF)", run: () => download("/assets/labels.pdf" + qs(f)).catch((e) => toast(e.message, "err")) }]} />}
        {can("asset.create") && <Link className="btn" to="/import">Bulk upload</Link>}
        {can("asset.create") && <Link className="btn primary" to="/assets/new">Register asset</Link>}</div></div>
      <Stale at={stale} />
      {sum && <StatStrip items={[{ label: "Assets", value: sum.total, to: "/assets", title: "Every asset on the register, apart from licences and chemicals" }, { label: "Live assets", value: sum.live, to: "/assets", title: "Not draft, retired or archived" },
        { label: "Total cost of live assets", value: money(sum.totalCost, sum.currency), title: fmtMoney(sum.totalCost, sum.currency), hint: sum.withoutCost ? `${sum.withoutCost} live without a cost` : undefined },
        { label: "Book value after depreciation", value: money(sum.bookValue, sum.currency), title: fmtMoney(sum.bookValue, sum.currency) },
        { label: "Needing attention", value: sum.attention, to: "/assets?compliance=non_compliant", tone: sum.attention ? "warn" : undefined }, ...(sum.fines ? [{ label: "Open fines", value: money(sum.finesOpen, sum.currency), title: fmtMoney(sum.finesOpen, sum.currency), tone: sum.finesOpen ? "bad" as const : undefined }] : [])]} />}
      <div className="toolbar">
        <div className="grow"><input type="search" placeholder="Search name, asset no., serial, licence…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" /></div>
        <FilterMenu count={FILTER_KEYS.filter((k) => f[k]).length} onClear={() => { const n = new URLSearchParams(sp); FILTER_KEYS.forEach((k) => n.delete(k)); n.delete("page"); setSp(n, { replace: true }); }}>
          <Field label="Asset type">{sel("category", cats.map((c) => [c.id, c.name]), "All types")}</Field>
          <Field label="Lifecycle">{sel("lifecycle", ["draft", "pending_review", "approved", "active", "suspended", "transferred", "retired", "archived"].map((x) => [x, cap(x)]), "Any")}</Field>
          <Field label="Compliance">{sel("compliance", ["compliant", "at_risk", "non_compliant", "not_assessed"].map((x) => [x, cap(x)]), "Any")}</Field>
          <Field label="Risk">{sel("risk", ["low", "medium", "high", "critical"].map((x) => [x, cap(x)]), "Any")}</Field>
          <Field label="Expiry">{sel("expiringDays", [["30", "Within 30 days"], ["90", "Within 90 days"], ["-1", "Already expired"]], "Any")}</Field>
          <Field label="Saved views"><select aria-label="Saved views" value="" onChange={(e) => { const v = views.find((x) => x.id === e.target.value); if (!v) return; setQ(v.config.filters.q ?? ""); setSp(new URLSearchParams(v.config.filters), { replace: true }); if (v.config.columns) setCols(v.config.columns.filter((c: string) => ALL_COLS.includes(c))); }}><option value="">Choose a view…</option>{views.map((v) => <option key={v.id} value={v.id}>{v.name}{v.mine ? "" : ` (${v.owner})`}</option>)}</select></Field>
          <Field label="Columns"><details className="colpick"><summary>Choose columns</summary><div className="colbox">{COLS.map((c) => <label key={c.key} className="check"><input type="checkbox" checked={show(c.key)} onChange={(e) => setCols(e.target.checked ? ALL_COLS.filter((k) => k === c.key || show(k)) : cols.filter((k) => k !== c.key))} /> {c.label}</label>)}</div></details></Field>
          <div className="row" style={{ gridColumn: "1 / -1" }}><button type="button" className="link" onClick={async () => { const name = prompt("Name for this view (filters and columns)"); if (!name) return; const shared = confirm("Share this view with colleagues? OK = share, Cancel = keep private."); const { page: _p, ...filters } = f; try { await api("/views", { method: "POST", body: { name, shared, config: { filters, columns: cols } } }); toast("View saved."); await loadViews(); } catch (e: any) { toast(e.message, "err"); } }}>Save this view</button>
            {views.some((v) => v.mine) && <button type="button" className="link" onClick={async () => { const name = prompt("Delete which of your views? Type its name:\n" + views.filter((v) => v.mine).map((v) => v.name).join(", ")); const v = views.find((x) => x.mine && x.name === name); if (!v) return; try { await api(`/views/${v.id}`, { method: "DELETE" }); toast("View deleted."); await loadViews(); } catch (e: any) { toast(e.message, "err"); } }}>Delete a view</button>}</div>
        </FilterMenu>
        {(f.q || FILTER_KEYS.some((k) => f[k])) && <button className="link" onClick={() => { setQ(""); setSp({}); }}>Clear all</button>}
      </div>
      {waiting.length > 0 && <div className="banner warn"><b>{waiting.length} new asset{waiting.length === 1 ? "" : "s"} saved on this device, waiting to upload.</b> You can still change {waiting.length === 1 ? "it" : "them"} first.
        <ul>{waiting.map((t) => <li key={t.clientTxId}>{t.payload.name} <Badge v={t.state} /> · <Link to={`/assets/${localAssetId(t.clientTxId)}/edit`}>Edit</Link></li>)}</ul></div>}
      {picked.size > 0 && <div className="banner"><b>{picked.size} selected.</b> <button className="btn" onClick={() => setBulk("edit")}>Bulk edit</button> <button className="btn" onClick={() => setBulk("transfer")}>Bulk transfer</button> <button className="link" onClick={() => setPicked(new Set())}>Clear</button></div>}
      {bulk && <BulkDialog kind={bulk} ids={[...picked]} onClose={(done) => { setBulk(null); if (done) { setPicked(new Set()); setSp(new URLSearchParams(sp), { replace: true }); } }} />}
      {err && <div className="banner bad">{err}</div>}
      {!res ? <p>Loading…</p> : res.rows.length === 0 ? <Empty>No assets match these filters.</Empty> : (
        <div className="tablewrap"><table className="list"><thead><tr>{can("asset.edit") && <th><input type="checkbox" aria-label="Select all on this page" checked={res.rows.length > 0 && res.rows.every((a: any) => picked.has(a.id))} onChange={(e) => setPicked(e.target.checked ? new Set(res.rows.map((a: any) => a.id)) : new Set())} /></th>}<th>Asset</th>{show("category") && <th>Category</th>}{show("unit") && <th>Unit</th>}{show("custodian") && <th>Custodian</th>}{show("risk") && <th>Risk</th>}{show("lifecycle") && <th>Lifecycle</th>}{show("compliance") && <th>Compliance</th>}{show("expiry") && <th>Expiry</th>}<th>Actions</th></tr></thead>
          <tbody>{res.rows.map((a: any) => <tr key={a.id}>{can("asset.edit") && <td><input type="checkbox" aria-label={`Select ${a.name}`} checked={picked.has(a.id)} onChange={(e) => { const n = new Set(picked); e.target.checked ? n.add(a.id) : n.delete(a.id); setPicked(n); }} /></td>}
            <td><Link to={`/assets/${a.id}`}><b>{a.name}</b></Link><small>{a.assetNo}</small></td>{show("category") && <td>{cats.find((c) => c.id === a.category)?.name ?? a.category}</td>}{show("unit") && <td>{a.orgUnitName}</td>}{show("custodian") && <td>{a.custodianName ?? <span className="txt-warn">Unassigned</span>}</td>}
            {show("risk") && <td><Badge v={a.risk} /></td>}{show("lifecycle") && <td><Badge v={a.lifecycle} /></td>}{show("compliance") && <td><Badge v={a.compliance} /></td>}{show("expiry") && <td><Expiry d={a.expiryDate} /></td>}<td className="acts"><RowActions a={a} onDone={() => setSp(new URLSearchParams(sp), { replace: true })} /></td></tr>)}</tbody></table></div>)}
      {res && <div className="pager"><span>{res.total} asset{res.total === 1 ? "" : "s"}</span><div className="row"><button className="btn" disabled={page <= 1} onClick={() => set("page", String(page - 1))}>Previous</button><span>Page {page} of {pages}</span><button className="btn" disabled={page >= pages} onClick={() => set("page", String(page + 1))}>Next</button></div></div>}
    </>
  );
}

function BulkDialog({ kind, ids, onClose }: { kind: "edit" | "transfer"; ids: string[]; onClose: (done: boolean) => void }) {
  const { toast } = useApp(); const [org, setOrg] = useState<any[]>([]); const [reason, setReason] = useState(""); const [atomic, setAtomic] = useState(false); const [out, setOut] = useState<any>(null);
  const [c, setC] = useState({ risk: "", condition: "", location: "" }); const [t, setT] = useState({ toUnitId: "", toLocation: "" });
  useEffect(() => { if (kind === "transfer") api<any[]>("/org").then(setOrg).catch(() => {}); }, [kind]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const changes = Object.fromEntries(Object.entries(c).filter(([, v]) => v));
    try { setOut(await api<any>(`/bulk/${kind}`, { method: "POST", body: kind === "edit" ? { assetIds: ids, changes, reason, atomic } : { assetIds: ids, toUnitId: t.toUnitId, toLocation: t.toLocation || null, reason, atomic } })); } catch (x: any) { toast(x.message, "err"); }
  };
  return (
    <section className="card">
      <header><h3>{kind === "edit" ? "Bulk edit" : "Bulk transfer"}: {ids.length} asset{ids.length === 1 ? "" : "s"}</h3></header>
      {!out ? <form className="form" onSubmit={submit}>
        {kind === "edit" ? <div className="grid2">
          <Field label="Risk" hint="Leave blank to keep as is"><select value={c.risk} onChange={(e) => setC({ ...c, risk: e.target.value })}><option value="">No change</option>{["low", "medium", "high", "critical"].map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
          <Field label="Condition"><select value={c.condition} onChange={(e) => setC({ ...c, condition: e.target.value })}><option value="">No change</option>{["operational", "restricted", "under_maintenance", "out_of_service", "damaged"].map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
          <Field label="Location"><input value={c.location} onChange={(e) => setC({ ...c, location: e.target.value })} placeholder="No change" /></Field></div>
          : <div className="grid2"><Field label="Destination unit"><select required value={t.toUnitId} onChange={(e) => setT({ ...t, toUnitId: e.target.value })}><option value="">Choose…</option>{org.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></Field>
            <Field label="Destination location"><input value={t.toLocation} onChange={(e) => setT({ ...t, toLocation: e.target.value })} /></Field></div>}
        <Field label="Reason (recorded in the audit log)"><input required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <label><input type="checkbox" checked={atomic} onChange={(e) => setAtomic(e.target.checked)} /> All or nothing: undo everything if any asset fails</label>
        <div className="row"><button className="btn primary" disabled={kind === "edit" && !c.risk && !c.condition && !c.location}>{kind === "edit" ? "Apply changes" : "Raise transfer requests"}</button><button type="button" className="btn" onClick={() => onClose(false)}>Cancel</button></div>
        {kind === "transfer" && <small>Each asset still needs approval by someone other than the requester.</small>}
      </form> : <>
        <div className={`banner ${out.failed ? "warn" : ""}`}>{out.rolledBack ? "Nothing was changed because at least one asset failed." : `${out.succeeded} done, ${out.failed} not done.`}</div>
        {out.results.filter((r: any) => !r.ok).length > 0 && <table><tbody>{out.results.filter((r: any) => !r.ok).map((r: any) => <tr key={r.id}><td>{r.assetNo ?? r.id.slice(0, 8)}</td><td>{r.error}</td></tr>)}</tbody></table>}
        <button className="btn" onClick={() => onClose(!out.rolledBack)}>Close</button></>}
    </section>
  );
}

/** Edit, suspend, download and request retirement from the list, without opening each asset. */
function RowActions({ a, onDone }: { a: any; onDone: () => void }) {
  const { can, toast } = useApp(); const [ask, setAsk] = useState<null | "suspend" | "retire">(null); const [reason, setReason] = useState(""); const [busy, setBusy] = useState(false);
  const closed = ["retired", "archived"].includes(a.lifecycle); const canMove = can("asset.transition");
  const go = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true);
    try {
      if (ask === "suspend") { await api(`/assets/${a.id}/transition`, { method: "POST", body: { action: "suspend", reason } }); toast(`${a.name} suspended.`); }
      else { await api(`/assets/${a.id}/retire`, { method: "POST", body: { reason } }); toast("Retirement request sent for approval."); }
      setAsk(null); setReason(""); onDone();
    } catch (x: any) { toast(x.message, "err"); } finally { setBusy(false); }
  };
  const items: { key: string; label: string; danger?: boolean; to?: string; run?: () => void }[] = [];
  if (can("asset.edit") && !closed) items.push({ key: "edit", label: "Edit", to: `/assets/${a.id}/edit` });
  if (canMove && a.lifecycle === "active") items.push({ key: "suspend", label: "Suspend", run: () => setAsk("suspend") });
  if (canMove && a.lifecycle === "suspended") items.push({ key: "reinstate", label: "Reinstate", run: async () => { try { await api(`/assets/${a.id}/transition`, { method: "POST", body: { action: "reinstate", reason: "" } }); toast("Asset reinstated."); onDone(); } catch (x: any) { toast(x.message, "err"); } } });
  if (can("export")) items.push({ key: "download", label: "Download", run: () => download(`/assets/export${qs({ ids: a.id, format: "xlsx" })}`).catch((x) => toast(x.message, "err")) });
  if (canMove && ["active", "suspended"].includes(a.lifecycle)) items.push({ key: "retire", label: "Request retirement", danger: true, run: () => setAsk("retire") });
  return <>
    <RowMenu name={a.name} items={items} />
    {ask && <Modal title={ask === "suspend" ? `Suspend ${a.name}` : `Request retirement of ${a.name}`} onClose={() => setAsk(null)}>
      <form className="form" onSubmit={go}><p className="muted">{ask === "suspend" ? "A suspended asset is taken out of use until someone reinstates it." : "A second person must approve before the asset is retired."}</p>
        <Field label="Reason *" hint="Recorded in the audit log"><textarea required minLength={3} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field>
        <div className="row"><button className="btn" type="button" onClick={() => setAsk(null)}>Cancel</button><button className={`btn ${ask === "retire" ? "danger" : "primary"}`} disabled={busy}>{ask === "suspend" ? "Suspend asset" : "Send request"}</button></div></form></Modal>}
  </>;
}
