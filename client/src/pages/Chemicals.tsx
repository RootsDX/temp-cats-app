import StorageLimits from "./StorageLimits";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useApp } from "../ctx";
import { cachedGet } from "../offline";
import { Badge, Card, Empty, Expiry, Field, Stale, StatStrip, fmtMoney, label, money } from "../ui";
import FilterMenu from "../components/FilterMenu";
import Modal from "../components/Modal";
import RowMenu from "../components/RowMenu";

const METHODS = ["incineration", "neutralisation", "permanent_containment", "licensed_contractor"];
type Kind = "disposal" | "discharge" | "dispatch" | "retirement";
const KIND: Record<Kind, { title: string; button: string; blurb: string; ref: string }> = {
  disposal: { title: "Request disposal", button: "Disposal", blurb: "Final elimination, neutralisation or permanent containment of waste chemicals.", ref: "Waste manifest or certificate no." },
  discharge: { title: "Request discharge", button: "Discharge", blurb: "Release of a chemical into the environment: air, water or land.", ref: "Discharge permit or monitoring record no." },
  dispatch: { title: "Request dispatch", button: "Dispatch", blurb: "Sending or shipping a chemical from one location to another.", ref: "Waybill or delivery note no." },
  retirement: { title: "Request retirement", button: "Retirement", blurb: "Discontinues the chemical. Only possible once it is fully used up through a disposal, discharge or dispatch.", ref: "" },
};
const KIND_WORD: Record<string, string> = { disposal: "Disposal", discharge: "Discharge", dispatch: "Dispatch" };
export default function Chemicals() {
  const { me, can, toast } = useApp(); const [stock, setStock] = useState<any[]>([]); const [conf, setConf] = useState<any[]>([]); const [disp, setDisp] = useState<any[]>([]); const [stale, setStale] = useState<string>();
  const [mf, setMf] = useState<Record<string, string>>({}); const [picked, setPicked] = useState<Set<string>>(new Set()); const [dlg, setDlg] = useState<null | { kind: Kind; items: any[] }>(null);
  const [q, setQ] = useState(""); const [spc, setSpc] = useSearchParams(); const [fl, setFl] = useState({ location: "", balance: spc.get("balance") ?? "", hazard: "", expiring: spc.get("expiring") ?? "" });
  const load = useCallback(async () => { try { const s = await cachedGet<any[]>("/chemicals/stock", me!.id); setStock(s.data); setStale(s.stale); setConf((await api<any[]>("/chemicals/conflicts"))); setDisp(await api<any[]>("/chemicals/disposals")); } catch { /* offline: stock only */ } }, [me]);
  const [sum, setSum] = useState<any>(null);
  useEffect(() => { void load(); api<any>("/chemicals/summary").then(setSum).catch(() => setSum(null)); }, [load]);
  const locations = useMemo(() => [...new Set(stock.map((x) => x.location).filter(Boolean))].sort() as string[], [stock]);
  const hazards = useMemo(() => [...new Set(stock.map((x) => x.hazardClass).filter(Boolean))].sort() as string[], [stock]);
  const rows = useMemo(() => stock.filter((x) => (!q.trim() || `${x.name} ${x.assetNo} ${x.unit} ${x.location ?? ""}`.toLowerCase().includes(q.trim().toLowerCase())) && (!fl.location || x.location === fl.location) && (!fl.hazard || x.hazardClass === fl.hazard) && (!fl.expiring || (x.expiryDate && x.expiryDate >= new Date().toISOString().slice(0, 10) && x.expiryDate <= new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10)))
    && (!fl.balance || (fl.balance === "in_stock" ? x.balance > 0 : fl.balance === "empty" ? x.balance <= 0 : x.stock === fl.balance))), [stock, q, fl]);
  useEffect(() => setPicked((p) => new Set([...p].filter((id) => rows.some((r) => r.id === id)))), [rows]);
  const chosen = rows.filter((r) => picked.has(r.id)); const mayRecord = can("chem.record"); const nFilters = Object.values(fl).filter(Boolean).length;
  const act = async (fn: () => Promise<any>, ok: string) => { try { await fn(); toast(ok); await load(); } catch (e: any) { toast(e.message, "err"); } };
  return (
    <>
      <div className="head"><h2>Chemicals</h2><div className="row">{can("asset.create") && <Link className="btn primary" to="/assets/new?category=chemical">Add chemical</Link>}</div></div><Stale at={stale} />
      {sum && <StatStrip items={[{ label: "Chemicals", value: sum.items, title: "Every chemical on the register that is not retired", to: "/chemicals" },
        { label: "Healthy", value: sum.healthy, to: "/chemicals?balance=ok", title: "Above the reorder level" }, { label: "Low", value: sum.low, tone: sum.low ? "warn" : undefined, to: "/chemicals?balance=low", title: "At or below the reorder level, not empty" },
        { label: "Empty", value: sum.empty, tone: sum.empty ? "bad" : undefined, to: "/chemicals?balance=empty" }, { label: "Expiring in 30 days", value: sum.expiring, tone: sum.expiring ? "warn" : undefined, to: "/chemicals?expiring=30", hint: sum.expired ? `${sum.expired} already expired` : undefined },
        { label: "Total cost of chemicals", value: money(sum.totalCost, sum.currency), title: fmtMoney(sum.totalCost, sum.currency), to: "/analytics?view=value", hint: sum.withoutCost ? `${sum.withoutCost} without a unit cost` : "Balance × cost per unit" }]} />}
      {conf.length > 0 && <div className="banner bad" role="alert"><b>{conf.length} storage conflict{conf.length > 1 ? "s" : ""}:</b><ul>{conf.map((c, i) => <li key={i}>{c.unit} · {c.location}: <Link to={`/assets/${c.a.id}`}>{c.a.name}</Link> ({c.a.hazardClass}) with <Link to={`/assets/${c.b.id}`}>{c.b.name}</Link> ({c.b.hazardClass}). {c.reason}</li>)}</ul>
        <small>Based on a starter segregation matrix. HSE should confirm it against your site policy.</small></div>}
      <Card title="Stock on hand">
        <div className="toolbar"><div className="grow"><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chemical, number, unit or location…" aria-label="Search chemicals" /></div>
          <FilterMenu count={nFilters} onClear={() => { setFl({ location: "", balance: "", hazard: "", expiring: "" }); setSpc({}, { replace: true }); }}>
            <Field label="Location"><select value={fl.location} onChange={(e) => setFl({ ...fl, location: e.target.value })}><option value="">All locations</option>{locations.map((l) => <option key={l} value={l}>{l}</option>)}</select></Field>
            <Field label="Balance"><select value={fl.balance} onChange={(e) => setFl({ ...fl, balance: e.target.value })}><option value="">Any balance</option><option value="in_stock">In stock</option><option value="ok">Healthy</option><option value="low">Low, at or below reorder level</option><option value="empty">Empty</option></select></Field>
            <Field label="Hazard type"><select value={fl.hazard} onChange={(e) => setFl({ ...fl, hazard: e.target.value })}><option value="">All hazard types</option>{hazards.map((h) => <option key={h} value={h}>{label(h)}</option>)}</select></Field>
          </FilterMenu></div>
        {mayRecord && picked.size > 0 && <div className="banner bulkbar"><b>{picked.size} selected</b>{(["disposal", "discharge", "dispatch", "retirement"] as Kind[]).map((k) => <button key={k} className={`btn${k === "retirement" ? " danger" : ""}`} onClick={() => setDlg({ kind: k, items: chosen })}>{KIND[k].title}</button>)}<button className="link" onClick={() => setPicked(new Set())}>Clear selection</button></div>}
        {stock.length === 0 ? <Empty>No chemical assets in your scope.</Empty> : rows.length === 0 ? <Empty>No chemicals match these filters.</Empty> : <div className="tablewrap"><table className="list"><thead><tr>{mayRecord && <th><input type="checkbox" aria-label="Select all shown" checked={rows.length > 0 && rows.every((r) => picked.has(r.id))} onChange={(e) => setPicked(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} /></th>}<th>Chemical</th><th>Location</th><th>Hazard</th><th>Balance</th><th>Reorder at</th><th>Value</th><th>Expiry</th>{mayRecord && <th>Actions</th>}</tr></thead><tbody>{rows.map((s) => <tr key={s.id} className={picked.has(s.id) ? "picked" : ""}>
          {mayRecord && <td><input type="checkbox" aria-label={`Select ${s.name}`} checked={picked.has(s.id)} onChange={(e) => { const n = new Set(picked); e.target.checked ? n.add(s.id) : n.delete(s.id); setPicked(n); }} /></td>}
          <td><Link to={`/assets/${s.id}`}><b>{s.name}</b></Link><small>{s.assetNo} · {s.unit}</small></td><td>{s.location ?? "—"}</td><td>{s.hazardClass || "—"}</td>
          <td><b>{s.balance}</b> {s.unitOfMeasure} <span className={`badge ${s.stock === "ok" ? "ok" : s.stock === "low" ? "warn" : "bad"}`}>{s.stock === "ok" ? "OK" : s.stock === "low" ? "Low" : "Empty"}</span></td><td>{s.reorderLevel ?? "—"}</td><td>{s.value === null || s.value === undefined ? <span className="muted">—</span> : <span title={`${fmtMoney(s.unitCost, sum?.currency)} per ${s.unitOfMeasure || "unit"}`}>{fmtMoney(s.value, sum?.currency)}</span>}</td><td><Expiry d={s.expiryDate} /></td>
          {mayRecord && <td className="acts"><RowMenu name={s.name} items={s.balance > 0 ? (["disposal", "discharge", "dispatch"] as Kind[]).map((k) => ({ key: k, label: KIND[k].button, run: () => setDlg({ kind: k, items: [s] }) })) : [{ key: "retire", label: "Request retirement", danger: true, run: () => setDlg({ kind: "retirement", items: [s] }) }]} /></td>}</tr>)}</tbody></table></div>}</Card>
      {dlg && <RequestDialog kind={dlg.kind} items={dlg.items} onClose={(done) => { setDlg(null); if (done) { setPicked(new Set()); void load(); } }} />}
      <StorageLimits />
      <Card title="Disposals, discharges and dispatches">{disp.length === 0 ? <Empty>No requests yet.</Empty> : <table><thead><tr><th>Chemical</th><th>Type</th><th>Qty</th><th>Details</th><th>Status</th><th /></tr></thead><tbody>{disp.map((d) => <tr key={d.id}>
        <td><Link to={`/assets/${d.assetId}`}>{d.assetName}</Link><small>{d.reason} · by {d.requestedByName}</small></td><td>{KIND_WORD[d.kind] ?? "Disposal"}</td><td>{d.quantity} {d.unit}</td><td>{d.kind === "discharge" ? `Release to ${d.medium}` : d.kind === "dispatch" ? `To ${d.destination}` : label(d.method)}{(d.contractor || d.carrier) && <small>{d.contractor || d.carrier}</small>}</td><td><Badge v={d.state} />{d.manifestRef && <small>Manifest {d.manifestRef}</small>}</td>
        <td className="row wrap">{d.state === "requested" && can("asset.approve") && d.requestedBy !== me!.id && <><button className="btn primary" onClick={() => act(() => api(`/disposals/${d.id}/decision`, { method: "POST", body: { decision: "approve" } }), "Approved.")}>Approve</button>
            <button className="btn" onClick={() => { const c = prompt("Reason for rejecting?"); if (c) void act(() => api(`/disposals/${d.id}/decision`, { method: "POST", body: { decision: "reject", comment: c } }), "Rejected."); }}>Reject</button></>}
          {d.state === "requested" && d.requestedBy === me!.id && <small>Awaiting another approver</small>}
          {d.state === "approved" && can("chem.record") && <><input placeholder={KIND[(d.kind ?? "disposal") as Kind]?.ref || "Reference no."} value={mf[d.id] ?? ""} onChange={(e) => setMf({ ...mf, [d.id]: e.target.value })} aria-label="Manifest reference" /><button className="btn primary" onClick={() => act(() => api(`/disposals/${d.id}/complete`, { method: "POST", body: { manifestRef: mf[d.id] } }), "Disposal completed; ledger updated.")}>Complete</button></>}</td></tr>)}</tbody></table>}
        <p className="muted">Every request needs a second person's approval and a reference number (waste manifest, discharge permit or waybill). Completing it writes a negative entry to the quantity ledger. Retirement is only possible for a chemical that has none left.</p></Card>
    </>
  );
}

/** One dialog for all four requests. It works on one chemical or many, so a whole shelf can be cleared at once. */
function RequestDialog({ kind, items, onClose }: { kind: Kind; items: any[]; onClose: (done: boolean) => void }) {
  const { toast } = useApp(); const meta = KIND[kind];
  const eligible = kind === "retirement" ? items.filter((i) => i.balance <= 0) : items.filter((i) => i.balance > 0); const skipped = items.filter((i) => !eligible.includes(i));
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(eligible.map((i) => [i.id, String(i.balance)])));
  const [f, setF] = useState({ method: METHODS[0], contractor: "", medium: "water", destination: "", carrier: "", reason: "" }); const [busy, setBusy] = useState(false); const [out, setOut] = useState<{ name: string; ok: boolean; msg: string }[] | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); const res: { name: string; ok: boolean; msg: string }[] = [];
    for (const i of eligible) {
      try {
        if (kind === "retirement") await api(`/assets/${i.id}/chem-retire`, { method: "POST", body: { reason: f.reason } });
        else await api(`/assets/${i.id}/disposals`, { method: "POST", body: { kind, quantity: Number(qty[i.id]), reason: f.reason, ...(kind === "disposal" ? { method: f.method, contractor: f.contractor || null } : kind === "discharge" ? { medium: f.medium } : { destination: f.destination, carrier: f.carrier || null }) } });
        res.push({ name: i.name, ok: true, msg: "Sent for approval" });
      } catch (x: any) { res.push({ name: i.name, ok: false, msg: x.message }); }
    }
    setBusy(false); setOut(res); if (res.every((r) => r.ok)) toast(`${res.length} request${res.length === 1 ? "" : "s"} sent for approval.`);
  };
  return <Modal title={meta.title} wide onClose={() => onClose(!!out?.some((r) => r.ok))}>
    <p className="lead">{meta.blurb}</p>
    {out ? <><ul className="resultlist">{out.map((r) => <li key={r.name} className={r.ok ? "ok" : "bad"}><b>{r.name}</b> {r.msg}</li>)}</ul><div className="row"><button className="btn primary" onClick={() => onClose(out.some((r) => r.ok))}>Close</button></div></> :
    eligible.length === 0 ? <><div className="banner warn">{kind === "retirement" ? "None of the selected chemicals is fully used up yet. Dispose of, discharge or dispatch the remaining stock first." : "The selected chemicals have nothing left to send."}</div><div className="row"><button className="btn" onClick={() => onClose(false)}>Close</button></div></> :
    <form className="form" onSubmit={submit}>
      {skipped.length > 0 && <div className="banner warn">{skipped.length} selected chemical{skipped.length === 1 ? " is" : "s are"} left out: {kind === "retirement" ? "stock remains" : "nothing on hand"} ({skipped.map((s) => s.name).join(", ")}).</div>}
      {kind !== "retirement" && <div className="tablewrap"><table className="list"><thead><tr><th>Chemical</th><th>On hand</th><th>Quantity *</th></tr></thead><tbody>{eligible.map((i) => <tr key={i.id}><td><b>{i.name}</b><small>{i.assetNo}</small></td><td>{i.balance} {i.unitOfMeasure}</td><td><input type="number" step="any" min="0" max={i.balance} required value={qty[i.id]} onChange={(e) => setQty({ ...qty, [i.id]: e.target.value })} aria-label={`Quantity for ${i.name}`} /></td></tr>)}</tbody></table></div>}
      {kind === "retirement" && <ul className="resultlist">{eligible.map((i) => <li key={i.id}><b>{i.name}</b> {i.assetNo} · nothing left</li>)}</ul>}
      {kind === "disposal" && <div className="grid2"><Field label="Method *"><select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{METHODS.map((m) => <option key={m} value={m}>{label(m)}</option>)}</select></Field>
        <Field label={f.method === "licensed_contractor" ? "Contractor *" : "Contractor"}><input value={f.contractor} required={f.method === "licensed_contractor"} onChange={(e) => setF({ ...f, contractor: e.target.value })} /></Field></div>}
      {kind === "discharge" && <Field label="Released into *"><select value={f.medium} onChange={(e) => setF({ ...f, medium: e.target.value })}><option value="air">Air</option><option value="water">Water</option><option value="land">Land</option></select></Field>}
      {kind === "dispatch" && <div className="grid2"><Field label="Destination *"><input required value={f.destination} onChange={(e) => setF({ ...f, destination: e.target.value })} placeholder="Site, warehouse or customer" /></Field><Field label="Carrier"><input value={f.carrier} onChange={(e) => setF({ ...f, carrier: e.target.value })} /></Field></div>}
      <Field label="Reason *" hint="Recorded in the audit log"><textarea required minLength={5} rows={2} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
      <p className="muted small">Another person must approve before anything is recorded.</p>
      <div className="row"><button type="button" className="btn" onClick={() => onClose(false)}>Cancel</button><button className={`btn ${kind === "retirement" ? "danger" : "primary"}`} disabled={busy}>{busy ? "Sending…" : eligible.length > 1 ? `Send ${eligible.length} requests` : "Send for approval"}</button></div>
    </form>}
  </Modal>;
}
